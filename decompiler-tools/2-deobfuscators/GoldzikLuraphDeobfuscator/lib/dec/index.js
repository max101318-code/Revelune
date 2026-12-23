'use strict';
/*
 * Decompiler back end: Program IR (DESIGN.md) -> AST of lang/parser.js.
 *
 *   decompile(program, { dialect, onError }) -> { main, funcs }
 *
 * Every function goes through: lower (IR -> variables and blocks) -> optimise (code.js form -> code.js form) -> structure (statements)
 * -> declareLocals. Functions are finished from the outside in, because what a closure may assume about its upvalues depends on what
 * the function around it does with the variables.
 *
 * With onError(error, function of the IR) a function that cannot be written because of a bug becomes a gap, and the others are not lost.
 */
const A = require('./ast');
const { UpvalueMap } = require('../ir/upvalues');
const { functionsOf, blocksOf, walkBlock, walkExpr } = require('../ir/ir');
const { lower } = require('./lower');
const { optimise } = require('./optimise');
const { structure } = require('./structure');
const { declareLocals } = require('./locals');
const { polish } = require('./polish');
const { Emitter } = require('./emit');
const { readBoxedUpvalues } = require('./captures');
const { nativeFunction, assignedGlobals } = require('./native');
const { dialect } = require('./dialect');
const { HOST, rootOf } = require('./globals');
const helpers = require('./helpers');

class Names {
  constructor() { this.count = 0; }
  next(x) { return (x && x.param ? 'a' : 'v') + ++this.count; }
}

class Decompiler {
  constructor(program, options) {
    this.program = program;
    this.dialect = dialect(options.dialect);
    this.upvalues = new UpvalueMap(program);
    this.names = new Names();
    this.active = new Set(); // functions being written, to notice one that contains itself
    this.onError = options.onError;
    this.lost = new Set(); // functions that could not be written because of a bug
    this.assigned = new Set(); // first names of all globals the program assigns
    this.writes = this.findUpvalueWrites();
    this.helpers = new Map();
  }

  isFixedGlobal(name) {
    const root = rootOf(name);
    return HOST.has(root) && !this.assigned.has(root);
  }

  // function id -> numbers of the upvalues that it, or a function inside it, assigns
  findUpvalueWrites() {
    const writes = new Map(), passed = [];
    for (const f of functionsOf(this.program)) {
      const own = new Set();
      writes.set(String(f.id), own);
      if (f.tree) {
        for (const i of f.tree.writes) own.add(i);
        for (const name of assignedGlobals(f.tree)) this.assigned.add(name);
      }
      for (const b of blocksOf(f)) {
        walkBlock(b, {
          stmt: s => {
            if (s.t !== 'set') return;
            if (s.d.t === 'up') own.add(this.upvalues.number(f.id, s.d.i, s.d.off));
            if (s.d.t === 'global') this.assigned.add(rootOf(s.d.v));
          },
          expr: e => walkExpr(e, x => {
            if (x.t !== 'closure') return;
            this.upvalues.captures(f.id, x).forEach((u, i) => { if (u && u.kind === 'up') passed.push([own, u.i, String(x.fn), i + 1]); });
          }),
        });
      }
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [own, i, fn, n] of passed) {
        const child = writes.get(fn);
        if (child && child.has(n) && !own.has(i)) { own.add(i); changed = true; }
      }
    }
    return writes;
  }

  /** Can the function `fn` change its upvalue number i? */
  mayWrite(fn, i) {
    const w = this.writes.get(String(fn));
    return !w || w.has(i);
  }

  run() {
    const { node } = this.functionNode(this.program.main, [], true);
    node.body.unshift(...[...this.helpers.values()].map(h => h.statement));
    return A.finish(node);
  }

  /** Binding of a function that the output needs because its dialect has nothing built in for the purpose; see helpers.js. */
  helper(name) {
    let h = this.helpers.get(name);
    if (!h) {
      const b = { ...A.binding(name, 'local'), helper: name };
      h = { b, statement: A.sLocalFunc(b, helpers[name]()) };
      this.helpers.set(name, h);
    }
    return h.b;
  }

  /** The function expression for a closure made in the function `emitter` writes. */
  closure(e, emitter) {
    const ups = e.ups.map(u => {
      if (u.x) return { b: emitter.binding(u.x), shared: u.x.shared || u.x.watched, boxed: Boolean(u.boxed) };
      return u.i ? emitter.ups[u.i - 1] : { e: u.e, shared: false };
    });
    const { node, free } = this.functionNode(e.fn, ups, false);
    for (const b of free) if (!emitter.own.has(b)) emitter.free.add(b);
    return node;
  }

  /** A function that was never virtualised: its syntax tree is complete, only the upvalues have to be filled in. */
  native(ir, ups) {
    const emitter = new Emitter(this, null, ups);
    const upvalue = i => (ups[i - 1] && ups[i - 1].boxed ? A.index(emitter.upvalue(i), A.num(1)) : emitter.upvalue(i));
    const node = nativeFunction(ir.tree, { upvalue, name: param => this.names.next({ param }) });
    node.free = emitter.free;
    return { node, free: emitter.free };
  }

  functionNode(id, ups, isMain) {
    const ir = this.program.fns[id], failed = (msg, gap) => ({ node: A.func([], true, A.devirtualizerError(msg, gap)), free: new Set() });
    if (!ir) return failed(`function ${id} was not recovered`);
    if (this.active.has(id)) return failed(`function ${id} contains itself`);
    if (!ir.tree && !ir.blocks[ir.entry]) return failed(`function ${id} is empty`);
    this.active.add(id);
    try {
      if (!this.lost.has(id)) return ir.tree ? this.native(ir, ups) : this.recovered(ir, ups, isMain);
    } catch (error) {
      if (!this.onError || isMain) throw error; // without the main function nothing is left
      this.lost.add(id);
      this.onError(error, ir);
    } finally {
      this.active.delete(id);
    }
    return failed(`function ${id} could not be written because of an internal error`, id);
  }

  recovered(ir, ups, isMain) {
    const f = lower(ir, this, isMain);
    f.ups = ups.map(u => ({ shared: !u || u.shared }));
    readBoxedUpvalues(f, ups);
    optimise(f, this);
    const emitter = new Emitter(this, f, ups);
    const params = f.params.map(x => emitter.binding(x));
    const body = structure(f, emitter, this.dialect);
    declareLocals(body, params, b => emitter.own.has(b));
    polish(body);
    const node = A.func(params, f.vararg, body);
    node.free = emitter.free;
    return { node, free: emitter.free };
  }
}

/**
 * @param {object} program Program IR
 * @param {{dialect?: string, onError?: Function}} options dialect: luau (default), lua51, luajit, lua52, lua53, lua54, cfx
 * @returns {{main, funcs}} AST; each local variable is a binding { name, kind: 'param' | 'local' | 'loop', def: expression | null }
 */
function decompile(program, options = {}) {
  return new Decompiler(program, options).run();
}

module.exports = { decompile };

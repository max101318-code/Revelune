'use strict';
/*
 * Evaluator for interpreters whose instructions are records (v1 - v12, see shape.js). These versions translate a script to the byte code of
 * Lua 5.1 with new opcode numbers: every instruction is one opcode of Lua, there are no opaque constants and the code never changes. The
 * evaluator of the newer versions (lib/vm/pe) needs keys, versions of the code and many states per instruction. Here one state per
 * instruction is enough, which keeps the loops and constants of the author as they were.
 *
 *   fits(main)                 is this closure one of such an interpreter?
 *   exportProgram(loaded)      loaded: what load() returned -> Program IR, or null: the general evaluator has to do it
 *   finish(program)            last step, behind the clean-up of the functions
 */
const { LuaTable, LuaError } = require('../../rt/value');
const { chunkOf } = require('../../rt/compile');
const { cpuNow } = require('../../rt/clock');
const RT = require('../../rt/runtime');
const { strip, eachStat, eachExpr, subExprs } = require('../pe/syntax');
const { recordInterpreters, eachExprIn, localOf } = require('./shape');
const { FunctionEvaluator } = require('./function');
const { contains, NIL } = require('./state');

const shapes = new WeakMap(); // chunk -> its record interpreters

function shapeOf(closure) {
  const chunk = closure.node && chunkOf(closure.node);
  if (!chunk) return null;
  if (!shapes.has(chunk)) shapes.set(chunk, recordInterpreters({ funcs: chunk.funcs }));
  return shapes.get(chunk).find(x => x.node === closure.node) || null;
}

class TimeLimit extends Error {}

class Interpreter {
  constructor(loaded, options) {
    Object.assign(this, shapeOf(loaded.main)); // node, runner, name, loop, fetch
    this.maker = this.node.parent;
    const rt = RT.runtimeOf(loaded.globals);
    this.R = rt.R;
    this.env = rt.env;
    this.deadline = options.budgetMs ? cpuNow() + options.budgetMs : Infinity;
    this.onFunction = options.onFunction || (() => {});
    this.functions = [];
    this.layout = null; // names of the two items of a cell, which says where an upvalue lives: { table, index }
    this.passesCells = false; // closures get the list of cells itself, not a proxy in front of it
    this.byPrototype = new Map();
    this.environments = new Map(); // table -> is it the environment of the program?
    this.study();
  }

  /** Facts about the source: which variable holds what. */
  study() {
    const own = this.ownVariables(), indexed = new Map();
    this.reads = new Set();
    this.cells = new Set(); // lists of captured registers: list[#list + 1] = cells
    eachExprIn(this.maker.body, e => {
      if (e.t === 'local_') this.reads.add(e.b);
      const b = e.t === 'index' ? localOf(e.o) : null;
      if (b && own.has(b) && !['num', 'str'].includes(strip(e.k).t)) indexed.set(b, (indexed.get(b) || 0) + 1);
    }, true);
    eachStat(this.maker.body, s => {
      const l = s.t === 'assign' && s.l.length === 1 ? s.l[0] : null, list = l && l.t === 'index' ? localOf(l.o) : null;
      if (list && own.has(list) && isEndOf(strip(l.k), list)) this.cells.add(list);
    }, true);
    // nothing is indexed with computed keys as often as the registers
    this.registers = [...indexed].reduce((a, b) => (b[1] > a[1] ? b : a), [null, 0])[0];
    // `for i = A, last do ... cells ... end` detaches captured registers
    this.closing = new Set();
    eachStat(this.maker.body, s => {
      if (s.t !== 'fornum') return;
      eachExprIn(s.body, e => { if (e.t === 'local_' && this.cells.has(e.b)) this.closing.add(s); }, false);
      if (replacesCells(s, own)) this.closing.add(s);
    }, true);
    this.epilogue = this.node.body.slice(this.node.body.findIndex(s => this.startsLoop(s)));
    this.afterLoop = this.runner.body.slice(this.runner.body.indexOf(this.loop) + 1);
  }

  /** Variables that belong to one run of a function: not those of the handlers. The oldest version keeps them in the maker. */
  ownVariables() {
    const own = new Set(this.node.params), declare = b => own.add(b), holder = this.fetch.pc.fn;
    const inBody = body => eachStat(body, s => {
      if (s.t === 'local' || s.t === 'forin') s.vs.forEach(declare);
      else if (s.t === 'localfunc') declare(s.b);
      else if (s.t === 'fornum') declare(s.v);
    });
    inBody(this.node.body);
    if (holder !== this.runner) inBody(holder.body);
    return own;
  }

  /** Does the statement call the function with the dispatch loop? */
  startsLoop(s) {
    if (s.t === 'localfunc') return false;
    let found = false;
    for (const x of subExprs(s)) {
      eachExpr(x, e => {
        if (e.t === 'call' && [e.f, ...e.a].some(a => strip(a) === this.runner || (this.name && localOf(a) === this.name))) found = true;
      });
    }
    return found;
  }

  isRead(b) { return this.reads.has(b); }

  /**
   * Is the table the environment of the program? Some versions hide it behind a proxy that does a lot of nonsense with every access, so the
   * question is answered by an experiment: a new global has to be visible in the table.
   */
  isEnvironment(t) {
    if (t === this.env) return true;
    if (!(t instanceof LuaTable) || t.meta === null) return false;
    if (!this.environments.has(t)) {
      const key = '\x01probe', mark = new LuaTable();
      this.env.set(key, mark);
      let found = false;
      try {
        found = this.R.idx(t, key) === mark;
      } catch (e) {
        if (!(e instanceof LuaError)) throw e;
      } finally {
        this.env.set(key, undefined);
      }
      this.environments.set(t, found);
    }
    return this.environments.get(t);
  }

  checkTime() { if (cpuNow() > this.deadline) throw new TimeLimit('time limit'); }

  /** The function with this prototype; make(upvalues) runs the maker for a new one. */
  functionOf(prototype, make, parent) {
    let f = this.byPrototype.get(prototype);
    if (!f) {
      const upvalues = new LuaTable();
      f = this.add(make(upvalues), parent.id);
      f.upvalues = upvalues;
      this.byPrototype.set(prototype, f);
    }
    return f;
  }

  add(closure, parent) {
    const f = new FunctionEvaluator(this, parent === null ? 'main' : `F${this.functions.length}`, closure, parent);
    this.functions.push(f);
    return f;
  }

  /** -> functions of the program; what is not understood stays a gap in the function that has it */
  run(main) {
    this.add(main, null);
    for (let i = 0; i < this.functions.length; i++) {
      const f = this.functions[i];
      try {
        f.run();
      } catch (e) {
        f.failures.push({ block: null, msg: e.message });
      }
      this.onFunction(this.functions.length);
    }
    return this.functions.map(f => f.toIR());
  }
}

/** for i = A, last do for _, cells in next, LISTS do for k, cell in next, cells do ... cells[k] = { ... } ... end end end */
function replacesCells(loop, own) {
  let found = false;
  const over = s => localOf(s.ex[s.ex.length > 1 ? 1 : 0]);
  eachStat(loop.body, lists => {
    if (lists.t !== 'forin' || !own.has(over(lists))) return;
    eachStat(lists.body, cells => {
      if (cells.t !== 'forin' || !lists.vs.includes(over(cells))) return;
      eachStat(cells.body, s => {
        if (s.t === 'assign' && s.l[0].t === 'index' && localOf(s.l[0].o) === over(cells) && strip(s.r[0]).t === 'table') found = true;
      });
    });
  });
  return found;
}

/** Is e `#list + 1`? */
function isEndOf(e, list) {
  if (e.t !== 'bin' || e.op !== '+') return false;
  const length = strip(e.l);
  return length.t === 'un' && length.op === '#' && localOf(length.e) === list;
}

/**
 * A captured variable whose cell the interpreter never filled is nil for ever. The closure that has it cannot tell, only the function that
 * reads it knows how many there are.
 */
function fillUpvalues(fns) {
  const visit = (kind, f) => contains(Object.values(f.blocks), e => { if (e.t === kind.t) kind.found(e, f); return false; });
  const all = Object.values(fns);
  for (const f of all) visit({ t: 'up', found: e => { f.nups = Math.max(f.nups, e.i); } }, f);
  for (const f of all) visit({ t: 'closure', found: e => { while (e.ups.length < fns[e.fn].nups) e.ups.push({ kind: 'val', e: NIL }); } }, f);
}

function exportProgram(loaded, options = {}) {
  const fns = Object.fromEntries(new Interpreter(loaded, options).run(loaded.main).map(f => [f.id, f]));
  fillUpvalues(fns);
  return { main: 'main', fns, target: loaded.profile || 'luau', notes: [] };
}

/** What can only be seen after the clean-up. The oldest versions copy all arguments into registers: those that are still read are parameters. */
function finish(program) {
  for (const f of Object.values(program.fns)) {
    if (f.vararg) continue;
    contains(Object.values(f.blocks), e => { if (e.t === 'param') f.nparams = Math.max(f.nparams, e.i); return false; });
  }
  return program;
}

module.exports = { fits: main => shapeOf(main) !== null, exportProgram, finish, recordInterpreters };

'use strict';
// Evaluator graph -> Program IR (see DESIGN.md): plain JSON, straight-line chains merged into blocks, dead VM temporaries removed.
const { LuaBuffer } = require('../rt/value');
const { load } = require('./load');
const { World } = require('./pe/world');
const { macroOf } = require('./pe/macros');
const { MACRO: ENCRYPTED } = require('./pe/sealed');
const { simplifyFn } = require('./simplify');
const { isStack } = require('./registers');
const { unwrapMain } = require('./unwrap');
const records = require('./records');
const { nameConstants } = require('./constants');

const LITERALS = new Set(['nil', 'true', 'false']);

/** Numbers without a JSON form are written as { inf | ninf | nan | nzero: true }. */
function encodeNumber(v) {
  if (Number.isFinite(v)) return Object.is(v, -0) ? { nzero: true } : v;
  if (v !== v) return { nan: true };
  return v > 0 ? { inf: true } : { ninf: true };
}

/** Constants say where the interpreter read them, see constants.js. */
function origin(from, e) {
  if (from.r !== undefined) e.r = from.r;
  if (from.up !== undefined) e.up = from.up;
  return e;
}

/** An argument of an encrypted function. Nobody can read the data, a string or a buffer: its size tells enough. */
function withoutData(e) {
  const isBuffer = e.t === 'object' && e.o instanceof LuaBuffer, size = isBuffer ? e.o.u8.length : e.t === 'str' ? e.v.length : 0;
  return isBuffer || size > 100 ? { t: 'str', v: `<${size} encrypted bytes>` } : e;
}

/** How far the instructions behind a branch are from it in the byte code; 0 = not known. */
function distances({ base, term }) {
  return [term.a, term.b].map(({ term: t }) => (t.t === 'goto' && t.to.base && t.to.base.head === base.head ? t.to.base.pc - base.pc : 0));
}

/** The form that every test has in Lua 5.1: a jump comes next, and one of the two ways skips it. */
function skipsJump(node) {
  const ways = distances(node), next = ways.indexOf(1);
  if (next < 0 || !ways.includes(2)) return false;
  const { stmts, term } = [node.term.a, node.term.b][next].term.to;
  return !(stmts && stmts.length) && Boolean(term) && term.t === 'goto';
}

class Exporter {
  constructor(program, world) {
    this.program = program;
    this.world = world;
    this.objects = new Map(); // object that belongs to the VM -> name
    const branches = world.fns.flatMap(f => (f.graph ? f.graph.order.filter(n => n.base && n.term && n.term.t === 'if') : []));
    this.testsSkip = branches.filter(skipsJump).length * 2 > branches.length;
  }

  // Objects that only exist inside the VM do not survive in user code; where they do (gaps, protection code) they get a name and a note.
  object(o) {
    const macro = macroOf(this.world, o);
    if (macro) return { t: 'global', v: macro };
    let name = this.objects.get(o);
    if (!name) {
      const what = typeof o === 'function' ? 'function' : o && o.constructor ? o.constructor.name.replace(/^Lua/, '').toLowerCase() : 'object';
      this.objects.set(o, name = `__vm_${what}_${this.objects.size + 1}`);
    }
    return { t: 'global', v: name };
  }

  expr(e) {
    if (LITERALS.has(e.t)) return origin(e, { t: e.t });
    switch (e.t) {
      case 'num': return { ...e, v: encodeNumber(e.v) };
      case 'str': return origin(e, { t: 'str', v: e.v });
      case 'global': return { t: 'global', v: e.v };
      case 'reg': case 'param': return { t: e.t, i: e.i };
      case 'var': return { t: 'var', n: e.n };
      case 'up': return { t: 'up', i: e.i, off: e.off || 0 };
      case 'va': return { t: 'va', from: e.from };
      case 'res': return { t: 'res', id: String(e.id), i: e.i };
      case 'mres': return { t: 'mres', id: String(e.id) };
      case 'tailidx': return { t: 'tailidx', tail: this.expr(e.tail), i: e.i };
      case 'taillen': return { t: 'taillen', tail: this.expr(e.tail) };
      case 'index': return { t: 'index', o: this.expr(e.o), k: this.expr(e.k) };
      case 'bin': return { t: 'bin', op: e.op, l: this.expr(e.l), r: this.expr(e.r) };
      case 'un': return { t: 'un', op: e.op, e: this.expr(e.e) };
      case 'call': return this.call(e);
      case 'table': {
        const it = e.it.map(x => ({ k: x.k === null ? null : this.expr(x.k), v: this.expr(x.v) }));
        return e.packed ? { t: 'table', it, packed: true } : { t: 'table', it };
      }
      case 'ifexp': return { t: 'ifexp', c: this.expr(e.c), a: this.expr(e.a), b: this.expr(e.b) };
      case 'closure': return { t: 'closure', fn: e.fn, ups: e.ups.map(u => (u.kind === 'val' ? { kind: 'val', e: this.expr(u.e) } : { ...u })) };
      case 'object': return this.object(e.o);
    }
    throw new Error('lift: expression ' + e.t);
  }

  call(e) {
    const f = this.expr(e.f), args = f.t === 'global' && f.v === ENCRYPTED ? e.a.map(withoutData) : e.a;
    return { t: 'call', f, a: args.map(x => this.expr(x)) };
  }

  stmt(s) {
    switch (s.t) {
      case 'set': return { t: 'set', d: this.expr(s.d), e: this.expr(s.e) };
      case 'mcall': return { t: 'mcall', id: String(s.id), e: this.expr(s.e) };
      case 'call': return { t: 'call', e: this.expr(s.e) };
      case 'setidx': return { t: 'setidx', o: this.expr(s.o), k: this.expr(s.k), v: this.expr(s.v) };
      case 'setlist': return { t: 'setlist', o: this.expr(s.o), start: s.start, vals: s.vals.map(x => this.expr(x)), tail: s.tail ? this.expr(s.tail) : null };
      case 'close': return { t: 'close', i: s.i };
      case 'closeall': return { t: 'closeall' };
      case 'geninit': return { t: 'geninit', d: s.d, a: s.a.map(x => this.expr(x)) };
      case 'gennext': return { t: 'gennext', d: s.d, id: String(s.id) };
    }
    throw new Error('lift: statement ' + s.t);
  }

  term(t) {
    if (!t) return { t: 'unknown', msg: 'not evaluated' };
    switch (t.t) {
      case 'goto': return { t: 'goto', to: t.to.id };
      case 'return': return { t: 'return', e: t.e.map(x => this.expr(x)) };
      case 'if': return { t: 'if', c: this.expr(t.c), a: this.arm(t.a), b: this.arm(t.b) };
    }
    return { t: 'unknown', msg: t.msg || t.t };
  }

  arm(x) { return { stmts: x.stmts.map(s => this.stmt(s)), term: this.term(x.term) }; }

  // A function that was never virtualised keeps its syntax tree, see native.js.
  native(f) {
    const number = (k, v) => (v && v.t === 'num' ? { ...v, v: encodeNumber(v.v) } : v), tree = JSON.parse(JSON.stringify(f.tree, number));
    return {
      id: f.id, parent: f.parent.id, nparams: tree.params.length, vararg: tree.va, nups: f.nups,
      entry: null, blocks: {}, tree, complete: true, failures: [], kind: isProtection(f) ? 'protection' : 'unknown',
    };
  }

  // A branch of the program either jumps or goes on with the next instruction, and what follows there is what the source has behind `then`
  // (or `do`): Lua compilers only ever jump over it. That is the only trace of how the condition was written.
  // Up to v13.4 the jump is an instruction of its own behind the test, as in Lua 5.1. The tests of later versions jump themselves: a jump that
  // comes next there leads to the code behind `then` (which was moved away) or is that code (`if x then break end`).
  near(node) {
    if (!node.base || !node.term || node.term.t !== 'if') return null;
    const [a, b] = distances(node), next = this.testsSkip && skipsJump(node) ? 2 : 1;
    return a === b || (a !== next && b !== next) ? null : a === next ? 'a' : 'b';
  }

  fn(f) {
    if (f.tree) return this.native(f);
    const graph = f.graph, blocks = {}, failures = [];
    if (graph) {
      for (const n of graph.order) {
        const term = this.term(n.term), near = this.near(n);
        if (near) term.near = near;
        blocks[n.id] = { id: n.id, stmts: (n.stmts || []).map(s => this.stmt(s)), term, pc: n.base ? n.base.pc : null };
      }
      for (const [n, msg] of graph.failed) failures.push({ block: n.id, msg });
    }
    if (f.error) failures.push({ block: null, msg: f.error });
    return {
      id: f.id, parent: f.parent ? f.parent.id : null, nparams: 0, vararg: true, nups: f.nups,
      entry: graph && graph.entry ? graph.entry.id : null, blocks, complete: f.complete, failures, kind: isProtection(f) ? 'protection' : 'unknown',
    };
  }
}

/** Functions that hide constants (see pe/concrete.js) and everything inside of them. The main function is the program, whatever it looks at. */
function isProtection(f) { return !!f.parent && (f.guarded || f.hidden || isProtection(f.parent)); }

/**
 * Leaves only the functions the program really creates. The evaluator also made functions on paths that turned out to be impossible; when such
 * a function was the first one to create another, that one belongs to a function that is left.
 */
function dropUnreachable(program) {
  const creators = new Map(), todo = [[program.main, null]];
  const look = (e, creator) => {
    if (!e || typeof e !== 'object') return;
    if (e.t === 'closure') todo.push([e.fn, creator]);
    for (const k in e) if (typeof e[k] === 'object') look(e[k], creator);
  };
  while (todo.length) {
    const [id, creator] = todo.pop();
    if (creators.has(id) || !program.fns[id]) continue;
    creators.set(id, creator);
    look(program.fns[id].blocks, id);
  }
  for (const [id, fn] of Object.entries(program.fns)) {
    if (!creators.has(id)) delete program.fns[id];
    else if (fn.parent !== null && !creators.has(fn.parent)) fn.parent = creators.get(id);
  }
}

/** Fixed parameters are the ones that are read by number; everything behind them is only reachable through '...'. */
function countParams(fn) {
  let count = 0, vararg = false;
  const seen = e => {
    if (!e || typeof e !== 'object') return;
    if (e.t === 'param') count = Math.max(count, e.i);
    if (e.t === 'va') { vararg = true; count = Math.max(count, e.from - 1); }
    for (const k in e) if (typeof e[k] === 'object') seen(e[k]);
  };
  for (const id in fn.blocks) seen(fn.blocks[id]);
  fn.nparams = count;
  fn.vararg = vararg;
}

const countComplete = program => Object.values(program.fns).filter(f => f.complete).length;

/**
 * Simplifies every function and leaves out those that the program never creates. The compiler that gives values any register it likes (v15)
 * also puts the code behind a test anywhere: there `near` is chance. In 35 % of its `if c then ... end` the end comes first, up to v14.9 in 1 %.
 */
function cleaned(program, options) {
  if (options.simplify !== false) {
    const inOrder = isStack(program);
    for (const fn of Object.values(program.fns)) {
      if (!inOrder) for (const block of Object.values(fn.blocks)) delete block.term.near;
      simplifyFn(fn, program, inOrder);
    }
  }
  unwrapMain(program);
  dropUnreachable(program);
  return program;
}

/**
 * @param {string|object} source path of a sample, or what load() returned for it
 * @param {{budgetMs?: number, fnMs?: number, simplify?: boolean, onFunction?: (count: number) => void}} options
 * @returns {object} Program IR
 */
function exportProgram(source, options = {}) {
  const loaded = typeof source === 'string' ? load(source) : source;
  let first = null;
  if (records.fits(loaded.main)) {
    first = records.finish(cleaned(records.exportProgram(loaded, options), options));
    if (Object.values(first.fns).every(f => f.complete)) return first;
  }
  const limits = {};
  // the main function of a large script can take most of the time: 20 seconds are not enough for 100000 instructions
  if (options.budgetMs) Object.assign(limits, { totalMs: options.budgetMs, fnMs: Math.max(20000, options.budgetMs / 2) });
  if (options.fnMs) limits.fnMs = options.fnMs;
  if (options.onFunction) limits.onFunction = options.onFunction;
  const world = new World(loaded, limits).run();
  const program = { main: 'main', fns: {}, target: loaded.profile || 'luau', notes: [] };
  const exporter = new Exporter(program, world);
  for (const f of world.fns) {
    const fn = exporter.fn(f);
    if (!fn.tree) countParams(fn);
    program.fns[fn.id] = fn;
  }
  nameConstants(program);
  cleaned(program, options);
  for (const name of exporter.objects.values()) program.notes.push(`${name}: object owned by the VM`);
  // an interpreter that looks like those of v1 - v12 and still has instructions of its own: whoever understood more of it
  return first && countComplete(first) >= countComplete(program) ? first : program;
}

module.exports = { exportProgram };

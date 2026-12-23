'use strict';
/*
 * Functions the author excluded from virtualisation (LPH_NO_VIRTUALIZE) are ordinary Lua functions inside the source of the interpreter:
 *
 *     function(ups) local a, b = ups[0], ups[1]; return function() a(b[2][b[1]]) end end
 *
 * v13 gives each of them an interpreter of its own whose only instruction calls the function in place:
 *
 *     while true do local ins = CODE[pc] pc = pc + 1 return (function(R, ups, ...) local a, b = ... ups[0][1][ups[0][2]](a) end)(REGS, UPS, ...) end
 *
 * There is nothing to evaluate in them. Only their upvalues are hidden behind the interpreter's variables and cells, so the syntax tree is
 * kept and every access to such a variable is replaced by the upvalue or the constant it stands for. Calls of the interpreter's own helpers are
 * resolved in a second step, see native-simplify.js.
 *
 * treeOf(fn, world) -> { params: [variable], va, body: [S], vars: [name], writes: [i] } or null if the function is something else. This is plain
 * JSON: nodes as in lang/parser.js without positions, a variable is an index into `vars`, upvalue i of the function is { t: 'up', i }.
 */
const { Dyn, VTab, UpRange, num, isNumber, plainKey } = require('./pe/values');
const { LuaTable, LuaError, Ctor } = require('./pe/values').RT;
const { eachStat, strip, INFINITE, dispatchLoops, hasHandlers } = require('./pe/analyse');
const { roleOf } = require('./helpers');
const { simplify } = require('./native-simplify');

const NAME = /^[A-Za-z_]\w*$/;

const MADE = new Set(['table', 'call', 'method', 'vararg', 'nil']); // values that a function makes itself

class Unfit extends Error {}

const literal = v => {
  if (isNumber(v)) return num(v);
  switch (typeof v) {
    case 'undefined': return { t: 'nil' };
    case 'boolean': return { t: String(v) };
    case 'string': return { t: 'str', v };
  }
  return null;
};

// `bit32.band` -> tree
function named(name) {
  const [first, ...rest] = name.replace(/\(\)$/, '').split('.');
  const e = rest.reduce((o, k) => ({ t: 'index', o, k: { t: 'str', v: k } }), { t: 'global', v: first });
  return name.endsWith('()') ? { t: 'call', f: e, a: [] } : e;
}

class Copy {
  /** `stands`: parameter of a function that is called in place -> the variable of the interpreter it gets */
  constructor(fn, world, stands = new Map()) {
    this.fn = fn; this.world = world; this.stands = stands;
    this.vars = []; this.ids = new Map(); this.writes = new Set();
  }

  variable(b) {
    let i = this.ids.get(b);
    if (i === undefined) { this.ids.set(b, i = this.vars.length); this.vars.push(b.name); }
    return i;
  }

  // ---- variables of the interpreter ----

  /** [value] of an expression that only looks into interpreter variables, null for everything else */
  look(e) {
    e = strip(e);
    if (e.t === 'num' || e.t === 'str') return [e.v];
    if (e.t === 'local_' && this.stands.has(e.b)) {
      const r = this.look(this.stands.get(e.b));
      if (!r) throw new Unfit('registers of the interpreter');
      return r;
    }
    if (e.t === 'local_') return this.fn.node.free.has(e.b) ? [this.fn.frame[this.fn.unit.slot(e.b)]] : null;
    if (e.t !== 'index') return null;
    const o = this.look(e.o);
    if (!o || !(o[0] instanceof VTab || o[0] instanceof UpRange || this.isInner(o[0]))) return null;
    const k = (this.look(e.k) || [null]).map(plainKey);
    if (k[0] === null || (typeof k[0] !== 'number' && typeof k[0] !== 'string')) throw new Unfit('key of an interpreter table');
    if (o[0] instanceof VTab) return [o[0].get(k[0])];
    if (o[0] instanceof LuaTable) return [this.field(o[0], k[0])];
    if (typeof k[0] !== 'number') throw new Unfit('upvalue offset');
    return [new Dyn({ t: 'up', i: o[0].i + k[0], off: 0 })];
  }
  /** The cell of the environment can be a proxy: an empty table whose metatable knows where the globals are. */
  field(o, k) {
    const v = o.get(k);
    if (v !== undefined || o.meta === null) return v;
    try {
      return this.world.own(this.world.exec.index(o, k));
    } catch (e) {
      if (e instanceof LuaError) throw new Unfit('field of an interpreter table');
      throw e;
    }
  }
  /** a table of the interpreter (its own functions, the cell of a variable that never changes), not a library of the host */
  isInner(v) { return v instanceof LuaTable && !this.world.hostTables.has(v); }
  /** `_ENV.print` is `print`: the name of the global an expression stands for, null for everything else */
  globalName(e) {
    e = strip(e);
    if (e.t !== 'index') return null;
    const o = this.look(e.o), k = strip(e.k);
    return o && o[0] === this.world.env && k.t === 'str' && NAME.test(k.v) ? k.v : null;
  }
  value(v) {
    if (v instanceof Dyn && v.e.t === 'up' && !v.e.off) return { t: 'up', i: v.e.i };
    const e = literal(v);
    if (e) return e;
    if (v instanceof Ctor) return this.engineValue(v);
    if (typeof v === 'function' && v.lname) return named(v.lname);
    if (v instanceof LuaTable && this.world.hostTables.has(v)) return named(this.world.hostTables.get(v));
    if (v instanceof LuaTable || (typeof v === 'function' && v.node)) return { t: 'inner', v }; // only as an argument of a helper
    throw new Unfit('interpreter value');
  }

  /** `Vector2.new(0, 35)` in a variable that is never assigned again: a constant like a number */
  engineValue(v) {
    if (v.global) return named(v.global);
    const a = v.a.map(x => this.value(x));
    return v.name === 'list' ? { t: 'table', it: a.map(x => ({ k: null, v: x })) } : { t: 'call', f: named(v.name), a };
  }

  /** Call of a function of the interpreter: what it stands for, null when it is none */
  helper(e) {
    let f, vm = null;
    if (e.t === 'method') {
      const o = this.look(e.o);
      if (!o || !this.isInner(o[0])) return null;
      [vm] = o; f = vm.get(e.name);
    } else {
      const r = this.look(e.f), first = r && e.a.length ? this.look(e.a[0]) : null;
      if (!r) return null;
      [f] = r;
      if (first && this.isInner(first[0])) [vm] = first;
    }
    if (typeof f !== 'function' || !(f.lname || f.node)) { if (vm) throw new Unfit('helper function'); return null; }
    const args = this.exprs(vm && e.t === 'call' ? e.a.slice(1) : e.a);
    const role = roleOf(f, vm, !!vm, this.world.exec);
    switch (role) {
      case 'number': return { t: 'calc', f: vm ? (...a) => this.world.exec.call(f, [vm, ...a]) : (...a) => this.world.exec.call(f, a), a: args, ...(f.lname && { name: f.lname }) };
      case 'pack': return { t: 'pack', a: args };
      case 'spread': if (args.length === 1) return { t: 'spread', v: args[0] }; break;
      case 'store': if (args.length > 1) return { t: 'store', o: args[0], n: args[1], a: args.slice(2) }; break;
    }
    if (f.lname && !vm) return null;
    throw new Unfit('helper function');
  }

  /** result of a helper that calculates; undefined when it fails or returns something else */
  number(f, a) {
    try {
      const r = f(...a);
      return typeof r[0] === 'number' ? r[0] : undefined;
    } catch (e) {
      if (e instanceof LuaError) return undefined;
      throw e;
    }
  }

  /**
   * Does the function run byte code? `while true do local v = list[i] i = i + 1 ...` of the author begins like a dispatch loop. An interpreter gets
   * its instructions from outside, and they are a table of its own, not a variable of the program. Where that is not certain, the handlers tell.
   */
  runsCode() {
    const { node, unit, frame } = this.fn;
    if (unit.heads.some(h => h.fetch && this.isInner(frame[h.fetch.ops]))) return true;
    return dispatchLoops(node).some(loop => {
      const { ops } = loop.f, sources = [];
      if (node.free.has(ops)) return !(frame[unit.slot(ops)] instanceof Dyn) && hasHandlers(loop);
      eachStat(node.body, s => {
        const names = s.t === 'local' ? s.vs : s.t === 'assign' ? s.l.map(l => l.b) : [];
        names.forEach((b, i) => { if (b === ops && s.r[i] && !MADE.has(strip(s.r[i]).t)) sources.push(s.r[i]); });
      }, true);
      return sources.some(e => this.isInner((this.look(e) || [])[0])) || (sources.length > 0 && hasHandlers(loop));
    });
  }

  // ---- tree ----

  exprs(list) {
    const r = list.map(e => this.expr(e)), last = r[r.length - 1];
    if (last && last.t === 'spread' && last.v.t === 'pack') r.splice(-1, 1, ...last.v.a);
    return r;
  }
  expr(e) {
    if (e.t === 'call' || e.t === 'method') {
      const r = this.helper(e);
      if (r && r.t === 'store') throw new Unfit('list store inside of an expression');
      if (r) return r;
    }
    if (e.t === 'local_' || e.t === 'index') {
      const name = this.globalName(e);
      if (name !== null) return { t: 'global', v: name };
      const r = this.look(e);
      if (r) return this.value(r[0]);
    }
    // nobody writes that: the interpreter fills this place later, or in a way that is not understood here
    const used = { index: e.o, method: e.o, call: e.f }[e.t], found = used && this.look(used);
    if (found && found[0] === undefined) throw new Unfit('empty place of the interpreter');
    const r = { t: e.t };
    if (e.safe) r.safe = true;
    switch (e.t) {
      case 'nil': case 'true': case 'false': case 'vararg': return r;
      case 'num': case 'str': case 'global': case 'imag': case 'int64':
        for (const k of ['v', 'fl', 'i64', 'hash', 'u']) if (e[k] !== undefined) r[k] = e[k];
        return r;
      case 'local_': r.b = this.variable(e.b); return r;
      case 'paren': case 'cast': return { t: 'paren', e: this.expr(e.e) };
      case 'index': r.o = this.expr(e.o); r.k = this.expr(e.k); return r;
      case 'call': r.f = this.expr(e.f); r.a = this.exprs(e.a); return r;
      case 'method': r.o = this.expr(e.o); r.name = e.name; r.a = this.exprs(e.a); return r;
      case 'func': return this.func(e);
      case 'un': r.op = e.op; r.e = this.expr(e.e); return r;
      case 'bin': r.op = e.op; r.l = this.expr(e.l); r.r = this.expr(e.r); return r;
      case 'ifexp': r.c = this.expr(e.c); r.a = this.expr(e.a); r.b = this.expr(e.b); return r;
      case 'table': r.it = e.it.map(x => ({ k: x.k === null ? null : this.expr(x.k), v: this.expr(x.v) })); return r;
      case 'interp': r.parts = e.parts.map(x => (typeof x === 'string' ? x : this.expr(x))); return r;
    }
    throw new Unfit('expression ' + e.t);
  }
  func(f) { return { t: 'func', params: f.params.map(b => this.variable(b)), va: f.va, body: this.block(f.body) }; }

  target(e) {
    const name = this.globalName(e);
    if (name !== null) return { t: 'global', v: name };
    const r = this.look(e);
    if (!r) return e.t === 'local_' ? { t: 'local_', b: this.variable(e.b) } : this.expr(e);
    // a variable of the interpreter holds a copy of the value: the original program cannot assign that
    if (e.t !== 'index' || !(r[0] instanceof Dyn) || r[0].e.t !== 'up') throw new Unfit('assignment to an interpreter variable');
    this.writes.add(r[0].e.i);
    return this.value(r[0]);
  }

  block(list) { return list.filter(s => s.t !== 'type').map(s => this.stat(s)); }
  stat(s) {
    const r = { t: s.t }, vars = bs => bs.map(b => this.variable(b));
    switch (s.t) {
      case 'break': case 'continue': return r;
      case 'goto': case 'label': r.n = s.n; return r;
      case 'local': r.r = this.exprs(s.r); r.vs = vars(s.vs); return r;
      case 'localfunc': r.b = this.variable(s.b); r.f = this.func(s.f); return r;
      case 'assign': r.l = s.l.map(e => this.target(e)); r.r = this.exprs(s.r); return r;
      case 'compound': r.op = s.op; r.l = this.target(s.l); r.r = this.expr(s.r); return r;
      case 'call': { const h = this.helper(strip(s.e)); if (h && h.t === 'store') return h; r.e = h || this.expr(s.e); return r; }
      case 'do': r.b = this.block(s.b); return r;
      case 'while': r.c = this.expr(s.c); r.b = this.block(s.b); return r;
      case 'repeat': r.b = this.block(s.b); r.c = this.expr(s.c); return r;
      case 'if': r.cl = s.cl.map(c => ({ c: this.expr(c.c), b: this.block(c.b) })); r.els = s.els ? this.block(s.els) : null; return r;
      case 'fornum':
        r.a = this.expr(s.a); r.b = this.expr(s.b); r.c = s.c ? this.expr(s.c) : null;
        r.v = this.variable(s.v); r.body = this.block(s.body);
        return r;
      case 'forin': r.ex = this.exprs(s.ex); r.vs = vars(s.vs); r.body = this.block(s.body); return r;
      case 'return': r.r = this.exprs(s.r); return r;
    }
    throw new Unfit('statement ' + s.t);
  }
}

// `while true do if state < 5 then ... state = 7 ...`: helpers of the protection are flattened, functions of the author are not
function flattened(node) {
  let hit = false;
  eachStat(node.body, s => {
    if (!INFINITE(s) || !s.b.length || s.b[0].t !== 'if') return;
    let c = strip(s.b[0].cl[0].c), jumps = 0;
    while (c.t === 'un' || (c.t === 'bin' && (c.op === 'and' || c.op === 'or'))) c = strip(c.t === 'un' ? c.e : c.l);
    if (c.t !== 'bin') return;
    const [state, k] = strip(c.l).t === 'local_' ? [strip(c.l), strip(c.r)] : [strip(c.r), strip(c.l)];
    if (state.t !== 'local_' || k.t !== 'num') return;
    eachStat(s.b, x => { if (x.t === 'assign' && x.l.length === 1 && x.l[0].t === 'local_' && x.l[0].b === state.b && strip(x.r[0]).t !== 'nil') jumps++; }, false);
    if (jumps > 1) hit = true;
  }, true);
  return hit;
}

// `do pc = pc + 1 end`: the protector puts statements of the interpreter into blocks at random
const inBlocks = list => list.flatMap(s => (s.t === 'do' ? inBlocks(s.b) : [s]));

/** The function that the only instruction of an interpreter calls in place: { f, stands } (see Copy), or null. */
function calledInPlace(unit) {
  if (unit.heads.length !== 1) return null;
  const code = inBlocks(unit.heads[0].loop.b), last = code[code.length - 1];
  const call = last && last.t === 'return' && last.r.length === 1 ? strip(last.r[0]) : null, f = call && call.t === 'call' ? strip(call.f) : null;
  if (!f || f.t !== 'func' || !f.va || call.a.length !== f.params.length + 1 || call.a[f.params.length].t !== 'vararg') return null;
  if (!code.slice(0, -1).every(s => s.t === 'local' || s.t === 'assign' || s.t === 'compound')) return null; // more than loading the instruction
  return { f, stands: new Map(f.params.map((b, i) => [b, strip(call.a[i])])) };
}

/** Does a list of statements refer to the `...` of the function it belongs to? */
function usesVararg(x) {
  if (!x || typeof x !== 'object' || x.t === 'func') return false;
  return x.t === 'vararg' || Object.values(x).some(usesVararg);
}

/** `local a, b = ...` at the beginning are the parameters, unless the rest of the function needs `...` as well. */
function withParameters(tree) {
  const [first, ...rest] = tree.body;
  if (!usesVararg(tree.body)) return { ...tree, va: false };
  if (first.t !== 'local' || first.r.length !== 1 || first.r[0].t !== 'vararg' || usesVararg(rest)) return tree;
  return { ...tree, params: first.vs, va: false, body: rest };
}

function treeOf(fn, world) {
  const inner = fn.unit.isVM ? calledInPlace(fn.unit) : null;
  const c = new Copy(fn, world, inner ? inner.stands : undefined);
  try {
    if ((!inner && fn.unit.isVM && c.runsCode()) || flattened(inner ? inner.f : fn.node)) return null;
    const { params, va, body } = inner ? { params: [], va: true, body: c.block(inner.f.body) } : c.func(fn.node);
    const tree = { params, va, body, vars: c.vars, writes: [...c.writes] };
    const left = simplify(tree, (f, a) => c.number(f, a));
    if (left) throw new Unfit(`code of the interpreter: ${left}`);
    return inner ? withParameters(tree) : tree;
  } catch (e) {
    if (!(e instanceof Unfit)) throw e;
    return null;
  }
}

module.exports = { treeOf };

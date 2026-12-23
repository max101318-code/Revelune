'use strict';
// Expressions and simple statements of the working form -> AST. Control flow is structure.js, `local` is locals.js.
const A = require('./ast');
const { numIn } = require('../ir/ir');
const { isConst, isMulti } = require('./code');
const helpers = require('./helpers');

/** { 1, [3] = 9, 7 } -> { 1, 7, 9 }: a list of constants whose places were filled in another order. */
function inOrder(items) {
  let listed = 0;
  const places = items.map(x => (x.k ? x.k.t === 'num' && x.k.v : ++listed)), byPlace = new Map(items.map((x, i) => [places[i], x]));
  if (!listed || listed === items.length || !items.every((x, i) => byPlace.has(i + 1) && isConst(x.v) && x.v.t !== 'nil')) return items;
  return items.map((x, i) => ({ ...byPlace.get(i + 1), k: null }));
}

class Emitter {
  /**
   * @param host    { closure(expression, emitter) -> func node, names, dialect, needs: Set of helper names }
   * @param ups     per upvalue { b: binding } or { e: constant expression } or null
   */
  constructor(host, f, ups) {
    this.host = host;
    this.f = f;
    this.ups = ups;
    this.free = new Set(); // bindings of enclosing functions used here
    this.own = new Set(); // bindings that need a declaration in this function
  }

  // ---- variables ----
  binding(x) {
    if (!x.binding) {
      x.binding = A.binding(this.host.names.next(x), x.param ? 'param' : x.loop ? 'loop' : 'local');
      x.binding.origin = x.origin;
      this.own.add(x.binding);
    }
    return x.binding;
  }
  variable(x) { return A.local(this.binding(x)); }
  // target for a value nobody reads
  unused() {
    const b = A.binding('_');
    this.own.add(b);
    return A.local(b);
  }

  upvalue(i) {
    const u = this.ups[i - 1];
    if (!u) return A.NIL();
    if (!u.b) return this.expr(u.e);
    this.free.add(u.b);
    return A.local(u.b);
  }

  // ---- expressions ----
  expr(e) {
    switch (e.t) {
      case 'nil': return A.NIL();
      case 'true': return A.TRUE();
      case 'false': return A.FALSE();
      case 'num': return { ...e, v: numIn(e.v) };
      case 'str': return A.str(e.v);
      case 'global': return A.globalRef(e.v);
      case 'v': return this.variable(e.x);
      case 'up': return this.upvalue(e.i);
      case 'index': return A.index(this.expr(e.o), this.expr(e.k));
      case 'bin': return e.isTurned ? { ...A.bin(e.op, this.expr(e.l), this.expr(e.r)), isTurned: true } : A.bin(e.op, this.expr(e.l), this.expr(e.r));
      case 'un': return A.un(e.op, this.expr(e.e));
      case 'ifexp': return A.ifexp(this.expr(e.c), this.expr(e.a), this.expr(e.b));
      case 'call': return A.call(this.expr(e.f), this.list(e.a));
      case 'method': return A.method(this.expr(e.o), e.name, this.list(e.a));
      case 'table': return this.table(e);
      case 'closure': return this.host.closure(e, this);
      case 'vararg': return e.skip > 0 ? A.call(A.global('select'), [A.num(e.skip + 1), A.vararg()]) : A.vararg();
      case 'arg': return A.paren(e.i === 1 ? A.vararg() : A.call(A.global('select'), [A.num(e.i), A.vararg()]));
      case 'nargs': {
        const n = A.call(A.global('select'), [A.str('#'), A.vararg()]);
        return e.skip > 0 ? A.call(A.field(A.global('math'), 'max'), [A.bin('-', n, A.num(e.skip)), A.num(0)]) : n;
      }
      case 'many': return this.unpack(this.variable(e.x));
      case 'count': return A.field(this.variable(e.x), 'n');
    }
    throw new Error(`emit: unknown expression ${e.t}`);
  }

  list(a) { return a.map(e => this.expr(e)); }

  table(e) {
    const it = inOrder(e.it).map(x => ({ k: x.k ? this.expr(x.k) : null, v: this.expr(x.v) })), last = e.it[e.it.length - 1];
    if (last && last.one && isMulti(last.v) && !last.v.isValue) it[it.length - 1].v = A.paren(it[it.length - 1].v);
    return A.table(it);
  }

  // all values of a list saved by `pack`
  unpack(list) {
    const f = this.host.dialect.tablePack ? A.field(A.global('table'), 'unpack') : A.global('unpack');
    return A.call(f, [list, A.num(1), A.field(list, 'n')]);
  }
  pack(values) {
    return this.host.dialect.tablePack ? A.call(A.field(A.global('table'), 'pack'), values) : A.call(A.local(this.host.helper('pack')), values);
  }

  // ---- statements ----
  stmts(list, out) { for (const s of list) this.stmt(s, out); }

  stmt(s, out) {
    switch (s.t) {
      case 'set': {
        const target = this.variable(s.x), e = this.expr(s.e);
        if (s.x.defs.length === 1 && !s.x.param) target.b.def = e;
        if (s.named || s.unused || s.owner) target.b.isSource = true;
        out.push(A.sAssign([target], [e]));
        return;
      }
      case 'mset': this.results(s, out); return;
      case 'setup': out.push(A.sAssign([this.upvalue(s.i)], [this.expr(s.e)])); return;
      case 'setglobal': out.push(A.sAssign([A.globalRef(s.v)], [this.expr(s.e)])); return;
      case 'setidx': out.push(A.sAssign([A.index(this.expr(s.o), this.expr(s.k))], [this.expr(s.v)])); return;
      case 'setlist': this.setlist(s, out); return;
      case 'eval': {
        const e = this.expr(s.e);
        // calls stand alone, everything else needs something to assign to
        if (e.t === 'call' || e.t === 'method') out.push(A.sCall(e));
        else out.push(A.sLocal([A.binding('_', 'local', e)], [e]));
        return;
      }
      case 'note': out.push(A.sComment(s.s)); return;
      case 'geninit': case 'gennext': this.iterate(s, out); return;
    }
    throw new Error(`emit: unknown statement ${s.t}`);
  }

  results(s, out) {
    const call = this.expr(s.e);
    if (s.open) {
      const list = this.variable(s.open);
      out.push(A.sAssign([list], [this.pack([call])]));
      s.xs.forEach((x, i) => { if (x) out.push(A.sAssign([this.variable(x)], [A.index(list, A.num(i + 1))])); });
      return;
    }
    const targets = s.xs.map((x, i) => {
      if (!x) return this.unused();
      const v = this.variable(x);
      if (x.defs.length === 1 && !x.param) { v.b.def = call; v.b.result = i + 1; }
      if ((s.named && s.named[i]) || (s.unused && s.unused[i])) v.b.isSource = true;
      return v;
    });
    out.push(A.sAssign(targets, [call]));
  }

  // stores that could not be moved into the constructor of the table
  setlist(s, out) {
    const o = this.expr(s.o);
    s.vals.forEach((e, i) => out.push(A.sAssign([A.index(o, A.num(s.start + i))], [this.expr(e)])));
    if (!s.tail) return;
    const list = A.binding('list'), i = A.binding('i', 'loop'), first = s.start + s.vals.length - 1;
    const at = first ? A.bin('+', A.local(i), A.num(first)) : A.local(i);
    out.push(A.sDo([
      A.sLocal([list], [this.pack([this.expr(s.tail)])]),
      A.sForNum(i, A.num(1), A.field(A.local(list), 'n'), null, [A.sAssign([A.index(o, at)], [A.index(A.local(list), A.local(i))])]),
    ]));
  }

  // A generic loop that was not recognised: the protocol of `for` written out, its state is { f, s, c }. When f may be a table its state is a
  // function that makes the next step.
  iterate(s, out) {
    const x = s.t === 'geninit' ? s.x : s.d.x, stepped = this.isStepped(x);
    if (s.t === 'geninit') {
      const values = this.list(s.a);
      if (stepped) while (values.length && values[values.length - 1].t === 'nil') values.pop();
      const state = stepped ? A.call(A.local(this.host.helper('iterate')), values) : A.table(values.map(v => ({ k: null, v })));
      out.push(A.sAssign([this.variable(x)], [state]));
      return;
    }
    const state = this.variable(x), at = i => A.index(state, A.num(i));
    const targets = s.xs.map(v => (v ? this.variable(v) : this.unused()));
    out.push(A.sAssign(targets, [stepped ? A.call(state, []) : A.call(at(1), [at(2), at(3)])]));
    if (!stepped) out.push(A.sAssign([at(3)], [targets[0]]));
  }

  // may the loop with state x go over a table?
  isStepped(x) {
    if (!this.host.dialect.tableLoops) return false;
    if (!this.stepped) this.stepped = new Map();
    if (!this.stepped.has(x)) {
      let count = 0;
      for (const b of this.f.blocks) for (const s of b.stmts) if (s.t === 'gennext' && s.d.x === x) count = Math.max(count, s.xs.length);
      this.stepped.set(x, count <= helpers.iterate.VALUES && !x.defs.every(d => d.t === 'geninit' && isIterator(d.a[0])));
    }
    return this.stepped.get(x);
  }
}

const ITERATORS = new Set(['pairs', 'ipairs', 'string.gmatch', 'coroutine.wrap']); // what they return is a function

/** Is the first value of e certainly a function? */
function isIterator(e) {
  if (!e) return false;
  if (e.t === 'closure') return true;
  if (e.t === 'global') return e.isFixed && e.v === 'next';
  if (e.t === 'call') return e.f.t === 'global' && e.f.isFixed && ITERATORS.has(e.f.v);
  if (e.t === 'method') return e.name === 'gmatch';
  if (e.t !== 'v' || e.x.defs.length !== 1 || e.x.param) return false;
  const [d] = e.x.defs;
  return (d.t === 'set' || (d.t === 'mset' && d.xs && d.xs[0] === e.x)) && isIterator(d.e);
}

module.exports = { Emitter };

'use strict';
/*
 * Which functions can a call reach, and where do its results go? Answers this for functions whose every call is known: local functions,
 * functions called at once, functions such a function returns. A function that gets into the hands of anybody else (a table, a library
 * function, a global) has "escaped": it can be called with anything.
 *
 * A source is where the value of a variable comes from: { e } an expression, { call, i } the i-th result of a call (from 0), null unknown.
 */
const { eachSub, eachExpr, eachBody, isConst } = require('../scope');

const isMany = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';
const NIL = { t: 'nil' };

/** Where the i-th value of an expression list comes from. */
function valueAt(list, i) {
  const last = list.length - 1;
  if (i < last || (i === last && !isMany(list[last]))) return { e: list[i] };
  if (last < 0 || !isMany(list[last])) return { e: NIL };
  return list[last].t === 'call' ? { call: list[last], i: i - last } : null;
}

class Flow {
  constructor(main) {
    this.main = main;
    this.sources = new Map(); // variable -> [source], without the arguments of a parameter
    this.owner = new Map(); // parameter -> { fn, i }
    this.calls = []; // every call expression
    this.returns = new Map(); // function -> [expression list]
    this.leaks = []; // expressions whose value anybody may get hold of
    this.functions = [];
    this.function(main);
    this.solve();
  }

  // ---- facts ----
  add(b, source) {
    if (!this.sources.has(b)) this.sources.set(b, []);
    this.sources.get(b).push(source);
  }
  function(f) {
    this.functions.push(f);
    this.returns.set(f, []);
    f.params.forEach((b, i) => this.owner.set(b, { fn: f, i }));
    this.block(f.body, f);
  }
  block(list, fn) {
    for (const s of list) {
      switch (s.t) {
        case 'local': s.vs.forEach((b, i) => this.add(b, valueAt(s.r, i))); break;
        case 'localfunc': this.add(s.b, { e: s.f }); break;
        case 'assign':
          s.l.forEach((l, i) => {
            const source = valueAt(s.r, i);
            if (l.t === 'local_') this.add(l.b, source);
            else if (source) this.leaks.push(source);
          });
          break;
        case 'compound': if (s.l.t === 'local_') this.add(s.l.b, { e: { t: 'bin', op: s.op, l: s.l, r: s.r } }); break;
        case 'fornum': this.add(s.v, null); break;
        case 'forin':
          s.vs.forEach(b => this.add(b, null));
          this.leakAll(s.ex);
          break;
        case 'return': this.returns.get(fn).push(s.r); break;
      }
      eachExpr(s, e => this.expression(e));
      eachBody(s, b => this.block(b, fn));
    }
  }
  leakAll(list) {
    for (let i = 0; i < list.length; i++) this.leaks.push({ e: list[i] });
    const last = list[list.length - 1];
    if (last && last.t === 'call') this.leaks.push({ call: last, i: null });
  }
  expression(e) {
    if (e.t === 'func') this.function(e);
    else if (e.t === 'call') this.calls.push(e);
    else if (e.t === 'method') this.leakAll(e.a);
    else if (e.t === 'table') { this.leakAll(e.it.map(x => x.v)); this.leakAll(e.it.filter(x => x.k).map(x => x.k)); }
    else if (e.t === 'index') this.leakAll([e.k]);
    else if (e.t === 'raw') this.opaque = true;
    eachSub(e, x => this.expression(x));
  }

  // ---- values ----
  solve() {
    this.held = new Map(); // variable -> { fns, unknown }
    this.escaped = new Set([this.main]);
    for (const b of this.owner.keys()) this.held.set(b, { fns: new Set(), unknown: this.owner.get(b).fn === this.main });
    for (const b of this.sources.keys()) if (!this.held.has(b)) this.held.set(b, { fns: new Set(), unknown: false });
    for (let changed = true; changed;) {
      changed = false;
      const into = (b, from) => {
        const to = this.held.get(b);
        if (from.unknown && !to.unknown) to.unknown = changed = true;
        for (const f of from.fns) if (!to.fns.has(f)) { to.fns.add(f); changed = true; }
      };
      const escape = value => {
        for (const f of value.fns) {
          if (this.escaped.has(f)) continue;
          this.escaped.add(f);
          f.params.forEach(b => { this.held.get(b).unknown = true; });
          changed = true;
        }
      };
      for (const [b, list] of this.sources) for (const s of list) into(b, this.valueOf(s));
      for (const s of this.leaks) escape(this.valueOf(s));
      for (const f of this.escaped) for (const list of this.returns.get(f)) this.escapeList(list, 0, escape);
      for (const c of this.calls) {
        const to = this.targets(c.f);
        if (to.unknown || !to.fns.size) this.escapeList(c.a, 0, escape);
        for (const f of to.fns) {
          f.params.forEach((b, i) => into(b, this.valueOf(valueAt(c.a, i))));
          this.escapeList(c.a, f.params.length, escape);
        }
      }
    }
    this.callsOf = new Map(this.functions.map(f => [f, []]));
    for (const c of this.calls) for (const f of this.targets(c.f).fns) this.callsOf.get(f).push(c);
  }
  escapeList(list, from, escape) {
    for (let i = from; i < list.length; i++) escape(this.targets(list[i]));
    const last = list[list.length - 1];
    if (last && last.t === 'call') escape(this.valueOf({ call: last, i: null }));
  }

  valueOf(source, depth = 0) {
    if (!source || depth > 4) return UNKNOWN; // recursive functions
    if (source.e) return this.targets(source.e, depth);
    const to = this.targets(source.call.f, depth), found = { fns: new Set(), unknown: to.unknown || !to.fns.size };
    for (const f of to.fns) {
      for (const list of this.returns.get(f)) {
        const parts = source.i === null ? list.map(e => ({ e })) : [valueAt(list, source.i)];
        for (const s of parts) {
          // a function that returns the results of a call: not followed, what such a call gives is unknown
          const v = s && s.e ? this.targets(s.e, depth + 1) : UNKNOWN;
          found.unknown = found.unknown || v.unknown;
          v.fns.forEach(x => found.fns.add(x));
        }
      }
    }
    return found;
  }

  /** The functions an expression can stand for: { fns, unknown }. */
  targets(e, depth = 0) {
    switch (e.t) {
      case 'func': return { fns: new Set([e]), unknown: false };
      case 'paren': return this.targets(e.e, depth);
      case 'local_': return this.held.get(e.b) || UNKNOWN;
      case 'bin': return e.op === 'and' || e.op === 'or' ? merged(this.targets(e.l, depth), this.targets(e.r, depth)) : NOTHING;
      case 'ifexp': return merged(this.targets(e.a, depth), this.targets(e.b, depth));
      case 'call': return this.valueOf({ call: e, i: 0 }, depth);
      case 'un': case 'table': return NOTHING;
    }
    return isConst(e) ? NOTHING : UNKNOWN;
  }

  /** Is every call of this function known? */
  isClosed(f) { return !this.escaped.has(f); }
}

const NOTHING = { fns: new Set(), unknown: false };
const UNKNOWN = { fns: new Set(), unknown: true };
const merged = (a, b) => ({ fns: new Set([...a.fns, ...b.fns]), unknown: a.unknown || b.unknown });

module.exports = { Flow, valueAt, NIL };

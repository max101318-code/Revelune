'use strict';
// Every value is computed once (mixed into Machine).
//
// The interpreter keeps values in its locals while the residual program already uses them:
//     local v = R[1] .. "x"   R[2].Name = v   R[1] = v   if v == "ax" then ...
// A symbolic value is an expression, and one expression object stands for one computation. When a statement computes a value that is held
// somewhere else as well, the value gets a place: the register or variable it is assigned to, else a temporary. Everybody reads it there
// from then on. `pend` lists the holders as pairs (frame of locals or table, key).
const V = require('./values');
const { Dyn, Lost, UNK, NIL, visit, fixed, readsReg, readsVar, readsHeap } = V;
const { OUTSIDE } = require('./state');

const GONE = new Lost(null);   // content of an interpreter local behind its last use
const COMPUTED = new Set(['index', 'bin', 'un', 'call', 'table', 'closure', 'ifexp']);
const isComputed = e => COMPUTED.has(e.t);
const COMPARES = new Set(['==', '~=', '<', '<=', '>', '>=']);
const isBoolean = e => (e.t === 'un' && e.op === 'not') || (e.t === 'bin' && COMPARES.has(e.op));

// Parts of an expression that are evaluated whenever the expression is.
function eachPart(e, f) {
  switch (e.t) {
    case 'bin': f(e.l); f(e.r); break;
    case 'un': f(e.e); break;
    case 'index': f(e.o); f(e.k); break;
    case 'call': f(e.f); e.a.forEach(x => f(x)); break;
    case 'table': for (const x of e.it) { if (x.k) f(x.k); f(x.v); } break;
    case 'ifexp': f(e.c); break;
    case 'closure': for (const u of e.ups) if (u.kind === 'val') f(u.e); break;
  }
}
/** The expression with its parts replaced by f(part), or e itself when nothing changes. */
function mapParts(e, f) {
  const same = (a, b) => a.every((x, i) => x === b[i]);
  switch (e.t) {
    case 'bin': { const l = f(e.l), r = f(e.r); return l === e.l && r === e.r ? e : V.bin(e.op, l, r); }
    case 'un': { const x = f(e.e); return x === e.e ? e : V.un(e.op, x); }
    case 'index': { const o = f(e.o), k = f(e.k); return o === e.o && k === e.k ? e : V.index(o, k); }
    case 'call': { const g = f(e.f), a = e.a.map(x => f(x)); return g === e.f && same(a, e.a) ? e : { ...e, f: g, a }; }
    case 'table': {
      const it = e.it.map(x => { const k = x.k && f(x.k), v = f(x.v); return k === x.k && v === x.v ? x : { ...x, k, v }; });
      return same(it, e.it) ? e : { ...e, it };
    }
    case 'ifexp': { const c = f(e.c); return c === e.c ? e : { ...e, c }; }
    case 'closure': {
      const ups = e.ups.map(u => { const x = u.kind === 'val' ? f(u.e) : null; return x === null || x === u.e ? u : { ...u, e: x }; });
      return same(ups, e.ups) ? e : { ...e, ups };
    }
  }
  return e;
}
const contains = (e, part) => { let hit = false; visit(e, x => { if (x === part) hit = true; }); return hit; };
const samePlace = (a, b) => a.t === b.t && (a.t === 'reg' ? a.i === b.i : a.n === b.n);

const places = {
  // ---- holders ----

  eachHolder(f) {
    const p = this.pend;
    for (let j = 0; j < p.length; j += 2) {
      const v = p[j] instanceof Map ? p[j].get(p[j + 1]) : p[j][p[j + 1]];
      if (v instanceof Dyn) f(v);
    }
  },
  // Gives holders another value: f(v) -> value. One object stays one object, because random samples belong to it.
  replaceHeld(f) {
    const p = this.pend, done = new Map();
    for (let j = 0; j < p.length; j += 2) {
      const at = p[j], k = p[j + 1], v = at instanceof Map ? at.get(k) : at[k];
      if (!(v instanceof Dyn)) continue;
      if (!done.has(v)) done.set(v, f(v));
      const w = done.get(v);
      if (w === v) continue;
      if (at instanceof Map) at.set(k, w); else at[k] = w;
    }
  },
  // values of a list that is still being computed, or that waits until earlier assignments of the statement are done
  hold(list, from = 0) { for (let i = from; i < list.length; i++) if (list[i] instanceof Dyn && !fixed(list[i].e)) this.pend.push(list, i); },
  unhold(list) {
    const p = this.pend;
    let n = 0;
    for (let j = 0; j < p.length; j += 2) if (p[j] !== list) { p[n++] = p[j]; p[n++] = p[j + 1]; }
    if (n < p.length) p.length = n;
  },
  // t[k] = v in a table of the interpreter
  keep(t, k, v) {
    this.kept++; t.set(k, v);
    if (v instanceof Dyn) { if (!fixed(v.e)) this.pend.push(t.m, k); return; }
    if (this.origins === null) return;
    const from = this.origins.get(v);
    if (from !== undefined) (t.origins || (t.origins = new Map())).set(k, from);
    else if (t.origins !== null) t.origins.delete(k);
  },
  // returns a function that gives everybody back what they hold now
  heldNow() {
    const p = this.pend.slice(), places = new Map(this.places);
    const values = p.map((at, j) => (j & 1 ? null : at instanceof Map ? at.get(p[j + 1]) : at[p[j + 1]]));
    return () => {
      this.pend = p; this.places = places;
      for (let j = 0; j < p.length; j += 2) if (p[j] instanceof Map) p[j].set(p[j + 1], values[j]); else p[j][p[j + 1]] = values[j];
    };
  },
  // a helper returned: its locals are gone, tables it made may live on
  dropLocals(from) {
    const p = this.pend;
    let n = from;
    for (let j = from; j < p.length; j += 2) if (p[j] instanceof Map) { p[n++] = p[j]; p[n++] = p[j + 1]; }
    if (n < p.length) p.length = n;
  },
  // Nothing reads these locals any more: their values need not be saved. Should something read them all the same, it finds out.
  release(slots) {
    const p = this.pend, { E } = this;
    let n = 0;
    for (let j = 0; j < p.length; j += 2) {
      if (p[j] === E && slots.includes(p[j + 1])) { E[p[j + 1]] = GONE; continue; }
      p[n++] = p[j]; p[n++] = p[j + 1];
    }
    if (n < p.length) p.length = n; // setting the length costs something even if it stays the same
  },

  // ---- one computation per value ----

  /**
   * Expressions the next statement evaluates -> what it has to contain. Whatever is computed there and held or needed somewhere else as well is
   * assigned to a temporary first. `roots`: the expressions themselves stay as they are, only their parts are looked at.
   */
  once(es, roots = false) {
    if (!es.some(isComputed)) return es;
    const users = new Map(); // computed expression -> number of places that refer to it
    let shared = this.places.size > 0;
    const count = e => {
      if (!isComputed(e)) return;
      const n = users.get(e);
      if (n) { users.set(e, n + 1); shared = true; return; }
      users.set(e, 1);
      eachPart(e, count);
    };
    es.forEach(count);
    this.eachHolder(v => count(v.e));
    if (!shared) return es;
    let moved = false;
    const place = e => {
      if (!isComputed(e)) return e;
      const known = this.places.get(e);
      if (known) return known;
      const x = mapParts(e, place);
      if (users.get(e) < 2) return x;
      const t = this.temp();
      this.emit({ t: 'set', d: t, e: x });
      this.places.set(e, t);
      moved = true;
      return t;
    };
    const out = es.map(e => (roots && isComputed(e) && !this.places.has(e) ? mapParts(e, place) : place(e)));
    if (moved) this.redirect();
    return out;
  },
  // holders read values from the places they have got
  redirect() {
    const known = this.places, find = e => (isComputed(e) ? known.get(e) || mapParts(e, find) : e);
    this.replaceHeld(v => { const e = find(v.e); return e === v.e ? v : new Dyn(e, v.i); });
  },
  // d gets a new content
  leave(d) { for (const [e, p] of this.places) if (samePlace(p, d)) this.places.delete(e); },

  // e is computed now and kept in a temporary, for everybody who holds it
  save(e) {
    const [x] = this.once([e], true), t = this.temp();
    this.saved.set(t.n, this.originsOf(x));
    this.emit({ t: 'set', d: t, e: x });
    if (isComputed(e)) { this.places.set(e, t); this.redirect(); }
    else this.replaceHeld(v => (v.e === e ? new Dyn(t, v.i) : v));
    return t;
  },
  /** Register or variable d gets the value e. Interpreter locals that hold the value read it from d afterwards. */
  assignPlace(d, e, info) {
    let inside = false;
    const plain = e.t === 'reg' || e.t === 'var', moving = new Dyn(NIL); // stands for the value while the old content of d is saved
    if (isComputed(e)) this.eachHolder(v => { if (v.e !== e && contains(v.e, e)) inside = true; });
    const [x] = this.once([e], !inside);
    if (!inside && !plain) this.replaceHeld(v => (v.e === e ? moving : v));
    if (d.t === 'reg') this.flushReg(d.i); else this.flushVar(d);
    this.emit({ t: 'set', d, e: x });
    if (isComputed(e) && !this.places.has(e)) this.places.set(e, d);
    this.replaceHeld(v => (v === moving ? new Dyn(d, info) : v));
  },

  // ---- values are saved before the thing they read is overwritten ----

  flush(pred) {
    const p = this.pend;
    for (let j = 0; j < p.length; j += 2) {
      const v = p[j] instanceof Map ? p[j].get(p[j + 1]) : p[j][p[j + 1]];
      if (v instanceof Dyn && pred(v.e)) this.save(v.e);
    }
  },
  flushReg(k) {
    if (this.pend.length) this.flush(e => readsReg(e, k));
    if (this.places.size) this.leave(V.reg(k));
  },
  // the registers from k on get another content
  flushFrom(k) {
    const above = e => { let hit = false; visit(e, x => { if (x.t === 'reg' && x.i >= k) hit = true; }); return hit; };
    if (this.pend.length) this.flush(above);
    for (const [e, p] of this.places) if (above(p)) this.places.delete(e);
  },
  flushVar(n) {
    if (this.pend.length) this.flush(e => readsVar(e, n.n));
    if (this.places.size) this.leave(n);
  },
  // memory changes; when code that is not followed runs, that includes registers which closures assign
  flushHeap() { if (this.pend.length) this.flush(readsHeap); },
  flushCaptured(known = false) {
    if (!this.pend.length || !this.C) return;
    for (const [r, f] of this.C) if ((f & 1) && (!known || f & OUTSIDE)) this.flushReg(r);
  },

  // ---- conditions ----

  /** A branch on the value v that is read again behind it: what `and` and `or` return. Returns the decision and the value. */
  decideHeld(v) {
    const box = [v];
    this.pend.push(box, 0);
    const d = this.decide(v);
    this.unhold(box);
    return [d, box[0]];
  },
  /** The condition of a branch on e; what it is made of is not computed again behind the branch. */
  condition(e) {
    let not = 0;
    while (e.t === 'un' && e.op === 'not') { e = e.e; not++; }
    let [x] = this.once([e], isBoolean(e));
    for (; not; not--) x = V.un('not', x);
    return x;
  },
  // Behind the branch on e the interpreter knows what its locals with that value hold: a comparison is true or false.
  learnHolders(e, d) {
    for (;;) {
      const now = e, truth = d, place = this.places.get(e) || e;
      this.replaceHeld(v => {
        if (v.e !== now && v.e !== place) return v;
        return isBoolean(now) ? truth : new Dyn(v.e, (v.i || UNK).withTruth(truth));
      });
      if (!(e.t === 'un' && e.op === 'not')) return;
      e = e.e; d = !d;
    }
  },
};

module.exports = places;

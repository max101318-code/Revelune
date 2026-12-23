'use strict';
// The explorer keeps paths apart when the interpreter decided something with a value they differ in. State variables of flattened code need that,
// variables of the program do not: `text = ""` in front of a loop gives the loop a first round of its own, because `text == ""` is known there
// and unknown in all others. When a function is explored, such a variant is replaced by the one of the same instruction that knows less: what
// follows there is correct for every state it covers, and it is what the author wrote.
const V = require('./values');
const facts = require('./facts');
const { Abs, Dyn, Info, UNK, LOST, VTab, eqE } = V;
const { SLOT, UPV, CH, same, meetReg, meetSlot, infoOf } = require('./state');

const nameOf = v => (v instanceof Dyn ? v.i && v.i.h : v instanceof Info ? v.h : undefined) || undefined;
const EMPTY = new Array(CH).fill(undefined);
// what was read for more than a local of the interpreter: `local x = y` needs y only if x is needed, see way()
function spent({ reads, passed }) {
  if (!passed.length) return reads;
  const only = new Uint8Array(reads.length);
  for (let i = 0; i < passed.length; i += 2) only.fill(1, passed[i], passed[i + 1]);
  return reads.filter((c, i) => !only[i]);
}

/**
 * What the instructions of a graph know about registers and interpreter locals and really made use of, in themselves or further on. Three bits
 * for every component: its content went into the code; something was decided because of what is known about it, it is certainly true (or false),
 * or a Fact; the register is read, whatever it holds.
 */
class Needs {
  constructor(explorer) {
    this.order = explorer.order; this.bits = new Map(); this.sets = new Map();
    for (const n of this.order) this.sets.set(n, this.own(n));
    const ways = new Map(this.order.map(n => [n, n.edges.map(e => this.way(n, e))])), todo = this.order.slice(), waits = new Set(todo);
    while (todo.length) {
      const n = todo.pop(), old = this.sets.get(n);
      let s = old;
      waits.delete(n);
      for (const w of ways.get(n)) s |= w(this.sets.get(w.to) || 0n);
      if (s === old) continue;
      this.sets.set(n, s);
      for (const p of n.preds) if (ways.has(p) && !waits.has(p)) { waits.add(p); todo.push(p); }
    }
  }

  content(c) {
    let b = this.bits.get(c);
    if (b === undefined) this.bits.set(c, b = 1n << BigInt(3 * this.bits.size));
    return b;
  }
  truth(c) { return this.content(c) << 1n; }
  read(c) { return this.content(c) << 2n; }
  hasContent(n, c) { return this.bits.has(c) && (this.sets.get(n) & this.content(c)) !== 0n; }
  hasTruth(n, c) { return this.bits.has(c) && (this.sets.get(n) & this.truth(c)) !== 0n; }
  isRead(n, c) { return this.bits.has(c) && (this.sets.get(n) & (this.content(c) | this.read(c))) !== 0n; }

  // components in a log of reads: soft entries (see Machine.note) stand for values that are not known, only something about them
  from(reads, decided) {
    let s = 0n;
    for (const c of reads) {
      if (typeof c !== 'number') continue;
      const k = c < 0 ? ~c : c;
      if (k >= UPV) continue;
      s |= c < 0 && k < SLOT ? this.read(k) : this.content(k); // of a local that is not known the name of its variable matters
      if (c < 0 && decided) s |= this.truth(k);
    }
    return s;
  }

  own(n) {
    let s = 0n;
    for (const look of n.looks || []) {
      s |= this.from(spent(look), look.decided);
      for (const k of look.registers) { // nil, true and false are not in the log
        const c = n.state && n.state.R[k >> 4], v = c && c[k & 15];
        if (!(v instanceof Info)) s |= this.content(k);
      }
    }
    // a closure reads what it captures, and a function that captures a large number is evaluated for this number, see constants.js
    for (const { to } of n.edges) {
      if (!to.state.C) continue;
      for (const k of to.state.C.keys()) if (!n.state || !n.state.C || !n.state.C.has(k)) s |= this.content(k) | this.read(k);
    }
    return s;
  }

  // The way back over an edge: what was written on it stands for what it was computed from. What is known about the sources tells something about
  // the new value, but it only went into the value itself when the instruction decided something with it.
  way(n, e) {
    const looks = n.looks || [], decided = looks.some(look => look.decided), origins = new Map();
    let mask = 0n;
    for (const [c, control, all] of e.wl) {
      const deps = all || control, from = d => (deps ? this.from(deps, d) : looks.reduce((s, look) => s | this.from(look.reads, d), 0n));
      if (typeof c !== 'number' || c >= UPV) continue;
      mask |= this.content(c) | this.truth(c) | this.read(c);
      origins.set(c, { content: from(decided), truth: from(true) });
    }
    const back = s => {
      let r = s & ~mask;
      if (r !== s) {
        for (const [c, { content, truth }] of origins) {
          if (s & (this.content(c) | this.read(c))) r |= content;
          if (s & this.truth(c)) r |= truth;
        }
      }
      return r;
    };
    return Object.assign(back, { to: e.to });
  }
}

/**
 * The variants of one instruction, found by the numbers they need. The dispatcher of flattened code has thousands of them, one for every value of
 * the state variable: none can stand for another one, and to find that out must not take a comparison of all pairs.
 */
class Index {
  constructor(explorer, needs, list) {
    this.x = explorer;
    this.list = list;
    this.groups = new Map(); // names of components -> { components, places: their values -> places in the list }
    list.forEach((y, at) => {
      const components = [];
      for (let t = y.place.up; t; t = t.up) {
        const c = t.comp;
        if (typeof c === 'number' && c < UPV && typeof explorer.value(y.state, c) === 'number' && needs.hasContent(y, c)) components.push(c);
      }
      const name = components.join();
      let group = this.groups.get(name);
      if (!group) this.groups.set(name, group = { components, places: new Map() });
      const values = this.values(y, components), places = group.places.get(values);
      if (places) places.push(at); else group.places.set(values, [at]);
    });
  }

  // the numbers that n knows of these components as one key, null when one of them is no number
  values(n, components) {
    let key = '';
    for (const c of components) {
      const v = this.x.value(n.state, c);
      if (typeof v !== 'number') return null;
      key += `${v}|`;
    }
    return key;
  }

  /** All variants that can cover n, in the order of the list: the others need a number where n has a different value. */
  candidates(n) {
    const found = [];
    for (const { components, places } of this.groups.values()) {
      const values = this.values(n, components), at = values === null ? undefined : places.get(values);
      if (at) found.push(...at);
    }
    return found.sort((a, b) => a - b).map(at => this.list[at]);
  }
}

class Variants {
  constructor(explorer) { this.x = explorer; this.needs = null; this.failing = null; }

  /** Redirects variants to more general ones. Returns how many. */
  merge() {
    const lists = new Map(), to = new Map();
    for (const n of this.x.order) if (n.base) { const l = lists.get(n.base); if (l) l.push(n); else lists.set(n.base, [n]); }
    for (const list of lists.values()) {
      if (list.length < 2) continue;
      if (!this.needs) { this.needs = new Needs(this.x); this.failing = this.leadingTo(this.x.failed.keys()); }
      const known = new Map(list.map(n => [n, this.knowledge(n)]));
      list.sort((a, b) => known.get(a) - known.get(b) || a.id - b.id);
      const index = new Index(this.x, this.needs, list);
      for (const n of list.slice().reverse()) {
        const y = index.candidates(n).find(m => m !== n && !to.has(m) && this.covers(m, n));
        if (y) to.set(n, y);
      }
    }
    if (to.size) this.redirect(to);
    return to.size;
  }

  // how much is known about the values that keep the variants apart
  knowledge(n) {
    let k = 0;
    for (let t = n.place.up; t; t = t.up) { const v = this.x.value(n.state, t.comp); k += v === UNK ? 0 : v instanceof Info ? 1 : 2; }
    return k;
  }

  redirect(to) {
    const change = t => {
      if (t.t === 'goto') t.to = to.get(t.to) || t.to;
      else if (t.t === 'if') { change(t.a.term); change(t.b.term); }
    };
    for (const n of this.x.order) {
      if (n.term) change(n.term);
      for (const e of n.edges) {
        const y = to.get(e.to);
        if (!y) continue;
        e.to.preds.delete(n); y.preds.add(n);
        e.to = y;
      }
    }
    // what the callers want to know about returns (keys.js) has to hold for the ones that are gone as well
    for (const [n, y] of to) for (const k of ['truths', 'returns']) if (n[k]) y[k] = [...(y[k] || []), ...n[k]];
  }

  leadingTo(nodes) {
    const seen = new Set(), todo = [...nodes];
    while (todo.length) { const n = todo.pop(); if (!seen.has(n)) { seen.add(n); todo.push(...n.preds); } }
    return seen;
  }

  /** Is everything that the code behind y made use of true in the state of n as well? */
  covers(y, n) {
    if (this.failing.has(y) && !this.failing.has(n)) return false;
    const a = y.state, b = n.state;
    if (b.C) for (const [r, f] of b.C) if ((((a.C && a.C.get(r)) || 0) & f) !== f) return false;
    for (let j = 0; j < a.U.length; j++) { const w = j < b.U.length ? b.U[j] : UNK; if (!holds(a.U[j], w) || !proven(a.U[j], w)) return false; }
    return this.coversLocals(y, n) && this.coversRegisters(y, n) && this.coversHeap(a, b);
  }

  // would an object that y follows go by another name? It could change without y noticing.
  hides(y, v, w) { const h = nameOf(w), { H } = y.state; return !!h && h !== nameOf(v) && !!H && H.has(h); }

  coversLocals(y, n) {
    const locals = this.x.fn.unit.persistent;
    return y.state.S.every((v, j) => {
      const w = n.state.S[j], c = SLOT + locals[j];
      if (v === w || v === LOST) return true;
      if (this.hides(y, v, w)) return false;
      if (!this.needs.hasContent(y, c)) return true;
      if (!(v instanceof Dyn)) return same(meetSlot(v, w), v) && (!this.needs.hasTruth(y, c) || proven(v, w));
      return w instanceof Dyn && eqE(v.e, w.e) && this.agree(y, c, v.i || UNK, w.i || UNK);
    });
  }

  coversRegisters(y, n) {
    const { R, C } = y.state, Q = n.state.R;
    for (let i = 0; i < Math.max(R.length, Q.length); i++) {
      const p = R[i] || EMPTY, q = Q[i] || EMPTY;
      if (p === q) continue;
      for (let j = 0; j < CH; j++) {
        const v = p[j], w = q[j], k = i * CH + j;
        if (v === w) continue;
        // Only this evaluator knows what the register holds in the state of n, the residual register is empty: nothing behind y may read it, a
        // closure or a local that stands for the list in this register included.
        if (w instanceof Abs && !(w instanceof VTab) && v !== LOST && (this.needs.isRead(y, k) || v instanceof VTab || (C && C.has(k)))) return false;
        if (this.hides(y, v, w)) return false;
        if (v instanceof Info && w !== LOST ? !this.agree(y, k, v, w) : this.needs.hasContent(y, k) && !holds(v, w)) return false;
      }
    }
    return true;
  }

  // The value itself is known to neither of them, or not to y: what does y know about it, and does it matter?
  agree(y, c, v, w) {
    const i = infoOf(w);
    if (this.needs.hasTruth(y, c) && ((v.truth !== undefined && v.truth !== i.truth) || !proven(v, w))) return false;
    return !this.needs.hasContent(y, c) || holds(v.withTruth(undefined), i.withTruth(undefined));
  }

  coversHeap(a, b) {
    if (!a.H || a.H === b.H) return true;
    const field = (o, k) => (o.f.has(k) ? o.f.get(k) : o.full ? undefined : UNK);
    for (const h of this.x.referenced(a)) {
      const o = a.H.get(h), p = b.H && b.H.get(h);
      if (!o || o === p) continue;
      if (!p || (o.full && !p.full)) return false;
      for (const k of new Set([...o.f.keys(), ...p.f.keys()])) {
        const v = field(o, k), w = field(p, k), name = nameOf(w);
        if (v !== w && (!holds(v, w) || !proven(v, w) || (name && name !== nameOf(v) && a.H.has(name)))) return false;
      }
    }
    return true;
  }
}

// knowing v is right wherever w is known
const holds = (v, w) => v === w || same(meetReg(v, w), v);
// the same for what tests of the program told about v, and about the counters of enclosing loops in a table of the interpreter
const factOf = v => (v instanceof Info ? v.f : v instanceof Dyn ? v.i && v.i.f : v instanceof Abs ? null : facts.constant(v));
const proven = (v, w) => {
  if (v === w) return true;
  if (v instanceof VTab) return w instanceof VTab && [...v.m].every(([k, x]) => proven(x, w.m.get(k)));
  const f = v instanceof Info || v instanceof Dyn ? factOf(v) : null;
  return !f || facts.meet(f, factOf(w)) === f;
};

module.exports = { Variants, Needs, Index };

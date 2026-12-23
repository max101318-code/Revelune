'use strict';
// Lists of unknown length: `f(a, g())`, `{...}`, `return g()` (mixed into Machine). The interpreter copies such a list between registers and tables
// with loops up to a length nobody knows. The body runs once for all unknown values: the loop variable then stands for the position of the j-th
// value of the list, for every j, and so do the counters that are advanced along with it.
const V = require('./values');
const { Dyn, Lost, VTab, RegFile, LinLen, EachPos, EachVal, OpenRegs, Sealed, Multi, PEError, CtlDyn } = V;
const { sameTail, CH } = require('./state');
const { eachStat } = require('./analyse');

const NEXT = 0, BREAK = 1, CONTINUE = 2, RETURN = 3; // completion codes of compile.js
const MAX_KNOWN = 4000, MAX_PEELED = 64; // rounds for values that are known, and for unknown ones that need a round of their own
// thrown when the first of the unknown values is treated differently from the others: it gets a round of its own
const PEEL = { control: 'peel' };
// what a variable that lives longer than one round does: advances with the position, stays as it is, serves as scratch space
const COUNTER = 'counter', CONSTANT = 'constant', SCRATCH = 'scratch';

// variables a loop changes that live longer than one iteration
const changed = new WeakMap();
function counters(loop) {
  let r = changed.get(loop);
  if (r) return r;
  const own = new Set(), assigned = new Set(), hit = l => { if (l.t === 'local_') assigned.add(l.b); };
  eachStat(loop.body, s => {
    if (s.t === 'local' || s.t === 'forin') s.vs.forEach(b => own.add(b));
    else if (s.t === 'localfunc') own.add(s.b);
    else if (s.t === 'fornum') own.add(s.v);
    else if (s.t === 'assign') s.l.forEach(hit);
    else if (s.t === 'compound') hit(s.l);
  }, false);
  changed.set(loop, r = [...assigned].filter(b => !own.has(b) && b !== loop.v));
  return r;
}

// what a variable that was `was` before the round and is `now` afterwards turned out to be
function roleOf(guess, was, now) {
  if (guess === CONSTANT) return now === was ? CONSTANT : SCRATCH;
  if (!(now instanceof EachPos)) return SCRATCH;
  return now.base === was ? COUNTER : now.base === was - 1 ? CONSTANT : SCRATCH;
}

// Arithmetic and comparisons on the positions base + 1, base + 2, ... of all values of an open list (see host.binary)
function position(op, a, b) {
  if (op === '+' && typeof b === 'number') return new EachPos(a.tail, a.base + b);
  if (op === '+' && typeof a === 'number') return new EachPos(b.tail, b.base + a);
  if (op === '-' && typeof b === 'number') return new EachPos(a.tail, a.base - b);
  if (a instanceof EachPos && b instanceof EachPos && sameTail(a.tail, b.tail)) {
    const d = a.base - b.base;
    if (op === '-') return d;
    if (COMPARE[op]) return COMPARE[op](d, 0);
  }
  const p = a instanceof EachPos ? a : b, limit = V.plainKey(p === a ? b : a), how = p === a ? op : FLIP[op];
  if (!COMPARE[op] || !V.isNumber(limit)) throw new PEError(`position in an open list ${op}`);
  if (p.base + 1 <= limit) throw PEEL;
  return COMPARE[how](p.base + 1, limit); // all positions lie above the limit
}
const FLIP = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '==': '==', '~=': '~=' };
const COMPARE = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '~=': (a, b) => a !== b };

const open = {
  openLoop(u, loop, from, to, step, body) {
    for (const v of [from, to, step]) if (v instanceof Lost) this.lostUse(v);
    if (to instanceof Sealed) return NEXT; // the prototype of an encrypted function counts as empty
    const d = [from, to, step].find(v => v instanceof Dyn);
    if (d) throw new CtlDyn('bounds of an interpreter loop', d.e);
    if (typeof from !== 'number' || !(to instanceof LinLen) || step !== 1) throw new PEError('open loop in the interpreter');
    const r0 = this.reads.length, v = u.slot(loop.v);
    if (to.add - from > MAX_KNOWN) throw new PEError('huge open loop');
    for (let i = from; i <= Math.max(from, to.add + 1) + MAX_PEELED; i++) {
      if (i > to.add && this.eachValue(u, loop, i, this.skipTail(to.tail, i - to.add - 1), body, r0)) return NEXT;
      this.setSlot(v, i, this.reads.length);
      const r = body(this);
      if (r === BREAK) return NEXT;
      if (r >= RETURN) return r;
      this.tick();
    }
    throw new PEError('open loop reads something else');
  },

  // Iterations i, i + 1, ... up to the end of `tail`, all at once. False when iteration i has to be run alone first.
  eachValue(u, loop, i, tail, body, r0) {
    const slots = counters(loop).map(b => u.slot(b)), before = slots.map(s => this.E[s]);
    const roles = before.map(v => (typeof v === 'number' ? COUNTER : CONSTANT));
    for (let again = true; again;) {
      const back = this.checkpoint();
      slots.forEach((s, j) => {
        if (roles[j] === COUNTER) this.E[s] = new EachPos(tail, before[j] - 1);
        else if (roles[j] === SCRATCH) this.E[s] = new Lost(null); // the body must not read what an earlier round left there
      });
      this.setSlot(u.slot(loop.v), new EachPos(tail, i - 1), this.reads.length);
      let r;
      try { r = body(this); } catch (e) {
        if (e !== PEEL) throw e;
        back();
        return false;
      }
      if (r !== NEXT && r !== CONTINUE) throw new PEError('way out of an open loop');
      // the roles were only a guess: when one of them turns out to be another, the round is repeated
      again = false;
      slots.forEach((s, j) => {
        const role = roles[j] === SCRATCH ? SCRATCH : roleOf(roles[j], before[j], this.E[s]);
        if (role !== roles[j]) { roles[j] = role; again = true; }
      });
      if (again) back();
    }
    slots.forEach((s, j) => {
      this.E[s] = roles[j] === COUNTER ? new LinLen(tail, before[j]) : roles[j] === CONSTANT ? before[j] : new Lost(null);
      this.P[s] = [...new Set([...(this.P[s] || []), ...(this.since(r0) || [])])];
    });
    return true;
  },

  // returns a function that takes back what happens from here on
  checkpoint() {
    const { E, P, R, H, U, C, kept } = this, frame = E.slice(), from = P.slice(), lists = ['out', 'wl', 'reads', 'undo'], n = lists.map(l => this[l].length), held = this.heldNow();
    this.R = R.slice(); this.own = []; this.ownH = 0;
    return () => {
      if (this.kept !== kept || this.undo.length > n[3] || this.late) throw new PEError('round of an open loop cannot be repeated');
      frame.forEach((v, i) => { E[i] = v; P[i] = from[i]; });
      held();
      lists.forEach((l, i) => { this[l].length = n[i]; });
      Object.assign(this, { R, H, U, C, own: [], ownH: 0 });
    };
  },

  // ---- registers ----

  // the values of `tail` lie in the registers from `at` on
  openRegs(at, tail, r0) {
    this.index(at);
    this.flushFrom(at);
    this.poke(at, new OpenRegs(tail));
    this.wl.push([at, this.since(r0)]);
  },
  // the open list that starts in register `at`
  openAt(at) {
    const v = this.peek(this.index(at));
    if (v instanceof Lost) this.getReg(at); // reports it
    if (!(v instanceof OpenRegs)) return null;
    this.noteComp(at);
    return v.tail;
  },
  // Registers i, i + 1, ... up to a top that an open list left behind. The top of a list of arguments may be counted from another argument than
  // the first one of the list: what counts is that the last argument lies in the top register.
  openRange(i, top) {
    this.index(i);
    const end = top.tail, last = this.R.length * CH;
    for (let at = end.kind === 'va' ? i : top.add + 1; at >= 0 && at < last; at++) {
      const v = this.peek(at), t = v instanceof OpenRegs || v instanceof Lost ? this.openAt(at) : null;
      const found = t && t.kind === end.kind && (t.kind === 'va' ? at - t.from === top.add + 1 - end.from : t.id === end.id);
      if (!found) { if (end.kind === 'va') continue; else break; }
      const pre = [];
      for (let k = i; k < at; k++) pre.push(this.getReg(k));
      return new Multi(pre, i > at ? this.skipTail(t, i - at) : t);
    }
    throw new PEError('the open list does not lie in the registers');
  },

  // ---- table[position] ----

  eachGet(o, k) {
    if (o instanceof Lost) this.lostUse(o);
    let tail = null;
    if (o instanceof RegFile) tail = this.openAt(k.base + 1);
    else if (o instanceof VTab && o.tail && k.base >= o.shift) tail = this.skipTail(o.tail, k.base - o.shift);
    else if (!(o instanceof VTab)) throw new PEError('open loop reads something else');
    if (!tail) throw PEEL;
    if (!sameTail(tail, k.tail)) throw new PEError('open loop reads another list');
    return new EachVal(k.tail);
  },
  eachPut(o, k, v, r0) {
    if (!(k instanceof EachPos) || !(v instanceof EachVal) || !sameTail(k.tail, v.tail)) throw new PEError('open loop stores something else');
    const at = k.base + 1; // where the first one goes
    if (o instanceof RegFile) { this.openRegs(at, k.tail, r0); return; }
    if (o instanceof VTab && !o.tail && !o.frozen && !o.bound) {
      for (let i = 1; i < at; i++) if (!o.m.has(i)) throw new PEError('gap in front of an open list');
      o.tail = k.tail; o.shift = k.base; o.pack = true;
      this.kept++;
      return;
    }
    if (o instanceof Dyn) { require('./host').setList(this, o, at, [], k.tail); return; }
    if (o instanceof Lost) this.lostUse(o);
    throw new PEError('open loop stores into something else');
  },
};

module.exports = { open, position, FLIP };

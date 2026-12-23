'use strict';
// What is known when a node of the residual graph starts, and how the knowledge of several paths is joined.
//
// Components are named by numbers and strings ("comp"):
//   k < SLOT        register k                      SLOT + i   interpreter local i
//   UPV + j         upvalue component j             'h|...'    field of a tracked table
//   ARG + i         argument i of the function, which no state holds: only to say what a value was computed from
//   RES + j         result of a call, Machine.results[j]; no state holds it either
const V = require('./values');
const facts = require('./facts');
const { Abs, Dyn, Info, UNK, TRUTHY, FALSY, Lost, LOST, VTab, GenIter, LinLen, OpenRegs, RT, eqE, oid } = V;

const SLOT = 4096, UPV = 1 << 20, ARG = 1 << 21, RES = 1 << 22;

// Registers live in copy-on-write chunks: 16 values, then 16 numbers telling how many computation steps lie between a value and a constant of
// the bytecode, and last what namesIn() found. A missing chunk means "all nil". A chunk only changes while the instruction that made it runs.
const CH = 16, NAMES = 2 * CH;
const newChunk = () => { const c = new Array(NAMES + 1); for (let i = 0; i < CH; i++) { c[i] = undefined; c[CH + i] = 0; } c[NAMES] = null; return c; };
const copyChunk = c => { const r = c.slice(); r[NAMES] = null; return r; };

// Flags of captured registers: 1 a closure writes to it, 2 the interpreter keeps a cell for it, 4 closures only read it, and
const OUTSIDE = 8; // a closure that refers to it is known outside of the function

class State {
  constructor(R, U, C, H, S, D) {
    this.R = R;   // register chunks
    this.U = U;   // upvalue components
    this.C = C;   // captured registers -> flags, or null
    this.H = H;   // tracked tables and engine objects, or null
    this.S = S;   // interpreter locals, parallel to unit.persistent
    this.D = D;   // their derivation depths
  }
}

// ---- equality -------------------------------------------------------------------------------------------------------

/** The very same value. 0 and -0 are two: programs print them differently and divide by them. */
const is = (a, b) => a === b && (a !== 0 || 1 / a === 1 / b);
function sameCtor(a, b) { return a.name === b.name && a.a.length === b.a.length && a.a.every((x, i) => sameStatic(x, b.a[i])); }
function sameStatic(a, b) {
  if (Object.is(a, b)) return true;
  return a instanceof RT.Ctor ? b instanceof RT.Ctor && sameCtor(a, b) : a instanceof RT.LuaFloat && b instanceof RT.LuaFloat && Object.is(a.v, b.v);
}
/** The same opcode and operands? */
const sameCode = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
const sameTail = (a, b) => a === b || (!!a && !!b && a.kind === b.kind && a.id === b.id && a.from === b.from);
const sameClo = (a, b) => a === b || (!!a && !!b && a.fn === b.fn && a.site === b.site);
const sameInfo = (a, b) => a === b || (a.truth === b.truth && a.h === b.h && a.m === b.m && sameClo(a.c, b.c));

function sameTab(a, b) {
  if (a === b) return true;
  if (a.shift !== b.shift || a.m.size !== b.m.size || a.counted !== b.counted || !sameTail(a.tail, b.tail)) return false;
  for (const [k, v] of a.m) if (!b.m.has(k) || !same(v, b.m.get(k))) return false;
  return true;
}

// equal as far as decisions are concerned (samples and facts do not count)
function same(a, b) {
  if (is(a, b)) return true;
  if (!(a instanceof Abs) && !(b instanceof Abs)) {
    if (a instanceof Info || b instanceof Info) return a instanceof Info && b instanceof Info && sameInfo(a, b);
    return sameStatic(a, b);
  }
  if (a instanceof Dyn) return b instanceof Dyn && eqE(a.e, b.e) && sameInfo(a.i || UNK, b.i || UNK);
  if (a instanceof VTab) return b instanceof VTab && sameTab(a, b);
  if (a instanceof GenIter) return b instanceof GenIter && text(a) === text(b);
  if (a instanceof OpenRegs) return b instanceof OpenRegs && sameTail(a.tail, b.tail);
  if (a instanceof LinLen) return b instanceof LinLen && a.add === b.add && sameTail(a.tail, b.tail);
  if (a instanceof Lost) return b instanceof Lost;
  return false;
}

// Map key of a value: equal keys for equal values. What is known about unknown values only counts when it can decide something.
const keys = new Map();
const intern = s => { let k = keys.get(s); if (!k) keys.set(s, k = { key: s }); return k; };
function text(v) {
  if (v instanceof RT.Ctor) return `${v.name}(${v.a.map(text)})`;
  if (v instanceof VTab) return `{${v.shift}|${v.tail ? v.tail.kind + v.tail.id + v.tail.from : ''}|${[...v.m].map(([k, x]) => k + '=' + text(x)).sort()}}`;
  if (v instanceof Dyn) return 'D' + JSON.stringify(v.e, (k, x) => (k === 'o' && x && !x.t ? oid(x) : x));
  if (v instanceof GenIter) return v.range ? `G${v.d}|${v.range.limit}|${v.range.step}` : 'G' + v.d;
  if (v instanceof OpenRegs) return `O${v.tail.kind}${v.tail.id}${v.tail.from}`;
  if (v instanceof LinLen) return `L${v.add}|${v.tail.kind}${v.tail.id}${v.tail.from}`;
  if (v instanceof Lost) return 'lost';
  if (v instanceof Info) return infoText(v, true);
  if (v instanceof RT.LuaFloat) return 'f' + v.v;
  return typeof v === 'object' || typeof v === 'function' ? 'o' + oid(v) : typeof v + v;
}
function infoText(i, strict) { return i.h || i.c || i.m || (strict && i.truth !== undefined) ? `?${strict ? i.truth : ''}|${i.h}|${i.m}|${i.c ? i.c.fn.id + i.c.site : ''}` : '?'; }
function keyOf(v, strict) {
  if (v === UNK) return UNKNOWN;
  if (v instanceof Info) return intern(infoText(v, strict));
  if (v instanceof Abs || v instanceof RT.Ctor || v instanceof RT.LuaFloat) return intern(text(v));
  return v;
}
const UNKNOWN = intern('?');

// ---- join -----------------------------------------------------------------------------------------------------------

const infoOf = v => (v instanceof Info ? v : v === undefined || v === false ? FALSY : TRUTHY);

// Closures of two functions meet in a register: any of them may be in there. Unless the same node made both on two visits, because it knew less
// about what the closure captures when it came back: then the function of the earlier visit is no part of the program any more. Where only one way
// leads on, the new closure has replaced the old one already (renew in explore.js); this is for junctions.
function meetClo(a, b) {
  if (!a || !b) return undefined;
  if (sameClo(a, b)) return a;
  if (a.node !== b.node || a.site !== b.site || a.visit === b.visit) return undefined;
  return a.visit > b.visit ? a : b;
}

const sameSamples = (a, b) => a === b || (!!a && !!b && a.every((x, i) => x === b[i]));

function meetInfo(a, b) {
  if (a === b) return a;
  if (a === UNK || b === UNK) return UNK;
  const truth = a.truth === b.truth ? a.truth : undefined, h = a.h === b.h ? a.h : undefined, m = a.m === b.m ? a.m : undefined;
  const s = a.s && sameSamples(a.s, b.s) ? a.s : undefined, c = meetClo(a.c, b.c), f = facts.meet(a.f, b.f);
  if (truth === a.truth && h === a.h && m === a.m && s === a.s && c === a.c && f === a.f) return a;
  if (truth === undefined && !h && !m && !s && !c && !f) return UNK;
  return new Info(truth, h, s, c, m, f);
}

// Register content: the residual register holds the value whatever we know about it, except for objects that exist only here.
function meetReg(a, b) {
  if (is(a, b)) return a;
  const va = a instanceof Abs, vb = b instanceof Abs;
  if (va || vb) {
    if (va && vb && !(a instanceof Lost) && same(a, b)) return a;
    if ((va && !(a instanceof VTab)) || (vb && !(b instanceof VTab))) return LOST;
  }
  if (!(a instanceof Info) && !(b instanceof Info) && sameStatic(a, b)) return a;
  return meetInfo(infoOf(a), infoOf(b));
}

// Interpreter local: static values and tables are nowhere in the residual program, so what differs is lost.
function meetSlot(a, b) {
  if (is(a, b)) return a;
  if (a instanceof Dyn && b instanceof Dyn && eqE(a.e, b.e)) { const i = meetInfo(a.i || UNK, b.i || UNK); return i === (a.i || UNK) ? a : new Dyn(a.e, i); }
  if (a instanceof VTab && b instanceof VTab) return meetTab(a, b);
  return !(a instanceof Lost) && same(a, b) ? a : LOST;
}
function meetTab(a, b) {
  if (a.shift !== b.shift || a.m.size !== b.m.size || !sameTail(a.tail, b.tail)) return LOST;
  let r = a;
  for (const [k, v] of a.m) {
    if (!b.m.has(k)) return LOST;
    const w = meetSlot(v, b.m.get(k));
    if (Object.is(w, v)) continue;
    if (r === a) { r = new VTab(); r.shift = a.shift; r.tail = a.tail; r.pack = a.pack; r.counted = a.counted; for (const [q, x] of a.m) r.m.set(q, x); }
    r.m.set(k, w);
  }
  return r;
}

// Interpreter tables are changed in place while a node runs, so every run works on its own copy (frozen parts are shared). Lost values
// remember where they came from.
function cloneTab(t, p, memo = new Map()) {
  const done = memo.get(t);
  if (done) return done;
  const r = new VTab();
  memo.set(t, r);
  r.shift = t.shift; r.tail = t.tail; r.pack = t.pack; r.counted = t.counted;
  for (const [k, v] of t.m) r.m.set(k, v instanceof VTab ? (v.frozen ? v : cloneTab(v, p, memo)) : v instanceof Dyn ? new Dyn(v.e, v.i) : v instanceof Lost ? new Lost(p) : v);
  return r;
}

// ---- names of tracked objects -----------------------------------------------------------------------------------------

// Info.h names the table or engine object a value refers to; State.H holds what is known about it. This is only right while every reference
// carries the name. Once a reference has lost it, the object can change unnoticed, and so can everything its fields lead to: they are given up.
const nameOf = v => (v instanceof Dyn ? v.i && v.i.h : v instanceof Info ? v.h : undefined) || undefined;

function giveUpObject(H, h) {
  const o = H.get(h);
  if (!o) return;
  H.delete(h);
  for (const v of o.f.values()) { const q = nameOf(v); if (q) giveUpObject(H, q); }
}

// names that references lose when what two paths know about a register, a field or an interpreter local is joined
function unnamed(v, w, out) {
  if (v === w) return;
  if (v instanceof VTab || w instanceof VTab) {
    if (v instanceof VTab && w instanceof VTab) for (const [k, x] of v.m) unnamed(x, w.m.get(k), out);
    return; // tables that differ are lost as a whole
  }
  if ((v instanceof Dyn || w instanceof Dyn) && !(v instanceof Dyn && w instanceof Dyn && eqE(v.e, w.e))) return; // so are locals
  const a = nameOf(v), b = nameOf(w);
  if (a === b) return;
  if (a) out.add(a);
  if (b) out.add(b);
}

// calls f with the name of every object v refers to, also from inside interpreter tables
function eachName(v, f, seen = null) {
  if (typeof v !== 'object' || v === UNK) return;
  if (!(v instanceof VTab)) { const h = nameOf(v); if (h) f(h); return; }
  if (seen === null) seen = new Set(); else if (seen.has(v)) return;
  seen.add(v);
  for (const x of v.m.values()) eachName(x, f, seen);
}

/** Names of the objects that the registers of a chunk of a state refer to. */
function namesIn(chunk) {
  let names = chunk[NAMES];
  if (names !== null) return names;
  chunk[NAMES] = names = [];
  for (let j = 0; j < CH; j++) eachName(chunk[j], h => names.push(h));
  return names;
}

// v with f applied to all knowledge in it; v itself when nothing changes
function mapInfo(v, f, memo = null) {
  if (typeof v !== 'object') return v;
  if (v instanceof Info) return f(v);
  if (v instanceof Dyn) { const i = v.i && f(v.i); return i === v.i ? v : new Dyn(v.e, i); }
  if (!(v instanceof VTab)) return v;
  if (memo !== null && memo.has(v)) return memo.get(v);
  let changes = false;
  eachInfo(v, i => { if (f(i) !== i) changes = true; });
  if (!changes) return v;
  const r = Object.assign(new VTab(), v, { m: new Map() });
  if (memo === null) memo = new Map();
  memo.set(v, r);
  for (const [k, x] of v.m) r.m.set(k, mapInfo(x, f, memo));
  return r;
}
function eachInfo(v, f, seen = null) {
  if (v instanceof Dyn) { if (v.i) f(v.i); return; }
  if (!(v instanceof VTab)) return;
  if (seen === null) seen = new Set(); else if (seen.has(v)) return;
  seen.add(v);
  for (const x of v.m.values()) eachInfo(x, f, seen);
}

module.exports = {
  SLOT, UPV, ARG, RES, CH, OUTSIDE, newChunk, copyChunk, State, same, sameStatic, sameCode, sameTail, meetReg, meetSlot, infoOf, cloneTab, keyOf,
  nameOf, giveUpObject, unnamed, eachName, namesIn, mapInfo, text,
};

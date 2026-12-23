'use strict';
// Values of the partial evaluator. A plain JS/runtime value (number, string, LuaTable, builtin...) is static: it is known now.
// Everything derived from Abs is only known in part: residual expressions, tables that exist only inside the interpreter, open value lists.
const RT = require('../../rt/runtime');
const { LuaFloat } = RT;

class Abs {}

// residual expression plus what is known about its value
class Dyn extends Abs { constructor(e, i) { super(); this.e = e; this.i = i || null; } }

// Knowledge about a value that is not known itself. Immutable.
//   truth  true/false when its truthiness is known        h   id of a tracked residual table / engine object
//   s      samples (see below)                            c   the closure it certainly is (Clo)
//   m      name of the method, when the value is a method of a tracked engine object
//   f      what the tests of the program say about it, a Fact (facts.js)
class Info {
  constructor(truth, h, s, c, m, f) { this.truth = truth; this.h = h; this.s = s; this.c = c; this.m = m; this.f = f || null; }
  // true when losing it cannot change any decision
  get bare() { return this.truth === undefined && !this.h && !this.c && !this.m; }
  withTruth(t) { return new Info(t, this.h, this.s, this.c, this.m, this.f); }
  withSamples(s) { return new Info(this.truth, this.h, s, this.c, this.m, this.f); }
  withFact(f) { return new Info(f && !f.open ? true : this.truth, this.h, this.s, this.c, this.m, f); } // numbers and texts are true
}
const UNK = new Info();          // register content without any knowledge (the residual register holds it)
const TRUTHY = new Info(true);
const FALSY = new Info(false);
// Value that differs between two paths and exists nowhere in the residual program (interpreter locals are not materialised while they are static).
// Nobody needed it so far; the first use separates the paths. `p`: the state components it was read from.
class Lost extends Abs { constructor(p) { super(); this.p = p; } }
const LOST = new Lost(null);

// table that exists only while the interpreter runs: argument lists, loop records, upvalue cells
//   tail, shift  list with an open end: the values of `tail` follow item number `shift`
//   pack         made as a list of values; counted: it has the number of its values in the field n, like the result of table.pack
let ids = 0;
class VTab extends Abs {
  constructor() {
    super();
    this.m = new Map(); this.tail = null; this.shift = 0; this.pack = false; this.counted = false; this.id = ++ids; this.home = undefined; this.at = null;
    this.origins = null; // key -> where a constant came from, see Machine.origins; in the list of captured values the numbers of its constants
  }
  get(k) { return this.m.get(k); }
  set(k, v) { if (v === undefined) this.m.delete(k); else this.m.set(k, v); }
}
class LinLen extends Abs { constructor(tail, add) { super(); this.tail = tail; this.add = add; } } // length of an open tail + add
// Fresh table of the interpreter with metamethods. Constants hide behind them: `setmetatable({}, {__pow = function(a, b) return b end}) ^ 1` is 1
class Operators extends Abs { constructor(meta) { super(); this.meta = meta; } }
// Loops over an open list run once for all of its values (open.js): the position `base` + j of the j-th value, and that value.
class EachPos extends Abs { constructor(tail, base) { super(); this.tail = tail; this.base = base; } }
class EachVal extends Abs { constructor(tail) { super(); this.tail = tail; } }
// content of the register where an open list starts; the registers behind it hold the rest of the list
class OpenRegs extends Abs { constructor(tail) { super(); this.tail = tail; } }
class RegFile extends Abs { constructor() { super(); this.id = ++ids; } }                            // the register table of the function
class UpRange extends Abs { constructor(i) { super(); this.i = i; } }                                 // storage behind upvalue i
class OpenList extends Abs { constructor(outer) { super(); this.outer = !!outer; } }                  // the interpreter's list of open upvalues (outer: list of lists)
class Cell extends Abs { constructor(r, open) { super(); this.r = r; this.open = open; } }            // the open cell of register r
// A prototype nobody knows (sealed.js) or a part of it. `whole`: the residual value of the prototype, `e`: that of the part. Its fields count as 0
// in comparisons and as empty lists, so that a closure instruction gets to its end without looking into it.
class Sealed extends Abs { constructor(whole, e) { super(); this.whole = whole; this.e = e; } }
class VClosure extends Abs { constructor(node, frame, unit) { super(); this.node = node; this.frame = frame; this.unit = unit; this.id = ++ids; } }
// driver of a for loop that runs in a coroutine; range: of a numeric loop, { limit, step } as far as they are constants (else null: in a variable)
class GenIter extends Abs { constructor(d, shape, range, skip = 0) { super(); this.d = d; this.shape = shape; this.range = range || null; this.skip = skip; } }
// a closure of an evaluated function; site: where it was created; node, visit: name of the node that did it, and at which of its visits; home: the
// function that created it and the register it was put into
class Clo {
  constructor(fn, ups, site, node, visit) {
    this.fn = fn; this.ups = ups; this.site = site; this.node = node; this.visit = visit; this.home = null;
  }
  /** The same closure when a register it captured holds another variable now. */
  away() { return new Clo(this.fn, this.ups, this.site + ' away', this.node, this.visit); }
}

// expression list value: known prefix + optional open tail {kind: 'va', from} | {kind: 'call', id}
class Multi { constructor(pre, tail) { this.pre = pre; this.tail = tail || null; } }
const NONE = new Multi([], null);

class PEError extends Error {}
// a helper of the interpreter calls itself without end
class Recursion extends PEError { constructor() { super('interpreter recursion'); } }
// control depends on a value that is not known: the interpreter local `name` would become `e`
class CtlDyn extends Error { constructor(name, e) { super('dynamic control: ' + name); this.name_ = name; this.e = e; } }

// thrown when the program certainly ends here (error(), endless loop of a crash function)
const STOP = { control: 'stop' };

const isStatic = v => !(v instanceof Abs);

// ---- expressions ----
const NIL = { t: 'nil' }, TRUE = { t: 'true' }, FALSE = { t: 'false' };
const REGS = Array.from({ length: 512 }, (_, i) => ({ t: 'reg', i }));
const reg = i => (i >= 0 && i < 512 && Number.isInteger(i)) ? REGS[i] : { t: 'reg', i };
// Hosts with an integer subtype know more numbers than JS (rt/value.js). Literals look like those of lang/parser.js: `fl` marks a float with an
// integral value (1.0), `i64` holds the digits of an integer that a double cannot represent.
const num = v => (typeof v === 'number' ? { t: 'num', v } : typeof v === 'bigint' ? { t: 'num', v: Number(v), i64: String(v) } : { t: 'num', v: v.v, fl: true });
const isNumber = v => typeof v === 'number' || typeof v === 'bigint' || v instanceof LuaFloat;
// t[1.0] is t[1]
const plainKey = k => (k instanceof LuaFloat ? k.v : k);
// Operators know the size of their tree (`n`): a helper that uses its argument several times would otherwise build trees of exponential size.
const size = e => (typeof e.n === 'number' ? e.n : 1); // the `n` of a variable is its name
const bin = (op, l, r) => ({ t: 'bin', op, l, r, n: 1 + size(l) + size(r) });
const un = (op, e) => ({ t: 'un', op, e, n: 1 + size(e) });
const index = (o, k) => ({ t: 'index', o, k, n: 1 + size(o) + size(k) });

const oids = new WeakMap();
const oid = o => { let i = oids.get(o); if (i === undefined) oids.set(o, i = ++ids); return i; };

function visit(e, f) {
  if (!e) return;
  f(e);
  switch (e.t) {
    case 'bin': visit(e.l, f); visit(e.r, f); break;
    case 'un': visit(e.e, f); break;
    case 'index': visit(e.o, f); visit(e.k, f); break;
    case 'call': visit(e.f, f); for (const x of e.a) visit(x, f); break;
    case 'table': for (const x of e.it) { visit(x.k, f); visit(x.v, f); } break;
    case 'ifexp': visit(e.c, f); visit(e.a, f); visit(e.b, f); break;
    case 'closure': for (const u of e.ups) if (u.kind === 'val') visit(u.e, f); break;
  }
}

function eqE(a, b) {
  if (a === b) return true;
  if (!a || !b || a.t !== b.t) return false;
  switch (a.t) {
    case 'nil': case 'true': case 'false': return true;
    case 'num': return Object.is(a.v, b.v) && a.fl === b.fl && a.i64 === b.i64;
    case 'global': case 'str': return Object.is(a.v, b.v);
    case 'reg': case 'param': return a.i === b.i;
    case 'var': return a.n === b.n;
    case 'up': return a.i === b.i && a.off === b.off;
    case 'res': return a.id === b.id && a.i === b.i;
    case 'mres': return a.id === b.id;
    case 'va': return a.from === b.from;
    case 'bin': return a.op === b.op && eqE(a.l, b.l) && eqE(a.r, b.r);
    case 'un': return a.op === b.op && eqE(a.e, b.e);
    case 'index': return eqE(a.o, b.o) && eqE(a.k, b.k);
    case 'taillen': return eqE(a.tail, b.tail);
    case 'tailidx': return a.i === b.i && eqE(a.tail, b.tail);
    case 'ifexp': return eqE(a.c, b.c) && eqE(a.a, b.a) && eqE(a.b, b.b);
    case 'object': return a.o === b.o;
  }
  return false;
}

// does evaluating e later give another value once register `r` / temporary `n` was written, or (heap) memory was changed?
function readsReg(e, r) { let hit = false; visit(e, x => { if (x.t === 'reg' && x.i === r) hit = true; }); return hit; }
function readsVar(e, n) { let hit = false; visit(e, x => { if (x.t === 'var' && x.n === n) hit = true; }); return hit; }
function readsHeap(e) { let hit = false; visit(e, x => { if (x.t === 'index' || (x.t === 'up' && !x.copy) || x.t === 'global') hit = true; }); return hit; }
// upvalues that hold a copy (`copy`) never change, those that refer to a register of the parent do
const FIXED = new Set(['param', 'res', 'num', 'str', 'nil', 'true', 'false']);
const fixed = e => FIXED.has(e.t) || (e.t === 'up' && e.copy === true);

// expressions that can only yield true values
function truthOf(e) {
  switch (e.t) {
    case 'nil': case 'false': return false;
    case 'true': case 'num': case 'str': case 'table': case 'closure': case 'object': case 'taillen': return true;
    case 'bin': return ['+', '-', '*', '/', '//', '%', '^', '..'].includes(e.op) ? true : undefined;
    case 'un': return e.op === 'not' ? undefined : true;
  }
  return undefined;
}

// ---- opaque constants ----
// An unknown number can carry 32 random samples (complementary pairs, negatives, fractions, some > 2^32). A result that agrees on all of them
// does not depend on the unknown and is folded: this solves k*x + k*~x and similar mixed boolean arithmetic. That is only true when the samples show
// what the operands can be. countrz(x) is 0 for every second number and seldom more than 3, so what is computed from it agrees by chance now and
// then, and a large script has thousands of formulas that hide a number behind such operations.
const NS = 32;
const mix = x => { x = Math.imul(x ^ x >>> 16, 0x45d9f3b); x = Math.imul(x ^ x >>> 16, 0x45d9f3b); return (x ^ x >>> 16) >>> 0; };
function freshSamples(a, b) {
  const h = mix(mix(a * 7919 + 13) ^ mix(b + 77)), s = [];
  for (let first = 0; s.length < NS; first += 7) {
    const u = i => mix(h + (first + i) * 104729);
    s.push(u(0), (~u(0)) >>> 0, u(1), (~u(1)) >>> 0, -(u(2) >>> 3) - 5,
      (u(3) >>> 2) + 0.3125, (u(4) >>> 20) + 0.71875, u(5) * 1024 + (u(6) & 1023));
  }
  return s;
}
/** Do these samples show what an operand can be? Either most of them differ, or it has a few values and each of them comes again and again. */
function isTelling(s) {
  const times = new Map();
  for (const x of s) times.set(x, (times.get(x) || 0) + 1);
  return times.size >= NS / 2 || (times.size > 1 && Math.min(...times.values()) > 2);
}
function agree(s) {
  const v = s[0];
  if (typeof v !== 'number' || v !== v) return false;
  for (let i = 1; i < NS; i++) if (s[i] !== v) return false;
  return true;
}

module.exports = {
  RT, Abs, Dyn, Info, UNK, TRUTHY, FALSY, Lost, LOST, VTab, LinLen, Operators, EachPos, EachVal, OpenRegs, RegFile, UpRange, OpenList, Cell, Sealed, VClosure, GenIter, Clo, Multi, NONE,
  PEError, Recursion, CtlDyn, STOP, isStatic, NIL, TRUE, FALSE, reg, num, isNumber, plainKey, size, bin, un, index, oid, visit, eqE, readsReg, readsVar, readsHeap, fixed, truthOf,
  NS, freshSamples, agree, isTelling,
};

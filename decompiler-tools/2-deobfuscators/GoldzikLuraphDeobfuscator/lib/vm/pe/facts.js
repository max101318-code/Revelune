'use strict';
// What the tests of the program say about values that are not known.
//
// The protection hides jumps behind numbers that only look as if they depended on the input. In front of `if n < 2^53 then` the value
// n // 2^56 can be anything, behind it (n = math.abs(..)) it is 0, and the interpreter goes on at 167 + n // 2^56. Or a branch repeats a
// question that was answered before: inside `if kind == "table" then` the test kind == "0" leads to code that does not exist.
//
// A Fact is part of the Info of a value: a number between lo and hi, `nan` when it may also be not a number, or exactly the text `is`, or
// some WORD, or something that has an ORDER. The residual program keeps its variable; a fact only decides branches and serves when the
// interpreter cannot go on without the number.
const RT = require('../../rt/runtime');
const { plainKey } = require('./values');

const WORD = Symbol('word'); // instead of `is`: what type(x) gives, a name whatever the host adds to the list of types
const ORDER = Symbol('order'); // it was less than something else: a number or a text, but not NaN, which `x == x` asks for
// A clock said it, so it is not nil. The protection asks for that with `y = not x`, which is NEVER true, and tests y. Programs say `tick() or 0`:
// a test of x itself stays.
const TIME = Symbol('time'), NEVER = Symbol('never');
class Fact {
  constructor(lo, hi, nan, is) { this.lo = lo; this.hi = hi; this.nan = nan; this.is = is; this.moved = 0; }
  get text() { return this.is !== undefined; }
  /** Does it leave tests of the value alone? */
  get open() { return this.is === TIME || this.is === NEVER; }
  /** The value itself when only one is possible, otherwise undefined. */
  get value() { return typeof this.is === 'symbol' ? undefined : this.text ? this.is : this.lo === this.hi && !this.nan ? this.lo : undefined; }
}
const text = s => new Fact(NaN, NaN, false, s);
const ORDERED = text(ORDER), TIMED = text(TIME), NOT_TIMED = text(NEVER);
const SOME_WORD = text(WORD), isWord = f => f.is === WORD || (typeof f.is === 'string' && /^[A-Za-z]\w*$/.test(f.is));
const span = (lo, hi, nan) => (lo !== lo || hi !== hi || (lo === -Infinity && hi === Infinity && nan) ? null : new Fact(lo, hi, nan));
const ANY = new Fact(-Infinity, Infinity, true); // some number

/** Fact about a constant, null for everything that is neither a number nor a text. */
function constant(v) {
  v = plainKey(v);
  if (typeof v === 'number') return v === v ? new Fact(v, v, false) : null;
  return typeof v === 'string' ? text(v) : null;
}

// ---- computing with facts -------------------------------------------------------------------------------------------------------------------

const corners = (f, a, b) => {
  const all = [f(a.lo, b.lo), f(a.lo, b.hi), f(a.hi, b.lo), f(a.hi, b.hi)];
  return all.some(x => x !== x) ? null : span(Math.min(...all), Math.max(...all), a.nan || b.nan);
};
// division by a constant only: a divisor around zero gives everything
const divided = (f, a, b) => (b.lo === b.hi && b.lo !== 0 && Math.abs(b.lo) !== Infinity ? corners(f, a, b) : null);

/** Fact about `a op b`, null when nothing is known. a, b: facts or null. */
function arithmetic(op, a, b) {
  if (!a || !b || a.text || b.text) return null;
  switch (op) {
    case '+': return corners((x, y) => x + y, a, b);
    case '-': return corners((x, y) => x - y, a, b);
    case '*': return corners((x, y) => x * y, a, b);
    case '/': return divided((x, y) => x / y, a, b);
    case '//': return divided((x, y) => Math.floor(x / y), a, b);
    case '%': {
      const m = b.value;
      if (m === undefined || m <= 0 || m === Infinity) return null;
      if (a.value !== undefined) return constant(RT.R.mod(a.value, m));
      return a.lo >= 0 && a.hi < m ? a : span(0, m, a.nan || a.lo === -Infinity || a.hi === Infinity);
    }
  }
  return null;
}
const negative = a => (a && !a.text ? span(-a.hi, -a.lo, a.nan) : null);
const LENGTH = span(0, Infinity, false); // of a text or a table: `if #s >= 0 then <program> else <junk> end`

const BITS32 = 4294967295;
const is32 = f => f && !f.text && !f.nan && f.lo >= 0 && f.hi <= BITS32;
const FUNCTIONS = {
  // an argument that is not a number is an error, so the result always is one
  'math.abs': a => { const x = a || ANY; return x.lo >= 0 ? x : span(x.hi <= 0 ? -x.hi : 0, Math.max(-x.lo, x.hi), x.nan); },
  'math.floor': a => a && span(Math.floor(a.lo), Math.floor(a.hi), a.nan),
  'math.ceil': a => a && span(Math.ceil(a.lo), Math.ceil(a.hi), a.nan),
  'bit32.band': (...list) => span(0, Math.min(BITS32, ...list.filter(is32).map(f => f.hi)), false),
  'string.len': () => span(0, Infinity, false),
  'math.random': (a, b) => (b === undefined ? a && drawn(1, a.hi) : a && b && drawn(a.lo, b.hi)), // one of 1 .. n, or of m .. n
};
// hosts cut the limits off to integers before they draw; an empty range is an error of the script
function drawn(lo, hi) { return lo <= hi ? span(Math.floor(lo), Math.ceil(hi), false) : null; }
// `if type(x) ~= "0" then <program> else <junk> end`
const TYPES = new Set(['type', 'typeof']);
const CLOCKS = new Set(['os.clock', 'os.time', 'tick', 'time', 'elapsedTime']); // with arguments os.time can fail
/** Fact about the result of a built-in function whose arguments have the facts A (null: nothing known). */
function result(name, f, A) {
  A = A.map(a => (a === ORDERED || (a && a.open) ? null : a));
  if (TYPES.has(name)) return A.length ? SOME_WORD : null;
  if (CLOCKS.has(name)) return A.length ? null : TIMED;
  if (A.length && A.every(a => a && !a.text && a.value !== undefined) && /^(bit32|math)\.(?!random|noise)/.test(name)) {
    try { return constant(f(...A.map(a => a.value))[0]); } catch (e) { if (!(e instanceof RT.LuaError)) throw e; return null; }
  }
  return FUNCTIONS[name] && A.length && !A.some(a => a && a.text) ? FUNCTIONS[name](...A) : null;
}

// ---- comparisons ----------------------------------------------------------------------------------------------------------------------------

const less = (a, b) => (a.lo >= b.hi ? false : a.hi < b.lo && !a.nan && !b.nan ? true : undefined);
const lessEqual = (a, b) => (a.lo > b.hi ? false : a.hi <= b.lo && !a.nan && !b.nan ? true : undefined);
function equal(a, b) {
  if (a === ORDERED || b === ORDERED || a.open || b.open) return undefined;
  if (a.is === WORD || b.is === WORD) return isWord(a) && isWord(b) ? undefined : false;
  if (a.text || b.text) return a.is === b.is && a.text === b.text;
  if (a.hi < b.lo || b.hi < a.lo) return false;
  return a.value !== undefined && a.value === b.value ? true : undefined;
}
/** true or false when the outcome of `a op b` is certain, undefined otherwise. */
function compare(op, a, b) {
  if (!a || !b) return undefined;
  if (op === '==') return equal(a, b);
  if (op === '~=') { const r = equal(a, b); return r === undefined ? r : !r; }
  if (a.text || b.text) return undefined;
  switch (op) {
    case '<': return less(a, b);
    case '<=': return lessEqual(a, b);
    case '>': return less(b, a);
    case '>=': return lessEqual(b, a);
  }
  return undefined;
}

const bits = new BigInt64Array(1), double = new Float64Array(bits.buffer);
// the neighbour of x among the numbers
function next(x, up) {
  if (x === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  if (Math.abs(x) === Infinity) return x;
  double[0] = x;
  bits[0] += (x > 0) === up ? 1n : -1n;
  return double[0];
}

const TURNED = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
const OPPOSITE = { '<': '>=', '<=': '>', '>': '<=', '>=': '<' };
/** What is known about x, so far `f`, after `x op c` came out as `outcome`. c: a constant. */
function learn(f, op, c, outcome) {
  c = plainKey(c);
  if (f === ORDERED && typeof c === 'number' && TURNED[op]) f = new Fact(-Infinity, Infinity, false);
  if (op === '==' || op === '~=') return outcome === (op === '==') ? constant(c) || f : f;
  if (typeof c !== 'number' || c !== c || !TURNED[op] || (f && f.text)) return f;
  if (!outcome) {
    if (!f || f.nan) return f; // not a number: every comparison is false
    op = OPPOSITE[op];
  }
  let { lo, hi } = f || ANY;
  switch (op) {
    case '<': hi = Math.min(hi, next(c, false)); break;
    case '<=': hi = Math.min(hi, c); break;
    case '>': lo = Math.max(lo, next(c, true)); break;
    case '>=': lo = Math.max(lo, c); break;
  }
  return lo <= hi ? new Fact(lo, hi, false) : f;
}

// ---- joining paths --------------------------------------------------------------------------------------------------------------------------

// A bound that keeps moving, in a loop, goes on to the next number the function compares something with, a few times, and then to one of the
// LIMITS: in `for i = 1, 5` the counter stays between 1 and 5, and no loop is evaluated once for every round.
const LIMITS = [BITS32, 2 ** 53, Infinity], MOVES = 4;
let marks = new Set([0]);
/** The function asks whether something is less or greater than the number x. */
function mark(x) { if (x === x) marks.add(x); }
/** Runs `work`, the evaluation of another function, with marks of its own. */
function within(work) {
  const before = marks;
  marks = new Set([0]);
  try { return work(); } finally { marks = before; }
}
function further(x, moved, up) {
  if (moved === 1) return x;
  let end = up ? LIMITS.find(m => m >= x) : x >= 0 ? 0 : -Infinity;
  if (moved < MOVES) for (const m of marks) if (up ? m >= x && m < end : m <= x && m > end) end = m;
  return end;
}
/** The fact that holds on both of two paths. The result is `a` itself when b says nothing less. */
function meet(a, b) {
  if (a === b || !a || !b) return a && b ? a : null;
  if (a.is === WORD || b.is === WORD) return isWord(a) && isWord(b) ? (a.is === WORD ? a : b) : null;
  if (a.text || b.text) return a.is === b.is && a.text === b.text ? a : null;
  const moved = a.moved + 1, nan = a.nan || b.nan;
  const lo = b.lo < a.lo ? further(b.lo, moved, false) : a.lo, hi = b.hi > a.hi ? further(b.hi, moved, true) : a.hi;
  if (lo === a.lo && hi === a.hi && nan === a.nan) return a;
  const f = span(lo, hi, nan);
  if (f) f.moved = moved;
  return f;
}

module.exports = { Fact, LENGTH, ORDERED, TIMED, NOT_TIMED, constant, arithmetic, negative, result, compare, learn, meet, mark, within, TURNED };

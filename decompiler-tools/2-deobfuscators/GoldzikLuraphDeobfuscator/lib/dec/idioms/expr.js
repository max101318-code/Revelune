'use strict';
// Simplification of expressions. What may be done depends on how the result is used:
//   VALUE  the exact value counts
//   TRUTH  only true or false counts (conditions, operands of "not")
//   OR     a false result is replaced anyway (left side of "or"), a true one counts
const { mapSub, eachSub, isConst, isMulti, isBool, isTruthy, isFalsy, same, effects, COMPARE } = require('../scope');

const VALUE = 0, TRUTH = 1, OR = 2;
const OPPOSITE = { '<': '>=', '>': '<=', '<=': '>', '>=': '<', '==': '~=', '~=': '==' };
const SWAPPED = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '==': '==', '~=': '~=' };

const TRUE = () => ({ t: 'true' });
const FALSE = () => ({ t: 'false' });
const not = e => ({ t: 'un', op: 'not', e });
const bin = (op, l, r) => ({ t: 'bin', op, l, r });

// A number (or text) that is certainly not NaN: only then is "not (a < b)" the same as "a >= b".
function isOrdered(e) {
  switch (e.t) {
    case 'num': return e.v === e.v;
    case 'str': return true;
    case 'un': return e.op === '#';
    case 'paren': return isOrdered(e.e);
    case 'call': return e.f.t === 'global' ? /^(tick|time)$/.test(e.f.v) : isLibraryCall(e, 'os', 'clock') || isLibraryCall(e, 'os', 'time');
  }
  return false;
}
const isLibraryCall = (e, lib, name) => e.f.t === 'index' && e.f.o.t === 'global' && e.f.o.v === lib && e.f.k.t === 'str' && e.f.k.v === name;

// Number of negations a reader has to undo.
function negations(e) {
  let n = 0;
  const go = x => {
    if ((x.t === 'un' && x.op === 'not') || (x.t === 'bin' && x.op === '~=' && x.r.t !== 'nil')) n++;
    eachSub(x, go);
  };
  go(e);
  return n;
}

/**
 * How hard the negations of a condition are to read. `not a or not b` is what people write instead of `not (a and b)`, also with some more
 * operands; but `not (a < b and c)` is easier than `not (a < b) or not c`.
 */
function strain(e) {
  if (e.t === 'paren') return strain(e.e);
  if (e.t === 'un' && e.op === 'not') {
    const x = e.e.t === 'paren' ? e.e.e : e.e;
    if (x.t !== 'bin') return 1 + strain(x);
    return isLogic(x) ? 2 + operands(x) / 2 + strain(x) : 2.5;
  }
  if (e.t !== 'bin') return 0;
  if (isLogic(e)) return [e.l, e.r].reduce((n, x) => n + strain(x) + (isLogic(x) && x.op !== e.op ? 0.5 : 0), 0);
  return e.op === '~=' && e.r.t !== 'nil' ? 0.5 : 0;
}
const isLogic = e => e.t === 'bin' && (e.op === 'and' || e.op === 'or');
const operands = e => (isLogic(e) ? operands(e.l) + operands(e.r) : 1);

// "not e" for conditions, without a leading "not" where possible.
function negate(e) {
  switch (e.t) {
    case 'true': return FALSE();
    case 'false': case 'nil': return TRUE();
    case 'num': case 'str': case 'func': case 'table': return effects(e) ? not(e) : FALSE();
    case 'paren': return isMulti(e.e) ? not(e.e) : negate(e.e);
    case 'un': if (e.op === 'not') return e.e; break;
    case 'bin':
      if (e.op === '==' || e.op === '~=' || e.isTurned || (COMPARE.has(e.op) && isOrdered(e.l) && isOrdered(e.r))) return bin(OPPOSITE[e.op], e.l, e.r);
      if (e.op === 'and' || e.op === 'or') {
        const pushed = bin(e.op === 'and' ? 'or' : 'and', negate(e.l), negate(e.r));
        if (strain(pushed) <= strain(not(e))) return pushed;
      }
      break;
  }
  return not(e);
}

// The result of an operator is one value, a call in its place could give any number of them.
const one = e => (isMulti(e) ? { t: 'paren', e } : e);

// Both operands of "and" / "or" and comparisons give booleans: then the value is as good as the truth.
const pushable = (e, use) => use === TRUTH || isBool(e);

function simplify(e, use = VALUE) {
  switch (e.t) {
    case 'nil': case 'true': case 'false': case 'num': case 'str': case 'vararg': case 'local_': case 'global': case 'raw': case 'func': return e;
    case 'paren': {
      const x = simplify(e.e, use);
      if (!isMulti(x)) return x;
      if (use === TRUTH) return x; // a condition looks at one value anyway
      e.e = x;
      return e;
    }
    case 'un': return e.op === 'not' ? simplifyNot(e, use) : unary(mapSub(e, x => simplify(x)));
    case 'bin': return binary(e, use);
    case 'ifexp': return conditional(e, use);
    case 'call': return call(mapSub(e, x => simplify(x)));
  }
  return mapSub(e, x => simplify(x));
}

// Engine types with components in single precision
const SINGLE = /^(?:Vector[23]|CFrame|Color3|UDim2?|NumberRange|(?:Number|Color)SequenceKeypoint|PhysicalProperties)$/;

// The shortest number that is the same one in single precision: the engine stores 543.8 as 543.7999877929688, and gives it back like that.
function shortest(v) {
  if (Number.isInteger(v) || Math.fround(v) !== v) return v;
  for (let digits = 1; digits < 10; digits++) {
    const short = Number(v.toPrecision(digits));
    if (Math.fround(short) === v) return short;
  }
  return v;
}

/**
 * A colour that the protector has stored as three numbers in single precision, as bytes: 57 / 255, 1 and 20 / 255 were Color3.fromRGB(57, 255, 20).
 * null when they are not that, or when nobody can tell: 0.2 is 51 / 255 as well, and whoever writes 0.376471 had a double.
 */
function bytesOf(a) {
  if (a.length !== 3 || a.some(x => x.t !== 'num' || Math.fround(x.v) !== x.v)) return null;
  const bytes = a.map(x => Math.round(x.v * 255)), isExact = a.every((x, i) => bytes[i] >= 0 && bytes[i] <= 255 && Math.fround(bytes[i] / 255) === x.v);
  return isExact && a.some(x => String(shortest(x.v)).length > 4) ? bytes.map((v, i) => ({ ...a[i], v })) : null;
}

function call(e) {
  const { f, a } = e;
  if (f.t === 'index' && f.o.t === 'global' && f.k.t === 'str' && f.k.v === 'new' && SINGLE.test(f.o.v)) {
    const bytes = f.o.v === 'Color3' ? bytesOf(a) : null;
    if (bytes) e.f = { ...f, k: { ...f.k, v: 'fromRGB' } };
    e.a = bytes || a.map(x => (x.t === 'num' ? { ...x, v: shortest(x.v) } : x));
    return e;
  }
  return isLibraryCall(e, 'table', 'unpack') || (f.t === 'global' && f.v === 'unpack') ? unpack(e) : e;
}

// `unpack(t, 1)` and `unpack(t, 1, #t)`: the values an argument has anyway, some VMs write them down
function unpack(e) {
  const { a } = e;
  if (a.length < 2 || a.length > 3) return e;
  if (a[1].t !== 'num' || a[1].v !== 1 || (a.length === 3 && !(a[2].t === 'un' && a[2].op === '#' && a[0].t === 'local_' && same(a[2].e, a[0])))) return e;
  a.length = 1;
  return e;
}

function unary(e) {
  if (e.op === '-' && e.e.t === 'num' && e.e.v !== 0 && !e.e.i64) return { ...e.e, v: -e.e.v };
  return e;
}

function simplifyNot(e, use) {
  const x = e.e = simplify(e.e, TRUTH);
  const r = negate(x);
  if (r.t === 'un' && r.op === 'not') return r.e.t === 'un' && r.e.op === 'not' ? simplify(r, use) : r;
  if (x.t === 'un' && x.op === 'not') return pushable(r, use) ? r : e; // not not x
  if (x.t !== 'bin' || x.op === '==' || x.op === '~=' || COMPARE.has(x.op)) return r;
  return pushable(r, use) ? simplify(r, use) : e;
}

function binary(e, use) {
  const { op } = e;
  if (op === 'and') {
    e.l = simplify(e.l, use === VALUE ? VALUE : TRUTH);
    e.r = simplify(e.r, use);
    if (isFalsy(e.l)) return e.l;
    if (isTruthy(e.l) && !effects(e.l)) return use === TRUTH ? e.r : one(e.r);
    if (e.r.t === 'true' && (use === TRUTH || isBool(e.l))) return e.l;
    if (use !== VALUE && isFalsy(e.r) && !effects(e.l)) return FALSE();
    if (e.l.t === 'local_' && same(e.l, e.r)) return e.l;
    return leftDeep(e);
  }
  if (op === 'or') {
    e.l = simplify(e.l, use === TRUTH ? TRUTH : OR);
    e.r = simplify(e.r, use);
    if (isFalsy(e.l)) return use === TRUTH ? e.r : one(e.r);
    if (isTruthy(e.l) && !effects(e.l)) return e.l;
    if (isFalsy(e.r) && (use !== VALUE || (e.r.t === 'false' && isBool(e.l)))) return e.l;
    if (use === TRUTH && isTruthy(e.r) && !effects(e.l) && !effects(e.r)) return TRUE();
    if (e.l.t === 'local_' && same(e.l, e.r)) return e.l;
    return leftDeep(e);
  }
  mapSub(e, x => simplify(x));
  if (op === '==' || op === '~=') return equality(e, use);
  if (COMPARE.has(op)) {
    if (isConst(e.l) && !isConst(e.r)) return { ...e, op: SWAPPED[op], l: e.r, r: e.l };
    if (e.l.t === 'num' && e.r.t === 'num') return compareNumbers(op, e.l.v, e.r.v) ? TRUE() : FALSE();
    return e;
  }
  return arithmetic(e);
}

// a and (b and c) reads (and prints) like (a and b) and c, which needs no parentheses
function leftDeep(e) {
  while (e.r.t === 'bin' && e.r.op === e.op) {
    const { r } = e;
    e = bin(e.op, leftDeep(bin(e.op, e.l, r.l)), r.r);
  }
  return e;
}

function equality(e, use) {
  let { l, r } = e;
  if (isConst(l) && !isConst(r)) [l, r] = [r, l];
  const positive = e.op === '==';
  if (isConst(l) && isConst(r)) {
    const equal = l.t === r.t && (l.t !== 'num' && l.t !== 'str' ? true : l.v === r.v);
    if (!l.i64 && !r.i64) return equal === positive ? TRUE() : FALSE();
  }
  if ((r.t === 'true' || r.t === 'false') && isBool(l)) return (r.t === 'true') === positive ? l : simplify(not(l), use);
  return bin(e.op, l, r);
}

const compareNumbers = (op, a, b) => (op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b);

// Only results that are exact integers in every Lua version are worked out.
function arithmetic(e) {
  const { op, l, r } = e;
  if (op === '..' && l.t === 'str' && r.t === 'str') return { t: 'str', v: l.v + r.v };
  if (l.t !== 'num' || r.t !== 'num' || l.fl || r.fl || l.i64 || r.i64 || !Number.isSafeInteger(l.v) || !Number.isSafeInteger(r.v)) return e;
  const v = op === '+' ? l.v + r.v : op === '-' ? l.v - r.v : op === '*' ? l.v * r.v : NaN;
  return Number.isSafeInteger(v) && !Object.is(v, -0) ? { t: 'num', v } : e;
}

function conditional(e, use) {
  e.c = simplify(e.c, TRUTH);
  e.a = simplify(e.a, use);
  e.b = simplify(e.b, use);
  const { c, a, b } = e;
  if (isTruthy(c) && !effects(c)) return use === TRUTH ? a : one(a);
  if (isFalsy(c)) return use === TRUTH ? b : one(b);
  if (pushable(c, use)) {
    if (a.t === 'true' && isFalsy(b)) return b.t === 'false' || use === TRUTH ? c : e;
    if (b.t === 'true' && a.t === 'false') return simplify(not(c), use);
  }
  if (c.t === 'local_' && same(c, a)) return simplify(bin('or', c, b), use);
  if (c.t === 'local_' && same(c, b)) return simplify(bin('and', c, a), use);
  if (c.t === 'un' && c.op === 'not') return simplify({ ...e, c: c.e, a: b, b: a }, use);
  return e;
}

const bare = e => (e.t === 'paren' ? bare(e.e) : e);
const onlyItem = e => (e.t === 'table' && e.it.length === 1 && !e.it[0].k ? bare(e.it[0].v) : null);

// (c and { a } or { b })[1] is Luau's `if c then a else b` for a compiler that does not know it: right even if a is false.
function choice(e) {
  if (e.t !== 'index' || e.k.t !== 'num' || e.k.v !== 1) return e;
  const o = bare(e.o);
  if (o.t !== 'bin' || o.op !== 'or' || o.l.t !== 'bin' || o.l.op !== 'and') return e;
  const a = onlyItem(o.l.r), b = onlyItem(o.r);
  return a && b ? { t: 'ifexp', c: o.l.l, a, b } : e;
}

// Rough printed length, to decide what still fits on a line. Functions and tables with many items count as too long.
function width(e) {
  switch (e.t) {
    case 'nil': return 3;
    case 'true': case 'false': case 'vararg': return 4;
    case 'num': return String(e.v).length;
    case 'str': return e.v.length + 2;
    case 'local_': return 8;
    case 'global': return e.v.length;
    case 'func': return e.body.length ? 200 : 14;
    case 'index': return width(e.o) + 1 + (e.k.t === 'str' ? e.k.v.length : width(e.k) + 1);
    case 'call': return width(e.f) + 2 + list(e.a);
    case 'method': return width(e.o) + e.name.length + 3 + list(e.a);
    case 'bin': return width(e.l) + width(e.r) + e.op.length + 2;
    case 'un': return width(e.e) + (e.op === 'not' ? 4 : 1);
    case 'paren': return width(e.e) + 2;
    case 'ifexp': return width(e.c) + width(e.a) + width(e.b) + 15;
    case 'table': return e.it.reduce((n, x) => n + 2 + width(x.v) + (x.k ? width(x.k) + 1 : 0), 2);
  }
  return 20;
}
const list = a => a.reduce((n, x) => n + width(x) + 2, 0);

// Number of operators and calls a reader has to keep in mind.
function weight(e) {
  let n = 0;
  const go = x => {
    if (x.t === 'bin' || x.t === 'call' || x.t === 'method' || x.t === 'ifexp' || x.t === 'func') n++;
    if (x.t === 'table') n += x.it.length ? 1 : 0;
    eachSub(x, go);
  };
  go(e);
  return n;
}

module.exports = { TRUTH, OPPOSITE, simplify, choice, negate, negations, strain, width, weight, not, bin, TRUE, FALSE };

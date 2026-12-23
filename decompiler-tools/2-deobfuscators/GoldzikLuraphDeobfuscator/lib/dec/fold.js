'use strict';
// Constant folding and algebra that is valid for every value the operands can have.
const { eachPlace, isConst, isMulti, isNumber, negated } = require('./code');
const { OPPOSITE } = require('./conditions');

const NIL = { t: 'nil' };
const bool = b => ({ t: b ? 'true' : 'false' });
const num = v => ({ t: 'num', v });

const ARITHMETIC = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a - Math.floor(a / b) * b,
};
const COMPARISON = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b };

/** Can this expression only be true or false? */
function isBoolean(e) {
  switch (e.t) {
    case 'true': case 'false': return true;
    case 'un': return e.op === 'not';
    case 'bin':
      if (e.op === 'and' || e.op === 'or') return isBoolean(e.l) && isBoolean(e.r);
      return ['==', '~=', '<', '>', '<=', '>='].includes(e.op);
  }
  return false;
}

/** Certainly neither nil nor false? */
function isTruthy(e) {
  switch (e.t) {
    case 'true': case 'num': case 'str': case 'table': case 'closure': case 'nargs': case 'count': return true;
    case 'v': return e.x.number;
    case 'un': return e.op === '#' || e.op === '-';
    case 'bin':
      if (e.op === 'and') return isTruthy(e.l) && isTruthy(e.r);
      if (e.op === 'or') return isTruthy(e.r) || isTruthy(e.l);
      return ['+', '-', '*', '/', '//', '%', '^', '..'].includes(e.op); // metamethods may return anything, but nobody returns nil here
  }
  return false;
}
const isFalsy = e => e.t === 'nil' || e.t === 'false';

/** Simplifies the top of an expression whose operands are simplified already. */
function foldTop(e) {
  if (e.t === 'un') {
    const x = e.e;
    if (e.op === 'not') {
      if (isConst(x)) return bool(isFalsy(x));
      if (x.t === 'bin' && OPPOSITE[x.op]) return { ...x, op: OPPOSITE[x.op] };
      if (x.t === 'un' && x.op === 'not' && isBoolean(x.e)) return x.e;
    }
    if (e.op === '-' && x.t === 'num' && (x.v !== 0 || x.fl)) return negated(x); // -0 is 0 where it is an integer
    if (e.op === '#' && x.t === 'str') return num(x.v.length);
    return e;
  }
  if (e.t !== 'bin') return e;
  const { l, r, op } = e;
  if (op === 'and' && isConst(l)) return isFalsy(l) ? l : r;
  if (op === 'or' && isConst(l)) return isFalsy(l) ? r : l;
  if (!isConst(l) || !isConst(r)) return e;
  if (op === '==' || op === '~=') return bool((l.t === r.t && l.v === r.v && l.i64 === r.i64) === (op === '=='));
  if (l.t === 'num' && r.t === 'num' && l.i64 === undefined && r.i64 === undefined) {
    if (ARITHMETIC[op] && isExact(op, l, r)) return num(ARITHMETIC[op](l.v, r.v));
    if (COMPARISON[op]) return bool(COMPARISON[op](l.v, r.v));
  }
  if (op === '..' && l.t === 'str' && r.t === 'str') return { t: 'str', v: l.v + r.v };
  return e;
}

// integers and floats are different types in Lua 5.3+: only fold what gives the same text everywhere
function isExact(op, l, r) {
  const a = l.v, b = r.v, isWhole = Number.isInteger(a) && Number.isInteger(b) && !l.fl && !r.fl;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (op === '/') return b !== 0 && !Number.isInteger(a / b);
  if (op === '%') return b !== 0 && isWhole;
  const v = ARITHMETIC[op](a, b);
  return Math.abs(v) < 2 ** 53 && !Object.is(v, -0) && (isWhole || !Number.isInteger(v));
}

/** Folds everything below h[k]. */
function fold(h, k) {
  eachPlace(h[k], fold);
  const e = foldTop(h[k]);
  if (e === h[k]) return;
  if (isMulti(e)) { // `nil or f()` is one value, f() at the end of a list any number of them
    if (Array.isArray(h) && k === h.length - 1) return;
    if (k === 'v' && h.t === undefined && !h.k) h.one = true; // item of a table
  }
  h[k] = e;
}

module.exports = { fold, isBoolean, isTruthy, isFalsy, NIL, num, bool, isNumber };

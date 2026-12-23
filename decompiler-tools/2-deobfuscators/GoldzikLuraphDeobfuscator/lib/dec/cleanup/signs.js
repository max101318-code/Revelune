'use strict';
/*
 * Structures that only Luraph's anti-tamper code has. None of them depends on constants of a build:
 *
 *   crash     while true do x = x + 749100 end                 hangs the script on purpose, sometimes after overwriting buffers
 *   mixer     x = (k * x + c) % 268435456                      state that every passed check changes
 *   log       n = n + 1; log[n] = byte % 256                   bytes of an integrity hash
 *   check     check(string.char, "char")                       is this builtin still the original one?
 *   negation  { [false] = true, [true] = false }               "not" without the operator
 *   notice    assert(debug, "... Please open a support ticket.")
 */
const { isTruthy, isFalsy, deepExpr, eachExpr, same, isNumber, ARITH } = require('../scope');

const isLocal = e => e.t === 'local_';
const NOTICE = /Please open a support ticket|debug library is required on Luau/;

// Arithmetic on variables and numbers, without calls.
function isSum(e) {
  if (isLocal(e) || e.t === 'num') return true;
  if (e.t === 'paren') return isSum(e.e);
  return e.t === 'bin' && ARITH.has(e.op) && isSum(e.l) && isSum(e.r);
}

/** An endless loop that only counts or scrambles memory. */
function isCrashLoop(s) {
  if (!((s.t === 'while' && isTruthy(s.c)) || (s.t === 'repeat' && isFalsy(s.c))) || !s.b.length) return false;
  return s.b.every(x => {
    if (x.t === 'compound') return isLocal(x.l) && isMath(x.r);
    if (x.t === 'call') return isMath(x.e);
    return (x.t === 'local' || (x.t === 'assign' && x.l.every(isLocal))) && x.r.every(isMath);
  });
}
// Arithmetic that may also use bit32 and buffer.
function isMath(e) {
  if (isLocal(e) || e.t === 'num') return true;
  if (e.t === 'paren') return isMath(e.e);
  if (e.t === 'bin') return ARITH.has(e.op) && isMath(e.l) && isMath(e.r);
  return e.t === 'call' && e.f.t === 'index' && e.f.o.t === 'global' && /^(bit32|buffer)$/.test(e.f.o.v) && e.a.every(isMath);
}

/** The variable a mixing statement changes, null for other statements. */
function mixed(s) {
  if (s.t !== 'assign' || s.l.length !== 1 || s.r.length !== 1 || !isLocal(s.l[0])) return null;
  const [x] = s.l, [e] = s.r;
  if (e.t !== 'bin' || e.op !== '%' || e.r.t !== 'num' || !isPowerOf2(e.r.v) || e.r.v < 65536) return null;
  const sum = e.l.t === 'paren' ? e.l.e : e.l;
  return sum.t === 'bin' && sum.op === '+' && isNumber(sum.r) && isSum(sum.l) ? x.b : null;
}
const isPowerOf2 = v => Number.isInteger(v) && Math.log2(v) % 1 === 0;

/** { log, count } for "log[n] = byte % 256" with a counter that has just been increased. */
function logged(s, before) {
  if (s.t !== 'assign' || s.l.length !== 1 || s.r.length !== 1 || s.l[0].t !== 'index') return null;
  const { o, k } = s.l[0], [v] = s.r;
  if (!isLocal(o) || !isLocal(k) || !(isLocal(v) || (v.t === 'bin' && v.op === '%' && v.r.t === 'num' && v.r.v === 256))) return null;
  const counts = x => (x.t === 'compound' && x.op === '+' && same(x.l, k) && isOne(x.r))
    || (x.t === 'assign' && x.l.length === 1 && same(x.l[0], k) && x.r[0].t === 'bin' && x.r[0].op === '+' && same(x.r[0].l, k) && isOne(x.r[0].r));
  return before.some(counts) ? { log: o.b, count: k.b } : null;
}
const isOne = e => e.t === 'num' && e.v === 1;

/** { [false] = true, [true] = false } */
function isNegation(e) {
  return e.t === 'table' && e.it.length === 2 && e.it.every(x => x.k && /^(true|false)$/.test(x.k.t) && /^(true|false)$/.test(x.v.t) && x.k.t !== x.v.t);
}

/** check(string.char, "char"): nameOf gives the dotted name of a builtin. */
function isCheck(e, nameOf) {
  if (e.t !== 'call' || e.a.length < 2) return false;
  for (let i = 0; i + 1 < e.a.length; i++) {
    const name = e.a[i + 1].t === 'str' && nameOf(e.a[i]);
    if (name && name.split('.').pop() === e.a[i + 1].v) return true;
  }
  return false;
}

function hasNotice(s) {
  let found = false;
  eachExpr(s, e => deepExpr(e, x => { if (x.t === 'str' && NOTICE.test(x.v)) found = true; }));
  return found;
}

module.exports = { isCrashLoop, mixed, logged, isNegation, isCheck, hasNotice, isSum };

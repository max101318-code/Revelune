'use strict';
// LuaJIT's bit library for numbers: results are signed 32 bit integers, fractions are rounded, shifts count modulo 32.
const A = require('../std/args');

/** Rounded half to even, then modulo 2^32. */
function tobit(v) {
  if (Number.isInteger(v)) return v | 0;
  const f = Math.floor(v), d = v - f;
  return (d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f) | 0;
}
const arg = (a, n) => tobit(A.number(a, n));

const fold = f => (...a) => {
  let r = arg(a, 1);
  for (let i = 2; i <= a.length; i++) r = f(r, arg(a, i));
  return [r];
};
const move = f => (...a) => [f(arg(a, 1), arg(a, 2) & 31) | 0];

function tohex(...a) {
  const x = arg(a, 1) >>> 0, wanted = a[1] === undefined ? 8 : arg(a, 2), n = Math.min(8, Math.abs(wanted));
  const text = n ? x.toString(16).padStart(8, '0').slice(-n) : '';
  return [wanted < 0 ? text.toUpperCase() : text];
}

module.exports = {
  tobit: (...a) => [arg(a, 1)],
  tohex,
  bnot: (...a) => [~arg(a, 1)],
  band: fold((x, y) => x & y),
  bor: fold((x, y) => x | y),
  bxor: fold((x, y) => x ^ y),
  lshift: move((x, n) => x << n),
  rshift: move((x, n) => x >>> n),
  arshift: move((x, n) => x >> n),
  rol: move((x, n) => (x << n) | (x >>> (32 - n) % 32)),
  ror: move((x, n) => (x >>> n) | (x << (32 - n) % 32)),
  bswap: (...a) => { const v = arg(a, 1); return [(v << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)]; },
};

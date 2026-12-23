'use strict';
// buffer library of Luau: exactly the 26 functions the game has.
const { LuaBuffer, libError } = require('../exec');
const A = require('./args');
const { NONE } = A;

const check = (b, at, size) => {
  if (at < 0 || at + size > b.u8.length) throw libError('buffer access out of bounds');
};

const reader = (method, size) => (...a) => {
  const b = A.buffer(a, 1);
  const at = A.integer(a, 2);
  check(b, at, size);
  return [b.dv[method](at, true)];
};

/** `wrap` converts the number argument to what is stored. */
const writer = (method, size, wrap) => (...a) => {
  const b = A.buffer(a, 1);
  const at = A.integer(a, 2);
  const v = wrap(a, 3);
  check(b, at, size);
  b.dv[method](at, v, true);
  return NONE;
};

const bytes = (b, from, to) => {
  let s = '';
  for (let i = from; i < to; i += 8192) s += String.fromCharCode(...b.u8.subarray(i, Math.min(to, i + 8192)));
  return s;
};

/** Position and width of readbits/writebits. */
function bits(a) {
  const b = A.buffer(a, 1);
  const at = A.number(a, 2);
  const n = A.integer(a, 3);
  if (at < 0) throw libError('buffer access out of bounds');
  if (n < 0 || n > 32) throw libError('bit count is out of range of [0; 32]');
  if (at + n > b.u8.length * 8) throw libError('buffer access out of bounds');
  return { b, at, n };
}

const functions = {
  create(...a) {
    const n = A.integer(a, 1);
    if (n < 0) throw A.argValueError(1, 'size');
    if (n > 1 << 30) throw libError('buffer size limit exceeded');
    return [new LuaBuffer(n)];
  },
  fromstring(...a) {
    const s = A.string(a, 1);
    const b = new LuaBuffer(s.length);
    if (s.length < 100) for (let i = 0; i < s.length; i++) b.u8[i] = s.charCodeAt(i);
    else Buffer.from(b.u8.buffer).latin1Write(s);
    return [b];
  },
  tostring(...a) {
    const b = A.buffer(a, 1);
    return [bytes(b, 0, b.u8.length)];
  },
  len: (...a) => [A.buffer(a, 1).u8.length],
  copy(...a) {
    const target = A.buffer(a, 1);
    const to = A.integer(a, 2);
    const source = A.buffer(a, 3);
    const from = A.optInteger(a, 4, 0);
    const n = A.optInteger(a, 5, source.u8.length - from);
    if (n < 0) throw libError('buffer access out of bounds');
    check(source, from, n);
    check(target, to, n);
    target.u8.set(source.u8.slice(from, from + n), to);
    return NONE;
  },
  fill(...a) {
    const b = A.buffer(a, 1);
    const at = A.integer(a, 2);
    const v = A.unsigned(a, 3);
    const n = A.optInteger(a, 4, b.u8.length - at);
    if (n < 0) throw libError('buffer access out of bounds');
    check(b, at, n);
    b.u8.fill(v & 255, at, at + n);
    return NONE;
  },
  readi8: reader('getInt8', 1),
  readu8: reader('getUint8', 1),
  readi16: reader('getInt16', 2),
  readu16: reader('getUint16', 2),
  readi32: reader('getInt32', 4),
  readu32: reader('getUint32', 4),
  readf32: reader('getFloat32', 4),
  readf64: reader('getFloat64', 8),
  writei8: writer('setUint8', 1, A.unsigned),
  writeu8: writer('setUint8', 1, A.unsigned),
  writei16: writer('setUint16', 2, A.unsigned),
  writeu16: writer('setUint16', 2, A.unsigned),
  writei32: writer('setUint32', 4, A.unsigned),
  writeu32: writer('setUint32', 4, A.unsigned),
  writef32: writer('setFloat32', 4, A.number),
  writef64: writer('setFloat64', 8, A.number),
  readstring(...a) {
    const b = A.buffer(a, 1);
    const at = A.integer(a, 2);
    const n = A.integer(a, 3);
    if (n < 0) throw A.argValueError(3, 'size');
    check(b, at, n);
    return [bytes(b, at, at + n)];
  },
  writestring(...a) {
    const b = A.buffer(a, 1);
    const at = A.integer(a, 2);
    const s = A.string(a, 3);
    const n = A.optInteger(a, 4, s.length);
    if (n < 0) throw A.argValueError(4, 'count');
    if (n > s.length) throw libError('string length overflow');
    check(b, at, n);
    for (let i = 0; i < n; i++) b.u8[at + i] = s.charCodeAt(i);
    return NONE;
  },
  readbits(...a) {
    const { b, at, n } = bits(a);
    let v = 0;
    for (let i = n - 1; i >= 0; i--) {
      const p = at + i;
      v = v * 2 + ((b.u8[Math.floor(p / 8)] >> (p % 8)) & 1);
    }
    return [v];
  },
  writebits(...a) {
    const { b, at, n } = bits(a);
    const v = A.unsigned(a, 4);
    for (let i = 0; i < n; i++) {
      const p = at + i;
      const byte = Math.floor(p / 8);
      const mask = 1 << (p % 8);
      if ((v >>> i) & 1) b.u8[byte] |= mask;
      else b.u8[byte] &= ~mask;
    }
    return NONE;
  },
};

const install = G => G.set('buffer', A.library(functions));

module.exports = { install };

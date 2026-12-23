// Not strict on purpose, see where.js.
// bit32 (Lua 5.2, Luau), bit (LuaJIT) and buffer (Luau)
const { LuaBuffer, Int64 } = require('../value');
const { NONE } = require('../support');

const HUGE = 2 ** 63;

// what the hosts' double -> unsigned conversion gives: truncated, modulo 2^32, 0 for everything outside of int64
const u32 = v => (v > -HUGE && v < HUGE ? v >>> 0 : 0);

function bit32(R, A) {
  const uint = (v, n, name, count) => u32(typeof v === 'number' ? v : A.num(v, n, name, count));
  const many = (name, args, start, f) => {
    let r = start;
    for (let i = 0; i < args.length; i++) r = f(r, uint(args[i], i + 1, name));
    return r >>> 0;
  };
  // the usual two operands without a detour; & | ^ truncate exactly like u32
  const lib = {
    band(a, b) {
      if (arguments.length === 2 && typeof a === 'number' && typeof b === 'number') return [(a & b) >>> 0];
      return [many('band', arguments, -1, (x, y) => x & y)];
    },
    bor(a, b) {
      if (arguments.length === 2 && typeof a === 'number' && typeof b === 'number') return [(a | b) >>> 0];
      return [many('bor', arguments, 0, (x, y) => x | y)];
    },
    bxor(a, b) {
      if (arguments.length === 2 && typeof a === 'number' && typeof b === 'number') return [(a ^ b) >>> 0];
      return [many('bxor', arguments, 0, (x, y) => x ^ y)];
    },
    btest(...a) { return [many('btest', a, -1, (x, y) => x & y) !== 0]; },
    bnot(a) { return [~uint(a, 1, 'bnot', arguments.length) >>> 0]; },
    lshift(a, n) { return [shift(uint(a, 1, 'lshift', arguments.length), A.int(n, 2, 'lshift', arguments.length))]; },
    rshift(a, n) { return [shift(uint(a, 1, 'rshift', arguments.length), -A.int(n, 2, 'rshift', arguments.length))]; },
    arshift(a, n) {
      const x = uint(a, 1, 'arshift', arguments.length), k = A.int(n, 2, 'arshift', arguments.length);
      return [k < 0 || x < 0x80000000 ? shift(x, -k) : ((x | 0) >> Math.min(k, 31)) >>> 0];
    },
    lrotate(a, n) { return [rotate(uint(a, 1, 'lrotate', arguments.length), A.int(n, 2, 'lrotate', arguments.length))]; },
    rrotate(a, n) { return [rotate(uint(a, 1, 'rrotate', arguments.length), -A.int(n, 2, 'rrotate', arguments.length))]; },
    extract(a, field, width) {
      const x = uint(a, 1, 'extract', arguments.length), [f, w] = fieldOf(field, width, 2, 'extract', arguments.length);
      return [w === 32 ? x : (x >>> f) & (2 ** w - 1)];
    },
    replace(a, v, field, width) {
      const x = uint(a, 1, 'replace', arguments.length), y = uint(v, 2, 'replace', arguments.length);
      const [f, w] = fieldOf(field, width, 3, 'replace', arguments.length), mask = w === 32 ? -1 : 2 ** w - 1;
      return [((x & ~(mask << f)) | ((y & mask) << f)) >>> 0];
    },
  };
  function shift(x, k) {
    if (k >= 32 || k <= -32) return 0;
    return k >= 0 ? (x << k) >>> 0 : x >>> -k;
  }
  function rotate(x, k) {
    k &= 31;
    return k === 0 ? x : ((x << k) | (x >>> (32 - k))) >>> 0;
  }
  function fieldOf(field, width, n, name, count) {
    const f = A.int(field, n, name, count), w = A.optInt(width, 1, n + 1, name);
    if (f < 0) throw A.argError(n, name, 'field cannot be negative');
    if (w <= 0) throw A.argError(n + 1, name, 'width must be positive');
    if (f + w > 32) throw R.fail('trying to access non-existent bits');
    return [f, w];
  }
  if (R.style.luau) {
    Object.assign(lib, {
      countlz(a) { return [Math.clz32(uint(a, 1, 'countlz', arguments.length))]; },
      countrz(a) { const x = uint(a, 1, 'countrz', arguments.length); return [x === 0 ? 32 : 31 - Math.clz32(x & -x)]; },
      byteswap(a) {
        const x = uint(a, 1, 'byteswap', arguments.length);
        return [((x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24)) >>> 0];
      },
    });
  }
  return lib;
}

// LuaJIT: signed results, fractions are rounded, 64 bit when an operand is a boxed integer
function bit(R, A) {
  const tobit = v => {
    if (!Number.isInteger(v)) { // round half to even
      const f = Math.floor(v), d = v - f;
      v = d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f;
    }
    return v | 0;
  };
  const arg = (v, n, name) => tobit(typeof v === 'number' ? v : A.num(v, n, name));
  const wide = args => args.some(x => x instanceof Int64);
  const big = x => (x instanceof Int64 ? x.v : BigInt(Math.trunc(x)));
  const box = (v, args) => new Int64(v, args.some(x => x instanceof Int64 && x.u));
  const fold = (name, f, g) => (...a) => {
    if (wide(a)) return [box(a.map(big).reduce(g), a)];
    let r = arg(a[0], 1, name);
    for (let i = 1; i < a.length; i++) r = f(r, arg(a[i], i + 1, name));
    return [r];
  };
  const move = (name, f, g) => (x, n) => {
    if (x instanceof Int64) return [box(g(x.v, BigInt(arg(n, 2, name) & 63)), [x])];
    return [f(arg(x, 1, name), arg(n, 2, name) & 31) | 0];
  };
  const U = v => BigInt.asUintN(64, v);
  return {
    tobit: x => [x instanceof Int64 ? Number(BigInt.asIntN(32, x.v)) : arg(x, 1, 'tobit')],
    tohex(x, n) {
      let k = n === undefined ? (x instanceof Int64 ? 16 : 8) : arg(n, 2, 'tohex');
      const upper = k < 0;
      k = Math.min(16, Math.abs(k));
      const s = (x instanceof Int64 ? U(x.v) : BigInt(arg(x, 1, 'tohex') >>> 0)).toString(16).padStart(k, '0').slice(-k);
      return [k === 0 ? '' : upper ? s.toUpperCase() : s];
    },
    bnot: x => [x instanceof Int64 ? box(~x.v, [x]) : ~arg(x, 1, 'bnot')],
    band: fold('band', (x, y) => x & y, (x, y) => x & y),
    bor: fold('bor', (x, y) => x | y, (x, y) => x | y),
    bxor: fold('bxor', (x, y) => x ^ y, (x, y) => x ^ y),
    lshift: move('lshift', (x, n) => x << n, (x, n) => x << n),
    rshift: move('rshift', (x, n) => x >>> n, (x, n) => U(x) >> n),
    arshift: move('arshift', (x, n) => x >> n, (x, n) => BigInt.asIntN(64, x) >> n),
    rol: move('rol', (x, n) => (x << n) | (x >>> (32 - n)), (x, n) => (x << n) | (U(x) >> (64n - n))),
    ror: move('ror', (x, n) => (x >>> n) | (x << (32 - n)), (x, n) => (U(x) >> n) | (x << (64n - n))),
    bswap: x => {
      if (x instanceof Int64) {
        let r = 0n;
        for (let i = 0n; i < 64n; i += 8n) r = (r << 8n) | ((x.v >> i) & 255n);
        return [box(r, [x])];
      }
      const v = arg(x, 1, 'bswap');
      return [(v << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)];
    },
  };
}

function buffer(R, A) {
  const outside = () => R.fail('buffer access out of bounds');
  // checked access of `size` bytes at offset o
  const reader = (name, size, method) => {
    const access = DataView.prototype[method];
    return function read(b, o) {
      const { dv } = A.buffer(b, 1, name, arguments.length);
      if (typeof o !== 'number' || (o | 0) !== o) o = A.int(o, 2, name, arguments.length);
      if (o < 0 || o + size > dv.byteLength) throw outside();
      return [access.call(dv, o, true)];
    };
  };
  const writer = (name, size, method, float) => {
    const access = DataView.prototype[method];
    return function write(b, o, v) {
      const { dv } = A.buffer(b, 1, name, arguments.length);
      if (typeof o !== 'number' || (o | 0) !== o) o = A.int(o, 2, name, arguments.length);
      if (typeof v !== 'number') v = A.num(v, 3, name, arguments.length);
      if (o < 0 || o + size > dv.byteLength) throw outside();
      access.call(dv, o, float ? v : u32(v), true);
      return NONE;
    };
  };
  const text = (u8, from, to) => Buffer.from(u8.buffer, from, to - from).toString('latin1');
  const bitRange = (b, at, count, name) => {
    A.buffer(b, 1, name);
    const o = A.num(at, 2, name), n = A.int(count, 3, name);
    if (n < 0 || n > 32) throw R.fail('bit count is out of range of [0; 32]');
    if (o < 0 || o + n > b.u8.length * 8) throw outside();
    return [Math.trunc(o), n];
  };
  return {
    create(size) {
      const n = A.int(size, 1, 'create', arguments.length);
      if (n < 0 || n > 2 ** 30) throw A.argError(1, 'create', 'size');
      return [new LuaBuffer(n)];
    },
    fromstring(s) {
      s = A.str(s, 1, 'fromstring', arguments.length);
      const b = new LuaBuffer(s.length);
      Buffer.from(b.u8.buffer).write(s, 'latin1');
      return [b];
    },
    tostring(b) { return [text(A.buffer(b, 1, 'tostring', arguments.length).u8, 0, b.u8.length)]; },
    len(b) { return [A.buffer(b, 1, 'len', arguments.length).u8.length]; },
    readi8: reader('readi8', 1, 'getInt8'),
    readu8: reader('readu8', 1, 'getUint8'),
    readi16: reader('readi16', 2, 'getInt16'),
    readu16: reader('readu16', 2, 'getUint16'),
    readi32: reader('readi32', 4, 'getInt32'),
    readu32: reader('readu32', 4, 'getUint32'),
    readf32: reader('readf32', 4, 'getFloat32'),
    readf64: reader('readf64', 8, 'getFloat64'),
    writei8: writer('writei8', 1, 'setInt8'),
    writeu8: writer('writeu8', 1, 'setUint8'),
    writei16: writer('writei16', 2, 'setInt16'),
    writeu16: writer('writeu16', 2, 'setUint16'),
    writei32: writer('writei32', 4, 'setInt32'),
    writeu32: writer('writeu32', 4, 'setUint32'),
    writef32: writer('writef32', 4, 'setFloat32', true),
    writef64: writer('writef64', 8, 'setFloat64', true),
    readstring(b, o, n) {
      const { u8 } = A.buffer(b, 1, 'readstring', arguments.length);
      o = A.int(o, 2, 'readstring', arguments.length);
      n = A.int(n, 3, 'readstring', arguments.length);
      if (n < 0) throw A.argError(3, 'readstring', 'size');
      if (o < 0 || o + n > u8.length) throw outside();
      return [text(u8, o, o + n)];
    },
    writestring(b, o, s, n) {
      const { u8 } = A.buffer(b, 1, 'writestring', arguments.length);
      o = A.int(o, 2, 'writestring', arguments.length);
      s = A.str(s, 3, 'writestring', arguments.length);
      n = A.optInt(n, s.length, 4, 'writestring');
      if (n < 0) throw A.argError(4, 'writestring', 'count');
      if (n > s.length) throw R.fail('string length overflow');
      if (o < 0 || o + n > u8.length) throw outside();
      Buffer.from(u8.buffer).write(s.slice(0, n), o, 'latin1');
      return NONE;
    },
    fill(b, o, v, n) {
      const { u8 } = A.buffer(b, 1, 'fill', arguments.length);
      o = A.int(o, 2, 'fill', arguments.length);
      v = A.num(v, 3, 'fill', arguments.length);
      n = A.optInt(n, u8.length - o, 4, 'fill');
      if (o < 0 || n < 0 || o + n > u8.length) throw outside();
      u8.fill(u32(v) & 255, o, o + n);
      return NONE;
    },
    copy(t, to, s, so, n) {
      A.buffer(t, 1, 'copy', arguments.length);
      to = A.int(to, 2, 'copy', arguments.length);
      A.buffer(s, 3, 'copy', arguments.length);
      so = A.optInt(so, 0, 4, 'copy');
      n = A.optInt(n, s.u8.length - so, 5, 'copy');
      if (n < 0 || so < 0 || to < 0 || so + n > s.u8.length || to + n > t.u8.length) throw outside();
      t.u8.set(s.u8.slice(so, so + n), to);
      return NONE;
    },
    readbits(b, at, count) {
      const [o, n] = bitRange(b, at, count, 'readbits');
      let v = 0;
      for (let i = 0; i < n; i++) { const p = o + i; v += ((b.u8[Math.floor(p / 8)] >> (p % 8)) & 1) * 2 ** i; }
      return [v];
    },
    writebits(b, at, count, value) {
      const [o, n] = bitRange(b, at, count, 'writebits'), v = u32(A.num(value, 4, 'writebits', arguments.length));
      for (let i = 0; i < n; i++) {
        const p = o + i, k = Math.floor(p / 8), mask = 1 << (p % 8);
        b.u8[k] = (v >>> i) & 1 ? b.u8[k] | mask : b.u8[k] & ~mask;
      }
      return NONE;
    },
  };
}

module.exports = { bit32, bit, buffer, u32 };

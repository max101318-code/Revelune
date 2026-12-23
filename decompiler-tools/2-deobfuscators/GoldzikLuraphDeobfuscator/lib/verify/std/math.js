'use strict';
// math and bit32 of Luau.
const { libError } = require('../exec');
const A = require('./args');
const { Pcg32 } = require('./pcg');
const { NONE } = A;

// ---- noise: Perlin's reference implementation with his permutation table ----
const PERM = [
  151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225, 140, 36, 103, 30, 69, 142, 8, 99, 37, 240, 21, 10, 23, 190, 6,
  148, 247, 120, 234, 75, 0, 26, 197, 62, 94, 252, 219, 203, 117, 35, 11, 32, 57, 177, 33, 88, 237, 149, 56, 87, 174, 20, 125, 136, 171,
  168, 68, 175, 74, 165, 71, 134, 139, 48, 27, 166, 77, 146, 158, 231, 83, 111, 229, 122, 60, 211, 133, 230, 220, 105, 92, 41, 55, 46,
  245, 40, 244, 102, 143, 54, 65, 25, 63, 161, 1, 216, 80, 73, 209, 76, 132, 187, 208, 89, 18, 169, 200, 196, 135, 130, 116, 188, 159,
  86, 164, 100, 109, 198, 173, 186, 3, 64, 52, 217, 226, 250, 124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212, 207, 206, 59, 227,
  47, 16, 58, 17, 182, 189, 28, 42, 223, 183, 170, 213, 119, 248, 152, 2, 44, 154, 163, 70, 221, 153, 101, 155, 167, 43, 172, 9, 129,
  22, 39, 253, 19, 98, 108, 110, 79, 113, 224, 232, 178, 185, 112, 104, 218, 246, 97, 228, 251, 34, 242, 193, 238, 210, 144, 12, 191,
  179, 162, 241, 81, 51, 145, 235, 249, 14, 239, 107, 49, 192, 214, 31, 181, 199, 106, 157, 184, 84, 204, 176, 115, 121, 50, 45, 127, 4,
  150, 254, 138, 236, 205, 93, 222, 114, 67, 29, 24, 72, 243, 141, 128, 195, 78, 66, 215, 61, 156, 180,
];
const GRAD = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1], [1, 1, 0], [0, -1, 1], [-1, 1, 0], [0, -1, -1],
];
const F32 = Math.fround;

function noise(x, y, z) {
  const fade = t => F32(t * t * t * F32(t * F32(t * 6 - 15) + 10));
  const mix = (t, a, b) => F32(a + F32(t * F32(b - a)));
  const perm = i => PERM[i & 255];
  const [fx, fy, fz] = [x, y, z].map(Math.floor);
  const [xf, yf, zf] = [F32(x - fx), F32(y - fy), F32(z - fz)];
  const [xi, yi, zi] = [fx & 255, fy & 255, fz & 255];
  const grad = (h, a, b, c) => {
    const g = GRAD[h & 15];
    return F32(g[0] * a + g[1] * b + g[2] * c);
  };
  const a = perm(xi) + yi;
  const b = perm(xi + 1) + yi;
  const [aa, ab, ba, bb] = [perm(a) + zi, perm(a + 1) + zi, perm(b) + zi, perm(b + 1) + zi];
  const [u, v, w] = [fade(xf), fade(yf), fade(zf)];
  const la = mix(u, grad(perm(aa), xf, yf, zf), grad(perm(ba), xf - 1, yf, zf));
  const lb = mix(u, grad(perm(ab), xf, yf - 1, zf), grad(perm(bb), xf - 1, yf - 1, zf));
  const lc = mix(u, grad(perm(aa + 1), xf, yf, zf - 1), grad(perm(ba + 1), xf - 1, yf, zf - 1));
  const ld = mix(u, grad(perm(ab + 1), xf, yf - 1, zf - 1), grad(perm(bb + 1), xf - 1, yf - 1, zf - 1));
  return mix(w, mix(v, la, lb), mix(v, lc, ld));
}

// ---- math.random ----

/**
 * Before math.randomseed the game's sequence is unpredictable, so any will do here. Each call pattern gets its own sequence: the
 * protected original draws numbers of its own, which must not shift those the user's code sees.
 */
class RandomSource {
  constructor() { this.restart(); }

  restart() {
    this.seeded = null;
    this.streams = new Map();
  }

  stream(key) {
    if (this.seeded) return this.seeded;
    let g = this.streams.get(key);
    if (!g) {
      let h = 14695981039346656037n;
      for (const c of key) h = BigInt.asUintN(64, (h ^ BigInt(c.charCodeAt(0))) * 1099511628211n);
      g = new Pcg32(h);
      this.streams.set(key, g);
    }
    return g;
  }
}

function random(source) {
  return (...a) => {
    const g = source.stream(a.join(','));
    if (a.length === 0) return [g.float()];
    if (a.length === 1) {
      const u = A.integer(a, 1);
      if (u < 1) throw A.argValueError(1, 'interval is empty');
      return [g.range(1, u)];
    }
    if (a.length === 2) {
      const l = A.integer(a, 1);
      const u = A.integer(a, 2);
      if (l > u) throw A.argValueError(2, 'interval is empty');
      if (u - l >= 4294967295) throw A.argValueError(2, 'interval is too large');
      return [g.range(l, u)];
    }
    throw libError('wrong number of arguments');
  };
}

function frexp(v) {
  if (v === 0 || !Number.isFinite(v)) return [v, 0];
  let e = Math.max(-1023, Math.floor(Math.log2(Math.abs(v))) + 1);
  let m = v * 2 ** -e;
  for (; Math.abs(m) < 0.5; e--) m *= 2;
  for (; Math.abs(m) >= 1; e++) m /= 2;
  return [m, e];
}

const unary = f => (...a) => {
  if (a.length === 1 && typeof a[0] === 'number') return [f(a[0])];
  return [f(A.number(a, 1))];
};

function extremum(better) {
  return (...a) => {
    let m = A.number(a, 1);
    for (let i = 2; i <= a.length; i++) {
      const v = A.number(a, i);
      if (better(v, m)) m = v;
    }
    return [m];
  };
}

const DEG = Math.PI / 180;

const math = {
  pi: Math.PI,
  huge: Infinity,
  abs: unary(Math.abs),
  acos: unary(Math.acos),
  asin: unary(Math.asin),
  atan: unary(Math.atan),
  ceil: unary(Math.ceil),
  cos: unary(Math.cos),
  cosh: unary(Math.cosh),
  deg: unary(x => x / DEG),
  exp: unary(Math.exp),
  floor: unary(Math.floor),
  log10: unary(Math.log10),
  rad: unary(x => x * DEG),
  sin: unary(Math.sin),
  sinh: unary(Math.sinh),
  sqrt: unary(Math.sqrt),
  tan: unary(Math.tan),
  tanh: unary(Math.tanh),
  sign: unary(v => (v > 0 ? 1 : v < 0 ? -1 : 0)),
  round: unary(v => {
    const t = Math.trunc(v);
    return Math.abs(v - t) >= 0.5 ? t + Math.sign(v) : t;
  }),
  isnan: unary(v => v !== v),
  isinf: unary(v => v === Infinity || v === -Infinity),
  isfinite: unary(v => Number.isFinite(v)),
  atan2: (...a) => [Math.atan2(A.number(a, 1), A.number(a, 2))],
  fmod: (...a) => [A.number(a, 1) % A.number(a, 2)],
  pow: (...a) => [Math.pow(A.number(a, 1), A.number(a, 2))],
  ldexp: (...a) => [A.number(a, 1) * 2 ** A.integer(a, 2)],
  frexp: (...a) => frexp(A.number(a, 1)),
  modf(...a) {
    const v = A.number(a, 1);
    const n = Math.trunc(v);
    return [n, Number.isFinite(v) ? v - n : v !== v ? v : 0];
  },
  log(...a) {
    const x = A.number(a, 1);
    if (a[1] === undefined) return [Math.log(x)];
    const base = A.number(a, 2);
    if (base === 2) return [Math.log2(x)];
    if (base === 10) return [Math.log10(x)];
    return [Math.log(x) / Math.log(base)];
  },
  max: extremum((v, m) => v > m),
  min: extremum((v, m) => v < m),
  clamp(...a) {
    const [v, min, max] = [A.number(a, 1), A.number(a, 2), A.number(a, 3)];
    if (!(min <= max)) throw A.argValueError(3, 'max must be greater than or equal to min');
    return [v < min ? min : v > max ? max : v];
  },
  lerp(...a) {
    const [x, y, t] = [A.number(a, 1), A.number(a, 2), A.number(a, 3)];
    return [t === 1 ? y : x + (y - x) * t];
  },
  map(...a) {
    const [x, inMin, inMax, outMin, outMax] = [1, 2, 3, 4, 5].map(i => A.number(a, i));
    return [outMin + (x - inMin) * (outMax - outMin) / (inMax - inMin)];
  },
  noise: (...a) => [noise(F32(A.number(a, 1)), F32(A.optNumber(a, 2, 0)), F32(A.optNumber(a, 3, 0)))],
};

// ---- bit32 ----

/** Folds all arguments with a 32 bit operation. */
function fold(f, start) {
  return (...a) => {
    if (a.length === 2 && typeof a[0] === 'number' && typeof a[1] === 'number') return [f(a[0], a[1]) >>> 0];
    let r = start;
    for (let i = 1; i <= a.length; i++) r = f(r, A.unsigned(a, i));
    return [r >>> 0];
  };
}

const shiftLeft = (n, by) => (by <= -32 || by >= 32 ? 0 : by >= 0 ? (n << by) >>> 0 : n >>> -by);
const rotate = (n, by) => {
  by &= 31;
  return by === 0 ? n : ((n << by) | (n >>> (32 - by))) >>> 0;
};

/** Checks field and width of extract/replace (positions w and w + 1); returns the mask. */
function field(a, n) {
  const f = A.integer(a, n);
  const w = A.optInteger(a, n + 1, 1);
  if (f < 0) throw A.argValueError(n, 'field cannot be negative');
  if (w < 1) throw A.argValueError(n + 1, 'width must be positive');
  if (f + w > 32) throw libError('trying to access non-existent bits');
  return { f, mask: w === 32 ? 0xffffffff : 2 ** w - 1 };
}

const bit32 = {
  band: fold((x, y) => x & y, -1),
  bor: fold((x, y) => x | y, 0),
  bxor: fold((x, y) => x ^ y, 0),
  btest: (...a) => [bit32.band(...a)[0] !== 0],
  bnot: (...a) => [~A.unsigned(a, 1) >>> 0],
  lshift: (...a) => [shiftLeft(A.unsigned(a, 1), A.integer(a, 2))],
  rshift: (...a) => [shiftLeft(A.unsigned(a, 1), -A.integer(a, 2))],
  arshift(...a) {
    const n = A.unsigned(a, 1);
    const by = A.integer(a, 2);
    if (by < 0) return [shiftLeft(n, -by)];
    return [((n | 0) >> Math.min(by, 31)) >>> 0];
  },
  lrotate: (...a) => [rotate(A.unsigned(a, 1), A.integer(a, 2))],
  rrotate: (...a) => [rotate(A.unsigned(a, 1), -A.integer(a, 2))],
  extract(...a) {
    const n = A.unsigned(a, 1);
    const { f, mask } = field(a, 2);
    return [((n >>> f) & mask) >>> 0];
  },
  replace(...a) {
    const n = A.unsigned(a, 1);
    const v = A.unsigned(a, 2);
    const { f, mask } = field(a, 3);
    return [((n & ~(mask << f)) | ((v & mask) << f)) >>> 0];
  },
  countlz: (...a) => [Math.clz32(A.unsigned(a, 1))],
  countrz(...a) {
    const n = A.unsigned(a, 1);
    return [n === 0 ? 32 : 31 - Math.clz32(n & -n)];
  },
  byteswap(...a) {
    const n = A.unsigned(a, 1);
    return [((n << 24) | ((n & 0xff00) << 8) | ((n >>> 8) & 0xff00) | (n >>> 24)) >>> 0];
  },
};

function install(G) {
  const source = new RandomSource();
  G.random = source; // for the host
  const lib = A.library({
    ...math,
    random: random(source),
    randomseed(...a) {
      source.seeded = new Pcg32(BigInt(A.integer(a, 1)));
      return NONE;
    },
  });
  G.set('math', lib);
  G.set('bit32', A.library(bit32));
}

module.exports = { install, noise };

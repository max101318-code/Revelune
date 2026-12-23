// Not strict on purpose, see where.js.
// math library
const { LuaFloat } = require('../value');

const TWO32 = 4294967296, M64 = (1n << 64n) - 1n;

// Luau's generator: PCG32 with a fixed increment
class Pcg32 {
  constructor(seed) { this.seed(seed); }

  seed(n) {
    this.state = 0n;
    this.next();
    this.state = (this.state + BigInt.asUintN(64, BigInt(n))) & M64;
    this.next();
  }
  next() {
    const old = this.state;
    this.state = (old * 6364136223846793005n + 105n | 1n) & M64;
    const x = Number(((old >> 18n) ^ old) >> 27n & 0xffffffffn), r = Number(old >> 59n);
    return ((x >>> r) | (x << (-r & 31))) >>> 0;
  }
  double() { const low = this.next(), high = this.next(); return (high * TWO32 + low) / 2 ** 64; }
  below(range) { return Math.floor(this.next() * range / TWO32); } // range <= 2^32
}

// Perlin noise in single precision, as Luau's math.noise computes it
const PERM = [
  151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225, 140, 36, 103, 30, 69, 142, 8, 99, 37, 240, 21, 10, 23, 190, 6, 148,
  247, 120, 234, 75, 0, 26, 197, 62, 94, 252, 219, 203, 117, 35, 11, 32, 57, 177, 33, 88, 237, 149, 56, 87, 174, 20, 125, 136, 171, 168, 68,
  175, 74, 165, 71, 134, 139, 48, 27, 166, 77, 146, 158, 231, 83, 111, 229, 122, 60, 211, 133, 230, 220, 105, 92, 41, 55, 46, 245, 40, 244,
  102, 143, 54, 65, 25, 63, 161, 1, 216, 80, 73, 209, 76, 132, 187, 208, 89, 18, 169, 200, 196, 135, 130, 116, 188, 159, 86, 164, 100, 109,
  198, 173, 186, 3, 64, 52, 217, 226, 250, 124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212, 207, 206, 59, 227, 47, 16, 58, 17, 182, 189,
  28, 42, 223, 183, 170, 213, 119, 248, 152, 2, 44, 154, 163, 70, 221, 153, 101, 155, 167, 43, 172, 9, 129, 22, 39, 253, 19, 98, 108, 110, 79,
  113, 224, 232, 178, 185, 112, 104, 218, 246, 97, 228, 251, 34, 242, 193, 238, 210, 144, 12, 191, 179, 162, 241, 81, 51, 145, 235, 249, 14,
  239, 107, 49, 192, 214, 31, 181, 199, 106, 157, 184, 84, 204, 176, 115, 121, 50, 45, 127, 4, 150, 254, 138, 236, 205, 93, 222, 114, 67, 29,
  24, 72, 243, 141, 128, 195, 78, 66, 215, 61, 156, 180];
const GRADIENTS = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1], [1, 1, 0], [0, -1, 1], [-1, 1, 0], [0, -1, -1]];
const f32 = Math.fround;
function noise(x, y, z) {
  x = f32(x);
  y = f32(y);
  z = f32(z);
  const fade = t => f32(f32(f32(t * t) * t) * f32(f32(t * f32(f32(t * 6) - 15)) + 10));
  const lerp = (t, a, b) => f32(a + f32(t * f32(b - a)));
  const grad = (h, a, b, c) => { const g = GRADIENTS[h & 15]; return f32(f32(f32(g[0] * a) + f32(g[1] * b)) + f32(g[2] * c)); };
  const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z), xi = xf & 255, yi = yf & 255, zi = zf & 255;
  x = f32(x - xf);
  y = f32(y - yf);
  z = f32(z - zf);
  const u = fade(x), v = fade(y), w = fade(z), p = i => PERM[i & 255];
  const a = (p(xi) + yi) & 255, aa = (p(a) + zi) & 255, ab = (p(a + 1) + zi) & 255;
  const b = (p(xi + 1) + yi) & 255, ba = (p(b) + zi) & 255, bb = (p(b + 1) + zi) & 255;
  const x1 = f32(x - 1), y1 = f32(y - 1), z1 = f32(z - 1);
  const la = lerp(u, grad(p(aa), x, y, z), grad(p(ba), x1, y, z)), lb = lerp(u, grad(p(ab), x, y1, z), grad(p(bb), x1, y1, z));
  const la1 = lerp(u, grad(p(aa + 1), x, y, z1), grad(p(ba + 1), x1, y, z1)), lb1 = lerp(u, grad(p(ab + 1), x, y1, z1), grad(p(bb + 1), x1, y1, z1));
  return lerp(w, lerp(v, la, lb), lerp(v, la1, lb1));
}

function frexp(x) {
  if (x === 0 || !Number.isFinite(x)) return [x, 0];
  let e = Math.max(-1023, Math.floor(Math.log2(Math.abs(x))) + 1), m = x * 2 ** -e;
  while (Math.abs(m) < 0.5) { m *= 2; e--; }
  while (Math.abs(m) >= 1) { m /= 2; e++; }
  return [m, e];
}
const ldexp = (m, e) => { // in two steps: 2^e alone may overflow
  e = Math.max(-2200, Math.min(2200, Math.trunc(e)));
  const half = Math.trunc(e / 2);
  return m * 2 ** half * 2 ** (e - half);
};

module.exports = (R, A) => {
  const { style, toFloat, less, isInt } = R;
  const { luau, version, floats, jit } = style;
  const real = floats ? toFloat : v => v; // result that is a float even if it is integral
  const lib = {};
  const unary = (name, f) => { lib[name] = function math1(x) { return [real(f(typeof x === 'number' ? x : A.num(x, 1, name, arguments.length)))]; }; };
  for (const name of ['sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'exp']) unary(name, Math[name]);
  if (luau || version < 5.3) for (const name of ['sinh', 'cosh', 'tanh', 'log10']) unary(name, Math[name]);
  unary('deg', luau || version < 5.3 ? x => x / (Math.PI / 180) : x => x * (180 / Math.PI));
  unary('rad', x => x * (Math.PI / 180));
  lib.atan = version >= 5.3 && !luau ? (y, x) => [real(Math.atan2(A.num(y, 1, 'atan'), A.optNum(x, 1, 2, 'atan')))] : y => [Math.atan(A.num(y, 1, 'atan', 1))];
  const rounding = (name, f) => {
    lib[name] = function round1(x) {
      if (floats && isInt(x)) return [x];
      const v = f(typeof x === 'number' ? x : A.num(x, 1, name, arguments.length));
      return [floats && !Number.isFinite(v) ? v : floats ? v + 0 : v];
    };
  };
  rounding('floor', Math.floor);
  rounding('ceil', Math.ceil);
  lib.abs = function abs(x) {
    if (typeof x === 'number') return [floats && x === -(2 ** 63) ? x : Math.abs(x)]; // the smallest integer has no opposite
    if (typeof x === 'bigint') return [R.fromBig(x < 0n ? -x : x)];
    const v = Math.abs(A.num(x, 1, 'abs', arguments.length));
    return [x instanceof LuaFloat ? real(v) : v];
  };
  const extreme = (name, better) => {
    lib[name] = (...a) => {
      if (!a.length) A.num(undefined, 1, name, 0);
      let r = floats ? a[0] : A.num(a[0], 1, name);
      for (let i = 1; i < a.length; i++) {
        const v = floats ? a[i] : A.num(a[i], i + 1, name);
        if (better(v, r)) r = v;
      }
      return [r];
    };
  };
  extreme('max', (v, r) => less(r, v));
  extreme('min', (v, r) => less(v, r));
  lib.fmod = (a, b) => {
    const x = A.num(a, 1, 'fmod'), y = A.num(b, 2, 'fmod');
    if (floats && isInt(a) && isInt(b)) {
      if (y === 0) throw A.argError(2, 'fmod', 'zero');
      return [x % y + 0];
    }
    return [real(x % y)];
  };
  lib.modf = x => {
    x = A.num(x, 1, 'modf', 1);
    const whole = Math.trunc(x), rest = Number.isFinite(x) ? x - whole : x !== x ? x : 0;
    return [real(whole), real(rest)];
  };
  lib.log = (x, base) => {
    x = A.num(x, 1, 'log', 1);
    if (base === undefined || (version < 5.2 && !luau && !jit)) return [real(Math.log(x))];
    base = A.num(base, 2, 'log');
    return [real(base === 2 ? Math.log2(x) : base === 10 ? Math.log10(x) : Math.log(x) / Math.log(base))];
  };
  if (luau || version < 5.3) {
    lib.pow = (x, y) => [R.pow(A.num(x, 1, 'pow'), A.num(y, 2, 'pow'))];
    lib.atan2 = (y, x) => [Math.atan2(A.num(y, 1, 'atan2'), A.num(x, 2, 'atan2'))];
    lib.frexp = x => frexp(A.num(x, 1, 'frexp', 1));
    lib.ldexp = (m, e) => [ldexp(A.num(m, 1, 'ldexp'), A.int(e, 2, 'ldexp'))];
  }
  if (!luau && version < 5.2) lib.mod = lib.fmod;

  // ---- random numbers: reproducible, the same sequence in every run ----
  const generator = new Pcg32(0);
  lib.randomseed = seed => { generator.seed(seed === undefined ? 0 : Math.trunc(A.num(seed, 1, 'randomseed')) || 0); return []; };
  lib.random = (low, high) => {
    if (low === undefined) return [generator.double()];
    let a = 1, b = A.int(low, 1, 'random');
    if (high === undefined) { if (b < 1) throw A.argError(1, 'random', 'interval is empty'); } else {
      a = b;
      b = A.int(high, 2, 'random');
      if (a > b) throw A.argError(2, 'random', 'interval is empty');
    }
    const range = b - a + 1;
    return [range > TWO32 ? a + Math.floor(generator.double() * range) : a + generator.below(range)];
  };
  lib.random.impure = lib.randomseed.impure = true;

  if (luau) {
    lib.clamp = (v, low, high) => {
      v = A.num(v, 1, 'clamp');
      low = A.num(low, 2, 'clamp');
      high = A.num(high, 3, 'clamp');
      if (!(low <= high)) throw A.argError(3, 'clamp', 'max must be greater than or equal to min');
      const r = v < low ? low : v;
      return [r > high ? high : r];
    };
    lib.sign = v => { v = A.num(v, 1, 'sign', 1); return [v > 0 ? 1 : v < 0 ? -1 : 0]; };
    lib.round = v => {
      v = A.num(v, 1, 'round', 1);
      const t = Math.trunc(v);
      return [Math.abs(v - t) >= 0.5 ? t + Math.sign(v) : t];
    };
    lib.noise = (x, y, z) => [noise(A.num(x, 1, 'noise'), A.optNum(y, 0, 2, 'noise'), A.optNum(z, 0, 3, 'noise'))];
    lib.lerp = (a, b, t) => { a = A.num(a, 1, 'lerp'); b = A.num(b, 2, 'lerp'); t = A.num(t, 3, 'lerp'); return [t === 1 ? b : a + (b - a) * t]; };
    lib.map = (x, a, b, c, d) => {
      [x, a, b, c, d] = [x, a, b, c, d].map((v, i) => A.num(v, i + 1, 'map'));
      return [c + (x - a) * (d - c) / (b - a)];
    };
    lib.isnan = x => [Number.isNaN(A.num(x, 1, 'isnan'))];
    lib.isinf = x => [Math.abs(A.num(x, 1, 'isinf')) === Infinity];
    lib.isfinite = x => [Number.isFinite(A.num(x, 1, 'isfinite'))];
  }
  if (version >= 5.3 && !luau) {
    lib.type = v => {
      if (R.type(v) !== 'number') { A.any(v, 1, 'type', v === undefined ? 0 : 1); return [undefined]; }
      return [isInt(v) ? 'integer' : 'float'];
    };
    lib.tointeger = v => {
      if (typeof v === 'string') v = version >= 5.4 ? R.readNumber(v) : undefined;
      if (isInt(v)) return [v];
      return [v instanceof LuaFloat && Math.abs(v.v) < 2 ** 63 ? R.fromBig(BigInt(v.v)) : undefined];
    };
    lib.ult = (a, b) => [BigInt.asUintN(64, BigInt(A.int(a, 1, 'ult'))) < BigInt.asUintN(64, BigInt(A.int(b, 2, 'ult')))];
  }
  const constants = { pi: Math.PI, huge: Infinity };
  if (version >= 5.3 && !luau) { constants.maxinteger = 9223372036854775807n; constants.mininteger = -(2 ** 63); }
  if (luau) Object.assign(constants, { nan: NaN, e: Math.E, phi: (1 + Math.sqrt(5)) / 2, sqrt2: Math.SQRT2, tau: 2 * Math.PI });
  return { functions: lib, constants };
};
module.exports.Pcg32 = Pcg32;
module.exports.noise = noise;

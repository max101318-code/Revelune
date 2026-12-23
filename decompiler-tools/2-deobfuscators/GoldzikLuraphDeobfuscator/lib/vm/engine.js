'use strict';
// Model of the Roblox engine values Luraph derives opaque keys from. Immutable values are `Ctor` objects ({name: 'Vector3.new', a: [...]}).
//
// Path2D follows the engine in float32: a handle that is 0 px is left out (cubic / quadratic / linear segment), power basis with Horner,
// GetLength is adaptive bisection, the ArcLength variants integrate du/ds with 32 RK4 steps. The float32 evaluation order and the
// generator behind Random were published by caomod2077/Deobfuscator-Luraph-V15 (MIT); this is an independent implementation.
const RT = require('../rt/runtime');
const { Ctor } = RT;
const f = Math.fround;
const n = v => (typeof v === 'number' ? v : 0);

// ---- vectors, dimensions, colours --------------------------------------------------------------------------------------

const vec3 = (x, y, z) => new Ctor('Vector3.new', [f(x), f(y), f(z)]);
const vec2 = (x, y) => new Ctor('Vector2.new', [f(x), f(y)]);
const udim = (s, o) => new Ctor('UDim.new', [f(s), o]);
const udim2 = u => new Ctor('UDim2.new', u);

const kind = v => (v instanceof Ctor ? v.name.split('.')[0] : null);
const xyz = v => (/^(Vector3|vector)\.(new|create)$/.test(v.name) ? [f(n(v.a[0])), f(n(v.a[1])), f(n(v.a[2]))] : null);
const xy = v => (v.name === 'Vector2.new' ? [f(n(v.a[0])), f(n(v.a[1]))] : null);

// [scale x, offset x, scale y, offset y] of any UDim2
function parts(u) {
  if (!(u instanceof Ctor)) return [0, 0, 0, 0];
  const a = u.a;
  switch (u.name) {
    case 'UDim2.new':
      if (a[0] instanceof Ctor || a[1] instanceof Ctor) return [0, 1].flatMap(i => (a[i] instanceof Ctor ? [f(n(a[i].a[0])), n(a[i].a[1])] : [0, 0]));
      return [f(n(a[0])), n(a[1]), f(n(a[2])), n(a[3])];
    case 'UDim2.fromOffset': return [0, n(a[0]), 0, n(a[1])];
    case 'UDim2.fromScale': return [f(n(a[0])), 0, f(n(a[1])), 0];
  }
  return [0, 0, 0, 0];
}

const AXES = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const NORMALS = { Right: [1, 0, 0], Top: [0, 1, 0], Back: [0, 0, 1], Left: [-1, 0, 0], Bottom: [0, -1, 0], Front: [0, 0, -1] };
const CONSTANTS = {
  'Vector3.zero': vec3(0, 0, 0), 'Vector3.one': vec3(1, 1, 1), 'Vector3.xAxis': vec3(1, 0, 0), 'Vector3.yAxis': vec3(0, 1, 0), 'Vector3.zAxis': vec3(0, 0, 1),
  'Vector2.zero': vec2(0, 0), 'Vector2.one': vec2(1, 1), 'Vector2.xAxis': vec2(1, 0), 'Vector2.yAxis': vec2(0, 1),
  'vector.zero': vec3(0, 0, 0), 'vector.one': vec3(1, 1, 1),
};
// Vector3.FromAxis(Enum.Axis.X), Vector3.FromNormalId(Enum.NormalId.Top); `item` is the last part of the enum's name
function fromEnum(fn, item) {
  const v = fn === 'Vector3.FromAxis' ? AXES[item] || NORMALS[item] : NORMALS[item];
  return v ? vec3(...v) : undefined;
}

const length3 = v => f(Math.sqrt(f(f(f(v[0] * v[0]) + f(v[1] * v[1])) + f(v[2] * v[2]))));
const length2 = v => f(Math.sqrt(f(f(v[0] * v[0]) + f(v[1] * v[1]))));
const FIELDS = { Vector3: ['X', 'Y', 'Z'], vector: ['X', 'Y', 'Z'], Vector2: ['X', 'Y'], Color3: ['R', 'G', 'B'], UDim: ['Scale', 'Offset'] };

// field of an immutable engine value, undefined when it is not modelled
function field(o, k) {
  const c = kind(o), a = o.a, key = String(k);
  if (FIELDS[c] && /\.(new|create)$/.test(o.name)) {
    const i = FIELDS[c].findIndex(x => x === key || (c !== 'Color3' && x.toLowerCase() === key));
    if (i >= 0) return c === 'UDim' && i === 1 ? n(a[1]) : f(n(a[i]));
  }
  if (c === 'Color3' && o.name === 'Color3.fromRGB') { const i = FIELDS.Color3.indexOf(key); if (i >= 0) return f(n(a[i]) / 255); }
  const v3 = c === 'Vector3' || c === 'vector' ? xyz(o) : null, v2 = c === 'Vector2' ? xy(o) : null;
  if (key === 'Magnitude') { if (v3) return length3(v3); if (v2) return length2(v2); }
  if (key === 'Unit' && (v3 || v2)) { const v = v3 || v2, l = v3 ? length3(v3) : length2(v2); return v3 ? vec3(...v.map(x => f(x / l))) : vec2(...v.map(x => f(x / l))); }
  if (c === 'UDim2') {
    const u = parts(o);
    if (key === 'X' || key === 'Width') return udim(u[0], u[1]);
    if (key === 'Y' || key === 'Height') return udim(u[2], u[3]);
  }
  if (o.name === 'Rect.new') {
    const r = a[0] instanceof Ctor ? [...xy(a[0]), ...xy(a[1])] : a.map(x => f(n(x)));
    switch (key) { case 'Min': return vec2(r[0], r[1]); case 'Max': return vec2(r[2], r[3]); case 'Width': return f(r[2] - r[0]); case 'Height': return f(r[3] - r[1]); }
  }
  if (o.name === 'Path2DControlPoint.new') {
    const i = ['Position', 'LeftTangent', 'RightTangent'].indexOf(key);
    if (i >= 0) return a[i] || udim2([0, 0, 0, 0]);
  }
  return undefined;
}

const OPS = { '+': (a, b) => f(a + b), '-': (a, b) => f(a - b), '*': (a, b) => f(a * b), '/': (a, b) => f(a / b), '//': (a, b) => f(Math.floor(a / b)) };
// arithmetic with engine values, undefined when it is not modelled
function arithmetic(op, a, b) {
  const ka = kind(a), kb = kind(b), g = OPS[op];
  if (!g) return undefined;
  for (const [cls, get, make] of [[/^(Vector3|vector)$/, xyz, vec3], [/^Vector2$/, xy, vec2]]) {
    const va = ka && cls.test(ka) ? get(a) : typeof a === 'number' ? 0 : null, vb = kb && cls.test(kb) ? get(b) : typeof b === 'number' ? 0 : null;
    if (va === null || vb === null || (!va && !vb)) continue;
    if ((op === '+' || op === '-') && (!va || !vb)) return undefined;
    return make(...(va || vb).map((_, i) => g(va ? va[i] : f(a), vb ? vb[i] : f(b))));
  }
  if (ka === 'UDim2' && kb === 'UDim2' && (op === '+' || op === '-')) { const p = parts(a), q = parts(b); return udim2(p.map((x, i) => (i & 1 ? (op === '+' ? x + q[i] : x - q[i]) : g(x, q[i])))); }
  if (ka === 'UDim' && kb === 'UDim' && (op === '+' || op === '-')) return udim(g(f(n(a.a[0])), f(n(b.a[0]))), op === '+' ? n(a.a[1]) + n(b.a[1]) : n(a.a[1]) - n(b.a[1]));
  return undefined;
}

// type() and typeof() of a value
const typeName = (v, fn) => (fn === 'type' ? (/^(Vector3|vector)$/.test(kind(v)) ? 'vector' : 'userdata') : kind(v) === 'vector' ? 'Vector3' : kind(v));

// ---- Path2D -----------------------------------------------------------------------------------------------------------

const px = (u, W, H) => { const [sx, ox, sy, oy] = parts(u); return [f(f(sx * W) + ox), f(f(sy * H) + oy)]; };

// control points of one segment -> per axis [c0, c1, c2, c3]
function coeffs(p) {
  const m = p.length;
  const axis = j => {
    const v = p.map(q => q[j]);
    if (m === 2) return [v[0], f(v[1] - v[0])];
    const c2 = f(f(v[0] - f(v[1] * 2)) + v[2]);
    if (m === 3) return [v[0], f(f(v[1] - v[0]) * 2), c2];
    return [v[0], f(f(v[1] - v[0]) * 3), f(c2 * 3), f(f(f(v[3] - v[0]) + f(v[1] * 3)) - f(v[2] * 3))];
  };
  return { m, ax: [axis(0), axis(1)], len: undefined };
}

function segments(pts, size) {
  const [W, H] = px(size, 0, 0), segs = [];
  const P = pts.map(c => ({ p: px(c.a[0], W, H), l: px(c.a[1], W, H), r: px(c.a[2], W, H) }));
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1], s = [a.p];
    if (a.r[0] || a.r[1]) s.push([f(a.p[0] + a.r[0]), f(a.p[1] + a.r[1])]);
    if (b.l[0] || b.l[1]) s.push([f(b.p[0] + b.l[0]), f(b.p[1] + b.l[1])]);
    s.push(b.p); segs.push(coeffs(s));
  }
  return { segs, W, H };
}

// B(u) - P0
const rel = (c, u) => c.ax.map(k => {
  if (c.m === 2) return f(k[1] * u);
  if (c.m === 3) return f(f(k[1] + f(k[2] * u)) * u);
  return f(f(k[1] + f(f(k[2] + f(k[3] * u)) * u)) * u);
});
const position = (c, u) => rel(c, u).map((x, j) => f(c.ax[j][0] + x));
const tangent = (c, u) => c.ax.map(k => {
  if (c.m === 2) return k[1];
  if (c.m === 3) return f(k[1] + f(k[2] * f(u * 2)));
  return f(k[1] + f(u * f(f(k[2] * 2) + f(k[3] * f(3 * u)))));
});
const dist = (a, b) => { const x = f(b[0] - a[0]), y = f(b[1] - a[1]); return f(Math.sqrt(f(f(x * x) + f(y * y)))); };
const TOLERANCE = f(1e-5);

function segmentLength(c) {
  if (c.len !== undefined) return c.len;
  const rec = (t0, t1, a, b, d) => {
    const tm = f(f(t0 + t1) * 0.5), m = rel(c, tm), chord = dist(a, b), two = f(dist(a, m) + dist(m, b));
    return d >= 30 || f(two - chord) < TOLERANCE ? two : f(rec(t0, tm, a, m, d + 1) + rec(tm, t1, m, b, d + 1));
  };
  return c.len = rec(0, 1, rel(c, 0), rel(c, 1), 0);
}
const pathLength = (pts, size) => segments(pts, size).segs.reduce((t, c) => f(t + segmentLength(c)), 0);

// parameter u at arc length s
function arcU(c, s) {
  const d2 = c.ax.map(k => f(k[2] * 2)), d3 = c.ax.map(k => (c.m === 4 ? f(k[3] * 3) : 0));
  const speed = u => {
    const d = c.ax.map((k, j) => (c.m === 3 ? f(k[1] + f(d2[j] * u)) : f(k[1] + f(u * f(d2[j] + f(u * d3[j]))))));
    return Math.sqrt(f(f(d[0] * d[0]) + f(d[1] * d[1])));
  };
  const h = f(s / 32);
  let u = 0;
  for (let i = 0; i < 32; i++) {
    const k1 = f(h / f(speed(u))), k2 = f(h / f(speed(f(u + f(k1 * 0.5))))), k3 = f(h / f(speed(f(u + f(k2 * 0.5))))), k4 = f(h / f(speed(f(u + k3))));
    u = f(u + f(f(f(k1 + f(2 * f(k2 + k3))) + k4) * f(1 / 6)));
  }
  return u;
}

function locate(segs, t, arc) {
  t = Math.min(Math.max(f(t), 0), 1);
  if (!arc) { const x = f(t * segs.length), k = Math.min(Math.floor(x), segs.length - 1); return [segs[k], f(x - k)]; }
  let s = f(t * segs.reduce((q, c) => f(q + segmentLength(c)), 0));
  for (const c of segs) { if (s <= segmentLength(c)) return [c, c.m === 2 ? f(s / c.len) : arcU(c, s)]; s = f(s - c.len); }
  return [segs[0], 0];
}

// Path2D:GetPositionOnCurve(t) and its variants
function curve(m, pts, size, t) {
  const { segs, W, H } = segments(pts, size), [c, u] = locate(segs, t, /ArcLength$/.test(m));
  if (/^GetPosition/.test(m)) { const [x, y] = position(c, u); return udim2([f(x / W), 0, f(y / H), 0]); }
  return new Ctor('Vector2.new', tangent(c, u));
}

// ---- Random -----------------------------------------------------------------------------------------------------------

const MASK = (1n << 64n) - 1n, MUL = 6364136223846793005n, INC = 105n; // PCG32, XSH-RR
const step = s => (s * MUL + INC) & MASK;

// The state is a hexadecimal string so that it can be compared and stored like any other constant.
class Rng {
  constructor(state) { this.s = BigInt('0x' + state); }
  static seed(v) { const s = Number.isFinite(v) && Math.abs(v) < 2 ** 53 ? BigInt(Math.floor(v)) & MASK : v !== v ? 1n << 63n : 0n; return new Rng(step((step(0n) + s) & MASK).toString(16)); }
  get state() { return this.s.toString(16); }
  word() {
    const s = this.s, x = Number(((s ^ (s >> 18n)) >> 27n) & 0xffffffffn), r = Number(s >> 59n);
    this.s = step(s);
    return ((x >>> r) | (x << ((32 - r) & 31))) >>> 0;
  }
  scaled(range) { return Number((BigInt(this.word()) * BigInt(range)) >> 32n); }
  NextNumber(a, b) {
    const lo = this.word(), hi = this.word(), u = hi * 2 ** -32 + lo * 2 ** -64;
    if (a === undefined) return u;
    if (a > b) [a, b] = [b, a];
    return a + (b - a) * u;
  }
  NextInteger(a, b) {
    a = Math.floor(a); b = Math.floor(b);
    if (a > b) [a, b] = [b, a];
    const range = b - a + 1;
    if (range <= 4294967294) return a + this.scaled(range);
    const lo = BigInt(this.word()), hi = BigInt(this.word());
    return a + Number((((hi << 32n) | lo) * (BigInt(range) & MASK)) >> 64n);
  }
  NextUnitVector() {
    const lo = this.word(), hi = this.word(), z = f(f(2 * f(hi * 2 ** -32)) - 1), r = f(Math.sqrt(f(1 - f(z * z)))), th = f(f(2 * Math.PI) * f(lo * 2 ** -32));
    return vec3(f(r * f(Math.cos(th))), f(r * f(Math.sin(th))), z);
  }
  // order in which Shuffle leaves the indices 1..n
  shuffled(count) {
    const p = Array.from({ length: count }, (_, i) => i + 1);
    for (let i = count; i >= 2; i--) { const j = 1 + this.scaled(i); [p[i - 1], p[j - 1]] = [p[j - 1], p[i - 1]]; }
    return p;
  }
}

const METHODS = {
  Path2D: ['SetControlPoints', 'GetLength', 'Destroy', 'GetPositionOnCurve', 'GetPositionOnCurveArcLength', 'GetTangentOnCurve', 'GetTangentOnCurveArcLength',
    'GetControlPoints', 'GetControlPoint', 'GetMaxControlPoints'],
  Random: ['NextNumber', 'NextInteger', 'NextUnitVector', 'Shuffle', 'Clone'],
};
const hasMethod = (cls, k) => (METHODS[cls] ? METHODS[cls].includes(k) : k === 'Destroy');

module.exports = { field, arithmetic, typeName, fromEnum, CONSTANTS, pathLength, curve, Rng, hasMethod, vec3 };

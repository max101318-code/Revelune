'use strict';
// Roblox's value types. Numbers are 32 bit floats as in the engine; texts and rounding were checked against published Studio output.
const E = require('../exec');
const A = require('../std/args');
const { Pcg32 } = require('../std/pcg');
const { Value, arg, f32, g6, g9 } = require('./value');
const { LuaTable, LuaVector, LuaError, vector, vectorType, native, libError, tname } = E;

const V0 = vector(0, 0, 0);
const { sqrt, sin, cos, atan2, asin, acos, abs, PI } = Math;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const toInt32 = A.toInt;

// ---- Vector3 (Luau's native vector) -----------------------------------------------------------------------------------------------

const dot = (a, b) => f32(f32(f32(a.x * b.x) + f32(a.y * b.y)) + f32(a.z * b.z));
const cross = (a, b) => vector(f32(a.y * b.z) - f32(a.z * b.y), f32(a.z * b.x) - f32(a.x * b.z), f32(a.x * b.y) - f32(a.y * b.x));
const magnitude = v => f32(sqrt(dot(v, v)));
const unit = v => {
  const s = f32(1 / f32(sqrt(dot(v, v))));
  return vector(v.x * s, v.y * s, v.z * s);
};
const map3 = (f, a, b) => vector(f(a.x, b && b.x), f(a.y, b && b.y), f(a.z, b && b.z));
const plus = (a, b) => map3((x, y) => x + y, a, b);
const minus = (a, b) => map3((x, y) => x - y, a, b);
const times = (a, s) => vector(a.x * s, a.y * s, a.z * s);
const lerp3 = (a, b, t) => map3((x, y) => x + f32(f32(y - x) * t), a, b);

/** Relative comparison of the FuzzyEq methods. */
const fuzzy = (a, b, eps) => a === b || abs(a - b) <= (abs(a) + 1) * eps;

const signOf = x => (x > 0 ? 1 : x < 0 ? -1 : 0);

const VECTOR_FIELDS = {
  Magnitude: magnitude, magnitude, Unit: unit, unit,
};
const VECTOR_METHODS = {
  Dot: (v, a) => [dot(v, arg(a, 2, 'Vector3'))],
  Cross: (v, a) => [cross(v, arg(a, 2, 'Vector3'))],
  Lerp: (v, a) => [lerp3(v, arg(a, 2, 'Vector3'), f32(arg(a, 3, 'number')))],
  FuzzyEq(v, a) {
    const o = arg(a, 2, 'Vector3');
    const eps = arg(a, 3, 'number', 1e-5);
    return [fuzzy(v.x, o.x, eps) && fuzzy(v.y, o.y, eps) && fuzzy(v.z, o.z, eps)];
  },
  Angle(v, a) {
    const o = arg(a, 2, 'Vector3');
    const c = cross(v, o);
    const angle = f32(atan2(magnitude(c), dot(v, o)));
    return [a[2] !== undefined && dot(c, arg(a, 3, 'Vector3')) < 0 ? -angle : angle];
  },
  Min: (v, a) => [a.slice(1).reduce((r, _, i) => map3(Math.min, r, arg(a, i + 2, 'Vector3')), v)],
  Max: (v, a) => [a.slice(1).reduce((r, _, i) => map3(Math.max, r, arg(a, i + 2, 'Vector3')), v)],
  Abs: v => [map3(abs, v)],
  Ceil: v => [map3(Math.ceil, v)],
  Floor: v => [map3(Math.floor, v)],
  Sign: v => [map3(signOf, v)],
};
for (const k of ['Dot', 'Cross', 'Lerp']) VECTOR_METHODS[k.toLowerCase()] = VECTOR_METHODS[k];

vectorType.tname = 'Vector3';
vectorType.index = (v, k) => {
  if (Object.hasOwn(VECTOR_FIELDS, k)) return VECTOR_FIELDS[k](v);
  if (!Object.hasOwn(VECTOR_METHODS, k)) {
    if (typeof k === 'string') throw new LuaError(`${k} is not a valid member of Vector3`);
    return undefined;
  }
  return native(k, (...a) => {
    arg(a, 1, 'Vector3');
    return VECTOR_METHODS[k](a[0], a);
  });
};

// ---- Enum --------------------------------------------------------------------------------------------------------------------------

class EnumItem extends Value {
  constructor(type, name, value) {
    super();
    this.type = type;
    this.name = name;
    this.value = value;
  }

  toString() { return `Enum.${this.type.name}.${this.name}`; }
}
EnumItem.tname = 'EnumItem';
EnumItem.fields = { Name: s => s.name, Value: s => s.value, EnumType: s => s.type };
EnumItem.methods = {
  IsA: (s, a) => [arg(a, 2, 'string') === s.type.name],
};

/** Former names of items, which the engine still knows. */
const FORMER_NAMES = { Font: { GothamSemibold: 'GothamMedium' }, KeyCode: { Unknown: 'None' } };

/** One enumeration, e.g. Enum.KeyCode. */
class EnumType extends Value {
  constructor(name, items) {
    super();
    this.name = name;
    this.items = new Map(Object.entries(items).map(([k, v]) => [k, new EnumItem(this, k, v)]));
  }

  toString() { return this.name; }

  index(k) {
    const former = FORMER_NAMES[this.name];
    const item = this.items.get(former && Object.hasOwn(former, k) ? former[k] : k);
    if (item) {
      if (enums.onAccess) enums.onAccess(item);
      return item;
    }
    if (Object.hasOwn(EnumType.methods, k)) return super.index(k);
    throw new LuaError(`${E.str(k)} is not a valid member of "Enum.${this.name}"`);
  }
}
EnumType.tname = 'Enum';
EnumType.methods = {
  GetEnumItems: s => [LuaTable.from([...s.items.values()])],
  FromName: (s, a) => [s.items.get(arg(a, 2, 'string'))],
  FromValue(s, a) {
    const v = arg(a, 2, 'number');
    return [[...s.items.values()].find(i => i.value === v)];
  },
};

/** The global `Enum`. */
class Enums extends Value {
  constructor(data) {
    super();
    this.data = data;
    this.types = new Map();
  }

  toString() { return 'Enums'; }

  type(name) {
    if (!this.types.has(name) && Object.hasOwn(this.data, name)) this.types.set(name, new EnumType(name, this.data[name]));
    return this.types.get(name);
  }

  index(k) {
    const t = typeof k === 'string' ? this.type(k) : undefined;
    if (t) return t;
    if (Object.hasOwn(Enums.methods, k)) return super.index(k);
    throw new LuaError(`${E.str(k)} is not a valid member of "Enum"`);
  }
}
Enums.tname = 'Enums';
Enums.methods = {
  GetEnums: s => [LuaTable.from(Object.keys(s.data).map(k => s.type(k)))],
};

const enums = new Enums(require('./api.json').enums);
const item = (type, name) => enums.type(type).items.get(name);

/** Enum argument: an item, its name or its value. */
function enumArg(args, n, type, otherwise) {
  const v = args[n - 1];
  if (v === undefined && otherwise !== undefined) return item(type, otherwise);
  if (v instanceof EnumItem && v.type.name === type) return v;
  const items = [...enums.type(type).items.values()];
  const found = items.find(i => i.name === v || i.value === v);
  if (found) return found;
  if (v !== undefined && v.asType) return items[0];
  throw libError(args.length < n ? `missing argument #${n} (${type} expected)` : `Unable to cast ${tname(v)} to token`);
}

const AXES = { X: vector(1, 0, 0), Y: vector(0, 1, 0), Z: vector(0, 0, 1) };
const NORMALS = {
  Right: AXES.X, Top: AXES.Y, Back: AXES.Z, Left: vector(-1, 0, 0), Bottom: vector(0, -1, 0), Front: vector(0, 0, -1),
};

// ---- Vector2 -----------------------------------------------------------------------------------------------------------------------

class Vector2 extends Value {
  constructor(x, y) {
    super();
    this.x = f32(x);
    this.y = f32(y);
  }

  same(o) { return this.x === o.x && this.y === o.y; }
  toString() { return `${g9(this.x)}, ${g9(this.y)}`; }

  arith(op, a, b) {
    const f = { add: (x, y) => x + y, sub: (x, y) => x - y, mul: (x, y) => x * y, div: (x, y) => x / y, idiv: (x, y) => Math.floor(x / y) }[op];
    if (op === 'unm') return new Vector2(-this.x, -this.y);
    if (!f) return undefined;
    if (a instanceof Vector2 && b instanceof Vector2) return new Vector2(f(a.x, b.x), f(a.y, b.y));
    if (op === 'add' || op === 'sub') return undefined;
    if (typeof b === 'number') return new Vector2(f(a.x, f32(b)), f(a.y, f32(b)));
    if (typeof a === 'number') return new Vector2(f(f32(a), b.x), f(f32(a), b.y));
    return undefined;
  }
}
const magnitude2 = v => f32(sqrt(f32(f32(v.x * v.x) + f32(v.y * v.y))));
const unit2 = v => {
  const s = f32(1 / magnitude2(v));
  return new Vector2(v.x * s, v.y * s);
};
const map2 = (f, a, b) => new Vector2(f(a.x, b && b.x), f(a.y, b && b.y));
Vector2.tname = 'Vector2';
Vector2.fields = {
  X: v => v.x, Y: v => v.y, x: v => v.x, y: v => v.y, Magnitude: magnitude2, magnitude: magnitude2, Unit: unit2, unit: unit2,
};
Vector2.methods = {
  Dot(v, a) {
    const o = arg(a, 2, 'Vector2');
    return [f32(f32(v.x * o.x) + f32(v.y * o.y))];
  },
  Cross(v, a) {
    const o = arg(a, 2, 'Vector2');
    return [f32(f32(v.x * o.y) - f32(v.y * o.x))];
  },
  Lerp(v, a) {
    const t = f32(arg(a, 3, 'number'));
    return [map2((x, y) => x + f32(f32(y - x) * t), v, arg(a, 2, 'Vector2'))];
  },
  FuzzyEq(v, a) {
    const o = arg(a, 2, 'Vector2');
    const eps = arg(a, 3, 'number', 1e-5);
    return [fuzzy(v.x, o.x, eps) && fuzzy(v.y, o.y, eps)];
  },
  Angle(v, a) {
    const o = arg(a, 2, 'Vector2');
    const c = v.x * o.y - v.y * o.x;
    const angle = f32(atan2(abs(c), v.x * o.x + v.y * o.y));
    return [a[2] === true && c < 0 ? -angle : angle];
  },
  Min: (v, a) => [a.slice(1).reduce((r, _, i) => map2(Math.min, r, arg(a, i + 2, 'Vector2')), v)],
  Max: (v, a) => [a.slice(1).reduce((r, _, i) => map2(Math.max, r, arg(a, i + 2, 'Vector2')), v)],
  Abs: v => [map2(abs, v)],
  Ceil: v => [map2(Math.ceil, v)],
  Floor: v => [map2(Math.floor, v)],
  Sign: v => [map2(signOf, v)],
};
Vector2.methods.lerp = Vector2.methods.Lerp;

// ---- integer vectors ---------------------------------------------------------------------------------------------------------------

const int16 = x => (toInt32(x) << 16) >> 16;

function intVector(name, keys) {
  class IntVector extends Value {
    constructor(c) {
      super();
      this.c = c.map(int16);
    }

    same(o) { return this.c.every((x, i) => x === o.c[i]); }
    toString() { return this.c.join(', '); }

    arith(op, a, b) {
      if (op === 'unm') return new IntVector(this.c.map(x => -x));
      const f = { add: (x, y) => x + y, sub: (x, y) => x - y, mul: (x, y) => x * y, div: (x, y) => x / y }[op];
      const at = (v, i) => (typeof v === 'number' ? v : v.c[i]);
      const fits = v => v instanceof IntVector || (typeof v === 'number' && op !== 'add' && op !== 'sub');
      return f && fits(a) && fits(b) ? new IntVector(this.c.map((_, i) => f(at(a, i), at(b, i)))) : undefined;
    }
  }
  IntVector.tname = name;
  IntVector.fields = {};
  keys.forEach((k, i) => { IntVector.fields[k] = IntVector.fields[k.toLowerCase()] = v => v.c[i]; });
  return IntVector;
}
const Vector3int16 = intVector('Vector3int16', ['X', 'Y', 'Z']);
const Vector2int16 = intVector('Vector2int16', ['X', 'Y']);

// ---- UDim, UDim2, Rect, control points -----------------------------------------------------------------------------------------------

class UDim extends Value {
  constructor(scale, offset) {
    super();
    this.scale = f32(scale);
    this.offset = toInt32(offset);
  }

  same(o) { return this.scale === o.scale && this.offset === o.offset; }
  toString() { return `${g9(this.scale)}, ${this.offset}`; }

  arith(op, a, b) {
    if (op === 'unm') return new UDim(-this.scale, -this.offset);
    if (!(a instanceof UDim && b instanceof UDim)) return undefined;
    if (op === 'add') return new UDim(a.scale + b.scale, a.offset + b.offset);
    return op === 'sub' ? new UDim(a.scale - b.scale, a.offset - b.offset) : undefined;
  }

  lerp(o, t) {
    return new UDim(this.scale + f32(o.scale - this.scale) * t, Math.floor(this.offset + (o.offset - this.offset) * t + 0.5));
  }
}
UDim.tname = 'UDim';
UDim.fields = { Scale: u => u.scale, Offset: u => u.offset };

class UDim2 extends Value {
  constructor(x, y) {
    super();
    this.x = x;
    this.y = y;
  }

  same(o) { return this.x.same(o.x) && this.y.same(o.y); }
  toString() { return `{${this.x}}, {${this.y}}`; }

  arith(op, a, b) {
    if (op === 'unm') return new UDim2(this.x.arith('unm'), this.y.arith('unm'));
    if (!(a instanceof UDim2 && b instanceof UDim2) || (op !== 'add' && op !== 'sub')) return undefined;
    return new UDim2(a.x.arith(op, a.x, b.x), a.y.arith(op, a.y, b.y));
  }
}
const udim2 = (sx, ox, sy, oy) => new UDim2(new UDim(sx, ox), new UDim(sy, oy));
UDim2.tname = 'UDim2';
UDim2.fields = { X: u => u.x, Y: u => u.y, Width: u => u.x, Height: u => u.y };
UDim2.methods = {
  Lerp(u, a) {
    const o = arg(a, 2, 'UDim2');
    const t = f32(arg(a, 3, 'number'));
    return [new UDim2(u.x.lerp(o.x, t), u.y.lerp(o.y, t))];
  },
};

class Rect extends Value {
  constructor(x0, y0, x1, y1) {
    super();
    this.min = new Vector2(Math.min(x0, x1), Math.min(y0, y1));
    this.max = new Vector2(Math.max(x0, x1), Math.max(y0, y1));
  }

  same(o) { return this.min.same(o.min) && this.max.same(o.max); }
  toString() { return `${this.min}, ${this.max}`; }
}
Rect.tname = 'Rect';
Rect.fields = { Min: r => r.min, Max: r => r.max, Width: r => f32(r.max.x - r.min.x), Height: r => f32(r.max.y - r.min.y) };

class Path2DControlPoint extends Value {
  constructor(position, left, right) {
    super();
    Object.assign(this, { position, left, right });
  }

  same(o) { return this.position.same(o.position) && this.left.same(o.left) && this.right.same(o.right); }
  toString() {
    return `Path2DControlPoint { Position = ${this.position}, LeftTangent = ${this.left}, RightTangent = ${this.right} }`;
  }
}
Path2DControlPoint.tname = 'Path2DControlPoint';
Path2DControlPoint.fields = { Position: p => p.position, LeftTangent: p => p.left, RightTangent: p => p.right };

// ---- CFrame ------------------------------------------------------------------------------------------------------------------------

/** Position and rotation matrix m (row major, 9 floats). */
class CFrame extends Value {
  constructor(p, m) {
    super();
    this.p = p;
    this.m = m.map(f32);
  }

  same(o) { return this.p.equals(o.p) && this.m.every((x, i) => x === o.m[i]); }
  components() { return [this.p.x, this.p.y, this.p.z, ...this.m]; }
  toString() { return this.components().map(g9).join(', '); }
  column(i) { return vector(this.m[i], this.m[i + 3], this.m[i + 6]); }

  rotate(v) {
    const m = this.m;
    const row = i => f32(f32(m[i] * v.x) + f32(m[i + 1] * v.y)) + f32(m[i + 2] * v.z);
    return vector(row(0), row(3), row(6));
  }

  transpose() {
    const m = this.m;
    return new CFrame(V0, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
  }

  times(o) {
    const [x, y, z] = [0, 1, 2].map(i => this.rotate(o.column(i)));
    return new CFrame(plus(this.rotate(o.p), this.p), [x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z]);
  }

  inverse() {
    const t = this.transpose();
    return new CFrame(times(t.rotate(this.p), -1), t.m);
  }

  arith(op, a, b) {
    if (!(a instanceof CFrame)) return undefined;
    if (op === 'mul') return b instanceof CFrame ? a.times(b) : b instanceof LuaVector ? plus(a.rotate(b), a.p) : undefined;
    if (!(b instanceof LuaVector)) return undefined;
    if (op === 'add') return new CFrame(plus(a.p, b), a.m);
    return op === 'sub' ? new CFrame(minus(a.p, b), a.m) : undefined;
  }
}
const IDENTITY = new CFrame(V0, [1, 0, 0, 0, 1, 0, 0, 0, 1]);

const multiply = (a, b) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => a[3 * i] * b[j] + a[3 * i + 1] * b[j + 3] + a[3 * i + 2] * b[j + 6]));
const ROTATE = {
  X: a => [1, 0, 0, 0, cos(a), -sin(a), 0, sin(a), cos(a)],
  Y: a => [cos(a), 0, sin(a), 0, 1, 0, -sin(a), 0, cos(a)],
  Z: a => [cos(a), -sin(a), 0, sin(a), cos(a), 0, 0, 0, 1],
};
const euler = (order, angles) => new CFrame(V0, [...order].map(k => ROTATE[k](angles[k])).reduce(multiply));

function fromQuaternion(p, x, y, z, w) {
  const n = x * x + y * y + z * z + w * w;
  if (n === 0) return new CFrame(p, IDENTITY.m);
  const s = 2 / n;
  return new CFrame(p, [
    1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w),
    s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w),
    s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y),
  ]);
}

function toQuaternion([m00, m01, m02, m10, m11, m12, m20, m21, m22]) {
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = sqrt(trace + 1) * 2;
    return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  }
  if (m00 > m11 && m00 > m22) {
    const s = sqrt(1 + m00 - m11 - m22) * 2;
    return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
}

const fromColumns = (p, x, y, z) => new CFrame(p, [x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z]);

function lookAlong(at, direction, up) {
  const look = unit(direction);
  let right = cross(look, up);
  if (!(magnitude(right) > 1e-6)) {
    // looking along `up`: the engine picks a fixed right vector
    if (!(magnitude(direction) > 0)) return new CFrame(at, IDENTITY.m);
    right = cross(look, abs(look.x) < 0.9 ? AXES.X : AXES.Z);
  }
  right = unit(right);
  return fromColumns(at, right, cross(right, look), times(look, -1));
}

function fromAxisAngle(axis, angle) {
  const a = magnitude(axis) > 0 ? unit(axis) : AXES.X;
  const h = angle / 2;
  return fromQuaternion(V0, a.x * sin(h), a.y * sin(h), a.z * sin(h), cos(h));
}

function toAxisAngle(c) {
  let [x, y, z, w] = toQuaternion(c.m);
  if (w < 0) [x, y, z, w] = [-x, -y, -z, -w];
  const s = sqrt(x * x + y * y + z * z);
  return s < 1e-7 ? [AXES.X, 0] : [vector(x / s, y / s, z / s), f32(2 * atan2(s, w))];
}

/** Euler angles of a rotation for each order of axes. */
function toEuler(c, order) {
  const m = (i, j) => c.m[3 * i + j];
  const [i, j, k] = [...order].map(a => 'XYZ'.indexOf(a));
  const sign = (i + 1) % 3 === j ? 1 : -1; // even or odd permutation
  const r = [0, 0, 0];
  const mid = clamp(sign * m(i, k), -1, 1);
  r[j] = asin(mid);
  if (abs(mid) < 0.9999999) {
    r[i] = atan2(-sign * m(j, k), m(k, k));
    r[k] = atan2(-sign * m(i, j), m(i, i));
  } else {
    r[i] = atan2(sign * m(k, j), m(j, j));
  }
  return r.map(f32);
}

function orthonormalize(c) {
  const x = unit(c.column(0));
  const y0 = c.column(1);
  const y = unit(minus(y0, times(x, dot(x, y0))));
  return fromColumns(c.p, x, y, cross(x, y));
}

function slerp(a, b, t) {
  const qa = toQuaternion(a.m);
  let qb = toQuaternion(b.m);
  let d = qa.reduce((s, x, i) => s + x * qb[i], 0);
  if (d < 0) {
    qb = qb.map(x => -x);
    d = -d;
  }
  let [wa, wb] = [1 - t, t];
  if (d < 0.9995) {
    const th = acos(d);
    [wa, wb] = [sin((1 - t) * th) / sin(th), sin(t * th) / sin(th)];
  }
  return fromQuaternion(lerp3(a.p, b.p, f32(t)), ...qa.map((x, i) => x * wa + qb[i] * wb));
}

CFrame.tname = 'CFrame';
CFrame.fields = {
  Position: c => c.p, p: c => c.p, X: c => c.p.x, Y: c => c.p.y, Z: c => c.p.z, x: c => c.p.x, y: c => c.p.y, z: c => c.p.z,
  Rotation: c => new CFrame(V0, c.m),
  XVector: c => c.column(0), YVector: c => c.column(1), ZVector: c => c.column(2),
  RightVector: c => c.column(0), UpVector: c => c.column(1), LookVector: c => times(c.column(2), -1),
  rightVector: c => c.column(0), upVector: c => c.column(1), lookVector: c => times(c.column(2), -1),
};
/** Methods that map a list of values, e.g. a:ToWorldSpace(b, c). */
const each = (type, f) => (c, a) => a.slice(1).map((_, i) => f(c, arg(a, i + 2, type)));
CFrame.methods = {
  Inverse: c => [c.inverse()],
  Lerp: (c, a) => [slerp(c, arg(a, 2, 'CFrame'), arg(a, 3, 'number'))],
  Orthonormalize: c => [orthonormalize(c)],
  ToWorldSpace: each('CFrame', (c, o) => c.times(o)),
  ToObjectSpace: each('CFrame', (c, o) => c.inverse().times(o)),
  PointToWorldSpace: each('Vector3', (c, v) => plus(c.rotate(v), c.p)),
  PointToObjectSpace: each('Vector3', (c, v) => c.transpose().rotate(minus(v, c.p))),
  VectorToWorldSpace: each('Vector3', (c, v) => c.rotate(v)),
  VectorToObjectSpace: each('Vector3', (c, v) => c.transpose().rotate(v)),
  GetComponents: c => c.components(),
  ToEulerAnglesXYZ: c => toEuler(c, 'XYZ'),
  ToEulerAnglesYXZ: c => toEuler(c, 'YXZ'),
  ToEulerAngles: (c, a) => toEuler(c, enumArg(a, 2, 'RotationOrder', 'XYZ').name),
  ToOrientation: c => toEuler(c, 'YXZ'),
  ToAxisAngle: c => toAxisAngle(c),
  FuzzyEq(c, a) {
    const o = arg(a, 2, 'CFrame').components();
    const eps = arg(a, 3, 'number', 1e-5);
    return [c.components().every((x, i) => fuzzy(x, o[i], eps))];
  },
  AngleBetween: (c, a) => [toAxisAngle(c.inverse().times(arg(a, 2, 'CFrame')))[1]],
};
Object.assign(CFrame.methods, {
  inverse: CFrame.methods.Inverse, lerp: CFrame.methods.Lerp, components: CFrame.methods.GetComponents,
  toWorldSpace: CFrame.methods.ToWorldSpace, toObjectSpace: CFrame.methods.ToObjectSpace,
  pointToWorldSpace: CFrame.methods.PointToWorldSpace, pointToObjectSpace: CFrame.methods.PointToObjectSpace,
  vectorToWorldSpace: CFrame.methods.VectorToWorldSpace, vectorToObjectSpace: CFrame.methods.VectorToObjectSpace,
  toEulerAnglesXYZ: CFrame.methods.ToEulerAnglesXYZ,
});

function newCFrame(...a) {
  const num = i => arg(a, i, 'number');
  switch (a.length) {
    case 0: return [IDENTITY];
    case 1: return [new CFrame(arg(a, 1, 'Vector3'), IDENTITY.m)];
    case 2: return [lookAlong(arg(a, 1, 'Vector3'), minus(arg(a, 2, 'Vector3'), a[0]), AXES.Y)];
    case 3: return [new CFrame(vector(num(1), num(2), num(3)), IDENTITY.m)];
    case 7: return [fromQuaternion(vector(num(1), num(2), num(3)), num(4), num(5), num(6), num(7))];
    case 12: return [new CFrame(vector(num(1), num(2), num(3)), a.slice(3).map((_, i) => num(i + 4)))];
  }
  throw libError(`Invalid number of arguments: ${a.length}`);
}

/** Smallest rotation that turns one vector into the other. */
function rotationBetween(from, to) {
  const [a, b] = [unit(from), unit(to)];
  const axis = cross(a, b);
  if (magnitude(axis) < 1e-6) {
    if (dot(a, b) > 0) return IDENTITY;
    return fromAxisAngle(cross(a, abs(a.x) < 0.9 ? AXES.X : AXES.Y), PI);
  }
  return fromAxisAngle(axis, atan2(magnitude(axis), dot(a, b)));
}

const angles = (order, a) => euler(order, { X: arg(a, 1, 'number', 0), Y: arg(a, 2, 'number', 0), Z: arg(a, 3, 'number', 0) });

const cframeLibrary = {
  new: newCFrame,
  identity: IDENTITY,
  Angles: (...a) => [angles('XYZ', a)],
  fromEulerAnglesXYZ: (...a) => [angles('XYZ', a)],
  fromEulerAnglesYXZ: (...a) => [angles('YXZ', a)],
  fromOrientation: (...a) => [angles('YXZ', a)],
  fromEulerAngles: (...a) => [angles(enumArg(a, 4, 'RotationOrder', 'XYZ').name, a)],
  fromAxisAngle: (...a) => [fromAxisAngle(arg(a, 1, 'Vector3'), arg(a, 2, 'number'))],
  fromMatrix(...a) {
    const [p, x, y] = [arg(a, 1, 'Vector3'), arg(a, 2, 'Vector3'), arg(a, 3, 'Vector3')];
    return [fromColumns(p, x, y, a[3] === undefined ? unit(cross(x, y)) : arg(a, 4, 'Vector3'))];
  },
  lookAt: (...a) => [lookAlong(arg(a, 1, 'Vector3'), minus(arg(a, 2, 'Vector3'), a[0]), arg(a, 3, 'Vector3', AXES.Y))],
  lookAlong: (...a) => [lookAlong(arg(a, 1, 'Vector3'), arg(a, 2, 'Vector3'), arg(a, 3, 'Vector3', AXES.Y))],
  fromRotationBetweenVectors: (...a) => [rotationBetween(arg(a, 1, 'Vector3'), arg(a, 2, 'Vector3'))],
};

// ---- Color3, BrickColor --------------------------------------------------------------------------------------------------------------

class Color3 extends Value {
  constructor(r, g, b) {
    super();
    this.c = [f32(r), f32(g), f32(b)];
  }

  same(o) { return this.c.every((x, i) => x === o.c[i]); }
  toString() { return this.c.map(g6).join(', '); }
  bytes() { return this.c.map(x => clamp(Math.floor(x * 255 + 0.5), 0, 255)); }

  hsv() {
    const [r, g, b] = this.c.map(x => clamp(x, 0, 1));
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d !== 0) {
      if (max === r) h = (((g - b) / d) % 6 + 6) % 6;
      else h = max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    }
    return [f32(h / 6), f32(max === 0 ? 0 : d / max), max];
  }
}
Color3.tname = 'Color3';
Color3.fields = { R: c => c.c[0], G: c => c.c[1], B: c => c.c[2], r: c => c.c[0], g: c => c.c[1], b: c => c.c[2] };
Color3.methods = {
  Lerp(c, a) {
    const o = arg(a, 2, 'Color3');
    const t = f32(arg(a, 3, 'number'));
    return [new Color3(...c.c.map((x, i) => x + f32(f32(o.c[i] - x) * t)))];
  },
  ToHSV: c => c.hsv(),
  ToHex: c => [c.bytes().map(x => x.toString(16).padStart(2, '0')).join('')],
};
Color3.methods.lerp = Color3.methods.Lerp;

function fromHSV(h, s, v) {
  h = (h - Math.floor(h)) * 6;
  const i = Math.floor(h);
  const f = h - i;
  const [p, q, t] = [v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))];
  return new Color3(...[[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6]);
}

const color3Library = {
  new: (...a) => [new Color3(arg(a, 1, 'number', 0), arg(a, 2, 'number', 0), arg(a, 3, 'number', 0))],
  fromRGB: (...a) => [new Color3(arg(a, 1, 'number', 0) / 255, arg(a, 2, 'number', 0) / 255, arg(a, 3, 'number', 0) / 255)],
  fromHSV: (...a) => [fromHSV(arg(a, 1, 'number'), arg(a, 2, 'number'), arg(a, 3, 'number'))],
  fromHex(...a) {
    const m = /^#?(?:([0-9a-f]{6})|([0-9a-f]{3}))$/i.exec(arg(a, 1, 'string'));
    if (!m) throw libError('Unable to convert characters to hex value');
    const hex = m[1] || [...m[2]].map(c => c + c).join('');
    return [new Color3(...[0, 2, 4].map(i => parseInt(hex.substr(i, 2), 16) / 255))];
  },
  toHSV: (...a) => arg(a, 1, 'Color3').hsv(),
};

// a few of the palette's entries; other names become "Medium stone grey", the engine's own fallback
const BRICKS = {
  White: [1, 242, 243, 243], Grey: [2, 161, 165, 162], 'Bright red': [21, 196, 40, 28], 'Bright blue': [23, 13, 105, 172],
  'Bright yellow': [24, 245, 205, 48], Black: [26, 27, 42, 53], 'Dark green': [28, 40, 127, 71], 'Bright green': [37, 75, 151, 75],
  'Bright orange': [106, 218, 133, 65], 'Bright violet': [104, 107, 50, 124], 'Medium stone grey': [194, 163, 162, 165],
  'Dark stone grey': [199, 99, 95, 98], 'Institutional white': [1001, 248, 248, 248], 'Really black': [1003, 17, 17, 17],
  'Really red': [1004, 255, 0, 0], 'Deep orange': [1005, 255, 176, 0], 'Lime green': [1020, 0, 255, 0], 'Really blue': [1010, 0, 0, 255],
  'New Yeller': [1009, 255, 255, 0], 'Hot pink': [1032, 255, 0, 191], 'Toothpaste': [1019, 0, 255, 255], Magenta: [1015, 170, 0, 170],
};
class BrickColor extends Value {
  constructor(name) {
    super();
    this.name = Object.hasOwn(BRICKS, name) ? name : 'Medium stone grey';
    [this.number, ...this.rgb] = BRICKS[this.name];
  }

  same(o) { return this.name === o.name; }
  toString() { return this.name; }
}
BrickColor.tname = 'BrickColor';
BrickColor.fields = {
  Name: b => b.name, Number: b => b.number, Color: b => new Color3(...b.rgb.map(x => x / 255)),
  r: b => f32(b.rgb[0] / 255), g: b => f32(b.rgb[1] / 255), b: b => f32(b.rgb[2] / 255),
};

function newBrickColor(...a) {
  if (a.length === 1 && typeof a[0] === 'string') return [new BrickColor(a[0])];
  if (a.length === 1 && typeof a[0] === 'number') return [new BrickColor(Object.keys(BRICKS).find(k => BRICKS[k][0] === a[0]))];
  const rgb = a[0] instanceof Color3 ? a[0].bytes() : [1, 2, 3].map(i => arg(a, i, 'number', 0) * 255);
  const distance = k => BRICKS[k].slice(1).reduce((s, x, i) => s + (x - rgb[i]) ** 2, 0);
  return [new BrickColor(Object.keys(BRICKS).reduce((best, k) => (distance(k) < distance(best) ? k : best)))];
}

const named = name => () => [new BrickColor(name)];
const brickColorLibrary = {
  new: newBrickColor,
  palette: (...a) => [new BrickColor(Object.keys(BRICKS)[toInt32(arg(a, 1, 'number')) % Object.keys(BRICKS).length])],
  random: named('Bright blue'), White: named('White'), Gray: named('Medium stone grey'), DarkGray: named('Dark stone grey'),
  Black: named('Black'), Red: named('Bright red'), Yellow: named('Bright yellow'), Green: named('Dark green'), Blue: named('Bright blue'),
};

// ---- ranges and sequences -------------------------------------------------------------------------------------------------------------

/** Plain records: a type whose fields are stored under their Lua names. */
function record(name, fields, text) {
  class Record extends Value {
    constructor(...values) {
      super();
      fields.forEach((k, i) => { this[k] = values[i]; });
    }

    same(o) { return fields.every(k => E.eq(this[k], o[k])); }
    toString() { return text ? text(this) : name; }
  }
  Record.tname = name;
  Record.fields = Object.fromEntries(fields.map(k => [k, r => r[k]]));
  return Record;
}

const NumberRange = record('NumberRange', ['Min', 'Max'], r => `${g6(r.Min)} ${g6(r.Max)} `);
const NumberSequenceKeypoint = record('NumberSequenceKeypoint', ['Time', 'Value', 'Envelope'],
  k => `${g6(k.Time)} ${g6(k.Value)} ${g6(k.Envelope)} `);
const ColorSequenceKeypoint = record('ColorSequenceKeypoint', ['Time', 'Value'], k => `${g6(k.Time)} ${k.Value.c.map(g6).join(' ')} 0 `);

function sequence(name, Keypoint, valueType) {
  class Sequence extends Value {
    constructor(points) {
      super();
      this.points = points;
    }

    same(o) { return this.points.length === o.points.length && this.points.every((p, i) => p.same(o.points[i])); }
    toString() { return this.points.join(''); }
  }
  Sequence.tname = name;
  Sequence.fields = { Keypoints: s => LuaTable.from(s.points) };
  Sequence.create = (...a) => {
    const point = (t, v) => (valueType === 'number' ? new Keypoint(t, f32(v), 0) : new Keypoint(t, v));
    if (a.length === 2) return [new Sequence([point(0, arg(a, 1, valueType)), point(1, arg(a, 2, valueType))])];
    if (!(a[0] instanceof LuaTable)) return [new Sequence([point(0, arg(a, 1, valueType)), point(1, a[0])])];
    const points = a[0].keys().map(k => a[0].get(k));
    if (points.length < 2) throw libError(`${name}: requires at least 2 keypoints`);
    if (!points.every(p => p instanceof Keypoint)) throw libError(`Unable to cast to ${name}Keypoint`);
    if (points[0].Time !== 0) throw libError(`${name} must start at time=0.0`);
    if (points[points.length - 1].Time !== 1) throw libError(`${name} must end at time=1.0`);
    return [new Sequence(points)];
  };
  return Sequence;
}
const NumberSequence = sequence('NumberSequence', NumberSequenceKeypoint, 'number');
const ColorSequence = sequence('ColorSequence', ColorSequenceKeypoint, 'Color3');

// ---- Ray, Region3, TweenInfo, PhysicalProperties, Font, Axes, Faces, keys ----------------------------------------------------------------

const Ray = record('Ray', ['Origin', 'Direction'], r => `{${r3(r.Origin)}}, {${r3(r.Direction)}}`);
const r3 = v => [v.x, v.y, v.z].map(E.numstr).join(', ');
Ray.fields.Unit = r => new Ray(r.Origin, unit(r.Direction));
const closest = (r, p) => plus(r.Origin, times(unit(r.Direction), Math.max(0, dot(minus(p, r.Origin), unit(r.Direction)))));
Ray.methods = {
  ClosestPoint: (r, a) => [closest(r, arg(a, 2, 'Vector3'))],
  Distance: (r, a) => [magnitude(minus(arg(a, 2, 'Vector3'), closest(r, a[1])))],
};

const Region3 = record('Region3', ['CFrame', 'Size'], r => `${r.CFrame}; ${r3(r.Size)}`);
Region3.methods = {
  ExpandToGrid(r, a) {
    const s = arg(a, 2, 'number');
    const half = times(r.Size, 0.5);
    const [lo, hi] = [map3(x => Math.floor(x / s) * s, minus(r.CFrame.p, half)), map3(x => Math.ceil(x / s) * s, plus(r.CFrame.p, half))];
    return [region(lo, hi)];
  },
};
const region = (lo, hi) => new Region3(new CFrame(times(plus(lo, hi), 0.5), IDENTITY.m), minus(hi, lo));
const Region3int16 = record('Region3int16', ['Min', 'Max'], r => `${r.Min}; ${r.Max}`);

const TweenInfo = record('TweenInfo', ['Time', 'EasingStyle', 'EasingDirection', 'RepeatCount', 'Reverses', 'DelayTime'], t => (
  `Time:${g6(t.Time)} DelayTime:${g6(t.DelayTime)} RepeatCount:${t.RepeatCount} Reverses:${t.Reverses ? 'True' : 'False'} `
  + `EasingDirection:${t.EasingDirection.name} EasingStyle:${t.EasingStyle.name}`));
const PhysicalProperties = record('PhysicalProperties', ['Density', 'Friction', 'Elasticity', 'FrictionWeight', 'ElasticityWeight'],
  p => [p.Density, p.Friction, p.Elasticity, p.FrictionWeight, p.ElasticityWeight].map(g9).join(', '));
const Font = record('Font', ['Family', 'Weight', 'Style'],
  f => `Font { Family = ${f.Family}, Weight = ${f.Weight.name}, Style = ${f.Style.name} }`);
Font.fields.Bold = f => f.Weight.value >= 600;
const FloatCurveKey = record('FloatCurveKey', ['Time', 'Value', 'Interpolation', 'LeftTangent', 'RightTangent']);
const RotationCurveKey = record('RotationCurveKey', ['Time', 'Value', 'Interpolation', 'LeftTangent', 'RightTangent']);

const AXIS_NAMES = ['X', 'Y', 'Z'];
const FACE_NAMES = ['Right', 'Top', 'Back', 'Left', 'Bottom', 'Front'];
const Axes = record('Axes', [...AXIS_NAMES, ...FACE_NAMES], a => AXIS_NAMES.filter(k => a[k]).join(', '));
const Faces = record('Faces', FACE_NAMES, f => FACE_NAMES.filter(k => f[k]).join(', '));

function newAxes(...a) {
  const has = names => a.some(x => x instanceof EnumItem && names.includes(x.name));
  const faces = { Right: 'X', Left: 'X', Top: 'Y', Bottom: 'Y', Back: 'Z', Front: 'Z' };
  const axis = AXIS_NAMES.map(k => has([k, ...FACE_NAMES.filter(f => faces[f] === k)]));
  return [new Axes(...axis, ...FACE_NAMES.map(f => axis[AXIS_NAMES.indexOf(faces[f])]))];
}

// ---- mutable parameter objects ------------------------------------------------------------------------------------------------------------

/** RaycastParams, OverlapParams, ...: objects with typed, writable properties. */
function parameters(name, defaults) {
  class Parameters extends Value {
    constructor() {
      super();
      this.values = Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, typeof v === 'function' ? v() : v]));
    }

    toString() { return `${name}{${Object.entries(this.values).map(([k, v]) => `${k}=${E.str(v)}`).join(', ')}}`; }

    index(k) { return Object.hasOwn(this.values, k) ? this.values[k] : super.index(k); }

    newindex(k, v) {
      if (!Object.hasOwn(this.values, k)) super.newindex(k);
      if (v === undefined && defaults[k] !== undefined) throw libError(`Unable to assign property ${k}. ${tname(defaults[k])} expected, got nil`);
      this.values[k] = v;
    }
  }
  Parameters.tname = name;
  Parameters.methods = {
    AddToFilter(p, a) {
      const list = p.values.FilterDescendantsInstances;
      const items = a[1] instanceof LuaTable ? a[1].keys().map(k => a[1].get(k)) : [a[1]];
      p.values.FilterDescendantsInstances = LuaTable.from([...list.keys().map(k => list.get(k)), ...items]);
      return A.NONE;
    },
  };
  return Parameters;
}
const list = () => new LuaTable();
const RaycastParams = parameters('RaycastParams', {
  FilterDescendantsInstances: list, FilterType: item('RaycastFilterType', 'Exclude'), IgnoreWater: false, CollisionGroup: 'Default',
  RespectCanCollide: false, BruteForceAllSlow: false,
});
const OverlapParams = parameters('OverlapParams', {
  FilterDescendantsInstances: list, FilterType: item('RaycastFilterType', 'Exclude'), MaxParts: 0, CollisionGroup: 'Default',
  RespectCanCollide: false, BruteForceAllSlow: false,
});
const CatalogSearchParams = parameters('CatalogSearchParams', {
  SearchKeyword: '', MinPrice: 0, MaxPrice: 2147483647, SortType: item('CatalogSortType', 'Relevance'), AssetTypes: list, BundleTypes: list,
  CategoryFilter: item('CatalogCategoryFilter', 'None'), CreatorName: '', IncludeOffSale: false, Limit: 30,
});

// ---- DateTime -------------------------------------------------------------------------------------------------------------------------------

class DateTime extends Value {
  constructor(ms) {
    super();
    this.ms = ms;
  }

  same(o) { return this.ms === o.ms; }
  toString() { return E.numstr(this.ms); }

  parts() {
    const d = new Date(this.ms);
    const t = new LuaTable();
    const v = {
      Year: d.getUTCFullYear(), Month: d.getUTCMonth() + 1, Day: d.getUTCDate(), Hour: d.getUTCHours(), Minute: d.getUTCMinutes(),
      Second: d.getUTCSeconds(), Millisecond: d.getUTCMilliseconds(),
    };
    for (const k in v) t.set(k, v[k]);
    return t;
  }

  /** Formats like "YYYY-MM-DD HH:mm:ss" (the common tokens of the engine's formatter). */
  format(text) {
    const d = new Date(this.ms);
    const two = n => String(n).padStart(2, '0');
    const { strftime } = require('../std/system');
    const TOKENS = {
      YYYY: () => String(d.getUTCFullYear()), YY: () => two(d.getUTCFullYear() % 100), MMMM: () => strftime('B', d), MMM: () => strftime('b', d),
      MM: () => two(d.getUTCMonth() + 1), M: () => String(d.getUTCMonth() + 1), DD: () => two(d.getUTCDate()), D: () => String(d.getUTCDate()),
      dddd: () => strftime('A', d), ddd: () => strftime('a', d), HH: () => two(d.getUTCHours()), H: () => String(d.getUTCHours()),
      hh: () => strftime('I', d), h: () => String(Number(strftime('I', d))), mm: () => two(d.getUTCMinutes()), m: () => String(d.getUTCMinutes()),
      ss: () => two(d.getUTCSeconds()), s: () => String(d.getUTCSeconds()), SSS: () => String(d.getUTCMilliseconds()).padStart(3, '0'),
      A: () => strftime('p', d), a: () => strftime('p', d).toLowerCase(),
      LT: () => `${Number(strftime('I', d))}:${two(d.getUTCMinutes())} ${strftime('p', d)}`,
      LTS: () => `${Number(strftime('I', d))}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${strftime('p', d)}`,
      L: () => `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}/${d.getUTCFullYear()}`,
      LL: () => `${strftime('B', d)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`,
    };
    return text.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|m|SSS|ss|s|LTS|LT|LL|L|A|a/g, (t, raw) => (
      raw !== undefined ? raw : TOKENS[t]()));
  }
}
DateTime.tname = 'DateTime';
DateTime.fields = { UnixTimestamp: d => Math.floor(d.ms / 1000), UnixTimestampMillis: d => d.ms };
DateTime.methods = {
  ToIsoDate: d => [new Date(d.ms).toISOString().replace(/\.\d+Z$/, 'Z')],
  ToUniversalTime: d => [d.parts()],
  ToLocalTime: d => [d.parts()],
  FormatUniversalTime: (d, a) => [d.format(arg(a, 2, 'string'))],
  FormatLocalTime: (d, a) => [d.format(arg(a, 2, 'string'))],
};

const fromParts = (...a) => {
  const n = (i, otherwise) => arg(a, i, 'number', otherwise);
  return [new DateTime(Date.UTC(n(1, 1970), n(2, 1) - 1, n(3, 1), n(4, 0), n(5, 0), n(6, 0), n(7, 0)))];
};

// ---- Random --------------------------------------------------------------------------------------------------------------------------------

class Random extends Value {
  constructor(generator) {
    super();
    this.generator = generator;
  }

  same(o) { return this.generator.state === o.generator.state; }
  toString() { return 'Random'; }
}
Random.tname = 'Random';
Random.methods = {
  NextNumber(r, a) {
    if (a.length !== 1 && a.length !== 3) throw new LuaError('Random:NextNumber requires 0 or 2 arguments');
    if (a.length === 1) return [r.generator.float()];
    const [x, y] = [arg(a, 2, 'number'), arg(a, 3, 'number')].sort((p, q) => p - q);
    return [x + (y - x) * r.generator.float()];
  },
  NextInteger(r, a) {
    const [x, y] = [Math.floor(arg(a, 2, 'number')), Math.floor(arg(a, 3, 'number'))].sort((p, q) => p - q);
    if (y - x + 1 <= 4294967294) return [r.generator.range(x, y)];
    const lo = r.generator.next();
    const bits = (BigInt(r.generator.next()) << 32n) | BigInt(lo);
    return [x + Number((bits * BigInt(y - x + 1)) >> 64n)];
  },
  NextUnitVector(r) {
    const lo = r.generator.next();
    const hi = r.generator.next();
    const z = f32(f32(2 * f32(hi / 2 ** 32)) - 1);
    const radius = f32(sqrt(f32(1 - f32(z * z))));
    const angle = f32(f32(2 * PI) * f32(lo / 2 ** 32));
    return [vector(radius * f32(cos(angle)), radius * f32(sin(angle)), z)];
  },
  Shuffle(r, a) {
    if (!(a[1] instanceof LuaTable)) throw libError(`invalid argument #2 (table expected, got ${tname(a[1])})`);
    const t = a[1];
    if (t.frozen === true) throw new LuaError('attempt to modify a readonly table');
    for (let i = t.len(); i > 1; i--) {
      const j = r.generator.range(1, i);
      const x = t.get(i);
      t.set(i, t.get(j));
      t.set(j, x);
    }
    return A.NONE;
  },
  Clone: r => [new Random(r.generator.clone())],
};

// ---- constructors ----------------------------------------------------------------------------------------------------------------------------

/** Library tables of all value types, by global name. `clock`: the host, for the time (unix()) and the number of unseeded generators. */
function libraries(clock) {
  return {
    Vector3: {
      new: (...a) => [vector(arg(a, 1, 'number', 0), arg(a, 2, 'number', 0), arg(a, 3, 'number', 0))],
      zero: V0, one: vector(1, 1, 1), xAxis: AXES.X, yAxis: AXES.Y, zAxis: AXES.Z,
      fromAxis: (...a) => [AXES[enumArg(a, 1, 'Axis').name]],
      FromAxis: (...a) => [AXES[enumArg(a, 1, 'Axis').name]],
      fromNormalId: (...a) => [NORMALS[enumArg(a, 1, 'NormalId').name]],
      FromNormalId: (...a) => [NORMALS[enumArg(a, 1, 'NormalId').name]],
    },
    Vector2: {
      new: (...a) => [new Vector2(arg(a, 1, 'number', 0), arg(a, 2, 'number', 0))],
      zero: new Vector2(0, 0), one: new Vector2(1, 1), xAxis: new Vector2(1, 0), yAxis: new Vector2(0, 1),
    },
    Vector3int16: { new: (...a) => [new Vector3int16([1, 2, 3].map(i => arg(a, i, 'number', 0)))] },
    Vector2int16: { new: (...a) => [new Vector2int16([1, 2].map(i => arg(a, i, 'number', 0)))] },
    UDim: { new: (...a) => [new UDim(arg(a, 1, 'number', 0), arg(a, 2, 'number', 0))] },
    UDim2: {
      new(...a) {
        if (a[0] instanceof UDim) return [new UDim2(a[0], arg(a, 2, 'UDim'))];
        return [udim2(...[1, 2, 3, 4].map(i => arg(a, i, 'number', 0)))];
      },
      fromScale: (...a) => [udim2(arg(a, 1, 'number', 0), 0, arg(a, 2, 'number', 0), 0)],
      fromOffset: (...a) => [udim2(0, arg(a, 1, 'number', 0), 0, arg(a, 2, 'number', 0))],
    },
    Rect: {
      new(...a) {
        if (a[0] instanceof Vector2) return [new Rect(a[0].x, a[0].y, arg(a, 2, 'Vector2').x, a[1].y)];
        return [new Rect(...[1, 2, 3, 4].map(i => arg(a, i, 'number', 0)))];
      },
    },
    Path2DControlPoint: {
      new(...a) {
        if (![0, 1, 3].includes(a.length)) throw new LuaError('Trying to create a Path2DControlPoint with wrong number of arguments');
        const zero = udim2(0, 0, 0, 0);
        const at = i => (i <= a.length ? arg(a, i, 'UDim2') : zero);
        return [new Path2DControlPoint(at(1), at(2), at(3))];
      },
    },
    CFrame: cframeLibrary,
    Color3: color3Library,
    BrickColor: brickColorLibrary,
    NumberRange: {
      new(...a) {
        const lo = f32(arg(a, 1, 'number'));
        const hi = f32(arg(a, 2, 'number', lo));
        if (lo > hi) throw new LuaError('NumberRange: invalid range');
        return [new NumberRange(lo, hi)];
      },
    },
    NumberSequenceKeypoint: {
      new: (...a) => [new NumberSequenceKeypoint(f32(arg(a, 1, 'number')), f32(arg(a, 2, 'number')), f32(arg(a, 3, 'number', 0)))],
    },
    ColorSequenceKeypoint: { new: (...a) => [new ColorSequenceKeypoint(f32(arg(a, 1, 'number')), arg(a, 2, 'Color3'))] },
    NumberSequence: { new: NumberSequence.create },
    ColorSequence: { new: ColorSequence.create },
    Ray: { new: (...a) => [new Ray(arg(a, 1, 'Vector3', V0), arg(a, 2, 'Vector3', V0))] },
    Region3: { new: (...a) => [region(arg(a, 1, 'Vector3', V0), arg(a, 2, 'Vector3', V0))] },
    Region3int16: { new: (...a) => [new Region3int16(arg(a, 1, 'Vector3int16'), arg(a, 2, 'Vector3int16'))] },
    TweenInfo: {
      new: (...a) => [new TweenInfo(f32(arg(a, 1, 'number', 1)), enumArg(a, 2, 'EasingStyle', 'Quad'), enumArg(a, 3, 'EasingDirection', 'Out'),
        toInt32(arg(a, 4, 'number', 0)), a[4] === true, f32(arg(a, 6, 'number', 0)))],
    },
    PhysicalProperties: {
      new(...a) {
        if (a[0] instanceof EnumItem) return [new PhysicalProperties(0.7, 0.3, 0.5, 1, 1)];
        return [new PhysicalProperties(...[1, 2, 3].map(i => f32(arg(a, i, 'number'))), ...[4, 5].map(i => f32(arg(a, i, 'number', 1))))];
      },
    },
    Font: {
      new: (...a) => [new Font(arg(a, 1, 'string'), enumArg(a, 2, 'FontWeight', 'Regular'), enumArg(a, 3, 'FontStyle', 'Normal'))],
      fromEnum: (...a) => [new Font(`rbxasset://fonts/families/${enumArg(a, 1, 'Font').name}.json`, item('FontWeight', 'Regular'),
        item('FontStyle', 'Normal'))],
      fromName: (...a) => [new Font(`rbxasset://fonts/families/${arg(a, 1, 'string')}.json`, enumArg(a, 2, 'FontWeight', 'Regular'),
        enumArg(a, 3, 'FontStyle', 'Normal'))],
      fromId: (...a) => [new Font(`rbxassetid://${arg(a, 1, 'number')}`, enumArg(a, 2, 'FontWeight', 'Regular'),
        enumArg(a, 3, 'FontStyle', 'Normal'))],
    },
    Axes: { new: newAxes },
    Faces: { new: (...a) => [new Faces(...FACE_NAMES.map(f => a.some(x => x instanceof EnumItem && x.name === f)))] },
    FloatCurveKey: {
      new: (...a) => [new FloatCurveKey(arg(a, 1, 'number'), arg(a, 2, 'number'), enumArg(a, 3, 'KeyInterpolationMode', 'Cubic'), 0, 0)],
    },
    RotationCurveKey: {
      new: (...a) => [new RotationCurveKey(arg(a, 1, 'number'), arg(a, 2, 'CFrame'), enumArg(a, 3, 'KeyInterpolationMode', 'Cubic'), 0, 0)],
    },
    RaycastParams: { new: () => [new RaycastParams()] },
    OverlapParams: { new: () => [new OverlapParams()] },
    CatalogSearchParams: { new: () => [new CatalogSearchParams()] },
    DateTime: {
      now: () => [new DateTime(Math.floor(clock.unix() * 1000))],
      fromUnixTimestamp: (...a) => [new DateTime(arg(a, 1, 'number') * 1000)],
      fromUnixTimestampMillis: (...a) => [new DateTime(arg(a, 1, 'number'))],
      fromUniversalTime: fromParts,
      fromLocalTime: fromParts,
      fromIsoDate(...a) {
        const ms = Date.parse(arg(a, 1, 'string'));
        return [Number.isNaN(ms) ? undefined : new DateTime(ms)];
      },
    },
    Random: {
      // without a seed the engine draws one; here it is a fixed sequence
      new: (...a) => [new Random(new Pcg32(a.length ? BigInt(Math.floor(arg(a, 1, 'number'))) : 7919n * BigInt(++clock.unseeded)))],
    },
  };
}

module.exports = {
  libraries, enums, item, enumArg, Value, arg, EnumItem, Vector2, UDim, UDim2, udim2, Rect, CFrame, IDENTITY, Color3, BrickColor,
  NumberRange, NumberSequence, NumberSequenceKeypoint, ColorSequence, ColorSequenceKeypoint, Path2DControlPoint, TweenInfo, Ray, Region3,
  PhysicalProperties, Font, Axes, Faces, DateTime, Random, RaycastParams, OverlapParams, V0,
};

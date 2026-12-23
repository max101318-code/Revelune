'use strict';
// Values of engine types (Vector2, UDim2, CFrame, ...) that the program holds as constants. The evaluator works with symbolic constructor calls
// (Ctor: name and arguments), so the objects of the host the script was run in are translated when they are first read.
const V = require('./values');
const { Dyn, RT } = V;
const { LuaTable, LuaBuffer, Ctor } = RT;

// type -> constructor and where its arguments are found
const CONSTRUCTORS = {
  Vector3: ['Vector3.new', 'X', 'Y', 'Z'],
  Vector2: ['Vector2.new', 'X', 'Y'],
  Vector3int16: ['Vector3int16.new', 'X', 'Y', 'Z'],
  Vector2int16: ['Vector2int16.new', 'X', 'Y'],
  UDim: ['UDim.new', 'Scale', 'Offset'],
  UDim2: ['UDim2.new', 'X.Scale', 'X.Offset', 'Y.Scale', 'Y.Offset'],
  Color3: ['Color3.new', 'R', 'G', 'B'],
  BrickColor: ['BrickColor.new', 'Name'],
  Rect: ['Rect.new', 'Min.X', 'Min.Y', 'Max.X', 'Max.Y'],
  NumberRange: ['NumberRange.new', 'Min', 'Max'],
  NumberSequenceKeypoint: ['NumberSequenceKeypoint.new', 'Time', 'Value', 'Envelope'],
  ColorSequenceKeypoint: ['ColorSequenceKeypoint.new', 'Time', 'Value'],
  Ray: ['Ray.new', 'Origin', 'Direction'],
  TweenInfo: ['TweenInfo.new', 'Time', 'EasingStyle', 'EasingDirection', 'RepeatCount', 'Reverses', 'DelayTime'],
  Font: ['Font.new', 'Family', 'Weight', 'Style'],
  PhysicalProperties: ['PhysicalProperties.new', 'Density', 'Friction', 'Elasticity', 'FrictionWeight', 'ElasticityWeight'],
  Path2DControlPoint: ['Path2DControlPoint.new', 'Position', 'LeftTangent', 'RightTangent'],
};

/** Shortest decimal number that is stored as the same 32 bit float: 0.1 instead of 0.10000000149011612. */
function short(x) {
  if (typeof x !== 'number' || Number.isInteger(x) || Math.fround(x) !== x) return x;
  for (let digits = 1; digits < 10; digits++) {
    const y = Number(x.toPrecision(digits));
    if (Math.fround(y) === x) return y;
  }
  return x;
}

/** Is v an object of the host that needs a translation? */
const isForeign = v => typeof v === 'object' && v !== null && !(v instanceof LuaTable) && !(v instanceof LuaBuffer) && !(v instanceof Ctor)
  && !(v instanceof V.Abs);

class Translator {
  constructor(exec, typeName) {
    this.exec = exec; this.typeName = typeName; this.done = new WeakMap();
  }

  /** Evaluator value for a value of the host: a Ctor, an expression, or v itself when nothing is known about it. */
  own(v) {
    if (!isForeign(v)) return v;
    let r = this.done.get(v);
    if (r === undefined) this.done.set(v, r = this.translate(v));
    return r;
  }

  translate(v) {
    const type = this.typeName(v), known = CONSTRUCTORS[type];
    if (type === 'EnumItem') return new Dyn({ t: 'global', v: v.toString() }); // Enum.KeyCode.E
    if (type === 'Enum') return new Dyn({ t: 'global', v: `Enum.${v.toString()}` });
    if (known) {
      const parts = known.slice(1).map(path => this.own(this.read(v, path)));
      return new Ctor(known[0], type === 'Color3' ? parts : parts.map(short)); // the exact numbers of a colour tell the decompiler more
    }
    if (type === 'CFrame') return this.cframe(v);
    if (type === 'NumberSequence' || type === 'ColorSequence') return this.sequence(type, v);
    return v;
  }
  read(v, path) { return path.split('.').reduce((o, k) => this.exec.index(o, k), v); }

  cframe(v) {
    const a = this.exec.call(this.exec.index(v, 'GetComponents'), [v]).map(short);
    const upright = a.slice(3).every((x, i) => x === (i % 4 === 0 ? 1 : 0));
    return new Ctor('CFrame.new', upright ? a.slice(0, 3) : a);
  }

  sequence(type, v) {
    const points = this.exec.index(v, 'Keypoints');
    return new Ctor(type + '.new', [new Ctor('list', points.keys().map(k => this.own(points.get(k))))]);
  }
}

module.exports = { Translator };

'use strict';
// Engine objects with state: what the program does with a Path2D or a Random is followed in the tracked object (machine.js, Obj), and
// the methods Luraph derives keys from are answered with their real results. The values themselves come from ../engine.
const V = require('./values');
const { Dyn, Info, Multi, NONE, isStatic, RT } = V;
const { Ctor } = RT;
const ENG = require('../engine');

const one = v => new Multi([v], null);

// `Enum.NormalId.Top` -> ['NormalId', 'Top']; also for values that were read through a residual expression
function enumItem(v) {
  const path = [];
  let e = v instanceof Dyn ? v.e : null;
  while (e && e.t === 'index' && e.k.t === 'str') { path.unshift(e.k.v); e = e.o; }
  if (!e || e.t !== 'global') return null;
  path.unshift(...e.v.split('.'));
  return path[0] === 'Enum' && path.length === 3 ? path.slice(1) : null;
}

// name of a library function, whether the runtime knows it or it is only an expression
function nameOf(f) {
  if (typeof f === 'function') return f.lname;
  if (!(f instanceof Dyn)) return undefined;
  if (f.e.t === 'global') return f.e.v;
  return f.e.t === 'index' && f.e.o.t === 'global' && f.e.k.t === 'str' ? `${f.e.o.v}.${f.e.k.v}` : undefined;
}

class Access {
  constructor(M, h, f, A, tail) { this.M = M; this.h = h; this.f = f; this.A = A; this.tail = tail; }
  get object() { return this.M.H.get(this.h); }
  // field of a tracked object; the use is noted
  read(id, k) {
    const o = this.M.H.get(id);
    if (!o || !o.f.has(k)) return undefined;
    this.M.noteField(id, k);
    return o.f.get(k);
  }
  write(k, v, r0) { this.M.setField(this.h, k, v, r0); }
  // the call itself stays in the residual program
  residual() {
    const { M, A, tail } = this, [f, ...a] = M.once([M.toE(this.f), ...A.map(v => M.toE(v))]);
    if (tail) a.push(M.tailE(tail));
    M.flushHeap();
    M.emit({ t: 'mcall', id: M.callId(), e: { t: 'call', f, a } });
  }
}

const PATH = {
  SetControlPoints(x) {
    const { M, A } = x, list = A[1] instanceof Dyn && A[1].i ? A[1].i.h : null, items = list && M.H.get(list);
    x.residual();
    if (!items) { M.escape(A[0]); return NONE; }
    const pts = [], r0 = M.reads.length;
    for (let i = 1; items.f.get(i) instanceof Ctor; i++) pts.push(x.read(list, i));
    if (pts.length >= 2) x.write('#points', new Ctor('list', pts), r0);
    return NONE;
  },
  GetLength(x) {
    const p = path(x);
    if (!p) return null;
    x.residual();
    return one(ENG.pathLength(p.points, p.size));
  },
  curve(x, m) {
    const p = path(x);
    if (!p || typeof x.A[1] !== 'number') return null;
    x.residual();
    return one(ENG.curve(m, p.points, p.size, x.A[1]));
  },
};
function path(x) {
  const points = x.read(x.h, '#points'), parent = x.read(x.h, 'Parent');
  if (!(points instanceof Ctor)) return null;
  return { points: points.a, size: parent instanceof Info && parent.h ? x.read(parent.h, 'Size') : undefined };
}

// Random: the state of the generator is a field; every call replaces it
function random(x, m) {
  const { M, A } = x, r0 = M.reads.length, state = x.read(x.h, '#state'), args = A.slice(1);
  if (typeof state !== 'string' || x.tail) return null;
  const rng = new ENG.Rng(state);
  if (m === 'Clone') return newRandom(M, x.f, A, state, r0);
  if (m === 'Shuffle') return shuffle(x, rng, args[0], r0);
  if (!args.every(isStatic)) return null;
  const r = m === 'NextUnitVector' ? rng.NextUnitVector() : rng[m](...args);
  x.residual();
  x.write('#state', rng.state, r0);
  return one(r);
}
function newRandom(M, f, A, state, r0) {
  const h = M.newObject('Random', null), r = M.residualCall(f, A.map(v => new Dyn(M.toE(v))), null, new Info(true, h));
  M.setField(h, '#state', state, r0);
  return r;
}
function shuffle(x, rng, list, r0) {
  const { M } = x, h = list instanceof Dyn && list.i ? list.i.h : null, o = h && M.H.get(h);
  let n = 0;
  if (o && o.full) while (o.f.get(n + 1) !== undefined) n++;
  if (!n) return null;
  const items = rng.shuffled(n).map(i => {
    const v = x.read(h, i);
    return v instanceof Info ? new Dyn({ t: 'nil' }, v) : v;
  });
  x.residual();
  items.forEach((v, i) => M.setField(h, i + 1, v, r0));
  x.write('#state', rng.state, r0);
  return NONE;
}

/** Call of a method on a tracked object. Returns null when its result is not known. */
function callMethod(M, m, h, f, A, tail) {
  if (!M.H || !M.H.has(h)) return null;
  const x = new Access(M, h, f, A, tail), { cls } = x.object;
  if (m === 'Destroy') { x.residual(); return NONE; }
  if (cls === 'Random') {
    const r = random(x, m);
    if (!r && M.H.has(h)) M.escape(A[0]); // its state is unknown from now on
    return r;
  }
  if (PATH[m]) return PATH[m](x);
  return /^Get(Position|Tangent)OnCurve/.test(m) ? PATH.curve(x, m) : null;
}

const method = (cls, k) => (cls && typeof k === 'string' && ENG.hasMethod(cls, k) ? k : undefined);

// constructors of tracked objects and functions that take enum items
const FUNCTIONS = {
  'Instance.new': (M, f, A, tail) => {
    if (typeof A[0] !== 'string' || tail) return null;
    return M.residualCall(f, A, tail, new Info(true, M.newObject(A[0], null)));
  },
  'Random.new': (M, f, A, tail) => {
    if (typeof A[0] !== 'number' || tail) return null;
    return newRandom(M, f, A, ENG.Rng.seed(A[0]).state, M.reads.length);
  },
};
FUNCTIONS['Vector3.FromAxis'] = FUNCTIONS['Vector3.FromNormalId'] = FUNCTIONS['Vector3.fromAxis'] = FUNCTIONS['Vector3.fromNormalId'] = (M, f, A) => {
  const item = enumItem(A[0]), v = item && ENG.fromEnum(nameOf(f), item[1]);
  return v ? one(v) : null;
};

function callFunction(M, f, A, tail) {
  const g = FUNCTIONS[nameOf(f)];
  return g ? g(M, f, A, tail) : null;
}

module.exports = { callMethod, callFunction, method, nameOf, enumItem };

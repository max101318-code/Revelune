'use strict';
// Model of the host for the partial evaluator: operators, built-in functions and the engine objects opaque constants are derived from.
const V = require('./values');
const { Abs, Dyn, Info, UNK, TRUTHY, Lost, VTab, LinLen, Operators, EachPos, EachVal, RegFile, OpenList, Cell, Sealed, VClosure, GenIter, Multi, NONE, PEError, CtlDyn } = V;
const { isStatic, eqE, NIL, RT } = V;
const { LuaTable, LuaBuffer, LuaError, Ctor } = RT;
const { sameTail } = require('./state');
const ENG = require('../engine');
const objects = require('./objects');
const facts = require('./facts');
const { position, FLIP } = require('./open');
const { strip, eachStat } = require('./analyse');
const { expr } = require('./compile');
const { KEYWORDS } = require('../../lang/parser');

const CTOR = /^(Path2DControlPoint|Vector3|Vector2|Color3|UDim2?|Rect|vector|BrickColor|TweenInfo)\.(new|create|fromOffset|fromScale|fromRGB)$/;
const PURE = new RegExp('^(bit32\\.|bit\\.|utf8\\.|string\\.(char|byte|sub|len|lower|upper|reverse|rep|format|find|match|gsub|unpack|pack|packsize|split)$'
  + '|math\\.(?!random|noise)|tostring$|tonumber$|type$|typeof$|select$|rawequal$|rawlen$|buffer\\.(len|read|tostring|create|fromstring))');
const LONG = 1000; // characters: nobody wrote such a text as (" "):rep(16777215) out, so the call of the program stays
// built-ins that make an object the program can change
const FRESH = /^(buffer\.(create|fromstring)|string\.split)$/;
// built-ins that never call back into the program
const QUIET = new RegExp('^(assert|error|rawget|rawset|setmetatable|getmetatable|next|print|warn|table\\.(concat|insert|remove|clear|clone|freeze|find|create|pack|unpack)|unpack'
  + '|debug\\.(info|traceback)|coroutine\\.(create|wrap|status|running|isyieldable|close)|Instance\\.new|buffer\\.|os\\.(clock|time|date)|tick|time)$|^buffer\\.');
const BITS = /^bit(32)?\./;
// What is said about a built-in here, by its name. Decryptors of the interpreter call the same few built-ins millions of times.
const kinds = new Map();
function kindOf(n) {
  let kind = kinds.get(n);
  if (!kind) {
    kind = { model: MODELS[n], ctor: CTOR.test(n), pure: PURE.test(n), fresh: FRESH.test(n), quiet: QUIET.test(n), bits: BITS.test(n) };
    kinds.set(n, kind);
  }
  return kind;
}
// string.gsub calls its last argument unless that is a text
const callsBack = (n, A) => n === 'string.gsub' && !['string', 'number'].includes(isStatic(A[2]) ? typeof A[2] : typeOf(A[2]));
const isPure = (n, A) => !!n && kindOf(n).pure && !callsBack(n, A);
// The result depends on the host, and which one a plain script was written for is only a guess: a call with an argument that not every host knows,
// the text of a number with more than 14 digits. Such a call of the program is not computed.
const differs = (n, A) => (n === 'string.rep' && A[2] !== undefined) || (n === 'math.log' && A[1] !== undefined)
  || (n === 'tostring' && Number.isFinite(A[0]) && (Math.abs(A[0]) >= 1e14 || Number(A[0].toPrecision(14)) !== A[0]));
const keepsLocals = (n, A) => {
  const kind = n ? kindOf(n) : null;
  return kind !== null && (kind.pure || kind.quiet || kind.ctor) && !callsBack(n, A);
};

// ---- operators ------------------------------------------------------------------------------------------------------

const u32 = v => { v = RT.R.num(v); const m = v % 4294967296; return (m < 0 ? m + 4294967296 : m) >>> 0; };
/** Operators on known values by the rules of the host the program runs on. R: operators of its runtime (rt/ops.js) */
function operators(R) {
  // two objects are only equal when they are the same one: metamethods belong to the program
  const equal = R.style.floats ? (a, b) => a === b || (V.isNumber(a) && V.isNumber(b) && R.eq(a, b)) : (a, b) => a === b;
  return {
    '+': R.add, '-': R.sub, '*': R.mul, '/': R.div, '//': R.idiv, '%': R.mod, '^': R.pow, '..': R.concat,
    '==': equal, '~=': (a, b) => !equal(a, b),
    '<': R.lt, '<=': R.le, '>': (a, b) => R.lt(b, a), '>=': (a, b) => R.le(b, a),
    '&': R.band, '|': R.bor, '~': R.bxor, '<<': R.shl, '>>': R.shr,
  };
}
const BITWISE = new Set(['&', '|', '~', '<<', '>>']), MIXED = new Set(['+', '-', '*', '%', ...BITWISE]); // what opaque constants are made of

function unary(M, op, v) {
  if (v instanceof Lost) M.lostUse(v);
  if (op === 'not') {
    const t = M.truth(v);
    return typeof t === 'boolean' ? !t : new Dyn(V.un(op, v.e), v instanceof Dyn && v.i && v.i.f === facts.TIMED ? UNK.withFact(facts.NOT_TIMED) : null);
  }
  if (isStatic(v)) {
    const { R } = M.w;
    if (op === '-') { if (!(v instanceof Ctor)) return R.unm(v); } else if (op === '#') { if (!(v instanceof LuaTable && M.w.hostTables.has(v))) return R.len(v); } else if (op === '~') return R.bnot(v);
  }
  if (op === '#' && v instanceof Sealed) return 0;
  if (op === '#' && v instanceof OpenList) return M.C ? M.C.size : 0; // `if #LISTS > 0 then <close upvalues> end`
  if (op === '#' && v instanceof VTab) {
    if (v.tail) return new LinLen(v.tail, v.shift);
    let n = 0;
    while (v.m.has(n + 1)) n++;
    return n;
  }
  if (op === '#' && v instanceof Dyn && v.i && v.i.h) { // `for i = 1, #list`: the program asks for the length, whether it is known or not
    const n = M.lengthOf(v.i.h);
    if (n !== undefined) return new Dyn(V.un(op, M.toE(v)), UNK.withFact(facts.constant(n)));
  }
  const s = op === '-' && v instanceof Dyn && v.i && v.i.s ? v.i.s.map(x => -x) : null;
  const known = op === '-' ? facts.negative(factOf(v)) : op === '#' ? facts.LENGTH : null;
  return new Dyn(V.un(op, M.toE(v)), s || known ? new Info(true, undefined, s, undefined, undefined, known) : null);
}

const big = x => typeof x === 'number' && Math.abs(x) > 65536;
const sampledValue = x => x instanceof Dyn && !!x.i && !!x.i.s;

// Nothing is left of a number that is shifted by 32 bits or more, and a distance that is not known has hardly any samples below that. They would say
// that `1 << n` and `x >> n` are always 0. So nothing is a constant only because it was shifted by an unknown distance, and the result is an unknown
// number of its own unless enough of the samples are distances that make sense.
const SHIFT = new Set(['<<', '>>', 'bit32.lshift', 'bit32.rshift', 'bit32.arshift', 'bit.lshift', 'bit.rshift', 'bit.arshift']);
/** Samples of op(...args), see sampled() in machine.js. null: the operands are no numbers; undefined: theirs say nothing about the result. */
function samplesOf(M, op, f, args) {
  const distance = args[1];
  if (!SHIFT.has(op) || !(distance instanceof Dyn)) return M.sampled(f, args);
  const s = M.smp(distance);
  if (s && s.filter(x => Math.abs(x) < 32).length < V.NS / 4) return undefined;
  const r = M.sampled(f, args);
  return r && { ...r, constant: false };
}

// what is known about a value that is not known itself
const factOf = v => (v instanceof Dyn ? (v.i ? v.i.f : null) : isStatic(v) ? facts.constant(v) : null);
const COMPARISONS = new Set(['==', '~=', '<', '<=', '>', '>=']);
// a op b in the residual program
function operation(M, op, a, b, samples) {
  const e = V.bin(op, M.toE(a), M.toE(b)), p = factOf(a), q = factOf(b);
  if (COMPARISONS.has(op)) {
    if (facts.TURNED[op]) for (const x of [a, b]) if (typeof x === 'number') facts.mark(x);
    const t = facts.compare(op, p, q);
    return new Dyn(e, t === undefined ? null : new Info(t));
  }
  const f = facts.arithmetic(op, p, q);
  if (f && f.value !== undefined && !(p.value !== undefined && q.value !== undefined)) { M.decided = true; return f.value; } // whatever the operands are
  return new Dyn(e, samples || f ? new Info(true, undefined, samples, undefined, undefined, f) : null);
}

const METAMETHODS = { '+': '__add', '-': '__sub', '*': '__mul', '/': '__div', '%': '__mod', '^': '__pow', '..': '__concat' };
const isOperator = new Set(Object.values(METAMETHODS));

// `==` for values of the engine: Vector3.new(0, 1, 0) == Vector3.new(-0, 1, 0)
const equalValues = (a, b) => a === b || (a instanceof Ctor && b instanceof Ctor && a.name === b.name && a.a.length === b.a.length && a.a.every((x, i) => equalValues(x, b.a[i])));

function binary(M, op, a, b) {
  const known = !(a instanceof Abs) && !(b instanceof Abs);
  if (known && !(a instanceof Ctor) && !(b instanceof Ctor)) return M.w.operators[op](a, b);
  if (a instanceof Lost) M.lostUse(a);
  if (b instanceof Lost) M.lostUse(b);
  if (a instanceof Operators || b instanceof Operators) {
    const f = (a instanceof Operators ? a : b).meta.get(METAMETHODS[op]);
    if (!f) throw new PEError('operator of an interpreter table');
    return M.nth(M.apply(f, [a, b], null, false), 0);
  }
  if (FLIP[op]) { if (a instanceof Sealed) a = 0; if (b instanceof Sealed) b = 0; }
  if (known) {
    if (op === '==' || op === '~=') return equalValues(a, b) === (op === '==');
    const v = ENG.arithmetic(op, a, b);
    if (v) return v;
  }
  if (op === '==' || op === '~=') { const eq = equal(M, a, b); if (eq !== undefined) return eq === (op === '=='); }
  if (a instanceof EachPos || b instanceof EachPos) return position(op, a, b);
  if (a instanceof LinLen || b instanceof LinLen) {
    if (op === '+' && typeof b === 'number') return new LinLen(a.tail, a.add + b);
    if (op === '-' && typeof b === 'number') return new LinLen(a.tail, a.add - b);
    if (op === '+' && typeof a === 'number') return new LinLen(b.tail, b.add + a);
    if (op === '-' && b instanceof LinLen && a instanceof LinLen && sameTail(a.tail, b.tail)) return a.add - b.add;
  }
  if (a instanceof LinLen && V.isNumber(b)) { const r = compareLength(op, a.add, Number(V.plainKey(b))); if (r !== undefined) return r; }
  if (b instanceof LinLen && V.isNumber(a)) { const r = compareLength(FLIP[op], b.add, Number(V.plainKey(a))); if (r !== undefined) return r; }
  if (FLIP[op] && (big(a) || big(b))) {
    M.comparesLarge = true; // see constants.js
    for (const x of [a, b]) if (x instanceof Dyn) M.compared.push(...M.originsOf(x.e)); // see keys.js
  }
  if (MIXED.has(op) && ((op === '%' && big(b)) || ((op === '*' || BITWISE.has(op)) && (big(a) || big(b))) || sampledValue(a) || sampledValue(b))) {
    const r = samplesOf(M, op, M.w.operators[op], [a, b]);
    if (r) return r.constant ? r.s[0] : operation(M, op, a, b, r.s);
  }
  return operation(M, op, a, b);
}

// The length of an open list (plus `add`) compared with a constant. The interpreter asks that only to clamp a count or to skip the work for an empty
// list, and an open list may be empty as well: the answer is the one for a list of a few values.
const MANY = 200; // limits of the host for unpack are larger, counts of fixed values smaller
function compareLength(op, add, b) {
  const above = b - add < MANY;
  switch (op) {
    case '==': return false;
    case '~=': return true;
    case '<': case '<=': return !above;
    case '>': case '>=': return above;
  }
  return undefined;
}

// The length of an open list and the positions in it are numbers, whatever they are. Junk code asks whether they are a function or a table.
const isCount = v => v instanceof LinLen || v instanceof EachPos;

// true / false when equality is certain, undefined otherwise
function equal(M, a, b) {
  if (a instanceof EachVal || b instanceof EachVal) throw new PEError('test of the values of an open list');
  if (a instanceof Dyn && b instanceof Dyn) {
    if (!eqE(a.e, b.e) || a.e.t === 'table' || a.e.t === 'closure' || maybeNaN(a)) return undefined;
    M.decided = true;
    return true;
  }
  if (!(a instanceof Dyn) && !(b instanceof Dyn)) {
    if (!isCount(a) && !isCount(b)) return a === b;
    const other = isCount(a) ? b : a;
    return isCount(other) || V.isNumber(other) ? undefined : false;
  }
  const d = a instanceof Dyn ? a : b, s = a instanceof Dyn ? b : a, t = M.truth(d);
  if (!isStatic(s)) return undefined;
  if (typeof t === 'boolean' && t !== !(s === undefined || s === false)) return false;
  const ty = typeOf(d);
  if (ty && ty !== RT.type(s) && ty !== 'object') return false;
  return undefined;
}

// Every value equals itself except NaN, and `x ~= x` is how programs ask for that.
function maybeNaN(v) {
  const i = v.i, type = typeOf(v);
  if (type !== undefined && type !== 'number') return false;
  if (i && i.f) return i.f.nan;
  return !(i && (i.h || i.m || i.s || i.truth === false));
}

// Lua type of a residual value when the expression tells it
function typeOf(v) {
  if (!(v instanceof Dyn)) return undefined;
  if (v.i && v.i.c) return 'function';
  switch (v.e.t) {
    case 'num': case 'taillen': return 'number';
    case 'str': return 'string';
    case 'true': case 'false': return 'boolean';
    case 'table': return 'table';
    case 'closure': return 'function';
    case 'un': return v.e.op === 'not' ? 'boolean' : undefined;
    case 'bin': return v.e.op === '..' ? 'string' : ['==', '~=', '<', '<=', '>', '>='].includes(v.e.op) ? 'boolean' : undefined;
  }
  return undefined;
}

// ---- library tables and engine values ---------------------------------------------------------------------------------

// can the global with this key be written as a plain name? Others stay `getfenv()[35998]`
const isName = k => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !KEYWORDS.includes(k);
const known = v => typeof v !== 'object' || v instanceof LuaTable || v instanceof LuaBuffer || v instanceof Ctor;
function libraryField(M, o, k) {
  if (k instanceof Lost) M.lostUse(k);
  if (o.isEnv) {
    if (!isName(k)) return new Dyn(V.index(M.toE(o), M.toE(k)));
    const v = M.w.builtin(k, o.get(k));
    return v === undefined || M.w.objects.has(v) || !known(v) ? M.global(k) : v;
  }
  const name = M.w.hostTables.get(o);
  if (k instanceof Abs || name === '_G' || name === 'shared') return new Dyn(V.index({ t: 'global', v: name }, M.toE(k)));
  const full = `${name}.${String(k)}`, v = M.w.own(M.w.builtin(full, o.get(k)));
  if (!(v instanceof Ctor)) return v !== undefined ? v : new Dyn({ t: 'global', v: full });
  const named = new Ctor(v.name, v.a);
  named.global = full; // Vector3.zero stays Vector3.zero
  return named;
}
const field = (o, k) => ENG.field(o, k);

// ---- built-in functions -----------------------------------------------------------------------------------------------

const one = v => new Multi([v], null);

function call(M, f, A, tail, fromState) {
  const n = f.lname, kind = kindOf(n), { model } = kind;
  for (const v of A) if (v instanceof Lost) M.lostUse(v);
  const r = model ? model(M, f, A, tail, fromState) : objects.callFunction(M, f, A, tail);
  if (r) return r;
  if (tail) return null;
  if (A.every(isStatic)) {
    if (kind.ctor) return one(new Ctor(n, A));
    if (fromState && (kind.fresh || differs(n, A))) return null;
    if (fromState && n === 'string.rep' && typeof A[0] === 'string' && A[0].length * A[1] > LONG) return null;
    if (kind.pure) { try { return new Multi(owned(M, f(...A)), null); } catch (e) { if (!(e instanceof LuaError)) throw e; return null; } }
  }
  if (kind.bits) {
    const r = samplesOf(M, n, (...x) => f(...x), A);
    if (r === null) return null;
    if (r && r.constant) return one(r.s[0]);
    return M.residualCall(f, A, null, new Info(true, undefined, r && r.s, undefined, undefined, facts.result(n, f, A.map(factOf))));
  }
  const known = facts.result(n, f, A.map(factOf));
  if (!known) return null;
  const list = M.residualCall(f, A, null);
  M.facts.set(list.tail.id, known);
  return list;
}

// results of a built-in; values of the engine in the form the evaluator works with
function owned(M, values) {
  for (const v of values) if (typeof v === 'object') return values.map(x => M.w.own(x));
  return values;
}

const MODELS = {
  // LISTS[#LISTS + 1] = <upvalues of a new closure>: open cells are found through all closures
  'table.insert': (M, f, A) => {
    if (!(A[0] instanceof OpenList) || !(A[1] instanceof VTab)) return null;
    for (const c of A[1].m.values()) if (c instanceof VTab && [...c.m.values()].includes(M.regFile)) M.openReg(V.plainKey([...c.m.values()].find(V.isNumber)), c);
    return NONE;
  },
  setmetatable: (M, f, [t, meta], tail, fromState) => {
    const keys = meta instanceof VTab ? [...meta.m.keys()] : meta instanceof LuaTable ? meta.keys() : ['?'];
    if (!(t instanceof VTab)) return null;
    if (keys.every(k => k === '__mode')) return one(t); // weak tables of the interpreter: that has no meaning for us
    return !fromState && !tail && !t.m.size && !t.tail && keys.every(k => isOperator.has(k)) ? one(new Operators(meta)) : null;
  },
  'table.create': (M, f, A, tail, fromState) => {
    if (tail || (fromState && A[1] !== undefined)) return null; // without a value to fill in it is {}, whoever calls it
    const t = new VTab();
    if (A[1] !== undefined) { if (typeof A[0] !== 'number' || A[0] > 4000) throw new PEError('table.create'); for (let i = 1; i <= A[0]; i++) t.m.set(i, A[1]); }
    return one(t);
  },
  'table.pack': (M, f, A, tail, fromState) => {
    if (fromState) return null;
    const t = new VTab();
    t.pack = t.counted = true;
    A.forEach((v, i) => M.keep(t, i + 1, v));
    if (tail) { t.tail = tail; t.shift = A.length; } else t.m.set('n', A.length);
    return one(t);
  },
  'table.unpack': (M, f, A, tail) => (tail ? null : unpack(M, f, A)),
  'table.move': (M, f, A, tail) => (tail || (A[0] instanceof Dyn && (A[4] === undefined || A[4] instanceof Dyn)) ? null : move(M, ...A)),
  select: (M, f, [from, ...rest], tail, fromState) => {
    const A = [V.plainKey(fromState ? from : M.certain(from)), ...rest];
    if (typeof A[0] === 'number' && A[0] > 0) {
      const skip = A[0] - (A.length - 1) - 1;
      if (tail && skip > 0 && tail.kind !== 'va') return null; // select(2, f()): only the call knows how many results there are
      return new Multi(A.slice(A[0]), tail && skip > 0 ? M.skipTail(tail, skip) : tail);
    }
    if (A[0] !== '#') return null;
    return one(tail ? new LinLen(tail, A.length - 1) : A.length - 1);
  },
  // The interpreter checks the bounds of a numeric loop itself: assert(tonumber(R[i]), "'for' initial value must be a number"). The statement does
  // that as well; `x + 0` is the form in which the check of a value nobody knows reaches the decompiler (isCoercion in lib/dec/loops.js).
  assert: (M, f, A, tail, fromState) => (fromState || tail || !A.length || !(isCheckedNumber(A[0]) || M.truth(A[0]) === true) ? null : new Multi(A, null)),
  tonumber: (M, f, A, tail, fromState) => {
    if (fromState || tail || A.length !== 1) return null;
    const v = A[0], fact = factOf(v);
    if (v instanceof LinLen) return one(v);
    if (v instanceof Dyn && fact && !fact.text) { M.decided = true; return one(v); }
    return v instanceof Dyn ? one(binary(M, '+', v, 0)) : null;
  },
  'coroutine.wrap': (M, f, A, tail, fromState) => {
    const g = A[0], node = g instanceof VClosure || (typeof g === 'function' && g.node) ? g.node : null;
    if (!node || fromState) return null;
    const { loop, shape, skip } = helperLoop(node);
    return one(loop && loop.t === 'fornum' && g instanceof VClosure ? startCounting(M, g, loop, shape) : new GenIter(M.iterName(), shape, null, skip));
  },
  // the interpreter gives every closure its own environment; what the program does with setfenv stays
  setfenv: (M, f, A, tail, fromState) => (!fromState && (A[0] instanceof VClosure || (A[0] instanceof Dyn && A[0].i && A[0].i.c) || (typeof A[0] === 'function' && A[0].node)) ? one(A[0]) : null),
  getfenv: (M, f, A, tail, fromState) => (fromState || tail || !M.w.env ? null : one(M.w.env)),
  type: (M, f, A, tail) => {
    if (tail && !A.length) return null;
    if (A[0] instanceof Ctor) return one(ENG.typeName(A[0], f.lname));
    const t = typeOf(A[0]) || (A[0] instanceof Dyn && A[0].i && A[0].i.h && M.H && M.H.get(A[0].i.h) && M.H.get(A[0].i.h).cls === null ? 'table' : undefined);
    return t ? one(t) : null;
  },
  pcall: (M, f, A, tail, fromState) => {
    const g = A[0];
    if (fromState || !(g instanceof VClosure || (typeof g === 'function' && !g.lname))) return null;
    try { const r = M.apply(g, A.slice(1), tail, false); return new Multi([true, ...r.pre], r.tail); } catch (e) { if (!(e instanceof LuaError)) throw e; return new Multi([false, e.value === undefined ? e.message : e.value], null); }
  },
  next: (M, f, A, tail, fromState) => {
    const [t, k] = A;
    if (fromState || !isStatic(k)) return null;
    if (t instanceof LuaTable && !M.w.hostTables.has(t)) return new Multi(f(t, k), null);
    if (!(t instanceof VTab) || t.tail) return null;
    const ks = [...t.m.keys()], i = k === undefined ? 0 : ks.indexOf(k) + 1;
    return i < ks.length ? new Multi([ks[i], t.m.get(ks[i])], null) : one(undefined);
  },
  pairs: (M, f, A) => (A[0] instanceof Dyn || (A[0] instanceof LuaTable && M.w.hostTables.has(A[0])) || A[0] === undefined ? null : new Multi([M.w.g.next, A[0], undefined], null)),
  ipairs: (M, f, A) => (A[0] instanceof Dyn || (A[0] instanceof LuaTable && M.w.hostTables.has(A[0])) || A[0] === undefined ? null : new Multi([IPAIRS, A[0], 0], null)),
  'table.clear': (M, f, A) => (A[0] instanceof LuaTable && !M.w.hostTables.has(A[0]) ? NONE : null), // the VM forgets something: we may still need it
  'buffer.copy': (M, f, A) => writeBuffer(M, f, A, A[4] === undefined ? undefined : A[4]),
  'buffer.fill': (M, f, A) => writeBuffer(M, f, A, A[3]),
  rawequal: (M, f, A, tail) => (tail || A.length < 2 ? null : one(binary(M, '==', A[0], A[1]))),
};
const isCheckedNumber = v => v instanceof Dyn && v.e.t === 'bin' && v.e.op === '+' && v.e.r.t === 'num' && v.e.r.v === 0;
MODELS.unpack = MODELS['table.unpack'];
MODELS.typeof = MODELS.type;
for (const k of ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f32', 'f64', 'string', 'bits']) MODELS['buffer.write' + k] = (M, f, A) => writeBuffer(M, f, A, k === 'string' ? undefined : 8);
const IPAIRS = Object.assign(() => { throw new PEError('ipairs iterator'); }, { lname: 'ipairs.next' });

function writeBuffer(M, f, A, size) {
  if (!(A[0] instanceof LuaBuffer)) return null;
  const d = A.find(v => !isStatic(v));
  if (d) throw new CtlDyn('value written to an interpreter buffer', M.toE(d));
  const b = A[0], from = f.lname === 'buffer.writebits' ? A[1] >> 3 : A[1], n = size === undefined ? b.u8.length - from : size;
  M.patchBuffer(b, from, Math.min(n, b.u8.length - from), () => f(...A));
  return NONE;
}

function unpack(M, f, A) {
  const t = A[0], isOurs = !(t instanceof Dyn), bound = v => V.plainKey(isOurs ? M.certain(v) : v), i = A[1] === undefined ? 1 : bound(A[1]);
  let j = bound(A[2]);
  if (typeof i === 'number' && typeof j === 'number' && j - i > 4000) throw new PEError('huge unpack');
  if (t instanceof RegFile && j instanceof LinLen && typeof i === 'number') return M.openRange(i, j);
  if (t instanceof VTab && t.tail) {
    if (typeof i !== 'number' || !(j === undefined || (j instanceof LinLen && sameTail(j.tail, t.tail) && j.add === t.shift))) throw new PEError('unpack of an open list');
    const pre = [];
    for (let k = i; k <= t.shift; k++) pre.push(t.get(k));
    return new Multi(pre, i > t.shift + 1 ? M.skipTail(t.tail, i - t.shift - 1) : t.tail);
  }
  if (j === undefined && t instanceof VTab) { if (t.m.has('n')) j = t.get('n'); else { j = 0; while (t.m.has(j + 1)) j++; } }
  if (j === undefined && t instanceof LuaTable && !M.w.hostTables.has(t)) j = t.len();
  if (typeof i === 'number' && typeof j === 'number' && !(t instanceof Dyn)) {
    const pre = [];
    for (let k = i; k <= j; k++) pre.push(M.get(t, k));
    return new Multi(pre, null);
  }
  if (!(t instanceof Dyn)) { const d = [i, j].find(v => v instanceof Dyn); throw d ? new CtlDyn('range of an unpack', d.e) : new PEError('unpack range'); }
  return M.residualCall(f, A, null); // the program's own call: with the arguments it was written with
}

function move(M, a, f, e, t, b) {
  if (b === undefined) b = a;
  const isOurs = !(a instanceof Dyn) || !(b instanceof Dyn);
  [f, e, t] = [f, e, t].map(v => V.plainKey(isOurs ? M.certain(v) : v));
  if (typeof f === 'number' && typeof e === 'number' && e - f > 4000) throw new PEError('huge table.move');
  const known = typeof f === 'number' && typeof t === 'number';
  if (a instanceof RegFile && e instanceof LinLen && known) {
    const m = M.openRange(f, e);
    return store(M, b, t, m.pre, m.tail);
  }
  if (a instanceof VTab && a.tail && e instanceof LinLen) {
    if (!known || !sameTail(e.tail, a.tail) || e.add !== a.shift) throw new PEError('move of a part of an open list');
    if (a === b && f === 1) { // room for values in front
      const m = new Map();
      for (let i = 1; i <= a.shift; i++) m.set(i + t - 1, a.m.get(i));
      a.m = m; a.shift += t - 1;
      M.rewriteList(a);
      return one(b);
    }
    return store(M, b, t, Array.from({ length: Math.max(0, a.shift - f + 1) }, (_, i) => a.get(f + i)), a.tail);
  }
  if (typeof e !== 'number' || !known) {
    const d = [f, e, t].find(v => v instanceof Dyn);
    throw d ? new CtlDyn('range of a table.move', d.e) : new PEError('table.move range');
  }
  const vals = [], deps = []; // every value keeps its own origin
  for (let i = f; i <= e; i++) {
    const r0 = M.reads.length;
    vals.push(M.get(a, i)); deps.push(M.reads.slice(r0));
  }
  if (b instanceof Dyn) return setList(M, b, t, vals, null, deps);
  M.parallel(vals.map((v, i) => [b, t + i, v, deps[i]]), M.reads.length);
  return one(b);
}
// vals and then the open list `tail` go to b[at], b[at + 1], ...
function store(M, b, at, vals, tail) {
  const r0 = M.reads.length;
  if (b instanceof RegFile) {
    M.parallel(vals.map((v, i) => [b, at + i, v]), r0);
    M.openRegs(at + vals.length, tail, r0);
  } else if (b instanceof VTab && !b.tail) {
    vals.forEach((v, i) => M.put(b, at + i, v, r0));
    b.tail = tail; b.shift = at + vals.length - 1; b.pack = true;
  } else if (b instanceof Dyn) setList(M, b, at, vals, tail);
  else throw new PEError('move of an open list');
  return one(b);
}
function setList(M, b, start, vals, tail, deps) {
  if (!vals.length && !tail) return one(b);
  const [o, ...e] = M.once([b.e, ...vals.map(v => M.toE(v))]), h = b.i ? b.i.h : null;
  M.flushHeap();
  if (h && M.H && M.H.has(h) && !tail) {
    vals.forEach((v, i) => {
      const r0 = M.reads.length;
      if (deps) M.note(deps[i]);
      M.setField(h, start + i, v, r0);
    });
  } else { for (const v of vals) M.escape(v); if (h) M.escape(b); }
  M.emit({ t: 'setlist', o, start, vals: e, tail: tail ? M.tailE(tail) : null });
  return one(b);
}

// ---- iterators --------------------------------------------------------------------------------------------------------

// `for ... in` inside the interpreter: all items at once
function iterate(M, m) {
  let [f, o] = m.pre;
  if (f instanceof Lost) M.lostUse(f);
  if (o instanceof Lost) M.lostUse(o);
  if (f instanceof OpenList || f instanceof RegFile || f instanceof VTab || (f instanceof LuaTable && !M.w.hostTables.has(f))) { o = f; f = M.w.g.next; }
  if (f instanceof Sealed || o instanceof Sealed) return [];
  if (o instanceof RegFile) return []; // registers above the top are cleared: nothing reads them again
  if (o instanceof OpenList && o.outer) return [[1, M.open]];
  if (o instanceof OpenList) return M.C ? [...M.C].filter(c => c[1] & 2).map(c => [c[0], new Cell(c[0], true)]).sort((a, b) => a[0] - b[0]) : [];
  if (f && f.lname === 'ipairs.next') {
    const r = [];
    for (let i = 1; ; i++) { const v = M.get(o, i); if (v === undefined) return r; if (r.length > 1e5) throw new PEError('ipairs'); r.push([i, v]); }
  }
  if (f && f.lname === 'next') {
    if (o instanceof LuaTable && !M.w.hostTables.has(o)) return o.keys().map(k => [k, o.get(k)]);
    if (o instanceof VTab && !o.tail) return [...o.m].filter(([k]) => !(o.pack && k === 'n'));
  }
  if (typeof f === 'function' && f.node && isStatic(o) && isStatic(m.pre[2])) {
    const r = [];
    let c = m.pre[2];
    for (;;) {
      const v = M.apply(f, [o, c], null, false);
      c = M.nth(v, 0);
      if (!isStatic(c)) break;
      if (c === undefined) return r;
      r.push(Array.from({ length: Math.max(3, v.pre.length) }, (_, i) => M.nth(v, i)));
      if (r.length > 1e5) throw new PEError('iterator');
    }
  }
  throw new PEError('generic for in a handler');
}

// Loops of the program can run in a coroutine: `for a, b in f, s, c do yield(true, a, b) end`. `shape` is what every yield hands out: the number of
// a loop variable, a list of such numbers for a table of them, MARK for the constant that tells the interpreter that there was another iteration.
// `skip` parameters of the helper come before f, s, c (some builds pass a table of the interpreter first).
const MARK = null;
const helpers = new WeakMap();
function helperLoop(node) {
  let found = helpers.get(node);
  if (found) return found;
  helpers.set(node, found = { loop: null, shape: null, skip: 0 });
  eachStat(node.body, s => {
    if (s.t !== 'forin' && s.t !== 'fornum') return;
    const skip = s.t === 'forin' ? iterated(node, s.ex) : 0;
    const vs = s.t === 'forin' ? s.vs : [s.v], isVariable = e => e.t === 'local_' && vs.includes(e.b), number = e => vs.indexOf(e.b) + 1;
    eachStat(s.body, x => {
      if (x.t !== 'call' || found.shape) return;
      const args = x.e.a.map(strip), out = [];
      for (const a of args) {
        if (isVariable(a)) out.push(number(a));
        else if (a.t === 'table' && a.it.length && a.it.every(it => it.k === null && isVariable(strip(it.v)))) out.push(a.it.map(it => number(strip(it.v))));
        else if (a.t === 'true' || a.t === 'num' || a.t === 'str' || a.t === 'local_') out.push(MARK);
        else return;
      }
      Object.assign(found, { loop: s, shape: out, skip });
    }, false);
  }, true);
  return found;
}

// The loop runs over the last parameters of the helper, in order: number of parameters in front of them.
function iterated(node, list) {
  const ex = list.map(strip);
  if (ex.length === 1 && ex[0].t === 'vararg') return node.params.length;
  const skip = node.params.length - ex.length;
  return skip > 0 && ex.every((e, i) => e.t === 'local_' && e.b === node.params[skip + i]) ? skip : 0;
}

function generator(M, g, A, tail) {
  if (g.range) return count(M, g);
  if (A.length || tail) {
    const given = A.slice(g.skip);
    if (A.length < g.skip) throw new PEError('open arguments of an iterator helper');
    const a = M.once(given.map(v => M.toE(v))).slice();
    if (tail) a.push(M.tailE(tail));
    M.flushHeap(); M.flushCaptured(); for (const v of given) M.escape(v);
    M.emit({ t: 'geninit', d: g.d, a }); M.clobber();
    return NONE;
  }
  if (!g.shape) throw new PEError('unknown iterator helper');
  const id = M.callId(), res = i => ({ t: 'res', id, i });
  M.flushHeap(); M.flushCaptured(); M.emit({ t: 'gennext', d: g.d, id }); M.clobber();
  // the loop goes on while the first variable is not nil; that is what a constant in front of the values stands for
  return handOut(g.shape, i => new Dyn(res(i)), () => new Dyn(V.bin('~=', res(1), NIL)));
}

function handOut(shape, variable, goesOn) {
  const list = numbers => {
    const t = new VTab();
    numbers.forEach((n, i) => t.m.set(i + 1, variable(n)));
    return t;
  };
  return new Multi(shape.map(x => (x === MARK ? goesOn() : Array.isArray(x) ? list(x) : variable(x))), null);
}

// `for i = a, b, c do yield(true, i) end`: such a loop is written down the way other versions step it, with a counter that starts one step early
const counter = g => ({ t: 'var', n: g.d + '_i' });
function startCounting(M, g, loop, shape) {
  const frame = M.E;
  let range;
  M.E = g.frame;
  try { range = [loop.a, loop.b, loop.c].map(e => (e ? expr(g.unit, e)(M) : 1)); } finally { M.E = frame; }
  for (const v of range) if (v instanceof Lost) M.lostUse(v);
  if (!shape.includes(MARK)) throw new PEError('unknown iterator helper');
  const d = M.iterName(), constant = v => (typeof v === 'number' ? v : null);
  const kept = (what, v) => {
    if (constant(v) !== null) return v;
    const n = { t: 'var', n: `${d}_${what}` };
    M.assignPlace(n, M.toE(v), TRUTHY);
    return new Dyn(n, TRUTHY);
  };
  const limit = kept('l', range[1]), step = kept('n', range[2]), driver = new GenIter(d, shape, { limit: constant(limit), step: constant(step) });
  M.assignPlace(counter(driver), M.toE(M.bin('-', range[0], step)), TRUTHY);
  return driver;
}
function count(M, g) {
  const i = counter(g), { limit, step } = g.range, part = (what, v) => (v === null ? new Dyn({ t: 'var', n: `${g.d}_${what}` }, TRUTHY) : v);
  const by = part('n', step), up = step === null ? M.decide(new Dyn(V.bin('>', by.e, V.num(0)))) : step > 0;
  M.assignPlace(i, V.bin('+', i, M.toE(by)), TRUTHY);
  return handOut(g.shape, () => new Dyn(i, TRUTHY), () => new Dyn(V.bin(up ? '<=' : '>=', i, M.toE(part('l', limit)))));
}

module.exports = { operators, setList, unary, binary, equal, typeOf, libraryField, isName, field, call, generator, iterate, isPure, keepsLocals, u32 };

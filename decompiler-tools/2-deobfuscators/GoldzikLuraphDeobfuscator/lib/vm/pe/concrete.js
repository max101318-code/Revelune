'use strict';
// Protection functions that hide a constant. LPH_ENCSTR("text") becomes decrypt("bytes"), where decrypt first looks for signs of being
// watched (it walks through its own registers, compares metatables, ...). LPH_ENCNUM(1234) becomes a function that computes the number from
// other numbers and is called where it is written: (function(a, b, c) ... end)(-780901915, 2045601805, 331349825). Such functions are not
// worth showing. When the arguments are known they are run for real, in our runtime, and only the result stays in the program. Since v14.9 such
// a function can set key variables around it on the way (constants.js): those assignments stay as well.
// The evaluation of a decryptor ends with a gap, because nobody knows which register it looks at (`register index = r17`). When all calls of it have
// been replaced nothing creates the function any more, and the gap goes with it (dropUnreachable() in ../lift.js).
const V = require('./values');
const { Dyn, VTab, UpRange, OpenList, VClosure, Multi, isStatic, RT } = V;
const { LuaTable, LuaError, R } = RT;
const { UPV, text } = require('./state');

const FUEL = 5e6;               // steps; the decryptors of strings need some 10000
const UNKNOWN = { control: 'unknown' }; // thrown when the closure captures something that only exists at run time

const plain = v => v === undefined || typeof v === 'string' || typeof v === 'boolean' || V.isNumber(v);

// Interpreter values -> values of the runtime. `given`: numbers in captured variables (UPV + number of the upvalue) of a function that is known to
// use nothing else from outside.
class Builder {
  constructor(world, fn, given = null) {
    this.main = world.loaded.main; this.fn = fn; this.given = given; this.memo = new Map();
    this.cells = [];               // [number of the first upvalue, its cells, what they hold before the function runs]
    this.unknown = new LuaTable(); // stands for what a captured variable holds when nobody knows it
  }

  /** The function itself, with its captured variables. */
  build() { return this.closure(this.fn.node, this.fn.frame, this.fn.unit); }

  /** What the function assigned to captured variables: [number of the upvalue, value]. */
  assigned() {
    return this.cells.flatMap(([first, cells, before]) => before.map((v, j) => [first + j, cells.get(j), v]))
      .filter(([, now, v]) => now !== v).map(([i, now]) => [i, now]);
  }

  closure(node, frame, unit, made) {
    const f = RT.instantiate(node, this.main, b => this.value(frame[unit.slot(b)]), made);
    if (!f) throw UNKNOWN;
    return f;
  }

  value(v) {
    if (isStatic(v)) return v;
    if (this.memo.has(v)) return this.memo.get(v);
    const made = r => { this.memo.set(v, r); return r; };
    if (v instanceof VTab && !v.tail) {
      const t = made(new LuaTable());
      for (const [k, x] of v.m) t.set(k, this.value(x));
      return t;
    }
    if (v instanceof OpenList) return made(new LuaTable());
    if (this.given && v instanceof UpRange) {
      const cells = made(new LuaTable()), before = [];
      for (let i = v.i; i <= this.fn.nups; i++) before.push(this.given.has(UPV + i) ? this.given.get(UPV + i) : this.unknown);
      before.forEach((x, j) => cells.set(j, x));
      this.cells.push([v.i, cells, before]);
      return cells;
    }
    if (this.given && v instanceof Dyn && v.e.t === 'up') return undefined;
    if (v instanceof VClosure) return this.closure(v.node, v.frame, v.unit, made);
    const known = v instanceof Dyn && v.i ? v.i.c : null;
    if (!known || known.ups.length) throw UNKNOWN;
    return this.closure(known.fn.node, known.fn.frame, known.fn.unit, made);
  }
}

// Results of f(...A), or null when they are not certain: the function failed, did not end, did something or asked for a name that only the
// real host knows. `accept`: which values may be results.
function run(world, f, A, fuel = FUEL, accept = plain) {
  const rt = RT.runtimeOf ? RT.runtimeOf(world.g) : { seal() {} }, env = world.g._ENVT, meta = env.meta, watch = new LuaTable();
  let odd = false;
  watch.set('__index', () => { odd = true; return []; });
  watch.set('__newindex', () => { odd = true; return []; });
  env.meta = watch;
  rt.seal();
  R.fuel = fuel;
  try {
    const r = f(...A);
    return odd || rt.refused || !r.every(accept) ? null : r.slice();
  } catch (e) {
    if (e instanceof LuaError || e instanceof RangeError) return null;
    throw e;
  } finally {
    R.fuel = Infinity;
    rt.seal(false);
    env.meta = meta;
  }
}

const ARITHMETIC = /^(bit32|string|math)(\.(?!random|noise)|$)/;

// Does the function nothing but arithmetic? It reads no variable from outside and calls nothing but functions of the libraries for that. It may
// assign captured variables.
function isFormula(fn) {
  if (fn.formula !== undefined) return fn.formula;
  let found = fn.complete && !fn.tree, calls = 0;
  const look = e => {
    if (!found || !e || typeof e !== 'object') return;
    if (Array.isArray(e)) { e.forEach(look); return; }
    if (e.t === 'set' && e.d.t === 'up') { look(e.e); return; }
    if (e.t === 'global' ? !ARITHMETIC.test(e.v) : e.t === 'table' || e.t === 'closure' || e.t === 'up' || e.t === 'setidx') found = false;
    if (e.t === 'mcall') calls++;
    for (const k in e) if (typeof e[k] === 'object' && k !== 'to') look(e[k]);
  };
  for (const n of found ? fn.graph.order : []) { look(n.stmts); look(n.term); }
  return fn.formula = found && calls > 0;
}

/** Runs fn: its results and what it assigned to captured variables, or null when that is not certain. */
function outcome(world, fn, A, given) {
  const builder = new Builder(world, fn, given);
  try {
    const values = run(world, builder.build(), A), assigned = builder.assigned();
    return values && assigned.every(([, v]) => plain(v)) ? { values, assigned } : null;
  } catch (e) {
    if (e !== UNKNOWN) throw e;
    return null;
  }
}

/**
 * Results of calling the known closure `clo` with the arguments A as a Multi, or null when the call has to stay in the program. What the function
 * assigns to captured variables is assigned by the running function then.
 * inPlace: the function is called in the register it was created in, so nobody else has it
 * r0: where the reads of the callee and the arguments begin in the log of the machine
 */
function call(M, clo, A, inPlace, r0) {
  const { fn } = clo, world = M.w;
  if (!A.every(plain) || !RT.instantiate) return null;
  // since v14.9 every function captures the key variables, see constants.js; what they hold is known then
  const formula = inPlace && A.length > 1 && A.every(V.isNumber) && isFormula(fn);
  if (!formula && (!fn.guarded || clo.ups.length)) return null;
  const key = JSON.stringify(A.map(text));
  if (!fn.results.has(key)) fn.results.set(key, outcome(world, fn, A, formula ? fn.given : null));
  const r = fn.results.get(key), variable = i => clo.ups[i - 1];
  // the register of a variable whose scope has ended holds another one
  if (!r || r.assigned.some(([i]) => variable(i).kind === 'reg' && !(M.C && M.C.has(variable(i).r)))) return null;
  fn.hidden = true;
  for (const [i, v] of r.assigned) if (variable(i).kind === 'reg') M.setReg(variable(i).r, v, r0); else M.setUp(variable(i).i, 0, v, r0);
  return new Multi(r.values, null);
}

module.exports = { call, run, plain };

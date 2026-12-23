'use strict';
// The program that is being recovered: its functions, how closures are created and what functions know about each other.
const V = require('./values');
const { Dyn, Info, VTab, RegFile, UpRange, OpenList, Cell, VClosure, Lost, Clo, Multi, PEError, CtlDyn, isStatic, oid, RT } = V;
const { LuaTable, LuaError, LuaFloat, R } = RT;
const { unitOf } = require('./analyse');
const { Explorer, TimeUp } = require('./explore');
const { Translator } = require('./hostvalues');
const concrete = require('./concrete');
const { operators } = require('./host');
const { treeOf } = require('../native');
const { cpuNow } = require('../../rt/clock');
const { internalError } = require('../../bugs');
const { registers } = require('../native-simplify');
const keys = require('./keys');
const constants = require('./constants');
const truths = require('./truths');
const facts = require('./facts');


const scopeName = b => b.name.replace(/[^A-Za-z0-9_]/g, '_') + '$' + b.id; // key of a binding in closure.scope()

// The file may define globals in front of its program (`PerformHttpRequest = function(url, done) ... end`). They are variables of the script like
// those the program assigns; the host itself has functions without source, tables and one text.
const isOfScript = (name, v) => (typeof v === 'function' ? Boolean(v.node) : typeof v !== 'object' && v !== undefined && name !== '_VERSION');

// a function of the program, specialised to the values its closures are created with
class Fn {
  constructor(id, node, unit, frame, parent) {
    this.id = id; this.node = node; this.unit = unit; this.frame = frame; this.parent = parent;
    this.nups = 0;
    this.holds = new Map();    // numbers in the variables it captures, the latest ones: see keys.js
    this.shares = new Map();   // register or upvalue -> closures that captured it
    this.numbers = new Map();  // register or upvalue that closures share -> numbers it was assigned
    this.tried = new Set();    // sets of numbers it was evaluated with
    this.given = new Map();    // the ones it is evaluated with, and arguments
    this.isProven = false;     // they are the right keys, see confirm in keys.js
    this.passed = new Map();   // numbers its first call passes: ARG + number of the argument -> number
    this.traced = new Set();   // results that a caller cannot go on without
    this.consulted = new Set(); // results that a caller compares with a large number, once it was asked for them
    this.yields = new Map();   // the ones that are the same number at every return
    this.under = new Map();    // numbers from outside without which that was not certain
    this.truths = null;        // which results are neither nil nor false at every return
    this.trusts = false;       // it makes use of that when it calls others, see keys.js
    this.key = ''; this.solid = truths.NONE; // what makes it another function than others; captured variables that are never nil or false
    // see constants.js: what it can rely on, what it does rely on, what it assigns, its own variables that are no constants
    this.known = { values: new Map(), unsure: new Set(), early: new Map() };
    this.assumes = new Map(); this.summary = null; this.changing = new Set(); this.later = new Map(); this.rounds = 0;
    this.graph = null; this.busy = true; this.error = null; this.ms = 0;
    this.tree = null;          // syntax tree of a function that was never virtualised (then there is no graph)
    this.guarded = false;      // the function looks at its own registers: anti-tamper code, see concrete.js
    this.formula = undefined;  // it only computes a number, see concrete.js
    this.hidden = false;       // calls of it were replaced by their results
    this.results = new Map();  // results of calls that were run for real: arguments -> values or null
  }
  get unsure() { return this.known.unsure; }
  // upvalues that are written by this function or by closures it creates
  writes(i) { return this.tree ? this.tree.writes.includes(i) : this.busy || !this.graph || this.graph.M.upWrites.has(i); }
  get complete() { return !!this.tree || (!!this.graph && !this.error && !this.graph.failed.size); }
}

// peel: iterations of a loop with a known counter that are followed before the counter is given up;
// values, variants: most values of one component / most variants of one instruction;
// outline: only the main function, the ones it creates are not looked at; runs: most instructions of a function;
// inspect: dev/dump.js wants to see what was known at every instruction
const DEFAULTS = { totalMs: 60000, fnMs: 20000, peel: 1, values: 3000, variants: 6000, outline: false, runs: Infinity, inspect: false };

/**
 * Runs code of the VM for real, in the runtime the program was loaded with. The longest text of a script takes some million steps to decode, and a
 * decoder that is stopped on the way leaves its tables half done. What needs many times more never ends: after a few of those, the others get less.
 */
const STEPS = 1e8, FEWER_STEPS = 3e6, PATIENCE = 3;
function executor() {
  let patience = PATIENCE;
  const limited = f => (...a) => {
    R.fuel = patience > 0 ? STEPS : FEWER_STEPS;
    try {
      return f(...a);
    } catch (e) {
      if (!(e instanceof RT.Interrupt)) throw e;
      patience--;
      throw new RT.LuaError('code of the interpreter that decodes a value does not end');
    } finally {
      R.fuel = Infinity;
    }
  };
  return { index: limited(R.idx), store: limited(R.set), call: limited((f, args) => f(...args)) };
}

class World {
  constructor(loaded, opt = {}) {
    this.opt = { ...DEFAULTS, ...opt }; this.g = loaded.globals; this.loaded = loaded;
    const rt = RT.runtimeOf(this.g);
    this.R = rt ? rt.R : R;              // rules of the host: Lua 5.3 and later tell 1 from 1.0 and calculate with 64 bit integers
    this.operators = operators(this.R);
    this.fns = []; this.byKey = new Map(); this.frames = new WeakMap(); this.nodeIds = 0; this.stats = { widened: 0 };
    this.answers = new Map();  // results of virtualised helpers, see runVirtual
    this.readers = new Map();  // table whose fields are decoded when they are read -> field -> code of the instruction that did it
    this.macros = new Map();   // helper of the VM -> name of the macro whose call it stands for
    this.keyed = false;        // code is decrypted with numbers that the program keeps in registers
    this.predicates = false;   // functions compare large numbers they capture, see constants.js
    this.solid = new Map();    // Fn.key -> captured variables that are never nil or false, null when that proved to be wrong: see truths.js
    this.rounds = 0;
    const { debug } = this.g;
    this.nilFails = !(debug instanceof LuaTable && debug.get('setmetatable')); // no script can give nil and false a metatable with __index
    this.lenient = opt.lenient !== false;
    this.hostTables = new Map();
    for (const k of Object.keys(this.g)) if (this.g[k] instanceof LuaTable) this.hostTables.set(this.g[k], k);
    const env = loaded.env || (this.g.getfenv ? this.g.getfenv()[0] : rt ? rt.env : null);
    if (env) { this.hostTables.set(env, env.get('_G') === env ? '_G' : 'getfenv()'); env.isEnv = true; }
    this.env = env;
    this.exec = loaded.exec || executor();
    this.engine = loaded.typeName ? new Translator(this.exec, loaded.typeName) : null;
    this.objects = loaded.objects || new Map(); // engine objects behind global names
    this.assigned = new Set(); // names of builtins the program replaces (`print = function() end`): what they hold is not known then
    if (env) for (const k of env.keys()) if (typeof k === 'string' && isOfScript(k, env.get(k))) this.assigned.add(k);
    this.start = cpuNow(); this.deadline = this.start + this.opt.totalMs; this.fnDeadline = Infinity;
  }

  checkTime() {
    const t = cpuNow();
    if (t > this.deadline) throw new TimeUp('time limit');
    if (t > this.fnDeadline) throw new TimeUp('time limit of the function');
  }

  run() {
    const main = this.loaded.main, node = main.node, unit = unitOf(node);
    do {
      for (let known = -1; known !== this.assigned.size;) {
        known = this.assigned.size;
        this.fns = []; this.byKey.clear(); this.nodeIds = 0;
        this.main = this.evaluate(new Fn('main', node, unit, this.frameOf(main, unit), null));
        keys.confirm(this);
      }
    } while (truths.learn(this, (cpuNow() - this.start) / this.opt.totalMs));
    // one function outside of the VM that shows traces of Luraph's compiler means that all of them went through it
    const trees = this.fns.map(f => f.tree).filter(Boolean);
    if (trees.some(t => t.compiled)) trees.filter(t => !t.compiled).forEach(registers);
    return this;
  }

  // value of a global or library field for the program; undefined when only the running program knows it
  builtin(name, v) { return this.assigned.has(name) ? undefined : v; }
  // The program writes to a global or library field. One that was a constant so far is none: everything is evaluated once more.
  // A new member of the library of texts is noted as well: ("text"):startsWith("t") finds it, see Machine.get.
  assigns(name, v) { if (v !== undefined || name.startsWith('string.')) this.assigned.add(name); }

  evaluate(fn) {
    this.fns.push(fn);
    const first = this.fns.length;
    const start = () => {
      fn.given = new Map(this.predicates ? fn.known.values : []);
      fn.assumes = new Map(fn.given);
      this.explore(fn);
    };
    start();
    if (constants.wanted(this, fn)) { this.forget(first); start(); }
    while (constants.refuted(this, fn)) start();
    keys.supply(this, fn, fn.holds);
    return fn;
  }
  explore(fn) {
    fn.busy = true; fn.error = null;
    const saved = this.fnDeadline, t0 = cpuNow(), graph = fn.graph = new Explorer(this, fn);
    // a function that takes too long is one gap, without the main function there is no result: it may use half of the time
    this.fnDeadline = t0 + (fn.parent ? this.opt.fnMs : Math.max(this.opt.fnMs, this.opt.totalMs / 2));
    try { facts.within(() => graph.run()); } catch (e) {
      const isKnown = e instanceof TimeUp || e instanceof PEError || e instanceof LuaError;
      if (!isKnown && !(this.lenient && e instanceof Error)) throw e;
      fn.error = isKnown ? e.message : internalError(e); // a mistake of the evaluator costs one function, not the script
      graph.reach();
    } finally {
      graph.finish(this.opt.inspect);
    }
    const ms = cpuNow() - t0;
    fn.busy = false; fn.ms += ms;
    this.fnDeadline = saved + ms; // the parent's clock stood still
    if (this.opt.onFunction) this.opt.onFunction(this.fns.length);
  }
  /** Functions from number `first` on were only created by an attempt that failed. */
  forget(first) {
    const gone = new Set(this.fns.splice(first));
    for (const [k, fn] of this.byKey) if (gone.has(fn)) this.byKey.delete(k);
  }

  fnById(id) { return this.fns.find(f => f.id === id); }

  // values of the host's engine types in the form the evaluator works with
  own(v) { return this.engine ? this.engine.own(v) : v; }

  // ---- functions that exist since the VM was set up ----

  frameOf(f, unit) {
    let t = this.frames.get(f);
    if (!t) {
      const scope = f.scope();
      t = new Array(unit.names.length).fill(undefined);
      for (const b of f.node.free) t[unit.slot(b)] = this.own(scope[scopeName(b)]);
      this.frames.set(f, t);
    }
    return t.slice();
  }
  // a helper that changes variables around it can only run for real
  runConcrete(M, f, A, tail) {
    if (tail || !A.every(isStatic)) throw new PEError('helper with side effects');
    try { return new Multi(this.exec.call(f, A).map(v => this.own(v)), null); } finally { this.frames.delete(f); }
  }

  // A helper that is itself a dispatch loop (key mixer, decryptor of a macro) runs for real. The same arguments give the same answer: a prototype
  // it returns must stay the same object. Returns null when the result is not certain, e.g. because the key is wrong and the helper fails.
  runVirtual(f, A) {
    const key = A.every(concrete.plain) ? JSON.stringify([oid(f), ...A.map(v => [typeof v, String(v)])]) : null;
    if (key && this.answers.has(key)) return this.answers.get(key);
    // Decrypting and unpacking takes 20 - 35 steps per byte. With a wrong key the helper reads garbage, that may keep it busy for ages.
    const steps = 1e6 + 50 * A.reduce((n, v) => n + (typeof v === 'string' ? v.length : 0), 0);
    const r = concrete.run(this, f, A, steps, v => concrete.plain(v) || (v instanceof LuaTable && !this.hostTables.has(v)));
    const answer = r && new Multi(r, null);
    if (key) this.answers.set(key, answer);
    return answer;
  }

  /**
   * Field k of the table o, which has a metatable. The first instruction that reads a constant decodes it (__index), from its own operands, and the
   * table keeps the result. Behind a wrong key, and on ways the program never takes, these operands are garbage, and so is the constant. An
   * instruction that looks different decodes its own, unless there is nothing left to decode.
   * base: the running instruction, see Explorer
   */
  field(o, k, base) {
    const found = o.get(k);
    if (!base || base.pc !== k) return found === undefined ? this.exec.index(o, k) : found;
    if (!this.readers.has(o)) this.readers.set(o, new Map());
    const readers = this.readers.get(o);
    if (found !== undefined) {
      if (!readers.has(k) || looksLike(readers.get(k), base.code)) return found;
      o.set(k, undefined);
    }
    let v;
    try { v = this.exec.index(o, k); } catch (e) { if (found === undefined || !(e instanceof LuaError)) throw e; }
    if (o.get(k) !== undefined) readers.set(k, base.code); else if (found !== undefined) o.set(k, v = found);
    return v;
  }

  // ---- closures ----

  makeClosure(M, c) {
    if (c.made) return c.made;
    const b = new Binder(M, c), unit = b.unit;
    const known = constants.captured(M, b.ups), key = b.key + constants.identity(known);
    let fn = this.byKey.get(key);
    if (!fn) {
      fn = new Fn('F' + this.fns.length, c.node, unit, b.frame, M.fn);
      fn.nups = b.ups.length; fn.holds = keys.captured(M, b.ups); fn.known = known;
      fn.key = key; fn.solid = (this.solid && this.solid.get(key)) || truths.NONE;
      this.byKey.set(key, fn);
      fn.tree = treeOf(fn, this);
      if (fn.tree || this.opt.outline) { fn.busy = false; this.fns.push(fn); } else this.evaluate(fn);
    }
    const captured = [];
    keys.share(M, fn, b.ups);
    for (const u of b.ups) if (u.kind === 'reg') truths.note(M, u.r, M.peek(u.r));
    b.ups.forEach((u, i) => {
      const w = fn.writes(i + 1);
      if (u.kind === 'reg') captured.push([u.r, w]);
      else if (u.kind === 'up' && w) M.upWrites.add(u.i);
    });
    const clo = new Clo(fn, b.ups, `${M.id}/${M.out.length}`, `${M.fn.id}/${M.node.id}`, M.node.visits);
    return c.made = { e: { t: 'closure', fn: fn.id, ups: b.ups }, clo, captured };
  }

  // call of a closure whose function is known; null: an ordinary call
  knownCall(M, clo, f, A, tail, r0) {
    keys.called(this, M, clo.fn, A);
    return tail ? null : concrete.call(M, clo, A, !!clo.home && f.e.t === 'reg' && clo.home[0] === M.fn && clo.home[1] === f.e.i, r0);
  }

  // ---- diagnostics ----

  show(e) { return require('../show').expr(e); }
}

// Is this the same instruction? A decoder may take the operand away that it has used.
const looksLike = (a, b) => a.length === b.length && a.every((x, i) => x === undefined || b[i] === undefined || Object.is(x, b[i]));

// `local q; q = function(...) ... q == T[27] ... end`: what the running closure sees under its own name. The interpreter only compares it, so one
// known object per function literal that is equal to nothing else does.
const selves = new WeakMap();
function selfOf(node) {
  let f = selves.get(node);
  if (!f) {
    f = Object.assign(() => { throw new PEError('the interpreter calls the running closure'); }, { node, scope: () => ({}) });
    selves.set(node, f);
  }
  return f;
}

// Turns the interpreter variables a function literal refers to into the frame of a new function: cells become upvalues, unknown values are
// captured by value, everything static is part of the function's identity.
class Binder {
  constructor(M, c) {
    this.M = M; this.c = c; this.ups = []; this.memo = new Map(); this.parts = [oid(c.node)];
    this.unit = unitOf(c.node);
    this.frame = new Array(this.unit.names.length).fill(undefined);
    for (const b of c.node.free) this.frame[this.unit.slot(b)] = this.bind(c.frame[c.unit.slot(b)]);
    this.key = this.parts.join('|');
  }

  up(u) { this.ups.push(u); return this.ups.length; }

  bind(v) {
    if (v === this.c) { this.parts.push('self'); return selfOf(v.node); }
    if (v instanceof LuaFloat) { this.parts.push(`f${v.v}`); return v; }
    if (isStatic(v)) { this.parts.push(typeof v === 'function' || (typeof v === 'object' && v !== null) ? 'o' + oid(v) : typeof v + v); return v; }
    if (v instanceof Dyn) {
      const truth = v.i ? v.i.truth : undefined, known = v.i && (v.i.c || truth !== undefined) ? new Info(v.i.c ? true : truth, undefined, undefined, v.i.c) : null;
      this.M.escape(v);
      const i = this.up({ kind: 'val', e: v.e });
      // Another way to this instruction may bring a value that is not known to be true or false: that one gets a function of its own.
      if (known && !known.c) this.M.decided = true;
      this.parts.push(known ? (known.c ? 'v' + known.c.fn.id : 'v ' + truth) : 'v');
      return new Dyn({ t: 'up', i, off: 0, copy: true }, known);
    }
    if (this.memo.has(v)) { this.parts.push('@'); return this.memo.get(v); }
    if (v instanceof VTab) return this.table(v);
    if (v instanceof Cell) {
      const [rk, ik] = this.M.cellKeys, t = new VTab();
      t.m.set(rk, new UpRange(this.up({ kind: 'reg', r: v.r }))); t.m.set(ik, 0);
      this.parts.push('c1'); this.memo.set(v, t);
      return t;
    }
    if (v instanceof VClosure) {
      const frame = v.frame.slice(), r = new VClosure(v.node, frame, v.unit);
      this.memo.set(v, r); this.parts.push('f' + oid(v.node));
      for (const b of v.node.free) frame[v.unit.slot(b)] = this.bind(v.frame[v.unit.slot(b)]);
      return r;
    }
    if (v instanceof OpenList) return new OpenList();
    if (v instanceof Lost) this.M.lostUse(v);
    throw new PEError('closure over ' + v.constructor.name);
  }

  table(v) {
    const t = new VTab();
    this.memo.set(v, t);
    let regs = null, rk;
    for (const [k, x] of v.m) if (x instanceof RegFile || x instanceof UpRange) { regs = x; rk = k; }
    if (regs) return this.cell(v, t, regs, rk);
    t.frozen = true; t.pack = v.pack; t.counted = v.counted; v.bound = true; // a later change would not reach the function any more
    this.parts.push('{');
    for (const [k, x] of v.m) {
      this.parts.push(typeof k === 'object' ? oid(k) : k); t.m.set(k, this.bind(x));
      if (typeof x === 'number' || typeof x === 'string') this.constant(t, k, x, v.origins === null ? undefined : v.origins.get(k));
    }
    if (v.tail) throw new PEError('closure over an open list');
    this.parts.push('}');
    return t;
  }

  // A captured constant is known inside of the function. It is listed all the same, because the source may have had a variable for it.
  constant(t, k, v, from) {
    const e = typeof v === 'number' ? V.num(v) : { t: 'str', v };
    if (from >= 0) e.r = from; else if (from < 0) e.up = -from;
    if (t.origins === null) t.origins = new Map();
    t.origins.set(k, this.up({ kind: 'val', e }));
  }

  // {registers, index} or, for several neighbouring registers, {registers, first, count}
  cell(v, t, regs, rk) {
    const nums = [...v.m].filter(([k, x]) => k !== rk && V.isNumber(x)).map(([k, x]) => [k, V.plainKey(x)]);
    for (const [k, x] of v.m) if (k !== rk && !isStatic(x)) throw x instanceof Lost ? new CtlDyn('cell', V.NIL) : new PEError('unusual upvalue cell');
    let ik = nums.length ? nums[0][0] : undefined, count = 1;
    if (nums.length > 1) {
      if (this.M.cellKeys && nums.some(n => n[0] === this.M.cellKeys[1])) ik = this.M.cellKeys[1];
      count = nums.find(n => n[0] !== ik)[1];
    }
    const first = V.plainKey(v.m.get(ik)), i = this.ups.length + 1;
    if (typeof first !== 'number') throw new PEError('upvalue cell without index');
    for (let j = 0; j < count; j++) this.up(regs instanceof RegFile ? { kind: 'reg', r: first + j } : { kind: 'up', i: regs.i + first + j });
    for (const [k, x] of v.m) t.m.set(k, k === rk ? new UpRange(i) : k === ik ? 0 : x);
    this.parts.push('c' + count);
    return t;
  }
}

module.exports = { World, Fn };

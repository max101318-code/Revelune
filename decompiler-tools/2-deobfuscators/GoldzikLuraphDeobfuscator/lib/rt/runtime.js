// Not strict on purpose, see where.js.
/*
 * Lua in JS: values (value.js), operators (ops.js), compiler (writer.js, compile.js) and libraries (lib/), put together per host
 * profile (profiles.js). There is no way from Lua code to files, processes or the network.
 *
 *   const rt = new Runtime('roblox');          one independent Lua state
 *   rt.env                                      its global table; rt.define(name, f) adds a builtin
 *   const f = rt.load(source, '=chunk');        compiled main function; LuaSyntaxError if it does not parse
 *   f(...args)                                  -> array of results; Lua errors are thrown as LuaError (.value)
 *   rt.limit({ steps, ms })                     stops runaway programs with an Interrupt
 *
 * Lua closures are JS functions with .node (their AST) and .scope() (values of captured variables by name$id). Builtins have .lname.
 * The functions behind that are the interface the loader and the partial evaluator use: mkGlobals(), compile(), R.
 */
const values = require('./value');
const { makeOps } = require('./ops');
const { makeSupport } = require('./support');
const { Chunk, chunkOf } = require('./compile');
const { makeChecks } = require('./lib/args');
const { PROFILES } = require('./profiles');
const engine = require('./lib/engine');
const limits = require('./limits');
const { cpuNow } = require('./clock');
const { parse } = require('../lang/parser');
const { numstr, parseNumber } = require('./numfmt');
const { LuaTable, LuaError, Interrupt } = values;

// Builtins whose result depends on more than their arguments, or that do something. A sealed runtime (see seal()) refuses to run them.
const EFFECTS = new RegExp('^(print|warn|setfenv|loadstring|load|newproxy|gcinfo|require|collectgarbage|wait|spawn|delay|tick|time|elapsedTime|'
  + '(os|io|debug|task)\\..*|coroutine\\.(running|isyieldable)|math\\.(random|randomseed))$');

function guarded(rt, name, f) {
  const refuse = () => { rt.refused++; return new LuaError(`opaque builtin called: ${name}`); };
  // giving a new function its environment is something every VM does with its closures
  const harmless = name === 'setfenv' ? args => typeof args[0] === 'function' : () => false;
  const g = (...args) => { if (rt.sealed && !harmless(args)) throw refuse(); return f(...args); };
  if (f.g) g.g = (...args) => { if (rt.sealed) throw refuse(); return f.g(...args); };
  return g;
}

class Runtime {
  constructor(profile = 'roblox') {
    this.profile = typeof profile === 'string' ? PROFILES[profile] : profile;
    if (!this.profile) throw new Error(`unknown host profile '${profile}'`);
    const { luau, version, floats, jit } = this.profile;
    const R = makeSupport(makeOps({ luau, version, floats, jit: !!jit, binaryNumerals: !!jit }));
    this.R = R;
    R.chunkOf = chunkOf;
    this.sealed = false;
    this.refused = 0; // calls that failed because of that; the program may have caught the error
    this.ownEnvironments = false; // true once functions exist whose environment is not this.env
    this.started = process.hrtime.bigint();
    this.output = text => { process.stdout.write(Buffer.from(text, 'latin1')); }; // receives what print and io.write produce
    this.onLoad = null; // (source, chunk name, compile) -> results: replaces loadstring and load
    this.onChunk = null; // (Chunk, AST): sees everything that gets compiled before it runs
    this.env = this.globals();
  }

  now() { return Date.now(); } // host clock in ms, for os.time
  clock() { return Number(process.hrtime.bigint() - this.started) / 1e9; }
  stop(why) { return new Interrupt(why); }

  // ---- libraries ----
  // makes a JS function (args) -> [results] callable from Lua under a name
  builtin(name, f) {
    const g = EFFECTS.test(name) ? guarded(this, name, f) : f;
    g.lname = f.lname = name;
    f.builtin = g; // the function value that Lua code sees; the version for coroutines knows it, too
    if (g.g) g.g.builtin = g;
    return g;
  }
  library(prefix, functions, constants = {}) {
    const t = new LuaTable(), named = new Set();
    for (const [k, f] of Object.entries(functions)) {
      t.set(k, named.has(f) ? f.builtin : this.builtin(`${prefix}.${k}`, f)); // string.gfind is string.gmatch, and that is what it is called
      named.add(f);
    }
    for (const [k, v] of Object.entries(constants)) t.set(k, v);
    return t;
  }

  globals() {
    const { R, profile } = this, A = makeChecks(R), env = new LuaTable();
    const { table, unpack, next } = require('./lib/table')(R, A), math = require('./lib/math')(R, A), utf8 = require('./lib/utf8')(R, A);
    const { os, io } = require('./lib/system')(R, A, this), debug = require('./lib/debug')(R, A), bits = require('./lib/bits');
    const coroutine = require('./lib/coroutine')(R, A), task = engine.taskLibrary(R, A, coroutine);
    R.onThreadError = message => this.output(`[thread error] ${R.tostr(message)}\n`);
    const all = {
      ...require('./lib/base')(R, A, this), ...require('./lib/control')(R, A, this), unpack, next,
      string: this.library('string', require('./lib/string')(R, A)),
      table: this.library('table', table),
      math: this.library('math', math.functions, math.constants),
      coroutine: this.library('coroutine', coroutine),
      task: this.library('task', task),
      wait: Object.assign(seconds => task.wait(seconds), { g: seconds => task.wait.g(seconds) }),
      spawn: (...a) => task.spawn(...a),
      delay: (...a) => task.delay(...a),
      tick: () => [this.now() / 1000],
      time: () => [this.clock()],
      elapsedTime: () => [this.clock()],
      os: this.library('os', os),
      io: this.library('io', io),
      debug: this.library('debug', debug),
      utf8: this.library('utf8', utf8.functions, utf8.constants),
      bit32: this.library('bit32', bits.bit32(R, A)),
      buffer: this.library('buffer', bits.buffer(R, A)),
      bit: this.library('bit', bits.bit(R, A)),
      jit: this.library('jit', { status: () => [true], on: () => [], off: () => [], flush: () => [] }, { version: 'LuaJIT 2.1.0-beta3', version_num: 20100, os: 'Linux', arch: 'x64' }),
      require: name => { throw R.fail(`module '${R.tostr(name)}' not found`); },
    };
    for (const name of profile.globals) {
      const v = all[name];
      if (v === undefined) continue;
      env.set(name, typeof v === 'function' ? this.builtin(name, v) : v);
    }
    // table.unpack and unpack are the same function where both exist
    if (env.get('unpack')) env.get('table').set('unpack', env.get('unpack'));
    if (!profile.luau && profile.version < 5.2 && !profile.jit) env.get('table').set('unpack', undefined);
    const strings = new LuaTable();
    strings.set('__index', env.get('string'));
    if (profile.luau) strings.set('__metatable', 'The metatable is locked');
    R.stringMeta = strings;
    env.set('_VERSION', profile.versionText);
    env.isEnv = true;
    if (profile.luau) {
      for (const name of engine.LIBRARIES) env.set(name, engine.library(name, R));
      env.set('_G', new LuaTable()); // on Roblox not the environment, but a table all scripts share
      env.set('shared', new LuaTable());
    } else env.set('_G', env);
    return env;
  }
  define(name, f) { this.env.set(name, this.builtin(name, f)); }

  // ---- programs ----
  compile(ast, name = '=(load)', env = undefined) {
    if (env !== undefined) this.ownEnvironments = true;
    const chunk = new Chunk(ast, this.R, name);
    if (this.onChunk) this.onChunk(chunk, ast);
    return chunk.factory(0)([env || { t: this.env }]);
  }
  load(source, name = source, env = undefined) {
    return this.compile(parse(source, { dialect: this.profile.dialect }), name, env);
  }
  limit({ steps = Infinity, ms = Infinity } = {}) {
    limits.fuel = steps;
    limits.deadline = ms === Infinity ? Infinity : cpuNow() + ms;
  }

  /** Runs `work` in a world where game, workspace, ... exist: whatever the program does with them is reported to R.onOpaque(name). */
  withEngine(work) {
    if (!this.profile.luau) return work();
    const moveOut = engine.moveIn(this.env, this.R);
    try { return work(); } finally { moveOut(); }
  }

  // The partial evaluator runs helpers of the interpreter for real. While the runtime is sealed, builtins with effects fail in there
  // instead of giving an answer that is only valid now.
  seal(on = true) { this.sealed = on; if (on) this.refused = 0; }
}

// ---- interface of the loader and the partial evaluator --------------------------------------------------------------------------------
const runtimes = new WeakMap(); // object returned by mkGlobals() -> Runtime

// The operators outside of any program. Strings find their methods in the runtime that was created last.
const R = makeSupport(makeOps({ luau: true, version: 5.1, floats: false }));

// globals as a JS object: g.string, g.print = f, Object.keys(g); g._ENVT is the table behind it
function facade(rt) {
  const g = new Proxy({}, {
    get: (_, k) => (k === '_ENVT' ? rt.env : typeof k === 'string' ? rt.env.get(k) : undefined),
    set: (_, k, v) => { rt.env.set(k, v); return true; },
    has: (_, k) => k === '_ENVT' || rt.env.get(k) !== undefined,
    deleteProperty: (_, k) => { rt.env.set(k, undefined); return true; },
    ownKeys: () => rt.env.keys().filter(k => typeof k === 'string'),
    getOwnPropertyDescriptor: (_, k) => {
      const value = typeof k === 'string' ? rt.env.get(k) : undefined;
      return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
    },
  });
  runtimes.set(g, rt);
  return g;
}

function mkGlobals(profile = 'roblox') {
  const rt = new Runtime(profile);
  R.stringMeta = rt.R.stringMeta;
  return facade(rt);
}

/** Runtime behind the object that mkGlobals() returned. */
const runtimeOf = g => runtimes.get(g);

/** @returns main function of the chunk with the given globals (from mkGlobals(), or any object: name -> value) */
function compile(ast, globals, name) {
  let rt = runtimes.get(globals);
  if (rt === undefined) {
    rt = new Runtime();
    for (const k of Object.keys(globals)) if (k !== '_ENVT') rt.env.set(k, globals[k]);
  }
  return rt.compile(ast, name);
}

/**
 * A closure of the function literal `node` as if the code around it had run, or null when that is not possible.
 * near: any closure from the same chunk; valueOf(binding) -> value of a variable that the function captures;
 * made(closure) is called before the values of variables are asked for that may refer to the function itself
 */
function instantiate(node, near, valueOf, made = () => {}) {
  const chunk = chunkOf(near.node);
  return chunk && chunk.funcs[node.id] === node ? chunk.instantiate(node, near.ups[0], valueOf, made) : null;
}

function tonumber(v, base) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return undefined;
  if (base === undefined || base === 10) return parseNumber(v);
  const n = parseInt(v, base);
  return n !== n ? undefined : n;
}

module.exports = {
  Runtime, mkGlobals, runtimeOf, compile, instantiate, R, PROFILES, limits,
  tostr: R.tostr, numstr, tonumber, ...values,
};

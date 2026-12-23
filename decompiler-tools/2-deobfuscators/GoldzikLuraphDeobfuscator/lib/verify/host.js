'use strict';
// Common part of all hosts: records what a script does and runs its threads with a deterministic scheduler in virtual time.
//
//   const host = createHost('roblox');            (hosts.js)
//   host.run(host.compile(source, 'Script'));     main script, then host.drive(3): timers, signals and callbacks
//   host.events                                    [{ kind, name, args, where }], see trace.js
const E = require('./exec');
const { compile } = require('./codegen');
const { parse } = require('../lang/parser');
const { createGlobals } = require('./std');
const base = require('./std/base');
const { restartAddresses } = require('../rt/value');
const { PROFILES } = require('../rt/profiles');
const { cpuNow } = require('../rt/clock');
const { Unknown, hash } = require('./unknown');
const { X, LuaTable, LuaBuffer, LuaThread, LuaVector, LuaError, HostObject, Stop, native } = E;

const FRAME = 1 / 60;
const EPOCH = 1735689600; // the virtual clock starts at 2025-01-01 00:00:00 UTC unless options.epoch says otherwise
const NONE = Object.freeze([]);
const PORTION = 1e6; // steps between two looks at the clock
const PLAIN_TYPES = new Set(['nil', 'boolean', 'number', 'string']); // of values that are no objects

const DEFAULTS = {
  steps: 1e9, // budget of the whole run, counted in function calls and loop iterations
  epoch: EPOCH, // date and time at the start, in seconds since 1970
  time: 0, // seconds of CPU time after which the run is cut off as if the steps were used up; 0 = no limit
  sliceSteps: 4e7, // budget of one uninterrupted stretch after the main script
  waits: 8, // how often one thread may wait before it is left sleeping, i.e. iterations of `while task.wait() do`
  maxEvents: 20000,
  maxReads: 5000, // reads that are recorded; scripts may poll their host in every frame
  maxThreads: 2000,
  progress: null, // called with the number of steps so far, about once in a million steps
  oneLine: false, // see lineOf()
  frameless: false, // see showsFrames()
  plain: false, // the main script is expected not to wait for anything: several times faster, but run() throws a Restart if it does
};

/** Source text for a value in a trace: independent of addresses, key order and object identity. */
class Printer {
  constructor(host) {
    this.host = host;
  }

  show(v, depth = 0, seen = new Set()) {
    switch (typeof v) {
      case 'undefined': return 'nil';
      case 'boolean': case 'bigint': return String(v);
      case 'number': return Number.isInteger(v) ? E.numstr(v) : E.numstr(Number(v.toPrecision(12)));
      case 'string': return this.text(v);
      case 'function': return v.node ? '<function>' : `<function ${v.lname || ''}>`;
    }
    if (v instanceof LuaTable) return this.table(v, depth, seen);
    if (v instanceof LuaVector) return `Vector3(${[v.x, v.y, v.z].map(n => this.show(n)).join(', ')})`;
    if (v instanceof LuaThread) return '<thread>';
    if (v instanceof LuaBuffer) return `<buffer ${v.u8.length} ${hash(String.fromCharCode(...v.u8.subarray(0, 4096))).toString(16)}>`;
    if (v instanceof HostObject) return this.host.showObject(v);
    return `<${E.tname(v)}>`;
  }

  text(s) {
    const clean = s.replace(/0x[0-9a-f]{8,16}/g, '0xADDR'); // addresses in tostring(table)
    const cut = clean.length > 300 ? `${clean.slice(0, 200)}...[${clean.length} bytes ${hash(clean).toString(16)}]` : clean;
    return `"${cut.replace(/[\\"\x00-\x1f\x7f-\xff]/g, c => (
      c === '"' || c === '\\' ? `\\${c}` : c === '\n' ? '\\n' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`))}"`;
  }

  table(t, depth, seen) {
    if (depth > 4 || seen.has(t)) return '{...}';
    seen.add(t);
    const parts = [];
    let n = 0; // not #t, which depends on the history of the table when it has holes
    while (t.get(n + 1) !== undefined) n++;
    for (let i = 1; i <= n && i <= 60; i++) parts.push(this.show(t.get(i), depth + 1, seen));
    const named = [];
    for (const k of t.keys()) {
      if (typeof k === 'number' && Number.isInteger(k) && k >= 1 && k <= n) continue;
      const key = typeof k === 'string' && /^[A-Za-z_]\w*$/.test(k) ? k : `[${this.show(k, depth + 1, seen)}]`;
      named.push(`${key} = ${this.show(t.get(k), depth + 1, seen)}`);
      if (named.length > 200) break;
    }
    seen.delete(t);
    if (n > 60) parts.push(`... ${n} items`);
    return `{${[...parts, ...named.sort()].join(', ')}}`;
  }
}

class Host {
  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.dialect = 'luau';
    this.events = [];
    this.reads = 0;
    this.missing = new Map(); // engine features a script asked for that the host does not have -> count
    this.printer = new Printer(this);
    this.now = 0; // virtual seconds since the start
    this.queue = []; // sleeping threads: { time, order, co, args }
    this.order = 0;
    this.threads = 0;
    this.connections = []; // { label, fire(round) }
    this.callbacks = new Map(); // function -> label
    this.clockReads = 0;
    this.unseeded = 0; // random number generators the script created without a seed
    this.loading = false; // the protection of the original is running, not the program
    this.prologue = null; // what happened before the program began, see trace.js
    this.dateReads = 0; // a key made from the date only works on the days the script was made for
    this.left = this.options.steps; // steps that are not used yet
    this.deadline = this.options.time ? cpuNow() + this.options.time * 1000 : Infinity;
    this.cpu = this.cpu.bind(this);
    this.unix = this.unix.bind(this);
    restartAddresses();
    this.G = this.createGlobals();
    this.env = this.G; // environment of the script
  }

  createGlobals() {
    E.setStyle(PROFILES.roblox);
    const G = createGlobals({ host: this, compile: (source, name) => this.compile(source, E.chunkId(name)) });
    const print = kind => native(kind, (...a) => {
      this.record(kind, '', [a.map(v => this.printText(v)).join(' ')], true);
      return NONE;
    });
    G.set('print', print('print'));
    G.set('warn', print('warn'));
    // These two stay in results, see diff.js. A script that catches the error of LPH_CRASH() goes on, where the VM of its original may spin.
    for (const name of ['LPH_CRASH', 'LPH_ENCFUNC']) {
      G.set(name, native(name, () => {
        X.th.beyond = name === 'LPH_CRASH';
        throw new LuaError(name);
      }));
    }
    return G;
  }

  /**
   * The line of a call level a script is told when it asks (debug.info, debug.getinfo). Under the VM every instruction of a program is in the
   * line of the interpreter, and authors count on it: a script whose own calls are in different lines was taken apart by somebody. With
   * options.oneLine a recovered script passes such a test as its original does. Error messages keep the real lines.
   */
  lineOf({ f, line }) { return this.options.oneLine && line > 0 && f && f.node ? 1 : line; }

  /**
   * Names of functions and the text of debug.traceback() are those of the interpreter under the VM and ours in a recovered script. Authors make
   * checksums of them, so both sides of a comparison get the same ones (options.frameless) while the program runs; the protection sees the real ones.
   * Built-in functions always keep their names, which are the same on both sides: the protection of v14.9 and later goes on checking them while the
   * program runs, and hangs when they are wrong.
   */
  showsFrames() { return !this.options.frameless || this.loading; }

  // ---- time ----

  /**
   * os.clock(). The clock only moves when threads sleep, so that the protected original, which reads it more often, sees the same times.
   * A busy loop that waits for time to pass gets it after a while.
   */
  cpu() {
    if (++this.clockReads > 2000) this.now += 0.001;
    return this.now + 0.25;
  }

  unix() {
    this.dateReads++;
    return this.options.epoch + this.cpu();
  }

  // ---- recording ----

  /** `kind`: see trace.js. `args` are Lua values unless `isText`. */
  record(kind, name, args = [], isText = false, thread = X.th) {
    if (kind === 'read' && ++this.reads > this.options.maxReads) return;
    if (this.events.length >= this.options.maxEvents) throw new Stop('too many events');
    const event = { kind, name, args: isText ? args : args.map(v => this.show(v)), where: this.context() };
    if (thread && thread.beyond) event.beyond = true;
    this.events.push(event);
  }

  /** Which part of the script is running: '' for the main thread, else the callback or signal that was started. */
  context() {
    return (X.th && X.th.tag) || '';
  }

  show(v) { return this.printer.show(v); }
  showObject(v) { return v instanceof Unknown ? v.toString() : `${v.tname}(${v})`; }
  printText(v) { return base.tostring(v).replace(/0x[0-9a-f]{8,16}/g, '0xADDR'); }

  /** Notes an engine feature that is not modelled. */
  lacks(what) { this.missing.set(what, (this.missing.get(what) || 0) + 1); }

  unknown(path, type) { return new Unknown(this, path, type); }

  configure() {} // before the program starts: hosts may define what its user has to provide

  // ---- other worlds ----

  /**
   * World 0 is the usual one. In the others the host answers differently wherever it only guesses, but not while the protection runs: its
   * checks know the real answers.
   */
  get varied() { return this.options.world > 0 && !this.loading; }

  /** A number that depends on nothing but the world and the text. The low bits of the bare hash are not random enough for `%`. */
  dice(text) {
    let h = hash(`${this.options.world || 0}|${text}`);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * A value the script compares things of this name with (options.hints, see source.js), of a certain JS type if one is given; undefined when
   * nothing is known or the thing keeps its usual value. `path` is where the thing was found.
   */
  wish(path, name, type) {
    if (!this.varied || !this.options.hints) return undefined;
    const known = (this.options.hints.wishes.get(name) || []).filter(w => w.value !== undefined && (!type || typeof w.value === type));
    if (!known.length || this.dice(`${path}!`) % 4 === 0) return undefined;
    return known[this.dice(`${path}?`) % known.length].value;
  }

  /** Does the script read members of a thing of this name? */
  hasMembers(name) {
    const { hints } = this.options;
    return Boolean(hints && hints.parents && hints.parents.has(name));
  }

  /** What type() says about an unknown thing of this name if the script asks for it (options.hints, see source.js). */
  kindOf(name) {
    const { hints } = this.options, kind = hints && hints.kinds && hints.kinds.get(name);
    return PLAIN_TYPES.has(kind) ? undefined : kind;
  }

  /**
   * A name the script reads only to find out whether it exists: `pcall(function() local x = player.Picture end)`. Every second world lacks
   * it, the usual one included: what such a test looks for is mostly the forgery of a game, and the script stops when it finds it.
   */
  hides(name) {
    const { world = 0, hints } = this.options;
    return !this.loading && world % 2 === 0 && Boolean(hints && hints.probed && hints.probed.has(name));
  }

  /** Remembers the functions inside call arguments: they are what the library or engine would call later. */
  addCallbacks(label, args) {
    const visit = (v, path, depth) => {
      if (typeof v === 'function' && v.node && !this.callbacks.has(v)) this.callbacks.set(v, path);
      if (v instanceof LuaTable && depth < 4) for (const k of v.keys()) visit(v.get(k), `${path}.${E.str(k)}`, depth + 1);
    };
    args.forEach(v => visit(v, label, 0));
  }

  // ---- threads ----

  /** Resumes a thread; an error it dies with is recorded. */
  resume(co, args, detached) {
    const r = E.resume(co, args, detached);
    if (!r.ok) this.record('error', '', [this.errorText(r.vals[0])], true, co);
    else if (co === this.main && !r.yielded && r.vals.length > 0) this.returned(r.vals);
    return r;
  }

  /** The main script returned something: a library, whose functions are then called like callbacks. */
  returned(values) {
    this.record('return', '', values, false, this.main);
    this.addCallbacks('return', values);
  }

  errorText(v) { return typeof v === 'string' ? v : this.show(v); }

  newThread(f, tag) {
    if (++this.threads > this.options.maxThreads) throw new Stop('too many threads');
    const co = f instanceof LuaThread ? f : new LuaThread(f);
    if (!co.tag) co.tag = tag === undefined ? this.context() : tag;
    if (X.th && X.th.beyond) co.beyond = true;
    return co;
  }

  schedule(co, time, args) {
    this.queue.push({ time, order: ++this.order, co, args });
  }

  /** Body of task.wait: suspends the running thread for `seconds` of virtual time and returns the time that passed. */
  * sleep(seconds) {
    const co = X.th;
    const from = this.now;
    if (X.nc > X.base) throw E.libYieldError();
    co.waits = (co.waits || 0) + 1;
    if (co.waits <= this.options.waits) this.schedule(co, from + Math.max(Number(seconds) || 0, FRAME), () => [this.now - from]);
    return (yield* E.yieldThread(NONE))[0];
  }

  /** Runs sleeping threads in the order of their time until none is left. */
  drain() {
    for (let n = 0; this.queue.length > 0 && n < 5000 && !this.isOver(); n++) {
      let at = 0;
      for (let i = 1; i < this.queue.length; i++) {
        const [a, b] = [this.queue[i], this.queue[at]];
        if (a.time < b.time || (a.time === b.time && a.order < b.order)) at = i;
      }
      const { time, co, args } = this.queue.splice(at, 1)[0];
      if (time > this.now) this.now = time;
      if (co.status !== 'suspended') continue; // closed or cancelled meanwhile
      this.slice(() => this.resume(co, typeof args === 'function' ? args() : args, true));
    }
  }

  /** Runs `f` with the step budget of one slice; returns false when the budget ended it. */
  slice(f, steps = this.options.sliceSteps) {
    let budget = Math.min(this.left, steps);
    this.left -= budget;
    const refill = () => {
      if (budget <= 0) return false;
      if (this.deadline !== Infinity && cpuNow() > this.deadline) throw new Stop('time limit');
      if (this.options.progress) this.options.progress(this.used() - budget);
      X.fuel = Math.min(budget, PORTION);
      budget -= X.fuel;
      return true;
    };
    const hook = E.debugHooks.outOfFuel;
    E.debugHooks.outOfFuel = refill;
    X.fuel = 0;
    this.clockReads = 0;
    const [th, status] = [X.th, X.th.status];
    try {
      if (!refill()) throw new Stop('step budget');
      f();
      return true;
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      this.cutOff(e.why, e.where);
      X.th = th;
      X.th.status = status;
      return false;
    } finally {
      this.left += budget + Math.max(0, X.fuel);
      E.debugHooks.outOfFuel = hook;
    }
  }

  /**
   * The trace is a prefix of the real one from here on: a comparison has to know that. `where`: context of the thread that was running. Each of
   * them leaves a note, because the VM of a protected script that calls LPH_CRASH() may spin instead of dying (diff.js).
   */
  cutOff(why, where) {
    if (!this.stopped || where !== undefined) this.events.push({ kind: 'note', name: why, args: [], where: where || '' });
    this.stopped = why;
  }

  /** Steps used so far. */
  used() { return this.options.steps - this.left; }

  // ---- running ----

  /** Function of a source text; env: the table with its globals. */
  compile(source, chunk = 'Script', env = this.env) {
    return this.compileAst(parse(source, { dialect: this.dialect }), chunk, env);
  }

  compileAst(ast, chunk = 'Script', env = this.env) {
    // lib/vm/bootstrap.js changes the AST here and returns a probe that makes captured variables readable (codegen.js)
    const probe = this.options.instrument ? this.options.instrument(ast, chunk) : undefined;
    return compile(ast, chunk, probe && probe.shared ? probe : undefined, this.options.world > 0)(env);
  }

  /**
   * Everything so far was done by the protection (start.js). Its events, handlers and sleeping threads go, and whatever the host counts starts
   * again, so that the program meets the same host as its deobfuscated version, which runs without a prologue.
   */
  programStarts() {
    const { events, actions } = this.prologue || { events: 0, actions: [] };
    this.prologue = { events: events + this.events.length, actions: actions.concat(this.events.filter(e => e.kind !== 'read' && e.kind !== 'note')) };
    this.loading = false;
    this.events.length = 0;
    this.connections.length = 0;
    this.queue.length = 0;
    this.callbacks.clear();
    this.missing.clear();
    Object.assign(this, { reads: 0, order: 0, threads: 1, now: 0, clockReads: 0, unseeded: 0 });
    this.G.random.restart();
    restartAddresses(); // scripts make random numbers out of tostring({})
    Object.assign(X.th, { tag: '', waits: 0 });
  }

  /** Runs the main script up to its end or its first wait. */
  run(f, args = []) {
    const co = this.newThread(f, '');
    this.main = co;
    co.plain = this.options.plain;
    this.slice(() => this.resume(co, args, true), this.options.steps);
    return this;
  }

  /** Is nothing left to spend? To be asked when there is something to do, because the run counts as cut off then. */
  isOver() {
    if (this.left <= 0) this.cutOff('step budget');
    else if (this.deadline !== Infinity && cpuNow() > this.deadline) this.cutOff('time limit');
    else if (this.events.length >= this.options.maxEvents) this.cutOff('too many events');
    else return false;
    return true;
  }

  /** Lets time pass and calls every signal handler and callback `rounds` times, including those registered on the way. */
  drive(rounds) {
    this.drain();
    for (let round = 1; round <= rounds; round++) {
      for (let i = 0; i < this.connections.length && i < 500 && !this.isOver(); i++) {
        this.slice(() => this.connections[i].fire(round));
        this.drain();
      }
      const list = [...this.callbacks];
      for (let i = 0; i < list.length && i < 500 && !this.isOver(); i++) {
        const [f, label] = list[i];
        this.slice(() => this.resume(this.newThread(f, `callback ${label}`), this.callbackArguments(label, round), true));
        this.drain();
      }
    }
    return this;
  }

  /** What an unknown library passes to a callback: something unknown first, then both booleans, as toggles do. */
  callbackArguments(label, round) {
    const wished = this.wish(`argument of ${label} ${round}`, 'arg1');
    if (wished !== undefined) return [wished];
    if (round === 1) return [this.unknown(`argument of ${label}`)];
    return [round % 2 === 0];
  }
}

module.exports = { Host, Printer, FRAME, NONE, LuaError };

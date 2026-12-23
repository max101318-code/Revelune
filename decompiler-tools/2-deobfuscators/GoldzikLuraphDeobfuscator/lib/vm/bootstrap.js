'use strict';
// Scripts whose code does not exist yet when the interpreter has been set up.
//
// In newer versions the first function of the VM is only a prologue. It checks the host, turns everything it finds into a key, decrypts
// the byte code of the real script with that key, builds its prototypes and starts it. No analysis of the prologue can replace the values
// the host answers, so the original runs in the mock host of lib/verify until the script is about to begin. The script is then handed over
// to the runtime of the loader (lib/rt) together with everything it can reach, and the evaluator starts with it as if the loader had
// returned it.
//
// How to recognise the script: the chunk is called with an argument of our own, which the prologue passes on (`return script(...)`). The
// script is the first function of the VM behind the prologue that gets it, provided that its code is new: neither its instruction table nor
// the byte code buffer it was decoded from existed, with these contents, when the prologue began.
//
// v14.8 does the same in another order: functions of the VM check the host and derive the keys while the script is still being loaded, and
// the first one that gets the arguments is the script. Such a script runs in the mock host from its beginning (runFromStart).
const v8 = require('v8');
const E = require('../verify/exec');
const { walk } = require('../verify/codegen');
const { createHost } = require('../verify/hosts');
const { Chunk } = require('../rt/compile');
const { Cell, NumCell } = require('../rt/support');
const engine = require('../rt/lib/engine');
const RT = require('../rt/runtime');
const { jsName } = require('../rt/writer');
const { unitOf } = require('./pe/analyse');
const { Translator } = require('./pe/hostvalues');
const { Dyn } = require('./pe/values');

const { X, LuaTable, LuaBuffer } = E;
const LuaTable0 = RT.LuaTable; // LuaTable of the host is a subclass of it
const SMALLEST_SCRIPT = 64; // bytes; an empty script takes about 600, what is left over behind the last one is padding
const isObject = v => typeof v === 'function' || (typeof v === 'object' && v !== null);
const isCell = v => v instanceof Cell || v instanceof NumCell;
const inCell = v => (isCell(v) ? v.v : v);

/** Captured variables of a function of either runtime: variable -> value. */
function capturedBy(f) {
  const values = f.peek ? f.peek() : f.scope();
  return new Map([...f.node.free].map((b, i) => [b, inCell(values[f.peek ? i : jsName(b)])]));
}

/**
 * Is the first function of the VM only a prologue? It has to decode more byte code, so its VM has an instruction that puts something into a
 * register that only the deserializer needs, which nothing in an ordinary script would ever want:
 *   - the table with the interpreter's own functions (v15), or
 *   - the buffer with the byte code of the whole file and the position of its reader (v14.9), with the script still unread behind it. v14.8 has
 *     that instruction too, for functions that run while the script is loaded; when main starts everything has been read there.
 */
function isPrologue(main) {
  const captured = capturedBy(main);
  const valueOf = e => {
    if (e.t === 'local_') return captured.get(e.b);
    const t = e.t === 'index' && e.k.t === 'num' ? valueOf(e.o) : undefined;
    return t instanceof LuaTable0 ? t.get(e.k.v) : undefined;
  };
  const isInterpreter = t => t instanceof LuaTable0 && t.keys().filter(k => typeof t.get(k) === 'function' && t.get(k).node).length > 2;
  const buffers = [], numbers = [];
  let found = false;
  walk(main.node.body, n => {
    if (n.t !== 'assign') return found;
    n.r.forEach((e, i) => {
      if (!n.l[i] || n.l[i].t !== 'index') return;
      const v = valueOf(e);
      if (e.t === 'local_' && isInterpreter(v)) found = true;
      else if (v instanceof RT.LuaBuffer) buffers.push(v);
      else if (typeof v === 'number') numbers.push(v);
    });
    return found;
  });
  const unread = b => b.u8.length - Math.max(0, ...numbers.filter(n => n <= b.u8.length));
  return found || (numbers.length > 0 && buffers.some(b => unread(b) >= SMALLEST_SCRIPT));
}

/** Functions of a chunk that interpret byte code. Function literals that an interpreter calls in place belong to it. */
function interpreters(ast) {
  const found = ast.funcs.filter(node => unitOf(node).isVM);
  const inside = (a, b) => a !== b && b.p < a.p && a.e <= b.e;
  return found.filter(a => !found.some(b => inside(a, b) && unitOf(b).heads.some(h => h.fetch && unitOf(a).headOf.has(h.loop))));
}

/** Instruction tables among the captured variables of an interpreter function; none when it takes them out of its prototype first. */
function instructionTables(f) {
  const unit = unitOf(f.node);
  const slots = new Set(unit.heads.filter(h => h.fetch).map(h => h.fetch.ops));
  return [...capturedBy(f)].filter(([b, v]) => slots.has(unit.slot(b)) && v !== undefined).map(([, v]) => v);
}

/** Calls visit(v) for every object that can be reached from `roots`; it returns true to stop there. */
function reach(roots, visit) {
  const seen = new Set();
  const todo = [];
  const add = v => {
    if (!isObject(v) || seen.has(v)) return;
    seen.add(v);
    todo.push(v);
  };
  roots.forEach(add);
  while (todo.length) {
    const v = todo.pop();
    if (visit(v)) continue;
    if (typeof v === 'function') {
      if (v.peek) v.peek().forEach(add);
    } else if (v instanceof LuaTable) {
      for (const x of v.a) if (typeof x !== 'number') add(x);
      if (v.map !== null) v.map.forEach((x, k) => { add(k); add(x); });
      add(v.meta);
    } else if (isCell(v)) {
      add(v.v);
    }
  }
}

/** Watches the functions of the interpreter and stops the program when the script is about to begin. */
class Watcher {
  /** `fromStart`: the script may be the very first function that gets the argument */
  constructor(host, R, fromStart = false) {
    this.host = host;
    this.R = R;
    this.fromStart = fromStart;
    this.argument = new LuaTable(); // what the chunk is called with
    this.chunks = new Map(); // first function of an AST -> Chunk of lib/rt
    this.hooked = []; // function bodies with an inserted statement
    this.prologue = null;
    this.script = null;
    host.options.instrument = (ast, name) => this.instrument(ast, name);
  }

  /** The AST gets a hook at the beginning of every interpreter function, and its closures become readable. */
  instrument(ast, name) {
    const chunk = new Chunk(ast, this.R, `=${name}`);
    ast.funcs.forEach(node => this.chunks.set(node, chunk));
    for (const node of interpreters(ast)) {
      const first = node.params.length ? { t: 'local_', b: node.params[0] } : { t: 'vararg' };
      if (!node.params.length && !node.va) continue;
      const hook = value => { if (value === this.argument) this.entered(X.fr[X.ci]); };
      node.body.unshift({ t: 'hook', v: hook, a: [{ t: 'paren', e: first }] });
      this.hooked.push(node.body);
    }
    const { cells, numeric } = chunk.analysis;
    return { shared: cells, cell: b => (numeric.has(b) ? new NumCell(undefined) : new Cell(undefined)) };
  }

  removeHooks() {
    for (const body of this.hooked) body.shift();
    this.hooked = [];
  }

  entered(f) {
    if (this.prologue === null) {
      if (this.fromStart && !isPrologue(f)) this.begin(f);
      this.prologue = f;
      this.own = new Set(f.peek().map(inCell).filter(isObject)); // tables of the VM and the prologue's own parts
      this.tables = new Set();
      this.buffers = new Map(); // buffer -> its contents now
      reach([f], v => {
        if (v instanceof LuaTable) this.tables.add(v);
        else if (v instanceof LuaBuffer) this.buffers.set(v, v.u8.slice());
      });
    } else if (f !== this.prologue && !this.isOld(f)) {
      this.begin(f);
    }
  }

  begin(f) {
    this.script = f;
    throw new E.Stop('the script begins');
  }

  /** Was the code of this function there from the beginning, or at least the byte code it was decoded from? */
  isOld(f) {
    const captured = f.peek().map(inCell).filter(v => isObject(v) && !this.own.has(v));
    const code = instructionTables(f);
    if ((code.length ? code : captured).some(v => this.tables.has(v))) return true;
    let old = false;
    reach(captured, v => {
      const before = this.buffers.get(v);
      if (before !== undefined && Buffer.compare(before, v.u8) === 0) old = true;
      return old || typeof v === 'function' || this.own.has(v);
    });
    return old;
  }
}

/** Hands values of the mock host over to lib/rt. Tables stay the same objects, their contents are replaced where necessary. */
class Handover {
  constructor(watcher, rt) {
    this.chunks = watcher.chunks;
    this.rt = rt;
    this.names = new Map(); // builtins and objects of the host -> path in its global table
    this.engine = new Translator({ index: E.idx, call: (f, a) => E.call(f, ...a) }, E.tname);
    this.done = new Map(); // object -> its replacement
    this.todo = [];
    this.findNames(watcher.host.G);
  }

  findNames(G) {
    const queue = [[G, '']];
    const seen = new Set([G]);
    for (let n = 0; n < queue.length; n++) {
      const [t, path] = queue[n];
      for (const k of t.keys()) {
        const v = t.get(k);
        if (typeof k !== 'string' || !isObject(v) || seen.has(v)) continue;
        seen.add(v);
        this.names.set(v, path + k);
        if (v instanceof LuaTable) queue.push([v, `${path}${k}.`]);
      }
    }
  }

  /** The same thing in the runtime of the loader. What that does not have is only known by its name: game, workspace, Enum. */
  byName(v, path) {
    const { R, env } = this.rt;
    let own = env;
    for (const k of path.split('.')) own = own instanceof RT.LuaTable ? R.idx(own, k) : undefined;
    if (own !== undefined) return own;
    return typeof v === 'function' ? engine.opaque(path) : new Dyn({ t: 'global', v: path });
  }

  convert(root) {
    const r = this.value(root);
    while (this.todo.length) this.todo.pop()();
    return r;
  }

  value(v) {
    if (!isObject(v)) return v;
    const known = this.done.get(v);
    if (known !== undefined) return known;
    const name = this.names.get(v);
    if (name !== undefined) return this.remember(v, this.byName(v, name));
    if (typeof v === 'function') return v.node ? this.closure(v) : this.remember(v, engine.opaque(v.lname || 'function'));
    if (v instanceof LuaTable) return this.table(v);
    if (isCell(v)) return this.cell(v);
    return this.remember(v, this.foreign(v));
  }

  remember(v, r) {
    this.done.set(v, r);
    return r;
  }

  closure(f) {
    const { node } = f;
    const captured = f.peek();
    const ups = [{ t: this.rt.env }];
    const r = this.remember(f, this.chunks.get(node).closure(node.id, ups));
    const self = ups.length - 1; // a function that captures its own name has got that entry already
    this.todo.push(() => captured.forEach((v, i) => { if (i + 1 !== self || self === 0) ups[i + 1] = this.value(v); }));
    return r;
  }

  cell(c) {
    this.remember(c, c);
    this.todo.push(() => { c.v = this.value(c.v); });
    return c;
  }

  table(t) {
    this.remember(t, t);
    this.todo.push(() => {
      const { a, map } = t;
      for (let i = 0; i < a.length; i++) if (isObject(a[i])) a[i] = this.value(a[i]);
      if (map !== null) {
        const entries = [...map];
        const renamed = entries.some(([k]) => isObject(k) && this.value(k) !== k);
        if (renamed) map.clear();
        for (const [k, v] of entries) if (renamed || isObject(v)) map.set(this.value(k), this.value(v));
      }
      if (t.meta !== null) t.meta = this.value(t.meta);
    });
    return t;
  }

  /** Constants of engine types, objects that only exist in the mock host, and threads. */
  foreign(v) {
    if (v instanceof LuaBuffer) return v;
    const constant = this.engine.own(v);
    return constant === v ? new RT.Ctor(E.tname(v), []) : constant;
  }
}

// [flag of V8, value for long runs, V8's default]
const TIERS = [
  ['max-optimized-bytecode-size', 1000000, 61440],
  ['minimum-invocations-after-ic-update', 20, 500],
  ['invocation-count-for-osr', 20, 500],
  ['invocation-count-for-turbofan', 50, 3000],
];
// Steps after which a run is a long one. Prologues of v15 take 3 to 35 million, those of large v14.9 scripts 400 million. Loaders of v14.6 - v14.8
// raise few errors: there it pays off early.
const LONG = { prologue: 4e7, loader: 5e6 };

/**
 * Runs `work(progress)` with V8 set up for programs that spend their time in one function of several hundred kilobytes, the interpreter:
 *   - V8's quick compilers are switched off. To find the handler of an error in their code, V8 walks the machine code of the function from its
 *     start, which takes milliseconds in an interpreter of this size, and prologues raise tens of thousands of errors.
 *   - By default V8 never optimizes functions of that size, and waits long for a large function to settle. Optimizing takes seconds, so this
 *     changes after `limit` steps: `work` calls progress(steps so far) now and then.
 */
function tunedForInterpreters(limit, work) {
  const compilers = prefix => ['sparkplug', 'maglev'].forEach(name => v8.setFlagsFromString(prefix + name));
  const tiers = column => TIERS.forEach(row => v8.setFlagsFromString(`--${row[0]}=${row[column]}`));
  let long = false;
  compilers('--no-');
  try {
    return work(steps => {
      if (long || steps < limit) return;
      long = true;
      tiers(1);
    });
  } finally {
    compilers('--');
    if (long) tiers(2);
  }
}

/**
 * Runs a protected script up to the point where its own code begins. Needs a thread with a large stack: the prologue tests how deep calls
 * can be nested, and a different answer is a wrong key.
 * @param {string} source text of the file
 * @param {object} globals global table of the loader (lib/rt mkGlobals())
 * @param {object} options host: kind of mock host; steps: budget of the run; fromStart: there may be no prologue; date: what os.time() is
 *   at the start (seconds since 1970)
 * @returns {{main: Function|null, steps: number, stopped: string|undefined}} main: the script as a closure of lib/rt, or null when no
 *   second stage was started; stopped: why the original ended early
 */
function bootstrap(source, globals, options = {}) {
  if (!options.fromStart) return attempt(source, globals, options, false); // prologues suspend the main thread
  try {
    return attempt(source, globals, options, true);
  } catch (e) {
    if (!(e instanceof E.Restart)) throw e;
    return attempt(source, globals, options, false); // the loader waits for something on the way
  }
}

function attempt(source, globals, { host: kind = 'roblox', steps = 5e7, fromStart = false, date }, plain) {
  const host = createHost(kind, { steps, plain, ...(date !== undefined && { epoch: date }) });
  const rt = RT.runtimeOf(globals);
  const watcher = new Watcher(host, rt.R, fromStart);
  const start = progress => {
    host.options.progress = progress;
    host.run(host.compile(source, 'Script'), [watcher.argument]);
  };
  try {
    tunedForInterpreters(fromStart ? LONG.loader : LONG.prologue, start);
  } finally {
    watcher.removeHooks();
  }
  const main = watcher.script === null ? null : new Handover(watcher, rt).convert(watcher.script);
  return { main, steps: host.used(), stopped: main ? undefined : whyItEnded(host, fromStart ? 'the loader' : 'the prologue'), host };
}

// requests to a server: methods of the engine and the request functions of executors (key systems check their keys with them)
const WEB = /Http(Get|Post)|(Request|Get|Post)Async$|^(\w+\.)?(http_)?request$/i;
const isRequest = e => WEB.test(e.name);

/**
 * The error that ended the prologue, and what the key of the script may have been made of besides the answers of the mock host: the
 * answer of a server (nothing is downloaded here), or the date, when the script was made to work only on the days after its protection.
 */
function whyItEnded(host, what) {
  const errors = host.events.filter(e => e.kind === 'error').map(e => e.args[0]);
  const shorten = text => (text.length > 240 ? `${text.slice(0, 240)}...` : text);
  const download = host.events.filter(isRequest).map(e => shorten(`${e.name}(${e.args.join(', ')})`)).pop();
  let text = `${what} ended without starting the script`;
  if (host.stopped) text = `${what} was cut off (${host.stopped})`;
  else if (errors.length) text = `${what} stopped with ${errors[errors.length - 1]}`;
  if (download) text += `; its key may depend on what ${download} answers, which is not downloaded`;
  if (host.dateReads) {
    const day = new Date(host.options.epoch * 1000).toISOString().slice(0, 10);
    text += `; it read the date (${day}) before, so its key may depend on the day the script was protected: try --date <that day>`;
  }
  return text;
}

/**
 * The requests and messages of a prologue in their order. When it does not start the script they are all that can be told about what the
 * script needs; whyItEnded() has to fit into one line and cuts long addresses off.
 */
const conversation = host => host.events.filter(e => isRequest(e) || e.kind === 'print' || e.kind === 'warn')
  .map(e => (isRequest(e) ? `${e.name}(${e.args.join(', ')})` : `${e.kind}: ${e.args.join(' ')}`));

/**
 * @param loaded result of load(): the first function of the VM. Goes on to the script when that is only a prologue.
 * @param options date: see bootstrap()
 */
function enterScript(loaded, source, options = {}) {
  if (!isPrologue(loaded.main)) return loaded;
  // decrypting and reading the script takes 120 to 470 steps for each of its bytes
  const { main, stopped, host } = bootstrap(source, loaded.globals, { date: options.date, steps: 5e7 + 600 * source.length });
  if (main) return { ...loaded, main, prologue: loaded.main };
  return { ...loaded, unreached: stopped, conversation: conversation(host), notes: [...(loaded.notes || []), stopped] };
}

/** A script whose loader asks the engine: runs all of it in the mock host. Budget: 2 million calls of VM functions have been seen. */
const runFromStart = (source, globals, options = {}) => bootstrap(source, globals, { steps: 6e8, fromStart: true, date: options.date });

module.exports = { bootstrap, enterScript, runFromStart, isPrologue, Watcher, whyItEnded, conversation };

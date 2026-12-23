'use strict';
// Concrete executor of the verification hosts: threads, calls and operators with the accounting of the real Luau VM.
//
// lib/rt/runtime.js serves the loader and the partial evaluator. Running a protected script to the point where the user's code acts
// needs more: threads that can suspend anywhere, a step budget, line numbers in error texts and the engine's limits (20000 call frames,
// 200 nested C calls), because the anti-tamper code of Luraph v15 recurses to those limits and looks at what happens there.
//
// Every Lua function is one JS generator function (see codegen.js). A function value is a plain JS function `f` with
//   f.gen    the generator function; undefined for natives that never suspend
//   f.plain  calling f itself does the same as f.gen, several times faster, as long as nothing suspends the thread in there (see Restart)
//   f.node   the AST node of a Lua function; undefined for natives ("[C]" functions)
//   f.lname  name of a native
// Values are those of lib/rt/value.js (nil = undefined, strings = byte strings, LuaTable, LuaBuffer) plus the classes below.
const value = require('../rt/value');
const { numstr, parseNumber } = require('../rt/numfmt');
const { PROFILES } = require('../rt/profiles');

const { LuaBuffer, LuaError } = value;

/** Tables of the executor. */
class LuaTable extends value.LuaTable {
  frozen = false; // table.freeze; checked by set() below, because the error needs a position
  iter = undefined; // state of next(): iterator over the hash part and the key it is at
  last = undefined;

  static from(values) {
    const t = new LuaTable();
    t.a = [undefined, ...values];
    t.n = values.length;
    return t;
  }
}

const MAX_CALLS = 20000; // LUAI_MAXCALLS
const HARD_CALLS = 22500; // what luaD_growCI allows while a stack overflow is being handled
const MAX_CCALLS = 200; // LUAI_MAXCCALLS
const HARD_CCALLS = 225;

/** Raised by the host to end a thread (step budget, "enough iterations"). Lua code cannot catch it. */
class Stop extends Error {
  constructor(why) {
    super(why);
    this.why = why;
  }
}

/**
 * A thread that was expected never to suspend (LuaThread.plain) is about to. It runs on ordinary JS functions, which cannot be left and
 * continued, so the host has to start all over without that expectation. Lua code cannot catch it.
 */
class Restart extends Error {}

/** newproxy(): an object that only has a metatable. */
class LuaUserdata {
  constructor(meta) {
    this.meta = meta || null;
  }
}

/** Base class of everything a host hands out (instances, signals, unknown things). Subclasses override what they support. */
class HostObject {
  get tname() { return 'userdata'; }
  get ltype() { return 'userdata'; }
  index(k) { throw indexError(this, k); }
  newindex(k) { throw indexError(this, k); }
  // operators return undefined when the object does not support them, which raises the usual Lua error
  arith() { return undefined; }
  compare() { return undefined; }
  concat() { return undefined; }
  length() { return undefined; }
  equals(o) { return this === o; }
  iterate() { return undefined; }
  callable() { return undefined; }
  toString() { return this.tname; }
}

/**
 * Luau's vector type (Vector3 on Roblox): three 32 bit floats, compared by value. Equal vectors are one object, so that they work as
 * table keys; only vectors with NaN or -0 need a look at the components.
 */
class LuaVector {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  equals(o) {
    return this.x === o.x && this.y === o.y && this.z === o.z;
  }
}

const vectors = new Map();
const signed = n => (Object.is(n, -0) ? '-0' : n);
function vector(x, y, z) {
  x = Math.fround(x);
  y = Math.fround(y);
  z = Math.fround(z);
  const key = `${signed(x)},${signed(y)},${signed(z)}`;
  let v = vectors.get(key);
  if (v === undefined) {
    v = new LuaVector(x, y, z);
    vectors.set(key, v);
  }
  return v;
}

/** What the host adds to vectors: the name typeof() shows and members besides x, y, z. */
const vectorType = { tname: 'vector', index: () => undefined };

let threadId = 0;
class LuaThread {
  constructor(f) {
    this.id = ++threadId;
    this.f = f; // body, until the first resume
    this.it = null; // JS generator
    this.status = 'suspended';
    this.error = undefined;
    this.ci = 0;
    this.size = MAX_CALLS;
    this.frames = [null];
    this.nc = 0;
    this.base = 0;
    this.rc = 0;
    this.plain = false; // the host expects that it never suspends
    this.tag = null; // free for the scheduler
  }
}

// Accounting of the running thread. Generated code and natives update it directly.
const X = {
  ci: 0, // index of the current call frame
  size: MAX_CALLS, // number of call frames that exist; one more is a "stack overflow"
  fr: [null], // fr[i] = function running in frame i
  nc: 1, // nested C calls
  base: 1, // nested C calls at which the thread may yield
  rc: 0, // how often the thread was resumed
  plain: false, // th.plain
  th: null, // the running LuaThread
  fuel: 0, // remaining steps (function entries and loop iterations)
};
X.th = new LuaThread(null);
X.th.status = 'running';

// ---- names of values --------------------------------------------------------------------------------------------------------

/** What `type(v)` returns. */
function ltype(v) {
  switch (typeof v) {
    case 'undefined': return 'nil';
    case 'number': case 'bigint': return 'number';
    case 'string': return 'string';
    case 'boolean': return 'boolean';
    case 'function': return 'function';
  }
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaBuffer) return 'buffer';
  if (v instanceof LuaThread) return 'thread';
  if (v instanceof LuaVector) return 'vector';
  if (v instanceof HostObject) return v.ltype;
  return 'userdata';
}

/** What `typeof(v)` returns; also the type name used in error texts (luaT_objtypename). */
function tname(v) {
  if (v instanceof HostObject) return v.tname;
  if (v instanceof LuaVector) return vectorType.tname;
  if (v instanceof LuaUserdata && v.meta) {
    const t = v.meta.get('__type');
    if (typeof t === 'string') return t;
  }
  return ltype(v);
}

/** Metatable of any value, or null. */
function metaOf(v) {
  if (v instanceof LuaTable || v instanceof LuaUserdata) return v.meta;
  return null;
}

function metamethod(v, name) {
  const m = metaOf(v);
  return m === null ? undefined : m.get(name);
}

// ---- errors and positions ---------------------------------------------------------------------------------------------------

const chunks = new Map(); // file name in JS stack traces -> { name, pos, line }

/** JS call sites of generated code, innermost first. */
function luaSites(limit) {
  const prepare = Error.prepareStackTrace;
  const old = Error.stackTraceLimit;
  Error.prepareStackTrace = (_, sites) => sites;
  Error.stackTraceLimit = limit;
  const holder = {};
  Error.captureStackTrace(holder, luaSites);
  const sites = holder.stack;
  Error.prepareStackTrace = prepare;
  Error.stackTraceLimit = old;
  return sites.filter(s => chunks.has(s.getFileName()));
}

/** Lua line a generated call site belongs to: the nearest position mark at or before it. */
function siteLine(site) {
  const c = chunks.get(site.getFileName());
  const at = site.getPosition();
  let lo = 0;
  let hi = c.pos.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.pos[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return c.pos.length ? c.line[lo] : 0;
}

/** A call level. Its line is looked up when it is asked for, because that needs the JS stack; ask before the frame is left. */
class Level {
  constructor(f, at) {
    this.f = f;
    this.at = at;
  }

  get line() {
    if (!this.f || !this.f.node) return -1;
    let skip = 0; // Lua functions above this one
    for (let i = X.ci; i > this.at; i--) if (X.fr[i] && X.fr[i].node) skip++;
    // usually a few native frames lie between two Lua functions
    for (let limit = 12 + skip * 6; ; limit *= 8) {
      const sites = luaSites(limit);
      if (sites.length > skip) return siteLine(sites[skip]);
      if (limit > 1e6) return 0;
    }
  }
}

/** Call level as { f, line }: 0 = the running function, 1 = its caller, ... ; null above the bottom frame. */
function levelInfo(level) {
  const at = X.ci - level;
  return level < 0 || at < 1 ? null : new Level(frameFunction(X.fr[at]), at);
}

/** Function of a call frame; calls through `__call` keep a wrapper there. */
const frameFunction = f => (f && f.target) || f;

const chunkOf = f => (f.node && f.node.chunk) || '?';
/** Line a Lua function starts at. */
const lineOf = node => node.line || 0;

/** Chunk name as error messages show it (luaO_chunkid). */
function chunkId(name) {
  if (name[0] === '=' || name[0] === '@') return name.slice(1, 257);
  const first = name.split(/[\r\n]/)[0];
  const cut = first.length < name.length || first.length > 240;
  return `[string "${first.slice(0, 237)}${cut ? '...' : ''}"]`;
}

/** "chunk:line: " of a call level, empty for natives (luaL_where). */
function where(level) {
  const i = levelInfo(level);
  return i && i.f && i.f.node ? `${chunkOf(i.f)}:${i.line}: ` : '';
}

/** Error raised by the VM itself: positioned at the running function. */
const vmError = msg => new LuaError(where(0) + msg);
/** Error raised by a native (luaL_error): positioned at its caller. */
const libError = msg => new LuaError(where(1) + msg);

function indexError(o, k) {
  if (typeof k === 'string') return vmError(`attempt to index ${tname(o)} with '${k}'`);
  return vmError(`attempt to index ${tname(o)} with ${tname(k)}`);
}

/** luaL_typeerror: argument n of the running native is wrong. `args` tells a missing argument from nil. */
function argError(n, expected, args) {
  const f = X.fr[X.ci];
  const to = f && f.lname ? ` to '${f.lname}'` : '';
  if (args.length < n) return libError(`missing argument #${n}${to} (${expected} expected)`);
  return libError(`invalid argument #${n}${to} (${expected} expected, got ${tname(args[n - 1])})`);
}

/** luaL_argerror: argument n of the running native has the right type but a bad value. */
function argValueError(n, text) {
  const f = X.fr[X.ci];
  return libError(`invalid argument #${n}${f && f.lname ? ` to '${f.lname}'` : ''} (${text})`);
}

/** Turns whatever was thrown into the LuaError a pcall sees. Bugs of the host itself stay JS errors. */
function toLuaError(e) {
  if (e instanceof LuaError) return e;
  if (e instanceof RangeError && /call stack/.test(e.message)) return new LuaError('stack overflow');
  throw e;
}

// ---- calls ------------------------------------------------------------------------------------------------------------------

/** luaD_growCI: called when frame X.ci does not exist yet. */
function growFrames() {
  X.ci--;
  if (X.size >= HARD_CALLS) throw new LuaError('error in error handling');
  X.size = HARD_CALLS;
  throw vmError('stack overflow');
}

/** luaD_checkCstack */
function checkC() {
  if (X.nc === MAX_CCALLS) throw vmError('C stack overflow');
  if (X.nc >= HARD_CCALLS) throw new LuaError('error in error handling');
}

/** Set by tools that want to look at the program when the steps run out: returns true to go on (after adding fuel). */
const debugHooks = { outOfFuel: null };

function outOfFuel() {
  if (debugHooks.outOfFuel && debugHooks.outOfFuel()) return;
  throw new Stop('step budget');
}

/** Opens the call frame of `f`. */
function enter(f) {
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
}

/** The function behind a callable table or object (`__call`), with the object bound as first argument. */
function callable(o) {
  let h;
  if (o instanceof HostObject) h = o.callable();
  else h = metamethod(o, '__call');
  if (typeof h !== 'function') throw vmError(`attempt to call a ${tname(o)} value`);
  const f = (...a) => h(o, ...a);
  if (h.gen) f.gen = (...a) => h.gen(o, ...a);
  f.plain = h.plain;
  f.node = h.node;
  f.env = h.env;
  f.lname = h.lname;
  f.target = h; // what debug.info and getfenv see
  return f;
}

// Calls of functions without a generator (natives), and of plain versions. c0..c6 avoid the argument array.
function c0(f) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f();
  X.ci--;
  return r;
}
function c1(f, a) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a);
  X.ci--;
  return r;
}
function c2(f, a, b) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a, b);
  X.ci--;
  return r;
}
function c3(f, a, b, c) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a, b, c);
  X.ci--;
  return r;
}
function c4(f, a, b, c, d) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a, b, c, d);
  X.ci--;
  return r;
}
function c5(f, a, b, c, d, e) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a, b, c, d, e);
  X.ci--;
  return r;
}
function c6(f, a, b, c, d, e, g) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(a, b, c, d, e, g);
  X.ci--;
  return r;
}
function cv(f, args) {
  if (typeof f !== 'function') f = callable(f);
  if (++X.ci >= X.size) growFrames();
  X.fr[X.ci] = f;
  const r = f(...args);
  X.ci--;
  return r;
}

/** Calls a function from native code (luaD_call): a nested C call that cannot yield. Returns the result list. */
function call(f, ...args) {
  if (++X.nc >= MAX_CCALLS) checkC();
  const r = cv(f, args);
  X.nc--;
  return r;
}

/** Like `call`, but the callee may suspend the thread. For the generator versions of natives. */
function* callGen(f, args) {
  if (typeof f !== 'function') f = callable(f);
  enter(f);
  const r = f.gen && !(X.plain && f.plain) ? yield* f.gen(...args) : f(...args);
  X.ci--;
  return r;
}

/**
 * Function value of a generator function: calling it directly runs it to the end, as metamethods and callbacks of natives do.
 * `peek` exists in chunks that are compiled with a probe (codegen.js): it returns the captured variables in the order of node.free.
 * `plain` is the same function as ordinary JS, if there is one.
 */
function makeFunction(gen, node, box, peek, plain) {
  const f = plain !== undefined ? plain : (...a) => {
    const r = gen(...a).next();
    if (!r.done) throw new Error('internal: a thread was suspended inside a native');
    return r.value;
  };
  f.gen = gen;
  f.node = node;
  f.env = box;
  f.plain = plain !== undefined;
  if (peek !== undefined) f.peek = peek;
  return f;
}

/** Function value of a function that contains no call at all: an ordinary JS function. */
function makeLeaf(f, node, box, peek) {
  f.node = node;
  f.env = box;
  if (peek !== undefined) f.peek = peek;
  return f;
}

/** Marks a JS function as a native. `gen` is its suspending version. */
function native(name, f, gen) {
  if (f.lname !== undefined) { // registered twice: each library member is a function of its own
    const shared = f;
    f = (...a) => shared(...a);
  }
  f.lname = name;
  if (gen) f.gen = gen;
  return f;
}

// ---- operators --------------------------------------------------------------------------------------------------------------

let stringMeta = null; // metatable of strings
const setStringMeta = m => { stringMeta = m; };
const getStringMeta = () => stringMeta;

function idx(o, k) {
  for (let loop = 0; loop < 100; loop++) {
    let h;
    if (o instanceof LuaTable) {
      const v = o.get(k);
      if (v !== undefined || o.meta === null) return v;
      h = o.meta.get('__index');
      if (h === undefined) return undefined;
    } else if (o instanceof HostObject) {
      return o.index(k);
    } else if (o instanceof LuaVector) {
      return vectorIndex(o, k);
    } else {
      h = typeof o === 'string' ? stringMeta.get('__index') : metamethod(o, '__index');
      if (h === undefined) throw indexError(o, k);
    }
    if (typeof h === 'function') return call(h, o, k)[0];
    o = h;
  }
  throw vmError("'__index' chain too long; possible loop");
}

function vectorIndex(v, k) {
  switch (k) {
    case 'x': case 'X': return v.x;
    case 'y': case 'Y': return v.y;
    case 'z': case 'Z': return v.z;
  }
  const r = vectorType.index(v, k);
  if (r === undefined) throw indexError(v, k);
  return r;
}

function set(o, k, v) {
  for (let loop = 0; loop < 100; loop++) {
    let h;
    if (o instanceof LuaTable) {
      if (o.meta === null || o.get(k) !== undefined || (h = o.meta.get('__newindex')) === undefined) {
        if (o.frozen === true) throw vmError('attempt to modify a readonly table');
        if (k === undefined) throw vmError('table index is nil');
        if (k !== k) throw vmError('table index is NaN');
        o.set(k, v);
        return;
      }
    } else if (o instanceof HostObject) {
      o.newindex(k, v);
      return;
    } else {
      h = metamethod(o, '__newindex');
      if (h === undefined) throw indexError(o, k);
    }
    if (typeof h === 'function') {
      call(h, o, k, v);
      return;
    }
    o = h;
  }
  throw vmError("'__newindex' chain too long; possible loop");
}

/** o[k] and o[k] = v for keys that are not constant names: array access first. */
function ix(o, k) {
  if (o instanceof LuaTable && typeof k === 'number') {
    const v = o.a[k];
    if (v !== undefined) return v;
  }
  return idx(o, k);
}

function st(o, k, v) {
  if (o instanceof LuaTable && o.meta === null && o.frozen !== true && k !== undefined && k === k) o.set(k, v);
  else set(o, k, v);
}

/** `o:name()` without such a method has an error text of its own. */
function noMethod(o, name) {
  throw vmError(`attempt to call missing method '${name}' of ${tname(o)}`);
}

/** luaV_tonumber for strings; undefined when the text is not a number. */
const str2num = s => (/^\s*[+-]?0[bB]/.test(s) ? undefined : parseNumber(s)); // 0b is for source code only

const num = v => (typeof v === 'number' ? v : typeof v === 'string' ? str2num(v) : undefined);

/** luai_nummod. Not JS's %: the two differ for infinities and in the last bits of large quotients. */
const modulo = (a, b) => a - Math.floor(a / b) * b;

const NUMERIC = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  idiv: (a, b) => Math.floor(a / b),
  mod: modulo,
  pow: (a, b) => Math.pow(a, b),
  unm: a => -a,
};

/** Component-wise arithmetic; undefined when Luau does not define it for these operands. */
function vectorArith(op, a, b) {
  const f = NUMERIC[op];
  if (a instanceof LuaVector && b instanceof LuaVector) {
    return op === 'mod' || op === 'pow' ? undefined : vector(f(a.x, b.x), f(a.y, b.y), f(a.z, b.z));
  }
  if (op !== 'mul' && op !== 'div' && op !== 'idiv') return undefined;
  if (typeof b === 'number') return vector(f(a.x, b), f(a.y, b), f(a.z, b));
  if (typeof a === 'number') return vector(f(a, b.x), f(a, b.y), f(a, b.z));
  return undefined;
}

// Integers of Lua 5.3+ that a double cannot hold are bigints (see fromBits); they wrap around at 64 bits.
const WIDE = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  idiv: (a, b) => { const q = a / b; return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q; },
  mod: (a, b) => { const r = a % b; return r !== 0n && (r < 0n) !== (b < 0n) ? r + b : r; },
  unm: a => -a,
};
function wide(op, a, b) {
  const x = typeof a === 'bigint' ? Number(a) : num(a), y = typeof b === 'bigint' ? Number(b) : num(b);
  if (x === undefined || y === undefined) return undefined;
  const exact = WIDE[op] && (typeof a === 'bigint' || Number.isInteger(x)) && (typeof b === 'bigint' || Number.isInteger(y));
  if (!exact) return NUMERIC[op](x, y);
  const [p, q] = [a, b].map(v => (typeof v === 'bigint' ? v : BigInt(num(v))));
  if (q === 0n && (op === 'idiv' || op === 'mod')) throw vmError(op === 'mod' ? "attempt to perform 'n%%0'" : "attempt to perform 'n//0'");
  return fromBits(WIDE[op](p, q));
}

/** luaV_doarith: strings, host values, metamethods. */
function arith(op, a, b) {
  if (a instanceof LuaVector || b instanceof LuaVector) {
    const r = vectorArith(op, a, b);
    if (r !== undefined) return r;
  }
  const x = num(a);
  const y = num(b);
  if (x !== undefined && y !== undefined) return NUMERIC[op](x, y);
  if (typeof a === 'bigint' || typeof b === 'bigint') { const r = wide(op, a, b); if (r !== undefined) return r; }
  if (a instanceof HostObject || b instanceof HostObject) {
    const r = a instanceof HostObject ? a.arith(op, a, b) : b.arith(op, a, b);
    if (r !== undefined) return r;
  }
  let h = metamethod(a, '__' + op);
  if (h === undefined) h = metamethod(b, '__' + op);
  if (h !== undefined) return call(h, a, b)[0];
  const ta = tname(a);
  const tb = tname(b);
  throw vmError(`attempt to perform arithmetic (${op}) on ${ta === tb ? ta : ta + ' and ' + tb}`);
}

const add = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a + b : arith('add', a, b));
const sub = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : arith('sub', a, b));
const mul = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a * b : arith('mul', a, b));
/** Product where integers have 64 bits: hashes multiply 32 bit numbers, a double has no room for the result. */
function mulExact(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return arith('mul', a, b);
  const r = a * b;
  return Number.isSafeInteger(r) || !Number.isSafeInteger(a) || !Number.isSafeInteger(b) ? r : fromBits(BigInt(a) * BigInt(b));
}
const div = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a / b : arith('div', a, b));
const idiv = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.floor(a / b) : arith('idiv', a, b));
const mod = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - Math.floor(a / b) * b : arith('mod', a, b));
const pow = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.pow(a, b) : arith('pow', a, b));
const unm = a => (typeof a === 'number' ? -a : arith('unm', a, a));

const isText = v => typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint';
const text = v => (typeof v === 'string' ? v : typeof v === 'bigint' ? String(v) : numstr(v));

function concat(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  if (isText(a) && isText(b)) return text(a) + text(b);
  if (a instanceof HostObject || b instanceof HostObject) {
    const r = a instanceof HostObject ? a.concat(a, b) : b.concat(a, b);
    if (r !== undefined) return r;
  }
  let h = metamethod(a, '__concat');
  if (h === undefined) h = metamethod(b, '__concat');
  if (h !== undefined) return call(h, a, b)[0];
  throw vmError(`attempt to concatenate ${tname(a)} with ${tname(b)}`);
}

/** What `...` inside an interpolated string shows; the host installs its tostring here. */
let tostring = v => text(v);
const setToString = f => { tostring = f; };
const str = v => tostring(v);

// ---- bit operators of Lua 5.3+ and CfxLua ----

/** Operand of a bit operator as a 64 bit integer. */
function toBits(v) {
  if (typeof v === 'bigint') return v;
  const n = num(v);
  if (n === undefined || !Number.isInteger(n)) return undefined;
  return BigInt.asIntN(64, BigInt(n));
}

/** 64 bit result as a number, or as a bigint when a double cannot hold it. */
function fromBits(b) {
  const n = Number(BigInt.asIntN(64, b));
  return Number.isSafeInteger(n) ? n : BigInt.asIntN(64, b);
}

const shift = (a, n) => (n <= -64n || n >= 64n ? 0n : n >= 0n ? a << n : BigInt.asUintN(64, a) >> -n);
const BITWISE = {
  band: (a, b) => a & b,
  bor: (a, b) => a | b,
  bxor: (a, b) => a ^ b,
  shl: (a, b) => shift(a, b),
  shr: (a, b) => shift(a, -b),
};

function bitop(op, a, b) {
  const x = toBits(a);
  const y = toBits(b);
  if (x !== undefined && y !== undefined) return fromBits(BITWISE[op](x, y));
  let h = metamethod(a, '__' + op);
  if (h === undefined) h = metamethod(b, '__' + op);
  if (h !== undefined) return call(h, a, b)[0];
  const bad = num(a) === undefined && !(typeof a === 'bigint') ? a : b;
  if (typeof num(bad) === 'number') throw vmError('number has no integer representation');
  throw vmError(`attempt to perform bitwise operation on a ${tname(bad)} value`);
}

const int32 = v => typeof v === 'number' && (v | 0) === v;
const band = (a, b) => (int32(a) && int32(b) ? a & b : bitop('band', a, b));
const bor = (a, b) => (int32(a) && int32(b) ? a | b : bitop('bor', a, b));
const bxor = (a, b) => (int32(a) && int32(b) ? a ^ b : bitop('bxor', a, b));
const shl = (a, b) => bitop('shl', a, b);
const shr = (a, b) => (int32(a) && a >= 0 && int32(b) && b >= 0 ? (b > 31 ? 0 : a >>> b) : bitop('shr', a, b));
function bnot(a) {
  if (int32(a)) return ~a;
  const h = toBits(a) === undefined ? metamethod(a, '__bnot') : undefined;
  return h === undefined ? bitop('bxor', a, -1) : call(h, a, a)[0];
}

// ---- where the versions of Lua disagree ----

/** Profile of the host (rt/profiles.js). Loaders try all metamethods to find out where they run. */
let style = PROFILES.roblox;
const setStyle = profile => { style = profile; };

/** What a library makes of an integer of up to 64 bits: hosts without integers have the nearest double. */
const integerValue = big => (style.floats ? fromBits(big) : Number(big));

/** Metamethod of a comparison. In Luau and Lua 5.1 both operands need the same one, later the first one that is there counts. */
const comparison = (h, g) => (style.luau || style.version < 5.2 ? (h === g ? h : undefined) : h === undefined ? g : h);

function len(v) {
  if (typeof v === 'string') return v.length;
  if (v instanceof LuaTable) {
    const h = v.meta === null || (!style.luau && style.version < 5.2) ? undefined : v.meta.get('__len');
    if (h === undefined) return v.len();
    const r = call(h, v)[0];
    if (style.luau && typeof r !== 'number') throw vmError("'__len' must return a number");
    return r;
  }
  if (v instanceof HostObject) {
    const n = v.length();
    if (n !== undefined) return n;
  }
  const h = metamethod(v, '__len');
  if (h !== undefined) return call(h, v)[0];
  throw vmError(`attempt to get length of a ${tname(v)} value`);
}

function eq(a, b) {
  if (typeof a !== 'object' || typeof b !== 'object') {
    if (a === b) return true;
    const o = typeof a === 'object' ? a : typeof b === 'object' ? b : null;
    return o !== null && o instanceof HostObject && o.equals(o === a ? b : a);
  }
  if (a instanceof LuaVector) return b instanceof LuaVector && a.equals(b);
  if (a === b) return true;
  if (a instanceof HostObject) return a.equals(b);
  if ((metaOf(a) === null && metaOf(b) === null) || ltype(a) !== ltype(b)) return false;
  const h = comparison(metamethod(a, '__eq'), metamethod(b, '__eq'));
  if (h === undefined) return false;
  const r = call(h, a, b)[0];
  return r !== undefined && r !== false;
}

/** Order comparison of values that are not both numbers; `op` is '<' or '<='. */
function order(op, a, b) {
  if (typeof a === 'string' && typeof b === 'string') return op === '<' ? a < b : a <= b;
  if ((typeof a === 'bigint' || typeof b === 'bigint') && /^(number|bigint)$/.test(typeof a) && /^(number|bigint)$/.test(typeof b)) return op === '<' ? a < b : a <= b;
  if (a instanceof HostObject || b instanceof HostObject) {
    const r = a instanceof HostObject ? a.compare(op, a, b) : b.compare(op, a, b);
    if (r !== undefined) return r;
  }
  const event = op === '<' ? '__lt' : '__le';
  const h = comparison(metamethod(a, event), metamethod(b, event));
  if (h !== undefined) {
    const r = call(h, a, b)[0];
    return r !== undefined && r !== false;
  }
  throw vmError(`attempt to compare ${tname(a)} ${op} ${tname(b)}`);
}
const lt = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a < b : order('<', a, b));
const le = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a <= b : order('<=', a, b));
const gt = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a > b : order('<', b, a));
const ge = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a >= b : order('<=', b, a));

/** Limits of a numeric for loop (luaV_prepareFORN). */
function forNumber(v, what) {
  const n = v instanceof HostObject && v.asBound ? v.asBound() : num(v);
  if (n === undefined) throw vmError(`invalid 'for' ${what} (number expected, got ${tname(v)})`);
  return n;
}

/** Table constructor: positional values, then the values of a trailing multi-value expression. */
function list(vals, tail) {
  const t = new LuaTable();
  const a = tail === undefined ? [undefined, ...vals] : [undefined, ...vals, ...tail];
  let n = a.length - 1;
  while (n > 0 && a[n] === undefined) n--;
  a.length = n + 1;
  t.a = a;
  t.n = n;
  return t;
}

/** Table constructor with keys: [key, value] pairs, key null for positional ones. */
function record(pairs, tail) {
  const t = new LuaTable();
  let n = 0;
  for (const [k, v] of pairs) {
    if (k === null) {
      n++;
      if (v !== undefined) t.set(n, v);
    } else if (k === undefined) {
      throw vmError('table index is nil');
    } else {
      t.set(k, v);
    }
  }
  if (tail) for (const v of tail) t.set(++n, v);
  return t;
}

/** Iteration over a table in the order of next(), tolerating removal while it runs. */
function tableIterator(t) {
  const keys = t.keys();
  let i = 0;
  return {
    next() {
      while (i < keys.length) {
        const k = keys[i++];
        const v = t.get(k);
        if (v !== undefined) return [k, v];
      }
      return null;
    },
  };
}

let nextFunction = null; // the global `next`, recognised so that pairs() loops need no key lookup
const setNextFunction = f => { nextFunction = f; };

/** Driver of a generic for loop: next() returns the loop variables or null at the end; gen() does the same for iterators written in Lua. */
function forIn(ex) {
  let [f, s, c] = ex;
  if (f === nextFunction && s instanceof LuaTable && c === undefined) return tableIterator(s);
  if (typeof f !== 'function') {
    if (f instanceof HostObject && style.luau) { // elsewhere a loop calls whatever it is given
      const it = f.iterate();
      if (it) return it;
    }
    const h = metamethod(f, '__iter');
    if (h !== undefined) {
      [f, s, c] = call(h, f);
      if (f === nextFunction && s instanceof LuaTable && c === undefined) return tableIterator(s);
    } else if (f instanceof LuaTable && metamethod(f, '__call') === undefined) {
      return tableIterator(f);
    } else if (metamethod(f, '__call') === undefined && !(f instanceof HostObject && f.callable())) {
      throw vmError(`attempt to iterate over a ${tname(f)} value`);
    }
  }
  if (typeof f !== 'function') f = callable(f);
  return {
    next() {
      X.base++; // see gen()
      const r = call(f, s, c);
      X.base--;
      c = r[0];
      return c === undefined ? null : r;
    },
    // a step that may suspend the thread: it counts as a C call, but one that can be yielded across
    gen: f.gen && function* () {
      if (++X.nc >= MAX_CCALLS) checkC();
      X.base++;
      const rc = X.rc;
      const r = yield* callGen(f, [s, c]);
      if (X.rc === rc) {
        X.nc--;
        X.base--;
      }
      c = r[0];
      return c === undefined ? null : r;
    },
  };
}

// ---- threads ----------------------------------------------------------------------------------------------------------------

function saveThread() {
  const t = X.th;
  t.ci = X.ci;
  t.size = X.size;
  t.frames = X.fr;
  t.nc = X.nc;
  t.base = X.base;
  t.rc = X.rc;
}

function loadThread(t) {
  X.th = t;
  X.ci = t.ci;
  X.size = t.size;
  X.fr = t.frames;
  X.nc = t.nc;
  X.base = t.base;
  X.rc = t.rc;
  X.plain = t.plain;
}

/**
 * lua_resume. Returns { ok, vals, yielded }: values passed to yield or returned, or [error value].
 * `detached` resumes the thread from the host's scheduler instead of from the running thread.
 */
function resume(co, args, detached) {
  if (co.status !== 'suspended') return { ok: false, vals: [`cannot resume ${co.status} coroutine`] };
  const from = X.th;
  const depth = detached ? 0 : X.nc;
  if (depth >= MAX_CCALLS) return { ok: false, vals: ['C stack overflow'] };
  saveThread();
  co.nc = co.base = depth + 1;
  co.rc++;
  loadThread(co);
  const fromStatus = from.status;
  from.status = 'normal';
  co.status = 'running';
  try {
    let r;
    if (co.it) {
      r = co.it.next(args);
    } else {
      const f = typeof co.f === 'function' ? co.f : callable(co.f);
      enter(f);
      if (f.gen && !(co.plain && f.plain)) {
        co.it = f.gen(...args);
        r = co.it.next();
      } else {
        r = { done: true, value: f(...args) };
      }
      co.f = null;
    }
    co.status = r.done ? 'dead' : 'suspended';
    return { ok: true, vals: r.value, yielded: !r.done };
  } catch (e) {
    co.status = 'dead';
    if (e instanceof Stop) {
      co.cut = true;
      if (e.where === undefined) e.where = co.tag || '';
      throw e;
    }
    const le = toLuaError(e);
    co.error = le.value;
    co.failed = true;
    return { ok: false, vals: [le.value], error: le };
  } finally {
    saveThread();
    loadThread(from);
    from.status = fromStatus;
  }
}

/** Suspends the running thread; the value of the expression is the argument list of the next resume. */
function* yieldThread(vals) {
  if (X.nc > X.base || X.plain) throw libYieldError();
  return yield vals;
}
/** What natives raise that cannot suspend the thread: because of a C call around them, or because the host did not expect them to. */
function libYieldError() {
  return X.nc <= X.base && X.plain ? new Restart() : vmError('attempt to yield across metamethod/C-call boundary');
}

/** Ends a suspended thread for good. The generator is dropped, not unwound: Lua code must not run again. */
function closeThread(co) {
  co.status = 'dead';
  co.it = null;
  co.f = null;
  co.frames = [null];
  co.ci = 0;
}

/** State to restore when an error is caught in the current function (luaD_pcall). */
const mark = () => ({ ci: X.ci, nc: X.nc, base: X.base, rc: X.rc });

function restore(m) {
  X.ci = m.ci;
  // a thread that was suspended meanwhile was resumed with a fresh C stack
  X.nc = X.rc === m.rc ? m.nc : X.base;
  if (X.rc === m.rc) X.base = m.base;
  if (X.size > MAX_CALLS && X.ci + 1 < MAX_CALLS) X.size = MAX_CALLS;
}

module.exports = {
  X, Stop, Restart, LuaTable, LuaBuffer, LuaError, LuaUserdata, HostObject, LuaThread, MAX_CCALLS,
  ltype, tname, metaOf, metamethod, chunks, levelInfo, frameFunction, where, chunkOf, chunkId, lineOf, vmError, libError, argError, argValueError, toLuaError,
  LuaVector, vector, vectorType,
  checkC, outOfFuel, debugHooks, enter, callable, c0, c1, c2, c3, c4, c5, c6, cv, call, callGen, makeFunction, makeLeaf, native,
  idx, ix, set, st, noMethod, arith, add, sub, mul, mulExact, div, idiv, mod, pow, unm, concat, len, eq, lt, le, gt, ge, numstr, str2num, num,
  band, bor, bxor, shl, shr, bnot, str, setToString,
  forNumber, list, record, forIn, setStringMeta, getStringMeta, setNextFunction, setStyle, integerValue,
  resume, yieldThread, libYieldError, closeThread, mark, restore,
};

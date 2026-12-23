'use strict';
// Lua values in JS.
//   nil undefined | boolean | number | string (byte string, one char = one byte) | table LuaTable | function JS function
//   buffer LuaBuffer | thread Coroutine (coroutine.js) | userdata: any other object; its metatable is the property `meta`
// Hosts with an integer subtype (Lua 5.3+, FiveM) keep integers as plain JS numbers too: a JS number with an integral
// value is an integer, everything else a float. The two leftovers get their own types:
//   bigint     integers beyond 2^53 (the full 64 bit range)
//   LuaFloat   floats with an integral value, e.g. 1.0
// Functions return an array with their results. The caller must not modify it.

class LuaTable {
  // a[1..] is the array part (it may contain holes), a[0] the value of key 0, everything else is in map.
  // n is a cached border: a[n] ~= nil and a[n+1] == nil, corrected on demand by len().
  constructor() { this.a = [undefined]; this.n = 0; this.map = null; this.meta = null; }

  get(k) {
    if (typeof k === 'number') {
      const i = k | 0;
      if (i === k && i >= 0 && i < this.a.length) return this.a[i];
    }
    return this.map === null ? undefined : this.map.get(k);
  }

  set(k, v) {
    if (typeof k === 'number') {
      const a = this.a, i = k | 0;
      if (i === k && i >= 0) {
        if (i < a.length) { a[i] = v; return; }
        if (v !== undefined && (i === a.length || i <= 2 * a.length + 6)) { this.grow(i, v); return; }
      } else if (k !== k) throw new LuaError('table index is NaN');
    }
    if (v === undefined) { if (this.map !== null) this.map.delete(k); return; }
    if (k === undefined) throw new LuaError('table index is nil');
    if (this.map === null) this.map = new Map();
    this.map.set(k, v);
  }

  // a[i] = v for an i behind the end of the array part
  grow(i, v) {
    const a = this.a, m = this.map;
    if (m === null || m.size === 0) {
      while (a.length < i) a.push(undefined);
      a.push(v);
      return;
    }
    // keys that the array part now covers move over from the map
    const take = () => { const x = m.get(a.length); if (x !== undefined) m.delete(a.length); return x; };
    while (a.length < i) a.push(take());
    m.delete(i);
    a.push(v);
    for (let x; (x = take()) !== undefined;) a.push(x);
  }

  len() {
    const a = this.a, top = a.length - 1;
    let n = this.n;
    if (n > top) n = top;
    while (n > 0 && a[n] === undefined) n--;
    while (n < top && a[n + 1] !== undefined) n++;
    return this.n = n;
  }

  keys() {
    const r = [], a = this.a;
    for (let i = 1; i < a.length; i++) if (a[i] !== undefined) r.push(i);
    if (a[0] !== undefined) r.push(0);
    if (this.map !== null) for (const k of this.map.keys()) r.push(k);
    return r;
  }

  // read-only table (Luau's table.freeze): the instance gets a set() that fails
  get frozen() { return Object.hasOwn(this, 'set'); }
  freeze() { this.set = () => { throw new LuaError('attempt to modify a readonly table'); }; }

  // Until lib/vm/pe stops using it: 0-based view of the array part.
  get arr() { return arrayView(this); }

  // values: array of the elements 1, 2, ...
  static from(values) {
    const t = new LuaTable();
    for (let i = 0; i < values.length; i++) t.a.push(values[i]);
    t.n = values.length;
    return t;
  }
}

const views = new WeakMap();
function arrayView(t) {
  let v = views.get(t);
  if (v === undefined) {
    v = new Proxy([], { get: (_, i) => (i === 'length' ? t.a.length - 1 : t.a[Number(i) + 1]) });
    views.set(t, v);
  }
  return v;
}

class LuaBuffer {
  constructor(size) { this.u8 = new Uint8Array(size); this.dv = new DataView(this.u8.buffer); }
}

// a value built by a constructor of the host engine, kept symbolically: Vector3.new(1, 2, 3) is Ctor('Vector3.new', [1, 2, 3])
class Ctor {
  constructor(name, a) { this.name = name; this.a = a; }
  get typeName() { const [t] = this.name.split('.'); return t === 'vector' ? 'Vector3' : t; } // what typeof() says
  equals(o) {
    if (!(o instanceof Ctor) || o.name !== this.name || o.a.length !== this.a.length) return false;
    return this.a.every((x, i) => x === o.a[i] || (x instanceof Ctor && o.a[i] instanceof Ctor && x.equals(o.a[i])));
  }
}

class LuaFloat { constructor(v) { this.v = v; } }

// 64 bit integers of LuaJIT's FFI: 1LL, 1ULL
class Int64 { constructor(v, unsigned) { this.v = unsigned ? BigInt.asUintN(64, v) : BigInt.asIntN(64, v); this.u = unsigned; } }

// Capturing a JS stack is slow and Lua programs use errors for control flow; set LUA_JS_STACK=1 to debug the runtime itself.
const KEEP_STACK = !!process.env.LUA_JS_STACK;
class LuaError extends Error {
  constructor(value) {
    const limit = Error.stackTraceLimit;
    if (!KEEP_STACK) Error.stackTraceLimit = 0;
    super(typeof value === 'string' ? value : 'error object is not a string');
    Error.stackTraceLimit = limit;
    this.value = value;
    if (LuaError.watchers > 0) this.sites = LuaError.capture();
  }
}
// While an xpcall runs, errors remember the stack they come from, because its handler sees that stack (where.js sets capture).
LuaError.watchers = 0;
LuaError.capture = null;

// ends the program, pcall does not catch it: out of fuel, deadline reached, stopped by the embedder
class Interrupt extends LuaError {}

function type(v) {
  switch (typeof v) {
    case 'undefined': return 'nil';
    case 'number': case 'bigint': return 'number';
    case 'string': return 'string';
    case 'boolean': return 'boolean';
    case 'function': return 'function';
  }
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaBuffer) return 'buffer';
  if (v instanceof LuaFloat) return 'number';
  if (v instanceof Int64) return 'cdata';
  if (v.isThread) return 'thread';
  if (v instanceof Ctor && v.typeName === 'Vector3') return 'vector';
  return 'userdata';
}

// ---- stable fake addresses for tostring() ----
const addresses = new WeakMap();
const FIRST_ADDRESS = 0x1f2a3c40;
let nextAddress = FIRST_ADDRESS;
function address(o) {
  let a = addresses.get(o);
  if (a === undefined) { a = '0x' + (nextAddress += 32).toString(16).padStart(16, '0'); addresses.set(o, a); }
  return a;
}

/** Objects that get an address from now on have the same ones as at the start of the process. */
function restartAddresses() { nextAddress = FIRST_ADDRESS; }

module.exports = { LuaTable, LuaBuffer, Ctor, LuaFloat, Int64, LuaError, Interrupt, type, address, restartAddresses };

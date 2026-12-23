'use strict';
// Base library and coroutines of Luau.
const E = require('../exec');
const A = require('./args');
const { address } = require('../../rt/value');
const {
  X, LuaTable, LuaError, LuaThread, LuaUserdata, LuaVector, HostObject, ltype, tname, metaOf, call, callGen, mark, restore, toLuaError,
  libError, vmError, where, native, numstr, str2num,
} = E;
const { NONE, library } = A;

// ---- tostring ----

/** luaL_tolstring */
function tostring(v) {
  switch (typeof v) {
    case 'string': return v;
    case 'number': return numstr(v);
    case 'boolean': return v ? 'true' : 'false';
    case 'undefined': return 'nil';
    case 'bigint': return String(v);
  }
  if (v instanceof LuaVector) return `${numstr(v.x)}, ${numstr(v.y)}, ${numstr(v.z)}`;
  if (v instanceof HostObject) return v.toString();
  const h = E.metamethod(v, '__tostring');
  if (h !== undefined) {
    const s = call(h, v)[0];
    if (typeof s !== 'string' && typeof s !== 'number') throw vmError("'__tostring' must return a string");
    return typeof s === 'number' ? numstr(s) : s;
  }
  return `${tname(v)}: ${address(v)}`;
}

// ---- next ----

/** Keys in the order of next(): array part, key 0, hash part. The iterator over the hash part is kept between calls. */
function next(t, k) {
  const a = t.a;
  let i = 1;
  if (typeof k === 'number' && Number.isInteger(k) && k >= 1 && k < a.length) i = k + 1;
  else if (k !== undefined) i = a.length;
  for (; i < a.length; i++) if (a[i] !== undefined) return [i, a[i]];
  const inArray = k === undefined || (typeof k === 'number' && Number.isInteger(k) && k >= 1 && k < a.length);
  if (inArray && a[0] !== undefined) return [0, a[0]];
  if (t.map === null || t.map.size === 0) {
    if (!inArray && k !== 0 && t.last !== k) throw libError("invalid key to 'next'");
    return [undefined];
  }
  const fromStart = inArray || (k === 0 && a.length > 0);
  if (fromStart) {
    t.iter = t.map.entries();
  } else if (t.iter === undefined || t.last !== k) {
    if (!t.map.has(k)) throw libError("invalid key to 'next'");
    t.iter = t.map.entries();
    for (let r = t.iter.next(); !r.done && r.value[0] !== k; r = t.iter.next());
  }
  const r = t.iter.next();
  if (r.done) {
    t.iter = undefined;
    return [undefined];
  }
  t.last = r.value[0];
  return r.value;
}

const nextNative = native('next', (...a) => next(A.table(a, 1), a[1]));
E.setNextFunction(nextNative);

const inext = native('ipairsaux', (t, i) => {
  i++;
  const v = t.get(i); // raw access: ipairs ignores __index
  return v === undefined ? NONE : [i, v];
});

// ---- protected calls ----

/** Runs an error handler on top of the frames that failed, as lua's xpcall does. */
function runHandler(handler, e) {
  try {
    return [false, call(handler, e.value)[0]];
  } catch (again) {
    // an error inside the handler ends the attempt; only one that ran out of C stack keeps its own text
    const le = toLuaError(again);
    return [false, le.value === 'error in error handling' ? le.value : 'error in error handling'];
  }
}

// Measured on the real VM: a Lua function called by pcall/xpcall costs a call frame only. A native, or any function when the thread
// cannot yield at this point, costs a nested C call as well.

/** Runs `f` for pcall/xpcall inside a suspendable thread. */
function* protectedCallGen(f, args) {
  const yieldable = X.nc <= X.base;
  if (yieldable && f && f.node) return yield* callGen(f, args);
  if (++X.nc >= E.MAX_CCALLS) E.checkC();
  if (yieldable) X.base++;
  const rc = X.rc;
  const r = yield* callGen(f, args);
  if (X.rc === rc) {
    X.nc--;
    if (yieldable) X.base--;
  }
  return r;
}

/** The same for a thread that does not suspend here. */
function protectedCall(f, args) {
  const yieldable = X.nc <= X.base;
  if (yieldable && f && f.node) return E.cv(f, args);
  if (yieldable) X.base++;
  const r = call(f, ...args);
  if (yieldable) X.base--;
  return r;
}

function pcall(...a) {
  A.any(a, 1);
  const m = mark();
  try {
    return [true, ...protectedCall(a[0], a.slice(1))];
  } catch (e) {
    const le = toLuaError(e);
    restore(m);
    return [false, le.value];
  }
}

function* pcallGen(...a) {
  A.any(a, 1);
  const m = mark();
  try {
    return [true, ...yield* protectedCallGen(a[0], a.slice(1))];
  } catch (e) {
    const le = toLuaError(e);
    restore(m);
    return [false, le.value];
  }
}

function xpcall(...a) {
  A.func(a, 2);
  const m = mark();
  try {
    return [true, ...protectedCall(a[0], a.slice(2))];
  } catch (e) {
    const r = runHandler(a[1], toLuaError(e));
    restore(m);
    return r;
  }
}

function* xpcallGen(...a) {
  A.func(a, 2);
  const m = mark();
  try {
    return [true, ...yield* protectedCallGen(a[0], a.slice(2))];
  } catch (e) {
    const r = runHandler(a[1], toLuaError(e));
    restore(m);
    return r;
  }
}

// ---- environments ----

/** Function a getfenv/setfenv/debug.info argument refers to; undefined for level 0 or natives' callers. */
function functionAt(args, n, opt) {
  const v = args[n - 1];
  if (typeof v === 'function') return v;
  if (v instanceof HostObject && v.asFunction) return v.asFunction();
  const level = opt && v === undefined ? 1 : A.integer(args, n);
  if (level < 0) throw A.argValueError(n, 'level must be non-negative');
  const i = E.levelInfo(level);
  if (!i) throw A.argValueError(n, 'invalid level');
  return level === 0 ? undefined : i.f;
}

function getfenv(globals) {
  return (...a) => {
    const f = functionAt(a, 1, true);
    return [f && f.node ? f.env.v : globals()];
  };
}

function setfenv(...a) {
  const t = A.table(a, 2);
  const f = functionAt(a, 1, false);
  if (f === undefined) return NONE;
  if (!f.node) throw libError("'setfenv' cannot change environment of given object");
  // a function without own box shares that of its parent, see codegen.js
  if (f.node.ownEnv) f.env.v = t;
  else f.env = { v: t };
  return [f];
}

// ---- the rest ----

function tonumber(...a) {
  const base = A.optInteger(a, 2, 10);
  if (base === 10) {
    const v = A.any(a, 1);
    return [typeof v === 'number' || typeof v === 'bigint' ? v : typeof v === 'string' ? str2num(v) : undefined];
  }
  if (base < 2 || base > 36) throw A.argValueError(2, 'base out of range');
  const m = /^[ \t\n\v\f\r]*(-?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-zA-Z]+)[ \t\n\v\f\r]*$/.exec(A.string(a, 1));
  if (!m) return [undefined];
  let v = 0;
  const digits = base === 16 ? m[2] : A.string(a, 1).trim().replace('-', '');
  for (const c of digits) {
    const d = parseInt(c, 36);
    if (!(d < base)) return [undefined];
    v = v * base + d;
  }
  return [m[1] && v !== 0 ? 2 ** 64 - v : v]; // strtoull: negative numbers wrap around
}

function getmetatable(...a) {
  const v = A.any(a, 1);
  if (v instanceof HostObject || v instanceof LuaVector) return ['The metatable is locked'];
  const m = typeof v === 'string' ? E.getStringMeta() : metaOf(v);
  if (m === null || m === undefined) return [undefined];
  const locked = m.get('__metatable');
  return [locked === undefined ? m : locked];
}

function setmetatable(...a) {
  const m = a[1], t = A.table(a, 1); // for an unknown object some table, the result is the object all the same
  if (a.length < 2 || (m !== undefined && !(m instanceof LuaTable))) throw A.argError(2, 'nil or table', a);
  if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw libError('cannot change a protected metatable');
  if (t.frozen === true) throw libError('attempt to modify a readonly table');
  t.meta = m === undefined ? null : m;
  return [a[0]];
}

const base = {
  assert(...a) {
    const v = A.any(a, 1);
    if (v === undefined || v === false) throw libError(A.optString(a, 2, 'assertion failed!'));
    return a;
  },
  error(...a) {
    const level = A.optInteger(a, 2, 1);
    throw new LuaError(typeof a[0] === 'string' && level > 0 ? where(level) + a[0] : a[0]);
  },
  gcinfo: () => [1024],
  getmetatable,
  setmetatable,
  setfenv,
  pairs: (...a) => [nextNative, A.table(a, 1), undefined],
  ipairs: (...a) => [inext, A.table(a, 1), 0],
  pcall: [pcall, pcallGen],
  xpcall: [xpcall, xpcallGen],
  newproxy(...a) {
    if (a[0] === undefined || a[0] === false) return [new LuaUserdata(null)];
    if (a[0] === true) return [new LuaUserdata(new LuaTable())];
    if (a[0] instanceof LuaUserdata) return [new LuaUserdata(a[0].meta)];
    throw A.argError(1, 'nil or boolean', a);
  },
  rawequal(...a) {
    A.any(a, 1);
    A.any(a, 2);
    return [a[0] === a[1]];
  },
  rawget(...a) {
    const t = A.table(a, 1);
    A.any(a, 2);
    return [t.get(a[1])];
  },
  rawset(...a) {
    const t = A.table(a, 1);
    A.any(a, 2);
    A.any(a, 3);
    if (t.frozen === true) throw libError('attempt to modify a readonly table');
    t.set(a[1], a[2]);
    return [t];
  },
  rawlen(...a) {
    if (typeof a[0] !== 'string' && !(a[0] instanceof LuaTable)) throw A.argValueError(1, 'table or string expected');
    return [typeof a[0] === 'string' ? a[0].length : a[0].len()];
  },
  select(...a) {
    if (a[0] === '#') return [a.length - 1];
    let i = A.integer(a, 1);
    const n = a.length;
    if (i < 0) i = n + i;
    else if (i > n) i = n;
    if (i < 1) throw A.argValueError(1, 'index out of range');
    return a.slice(i);
  },
  tonumber,
  tostring(...a) {
    A.any(a, 1);
    return [tostring(a[0])];
  },
  type(...a) {
    A.any(a, 1);
    return [ltype(a[0])];
  },
  typeof(...a) {
    A.any(a, 1);
    return [tname(a[0])];
  },
};

// ---- coroutines ----

function auxResume(co, args) {
  const r = E.resume(co, args);
  if (r.ok && X.nc > 0 && r.vals.length > 1e6) return { ok: false, vals: ['too many results to resume'] };
  return r;
}

function wrap(...a) {
  A.func(a, 1);
  const co = new LuaThread(a[0]);
  const step = (...b) => {
    const r = auxResume(co, b);
    if (r.ok) return r.vals;
    const v = r.vals[0];
    throw new LuaError(typeof v === 'string' ? where(1) + v : v);
  };
  return [native('', step)];
}

const STATUS = { suspended: 'suspended', running: 'running', normal: 'normal', dead: 'dead' };

const coroutine = {
  create: (...a) => [new LuaThread(A.func(a, 1))],
  resume(...a) {
    const r = auxResume(A.thread(a, 1), a.slice(1));
    return [r.ok, ...r.vals];
  },
  running: () => [X.th],
  status: (...a) => [STATUS[A.thread(a, 1).status]],
  wrap,
  yield: [() => { throw E.libYieldError(); }, function* (...a) { return yield* E.yieldThread(a); }],
  isyieldable: () => [X.nc <= X.base],
  close(...a) {
    const co = A.thread(a, 1);
    if (co.status !== 'suspended' && co.status !== 'dead') throw libError(`cannot close ${co.status} coroutine`);
    const failed = co.failed;
    const error = co.error;
    E.closeThread(co);
    co.failed = false;
    co.error = undefined;
    return failed ? [false, error] : [true];
  },
};

/** Adds the base library to a globals table. */
function install(G) {
  const t = library(base);
  for (const k of t.keys()) G.set(k, t.get(k));
  G.set('next', nextNative);
  G.set('getfenv', native('getfenv', getfenv(() => G)));
  G.set('coroutine', library(coroutine));
  E.setToString(tostring);
}

module.exports = { install, tostring, next, getfenv };

// Not strict on purpose, see where.js.
// Global functions that call or make Lua functions: errors, protected calls, compiling text, environments.
const { LuaError, Interrupt } = require('../value');
const { NONE } = require('../support');
const { LuaSyntaxError } = require('../../lang/parser');
const { where, whereThrown, levels, callerOf, luaHandler, chunkId } = require('../where');

module.exports = (R, A, rt) => {
  const { fail, tostr, luaCall, style, start } = R;
  const { luau, version } = style;

  // JS exception -> Lua error value; everything that is not a Lua error passes through
  function caught(e) {
    if (e instanceof LuaError && !(e instanceof Interrupt)) return e.value;
    if (e instanceof RangeError && /call stack/i.test(e.message)) return `${whereThrown(e)}stack overflow`;
    throw e;
  }
  // only 5.1 takes any value as a handler and looks at it when there is an error to handle
  function checkHandler(handler, n) {
    if (luau || version >= 5.2 || rt.profile.jit) A.func(handler, 2, 'xpcall', n);
    else if (n < 2) A.any(handler, 2, 'xpcall', n);
  }
  // results of an xpcall that ran into the exception e
  function handle(e, handler) {
    const value = caught(e);
    if (typeof handler !== 'function') return [false, 'error in error handling'];
    try {
      return [false, luaHandler(handler, value, e)[0]];
    } catch (e2) {
      caught(e2);
      return [false, 'error in error handling'];
    }
  }

  const lib = {
    error(v, level) {
      level = level === undefined ? 1 : A.int(level, 2, 'error');
      throw new LuaError(typeof v === 'string' && level > 0 ? where(level) + v : v);
    },
    pcall(f, ...args) {
      if (arguments.length === 0) A.any(undefined, 1, 'pcall', 0);
      try {
        return [true, ...luaCall(f, ...args)];
      } catch (e) {
        return [false, caught(e)];
      }
    },
    xpcall(f, handler, ...args) {
      checkHandler(handler, arguments.length);
      LuaError.watchers++;
      try {
        return [true, ...luaCall(f, ...(luau || version >= 5.2 || rt.profile.jit ? args : []))];
      } catch (e) {
        return handle(e, handler);
      } finally {
        LuaError.watchers--;
      }
    },
  };
  // versions of pcall and xpcall whose function may suspend the coroutine
  lib.pcall.g = function* luaPcall(f, ...args) {
    try {
      const r = start(f, args);
      return [true, ...(Array.isArray(r) ? r : yield* r)];
    } catch (e) {
      return [false, caught(e)];
    }
  };
  lib.xpcall.g = function* luaXpcall(f, handler, ...args) {
    checkHandler(handler, arguments.length);
    LuaError.watchers++;
    try {
      const r = start(f, args);
      return [true, ...(Array.isArray(r) ? r : yield* r)];
    } catch (e) {
      return handle(e, handler);
    } finally {
      LuaError.watchers--;
    }
  };
  // ---- text -> function: (function) or (nil, message) ----
  function load(source, name, env) {
    try {
      return [rt.load(source, name, env)];
    } catch (e) {
      if (!(e instanceof LuaSyntaxError)) throw e;
      return [undefined, `${chunkId(name)}:${e.line}: ${e.reason}${e.near ? ` near ${e.near}` : ''}`];
    }
  }
  const rejectBinary = name => [undefined, luau ? `${chunkId(name)}: bytecode version mismatch` : version < 5.2 ? `bad header in precompiled chunk` : `${chunkId(name)}: bad binary format (truncated chunk)`];
  function loadText(s, name, env) {
    if (s.charCodeAt(0) === 27) return rejectBinary(name);
    return rt.onLoad ? rt.onLoad(s, name, () => load(s, name, env)) : load(s, name, env);
  }
  if (luau || version < 5.2) {
    lib.loadstring = function loadstring(s, name) {
      s = A.str(s, 1, 'loadstring', arguments.length);
      // the executors of Roblox bring their own loadstring, and scripts call it with a second argument that is no name: loadstring(text, true)
      return loadText(s, luau && typeof name !== 'string' ? s : A.optStr(name, s, 2, 'loadstring'));
    };
  }
  if (!luau) {
    lib.load = function load51(chunk, name, mode, env) {
      const fromText = version >= 5.2 || rt.profile.jit;
      if (fromText && (typeof chunk === 'string' || typeof chunk === 'number')) {
        const s = tostr(chunk);
        if (typeof mode === 'string' && !mode.includes(s.charCodeAt(0) === 27 ? 'b' : 't')) return [undefined, `attempt to load a ${s.charCodeAt(0) === 27 ? 'binary' : 'text'} chunk (mode is '${mode}')`];
        return loadText(s, A.optStr(name, s, 2, 'load'), arguments.length > 3 ? { t: env } : undefined);
      }
      A.func(chunk, 1, 'load', arguments.length);
      let s = '';
      for (;;) {
        const [piece] = luaCall(chunk);
        if (piece === undefined || piece === '') break;
        if (typeof piece !== 'string') return [undefined, 'reader function must return a string'];
        s += piece;
      }
      return loadText(s, A.optStr(name, '=(load)', 2, 'load'), arguments.length > 3 ? { t: env } : undefined);
    };
  }

  // ---- environments (5.1, Luau) ----
  if (luau || version < 5.2) {
    // closure a level or function argument stands for
    const target = (f, name) => {
      if (typeof f === 'function') return f;
      const level = f === undefined ? 1 : A.int(f, 1, name);
      if (level < 0) throw A.argError(1, name, 'level must be non-negative');
      if (level === 0) return null;
      const l = levels(level)[level - 1];
      if (l === undefined) {
        if (level === 1) return null; // called from outside of Lua
        throw A.argError(1, name, 'invalid level');
      }
      return l.f;
    };
    const upsOf = f => (f && f.ups ? f.ups : undefined);
    lib.getfenv = function getfenv(f) {
      let c = null;
      if (f === undefined || f === 1) {
        if (!rt.ownEnvironments) return [rt.env];
        c = callerOf(getfenv) || target(1, 'getfenv');
      } else if (f !== 0) c = target(f, 'getfenv');
      const ups = c === null ? undefined : upsOf(c);
      return [ups ? ups[0].t : rt.env];
    };
    lib.setfenv = (...a) => {
      const f = a[0], env = A.table(a[1], 2, 'setfenv', a.length);
      const c = target(f, 'setfenv');
      if (c === null) { rt.env = env; rt.ownEnvironments = true; return NONE; }
      const ups = upsOf(c);
      if (!ups) throw fail("'setfenv' cannot change environment of given object");
      if (env !== rt.env) rt.ownEnvironments = true; // not before: scripts test the host with calls that fail
      ups[0] = { t: env };
      return [c];
    };
  }
  return lib;
};

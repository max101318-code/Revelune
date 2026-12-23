// Not strict on purpose, see where.js.
// Global functions on values: types, metatables, printing. The ones that call Lua code are in control.js.
const { LuaTable, Ctor, LuaError } = require('../value');
const { NONE } = require('../support');

const NIL = [undefined];

module.exports = (R, A, rt) => {
  const { fail, metamethod, tostr, type, luaCall, style } = R;
  const { luau, version, floats } = style;

  const lib = {
    type(v) { return [type(A.any(v, 1, 'type', arguments.length))]; },
    tostring(v) { return [tostr(A.any(v, 1, 'tostring', arguments.length))]; },
    tonumber(v, base) {
      if (base === undefined) {
        if (typeof v === 'number') return [v];
        if (typeof v === 'string') return [R.readNumber(v)];
        A.any(v, 1, 'tonumber', arguments.length);
        return [type(v) === 'number' || type(v) === 'cdata' ? v : undefined];
      }
      base = A.int(base, 2, 'tonumber');
      if (base === 10 && version < 5.3) return lib.tonumber(v);
      if (base < 2 || base > 36) throw A.argError(2, 'tonumber', 'base out of range');
      const s = A.str(v, 1, 'tonumber', arguments.length).trim().toLowerCase();
      const m = /^(-?)(0x)?([0-9a-z]+)$/.exec(s);
      if (!m || (m[2] && base !== 16)) return NIL;
      let n = 0n;
      for (const c of m[3]) { const d = parseInt(c, 36); if (d >= base) return NIL; n = n * BigInt(base) + BigInt(d); }
      if (m[1]) n = luau || version < 5.3 ? BigInt.asUintN(64, -n) : -n; // C's strtoull negates modulo 2^64
      return [floats ? R.fromBig(n) : Number(n)];
    },
    select(n, ...a) {
      if (n === '#') return [a.length];
      n = A.int(n, 1, 'select', arguments.length);
      if (n < 0) n = a.length + n;
      else if (n > a.length) return NONE;
      else n--;
      if (n < 0) throw A.argError(1, 'select', 'index out of range');
      return n === 0 ? a : a.slice(n);
    },
    rawget(t, k) { return [A.table(t, 1, 'rawget', arguments.length).get(R.plainKey(k))]; },
    rawset(t, k, v) {
      A.table(t, 1, 'rawset', arguments.length);
      if (k === undefined || k !== k) throw fail(`table index is ${k === undefined ? 'nil' : 'NaN'}`);
      t.set(R.plainKey(k), v);
      return [t];
    },
    rawequal(a, b) { return [a === b || (floats && R.equal(a, b) && !(a instanceof LuaTable))]; },
    pairs(t) {
      const h = luau || version >= 5.2 ? metamethod(t, luau ? '__iter' : '__pairs') : undefined;
      if (h !== undefined) return luaCall(h, t).slice(0, 3);
      if (!(t instanceof LuaTable)) throw A.typeError(1, 'pairs', 'table', t, arguments.length);
      return [R.next, t, undefined];
    },
    ipairs(t) {
      if (version < 5.3 || luau ? !(t instanceof LuaTable) : arguments.length === 0) throw A.typeError(1, 'ipairs', 'table', t, arguments.length);
      return [R.nextInList, t, 0];
    },
    setmetatable(t, m) {
      A.table(t, 1, 'setmetatable', arguments.length);
      if (m !== undefined && !(m instanceof LuaTable)) throw A.typeError(2, 'setmetatable', 'nil or table', m, arguments.length);
      if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw fail('cannot change a protected metatable');
      if (t.frozen) throw fail('attempt to modify a readonly table');
      t.meta = m === undefined ? null : m;
      return [t];
    },
    getmetatable(v) {
      A.any(v, 1, 'getmetatable', arguments.length);
      if (v instanceof Ctor || (typeof v === 'object' && v.typeName !== undefined)) return ['The metatable is locked']; // engine value
      const m = R.metaOf(v);
      if (m === null || m === undefined || m.hidden) return NIL;
      const p = m.get('__metatable');
      return [p === undefined ? m : p];
    },
    assert(...a) {
      if (!a.length) A.any(undefined, 1, 'assert', 0);
      if (a[0] !== undefined && a[0] !== false) return a;
      if (a.length < 2) throw luau ? fail('assertion failed!') : new LuaError('assertion failed!');
      if (luau || version < 5.2) throw luau ? fail(A.str(a[1], 2, 'assert')) : new LuaError(A.str(a[1], 2, 'assert'));
      throw new LuaError(a[1]);
    },
    newproxy(meta) {
      const u = { meta: null };
      if (meta === true) u.meta = new LuaTable();
      return [u];
    },
    collectgarbage(what) {
      const kb = 2048 + Math.round(process.uptime() * 10);
      if (what === undefined || what === 'collect' || what === 'count') return [what === 'count' ? kb : 0];
      if (luau) throw fail(`collectgarbage must be called with 'count' or 'collect'; use gcinfo() instead of collectgarbage("count")`);
      return [what === 'isrunning' ? true : what === 'incremental' || what === 'generational' ? 'incremental' : 0];
    },
    gcinfo: () => [2048],
    print(...a) { rt.output(a.map(tostr).join('\t') + '\n'); return NONE; },
  };
  if (luau || version >= 5.2) {
    lib.rawlen = v => [typeof v === 'string' ? v.length : A.table(v, 1, 'rawlen', 1).len()];
  }
  if (luau) {
    lib.typeof = function typeOf(v) {
      A.any(v, 1, 'typeof', arguments.length);
      const m = v instanceof LuaTable ? null : R.metaOf(v), name = m && typeof v === 'object' ? m.get('__type') : undefined;
      return [typeof name === 'string' ? name : v !== undefined && v.typeName !== undefined ? v.typeName : type(v)];
    };
    lib.warn = (...a) => { rt.output('[warn] ' + a.map(tostr).join('\t') + '\n'); return NONE; };
  }

  return lib;
};

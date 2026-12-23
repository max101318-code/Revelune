// Not strict on purpose, see where.js.
// Meaning of the Lua operators on values whose type is only known at run time. Compiled code handles the common cases itself (compile.js)
// and comes here for everything else: metatables, coercions, errors.
//
// makeOps(style) -> R. A style says how a host behaves:
//   luau     Luau's error texts and rules, otherwise those of the reference implementation
//   version  5.1 (also LuaJIT and Luau), 5.3 or 5.4
//   floats   numbers have an integer and a float subtype that a program can tell apart (see value.js)
const { LuaTable, LuaFloat, Int64, Ctor, LuaError, type, address } = require('./value');
const { numstr, numstr14, general, special, parseNumber } = require('./numfmt');
const { where } = require('./where');
const limits = require('./limits');

const MAX_CHAIN = 100; // longest chain of __index / __newindex tables

const isTrue = v => v !== undefined && v !== false;

// ---- 64 bit integers -------------------------------------------------------------------------------------------------------------
// exact result of an integer operation as a value: a plain number wherever a double can hold it
function fromBig(b) {
  b = BigInt.asIntN(64, b);
  const n = Number(b);
  return Number.isSafeInteger(n) || BigInt(n) === b ? n : b;
}

const BIG_OPS = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '&': (a, b) => a & b,
  '|': (a, b) => a | b,
  '~': (a, b) => a ^ b,
  '<<': (a, b) => shiftLeft(a, b),
  '>>': (a, b) => shiftLeft(a, -b),
};
function shiftLeft(a, n) { // logical, any distance, negative = to the right
  if (n <= -64n || n >= 64n) return 0n;
  return n >= 0n ? a << n : BigInt.asUintN(64, a) >> -n;
}

function floorDiv(a, b) { const q = a / b; return q * b !== a && (a < 0n) !== (b < 0n) ? q - 1n : q; }

// LuaJIT's boxed integers: C arithmetic, unsigned if one side is
function int64Arith(op, a, b) {
  const unsigned = (a instanceof Int64 && a.u) || (b instanceof Int64 && b.u);
  const big = x => (x instanceof Int64 ? x.v : BigInt(Math.trunc(x)));
  const x = big(a), y = big(b);
  let r;
  switch (op) {
    case '/': r = y === 0n ? -(1n << 63n) : x / y; break;
    case '%': r = y === 0n ? -(1n << 63n) : x % y; break;
    case '^': r = y < 0n ? 0n : BigInt.asIntN(64, x ** y); break;
    default: r = BIG_OPS[op](x, y);
  }
  return new Int64(r, unsigned);
}

function makeOps(style) {
  const { luau, version, floats } = style;
  // engine: { field(value, key), arithmetic(op, a, b) } computes with values of the host engine (Ctor), undefined = not possible
  const R = { style, stringMeta: null, limits, engine: null };
  Object.defineProperty(R, 'fuel', { get: () => limits.fuel, set: n => { limits.fuel = n; } });

  const fail = msg => new LuaError(where(1) + msg);

  // ---- metatables ----------------------------------------------------------------------------------------------------------------
  function metaOf(v) {
    if (v instanceof LuaTable) return v.meta;
    if (typeof v === 'string') return R.stringMeta;
    return typeof v === 'object' && v.meta ? v.meta : null;
  }
  function metamethod(v, event) {
    const m = metaOf(v);
    return m === null || m === undefined ? undefined : m.get(event);
  }
  const first = (h, a, b) => (typeof h === 'function' ? h : callable(h))(a, b)[0];

  // ---- calls ---------------------------------------------------------------------------------------------------------------------
  // Function that stands for calling the non-function value f. Errors show up when it runs, i.e. behind the evaluation of the arguments.
  function callable(f) {
    if (typeof f === 'function') return f;
    const h = metamethod(f, '__call');
    if (h === undefined) return () => { throw fail(`attempt to call a ${type(f)} value`); };
    const g = callable(h);
    return (...args) => g(f, ...args);
  }
  // o:name() where the method does not exist
  function noMethod(o, name) {
    const f = index(o, name);
    if (f !== undefined || !luau) return callable(f);
    return () => { throw fail(`attempt to call missing method '${name}' of ${o instanceof LuaTable ? 'table' : type(o)}`); };
  }
  // how builtins call Lua values; the name marks a C function on the stack (where.js)
  function luaCall(f, ...args) {
    return (typeof f === 'function' ? f : callable(f))(...args);
  }

  // ---- tables -------------------------------------------------------------------------------------------------------------------
  function index(o, k) {
    if (o instanceof LuaTable) {
      const v = o.get(k);
      return v !== undefined || (o.meta === null && !floats) ? v : indexMeta(o, k);
    }
    return indexOther(o, k);
  }
  // o.name: k is a string
  function indexName(o, k) {
    if (o instanceof LuaTable) {
      const { map } = o, v = map === null ? undefined : map.get(k);
      return v !== undefined || o.meta === null ? v : indexMeta(o, k);
    }
    return indexOther(o, k);
  }
  function indexMeta(o, k) {
    if (floats) k = plainKey(k);
    for (let i = 0; i < MAX_CHAIN; i++) {
      const v = o.get(k);
      if (v !== undefined || o.meta === null) return v;
      const h = o.meta.get('__index');
      if (h === undefined) return undefined;
      if (typeof h === 'function') return h(o, k)[0];
      if (!(h instanceof LuaTable)) return indexOther(h, k);
      o = h;
    }
    throw fail("'__index' chain too long; possibly a loop");
  }
  function indexOther(o, k) {
    if (o !== undefined && o !== null) {
      if (o.luaIndex !== undefined) return o.luaIndex(k);
      if (o instanceof Ctor && R.engine !== null) {
        const v = R.engine.field(o, k);
        if (v !== undefined) return v;
        throw fail(`${tostr(k)} is not a valid member of ${o.typeName}`);
      }
      const h = metamethod(o, '__index');
      if (h !== undefined) return typeof h === 'function' ? h(o, k)[0] : index(h, k);
    }
    throw fail(indexError(o, k));
  }
  function indexError(o, k) {
    if (luau) return `attempt to index ${type(o)} with ${typeof k === 'string' ? `'${k}'` : type(k)}`;
    return `attempt to index a ${type(o)} value${version >= 5.3 && typeof k === 'string' ? ` (field '${k}')` : ''}`;
  }

  function setIndex(o, k, v) {
    if (floats) k = plainKey(k);
    if (o instanceof LuaTable && o.meta === null) { store(o, k, v); return; }
    for (let i = 0; i < MAX_CHAIN; i++) {
      if (!(o instanceof LuaTable)) {
        if (o !== undefined && o !== null && o.luaSet !== undefined) { o.luaSet(k, v); return; }
        const h = metamethod(o, '__newindex');
        if (h === undefined) throw fail(indexError(o, k));
        if (typeof h === 'function') { h(o, k, v); return; }
        o = h;
        continue;
      }
      if (o.meta !== null && o.get(k) === undefined) {
        const h = o.meta.get('__newindex');
        if (h !== undefined) {
          if (typeof h === 'function') { h(o, k, v); return; }
          o = h;
          continue;
        }
      }
      store(o, k, v);
      return;
    }
    throw fail("'__newindex' chain too long; possibly a loop");
  }

  function store(t, k, v) {
    if (k === undefined || k !== k) throw fail(`table index is ${k === undefined ? 'nil' : 'NaN'}`);
    t.set(k, v);
  }

  // 1.0 and 1 are the same key
  function plainKey(k) { return k instanceof LuaFloat ? k.v : k; }

  function length(v) {
    if (typeof v === 'string') return v.length;
    if (v instanceof LuaTable) {
      if (v.meta !== null && (luau || version > 5.1)) {
        const h = v.meta.get('__len');
        if (h !== undefined) {
          const n = first(h, v);
          if (luau && typeof n !== 'number') throw fail("'__len' must return a number");
          return n;
        }
      }
      return v.len();
    }
    const h = metamethod(v, '__len');
    if (h !== undefined) return first(h, v);
    throw fail(`attempt to get length of a ${type(v)} value`);
  }

  // ---- text ---------------------------------------------------------------------------------------------------------------------
  const floatText = v => {
    const s = Number.isFinite(v) ? general(v, 14) : special(v);
    return /^-?\d+$/.test(s) ? s + '.0' : s;
  };
  const numberText = luau ? numstr : !floats ? numstr14 : v => (Number.isInteger(v) ? String(v === 0 ? 0 : BigInt(v)) : floatText(v));

  function tostr(v) {
    switch (typeof v) {
      case 'string': return v;
      case 'number': return numberText(v);
      case 'undefined': return 'nil';
      case 'boolean': return v ? 'true' : 'false';
      case 'bigint': return String(v);
      case 'function': return `function: ${address(v)}`;
    }
    if (v instanceof LuaFloat) return floatText(v.v);
    if (v instanceof Int64) return `${v.v}${v.u ? 'ULL' : 'LL'}`;
    const h = metamethod(v, '__tostring');
    if (h !== undefined) {
      const s = first(h, v);
      if (typeof s !== 'string' && (luau || version > 5.1)) {
        if (typeof s === 'number') return numberText(s);
        throw fail("'__tostring' must return a string");
      }
      return s;
    }
    if (v.luaText !== undefined) return v.luaText();
    const name = version >= 5.3 && !luau ? metamethod(v, '__name') : undefined;
    return `${typeof name === 'string' ? name : type(v)}: ${address(v)}`;
  }

  // number a string or number stands for in arithmetic, undefined if none
  function toNumber(v) {
    if (typeof v === 'number') return v;
    return typeof v === 'string' ? readNumber(v) : v instanceof LuaFloat || typeof v === 'bigint' ? v : undefined;
  }
  // tonumber(text)
  function readNumber(s) {
    const n = parseNumber(s, style.binaryNumerals);
    if (n === undefined || !floats) return n;
    const t = s.trim();
    if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(t)) return fromBig(BigInt(t.replace(/^[+-]/, '')) * (t[0] === '-' ? -1n : 1n));
    if (!/^[+-]?\d+$/.test(t)) return toFloat(n);
    const big = BigInt(t);
    return big === BigInt.asIntN(64, big) ? fromBig(big) : toFloat(n);
  }

  function concat(a, b) {
    if ((typeof a === 'string' || typeof a === 'number') && (typeof b === 'string' || typeof b === 'number')) {
      return (typeof a === 'string' ? a : numberText(a)) + (typeof b === 'string' ? b : numberText(b));
    }
    const isText = v => typeof v === 'string' || type(v) === 'number';
    if (isText(a) && isText(b)) return tostr(a) + tostr(b);
    let h = metamethod(a, '__concat');
    if (h === undefined) h = metamethod(b, '__concat');
    if (h !== undefined) return first(h, a, b);
    if (luau) throw fail(`attempt to concatenate ${type(a)} with ${type(b)}`);
    throw fail(`attempt to concatenate a ${type(isText(a) ? b : a)} value`);
  }

  // ---- arithmetic --------------------------------------------------------------------------------------------------------------
  const toFloat = v => (Number.isInteger(v) ? new LuaFloat(v) : v);
  const plain = v => (v instanceof LuaFloat ? v.v : Number(v)); // the double behind any number
  const isInt = v => typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v) && !Object.is(v, -0));

  // The reference implementations up to 5.2 and Luau compute it like this, including the rounding errors for huge quotients.
  const mod = luau || version < 5.3 ? (a, b) => a - Math.floor(a / b) * b : (a, b) => {
    const r = a % b;
    return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
  };
  function pow(a, b) {
    if (b === 2) return a * a;
    if (b === 0.5 && luau) return Math.sqrt(a);
    if (a === 1 || b === 0) return 1; // C: also for NaN
    if (a === -1 && !Number.isFinite(b) && b === b) return 1;
    return a ** b;
  }
  const DOUBLE_OPS = {
    '+': (a, b) => a + b,
    '-': (a, b) => a - b,
    '*': (a, b) => a * b,
    '/': (a, b) => a / b,
    '//': (a, b) => Math.floor(a / b),
    '%': mod,
    '^': pow,
  };
  const EVENTS = {
    '+': '__add', '-': '__sub', '*': '__mul', '/': '__div', '//': '__idiv', '%': '__mod', '^': '__pow',
    '&': '__band', '|': '__bor', '~': '__bxor', '<<': '__shl', '>>': '__shr',
  };

  // numbers with subtypes: 5.3+
  function subtypeArith(op, a, b) {
    if (op !== '/' && op !== '^' && isInt(a) && isInt(b)) {
      if (op === '//' || op === '%') {
        if (Number(b) === 0) throw fail(op === '%' ? "attempt to perform 'n%%0'" : "attempt to perform 'n//0'");
        const x = BigInt(a), y = BigInt(b), q = floorDiv(x, y);
        return fromBig(op === '%' ? x - q * y : q);
      }
      if (typeof a === 'number' && typeof b === 'number') {
        const r = DOUBLE_OPS[op](a, b);
        if (Number.isSafeInteger(r)) return r + 0;
      }
      return fromBig(BIG_OPS[op](BigInt(a), BigInt(b)));
    }
    return toFloat(DOUBLE_OPS[op](plain(a), plain(b)));
  }

  function arith(op, a, b) {
    if (a instanceof Int64 || b instanceof Int64) {
      if ((a instanceof Int64 || typeof a === 'number') && (b instanceof Int64 || typeof b === 'number')) return int64Arith(op, a, b);
    }
    const x = toNumber(a), y = toNumber(b);
    if (x !== undefined && y !== undefined) {
      if (floats) return subtypeArith(op, x, y);
      return typeof x === 'number' && typeof y === 'number' ? DOUBLE_OPS[op](x, y) : DOUBLE_OPS[op](Number(x), Number(y));
    }
    if (R.engine !== null && (a instanceof Ctor || b instanceof Ctor)) {
      const v = R.engine.arithmetic(op, a, b);
      if (v !== undefined) return v;
    }
    const event = EVENTS[op];
    let h = metamethod(a, event);
    if (h === undefined) h = metamethod(b, event);
    if (h !== undefined) return first(h, a, b);
    if (luau) throw fail(`attempt to perform arithmetic (${event.slice(2)}) on ${type(a)} and ${type(b)}`);
    throw fail(`attempt to perform arithmetic on a ${type(x === undefined ? a : b)} value`);
  }
  function unm(a) {
    if (typeof a === 'number' && !floats) return -a;
    if (a instanceof Int64) return new Int64(-a.v, a.u);
    const x = toNumber(a);
    if (x !== undefined) {
      if (typeof x === 'bigint') return fromBig(-x);
      return x instanceof LuaFloat ? toFloat(-x.v) : floats && x === 0 ? 0 : -x;
    }
    const h = metamethod(a, '__unm');
    if (h !== undefined) return first(h, a, a);
    throw fail(luau ? `attempt to perform arithmetic (unm) on ${type(a)}` : `attempt to perform arithmetic on a ${type(a)} value`);
  }

  // ---- bit operators (5.3+: 64 bit) ----------------------------------------------------------------------------------------------
  // integer value of an operand, undefined if it is not a number
  function toInteger(v) {
    if (typeof v === 'string') v = readNumber(v);
    if (typeof v === 'bigint') return v;
    if (v instanceof LuaFloat) v = v.v;
    if (typeof v !== 'number') return undefined;
    if (!Number.isInteger(v) || v >= 2 ** 63 || v < -(2 ** 63)) throw fail('number has no integer representation');
    return v;
  }
  function bitwise(op, a, b) {
    if (a instanceof Int64 || b instanceof Int64) return int64Arith(op, a, b);
    const event = EVENTS[op], isNumeric = v => typeof v === 'number' || typeof v === 'bigint' || v instanceof LuaFloat || (typeof v === 'string' && readNumber(v) !== undefined);
    if (!isNumeric(a) || !isNumeric(b)) {
      let h = metamethod(a, event);
      if (h === undefined) h = metamethod(b, event);
      if (h !== undefined) return first(h, a, b);
      throw fail(`attempt to perform bitwise operation on a ${type(isNumeric(a) ? b : a)} value`);
    }
    return fromBig(BIG_OPS[op](BigInt(toInteger(a)), BigInt(toInteger(b))));
  }
  const isU32 = v => typeof v === 'number' && v >>> 0 === v;
  function band(a, b) { return isU32(a) && isU32(b) ? (a & b) >>> 0 : bitwise('&', a, b); }
  function bor(a, b) { return isU32(a) && isU32(b) ? (a | b) >>> 0 : bitwise('|', a, b); }
  function bxor(a, b) { return isU32(a) && isU32(b) ? (a ^ b) >>> 0 : bitwise('~', a, b); }
  function shl(a, b) { return isU32(a) && isU32(b) && b <= 21 ? a * 2 ** b : bitwise('<<', a, b); }
  function shr(a, b) { return isU32(a) && isU32(b) ? (b > 31 ? 0 : a >>> b) : bitwise('>>', a, b); }
  function bnot(a) {
    if (typeof a === 'number' && Number.isSafeInteger(a)) return -1 - a;
    if (a instanceof Int64) return new Int64(~a.v, a.u);
    const n = typeof a === 'string' || type(a) === 'number' ? toInteger(a) : undefined;
    if (n !== undefined) return fromBig(~BigInt(n));
    const h = metamethod(a, '__bnot');
    if (h !== undefined) return first(h, a, a);
    throw fail(`attempt to perform bitwise operation on a ${type(a)} value`);
  }

  // ---- comparison -------------------------------------------------------------------------------------------------------------
  function equal(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' && typeof b !== 'object') return false;
    if (a instanceof LuaTable && b instanceof LuaTable) return (a.meta !== null || b.meta !== null) && equalMeta(a, b);
    if (a instanceof LuaFloat) return b instanceof LuaFloat ? a.v === b.v : typeof b === 'number' ? a.v === b : typeof b === 'bigint' && BigInt(a.v) === b;
    if (b instanceof LuaFloat) return equal(b, a);
    if (a instanceof Int64 || b instanceof Int64) return equalInt64(a, b);
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (a.equals !== undefined) return a.equals(b);
    return type(a) === type(b) && equalMeta(a, b);
  }
  function equalMeta(a, b) {
    const h = metamethod(a, '__eq'), g = metamethod(b, '__eq');
    if (version >= 5.3 && !luau) return h !== undefined || g !== undefined ? isTrue(first(h !== undefined ? h : g, a, b)) : false;
    return h !== undefined && h === g && isTrue(first(h, a, b)); // both sides must have the same metamethod
  }
  function equalInt64(a, b) {
    const big = x => (x instanceof Int64 ? x.v : typeof x === 'number' && Number.isInteger(x) ? BigInt(x) : null);
    return big(a) !== null && big(a) === big(b);
  }

  function orderFail(op, a, b) {
    if (luau) return fail(`attempt to compare ${type(a)} ${op} ${type(b)}`);
    const x = type(a), y = type(b);
    return fail(x === y ? `attempt to compare two ${x} values` : `attempt to compare ${x} with ${y}`);
  }
  function orderMethod(event, a, b) {
    const h = metamethod(a, event), g = metamethod(b, event);
    if (version > 5.1 && !luau) return h !== undefined ? h : g;
    return type(a) === type(b) && h === g ? h : undefined;
  }
  const isNumber = v => typeof v === 'number' || typeof v === 'bigint';
  function less(a, b) {
    if ((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string')) return a < b;
    if (a instanceof LuaFloat) a = a.v;
    if (b instanceof LuaFloat) b = b.v;
    if (isNumber(a) && isNumber(b)) return a < b; // JS compares number and bigint exactly
    if (a instanceof Int64 || b instanceof Int64) return int64Value(a, b) < int64Value(b, a);
    const h = orderMethod('__lt', a, b);
    if (h !== undefined) return isTrue(first(h, a, b));
    throw orderFail('<', a, b);
  }
  function lessEqual(a, b) {
    if ((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string')) return a <= b;
    if (a instanceof LuaFloat) a = a.v;
    if (b instanceof LuaFloat) b = b.v;
    if (isNumber(a) && isNumber(b)) return a <= b;
    if (a instanceof Int64 || b instanceof Int64) return int64Value(a, b) <= int64Value(b, a);
    let h = orderMethod('__le', a, b);
    if (h !== undefined) return isTrue(first(h, a, b));
    if (version < 5.4) {
      h = orderMethod('__lt', b, a);
      if (h !== undefined) return !isTrue(first(h, b, a));
    }
    throw orderFail('<=', a, b);
  }
  function int64Value(a, other) {
    const v = a instanceof Int64 ? a.v : typeof a === 'number' ? BigInt(Math.trunc(a)) : null;
    if (v === null) throw orderFail('<', a, other);
    return (a instanceof Int64 && a.u) || (other instanceof Int64 && other.u) ? BigInt.asUintN(64, v) : v;
  }

  // ---- fast paths, used where compile.js does not write them inline --------------------------------------------------------------
  Object.assign(R, {
    metaOf, metamethod, callable, noMethod, luaCall, call: luaCall, fail,
    index, indexName, indexMeta, indexOther, setIndex, length, equal, less, lessEqual,
    idx: index, set: setIndex, len: length, eq: equal, lt: less, le: lessEqual, // short names for the partial evaluator
    tostr, toNumber, readNumber, numberText, toInteger, toFloat, isInt, fromBig,
    concat, unm, arith, bitwise, band, bor, bxor, shl, shr, bnot, isTrue, type, plainKey,
    mod: (a, b) => (typeof a === 'number' && typeof b === 'number' && !floats ? mod(a, b) : arith('%', a, b)),
    pow: (a, b) => (typeof a === 'number' && typeof b === 'number' && !floats ? pow(a, b) : arith('^', a, b)),
  });
  if (floats) {
    Object.assign(R, {
      add: (a, b) => {
        if (typeof a === 'number' && typeof b === 'number') { const r = a + b; if (!Number.isInteger(r)) return r; }
        return arith('+', a, b);
      },
      sub: (a, b) => {
        if (typeof a === 'number' && typeof b === 'number') { const r = a - b; if (!Number.isInteger(r)) return r; }
        return arith('-', a, b);
      },
      mul: (a, b) => {
        if (typeof a === 'number' && typeof b === 'number') { const r = a * b; if (!Number.isInteger(r)) return r; }
        return arith('*', a, b);
      },
      div: (a, b) => arith('/', a, b),
      idiv: (a, b) => arith('//', a, b),
    });
  } else {
    Object.assign(R, {
      add: (a, b) => (typeof a === 'number' && typeof b === 'number' ? a + b : arith('+', a, b)),
      sub: (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : arith('-', a, b)),
      mul: (a, b) => (typeof a === 'number' && typeof b === 'number' ? a * b : arith('*', a, b)),
      div: (a, b) => (typeof a === 'number' && typeof b === 'number' ? a / b : arith('/', a, b)),
      idiv: (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.floor(a / b) : arith('//', a, b)),
    });
  }
  return R;
}

module.exports = { makeOps, fromBig, isTrue };

// Not strict on purpose, see where.js.
// Helpers that compiled code (writer.js) uses besides the operators of ops.js: table constructors, loops, calls inside coroutines,
// to-be-closed variables. makeSupport(R) adds them to R.
const values = require('./value');
const { LuaTable, LuaFloat, LuaError } = values;

const NONE = []; // the results of a function that returns nothing; nobody may modify results

// Two classes with the same shape: V8 stores a field that has always been a number unboxed, and learns this per class.
class Cell { constructor(v) { this.v = v; } }
class NumCell { constructor(v) { this.v = v; } }

// ---- table constructors ------------------------------------------------------------------------------------------------------------
// what # returns for a fresh array part (luaH_getn): a border found by binary search
function border(a) {
  let high = a.length - 1;
  if (high === 0 || a[high] !== undefined) return high;
  let low = 0;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (a[mid] === undefined) high = mid; else low = mid;
  }
  return low;
}
// a: [undefined, first, second, ...]; becomes the array part
function tableFrom(a) {
  const t = new LuaTable();
  t.a = a;
  t.n = border(a);
  return t;
}
// list: [key, value, key, value, ...]
function tableOf(list) {
  const t = new LuaTable();
  for (let i = 0; i < list.length; i += 2) t.set(plain(list[i]), list[i + 1]);
  return t;
}
const plain = k => (k instanceof LuaFloat ? k.v : k);
// shape: one char per item, k for `[key] = value` and v for a positional value; tail: more positional values
function tableMixed(shape, list, tail) {
  const a = [undefined], keyed = [];
  let i = 0;
  for (const kind of shape) {
    if (kind === 'v') a.push(list[i++]);
    else { keyed.push(list[i], list[i + 1]); i += 2; }
  }
  if (tail !== undefined) for (const v of tail) a.push(v);
  const t = tableFrom(a), size = a.length;
  for (i = 0; i < keyed.length; i += 2) {
    const k = plain(keyed[i]);
    if (!(k >= 1 && k < size && Number.isInteger(k))) t.set(k, keyed[i + 1]); // positional values are stored last
  }
  return t;
}

// ---- iteration ---------------------------------------------------------------------------------------------------------------------
// Loop objects. step() -> is there another iteration? Its variables are then in k, v (and r if there are more than two).
// If f is set, the loop has to call f(s, c) itself and hand the results to take(), which answers the same question.
class TableIterator {
  constructor(t) {
    this.t = t;
    this.i = 0;
    this.rest = null;
    this.k = undefined;
    this.v = undefined;
    this.f = undefined;
    this.r = NONE;
  }

  step() {
    if (this.rest === null) {
      const { a } = this.t;
      while (++this.i < a.length) {
        const v = a[this.i];
        if (v !== undefined) { this.k = this.i; this.v = v; return true; }
      }
      const { map } = this.t;
      this.rest = map === null ? NONE[Symbol.iterator]() : map.entries();
      if (a[0] !== undefined) { this.k = 0; this.v = a[0]; return true; }
    }
    const n = this.rest.next();
    if (n.done) return false;
    this.k = n.value[0];
    this.v = n.value[1];
    return true;
  }
}

class ListIterator { // ipairs without metamethods
  constructor(t) {
    this.t = t;
    this.k = 0;
    this.v = undefined;
    this.f = undefined;
    this.r = NONE;
  }

  step() { return (this.v = this.t.get(++this.k)) !== undefined; }
}

class CallIterator {
  constructor(f, s, c) {
    this.f = f;
    this.s = s;
    this.c = c;
    this.k = undefined;
    this.v = undefined;
    this.r = NONE;
  }

  take(r) {
    this.r = r;
    this.v = r[1];
    return (this.k = this.c = r[0]) !== undefined;
  }
}

class RangeIterator { // numeric for with integer and float subtypes
  constructor(i, end, by, wrap) { this.i = i; this.end = end; this.by = by; this.wrap = wrap; this.v = undefined; }

  step() {
    if (this.by > 0 ? this.i > this.end : this.i < this.end) return false;
    this.v = this.wrap ? new LuaFloat(this.i) : this.i;
    if (this.wrap && !Number.isInteger(this.i)) this.v = this.i;
    this.i += this.by;
    return true;
  }
}

function makeSupport(R) {
  const { style, callable, fail, metamethod, type, concat } = R;
  const { luau } = style;

  function iterate(f, s, c) {
    if (f === R.next && s instanceof LuaTable) return new TableIterator(s);
    if (f === R.nextInList && s instanceof LuaTable && (s.meta === null || style.version < 5.3)) return new ListIterator(s);
    if (typeof f === 'function') return new CallIterator(f, s, c);
    if (luau) {
      const iter = metamethod(f, '__iter');
      if (iter !== undefined) {
        const [g, state, first] = callable(iter)(f);
        return iterate(g, state, first);
      }
      if (metamethod(f, '__call') === undefined) {
        if (f instanceof LuaTable) return new TableIterator(f);
        throw fail(`attempt to iterate over a ${type(f)} value`);
      }
    }
    return new CallIterator(callable(f), s, c);
  }

  // start, limit or step of a numeric for loop
  function forNumber(v, what) {
    if (typeof v === 'number') return v;
    const n = typeof v === 'string' && style.version < 5.4 ? R.readNumber(v) : undefined;
    if (n !== undefined) return n;
    const name = what === 'initial' ? 'initial value' : what;
    throw fail(luau ? `invalid 'for' ${name} (number expected, got ${type(v)})` : `'for' ${name} must be a number`);
  }
  function forRange(a, b, c) {
    const number = (v, what) => {
      const n = v instanceof LuaFloat ? v.v : typeof v === 'bigint' ? Number(v) : v;
      return forNumber(n, what);
    };
    const step = number(c, 'step');
    if (step === 0) throw fail("'for' step is zero");
    const isFloat = v => v instanceof LuaFloat || (typeof v === 'number' && !Number.isInteger(v));
    return new RangeIterator(number(a, 'initial'), number(b, 'limit'), step, isFloat(a) || isFloat(c));
  }

  function concatAll(list) {
    let i = list.length - 1, s = list[i];
    while (--i >= 0) s = concat(list[i], s);
    return s;
  }

  // ---- calls inside a coroutine --------------------------------------------------------------------------------------------------
  // -> the results if the call is finished, or a generator that has to be continued with yield*
  function start(f, args) {
    while (typeof f !== 'function') {
      const h = metamethod(f, '__call');
      if (h === undefined) callable(f)(); // throws
      args.unshift(f);
      f = h;
    }
    const g = f.g || generatorOf(f);
    return g === null ? f(...args) : g(...args);
  }
  function generatorOf(f) {
    const chunk = f.node === undefined ? undefined : R.chunkOf(f.node);
    return chunk === undefined ? null : (f.g = chunk.generator(f)); // builtins that can suspend have g from the start
  }

  // ---- <close> --------------------------------------------------------------------------------------------------------------------
  function checkClosable(v) {
    if (v !== undefined && v !== false && metamethod(v, '__close') === undefined) throw fail('variable got a non-closable value');
  }
  function closeValue(v, error) {
    if (v !== undefined && v !== false) callable(metamethod(v, '__close'))(v, error instanceof LuaError ? error.value : undefined);
  }

  Object.assign(R, {
    NONE, Cell, NumCell, LuaTable, tableFrom, tableOf, tableMixed, iterate, iterateAll: r => iterate(r[0], r[1], r[2]),
    forNumber, forRange, concatAll, start, checkClosable, closeValue, isArray: Array.isArray, floor: Math.floor,
  });
  return R;
}

module.exports = { makeSupport, NONE, Cell, NumCell, border };

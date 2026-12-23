// Not strict on purpose, see where.js.
// table library, and unpack / next / ipairs which share its internals
const { LuaTable } = require('../value');
const { NONE } = require('../support');

const MAX_RESULTS = 1e6; // LUAI_MAXCSTACK-like limit of unpack
const NIL = [undefined];

// next(): where the traversal of a table's hash part stands, so that the usual loop does not search for the key again
const cursors = new WeakMap();

module.exports = (R, A) => {
  const { fail, tostr, index, setIndex, luaCall, less, length, isTrue, style } = R;
  const { luau, version } = style;
  const raw = luau || version < 5.3; // table functions of 5.3+ respect metamethods
  const sizeOf = t => (t.meta === null || luau || version < 5.2 ? t.len() : length(t));
  const get = raw ? (t, k) => t.get(k) : index;
  const put = raw ? (t, k, v) => t.set(k, v) : setIndex;
  const dense = t => t.meta === null && t.a.length - 1 === t.len() && !t.frozen; // the array part is exactly 1..#t

  function* entriesFrom(t, k) { // entries of the hash part behind key k
    let found = k === undefined;
    for (const e of t.map) { if (found) yield e; else if (e[0] === k) found = true; }
  }
  function next(t, k) {
    if (!(t instanceof LuaTable)) throw A.typeError(1, 'next', 'table', t, arguments.length);
    const { a, map } = t;
    if (typeof k === 'object') k = R.plainKey(k);
    let i = k === undefined ? 0 : typeof k === 'number' && k > 0 && k < a.length && Number.isInteger(k) ? k : -1;
    if (i >= 0) {
      while (++i < a.length) if (a[i] !== undefined) return [i, a[i]];
      if (a[0] !== undefined) return [0, a[0]];
      if (map === null || map.size === 0) return NIL;
      k = undefined;
    } else if (k === 0 && a[0] !== undefined) {
      if (map === null || map.size === 0) return NIL;
      k = undefined;
    }
    let c = cursors.get(t);
    if (c === undefined || c.map !== map || c.key !== k || k === undefined) {
      if (map === null || (k !== undefined && !map.has(k) && !(c && c.map === map && c.key === k))) throw fail("invalid key to 'next'");
      c = { map, key: k, it: k === undefined ? map.entries() : entriesFrom(t, k) };
      cursors.set(t, c);
    }
    const n = c.it.next();
    if (n.done) { cursors.delete(t); return NIL; }
    c.key = n.value[0];
    return [c.key, n.value[1]];
  }

  function nextInList(t, i) {
    const v = raw && t instanceof LuaTable ? t.get(++i) : index(t, ++i);
    return v === undefined ? NIL : [i, v];
  }

  function unpack(t, i, j) {
    if (raw && !(t instanceof LuaTable)) throw A.typeError(1, 'unpack', 'table', t, arguments.length);
    i = A.optInt(i, 1, 2, 'unpack');
    j = j === undefined ? sizeOf(t) : A.int(j, 3, 'unpack');
    if (i > j) return NONE;
    if (j - i >= MAX_RESULTS) throw fail('too many results to unpack');
    if (t instanceof LuaTable && t.meta === null && i >= 0 && j < t.a.length) return t.a.slice(i, j + 1);
    const r = [];
    for (; i <= j; i++) r.push(get(t, i));
    return r;
  }

  // ---- sort: the algorithm of the reference implementation, so that elements that compare equal end up where they do there --------
  function sort(t, f) {
    A.table(t, 1, 'sort', arguments.length);
    if (f !== undefined) A.func(f, 2, 'sort');
    if (t.frozen) throw fail('attempt to modify a readonly table');
    const n = sizeOf(t), a = [];
    for (let i = 1; i <= n; i++) a.push(get(t, i));
    const before = f === undefined ? less : (x, y) => isTrue(luaCall(f, x, y)[0]);
    try {
      sortRange(a, 0, n - 1, luau ? n : Infinity, before);
    } finally {
      for (let i = 0; i < n; i++) put(t, i + 1, a[i]);
    }
    return NONE;
  }
  function sortRange(a, l, u, limit, before) {
    const swap = (i, j) => { const x = a[i]; a[i] = a[j]; a[j] = x; };
    while (l < u) {
      if (limit === 0) { heapSort(a, l, u, before, swap); return; }
      if (before(a[u], a[l])) swap(u, l);
      if (u - l === 1) return;
      const m = l + ((u - l) >> 1);
      if (before(a[m], a[l])) swap(m, l);
      else if (before(a[u], a[m])) swap(m, u);
      if (u - l === 2) return;
      const p = u - 1; // a[l] <= pivot a[p] <= a[u]
      swap(m, p);
      let i = l, j = p;
      for (;;) {
        while (before(a[++i], a[p])) if (i >= u) throw fail('invalid order function for sorting');
        while (before(a[p], a[--j])) if (j <= l) throw fail('invalid order function for sorting');
        if (j < i) break;
        swap(i, j);
      }
      swap(p, i);
      if (limit !== Infinity) limit = (limit >> 1) + (limit >> 2);
      if (i - l < u - i) { sortRange(a, l, i - 1, limit, before); l = i + 1; } else { sortRange(a, i + 1, u, limit, before); u = i - 1; }
    }
  }
  function heapSort(a, l, u, before, swap) {
    const count = u - l + 1;
    const sift = (last, root) => {
      const size = last - l + 1;
      while (root * 2 + 2 < size) {
        const left = root * 2 + 1, right = left + 1;
        let top = root;
        if (before(a[l + top], a[l + left])) top = left;
        if (before(a[l + top], a[l + right])) top = right;
        if (top === root) break;
        swap(l + root, l + top);
        root = top;
      }
      const only = root * 2 + 1;
      if (only === size - 1 && before(a[l + root], a[l + only])) swap(l + root, l + only);
    };
    for (let i = (count >> 1) - 1; i >= 0; i--) sift(u, i);
    for (let i = count - 1; i > 0; i--) { swap(l, l + i); sift(l + i - 1, 0); }
  }

  const lib = {
    concat(t, sep, i, j) {
      A.table(t, 1, 'concat', arguments.length);
      sep = A.optStr(sep, '', 2, 'concat');
      i = A.optInt(i, 1, 3, 'concat');
      j = j === undefined ? sizeOf(t) : A.int(j, 4, 'concat');
      const parts = [];
      for (; i <= j; i++) {
        const v = get(t, i);
        if (typeof v === 'string') parts.push(v);
        else if (typeof v === 'number' || R.type(v) === 'number') parts.push(tostr(v));
        else throw fail(luau || version >= 5.2 ? `invalid value (${R.type(v)}) at index ${i} in table for 'concat'` : `invalid value (${R.type(v)}) at index ${i} in table for 'concat'`);
      }
      return [parts.join(sep)];
    },
    insert(t, pos, v) {
      A.table(t, 1, 'insert', arguments.length);
      const n = sizeOf(t) + 1;
      if (arguments.length === 2) { put(t, n, pos); return NONE; }
      if (arguments.length !== 3) throw fail("wrong number of arguments to 'insert'");
      pos = A.int(pos, 2, 'insert');
      if (!raw && (pos < 1 || pos > n)) throw A.argError(2, 'insert', 'position out of bounds');
      if (pos >= 1 && pos < n && dense(t)) { t.a.splice(pos, 0, v); return NONE; }
      if (pos >= 1) for (let i = n; i > pos; i--) put(t, i, get(t, i - 1));
      put(t, pos, v);
      return NONE;
    },
    remove(t, pos) {
      A.table(t, 1, 'remove', arguments.length);
      const n = sizeOf(t);
      if (pos === undefined) {
        if (n === 0 && raw) return version < 5.2 && !luau ? NONE : NIL;
        pos = n;
      } else pos = A.int(pos, 2, 'remove');
      if (raw) { if (pos < 1 || pos > n) return luau || version >= 5.2 ? NIL : NONE; } else if (n + 1 !== pos && (pos < 1 || pos > n + 1) && !(n === 0 && pos === 0)) {
        throw A.argError(2, 'remove', 'position out of bounds');
      }
      if (dense(t) && pos >= 1 && pos <= n) return pos === n ? [t.a.pop()] : t.a.splice(pos, 1);
      const v = get(t, pos);
      for (; pos < n; pos++) put(t, pos, get(t, pos + 1));
      put(t, pos, undefined);
      return [v];
    },
    sort,
    unpack,
  };
  if (luau || version >= 5.2) {
    lib.pack = (...a) => {
      const t = LuaTable.from(a);
      t.set('n', a.length);
      return [t];
    };
  }
  if (luau || version >= 5.3) {
    lib.move = (a, f, e, t, b) => {
      A.table(a, 1, 'move');
      f = A.int(f, 2, 'move');
      e = A.int(e, 3, 'move');
      t = A.int(t, 4, 'move');
      const d = b === undefined ? a : A.table(b, 5, 'move');
      if (e >= f) {
        if (t > e || t <= f || d !== a) for (let i = 0; i <= e - f; i++) put(d, t + i, get(a, f + i));
        else for (let i = e - f; i >= 0; i--) put(d, t + i, get(a, f + i));
      }
      return [d];
    };
  }
  if (luau || version < 5.2) {
    lib.maxn = t => {
      let m = 0;
      for (const k of A.table(t, 1, 'maxn', 1).keys()) if (typeof k === 'number' && k > m) m = k;
      return [m];
    };
    lib.getn = t => [A.table(t, 1, 'getn', 1).len()];
    lib.foreachi = (t, f) => {
      A.table(t, 1, 'foreachi');
      for (let i = 1, n = t.len(); i <= n; i++) { const r = luaCall(f, i, t.get(i)); if (r[0] !== undefined) return [r[0]]; }
      return NONE;
    };
    lib.foreach = (t, f) => {
      A.table(t, 1, 'foreach');
      for (let e = next(t); e[0] !== undefined; e = next(t, e[0])) { const r = luaCall(f, e[0], e[1]); if (r[0] !== undefined) return [r[0]]; }
      return NONE;
    };
  }
  if (luau) {
    Object.assign(lib, {
      create(n, v) {
        n = A.int(n, 1, 'create', arguments.length);
        if (n < 0 || n > 2 ** 26) throw A.argError(1, 'create', 'size out of range');
        const t = new LuaTable();
        if (v !== undefined) { for (let i = 0; i < n; i++) t.a.push(v); t.n = n; }
        return [t];
      },
      find(t, v, init) {
        A.table(t, 1, 'find', arguments.length);
        let i = A.optInt(init, 1, 3, 'find');
        if (i < 1) throw A.argError(3, 'find', 'index out of range');
        for (; ; i++) { const x = t.get(i); if (x === undefined) return NIL; if (R.equal(x, v)) return [i]; }
      },
      clear(t) {
        A.table(t, 1, 'clear', arguments.length);
        if (t.frozen) throw fail('attempt to modify a readonly table');
        t.a = [undefined];
        t.n = 0;
        t.map = null;
        return NONE;
      },
      clone(t) {
        A.table(t, 1, 'clone', arguments.length);
        if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw A.argError(1, 'clone', 'table has a protected metatable');
        const c = new LuaTable();
        c.a = t.a.slice();
        c.n = t.n;
        c.map = t.map && new Map(t.map);
        c.meta = t.meta;
        return [c];
      },
      freeze(t) {
        A.table(t, 1, 'freeze', arguments.length);
        if (t.frozen) throw A.argError(1, 'freeze', 'table is already frozen');
        if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw A.argError(1, 'freeze', 'table has a protected metatable');
        t.freeze();
        return [t];
      },
      isfrozen(t) { return [A.table(t, 1, 'isfrozen', arguments.length).frozen]; },
    });
  }
  R.next = next;
  R.nextInList = nextInList;
  return { table: lib, unpack, next, nextInList };
};

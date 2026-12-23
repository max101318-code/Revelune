'use strict';
// Table library of Luau.
const E = require('../exec');
const A = require('./args');
const { next } = require('./base');
const { LuaTable, call, libError, vmError, lt, numstr, tname } = E;
const { NONE } = A;

const writable = t => {
  if (t.frozen === true) throw vmError('attempt to modify a readonly table');
  return t;
};

/** table.sort: Luau's quick sort, so that ties end up in the same order as in the game. `at(i)` counts from 0. */
class Sorter {
  constructor(t, less) {
    this.t = t;
    this.less = less;
  }

  before(i, j) {
    const a = this.t.get(i + 1);
    const b = this.t.get(j + 1);
    if (this.less === undefined) return lt(a, b);
    const r = call(this.less, a, b)[0];
    return r !== undefined && r !== false;
  }

  swap(i, j) {
    const x = this.t.get(i + 1);
    this.t.set(i + 1, this.t.get(j + 1));
    this.t.set(j + 1, x);
  }

  siftDown(l, u, root) {
    const count = u - l + 1;
    while (root * 2 + 2 < count) {
      const left = root * 2 + 1;
      const right = root * 2 + 2;
      let next = root;
      if (this.before(l + next, l + left)) next = left;
      if (this.before(l + next, l + right)) next = right;
      if (next === root) return;
      this.swap(l + root, l + next);
      root = next;
    }
    const last = root * 2 + 1;
    if (last === count - 1 && this.before(l + root, l + last)) this.swap(l + root, l + last);
  }

  heapSort(l, u) {
    const count = u - l + 1;
    for (let i = Math.floor(count / 2) - 1; i >= 0; i--) this.siftDown(l, u, i);
    for (let i = count - 1; i > 0; i--) {
      this.swap(l, l + i);
      this.siftDown(l, l + i - 1, 0);
    }
  }

  sort(l, u, limit) {
    while (l < u) {
      if (limit === 0) {
        this.heapSort(l, u);
        return;
      }
      if (this.before(u, l)) this.swap(u, l);
      if (u - l === 1) return;
      const m = l + ((u - l) >> 1);
      if (this.before(m, l)) this.swap(m, l);
      else if (this.before(u, m)) this.swap(m, u);
      if (u - l === 2) return;
      const p = u - 1; // the pivot stays here
      this.swap(m, p);
      let i = l;
      let j = u - 1;
      for (;;) {
        while (this.before(++i, p)) if (i >= u) throw libError('invalid order function for sorting');
        while (this.before(p, --j)) if (j <= l) throw libError('invalid order function for sorting');
        if (j < i) break;
        this.swap(i, j);
      }
      this.swap(p, i);
      limit = (limit >> 1) + (limit >> 2);
      if (i - l < u - i) {
        this.sort(l, i - 1, limit);
        l = i + 1;
      } else {
        this.sort(i + 1, u, limit);
        u = i - 1;
      }
    }
  }
}

function concat(...a) {
  const t = A.table(a, 1);
  const sep = A.optString(a, 2, '');
  const from = A.optInteger(a, 3, 1);
  const to = A.optInteger(a, 4, t.len());
  const parts = [];
  for (let i = from; i <= to; i++) {
    const v = t.get(i);
    if (typeof v === 'string') parts.push(v);
    else if (typeof v === 'number') parts.push(numstr(v));
    else throw libError(`invalid value (${tname(v)}) at index ${i} in table for 'concat'`);
  }
  return [parts.join(sep)];
}

function unpack(...a) {
  const t = A.table(a, 1);
  const from = A.optInteger(a, 2, 1);
  const to = A.optInteger(a, 3, t.len());
  if (from > to) return NONE;
  if (to - from >= 1e6) throw libError('too many results to unpack');
  if (from === 1 && to < t.a.length) return t.a.slice(1, to + 1);
  const r = [];
  for (let i = from; i <= to; i++) r.push(t.get(i));
  return r;
}

function move(...a) {
  const src = A.table(a, 1);
  const f = A.integer(a, 2);
  const e = A.integer(a, 3);
  const t = A.integer(a, 4);
  const dst = a[4] === undefined ? src : A.table(a, 5);
  if (e < f) return [dst];
  if (!(f > 0 || e < 2147483647 + f)) throw A.argValueError(3, 'too many elements to move');
  if (!(t <= 2147483647 - (e - f + 1) + 1)) throw A.argValueError(4, 'destination wrap around');
  writable(dst);
  if (t > e || t <= f || dst !== src) for (let i = 0; i <= e - f; i++) dst.set(t + i, src.get(f + i));
  else for (let i = e - f; i >= 0; i--) dst.set(t + i, src.get(f + i));
  return [dst];
}

const functions = {
  concat, unpack, move,
  foreach(...a) {
    const t = A.table(a, 1);
    A.func(a, 2);
    for (let [k, v] = next(t); k !== undefined; [k, v] = next(t, k)) {
      const r = call(a[1], k, v)[0];
      if (r !== undefined) return [r];
    }
    return NONE;
  },
  foreachi(...a) {
    const t = A.table(a, 1);
    A.func(a, 2);
    for (let i = 1, n = t.len(); i <= n; i++) {
      const r = call(a[1], i, t.get(i))[0];
      if (r !== undefined) return [r];
    }
    return NONE;
  },
  getn: (...a) => [A.table(a, 1).len()],
  maxn(...a) {
    let max = 0;
    for (const k of A.table(a, 1).keys()) if (typeof k === 'number' && k > max) max = k;
    return [max];
  },
  insert(...a) {
    const t = writable(A.table(a, 1));
    const n = t.len();
    if (a.length === 2) {
      t.set(n + 1, a[1]);
    } else if (a.length === 3) {
      const pos = A.integer(a, 2);
      if (pos >= 1 && pos <= n) for (let i = n; i >= pos; i--) t.set(i + 1, t.get(i));
      t.set(pos, a[2]);
    } else {
      throw libError("wrong number of arguments to 'insert'");
    }
    return NONE;
  },
  remove(...a) {
    const t = writable(A.table(a, 1));
    const n = t.len();
    const pos = A.optInteger(a, 2, n);
    if (pos < 1 || pos > n) return NONE;
    const v = t.get(pos);
    for (let i = pos; i < n; i++) t.set(i, t.get(i + 1));
    t.set(n, undefined);
    return [v];
  },
  sort(...a) {
    const t = writable(A.table(a, 1));
    if (a[1] !== undefined) A.func(a, 2);
    const n = t.len();
    if (n > 0) new Sorter(t, a[1]).sort(0, n - 1, n);
    return NONE;
  },
  pack(...a) {
    const t = LuaTable.from(a);
    t.set('n', a.length);
    return [t];
  },
  create(...a) {
    const n = A.integer(a, 1);
    if (n < 0) throw A.argValueError(1, 'size out of range');
    if (n > 1 << 26) throw libError('table overflow');
    const t = new LuaTable();
    if (a[1] !== undefined) {
      t.a = new Array(n + 1).fill(a[1]);
      t.a[0] = undefined;
      t.n = n;
    }
    return [t];
  },
  find(...a) {
    const t = A.table(a, 1);
    A.any(a, 2);
    const init = A.optInteger(a, 3, 1);
    if (init < 1) throw A.argValueError(3, 'index out of range');
    for (let i = init; ; i++) {
      const v = t.get(i);
      if (v === undefined) return [undefined];
      if (E.eq(v, a[1])) return [i];
    }
  },
  clear(...a) {
    const t = writable(A.table(a, 1));
    t.a = [undefined];
    t.n = 0;
    t.map = null;
    return NONE;
  },
  freeze(...a) {
    const t = A.table(a, 1);
    if (t.frozen === true) throw A.argValueError(1, 'table is already frozen');
    if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw A.argValueError(1, 'table has a protected metatable');
    t.frozen = true;
    return [t];
  },
  isfrozen: (...a) => [A.table(a, 1).frozen === true],
  clone(...a) {
    const t = A.table(a, 1);
    if (t.meta !== null && t.meta.get('__metatable') !== undefined) throw A.argValueError(1, 'table has a protected metatable');
    const c = new LuaTable();
    c.a = t.a.slice();
    c.n = t.n;
    c.map = t.map === null ? null : new Map(t.map);
    c.meta = t.meta;
    return [c];
  },
};

function install(G) {
  const lib = A.library(functions);
  G.set('table', lib);
  G.set('unpack', lib.get('unpack'));
}

module.exports = { install };

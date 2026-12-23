'use strict';
/*
 * Puts expressions back together: a value that is computed into a variable and read once goes to where it is read.
 *
 * That moves the computation behind everything between the two places, so it is only done if nobody can notice: code that may call
 * something or raise an error (ACTS) never passes other such code or anything that reads shared state (READS), and nothing passes an
 * assignment to a variable it reads. Only what the host answers (ASKS: tick(), Vector3.new(x, y, z)) does not care about reads. On the way method calls and table constructors are recognised.
 */
const {
  PURE, READS, ASKS, ACTS, eachPlace, eachTop, eachDef, visit, visitExpr, eachVarOf, ownEffect, effect, stmtEffect, isConst, isMulti, sameExpr,
} = require('./code');
const { isOrdering, SWAPPED } = require('./conditions');
const { NAME } = require('./names-syntax');

const MAX_DEPTH = 100; // nesting of an expression; Lua parsers give up at about 200
const MAX_DISTANCE = 400; // statements between computation and use that are looked at

const conflict = (a, b) => (a === ACTS && b >= READS) || (b === ACTS && a >= READS) || (a === ASKS && b === ASKS);

// `({ f() })[2]` picks a result, `if ({ [a] = true })[b]` is a part of a condition; other tables that are only indexed once rather have a name
const isIndexedAtOnce = (e, s) => (e.it.length === 1 && !e.it[0].k && !e.it[0].one && isMulti(e.it[0].v)) || (s.t === 'if' && e.it.length <= 3);

class Rebuilder {
  constructor(f) {
    this.f = f;
    this.definition = new Map(); // variable -> its only assignment, while that is in the list being built
    this.lastSet = new Map(); // variable -> last assignment in the list, as long as nothing has read it
    this.fresh = new Map(); // variable -> `x = {...}` in the list, as long as the table was only stored into: nobody else knows it
  }

  /** Rebuilds a whole block. */
  block(b) {
    const { stmts } = b;
    b.stmts = [];
    this.append(b, stmts);
  }

  /** Adds statements and the terminator of a following block to b, whose own statements are finished. */
  append(b, stmts, term = b.term) {
    const out = b.stmts;
    this.definition.clear();
    this.lastSet.clear();
    this.fresh.clear();
    for (const s of out.slice(-MAX_DISTANCE)) this.note(s);
    for (let i = 0, n = 0; i < stmts.length; i++) {
      n = n > 1 ? n - 1 : countListStores(stmts, i);
      if (n > 1 && this.fillTable(out, stmts[i].o.x, listOf(stmts, i, n), n)) {
        i += n - 1;
        n = 0;
      } else this.add(out, stmts[i]);
    }
    b.term = term;
    this.combine(out, term);
  }

  add(out, s) {
    this.combine(out, s);
    if (s.t === 'set' && s.e.t === 'v' && s.e.x === s.x && !s.x.captures) {
      s.x.uses--;
      s.x.defs = s.x.defs.filter(d => d !== s);
      return;
    }
    if ((s.t === 'setidx' || s.t === 'setlist') && (this.extendTable(out, s) || this.endList(out, s))) return;
    if (s.t === 'set' && s.e.t === 'v' && this.retargetResult(out, s)) return;
    out.push(s);
    this.note(s);
  }

  // remembers what a statement of the list assigns and reads
  note(s) {
    const target = s.t === 'setidx' || s.t === 'setlist' ? s.o : null;
    visit(s, e => eachVarOf(e, x => {
      this.lastSet.delete(x);
      if (e !== target) this.fresh.delete(x);
    }));
    eachDef(s, x => {
      if (x.defs.length === 1) this.definition.set(x, s);
      if (s.t === 'set') this.lastSet.set(x, s); else this.lastSet.delete(x);
      if (s.t === 'set' && s.e.t === 'table' && (!x.captures || s.fresh)) this.fresh.set(x, s); else this.fresh.delete(x);
    });
  }

  // forgets a variable whose assignment is gone
  drop(x) {
    this.definition.delete(x);
    this.lastSet.delete(x);
    this.fresh.delete(x);
  }

  // ---- moving values to their use ----

  /** The assignment whose value may move to a read of x in statement s. */
  source(x, s) {
    if (x.captures || x.param) return null;
    let from = null;
    if (x.uses === 1 && x.defs.length === 1) from = this.definition.get(x);
    // `x = a; x = f(x)`: the first value is only seen by the second assignment
    else if (s.t === 'set' && s.x === x && this.lastSet.has(x) && countReads(s, x) === 1) from = this.lastSet.get(x);
    return from && !from.named ? from : null; // a value the source had a name for keeps its variable
  }

  combine(out, s) {
    if (s.t === 'forprep' || s.t === 'geninit') this.adoptIterator(out, s);
    const places = [];
    let level = PURE;
    eachTop(s, (h, k) => { level = this.collect(out, h, k, s, level, false, this.isOpenEnd(s, h, k), places); });
    this.inlineAll(out, s, places);
  }

  // Is h[k] the end of a list, where a call gives all its values?
  isOpenEnd(s, h, k) {
    if (!Array.isArray(h)) return false;
    if (s.t === 'setlist') return false; // the items get marked instead
    if (s.t === 'forprep' || s.t === 'geninit') return k === h.length - 1 && k < 2; // more than three values are cut off
    return k === h.length - 1;
  }

  /**
   * Lists the reads below h[k] that a value could move to, in evaluation order.
   * @param level what the statement has done before it evaluates h[k]
   * @returns what it has done afterwards
   */
  collect(out, h, k, s, level, isConditional, isOpenEnd, places) {
    const e = h[k];
    if (e.t === 'call') this.toMethod(e);
    if (isOrdering(e)) this.orderOperands(e, s, out);
    if ((e.t === 'v' || e.t === 'many') && this.source(e.x, s)) places.push({ h, k, x: e.x, level, isConditional, isOpenEnd });
    const isShortCircuit = e.t === 'ifexp' || (e.t === 'bin' && (e.op === 'and' || e.op === 'or'));
    let first = true;
    eachPlace(e, (hh, kk) => {
      const atEnd = Array.isArray(hh) && kk === hh.length - 1;
      level = this.collect(out, hh, kk, s, level, isConditional || (isShortCircuit && !first), atEnd, places);
      first = false;
    });
    return Math.max(level, ownEffect(e, this.f.ups));
  }

  // `a > b` is compiled as b < a, and a is still computed first
  orderOperands(e, s, out) {
    const { l, r } = e, left = l.t === 'v' && this.source(l.x, s), right = r.t === 'v' && this.source(r.x, s);
    if (!left || !right) return;
    const at = out.lastIndexOf(right);
    if (at >= 0 && at < out.lastIndexOf(left)) Object.assign(e, { op: SWAPPED[e.op], l: r, r: l });
  }

  // last read first: values were computed in the order in which they are read
  inlineAll(out, s, places) {
    for (let i = places.length - 1; i >= 0; i--) {
      const p = places[i];
      if (!this.inline(out, s, p)) continue;
      const { h, k } = p, inner = [];
      let e = h[k];
      if (h.t === 'call' && k === 'f' && this.toMethod(h)) {
        // the object is evaluated where the function was
        this.collect(out, h, 'o', s, p.level, p.isConditional, false, inner);
        e = null;
      }
      if (e) this.collect(out, h, k, s, p.level, p.isConditional, p.isOpenEnd, inner);
      this.inlineAll(out, s, inner);
    }
  }

  inline(out, s, { h, k, x, level, isConditional, isOpenEnd }) {
    const from = this.source(x, s);
    if (!from) return false;
    const { e } = from, isList = h[k].t === 'many';
    if (isList ? from.t !== 'mset' || from.open !== x || from.xs.some(Boolean) : from.t !== 'set') return false;
    if (!isList && isOpenEnd && isMulti(e)) return false;
    if (e.t === 'table' && k === 'o' && (h === s || !isIndexedAtOnce(e, s))) return false; // `({})[1] = x`: extendTable() builds the constructor instead
    if ((from.depth || 0) > MAX_DEPTH) return false;
    const does = effect(e, this.f.ups);
    if (isConditional && does >= ASKS) return false;
    if (conflict(does, level) || this.readsLate(h, k, e, s)) return false;
    const at = this.canPass(out, from, does);
    if (at < 0) return false;
    h[k] = e;
    if (k === 'v' && h.t === undefined && !h.k && !isList) h.one = isMulti(e); // item of a table constructor
    out.splice(at, 1);
    x.uses--;
    x.defs = x.defs.filter(d => d !== from);
    this.drop(x);
    s.depth = Math.max(s.depth || 0, (from.depth || 0) + 1);
    return true;
  }

  // Position of statement `from` in the list if its value can be computed behind the last statement, else -1.
  canPass(out, from, does) {
    const reads = new Set();
    visit(from, e => { if (e.t === 'v' || e.t === 'many' || e.t === 'count') reads.add(e.x); });
    for (let i = out.length - 1; i >= 0 && i >= out.length - MAX_DISTANCE; i--) {
      const s = out[i];
      if (s === from) return i;
      if (conflict(does, stmtEffect(s, this.f.ups))) return -1;
      let writes = false;
      eachDef(s, x => { if (reads.has(x)) writes = true; });
      if (writes) return -1;
    }
    return -1;
  }

  // Lua compilers read a local operand when the operation runs, so `x + f()` sees what f did to x.
  readsLate(h, k, e, s) {
    if (e.t !== 'v' || !(e.x.shared || e.x.watched)) return false;
    let later = null;
    if (h.t === 'bin' && k === 'l' && h.op !== 'and' && h.op !== 'or') later = [h.r];
    else if (h.t === 'index' && k === 'o') later = [h.k];
    else if (h === s && s.t === 'setidx' && k !== 'v') later = k === 'o' ? [s.k, s.v] : [s.v];
    return later !== null && later.some(x => effect(x, this.f.ups) === ACTS);
  }

  // o.name(o, ...) -> o:name(...)
  toMethod(e) {
    const { f, a } = e;
    if (f.t !== 'index' || f.k.t !== 'str' || !NAME.test(f.k.v) || !a.length || !sameExpr(f.o, a[0])) return false;
    if (!['v', 'up', 'global', 'str'].includes(f.o.t) && !f.o.isValue) return false; // a value of the host is the same one both times
    if (f.o.t === 'v') f.o.x.uses--;
    e.t = 'method';
    e.o = f.o;
    e.name = f.k.v;
    e.a = a.slice(1);
    delete e.f;
    return true;
  }

  // `f, s, c = pairs(t)` in front of a loop over f, s, c
  adoptIterator(out, s) {
    if (s.t === 'forprep' && s.loop.kind !== 'in') return;
    const last = out[out.length - 1];
    if (!last || last.t !== 'mset' || last.open || last.xs.length !== s.a.length || !isMulti(last.e)) return;
    if (!s.a.every((e, i) => e.t === 'v' && e.x === last.xs[i] && e.x.uses === 1)) return;
    out.pop();
    for (const x of last.xs) { x.uses = 0; x.defs = []; this.definition.delete(x); }
    s.a = [last.e];
  }

  // `a = first result` right behind the call: the call assigns a itself
  retargetResult(out, s) {
    const last = out[out.length - 1], from = s.e.x;
    if (!last || last.t !== 'mset' || from.uses !== 1 || from.captures) return false;
    const i = last.xs.indexOf(from);
    if (i < 0 || last.xs.includes(s.x)) return false;
    last.xs[i] = s.x;
    for (const mark of ['named', 'unused']) {
      if (!s[mark]) continue;
      if (!last[mark]) last[mark] = [];
      last[mark][i] = true;
    }
    if (s.x.captures) {
      if (!last.fresh) last.fresh = last.xs.map(() => false);
      last.fresh[i] = s.fresh === true;
    }
    from.uses = 0;
    s.x.defs = s.x.defs.map(d => (d === s ? last : d));
    this.note(last);
    return true;
  }

  // ---- table constructors ----

  // moves a store right behind the constructor into it
  extendTable(out, s) {
    const last = out[out.length - 1];
    if (!last || last.t !== 'set' || last.e.t !== 'table' || s.o.t !== 'v' || s.o.x !== last.x) return false;
    const { x, e: table } = last, { it } = table;
    if (hasOpenEnd(it) || (x.captures && !last.fresh)) return false;
    let mentions = -1; // s.o itself
    visit(s, e => eachVarOf(e, y => { if (y === x) mentions++; }));
    if (mentions) return false;
    if (s.t === 'setidx' ? !this.addField(x, it, s) : !this.addItems(it, s)) return false;
    x.uses--;
    x.stores--;
    last.depth = Math.max(last.depth || 0, (s.depth || 0) + 1);
    this.lastSet.set(x, last);
    return true;
  }

  addField(x, it, { k, v }) {
    const listed = countListed(it);
    if (v.t === 'closure' && this.isNamed(x)) return false;
    if (k.t === 'num') {
      if (k.v === listed + 1 && v.t !== 'nil' && !isMulti(v)) { it.push({ k: null, v }); return true; }
      if (k.v <= listed && k.v >= 1) return false;
    } else if (!isConst(k) && listed) return false; // may be one of the listed positions
    if (k.t === 'nil' || hasKey(it, k)) return false;
    it.push({ k, v });
    return true;
  }

  addItems(it, { start, vals, tail }) {
    if (start !== countListed(it) + 1) return false;
    for (const v of vals) it.push({ k: null, v, one: isMulti(v) });
    if (tail) it.push({ k: null, v: tail });
    return true;
  }

  // a store at the end of a list whose items were not all computed right in front of it
  endList(out, s) {
    if (s.o.t !== 'v') return false;
    if (s.t === 'setlist') return this.fillTable(out, s.o.x, s, 1);
    return countListStores([s], 0) === 1 && this.fillTable(out, s.o.x, listOf([s], 0, 1), 1);
  }

  /**
   * `{ f(), k = 1, g() }` is compiled as: r = f(), t.k = 1, s = g(), then the whole list r, s is stored. This puts everything that was
   * computed since `t = {...}` back into the constructor, in the same order. Only the stores into t happen at another time, and nobody
   * else knows t yet.
   * @param {number} stores how many statements the list was stored with
   */
  fillTable(out, x, { start, vals, tail }, stores) {
    const from = this.fresh.get(x), at = from ? out.lastIndexOf(from) : -1;
    if (at < 0 || hasOpenEnd(from.e.it) || start !== countListed(from.e.it) + 1) return false;
    const values = tail ? [...vals, tail] : vals, makers = new Map(); // statement that computes a value -> position of the value
    values.forEach((e, i) => { const s = this.makerOf(e); if (s) makers.set(s, i); });

    const items = [], done = [];
    let next = 0, { depth = 0 } = from;
    const addValue = (e, i) => items.push(tail && i === vals.length ? { k: null, v: e } : { k: null, v: e, one: isMulti(e) });
    for (let i = at + 1; i < out.length; i++) {
      const s = out[i], n = makers.get(s);
      depth = Math.max(depth, s.depth || 0);
      if (s.t === 'setidx' && s.o.t === 'v' && s.o.x === x) {
        if (!isFieldKey(s.k, start + vals.length, start === 1 && !next) || (s.v.t === 'closure' && !makers.size && this.isNamed(x))) return false;
        if (hasKey(from.e.it, s.k) || hasKey(items, s.k)) return false;
        items.push({ k: s.k, v: s.v });
        continue;
      }
      if (n === undefined || n < next) return false;
      // values without a computation of their own: constants and variables
      for (; next < n; next++) {
        if (effect(values[next], this.f.ups) !== PURE) return false;
        addValue(values[next], next);
      }
      addValue(s.e, next++);
      done.push(s.t === 'mset' ? s.open : s.x);
    }
    if (depth > MAX_DEPTH) return false;
    for (; next < values.length; next++) addValue(values[next], next);

    const fields = items.filter(i => i.k).length;
    x.uses -= fields + stores;
    x.stores -= fields + stores;
    for (const y of done) { y.uses = 0; y.defs = []; this.drop(y); }
    from.e.it.push(...items);
    from.depth = depth + 1;
    out.length = at;
    this.add(out, from); // values from before the constructor can follow
    return true;
  }

  // The statement of the list that computes a value which is only stored into the table.
  makerOf(e) {
    if (e.t !== 'v' && e.t !== 'many') return null;
    const s = this.source(e.x, { t: 'setlist' });
    if (!s) return null;
    return (e.t === 'v' ? s.t === 'set' : s.t === 'mset' && s.open === e.x && !s.xs.some(Boolean)) ? s : null;
  }

  // Functions stay outside of the constructor of a table the source had a name for: `function Module.start() ... end`.
  isNamed(x) {
    return x.uses - x.stores > 1 || x.isReturned;
  }
}

const countListed = it => it.reduce((n, i) => n + (i.k ? 0 : 1), 0);

// Nobody writes a key twice: the second store was `t.k = v` behind the constructor.
const hasKey = (it, k) => isConst(k) && it.some(i => i.k && i.k.t === k.t && i.k.v === k.v);

/**
 * Number of statements from i on that may store the list part of a constructor: t[n] = v, t[n + 1] = v, ... or several values at once.
 * When the last item gives any number of values, the setlist with it is the last one.
 */
function countListStores(stmts, i) {
  const { o } = stmts[i];
  let n = 0;
  for (let next = listStart(stmts[i]); next && i + n < stmts.length; n++) {
    const s = stmts[i + n];
    if (listStart(s) !== next || s.o.x !== o.x) break;
    if (s.t === 'setlist') {
      if (s.tail) return n + 1;
      next += s.vals.length;
    } else {
      if (s.v.t === 'nil' || mentions(s.v, o.x)) break; // `{ nil, 1 }` has another length than a table with t[2] = 1
      next++;
    }
  }
  return n;
}

/** The position in the list part of a table variable where a statement begins to store; 0 if it does something else. */
function listStart(s) {
  if ((s.t !== 'setidx' && s.t !== 'setlist') || s.o.t !== 'v') return 0;
  if (s.t === 'setlist') return s.start;
  return s.k.t === 'num' && Number.isInteger(s.k.v) && s.k.v >= 1 ? s.k.v : 0;
}

/** The same n statements as one setlist. */
function listOf(stmts, i, n) {
  const list = { start: listStart(stmts[i]), vals: [], tail: null };
  for (const s of stmts.slice(i, i + n)) {
    if (s.t === 'setidx') list.vals.push(s.v);
    else { list.vals.push(...s.vals); list.tail = s.tail; }
  }
  return list;
}

function mentions(e, x) {
  let found = false;
  visitExpr(e, y => eachVarOf(y, z => { if (z === x) found = true; }));
  return found;
}

/**
 * May `[k] = v` stand among the items of a list that ends in front of position `end`? Where the key could be one of the positions, the
 * order of the stores matters, and it depends on the compiler unless the field comes first.
 */
function isFieldKey(k, end, isFirst) {
  if (k.t === 'num') return k.v < 1 || k.v >= end || (k.v === k.v && !Number.isInteger(k.v));
  return k.t !== 'nil' && (isConst(k) || isFirst);
}

// The last item of a constructor can give any number of values: nothing may follow it, or it would be cut to one.
function hasOpenEnd(it) {
  const last = it[it.length - 1];
  return Boolean(last) && !last.k && !last.one && (last.v.t === 'many' || isMulti(last.v));
}

function countReads(s, x) {
  let n = 0;
  visit(s, e => eachVarOf(e, y => { if (y === x) n++; }));
  return n;
}

/** Facts for isNamed(): how often a variable is the target of a store, and whether it is returned. */
function countStores(f) {
  for (const x of f.vars) { x.stores = 0; x.isReturned = false; }
  for (const b of f.blocks) {
    for (const s of b.stmts) if ((s.t === 'setidx' || s.t === 'setlist') && s.o.t === 'v') s.o.x.stores++;
    if (b.term.t === 'return') for (const e of b.term.e) if (e.t === 'v') e.x.isReturned = true;
  }
}

const isSizedTable = e => e.t === 'call' && e.f.t === 'global' && e.f.v === 'table.create' && e.a.length === 1 && e.a[0].t === 'num';

/**
 * Where the host has table.create, a VM may use it to make the table of a constructor whose size it knows. Only constructors store whole
 * lists, so a table that gets one was not made by a call in the source.
 */
function findConstructors(f) {
  for (const b of f.blocks) {
    for (const s of b.stmts) {
      if (s.t !== 'setlist' || s.o.t !== 'v' || s.o.x.defs.length !== 1) continue;
      const [made] = s.o.x.defs;
      if (made.t === 'set' && isSizedTable(made.e)) made.e = { t: 'table', it: [] };
    }
  }
}

/** Needs recount(). Returns the rebuilder, which keeps the use counts up to date. */
function rebuild(f) {
  findConstructors(f);
  countStores(f);
  const r = new Rebuilder(f);
  for (const b of f.blocks) r.block(b);
  return r;
}

module.exports = { rebuild };

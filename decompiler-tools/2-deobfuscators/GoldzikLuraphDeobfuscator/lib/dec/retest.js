'use strict';
/*
 * Tests whose answer is known from the test in front of them. The compiler evaluates `(a and b) or (c and d) or e` from the inside out: it
 * tests the result of `a and b`, copies it into the register of the outer `or` and tests that one again:
 *
 *   if x then y = x; goto T     T: if y then goto U     U: if y then ...
 *
 * joinTested makes one variable of x and y, skipRepeatedTests lets the jump go where the answer leads. Then every `and` / `or` has the
 * form that logic.js knows. Variables of the source stay what they are: x is only tested and copied, and a test is skipped only if all
 * ways to it give the variable its value or its answer and one of its own ways gives it another value, or nobody needs it behind the test.
 * Two `if` statements that ask for the same thing stay two. When x and y are needed at the same time, y = x stays an operand: `x and y or z` in the register of y.
 */
const { order, dominators, findLoops } = require('./graph');
const { successors, retarget, visit, eachDef, eachVarOf } = require('./code');

const LIMIT = 24; // blocks looked at behind one test
const MAX_ROUNDS = 8;

const testOf = b => (b.term.t === 'if' && b.term.a !== b.term.b && b.term.c.t === 'v' ? b.term.c.x : null);

/** Truth of x in front of statement `at` of block b, true, false or undefined. */
function truthAt(b, at, x, search = { left: LIMIT, copies: false }) {
  if (--search.left < 0) return undefined;
  for (let k = at - 1; k >= 0; k--) {
    const s = b.stmts[k];
    if (s.t !== 'set' || s.e.t !== 'v' || (s.x === x && !search.copies)) return undefined;
    if (s.x === x) x = s.e.x;
  }
  let known;
  for (const p of b.preds) {
    const t = truthOnEdge(p, b, x, search);
    if (t === undefined || (known !== undefined && t !== known)) return undefined;
    known = t;
  }
  return known;
}
const truthOnEdge = (from, to, x, search) => (testOf(from) === x ? to === from.term.a : truthAt(from, from.stmts.length, x, search));

/** What block b does first with x: 'reads', 'writes' or null. */
function firstUse(b, x) {
  for (const s of b.stmts) {
    let reads = false, writes = false;
    visit(s, e => eachVarOf(e, y => { if (y === x) reads = true; }));
    eachDef(s, y => { if (y === x) writes = true; });
    if (reads || writes) return reads ? 'reads' : 'writes';
  }
  return null;
}

// Is the test of x in block s part of the expression that gives x its value? In `x and x.name` it is not: x has its value already where an
// arm that only this test leads to computes with it. What stands behind the whole expression can be reached from all of its tests.
function isInner(s, x) {
  const arms = [s.term.a, s.term.b];
  if (!arms.some(b => firstUse(b, x) === 'writes') || arms.some(b => b.preds.length === 1 && firstUse(b, x) === 'reads')) return false;
  return s.preds.every(p => p.stmts.some(d => d.t === 'set' && d.x === x) || truthOnEdge(p, s, x) !== undefined);
}
// `if a and (b and c or d)`: everybody who gets to the test has just made the value and tested it, and nobody needs it any more. A variable of
// the source keeps one value for several tests: `(a and not b) or (not a and b)` cannot be said without asking twice.
const isSpent = (s, x, needed) => s.preds.length > 1 && ![s.term.a, s.term.b].some(b => needed(x).has(b))
  && s.preds.every(p => testOf(p) === x && p.stmts.some(d => d.t === 'set' && d.x === x));

/** Needs predecessors. Returns whether something changed. */
function skipRepeatedTests(f) {
  let any = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    dominators(f);
    findLoops(f);
    let changed = false;
    const tests = f.blocks.filter(b => !b.stmts.length && testOf(b)), places = placesOf(f, new Set(tests.map(testOf))), live = new Map();
    const needed = x => { if (!live.has(x)) live.set(x, neededIn(places.get(x))); return live.get(x); };
    const inner = new Map(tests.map(b => [b, isInner(b, testOf(b)) || isSpent(b, testOf(b), needed)]));
    for (const b of f.blocks) {
      const own = testOf(b), known = own && !own.shared ? truthAt(b, b.stmts.length, own) : undefined;
      if (known !== undefined) { b.term = { t: 'goto', to: known ? b.term.a : b.term.b }; changed = true; }
      for (const s of new Set(successors(b.term))) {
        const x = s.stmts.length ? null : testOf(s);
        // the jump that starts a loop, or its next round, belongs to the loop; a jump out of one must not lead further away
        if (!x || x.shared || s === b || s.loop !== b.loop || (s.loop && s.loop.header === s) || !inner.get(s)) continue;
        const answer = truthOnEdge(b, s, x);
        if (answer === undefined) continue;
        const to = answer ? s.term.a : s.term.b;
        retarget(b.term, s, to);
        if (!to.preds.includes(b)) to.preds.push(b); // the next questions of this round need all predecessors, too many do no harm
        changed = true;
      }
    }
    if (!changed) break;
    any = true;
    order(f);
  }
  return any;
}

// ---- one variable instead of two ----

/** Where the variables are read and assigned: variable -> block -> [{ i: number of the statement, isDef, s }] in order. */
function placesOf(f, wanted) {
  const all = new Map();
  const add = (x, b, i, isDef, s) => {
    if (!wanted.has(x)) return;
    if (!all.has(x)) all.set(x, new Map());
    const m = all.get(x);
    if (!m.has(b)) m.set(b, []);
    m.get(b).push({ i, isDef, s });
  };
  for (const b of f.blocks) {
    b.stmts.forEach((s, i) => {
      visit(s, e => eachVarOf(e, x => add(x, b, i, false, s)));
      eachDef(s, x => add(x, b, i, true, s));
    });
    visit(b.term, e => eachVarOf(e, x => add(x, b, b.stmts.length, false, b.term)));
  }
  return all;
}

/** Blocks at whose start the variable is still needed. */
function neededIn(places) {
  const live = new Set(), todo = [];
  const add = b => { if (!live.has(b)) { live.add(b); todo.push(b); } };
  for (const [b, list] of places) if (!list[0].isDef) add(b);
  while (todo.length) for (const p of todo.pop().preds) if (!places.has(p) || !places.get(p).some(o => o.isDef)) add(p);
  return live;
}

class Joiner {
  constructor(f, wanted) { this.places = placesOf(f, wanted); this.live = new Map(); this.up = new Map(); }
  find(x) { while (this.up.has(x)) x = this.up.get(x); return x; }

  isNeededBehind(x, b, i) {
    const here = (this.places.get(x).get(b) || []).find(o => o.i > i);
    if (here) return !here.isDef;
    if (!this.live.has(x)) this.live.set(x, neededIn(this.places.get(x)));
    return successors(b.term).some(s => this.live.get(x).has(s));
  }
  // is x assigned while the value of y is still needed?
  disturbs(x, y) {
    for (const [b, list] of this.places.get(x)) {
      for (const { i, isDef, s } of list) {
        if (isDef && !(s.t === 'set' && s.e.t === 'v' && this.find(s.e.x) === y) && this.isNeededBehind(y, b, i)) return true;
      }
    }
    return false;
  }
  join(x, y) {
    x = this.find(x); y = this.find(y);
    if (x === y || !this.places.has(x) || !this.places.has(y) || this.disturbs(x, y) || this.disturbs(y, x)) return;
    this.up.set(x, y);
    const to = this.places.get(y);
    for (const [b, list] of this.places.get(x)) {
      to.set(b, [...(to.get(b) || []), ...list].sort((a, c) => a.i - c.i || a.isDef - c.isDef));
    }
    this.live.delete(y);
  }
}

const isPlain = x => !x.captures && !x.shared && !x.watched && !x.param && !x.unset
  && x.defs.every(s => s.t === 'set' || (s.t === 'mset' && s.open !== x));

/** Needs predecessors and what lifetimes() finds out. Returns whether something changed. */
function joinTested(f) {
  const pairs = [], tested = new Map(); // variable -> how often it is tested or copied
  const count = x => tested.set(x, (tested.get(x) || 0) + 1);
  for (const b of f.blocks) {
    for (const s of b.stmts) if (s.t === 'set' && s.e.t === 'v') count(s.e.x);
    if (testOf(b)) count(testOf(b));
  }
  for (const b of f.blocks) {
    b.stmts.forEach((s, i) => {
      if (s.t === 'set' && s.e.t === 'v' && s.x !== s.e.x && isPlain(s.x) && isPlain(s.e.x)
        && tested.get(s.e.x) === s.e.x.uses && truthAt(b, i, s.e.x, { left: LIMIT, copies: true }) !== undefined) pairs.push([s.x, s.e.x]);
    });
  }
  if (!pairs.length) return false;
  const joiner = new Joiner(f, new Set(pairs.flat()));
  for (const [x, y] of pairs) joiner.join(x, y);
  if (!joiner.up.size) return false;
  const name = (h, k) => { if (h[k]) h[k] = joiner.find(h[k]); };
  const rename = s => visit(s, e => eachVarOf(e, (x, holder) => name(holder, 'x')));
  for (const b of f.blocks) {
    for (const s of b.stmts) {
      rename(s);
      if (s.t === 'set') name(s, 'x');
      else if (s.t === 'mset') s.xs.forEach((x, i) => name(s.xs, i));
    }
    rename(b.term);
    b.stmts = b.stmts.filter(s => !(s.t === 'set' && s.e.t === 'v' && s.e.x === s.x));
  }
  return true;
}

module.exports = { skipRepeatedTests, joinTested };

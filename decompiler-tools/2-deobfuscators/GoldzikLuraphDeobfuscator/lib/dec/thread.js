'use strict';
/*
 * Removes control flow flattening: `state = 17; goto dispatcher`, where the dispatcher finds the next block by comparing `state` with
 * constants. A jump into such tests is redirected to where they lead, if the value of the state is known at the jump. No statement is
 * copied or moved; the tests and the assignments are dead afterwards.
 *
 * A state variable only ever holds number constants, at least three different ones, and is only compared with constants. Counters
 * and the flags people write do not look like that. A state machine somebody wrote by hand does; it is left alone if it would turn
 * into jumps that structured statements cannot express.
 */
const { order, dominators, findLoops } = require('./graph');
const { successors, retarget, visit, eachVarOf } = require('./code');

const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '==': '==', '~=': '~=' };
const COMPARE = {
  '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '~=': (a, b) => a !== b,
};
const MIN_VALUES = 3;

// `x < 5` or `5 > x` -> { x, op, v }
function comparison(e) {
  if (e.t !== 'bin' || !FLIP[e.op]) return null;
  if (e.l.t === 'v' && e.r.t === 'num') return { x: e.l.x, op: e.op, v: e.r.v };
  if (e.r.t === 'v' && e.l.t === 'num') return { x: e.r.x, op: FLIP[e.op], v: e.l.v };
  return null;
}

/** Variables that look like the state of a dispatcher -> their test blocks. */
function stateVariables(f) {
  const values = new Map(), ruled = new Set(), tests = new Map();
  for (const b of f.blocks) {
    for (const s of b.stmts) {
      if (s.t === 'set' && s.e.t === 'num') {
        if (!values.has(s.x)) values.set(s.x, new Set());
        values.get(s.x).add(s.e.v);
        continue;
      }
      if (s.t === 'set') ruled.add(s.x);
      if (s.xs) for (const x of s.xs) if (x) ruled.add(x);
      visit(s, e => eachVarOf(e, x => ruled.add(x)));
    }
    const test = b.term.t === 'if' ? comparison(b.term.c) : null;
    if (test) {
      if (!tests.has(test.x)) tests.set(test.x, new Map());
      tests.get(test.x).set(b, test);
    } else visit(b.term, e => eachVarOf(e, x => ruled.add(x)));
  }
  const out = new Map();
  for (const [x, set] of values) {
    if (set.size >= MIN_VALUES && !ruled.has(x) && !x.param && tests.has(x) && tests.get(x).size >= 2) out.set(x, tests.get(x));
  }
  return out;
}

const lastValue = (b, x) => {
  for (let i = b.stmts.length - 1; i >= 0; i--) if (b.stmts[i].t === 'set' && b.stmts[i].x === x) return b.stmts[i].e.v;
  return undefined;
};

// value of x when control leaves b, looking back along single predecessors
function valueBehind(b, x) {
  for (let i = 0; i < 64; i++) {
    const v = lastValue(b, x);
    if (v !== undefined || b.preds.length !== 1) return v;
    b = b.preds[0];
  }
  return undefined;
}

/** Needs predecessors. Returns whether something changed. */
function unflatten(f) {
  const states = stateVariables(f);
  if (!states.size) return false;
  dominators(f);
  const before = findLoops(f).irreducible.length;
  const changes = [];
  for (const [x, tests] of states) {
    // where a value leads, starting at a block; follows tests that have no statements of their own
    const known = new Map();
    const lead = (b, v) => {
      const path = [];
      while (true) {
        const test = tests.get(b);
        if (!test || b.stmts.length || path.includes(b)) break;
        path.push(b);
        const cached = known.get(b) && known.get(b).get(v);
        if (cached) { b = cached; break; }
        b = COMPARE[test.op](v, test.v) ? b.term.a : b.term.b;
      }
      for (const p of path) {
        if (!known.has(p)) known.set(p, new Map());
        known.get(p).set(v, b);
      }
      return b;
    };
    for (const b of f.blocks) {
      if (tests.has(b) && !b.stmts.length) continue;
      for (const s of new Set(successors(b.term))) {
        if (!tests.has(s) || s.stmts.length) continue;
        const v = valueBehind(b, x);
        if (v === undefined) break;
        const to = lead(s, v);
        if (to === s) continue;
        changes.push([b, { ...b.term }]);
        retarget(b.term, s, to);
      }
    }
  }
  if (!changes.length) return false;
  order(f);
  dominators(f);
  let tests = 0;
  for (const t of states.values()) tests += t.size;
  if (findLoops(f).irreducible.length > before + tests / 8) {
    const all = f.blocks;
    for (const [b, term] of changes.reverse()) b.term = term;
    f.blocks = all;
    order(f);
    return false;
  }
  return true;
}

module.exports = { unflatten };

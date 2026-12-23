'use strict';
/*
 * Captures that Lua's own closures cannot express directly.
 *
 * A closure of Lua holds a local variable. The VM can also give it a copy of a value, which needs a local that is never assigned
 * again, and it can close and reuse a register in ways no scope allows; then the variable becomes a table with one field that both
 * sides share ("boxed").
 */
const { use, isConst, eachPlace, eachTop, eachDef, visit, isConstant, startsNew } = require('./code');
const { inside } = require('./graph');

const ONE = () => ({ t: 'num', v: 1 });
const content = e => ({ t: 'index', o: e, k: ONE() });

/** Replaces expressions bottom up: f(e) returns the replacement or undefined. */
function rewrite(s, f) {
  const place = (h, k) => {
    eachPlace(h[k], place);
    const e = f(h[k]);
    if (e) h[k] = e;
  };
  eachTop(s, place);
}

/** Does e make a closure that gets the table of x? */
function captures(e, x) {
  let found = false;
  visit({ t: 'eval', e }, n => { if (n.t === 'closure' && n.ups.some(u => u.boxed && u.e.t === 'v' && u.e.x === x)) found = true; });
  return found;
}

/** Turns the variables into tables { value } that closures get by value. */
function box(f, variables) {
  const boxed = new Set(variables.filter(x => f.vars.includes(x))); // some may have been dead code
  if (!boxed.size) return;
  const table = e => ({ t: 'table', it: e ? [{ k: null, v: e, one: true }] : [] });
  const reads = s => {
    rewrite(s, e => (e.t === 'v' && boxed.has(e.x) ? content(e) : undefined));
    visit(s, e => {
      if (e.t === 'closure') e.ups = e.ups.map(u => (u.x && boxed.has(u.x) ? { e: use(u.x), boxed: true } : u));
    });
  };
  const store = (x, e, isNew) => (isNew ? { t: 'set', x, e: table(e) } : { t: 'setidx', o: use(x), k: ONE(), v: e });
  const start = [];
  for (const x of boxed) if (x.unset && !x.param) start.push({ t: 'set', x, e: table(null) });
  f.params = f.params.map(x => {
    if (!boxed.has(x)) return x;
    const p = f.newVar(x.origin);
    p.param = true;
    x.param = false;
    start.push({ t: 'set', x, e: table(use(p)) });
    return p;
  });
  for (const b of f.blocks) {
    const out = [];
    for (const s of b.stmts) {
      reads(s);
      if (s.t === 'set' && boxed.has(s.x)) {
        const isNew = s.fresh === true, needsItself = isNew && captures(s.e, s.x); // a recursive function: the table has to be there first
        if (needsItself) out.push({ t: 'set', x: s.x, e: table(null) });
        out.push(store(s.x, s.e, isNew && !needsItself));
        continue;
      }
      out.push(s);
      if (!s.xs) continue;
      s.xs.forEach((x, i) => {
        if (!x || !boxed.has(x)) return;
        const isNew = startsNew(s, x);
        s.xs[i] = f.newVar(x.origin);
        out.push(store(x, use(s.xs[i]), isNew));
      });
    }
    reads(b.term);
    b.stmts = out;
  }
  // the entry may be the start of a loop
  if (!start.length) return;
  const first = f.newBlock();
  first.stmts = start;
  first.term = { t: 'goto', to: f.entry };
  f.entry = first;
}

/** The other side of box(): upvalues that hold such a table. */
function readBoxedUpvalues(f, ups) {
  const isBoxed = i => Boolean(ups[i - 1] && ups[i - 1].boxed);
  if (!ups.some(u => u && u.boxed)) return;
  for (const b of f.blocks) {
    b.stmts = b.stmts.map(s => {
      rewrite(s, e => (e.t === 'up' && isBoxed(e.i) ? content(e) : undefined));
      return s.t === 'setup' && isBoxed(s.i) ? { t: 'setidx', o: { t: 'up', i: s.i }, k: ONE(), v: s.e } : s;
    });
    rewrite(b.term, e => (e.t === 'up' && isBoxed(e.i) ? content(e) : undefined));
  }
}

/**
 * Captured values become captured variables: the variable itself if it never changes, else a new local with a copy. Constants stay
 * as they are, the closure's code will contain them directly. Needs recount() and findLoops().
 */
function settleCaptures(f) {
  const closures = [];
  for (const b of f.blocks) {
    const node = s => visit(s, e => { if (e.t === 'closure' && e.ups.some(u => u.e)) closures.push({ b, s, e }); });
    b.stmts.forEach(node);
    node(b.term);
  }
  if (!closures.length) return false;
  const escaping = usedBehindLoop(f), before = new Map();
  for (const { b, s, e } of closures) {
    e.ups = e.ups.map(u => {
      if (!u.e || isConst(u.e)) return u;
      if (u.e.t === 'up' && f.ups[u.e.i - 1] && !f.ups[u.e.i - 1].shared) return { i: u.e.i };
      const x = u.e.t === 'v' ? u.e.x : null;
      if (x && isConstant(x) && !escaping.has(x)) {
        for (const d of x.defs) markNew(d, x);
        return { x, boxed: u.boxed };
      }
      const copy = f.newVar('copy'), d = { t: 'set', x: copy, e: u.e, fresh: true };
      const key = s === b.term ? b : s;
      if (!before.has(key)) before.set(key, []);
      before.get(key).push(d);
      return { x: copy, boxed: u.boxed };
    });
  }
  for (const b of f.blocks) {
    if (b.stmts.some(s => before.has(s))) b.stmts = b.stmts.flatMap(s => (before.has(s) ? [...before.get(s), s] : [s]));
    if (before.has(b)) b.stmts.push(...before.get(b));
  }
  return true;
}

function markNew(s, x) {
  if (s.t === 'set') s.fresh = true;
  else if (s.t === 'mset') {
    if (!s.fresh) s.fresh = s.xs.map(() => false);
    s.fresh[s.xs.indexOf(x)] = true;
  }
}

// variables assigned in a loop and read behind it: all iterations share one local
function usedBehindLoop(f) {
  const out = new Set();
  const node = b => e => { if (e.t === 'v' && e.x.home && e.x.home.loop && !inside(b, e.x.home.loop)) out.add(e.x); };
  for (const b of f.blocks) {
    for (const s of b.stmts) visit(s, node(b));
    visit(b.term, node(b));
  }
  return out;
}

module.exports = { box, readBoxedUpvalues, settleCaptures, eachDef };

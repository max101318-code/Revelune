'use strict';
// CFG clean-up on exported functions: merge straight-line chains, drop assignments whose value is never read, drop unreachable blocks.

const { findLocals } = require('./registers');

function eachGoto(term, f) {
  if (term.t === 'goto') f(term);
  else if (term.t === 'if') { eachGoto(term.a.term, f); eachGoto(term.b.term, f); }
}

function reach(fn) {
  const seen = new Set(), todo = [fn.entry];
  while (todo.length) {
    const id = todo.pop();
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    eachGoto(fn.blocks[id].term, g => todo.push(g.to));
  }
  for (const id of Object.keys(fn.blocks)) if (!seen.has(fn.blocks[id].id)) delete fn.blocks[id];
}

function mergeChains(fn) {
  const preds = new Map();
  for (const id in fn.blocks) eachGoto(fn.blocks[id].term, g => preds.set(g.to, (preds.get(g.to) || 0) + 1));
  preds.set(fn.entry, (preds.get(fn.entry) || 0) + 1);
  // skip empty forwarding blocks first
  const target = id => {
    const seen = new Set();
    while (!seen.has(id)) { seen.add(id); const b = fn.blocks[id]; if (b.stmts.length || b.term.t !== 'goto') break; id = b.term.to; }
    return id;
  };
  for (const id in fn.blocks) eachGoto(fn.blocks[id].term, g => { g.to = target(g.to); });
  fn.entry = target(fn.entry);
  reach(fn);
  preds.clear(); preds.set(fn.entry, 1);
  for (const id in fn.blocks) eachGoto(fn.blocks[id].term, g => preds.set(g.to, (preds.get(g.to) || 0) + 1));
  for (const id of Object.keys(fn.blocks)) {
    const b = fn.blocks[id];
    if (!b) continue;
    while (b.term.t === 'goto' && preds.get(b.term.to) === 1 && b.term.to !== b.id) {
      const n = fn.blocks[b.term.to];
      for (const s of n.stmts) b.stmts.push(s);
      b.term = n.term; delete fn.blocks[n.id];
    }
  }
}

// ---- captured registers ----

/**
 * Assignments to captured registers that a closure may notice: it was made before the assignment, and the register did not get a fresh cell since.
 * For all others the register is like any other one.
 */
function noticed(fn, captured) {
  const found = new Set(), events = new Map(), at = new Map([[String(fn.entry), new Set()]]), todo = [String(fn.entry)];
  const captures = (e, out) => {
    if (!e || typeof e !== 'object') return out;
    if (e.t === 'closure') for (const u of e.ups) if (u.kind === 'reg') out.push(u.r);
    for (const k in e) if (typeof e[k] === 'object') captures(e[k], out);
    return out;
  };
  const eventsOf = stmts => {
    if (!events.has(stmts)) {
      const list = stmts.map(s => ({ s, captures: captures(s, []), sets: s.t === 'set' && s.d.t === 'reg' && captured.has('r' + s.d.i) }));
      events.set(stmts, list.filter(x => x.sets || x.captures.length || x.s.t.startsWith('close')));
    }
    return events.get(stmts);
  };
  const flow = (stmts, term, before) => {
    const open = new Set(before);
    for (const { s, captures: list, sets } of eventsOf(stmts)) {
      if (s.t === 'close') open.delete(s.i); else if (s.t === 'closeall') open.clear();
      for (const r of list) open.add(r);
      if (sets && open.has(s.d.i)) found.add(s);
    }
    if (term.t === 'if') { flow(term.a.stmts, term.a.term, open); flow(term.b.stmts, term.b.term, open); }
    if (term.t !== 'goto') return;
    const to = String(term.to), old = at.get(to);
    if (old && [...open].every(r => old.has(r))) return;
    at.set(to, old ? new Set([...old, ...open]) : open);
    todo.push(to);
  };
  while (todo.length) { const id = todo.pop(), b = fn.blocks[id]; flow(b.stmts, b.term, at.get(id)); }
  return found;
}

// ---- liveness of registers and evaluator temporaries ----

// A call inside of an expression is a constant of the engine that the evaluator knows, such as Vector2.new(0, 1). Calls of the program are
// statements of their own.
const PURE = new Set(['nil', 'true', 'false', 'num', 'str', 'reg', 'var', 'up', 'param', 'va', 'res', 'mres', 'tailidx', 'taillen', 'closure', 'table', 'ifexp',
  'call']);
const slot = d => d.t === 'reg' ? 'r' + d.i : d.t === 'var' ? 'v' + d.n : null;
function pure(e) {
  if (!PURE.has(e.t)) return e.t === 'global' || (e.t === 'un' && e.op === 'not' && pure(e.e)) || (e.t === 'bin' && (e.op === '==' || e.op === '~=') && pure(e.l) && pure(e.r));
  if (e.t === 'table') return e.it.every(x => (x.k === null || pure(x.k)) && pure(x.v));
  if (e.t === 'ifexp') return pure(e.c) && pure(e.a) && pure(e.b);
  if (e.t === 'call') return e.a.every(pure);
  return true;
}
function uses(e, live) {
  if (!e || typeof e !== 'object') return;
  if (e.t === 'reg' || e.t === 'var') { live.add(slot(e)); return; }
  if (Array.isArray(e)) { for (const x of e) uses(x, live); return; }
  if (e.t === 'closure') for (const u of e.ups) if (u.kind === 'reg') live.add('r' + u.r);
  for (const k in e) if (typeof e[k] === 'object') uses(e[k], live);
}

/** Assignments whose value nobody reads. */
function findDead(fn) {
  const captured = new Set(), dead = new Set();
  const findCaptures = e => {
    if (!e || typeof e !== 'object') return;
    if (e.t === 'closure') for (const u of e.ups) if (u.kind === 'reg') captured.add('r' + u.r);
    for (const k in e) if (typeof e[k] === 'object') findCaptures(e[k]);
  };
  const ids = Object.keys(fn.blocks);
  for (const id of ids) findCaptures(fn.blocks[id]);
  const kept = captured.size ? noticed(fn, captured) : captured;
  const liveIn = new Map(ids.map(id => [id, new Set()]));
  // `live` changes from what is needed behind the statement to what is needed in front of it
  const before = (s, live, isLast) => {
    const k = s.t === 'set' ? slot(s.d) : null;
    if (k === null) { uses(s, live); return; }
    if (!kept.has(s)) {
      if (!live.has(k) && pure(s.e)) { if (isLast) dead.add(s); return; }
      live.delete(k);
    }
    uses(s.e, live);
  };
  const beforeAll = (list, live, isLast) => { for (let i = list.length - 1; i >= 0; i--) before(list[i], live, isLast); };
  const beforeTerm = (t, isLast) => {
    if (t.t === 'goto') return new Set(liveIn.get(String(t.to)));
    const live = new Set();
    if (t.t === 'if') {
      for (const arm of [t.a, t.b]) {
        const inArm = beforeTerm(arm.term, isLast);
        beforeAll(arm.stmts, inArm, isLast);
        for (const x of inArm) live.add(x);
      }
      uses(t.c, live);
    } else if (t.t === 'return') uses(t.e, live);
    return live;
  };
  const preds = new Map(ids.map(id => [id, []]));
  for (const id of ids) eachGoto(fn.blocks[id].term, g => preds.get(String(g.to)).push(id));
  const todo = [...ids], queued = new Set(todo);
  while (todo.length) {
    const id = todo.pop(); queued.delete(id);
    const b = fn.blocks[id], live = beforeTerm(b.term, false);
    beforeAll(b.stmts, live, false);
    const old = liveIn.get(id);
    if (live.size === old.size) continue; // grows monotonically
    liveIn.set(id, live);
    for (const p of preds.get(id)) if (!queued.has(p)) { queued.add(p); todo.push(p); }
  }
  for (const id of ids) { const b = fn.blocks[id]; beforeAll(b.stmts, beforeTerm(b.term, true), true); }
  return dead;
}

/** Removes statements everywhere, but keeps locals of the source nobody reads (see registers.js). */
function remove(fn, dead) {
  const clean = part => {
    if (part.stmts.some(s => dead.has(s))) part.stmts = part.stmts.filter(s => !dead.has(s) || s.unused);
    if (part.term.t === 'if') { clean(part.term.a); clean(part.term.b); }
  };
  for (const id in fn.blocks) clean(fn.blocks[id]);
}

/**
 * @param {object} program where fn belongs to, if it is known: tells functions of the author from those of the protection
 * @param {boolean} isStack are the registers handed out like a stack (see registers.js)?
 */
function simplifyFn(fn, program = null, isStack = true) {
  if (fn.entry === null) return fn;
  reach(fn);
  mergeChains(fn);
  const dead = findDead(fn);
  const isProtection = id => Boolean(program && program.fns[id] && program.fns[id].kind === 'protection');
  findLocals(fn, dead, { isProtection, isStack });
  remove(fn, dead);
  mergeChains(fn);
  return fn;
}

module.exports = { simplifyFn };

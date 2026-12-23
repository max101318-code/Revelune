'use strict';
/*
 * Ways around a test. The evaluator, and the protection before it, leave a test out on every way where the answer is known:
 *
 *   if root == nil then ... root = find(c) or c.PrimaryPart end     the way over c.PrimaryPart has asked `if c` already and goes on
 *   if not c then return false end                                  behind this test, all others go through it
 *
 * Nested statements cannot say that without a flag. A test costs nothing, so everybody who gets behind it takes the way through it:
 * those who know the answer as they are, and where the tested variable is not needed any more, the others with the answer in it. Only for
 * what logic.js leaves over: `if (a and b) or c` looks the same as long as its parts are separate tests.
 */
const { order, dominators, findLoops } = require('./graph');
const { successors, retarget, visit, eachDef, eachVarOf, sameExpr, isConst } = require('./code');

const LIMIT = 60; // blocks looked at behind one question
const MAX_CHANGES = 200;

// ---- conditions whose answer does not change while their variables stay the same ----

const isSteady = x => !x.shared && !x.watched;

/** `x`, `x == k` or `x == y` with its opposite as { x, k: expression or null, is: the outcome when it holds }, null for all others. */
function read(c) {
  let is = true;
  while (c.t === 'un' && c.op === 'not') { c = c.e; is = !is; }
  if (c.t === 'v') return isSteady(c.x) ? { x: c.x, k: null, is } : null;
  if (c.t !== 'bin' || (c.op !== '==' && c.op !== '~=')) return null;
  if (c.op === '~=') is = !is;
  const [l, r] = c.l.t === 'v' ? [c.l, c.r] : [c.r, c.l];
  if (l.t !== 'v' || !isSteady(l.x) || !(isConst(r) || (r.t === 'v' && isSteady(r.x)))) return null;
  return { x: l.x, k: r, is };
}

const isFalsy = e => e.t === 'nil' || e.t === 'false';
/** Are two constants equal for Lua? undefined for integers that a double does not hold. */
function equal(a, b) {
  if (a.t !== b.t) return false;
  if (a.t === 'num') return a.i64 || b.i64 ? (sameExpr(a, b) ? true : undefined) : a.v === b.v;
  return a.t !== 'str' || a.v === b.v;
}
/** Does q hold when it is known whether p does? true, false or undefined; both are about the same variable. */
function follows(p, holds, q) {
  if (p.x !== q.x) return p.k && q.k && p.k.t === 'v' && q.k.t === 'v' && p.k.x === q.x && q.k.x === p.x ? holds : undefined;
  if (!p.k) { // whether x is true
    if (!q.k) return holds;
    if (holds && isFalsy(q.k)) return false;
    return !holds && isConst(q.k) && !isFalsy(q.k) ? false : undefined;
  }
  if (!q.k) return holds && isConst(p.k) ? !isFalsy(p.k) : undefined;
  if (sameExpr(p.k, q.k)) return holds;
  return holds && isConst(p.k) && isConst(q.k) ? equal(p.k, q.k) : undefined;
}
/** Does q hold behind x = e? */
function assigned(e, q) {
  const isNew = e.t === 'table' || e.t === 'closure';
  if (!q.k) return isNew ? true : isConst(e) ? !isFalsy(e) : undefined;
  if (!isConst(q.k)) return undefined;
  return isNew ? false : isConst(e) ? equal(e, q.k) : undefined;
}

class Finder {
  constructor(f) { this.f = f; }

  /** Does q hold at the end of block b? null: only a loop leads here, the other ways decide. */
  at(b, q, search) {
    if (--search.left < 0) return undefined;
    for (let i = b.stmts.length - 1; i >= 0; i--) {
      const s = b.stmts[i];
      let changes = false;
      eachDef(s, x => { if (x === q.x || (q.k && q.k.x === x)) changes = true; });
      if (changes) return s.t === 'set' && s.x === q.x ? assigned(s.e, q) : undefined;
    }
    if (!b.preds.length) return undefined;
    if (search.seen.has(b)) return null;
    search.seen.add(b);
    let known = null;
    for (const p of b.preds) {
      const t = this.on(p, b, q, search);
      if (t === null) continue;
      if (t === undefined || (known !== null && t !== known)) return undefined;
      known = t;
    }
    return known;
  }
  /** Does q hold on the way from block `from` to block `to`? */
  on(from, to, q, search = { left: LIMIT, seen: new Set() }) {
    const { term } = from;
    if (term.t === 'if' && term.a !== term.b) {
      const p = read(term.c), t = p && follows(p, (to === term.a) === p.is, q);
      if (t !== undefined && t !== null) return t;
    }
    return this.at(from, q, search);
  }

  /** Can control get from block t to block b without a new round of the loop around t? */
  leads(t, b) {
    const seen = new Set([t]), todo = [t], stop = t.loop && t.loop.header;
    while (todo.length) {
      for (const s of successors(todo.pop().term)) {
        if (s === b || seen.size > 2000) return true;
        if (s !== stop && !seen.has(s)) { seen.add(s); todo.push(s); }
      }
    }
    return false;
  }

  /** May block b, or what comes behind it, read the value x has now? */
  isNeeded(x, b) {
    const seen = new Set([b]), todo = [b];
    while (todo.length) {
      const n = todo.pop();
      let state = null;
      const look = s => {
        visit(s, e => eachVarOf(e, y => { if (y === x) state = state || 'read'; }));
        if (!state && s !== n.term) eachDef(s, y => { if (y === x) state = 'set'; });
      };
      for (const s of n.stmts) { look(s); if (state) break; }
      if (!state) look(n.term);
      if (state === 'read' || seen.size > 2000) return true;
      if (state === 'set') continue;
      for (const s of successors(n.term)) if (!seen.has(s)) { seen.add(s); todo.push(s); }
    }
    return false;
  }
}

const isEnd = b => (b.term.t === 'return' || b.term.t === 'unknown') && !b.stmts.length;

/** Leads the ways around a test through it. Returns whether something changed. */
function closeDetours(f) {
  let changes = 0;
  while (changes < MAX_CHANGES && closeOne(f)) changes++;
  return changes > 0;
}

function closeOne(f) {
  order(f);
  dominators(f);
  findLoops(f);
  const finder = new Finder(f);
  for (const t of f.blocks) {
    const { term } = t, q = t.stmts.length || term.t !== 'if' || term.a === term.b || t.preds.length < 2 ? null : read(term.c);
    if (!q || (t.loop && t.loop.header === t)) continue;
    for (const [arm, holds] of [[term.a, q.is], [term.b, !q.is]]) {
      const around = arm.preds.filter(p => p !== t);
      // Both blocks are written behind the statement where the ways separated, the test first: who goes to the other one has to skip it.
      // Jumps out of a loop, to its next round and to a mere `return` are statements of their own.
      if (!around.length || arm.idom !== t.idom || isEnd(arm) || arm.loop !== t.loop || (arm.loop && arm.loop.header === arm)) continue;
      if (around.some(p => p.loop !== t.loop || p.term.t === 'for' || finder.leads(t, p))) continue;
      const strangers = around.filter(p => finder.on(p, arm, q) !== holds);
      if (strangers.length && (q.k || q.x.captures || q.x.param || finder.isNeeded(q.x, arm))) continue;
      for (const p of around) {
        if (!strangers.includes(p)) { retarget(p.term, arm, t); continue; }
        const via = f.newBlock();
        via.stmts.push({ t: 'set', x: q.x, e: { t: holds ? 'true' : 'false' } });
        via.term = { t: 'goto', to: t };
        retarget(p.term, arm, via);
      }
      return true;
    }
  }
  return false;
}

module.exports = { closeDetours };

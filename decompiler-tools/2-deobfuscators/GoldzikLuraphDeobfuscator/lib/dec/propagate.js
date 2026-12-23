'use strict';
// Copy propagation, dead code and constant folding on variables. Expressions are combined later, in rebuild.js.
const {
  use, isConst, eachPlace, eachTop, visit, eachVarOf, cloneExpr, effect, READS, recount, isConstant, isMulti,
} = require('./code');
const { fold } = require('./fold');

// temporaries of the evaluator were never variables of the source
const isTemporary = x => !/^[rp]\d/.test(x.origin);

// the first statement of a loop body copies what the loop hands out to the register of the loop variable
const isLoopVariable = e => e.t === 'v' && e.x.defs.length === 1 && (e.x.defs[0].t === 'fornext' || e.x.defs[0].t === 'gennext');

/** What can stand for x everywhere, or null. */
function replacement(x, ups) {
  if (!isConstant(x) || x.param || x.captures || x.defs[0].t !== 'set') return null;
  const { e, named } = x.defs[0];
  if (named && !isLoopVariable(e)) return null;
  if (e.t === 'nil') return e;
  if (isConst(e)) return isTemporary(x) ? e : null;
  if (e.t === 'up') return isTemporary(x) && ups[e.i - 1] && !ups[e.i - 1].shared ? e : null;
  // a captured variable of a loop body must not be read behind the loop, or it would have to be declared in front of it
  if (e.t === 'v') return isConstant(e.x) && (!e.x.captures || x.isLocal) ? e : null;
  return null;
}

/** Replaces copies and constants by what they were assigned from. Needs recount(). */
function replaceCopies(f) {
  const known = new Map();
  const find = x => {
    if (known.has(x)) return known.get(x);
    known.set(x, null); // ends cycles
    let e = replacement(x, f.ups);
    if (e && e.t === 'v') e = find(e.x) || e;
    known.set(x, e);
    return e;
  };
  let changed = false;
  const place = (h, k) => {
    const e = h[k];
    if (e.t !== 'v') { eachPlace(e, place); return; }
    const r = find(e.x);
    if (!r) return;
    h[k] = cloneExpr(r);
    changed = true;
  };
  for (const b of f.blocks) {
    for (const s of b.stmts) eachTop(s, place);
    // `if x` with a local that is always nil was written by somebody: keep it
    if (b.term.t !== 'if' || b.term.c.t !== 'v' || !(find(b.term.c.x) || b.term).t.startsWith('nil')) eachTop(b.term, place);
  }
  return changed;
}

/** A parameter that is only copied into a register: that register's variable is the parameter. */
function adoptParameters(f) {
  const { entry } = f;
  if (entry.preds.length) return;
  const seen = new Set(), dropped = new Set();
  for (const s of entry.stmts) {
    if (s.t === 'set' && s.e.t === 'v' && !seen.has(s.x) && !s.x.param && !s.x.unset) {
      const p = s.e.x, i = f.params.indexOf(p);
      if (i >= 0 && p.uses === 1 && !p.defs.length) {
        f.params[i] = s.x;
        s.x.param = true;
        s.x.owner = s.owner; // the other assignments with this mark still belong to it: count = count or 1
        dropped.add(s);
      }
    }
    visit(s, e => eachVarOf(e, x => seen.add(x)));
    if (s.t === 'set') seen.add(s.x);
    if (s.xs) for (const x of s.xs) if (x) seen.add(x);
  }
  if (dropped.size) entry.stmts = entry.stmts.filter(s => !dropped.has(s));
}

// A function or a filled table in a register was written by the author, even when nothing uses it: compilers and VMs make neither for
// themselves, apart from lists of arguments. Leaving it out would lose a part of the source. One more copy of a value that has a variable
// tells nothing.
const isCopy = e => e.t === 'v' && (e.x.uses > 1 || isLoopVariable(e));
const isAuthored = s => s.t === 'set' && ((s.unused && !isCopy(s.e))
  || (!isTemporary(s.x) && (s.e.t === 'closure' || (s.e.t === 'table' && s.e.it.length > 0 && !s.e.packed))));

/**
 * Stores into lists that the VM made for itself, by list. It packs the results of g() to put a in front of them for f(a, g()); the call
 * already has the values, so nothing reads most of these lists.
 */
function storesIntoPacked(f) {
  const stores = new Map();
  const isList = x => !x.captures && !x.param && !x.unset && x.defs.length > 0 && x.defs.every(d => d.t === 'set' && d.e.t === 'table' && d.e.packed);
  for (const b of f.blocks) {
    for (const s of b.stmts) {
      if ((s.t !== 'setidx' && s.t !== 'setlist') || s.o.t !== 'v' || !isList(s.o.x)) continue;
      if (s.t === 'setidx' && (s.k.t !== 'str' && s.k.t !== 'num')) continue;
      let acts = false;
      eachTop(s, (h, k) => { if (effect(h[k], f.ups) > READS) acts = true; });
      if (acts) continue;
      if (!stores.has(s.o.x)) stores.set(s.o.x, []);
      stores.get(s.o.x).push(s);
    }
  }
  return stores;
}

/** Removes assignments nobody can notice. Needs recount(). */
function removeDead(f) {
  const live = new Set(), todo = [], stores = storesIntoPacked(f);
  const need = x => { if (!live.has(x)) { live.add(x); todo.push(x); } };
  const needs = s => visit(s, e => eachVarOf(e, need));
  const isStore = s => (s.t === 'setidx' || s.t === 'setlist') && s.o.t === 'v' && (stores.get(s.o.x) || []).includes(s);
  const isOptional = s => isStore(s) || ((s.t === 'set' || s.t === 'mset') && !isAuthored(s) && (effect(s.e, f.ups) <= READS || s.e.t === 'vararg'));
  for (const b of f.blocks) {
    for (const s of b.stmts) if (!isOptional(s) && !(s.t === 'eval' && effect(s.e, f.ups) <= READS)) needs(s);
    needs(b.term);
  }
  while (todo.length) {
    const x = todo.pop();
    for (const s of x.defs) if (isOptional(s)) needs(s);
    for (const s of stores.get(x) || []) needs(s);
  }

  let changed = false;
  for (const b of f.blocks) {
    const out = [];
    for (const s of b.stmts) {
      if ((s.t === 'eval' && effect(s.e, f.ups) <= READS) || (isStore(s) && !live.has(s.o.x))) { changed = true; continue; }
      if (s.t === 'set' && !live.has(s.x) && !isAuthored(s)) {
        changed = true;
        if (!isOptional(s)) out.push({ t: 'eval', e: s.e });
        continue;
      }
      if (s.t === 'mset') {
        const next = trimResults(s, live);
        if (next !== s) changed = true;
        if (next && !(next.t === 'eval' && isOptional(s))) out.push(next);
        continue;
      }
      out.push(s);
    }
    b.stmts = out;
  }
  return changed;
}

function trimResults(s, live) {
  if (s.open && !live.has(s.open)) s.open = null;
  s.xs = s.xs.map((x, i) => (x && (live.has(x) || (s.unused && s.unused[i])) ? x : null));
  while (s.xs.length && !s.xs[s.xs.length - 1]) s.xs.pop();
  if (s.open) return s;
  if (!s.xs.length) return { t: 'eval', e: s.e };
  if (s.xs.length > 1 || !isMulti(s.e) || s.e.t === 'vararg') return s;
  const first = marks => Boolean(marks && marks[0]);
  return { t: 'set', x: s.xs[0], e: s.e, fresh: first(s.fresh), named: first(s.named), unused: first(s.unused) };
}

function foldAll(f) {
  for (const b of f.blocks) {
    for (const s of b.stmts) eachTop(s, fold);
    eachTop(b.term, fold);
  }
}

/** Needs preds and splitWebs(). */
function propagate(f, mayWrite) {
  recount(f, mayWrite);
  adoptParameters(f);
  recount(f, mayWrite);
  let changed = replaceCopies(f);
  foldAll(f);
  recount(f, mayWrite);
  if (removeDead(f)) changed = true;
  recount(f, mayWrite);
  return changed;
}

module.exports = { propagate, use };

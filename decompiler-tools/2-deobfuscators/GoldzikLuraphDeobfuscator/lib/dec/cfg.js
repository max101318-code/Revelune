'use strict';
// Clean-up of the control flow graph that needs no knowledge about variables.
const { order } = require('./graph');
const { successors, swapArms, retarget, isConst } = require('./code');

/** Truth of an expression that is known without running it, else undefined. */
function truth(e) {
  switch (e.t) {
    case 'nil': case 'false': return false;
    case 'true': case 'num': case 'str': case 'table': case 'closure': return true;
  }
  return undefined;
}

const jump = to => ({ t: 'goto', to });

/** `if` without a choice becomes goto, `not` disappears from conditions. Returns whether something changed. */
function simplifyBranch(b) {
  const t = b.term;
  if (t.t !== 'if') return false;
  let changed = false;
  while (t.c.t === 'un' && t.c.op === 'not') {
    t.c = t.c.e;
    swapArms(t);
    changed = true;
  }
  const known = truth(t.c);
  if (known === undefined && t.a !== t.b) return changed;
  if (!isConst(t.c) && t.c.t !== 'v') b.stmts.push({ t: 'eval', e: t.c });
  b.term = jump(known === false ? t.b : t.a);
  return true;
}

// the block a jump to b ends in when blocks without statements are skipped; an empty endless loop stays where it is
function destination(b) {
  const path = new Set();
  while (!b.stmts.length && b.term.t === 'goto' && !path.has(b)) { path.add(b); b = b.term.to; }
  for (const x of path) if (x !== b && x.term.to !== b && !path.has(b)) x.term.to = b;
  return b;
}

/**
 * Removes unreachable and empty blocks, decided branches and jumps to blocks nobody else jumps to; leaves the blocks in reverse
 * postorder with predecessors. Blocks that start a recognised loop keep their own block.
 */
function tidy(f) {
  let changed = false;
  for (const b of f.blocks) if (simplifyBranch(b)) changed = true;
  for (const b of f.blocks) {
    for (const s of successors(b.term)) {
      const to = destination(s);
      if (to !== s) { retarget(b.term, s, to); changed = true; }
    }
    if (b.term.t === 'if' && b.term.a === b.term.b) simplifyBranch(b);
  }
  f.entry = destination(f.entry);
  order(f);

  for (const b of f.blocks) {
    if (b.gone) continue;
    for (let t = b.term; t.t === 'goto'; t = b.term) {
      const next = t.to;
      if (next === b || next === f.entry || next.preds.length !== 1 || next.term.t === 'for') break;
      for (const s of next.stmts) b.stmts.push(s);
      b.term = next.term;
      if (b.pc === null) b.pc = next.pc;
      next.gone = true;
      changed = true;
    }
  }
  if (changed) order(f);
  return changed;
}

module.exports = { tidy, truth, jump };

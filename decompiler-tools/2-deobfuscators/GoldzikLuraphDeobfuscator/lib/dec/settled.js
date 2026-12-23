'use strict';
/*
 * Assignments of a constant the variable has anyway. The evaluator knows the constants in registers and writes one down wherever another
 * way arrives with a different value: `local found = false` in front of a loop comes out as `found = false` on every way to its end.
 *
 *   while true do                                     found = false
 *     found = false                                   while c() do
 *     if not c() then break end                         if d() then break end
 *     found = false                              ->     if e() then found = true break end
 *     if d() then break end                           end
 *     if e() then found = true break end
 *   end
 *
 * The first one moves in front of the loop when the variable is still needed behind it, because then that is where it was declared.
 */
const { isConst, sameExpr, eachDef, visit, eachVarOf } = require('./code');
const { inside } = require('./graph');

const isCandidate = x => !x.captures && !x.param && x.defs.some(s => s.t === 'set' && isConst(s.e));

/** Finds the place and the value of every assignment to the candidates: variable -> block -> [statement] in order. */
function assignmentsOf(f, candidates) {
  const all = new Map([...candidates].map(x => [x, new Map()]));
  for (const b of f.blocks) {
    for (const s of b.stmts) {
      eachDef(s, x => {
        const blocks = all.get(x);
        if (!blocks) return;
        if (!blocks.has(b)) blocks.set(b, []);
        blocks.get(b).push(s);
      });
    }
  }
  return all;
}

/**
 * Does x have the value of s already when s runs?
 * @param {Map} blocks assignments to x by block
 * @param {boolean} isUnset without an assignment x is nil; a loop on the way does not count: there it would be a new variable in every round
 */
function hasValue(f, s, b, blocks, isUnset) {
  const gives = d => d.t === 'set' && isConst(d.e) && sameExpr(d.e, s.e);
  const own = blocks.get(b), i = own.indexOf(s);
  if (i > 0) return gives(own[i - 1]);
  const seen = new Set(), todo = [b];
  let isAssigned = true;
  while (todo.length) {
    const at = todo.pop();
    if (at === f.entry) isAssigned = false;
    for (const p of at.preds) {
      if (seen.has(p)) continue;
      seen.add(p);
      const before = blocks.get(p);
      if (!before) todo.push(p);
      else if (!gives(before[before.length - 1])) return false;
    }
  }
  return isAssigned || (isUnset && s.e.t === 'nil' && !b.loop && ![...seen].some(p => p.loop));
}

// `x = nil` as one of several ways to give x its value: `local x = c and a or nil`
const isChoice = ({ term }) => term.t === 'goto' && term.to.preds.length > 1 && !(term.to.loop && term.to.loop.header === term.to);

const reads = (s, x) => {
  let found = false;
  visit(s, e => eachVarOf(e, y => { if (y === x) found = true; }));
  return found;
};

/** The block in front of a loop, if there is only one way into it. */
function entranceOf(loop) {
  const outside = loop.header.preds.filter(p => !inside(p, loop));
  return outside.length === 1 && outside[0].term.t !== 'if' ? outside[0] : null;
}

/** Moves the assignment s at the start of a loop in front of it. Returns the block it is in now, or null. */
function moveOut(f, x, s, b, blocks) {
  const { loop } = b;
  if (!loop || loop.header !== b || blocks.get(b)[0] !== s) return null;
  const front = entranceOf(loop);
  if (!front || b.stmts.slice(0, b.stmts.indexOf(s)).some(t => reads(t, x))) return null;
  if (!f.blocks.some(o => !inside(o, loop) && (o.stmts.some(t => reads(t, x)) || reads(o.term, x)))) return null;
  if (!hasValue(f, s, b, new Map([...blocks, [front, [s]]]), false)) return null; // another round could begin with another value
  const last = front.stmts[front.stmts.length - 1], at = front.stmts.length - (last && last.t === 'forprep' ? 1 : 0);
  if (front.stmts.slice(at).some(t => reads(t, x))) return null;
  b.stmts.splice(b.stmts.indexOf(s), 1);
  front.stmts.splice(at, 0, s);
  return front;
}

/** Needs recount(), order(), dominators() and findLoops(). Returns whether something changed. */
function dropSettled(f) {
  const candidates = new Set(f.vars.filter(isCandidate));
  if (!candidates.size) return false;
  let changed = false;
  for (const [x, blocks] of assignmentsOf(f, candidates)) {
    for (const [b, list] of [...blocks]) {
      for (const s of [...list]) {
        if (s.t !== 'set' || !isConst(s.e)) continue;
        if (hasValue(f, s, b, blocks, !isChoice(b))) b.stmts.splice(b.stmts.indexOf(s), 1);
        else {
          const front = moveOut(f, x, s, b, blocks);
          if (!front) continue;
          blocks.set(front, [...(blocks.get(front) || []), s]);
        }
        changed = true;
        const left = blocks.get(b).filter(d => d !== s);
        if (left.length) blocks.set(b, left);
        else blocks.delete(b);
      }
    }
  }
  return changed;
}

module.exports = { dropSettled };

'use strict';
/*
 * Loops whose closures outlive them. `for ... do local x ... f = function() return x end ... if c then print(x) break end end`: every
 * iteration needs its own x, so x has to be declared inside the loop, and then all code that mentions it has to stay inside as well,
 * even if it never returns to the start of the loop. findEscapes() lists that code for every loop (loop.extra); structure.js writes
 * it in front of the `break`. Where such code is also reached without passing through the loop, the loop gets a copy of its own.
 */
const { visit, eachVarOf, eachDef, startsNew, successors, retarget, cloneStmt, cloneTerm } = require('./code');
const { order, dominators, findLoops, inside } = require('./graph');

const MAX_ROUNDS = 8;

/** Captured variables -> { blocks that mention them, of these: captures, starts of new variables }, only for those in loops. */
function capturedInLoops(f) {
  const found = new Map();
  const at = x => {
    if (!found.has(x)) found.set(x, { mentions: new Map(), captures: new Set(), starts: new Set() });
    return found.get(x);
  };
  // first: is the first mention in the block a read or an assignment to the same variable? last: index behind the last mention
  const mention = (x, b, i, isStart) => {
    const { mentions } = at(x);
    if (!mentions.has(b)) mentions.set(b, { needsOld: !isStart, last: i + 1 });
    mentions.get(b).last = i + 1;
  };
  for (const b of f.blocks) {
    const look = (s, i) => {
      visit(s, e => eachVarOf(e, x => {
        if (!x.captures) return;
        mention(x, b, i, false);
        if (e.t === 'closure') at(x).captures.add(b);
      }));
      eachDef(s, x => {
        if (!x.captures) return;
        const isStart = startsNew(s, x);
        mention(x, b, i, isStart);
        if (isStart) at(x).starts.add(b);
      });
    };
    b.stmts.forEach(look);
    look(b.term, b.stmts.length);
  }
  return found;
}

/** Blocks at whose start the variable is still needed. */
function neededAt(info) {
  const needed = new Set(), todo = [];
  const mark = b => { if (!needed.has(b)) { needed.add(b); todo.push(b); } };
  for (const [b, m] of info.mentions) if (m.needsOld) mark(b);
  while (todo.length) {
    for (const p of todo.pop().preds) if (!info.mentions.has(p) || info.mentions.get(p).needsOld) mark(p);
  }
  return needed;
}

function collect(f, loops) {
  for (const l of loops) l.extra = new Set();
  if (!loops.length) return [];
  const cuts = [];
  for (const [, info] of capturedInLoops(f)) {
    if (!info.captures.size || !info.starts.size) continue;
    let needed = null;
    const around = new Set();
    for (const b of info.starts) for (let l = b.loop; l; l = l.parent) around.add(l);
    for (const loop of around) {
      if (![...info.captures].some(b => inside(b, loop))) continue;
      if (!needed && [...info.mentions.keys()].every(b => inside(b, loop))) continue;
      needed = needed || neededAt(info);
      if (needed.has(loop.header)) continue; // one variable for all iterations
      for (const b of needed) {
        if (inside(b, loop)) continue;
        loop.extra.add(b);
        const m = info.mentions.get(b);
        if (m && !successors(b.term).some(s => needed.has(s))) cuts.push({ b, at: m.last });
      }
    }
  }
  return cuts;
}

/** Copies the extra code of a loop that other code leads to as well. Returns whether there was any. */
function separate(f, loops) {
  for (const l of loops) {
    const isWithin = b => inside(b, l) || l.extra.has(b), shared = new Set(), todo = [];
    const share = b => { if (!shared.has(b)) { shared.add(b); todo.push(b); } };
    for (const b of l.extra) if (b.preds.some(p => !isWithin(p))) share(b);
    if (!shared.size) continue;
    while (todo.length) for (const s of successors(todo.pop().term)) if (l.extra.has(s)) share(s);

    const copies = new Map();
    for (const b of shared) {
      const c = f.newBlock(b.pc);
      c.stmts = b.stmts.map(cloneStmt);
      c.term = cloneTerm(b.term);
      copies.set(b, c);
    }
    const within = [...copies.values(), ...f.blocks.filter(b => isWithin(b) && !shared.has(b))];
    for (const b of within) for (const [from, to] of copies) retarget(b.term, from, to);
    return true;
  }
  return false;
}

/**
 * Needs recount(), order(), dominators(). Splits blocks where the last such variable ends, then sets `extra` of all loops.
 * @param refresh recomputes the variables after blocks were copied
 */
function findEscapes(f, refresh) {
  let loops = escapesOf(f);
  for (let i = 0; i < MAX_ROUNDS && separate(f, loops); i++) {
    refresh();
    loops = escapesOf(f);
  }
  return loops;
}

function escapesOf(f) {
  let { loops } = findLoops(f);
  const cuts = collect(f, loops), last = new Map();
  for (const { b, at } of cuts) last.set(b, Math.max(at, last.get(b) || 0));
  let changed = false;
  for (const [b, at] of last) {
    if (at >= b.stmts.length) continue; // the terminator needs it, or nothing is left to cut off
    const rest = f.newBlock(b.pc);
    rest.stmts = b.stmts.splice(at);
    rest.term = b.term;
    b.term = { t: 'goto', to: rest };
    changed = true;
  }
  if (changed) {
    order(f);
    dominators(f);
    ({ loops } = findLoops(f));
    collect(f, loops);
  }
  return loops;
}

module.exports = { findEscapes };

'use strict';
// Order, predecessors, dominators and loops of a control flow graph. Everything is recomputed from the terminators on demand.
const { successors } = require('./code');

/**
 * Drops unreachable blocks, sorts f.blocks in reverse postorder (the first arm of a branch in front of the second one), numbers them
 * (b.n) and sets b.preds, where a predecessor that jumps to b with both arms is listed once.
 */
function order(f) {
  const done = new Set([f.entry]), post = [], stack = [];
  const enter = b => stack.push({ b, next: successors(b.term) });
  enter(f.entry);
  while (stack.length) {
    const top = stack[stack.length - 1], s = top.next.pop();
    if (s === undefined) { post.push(top.b); stack.pop(); } else if (!done.has(s)) { done.add(s); enter(s); }
  }
  f.blocks = post.reverse();
  f.blocks.forEach((b, i) => { b.n = i; b.preds = []; });
  for (const b of f.blocks) {
    const [x, y] = successors(b.term);
    if (x) x.preds.push(b);
    if (y && y !== x) y.preds.push(b);
  }
  return f.blocks;
}

/** Sets b.idom (null for the entry) and b.kids for blocks in reverse postorder. Algorithm: Cooper, Harvey, Kennedy. */
function dominators(f) {
  const { blocks } = f, idom = new Int32Array(blocks.length).fill(-1);
  idom[0] = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let n = 1; n < blocks.length; n++) {
      let best = -1;
      for (const p of blocks[n].preds) {
        if (idom[p.n] < 0) continue;
        if (best < 0) { best = p.n; continue; }
        let a = best, b = p.n;
        while (a !== b) if (a > b) a = idom[a]; else b = idom[b];
        best = a;
      }
      if (idom[n] !== best) { idom[n] = best; changed = true; }
    }
  }
  for (const b of blocks) b.kids = [];
  // intervals of a walk through the tree answer "does a dominate b" in constant time
  for (const b of blocks) {
    b.idom = b.n ? blocks[idom[b.n]] : null;
    if (b.idom) b.idom.kids.push(b);
  }
  let clock = 0;
  const stack = blocks.length ? [[blocks[0], 0]] : [];
  while (stack.length) {
    const top = stack[stack.length - 1], [b, i] = top;
    if (i === 0) b.in = clock++;
    if (i < b.kids.length) { top[1]++; stack.push([b.kids[i], 0]); } else { b.out = clock++; stack.pop(); }
  }
}

const dominates = (a, b) => a.in <= b.in && b.out <= a.out;

class Loop {
  constructor(header) {
    this.header = header;
    this.latches = []; // blocks that jump back to the header
    this.parent = null;
    this.exits = []; // { from, to } edges that leave the loop
    this.size = 0; // blocks, those of inner loops included
  }
}

/** Is block b part of the loop? */
function inside(b, loop) {
  for (let l = b.loop; l; l = l.parent) if (l === loop) return true;
  return false;
}

/**
 * Natural loops; needs order() and dominators(). Sets b.loop to the innermost loop around b.
 * @returns {{loops: Loop[], irreducible: {from, to}[]}} outer loops first; irreducible = backward jumps into the middle of a loop
 */
function findLoops(f) {
  const { blocks } = f, byHeader = new Map(), irreducible = [];
  for (const b of blocks) b.loop = null;
  for (const b of blocks) {
    for (const s of new Set(successors(b.term))) {
      if (s.n > b.n) continue;
      if (!dominates(s, b)) { irreducible.push({ from: b, to: s }); continue; }
      if (!byHeader.has(s)) byHeader.set(s, new Loop(s));
      byHeader.get(s).latches.push(b);
    }
  }
  // inner loops first: a finished loop is walked through by its header alone
  const loops = [...byHeader.values()].sort((a, b) => b.header.n - a.header.n);
  const outermost = l => { while (l.parent) l = l.parent; return l; };
  for (const loop of loops) {
    const todo = [...loop.latches];
    while (todo.length) {
      const b = todo.pop();
      if (b.loop) {
        const inner = outermost(b.loop);
        if (inner === loop) continue;
        inner.parent = loop;
        todo.push(...inner.header.preds.filter(p => !inside(p, inner)));
      } else {
        b.loop = loop;
        if (b !== loop.header) todo.push(...b.preds);
      }
    }
  }
  for (const b of blocks) {
    for (let l = b.loop; l; l = l.parent) l.size++;
    for (const s of new Set(successors(b.term))) for (let l = b.loop; l && !inside(s, l); l = l.parent) l.exits.push({ from: b, to: s });
  }
  return { loops: loops.reverse(), irreducible };
}

module.exports = { order, dominators, dominates, findLoops, inside, Loop };

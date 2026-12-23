'use strict';
/*
 * Loops with several entries cannot be written with structured statements. Their entries are numbered, every jump to one of them
 * sets a selector variable and goes to a new block that branches on it: afterwards that block is the only entry.
 */
const { order, dominators, findLoops } = require('./graph');
const { successors, retarget, use } = require('./code');

const num = v => ({ t: 'num', v });

/** Strongly connected components with more than one block, looking only at blocks in `members`. Tarjan, without recursion. */
function components(members) {
  const index = new Map(), low = new Map(), open = new Set(), path = [], out = [];
  for (const root of members) {
    if (index.has(root)) continue;
    const work = [];
    const enter = b => {
      index.set(b, index.size);
      low.set(b, index.get(b));
      path.push(b);
      open.add(b);
      work.push({ b, next: successors(b.term).filter(s => members.has(s)) });
    };
    enter(root);
    while (work.length) {
      const { b, next } = work[work.length - 1], s = next.pop();
      if (s !== undefined) {
        if (!index.has(s)) enter(s);
        else if (open.has(s)) low.set(b, Math.min(low.get(b), index.get(s)));
        continue;
      }
      work.pop();
      if (work.length) { const up = work[work.length - 1].b; low.set(up, Math.min(low.get(up), low.get(b))); }
      if (low.get(b) !== index.get(b)) continue;
      const component = new Set();
      let x;
      do { x = path.pop(); open.delete(x); component.add(x); } while (x !== b);
      if (component.size > 1) out.push(component);
    }
  }
  return out;
}

function addSelector(f, component, entries) {
  const x = f.newVar('entry'), targets = [...entries], own = new Set();
  let test = targets[targets.length - 1];
  for (let i = targets.length - 2; i >= 0; i--) {
    const b = f.newBlock();
    b.term = { t: 'if', c: { t: 'bin', op: '==', l: use(x), r: num(i + 1) }, a: targets[i], b: test };
    own.add(b);
    test = b;
  }
  // jumps from outside and from inside of the loop must not share a block, or that block would be another way in
  const blocks = f.blocks.filter(b => !own.has(b));
  targets.forEach((entry, i) => {
    const via = isInside => {
      const b = f.newBlock();
      b.stmts.push({ t: 'set', x, e: num(i + 1) });
      b.term = { t: 'goto', to: test };
      for (const p of blocks) if (component.has(p) === isInside) retarget(p.term, entry, b);
      return b;
    };
    const outer = via(false);
    if (f.entry === entry) f.entry = outer;
    component.add(via(true));
  });
}

function splitIrreducible(f) {
  order(f);
  dominators(f);
  if (!findLoops(f).irreducible.length) return false;
  const todo = [new Set(f.blocks)];
  while (todo.length) {
    for (const c of components(todo.pop())) {
      const entries = new Set(c.has(f.entry) ? [f.entry] : []);
      for (const p of f.blocks) if (!c.has(p)) for (const s of successors(p.term)) if (c.has(s)) entries.add(s);
      // the only way in is not part of what is left to check
      if (entries.size > 1) addSelector(f, c, entries);
      else for (const b of entries) c.delete(b);
      todo.push(c);
    }
  }
  order(f);
  dominators(f);
  return true;
}

module.exports = { splitIrreducible };

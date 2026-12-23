'use strict';
/*
 * Merges copies of code. The evaluator visits a piece of bytecode once for every state of the VM it can tell apart, and each visit
 * gives a block of its own. Blocks are the same if they come from the same position, do the same and go on in the same way; code that
 * merely looks alike was written twice in the source and stays.
 *
 * Temporaries have different names in every copy, so they are compared by the place where they are assigned.
 */
const { order } = require('./graph');
const { successors, retarget, visit, eachTop, eachPlace, eachDef, eachVarOf } = require('./code');

/** Appends a description of e to out that is equal for equal expressions. name(x) is the text for a variable. */
function describe(e, name, out) {
  out.push(e.t);
  switch (e.t) {
    case 'num': out.push(Object.is(e.v, -0) ? '-0' : e.i64 || String(e.v), e.fl ? 'float' : ''); break;
    case 'str': case 'global': out.push(JSON.stringify(e.v)); break;
    case 'v': case 'many': case 'count': out.push(name(e.x)); break;
    case 'up': case 'arg': out.push(e.i); break;
    case 'vararg': case 'nargs': out.push(e.skip); break;
    case 'bin': case 'un': out.push(e.op); break;
    case 'method': out.push(e.name); break;
    case 'table': for (const x of e.it) out.push(x.k ? '=' : ','); break;
    case 'closure': out.push(e.fn, e.ups.map(u => (u.x ? name(u.x) : u.i ? `up${u.i}` : 'value')).join()); break;
  }
  out.push('(');
  eachPlace(e, (h, k) => describe(h[k], name, out));
  out.push(')');
}

/** Text of a statement or terminator that is equal for equal ones; the blocks a terminator leads to are not part of it. */
function describeNode(s, name) {
  const out = [s.t];
  if (s.xs) out.push(s.xs.map(x => (x ? '' : '_')).join()); // which of the values are used
  eachDef(s, x => out.push(name(x)));
  if (s.t === 'close') out.push(name(s.x));
  for (const k of ['i', 'start', 'msg']) if (s[k] !== undefined) out.push(s[k]);
  if (s.t === 'setglobal') out.push(s.v);
  eachTop(s, (h, k) => describe(h[k], name, out));
  return out.join(' ');
}

const describeBlock = (b, name) => [b.pc, ...[...b.stmts, b.term].map(s => describeNode(s, name))].join(' ; ');

/** Temporaries with a single assignment -> { b: its block, at: position in the block, users: blocks that read it }. */
function temporaries(f) {
  const found = new Map(), many = new Set();
  for (const b of f.blocks) {
    let at = 0;
    for (const s of b.stmts) {
      eachDef(s, x => {
        at++;
        if (/^[rp]\d/.test(x.origin)) return;
        if (found.has(x)) many.add(x); else found.set(x, { b, at, users: new Set() });
      });
    }
  }
  for (const x of many) found.delete(x);
  for (const b of f.blocks) {
    const look = e => eachVarOf(e, x => { if (found.has(x) && found.get(x).b !== b) found.get(x).users.add(b); });
    for (const s of b.stmts) visit(s, look);
    visit(b.term, look);
  }
  return found;
}

// blocks at whose start a temporary is needed
function liveAt({ b, users }) {
  const live = new Set(users), todo = [...users];
  while (todo.length) for (const p of todo.pop().preds) if (p !== b && !live.has(p)) { live.add(p); todo.push(p); }
  return live;
}

/** Names that are equal for the same temporary in copies of a block, as long as two of them are never needed at the same time. */
function canonicalNames(temps, copied) {
  const groups = new Map(), names = new Map();
  for (const [x, t] of temps) {
    if (!copied.has(t.b)) continue;
    const key = `${t.b.pc}#${t.at}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([x, t]);
  }
  for (const [key, list] of groups) {
    const homes = new Set(list.map(([, t]) => t.b));
    const isClear = list.every(([, t]) => !t.users.size || ![...liveAt(t)].some(b => homes.has(b) && b !== t.b));
    if (isClear) for (const [x] of list) names.set(x, key);
  }
  return names;
}

/** Splits classes of equal blocks until all members of a class also go on with the same classes. Returns block -> class number. */
function partition(blocks, text) {
  const classOf = new Map(), classes = [], byText = new Map();
  for (const b of blocks) {
    const t = text(b);
    if (!byText.has(t)) { byText.set(t, classes.length); classes.push([]); }
    classOf.set(b, byText.get(t));
    classes[byText.get(t)].push(b);
  }
  const waiting = new Set(classes.keys());
  for (const c of waiting) { // a set visits what is added on the way
    waiting.delete(c);
    if (classes[c].length < 2) continue;
    const groups = new Map();
    for (const b of classes[c]) {
      const key = successors(b.term).map(s => classOf.get(s)).join();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    }
    if (groups.size < 2) continue;
    const parts = [...groups.values()].sort((x, y) => y.length - x.length);
    classes[c] = parts[0];
    for (const part of parts.slice(1)) {
      for (const b of part) classOf.set(b, classes.length);
      classes.push(part);
      for (const b of part) for (const p of b.preds) waiting.add(classOf.get(p));
    }
  }
  return classOf;
}

/** Needs nothing, leaves the blocks in order(). Returns whether blocks were merged. */
function mergeCopies(f) {
  order(f);
  const byPc = new Map();
  for (const b of f.blocks) if (b.pc !== null) byPc.set(b.pc, (byPc.get(b.pc) || []).concat([b]));
  const copied = new Set([...byPc.values()].filter(l => l.length > 1).flat());
  if (!copied.size) return false;
  const temps = temporaries(f), names = canonicalNames(temps, copied);
  const name = x => names.get(x) || (/^[rp]\d/.test(x.origin) ? x.origin : `${x.origin}/${x.id}`);
  const classOf = partition(f.blocks, b => (copied.has(b) ? describeBlock(b, name) : b.n));

  const first = new Map(), renamed = new Map();
  for (const b of f.blocks) {
    const c = classOf.get(b);
    if (!first.has(c)) { first.set(c, b); continue; }
    // the temporaries of the copy become those of the block that stays
    const kept = [], own = [];
    for (const s of first.get(c).stmts) eachDef(s, x => kept.push(x));
    for (const s of b.stmts) eachDef(s, x => own.push(x));
    own.forEach((x, i) => { if (x !== kept[i]) renamed.set(x, kept[i]); });
  }
  if (first.size === f.blocks.length) return false;
  for (const b of f.blocks) for (const s of new Set(successors(b.term))) retarget(b.term, s, first.get(classOf.get(s)));
  f.entry = first.get(classOf.get(f.entry));
  order(f);
  if (renamed.size) {
    const rename = e => eachVarOf(e, (x, h) => { if (renamed.has(x)) h.x = renamed.get(x); });
    for (const b of f.blocks) {
      for (const s of b.stmts) visit(s, rename);
      visit(b.term, rename);
    }
  }
  return true;
}

module.exports = { mergeCopies, describeNode };

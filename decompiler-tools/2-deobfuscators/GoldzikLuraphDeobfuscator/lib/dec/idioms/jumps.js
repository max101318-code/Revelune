'use strict';
/*
 * "goto continue" for the dialects without a continue statement:
 *
 *   for ... do                                      for ... do
 *       if c then goto continue end        <->          if c then continue end
 *       ...                                             ...
 *       ::continue::                                end
 *   end
 *
 * The other passes only know "continue"; it is written as goto again at the very end. Functions with other labels are left alone by
 * the passes that move statements.
 */
const { eachBody, declared, walk } = require('../scope');

const LOOPS = new Set(['while', 'repeat', 'fornum', 'forin']);

/** goto to the end of the innermost loop -> continue */
function fromGoto(main) {
  if (!main.body.length) return;
  forEveryFunction(main, f => {
    const uses = new Map(); // label -> number of gotos in the function
    walkOwn(f.body, s => { if (s.t === 'goto') uses.set(s.n, (uses.get(s.n) || 0) + 1); });
    if (uses.size) walkOwn(f.body, s => { if (LOOPS.has(s.t)) convert(s.body || s.b, uses); });
  });
}

function convert(body, uses) {
  let end = body.length;
  while (end && (body[end - 1].t === 'comment' || body[end - 1].t === 'label')) end--;
  const labels = new Set(body.slice(end).filter(s => s.t === 'label').map(s => s.n));
  if (!labels.size) return;
  const found = new Map();
  const change = list => list.forEach((s, i) => {
    if (s.t === 'goto' && labels.has(s.n)) {
      list[i] = { t: 'continue', p: s.p };
      found.set(s.n, (found.get(s.n) || 0) + 1);
    } else if (!LOOPS.has(s.t)) eachBody(s, change);
  });
  change(body);
  for (const n of labels) {
    if ((found.get(n) || 0) !== (uses.get(n) || 0)) continue; // a nested loop jumps there, too
    body.splice(body.findIndex((s, i) => i >= end && s.t === 'label' && s.n === n), 1);
  }
}

/** continue -> goto */
function toGoto(main) {
  forEveryFunction(main, f => walkOwn(f.body, s => {
    if (!LOOPS.has(s.t)) return;
    const list = s.body || s.b;
    if (!replace(list)) return;
    if (s.t === 'repeat') wrap(s);
    else list.push({ t: 'label', n: 'continue' });
  }));
}

function replace(list) {
  let any = false;
  list.forEach((s, i) => {
    if (s.t === 'continue') {
      list[i] = { t: 'goto', p: s.p, n: 'continue' };
      any = true;
    } else if (!LOOPS.has(s.t)) eachBody(s, b => { any = replace(b) || any; });
  });
  return any;
}

// The condition behind "until" still belongs to the block, so a label in front of it is not at the block's end: jumping there would enter
// the scope of the body's variables. They get a block of their own; the ones the condition needs are declared in front of it.
function wrap(s) {
  const needed = new Set();
  walk([{ t: 'return', r: [s.c] }], { expr: e => { if (e.t === 'local_') needed.add(e.b); } });
  const outside = s.b.flatMap(declared).filter(b => needed.has(b));
  const body = s.b.map(x => {
    if (!outside.length || !declared(x).some(b => outside.includes(b))) return x;
    if (x.t === 'localfunc') return { t: 'assign', p: x.p, l: [{ t: 'local_', b: x.b }], r: [x.f] };
    const own = x.vs.filter(b => !outside.includes(b));
    const set = { t: 'assign', p: x.p, l: x.vs.map(b => ({ t: 'local_', b })), r: x.r.length ? x.r : [{ t: 'nil' }] };
    return own.length ? [{ t: 'local', vs: own, r: [] }, set] : set;
  }).flat();
  body.push({ t: 'label', n: 'continue' });
  s.b = [{ t: 'do', b: body }];
  if (outside.length) s.b.unshift({ t: 'local', vs: outside, r: [] });
}

function forEveryFunction(main, f) {
  f(main);
  walk(main.body, { func: f });
}

// Statements of one function, inner blocks before the blocks around them.
function walkOwn(list, f) {
  for (const s of list) {
    eachBody(s, b => walkOwn(b, f));
    f(s);
  }
}

module.exports = { fromGoto, toGoto };

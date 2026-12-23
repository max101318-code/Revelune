'use strict';
/*
 * Last step for one function: the statements structure.js wrote, in the form people write them. `while true do if c then break end`
 * becomes `while not c do`, a test at the end becomes `repeat ... until`, a branch that is alone in an `else` becomes `elseif`, a function
 * that calls itself becomes `local function`, and the `return` at the very end of the function goes.
 */
const A = require('./ast');

const OPPOSITE = { '==': '~=', '~=': '==' };
const TURNED = { '<': '>=', '>=': '<', '>': '<=', '<=': '>' }; // of comparisons that are marked isTurned, see conditions.js
const isNot = e => e.t === 'un' && e.op === 'not';
const isLogic = e => e.t === 'bin' && (e.op === 'and' || e.op === 'or');

const isOrdering = e => e.t === 'bin' && TURNED[e.op] !== undefined && !e.isTurned;
// Is `not a or not b` better than `not (a and b)`? Yes, unless an operand would become `not (x < y)`.
const isEasy = e => (isLogic(e) ? isEasy(e.l) && isEasy(e.r) : !isOrdering(e));
// Is the opposite of e the simpler condition?
const isNegative = e => isNot(e) || (e.t === 'bin' && e.op === '~=') || (isLogic(e) && isNegative(e.l) && isNegative(e.r));

/** Condition that is true when e is not. Comparisons with an order have no opposite, because of NaN. */
function negate(e) {
  if (isNot(e)) return e.e.t === 'paren' ? e.e.e : e.e;
  if (e.t === 'true') return A.FALSE();
  if (e.t === 'false') return A.TRUE();
  if (e.t === 'bin' && OPPOSITE[e.op]) return A.bin(OPPOSITE[e.op], e.l, e.r);
  if (e.t === 'bin' && e.isTurned) return A.bin(TURNED[e.op], e.l, e.r);
  if (isLogic(e) && isEasy(e)) return A.bin(e.op === 'and' ? 'or' : 'and', negate(e.l), negate(e.r));
  return A.un('not', e);
}

/** Does a `continue` below belong to the loop around the list? */
function continues(list) {
  return list.some(s => {
    if (s.t === 'continue') return true;
    if (s.t === 'do') return continues(s.b);
    return s.t === 'if' && (s.cl.some(c => continues(c.b)) || (s.els !== null && continues(s.els)));
  });
}

// `if c then break end` -> its only clause
function exitTest(s) {
  if (!s || s.t !== 'if' || s.els || s.cl.length !== 1) return null;
  const [clause] = s.cl;
  return clause.b.length === 1 && clause.b[0].t === 'break' ? clause : null;
}

function loop(s) {
  if (s.c.t !== 'true') return s;
  const first = exitTest(s.b[0]);
  if (first && !first.asWritten) return { ...s, c: negate(first.c), b: s.b.slice(1) };
  const last = exitTest(s.b[s.b.length - 1]);
  if (last && !continues(s.b)) return A.sRepeat(s.b.slice(0, -1), last.c);
  return s;
}

function branch(s) {
  const cl = s.cl.map(clause => ({ ...clause }));
  let { els } = s;
  if (els && !els.length) els = null;
  // `if not c then A else B end`
  if (els && cl.length === 1 && !cl[0].asWritten && isNegative(cl[0].c)) {
    [cl[0].b, els] = [els, cl[0].b];
    cl[0].c = negate(cl[0].c);
  }
  if (els && els.length === 1 && els[0].t === 'if') {
    cl.push(...els[0].cl);
    ({ els } = els[0]);
  }
  return A.sIf(cl, els && els.length ? els : null);
}

// `local f = nil; f = function() ... f ... end` -> `local function f`, and no `= nil` in declarations
function declarations(list) {
  let used = 0;
  for (const s of list) {
    const last = used ? list[used - 1] : null;
    if (s.t === 'local' && s.r.length === 1 && s.r[0].t === 'nil') s.r = [];
    const isFunction = s.t === 'assign' && s.r.length === 1 && s.r[0].t === 'func' && s.l[0].t === 'local_';
    if (isFunction && last && last.t === 'local' && last.vs.length === 1 && !last.r.length && last.vs[0] === s.l[0].b) {
      last.vs[0].def = s.r[0];
      list[used - 1] = A.sLocalFunc(last.vs[0], s.r[0]);
    } else list[used++] = s;
  }
  list.length = used;
}

function statements(list) {
  declarations(list);
  list.forEach((s, i) => {
    switch (s.t) {
      case 'do': case 'repeat': statements(s.b); return;
      case 'fornum': case 'forin': statements(s.body); return;
      case 'while': statements(s.b); list[i] = loop(s); return;
      case 'if':
        for (const c of s.cl) statements(c.b);
        if (s.els) statements(s.els);
        list[i] = branch(s);
    }
  });
}

// `return` without values in front of the end of the function
function dropReturn(list) {
  const last = list[list.length - 1];
  if (!last) return;
  if (last.t === 'return' && !last.r.length) { list.pop(); dropReturn(list); return; }
  if (last.t !== 'if') return;
  const ends = b => b.length && b[b.length - 1].t === 'return' && !b[b.length - 1].r.length;
  // a guard with nothing but `return` stays one
  if (last.cl.length === 1 && !last.els && ends(last.cl[0].b) && last.cl[0].b.length === 1) return;
  for (const c of last.cl) dropReturn(c.b);
  if (last.els) { dropReturn(last.els); if (!last.els.length) last.els = null; }
}

/** @param {object[]} body statements of a function, changed in place; functions inside are left alone */
function polish(body) {
  dropReturn(body);
  statements(body);
}

module.exports = { polish, negate };

'use strict';
// Walking over the syntax tree of interpreter code.

const LOOPS = new Set(['while', 'repeat', 'fornum', 'forin']);
const strip = e => { while (e && e.t === 'paren') e = e.e; return e; };
// truth of a literal; loop conditions are sometimes written as `while ""` or `until nil`
const constTruth = e => {
  switch (strip(e).t) {
    case 'true': case 'num': case 'str': case 'table': case 'func': return true;
    case 'false': case 'nil': return false;
  }
  return undefined;
};
const INFINITE = s => (s.t === 'while' && constTruth(s.c) === true) || (s.t === 'repeat' && constTruth(s.c) === false);

function subBlocks(s) {
  switch (s.t) {
    case 'do': case 'while': case 'repeat': return [s.b];
    case 'fornum': case 'forin': return [s.body];
    case 'if': return s.els ? [...s.cl.map(c => c.b), s.els] : s.cl.map(c => c.b);
  }
  return [];
}

function subExprs(s) {
  switch (s.t) {
    case 'local': case 'return': return s.r;
    case 'assign': return [...s.l, ...s.r];
    case 'compound': return [s.l, s.r];
    case 'call': return [s.e];
    case 'while': case 'repeat': return [s.c];
    case 'fornum': return s.c ? [s.a, s.b, s.c] : [s.a, s.b];
    case 'forin': return s.ex;
    case 'if': return s.cl.map(c => c.c);
    case 'localfunc': return [s.f];
  }
  return [];
}

function eachExpr(e, f) {
  if (!e) return;
  f(e);
  switch (e.t) {
    case 'index': eachExpr(e.o, f); eachExpr(e.k, f); break;
    case 'call': eachExpr(e.f, f); for (const x of e.a) eachExpr(x, f); break;
    case 'method': eachExpr(e.o, f); for (const x of e.a) eachExpr(x, f); break;
    case 'bin': eachExpr(e.l, f); eachExpr(e.r, f); break;
    case 'un': case 'paren': eachExpr(e.e, f); break;
    case 'table': for (const x of e.it) { eachExpr(x.k, f); eachExpr(x.v, f); } break;
    case 'ifexp': eachExpr(e.c, f); eachExpr(e.a, f); eachExpr(e.b, f); break;
  }
}

// all statements, including the bodies of nested function literals when `deep`
function eachStat(list, f, deep) {
  for (const s of list) {
    f(s);
    for (const b of subBlocks(s)) eachStat(b, f, deep);
    if (deep) for (const e of subExprs(s)) eachExpr(e, x => { if (x.t === 'func') eachStat(x.body, f, true); });
  }
}

// `local ok, a, b = pcall(function(...) <dispatch loop> end, ...)`: the function runs in place
function inlineCall(s) {
  if (s.t !== 'local' && s.t !== 'assign' && s.t !== 'return') return null;
  const c = s.r.length === 1 ? strip(s.r[0]) : null;
  return c && c.t === 'call' && c.a.length && c.a[0].t === 'func' ? c : null;
}

module.exports = { LOOPS, INFINITE, strip, constTruth, subBlocks, subExprs, eachExpr, eachStat, inlineCall };

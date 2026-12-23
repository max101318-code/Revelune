'use strict';
// Shared helpers of the readability passes (names, idioms, cleanup): traversal of the AST made by lang/parser.js,
// facts about local variables, and what evaluating an expression can do.

const isNode = x => x !== null && typeof x === 'object' && typeof x.t === 'string';
const isBinding = x => x !== null && typeof x === 'object' && x.t === undefined && typeof x.name === 'string' && 'id' in x;

// ---- traversal -------------------------------------------------------------------------------------------------

// Direct sub-expressions in evaluation order. A function is a leaf here: its body runs later.
function eachSub(e, f) {
  switch (e.t) {
    case 'nil': case 'true': case 'false': case 'num': case 'str': case 'vararg':
    case 'local_': case 'global': case 'raw': case 'func': return;
    case 'index': f(e.o, 'o'); f(e.k, 'k'); return;
    case 'call': f(e.f, 'f'); for (const x of e.a) f(x, 'a'); return;
    case 'method': f(e.o, 'o'); for (const x of e.a) f(x, 'a'); return;
    case 'bin': f(e.l, 'l'); f(e.r, 'r'); return;
    case 'un': case 'paren': f(e.e, 'e'); return;
    case 'ifexp': f(e.c, 'c'); f(e.a, 'a'); f(e.b, 'b'); return;
    case 'table': for (const x of e.it) { if (x.k) f(x.k, 'k'); f(x.v, 'v'); } return;
    default: // node kinds added to the parser later (interpolated strings, ...)
      for (const key of Object.keys(e)) {
        const v = e[key];
        if (isNode(v)) f(v, key); else if (Array.isArray(v)) for (const x of v) if (isNode(x)) f(x, key);
      }
  }
}

function mapSub(e, f) {
  switch (e.t) {
    case 'nil': case 'true': case 'false': case 'num': case 'str': case 'vararg':
    case 'local_': case 'global': case 'raw': case 'func': return e;
    case 'index': e.o = f(e.o); e.k = f(e.k); return e;
    case 'call': e.f = f(e.f); mapList(e.a, f); return e;
    case 'method': e.o = f(e.o); mapList(e.a, f); return e;
    case 'bin': e.l = f(e.l); e.r = f(e.r); return e;
    case 'un': case 'paren': e.e = f(e.e); return e;
    case 'ifexp': e.c = f(e.c); e.a = f(e.a); e.b = f(e.b); return e;
    case 'table': for (const x of e.it) { if (x.k) x.k = f(x.k); x.v = f(x.v); } return e;
    default:
      for (const key of Object.keys(e)) {
        const v = e[key];
        if (isNode(v)) e[key] = f(v); else if (Array.isArray(v)) v.forEach((x, i) => { if (isNode(x)) v[i] = f(x); });
      }
      return e;
  }
}
function mapList(a, f) { for (let i = 0; i < a.length; i++) a[i] = f(a[i]); }

// Expressions evaluated by the statement itself, in evaluation order (assignment targets first, as all Lua compilers do).
function eachExpr(s, f) {
  switch (s.t) {
    case 'local': case 'return': for (const x of s.r) f(x, 'r'); return;
    case 'localfunc': f(s.f, 'f'); return;
    case 'assign': for (const x of s.l) f(x, 'l'); for (const x of s.r) f(x, 'r'); return;
    case 'compound': f(s.l, 'l'); f(s.r, 'r'); return;
    case 'call': f(s.e, 'e'); return;
    case 'while': case 'repeat': f(s.c, 'c'); return;
    case 'if': for (const c of s.cl) f(c.c, 'c'); return;
    case 'fornum': f(s.a, 'a'); f(s.b, 'b'); if (s.c) f(s.c, 'c'); return;
    case 'forin': for (const x of s.ex) f(x, 'ex'); return;
    case 'do': case 'break': case 'continue': case 'goto': case 'label': case 'comment': case 'rawst': case 'blank': return;
    default:
      for (const key of Object.keys(s)) {
        const v = s[key];
        if (isNode(v) && !isStat(v)) f(v, key); else if (Array.isArray(v)) for (const x of v) if (isNode(x) && !isStat(x)) f(x, key);
      }
  }
}

function mapExpr(s, f) {
  switch (s.t) {
    case 'local': case 'return': mapList(s.r, f); return;
    case 'localfunc': s.f = f(s.f); return;
    case 'assign': mapList(s.l, f); mapList(s.r, f); return;
    case 'compound': s.l = f(s.l); s.r = f(s.r); return;
    case 'call': s.e = f(s.e); return;
    case 'while': case 'repeat': s.c = f(s.c); return;
    case 'if': for (const c of s.cl) c.c = f(c.c); return;
    case 'fornum': s.a = f(s.a); s.b = f(s.b); if (s.c) s.c = f(s.c); return;
    case 'forin': mapList(s.ex, f); return;
    case 'do': case 'break': case 'continue': case 'goto': case 'label': case 'comment': case 'rawst': case 'blank': return;
    default:
      for (const key of Object.keys(s)) {
        const v = s[key];
        if (isNode(v) && !isStat(v)) s[key] = f(v);
        else if (Array.isArray(v)) v.forEach((x, i) => { if (isNode(x) && !isStat(x)) v[i] = f(x); });
      }
  }
}

const STATS = new Set(['local', 'localfunc', 'assign', 'compound', 'do', 'while', 'repeat', 'if', 'fornum', 'forin', 'return', 'break',
  'continue', 'goto', 'label', 'comment', 'rawst', 'blank', 'defer']);
const isStat = n => STATS.has(n.t) || (n.t === 'call' && n.e !== undefined);

// Nested blocks of a statement: f(list, role), role is 'do', 'branch', 'loop' or 'repeat' (whose condition sees the body's locals).
function eachBody(s, f) {
  switch (s.t) {
    case 'do': f(s.b, 'do'); return;
    case 'while': f(s.b, 'loop'); return;
    case 'repeat': f(s.b, 'repeat'); return;
    case 'if': for (const c of s.cl) f(c.b, 'branch'); if (s.els) f(s.els, 'branch'); return;
    case 'fornum': case 'forin': f(s.body, 'loop'); return;
    case 'local': case 'localfunc': case 'assign': case 'compound': case 'call': case 'return': case 'break': case 'continue':
    case 'goto': case 'label': case 'comment': case 'rawst': case 'blank': return;
    default: for (const key of Object.keys(s)) if (Array.isArray(s[key]) && s[key].length && isNode(s[key][0]) && isStat(s[key][0])) f(s[key], 'do');
  }
}

function mapBodies(s, f) {
  switch (s.t) {
    case 'do': case 'while': case 'repeat': s.b = f(s.b, s.t === 'do' ? 'do' : s.t === 'while' ? 'loop' : 'repeat'); return;
    case 'if': for (const c of s.cl) c.b = f(c.b, 'branch'); if (s.els) s.els = f(s.els, 'branch'); return;
    case 'fornum': case 'forin': s.body = f(s.body, 'loop'); return;
    case 'local': case 'localfunc': case 'assign': case 'compound': case 'call': case 'return': case 'break': case 'continue':
    case 'goto': case 'label': case 'comment': case 'rawst': case 'blank': return;
    default: for (const key of Object.keys(s)) if (Array.isArray(s[key]) && s[key].length && isNode(s[key][0]) && isStat(s[key][0])) s[key] = f(s[key], 'do');
  }
}

// Variables declared by a statement in the block it stands in / in its own body.
const declared = s => s.t === 'local' ? s.vs : s.t === 'localfunc' ? [s.b] : [];
const loopVars = s => s.t === 'fornum' ? [s.v] : s.t === 'forin' ? s.vs : [];

// Every expression below e (e included), function bodies excluded.
function deepExpr(e, f) { f(e); eachSub(e, x => deepExpr(x, f)); }

// Everything: h.stat(s), h.expr(e), h.func(f), h.block(list) are called before the children are visited.
function walk(list, h) {
  const expr = e => {
    if (h.expr) h.expr(e);
    if (e.t === 'func') { if (h.func) h.func(e); walk(e.body, h); return; }
    eachSub(e, expr);
  };
  if (h.block) h.block(list);
  for (const s of list) {
    if (h.stat) h.stat(s);
    eachExpr(s, expr);
    eachBody(s, b => walk(b, h));
  }
}

// Gives every place in the tree a node of its own: the passes change nodes in place.
function unshare(main) {
  const seen = new Set();
  const expr = e => {
    if (seen.has(e)) e = e.t === 'func' ? duplicate(e) : copyNode(e);
    seen.add(e);
    if (e.t === 'func') list(e.body);
    else mapSub(e, expr);
    return e;
  };
  const list = b => {
    b.forEach((s, i) => {
      if (seen.has(s)) s = b[i] = duplicate(s);
      seen.add(s);
      mapExpr(s, expr);
      eachBody(s, list);
    });
  };
  list(main.body);
}

// One node with its own lists; the children are still the old ones.
function copyNode(e) {
  const r = { ...e };
  if (r.t === 'table') r.it = e.it.map(x => ({ ...x }));
  else for (const key of Object.keys(r)) if (Array.isArray(r[key])) r[key] = r[key].slice();
  return r;
}

// A copy of a function or statement with variables of its own.
function duplicate(node) {
  const own = new Map();
  const add = b => own.set(b, { ...b });
  const stat = s => { declared(s).forEach(add); loopVars(s).forEach(add); };
  const func = f => f.params.forEach(add);
  if (node.t === 'func') { func(node); walk(node.body, { stat, func }); } else walk([node], { stat, func });
  const copy = x => {
    if (Array.isArray(x)) return x.map(copy);
    if (x === null || typeof x !== 'object') return x;
    if (isBinding(x)) return own.get(x) || x;
    if (x.t === undefined && !('v' in x || 'c' in x)) return x; // not part of the tree
    const r = {};
    for (const key of Object.keys(x)) r[key] = key === 'parent' || key === 'free' || key === 'def' ? x[key] : copy(x[key]);
    return r;
  };
  return copy(node);
}

const some = (e, p) => { let r = false; const go = x => { if (r) return; if (p(x)) { r = true; return; } eachSub(x, go); }; go(e); return r; };

// ---- facts about variables ---------------------------------------------------------------------------------------

// A block of the current tree: list, up (enclosing block of the same function or, for a function body, the block the
// function stands in), at (index of the owning statement in up.list), role, fn, depth, loops (enclosing loops in fn).
class Block {
  constructor(list, up, at, role, fn, loops) {
    this.list = list; this.up = up; this.at = at; this.role = role; this.fn = fn; this.loops = loops;
    this.depth = up ? up.depth + 1 : 0;
  }
}

// Facts per variable: kind ('param', 'local', 'localfunc', 'fornum', 'forin'), fn and block of the declaration, decl (statement or
// function), at (statement index), refs [{e, w: written, fn, block, at}], nr / nw (reads / writes without the declaration),
// captured (used in a nested function), cw (written in a nested function).
class Var {
  constructor(b, kind, decl, fn, block, at) {
    this.b = b; this.kind = kind; this.decl = decl; this.fn = fn; this.block = block; this.at = at;
    this.refs = []; this.nr = 0; this.nw = 0; this.captured = false; this.cw = false;
  }
}

function analyze(main) {
  const vars = new Map(), globals = new Map(), blocks = new Map(), labels = new Set();
  const declare = (b, kind, decl, fn, block, at) => { const v = new Var(b, kind, decl, fn, block, at); vars.set(b, v); return v; };
  const global = (name, w) => { const g = globals.get(name) || { r: 0, w: 0 }; if (w) g.w++; else g.r++; globals.set(name, g); };

  function ref(e, w, fn, block, at) {
    let v = vars.get(e.b);
    if (!v) v = declare(e.b, 'unknown', null, fn, block, at);
    v.refs.push({ e, w, fn, block, at });
    if (w !== true) v.nr++;
    if (w) v.nw++;
    if (fn !== v.fn) { v.captured = true; if (w) v.cw = true; }
  }
  function expr(e, fn, block, at) {
    switch (e.t) {
      case 'local_': ref(e, false, fn, block, at); return;
      case 'global': global(e.v, false); return;
      case 'func': func(e, block, at); return;
      default: eachSub(e, x => expr(x, fn, block, at));
    }
  }
  function target(e, fn, block, at, both) {
    if (e.t === 'local_') ref(e, both ? 'rw' : true, fn, block, at);
    else if (e.t === 'global') { if (both) global(e.v, false); global(e.v, true); }
    else eachSub(e, x => expr(x, fn, block, at));
  }
  function func(f, up, at) {
    const b = new Block(f.body, up, at, 'func', f, 0); blocks.set(f.body, b);
    for (const p of f.params) declare(p, 'param', f, f, b, -1);
    block(b);
  }
  function block(b) {
    const { list, fn } = b;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.t === 'assign') { for (const x of s.l) target(x, fn, b, i, false); for (const x of s.r) expr(x, fn, b, i); continue; }
      if (s.t === 'compound') { target(s.l, fn, b, i, true); expr(s.r, fn, b, i); continue; }
      if (s.t === 'localfunc') { declare(s.b, 'localfunc', s, fn, b, i); func(s.f, b, i); continue; }
      if (s.t === 'label' || s.t === 'goto') labels.add(fn);
      if (s.t !== 'repeat') eachExpr(s, x => expr(x, fn, b, i));
      if (s.t === 'local') for (const v of s.vs) declare(v, 'local', s, fn, b, i);
      eachBody(s, (body, role) => {
        const nb = new Block(body, b, i, role, fn, b.loops + (role === 'loop' || role === 'repeat' ? 1 : 0)); blocks.set(body, nb);
        for (const v of loopVars(s)) declare(v, s.t, s, fn, nb, -1);
        block(nb);
        if (s.t === 'repeat') expr(s.c, fn, nb, body.length);
      });
    }
  }
  const root = new Block(main.body, null, 0, 'func', main, 0); blocks.set(main.body, root);
  for (const p of main.params) declare(p, 'param', main, main, root, -1);
  block(root);
  return { vars, globals, blocks, labels, root };
}

// Largest number of locals alive at once in a function (Lua allows 200 per function, Luau too).
function peakLocals(f) {
  let peak = 0;
  const go = (list, n) => {
    for (const s of list) {
      eachBody(s, b => go(b, n + loopVars(s).length + (s.t === 'forin' ? 3 : s.t === 'fornum' ? 3 : 0)));
      n += declared(s).length; if (n > peak) peak = n;
    }
  };
  go(f.body, f.params.length); return Math.max(peak, f.params.length);
}

// ---- effects ------------------------------------------------------------------------------------------------------

const isConst = e => e.t === 'nil' || e.t === 'true' || e.t === 'false' || e.t === 'num' || e.t === 'str';
const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';

const CALLS = 4;  // runs code we know nothing about (or could): everything mutable may change
const THROWS = 2; // can raise an error
const READS = 1;  // the value depends on state other code can change
const COMPARE = new Set(['<', '>', '<=', '>=']);

// Bit set of the above for one operation, its operands left out. Metamethods of arithmetic, comparison and indexing count as
// THROWS|READS, not CALLS.
function ownEffects(x, facts) {
  switch (x.t) {
    case 'nil': case 'true': case 'false': case 'num': case 'str': case 'vararg': case 'func': case 'table': case 'paren': case 'ifexp': return 0;
    case 'local_': { const v = facts && facts.vars.get(x.b); return !v || v.cw ? READS : 0; }
    case 'global': return READS;
    case 'index': return READS | THROWS;
    case 'call': case 'method': case 'raw': return CALLS | READS | THROWS;
    case 'un': return x.op === 'not' ? 0 : THROWS;
    case 'bin':
      if (COMPARE.has(x.op)) return sameKind(x.l, x.r) ? 0 : THROWS;
      if (x.op === 'and' || x.op === 'or' || x.op === '==' || x.op === '~=') return 0;
      return (isNumber(x.l) && isNumber(x.r)) || (x.op === '..' && isText(x.l) && isText(x.r)) ? 0 : THROWS;
  }
  return READS | THROWS;
}

// The same for a whole expression.
function effects(e, facts) {
  let r = 0;
  const go = x => {
    r |= ownEffects(x, facts);
    if (x.t !== 'func' && x.t !== 'raw') eachSub(x, go);
  };
  go(e); return r;
}

const ARITH = new Set(['+', '-', '*', '/', '%', '^', '//']);
const isNumber = e => e.t === 'num' || (e.t === 'un' && (e.op === '#' ? e.e.t === 'str' || e.e.t === 'table' : e.op === '-' && isNumber(e.e))) ||
  (e.t === 'bin' && ARITH.has(e.op) && isNumber(e.l) && isNumber(e.r)) || (e.t === 'paren' && isNumber(e.e));
const isText = e => e.t === 'str' || e.t === 'num' || (e.t === 'bin' && e.op === '..' && isText(e.l) && isText(e.r));
const sameKind = (a, b) => (isNumber(a) && isNumber(b)) || (a.t === 'str' && b.t === 'str');

// Always true or false (never nil or another value).
function isBool(e) {
  switch (e.t) {
    case 'true': case 'false': return true;
    case 'un': return e.op === 'not';
    case 'bin': return e.op === '==' || e.op === '~=' || COMPARE.has(e.op) || ((e.op === 'and' || e.op === 'or') && isBool(e.l) && isBool(e.r));
    case 'ifexp': return isBool(e.a) && isBool(e.b);
    case 'paren': return isBool(e.e);
  }
  return false;
}

// Never nil or false.
function isTruthy(e) {
  switch (e.t) {
    case 'true': case 'num': case 'str': case 'table': case 'func': return true;
    case 'bin': return ARITH.has(e.op) || e.op === '..' || (e.op === 'and' && isTruthy(e.l) && isTruthy(e.r)) || (e.op === 'or' && isTruthy(e.r));
    case 'un': return e.op === '#' || e.op === '-';
    case 'paren': return isTruthy(e.e);
    case 'ifexp': return isTruthy(e.a) && isTruthy(e.b);
  }
  return false;
}
const isFalsy = e => e.t === 'nil' || e.t === 'false' || (e.t === 'paren' && isFalsy(e.e));

// Does control never reach the end of this block? (return, break, continue, goto as last statement, or an if that always leaves;
// the macro LPH_CRASH() does not come back either)
function leaves(list) {
  const s = list.length ? list[list.length - 1] : null;
  if (!s) return false;
  switch (s.t) {
    case 'return': case 'break': case 'continue': case 'goto': return true;
    case 'call': return s.e.t === 'call' && s.e.f.t === 'global' && s.e.f.v === 'LPH_CRASH';
    case 'if': return !!s.els && leaves(s.els) && s.cl.every(c => leaves(c.b));
    case 'do': return leaves(s.b);
  }
  return false;
}

// Structural equality of expressions (functions are never equal).
function same(a, b) {
  if (a === b) return a.t !== 'func';
  if (a.t !== b.t) return false;
  switch (a.t) {
    case 'nil': case 'true': case 'false': case 'vararg': return true;
    case 'num': return Object.is(a.v, b.v) && !a.fl === !b.fl && a.i64 === b.i64;
    case 'str': case 'global': return a.v === b.v;
    case 'local_': return a.b === b.b;
    case 'index': return same(a.o, b.o) && same(a.k, b.k);
    case 'call': return a.a.length === b.a.length && same(a.f, b.f) && a.a.every((x, i) => same(x, b.a[i]));
    case 'method': return a.name === b.name && a.a.length === b.a.length && same(a.o, b.o) && a.a.every((x, i) => same(x, b.a[i]));
    case 'bin': return a.op === b.op && same(a.l, b.l) && same(a.r, b.r);
    case 'un': return a.op === b.op && same(a.e, b.e);
    case 'paren': return same(a.e, b.e);
    case 'ifexp': return same(a.c, b.c) && same(a.a, b.a) && same(a.b, b.b);
  }
  return false;
}

// Same simple statement: jumps, returns, calls and assignments without functions or tables.
function sameStat(a, b) {
  if (a.t !== b.t) return false;
  const lists = (x, y) => x.length === y.length && x.every((e, i) => same(e, y[i]));
  switch (a.t) {
    case 'break': case 'continue': return true;
    case 'return': return lists(a.r, b.r);
    case 'call': return same(a.e, b.e);
    case 'assign': return lists(a.l, b.l) && lists(a.r, b.r);
    case 'compound': return a.op === b.op && same(a.l, b.l) && same(a.r, b.r);
  }
  return false;
}

module.exports = {
  isNode, isBinding, unshare, duplicate, eachSub, mapSub, eachExpr, mapExpr, eachBody, mapBodies, declared, loopVars, deepExpr, walk, some,
  Block, Var, analyze, peakLocals,
  CALLS, THROWS, READS, effects, ownEffects, isConst, isMulti, isNumber, isText, isBool, isTruthy, isFalsy, leaves, same, sameStat, ARITH, COMPARE,
};

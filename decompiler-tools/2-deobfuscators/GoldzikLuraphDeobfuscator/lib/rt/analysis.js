'use strict';
// What the code generator has to know about the local variables of a chunk before it can write the first function:
//   cells    captured by a nested function and assigned after their declaration: they live in a cell { v } shared by all users.
//            Every other captured variable never changes, so closures just get a copy of its value.
//   assigned  get a new value somewhere behind their declaration
//   numeric  hold nothing but numbers, whatever happens
//   self     binding of `local function f` -> its function, if f is never assigned: inside of f the running closure is f
const { isMulti } = require('../lang/parser');

const NUMERIC_OPS = new Set(['+', '-', '*', '/', '//', '%', '^']);

function eachNode(f, stat, expr) {
  const list = b => { for (const s of b) visit(s); };
  const exprs = es => { for (const e of es) walk(e); };
  function visit(s) {
    stat(s);
    switch (s.t) {
      case 'local': exprs(s.r); break;
      case 'localfunc': walk(s.f); break;
      case 'assign': exprs(s.l); exprs(s.r); break;
      case 'compound': walk(s.l); walk(s.r); break;
      case 'call': walk(s.e); break;
      case 'do': case 'defer': list(s.b); break;
      case 'while': walk(s.c); list(s.b); break;
      case 'repeat': list(s.b); walk(s.c); break;
      case 'if': for (const c of s.cl) { walk(c.c); list(c.b); } if (s.els) list(s.els); break;
      case 'fornum': walk(s.a); walk(s.b); if (s.c) walk(s.c); list(s.body); break;
      case 'forin': exprs(s.ex); list(s.body); break;
      case 'return': exprs(s.r); break;
      case 'localin': walk(s.e); break;
      case 'assignin': exprs(s.l); walk(s.e); break;
    }
  }
  function walk(e) {
    if (expr) expr(e);
    switch (e.t) {
      case 'index': walk(e.o); walk(e.k); break;
      case 'call': walk(e.f); exprs(e.a); break;
      case 'method': walk(e.o); exprs(e.a); break;
      case 'un': case 'paren': case 'cast': walk(e.e); break;
      case 'bin': walk(e.l); walk(e.r); break;
      case 'ifexp': walk(e.c); walk(e.a); walk(e.b); break;
      case 'table': for (const x of e.it) { if (x.k) walk(x.k); walk(x.v); } break;
      case 'interp': for (const x of e.parts) if (typeof x !== 'string') walk(x); break;
    }
  }
  list(f.body);
}

const NUMBER = { t: 'number' }; // definition whose value is known to be a number
const OTHER = { t: 'other' };

function analyse(funcs, { inferNumbers }) {
  const defs = new Map(); // binding -> expressions it may get its value from
  const assigned = new Set(), captured = new Set(), self = new Map();
  const define = (b, e) => { const d = defs.get(b); if (d) d.push(e); else defs.set(b, [e]); };
  const pair = (vars, exprs, set) => vars.forEach((v, i) => {
    const e = exprs[i];
    set(v, e === undefined || (i === exprs.length - 1 && isMulti(e)) || (i >= exprs.length) ? OTHER : e);
  });
  const store = (l, e) => { if (l.t === 'local_') { assigned.add(l.b); define(l.b, e); } };

  for (const f of funcs) {
    for (const b of f.free) captured.add(b);
    for (const b of f.params) define(b, OTHER);
    eachNode(f, s => {
      switch (s.t) {
        case 'local': pair(s.vs, s.r, define); break;
        case 'localfunc': define(s.b, OTHER); self.set(s.b, s.f); break;
        case 'assign': pair(s.l, s.r, store); break;
        case 'compound': store(s.l, NUMERIC_OPS.has(s.op) ? { t: 'bin', op: s.op, l: s.l, r: s.r } : OTHER); break;
        case 'fornum': define(s.v, NUMBER); break;
        case 'forin': for (const b of s.vs) define(b, OTHER); break;
        case 'localin': for (const b of s.vs) define(b, OTHER); break;
        case 'assignin': for (const l of s.l) store(l, OTHER); break;
      }
    });
  }

  const cells = new Set();
  for (const b of captured) if (assigned.has(b)) cells.add(b);
  for (const b of assigned) self.delete(b);

  // optimistic: everything is numeric until a definition says otherwise
  const numeric = new Set(inferNumbers ? defs.keys() : []);
  for (let changed = true; changed;) {
    changed = false;
    for (const b of numeric) {
      if (!defs.get(b).every(e => isNumeric(e, numeric))) { numeric.delete(b); changed = true; }
    }
  }
  return { cells, assigned, numeric, self };
}

// does e certainly evaluate to a number?
function isNumeric(e, numeric) {
  switch (e.t) {
    case 'num': case 'number': return true;
    case 'local_': return numeric.has(e.b);
    case 'bin': return NUMERIC_OPS.has(e.op) && isNumeric(e.l, numeric) && isNumeric(e.r, numeric);
    case 'un': return e.op === '-' && isNumeric(e.e, numeric);
  }
  return false;
}

module.exports = { analyse, isNumeric, eachNode };

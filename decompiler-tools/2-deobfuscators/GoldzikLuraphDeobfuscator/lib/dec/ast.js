'use strict';
/*
 * Builders for the AST of lang/parser.js (the node list is in that file's header) and finish(), which turns a freshly built tree
 * into the shape parse() returns: numbered functions, parents, owner and id of every binding, free variables.
 *
 * Bindings made here carry what the naming pass needs: { name, kind: 'param' | 'local' | 'loop', def: defining expression or null }.
 */

const NIL = () => ({ t: 'nil' });
const TRUE = () => ({ t: 'true' });
const FALSE = () => ({ t: 'false' });
const num = v => ({ t: 'num', v });
const str = v => ({ t: 'str', v });
const vararg = () => ({ t: 'vararg' });
const local = b => ({ t: 'local_', b });
const global = v => ({ t: 'global', v });
const index = (o, k) => ({ t: 'index', o, k });
const field = (o, name) => index(o, str(name));
const call = (f, a) => ({ t: 'call', f, a });
const method = (o, name, a) => ({ t: 'method', o, name, a });
const un = (op, e) => ({ t: 'un', op, e });
const bin = (op, l, r) => ({ t: 'bin', op, l, r });
const table = it => ({ t: 'table', it });
const ifexp = (c, a, b) => ({ t: 'ifexp', c, a, b });
const paren = e => ({ t: 'paren', e });
const func = (params, va, body) => ({ t: 'func', id: 0, params, va, body, free: new Set(), parent: null });

const sLocal = (vs, r) => ({ t: 'local', vs, r });
const sLocalFunc = (b, f) => ({ t: 'localfunc', b, f });
const sAssign = (l, r) => ({ t: 'assign', l, r });
const sCall = e => ({ t: 'call', e });
const sDo = b => ({ t: 'do', b });
const sWhile = (c, b) => ({ t: 'while', c, b });
const sRepeat = (b, c) => ({ t: 'repeat', b, c });
const sIf = (cl, els = null) => ({ t: 'if', cl, els });
const sForNum = (v, a, b, c, body) => ({ t: 'fornum', v, a, b, c, body });
const sForIn = (vs, ex, body) => ({ t: 'forin', vs, ex, body });
const sReturn = r => ({ t: 'return', r });
const sBreak = () => ({ t: 'break' });
const sContinue = () => ({ t: 'continue' });
const sComment = s => ({ t: 'comment', s });

const binding = (name, kind = 'local', def = null) => ({ name, id: -1, fn: null, kind, def });

const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';

// Names of host functions as the evaluator writes them: `print`, `bit32.band`, `getfenv()`
function globalRef(name) {
  const m = /^([^.()]+)((?:\.[^.()]+)*)(\(\))?$/.exec(name);
  if (!m) return global(name);
  let e = global(m[1]);
  for (const part of m[2].split('.').slice(1)) e = field(e, part);
  return m[3] ? call(e, []) : e;
}

/** Statements that stop the program where the evaluator could not go on. fn: id of the function this gap belongs to */
function devirtualizerError(msg, fn = null) {
  const text = String(msg).replace(/[^\x20-\x7e]+/g, ' ').slice(0, 300);
  return [sComment(`devirtualizer: ${text}`), { ...sCall(call(global('error'), [str(`devirtualizer: ${text}`)])), gap: fn }];
}

/** @returns {{main, funcs}} like parse(); main is the root function node */
function finish(main) {
  const funcs = [];
  let nextBinding = 0;
  let fn = null;

  function declare(b) {
    b.id = nextBinding++;
    b.fn = fn;
  }
  function use(b) {
    for (let f = fn; f && f !== b.fn; f = f.parent) f.free.add(b);
  }
  function enter(f) {
    f.id = funcs.length;
    f.parent = fn;
    f.free = new Set();
    funcs.push(f);
    fn = f;
    f.params.forEach(declare);
    block(f.body);
    fn = f.parent;
  }
  function exprs(list) { for (const e of list) expr(e); }
  function expr(e) {
    switch (e.t) {
      case 'local_': use(e.b); return;
      case 'index': expr(e.o); expr(e.k); return;
      case 'call': expr(e.f); exprs(e.a); return;
      case 'method': expr(e.o); exprs(e.a); return;
      case 'un': case 'paren': expr(e.e); return;
      case 'bin': expr(e.l); expr(e.r); return;
      case 'ifexp': expr(e.c); expr(e.a); expr(e.b); return;
      case 'table': for (const x of e.it) { if (x.k) expr(x.k); expr(x.v); } return;
      case 'interp': for (const x of e.parts) if (typeof x !== 'string') expr(x); return;
      case 'func': enter(e); return;
    }
  }
  function block(list) { for (const s of list) stat(s); }
  function stat(s) {
    switch (s.t) {
      case 'local': exprs(s.r); s.vs.forEach(declare); return;
      case 'localfunc': declare(s.b); enter(s.f); return;
      case 'assign': exprs(s.l); exprs(s.r); return;
      case 'compound': expr(s.l); expr(s.r); return;
      case 'call': expr(s.e); return;
      case 'do': block(s.b); return;
      case 'while': expr(s.c); block(s.b); return;
      case 'repeat': block(s.b); expr(s.c); return;
      case 'if': for (const c of s.cl) { expr(c.c); block(c.b); } if (s.els) block(s.els); return;
      case 'fornum': expr(s.a); expr(s.b); if (s.c) expr(s.c); declare(s.v); block(s.body); return;
      case 'forin': exprs(s.ex); s.vs.forEach(declare); block(s.body); return;
      case 'return': exprs(s.r); return;
    }
  }

  enter(main);
  return { main, funcs };
}

module.exports = {
  NIL, TRUE, FALSE, num, str, vararg, local, global, index, field, call, method, un, bin, table, ifexp, paren, func,
  sLocal, sLocalFunc, sAssign, sCall, sDo, sWhile, sRepeat, sIf, sForNum, sForIn, sReturn, sBreak, sContinue, sComment,
  binding, isMulti, globalRef, devirtualizerError, finish,
};

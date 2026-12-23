'use strict';
/*
 * Working representation of the decompiler: a control flow graph over variables. All passes except the last two (structure.js, locals.js)
 * read and write this form, and every pass keeps it executable, so passes can run in any order and more than once.
 *
 * Func   { id, params:[Var], vararg, ups:[Upvalue], entry:Block, blocks:[Block], vars }
 * Block  { id, stmts, term, preds:[Block], pc }
 * Var    storage location: a VM register at first, one independent lifetime of it after webs.js
 *
 * Statements
 *   set{x, e}                 x = e; fresh: true if x is captured and this starts a new variable for the closures (see webs.js)
 *   mset{xs:[Var|null], open:Var|null, e}   results of a call, method call or `...`; open receives all values as a list
 *   setup{i, e}  setglobal{v, e}  setidx{o, k, v}  setlist{o, start, vals, tail}
 *   eval{e}                   evaluated for its effects or errors only
 *   close{x}                  the closures made so far keep the variable x, from here on it is a new one
 *   geninit{x, a}  gennext{d, xs}          generic for before loops.js has recognised the loop; x is the loop's state, d reads it
 *   forprep{loop, a}  fornext{loop, xs}    a recognised loop: forprep is the last statement in front of it, fornext the only one
 *                                          in its header; loop = { kind: 'num' | 'in' }; a = start, limit, step or f, s, c
 *   note{s}                   comment
 * Terminators
 *   goto{to}  if{c, a, b, near}  return{e}  unknown{msg}  for{loop, body, exit}
 *   near: 'a', 'b' or null = the arm the source has behind `then`, see DESIGN.md
 * Expressions
 *   nil true false num{v} str{v} global{v} (isFixed: always the same value)  v{x} variable  up{i} upvalue  index{o,k} bin{op,l,r} un{op,e} ifexp{c,a,b}
 *   call{f,a} method{o,name,a} (one value unless they end a list; isValue: a constant of the host such as Vector3.new(0, 1, 0))
 *   table{it:[{k,v}]} (item.one: a call cut to one value; packed: list of arguments or results that the VM made for itself)
 *   closure{fn, ups:[{x} variable by reference | {i} own upvalue passed on | {e} copy of a value]} (boxed: see captures.js)
 *   vararg{skip} all extra arguments but the first `skip`   arg{i} extra argument i   nargs{skip} their number
 *   many{x} all values of an open call   count{x} their number
 */
const { ANSWERS } = require('./globals');

class Var {
  constructor(id, origin) {
    this.id = id;
    this.origin = origin; // name of the register or temporary, for debugging
    this.defs = []; // statements that assign it
    this.uses = 0; // reads, captures included
    this.captures = 0; // closures that hold it by reference
    this.param = false;
    this.owner = 0; // of a parameter: the mark of the assignments that belong to it, see vm/registers.js
    this.unset = false; // may be read before it is assigned
    this.shared = false; // some closure assigns it, so any call may change it
    this.watched = false; // assigned while a closure holds it, so any call may see the difference
    this.number = false; // certainly a number
    this.home = null; // block of the last assignment
    this.isLocal = false; // assigned once, and all uses are in the same block
    this.binding = null; // set by emit.js
  }
}

class Block {
  constructor(id, pc = null) {
    this.id = id;
    this.pc = pc;
    this.stmts = [];
    this.term = null;
    this.preds = [];
  }
}

class Func {
  constructor(id) {
    this.id = id;
    this.params = [];
    this.vararg = false;
    this.ups = []; // { shared: may change while a closure holds it, value: constant expression or null }
    this.entry = null;
    this.blocks = [];
    this.vars = [];
    this.blockCount = 0;
    this.notes = [];
  }

  newVar(origin) {
    const x = new Var(this.vars.length, origin);
    this.vars.push(x);
    return x;
  }

  newBlock(pc = null) {
    const b = new Block(this.blockCount++, pc);
    this.blocks.push(b);
    return b;
  }
}

const use = x => ({ t: 'v', x });
const CONSTANTS = new Set(['nil', 'true', 'false', 'num', 'str']);
const isConst = e => CONSTANTS.has(e.t);
const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';

// ---- operands ----------------------------------------------------------------------------------------------------
// Everything below works on places (h, k), meaning h[k] is an expression, so that operands can be replaced.

/** f(h, k) for the direct operands of an expression, in evaluation order. Variables captured by reference are not operands. */
function eachPlace(e, f) {
  switch (e.t) {
    case 'index': f(e, 'o'); f(e, 'k'); return;
    case 'bin': f(e, 'l'); f(e, 'r'); return;
    case 'un': f(e, 'e'); return;
    case 'call': f(e, 'f'); for (let i = 0; i < e.a.length; i++) f(e.a, i); return;
    case 'method': f(e, 'o'); for (let i = 0; i < e.a.length; i++) f(e.a, i); return;
    case 'table': for (const x of e.it) { if (x.k) f(x, 'k'); f(x, 'v'); } return;
    case 'ifexp': f(e, 'c'); f(e, 'a'); f(e, 'b'); return;
    case 'closure': for (const u of e.ups) if (u.e) f(u, 'e'); return;
  }
}

/** f(h, k) for the expressions of a statement or terminator, in evaluation order. */
function eachTop(s, f) {
  switch (s.t) {
    case 'set': case 'mset': case 'setup': case 'setglobal': case 'eval': f(s, 'e'); return;
    case 'setidx': f(s, 'o'); f(s, 'k'); f(s, 'v'); return;
    case 'setlist': f(s, 'o'); for (let i = 0; i < s.vals.length; i++) f(s.vals, i); if (s.tail) f(s, 'tail'); return;
    case 'geninit': case 'forprep': for (let i = 0; i < s.a.length; i++) f(s.a, i); return;
    case 'gennext': f(s, 'd'); return;
    case 'if': f(s, 'c'); return;
    case 'return': for (let i = 0; i < s.e.length; i++) f(s.e, i); return;
  }
}

function visitExpr(e, f) {
  f(e);
  eachPlace(e, (h, k) => visitExpr(h[k], f));
}

/** f(e) for every expression node of a statement or terminator, operators before their operands. */
function visit(s, f) {
  eachTop(s, (h, k) => visitExpr(h[k], f));
}

/** Variables a statement assigns. */
function eachDef(s, f) {
  switch (s.t) {
    case 'set': case 'geninit': f(s.x); return;
    case 'mset': for (const x of s.xs) if (x) f(x); if (s.open) f(s.open); return;
    case 'gennext': case 'fornext': for (const x of s.xs) if (x) f(x); return;
  }
}

/** Every variable an expression node itself mentions: reads, open lists and captures. */
function eachVarOf(e, f) {
  if (e.t === 'v' || e.t === 'many' || e.t === 'count') f(e.x, e);
  else if (e.t === 'closure') for (const u of e.ups) if (u.x) f(u.x, u);
}

function successors(term) {
  switch (term.t) {
    case 'goto': return [term.to];
    case 'if': return [term.a, term.b];
    case 'for': return [term.body, term.exit];
  }
  return [];
}

/** Exchanges the arms of a branch; the caller negates the condition. */
function swapArms(term) {
  [term.a, term.b] = [term.b, term.a];
  if (term.near) term.near = term.near === 'a' ? 'b' : 'a';
}

/** Changes every jump of a terminator from `from` to `to`. */
function retarget(term, from, to) {
  for (const k of ['to', 'a', 'b', 'body', 'exit']) if (term[k] === from) term[k] = to;
}

function cloneExpr(e) {
  switch (e.t) {
    case 'index': return { ...e, o: cloneExpr(e.o), k: cloneExpr(e.k) };
    case 'bin': return { ...e, l: cloneExpr(e.l), r: cloneExpr(e.r) };
    case 'un': return { ...e, e: cloneExpr(e.e) };
    case 'call': return { ...e, f: cloneExpr(e.f), a: e.a.map(cloneExpr) };
    case 'method': return { ...e, o: cloneExpr(e.o), a: e.a.map(cloneExpr) };
    case 'table': return { ...e, it: e.it.map(x => ({ k: x.k && cloneExpr(x.k), v: cloneExpr(x.v) })) };
    case 'ifexp': return { ...e, c: cloneExpr(e.c), a: cloneExpr(e.a), b: cloneExpr(e.b) };
    case 'closure': return { ...e, ups: e.ups.map(u => (u.e ? { ...u, e: cloneExpr(u.e) } : { ...u })) };
  }
  return { ...e };
}

function cloneStmt(s) {
  const c = { ...s };
  if (s.xs) c.xs = [...s.xs];
  if (Array.isArray(s.fresh)) c.fresh = [...s.fresh];
  if (s.a) c.a = s.a.map(cloneExpr);
  if (s.vals) c.vals = s.vals.map(cloneExpr);
  for (const k of ['e', 'o', 'k', 'd', 'tail']) if (c[k]) c[k] = cloneExpr(c[k]);
  if (s.t === 'setidx') c.v = cloneExpr(s.v);
  return c;
}

function cloneTerm(t) {
  if (t.t === 'if') return { ...t, c: cloneExpr(t.c) };
  if (t.t === 'return') return { ...t, e: t.e.map(cloneExpr) };
  return { ...t };
}

// Lua 5.3 and later: 1.0 is another constant than 1, and an integer beyond 2^53 has more digits than a double (see `num` in lang/parser.js)
const sameNumber = (a, b) => Object.is(a.v, b.v) && !a.fl === !b.fl && a.i64 === b.i64;
/** The number constant e with the opposite sign and the same subtype. */
const negated = e => ({ ...e, v: -e.v, ...(e.i64 === undefined ? {} : { i64: String(BigInt.asIntN(64, -BigInt(e.i64))) }) });

/** Structural equality; two closures or tables are never equal. */
function sameExpr(a, b) {
  if (a.t !== b.t) return false;
  switch (a.t) {
    case 'nil': case 'true': case 'false': return true;
    case 'num': return sameNumber(a, b);
    case 'str': case 'global': return a.v === b.v;
    case 'v': case 'many': case 'count': return a.x === b.x;
    case 'up': case 'arg': return a.i === b.i;
    case 'vararg': case 'nargs': return a.skip === b.skip;
    case 'index': return sameExpr(a.o, b.o) && sameExpr(a.k, b.k);
    case 'bin': return a.op === b.op && sameExpr(a.l, b.l) && sameExpr(a.r, b.r);
    case 'un': return a.op === b.op && sameExpr(a.e, b.e);
    case 'ifexp': return sameExpr(a.c, b.c) && sameExpr(a.a, b.a) && sameExpr(a.b, b.b);
    case 'call': return sameExpr(a.f, b.f) && sameList(a.a, b.a);
    case 'method': return a.name === b.name && sameExpr(a.o, b.o) && sameList(a.a, b.a);
  }
  return false;
}
const sameList = (a, b) => a.length === b.length && a.every((x, i) => sameExpr(x, b[i]));

// ---- what evaluating an expression can do ------------------------------------------------------------------------

const PURE = 0; // depends only on variables that nobody else changes
const READS = 1; // depends on state that other code can change
const ASKS = 2; // asks the host for a value: may raise an error or differ each time, but runs no code of the program and changes nothing of it
const ACTS = 3; // can run unknown code (calls, metamethods) or raise an error

const ARITHMETIC = new Set(['+', '-', '*', '/', '//', '%', '^']);

function isNumber(e) {
  switch (e.t) {
    case 'num': case 'nargs': case 'count': return true;
    case 'v': return e.x.number;
    case 'bin': return ARITHMETIC.has(e.op) && isNumber(e.l) && isNumber(e.r);
    case 'un': return (e.op === '-' && isNumber(e.e)) || (e.op === '#' && e.e.t === 'str');
  }
  return false;
}
const isText = e => e.t === 'str' || isNumber(e) || (e.t === 'bin' && e.op === '..' && isText(e.l) && isText(e.r));
const isPlain = e => isConst(e) || isText(e) || e.t === 'closure' || (e.t === 'un' && e.op === 'not');

// The time changes, but asking for it changes nothing: `last[player] = tick()` may read its variables before or after the call.
const isAnswer = e => e.f.t === 'global' && e.f.isFixed === true && ANSWERS.has(e.f.v);

// Enum.Material.Neon: the engine keeps these for itself, no script can change them.
const isEnum = e => e.t === 'index' && e.k.t === 'str' && (e.o.t === 'global' ? e.o.v === 'Enum' && e.o.isFixed === true : isEnum(e.o));

/** What evaluating the node itself can do once its operands are known. `ups` is Func.ups. */
function ownEffect(e, ups) {
  switch (e.t) {
    case 'v': case 'many': case 'count': return e.x.shared ? READS : PURE;
    case 'up': return ups[e.i - 1] && !ups[e.i - 1].shared ? PURE : READS;
    case 'global': return e.isFixed ? PURE : READS;
    case 'call': return e.isValue ? PURE : isAnswer(e) ? ASKS : ACTS;
    case 'index': return isEnum(e) ? ASKS : ACTS;
    case 'method': return ACTS;
    case 'un': return e.op === 'not' || isNumber(e) ? PURE : ACTS;
    case 'bin':
      switch (e.op) {
        case 'and': case 'or': return PURE;
        case '==': case '~=': return isPlain(e.l) || isPlain(e.r) ? PURE : READS; // __eq needs two objects
        case '<': case '>': case '<=': case '>=': return (isNumber(e.l) && isNumber(e.r)) || (e.l.t === 'str' && e.r.t === 'str') ? PURE : ACTS;
        case '..': return isText(e) ? PURE : ACTS;
      }
      return isNumber(e) ? PURE : ACTS;
  }
  return PURE;
}

/** PURE, READS, ASKS or ACTS for a whole expression. */
function effect(e, ups) {
  let r = ownEffect(e, ups);
  if (r < ACTS) eachPlace(e, (h, k) => { if (r < ACTS) r = Math.max(r, effect(h[k], ups)); });
  return r;
}

/** The same for a whole statement; every store counts as ACTS. */
function stmtEffect(s, ups) {
  switch (s.t) {
    case 'set': return s.x.shared || s.x.watched ? ACTS : effect(s.e, ups);
    case 'eval': return effect(s.e, ups);
    case 'note': case 'close': return PURE;
    case 'mset': return s.e.t === 'vararg' ? PURE : ACTS;
  }
  return ACTS;
}

// ---- facts about variables ---------------------------------------------------------------------------------------

/**
 * Recomputes what is known about each variable (defs, uses, captures, shared, watched) and drops variables that no longer occur.
 * @param {(fn, i) => boolean} mayWrite can a closure of function fn assign its upvalue number i?
 */
function recount(f, mayWrite = () => true) {
  for (const x of f.vars) { x.defs = []; x.uses = 0; x.captures = 0; x.shared = false; x.watched = false; x.home = null; }
  const seen = new Set(f.params), distant = new Set();
  let block = null;
  const node = e => {
    if (e.t === 'closure') {
      e.ups.forEach((u, i) => {
        if (!u.x) return;
        u.x.captures++;
        if (!u.boxed && mayWrite(e.fn, i + 1)) u.x.shared = true;
      });
    }
    eachVarOf(e, x => {
      x.uses++;
      seen.add(x);
      if (x.home !== block) distant.add(x); // a use in front of the assignment counts as distant, too
    });
  };
  for (const b of f.blocks) {
    block = b;
    for (const s of b.stmts) {
      visit(s, node);
      eachDef(s, x => { x.defs.push(s); x.home = b; seen.add(x); });
    }
    visit(b.term, node);
  }
  f.vars = [...seen];
  f.vars.forEach((x, i) => {
    x.id = i;
    x.isLocal = x.defs.length === 1 && !distant.has(x);
    if (x.captures) x.watched = x.defs.some(s => !startsNew(s, x));
  });
}

// is this assignment the beginning of x as far as closures are concerned?
function startsNew(s, x) {
  if (s.t === 'fornext') return true;
  if (s.t === 'mset') return Boolean(s.fresh && s.fresh[s.xs.indexOf(x)]);
  return s.fresh === true;
}

/** x keeps one value from its assignment on, and is never read before. */
const isConstant = x => !x.shared && !x.unset && (x.param ? x.defs.length === 0 : x.defs.length === 1);

/** Marks variables that can only hold numbers (greatest fixed point, so counters qualify). */
function inferNumbers(f) {
  const open = [];
  for (const x of f.vars) {
    x.number = !x.param && !x.unset && !x.shared && x.defs.length > 0 &&
      x.defs.every(s => s.t === 'set' || (s.t === 'fornext' && s.loop.kind === 'num'));
    if (x.number) open.push(x);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const x of open) {
      if (x.number && !x.defs.every(s => s.t === 'fornext' || isNumber(s.e))) { x.number = false; changed = true; }
    }
  }
}

module.exports = {
  Var, Block, Func, use, isConst, isMulti, CONSTANTS,
  eachPlace, eachTop, visitExpr, visit, eachDef, eachVarOf, successors, swapArms, retarget, cloneExpr, cloneStmt, cloneTerm, sameExpr,
  negated,
  PURE, READS, ASKS, ACTS, ARITHMETIC, isNumber, isText, isPlain, ownEffect, effect, stmtEffect, recount, startsNew, isConstant, inferNumbers,
};

'use strict';
/*
 * Program IR: the contract between the evaluator (vm/lift) and everything behind it. The format is described in DESIGN.md.
 *
 * This file has constructors, traversal helpers, validate(), stats(), a pretty printer and the JSON (de)serialiser.
 *
 * Numbering: `param`, `up`, `res`, `tailidx` count from 1. `ups[0]` of a closure expression is upvalue 1 of the new function.
 * JSON has no NaN, infinities or -0; in serialised programs they are {t:'num', v:{nan|inf|ninf|nzero:true}}. Every consumer reads
 * numbers through numIn(), so both spellings may appear in memory as well. Programs for hosts with an integer subtype mark what a double cannot
 * tell, like the parser does: fl:true is a float with an integral value (1.0), i64:'9007199254740993' an integer beyond 2^53.
 */

// ---- numbers -----------------------------------------------------------------------------------------------------

function numOut(v) {
  if (Number.isFinite(v) && !Object.is(v, -0)) return v;
  if (v !== v) return { nan: true };
  if (v === 0) return { nzero: true };
  return v > 0 ? { inf: true } : { ninf: true };
}

function numIn(v) {
  if (typeof v === 'number') return v;
  if (v === null || typeof v !== 'object') return undefined;
  if (v.inf) return Infinity;
  if (v.ninf) return -Infinity;
  if (v.nzero) return -0;
  return v.nan ? NaN : undefined;
}

// ---- constructors ------------------------------------------------------------------------------------------------

const E = {
  nil: () => ({ t: 'nil' }),
  bool: b => ({ t: b ? 'true' : 'false' }),
  num: v => ({ t: 'num', v }),
  str: v => ({ t: 'str', v }),
  reg: i => ({ t: 'reg', i }),
  var: n => ({ t: 'var', n }),
  up: (i, off = 0) => ({ t: 'up', i, off }),
  param: i => ({ t: 'param', i }),
  va: from => ({ t: 'va', from }),
  res: (id, i) => ({ t: 'res', id, i }),
  mres: id => ({ t: 'mres', id }),
  tailidx: (tail, i) => ({ t: 'tailidx', tail, i }),
  taillen: tail => ({ t: 'taillen', tail }),
  global: v => ({ t: 'global', v }),
  index: (o, k) => ({ t: 'index', o, k }),
  bin: (op, l, r) => ({ t: 'bin', op, l, r }),
  un: (op, e) => ({ t: 'un', op, e }),
  call: (f, a) => ({ t: 'call', f, a }),
  table: it => ({ t: 'table', it }),
  closure: (fn, ups) => ({ t: 'closure', fn, ups }),
  ifexp: (c, a, b) => ({ t: 'ifexp', c, a, b }),
  // any JS primitive
  const: v => (v === undefined || v === null ? E.nil() : typeof v === 'number' ? E.num(v) : typeof v === 'string' ? E.str(v) : E.bool(v)),
};

const Up = {
  reg: r => ({ kind: 'reg', r }),
  up: i => ({ kind: 'up', i }),
  val: e => ({ kind: 'val', e }),
};

const S = {
  set: (d, e) => ({ t: 'set', d, e }),
  mcall: (id, e) => ({ t: 'mcall', id, e }),
  call: e => ({ t: 'call', e }),
  setidx: (o, k, v) => ({ t: 'setidx', o, k, v }),
  setlist: (o, start, vals, tail = null) => ({ t: 'setlist', o, start, vals, tail }),
  close: i => ({ t: 'close', i }),
  closeall: () => ({ t: 'closeall' }),
  geninit: (d, a) => ({ t: 'geninit', d, a }),
  gennext: (d, id) => ({ t: 'gennext', d, id }),
};

const T = {
  goto: to => ({ t: 'goto', to }),
  if: (c, a, b, near) => (near ? { t: 'if', c, a, b, near } : { t: 'if', c, a, b }), // near: 'a' or 'b', see DESIGN.md
  arm: (stmts, term) => ({ stmts, term }),
  return: e => ({ t: 'return', e }),
  unknown: msg => ({ t: 'unknown', msg }),
};

const block = (id, stmts, term, pc = null) => ({ id, stmts, term, pc });

function fn(id, props = {}) {
  return {
    id, parent: null, nparams: 0, vararg: false, nups: 0, entry: 0, blocks: {}, complete: true, failures: [], kind: 'user', ...props,
  };
}

const program = (main, fns, target = 'luau') => ({ main, fns, target, notes: [] });

// ---- traversal ---------------------------------------------------------------------------------------------------

const BINARY = new Set(['or', 'and', '<', '>', '<=', '>=', '~=', '==', '..', '+', '-', '*', '/', '//', '%', '^', '&', '|', '~', '<<', '>>']);
const UNARY = new Set(['not', '-', '#', '~']);
const MULTI = new Set(['va', 'mres']); // expressions with any number of values

/** f(e) for every direct operand, in evaluation order. */
function eachOperand(e, f) {
  switch (e.t) {
    case 'index': f(e.o); f(e.k); break;
    case 'bin': f(e.l); f(e.r); break;
    case 'un': f(e.e); break;
    case 'call': f(e.f); e.a.forEach(f); break;
    case 'table': for (const x of e.it) { if (x.k) f(x.k); f(x.v); } break;
    case 'closure': for (const u of e.ups) if (u && u.kind === 'val') f(u.e); break;
    case 'ifexp': f(e.c); f(e.a); f(e.b); break;
    case 'tailidx': case 'taillen': f(e.tail); break;
  }
}

/** f(e) for e and everything below it, outermost first. */
function walkExpr(e, f) {
  f(e);
  eachOperand(e, x => walkExpr(x, f));
}

/** f(e) for every expression a statement evaluates; the target of `set` is not one of them. */
function eachExpr(s, f) {
  switch (s.t) {
    case 'set': case 'mcall': case 'call': f(s.e); break;
    case 'setidx': f(s.o); f(s.k); f(s.v); break;
    case 'setlist': f(s.o); s.vals.forEach(f); if (s.tail) f(s.tail); break;
    case 'geninit': s.a.forEach(f); break;
  }
}

/** Visits a block (or an arm of a conditional): h.stmt(s), h.expr(e) for top-level expressions, h.term(term). */
function walkBlock(b, h) {
  for (const s of b.stmts) {
    if (h.stmt) h.stmt(s);
    if (h.expr) eachExpr(s, h.expr);
  }
  const t = b.term;
  if (h.term) h.term(t);
  if (t.t === 'return' && h.expr) t.e.forEach(h.expr);
  if (t.t === 'if') {
    if (h.expr) h.expr(t.c);
    walkBlock(t.a, h);
    walkBlock(t.b, h);
  }
}

/** Ids of the blocks a terminator can go to. */
function targets(term, out = []) {
  if (term.t === 'goto') out.push(term.to);
  else if (term.t === 'if') { targets(term.a.term, out); targets(term.b.term, out); }
  return out;
}

const blocksOf = f => Object.values(f.blocks);
const functionsOf = p => Object.values(p.fns);

/** Highest operand numbers used, which upvalues are written, ids defined by calls. */
function facts(f) {
  const r = { params: 0, varargs: new Set(), upWrites: new Set(f.tree ? f.tree.writes : []), ups: 0, ids: new Set(), registers: 0, closures: [] };
  const expr = e => walkExpr(e, x => {
    if (x.t === 'param') r.params = Math.max(r.params, x.i);
    else if (x.t === 'va') r.varargs.add(x.from);
    else if (x.t === 'up') r.ups = Math.max(r.ups, x.i);
    else if (x.t === 'reg') r.registers = Math.max(r.registers, x.i + 1);
    else if (x.t === 'closure') r.closures.push(x);
  });
  const stmt = s => {
    if (s.t === 'mcall' || s.t === 'gennext') r.ids.add(String(s.id));
    if (s.t !== 'set') return;
    if (s.d.t === 'up') { r.upWrites.add(s.d.i); r.ups = Math.max(r.ups, s.d.i); }
    if (s.d.t === 'reg') r.registers = Math.max(r.registers, s.d.i + 1);
  };
  for (const b of blocksOf(f)) walkBlock(b, { stmt, expr });
  return r;
}

// ---- validation --------------------------------------------------------------------------------------------------

const CONSTANT = new Set(['nil', 'true', 'false', 'num', 'str']);
const isEngineConstant = e => CONSTANT.has(e.t) || (e.t === 'call' && e.f && e.f.t === 'global' && Array.isArray(e.a) && e.a.every(isEngineConstant));
const isIndex = v => Number.isInteger(v) && v >= 0;
const isId = v => typeof v === 'string' || Number.isInteger(v);
const describe = v => (v === undefined ? 'undefined' : JSON.stringify(v) || String(v)).slice(0, 80);

/**
 * Checks the shape of a program and every reference in it.
 * @returns {string[]} messages such as `F3 block 12 stmt 4 (setidx) .k: unknown expression "foo"`; empty if the program is fine
 */
function validate(p, limit = 100) {
  const out = [];
  const report = (at, msg) => { if (out.length < limit) out.push(`${at}: ${msg}`); };
  if (!p || typeof p !== 'object' || !p.fns || typeof p.fns !== 'object') return ['program: .fns is missing'];
  if (!p.fns[p.main]) report('program', `main function ${describe(p.main)} does not exist`);
  for (const [id, f] of Object.entries(p.fns)) {
    if (!f || String(f.id) !== id) { report(`function ${id}`, `.id is ${describe(f && f.id)}`); continue; }
    if (f.parent !== null && f.parent !== undefined && !p.fns[f.parent]) report(id, `parent ${describe(f.parent)} does not exist`);
    new FunctionValidator(p, f, report).run();
  }
  return out;
}

class FunctionValidator {
  constructor(p, f, report) {
    this.p = p;
    this.f = f;
    this.report = report;
    this.at = String(f.id);
  }

  fail(msg) { this.report(this.at, msg); }

  run() {
    const { f } = this;
    for (const k of ['nparams', 'nups']) if (!isIndex(f[k])) this.fail(`.${k} is ${describe(f[k])}`);
    if (typeof f.vararg !== 'boolean') this.fail(`.vararg is ${describe(f.vararg)}`);
    if (f.tree) { this.tree(f.tree); return; }
    if (!f.blocks || typeof f.blocks !== 'object') { this.fail('.blocks is missing'); return; }
    if (!f.blocks[f.entry]) this.fail(`entry block ${describe(f.entry)} does not exist`);
    this.ids = new Set();
    this.drivers = new Set();
    this.collect();
    for (const [id, b] of Object.entries(f.blocks)) {
      this.at = `${f.id} block ${id}`;
      if (!b || String(b.id) !== id) this.fail(`.id is ${describe(b && b.id)}`);
      else this.body(b, `${f.id} block ${id}`);
    }
  }

  // source of a function that was never virtualised: only the references to variables and upvalues are checked
  tree(tree) {
    const { params, body, vars, writes } = tree, variable = i => isIndex(i) && i < vars.length;
    if (![params, body, vars, writes].every(Array.isArray) || typeof tree.va !== 'boolean') { this.fail('.tree is damaged'); return; }
    const visit = x => {
      if (Array.isArray(x)) { x.forEach(visit); return; }
      if (!x || typeof x !== 'object') return;
      if (x.t === 'up' && !(isIndex(x.i) && x.i >= 1 && x.i <= this.f.nups)) this.fail(`tree: upvalue ${describe(x.i)} of ${this.f.nups}`);
      if (x.t === 'local_' && !variable(x.b)) this.fail(`tree: variable ${describe(x.b)}`);
      for (const k in x) if (typeof x[k] === 'object') visit(x[k]);
    };
    visit(body);
    if (!params.every(variable)) this.fail('tree: parameters');
    if (!writes.every(i => isIndex(i) && i >= 1 && i <= this.f.nups)) this.fail('tree: written upvalues');
  }

  // ids have to be known before the first use is checked, a use may come before its call in block order
  collect() {
    const visit = b => {
      if (!b || !Array.isArray(b.stmts)) return;
      for (const s of b.stmts) {
        if (!s) continue;
        if (s.t === 'mcall' || s.t === 'gennext') this.ids.add(String(s.id));
        if (s.t === 'geninit') this.drivers.add(String(s.d));
      }
      if (b.term && b.term.t === 'if') { visit(b.term.a); visit(b.term.b); }
    };
    blocksOf(this.f).forEach(visit);
  }

  body(b, where) {
    if (!Array.isArray(b.stmts)) { this.fail('.stmts is not a list'); return; }
    b.stmts.forEach((s, i) => {
      this.at = `${where} stmt ${i} (${s && s.t})`;
      this.stmt(s);
    });
    this.at = `${where} term (${b.term && b.term.t})`;
    this.term(b.term, where);
  }

  term(t, where) {
    if (!t || typeof t !== 'object') { this.fail('terminator is missing'); return; }
    switch (t.t) {
      case 'goto':
        if (!isId(t.to) || !this.f.blocks[t.to]) this.fail(`target block ${describe(t.to)} does not exist`);
        return;
      case 'if':
        this.expr(t.c, '.c');
        for (const arm of ['a', 'b']) {
          this.at = `${where} arm ${arm}`;
          if (t[arm] && typeof t[arm] === 'object') this.body(t[arm], `${where} arm ${arm}`);
          else this.fail('arm is missing');
        }
        if (!['a', 'b', undefined].includes(t.near)) this.fail(`.near is ${describe(t.near)}`);
        return;
      case 'return': this.list(t.e, '.e'); return;
      case 'unknown': if (typeof t.msg !== 'string') this.fail(`.msg is ${describe(t.msg)}`); return;
    }
    this.fail(`unknown terminator ${describe(t.t)}`);
  }

  stmt(s) {
    if (!s || typeof s !== 'object') { this.fail(`statement is ${describe(s)}`); return; }
    switch (s.t) {
      case 'set':
        if (!s.d || !['reg', 'var', 'up', 'global'].includes(s.d.t)) this.fail(`cannot assign to ${describe(s.d)}`);
        else this.expr(s.d, '.d');
        this.expr(s.e, '.e');
        return;
      case 'mcall': case 'call':
        if (s.t === 'mcall' && !isId(s.id)) this.fail(`.id is ${describe(s.id)}`);
        if (!s.e || s.e.t !== 'call') { this.fail(`.e has to be a call, is ${describe(s.e)}`); return; }
        this.expr(s.e.f, '.e.f');
        this.list(s.e.a, '.e.a');
        return;
      case 'setidx': this.expr(s.o, '.o'); this.expr(s.k, '.k'); this.expr(s.v, '.v'); return;
      case 'setlist':
        this.expr(s.o, '.o');
        if (!Number.isInteger(s.start)) this.fail(`.start is ${describe(s.start)}`);
        if (!Array.isArray(s.vals)) this.fail('.vals is not a list');
        else s.vals.forEach((x, i) => this.expr(x, `.vals[${i}]`));
        if (s.tail !== null && s.tail !== undefined) this.expr(s.tail, '.tail', true);
        return;
      case 'close': if (!isIndex(s.i)) this.fail(`.i is ${describe(s.i)}`); return;
      case 'closeall': return;
      case 'geninit': if (!isId(s.d)) this.fail(`.d is ${describe(s.d)}`); this.list(s.a, '.a'); return;
      case 'gennext':
        if (!isId(s.id)) this.fail(`.id is ${describe(s.id)}`);
        if (!this.drivers.has(String(s.d))) this.fail(`loop driver ${describe(s.d)} is never started`);
        return;
    }
    this.fail(`unknown statement ${describe(s.t)}`);
  }

  // an expression list: only its last element may have several values
  list(a, where) {
    if (!Array.isArray(a)) { this.fail(`${where} is not a list`); return; }
    a.forEach((x, i) => this.expr(x, `${where}[${i}]`, i === a.length - 1));
  }

  expr(e, where, multi = false) {
    const fail = msg => this.fail(`${where}: ${msg}`);
    if (!e || typeof e !== 'object') { fail(`expected an expression, got ${describe(e)}`); return; }
    if (MULTI.has(e.t) && !multi) fail(`${e.t} is only allowed at the end of a list`);
    switch (e.t) {
      case 'nil': case 'true': case 'false': return;
      case 'num': if (numIn(e.v) === undefined) fail(`number is ${describe(e.v)}`); return;
      case 'str': if (typeof e.v !== 'string' || /[^\0-\xff]/.test(e.v)) fail(`${describe(e.v)} is not a byte string`); return;
      case 'global': if (typeof e.v !== 'string' || !e.v) fail(`global name is ${describe(e.v)}`); return;
      case 'reg': if (!isIndex(e.i)) fail(`register is ${describe(e.i)}`); return;
      case 'var': if (!isId(e.n)) fail(`temporary is ${describe(e.n)}`); return;
      case 'param': if (!isIndex(e.i) || e.i < 1) fail(`parameter is ${describe(e.i)}`); return;
      case 'va': if (!isIndex(e.from) || e.from < 1) fail(`.from is ${describe(e.from)}`); return;
      case 'up':
        if (!isIndex(e.i) || e.i < 1 || e.i > this.f.nups) fail(`upvalue ${describe(e.i)} of ${this.f.nups}`);
        if (e.off !== undefined && !isIndex(e.off)) fail(`.off is ${describe(e.off)}`);
        return;
      case 'res': if (!isIndex(e.i) || e.i < 1) fail(`.i is ${describe(e.i)}`); // falls through
      case 'mres': if (!this.ids.has(String(e.id))) fail(`no call has the id ${describe(e.id)}`); return;
      case 'tailidx': if (!isIndex(e.i) || e.i < 1) fail(`.i is ${describe(e.i)}`); // falls through
      case 'taillen':
        if (!e.tail || !MULTI.has(e.tail.t)) fail(`.tail is ${describe(e.tail)}`);
        else this.expr(e.tail, `${where}.tail`, true);
        return;
      case 'index': this.expr(e.o, `${where}.o`); this.expr(e.k, `${where}.k`); return;
      case 'bin':
        if (!BINARY.has(e.op)) fail(`unknown operator ${describe(e.op)}`);
        this.expr(e.l, `${where}.l`);
        this.expr(e.r, `${where}.r`);
        return;
      case 'un':
        if (!UNARY.has(e.op)) fail(`unknown operator ${describe(e.op)}`);
        this.expr(e.e, `${where}.e`);
        return;
      case 'ifexp': for (const k of ['c', 'a', 'b']) this.expr(e[k], `${where}.${k}`); return;
      case 'table':
        if (!Array.isArray(e.it)) { fail('.it is not a list'); return; }
        e.it.forEach((x, i) => {
          if (x.k) this.expr(x.k, `${where}.it[${i}].k`);
          this.expr(x.v, `${where}.it[${i}].v`, i === e.it.length - 1 && !x.k);
        });
        return;
      case 'closure': this.closure(e, where, fail); return;
      case 'call':
        // values the evaluator knows completely, such as Vector3.new(0, 1, 0), are written as the call that makes them
        if (isEngineConstant(e)) return;
        fail('a call is only allowed in the statements mcall and call');
        return;
    }
    fail(`unknown expression ${describe(e.t)}`);
  }

  closure(e, where, fail) {
    const target = this.p.fns[e.fn];
    if (!target) fail(`function ${describe(e.fn)} does not exist`);
    if (!Array.isArray(e.ups)) { fail('.ups is not a list'); return; }
    if (target && e.ups.length !== target.nups) fail(`${e.ups.length} upvalues for ${e.fn}, which has ${target.nups}`);
    e.ups.forEach((u, i) => {
      const at = `upvalue ${i + 1}`;
      if (!u || typeof u !== 'object') fail(`${at} is ${describe(u)}`);
      else if (u.kind === 'reg') { if (!isIndex(u.r)) fail(`${at}: register is ${describe(u.r)}`); }
      else if (u.kind === 'up') { if (!isIndex(u.i) || u.i < 1 || u.i > this.f.nups) fail(`${at}: upvalue ${describe(u.i)} of ${this.f.nups}`); }
      else if (u.kind === 'val') this.expr(u.e, `${where}.ups[${i}].e`);
      else fail(`${at}: unknown kind ${describe(u.kind)}`);
    });
  }
}

// ---- statistics --------------------------------------------------------------------------------------------------

function stats(p) {
  const r = { functions: 0, complete: 0, blocks: 0, stmts: 0, calls: 0, closures: 0, unknown: 0, registers: 0, largest: null, kinds: {} };
  let most = -1;
  for (const f of functionsOf(p)) {
    let stmts = 0;
    r.functions++;
    if (f.complete) r.complete++;
    r.kinds[f.kind] = (r.kinds[f.kind] || 0) + 1;
    for (const b of blocksOf(f)) {
      r.blocks++;
      walkBlock(b, {
        stmt: s => { stmts++; if (s.t === 'mcall' || s.t === 'call') r.calls++; },
        expr: e => walkExpr(e, x => { if (x.t === 'closure') r.closures++; }),
        term: t => { if (t.t === 'unknown') r.unknown++; },
      });
    }
    r.registers = Math.max(r.registers, facts(f).registers);
    r.stmts += stmts;
    if (stmts > most) { most = stmts; r.largest = f.id; }
  }
  return r;
}

// ---- pretty printer ----------------------------------------------------------------------------------------------

const quote = s => '"' + s.replace(/[\\"\0-\x1f\x7f-\xff]/g, c => (c === '"' || c === '\\' ? '\\' + c : '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'))) + '"';

function showNumber(e) {
  const v = numIn(e.v);
  return Object.is(v, -0) ? '-0' : e.i64 || `${v}${e.fl ? '.0' : ''}`;
}

function showUp(u) {
  if (!u) return '?';
  return u.kind === 'reg' ? '&r' + u.r : u.kind === 'up' ? '&u' + u.i : u.kind === 'val' ? '=' + show(u.e) : '?' + u.kind;
}

/** One-line text of an expression: r5 register, %x temporary, u2 upvalue, p1 parameter, c12.1 first result of call 12. */
function show(e) {
  if (!e) return '?';
  const sub = x => (x && (x.t === 'bin' || x.t === 'ifexp' || (x.t === 'un' && x.op === 'not')) ? '(' + show(x) + ')' : show(x));
  switch (e.t) {
    case 'nil': case 'true': case 'false': return e.t;
    case 'num': return showNumber(e);
    case 'str': return quote(e.v);
    case 'reg': return 'r' + e.i;
    case 'var': return '%' + e.n;
    case 'up': return 'u' + e.i + (e.off ? '+' + e.off : '');
    case 'param': return 'p' + e.i;
    case 'va': return `args[${e.from}..]`;
    case 'res': return `c${e.id}.${e.i}`;
    case 'mres': return `c${e.id}...`;
    case 'tailidx': return `${show(e.tail)}[${e.i}]`;
    case 'taillen': return `#(${show(e.tail)})`;
    case 'global': return e.v;
    case 'index': return e.k && e.k.t === 'str' && /^[A-Za-z_]\w*$/.test(e.k.v) ? `${sub(e.o)}.${e.k.v}` : `${sub(e.o)}[${show(e.k)}]`;
    case 'bin': return `${sub(e.l)} ${e.op} ${sub(e.r)}`;
    case 'un': return (e.op === 'not' ? 'not ' : e.op) + sub(e.e);
    case 'call': return `${sub(e.f)}(${e.a.map(show).join(', ')})`;
    case 'table': return `{${e.it.map(x => (x.k ? `[${show(x.k)}]=` : '') + show(x.v)).join(', ')}}`;
    case 'closure': return `closure ${e.fn}(${e.ups.map(showUp).join(', ')})`;
    case 'ifexp': return `if ${show(e.c)} then ${show(e.a)} else ${show(e.b)}`;
  }
  return `<${e.t}>`;
}

function showStmt(s) {
  switch (s.t) {
    case 'set': return `${show(s.d)} = ${show(s.e)}`;
    case 'mcall': return `c${s.id} = ${show(s.e)}`;
    case 'call': return show(s.e);
    case 'setidx': return `${show(E.index(s.o, s.k))} = ${show(s.v)}`;
    case 'setlist': return `${show(s.o)}[${s.start}..] = {${s.vals.map(show).join(', ')}${s.tail ? ', ' + show(s.tail) : ''}}`;
    case 'close': return `close r${s.i}`;
    case 'closeall': return 'close all';
    case 'geninit': return `for ${s.d} in ${s.a.map(show).join(', ')}`;
    case 'gennext': return `c${s.id} = next of ${s.d}`;
  }
  return `<${s.t}>`;
}

function showBody(b, indent, out) {
  for (const s of b.stmts) out.push(indent + showStmt(s));
  const t = b.term;
  if (t.t === 'goto') out.push(`${indent}-> ${t.to}`);
  else if (t.t === 'return') out.push(`${indent}return ${t.e.map(show).join(', ')}`.trimEnd());
  else if (t.t === 'unknown') out.push(`${indent}unknown: ${t.msg}`);
  else if (t.t === 'if') {
    out.push(`${indent}if ${show(t.c)}`);
    showBody(t.a, indent + '  ', out);
    out.push(`${indent}else`);
    showBody(t.b, indent + '  ', out);
  } else out.push(`${indent}<${t.t}>`);
}

function printFn(f) {
  const props = [`parent ${f.parent}`, `params ${f.nparams}${f.vararg ? '+...' : ''}`, `ups ${f.nups}`, `entry ${f.entry}`, f.kind];
  if (!f.complete) props.push('INCOMPLETE');
  const out = [`function ${f.id} (${props.join(', ')})`];
  if (f.tree) out.push(`  was never virtualised, ${f.tree.body.length} statements`);
  const preds = new Map();
  for (const b of blocksOf(f)) for (const to of targets(b.term)) preds.set(String(to), [...(preds.get(String(to)) || []), b.id]);
  for (const b of blocksOf(f)) {
    const from = preds.get(String(b.id)) || [];
    out.push(`  [${b.id}]${b.pc === null || b.pc === undefined ? '' : ' pc ' + b.pc}  <- ${from.slice(0, 8).join(' ')}${from.length > 8 ? ' ...' : ''}`);
    showBody(b, '    ', out);
  }
  return out.join('\n') + '\n';
}

const print = p => functionsOf(p).map(printFn).join('\n');

// ---- JSON --------------------------------------------------------------------------------------------------------

function serialize(p, space) {
  return JSON.stringify(p, (key, v) => (typeof v === 'number' ? numOut(v) : v), space);
}

/** Text -> program; numbers come back as plain doubles. */
function deserialize(text) {
  return JSON.parse(text, (key, v) => (v !== null && typeof v === 'object' && v.t === 'num' ? { ...v, v: numIn(v.v) } : v));
}

module.exports = {
  E, S, T, Up, block, fn, program,
  numIn, BINARY, UNARY,
  eachOperand, walkExpr, eachExpr, walkBlock, targets, blocksOf, functionsOf, facts,
  validate, stats, show, printFn, print, serialize, deserialize,
};

if (require.main === module) {
  // node lib/ir/ir.js <program.json> [function id]: check it, print statistics or one function
  const p = deserialize(require('fs').readFileSync(process.argv[2], 'utf8'));
  const problems = validate(p);
  if (process.argv[3]) console.log(printFn(p.fns[process.argv[3]]));
  else console.log(stats(p));
  console.log(problems.length ? problems.join('\n') : 'valid');
}

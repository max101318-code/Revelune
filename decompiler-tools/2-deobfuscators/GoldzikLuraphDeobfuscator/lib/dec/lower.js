'use strict';
/*
 * Program IR of one function -> working form (code.js). Registers, evaluator temporaries, call results and loop drivers all become
 * variables, nested arms of conditionals become blocks, and `ifexp` becomes branches: logic.js puts the readable form back.
 */
const { numIn, walkBlock, eachOperand, blocksOf } = require('../ir/ir');
const { Func, use, isConst, eachPlace, eachTop, visit } = require('./code');
const { asWritten } = require('./conditions');

class Lowering {
  /** @param host { upvalues: UpvalueMap of the program, isFixedGlobal(name) } */
  constructor(f, host, isMain) {
    this.f = f;
    this.host = host;
    this.upvalues = host.upvalues;
    this.out = new Func(f.id);
    this.vars = new Map();
    this.blocks = new Map(); // block id of the IR -> Block
    this.captured = new Set(); // registers some closure holds by reference
    this.results = new Map(); // call id -> number of results read one by one
    this.lists = new Set(); // ids of calls whose results are read as a list
    this.shifted = new Set(); // ids of loop steps whose first result is a flag in front of the values
    this.scan(isMain);
  }

  // ---- facts needed before the first statement is translated ----
  scan(isMain) {
    let numbered = 0, listFrom = Infinity; // highest argument read by its number, first argument of the lists passed on
    const result = (id, i) => this.results.set(String(id), Math.max(i, this.results.get(String(id)) || 0));
    const expr = e => {
      switch (e.t) {
        case 'param': numbered = Math.max(numbered, e.i); return;
        case 'va': listFrom = Math.min(listFrom, e.from); return;
        case 'res': result(e.id, e.i); return;
        case 'mres': this.lists.add(String(e.id)); return;
        case 'tailidx': // one value, the list itself is not passed on
          if (e.tail.t === 'va') numbered = Math.max(numbered, e.tail.from + e.i - 1);
          else result(e.tail.id, e.i);
          return;
        case 'closure':
          for (const u of this.upvalues.captures(this.f.id, e)) if (u && u.kind === 'reg') this.captured.add(u.r);
      }
      eachOperand(e, expr);
    };
    const flagged = new Set();
    for (const b of blocksOf(this.f)) walkBlock(b, { expr, stmt: s => { if (s.t === 'geninit' && isDriverObject(s)) flagged.add(String(s.d)); } });
    for (const b of blocksOf(this.f)) {
      walkBlock(b, { stmt: s => { if (s.t === 'gennext' && flagged.has(String(s.d))) this.shifted.add(String(s.id)); } });
    }
    this.signature(isMain, numbered, listFrom);
  }

  // The evaluator does not always know the declared parameters. Arguments that are only read one by one are parameters.
  signature(isMain, numbered, listFrom) {
    const { f, out } = this;
    if (isMain) this.nparams = 0;
    else if (listFrom < Infinity) this.nparams = listFrom - 1;
    else this.nparams = f.vararg && f.nparams > 0 ? f.nparams : Math.max(f.nparams, numbered);
    out.vararg = isMain || listFrom < Infinity || numbered > this.nparams;
    for (let i = 1; i <= this.nparams; i++) {
      const x = out.newVar('p' + i);
      x.param = true;
      out.params.push(x);
    }
  }

  // ---- variables ----
  variable(name) {
    let x = this.vars.get(name);
    if (!x) { x = this.out.newVar(name); this.vars.set(name, x); }
    return x;
  }
  register(i) { return this.variable('r' + i); }
  result(id, i) { return this.variable(`c${id}.${i}`); }
  list(id) { return this.variable(`c${id}...`); }

  argument(i) {
    return i <= this.nparams ? use(this.out.params[i - 1]) : { t: 'arg', i: i - this.nparams };
  }

  // ---- expressions ----
  expr(e) {
    switch (e.t) {
      case 'num': return { ...e, v: numIn(e.v) };
      case 'nil': case 'true': case 'false': return { t: e.t };
      case 'str': return { t: 'str', v: e.v };
      case 'global': return { t: 'global', v: e.v, isFixed: this.host.isFixedGlobal(e.v) };
      case 'reg': return use(this.register(e.i));
      case 'var': return use(this.variable('%' + e.n));
      case 'up': return { t: 'up', i: this.upvalues.number(this.f.id, e.i, e.off) };
      case 'param': return this.argument(e.i);
      case 'va': return { t: 'vararg', skip: e.from - 1 - this.nparams };
      case 'res':
        if (this.shifted.has(String(e.id)) && e.i === 1) return { t: 'bin', op: '~=', l: use(this.result(e.id, 2)), r: { t: 'nil' } };
        return use(this.result(e.id, e.i));
      case 'mres': return { t: 'many', x: this.list(e.id) };
      case 'tailidx': return e.tail.t === 'va' ? this.argument(e.tail.from + e.i - 1) : use(this.result(e.tail.id, e.i));
      case 'taillen': return e.tail.t === 'va' ? { t: 'nargs', skip: e.tail.from - 1 - this.nparams } : { t: 'count', x: this.list(e.tail.id) };
      case 'index': return { t: 'index', o: this.expr(e.o), k: this.expr(e.k) };
      case 'bin': return e.op === '..' ? this.concatenation(e) : { t: 'bin', op: e.op, l: this.expr(e.l), r: this.expr(e.r) };
      case 'un': return { t: 'un', op: e.op, e: this.expr(e.e) };
      case 'call': return { ...this.invocation(e), isValue: true }; // only a constant of the host is a call inside of an expression: Vector3.new(0, 1, 0)
      case 'table': return { t: 'table', it: e.it.map(x => ({ k: x.k ? this.expr(x.k) : null, v: this.expr(x.v) })), packed: Boolean(e.packed) };
      case 'ifexp': return { t: 'ifexp', c: this.expr(e.c), a: this.expr(e.a), b: this.expr(e.b) };
      case 'closure': return { t: 'closure', fn: e.fn, ups: this.upvalues.captures(this.f.id, e).map(u => this.capture(u)) };
    }
    throw new Error(`unknown expression ${e.t}`);
  }

  /**
   * `a .. b .. c` is one instruction of Lua, which starts at the right end. The interpreters of v13 go through the registers from the left; for
   * texts and numbers that is the same. Brackets of the author, (a .. b) .. c, are two instructions and never one expression of the IR.
   */
  concatenation(e) {
    const operands = [];
    for (; e.t === 'bin' && e.op === '..'; e = e.l) operands.push(this.expr(e.r));
    operands.push(this.expr(e));
    return operands.reduce((r, l) => ({ t: 'bin', op: '..', l, r }));
  }

  invocation({ f, a }) { return { t: 'call', f: this.expr(f), a: a.map(x => this.expr(x)) }; }

  capture(u) {
    if (!u) return { e: { t: 'nil' } };
    if (u.kind === 'reg') return { x: this.register(u.r) };
    return u.kind === 'up' ? { i: u.i } : { e: this.expr(u.e) };
  }

  // ---- statements ----
  run() {
    const { f, out } = this, arms = [];
    for (const b of blocksOf(f)) this.blocks.set(String(b.id), out.newBlock(b.pc === undefined ? null : b.pc));
    const body = (from, to) => {
      for (const s of from.stmts) this.stmt(s, to.stmts);
      to.term = this.term(from.term, to, arms);
    };
    for (const b of blocksOf(f)) {
      body(b, this.blocks.get(String(b.id)));
      while (arms.length) body(...arms.pop());
    }
    out.entry = this.blocks.get(String(f.entry)) || null;
    expandChoices(out);
    return out;
  }

  term(t, block, arms) {
    const target = (arm, name) => {
      if (!arm.stmts.length && arm.term.t === 'goto') return this.blocks.get(String(arm.term.to));
      const b = this.out.newBlock(block.pc === null ? null : `${block.pc}/${name}`);
      arms.push([arm, b]);
      return b;
    };
    switch (t.t) {
      case 'goto': return { t: 'goto', to: this.blocks.get(String(t.to)) };
      case 'if': {
        const c = this.expr(t.c);
        return { t: 'if', c: t.exact ? asWritten(c) : c, a: target(t.a, 'a'), b: target(t.b, 'b'), near: t.near || null };
      }
      case 'return': return { t: 'return', e: t.e.map(e => this.expr(e)) };
    }
    return { t: 'unknown', msg: t.msg || t.t };
  }

  stmt(s, out) {
    switch (s.t) {
      case 'set': {
        const e = this.expr(s.e), { d } = s;
        if (d.t === 'global') out.push({ t: 'setglobal', v: d.v, e });
        else if (d.t === 'up') out.push({ t: 'setup', i: this.upvalues.number(this.f.id, d.i, d.off), e });
        else {
          const r = { t: 'set', x: d.t === 'reg' ? this.register(d.i) : this.variable('%' + d.n), e };
          for (const mark of ['named', 'unused', 'owner']) if (s[mark]) r[mark] = s[mark];
          if (e.t === 'global' && e.isFixed) r.named = false; // `local g = game` that is used once: the global itself reads better
          out.push(r);
        }
        return;
      }
      case 'call': out.push({ t: 'eval', e: this.invocation(s.e) }); return;
      case 'mcall': out.push(this.call(String(s.id), this.invocation(s.e))); return;
      case 'setidx': out.push({ t: 'setidx', o: this.expr(s.o), k: this.expr(s.k), v: this.expr(s.v) }); return;
      case 'setlist':
        out.push({ t: 'setlist', o: this.expr(s.o), start: s.start, vals: s.vals.map(e => this.expr(e)), tail: s.tail ? this.expr(s.tail) : null });
        return;
      case 'close': if (this.captured.has(s.i)) out.push({ t: 'close', x: this.register(s.i) }); return;
      case 'closeall': for (const r of this.captured) out.push({ t: 'close', x: this.register(r) }); return;
      case 'geninit': {
        const a = (isDriverObject(s) ? s.a.slice(1) : s.a).map(e => this.expr(e));
        out.push({ t: 'geninit', x: this.variable('for ' + s.d), a });
        return;
      }
      case 'gennext': {
        const xs = [], count = Math.max(1, this.results.get(String(s.id)) || 0);
        for (let i = this.shifted.has(String(s.id)) ? 2 : 1; i <= count; i++) xs.push(this.result(s.id, i));
        if (!xs.length) xs.push(this.result(s.id, 2));
        out.push({ t: 'gennext', d: use(this.variable('for ' + s.d)), xs });
        return;
      }
    }
    throw new Error(`unknown statement ${s.t}`);
  }

  call(id, e) {
    const count = this.results.get(id) || 0, open = this.lists.has(id) ? this.list(id) : null;
    if (!open && count === 0) return { t: 'eval', e };
    if (!open && count === 1) return { t: 'set', x: this.result(id, 1), e };
    return { t: 'mset', xs: Array.from({ length: count }, (_, i) => this.result(id, i + 1)), open, e };
  }
}

// early exports start generic loops with an object of the VM in front of f, s, c; every step then returns a flag first
const isDriverObject = s => s.a.length === 4 && s.a[0].t === 'global' && s.a[0].v.startsWith('__vm');

// ---- conditional expressions -------------------------------------------------------------------------------------

const isShortCircuit = e => e.t === 'bin' && (e.op === 'and' || e.op === 'or');

function hasChoice(s, traverse = visit) {
  let found = false;
  traverse(s, e => { if (e.t === 'ifexp') found = true; });
  return found;
}
const choiceIn = e => hasChoice({ t: 'eval', e });

/** Replaces every ifexp by a branch that assigns a new variable. */
function expandChoices(f) {
  let cur = null;
  const set = (x, e) => cur.stmts.push({ t: 'set', x, e });
  const branch = (c, x, a, b) => {
    const join = f.newBlock(), arms = [a, b].map(e => (e ? f.newBlock() : join));
    cur.term = { t: 'if', c, a: arms[0], b: arms[1] };
    [a, b].forEach((e, i) => {
      if (!e) return;
      cur = arms[i];
      set(x, value(e));
      cur.term = { t: 'goto', to: join };
    });
    cur = join;
    return use(x);
  };

  // e without choices; what had to be computed for it is in the blocks before `cur`
  function value(e) {
    if (!choiceIn(e)) return e;
    if (e.t === 'ifexp') return branch(value(e.c), f.newVar('choice'), e.a, e.b);
    if (isShortCircuit(e) && choiceIn(e.r)) {
      const x = f.newVar('choice');
      set(x, value(e.l));
      return e.op === 'and' ? branch(use(x), x, e.r, null) : branch(use(x), x, null, e.r);
    }
    operands(g => eachPlace(e, g));
    return e;
  }

  // everything evaluated in front of the last choice moves in front of the branches it needs
  function operands(each) {
    const places = [];
    each((h, k) => places.push([h, k]));
    let last = places.length - 1;
    while (last >= 0 && !choiceIn(places[last][0][places[last][1]])) last--;
    places.slice(0, last + 1).forEach(([h, k], i) => {
      h[k] = value(h[k]);
      if (i === last || isConst(h[k])) return;
      const x = f.newVar('early');
      set(x, h[k]);
      h[k] = use(x);
    });
  }

  for (let i = 0; i < f.blocks.length; i++) {
    const b = f.blocks[i];
    let at = b.stmts.findIndex(s => hasChoice(s));
    if (at < 0) {
      if (!hasChoice(b.term)) continue;
      at = b.stmts.length;
    }
    const rest = f.newBlock(b.pc);
    rest.stmts = b.stmts.splice(at);
    rest.term = b.term;
    cur = b;
    operands(g => eachTop(rest.stmts[0] || rest.term, g));
    cur.term = { t: 'goto', to: rest };
  }
}

/** @returns {Func} */
function lower(f, host, isMain = false) {
  return new Lowering(f, host, isMain).run();
}

module.exports = { lower };

'use strict';
/*
 * Lua source -> Program IR, the way a Lua 5.1 style register compiler feeding the Luraph VM would do it. Test bed of the decompiler:
 * the result has everything the evaluator's output has (reused registers, temporaries, open calls, and/or as jumps, lowered loops,
 * by-reference upvalues with `close`), but comes from source whose behaviour is known.
 *
 *   compile(source, { seed, style }) -> Program
 * `style` fixes choices which are otherwise drawn from the seed:
 *   numfor   'pre' counter starts one step early and is advanced in the loop header (Luraph)   'while'  test, body, increment
 *            'rotated' test before the loop and again at its end      'table' loop state kept in a table (Luraph 15.2)
 *            'wrapping' like 'rotated', and the counter must not have wrapped around (Lua 5.4); never drawn from the seed
 *   genfor   'gen' geninit/gennext    'rotated' the same with the test at both ends    'calls' plain calls of the iterator
 *   capture  'ref' always by reference    'val' variables that never change are copied into the closure
 *   results  'copy' call results go to registers at once    'direct' the consumer reads them from the call
 *   bools    'value' comparisons are operators    'jump' they are materialised by branches
 *   greater  'swap' a > b is b < a, with a still computed first, like Lua compilers do it    'keep' it stays as it is
 *   tables   'sized' the table of a list is made by table.create(items), as VMs for Luau do it; never drawn from the seed
 *   lists    'group' the items of a constructor are stored by one statement    'stores' by one statement each, after all were computed
 * Branches carry `near`: the block a compiler writes directly behind the test (DESIGN.md).
 * test/mess.js obfuscates the result further.
 */
const { parse } = require('../lib/lang/parser');
const { E, S, T, Up } = require('../lib/ir/ir');

/** Small seeded generator (mulberry32). */
function random(seed) {
  let a = (seed >>> 0) || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = n => Math.floor(next() * n);
  return { next, int, chance: p => next() < p, pick: list => list[int(list.length)], range: (lo, hi) => lo + int(hi - lo + 1) };
}

const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';
const isConst = e => ['nil', 'true', 'false', 'num', 'str'].includes(e.t);
const COMPARISONS = new Set(['==', '~=', '<', '<=', '>', '>=']);
const SWAPPED = { '>': '<', '>=': '<=' };

// Visits every node below `n`, functions included.
function walk(n, f) {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) { for (const x of n) walk(x, f); return; }
  if (n.t) f(n);
  for (const k of Object.keys(n)) {
    if (k === 'b' && (n.t === 'local_' || n.t === 'localfunc')) continue;
    if (k === 'free' || k === 'parent' || k === 'v' && n.t === 'fornum' || k === 'vs' || k === 'params') continue;
    if (n[k] && typeof n[k] === 'object') walk(n[k], f);
  }
}

// Which variables closures use and which ones are assigned after their declaration
function variableFacts(ast) {
  const captured = new Set(), assigned = new Set(), early = new Set();
  for (const f of ast.funcs) for (const b of f.free) captured.add(b);
  walk(ast.main.body, n => {
    if (n.t === 'assign') for (const l of n.l) if (l.t === 'local_') assigned.add(l.b);
    if (n.t === 'compound' && n.l.t === 'local_') assigned.add(n.l.b);
    if (n.t === 'localfunc') early.add(n.b); // captured by its own value before it exists
    if (n.t === 'local' && !n.r.length) n.vs.forEach(b => early.add(b));
  });
  return { captured, assigned, early };
}

class Compiler {
  constructor(ast, rng, style) {
    this.rng = rng;
    this.style = {
      numfor: rng.pick(['pre', 'pre', 'while', 'rotated', 'table']),
      genfor: rng.pick(['gen', 'gen', 'rotated', 'calls']),
      capture: rng.pick(['ref', 'ref', 'val']),
      results: rng.pick(['copy', 'copy', 'direct']),
      bools: rng.pick(['value', 'value', 'jump']),
      greater: rng.pick(['swap', 'swap', 'keep']),
      lists: rng.pick(['group', 'stores']),
      ...style,
    };
    this.facts = variableFacts(ast);
    this.fns = {};
    this.count = 0;
  }

  main(ast) {
    const id = new FunctionCompiler(this, null, ast.main).run();
    return { main: id, fns: this.fns, target: 'luau', notes: [] };
  }

  byReference(b) { return this.facts.captured.has(b) && !this.byValue(b); }
  byValue(b) { return this.style.capture === 'val' && this.facts.captured.has(b) && !this.facts.assigned.has(b) && !this.facts.early.has(b); }
}

class FunctionCompiler {
  constructor(compiler, parent, node) {
    this.c = compiler;
    this.rng = compiler.rng;
    this.style = compiler.style;
    this.parent = parent;
    this.node = node;
    this.registers = new Map(); // binding -> register
    this.ups = []; // captured bindings, in upvalue order
    this.scopes = [];
    this.loops = [];
    this.labels = new Map();
    this.free = 0;
    this.calls = 0;
    this.temps = 0;
    this.blockCount = 0;
    this.pc = 0;
    this.id = compiler.count++ ? 'F' + (compiler.count - 2) : 'main';
    this.fn = {
      id: this.id, parent: parent ? parent.id : null, nparams: node.params.length, vararg: node.va, nups: 0, entry: 0, blocks: {},
      complete: true, failures: [], kind: 'user',
    };
    compiler.fns[this.id] = this.fn;
  }

  run() {
    this.start(this.block());
    this.fn.entry = this.current.id;
    this.enterScope();
    this.node.params.forEach((b, i) => {
      const r = this.declare(b);
      this.emit(S.set(E.reg(r), E.param(i + 1)));
    });
    this.stats(this.node.body);
    if (!this.current.term) this.finish([]);
    this.leaveScope(false);
    this.fn.nups = this.ups.length;
    return this.id;
  }

  // ---- blocks ----
  block() {
    const b = { id: this.blockCount++, stmts: [], term: null, pc: null };
    this.fn.blocks[b.id] = b;
    return b;
  }
  start(b) { this.current = b; b.pc = ++this.pc; }
  emit(s) { this.pc++; this.current.stmts.push(s); }
  jump(b) { this.current.term = T.goto(b.id); }
  // near: the one of the two blocks whose code follows the branch, the other one is jumped to
  branch(c, yes, no, near = null) {
    this.current.term = T.if(c, T.arm([], T.goto(yes.id)), T.arm([], T.goto(no.id)), near && yes !== no ? (near === yes ? 'a' : 'b') : null);
  }
  finish(values) {
    if (this.c.facts.captured.size || this.rng.chance(0.3)) this.emit(S.closeall());
    this.current.term = T.return(values);
  }

  // ---- registers and scopes ----
  alloc(n = 1) { const r = this.free; this.free += n; return r; }
  temp(prefix = 't') { return E.var(prefix + this.temps++); }
  enterScope() { this.scopes.push({ free: this.free, bindings: [] }); }
  declare(b, r = this.alloc()) {
    this.registers.set(b, r);
    this.scopes[this.scopes.length - 1].bindings.push(b);
    return r;
  }
  // `close` for the captured variables of all scopes from depth `from` on
  closeScopes(from) {
    for (const s of this.scopes.slice(from).reverse()) {
      for (const b of s.bindings) if (this.c.byReference(b)) this.emit(S.close(this.registers.get(b)));
    }
  }
  leaveScope(close = true) {
    if (close) this.closeScopes(this.scopes.length - 1);
    this.free = this.scopes.pop().free;
  }

  upvalue(b) {
    let i = this.ups.indexOf(b);
    if (i < 0) i = this.ups.push(b) - 1;
    return i + 1;
  }
  owns(b) { return this.registers.has(b); }
  isTaken(r) { return this.scopes.some(s => s.bindings.some(b => this.registers.get(b) === r)); }

  // ---- expressions ----
  // may evaluating `later` change the variable `b`?
  hazard(b, later) {
    if (!this.c.facts.captured.has(b) || !this.c.facts.assigned.has(b)) return false;
    let calls = false;
    walk(later, n => { if (n.t === 'call' || n.t === 'method' || n.t === 'index' || n.t === 'bin' || n.t === 'un') calls = true; });
    return calls;
  }

  // value of `e` as an operand: a constant, a variable's register or a new temporary register
  operand(e, later = []) {
    if (e.t === 'paren') return this.operand(e.e, later);
    if (isConst(e)) return this.constant(e);
    if (e.t === 'local_' && this.owns(e.b) && !this.hazard(e.b, later)) return E.reg(this.registers.get(e.b));
    if (e.t === 'global' && this.rng.chance(0.3) && !later.length) return this.known(E.global(e.v), this.alloc());
    if (this.style.results === 'direct' && (e.t === 'call' || e.t === 'method')) return E.res(this.call(e, 1), 1);
    const r = this.alloc();
    this.toRegister(e, r);
    return E.reg(r);
  }
  // The evaluator knows what is in the register: the instruction that reads it gets the value itself, and the assignment is dead.
  known(value, r) {
    this.emit(S.set(E.reg(r), value));
    return value;
  }
  constant(e) { return e.t === 'num' ? E.num(e.v) : e.t === 'str' ? E.str(e.v) : { t: e.t }; }

  toRegister(e, r) {
    const set = v => this.emit(S.set(E.reg(r), v));
    switch (e.t) {
      case 'nil': case 'true': case 'false': case 'num': case 'str': set(this.constant(e)); return;
      case 'paren': this.toRegister(e.e, r); return;
      case 'vararg': set(E.param(this.fn.nparams + 1)); return;
      case 'global': set(E.global(e.v)); return;
      case 'local_':
        if (this.owns(e.b)) { if (this.registers.get(e.b) !== r) set(E.reg(this.registers.get(e.b))); } else set(E.up(this.upvalue(e.b)));
        return;
      case 'func': set(this.closure(e)); return;
      case 'call': case 'method': set(E.res(this.reusing(r, () => this.call(e, 1)), 1)); return;
      case 'table': this.table(e, r); return;
      case 'ifexp': {
        const yes = this.block(), no = this.block(), end = this.block();
        this.condition(e.c, yes, no, yes);
        for (const [b, v] of [[yes, e.a], [no, e.b]]) {
          this.start(b);
          this.isolated(() => this.toRegister(v, r));
          this.jump(end);
        }
        this.start(end);
        return;
      }
    }
    if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) { this.shortCircuit(e, r); return; }
    if (this.style.bools === 'jump' && ((e.t === 'bin' && COMPARISONS.has(e.op)) || (e.t === 'un' && e.op === 'not'))) {
      this.toRegister({ t: 'ifexp', c: e, a: { t: 'true' }, b: { t: 'false' } }, r);
      return;
    }
    set(this.reusing(r, () => {
      if (e.t === 'index') {
        const o = this.operand(e.o, [e.k]);
        return E.index(o, this.operand(e.k));
      }
      if (e.t === 'bin') {
        const a = this.operand(e.l, [e.r]);
        return this.compare(e.op, a, this.operand(e.r));
      }
      if (e.t === 'un') return E.un(e.op, this.operand(e.e));
      throw new Error('minicompiler: expression ' + e.t);
    }));
  }

  // An operation whose result goes to a new register r may use r for its first operand.
  reusing(r, work) {
    const { free } = this;
    if (r === free - 1 && !this.isTaken(r)) this.free = r;
    const result = work();
    this.free = free;
    return result;
  }

  // code whose temporaries do not outlive it
  isolated(work) {
    const free = this.free;
    work();
    this.free = free;
  }

  // r = a and b: evaluate a into r, test r, evaluate b into r
  shortCircuit(e, r) {
    const rest = this.block(), end = this.block();
    if (e.op === 'and' && this.style.bools === 'jump' && e.l.t === 'bin' && COMPARISONS.has(e.l.op)) {
      const no = this.block();
      this.condition(e.l, rest, no, rest);
      this.start(no);
      this.emit(S.set(E.reg(r), E.bool(false)));
      this.jump(end);
    } else {
      this.isolated(() => this.toRegister(e.l, r));
      if (e.op === 'and') this.branch(E.reg(r), rest, end, rest);
      else this.branch(E.reg(r), end, rest, rest);
    }
    this.start(rest);
    this.isolated(() => this.toRegister(e.r, r));
    this.jump(end);
    this.start(end);
  }

  compare(op, a, b) { return SWAPPED[op] && this.style.greater === 'swap' ? E.bin(SWAPPED[op], b, a) : E.bin(op, a, b); }

  // continue at `yes` or `no` depending on the truth of e; `near` is the one that is compiled next
  condition(e, yes, no, near) {
    if (e.t === 'paren') { this.condition(e.e, yes, no, near); return; }
    if (e.t === 'true' || e.t === 'num' || e.t === 'str') { this.jump(yes); return; }
    if (e.t === 'false' || e.t === 'nil') { this.jump(no); return; }
    if (e.t === 'un' && e.op === 'not') { this.condition(e.e, no, yes, near); return; }
    if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) {
      const next = this.block();
      if (e.op === 'and') this.condition(e.l, next, no, next);
      else this.condition(e.l, yes, next, next);
      this.start(next);
      this.condition(e.r, yes, no, near);
      return;
    }
    const free = this.free;
    let c;
    if (e.t === 'bin' && COMPARISONS.has(e.op) && this.rng.chance(0.7)) {
      const a = this.operand(e.l, [e.r]), b = this.operand(e.r);
      c = this.compare(e.op, a, b);
    } else {
      const old = this.style.bools;
      this.style.bools = 'value';
      c = this.operand(e);
      this.style.bools = old;
    }
    this.free = free;
    this.branch(c, yes, no, near);
  }

  // Values of an expression list as operands in fresh consecutive registers; the last one may stay open (E.va / E.mres).
  list(a) {
    const out = [];
    a.forEach((x, i) => {
      const last = i === a.length - 1;
      if (last && x.t === 'vararg') out.push(E.va(this.fn.nparams + 1));
      else if (last && isMulti(x)) out.push(E.mres(this.call(x, -1)));
      else if (isConst(x) && this.rng.chance(0.4)) out.push(this.known(this.constant(x), this.alloc()));
      else {
        const r = this.alloc();
        this.toRegister(x, r);
        out.push(E.reg(r));
      }
    });
    return out;
  }

  // Emits the call and returns its id. wanted: number of results the caller reads (-1 = all).
  call(e, wanted) {
    const free = this.free;
    let f, args = [];
    if (e.t === 'method') {
      // the object is computed where the method goes, or stays in its own register
      const base = this.free, o = this.operand(e.o, e.a);
      this.emit(S.set(E.reg(base + 1), o));
      this.emit(S.set(E.reg(base), E.index(o, E.str(e.name))));
      this.free = base + 2;
      f = E.reg(base);
      args = [E.reg(base + 1)];
    } else if (e.f.t === 'global' && this.rng.chance(0.4)) f = this.known(E.global(e.f.v), this.alloc());
    else {
      const base = this.alloc();
      this.toRegister(e.f, base);
      f = E.reg(base);
    }
    args.push(...this.list(e.a));
    this.free = free;
    const id = ++this.calls;
    if (wanted === 0 && this.rng.chance(0.5)) this.emit(S.call(E.call(f, args)));
    else this.emit(S.mcall(id, E.call(f, args)));
    return id;
  }

  closure(node) {
    const child = new FunctionCompiler(this.c, this, node);
    child.run();
    const ups = child.ups.map(b => {
      if (!this.owns(b)) return Up.up(this.upvalue(b));
      const r = this.registers.get(b);
      return this.c.byValue(b) ? Up.val(E.reg(r)) : Up.reg(r);
    });
    return E.closure(child.id, ups);
  }

  // array items are collected in registers and stored in groups, the others are stored one by one
  table(e, r) {
    const target = r === this.free - 1 ? r : this.alloc(), o = E.reg(target);
    const count = this.style.tables === 'sized' ? e.it.filter(x => !x.k).length : 0;
    if (count) {
      const id = ++this.calls;
      this.emit(S.mcall(id, E.call(E.global('table.create'), [E.num(count)])));
      this.emit(S.set(o, E.res(id, 1)));
    } else this.emit(S.set(o, E.table([])));
    let pending = [], next = 1;
    const base = this.free;
    const flush = (tail = null) => {
      const { length } = pending;
      if (this.style.lists === 'stores') pending.splice(0).forEach((v, i) => this.emit(S.setidx(o, E.num(next + i), v)));
      if (this.style.lists === 'apart' && tail && length) this.emit(S.setlist(o, next, pending.splice(0), null)); // the open end has an instruction of its own
      if (pending.length || tail) this.emit(S.setlist(o, next + length - pending.length, pending, tail));
      next += length;
      pending = [];
      this.free = base;
    };
    e.it.forEach((x, i) => {
      if (x.k) {
        const free = this.free;
        const k = this.operand(x.k, [x.v]), v = this.operand(x.v);
        this.emit(S.setidx(o, k, v));
        this.free = free;
        return;
      }
      if (i === e.it.length - 1 && isMulti(x.v)) {
        flush(this.list([x.v])[0]);
        return;
      }
      pending.push(...this.list([x.v, { t: 'nil' }]).slice(0, 1));
      if (pending.length === 5) flush();
    });
    flush();
    if (target === r) return;
    this.free = target;
    this.emit(S.set(E.reg(r), o));
  }

  // ---- statements ----
  stats(list) {
    for (const s of list) {
      if (this.current.term) this.start(this.block()); // code behind return/break
      const free = this.free;
      this.stat(s);
      if (s.t !== 'local' && s.t !== 'localfunc') this.free = free;
    }
  }
  scoped(list) {
    this.enterScope();
    this.stats(list);
    this.leaveScope(!this.current.term);
  }

  stat(s) {
    switch (s.t) {
      case 'local': this.localStat(s); return;
      case 'localfunc': {
        const r = this.declare(s.b);
        if (this.rng.chance(0.5)) this.emit(S.set(E.reg(r), E.nil()));
        this.emit(S.set(E.reg(r), this.closure(s.f)));
        return;
      }
      case 'assign': this.assign(s); return;
      case 'compound': this.assign({ l: [s.l], r: [{ t: 'bin', op: s.op, l: s.l, r: s.r }] }); return;
      case 'call': this.call(s.e, 0); return;
      case 'do': this.scoped(s.b); return;
      case 'if': this.ifStat(s); return;
      case 'while': this.whileStat(s); return;
      case 'repeat': this.repeatStat(s); return;
      case 'fornum': this.numericFor(s); return;
      case 'forin': this.genericFor(s); return;
      case 'return': this.finish(this.list(s.r)); return;
      case 'break': case 'continue': {
        const loop = this.loops[this.loops.length - 1];
        this.closeScopes(s.t === 'break' ? loop.breakDepth : loop.depth);
        this.jump(s.t === 'break' ? loop.exit : loop.next);
        return;
      }
      case 'label': { const b = this.label(s.n); this.jump(b); this.start(b); return; }
      case 'goto': this.jump(this.label(s.n)); return;
    }
    throw new Error('minicompiler: statement ' + s.t);
  }
  label(n) {
    if (!this.labels.has(n)) this.labels.set(n, this.block());
    return this.labels.get(n);
  }

  // Puts the values of an expression list into n registers from `base` on, which is this.free.
  adjust(r, n) {
    const base = this.free;
    r.forEach((x, i) => {
      if (i === r.length - 1 && isMulti(x) && i < n - 1) {
        const count = n - i;
        if (x.t === 'vararg') for (let j = 0; j < count; j++) this.emit(S.set(E.reg(base + i + j), E.param(this.fn.nparams + 1 + j)));
        else {
          const id = this.call(x, count);
          for (let j = 0; j < count; j++) this.emit(S.set(E.reg(base + i + j), E.res(id, j + 1)));
        }
        this.free = base + n;
        return;
      }
      const target = this.alloc();
      this.toRegister(x, target);
    });
    for (; this.free < base + n;) this.emit(S.set(E.reg(this.alloc()), E.nil()));
    this.free = base + n;
    return base;
  }

  localStat(s) {
    const base = this.adjust(s.r, s.vs.length);
    s.vs.forEach((b, i) => this.declare(b, base + i));
  }

  assign(s) {
    if (s.l.length === 1 && s.r.length === 1) {
      const [target] = s.l, [value] = s.r;
      if (target.t === 'local_' && this.owns(target.b)) { this.assignLocal(target.b, value); return; }
      if (target.t === 'index') {
        const o = this.operand(target.o, [target.k, value]), k = this.operand(target.k, [value]);
        this.emit(S.setidx(o, k, this.operand(value)));
        return;
      }
      this.store(target, this.operand(value));
      return;
    }
    // i, list[i] = i + 1, x: the key is the old value of i
    const kept = e => {
      if (e.t !== 'local_' || !s.l.some(t => t.t === 'local_' && t.b === e.b)) return this.operand(e, s.l.concat(s.r));
      const r = this.alloc();
      this.toRegister(e, r);
      return E.reg(r);
    };
    const places = s.l.map(t => (t.t === 'index' ? { o: kept(t.o), k: kept(t.k) } : null));
    const base = this.adjust(s.r, s.l.length);
    s.l.forEach((t, i) => {
      if (places[i]) this.emit(S.setidx(places[i].o, places[i].k, E.reg(base + i)));
      else this.store(t, E.reg(base + i));
    });
  }
  store(target, v) {
    if (target.t === 'global') this.emit(S.set(E.global(target.v), v));
    else if (this.owns(target.b)) this.emit(S.set(E.reg(this.registers.get(target.b)), v));
    else this.emit(S.set(E.up(this.upvalue(target.b)), v));
  }
  assignLocal(b, value) {
    let reads = this.c.facts.captured.has(b);
    walk(value, n => { if (n.t === 'local_' && n.b === b) reads = true; });
    const single = ['bin', 'un', 'index', 'nil', 'true', 'false', 'num', 'str', 'local_', 'global'].includes(value.t) && !['and', 'or'].includes(value.op);
    if (reads && !(single && this.style.bools === 'value')) this.store({ t: 'local_', b }, this.operand(value));
    else this.toRegister(value, this.registers.get(b));
  }

  ifStat(s) {
    const end = this.block();
    s.cl.forEach((c, i) => {
      const body = this.block(), last = i === s.cl.length - 1;
      const next = last && !s.els ? end : this.block();
      this.condition(c.c, body, next, body);
      this.start(body);
      this.scoped(c.b);
      if (!this.current.term) this.jump(end);
      if (next !== end) this.start(next);
      if (last && s.els) {
        this.scoped(s.els);
        if (!this.current.term) this.jump(end);
      }
    });
    this.start(end);
  }

  // `break` closes the scopes from breakDepth on, `continue` those from depth on
  loop(exit, next, body, more = {}) {
    this.loops.push({ exit, next, depth: this.scopes.length, breakDepth: this.scopes.length, ...more });
    body();
    this.loops.pop();
  }

  whileStat(s) {
    const head = this.block(), body = this.block(), exit = this.block();
    this.jump(head);
    this.start(head);
    this.condition(s.c, body, exit, body);
    this.start(body);
    this.loop(exit, head, () => this.scoped(s.b));
    if (!this.current.term) this.jump(head);
    this.start(exit);
  }

  repeatStat(s) {
    const head = this.block(), test = this.block(), exit = this.block();
    this.jump(head);
    this.start(head);
    this.enterScope();
    // `continue` goes to the condition, which still sees the locals of the body: they are closed behind it
    this.loop(exit, test, () => this.stats(s.b), { breakDepth: this.scopes.length - 1 });
    if (!this.current.term) this.jump(test);
    this.start(test);
    const yes = this.block(), no = this.block();
    this.condition(s.c, yes, no, yes);
    this.start(yes);
    this.closeScopes(this.scopes.length - 1);
    this.jump(exit);
    this.start(no);
    this.closeScopes(this.scopes.length - 1);
    this.jump(head);
    this.leaveScope(false);
    this.start(exit);
  }

  // Branch on "the counter has not passed the limit".
  counterTest(i, limit, step, yes, no) {
    if (step.t === 'num') { this.branch(E.bin(step.v > 0 ? '<=' : '>=', i, limit), yes, no); return; }
    const down = this.block(), up = this.block();
    this.branch(E.bin('<=', step, E.num(0)), down, up);
    this.start(down);
    this.branch(E.bin('>=', i, limit), yes, no);
    this.start(up);
    this.branch(E.bin('<=', i, limit), yes, no);
  }

  numericFor(s) {
    this.enterScope();
    // start, limit and step stay in registers for the whole loop
    const base = this.alloc(3);
    const keep = (e, r) => { if (e.t === 'num' && this.rng.chance(0.6)) return this.known(E.num(e.v), r); this.toRegister(e, r); return E.reg(r); };
    const start = keep(s.a, base), limit = keep(s.b, base + 1), step = s.c ? keep(s.c, base + 2) : this.known(E.num(1), base + 2);
    const style = this.style.numfor;
    if (style === 'table') this.tableFor(s, start, limit, step);
    else {
      const i = E.var('i' + this.loops.length + '_' + this.temps++), body = this.block(), next = this.block(), exit = this.block();
      const isRotated = style === 'rotated' || style === 'wrapping', head = isRotated ? null : this.block();
      const minus = (a, b) => (a.t === 'num' && b.t === 'num' ? E.num(a.v - b.v) : E.bin('-', a, b));
      const advance = () => this.emit(S.set(i, E.bin('+', i, step)));
      this.emit(S.set(i, style === 'pre' ? minus(start, step) : start));
      if (isRotated) this.counterTest(i, limit, step, body, exit);
      else {
        this.jump(head);
        this.start(head);
        if (style === 'pre') advance();
        this.counterTest(i, limit, step, body, exit);
      }
      this.start(body);
      this.forBody(exit, next, () => {
        const r = this.declare(s.v);
        this.emit(S.set(E.reg(r), i));
        this.stats(s.body);
      });
      this.start(next);
      const isWrapping = style === 'wrapping' && step.t === 'num', old = E.var('old' + this.temps++), go = isWrapping ? this.block() : body;
      if (isWrapping) this.emit(S.set(old, i));
      if (style !== 'pre') advance();
      if (isRotated) this.counterTest(i, limit, step, go, exit);
      else this.jump(head);
      if (isWrapping) {
        this.start(go);
        this.branch(E.bin(step.v > 0 ? '>=' : '<=', old, i), exit, body);
      }
      this.start(exit);
    }
    this.leaveScope();
  }

  // loop body in a scope of its own; falls through to `next`
  forBody(exit, next, work, more) {
    this.loop(exit, next, () => {
      this.enterScope();
      work();
      this.leaveScope(!this.current.term);
    }, more);
    if (!this.current.term) this.jump(next);
  }

  // state = { nil, counter, enclosing state, step, limit }
  tableFor(s, start, limit, step) {
    const outer = this.loops.map(l => l.state).filter(Boolean).pop();
    const state = this.stateRegister === undefined ? (this.stateRegister = 240) : this.stateRegister;
    const fresh = this.alloc(4), field = i => E.index(E.reg(state), E.num(i));
    const head = this.block(), body = this.block(), next = this.block(), exit = this.block();
    this.emit(S.mcall(++this.calls, E.call(E.global('table.create'), [E.num(5)])));
    this.emit(S.set(E.reg(fresh), E.res(this.calls, 1)));
    this.emit(S.set(E.reg(fresh + 1), E.bin('-', start, step)));
    this.emit(S.setlist(E.reg(fresh), 1, [E.nil(), E.reg(fresh + 1), outer ? E.reg(state) : E.nil(), step, limit], null));
    this.emit(S.set(E.reg(state), E.reg(fresh)));
    this.free = fresh + 4;
    this.jump(head);
    this.start(head);
    const [counter, by, last] = [fresh + 1, fresh + 2, fresh + 3].map(r => E.reg(r));
    this.emit(S.set(counter, field(2)));
    this.emit(S.set(by, field(4)));
    this.emit(S.set(last, field(5)));
    this.emit(S.set(counter, E.bin('+', counter, by)));
    this.emit(S.setidx(E.reg(state), E.num(2), counter));
    const run = this.block();
    this.counterTest(counter, last, step.t === 'num' ? step : by, run, exit);
    this.start(run);
    this.jump(body);
    this.start(body);
    this.forBody(exit, next, () => {
      const r = this.declare(s.v);
      this.emit(S.set(E.reg(r), counter));
      this.stats(s.body);
    }, { state: true });
    this.start(next);
    this.jump(head);
    this.start(exit);
    this.emit(S.set(E.reg(state), field(3)));
  }

  genericFor(s) {
    this.enterScope();
    const plain = this.style.genfor === 'calls' && this.isIteratorCall(s.ex);
    const base = plain ? this.adjust(s.ex, 3) : 0;
    const driver = this.loops.length;
    if (!plain) {
      const args = this.list(s.ex);
      this.emit(S.geninit(driver, args));
    }
    const head = this.style.genfor === 'rotated' ? null : this.block(), body = this.block(), next = this.block(), exit = this.block();
    // fetch the next values and leave them in `values`
    const values = this.alloc(s.vs.length);
    const advance = () => {
      const id = ++this.calls;
      if (plain) this.emit(S.mcall(id, E.call(E.reg(base), [E.reg(base + 1), E.reg(base + 2)])));
      else this.emit(S.gennext(driver, id));
      const go = this.block();
      const test = this.rng.int(plain ? 3 : 2); // the third way is only seen in VMs without generic for
      if (test === 0) this.branch(E.bin('==', E.res(id, 1), E.nil()), exit, go);
      else if (test === 1) this.branch(E.bin('~=', E.res(id, 1), E.nil()), go, exit);
      else this.branch(E.res(id, 1), go, exit);
      this.start(go);
      if (plain) this.emit(S.set(E.reg(base + 2), E.res(id, 1)));
      s.vs.forEach((b, i) => this.emit(S.set(E.reg(values + i), E.res(id, i + 1))));
      this.jump(body);
    };
    if (head) { this.jump(head); this.start(head); }
    advance();
    this.start(body);
    this.forBody(exit, next, () => {
      s.vs.forEach((b, i) => this.declare(b, values + i));
      this.stats(s.body);
    });
    this.start(next);
    if (head) this.jump(head);
    else advance();
    this.start(exit);
    this.leaveScope();
  }

  // `for x in t` over a table directly only works through geninit
  isIteratorCall(ex) {
    return ex.length > 1 || (ex[0].t === 'call' && ex[0].f.t === 'global' && ['pairs', 'ipairs'].includes(ex[0].f.v));
  }
}

function compile(source, opt = {}) {
  const ast = typeof source === 'string' ? parse(source) : source;
  return new Compiler(ast, random(opt.seed === undefined ? 1 : opt.seed), opt.style || {}).main(ast);
}

module.exports = { compile, random };

'use strict';
/*
 * Lua source -> register bytecode in the manner of Lua 5.1: what the virtual machines of test/vmgen execute.
 *
 *   compile(chunks, options) -> { main: Proto, protos: [Proto] }      chunks: parsed sources that run one after the other in one function
 *   Proto  { id, nparams, vararg, nregs, code: [Instr], children: [Proto], constants: [Const], captures: [Capture] }
 *   Capture { kind: 'reg'|'value'|'up', index }: where the enclosing function finds an upvalue when it creates the closure
 *   Instr  { op, line, ...operands }; jump targets (`to`) are references to other Instr objects, so passes can move code around
 *
 * Registers count from 0; parameters come first, every local variable has its own register, temporaries lie above.
 * An operand called "rk" is { r: register } or { k: Const }, Const = { t: 'nil'|'true'|'false'|'num'|'str', v, fl, i64 } (AST literals).
 *
 *   MOVE a b | LOADK a k | LOADBOOL a value [to: and jump] | LOADNIL a b (a..b) | GETUPVAL a u | SETUPVAL a u | GETGLOBAL a k | SETGLOBAL a k
 *   GETTABLE a b rk:c | SETTABLE a rk:b rk:c | NEWTABLE a | SELF a b rk:c | CONCAT a b c (b..c)
 *   ARITH a sign rk:b rk:c | UNARY a sign b | COMPARE a sign rk:b rk:c          results are values
 *   JMP to | CMPJ sign want rk:b rk:c to | TESTJ b want to | TESTSETJ a b want to       jump when the outcome is `want`
 *   CALL a nargs nres | TAILCALL a nargs | RETURN a n | VARARG a n               -1 = as many as there are ("open")
 *   FORPREP a to | FORLOOP a to | TFORPREP a nvars to | TFORLOOP a nvars to | FORPOP loop:'numeric'|'generic' (that loop has been left)
 *   SETLIST a n base | CLOSE a | CLOSURE a proto | PARAMETERS n (copy the first arguments; only machines put it in)
 */
const COMPARISONS = { '==': ['==', true], '~=': ['==', false], '<': ['<', true], '<=': ['<=', true], '>': ['<', true, true], '>=': ['<=', true, true] };
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '^', '//', '&', '|', '~', '<<', '>>']);
const CONSTANTS = new Set(['nil', 'true', 'false', 'num', 'str']);
const FIELDS_PER_FLUSH = 50; // items a table constructor collects in registers before SETLIST stores them

const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';
const isTruthy = k => k.t !== 'nil' && k.t !== 'false';
const constantKey = k => `${k.t}:${k.fl ? 'f' : ''}${Object.is(k.v, -0) ? '-0' : k.i64 || k.v}`;
const text = v => ({ t: 'str', v });

/** Visits every AST node below n, nested functions included. */
function walk(n, visit) {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) { for (const x of n) walk(x, visit); return; }
  if (n.t) visit(n);
  for (const [key, child] of Object.entries(n)) {
    const isBinding = key === 'vs' || key === 'params' || key === 'free' || key === 'parent' || (key === 'v' && n.t === 'fornum')
      || (key === 'b' && (n.t === 'local_' || n.t === 'localfunc'));
    if (!isBinding && child && typeof child === 'object') walk(child, visit);
  }
}

function contains(e, test) {
  let found = false;
  walk(e, n => { found = found || test(n); });
  return found;
}
const hasCall = e => contains(e, n => n.t === 'call' || n.t === 'method');

/** Which variables closures use, and which of those ever change after their declaration. */
function variableFacts(chunks) {
  const captured = new Set(), changing = new Set();
  for (const chunk of chunks) {
    for (const f of chunk.funcs) for (const b of f.free) captured.add(b);
    walk(chunk.main.body, n => {
      const targets = n.t === 'assign' || n.t === 'assignin' ? n.l : n.t === 'compound' ? [n.l] : [];
      for (const l of targets) if (l.t === 'local_') changing.add(l.b);
      if (n.t === 'localfunc') changing.add(n.b); // its own closure refers to it before it has a value
      if (n.t === 'local' && !n.r.length) for (const b of n.vs) changing.add(b);
    });
  }
  return { captured, changing };
}

class Label {
  constructor() { this.at = -1; }
}

class FunctionCompiler {
  constructor(program, parent, node, chunks) {
    this.program = program;
    this.options = program.options;
    this.facts = program.facts;
    this.parent = parent;
    this.node = node;
    this.chunks = chunks;
    this.registers = new Map(); // binding -> register
    this.ups = []; // captured bindings of enclosing functions, in upvalue order
    this.scopes = [];
    this.free = 0; // first unused register
    this.variables = 0; // registers below this one belong to variables
    this.constants = new Map();
    this.line = 1;
    this.proto = { id: program.protos.length, nparams: node.params.length, vararg: node.va, nregs: 0, code: [], children: [], constants: [], captures: [] };
    program.protos.push(this.proto);
  }

  run() {
    this.openScope();
    for (const b of this.node.params) this.declare(b, this.reserve());
    for (const chunk of this.chunks) {
      this.lineStarts = chunk.lineStarts;
      this.statements(chunk.main ? chunk.main.body : chunk.body);
    }
    this.emit('RETURN', { a: 0, n: 0 });
    const { code } = this.proto;
    for (const instr of code) if (instr.to) instr.to = code[instr.to.at];
    return this.proto;
  }

  // ---- code, registers, scopes ------------------------------------------------------------------------------------------------------
  emit(op, operands) {
    const instr = { op, line: this.line, ...operands };
    this.proto.code.push(instr);
    return instr;
  }
  mark(label) { label.at = this.proto.code.length; }
  setLine(p) {
    if (p === undefined) return;
    const { lineStarts } = this;
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= p) lo = mid; else hi = mid - 1;
    }
    this.line = lo + 1;
  }

  reserve(n = 1) {
    const r = this.free;
    this.free += n;
    if (this.free > this.options.maxRegisters) throw new Error('vmgen: function needs too many registers');
    this.proto.nregs = Math.max(this.proto.nregs, this.free);
    return r;
  }
  declare(b, register) {
    this.registers.set(b, register);
    this.variables = register + 1;
    this.scopes[this.scopes.length - 1].locals.push(b);
  }
  // may be used as working space before the final value is stored
  isWorkspace(t) { return t === this.free - 1 && t >= this.variables; }

  openScope(loop = null) { this.scopes.push({ locals: [], loop, base: this.free, variables: this.variables, labels: new Map() }); }
  closeScope(closeVariables) {
    const scope = this.scopes[this.scopes.length - 1];
    if (closeVariables) this.closeFrom(scope.locals);
    this.scopes.pop();
    this.free = scope.base;
    this.variables = scope.variables;
  }
  // CLOSE detaches the closures' view of these variables from their registers
  closeFrom(bindings) {
    const open = bindings.filter(b => this.byReference(b)).map(b => this.registers.get(b));
    if (open.length) this.emit('CLOSE', { a: Math.min(...open) });
  }
  byReference(b) { return this.facts.captured.has(b) && (!this.options.captureValues || this.facts.changing.has(b)); }

  register(b) { return this.registers.get(b); }
  upvalue(b) {
    let i = this.ups.indexOf(b);
    if (i < 0) i = this.ups.push(b) - 1;
    return i;
  }

  // ---- operands ----------------------------------------------------------------------------------------------------------------------
  // true when evaluating `later` may change the variable, so its present value has to be saved first
  mayChange(b, later) { return this.facts.captured.has(b) && this.facts.changing.has(b) && later.some(hasCall); }

  /** Register that holds the value of e: the variable's own one or a new temporary. */
  operand(e, later = []) {
    if (e.t === 'local_' && this.registers.has(e.b) && !this.mayChange(e.b, later)) return this.register(e.b);
    const t = this.reserve();
    this.exp(e, t);
    return t;
  }

  constant(k) {
    const key = constantKey(k);
    if (!this.constants.has(key)) this.constants.set(key, this.proto.constants.push(k) - 1);
    return this.constants.get(key);
  }

  rk(e, later = []) {
    if (!CONSTANTS.has(e.t)) return { r: this.operand(e, later) };
    if (this.constant(e) < this.options.rkLimit) return { k: e };
    const t = this.reserve();
    this.exp(e, t);
    return { r: t };
  }

  /** Operands of the instruction that fills register t begin in t itself, if it is not a variable: char.Head.Name is R5 = R5.Name. */
  operandsFrom(t) { if (this.isWorkspace(t)) this.free = t; }

  // ---- expressions -------------------------------------------------------------------------------------------------------------------
  /** Puts the value of e into register t, which the expression itself does not read. Temporaries above are released again. */
  exp(e, t) {
    const mark = this.free;
    switch (e.t) {
      case 'nil': this.emit('LOADNIL', { a: t, b: t }); break;
      case 'true': case 'false': this.emit('LOADBOOL', { a: t, value: e.t === 'true' }); break;
      case 'num': case 'str': this.constant(e); this.emit('LOADK', { a: t, k: e }); break;
      case 'vararg': this.emit('VARARG', { a: t, n: 1 }); break;
      case 'local_':
        if (!this.registers.has(e.b)) this.emit('GETUPVAL', { a: t, u: this.upvalue(e.b), cell: this.byReference(e.b) });
        else if (this.register(e.b) !== t) this.emit('MOVE', { a: t, b: this.register(e.b) });
        break;
      case 'global': this.constant(text(e.v)); this.emit('GETGLOBAL', { a: t, k: text(e.v) }); break;
      case 'paren': case 'cast': this.exp(e.e, t); break;
      case 'index': this.index(e, t); break;
      case 'call': case 'method': this.callTo(e, t); break;
      case 'interp': this.exp(this.formatCall(e), t); break;
      case 'func': this.closure(e, t); break;
      case 'un': {
        this.operandsFrom(t);
        const b = this.operand(e.e);
        this.emit('UNARY', { a: t, sign: e.op, b });
        break;
      }
      case 'bin': this.binary(e, t); break;
      case 'table': this.table(e, t); break;
      case 'ifexp': {
        const otherwise = new Label(), end = new Label();
        this.condJump(e.c, false, otherwise);
        this.exp(e.a, t);
        this.emit('JMP', { to: end });
        this.mark(otherwise);
        this.exp(e.b, t);
        this.mark(end);
        break;
      }
      default: throw new Error(`vmgen: expression '${e.t}' is not supported`);
    }
    this.free = mark;
  }

  index(e, t) {
    if (!e.safe) this.operandsFrom(t);
    const o = this.operand(e.o, [e.k]);
    if (!e.safe) {
      this.emit('GETTABLE', { a: t, b: o, c: this.rk(e.k) });
      return;
    }
    const isNil = new Label(), end = new Label(); // o?.k
    this.emit('CMPJ', { sign: '==', want: true, b: { r: o }, c: this.rk({ t: 'nil' }), to: isNil });
    this.emit('GETTABLE', { a: t, b: o, c: this.rk(e.k) });
    this.emit('JMP', { to: end });
    this.mark(isNil);
    this.emit('LOADNIL', { a: t, b: t });
    this.mark(end);
  }

  // `a{b}c` is ("a%*c"):format(b)
  formatCall(e) {
    const format = e.parts.map(p => (typeof p === 'string' ? p.replace(/%/g, '%%') : '%*')).join('');
    return { t: 'method', o: text(format), name: 'format', a: e.parts.filter(p => typeof p !== 'string').map(p => (isMulti(p) ? { t: 'paren', e: p } : p)) };
  }

  binary(e, t) {
    if (e.op === 'and' || e.op === 'or') {
      const end = new Label();
      this.valueJump(e.l, e.op === 'or', t, end);
      this.exp(e.r, t);
      this.mark(end);
    } else if (e.op === '..') {
      const items = [];
      for (let x = e; ; x = x.r) {
        if (x.t !== 'bin' || x.op !== '..') { items.push(x); break; }
        items.push(x.l);
      }
      this.operandsFrom(t);
      const first = this.free;
      for (const x of items) this.exp(x, this.reserve());
      this.emit('CONCAT', { a: t, b: first, c: this.free - 1 });
    } else if (ARITHMETIC.has(e.op)) {
      this.operandsFrom(t);
      const b = this.rk(e.l, [e.r]);
      this.emit('ARITH', { a: t, sign: e.op, b, c: this.rk(e.r) });
    } else if (this.options.valueCompare) {
      this.operandsFrom(t);
      const { sign, want, b, c } = this.comparison(e);
      this.emit('COMPARE', { a: t, sign, want, b, c });
    } else {
      const yes = new Label(), end = new Label();
      this.condJump(e, true, yes);
      this.emit('LOADBOOL', { a: t, value: false, to: end });
      this.mark(yes);
      this.emit('LOADBOOL', { a: t, value: true });
      this.mark(end);
    }
  }

  comparison(e) {
    const [sign, want, swap] = COMPARISONS[e.op];
    const l = this.rk(e.l, [e.r]);
    const r = this.rk(e.r);
    return swap ? { sign, want, b: r, c: l } : { sign, want, b: l, c: r };
  }

  /** Jumps to the label when the truth of e is `want`, otherwise falls through. */
  condJump(e, want, label) {
    const mark = this.free;
    if (CONSTANTS.has(e.t)) {
      if (isTruthy(e) === want) this.emit('JMP', { to: label });
    } else if (e.t === 'un' && e.op === 'not') {
      this.condJump(e.e, !want, label);
    } else if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) {
      if ((e.op === 'or') === want) {
        this.condJump(e.l, want, label);
        this.condJump(e.r, want, label);
      } else {
        const skip = new Label();
        this.condJump(e.l, !want, skip);
        this.condJump(e.r, want, label);
        this.mark(skip);
      }
    } else if (e.t === 'bin' && COMPARISONS[e.op]) {
      const c = this.comparison(e);
      this.emit('CMPJ', { sign: c.sign, want: c.want === want, b: c.b, c: c.c, to: label });
    } else {
      this.emit('TESTJ', { b: this.operand(e), want, to: label });
    }
    this.free = mark;
  }

  /** Like condJump, but t holds the value of e when the jump is taken (and is undefined otherwise). */
  valueJump(e, want, t, label) {
    if (e.t === 'local_' && this.registers.has(e.b)) {
      this.emit('TESTSETJ', { a: t, b: this.register(e.b), want, to: label });
    } else if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) {
      if ((e.op === 'or') === want) {
        this.valueJump(e.l, want, t, label);
        this.valueJump(e.r, want, t, label);
      } else {
        const skip = new Label();
        this.condJump(e.l, !want, skip);
        this.valueJump(e.r, want, t, label);
        this.mark(skip);
      }
    } else if (e.t === 'bin' && COMPARISONS[e.op] && !this.options.valueCompare) {
      const skip = new Label();
      this.condJump(e, !want, skip);
      this.emit('LOADBOOL', { a: t, value: want });
      this.emit('JMP', { to: label });
      this.mark(skip);
    } else {
      this.exp(e, t);
      this.emit('TESTJ', { b: t, want, to: label });
    }
  }

  // Calls leave their results where the function was
  callTo(e, t) {
    const base = this.isWorkspace(t) ? t : this.reserve();
    this.call(e, 1, base);
    if (base !== t) this.emit('MOVE', { a: t, b: base });
  }

  /** Call with the function in register `base` (the topmost one); the results start there too. */
  call(e, nres, base, tail = false) {
    if (e.t === 'method') {
      this.operandsFrom(base);
      const o = this.operand(e.o);
      this.free = base + 1;
      this.reserve();
      this.emit('SELF', { a: base, b: o, c: this.rk(text(e.name)) });
      this.free = base + 2;
    } else {
      this.exp(e.f, base);
    }
    if (e.safe) throw new Error('vmgen: safe calls are not supported');
    const open = this.openList(e.a);
    this.setLine(e.p);
    const nargs = open ? -1 : this.free - base - 1;
    if (tail) this.emit('TAILCALL', { a: base, nargs });
    else this.emit('CALL', { a: base, nargs, nres });
    this.free = base + 1;
    if (nres > 1) this.reserve(nres - 1);
  }

  /** Evaluates a list into consecutive new registers. Returns true when its last item delivers all of its values. */
  openList(list) {
    for (const [i, e] of list.entries()) {
      const t = this.reserve();
      if (i < list.length - 1 || !isMulti(e)) this.exp(e, t);
      else if (e.t === 'vararg') { this.emit('VARARG', { a: t, n: -1 }); return true; } else { this.call(e, -1, t); return true; }
    }
    return false;
  }

  /** Evaluates a list into exactly n consecutive new registers. */
  fixedList(list, n) {
    const first = this.free;
    for (const [i, e] of list.entries()) {
      const wanted = n - i;
      if (i === list.length - 1 && isMulti(e) && wanted > 1) {
        const t = this.reserve();
        if (e.t === 'vararg') { this.reserve(wanted - 1); this.emit('VARARG', { a: t, n: wanted }); } else this.call(e, wanted, t);
        return first;
      }
      const t = this.reserve();
      this.exp(e, t);
      if (wanted <= 0) this.free = t; // evaluated for its effects only
    }
    const missing = n - list.length;
    if (missing > 0) {
      const t = this.reserve(missing);
      this.emit('LOADNIL', { a: t, b: t + missing - 1 });
    }
    return first;
  }

  closure(f, t) {
    const child = new FunctionCompiler(this.program, this, f, [{ body: f.body, lineStarts: this.lineStarts }]);
    const proto = child.run();
    this.proto.children.push(proto);
    const captures = child.ups.map(b => {
      if (!this.registers.has(b)) return { kind: 'up', index: this.upvalue(b) };
      return { kind: this.byReference(b) ? 'reg' : 'value', index: this.register(b) };
    });
    proto.captures = captures;
    this.emit('CLOSURE', { a: t, proto });
  }

  // Items with keys are stored at once, the others wait in registers behind the table
  table(e, target) {
    const t = this.isWorkspace(target) ? target : this.reserve();
    this.emit('NEWTABLE', { a: t, size: e.it.length });
    let pending = 0, stored = 0;
    const flush = open => {
      if (!pending && !open) return;
      this.emit('SETLIST', { a: t, n: open ? -1 : pending, base: stored });
      stored += pending;
      pending = 0;
      this.free = t + 1;
    };
    for (const [i, { k, v }] of e.it.entries()) {
      if (k) {
        const mark = this.free;
        const key = this.rk(k, [v]);
        this.emit('SETTABLE', { a: t, b: key, c: this.rk(v) });
        this.free = mark;
      } else if (i === e.it.length - 1 && isMulti(v)) {
        this.openList([v]);
        flush(true);
      } else {
        this.exp(v, this.reserve());
        if (++pending === FIELDS_PER_FLUSH) flush(false);
      }
    }
    flush(false);
    if (t !== target) this.emit('MOVE', { a: target, b: t });
  }

  // ---- statements --------------------------------------------------------------------------------------------------------------------
  statements(list) {
    const { labels } = this.scopes[this.scopes.length - 1];
    for (const s of list) {
      if (s.t === 'label') labels.set(s.n, { label: new Label(), locals: null });
    }
    for (const s of list) {
      const mark = this.free;
      this.setLine(s.p);
      this.statement(s);
      if (!['local', 'localfunc', 'localin'].includes(s.t)) this.free = mark;
    }
  }
  block(list, loop = null) {
    this.openScope(loop);
    this.statements(list);
    this.closeScope(true);
  }

  statement(s) {
    switch (s.t) {
      case 'local': {
        if (s.vs.some(b => b.attr === 'close')) throw new Error('vmgen: <close> variables are not supported');
        const first = this.fixedList(s.r, s.vs.length);
        this.free = first + s.vs.length;
        s.vs.forEach((b, i) => this.declare(b, first + i));
        break;
      }
      case 'localfunc': {
        const r = this.reserve();
        this.declare(s.b, r);
        this.closure(s.f, r);
        break;
      }
      case 'localin': {
        const first = this.reserve(s.vs.length);
        const o = this.operand(s.e);
        s.vs.forEach((b, i) => this.emit('GETTABLE', { a: first + i, b: o, c: this.rk(text(b.name)) }));
        this.free = first + s.vs.length;
        s.vs.forEach((b, i) => this.declare(b, first + i));
        break;
      }
      case 'assign': if (s.l.length === 1 && s.r.length === 1) this.assignOne(s.l[0], s.r[0]); else this.assignMany(s.l, s.r); break;
      case 'compound': this.compound(s); break;
      case 'call': this.call(s.e, 0, this.reserve()); break;
      case 'do': this.block(s.b); break;
      case 'if': this.ifStatement(s); break;
      case 'while': this.whileLoop(s); break;
      case 'repeat': this.repeatLoop(s); break;
      case 'fornum': this.numericFor(s); break;
      case 'forin': this.genericFor(s); break;
      case 'return': this.returnStatement(s); break;
      case 'break': this.leaveLoop('break'); break;
      case 'continue': this.leaveLoop('continue'); break;
      case 'goto': this.goto(s.n); break;
      case 'label': {
        const scope = this.scopes[this.scopes.length - 1];
        const entry = scope.labels.get(s.n);
        entry.locals = scope.locals.slice(); // the variables a jump back to the label leaves alone
        this.mark(entry.label);
        break;
      }
      case 'type': break;
      default: throw new Error(`vmgen: statement '${s.t}' is not supported`);
    }
  }

  assignOne(l, e) {
    if (l.t === 'local_' && this.registers.has(l.b)) {
      // the value may be built up in several steps, which must not disturb an old value that is still needed
      const steps = ['and', 'or'].includes(e.op) || e.t === 'ifexp' || (e.t === 'index' && e.safe)
        || (e.t === 'bin' && COMPARISONS[e.op] && !this.options.valueCompare);
      const visible = this.facts.captured.has(l.b) || contains(e, n => n.t === 'local_' && n.b === l.b);
      const r = this.register(l.b);
      if (steps && visible) this.emit('MOVE', { a: r, b: this.temporary(e) }); else this.exp(e, r);
      return;
    }
    const target = this.target(l, [e]);
    if (l.t === 'index') this.store(target, this.rk(e)); else this.store(target, { r: this.operand(e) });
  }
  temporary(e) {
    const t = this.reserve();
    this.exp(e, t);
    return t;
  }

  assignMany(targets, values) {
    const assigned = new Set(targets.filter(l => l.t === 'local_').map(l => l.b));
    const places = targets.map(l => this.target(l, [...targets, ...values], assigned));
    const first = this.fixedList(values, targets.length);
    places.forEach((place, i) => this.store(place, { r: first + i }));
  }

  /** Evaluates table and key of an assignment target. `later` is evaluated before the store, `assigned` written before it. */
  target(l, later, assigned = new Set()) {
    if (l.t !== 'index') return l;
    const part = (e, following, asRk) => {
      if (e.t === 'local_' && assigned.has(e.b)) return asRk ? { r: this.temporary(e) } : this.temporary(e);
      return asRk ? this.rk(e, following) : this.operand(e, following);
    };
    const o = part(l.o, [l.k, ...later], false);
    return { t: 'index', o, k: part(l.k, later, true) };
  }

  store(place, value) { // value: rk for tables, { r } for everything else
    if (place.t === 'index') this.emit('SETTABLE', { a: place.o, b: place.k, c: value });
    else if (place.t === 'global') { this.constant(text(place.v)); this.emit('SETGLOBAL', { a: value.r, k: text(place.v) }); }
    else if (!this.registers.has(place.b)) this.emit('SETUPVAL', { a: value.r, u: this.upvalue(place.b) });
    else if (this.register(place.b) !== value.r) this.emit('MOVE', { a: this.register(place.b), b: value.r });
  }

  compound(s) {
    const isRegister = s.l.t === 'local_' && this.registers.has(s.l.b);
    const place = this.target(s.l, [s.r]);
    if (isRegister && s.op !== '..') {
      const b = { r: this.operand(s.l, [s.r]) };
      this.emit('ARITH', { a: this.register(s.l.b), sign: s.op, b, c: this.rk(s.r) });
      return;
    }
    const t = this.reserve();
    if (place.t === 'index') this.emit('GETTABLE', { a: t, b: place.o, c: place.k }); else this.exp(s.l, t);
    if (s.op === '..') {
      const second = this.reserve();
      this.exp(s.r, second);
      this.emit('CONCAT', { a: t, b: t, c: second });
    } else {
      this.emit('ARITH', { a: t, sign: s.op, b: { r: t }, c: this.rk(s.r) });
    }
    this.store(place, { r: t });
  }

  returnStatement(s) {
    const [e] = s.r;
    if (s.r.length === 1 && (e.t === 'call' || e.t === 'method')) {
      this.call(e, -1, this.reserve(), true);
      return;
    }
    if (s.r.length === 1 && !isMulti(e)) {
      const a = this.operand(e);
      this.emit('RETURN', { a, n: 1 });
      return;
    }
    const first = this.free;
    const open = this.openList(s.r);
    this.emit('RETURN', { a: first, n: open ? -1 : s.r.length });
  }

  ifStatement(s) {
    const end = new Label();
    s.cl.forEach(({ c, b }, i) => {
      const next = new Label();
      this.condJump(c, false, next);
      this.block(b);
      if (i < s.cl.length - 1 || s.els) this.emit('JMP', { to: end });
      this.mark(next);
    });
    if (s.els) this.block(s.els);
    this.mark(end);
  }

  // ---- loops and jumps -----------------------------------------------------------------------------------------------------------------
  // for loops have a kind: the virtual machine may keep something for them that FORPOP has to discard
  newLoop(kind = null) { return { break: new Label(), continue: new Label(), kind }; }

  whileLoop(s) {
    const loop = this.newLoop(), start = new Label();
    this.mark(start);
    this.condJump(s.c, false, loop.break);
    this.loopBody(s.b, loop);
    this.emit('JMP', { to: start });
    this.mark(loop.break);
  }
  loopBody(list, loop) {
    this.openScope(loop);
    this.statements(list);
    this.mark(loop.continue);
    this.closeScope(true);
  }

  repeatLoop(s) {
    const loop = this.newLoop(), start = new Label();
    this.mark(start);
    this.openScope(loop);
    this.statements(s.b);
    this.mark(loop.continue);
    const { locals } = this.scopes[this.scopes.length - 1]; // the condition sees the variables of the body
    if (locals.some(b => this.byReference(b))) {
      const done = new Label();
      this.condJump(s.c, true, done);
      this.closeFrom(locals);
      this.emit('JMP', { to: start });
      this.mark(done);
      this.closeScope(true);
    } else {
      this.condJump(s.c, false, start);
      this.closeScope(false);
    }
    this.mark(loop.break);
  }

  numericFor(s) {
    const base = this.fixedList([s.a, s.b, s.c || { t: 'num', v: 1 }], 3);
    const loop = this.newLoop('numeric'), body = new Label(), step = new Label();
    this.emit('FORPREP', { a: base, to: step });
    this.mark(body);
    this.openScope(loop);
    this.declare(s.v, this.reserve());
    this.statements(s.body);
    this.mark(loop.continue);
    this.closeScope(true);
    this.mark(step);
    this.emit('FORLOOP', { a: base, to: body });
    this.mark(loop.break);
    this.emit('FORPOP', { loop: loop.kind });
  }

  genericFor(s) {
    const base = this.fixedList(s.ex, 3);
    const loop = this.newLoop('generic'), body = new Label(), step = new Label(), nvars = s.vs.length;
    this.free = base + 3;
    this.emit('TFORPREP', { a: base, nvars, to: step });
    this.mark(body);
    this.openScope(loop);
    for (const b of s.vs) this.declare(b, this.reserve());
    this.statements(s.body);
    this.mark(loop.continue);
    this.closeScope(true);
    this.mark(step);
    this.emit('TFORLOOP', { a: base, nvars, to: body });
    this.mark(loop.break);
    this.emit('FORPOP', { loop: loop.kind });
  }

  leaveLoop(kind) {
    const i = this.scopes.findLastIndex(scope => scope.loop);
    const inner = this.scopes.slice(kind === 'break' ? i : i + 1); // `continue` ends the body the normal way
    this.closeFrom(inner.flatMap(scope => scope.locals));
    this.emit('JMP', { to: this.scopes[i].loop[kind] });
  }

  goto(name) {
    const i = this.scopes.findLastIndex(scope => scope.labels.has(name));
    if (i < 0) throw new Error(`vmgen: no visible label '${name}'`);
    const { label, locals } = this.scopes[i].labels.get(name);
    const inner = this.scopes.slice(i + 1);
    const gone = inner.flatMap(scope => scope.locals);
    if (locals) gone.push(...this.scopes[i].locals.filter(b => !locals.includes(b))); // a jump back over declarations
    this.closeFrom(gone);
    for (const { loop } of inner.reverse()) if (loop && loop.kind) this.emit('FORPOP', { loop: loop.kind });
    this.emit('JMP', { to: label });
  }
}

const DEFAULTS = {
  rkLimit: Infinity, // how many constants of a function can be operands; the others are loaded into registers
  maxRegisters: 250,
  valueCompare: true, // comparisons can deliver values; false: only jumps, as in Lua 5.1
  captureValues: false, // variables that never change are copied into closures
};

function compile(chunks, options = {}) {
  const program = { options: { ...DEFAULTS, ...options }, facts: variableFacts(chunks), protos: [] };
  const main = new FunctionCompiler(program, null, chunks[chunks.length - 1].main, chunks).run();
  return { main, protos: program.protos };
}

module.exports = { compile, walk, constantKey };

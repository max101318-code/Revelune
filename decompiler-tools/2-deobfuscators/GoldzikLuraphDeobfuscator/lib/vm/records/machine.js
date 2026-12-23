'use strict';
/*
 * Executes the source of the interpreter on what is known about its values. Everything that concerns only the interpreter (fetching,
 * decoding, choosing the handler, copying argument lists) happens here and leaves no trace; what it does with values of the program
 * becomes a statement of the IR.
 */
const { LuaTable } = require('../../rt/value');
const { jsName } = require('../../rt/writer');
const { strip, eachStat } = require('../pe/syntax');
const { localOf, isNext } = require('./shape');
const { OpenPart } = require('./tables');
const { Operators } = require('./operators');
const { Dyn, Table, Func, Length, Position, Values, REGISTERS, UNKNOWN, isStatic } = require('./values');

const isMultiple = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';
const BREAK = Symbol('break');
const MAX_DEPTH = 40;

/** Are the two expressions the same text? */
function sameText(a, b) {
  a = strip(a);
  b = strip(b);
  if (a.t !== b.t) return false;
  if (a.t === 'local_') return a.b === b.b;
  if (a.t === 'index') return sameText(a.o, b.o) && sameText(a.k, b.k);
  return (a.t === 'num' || a.t === 'str') && a.v === b.v;
}

class Machine extends Operators {
  constructor(...args) {
    super(...args);
    this.varargs = new Values([]);
    this.depth = 0;
    this.ended = null; // what the dispatch loop returned, while the statements behind it are executed
    this.scoped = new Set(); // variables that end with the instruction
    this.learned = new Set();
  }

  // ---- variables ---------------------------------------------------------------------------------------------------------------------------
  lookup(b) {
    if (this.locals.has(b)) return this.locals.get(b);
    if (this.start.has(b)) return this.known(this.start.get(b));
    throw this.gap(`variable ${b.name} of the interpreter has no value`);
  }

  // A variable that nobody reads is not kept: some versions read a random global in every round of the loop and drop the value.
  declare(b, v) {
    this.scoped.add(b);
    this.locals.set(b, this.interpreter.isRead(b) ? v : undefined);
  }

  /** Values of the variables that a function of the interpreter captured. */
  learn(f) {
    if (this.learned.has(f)) return;
    this.learned.add(f);
    const values = f.scope();
    for (const b of f.node.free) if (!this.start.has(b)) this.start.set(b, values[jsName(b)]);
  }

  // ---- expressions -------------------------------------------------------------------------------------------------------------------------
  evaluate(e) {
    switch (e.t) {
      case 'nil': return undefined;
      case 'true': return true;
      case 'false': return false;
      case 'num': case 'str': return e.v;
      case 'paren': return this.evaluate(e.e);
      case 'local_': return this.lookup(e.b);
      case 'global': return this.locals.has(e.v) ? this.locals.get(e.v) : this.interpreter.env.get(e.v);
      case 'index': return this.get(...this.inOrder(() => this.evaluate(e.o), () => this.evaluate(e.k)));
      case 'func': return new Func(e);
      case 'call': case 'vararg': case 'method': return this.first(this.several(e));
      case 'un': return this.unary(e.op, this.evaluate(e.e));
      case 'bin':
        if (e.op === 'and' || e.op === 'or') return this.logic(e);
        return this.apply2(e.op, ...this.inOrder(() => this.evaluate(e.l), () => this.evaluate(e.r)));
      case 'table': return this.construct(e);
    }
    throw this.gap(`expression ${e.t} in the interpreter`);
  }

  logic(e) {
    const left = strip(e.l);
    // `x and x or NOTHING` keeps nil out of a list, with a private table that is taken out again before the function returns
    if (e.op === 'or' && left.t === 'bin' && left.op === 'and' && sameText(left.l, left.r)) {
      const nothing = this.evaluate(e.r);
      if (nothing instanceof LuaTable && this.isPrivate(nothing)) return this.evaluate(left.l);
    }
    const a = this.evaluate(e.l), t = this.truth(a);
    if (t === UNKNOWN) return UNKNOWN;
    const goesOn = (typeof t === 'boolean' ? t : this.test(a)) === (e.op === 'and');
    return goesOn ? this.evaluate(e.r) : a;
  }

  construct(e) {
    const t = new Table();
    let n = 0;
    e.it.forEach((item, i) => {
      if (item.k) { t.items.set(this.evaluate(item.k), this.evaluate(item.v)); return; }
      const values = i === e.it.length - 1 && isMultiple(item.v) ? this.several(item.v) : new Values([this.evaluate(item.v)]);
      for (const v of values.known) { n++; if (v !== undefined) t.items.set(n, v); }
      if (values.open) t.open = { ...values.open, shift: n };
    });
    return t;
  }

  list(exprs) {
    const known = [];
    let open = null;
    this.held.push(known);
    exprs.forEach((e, i) => {
      if (i < exprs.length - 1 || !isMultiple(e)) { known.push(this.evaluate(e)); return; }
      const values = this.several(e);
      known.push(...values.known);
      ({ open } = values);
    });
    this.held.pop();
    return new Values(known, open);
  }

  nth(values, i) {
    if (i < values.known.length) return values.known[i];
    if (!values.open) return undefined;
    return new Dyn(this.elementExpression(values.open.base, values.open.from + i - values.known.length));
  }

  first(values) { return this.nth(values, 0); }

  several(e) {
    if (e.t === 'vararg') return this.varargs;
    if (e.t === 'method') {
      const o = this.evaluate(e.o), args = this.list(e.a);
      return this.call(this.get(o, e.name), new Values([o, ...args.known], args.open));
    }
    return this.call(...this.inOrder(() => this.evaluate(e.f), () => this.list(e.a)));
  }

  // ---- calls -------------------------------------------------------------------------------------------------------------------------------
  call(f, args) {
    if (f && f.node === this.interpreter.runner) return this.leaveLoop();
    if (f instanceof Func) return this.callLiteral(f.node, args);
    if (f instanceof Dyn) return this.callProgram(f, args);
    if (typeof f !== 'function') throw this.gap(`call of ${f && f.name ? f.name : typeof f}`);
    if (f.node === this.interpreter.maker) return new Values([this.makeClosure(f, args)]);
    if (f.node) {
      this.learn(f);
      return this.callLiteral(f.node, args);
    }
    return this.callBuiltin(f, args) || this.callProgram(f, args);
  }

  callLiteral(node, args) {
    if (++this.depth > MAX_DEPTH) throw this.gap('recursion in the interpreter');
    if (Array.isArray(args)) args = new Values(args);
    const outer = this.varargs;
    node.params.forEach((b, i) => {
      this.scoped.add(b);
      this.locals.set(b, this.nth(args, i));
    });
    if (node.va) this.varargs = new Values(args.known.slice(node.params.length), args.open);
    const r = this.block(node.body);
    this.varargs = outer;
    this.depth--;
    return r || new Values([]);
  }

  /** The call of the dispatch loop in the statements around it: what it returns is known by now. */
  leaveLoop() {
    const r = this.ended;
    if (!r) throw this.gap('an instruction starts the dispatch loop');
    this.ended = null;
    return r;
  }

  /** A call that the program makes. */
  callProgram(f, args) {
    const e = { t: 'call', f: this.toExpression(f), a: this.toList(args) }, id = `c${this.pc}_${this.calls++}`;
    this.saveHeap();
    this.forgetResults(id);
    this.emit({ t: 'mcall', id, e });
    for (const i of this.captured) this.numbers.delete(i);
    return new Values([], { base: id, from: 1 });
  }

  /** Library functions the interpreter uses for its own purposes; null if it is the program that calls. */
  callBuiltin(f, { known, open }) {
    const [a, b, c] = known;
    switch (f.lname) {
      case 'pcall': {
        if (!a || a.node !== this.interpreter.runner) return null;
        const r = this.leaveLoop();
        return new Values([true, ...r.known], r.open);
      }
      case 'select':
        if (a === '#') return new Values([open ? new Length(open.base, known.length - open.from) : known.length - 1]);
        return typeof a === 'number' && a <= known.length ? new Values(known.slice(a), open) : null;
      case 'unpack': case 'table.unpack': return a instanceof Table || a === REGISTERS || a instanceof LuaTable ? this.unpack(a, known.length > 1 ? b : 1, c, f) : null;
      case 'pairs': return a instanceof Table ? new Values([this.R.next, a]) : null;
      case 'table.insert':
        if (!(a instanceof Table) || known.length !== 2) break;
        this.put(a, this.apply2('+', this.unary('#', a), 1), b);
        return new Values([]);
      case 'setmetatable':
        if (!(a instanceof Table)) return null;
        a.meta = b;
        return new Values([a]);
      // The conversions of a numeric for loop. The author wrote a loop, so the operand counts as a number from here on.
      case 'tonumber': if (a instanceof Dyn) return new Values([new Dyn(a.e, true)]); break;
      case 'assert': if (a instanceof Dyn && a.isNumber) return new Values([a]); break;
    }
    if (open || !known.every(v => isStatic(v) && !this.isEnvironment(v))) return null;
    return new Values(this.R.call(f, ...known).map(v => this.known(v)));
  }

  unpack(t, i, j, f) {
    if (t instanceof LuaTable) return new Values(this.R.call(f, t, i, j));
    const { window } = this;
    let open = null; // the open list behind the last item that is known one by one
    if (t === REGISTERS) open = window && { base: window.base, from: window.from, last: window.at - 1 };
    else if (t.open) open = { base: t.open.base, from: t.open.from, last: t.open.shift };
    if (j === undefined) j = this.unary('#', t);
    const known = [];
    if (typeof j === 'number') {
      for (let k = i; k <= j; k++) known.push(this.get(t, k));
      return new Values(known);
    }
    if (!(j instanceof Length) || !open || open.base !== j.base) throw this.gap('unpack up to an unknown index');
    if (j.add !== open.last - open.from + 1) throw this.gap('unpack ends elsewhere than the open list');
    for (let k = i; k <= open.last; k++) known.push(this.get(t, k));
    return new Values(known, { base: open.base, from: open.from + Math.max(0, i - open.last - 1) });
  }

  // ---- statements: undefined, BREAK, or the Values of a return -----------------------------------------------------------------------------
  block(list) {
    for (const s of list) {
      const r = this.statement(s);
      if (r) return r;
    }
    return undefined;
  }

  statement(s) {
    switch (s.t) {
      case 'local': {
        const values = this.list(s.r);
        s.vs.forEach((b, i) => this.declare(b, this.nth(values, i)));
        return undefined;
      }
      case 'localfunc': this.declare(s.b, new Func(s.f)); return undefined;
      case 'assign': return this.assignment(s);
      case 'compound': {
        const v = this.apply2(s.op, this.evaluate(s.l), this.evaluate(s.r));
        this.assignTo(s.l, s.l.t === 'index' ? [this.evaluate(s.l.o), this.evaluate(s.l.k)] : null, v);
        return undefined;
      }
      case 'call': this.several(s.e); return undefined;
      case 'do': return this.block(s.b);
      case 'if': return this.conditional(s);
      case 'fornum': return this.numericFor(s);
      case 'forin': return this.genericFor(s);
      case 'return': return this.list(s.r);
      case 'break': return BREAK;
    }
    throw this.gap(`statement ${s.t} in the interpreter`);
  }

  /** All operands are read before the first store: `R[A], R[A + 1] = next, R[A]`. What is still to be stored keeps its value. */
  assignment(s) {
    const { length } = this.held;
    const places = s.l.map(l => {
      if (l.t !== 'index') return null;
      const place = this.inOrder(() => this.evaluate(l.o), () => this.evaluate(l.k));
      this.held.push(place);
      return place;
    });
    const values = this.list(s.r), all = s.l.map((l, i) => this.nth(values, i));
    this.held.push(all);
    s.l.forEach((l, i) => {
      const place = places[i] && [...places[i]], [v] = all.splice(i, 1, undefined);
      if (place) places[i].length = 0;
      this.assignTo(l, place, v);
    });
    this.held.length = length;
    return undefined;
  }

  assignTo(l, place, v) {
    if (place) this.put(place[0], place[1], v);
    else this.locals.set(l.t === 'local_' ? l.b : l.v, v); // some versions forgot to declare a variable of the interpreter: it is a global
  }

  conditional(s) {
    for (const c of s.cl) {
      const t = this.test(this.evaluate(c.c));
      if (t === UNKNOWN) return this.forgetAssigned(s);
      if (t) return this.block(c.b);
    }
    return s.els ? this.block(s.els) : undefined;
  }

  /** A branch that depends on a forgotten value can only be passed over when it just sets variables. */
  forgetAssigned(s) {
    eachStat([s], x => {
      if (x === s) return;
      if (x.t !== 'assign' || !x.l.every(l => l.t === 'local_')) throw this.gap('the interpreter depends on a value that differs between two paths');
      for (const l of x.l) this.locals.set(l.b, UNKNOWN);
    });
    return undefined;
  }

  // ---- loops -------------------------------------------------------------------------------------------------------------------------------
  numericFor(s) {
    if (this.trial === null && this.interpreter.closing.has(s)) return this.closeRegisters(s);
    const first = this.evaluate(s.a), step = s.c ? this.evaluate(s.c) : 1;
    let last = this.evaluate(s.b);
    if (this.trial !== null) last = Math.max(this.trial, typeof last === 'number' ? last : 0); // up to the highest register in use
    if (typeof first !== 'number' || typeof step !== 'number') throw this.gap('a loop of the interpreter starts at an unknown number');
    this.scoped.add(s.v);
    if (last instanceof Length && step === 1) return this.copyLoop(s, first, last);
    if (typeof last !== 'number') throw this.gap('a loop of the interpreter ends at an unknown number');
    for (let i = first; step > 0 ? i <= last : i >= last; i += step) {
      this.locals.set(s.v, i);
      const r = this.block(s.body);
      if (r === BREAK) break;
      if (r) return r;
    }
    return undefined;
  }

  /**
   * The loop gives registers that go out of use a storage of their own when closures hold them. Which registers these are depends on how the
   * version writes it: over the registers from A on or over all cells, by place or by value. So it is tried out with one cell for every
   * register that closures hold: those that have another cell afterwards are closed.
   */
  closeRegisters(loop) {
    const { layout, cells } = this.interpreter;
    if (!layout || !cells.size) {
      const from = this.evaluate(loop.a);
      if (typeof from !== 'number') throw this.gap('upvalues are closed from an unknown register on');
      this.emit({ t: 'close', from });
      return undefined;
    }
    if (!this.captured.size) return undefined;
    const before = this.snapshot(), lists = new Table(), registers = [...this.captured].sort((a, b) => a - b);
    const shown = registers.map((r, i) => {
      const cell = this.cell(REGISTERS, r), list = new Table();
      list.items.set(0, cell);
      lists.items.set(i + 1, list);
      return { r, list, cell };
    });
    for (const b of cells) this.locals.set(b, lists);
    this.trial = registers.at(-1);
    this.numericFor(loop);
    this.trial = null;
    this.restore(before);
    for (const { r, list, cell } of shown) {
      const stays = list.items.get(0) === cell && cell.items.get(layout.table) === REGISTERS && cell.items.get(layout.index) === r;
      if (!stays) this.emit({ t: 'close', i: r });
    }
    return undefined;
  }

  /**
   * for i = first, <length of an open list> + add: rounds over elements that are known one by one run normally. The first round that
   * touches the open part runs once more for the position p, which stands for all rounds that are left.
   */
  copyLoop(s, first, last) {
    const before = this.snapshot();
    for (let i = first; ; i++) {
      if (i > last.add + 1 && last.base !== 'args') return this.copyNothing(s, first, last, before);
      const start = this.snapshot(), touched = this.probe(s, i);
      if (!touched) continue;
      this.restore(start);
      if (touched.base !== last.base) throw this.gap('a copy loop over one list ends with another one');
      if (last.add < i - touched.at) throw this.gap('a copy loop stops before the end of the open list');
      return this.openRound(s, i, touched, last);
    }
  }

  /** One round; -> the element of the open list that it needs, or null. */
  probe(s, i) {
    const outer = this.probing;
    this.locals.set(s.v, i);
    this.probing = true;
    try {
      if (this.block(s.body)) throw this.gap('a copy loop is left early');
      return null;
    } catch (e) {
      if (e instanceof OpenPart) return e;
      throw e;
    } finally {
      this.probing = outer;
    }
  }

  openRound(s, i, { base, at }, last) {
    const counters = [];
    eachStat(s.body, x => {
      if (x.t !== 'assign' || x.l.length !== 1 || !localOf(x.l[0]) || !isNext(strip(x.r[0]), localOf(x.l[0]))) return;
      counters.push([localOf(x.l[0]), this.lookup(localOf(x.l[0]))]);
    });
    this.round = { base, from: at };
    for (const [b, v] of counters) this.locals.set(b, new Position(base, v - at));
    this.locals.set(s.v, new Position(base, i - at));
    this.block(s.body);
    this.round = null;
    for (const [b, v] of counters) this.locals.set(b, new Length(base, v + last.add - i + 1));
    for (const [b, v] of this.locals) if (v instanceof Position) this.locals.set(b, new Length(base, v.add));
    return undefined;
  }

  /**
   * The registers do not hold the open list any more. The instruction before asked for no results at all (the call in the wrapper around
   * the script does that), so there is nothing to copy.
   */
  copyNothing(s, first, last, before) {
    this.restore(before);
    for (let i = first; i <= last.add; i++) {
      this.locals.set(s.v, i);
      this.block(s.body);
    }
    return undefined;
  }

  genericFor(s) {
    const { known } = this.list(s.ex), t = typeof known[0] === 'function' && known[0].lname === 'next' ? known[1] : known[0];
    if (this.trial !== null && t === undefined) return undefined; // there are fewer cells than registers
    if (!(t instanceof Table)) throw this.gap('generic for over a value of the program in the interpreter');
    for (const item of [...t.items]) {
      s.vs.forEach((b, i) => {
        this.scoped.add(b);
        this.locals.set(b, item[i]);
      });
      const r = this.block(s.body);
      if (r === BREAK) break;
      if (r) return r;
    }
    return undefined;
  }
}

module.exports = { Machine, BREAK };

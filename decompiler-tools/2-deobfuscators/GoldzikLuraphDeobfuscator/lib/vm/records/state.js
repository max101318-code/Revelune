'use strict';
/*
 * State of the interpreter between two instructions, and the statements that the current instruction leaves behind.
 *
 *   locals   variable of the interpreter -> value, as far as it differs from the state at the start of the function
 *   numbers  register -> number it certainly holds; only used to decide the direction of numeric for loops
 *   window   registers that hold an open list: { at, base, from }: register at + n is element from + n
 */
const { Dyn, Table, Length, isStatic, isOpen, sameValue, UNKNOWN } = require('./values');

const NIL = { t: 'nil' };
const num = v => ({ t: 'num', v });
const reg = i => ({ t: 'reg', i });

/** Does test(node) hold for a node of the expression (or statement, or list)? */
function contains(e, test) {
  if (!e || typeof e !== 'object') return false;
  if (Array.isArray(e)) return e.some(x => contains(x, test));
  if (test(e)) return true;
  for (const k in e) if (typeof e[k] === 'object' && contains(e[k], test)) return true;
  return false;
}

const sameWindow = (a, b) => a === b || (a !== null && b !== null && a.at === b.at && a.base === b.base && a.from === b.from);

/** What holds on both ways: -> { state, changed }, changed: is it less than what `old` says? `start` has the values of locals that are not in the maps. */
function merge(old, other, start) {
  let changed = false;
  const locals = new Map(), numbers = new Map();
  const valueIn = (map, b) => (map.has(b) ? map.get(b) : start.get(b));
  for (const [b, v] of old.locals) {
    if (v === UNKNOWN || sameValue(v, valueIn(other.locals, b))) locals.set(b, v);
    else { locals.set(b, UNKNOWN); changed = true; }
  }
  for (const [b, v] of other.locals) {
    if (locals.has(b) || sameValue(start.get(b), v)) continue;
    locals.set(b, UNKNOWN);
    changed = true;
  }
  for (const [i, v] of old.numbers) {
    if (other.numbers.has(i) && other.numbers.get(i) === v) numbers.set(i, v);
    else changed = true;
  }
  const window = sameWindow(old.window, other.window) ? old.window : null;
  return { state: { locals, numbers, window }, changed: changed || window !== old.window };
}

class State {
  constructor(captured) {
    this.captured = captured; // registers that closures share
    this.start = new Map(); // values of all variables of the interpreter when the dispatch loop begins
    this.locals = new Map();
    this.numbers = new Map();
    this.window = null;
    this.out = [];
    this.held = []; // lists of values that the current expressions or assignment still need
  }

  /** Continues in state s with an empty list of statements; pc gives the names of temporaries and calls. */
  begin(s, pc) {
    this.locals = new Map(s.locals);
    this.numbers = new Map(s.numbers);
    this.window = s.window;
    this.out = [];
    this.held = [];
    this.trial = null;
    this.pc = pc;
    this.temporaries = 0;
    this.calls = 0;
  }

  snapshot() { return { locals: new Map(this.locals), numbers: new Map(this.numbers), window: this.window, size: this.out.length }; }

  restore(s) {
    this.locals = new Map(s.locals);
    this.numbers = new Map(s.numbers);
    this.window = s.window;
    this.out.length = s.size;
  }

  emit(s) { this.out.push(s); }

  /**
   * Values that still refer to a place which is about to change go into a temporary first. When the place receives the value `stored`,
   * locals with that same value simply refer to the place from now on.
   */
  save(refersToPlace, stored, place) {
    const saved = new Map();
    const kept = v => {
      if (!(v instanceof Dyn) || !contains(v.e, refersToPlace)) return v;
      if (!saved.has(v)) {
        const temporary = { t: 'var', n: `t${this.pc}_${this.temporaries++}` };
        this.emit({ t: 'set', d: temporary, e: v.e });
        saved.set(v, new Dyn(temporary, v.isNumber));
      }
      return saved.get(v);
    };
    for (const list of this.held) list.forEach((v, i) => { list[i] = kept(v); });
    for (const [b, v] of this.locals) this.locals.set(b, place && v instanceof Dyn && v === stored ? new Dyn(place, v.isNumber) : kept(v));
  }

  /** first(), then second(), while calls and stores in second() leave the first value as it was. */
  inOrder(first, second) {
    const pair = [first()];
    this.held.push(pair);
    pair.push(second());
    this.held.pop();
    return pair;
  }

  /** The call `id` runs again: what is left of its results from the last time has nothing to do with the new ones. */
  forgetResults(id) {
    for (const [b, v] of this.locals) if (isOpen(v) && v.base === id) this.locals.set(b, UNKNOWN);
    if (this.window && this.window.base === id) this.window = null;
  }

  /** The program is about to run code of its own, or to store something: fields, globals and upvalues may change. */
  saveHeap() { this.save(e => e.t === 'index' || e.t === 'global' || e.t === 'up' || (e.t === 'reg' && this.captured.has(e.i))); }

  setRegister(i, v) {
    if (this.window && i >= this.window.at) this.window = null;
    const e = this.toExpression(v);
    if (e.t === 'reg' && e.i === i) return;
    const n = this.numberOf(e);
    this.save(x => x.t === 'reg' && x.i === i, v, reg(i));
    this.emit({ t: 'set', d: reg(i), e });
    if (n === undefined) this.numbers.delete(i); else this.numbers.set(i, n);
  }

  /** Number that an expression certainly has, or undefined. */
  numberOf(e) {
    if (e.t === 'num') return e.v;
    if (e.t === 'reg') return this.captured.has(e.i) ? undefined : this.numbers.get(e.i);
    if (e.t !== 'bin' || (e.op !== '+' && e.op !== '-')) return undefined;
    const a = this.numberOf(e.l), b = this.numberOf(e.r);
    if (a === undefined || b === undefined) return undefined;
    return e.op === '+' ? a + b : a - b;
  }

  // ---- values -> IR ------------------------------------------------------------------------------------------------------------------------
  toExpression(v) {
    if (v instanceof Dyn) return v.e;
    if (v === undefined) return NIL;
    if (typeof v === 'number') return num(v);
    if (typeof v === 'string') return { t: 'str', v };
    if (typeof v === 'boolean') return { t: v ? 'true' : 'false' };
    if (typeof v === 'function' && v.lname) return { t: 'global', v: v.lname };
    if (v instanceof Table) return this.tableExpression(v);
    if (v instanceof Length && v.base !== 'args') {
      const length = { t: 'taillen', tail: this.openExpression(v.base, 1) };
      return v.add ? { t: 'bin', op: '+', l: length, r: num(v.add) } : length;
    }
    if (isStatic(v) && this.isEnvironment(v)) return { t: 'global', v: 'getfenv()' };
    throw this.gap(`value of the interpreter reaches the program: ${v.name || (v.constructor ? v.constructor.name : typeof v)}`);
  }

  tableExpression(t) {
    const it = [], fixed = t.open ? t.open.shift : t.length();
    for (let i = 1; i <= fixed; i++) it.push({ k: null, v: this.toExpression(t.items.get(i)) });
    for (const [k, v] of t.items) {
      if (!(typeof k === 'number' && k >= 1 && k <= fixed)) it.push({ k: this.toExpression(k), v: this.toExpression(v) });
    }
    if (t.open) it.push({ k: null, v: this.openExpression(t.open.base, t.open.from) });
    return { t: 'table', it };
  }

  openExpression(base, from) {
    if (base === 'args') return { t: 'va', from };
    if (from !== 1) throw this.gap(`results of a call from ${from} on`);
    return { t: 'mres', id: base };
  }

  elementExpression(base, i) { return base === 'args' ? { t: 'param', i } : { t: 'res', id: base, i }; }

  /** Values -> list of expressions, the last one may stand for several values. */
  toList(values) {
    const list = values.known.map(v => this.toExpression(v));
    if (values.open) list.push(this.openExpression(values.open.base, values.open.from));
    return list;
  }
}

module.exports = { State, merge, contains, NIL, num, reg };

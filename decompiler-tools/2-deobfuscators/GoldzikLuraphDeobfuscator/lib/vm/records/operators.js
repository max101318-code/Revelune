'use strict';
// Operators of the interpreter's source on values it knows, on values of the program and on positions in open lists.
const { LuaTable, LuaError } = require('../../rt/value');
const { Tables } = require('./tables');
const { Abstract, Dyn, Table, Length, Position, REGISTERS, CELLS, UNKNOWN, isStatic, isOpen } = require('./values');

const BOOLEAN_OPERATORS = new Set(['==', '~=', '<', '<=', '>', '>=', 'not']);
const ORDER = new Set(['<', '<=', '>', '>=']);
const OPPOSITE = { '==': '~=', '~=': '==' };
const TRUE_KINDS = new Set(['num', 'str', 'true', 'table', 'closure']);

const isConstant = v => v === undefined || ['number', 'string', 'boolean'].includes(typeof v);
const isBoolean = e => (e.t === 'bin' || e.t === 'un') && BOOLEAN_OPERATORS.has(e.op);
const negated = e => {
  if (e.t === 'un' && e.op === 'not' && isBoolean(e.e)) return e.e;
  return e.t === 'bin' && OPPOSITE[e.op] ? { ...e, op: OPPOSITE[e.op] } : { t: 'un', op: 'not', e };
};

const sameExpression = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Thrown where the program decides: the rest of the instruction is executed once for each answer. */
class Branch { constructor(condition) { this.condition = condition; } }

class Operators extends Tables {
  constructor(...args) {
    super(...args);
    const { R } = this;
    this.binary = {
      '+': R.add, '-': R.sub, '*': R.mul, '/': R.div, '%': R.mod, '^': R.pow, '..': R.concat, '//': R.idiv,
      '<': R.lt, '<=': R.le, '>': (a, b) => R.lt(b, a), '>=': (a, b) => R.le(b, a),
    };
    this.answers = []; // for the conditions of the program that this run of the instruction meets, in order
    this.asked = 0;
  }

  /** true, false, UNKNOWN or the value itself when the program decides. */
  truth(v) {
    if (v === UNKNOWN) return v;
    if (v instanceof Dyn) return TRUE_KINDS.has(v.e.t) ? true : v;
    return v !== undefined && v !== false;
  }

  /** Truth of a condition of the interpreter: true, false or UNKNOWN; throws a Branch the first time the program has to answer. */
  test(v) {
    const t = this.truth(v);
    if (typeof t === 'boolean' || t === UNKNOWN) return t;
    let { e } = t;
    while (e.t === 'un' && e.op === 'not' && e.e.t === 'un' && e.e.op === 'not') e = e.e.e; // only the truth matters here
    // sign of the step of a numeric for loop
    if (e.t === 'bin' && ORDER.has(e.op)) {
      const a = this.numberOf(e.l), b = this.numberOf(e.r);
      if (a !== undefined && b !== undefined) return this.binary[e.op](a, b);
    }
    if (this.round) throw this.gap('a copy loop depends on a value of the program');
    if (this.asked < this.answers.length) return this.answers[this.asked++];
    throw new Branch(e);
  }

  unary(op, v) {
    if (op === 'not') {
      const t = this.truth(v);
      if (typeof t === 'boolean') return !t;
      return t === UNKNOWN ? t : new Dyn(isBoolean(t.e) ? negated(t.e) : { t: 'un', op, e: t.e });
    }
    if (op === '#') {
      if (v instanceof Table) {
        if (v.open) return new Length(v.open.base, v.open.shift - v.open.from + 1);
        // a list that gets one item in every round of a copy loop
        return this.round ? new Position(this.round.base, v.length() - this.round.from) : v.length();
      }
      if (v === CELLS) return 0;
      if (v === REGISTERS || v === UNKNOWN) return UNKNOWN;
      if (isStatic(v)) return this.R.len(v);
    }
    if (op === '-' && isStatic(v)) return this.R.unm(v);
    return v === UNKNOWN ? v : new Dyn({ t: 'un', op, e: this.toExpression(v) });
  }

  apply2(op, a, b) {
    if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
    if (isOpen(a) || isOpen(b)) return this.onPositions(op, a, b);
    if (op === '==' || op === '~=') {
      if (this.trial !== null && a instanceof Dyn && b instanceof Dyn) return sameExpression(a.e, b.e) === (op === '==');
      if (isStatic(a) && isStatic(b)) return this.R.eq(a, b) === (op === '==');
      // a table of the interpreter is never equal to a value of the program
      if (this.isPrivate(a) || this.isPrivate(b)) return (a === b) === (op === '==');
      const [value, constant] = a instanceof Dyn ? [a, b] : [b, a];
      if (typeof constant === 'boolean' && isBoolean(value.e)) return new Dyn(constant === (op === '==') ? value.e : negated(value.e));
    } else if (isStatic(a) && isStatic(b)) {
      try {
        return this.binary[op](a, b);
      } catch (e) {
        if (!(e instanceof LuaError) || !isConstant(a) || !isConstant(b)) throw e;
        // the program calculates with constants that do not fit: the error is its own
      }
    }
    return new Dyn({ t: 'bin', op, l: this.toExpression(a), r: this.toExpression(b) });
  }

  isPrivate(v) {
    if (v instanceof LuaTable) return !this.isEnvironment(v);
    return v instanceof Abstract && !(v instanceof Dyn);
  }

  /**
   * Arithmetic and comparisons with the length of an open list or a position in it. Comparisons assume that the list is long enough:
   * reading behind its end gives nil and copying an empty range copies nothing, so the general case is right for short lists as well.
   */
  onPositions(op, a, b) {
    const moved = (x, add) => (x instanceof Length ? new Length(x.base, add) : new Position(x.base, add));
    if (op === '+' && typeof b === 'number') return moved(a, a.add + b);
    if (op === '+' && typeof a === 'number') return moved(b, b.add + a);
    if (op === '-' && typeof b === 'number') return moved(a, a.add - b);
    if (isOpen(a) && isOpen(b) && a.constructor === b.constructor && a.base === b.base) {
      if (op === '-') return a.add - b.add;
      if (ORDER.has(op)) return this.binary[op](a.add, b.add);
      if (op === '==' || op === '~=') return (a.add === b.add) === (op === '==');
    }
    const size = v => (typeof v === 'number' ? 0 : v instanceof Position ? 1 : 2);
    if (size(a) !== size(b)) {
      const less = size(a) < size(b), [low, high] = less ? [a, b] : [b, a];
      if (low instanceof Position && low.base === high.base && low.add > high.add) return UNKNOWN; // not the same for all positions
      switch (op) {
        case '<': case '<=': return less;
        case '>': case '>=': return !less;
        case '==': return false;
        case '~=': return true;
      }
    }
    throw this.gap(`calculation with the length of an open list: ${op}`);
  }
}

module.exports = { Operators, Branch };

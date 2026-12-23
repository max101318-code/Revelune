'use strict';
/*
 * Reading and writing `t[k]` in the source of the interpreter. The table is one of the interpreter's own (registers, constants, argument
 * lists, instructions), the environment of the program, or a value of the program.
 */
const { LuaTable, LuaError } = require('../../rt/value');
const { State, reg } = require('./state');
const {
  Dyn, Table, Func, Position, Element, Arguments, REGISTERS, UPVALUES, STORAGE, CELLS, isStatic,
} = require('./values');

/** Thrown when a copy loop meets the open part of a list: from element `at` of the open list `base` on. */
class OpenPart { constructor(base, at) { this.base = base; this.at = at; } }

const IDENTIFIER = /^[A-Za-z_]\w*$/;

class Tables extends State {
  constructor(captured, interpreter) {
    super(captured);
    this.interpreter = interpreter;
    this.R = interpreter.R;
    this.special = new Map(); // table that existed when the loop began -> what it is
    this.probing = false; // running single rounds of a copy loop
    this.touched = null; // the register or upvalue that was read last, as a closure writes it down
    this.trial = null; // a loop that closes registers is tried out: the highest register that closures hold
    this.round = null; // { base, from }: the round of a copy loop that stands for all open elements; p counts from `from`
  }

  isEnvironment(t) { return this.interpreter.isEnvironment(t); }

  /** A value that existed before the first instruction. */
  known(v) { return v instanceof LuaTable && this.special.has(v) ? this.special.get(v) : v; }

  element(base, i) {
    if (this.probing) throw new OpenPart(base, i);
    return new Dyn(this.elementExpression(base, i));
  }

  // ---- reading -----------------------------------------------------------------------------------------------------------------------------
  get(t, k) {
    if (t === REGISTERS) {
      this.touched = { kind: 'reg', r: k };
      return this.getRegister(k);
    }
    if (t === UPVALUES && this.interpreter.passesCells) return this.cell(STORAGE, k);
    if (t === UPVALUES || t === STORAGE) {
      this.touched = { kind: 'up', i: k + 1 };
      return new Dyn({ t: 'up', i: k + 1, off: 0 });
    }
    if (t instanceof Arguments) {
      if (k instanceof Position) return new Element(k.base, k.add + t.shift);
      return k + t.shift < 1 ? undefined : this.element('args', k + t.shift);
    }
    if (t instanceof Table) return this.getItem(t, k);
    if (t instanceof LuaTable) {
      if (this.isEnvironment(t)) return new Dyn(this.globalExpression(k));
      if (!isStatic(k)) throw this.gap('key of an interpreter table is not known');
      return this.known(this.R.idx(t, k));
    }
    if (typeof t === 'string' && isStatic(k)) return this.R.idx(t, k);
    if (t instanceof Dyn || typeof t === 'string') return new Dyn({ t: 'index', o: this.toExpression(t), k: this.toExpression(k) });
    if (t === undefined) throw new LuaError('attempt to index a nil value');
    throw this.gap(`index of ${t.name || typeof t}`);
  }

  getRegister(k) {
    const { window } = this;
    if (k instanceof Position) {
      if (!window || window.base !== k.base) throw this.gap('registers do not hold the open list');
      return new Element(k.base, k.add - window.at + window.from);
    }
    if (typeof k !== 'number') throw this.gap('number of a register is not known');
    return window && k >= window.at ? this.element(window.base, k - window.at + window.from) : new Dyn(reg(k));
  }

  /** { register table, number } is a cell; the versions have other names for the two items. */
  learnLayout(t) {
    let table, index;
    for (const [k, v] of t.items) {
      if (v === REGISTERS || v === STORAGE) table = k;
      else if (typeof v === 'number') index = k;
    }
    if (t.items.size === 2 && table !== undefined && index !== undefined) this.interpreter.layout = { table, index };
  }

  /** A cell of an upvalue, as this interpreter makes them: item `index` of `table`. */
  cell(table, index) {
    const { layout } = this.interpreter, t = new Table();
    t.items.set(layout.table, table).set(layout.index, index);
    return t;
  }

  getItem(t, k) {
    const { open } = t;
    if (k instanceof Position) {
      if (!open || open.base !== k.base) throw this.gap('the open list is not in this table');
      return new Element(k.base, k.add - open.shift + open.from - 1);
    }
    if (!isStatic(k)) throw this.gap('key of an interpreter table is not known');
    if (open && typeof k === 'number' && k > open.shift) return this.element(open.base, k - open.shift + open.from - 1);
    const v = t.items.get(k);
    if (v === REGISTERS) this.learnLayout(t);
    const handler = v === undefined && t.meta instanceof Table ? t.meta.items.get('__index') : undefined;
    return handler instanceof Func ? this.first(this.callLiteral(handler.node, [t, k])) : v;
  }

  // names that are no identifiers cannot be written as globals: getfenv()[1337]
  globalExpression(k) {
    if (typeof k === 'string' && IDENTIFIER.test(k)) return { t: 'global', v: k };
    return { t: 'index', o: { t: 'global', v: 'getfenv()' }, k: this.toExpression(k) };
  }

  // ---- writing -----------------------------------------------------------------------------------------------------------------------------
  put(t, k, v) {
    if (t === REGISTERS) return k instanceof Position ? this.openWindow(k, v) : this.putRegister(k, v);
    if (t === CELLS) return undefined; // which registers are captured is known from the closures
    if (t instanceof Table) return this.putItem(t, k, v);
    if (this.trial !== null && this.isPrivate(t)) return undefined; // storage of the cells that are closed
    const e = v instanceof Element ? null : this.toExpression(v);
    if (t === UPVALUES || t === STORAGE) return this.store({ t: 'set', d: { t: 'up', i: k + 1, off: 0 }, e });
    if (t instanceof LuaTable && this.isEnvironment(t)) {
      const place = this.globalExpression(k);
      return this.store(place.t === 'global' ? { t: 'set', d: place, e } : { t: 'setidx', o: place.o, k: place.k, v: e });
    }
    if (!(t instanceof Dyn)) throw this.gap(`store into ${t && t.name ? t.name : typeof t}`);
    if (!(k instanceof Position)) return this.store({ t: 'setidx', o: t.e, k: this.toExpression(k), v: e });
    const tail = this.openExpression(v.base, this.round.from + v.add);
    return this.store({ t: 'setlist', o: t.e, start: this.round.from + k.add, vals: [], tail });
  }

  store(s) {
    this.saveHeap();
    this.emit(s);
  }

  putRegister(k, v) {
    if (typeof k !== 'number') throw this.gap('number of a register is not known');
    if (v instanceof Element) throw this.gap('an open list goes into one register');
    this.setRegister(k, v);
    this.registerWritten(k);
  }

  openWindow(k, v) {
    if (!(v instanceof Element) || v.base !== k.base || !this.round) throw this.gap('registers of an open list get something else');
    this.window = { at: this.round.from + k.add, base: k.base, from: this.round.from + v.add };
    this.registerWritten(k);
  }

  putItem(t, k, v) {
    if (k instanceof Position) {
      if (!(v instanceof Element) || v.base !== k.base || !this.round) throw this.gap('an open list gets something else');
      t.open = { base: k.base, from: this.round.from + v.add, shift: this.round.from + k.add - 1 };
    } else {
      if (!isStatic(k)) throw this.gap('key of an interpreter table is not known');
      if (v === undefined) t.items.delete(k); else t.items.set(k, v);
    }
  }
}

module.exports = { Tables, OpenPart };

'use strict';
/*
 * What the evaluator knows about a value while it executes the source of the interpreter. Plain Lua values stand for themselves, everything
 * else is Abstract.
 *
 * An open list is a list of values whose length only the running program knows: the arguments of the function (base 'args') or the results
 * of a call (base = id of the call). Its elements are counted from 1.
 */
class Abstract {}

/** A value of the program, described by an expression of the IR. */
class Dyn extends Abstract {
  constructor(e, isNumber = false) {
    super();
    this.e = e;
    this.isNumber = isNumber; // it went through tonumber()
  }
}

/** A table that the interpreter makes while it executes one instruction. */
class Table extends Abstract {
  constructor() {
    super();
    this.items = new Map();
    this.meta = null;
    this.open = null; // { base, from, shift }: element `from` of the open list is item shift + 1, and so on to the end
  }

  length() {
    let n = 0;
    while (this.items.has(n + 1)) n++;
    return n;
  }
}

/** A function literal of the interpreter. */
class Func extends Abstract { constructor(node) { super(); this.node = node; } }

/** Length of an open list + add. */
class Length extends Abstract { constructor(base, add) { super(); this.base = base; this.add = add; } }

/** p + add, where p stands for every position of an open list behind those that were looked at one by one. */
class Position extends Abstract { constructor(base, add) { super(); this.base = base; this.add = add; } }

/** Element p + add of the open list. */
class Element extends Abstract { constructor(base, add) { super(); this.base = base; this.add = add; } }

/** Table of the interpreter with the arguments: item k is argument k + shift. */
class Arguments extends Abstract { constructor(shift) { super(); this.shift = shift; } }

class Named extends Abstract { constructor(name) { super(); this.name = name; } }
const REGISTERS = new Named('the register table');
const UPVALUES = new Named('the list of upvalues');
const STORAGE = new Named('the tables behind the cells of upvalues'); // where the list of upvalues consists of cells
const CELLS = new Named('the list of captured registers');
const UNKNOWN = new Named('a forgotten value'); // different on two paths that meet

/** Several values: `known` ones, then the elements of an open list from `open.from` on. */
class Values {
  constructor(known, open = null) {
    this.known = known;
    this.open = open; // { base, from }
  }
}

const isStatic = v => !(v instanceof Abstract);
const isOpen = v => v instanceof Length || v instanceof Position;

const sameValue = (a, b) => a === b || (a !== a && b !== b) || (a instanceof Length && b instanceof Length && a.base === b.base && a.add === b.add);

module.exports = {
  Abstract, Dyn, Table, Func, Length, Position, Element, Arguments, Values, REGISTERS, UPVALUES, STORAGE, CELLS, UNKNOWN, isStatic, isOpen, sameValue,
};

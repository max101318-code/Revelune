'use strict';
/*
 * Turns the low-level shapes a decompiler produces into the Lua a person would write, without changing what the program does.
 *
 *   improve(ast, { dialect, onError }) -> { rounds, changed }        dialect: 'luau' (default), 'lua51', 'lua54', 'luajit', 'cfx'
 *
 * The work is done by small passes that enable each other, so they run in rounds until nothing changes:
 *   idioms/expr.js      conditions, constants, double negations
 *   idioms/webs.js      one variable used for unrelated values -> several variables
 *   idioms/sink.js      declarations move to the first use
 *   idioms/vars.js      temporaries, copies, constructors, method calls, compound assignments
 *   idioms/headers.js   headers of generic loops
 *   idioms/control.js   guards, elseif, loops, and / or
 *   idioms/jumps.js     goto continue <-> continue
 * At the end functions with more variables than a host allows get blocks (idioms/blocks.js). With onError a pass that fails is left out (steps.js).
 */
const { analyze, walk, unshare, mapExpr, mapBodies, mapSub, peakLocals } = require('./scope');
const { simplify, choice, TRUTH } = require('./idioms/expr');
const { splitWebs } = require('./idioms/webs');
const { Sinker } = require('./idioms/sink');
const { Variables } = require('./idioms/vars');
const { Headers } = require('./idioms/headers');
const { Control } = require('./idioms/control');
const { fromGoto, toGoto } = require('./idioms/jumps');
const { addBlocks } = require('./idioms/blocks');
const { inSteps } = require('./steps');

const MAX_ROUNDS = 8;
const LOCALS = 185; // the limit is 200 per function; a few stay free for the hidden variables of for loops

const COMPOUND = {
  luau: ['+', '-', '*', '/', '//', '%', '^', '..'],
  cfx: ['+', '-', '*', '/'],
};

// How many more locals each function may have at the same time.
class Room {
  constructor(functions) {
    this.left = new Map(functions.map(f => [f, LOCALS - peakLocals(f)]));
  }
  take(f, n) {
    const left = this.left.get(f);
    if (n > left) return false;
    this.left.set(f, left - n);
    return true;
  }
}

class Improver {
  constructor(main, opt, step) {
    this.main = main;
    this.step = step;
    this.dialect = opt.dialect && opt.dialect !== 'auto' ? opt.dialect : 'luau';
    this.compound = new Set(COMPOUND[this.dialect] || []);
    this.nextId = 0;
    this.changed = 0;
  }

  facts() {
    this.known = analyze(this.main);
    this.functions = [this.main];
    walk(this.main.body, { func: f => this.functions.push(f) });
    for (const b of this.known.vars.keys()) if (b.id >= this.nextId) this.nextId = b.id + 1;
    return this.known;
  }

  fresh(b) { return { name: b.name, id: this.nextId++, fn: b.fn, kind: 'local', def: null, ...(b.register && { register: true }) }; }

  run() {
    unshare(this.main);
    fromGoto(this.main);
    let round = 0;
    for (; round < MAX_ROUNDS; round++) {
      const before = this.changed;
      this.step('expressions', () => this.expressions(this.main.body));
      this.step('split', () => this.split());
      this.step('sink', () => this.sink());
      this.statements(Variables);
      this.statements(Headers);
      this.statements(Control);
      if (this.changed === before) break;
    }
    this.facts();
    for (const f of this.functions) this.changed += addBlocks(f);
    if (this.dialect !== 'luau') toGoto(this.main);
    return { rounds: round, changed: this.changed };
  }

  // Simplifies every expression, functions inside included.
  expressions(list) {
    const inner = e => {
      if (e.t === 'func') this.expressions(e.body);
      else mapSub(e, inner);
      return this.dialect === 'luau' ? choice(e) : e;
    };
    for (const s of list) {
      mapExpr(s, inner);
      const use = s.t === 'if' || s.t === 'while' || s.t === 'repeat' ? TRUTH : undefined;
      mapExpr(s, e => simplify(e, use));
      mapBodies(s, b => { this.expressions(b); return b; });
    }
  }

  split() {
    const facts = this.facts();
    const room = new Room(this.functions);
    const own = this.byFunction(facts);
    for (const f of this.functions) {
      if (own.has(f) && !facts.labels.has(f)) this.changed += splitWebs(f, facts, own.get(f), b => this.fresh(b), room);
    }
  }

  sink() {
    const facts = this.facts();
    const sinker = new Sinker(facts);
    for (const [f, vars] of this.byFunction(facts)) if (!facts.labels.has(f)) sinker.function(vars);
    this.changed += sinker.apply();
  }

  statements(Pass) {
    const facts = this.facts();
    const pass = new Pass({ main: this.main, facts, compound: this.compound, dialect: this.dialect, room: new Room(this.functions) });
    for (const f of this.functions) this.step(Pass.name, () => pass.function(f), f);
    this.changed += pass.changed;
  }

  byFunction(facts) {
    const r = new Map();
    for (const v of facts.vars.values()) {
      if (!r.has(v.fn)) r.set(v.fn, []);
      r.get(v.fn).push(v);
    }
    return r;
  }
}

function improve(ast, opt = {}) {
  const main = ast.main || ast;
  return inSteps(main, step => new Improver(main, opt, step).run(), opt.onError);
}

module.exports = { improve, PASSES: { Variables, Control } };

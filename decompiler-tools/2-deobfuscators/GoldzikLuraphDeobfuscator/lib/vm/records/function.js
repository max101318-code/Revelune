'use strict';
/*
 * One function of the program: from its closure of the interpreter to a graph of IR blocks.
 *
 * What the interpreter does before its dispatch loop runs for real, twice with a different number of arguments that nobody else has: that
 * shows which registers, lists and counters depend on them. From then on there is one node per position in the code. States that meet at a
 * position are merged, so every loop of the program is evaluated only until nothing changes any more. No decision of these interpreters
 * depends on what a register holds, so nothing has to be kept apart.
 */
const { LuaTable, LuaError, type } = require('../../rt/value');
const { chunkOf } = require('../../rt/compile');
const { jsName } = require('../../rt/writer');
const { Machine, BREAK } = require('./machine');
const { merge, contains, reg } = require('./state');
const { Branch } = require('./operators');
const { OpenPart } = require('./tables');
const { Dyn, Table, Length, Values, Arguments, REGISTERS, UPVALUES, CELLS } = require('./values');

const FEW = 24, MORE = 27; // numbers of arguments for the two real runs; no function has that many parameters
const MAX_VISITS = 60;
const MAX_UPVALUES = 256;
const MAX_LIST = 400; // tables with more items are data, not lists of functions

// The obfuscator of v6 inserts jumps over dead code even between a closure instruction and the list of its upvalues, which ruins the script.
const LOST_ITS_WAY = {
  t: 'call', e: { t: 'call', f: { t: 'global', v: 'error' }, a: [{ t: 'str', v: 'the protected script jumps out of its own code here' }] },
};

/** The evaluator cannot go on; the message ends up in the gap it leaves. */
class Gap extends Error {}

class Argument { constructor(i) { this.i = i; } }
class LoopReached { constructor(runner) { this.runner = runner; } }

class FunctionEvaluator extends Machine {
  constructor(interpreter, id, closure, parent) {
    super(new Set(), interpreter);
    this.id = id;
    this.closure = closure;
    this.parent = parent;
    this.upvalues = null; // table that stands for the list of upvalues while closures of the interpreter are made for real
    this.nups = 0;
    this.nodes = new Map();
    this.failures = [];
    this.parameters = new Map(); // register -> number of the argument it starts with
  }

  gap(message) { return new Gap(message); }

  // ---- before the dispatch loop ------------------------------------------------------------------------------------------------------------
  /** Runs the closure up to its dispatch loop: variable of the interpreter -> value there. */
  prologue(count) {
    const { runner, node, name } = this.interpreter, chunk = chunkOf(node), { entered } = chunk;
    chunk.entered = f => { if (f.node === runner) throw new LoopReached(f); };
    try {
      this.closure(...Array.from({ length: count }, (_, i) => new Argument(i + 1)));
    } catch (e) {
      if (!(e instanceof LoopReached)) throw e;
      const values = this.reachable(e.runner);
      if (name) values.set(name, e.runner);
      return values;
    } finally {
      chunk.entered = entered;
    }
    throw this.gap('the dispatch loop is not reached');
  }

  /** Values of all variables that the loop, the handlers and their helpers use. */
  reachable(runner) {
    const values = new Map(), seen = new Set();
    const visit = v => {
      if (seen.has(v)) return;
      if (typeof v === 'function' && v.node) {
        seen.add(v);
        const captured = v.scope();
        for (const b of v.node.free) {
          if (values.has(b)) continue;
          values.set(b, captured[jsName(b)]);
          visit(values.get(b));
        }
      } else if (v instanceof LuaTable && !v.isEnv) {
        seen.add(v);
        const keys = v.keys();
        if (keys.length < MAX_LIST) for (const k of keys) if (typeof v.get(k) === 'function') visit(v.get(k));
      }
    };
    visit(runner);
    visit(this.closure);
    return values;
  }

  setUp() {
    const { registers, cells } = this.interpreter, first = this.prologue(FEW), second = this.prologue(MORE);
    this.start = first;
    this.initial = new Map();
    const file = first.get(registers);
    if (!(file instanceof LuaTable)) throw this.gap('no register table');
    this.special.set(file, REGISTERS);
    if (this.upvalues) this.special.set(this.upvalues, UPVALUES);
    const hook = file.meta && file.meta.get('__newindex');
    this.registerHook = typeof hook === 'function' ? hook : null;
    for (let i = 0; i <= FEW + 2; i++) {
      const v = this.R.idx(file, i);
      if (v instanceof Argument) this.parameters.set(i, v.i);
      else if (v !== undefined) throw this.gap(`register ${i} starts with a ${type(v)}`);
    }
    if (this.parent === null) this.parameters.clear(); // a main function has no named parameters, its registers start as nil
    for (const [b, v] of first) {
      if (cells.has(b)) this.special.set(v, CELLS);
      else if (v instanceof LuaTable && !this.special.has(v)) {
        const late = v.get(FEW - 3);
        if (late instanceof Argument) this.special.set(v, new Arguments(late.i - (FEW - 3)));
      } else if (typeof v === 'number' && second.get(b) !== v) {
        if (second.get(b) - v !== MORE - FEW) throw this.gap(`${b.name} depends on the arguments`);
        this.initial.set(b, new Length('args', v - FEW));
      }
    }
  }

  // ---- the graph ---------------------------------------------------------------------------------------------------------------------------
  run() {
    try {
      this.setUp();
    } catch (e) {
      this.fail(null, e);
      return;
    }
    const pc = this.start.get(this.interpreter.fetch.pc);
    // what is known about registers that closures share is only right once all of them are known
    for (let known = -1; known !== this.captured.size;) {
      known = this.captured.size;
      this.nodes.clear();
      this.failures = [];
      this.queue = [];
      this.enter(pc, { locals: new Map(this.initial), numbers: new Map(), window: null });
      while (this.queue.length) this.visit(this.queue.shift());
    }
    this.entry = pc;
  }

  fail(pc, e) {
    if (!(e instanceof Gap || e instanceof LuaError)) throw e;
    this.failures.push({ block: pc, msg: e.message });
  }

  /** Control reaches position pc in state s. */
  enter(pc, s) {
    if (typeof pc !== 'number') throw this.gap('position of the next instruction is not known');
    const node = this.nodes.get(pc);
    if (!node) {
      const created = { pc, state: s, waiting: true, visits: 0, stmts: [], term: null };
      this.nodes.set(pc, created);
      this.queue.push(created);
      return;
    }
    const { state, changed } = merge(node.state, s, this.start);
    if (!changed) return;
    node.state = state;
    if (!node.waiting) this.queue.push(node);
    node.waiting = true;
  }

  visit(node) {
    node.waiting = false;
    this.interpreter.checkTime();
    this.failures = this.failures.filter(f => f.block !== node.pc);
    if (++node.visits <= MAX_VISITS) Object.assign(node, this.instruction(node, [], 0));
    else this.fail(node.pc, this.gap('the state of the interpreter does not settle'));
  }

  /** Executes the instruction with the given answers of the program; the first `skip` statements belong to the block around the branch. */
  instruction(node, answers, skip) {
    this.begin(node.state, node.pc);
    Object.assign(this, { answers, asked: 0, round: null, probing: false, depth: 0, ended: null });
    this.scoped.clear();
    const { pc } = this.interpreter.fetch, rest = () => this.out.slice(skip);
    try {
      const result = this.step();
      if (result) return { stmts: rest(), term: { t: 'return', e: this.toList(result) } };
      for (const b of this.scoped) this.locals.delete(b);
      const next = this.lookup(pc), stmts = rest();
      this.enter(next, { locals: this.locals, numbers: this.numbers, window: this.window });
      return { stmts, term: { t: 'goto', to: next } };
    } catch (e) {
      const stmts = rest();
      if (e instanceof Branch) {
        const { length } = this.out, arm = answer => this.instruction(node, [...answers, answer], length);
        return { stmts, term: { t: 'if', c: e.condition, a: arm(true), b: arm(false) } };
      }
      if (e instanceof LuaError && this.isOutside(node.pc)) return { stmts: [...stmts, LOST_ITS_WAY], term: { t: 'return', e: [] } };
      const error = e instanceof OpenPart ? this.gap('an open list is read outside of a copy loop') : e;
      this.fail(node.pc, error);
      return { stmts, term: { t: 'unknown', msg: error.message } };
    }
  }

  /** Has the program jumped out of its code? Then the interpreter fails for certain, and so does the script. */
  isOutside(pc) {
    const code = this.evaluate(this.interpreter.fetch.code);
    return code instanceof LuaTable && code.get(pc) === undefined;
  }

  /** One round of the dispatch loop; -> what the function returns, or undefined. The statements behind the loop belong to the return. */
  step() {
    const { loop, runner, node, epilogue } = this.interpreter;
    let r = this.block(loop.b);
    if (!r) return undefined;
    if (r === BREAK) r = this.block(this.interpreter.afterLoop) || new Values([]);
    if (runner === node) return r;
    this.ended = r;
    return this.block(epilogue) || new Values([]);
  }

  // Register tables with a __newindex that keeps track of the highest register in use: it runs for its effect on the interpreter.
  registerWritten(i) {
    if (!this.registerHook) return;
    this.learn(this.registerHook);
    const { params, body } = this.registerHook.node, [, key, value] = params;
    this.locals.set(key, i);
    this.locals.set(value, true); // the value counts as present
    for (const s of body) if (s.t === 'if') this.statement(s);
    this.locals.delete(key);
    this.locals.delete(value);
  }

  // ---- closures ----------------------------------------------------------------------------------------------------------------------------
  /**
   * The interpreter makes a closure: maker(prototype, ..., upvalues). Where the upvalues live is found out by reading them. The maker then
   * runs for real, with a table of ours in the place of the upvalues.
   */
  makeClosure(maker, { known }) {
    const prototype = known.find(v => v instanceof LuaTable && !this.isEnvironment(v)), list = known.find(v => v instanceof Table);
    const ups = [];
    for (let i = 0; list && i < MAX_UPVALUES; i++) {
      const place = this.placeOf(list, i);
      if (!place) break;
      ups.push(place);
    }
    const f = this.interpreter.functionOf(prototype, upvalues => {
      const chunk = chunkOf(maker.node), { entered } = chunk;
      chunk.entered = () => {};
      try {
        return this.R.call(maker, ...known.map(v => (v === list ? upvalues : v)))[0];
      } finally {
        chunk.entered = entered;
      }
    }, this);
    f.nups = ups.length;
    return new Dyn({ t: 'closure', fn: f.id, ups });
  }

  /** The register or upvalue behind item i of the list, null when there is none. */
  placeOf(list, i) {
    this.touched = null;
    try {
      const v = this.get(list, i);
      if (v === undefined) return null;
      if (v instanceof Table) { // no proxy in front of the cells
        this.interpreter.passesCells = true;
        this.learnLayout(v);
        if (this.interpreter.layout) this.get(v.items.get(this.interpreter.layout.table), v.items.get(this.interpreter.layout.index));
      }
    } catch (e) {
      if (e instanceof LuaError) return null; // nothing there: the cell was never made
      throw e;
    }
    const { touched } = this;
    if (!touched) throw this.gap('an upvalue that is neither a register nor an upvalue');
    if (touched.kind === 'reg') this.captured.add(touched.r);
    return touched;
  }

  // ---- result ------------------------------------------------------------------------------------------------------------------------------
  toIR() {
    const blocks = {}, shared = [...this.captured].sort((a, b) => a - b);
    // `close` from a register on -> one statement for every register that a closure holds
    const closing = s => (s.t === 'close' && s.from !== undefined ? shared.filter(i => i >= s.from).map(i => ({ t: 'close', i })) : [s]);
    const branch = (term, pc) => {
      const near = this.near(term, pc), arms = { a: finish(term.a, pc), b: finish(term.b, pc) };
      return near ? { ...term, ...arms, near, exact: true } : { ...term, ...arms };
    };
    const finish = ({ stmts, term }, pc) => ({ stmts: stmts.flatMap(closing), term: term.t === 'if' ? branch(term, pc) : term });
    for (const [pc, node] of [...this.nodes].sort(([a], [b]) => a - b)) {
      blocks[pc] = { id: pc, ...finish({ stmts: node.stmts, term: node.term || { t: 'unknown', msg: 'not evaluated' } }, pc), pc };
    }
    if (this.nodes.size) blocks.entry = { id: 'entry', stmts: this.loadParameters(), term: { t: 'goto', to: this.entry }, pc: null };
    const { nparams, vararg } = this.signature(blocks);
    return {
      id: this.id, parent: this.parent, nparams, vararg, nups: this.nups, entry: this.nodes.size ? 'entry' : null, blocks,
      complete: !this.failures.length, failures: this.failures, kind: 'user',
    };
  }

  /**
   * The arm of a branch that the source has behind `then`. Lua 5.1 puts a jump behind every test, and the code of that arm behind the jump;
   * interpreters that do both in one instruction go on with the next one.
   */
  near({ a, b }, pc) {
    const distance = x => (x.term.t === 'goto' ? x.term.to - pc : 0), ways = [distance(a), distance(b)], next = this.nodes.get(pc + 1);
    const jump = Boolean(next) && !next.stmts.length && next.term !== null && next.term.t === 'goto';
    const near = ways.includes(2) && (jump || !ways.includes(1)) ? 2 : 1;
    return ways[0] === ways[1] || !ways.includes(near) ? null : ways[0] === near ? 'a' : 'b';
  }

  loadParameters() {
    const used = i => [...this.nodes.values()].some(n => contains([n.stmts, n.term], e => (e.t === 'reg' && e.i === i)
      || (e.t === 'closure' && e.ups.some(u => u.kind === 'reg' && u.r === i))));
    return [...this.parameters].filter(([i]) => used(i)).map(([i, n]) => ({ t: 'set', d: reg(i), e: { t: 'param', i: n } }));
  }

  /** Many versions copy as many arguments into registers as the function has parameters; the oldest ones copy all of them, see finish(). */
  signature(blocks) {
    let rest = 0;
    contains(Object.values(blocks), e => { if (e.t === 'va') rest = Math.max(rest, e.from); return false; });
    if (rest) return { nparams: rest - 1, vararg: true };
    return { nparams: this.parameters.size < FEW ? this.parameters.size : 0, vararg: false };
  }
}

module.exports = { FunctionEvaluator };

'use strict';
// Builds the residual control flow graph of one function. A node is one VM instruction (the dispatch loop at a pc) together with what is
// known when it starts. Paths that reach the same instruction are joined; what they disagree on is forgotten. When a forgotten value turns
// out to steer the interpreter, it is "needed" there and on the way to it, and paths that differ in it are kept apart from then on.
const V = require('./values');
const { Abs, Dyn, Info, UNK, TRUTHY, Lost, PEError, Recursion, CtlDyn, Multi, RT } = V;
const { Machine, Obj, FORK, LOSTREAD, STOP, Fails, isSoft, firm } = require('./machine');
const { SLOT, UPV, ARG, RES, CH, newChunk, copyChunk, same, sameStatic, sameCode, meetReg, meetSlot, keyOf, nameOf, giveUpObject, unnamed, eachName, namesIn } = require('./state');
const keys = require('./keys');
const facts = require('./facts');
const { block, runHead, RETURN, HEAD } = require('./compile');
const sealed = require('./sealed');

const DEAD = { control: 'dead' };  // the node that is being evaluated was given up meanwhile
const AGAIN = { control: 'again' }; // a helper turned out to be too complicated to run in place
const MAX_FORKS = 300;             // branches of one instruction on unknown values
const MAX_DEPTH = 60;              // of them one behind the other

const MAX_ROUNDS = 8;              // of a loop in which a value depends on another one that changes every time
const MANY_VISITS = 16;            // of one node; from then on every doubling asks whether it still belongs to the function

class TimeUp extends Error {}

/** The components that c was computed from, according to a list of what an instruction wrote. */
function sourcesOf(wl, c, unknown) {
  for (let i = wl.length - 1; i >= 0; i--) {
    if (wl[i][0] === c) return (wl[i][1] || []).filter(q => unknown || !isSoft(q)).map(firm);
  }
  return [c];
}
// what is left of a known value that is given up: a number of a loop still has bounds
const described = v => (typeof v === 'number' ? TRUTHY.withFact(facts.constant(v)) : UNK);

// All variants of one instruction, as a decision tree: an inner place asks for the value of one needed component, a leaf holds one node.
// Needs differ from variant to variant: what matters behind a dispatcher of flattened code depends on the state it is entered with.
class Place {
  constructor(up, steps) {
    this.up = up; this.comp = undefined; this.key = undefined; this.kid = null; this.kids = null; this.node = null;
    this.steps = steps;                   // how the value that leads here was computed, see Machine.stepsOf
    this.low = Infinity; this.high = 0;   // fewest and most steps of all values below
    this.wide = up ? up.wide : null;      // components that are given up below this place (loop counters)
    this.firm = up ? up.firm : null;      // components that must not be given up, because the interpreter cannot go on without them
  }
  get size() { return this.kids ? this.kids.size : this.kid ? 1 : 0; }
  child(key) { return this.kids ? this.kids.get(key) : this.kid && Object.is(this.key, key) ? this.kid : undefined; }
  add(key, kid) {
    if (kid.steps < this.low) this.low = kid.steps;
    if (kid.steps > this.high) this.high = kid.steps;
    if (this.kids) this.kids.set(key, kid);
    else if (this.kid) { this.kids = new Map([[this.key, this.kid], [key, kid]]); this.kid = null; } else { this.key = key; this.kid = kid; }
  }
  *children() { if (this.kids) yield* this.kids.values(); else if (this.kid) yield this.kid; }
  *keys() { if (this.kids) yield* this.kids.keys(); else if (this.kid) yield this.key; }
  asks(c) { for (let t = this.up; t; t = t.up) if (t.comp === c) return true; return false; }
}

// One instruction: a dispatch loop at a pc, together with the code that is there (opcode and operands). When self-modifying code puts another
// instruction at the same place, that is another base.
class Base {
  constructor(id, head, pc, code) {
    this.id = id; this.head = head; this.pc = pc; this.code = code; this.tree = new Place(null, 0); this.count = 0;
    this.sealed = null;                   // registers that hold a prototype nobody knows, see sealed.js
  }
}
const ALTERNATIVE = 2 ** 40, MAX_ALTERNATIVES = 64; // different instructions at one pc
const MAX_FIELDS = 16;                              // of an instruction that is a record
const LOST_VALUE = 'value lost where paths meet';

// State of the VM's memory (code arrays, constant buffers). Blocks of the bytecode stay encrypted until they are entered, and every branch that
// leads to a block brings its own decryptor: what the code looks like depends on the path, so each node remembers the version it runs in. The
// versions form a tree, `log` is what was written since `up`.
class Version {
  constructor(up, log) { this.up = up; this.log = log; this.depth = up ? up.depth + 1 : 0; }
}
const sameLog = (a, b) => a.length === b.length && a.every((u, i) => {
  const w = b[i];
  if (u.o !== w.o || u.k !== w.k) return false;
  if (!u.bytes) return !w.bytes && Object.is(u.v, w.v);
  return !!w.bytes && u.now.length === w.now.length && u.now.every((x, j) => x === w.now[j]);
});

class Node {
  constructor(id, base, place, state) {
    this.id = id; this.base = base; this.place = place; this.state = state;
    this.stmts = null; this.term = null;
    this.memory = null;        // Version of the VM's memory in which the instruction runs
    this.versions = null;      // versions it created
    this.edges = [];           // {to, wl}: successors and what was written on the way
    this.preds = new Set();
    this.returns = null;       // values of the results that callers wait for, one list for every return
    this.truths = null;        // which results are neither nil nor false, one list for every return
    this.captured = null;      // registers that closures captured, once the evaluation is over: see State.C
    this.lost = null;          // components that were forgotten when paths met here
    this.rd = null;            // registers whose known content was looked at
    this.looks = null;         // everything known that was looked at, in detail, see merge.js
    this.must = null;          // components without which some later instruction cannot be evaluated
    this.unknowns = null;      // residual values the interpreter asked for in vain
    this.calls = null;         // helper of the VM that would branch without end here -> components it asks for: its calls stay calls
    this.owed = null;          // components they depend on, as long as the question waits for an answer from sealed.js
    this.followed = null;      // components whose origin was looked for from here -> how many ways led here then, see resultsBehind
    this.pend = false; this.done = false; this.dead = false; this.visits = 0;
  }
}

/**
 * What the same instruction makes when it runs again with less knowledge is not a second possibility, it takes the place of the old value: a list
 * of values with an open end that was a closed one (string.byte("x", 1) in the first round of a loop), a closure whose function is specialised to
 * other constants.
 */
const renew = (v, w) => (v instanceof V.VTab ? w instanceof V.VTab && v.pack && w.pack && !same(v, w)
  : v instanceof Info && w instanceof Info && !!v.c && !!w.c && v.c.site === w.c.site && v.c.fn !== w.c.fn);

const { Variants } = require('./merge');

class Explorer {
  constructor(world, fn) {
    this.w = world; this.fn = fn; this.M = new Machine(world, fn);
    this.bases = new Map(); this.varargs = new Map();
    this.slotAt = new Map(fn.unit.persistent.map((s, j) => [s, j]));
    this.runs = 0; this.kills = 0; this.passes = 0; this.order = [];
    this.gone = new Set();     // see join
    this.failed = new Map();   // node -> message
    this.wanted = new Set();   // what the interpreter needs to know from outside: UPV + number of the upvalue, ARG + number of the argument, RES + j
    this.tried = new Set();    // results of calls among them that were looked for
    this.tested = new Set();   // upvalues and arguments that are compared with large numbers
    this.offers = false;       // some results of calls are known to be neither nil nor false, see keys.js
    this.restart = false;      // something the function relied on has changed, see keys.js
    this.asked = new Set();    // registers and interpreter locals that were needed somewhere
    this.initial = this.memory = new Version(null, []); // memory at the start of the evaluation / as it is now
    this.thinned = null;       // nodes that lost one of the ways that led to them
    this.trusting = false; this.thorough = false; // settled() has given an answer / must not give any, see wasHasty
    this.probe = null;         // { of: node, node: what arrives there now }, see leftovers
  }

  run() {
    this.M.args = new Multi([], { kind: 'va', from: this.fn.node.params.length + 1 });
    this.evaluate();
    if (this.isMissing()) this.evaluate();
    this.reach();
    while (new Variants(this).merge()) this.reach();
    return this;
  }
  evaluate() {
    let hasty = false;
    for (let pass = 0; pass < 4; pass++) {
      this.passes++;
      this.begin(hasty);
      do this.drain(); while (sealed.retry(this) || this.askAfterAll());
      hasty = this.wasHasty();
      if (!hasty && !this.restart && !this.leftovers() && !this.codeChanged()) break; // otherwise everything once more, knowing what is needed
    }
  }
  /**
   * The evaluation is over: the code it found stays, and what others ask about a finished function. What was known on the way there needs
   * memory for every instruction, and a program can have a million of them. `inspect`: it is kept all the same.
   */
  finish(inspect) {
    this.leave();
    for (const n of this.order) n.captured = n.state && n.state.C;
    if (inspect) return;
    for (const n of this.order) {
      n.state = n.memory = n.versions = n.place = n.edges = n.preds = n.lost = n.rd = n.looks = n.must = n.unknowns = n.calls = n.followed = null;
      if (n.base) n.base.tree = null;
    }
    const { upWrites, callees, comparesLarge, loose } = this.M;
    this.M = { upWrites, callees, comparesLarge, loose };
    this.bases = this.varargs = this.queue = this.current = null;
  }
  // `forget`: also what the paths were kept apart for
  begin(forget) {
    this.kills = 0; this.restart = false; this.thinned = new Set();
    for (const b of this.bases.values()) { b.count = 0; if (forget) b.tree = new Place(null, 0); else this.clear(b.tree); }
    this.moveTo(this.initial);
    this.entry = new Node(0, null, null, null);
    this.entry.memory = this.initial;
    this.queue = [this.entry]; this.entry.pend = true;
  }
  drain() {
    while (this.queue.length) {
      const n = this.queue.pop();
      n.pend = false;
      if (n.dead) continue;
      if ((this.runs & 63) === 0) this.w.checkTime();
      if (this.runs >= this.w.opt.runs) throw new TimeUp('too many instructions');
      if (n.visits >= MANY_VISITS && (n.visits & (n.visits - 1)) === 0 && !this.isReached(n)) this.kill(n); else this.visit(n);
    }
  }
  // Does a way lead from the entry to n? The nodes of a loop that was cut off keep each other alive. When something in it changes the memory of the
  // VM, every round leaves another version behind, and it would go on for ever.
  isReached(n) {
    const seen = new Set([n]), todo = [n];
    while (todo.length) {
      const x = todo.pop();
      if (x === this.entry) return true;
      for (const p of x.preds) if (!seen.has(p)) { seen.add(p); todo.push(p); }
    }
    return false;
  }
  // questions that waited in vain
  askAfterAll() {
    let asked = false;
    for (const n of this.order) {
      const owed = n.owed;
      n.owed = null;
      if (n.dead || !owed) continue;
      for (const c of owed) this.mark(n, c, true);
      asked = true;
    }
    return asked;
  }
  // settled() takes over answers from a time when fewer paths were known. Did a value get lost in a function where it did that? Then the function
  // is explored from the beginning, and the question is asked every time.
  wasHasty() {
    if (this.thorough || !this.trusting) return false;
    this.reach();
    this.thorough = [...this.failed.values()].includes(LOST_VALUE);
    return this.thorough;
  }
  // Is something needed that got lost? A value that a loop changes is moved to a variable (widen). Where another way joins that never had it, such as
  // one that only leads to the end of the function, the variable means nothing any more. Then the value has to be followed all the same.
  isMissing() {
    this.reach();
    return this.M.insists = [...this.failed.values()].includes(LOST_VALUE);
  }
  clear(t) { t.node = null; for (const k of t.children()) this.clear(k); }

  // The state of a node is what all paths that ever led to it have in common. When some of them were given up: is less known there than what the
  // others agree on? Their last instructions run once more, and what they bring is joined apart from what the node has.
  leftovers() {
    for (const x of this.thinned) {
      if (x.dead || !x.lost) continue;
      const probe = this.probe = { of: x, node: null };
      for (const p of [...x.preds]) this.visit(p);
      this.probe = null;
      if (this.queue.length || !probe.node || this.join(probe.node, x.state)) return true;
    }
    return false;
  }
  // Helpers of the VM that run for real change code for good (a constant is decoded only once). An instruction that was reached before and after
  // that is there twice, although it is the same one.
  codeChanged() {
    for (const [key, b] of this.bases) {
      if (!b.count || !(key >= ALTERNATIVE || this.bases.has(key + ALTERNATIVE))) continue;
      let node;
      this.eachNode(b.tree, n => { node = n; });
      this.moveTo(node.memory);
      if (!sameCode(b.code, this.instruction(b.head, b.pc))) return true;
    }
    return false;
  }

  reach() {
    const seen = new Set(), todo = [this.entry];
    this.failed.clear();
    while (todo.length) {
      const n = todo.pop();
      if (seen.has(n)) continue;
      seen.add(n);
      const fails = t => { if (t.t === 'unknown') this.failed.set(n, t.msg); else if (t.t === 'if') { fails(t.a.term); fails(t.b.term); } };
      if (n.term) fails(n.term); else this.failed.set(n, 'not evaluated');
      for (const e of n.edges) todo.push(e.to);
    }
    this.order = [...seen];
  }

  // ---- memory of the VM ----

  // brings the code arrays and buffers of the VM into the state they have at version v
  moveTo(v) {
    if (v === this.memory) return;
    const down = [];
    let a = this.memory, b = v;
    while (b.depth > a.depth) { down.push(b); b = b.up; }
    while (a !== b) {
      Machine.undo(a.log); a = a.up;
      if (b.depth > a.depth) { down.push(b); b = b.up; }
    }
    for (let i = down.length - 1; i >= 0; i--) Machine.redo(down[i].log);
    this.memory = v;
  }
  leave() { this.moveTo(this.initial); }
  // the version behind node n on the way that is being evaluated
  written(n) {
    const log = this.M.undo.filter(u => !u.passing);
    if (!log.length) return n.memory;
    if (!n.versions) n.versions = [];
    let v = n.versions.find(x => x.up === n.memory && sameLog(x.log, log));
    if (!v) n.versions.push(v = new Version(n.memory, log));
    return v;
  }

  // ---- one node ----

  visit(n) {
    const old = n.edges, uses = new Set(), rd = new Set();
    this.blame = new Set(); this.unknowns = [];
    n.visits++; this.runs++; this.current = n; n.returns = n.truths = null; this.M.blame = this.blame;
    this.compared = new Set();
    this.moveTo(n.memory);
    let tree;
    for (;;) {
      n.edges = []; n.looks = []; this.forks = 0; this.unknowns.length = 0;
      try { tree = this.build(n, [], 0, uses, rd); } catch (e) { if (e === AGAIN) continue; if (e !== DEAD) throw e; }
      break;
    }
    if (n.dead) { for (const e of n.edges) if (this.unlink(n, e.to)) this.kill(e.to); return; }
    n.stmts = tree.stmts; n.term = tree.term; n.done = true; n.rd = rd; n.unknowns = this.unknowns.length ? this.unknowns : null;
    for (const e of old) if (!e.to.dead && !n.edges.some(x => x.to === e.to)) this.unlink(n, e.to);
    for (const c of uses) this.mark(n, c, false);
    n.owed = this.blame.size && sealed.likely(this, n) ? this.blame : null;
    if (!n.owed) for (const c of this.blame) this.mark(n, c, true);
    for (const e of n.edges.slice()) {
      if (n.dead) break;
      if (e.to.dead) continue;
      for (let t = e.to.place.up; t; t = t.up) this.through(n, e.wl, t.comp, false);
      if (e.to.must) for (const c of e.to.must) this.through(n, e.wl, c, true);
    }
    keys.answer(this);
    if (this.compared.size && !n.dead) keys.compared(this, n, this.compared);
  }
  /**
   * Results of calls of the program that components of n may have come from, also by way of what those calls were given. Only those that no
   * earlier question has found: every way back is walked once.
   */
  resultsBehind(n, comps) {
    const { M } = this, found = new Set(), todo = [...comps].map(c => [n, c]);
    while (todo.length) {
      const [x, c] = todo.pop(), ways = x.preds.size;
      if (!x.followed) x.followed = new Map();
      if (x.followed.get(c) === ways) continue;
      x.followed.set(c, ways);
      if (c >= RES) {
        const { id } = M.results[c - RES];
        if (M.callees.has(id)) found.add(c);
        for (const q of M.passes.get(id) || []) todo.push([x, q]);
      } else if (c >= UPV) {
        this.tested.add(c >= ARG ? c : UPV + M.upKeys[c - UPV]);
      } else {
        for (const p of x.preds) for (const e of p.edges) if (e.to === x) for (const q of sourcesOf(e.wl, c, true)) todo.push([p, q]);
      }
    }
    return found;
  }
  // the instructions that make the call `id` know more about its results now
  callAgain(id) {
    for (const b of this.bases.values()) {
      if (id.startsWith(`${b.id}_`)) this.eachNode(b.tree, n => { for (const e of n.edges.slice()) if (!e.to.dead) this.kill(e.to); this.push(n); });
    }
  }
  eachNode(t, f) { if (t.node) f(t.node); for (const k of [...t.children()]) this.eachNode(k, f); }

  // runs the instruction with the branch decisions `dec`; forks when another decision is due
  build(n, dec, from, uses, rd) {
    const M = this.M, collect = () => {
      for (const c of M.uses) uses.add(c);
      for (const k of M.rd) rd.add(k);
      for (const c of M.compared) this.compared.add(c);
      n.looks.push({ reads: M.reads, passed: M.passed, registers: M.rd, decided: M.decided });
    };
    M.begin(n, n.base && n.base.head);
    M.dec = dec;
    try {
      let r = n.base ? (M.varargs = this.varargs.get(n.base.head), runHead(M, n.base.head)) : this.enter();
      while (r === HEAD && !M.next.fetch) { M.tick(); r = runHead(M, M.next); } // loops around the dispatch loops are passed through
      if (M.late) M.bindLate();
      if (r !== HEAD) keys.returned(this, n);
      const term = r === HEAD ? { t: 'goto', to: this.arrive(n) } : { t: 'return', e: this.results() };
      collect();
      M.rollback();
      return { stmts: M.out.slice(from), term };
    } catch (e) {
      M.settle();
      M.rollback();
      collect();
      const endless = e === FORK ? ++this.forks > MAX_FORKS || dec.length > MAX_DEPTH : e instanceof Recursion && dec.length > 0;
      if (endless && M.helper) { (n.calls || (n.calls = new Map())).set(M.helper, M.originsOf(M.forkC)); throw AGAIN; }
      if (e === FORK) {
        this.w.checkTime(); // one instruction with hundreds of branches may take longer than all others
        const c = M.forkC, at = M.forkAt, stmts = M.out.slice(from, at);
        if (endless) return { stmts, term: { t: 'unknown', msg: 'too many branches in one instruction' } };
        const a = this.build(n, [...dec, true], at, uses, rd), b = this.build(n, [...dec, false], at, uses, rd);
        return { stmts, term: { t: 'if', c, a, b } };
      }
      const stmts = M.out.slice(from);
      if (e === STOP) return { stmts, term: { t: 'return', e: [] } };
      if (e instanceof Fails) return { stmts, term: { t: 'return', e: [e.e] } };
      if (e === LOSTREAD) return { stmts, term: { t: 'unknown', msg: LOST_VALUE } };
      if (e instanceof CtlDyn) {
        for (const c of M.reads) this.blame.add(firm(c));
        this.unknowns.push(e.e);
        return { stmts, term: { t: 'unknown', msg: `${e.name_} = ${this.w.show(e.e)}` } };
      }
      if (e instanceof RT.LuaError && M.crashing) return { stmts: [...stmts, M.crash()], term: { t: 'return', e: [] } };
      if (e instanceof PEError || e instanceof RT.LuaError) return { stmts, term: { t: 'unknown', msg: e.message } };
      if (e === DEAD || e === AGAIN || e instanceof TimeUp || !this.w.lenient) throw e;
      return { stmts, term: { t: 'unknown', msg: 'internal: ' + e.message } };
    }
  }

  enter() {
    const M = this.M, u = this.fn.unit, node = this.fn.node;
    if (!u.entry) u.entry = { params: node.params.map(b => u.slot(b)), body: block(u, node.body, { kind: 'fn', bind: null, up: null }) };
    M.rootE = M.E = this.fn.frame.slice(); M.P.fill(null); M.varargs = M.args;
    M.R = []; M.U = M.givenUps(); M.C = null; M.H = null;
    M.setOpenLists();
    u.entry.params.forEach((s, i) => { const r0 = M.reads.length; M.setSlot(s, M.arg(i + 1), r0); });
    const r = u.entry.body(M);
    if (r !== HEAD && r !== RETURN) { M.ret = V.NONE; return RETURN; }
    return r;
  }

  results() {
    const M = this.M;
    M.pend.length = 0; // nobody holds anything any more
    const e = M.once(M.ret.pre.map(v => M.toE(v))).slice();
    if (M.ret.tail) e.push(M.tailE(M.ret.tail));
    return e;
  }

  // ---- arriving at the next instruction ----

  arrive(n) {
    const M = this.M, h = M.next, slot = h.fetch.pc, pc = M.rootE[slot] = V.plainKey(M.certain(M.rootE[slot])), p = M.P[slot];
    if (pc instanceof Lost) M.lostUse(pc);
    if (typeof pc !== 'number') throw new CtlDyn('pc', pc instanceof Dyn ? pc.e : V.NIL);
    if (p) { for (const c of p) if (!isSoft(c)) M.uses.add(c); M.note(p); }
    this.varargs.set(h, M.varargs);
    const st = M.snapshot(h), b = this.baseOf(h, pc), t = this.locate(n, b, st);
    let x = t.node;
    if (x) {
      // the only way that leads there has changed: the code it leaves behind counts, not the one it left before
      const again = x.preds.size === 1 && x.preds.has(n) && !n.edges.some(e => e.to === x), memory = again ? this.written(n) : x.memory;
      this.join(x, st, again);
      if (memory !== x.memory) { x.memory = memory; this.push(x); }
      if (this.probe && this.probe.of === x) {
        if (this.probe.node) this.join(this.probe.node, st); else this.probe.node = new Node(0, b, t, st);
      }
    } else { x = t.node = new Node(++this.w.nodeIds, b, t, st); x.memory = this.written(n); b.count++; this.push(x); }
    x.preds.add(n); n.edges.push({ to: x, wl: M.wl });
    return x;
  }

  baseOf(h, pc) {
    const code = this.instruction(h, pc);
    for (let i = 0, key = h.id * 16777216 + pc; i < MAX_ALTERNATIVES; i++, key += ALTERNATIVE) {
      const b = this.bases.get(key);
      if (b && !sameCode(b.code, code)) continue;
      if (b) return b;
      const fresh = new Base(this.bases.size + 1, h, pc, code);
      this.bases.set(key, fresh);
      return fresh;
    }
    throw new PEError('instruction that changes all the time');
  }
  // opcode and operands at pc, as they are now. Constant tables that are decoded lazily have a metatable; what they return is no code.
  instruction(h, pc) {
    const code = [], add = v => code.push(v instanceof Abs ? undefined : v); // Abs: an argument list on its way, see Machine.patch
    for (const slot of h.codeSlots()) {
      const t = this.M.rootE[slot], v = t instanceof RT.LuaTable && t.meta === null ? t.get(pc) : undefined;
      const fields = v instanceof RT.LuaTable && v.meta === null ? v.keys() : null;
      if (fields && fields.length <= MAX_FIELDS) for (const k of fields) { add(k); add(v.get(k)); } else add(v);
    }
    return code;
  }

  // the leaf of the decision tree the state belongs to
  locate(n, b, st) {
    let t = b.tree, wide = null;
    for (;;) {
      if (t.wide !== wide) { for (const c of t.wide) if (!wide || !wide.has(c)) this.giveUp(st, c); wide = t.wide; }
      if (t.comp === undefined) return t;
      const c = t.comp, k = keyOf(this.value(st, c), this.M.strict);
      let kid = t.child(k);
      if (!kid) {
        const steps = this.steps(st, c);
        if (this.tooMany(b, t, steps, st)) { this.widen(t); if (n.dead) throw DEAD; continue; }
        t.add(k, kid = new Place(t, steps));
      }
      t = kid;
    }
  }

  // Too many values: those that are computed from themselves (counters of the program's loops) are not worth following.
  tooMany(b, t, steps, st) {
    const o = this.w.opt;
    if (t.size < o.peel) return false;
    if (t.size >= o.values || b.count >= o.variants) return true;
    if (Math.max(steps, t.high) - Math.min(steps, t.low) < o.peel || (t.firm && t.firm.has(t.comp))) return false;
    if (this.settled(t)) return false;
    let low = steps, high = steps, n = 0;
    for (const k of t.children()) if (this.samePoint(k, st, t.comp)) { low = Math.min(low, k.steps); high = Math.max(high, k.steps); n++; }
    if (n < o.peel || high - low < o.peel) return false;
    const from = this.ancestry(b, t.comp, st);
    return from === 'itself' || (from === 'round' && n >= MAX_ROUNDS);
  }
  // Does the value come unchanged from an instruction whose variants differ in the same values? Then the question was answered there.
  settled(t) {
    if (this.thorough || this.M.wl.some(w => w[0] === t.comp)) return false;
    let p = this.current.place;
    while (p && p.comp !== t.comp) p = p.up;
    const isSettled = !!p && [...t.keys()].every(k => p.child(k));
    this.trusting = this.trusting || isSettled;
    return isSettled;
  }
  // What was the value of c that arrives at b now computed from? 'itself': the one it had when the same point of the program was passed before;
  // 'round': something else that was carried through b; null: neither. State variables of flattened code are computed as well, from the key of
  // an encrypted part, but the key is new each time.
  ancestry(b, c, st) {
    const seen = new Map(), todo = [[this.current, this.M.wl, c, this.value(st, c) instanceof Abs]]; // component -> nodes
    let round = false;
    while (todo.length) {
      const [n, wl, c1, unknown] = todo.pop();
      for (const q of sourcesOf(wl, c1, unknown)) {
        let nodes = seen.get(q);
        if (!nodes) seen.set(q, nodes = new Set());
        if (!n.base || nodes.has(n)) continue;
        nodes.add(n);
        if (n.base === b) {
          if (q === c && this.samePoint(n.place, st, c)) return 'itself';
          round = true;
        }
        const isUnknown = this.value(n.state, q) instanceof Abs;
        for (const p of n.preds) for (const e of p.edges) if (e.to === n) todo.push([p, e.wl, q, isUnknown]);
      }
    }
    return round ? 'round' : null;
  }
  // Does a variant below k belong to the same point of the program as state st? Not when a state variable of the flattened code (a needed
  // component that holds a constant of the bytecode) has another value: a dispatcher shared by the whole function is passed with many values
  // of a key register without being part of a loop.
  samePoint(k, st, c) {
    if (!k.node) { for (const x of k.children()) if (this.samePoint(x, st, c)) return true; return false; }
    const old = k.node.state;
    for (const q of this.asked) {
      if (q === c || this.steps(old, q) || this.steps(st, q)) continue;
      const v = this.value(old, q), w = this.value(st, q);
      if (!sameStatic(v, w) && V.isNumber(v) && V.isNumber(w)) return false;
    }
    return true;
  }
  widen(t) {
    const nodes = [], walk = x => { if (x.node) nodes.push(x.node); for (const k of x.children()) walk(k); };
    walk(t);
    t.wide = new Set(t.wide || []).add(t.comp);
    t.comp = undefined; t.kid = t.kids = t.node = null; t.low = Infinity; t.high = 0;
    this.w.stats.widened++;
    for (const x of nodes) this.kill(x);
  }

  push(n) { if (!n.pend && !n.dead) { n.pend = true; this.queue.push(n); } }

  // ---- components of a state ----

  value(st, c) {
    if (typeof c === 'string') {
      const [h, k] = this.M.heapComps.get(c), o = st.H && st.H.get(h);
      return !o ? UNK : o.f.has(k) ? o.f.get(k) : o.full ? undefined : UNK;
    }
    if (c < SLOT) { const ch = st.R[c >> 4]; return ch === undefined ? undefined : ch[c & 15]; }
    if (c < UPV) return st.S[this.slotAt.get(c - SLOT)];
    return c - UPV < st.U.length ? st.U[c - UPV] : UNK;
  }
  steps(st, c) {
    if (typeof c === 'string') { const [h, k] = this.M.heapComps.get(c), o = st.H && st.H.get(h); return (o && o.steps && o.steps.get(k)) || 0; }
    if (c >= UPV) return 0;
    if (c >= SLOT) return st.D[this.slotAt.get(c - SLOT)];
    const ch = st.R[c >> 4];
    return ch === undefined ? 0 : ch[CH + (c & 15)];
  }
  setValue(st, k, v, steps) {
    const i = k >> 4, c = st.R[i] === undefined ? newChunk() : copyChunk(st.R[i]);
    c[k & 15] = v; st.R[i] = c;
    if (steps !== undefined) c[CH + (k & 15)] = steps;
  }
  // the value of c is given up at an instruction: registers hold it anyway, interpreter locals move to a variable
  giveUp(st, c) {
    if (typeof c === 'string') {
      const [h, k] = this.M.heapComps.get(c), o = st.H && st.H.get(h);
      if (o && (o.f.has(k) || o.full)) { st.H = new Map(st.H); st.H.set(h, o.with(k, UNK, 0)); this.M.ownH = 0; this.unname(st, o.f.get(k)); }
      return;
    }
    if (c >= UPV) return;
    if (c < SLOT) {
      // whatever is computed from it later is a counter for the loops around this one as well
      const v = this.value(st, c), known = !(v instanceof Abs), steps = this.steps(st, c), min = this.w.opt.peel;
      if (known || steps < min) this.setValue(st, c, known ? described(v) : v, Math.max(steps, min));
      if (known) this.unname(st, v);
      return;
    }
    const j = this.slotAt.get(c - SLOT), v = st.S[j];
    if (!(v instanceof Abs)) st.S[j] = this.M.assignVar(c - SLOT, v, null);
  }

  // the reference v of state st is not known as such any more
  unname(st, v) {
    const h = nameOf(v);
    if (!h || !st.H || !st.H.has(h)) return;
    st.H = new Map(st.H); this.M.ownH = 0;
    giveUpObject(st.H, h);
  }

  // ---- join ----

  /**
   * @param again only an earlier run of the same instruction led to x: see renew()
   * @returns does the state of x know less than before?
   */
  join(x, st, again) {
    const a = x.state, regs = [], gone = this.gone;
    if (gone.size) gone.clear();
    let hard = false;
    const lose = c => { (x.lost || (x.lost = new Set())).add(c); };
    const n = Math.max(a.R.length, st.R.length);
    for (let i = 0; i < n; i++) {
      const p = a.R[i], q = st.R[i];
      if (p === q) continue;
      let c = null;
      for (let j = 0; j < CH; j++) {
        const v = p === undefined ? undefined : p[j], w = q === undefined ? undefined : q[j];
        const steps = q === undefined ? 0 : q[CH + j];
        if (steps > (p === undefined ? 0 : p[CH + j])) { // a value that is known on neither or one path may still be a counter
          if (!c) c = p === undefined ? newChunk() : copyChunk(p);
          c[CH + j] = steps;
        }
        if (Object.is(v, w)) continue; // NaN is a value like any other here: with === the path through a loop would never settle
        const renewed = again && renew(v, w), m = renewed ? w : meetReg(v, w);
        if (a.H) unnamed(v, w, gone);
        if (!renewed && !same(v, w)) lose(i * CH + j);
        if (m === v) continue;
        if (!c) c = p === undefined ? newChunk() : copyChunk(p);
        c[j] = m; regs.push(i * CH + j);
      }
      if (c) a.R[i] = c;
    }
    for (let j = 0; j < a.S.length; j++) {
      const v = a.S[j], w = st.S[j];
      if (st.D[j] > a.D[j]) a.D[j] = st.D[j];
      if (Object.is(v, w)) continue;
      const m = meetSlot(v, w);
      if (a.H) unnamed(v, w, gone);
      if (!same(v, w)) lose(SLOT + this.fn.unit.persistent[j]);
      if (m !== v) { a.S[j] = m; hard = true; }
    }
    if (a.U !== st.U) {
      const U = [];
      let ch = false;
      for (let j = 0; j < a.U.length; j++) {
        const v = a.U[j], w = j < st.U.length ? st.U[j] : UNK, m = meetReg(v, w);
        if (!Object.is(m, v)) ch = true;
        if (!same(v, w)) lose(UPV + j);
        U.push(m);
      }
      for (let j = a.U.length; j < st.U.length; j++) if (st.U[j] !== UNK) lose(UPV + j);
      if (ch) { a.U = U; hard = true; }
    }
    if (a.C !== st.C && st.C) for (const [r, f] of st.C) {
      const old = a.C ? a.C.get(r) || 0 : 0;
      if ((old | f) !== old) { a.C = new Map(a.C || []); a.C.set(r, old | f); hard = true; }
    }
    if (a.H && (a.H !== st.H || gone.size)) hard = this.joinHeap(x, st, lose, gone) || hard;
    if (!regs.length && !hard) return false;
    this.weakened(x, regs, hard);
    return true;
  }

  // Tracked objects. `gone`: names that some reference has lost in this join, see state.js; objects that only one path still follows are added.
  joinHeap(x, st, lose, gone) {
    const a = x.state, other = st.H || new Map(), H = new Map();
    let changed = false;
    for (const [h, o] of a.H) {
      const p = other.get(h);
      if (!p) { gone.add(h); continue; }
      if (p === o) { H.set(h, o); continue; }
      let f = o.f;
      const set = (k, v) => { if (f === o.f) f = new Map(o.f); f.set(k, v); };
      const meet = (k, v, w) => {
        unnamed(v, w, gone);
        if (!same(v, w)) lose(this.M.heapComp(h, k));
        const m = meetReg(v, w);
        if (!Object.is(m, v) || !o.f.has(k)) set(k, m);
      };
      for (const [k, v] of o.f) meet(k, v, p.f.has(k) ? p.f.get(k) : p.full ? undefined : UNK);
      for (const [k, w] of p.f) if (!o.f.has(k)) { if (o.full) meet(k, undefined, w); else lose(this.M.heapComp(h, k)); }
      if (f !== o.f || (o.full && !p.full)) changed = true;
      H.set(h, f === o.f && o.full === (o.full && p.full) ? o : new Obj(o.cls, f, o.full && p.full, o.steps));
    }
    for (const h of gone) { // a set grows while it is walked
      for (const o of [a.H.get(h), other.get(h)]) if (o) for (const v of o.f.values()) { const q = nameOf(v); if (q) gone.add(q); }
      if (!a.H.has(h)) continue;
      for (const k of a.H.get(h).f.keys()) lose(this.M.heapComp(h, k));
      H.delete(h);
      changed = true;
    }
    a.H = H.size ? H : null;
    if (a.H) { const used = this.referenced(a); for (const h of H.keys()) if (!used.has(h)) H.delete(h); } // garbage
    return changed;
  }
  referenced(st) {
    const used = new Set(), add = h => { if (!used.has(h)) { used.add(h); const o = st.H.get(h); if (o) for (const v of o.f.values()) eachName(v, add); } };
    for (const c of st.R) if (c) namesIn(c).forEach(add);
    for (const v of st.S) eachName(v, add);
    return used;
  }

  // The state of x lost knowledge about registers `regs`. If x never looked at them its code stays the same and only the states behind it change.
  weakened(x, regs, hard) {
    if (x === this.current) { this.push(x); return; } // it runs right now, with what was known before
    if (x.pend || !x.done) return;
    if (hard || regs.some(k => x.rd.has(k))) { this.push(x); return; }
    const todo = [[x, regs]];
    while (todo.length) {
      const [n, ks] = todo.pop();
      for (const e of n.edges) {
        const y = e.to, left = ks.filter(k => !e.wl.some(w => w[0] === k));
        if (!left.length || y.dead) continue;
        if (left.some(k => y.place.asks(k))) { this.push(n); continue; }
        const ch = [], values = [], again = y.preds.size === 1 && n.edges.filter(q => q.to === y).length === 1;
        let unnames = false; // would y lose the name of an object it follows? Then the full join has to see it.
        for (const k of left) {
          const v = this.value(y.state, k), w = this.value(n.state, k);
          if (Object.is(v, w)) continue;
          const renewed = again && renew(v, w), m = renewed ? w : meetReg(v, w);
          if (v instanceof Info && v.h && v.h !== m.h && y.state.H && y.state.H.has(v.h)) unnames = true;
          if (!renewed && !same(v, w)) (y.lost || (y.lost = new Set())).add(k);
          if (m !== v) { ch.push(k); values.push(m); }
        }
        if (unnames) { this.push(n); continue; }
        ch.forEach((k, i) => this.setValue(y.state, k, values[i]));
        if (ch.length && y === this.current) this.push(y);
        if (!ch.length || y.pend || !y.done) continue;
        if (ch.some(k => y.rd.has(k))) this.push(y); else todo.push([y, ch]);
      }
    }
  }

  // ---- needed components ----

  // Component c0 of the state of x0 steers the interpreter. `must`: x0 or something behind it could not be evaluated because c0 is unknown there.
  mark(x0, c0, must0) {
    const todo = [[x0, c0, must0]];
    while (todo.length) {
      const [x, c, must] = todo.pop();
      if (must && typeof c === 'number' && (c >= ARG || (!x.base && c >= UPV))) this.wanted.add(c >= ARG ? c : UPV + this.M.upKeys[c - UPV]);
      if (!x.base || x.dead || c >= ARG) continue;
      const t = x.place, asked = t.asks(c);
      if (must) {
        if (x.must && x.must.has(c)) continue;
        (x.must || (x.must = new Set())).add(c);
        if (t.wide && t.wide.has(c)) { this.insist(t, c); this.kill(x); continue; }
      } else if (asked || (t.wide && t.wide.has(c))) continue;
      if (!asked) {
        // the leaf becomes a question about c, with x as the answer for the value it was entered with
        const kid = new Place(t, this.steps(x.state, c));
        if (typeof c === 'number') this.asked.add(c);
        t.comp = c; t.node = null; t.add(keyOf(this.value(x.state, c), this.M.strict), kid);
        kid.node = x; x.place = kid;
      }
      for (const p of x.preds) for (const e of p.edges) if (e.to === x) this.origin(p, e.wl, c, must, todo);
      if (!asked && x.lost && x.lost.has(c)) this.kill(x);
    }
  }
  // where does component c come from on an edge that leaves n?
  origin(n, wl, c, must, todo) {
    for (let i = wl.length - 1; i >= 0; i--) {
      if (wl[i][0] !== c) continue;
      const d = wl[i][1];
      if (d) for (const q of d) if (!isSoft(q)) todo.push([n, q, must]); else if (must) todo.push([n, firm(q), true]);
      return;
    }
    todo.push([n, c, must]);
  }
  through(n, wl, c, must) { const todo = []; this.origin(n, wl, c, must, todo); for (const [x, q, m] of todo) this.mark(x, q, m); }
  // a component that was given up turns out to be indispensable
  insist(t, c) {
    for (let p = t; p; p = p.up) {
      if (p.wide && p.wide.has(c)) { p.wide = new Set(p.wide); p.wide.delete(c); }
      p.firm = new Set(p.firm || []).add(c);
    }
  }

  kill(x) {
    const todo = [x];
    if (x.dead) return;
    this.kills++;
    for (const p of x.preds) this.push(p);
    while (todo.length) {
      const n = todo.pop();
      if (n.dead) continue;
      n.dead = true; n.base.count--;
      if (n.place.node === n) n.place.node = null;
      for (const e of n.edges) if (this.unlink(n, e.to)) todo.push(e.to);
    }
  }
  // returns true when nothing leads to x any more
  unlink(n, x) {
    x.preds.delete(n);
    if (x.dead) return false;
    if (x.preds.size) { this.thinned.add(x); return false; }
    if (n.dead) return true;
    this.kill(x);
    return false;
  }
}

module.exports = { Explorer, TimeUp };

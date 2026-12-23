'use strict';
/*
 * Constants the source had a variable for.
 *
 *   local MIN_LEVEL = 2300
 *   local function isWeak(player) return player.Level < MIN_LEVEL end
 *
 * The evaluator knows what the register of MIN_LEVEL holds and writes 2300 into both functions. The constants of its graph say where the
 * interpreter read them: `r` out of a register, `up` out of the list of captured values. Most registers only carried a constant to the
 * instruction that needed it (v15 also loads constants early and moves them), but what a closure captures was a variable of the source. When
 * something in the closure still reads it, these reads become reads of the variable again, and so do the reads of its register in the function
 * around the closure. That is only done where the assignment that reaches the read assigns this constant, so it never changes what the program
 * does. All notes about origins are gone afterwards.
 *
 * The same goes for nil where nothing but an error can come of it: `crash(59)` with a variable that was never assigned would be `(nil)(59)`,
 * and for the first round of a loop. It knows more than the later ones, so it has code of its own: `1 < r4` where another copy of the same
 * instruction asks `r5 < r4`. Only copies that are equal become one again, see dec/copies.js.
 *
 * v14 compiles variables that are never assigned again into constants: there is nothing to find.
 */
const { eachOperand, walkExpr, walkBlock } = require('../ir/ir');

const isConstant = e => e.t === 'num' || e.t === 'str';
const isKnown = e => isConstant(e) || e.t === 'nil';
const key = e => (e.t === 'num' ? `n${e.fl ? 'float ' : ''}${e.i64 || JSON.stringify(e.v)}` : e.t === 'str' ? 's' + e.v : e.t); // 1 and 1.0 are two constants

// `1 >= 3`: the evaluator leaves such a question open in the first round of a loop, the decompiler answers it. With a variable it could not.
const isComputed = e => (e.t === 'bin' && isConstant(e.l) && isConstant(e.r)) || (e.t === 'un' && isConstant(e.e));

/** f(e) for all expressions below e; what a closure captures is left out, and operands that are going to disappear. */
function eachRead(e, f) {
  f(e);
  if (e.t !== 'closure' && !isComputed(e)) eachOperand(e, x => eachRead(x, f));
}

function eachClosure(e, f) {
  if (e.t === 'closure') f(e);
  eachOperand(e, x => eachClosure(x, f));
}

/** The operands with which an expression or a statement fails when they are nil. */
function demands(x) {
  switch (x.t) {
    case 'call': return x.f ? [x.f] : [];
    case 'index': case 'setidx': return [x.o];
    case 'bin': return /^(?:[=~]=|and|or)$/.test(x.op) ? [] : [x.l, x.r];
    case 'un': return x.op === 'not' ? [] : [x.e];
  }
  return [];
}

const eachBlock = (fn, h) => { for (const id in fn.blocks) walkBlock(fn.blocks[id], h); };

// ---- values of one register that belong together ----

/** Assignments and reads of a register that are connected, found by union of sets. */
class Web {
  constructor() { this.parent = null; this.assigned = []; this.reads = []; this.isMixed = false; }
  root() { let w = this; while (w.parent) w = w.parent; return w; }
  static join(a, b) {
    const x = a.root(), y = b.root();
    if (x === y) return;
    y.parent = x;
    x.assigned.push(...y.assigned); x.reads.push(...y.reads);
    if (y.isMixed) x.isMixed = true;
  }
}

/** The function as a graph of straight pieces: blocks, and the arms of their branches. */
function pieces(fn) {
  const list = [], first = new Map();
  const add = body => {
    const node = { stmts: body.stmts, term: body.term, preds: [], next: null };
    list.push(node);
    if (body.term.t === 'if') { node.arms = [add(body.term.a), add(body.term.b)]; for (const a of node.arms) a.preds.push(node); }
    return node;
  };
  for (const id in fn.blocks) first.set(String(fn.blocks[id].id), add(fn.blocks[id]));
  for (const node of list) if (node.term.t === 'goto') { const to = first.get(String(node.term.to)); if (to) { to.preds.push(node); node.next = to; } }
  const start = first.get(String(fn.entry));
  if (start) start.isStart = true;
  return list;
}

class Constants {
  constructor(fn, isNeeded) {
    this.fn = fn;
    this.isNeeded = isNeeded; // (function, number of the captured value) -> does something in there read it?
    this.nodes = pieces(fn);
    this.read = new Map(); // constant with an origin -> its web
    this.events = new Map(); // register -> [node, constant that is read | null, assignment | null], in order
    for (const node of this.nodes) this.look(node);
    for (const events of this.events.values()) if (events.some(x => x[1])) this.connect(events);
  }

  look(node) {
    const event = (r, x) => { if (!this.events.has(r)) this.events.set(r, []); this.events.get(r).push(x); };
    const read = e => {
      if (isKnown(e) && e.r !== undefined) event(e.r, [node, e, null]);
      if (!isComputed(e)) eachOperand(e, read);
    };
    for (const s of node.stmts) {
      if (s.t === 'set' && s.d.t === 'var' && isConstant(s.e) && this.isAnswered(node, s)) continue;
      for (const k of ['o', 'k', 'v', 'e']) if (s[k] && typeof s[k] === 'object') read(s[k]);
      for (const k of ['a', 'vals']) if (Array.isArray(s[k])) s[k].forEach(read);
      if (s.tail) read(s.tail);
      if (s.t === 'set' && s.d.t === 'reg') event(s.d.i, [node, null, s]);
    }
    if (node.term.t === 'return') node.term.e.forEach(read);
    if (node.term.t === 'if') read(node.term.c);
  }

  // `%v = 1; if 3 <= %v`: does the interpreter compare its copy of the constant with another constant? Some do that in the next instruction.
  isAnswered(node, copy) {
    const isCopy = e => e.t === 'var' && e.n === copy.d.n;
    let found = false;
    const visit = e => {
      if (e.t === 'bin' && ((isCopy(e.l) && isConstant(e.r)) || (isConstant(e.l) && isCopy(e.r)))) found = true;
      eachOperand(e, visit);
    };
    for (let n = node, i = node.stmts.indexOf(copy) + 1, steps = 0; n && steps < 8; steps++, i = 0) {
      for (; i < n.stmts.length; i++) {
        const s = n.stmts[i];
        if (s.t !== 'set') continue;
        visit(s.e);
        if (isCopy(s.d)) return found;
      }
      if (n.term.t === 'if') visit(n.term.c);
      n = n.next && n.next.preds.length === 1 ? n.next : null;
    }
    return found;
  }

  connect(events) {
    const touched = new Map(), live = [];
    const at = node => { let t = touched.get(node); if (!t) touched.set(node, t = { entry: null, exit: null, isAssigned: false }); return t; };
    const need = node => { const t = at(node); if (!t.entry) { t.entry = new Web(); live.push(node); } return t.entry; };
    for (const [node, e, s] of events) {
      const t = at(node);
      if (e) {
        const w = t.exit || need(node);
        w.reads.push(e);
        this.read.set(e, w);
        continue;
      }
      t.exit = new Web(); t.isAssigned = true;
      if (isKnown(s.e)) t.exit.assigned.push(s); else t.exit.isMixed = true;
    }
    for (let i = 0; i < live.length; i++) {
      const node = live[i], { entry } = at(node);
      if (node.isStart) entry.isMixed = true; // nil at the start of the function
      for (const p of node.preds) { const t = at(p); Web.join(entry, t.isAssigned ? t.exit : need(p)); }
    }
  }

  /** The web of a constant that was read from a register, if a single assignment of this constant is all that reaches it. */
  webOf(e) {
    const w = this.read.has(e) ? this.read.get(e).root() : null;
    if (!w || w.isMixed || w.assigned.length !== 1) return null;
    if (w.isSame === undefined) { const k = key(w.assigned[0].e); w.isSame = w.reads.every(x => key(x) === k); }
    return w.isSame ? w : null;
  }

  /** Finds out what the constants of the graph have to do with each other. */
  prepare() {
    this.follow = new Map(); // constant on the right side of an assignment to a register -> that assignment
    for (const { stmts } of this.nodes) for (const s of stmts) if (s.t === 'set' && s.d.t === 'reg' && isConstant(s.e)) this.follow.set(s.e, s);
    this.webs = new Map(); // assignment -> the web it belongs to, if that is one constant
    for (const e of this.read.keys()) { const w = this.webOf(e); if (w) for (const s of w.assigned) this.webs.set(s, w); }
    this.captured = []; // [closure, index] of constants that something in the closure reads
    eachBlock(this.fn, { expr: e => eachClosure(e, c => c.ups.forEach((u, i) => {
      if (u && u.kind === 'val' && isConstant(u.e) && this.isNeeded(c.fn, i + 1)) this.captured.push([c, i]);
    })) });
    this.copied = this.readElsewhere();
    this.missing = []; // nil where the program needs a value
    const note = x => { for (const e of demands(x)) if (e.t === 'nil' && e.r !== undefined) this.missing.push(e); };
    const visit = e => { note(e); eachOperand(e, visit); };
    eachBlock(this.fn, { stmt: note, expr: visit });
    return this;
  }

  /** Constants out of a register that another copy of the instruction reads as a register. */
  readElsewhere() {
    const copies = new Map(), found = [];
    for (const b of Object.values(this.fn.blocks)) {
      const copy = { constants: [], registers: new Set() };
      walkBlock(b, { expr: e => walkExpr(e, x => { if (x.t === 'reg') copy.registers.add(x.i); else if (this.read.has(x)) copy.constants.push(x); }) });
      if (!copies.has(b.pc)) copies.set(b.pc, []);
      copies.get(b.pc).push(copy);
    }
    for (const list of copies.values()) {
      for (const copy of list) found.push(...copy.constants.filter(e => list.some(c => c !== copy && c.registers.has(e.r)) && this.webOf(e)));
    }
    return found;
  }

  /**
   * @param {Set} named numbers of the captured constants of this function that have a variable outside
   * @returns constants to replace -> what to put there, and the captured constants of other functions that have a variable: 'function number'
   */
  decide(named) {
    const found = new Map(), todo = [], seen = new Set();
    const name = w => { if (w && !seen.has(w)) { seen.add(w); todo.push(w); } };
    for (const [c, i] of this.captured) if (c.ups[i].e.r !== undefined) name(this.webOf(c.ups[i].e));
    for (const [e, s] of this.follow) {
      if (e.up !== undefined && named.has(e.up)) name(this.webs.get(s));
    }
    while (todo.length) {
      for (const e of todo.pop().reads) {
        found.set(e, { t: 'reg', i: e.r });
        const s = this.follow.get(e); // a copy
        if (s) name(this.webs.get(s));
      }
    }
    for (const e of this.copied) found.set(e, { t: 'reg', i: e.r });
    for (let e of this.missing) { // back to the variable, over the registers it was copied to
      for (let w = this.webOf(e); w && !found.has(e); w = this.webOf(e)) { found.set(e, { t: 'reg', i: e.r }); [{ e }] = w.assigned; }
    }
    eachBlock(this.fn, { expr: e => eachRead(e, x => { if (isConstant(x) && x.up !== undefined && named.has(x.up)) found.set(x, { t: 'up', i: x.up, off: 0 }); }) });
    const passed = [];
    for (const [c, i] of this.captured) {
      const { e } = c.ups[i];
      if (e.up !== undefined && named.has(e.up)) found.set(e, { t: 'up', i: e.up, off: 0 });
      if (found.has(e)) passed.push(`${c.fn} ${i + 1}`);
    }
    return { found, passed };
  }

  // constants keep their object, so that every reference to it changes
  replace(found) {
    const visit = e => {
      eachOperand(e, visit);
      if (!isKnown(e) || (e.r === undefined && e.up === undefined)) return;
      const x = found.get(e);
      delete e.r; delete e.up;
      if (x) { delete e.v; delete e.fl; delete e.i64; Object.assign(e, x); }
    };
    eachBlock(this.fn, { expr: visit });
  }
}

/** For every function the numbers of the captured constants that something inside of it reads. */
function neededConstants(program) {
  const needed = new Map(), passed = [];
  for (const id in program.fns) {
    const own = new Set(), fn = program.fns[id];
    needed.set(id, own);
    eachBlock(fn, { expr: e => {
      eachRead(e, x => { if (isConstant(x) && x.up !== undefined) own.add(x.up); });
      eachClosure(e, c => c.ups.forEach((u, i) => { if (u && u.kind === 'val' && isConstant(u.e) && u.e.up !== undefined) passed.push([own, u.e.up, String(c.fn), i + 1]); }));
    } });
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [own, i, fn, n] of passed) if (!own.has(i) && needed.has(fn) && needed.get(fn).has(n)) { own.add(i); changed = true; }
  }
  return needed;
}

/** Works on the functions as they come from the evaluator: with all assignments to registers, also the ones nobody reads any more. */
function nameConstants(program) {
  const needed = neededConstants(program), named = new Map(); // function -> numbers of its captured constants with a variable outside
  const isNeeded = (fn, i) => { const n = needed.get(String(fn)); return n !== undefined && n.has(i); };
  const functions = Object.values(program.fns).filter(fn => !fn.tree).map(fn => new Constants(fn, isNeeded).prepare());
  // functions around others mostly come first, so this is done after two or three rounds
  for (let changed = true; changed;) {
    changed = false;
    for (const f of functions) {
      const own = named.get(String(f.fn.id)), known = own ? own.size : 0;
      if (f.result && f.known === known) continue;
      f.known = known;
      f.result = f.decide(own || new Set());
      for (const p of f.result.passed) {
        const [child, i] = p.split(' ');
        if (!named.has(child)) named.set(child, new Set());
        const n = named.get(child);
        if (!n.has(Number(i))) { n.add(Number(i)); changed = true; }
      }
    }
  }
  for (const f of functions) f.replace(f.result.found);
}

module.exports = { nameConstants };

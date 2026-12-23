'use strict';
/*
 * Reducible control flow graph -> nested statements.
 *
 * Code is laid out along the dominator tree. A block with one predecessor follows it directly; a block where paths meet is placed
 * behind the statement in which they separated. A *level* is one statement list under construction, and going to a block means:
 *   - nothing, if that block is what comes behind the end of the level,
 *   - `break` or `continue`, if it is the exit or the start of the innermost loop,
 *   - a copy of the block, if it only returns,
 *   - otherwise a flag is set (or `goto` used, where the dialect has it) and everything in between is skipped.
 * The last case is always possible, so every graph gets correct code; source written with if/for/while/repeat hardly ever needs it.
 */
const A = require('./ast');
const { order, dominators, dominates, inside } = require('./graph');
const { splitIrreducible } = require('./irreducible');
const { splitWebs } = require('./webs');
const { negate, oppose, isOrdering } = require('./conditions');
const { findEscapes } = require('./escape');
const { recount, successors, visit, eachVarOf } = require('./code');

const COPY_LIMIT = 24; // expression nodes of a return that may be written more than once

class Level {
  constructor(up, next, loop, isBody = false) {
    this.up = up; // the list around this one
    this.next = next; // block behind the end of this list, null at the end of the function
    this.loop = loop; // innermost loop { header, follow }
    this.isBody = isBody; // this is the body of `loop`: behind its end the next iteration starts
    this.queue = []; // blocks still to come in this list, the next one is the last
    this.out = [];
    this.start = 0; // where the statements for the last block taken from the queue begin
    this.pending = new Set(); // blocks some statement of this list wants to go to, by flag
    this.flags = new Map(); // block of the queue -> binding of its flag
  }
  get following() { return this.queue.length ? this.queue[this.queue.length - 1] : this.next; }
}

class Structurer {
  constructor(f, emitter, dialect) {
    this.f = f;
    this.emitter = emitter;
    this.dialect = dialect;
    this.reserved = new Set(); // blocks placed behind a loop instead of inside it
    this.reached = new Set(); // blocks with a jump that is not a copy
    this.ranges = new Map(); // loop of forprep/fornext -> its operands
  }

  /** @returns {object[]} statements of the function body; loops carry `live`, the bindings whose value survives an iteration */
  run() {
    const { f } = this;
    this.analyse();
    const top = new Level(null, null, null);
    this.chain(f.entry, top);
    return top.out;
  }

  analyse() {
    const { f } = this;
    const count = () => recount(f, (fn, i) => this.emitter.host.mayWrite(fn, i));
    order(f);
    dominators(f);
    count();
    const loops = findEscapes(f, () => {
      order(f);
      dominators(f);
      splitWebs(f);
      count();
    });
    // a loop also holds the code that is written in front of its `break`
    const isWithin = (b, l) => inside(b, l) || l.extra.has(b);
    for (const l of loops) {
      l.outside = [];
      if (l.extra.size) this.addExits(l, isWithin);
    }
    for (const b of f.blocks) {
      b.forward = b.preds.filter(p => p.n < b.n).length;
      b.liveIn = b.term.t === 'for' || (b.loop && b.loop.header === b) ? new Set() : null;
      b.weight = 1 + b.stmts.length;
      if (b.idom) for (let l = b.idom.loop; l && !inside(b, l); l = l.parent) if (!l.extra.has(b)) l.outside.push(b);
    }
    for (const l of loops) for (const b of l.extra) for (const k of b.kids) if (!isWithin(k, l)) l.outside.push(k);
    for (let i = f.blocks.length - 1; i > 0; i--) f.blocks[i].idom.weight += f.blocks[i].weight;
    splitWebs(f, true);
  }

  addExits(loop, isWithin) {
    loop.exits = loop.exits.filter(e => !loop.extra.has(e.to));
    for (const from of loop.extra) for (const to of new Set(successors(from.term))) if (!isWithin(to, loop)) loop.exits.push({ from, to });
  }

  isHeader(b) { return b.term.t === 'for' || (b.loop !== null && b.loop.header === b); }

  /** Does only the jump from `from` lead to t? Then t's code can stand where the jump is. */
  isRegion(t, from) { return t.n > from.n && t.forward === 1 && !this.reserved.has(t); }

  // ---- one statement list ----

  // emits b and everything that belongs behind it in this list
  chain(b, level, isPlain = false) {
    for (;;) {
      b = this.isHeader(b) && !isPlain ? this.loop(b, level) : this.block(b, level);
      isPlain = false;
      if (b) continue;
      do {
        if (!level.queue.length) return;
        b = level.queue.pop();
      } while (!this.reached.has(b));
      level.start = level.out.length;
    }
  }

  // emits one block; returns the block to go on with in this list, if there is one
  block(b, level) {
    this.statements(b, level.out);
    const t = b.term;
    switch (t.t) {
      case 'goto': return this.goOn(t.to, b, level);
      case 'if': return this.branch(b, level);
      case 'return': level.out.push(A.sReturn(this.emitter.list(t.e))); return null;
      case 'unknown': level.out.push(...A.devirtualizerError(t.msg, this.f.id)); return null;
    }
    throw new Error(`structure: unexpected ${t.t}`);
  }

  statements(b, out) {
    for (const s of b.stmts) {
      if (s.t === 'forprep') this.ranges.set(s.loop, s.a);
      else this.emitter.stmt(s, out);
    }
  }

  goOn(t, from, level) {
    if (this.isRegion(t, from)) return t;
    level.out.push(...this.jump(t, level));
    return null;
  }

  // the list for one arm of a branch in block `from`
  arm(t, from, level) {
    const arm = new Level(level, level.following, level.loop);
    if (this.isRegion(t, from)) this.chain(t, arm);
    else arm.out.push(...this.jump(t, arm));
    return arm;
  }

  // ---- branches ----

  // Can control fall out of the end of the code for t, given that `next` follows?
  falls(t, from, next) {
    if (t === next) return true;
    return next !== null && this.isRegion(t, from) && next.preds.some(p => dominates(t, p));
  }

  mergesBehind(b) {
    return b.kids.filter(k => k.forward > 1 && !this.reserved.has(k)).sort((x, y) => y.n - x.n);
  }

  // a block that only decides, so it can continue an elseif chain
  isTest(t, from) {
    return this.isRegion(t, from) && !t.stmts.length && t.term.t === 'if' && !this.isHeader(t) && !this.mergesBehind(t).length;
  }

  /**
   * The condition of block b with the arm that comes behind `then` and the other one: the way the source had it if that is known,
   * else so that the rest makes an elseif chain. An arm that is empty never comes first.
   */
  readBranch(b, next) {
    let { c, a, b: e } = b.term;
    const isKnown = Boolean(b.term.near), swap = () => { c = negate(c); [a, e] = [e, a]; };
    if (b.term.near === 'b') { c = oppose(c); [a, e] = [e, a]; }
    if (a === next || (!isKnown && e !== next && !this.isTest(e, b) && this.isTest(a, b))) swap();
    return { c, a, e, isKnown };
  }

  // Does the source skip the rest of the loop body behind `then`?
  isContinue(b, level) {
    const { near } = b.term, header = level.loop && level.loop.header;
    return Boolean(near && header && this.dialect.continue) && b.term[near] === header && level.following === header;
  }

  branch(b, level) {
    level.queue.push(...this.mergesBehind(b));
    if (this.isContinue(b, level)) {
      const { c, a, b: e, near } = b.term;
      level.out.push(A.sIf([{ c: this.emitter.expr(near === 'a' ? c : oppose(c)), b: [A.sContinue()], asWritten: true }]));
      return this.goOn(near === 'a' ? e : a, b, level);
    }
    const next = level.following;
    let { c, a, e, isKnown } = this.readBranch(b, next);
    if (e === next) {
      this.pushIf(level, [{ c, arm: this.arm(a, b, level), isKnown }], null);
      this.reached.add(next);
      this.settle(level);
      return null;
    }
    const fallsA = this.falls(a, b, next), fallsE = this.falls(e, b, next);
    if (!(fallsA && fallsE)) {
      // one arm always leaves: the code of the other one needs no nesting
      if (isKnown && fallsA && this.isJump(e, level) && !this.isWhile(b)) isKnown = false;
      if (!isKnown && (fallsA || (!fallsE && this.prefersSwap(a, e, b, c)))) { c = negate(c); [a, e] = [e, a]; }
      const arm = this.arm(a, b, level);
      if (!level.pending.size && !(isKnown && fallsA)) {
        this.pushIf(level, [{ c, arm, isKnown }], null);
        return this.goOn(e, b, level);
      }
      this.pushIf(level, [{ c, arm, isKnown }], this.arm(e, b, level));
      this.settle(level);
      return null;
    }
    const clauses = [{ c, arm: this.arm(a, b, level), isKnown }];
    let from = b;
    while (this.isTest(e, from)) {
      from = e;
      ({ c, a, e, isKnown } = this.readBranch(from, next));
      clauses.push({ c, arm: this.arm(a, from, level), isKnown });
      if (e === next) break;
    }
    this.pushIf(level, clauses, e === next ? null : this.arm(e, from, level));
    if (e === next) this.reached.add(next);
    this.settle(level);
    return null;
  }

  // `while c do ... end`
  isWhile(h) { return h.loop !== null && h.loop.header === h && !h.stmts.length && h.term.t === 'if'; }

  // Is all of the code for block t a `break`, `continue` or a return without a result? Nobody writes that behind `else`.
  isJump(t, { loop }) {
    return Boolean(loop && (t === loop.follow || t === loop.header)) || (this.isExit(t) && t.term.t === 'return' && !t.term.e.length);
  }

  // both arms leave: which one becomes the guard in front of the other?
  prefersSwap(a, e, from, c) {
    const weight = t => (this.isRegion(t, from) ? t.weight : 0);
    const wa = weight(a), we = weight(e);
    return isOrdering(c) ? wa > 4 * we + 4 : wa > we;
  }

  pushIf(level, clauses, otherwise) {
    const cl = clauses.map(({ c, arm, isKnown }) => ({ c: this.emitter.expr(c), b: arm.out, asWritten: isKnown }));
    level.out.push(A.sIf(cl, otherwise && otherwise.out.length ? otherwise.out : null));
  }

  // ---- loops ----
  loop(h, level) {
    const isFor = h.term.t === 'for', loop = h.loop && h.loop.header === h ? h.loop : null;
    const follow = isFor ? h.term.exit : this.chooseFollow(loop, level);
    // blocks behind the loop: its exit and what can be reached from there, unless they belong behind an outer loop
    const behind = [], outside = (loop ? loop.outside : h.kids.filter(k => k !== h.term.body || k === follow)).filter(k => !this.reserved.has(k));
    for (const k of outside.sort((x, y) => x.n - y.n)) {
      if (k === follow || (k.forward > 1 && k.preds.some(p => behind.some(r => dominates(r, p))))) behind.push(k);
    }
    if (isFor && !loop) for (const k of outside) if (!behind.includes(k)) behind.push(k);
    behind.sort((x, y) => y.n - x.n);
    for (const k of behind) this.reserved.add(k);
    level.queue.push(...behind);

    const own = { header: h, follow, used: isFor }, body = new Level(level, h, own, true);
    let node;
    if (isFor) {
      this.reached.add(follow);
      if (this.isRegion(h.term.body, h)) this.chain(h.term.body, body);
      else body.out.push(...this.jump(h.term.body, body));
      node = this.forStatement(h.stmts[0], body.out);
    } else if (this.isWhile(h) && h.term[h.term.near] === h) { // nothing between `do` and `end`
      node = A.sWhile(this.emitter.expr(h.term.near === 'a' ? h.term.c : oppose(h.term.c)), []);
      this.reached.add(follow);
      own.used = true;
    } else {
      this.chain(h, body, true);
      node = A.sWhile(A.TRUE(), body.out);
    }
    node.live = new Set([...h.liveIn].map(x => this.emitter.binding(x)));
    level.out.push(node);
    if (own.used && follow && !behind.includes(follow) && follow !== level.following) {
      // `break` does not lead there by itself: another jump is needed behind the loop
      const via = { stmts: [], term: { t: 'goto', to: follow }, n: Infinity, kids: [], loop: null };
      this.reached.add(via);
      level.queue.push(via);
    }
    this.settle(level);
    return null;
  }

  forStatement(step, body) {
    const range = this.ranges.get(step.loop), { emitter } = this;
    const vars = step.xs.map(x => {
      if (x) x.loop = true;
      return x ? emitter.binding(x) : A.binding('_', 'loop');
    });
    if (step.loop.kind === 'in') {
      const list = emitter.list(range);
      vars.forEach((b, i) => { b.def = list[0]; b.result = i + 1; });
      return A.sForIn(vars, list, body);
    }
    const [start, limit, by] = range.map(e => (e ? emitter.expr(e) : null));
    vars[0].def = start;
    return A.sForNum(vars[0], start, limit, by, body);
  }

  /** The block `break` leads to. Exits that are not chosen are written inside the loop, in front of where they leave it. */
  chooseFollow(loop, level) {
    const { header } = loop, targets = new Map();
    for (const { from, to } of loop.exits) {
      if (needsLoopVariable(to, header)) continue;
      const t = targets.get(to) || { from: [], score: 0 };
      t.from.push(from);
      targets.set(to, t);
    }
    let best = null, most = 0;
    for (const [to, t] of targets) {
      const isOuter = !dominates(header, to), isTested = t.from.includes(header), atEnd = t.from.some(b => loop.latches.includes(b));
      if (isOuter) t.score += to === level.following ? 1100 : 1000;
      if (isTested) t.score += header.stmts.length ? 450 : 500;
      if (to.forward > 1) t.score += 400;
      if (atEnd) t.score += 300;
      if (this.isExit(to) && targets.size > 1) t.score -= isOuter ? 900 : 350;
      if (to.weight > 1) t.score += Math.min(50, to.weight / 10);
      if (t.score > most) { most = t.score; best = to; }
    }
    return best;
  }

  // ---- jumps ----

  // a block that only returns or stops
  isExit(t) {
    return (t.term.t === 'return' || t.term.t === 'unknown') && !t.stmts.length;
  }
  canCopy(t) {
    if (!this.isExit(t)) return false;
    let size = 0;
    visit(t.term, e => { size += e.t === 'closure' || e.t === 'table' ? COPY_LIMIT : 1; });
    return size <= COPY_LIMIT;
  }

  /** Statements that bring control from the end of this list to block t. */
  jump(t, level) {
    const { loop } = level;
    if (t === level.following) { this.reached.add(t); return []; }
    if (loop && t === loop.follow) return this.breakTo(t, loop);
    if (loop && t === loop.header && this.dialect.continue) return [A.sContinue()];
    if (this.canCopy(t)) {
      const copy = new Level(null, null, null);
      this.block(t, copy);
      return copy.out;
    }
    return this.leave(t, level);
  }

  breakTo(t, loop) {
    this.reached.add(t);
    loop.used = true;
    return [A.sBreak()];
  }

  // sets the flag for t and leaves the innermost loop if t is outside of it
  leave(t, level) {
    this.reached.add(t);
    const crossesLoop = this.isOutsideLoop(t, level);
    let home = crossesLoop ? this.aroundLoop(level) : level;
    for (; home && !home.queue.includes(t) && home.next !== t; home = home.up) home.pending.add(t);
    if (!home) throw new Error(`structure: no way from here to block ${t.id}`);
    home.pending.add(t);
    if (!home.flags.has(t)) {
      const flag = A.binding(this.emitter.host.names.next(null), 'local', A.FALSE());
      home.flags.set(t, flag);
      home.out.splice(home.start, 0, A.sLocal([flag], [A.FALSE()]));
    }
    const set = A.sAssign([A.local(home.flags.get(t))], [A.TRUE()]);
    if (!crossesLoop) return [set];
    level.loop.used = true;
    return [set, A.sBreak()];
  }

  isOutsideLoop(t, level) {
    for (; level && !level.queue.includes(t) && level.next !== t; level = level.up) if (level.isBody) return true;
    return false;
  }
  // the level that contains the innermost loop
  aroundLoop(level) {
    while (!level.isBody) level = level.up;
    return level.up;
  }

  flag(t, level) {
    while (!level.flags.has(t)) level = level.up;
    return A.local(level.flags.get(t));
  }

  // The last statement of the list may have set flags: skip what must not run then.
  settle(level) {
    const { loop, out } = level, guards = [];
    for (const t of [...level.pending]) {
      level.pending.delete(t);
      if (t === level.following) continue;
      const test = statements => out.push(A.sIf([{ c: this.flag(t, level), b: statements }]));
      if (loop && t === loop.follow) test(this.breakTo(t, loop));
      else if (loop && t === loop.header && this.dialect.continue) test([A.sContinue()]);
      else if (this.isOutsideLoop(t, level)) { loop.used = true; test([A.sBreak()]); } else { guards.push(t); continue; }
      // the lists between this one and the loop are left as well
      for (let l = level.up; l && l.loop === loop; l = l.up) l.pending.delete(t);
    }
    if (!guards.length || !level.queue.length) return;
    const end = Math.max(...guards.map(t => level.queue.indexOf(t)));
    const inner = new Level(level, end >= 0 ? level.queue[end] : level.next, loop);
    inner.queue = level.queue.splice(end + 1);
    let first;
    do first = inner.queue.pop(); while (first && !this.reached.has(first));
    if (first) this.chain(first, inner);
    const conditions = guards.map(t => A.un('not', this.flag(t, level)));
    if (inner.out.length) out.push(A.sIf([{ c: conditions.reduce((x, y) => A.bin('and', x, y)), b: inner.out }]));
    if (level.queue.length) for (const t of guards) level.pending.add(t);
    this.settle(level);
  }
}

/** Does the code from block t on read a variable of a `for` loop around it that is inside the loop of `header`? Then it has to stay in there. */
function needsLoopVariable(t, header) {
  const xs = new Set();
  let around = t.idom;
  for (; around && around !== header; around = around.idom) if (around.term.t === 'for') for (const x of around.stmts[0].xs) if (x) xs.add(x);
  if (!around || !xs.size) return false; // code that is reached from outside as well does not stand inside the loop
  let isRead = false;
  const look = e => eachVarOf(e, x => { if (xs.has(x)) isRead = true; });
  for (const todo = [t]; todo.length && !isRead;) {
    const b = todo.pop();
    for (const s of b.stmts) visit(s, look);
    visit(b.term, look);
    todo.push(...b.kids);
  }
  return isRead;
}

/** @returns {object[]} AST statements without declarations of locals */
function structure(f, emitter, dialect) {
  splitIrreducible(f);
  return new Structurer(f, emitter, dialect).run();
}

module.exports = { structure };

'use strict';
/*
 * `for k, v in pairs(t) do`, run by the VM with ordinary instructions that follow the protocol of the statement:
 *
 *     f, s, c = pairs(t)
 *     header: k, v = f(s, c)   if k -> body else exit        body: c = k  ...  -> header
 *
 * c exists for the protocol alone: the step is all that reads it, and every way back to the header has just set it to the first value of
 * the round. A value whose register is a variable of the source is copied there behind the call. The result is a recognised loop as in loops.js.
 * If the body leaves k alone, c and k can be one variable: `k, v = f(s, k)`. The call may also get c in a register of its own.
 */
const { successors, use, visit, isConst, startsNew } = require('./code');
const { inside, dominates } = require('./graph');

/** The call of the iterator as { s, f, state, control, xs }, else null. */
function readStep(s) {
  if (!s || (s.t !== 'set' && (s.t !== 'mset' || s.open)) || s.e.t !== 'call' || s.e.a.length !== 2) return null;
  const { f, a: [state, control] } = s.e, xs = s.t === 'set' ? [s.x] : s.xs;
  return xs[0] && control.t === 'v' ? { s, f, state, control: control.x, xs } : null;
}

/** All statements of a header: the step, with the variables its results are copied to in place of the results. */
function readHeader(stmts) {
  const [first] = stmts, isMoved = stmts.length > 1 && first.t === 'set' && first.e.t === 'v', step = readStep(stmts[isMoved ? 1 : 0]);
  if (!step) return null;
  if (isMoved) {
    if (step.control !== first.x || first.x.uses !== 1 || first.x.defs.length !== 1) return null;
    step.control = first.e.x;
  }
  const xs = [...step.xs], from = xs.map(() => step.s);
  for (const s of stmts.slice(isMoved ? 2 : 1)) {
    const i = s.t === 'set' && s.e.t === 'v' ? xs.indexOf(s.e.x) : -1;
    if (i < 0 || s.e.x.uses !== 1 || xs.includes(s.x)) return null;
    xs[i] = s.x;
    from[i] = s;
  }
  // every round of a `for` has variables of its own, so its closures must not share one
  if (xs.some((x, i) => x && x.captures && !startsNew(from[i], x))) return null;
  return { ...step, xs, sets: new Set(stmts) };
}

/** The variable is a register of the VM after all, not one of the source. */
function forgetName(x) {
  for (const s of x.defs) if (s.named) { if (s.t === 'mset') s.named[s.xs.indexOf(x)] = false; else s.named = false; }
}

class IteratorLoop {
  constructor(finder, loop) {
    this.finder = finder;
    this.loop = loop;
  }

  convert() {
    const { finder, loop } = this, h = loop.header, step = readHeader(h.stmts);
    if (!step) return false;
    const test = finder.readNilTest(h.term, step.xs[0]);
    if (!test || !inside(test.body, loop) || inside(test.exit, loop)) return false;
    if (test.body.preds.some(p => p !== h && !dominates(test.body, p))) return false;
    if (!this.isProtocol(step, h.term.c) || !this.staysInBody(step, test.body)) return false;

    const isCopy = new Set(this.copies.values()), kind = { kind: 'in' }, { control } = step;
    for (const [b] of this.copies) b.stmts = b.stmts.filter(s => !isCopy.has(s));
    control.defs = control.defs.filter(s => !isCopy.has(s));
    // f, s and c of the statement have registers that nothing else reads
    for (const x of [step.f.x, step.state.x, control]) if (x && (x.uses === 1 || x === control)) forgetName(x);
    finder.prepareAt(h, h.preds.filter(p => !inside(p, loop)), { t: 'forprep', loop: kind, a: [step.f, step.state, use(control)] });
    const next = { t: 'fornext', loop: kind, xs: step.xs };
    for (const x of step.xs) if (x) x.defs = x.defs.map(s => (step.sets.has(s) ? next : s));
    h.stmts = [next];
    h.term = { t: 'for', loop: kind, body: test.body, exit: test.exit };
    return true;
  }

  isProtocol({ sets, f, state, control, xs }, condition) {
    const { finder, loop } = this, isShared = control === xs[0];
    if (control.param || control.captures || (control.uses !== 1 && !isShared)) return false;
    if (![f, state].every(e => (e.t === 'global' ? e.isFixed : finder.isInvariant(e, loop)))) return false;
    if (isShared) {
      this.copies = new Map();
      if (control.defs.some(s => !sets.has(s) && finder.isInLoop(s, loop))) return false;
    } else {
      this.copies = this.readCopies(control, xs[0]);
      if (!this.copies || this.reachesHeader()) return false;
    }
    // `for` goes on when the first value is false, `if k` does not: that has to be the VM's way to write the test
    return condition.t === 'bin' || this.isPrepared(f, state, control);
  }

  /** Assignments of the control variable inside of the loop: block -> `c = k`; null if there is any other one. */
  readCopies(control, first) {
    const copies = new Map();
    if (first.captures ? first.defs.length !== 1 || first.shared : first.defs.length !== 1) return null;
    for (const s of control.defs) {
      if (!this.finder.isInLoop(s, this.loop)) continue;
      if (s.t !== 'set' || s.e.t !== 'v' || s.e.x !== first) return null;
      copies.set(this.finder.blockOf.get(s), s);
    }
    return copies;
  }

  // Is there a round that leaves the control variable as it was?
  reachesHeader() {
    const { header } = this.loop, todo = [header], seen = new Set();
    while (todo.length) {
      for (const b of successors(todo.pop().term)) {
        if (b === header) return true;
        if (seen.has(b) || this.copies.has(b) || !inside(b, this.loop)) continue;
        seen.add(b);
        todo.push(b);
      }
    }
    return false;
  }

  // f, s and c are three results of one call, or `next`, t, nil
  isPrepared(f, state, control) {
    if (f.t === 'global') return f.v === 'next';
    if (f.t !== 'v') return false;
    const starts = control.defs.filter(s => !this.finder.isInLoop(s, this.loop));
    return starts.length > 0 && f.x.uses === 1 && starts.every(s => s.t !== 'set' || isConst(s.e) || s.e.t === 'v');
  }

  // The values of a round belong to the body, also to what it does in front of a `break` or `return`.
  staysInBody({ sets, xs, control }, body) {
    const { f, loop } = this.finder, own = new Set(xs.filter(Boolean));
    const isStart = (s, x) => x === control && !this.finder.isInLoop(s, this.loop);
    for (const x of own) if (x.param || x.defs.some(s => !sets.has(s) && !isStart(s, x) && !dominates(body, this.finder.blockOf.get(s) || loop.header))) return false;
    for (const b of f.blocks) {
      if (b === this.loop.header || dominates(body, b)) continue;
      let found = false;
      const look = s => visit(s, e => { if (e.t === 'v' && own.has(e.x)) found = true; else if (e.t === 'closure' && e.ups.some(u => own.has(u.x))) found = true; });
      for (const s of b.stmts) look(s);
      look(b.term);
      if (found) return false;
    }
    return true;
  }
}

/** Turns the loop into a generic `for` if it follows the protocol. */
const writtenOut = (finder, loop) => new IteratorLoop(finder, loop).convert();

module.exports = { writtenOut };

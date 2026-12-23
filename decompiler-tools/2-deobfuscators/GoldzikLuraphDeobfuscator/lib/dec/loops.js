'use strict';
/*
 * Finds numeric and generic `for` loops. The VM steps them with ordinary instructions, so what arrives here is a counter that is
 * compared and advanced somewhere in a loop, tested once at the top, or once in front of the loop and again at every way back.
 *
 * A recognised loop looks like this afterwards (see code.js):
 *     ...; forprep range      ->  header: fornext variables  ->  body ... -> header
 *                                                            ->  exit
 */
const { order, dominators, dominates, findLoops, inside } = require('./graph');
const { successors, retarget, use, visit, eachVarOf, eachDef, sameExpr, isConstant, isNumber, isConst, negated, inferNumbers, effect, PURE } = require('./code');
const { tidy, jump } = require('./cfg');
const { writtenOut } = require('./iterators');

const num = v => ({ t: 'num', v });
const ORDERINGS = new Set(['<', '>', '<=', '>=']);
const isZero = e => e.t === 'num' && e.v === 0;

// `x + 0`, the check that a loop limit is a number: `for` does that itself
const isCoercion = e => e.t === 'bin' && e.op === '+' && isZero(e.r) && (e.l.t === 'v' || e.l.t === 'num' || e.l.t === 'up');

/** What a variable that never changes was set to, through any number of copies and coercions. */
function resolve(e) {
  for (let i = 0; i < 20; i++) {
    if (isCoercion(e)) { e = e.l; continue; }
    if (e.t !== 'v' || !isConstant(e.x) || e.x.param || e.x.defs[0].t !== 'set') return e;
    const next = e.x.defs[0].e;
    if (!isConst(next) && next.t !== 'v' && !isCoercion(next)) return e;
    e = next;
  }
  return e;
}
const sameValue = (a, b) => sameExpr(resolve(a), resolve(b));

/** `x = x + c` -> c, `x = x - 2` -> -2, else null */
function increment(s) {
  if (s.t !== 'set' || s.e.t !== 'bin' || s.e.l.t !== 'v' || s.e.l.x !== s.x) return null;
  if (s.e.op === '+') return s.e.r;
  return s.e.op === '-' && s.e.r.t === 'num' ? negated(s.e.r) : null;
}

function countReads(s, x) {
  let n = 0;
  visit(s, e => eachVarOf(e, y => { if (y === x) n++; }));
  return n;
}

function mentions(s, x) {
  let found = countReads(s, x) > 0;
  eachDef(s, y => { if (y === x) found = true; });
  return found;
}

// the blocks control can reach from b without passing `stop`
function reachable(b, stop) {
  const seen = new Set([b]), todo = [b];
  while (todo.length) for (const s of successors(todo.pop().term)) if (s !== stop && !seen.has(s)) { seen.add(s); todo.push(s); }
  return seen;
}

// a value only the loop needs, whose computation cannot be noticed
const isPrivate = s => s.t === 'set' && !s.x.captures && (isConst(s.e) || s.e.t === 'v' || isCoercion(s.e) || isNumber(s.e));

class LoopFinder {
  constructor(f, refresh) {
    this.f = f;
    this.refresh = refresh;
    this.changed = false;
    this.converted = new Set(); // counters: another loop with the same one has to wait until the variables are split
  }

  run() {
    this.dropAnswered();
    this.sinkCopies();
    this.analyse();
    for (const loop of this.loops) {
      if (this.testedFirst(loop) || this.testedLast(loop) || this.genericFirst(loop) || this.genericLast(loop) || writtenOut(this, loop)) this.changed = true;
    }
    if (!this.changed) for (const b of [...this.f.blocks]) if (this.genericOnce(b)) this.changed = true;
    return this.changed;
  }

  analyse() {
    const { f } = this;
    order(f);
    dominators(f);
    this.loops = findLoops(f).loops.reverse();
    this.blockOf = new Map();
    this.sites = new Map(); // counters and values of loop steps -> where they are mentioned
    const watch = x => { if (!this.sites.has(x)) this.sites.set(x, []); };
    for (const b of f.blocks) {
      for (const s of b.stmts) {
        this.blockOf.set(s, b);
        if (increment(s)) watch(s.x);
        if (s.t === 'gennext') s.xs.forEach(x => { if (x) watch(x); });
      }
    }
    for (const b of f.blocks) {
      const note = s => {
        visit(s, e => eachVarOf(e, x => { if (this.sites.has(x)) this.sites.get(x).push({ b, s, e, isDef: false }); }));
        eachDef(s, x => { if (this.sites.has(x)) this.sites.get(x).push({ b, s, isDef: true }); });
      };
      b.stmts.forEach(note);
      note(b.term);
    }
  }

  // The test in front of `for i = 1, 12` has an answer already. What is left of it, `1 <= 12`, stands between the counter and its copies.
  dropAnswered() {
    const { f } = this;
    let changed = false;
    inferNumbers(f);
    for (const b of f.blocks) {
      const rest = b.stmts.filter(s => s.t !== 'eval' || effect(s.e, f.ups) !== PURE);
      if (rest.length < b.stmts.length) { b.stmts = rest; changed = true; }
    }
    if (changed) this.refresh();
  }

  // Reads that every way to the start of a loop ends with are part of the body: `v = counter`, `f = print`.
  sinkCopies() {
    const { f } = this;
    let changed = false;
    order(f);
    for (const b of f.blocks) {
      if (b.preds.length < 2 || b === f.entry || !b.preds.some(p => p.n >= b.n)) continue;
      while (b.preds.every(p => p.term.t === 'goto' && p.stmts.length)) {
        const lasts = b.preds.map(p => p.stmts[p.stmts.length - 1]), [first] = lasts;
        if (first.t !== 'set' || (first.e.t !== 'v' && first.e.t !== 'global') || !lasts.every(s => s.t === 'set' && s.x === first.x && sameExpr(s.e, first.e))) break;
        for (const p of b.preds) p.stmts.pop();
        b.stmts.unshift(first);
        changed = true;
      }
    }
    if (changed) { tidy(f); this.refresh(); this.changed = true; }
  }

  isInLoop(s, loop) {
    const b = this.blockOf.get(s);
    return !b || inside(b, loop);
  }

  isInvariant(e, loop) {
    if (isConst(e)) return true;
    if (e.t === 'v') return !e.x.shared && e.x.defs.every(s => !this.isInLoop(s, loop));
    if (e.t === 'up') return Boolean(this.f.ups[e.i - 1]) && !this.f.ups[e.i - 1].shared;
    return isCoercion(e) && this.isInvariant(e.l, loop);
  }

  // ---- the test of a numeric loop ----

  /**
   * Reads the test that starts at block b: a counter against a limit, for a step whose sign may only be known at run time.
   * @param isEnter tells whether a block belongs to the loop
   * @param given   { i, limit, step } if they are known already
   * @returns {{i, limit, step, enter, exit, blocks}} or null
   */
  readTest(b, loop, isEnter, given = null) {
    if (given) {
      const result = this.simulate(b, given, isEnter);
      return result && { ...given, ...result };
    }
    for (const [i, limit] of this.comparisons(b)) {
      const step = this.converted.has(i) ? null : this.stepOf(i, loop);
      if (!step || !this.isInvariant(limit, loop)) continue;
      const result = this.simulate(b, { i, limit, step }, isEnter);
      if (result) return { i, limit, step, ...result };
    }
    return null;
  }

  // [counter, limit] of the orderings in the tests that start at b
  comparisons(b) {
    const out = [], seen = new Set(), todo = [b];
    while (todo.length && seen.size < 6) {
      const t = todo.pop();
      if (seen.has(t) || t.term.t !== 'if' || (t !== b && t.stmts.length)) continue;
      seen.add(t);
      visit(t.term, e => {
        if (e.t !== 'bin' || !ORDERINGS.has(e.op)) return;
        if (e.l.t === 'v' && this.sites.has(e.l.x)) out.push([e.l.x, e.r]);
        if (e.r.t === 'v' && this.sites.has(e.r.x)) out.push([e.r.x, e.l]);
      });
      todo.push(t.term.a, t.term.b);
    }
    return out;
  }

  // The one expression by which all assignments inside of the loop advance i.
  stepOf(i, loop) {
    let step = null;
    for (const s of i.defs) {
      if (!this.isInLoop(s, loop)) continue;
      const by = increment(s);
      if (!by || !this.isInvariant(by, loop) || (step && !sameValue(step, by))) return null;
      step = by;
    }
    return step;
  }

  /**
   * Runs the test for every sign of the step and every relation of counter and limit. It has to decide exactly like `for` does:
   * go on while i <= limit, or i >= limit if the step is negative.
   */
  simulate(b, { i, limit, step, start }, isEnter) {
    const fixed = resolve(step), signs = fixed.t !== 'num' ? [1, -1] : fixed.v ? [Math.sign(fixed.v)] : [];
    const isCounter = e => (e.t === 'v' && e.x === i) || (start !== undefined && sameValue(e, start));
    const blocks = new Set(), wrapped = new Set();
    let enter = null, exit = null, usesCounter = false, comparesSteps = false;
    const compare = sign => relation => (l, r) => {
      if (isCounter(r) && this.isBeforeStep(l, i, b)) { comparesSteps = true; return -sign; }
      if (isCounter(l) && this.isBeforeStep(r, i, b)) { comparesSteps = true; return sign; }
      if (isCounter(l) && sameValue(r, limit)) { usesCounter = true; return relation; }
      if (isCounter(r) && sameValue(l, limit)) { usesCounter = true; return -relation; }
      if (isZero(r) && sameValue(l, step)) return sign;
      return isZero(l) && sameValue(r, step) ? -sign : undefined;
    };
    for (const sign of signs) {
      for (const relation of [-1, 0, 1]) {
        const decide = t => (t.term.t === 'if' ? truthOf(t.term.c, compare(sign)(relation)) : undefined);
        let t = b, decided = false;
        for (let n = 0; n < 6 && (n === 0 || t !== b); n++) {
          usesCounter = comparesSteps = false;
          const known = t !== b && t.stmts.length ? undefined : decide(t);
          // behind the comparison with the limit only the sign may still matter; everything else is the body already
          if (known === undefined || (decided && usesCounter)) break;
          decided = decided || usesCounter;
          blocks.add(t);
          if (comparesSteps) wrapped.add(known ? t.term.b : t.term.a);
          t = known ? t.term.a : t.term.b;
        }
        const goesOn = sign > 0 ? relation <= 0 : relation >= 0;
        if (!decided || isEnter(t) !== goesOn) return null;
        if (goesOn ? enter && enter !== t : exit && exit !== t) return null;
        if (goesOn) enter = t; else exit = t;
      }
    }
    // a loop of a single block goes back to the block that ends with the test
    if (!enter || (enter !== b && blocks.has(enter)) || blocks.has(exit)) return null;
    if ([...wrapped].some(t => t !== exit)) return null;
    for (const t of blocks) if (t !== b && t.preds.some(p => !blocks.has(p))) return null;
    return { enter, exit, blocks };
  }

  /**
   * Is e the value the counter had before the step at the end of block b? Where integers wrap around, `old = i; i = i + 1` is followed by the
   * test `old >= i`, which ends the loop behind the largest integer. `for` does the same.
   */
  isBeforeStep(e, i, b) {
    if (e.t !== 'v' || !isConstant(e.x) || e.x.param) return false;
    const [d] = e.x.defs, at = b.stmts.indexOf(d);
    if (at < 0 || d.t !== 'set' || d.e.t !== 'v' || d.e.x !== i) return false;
    const changes = b.stmts.slice(at + 1).filter(s => { let found = false; eachDef(s, x => { if (x === i) found = true; }); return found; });
    return changes.length === 1 && increment(changes[0]) !== null;
  }

  // ---- numeric loops ----

  // header: [constants, see liftConstants]  [i = i + step]  if i <= limit -> body else exit
  testedFirst(loop) {
    const h = loop.header, other = h.stmts.findIndex(s => s.t !== 'set' || !isConst(s.e)), count = other < 0 ? h.stmts.length : other;
    const isEarly = h.stmts.length === count + 1;
    if (h.stmts.length > count + 1 || h.term.t !== 'if') return false;
    const test = this.readTest(h, loop, b => inside(b, loop));
    if (!test) return false;
    const { i, enter, exit, blocks } = test;
    if (isEarly && !(increment(h.stmts[count]) && h.stmts[count].x === i)) return false;
    if (!isEarly && loop.latches.some(b => b.term.t !== 'goto')) return false;
    const steps = isEarly ? [{ b: h, s: h.stmts[count] }] : this.stepsAtEnd(i, loop.latches);
    if (!steps || steps.length !== i.defs.filter(s => this.isInLoop(s, loop)).length) return false;
    if (enter.preds.some(p => !blocks.has(p) && !dominates(enter, p))) return false;
    if (!this.staysInBody(test, enter, blocks, steps, loop) || !this.startsAnew(i, loop)) return false;
    if (count && !this.liftConstants(h, count, loop)) return false;
    this.convert({ ...test, header: h, body: enter, exit, steps, outside: h.preds.filter(p => !inside(p, loop)), isEarly });
    return true;
  }

  // Does every way into the loop pass a first assignment of i? It must not go on with the value of an earlier run of the loop.
  startsAnew(i, loop) {
    const isStart = s => countReads(s, i) === 0 && !this.isInLoop(s, loop);
    return this.isEnteredThrough(new Set(i.defs.filter(isStart).map(s => this.blockOf.get(s))), loop);
  }

  isEnteredThrough(starts, loop) {
    const todo = loop.header.preds.filter(p => !inside(p, loop)), seen = new Set(todo);
    while (todo.length) {
      const b = todo.pop();
      if (starts.has(b)) continue;
      if (inside(b, loop) || !b.preds.length) return false;
      for (const p of b.preds) if (!seen.has(p)) { seen.add(p); todo.push(p); }
    }
    return true;
  }

  // The assignment that advances i has to be the last mention of i in each of the blocks.
  stepsAtEnd(i, blocks) {
    const steps = [];
    for (const b of blocks) {
      const s = [...b.stmts].reverse().find(t => mentions(t, i));
      if (!s || s.x !== i || !increment(s)) return null;
      steps.push({ b, s });
    }
    return steps;
  }

  // The counter may only be read by the body, the tests and the steps: behind the loop it does not exist any more.
  staysInBody({ i, exit }, body, tests, steps, loop) {
    if (i.captures || i.param) return false;
    let behind = null;
    return this.sites.get(i).every(({ b, s, isDef }) => {
      if (steps.some(t => t.s === s)) return true;
      // a second copy of the loop behind a `break` goes on with the same counter: that one still needs it
      if (isDef) return !inside(b, loop) && !dominates(body, b);
      if (tests.has(b) || inside(b, loop)) return true;
      // code in front of a `break` or `return`, but not what the regular end of the loop leads to
      behind = behind || reachable(exit, loop.header);
      return dominates(body, b) && !behind.has(b);
    });
  }

  // body ... [i = i + step]  if i <= limit -> body else exit, with the same test in front of the loop
  testedLast(loop) {
    const h = loop.header, tests = new Set(), steps = [];
    let test = null;
    for (const latch of loop.latches) {
      if (tests.has(latch)) continue;
      const t = this.testEndingAt(latch, tt => this.readTest(tt, loop, b => b === h, test));
      if (!t || (test && t.exit !== test.exit)) return false;
      test = test || { i: t.i, limit: t.limit, step: t.step, exit: t.exit };
      const step = this.stepsAtEnd(t.i, [t.top]);
      if (!step) return false;
      steps.push(step[0]);
      for (const b of t.blocks) tests.add(b);
    }
    const { i, exit } = test;
    if (inside(exit, loop) || steps.length !== i.defs.filter(s => this.isInLoop(s, loop)).length) return false;
    const guard = this.findGuard(loop, test);
    if (!guard) return false;
    for (const b of guard.tests) tests.add(b);
    if (!this.staysInBody(test, h, tests, steps, loop) || !this.startsAnew(i, loop)) return false;

    const header = this.newBlock(h, loop);
    for (const { b } of steps) b.term = jump(header);
    guard.enter(header);
    this.convert({ ...test, header, body: h, steps, outside: [guard.from], isEarly: false });
    return true;
  }

  // Tries read(b) at the latch and at the blocks in front of it that belong to the same test.
  testEndingAt(latch, read) {
    let b = latch;
    for (let n = 0; n < 4; n++) {
      if (b.term.t !== 'if') return null;
      const found = read(b);
      if (found && found.blocks.has(latch)) return { ...found, top: b };
      if (b.stmts.length || b.preds.length !== 1) return null;
      [b] = b.preds;
    }
    return null;
  }

  newBlock(like, loop) {
    const b = this.f.newBlock(like.pc);
    Object.assign(b, { loop, in: like.in, out: like.out, n: like.n });
    return b;
  }

  /**
   * The test in front of a loop that is tested at its end.
   * @returns {{from, tests, enter(header)}} from: the block that will jump to the new header; null if the loop is not a `for`
   */
  findGuard(loop, test) {
    const { header } = loop, outside = header.preds.filter(p => !inside(p, loop));
    const starts = test.i.defs.filter(s => !this.isInLoop(s, loop)), known = { ...test };
    if (starts.length === 1 && starts[0].t === 'set') known.start = starts[0].e;
    const candidates = [[header, outside]];
    // values for the loop may be computed between the test and the loop
    const [arm] = outside, changes = s => sameExpr(use(s.x), test.limit) || sameExpr(use(s.x), test.step);
    if (outside.length === 1 && arm.term.t === 'goto' && arm.stmts.every(s => starts.includes(s) || (isPrivate(s) && !changes(s)))) {
      candidates.push([arm, arm.preds]);
    }
    for (const [target, sources] of candidates) {
      if (!sources.length) continue;
      const found = this.testEndingAt(sources[0], b => this.readTest(b, loop, x => x === target, known));
      if (!found || found.exit !== test.exit || sources.some(p => !found.blocks.has(p))) continue;
      const enter = to => {
        found.top.term = jump(target === header ? to : target);
        if (target !== header) target.term = jump(to);
      };
      return { from: target === header ? found.top : target, tests: found.blocks, enter };
    }
    // no test is needed if the range is known not to be empty
    if (outside.length !== 1 || known.start === undefined) return null;
    const [a, z, s] = [known.start, test.limit, test.step].map(resolve);
    if (a.t !== 'num' || z.t !== 'num' || s.t !== 'num' || (s.v > 0 ? a.v > z.v : a.v < z.v)) return null;
    return { from: arm, tests: new Set(), enter: to => retarget(arm.term, header, to) };
  }

  /** Takes the counter apart: its first value and the steps disappear into the range of the loop. */
  convert({ i, limit, step, header, body, exit, steps, outside, isEarly }) {
    this.converted.add(i);
    const loop = { kind: 'num' }, first = this.f.newVar(i.origin), isStep = new Set(steps.map(x => x.s));
    for (const { b, s } of steps) b.stmts = b.stmts.filter(t => t !== s);
    first.defs = i.defs.filter(s => !isStep.has(s));
    for (const s of first.defs) {
      if (s.t === 'set') s.x = first; else s.xs[s.xs.indexOf(i)] = first;
      visit(s, e => { if (e.t === 'v' && e.x === i) e.x = first; }); // a step in front of the loop
    }
    first.uses = 1;
    const start = isEarly ? this.addStep(first, step) : use(first);
    const value = e => { const r = resolve(e); return isConst(r) ? { ...r } : isCoercion(e) ? e.l : e; };
    const by = value(step), range = [start, value(limit)];
    if (by.t !== 'num' || by.v !== 1 || (by.fl && !range[0].fl)) range.push(by);
    this.dropCoercions(limit);
    this.prepareAt(header, outside, { t: 'forprep', loop, a: range });
    header.stmts = [{ t: 'fornext', loop, xs: [i] }];
    header.term = { t: 'for', loop, body, exit };
    i.defs = [header.stmts[0]];
  }

  // forprep has to be the last statement of the only block in front of the header
  prepareAt(header, outside, prepare) {
    let from = outside.length === 1 && outside[0].term.t === 'goto' ? outside[0] : null;
    if (!from) {
      from = this.f.newBlock();
      from.term = jump(header);
      from.loop = header.loop ? header.loop.parent : null;
      for (const p of outside) retarget(p.term, header, from);
      if (this.f.entry === header) this.f.entry = from;
    }
    from.stmts.push(prepare);
  }

  // The counter started one step early: its first value is `start - step` or a number.
  addStep(first, step) {
    let [d] = first.defs;
    if (first.defs.length === 1 && d.t === 'set') {
      const e = resolve(d.e), s = resolve(step);
      if (e.t === 'num' && s.t === 'num') { d.e = { ...num(e.v + s.v), ...(e.fl || s.fl ? { fl: true } : {}) }; return use(first); }
      // through temporaries that are used for nothing else
      while (d.e.t === 'v' && isConstant(d.e.x) && d.e.x.uses === 1 && !d.e.x.param && d.e.x.defs[0].t === 'set') [d] = d.e.x.defs;
      if (d.e.t === 'bin' && d.e.op === '-' && sameValue(d.e.r, step)) { d.e = d.e.l; return use(first); }
    }
    return { t: 'bin', op: '+', l: use(first), r: { ...step } };
  }

  dropCoercions(e) {
    while (e.t === 'v' && isConstant(e.x) && !e.x.param && e.x.defs[0].t === 'set') {
      const [d] = e.x.defs;
      if (isCoercion(d.e)) d.e = d.e.l;
      e = d.e;
    }
  }

  // ---- generic loops ----

  // `if x == nil`, `if x ~= nil` or `if x` -> { body, exit }
  readNilTest(term, x) {
    if (term.t !== 'if' || !x) return null;
    const { c, a, b } = term;
    if (c.t === 'v' && c.x === x) return { body: a, exit: b };
    if (c.t !== 'bin' || c.l.t !== 'v' || c.l.x !== x || c.r.t !== 'nil') return null;
    if (c.op === '~=') return { body: a, exit: b };
    return c.op === '==' ? { body: b, exit: a } : null;
  }

  // the statement that starts the loop `step` belongs to, if all steps are known
  startOf(step, count) {
    const { x } = step.d;
    return x.defs.length === 1 && x.defs[0].t === 'geninit' && x.uses === count ? x.defs[0] : null;
  }

  // header: values = next  if values.1 == nil -> exit else body
  genericFirst(loop) {
    const h = loop.header, step = h.stmts[h.stmts.length - 1];
    if (!step || step.t !== 'gennext') return false;
    const init = this.startOf(step, 1), test = this.readNilTest(h.term, step.xs[0]);
    if (!init || !test || !inside(test.body, loop) || inside(test.exit, loop)) return false;
    const isEmpty = test.body === h; // `for _ in pairs(t) do end`
    if (!isEmpty && test.body.preds.some(p => p !== h && !dominates(test.body, p))) return false;
    if (!this.isEnteredThrough(new Set([this.blockOf.get(init)]), loop) || !this.liftConstants(h, h.stmts.length - 1, loop)) return false;
    if (isEmpty) {
      test.body = this.newBlock(h, loop);
      test.body.term = jump(h);
    }
    const kind = { kind: 'in' };
    this.prepareGeneric(h, h.preds.filter(p => !inside(p, loop)), init, kind);
    h.stmts = [{ t: 'fornext', loop: kind, xs: step.xs }];
    h.term = { t: 'for', loop: kind, ...test };
    return true;
  }

  /**
   * `for k in pairs(t) do found = k break end`: a body that always leaves never comes back to the step, so the graph has no loop here.
   * Without the test nothing the body did is left.
   */
  genericOnce(b) {
    const at = b.stmts.findIndex(s => s.t === 'gennext' && this.isStepOnce(s, b)), step = b.stmts[at];
    if (!step) return false;
    const isLast = at === b.stmts.length - 1, isRead = step.xs.some(x => x && x.uses);
    const test = isLast && isRead ? this.readNilTest(b.term, step.xs[0]) : null;
    if (test ? !this.isBodyOf(b, test, step) : isRead) return false;

    const kind = { kind: 'in' }, header = this.newBlock(b, b.loop), rest = this.newBlock(b, b.loop);
    rest.stmts = b.stmts.splice(at + 1);
    rest.term = b.term;
    b.stmts.pop();
    b.term = jump(header);
    this.prepareGeneric(header, [b], this.startOf(step, 1), kind);
    header.stmts = [{ t: 'fornext', loop: kind, xs: step.xs }];
    const nothing = this.newBlock(b, b.loop);
    nothing.term = jump(rest);
    header.term = { t: 'for', loop: kind, ...(test || { body: nothing, exit: rest }) };
    return true;
  }

  // Is it the only step of its loop, and does every way back to it start the loop anew?
  isStepOnce(step, b) {
    const init = this.startOf(step, 1), start = init && this.blockOf.get(init);
    if (!start || !dominates(start, b)) return false;
    for (let l = b.loop; l; l = l.parent) if (!inside(start, l)) return false;
    return true;
  }

  // The values of the step may only be read where there are some.
  isBodyOf(b, { body, exit }, step) {
    if (body === exit || body.preds.some(p => p !== b && !dominates(body, p))) return false;
    return step.xs.every(x => !x || this.sites.get(x).every(site => site.isDef ? site.s === step : dominates(body, site.b) || (site.b === b && site.s === b.term)));
  }

  /**
   * v15 sets variables that are the same in every round again in front of the step: `ok = true; k, v = next`. The ways to the header do
   * that instead, unless the variable holds the value there anyway. count: number of such assignments at the start of the header
   */
  liftConstants(h, count, loop) {
    const sets = h.stmts.slice(0, count);
    if (!sets.every(s => s.t === 'set' && isConst(s.e) && !s.x.captures && !s.x.shared && !s.x.watched)) return false;
    const ways = h.preds.map(p => ({ p, missing: sets.filter(s => !this.holds(s.x, s.e, p)) })).filter(way => way.missing.length);
    const branches = ways.filter(({ p }) => p.term.t !== 'goto');
    if (branches.some(({ p }) => !inside(p, loop))) return false;

    h.stmts = h.stmts.slice(count);
    for (const s of sets) s.x.defs = s.x.defs.filter(d => d !== s);
    const assign = (b, list) => {
      for (const s of list) {
        const copy = { ...s, e: { ...s.e } };
        b.stmts.push(copy);
        s.x.defs.push(copy);
        this.blockOf.set(copy, b);
      }
    };
    if (branches.length) { // the end of the body, where all ways back meet
      const back = ways.filter(({ p }) => inside(p, loop)), last = this.newBlock(h, loop);
      last.term = jump(h);
      last.preds = back.map(({ p }) => p);
      for (const p of last.preds) retarget(p.term, h, last);
      h.preds = [...h.preds.filter(p => !last.preds.includes(p)), last];
      assign(last, sets.filter(s => back.some(({ missing }) => missing.includes(s))));
    }
    for (const { p, missing } of ways) if (!branches.length || !inside(p, loop)) assign(p, missing);
    return true;
  }

  /** Does x hold the constant e at the end of block b, whatever way led there? */
  holds(x, e, b) {
    const seen = new Set([b]), todo = [b];
    while (todo.length) {
      const n = todo.pop();
      let last = null;
      for (const s of n.stmts) eachDef(s, y => { if (y === x) last = s; });
      if (last) { if (last.t !== 'set' || !sameExpr(last.e, e)) return false; continue; }
      if (n === this.f.entry) return false;
      for (const p of n.preds) if (!seen.has(p)) { seen.add(p); todo.push(p); }
    }
    return true;
  }

  // f, s, c are evaluated where the loop was started and used at the end of the block in front of the header
  prepareGeneric(header, outside, init, kind) {
    const vars = [0, 1, 2].map(() => this.f.newVar('range')), b = this.blockOf.get(init), a = [...init.a];
    let sets;
    if (a.length === 1 && a[0].t !== 'v' && !isConst(a[0])) sets = [{ t: 'mset', xs: vars, open: null, e: a[0] }];
    else {
      while (a.length < 3) a.push({ t: 'nil' });
      sets = vars.map((x, i) => ({ t: 'set', x, e: a[i] }));
    }
    b.stmts.splice(b.stmts.indexOf(init), 1, ...sets);
    this.prepareAt(header, outside, { t: 'forprep', loop: kind, a: vars.map(use) });
  }

  // The step in front of the loop and at every way back: they become one step in a new header.
  genericLast(loop) {
    const h = loop.header, places = h.preds.map(b => this.readStep(b, h));
    if (!places.length || places.includes(null)) return false;
    const [first] = places, init = this.startOf(first.step, places.length), outside = places.filter(p => !inside(p.from, loop));
    if (!init || outside.length !== 1 || inside(first.exit, loop)) return false;
    if (places.some(p => p.exit !== first.exit || p.step.d.x !== first.step.d.x)) return false;
    // one set of variables for the values
    const count = Math.max(...places.map(p => p.step.xs.length)), xs = [], renamed = new Map();
    for (let i = 0; i < count; i++) xs.push(this.f.newVar(`next.${i + 1}`));
    for (const p of places) p.step.xs.forEach((x, i) => { if (x) renamed.set(x, xs[i]); });
    for (const x of renamed.keys()) if (x.defs.length !== 1 || x.captures) return false;
    const describe = p => p.copies.map(s => [s.x, renamed.get(s.e.x) || s.e.x]);
    const pattern = describe(first);
    const isSame = p => { const r = describe(p); return r.length === pattern.length && r.every(([x, y], i) => x === pattern[i][0] && y === pattern[i][1]); };
    if (!places.every(isSame) || !this.isEnteredThrough(new Set([this.blockOf.get(init)]), loop)) return false;

    for (const [x, y] of renamed) for (const { e, isDef } of this.sites.get(x)) if (!isDef && e.x === x) e.x = y;
    const kind = { kind: 'in' }, header = this.newBlock(h, loop), body = this.newBlock(h, loop);
    body.stmts = first.copies;
    body.term = jump(h);
    for (const p of places) {
      p.from.stmts.pop();
      p.from.term = jump(header);
    }
    this.prepareGeneric(header, [outside[0].from], init, kind);
    header.stmts = [{ t: 'fornext', loop: kind, xs }];
    header.term = { t: 'for', loop: kind, body, exit: first.exit };
    return true;
  }

  // a way to the body h: [...; values = next] if values.1 == nil -> exit else ([copies of the values] ->) h
  readStep(b, h) {
    const hasCopies = b.term.t === 'goto' && b.preds.length === 1 && b.stmts.every(s => s.t === 'set' && s.e.t === 'v');
    const from = hasCopies ? b.preds[0] : b, step = from.stmts[from.stmts.length - 1];
    if (!step || step.t !== 'gennext') return null;
    const test = this.readNilTest(from.term, step.xs[0]);
    if (!test || test.body !== (hasCopies ? b : h)) return null;
    return { from, step, copies: hasCopies ? b.stmts : [], exit: test.exit };
  }
}

// Truth of a condition; compare(l, r) returns the sign of l - r, or undefined
function truthOf(e, compare) {
  if (e.t === 'un' && e.op === 'not') { const v = truthOf(e.e, compare); return v === undefined ? undefined : !v; }
  if (e.t !== 'bin') return undefined;
  if (e.op === 'and' || e.op === 'or') {
    const l = truthOf(e.l, compare), r = truthOf(e.r, compare);
    if (l === undefined || r === undefined) return undefined;
    return e.op === 'and' ? l && r : l || r;
  }
  const d = ORDERINGS.has(e.op) ? compare(e.l, e.r) : undefined;
  if (d === undefined) return undefined;
  return e.op === '<' ? d < 0 : e.op === '>' ? d > 0 : e.op === '<=' ? d <= 0 : d >= 0;
}

/**
 * `f, s, c = pairs(t); n = 0; for k, v in f, s, c do` -> `n = 0; for k, v in pairs(t) do`: a new variable with a constant or an empty table does
 * not care about the call. Needs recount().
 */
function joinRanges(f) {
  const isPlain = s => s.t === 'set' && !s.x.captures && (isConst(s.e) || (s.e.t === 'table' && !s.e.it.length));
  for (const { stmts } of f.blocks) {
    const last = stmts[stmts.length - 1];
    if (!last || last.t !== 'forprep' || last.loop.kind !== 'in') continue;
    let i = stmts.length - 2;
    while (i >= 0 && isPlain(stmts[i])) i--;
    const call = stmts[i], between = stmts.slice(i + 1, -1);
    if (!between.length || !call || call.t !== 'mset' || call.xs.length !== last.a.length) continue;
    if (!last.a.every((e, k) => e.t === 'v' && e.x === call.xs[k]) || between.some(s => mentions(call, s.x))) continue;
    stmts.splice(i, between.length + 1, ...between, call);
  }
}

/**
 * Needs recount(). Afterwards variables have to be split and counted again.
 * @param refresh recounts the variables
 * @returns whether something changed
 */
function findForLoops(f, refresh) {
  return new LoopFinder(f, refresh).run();
}

module.exports = { findForLoops, joinRanges, increment };

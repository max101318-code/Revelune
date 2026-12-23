'use strict';
/*
 * Makes one piece of code again of short pieces that were copied to the places which jump to them. Two optimisers do that:
 *
 *   - v15 gives every `continue` its own copy of the step of the loop, and every branch at the end of a `repeat ... until c` its own
 *     `until c`;
 *   - compilers test `while c do` in front of the loop and once more at its end.
 *
 * Without this the first kind comes out as loops inside of loops with flags, the second one as `if c then while true do ... end end`.
 *
 * Only pieces that end with a branch are merged: they do the same and go on in the same two ways, which nobody writes twice. Two places
 * that both end with `return false` are two places in the source.
 */
const { order, dominators, findLoops, inside } = require('./graph');
const { describeNode } = require('./copies');
const { visit, eachPlace, eachVarOf, eachDef, isConst, cloneExpr, successors, use } = require('./code');
const { jump } = require('./cfg');

const SMALL_ARM = 6; // copies of values that belong to a branch, for the block behind it
const SMALL_END = 2; // statements in front of a `return` that belong to a branch

const isCopy = s => s.t === 'set' && (s.e.t === 'v' || s.e.t === 'num');

/** k, v = next(t, control) */
const isNext = s => s.t === 'mset' && !s.open && s.e.t === 'call' && s.e.f.t === 'global' && s.e.f.v === 'next' && s.e.a.length === 2;

/** Is s the step of a loop, `x = x + 1` or the call of an iterator, whose branch looks at the new value? */
function isStep(s, term) {
  let x = null;
  if (s && (s.t === 'gennext' || isNext(s))) [x] = s.xs;
  else if (s && s.t === 'set' && s.e.t === 'bin' && (s.e.op === '+' || s.e.op === '-') && s.e.l.t === 'v' && s.e.l.x === s.x && s.e.r.t === 'num') ({ x } = s);
  let isTested = false;
  if (x) visit(term, e => { if (e.t === 'v' && e.x === x) isTested = true; });
  return isTested;
}

const marks = m => (Array.isArray(m) ? m.map(x => (x ? 1 : 0)).join('').replace(/0+$/, '') : m ? '1' : '');

class Tails {
  /** @param onlySteps merge the steps of `for` loops and nothing else */
  constructor(f, onlySteps) {
    this.f = f;
    this.onlySteps = onlySteps;
  }

  run() {
    const { f } = this;
    order(f);
    dominators(f);
    findLoops(f);
    if (this.onlySteps) this.liftValues();
    this.findOwners();
    const groups = new Map();
    for (const b of f.blocks) {
      if (b.term.t !== 'if' || b.term.a === b.term.b) continue;
      if (this.onlySteps && !isStep(b.stmts[b.stmts.length - 1], b.term)) continue;
      const key = `${this.target(b.term.a, b)} | ${this.target(b.term.b, b)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    }
    let changed = false;
    for (const blocks of groups.values()) {
      if (blocks.length < 2) continue;
      if (this.onlySteps) this.giveStart(blocks);
      for (const group of this.sameTests(blocks)) for (const part of this.split(group)) if (this.merge(part)) changed = true;
    }
    return changed;
  }

  /**
   * From v15.1 on the code behind the test of a loop also sets the keys for the body: numbers for the first round, values of the round before
   * or nothing for the others. That hides that the steps are the same one, so such values are set in front of the step, if only the body
   * reads them.
   */
  liftValues() {
    const steps = new Map(); // state of a generic loop -> blocks that end with its step
    for (const b of this.f.blocks) {
      const s = b.stmts[b.stmts.length - 1];
      if (b.term.t !== 'if' || b.term.a === b.term.b || !s || s.t !== 'gennext' || !isStep(s, b.term)) continue;
      const { x } = s.d;
      if (!steps.has(x)) steps.set(x, []);
      steps.get(x).push(b);
    }
    for (const blocks of steps.values()) {
      if (blocks.length < 2) continue;
      for (const [arm, other] of [['a', 'b'], ['b', 'a']]) {
        const copies = blocks.map(b => new Map(b.term[arm].stmts.filter(isCopy).map(s => [s.x, s])));
        for (const x of new Set(copies.flatMap(m => [...m.keys()]))) {
          const found = copies.map(m => m.get(x)), texts = new Set(found.map(s => (s ? describeNode(s.e, y => y.id) : '')));
          if (texts.size > 1 && blocks.every((b, i) => !found[i] || this.canLift(b, b.term[arm], b.term[other], found[i]))) {
            blocks.forEach((b, i) => { if (found[i]) lift(b, b.term[arm], found[i]); });
          }
        }
      }
    }
  }
  // Is it the same to set s.x in front of the step at the end of b, instead of in the arm behind it?
  canLift(b, arm, other, s) {
    const step = b.stmts[b.stmts.length - 1], { x } = s, y = s.e.t === 'v' ? s.e.x : null;
    if (arm.preds.length !== 1 || arm === this.f.entry || x.captures || x.watched || (y && (y.captures || y.watched))) return false;
    for (const t of [...arm.stmts.slice(0, arm.stmts.indexOf(s)), step, b.term]) if (mentions(t, x) || (y && defines(t, y))) return false;
    return !isReadFrom(other, x);
  }

  /**
   * `for k, v in next, t`: in front of the loop the evaluator knows that there is no key yet, so the first step is `k, v = next(t, nil)`.
   * With `control = nil` in front of it, it is the same as the step `k, v = next(t, control)` at the end of the body.
   */
  giveStart(blocks) {
    const steps = blocks.map(b => b.stmts[b.stmts.length - 1]).filter(isNext), later = steps.find(s => s.e.a[1].t === 'v');
    if (!later) return;
    const { x } = later.e.a[1];
    if (x.captures || x.watched || x.param) return;
    for (const b of blocks) {
      const s = b.stmts[b.stmts.length - 1];
      if (!isNext(s) || s.e.a[1].t !== 'nil' || mentions(s, x) || isReadFrom(b.term.a, x) || isReadFrom(b.term.b, x)) continue;
      const start = { t: 'set', x, e: s.e.a[1] };
      b.stmts.splice(b.stmts.length - 1, 0, start);
      x.defs.push(start);
      s.e.a[1] = use(x);
    }
  }

  // ---- equal pieces ----

  /** Values that a block makes for itself and for the arms of its branch alone: this.owned: variable -> block. */
  findOwners() {
    const made = new Map(), users = new Map();
    for (const b of this.f.blocks) {
      const look = e => eachVarOf(e, x => { if (!users.has(x)) users.set(x, new Set()); users.get(x).add(b); });
      for (const s of b.stmts) {
        eachDef(s, x => made.set(x, b));
        visit(s, look);
      }
      visit(b.term, look);
    }
    this.owned = new Map();
    for (const [x, b] of made) {
      if (x.defs.length !== 1 || x.param || x.captures) continue;
      if ([...(users.get(x) || [])].every(u => u === b || (this.isArm(u) && u.preds.length === 1 && u.preds[0] === b))) this.owned.set(x, b);
    }
  }

  isArm(b) { return b !== this.f.entry && (this.behind(b) !== b || (b.term.t === 'return' && b.preds.length === 1 && b.stmts.length <= SMALL_END)); }

  // The block behind copies on the way. A loop has one step: whatever is behind two copies of it with the same text is the same code.
  behind(b) {
    return b.term.t === 'goto' && b.stmts.length && (this.onlySteps || (b.stmts.length <= SMALL_ARM && b.stmts.every(isCopy))) ? b.term.to : b;
  }

  // Text of a statement of block b. A copy of the block has other variables for its own values: they are named by where they are made.
  text(b, s) {
    const name = x => {
      const home = this.owned.get(x);
      return home && (home === b || this.isArm(b)) ? `${home === b ? 'own' : 'given'} ${placeOf(home, x)}` : x.id;
    };
    return `${describeNode(s, name)} ${marks(s.fresh)}/${marks(s.named)}`;
  }

  // Where a branch leads: the block, or what was copied with the branch: values for the next block, the end of the function.
  target(arm, from) {
    if (!this.isArm(arm) || arm.preds.some(p => p !== from)) return String(this.behind(arm) === arm ? arm.id : `${arm.stmts.map(s => this.text(arm, s)).join(';')} -> ${arm.term.to.id}`);
    const texts = arm.stmts.map(s => this.text(arm, s));
    return [...texts, arm.term.t === 'goto' ? `-> ${arm.term.to.id}` : this.text(arm, arm.term)].join(';');
  }

  /** Blocks that go on in the same two ways -> groups that also ask the same question. */
  sameTests(blocks) {
    const groups = new Map();
    for (const b of blocks) {
      const text = this.text(b, b.term);
      if (!groups.has(text)) groups.set(text, []);
      groups.get(text).push(b);
    }
    if (groups.size === 1 || this.onlySteps) return [...groups.values()];
    // in front of a loop the counter is still a number: `i = 1 if 1 <= n` asks the same as `if i <= n`
    const bySize = [...groups.values()].sort((a, b) => b.length - a.length);
    for (const group of bySize) {
      for (const other of bySize) {
        if (other === group || !group.length) continue;
        for (const b of [...other]) {
          if (!asksSame(b, group[0].term.c)) continue;
          b.term.c = cloneExpr(group[0].term.c);
          other.splice(other.indexOf(b), 1);
          group.push(b);
        }
      }
    }
    return bySize.filter(group => group.length > 1);
  }

  // ---- merging ----

  /**
   * Merging a test in front of a loop with the one at its end makes the test the head of the loop. That is what it was only if every way
   * back to the start of the body passes the test; otherwise the copies inside and outside of the loop stay apart.
   */
  split(group) {
    if (group.length < 2) return [];
    for (const arm of ['a', 'b']) {
      const to = group[0].term[arm], head = to.loop && to.loop.header === to ? to : this.behind(to), { loop } = head;
      if (!loop || loop.header !== head) continue;
      const within = group.filter(b => inside(b, loop)), outside = group.filter(b => !inside(b, loop));
      if (!within.length || !outside.length) continue;
      const tests = new Set(group), arms = new Set(group.flatMap(b => [b.term.a, b.term.b]));
      const isTested = p => tests.has(p) || (arms.has(p) && this.behind(p) === head && p.preds.every(q => tests.has(q)));
      if (!head.preds.every(isTested)) return [within, outside].flatMap(part => this.split(part));
    }
    return [group];
  }

  merge(group) {
    if (group.length < 2) return false;
    const [first] = group;
    let length = 0;
    for (; ; length++) {
      const at = b => b.stmts[b.stmts.length - 1 - length], s = at(first);
      if (!s) break;
      const text = this.text(first, s);
      if (!group.every(b => at(b) && this.text(b, at(b)) === text)) break;
    }
    while (length > 0 && !group.every(b => this.isClosed(b, length))) length--;
    if (!group.every(b => this.isClosed(b, length)) || (this.onlySteps && !length)) return false;
    const one = this.f.newBlock(first.pc);
    one.stmts = first.stmts.slice(first.stmts.length - length);
    one.term = first.term;
    for (const b of group) {
      b.stmts = b.stmts.slice(0, b.stmts.length - length);
      b.term = jump(one);
    }
    return true;
  }

  // Are the values that only this block and its arms need made in the same part of it as they are used?
  isClosed(b, length) {
    const start = b.stmts.length - length, made = new Set();
    let closed = true;
    b.stmts.slice(0, start).forEach(s => eachDef(s, x => { if (this.owned.get(x) === b) made.add(x); }));
    const look = s => visit(s, e => eachVarOf(e, x => { if (made.has(x)) closed = false; }));
    for (const s of b.stmts.slice(start)) look(s);
    look(b.term);
    for (const arm of [b.term.a, b.term.b]) if (arm.preds.length === 1) for (const s of [...arm.stmts, arm.term]) look(s);
    return closed;
  }
}

const defines = (s, x) => { let found = false; eachDef(s, y => { if (y === x) found = true; }); return found; };
const reads = (s, x) => { let found = false; visit(s, e => eachVarOf(e, y => { if (y === x) found = true; })); return found; };
const mentions = (s, x) => defines(s, x) || reads(s, x);

/** Is the value that x has at the start of block b still read? */
function isReadFrom(b, x) {
  const seen = new Set([b]);
  for (const block of seen) {
    let isSet = false;
    for (const s of block.stmts) {
      if (reads(s, x)) return true;
      isSet = isSet || defines(s, x);
      if (isSet) break;
    }
    if (isSet) continue;
    if (reads(block.term, x)) return true;
    for (const next of successors(block.term)) seen.add(next);
  }
  return false;
}

function lift(b, arm, s) {
  arm.stmts = arm.stmts.filter(t => t !== s);
  b.stmts.splice(b.stmts.length - 1, 0, s);
}

// how many values are made from here to the end of the block: the same number in every copy of the end
function placeOf(b, x) {
  for (let i = b.stmts.length - 1, n = 0; i >= 0; i--) {
    let at = 0;
    eachDef(b.stmts[i], y => { n++; if (y === x) at = n; });
    if (at) return at;
  }
  return 0;
}

/** Is condition c the one at the end of block b, with the numbers b has just assigned? */
function asksSame(b, c) {
  const known = new Map();
  for (const s of b.stmts) eachDef(s, x => { if (s.t === 'set' && isConst(s.e) && !x.shared && !x.watched) known.set(x, s.e); else known.delete(x); });
  if (!known.size) return false;
  const fill = e => {
    if (e.t === 'v' && known.has(e.x)) return { ...known.get(e.x) };
    eachPlace(e, (h, k) => { h[k] = fill(h[k]); });
    return e;
  };
  const text = e => describeNode({ t: 'if', c: fill(cloneExpr(e)) }, x => x.id);
  return text(c) === text(b.term.c);
}

/** Steps of `for` loops, for the loop finder. Needs recount(). Returns whether blocks were merged. */
const mergeSteps = f => new Tails(f, true).run();
/** Everything else, as soon as conditions are expressions. Needs recount(). */
const mergeTails = f => new Tails(f, false).run();

module.exports = { mergeSteps, mergeTails };

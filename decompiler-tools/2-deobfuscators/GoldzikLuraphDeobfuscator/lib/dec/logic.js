'use strict';
/*
 * Branches that belong to an expression: `and`, `or`, `c and a or b`, comparisons stored in variables, conditions with several parts.
 * Works on the graph, from the inside out: every step removes a branch, and the statements around it are combined again.
 */
const { order, dominators, findLoops, inside } = require('./graph');
const { successors, use, visit, eachDef, eachVarOf, sameExpr, effect, READS, isConst } = require('./code');
const { negate, oppose, isLogic } = require('./conditions');
const { isBoolean, isTruthy } = require('./fold');

const SMALL_BLOCK = 60; // statements of a block that is merged at once, longer ones wait for the next round
const SMALL_CHOICE = 14; // expression nodes in `if c then a else b` as an expression
const WALK_LIMIT = 400; // blocks looked at to find out where two paths meet
const MAX_TESTS = 20; // tests of the same variable in a row

// `a and (b and c)` is written as `a and b and c`
const chain = (op, l, r) => (r.t === 'bin' && r.op === op ? { t: 'bin', op, l: chain(op, l, r.l), r: r.r } : { t: 'bin', op, l, r });
const both = (l, r) => chain('and', l, r);
const either = (l, r) => chain('or', l, r);
const not = e => ({ t: 'un', op: 'not', e });

class LogicReducer {
  constructor(f, rebuilder, dialect) {
    this.f = f;
    this.rebuilder = rebuilder;
    this.dialect = dialect;
    this.changed = false;
  }

  run() {
    order(this.f);
    dominators(this.f);
    findLoops(this.f);
    const blocks = [...this.f.blocks].reverse();
    for (const b of blocks) if (!b.gone) while (this.step(b)) this.changed = true;
    return this.changed;
  }

  step(b) {
    const { term } = b;
    if (term.t === 'goto') return this.absorb(b);
    if (term.t !== 'if') return false;
    return this.skipDecided(b) || this.mergeTests(b) || this.mergeValue(b) || this.mergeKept(b) || this.mergeChoice(b);
  }

  // ---- graph ----
  setTerm(b, term) {
    const before = successors(b.term);
    for (const s of before) s.preds = s.preds.filter(p => p !== b);
    b.term = term;
    for (const s of new Set(successors(term))) s.preds.push(b);
    for (const s of before) if (!s.preds.length && !s.gone && s !== this.f.entry) this.remove(s);
  }
  remove(b) {
    b.gone = true;
    for (const s of successors(b.term)) s.preds = s.preds.filter(p => p !== b);
  }
  // The block control ends in behind t when x is known to be true or false: tests of x are decided then, but for the one of block `without`.
  lead(t, x, isTrue, without = null) {
    for (let i = 0; i < MAX_TESTS && t !== without && !t.stmts.length && t.term.t === 'if' && t.term.c.t === 'v' && t.term.c.x === x; i++) t = isTrue ? t.term.a : t.term.b;
    return t;
  }
  isOnlyBehind(b, from) { return b.preds.length === 1 && b.preds[0] === from && b !== this.f.entry && b.term.t !== 'for'; }

  // the block a decided branch goes to becomes part of this one
  absorb(b) {
    const next = b.term.to;
    if (next === b || !this.isOnlyBehind(next, b) || next.stmts.length > SMALL_BLOCK) return false;
    this.remove(next);
    next.gone = true;
    const term = next.term;
    this.setTerm(b, term);
    this.rebuilder.append(b, next.stmts, term);
    return true;
  }

  setCondition(b, c, a, e, near = null) {
    const isChoice = a !== e;
    this.setTerm(b, isChoice ? { t: 'if', c, a, b: e, near } : { t: 'goto', to: a });
    // where both ways lead to the same place nobody needs the result, but the calls in the condition are made all the same
    this.rebuilder.append(b, isChoice ? [] : [{ t: 'eval', e: c }], b.term);
  }

  // ---- if x then if x then ... -> if x then ... ----
  skipDecided(b) {
    const { c, a, b: e, near } = b.term;
    if (c.t !== 'v') return false;
    const past = (t, isTrue) => (this.isOnlyBehind(t, b) ? this.lead(t, c.x, isTrue) : t), yes = past(a, true), no = past(e, false);
    if (yes === a && no === e) return false;
    this.setTerm(b, { t: 'if', c, a: yes, b: no, near });
    return true;
  }

  // ---- if a then if b then ... -> if a and b then ... ----
  mergeTests(b) {
    const { c, a, b: e } = b.term;
    for (const [inner, other, isTrue] of [[a, e, true], [e, a, false]]) {
      if (!this.isOnlyBehind(inner, b) || inner.stmts.length || inner.term.t !== 'if') continue;
      const { c: d, a: yes, b: no, near } = inner.term;
      if ((yes !== other && no !== other) || this.areGuards(b, inner, other)) continue;
      this.remove(inner);
      if (near) {
        // the source says what comes behind `then`: the block both tests lead to (a or b) or the one only the second test leads to (a and b)
        const against = b.term.near ? oppose : negate, second = near === 'a' ? d : oppose(d), then = inner.term[near];
        if (then === other) this.setCondition(b, either(isTrue ? against(c) : c, second), other, yes === other ? no : yes, 'a');
        else this.setCondition(b, both(isTrue ? c : against(c), second), then, other, 'a');
      } else if (isTrue) {
        if (no === other) this.setCondition(b, both(c, d), yes, other);
        else this.setCondition(b, both(c, negate(d)), no, other);
      } else if (yes === other) this.setCondition(b, either(c, d), other, no);
      else this.setCondition(b, both(negate(c), d), yes, other);
      return true;
    }
    return false;
  }

  /**
   * `if a then break end; if b then break end` and `while a do if b then break end ... end` were not written as one condition: there the
   * jump stands behind `then`, while `or` jumps to it from the first test.
   */
  areGuards(b, inner, other) {
    const { term } = inner;
    if (!term.near || term[term.near] !== other || !b.term.near) return false;
    return b.term[b.term.near] === other || (this.isWhile(b) && !inside(other, b.loop));
  }
  isWhile(b) { return b.loop !== null && b.loop.header === b && !b.stmts.length; }

  // ---- x = a; if x then x = b end -> x = a and b ----
  mergeValue(b) {
    const { c } = b.term, last = b.stmts[b.stmts.length - 1];
    // `x = u; if u` tests x
    const isCopy = last && last.t === 'set' && (c.t === 'v' || c.t === 'up') && sameExpr(last.e, c);
    return (isCopy && this.mergeValueOf(last.x, b, last)) || (c.t === 'v' && this.mergeValueOf(c.x, b, last)) || this.mergeTestedValue(b);
  }

  mergeValueOf(x, b, last) {
    const { c, a, b: e } = b.term, isSetHere = last && last.t === 'set' && last.x === x;
    for (const [inner, other, op] of [[a, e, both], [e, a, either]]) {
      const value = this.onlyValue(inner, b, x);
      if (!value) continue;
      // The way around `inner` has to lead to the same place as the way through it does when x stays as it was. The test at the end of b is
      // gone then: in `while x do x = x.next end` it is the one that ends the loop.
      const isTrue = op === either, test = inner.term.t === 'if' && inner.term.c.t === 'v' && inner.term.c.x === x ? inner.term : null;
      const behind = inner.term.t === 'goto' ? inner.term.to : test && (isTrue ? test.a : test.b);
      if (!behind || (behind !== other && this.lead(behind, x, isTrue, b) !== this.lead(other, x, isTrue, b))) continue;
      // a new variable for closures may only start here if it starts on both ways
      if (x.shared || x.watched || (value.fresh && x.captures && !(isSetHere && last.fresh))) continue;
      // the old value of x is an operand now
      this.remove(inner);
      this.setTerm(b, inner.term);
      if (c.t === 'v') c.x.uses--;
      if (isSetHere && !reads(value, x)) {
        b.stmts.pop();
        x.defs = x.defs.filter(s => s !== value);
        last.e = op(last.e, value.e);
        keepMarks(last, value);
        this.rebuilder.append(b, [last], b.term);
      } else { // `x = x and x:next()` needs the value x has before
        value.e = op(use(x), value.e);
        x.uses++;
        this.rebuilder.append(b, [value], b.term);
      }
      return true;
    }
    return false;
  }

  /*
   * ---- if not c then x = c end -> x = c and x ----
   * The result of `c and x` belongs into the register of x when nothing needs the old x any more. The register already holds the
   * right value if c is true.
   */
  mergeKept(b) {
    const { c, a, b: e } = b.term;
    for (const [inner, other, op] of [[e, a, both], [a, e, either]]) {
      const value = this.onlyValue(inner, b, null);
      if (!value || inner.term.t !== 'goto' || inner.term.to !== other || !sameExpr(value.e, c) || effect(c, this.f.ups) > READS) continue;
      const { x } = value;
      if (x.shared || x.watched || (value.fresh && x.captures) || reads({ t: 'eval', e: c }, x)) continue;
      this.remove(inner);
      this.setTerm(b, { t: 'goto', to: other });
      this.forget(c);
      value.e = op(value.e, use(x));
      x.uses++;
      this.rebuilder.append(b, [value], b.term);
      return true;
    }
    return false;
  }

  // The statement `x = value` if it is all that block `inner` does.
  onlyValue(inner, from, x) {
    if (!this.isOnlyBehind(inner, from) || inner.stmts.length !== 1) return null;
    const [s] = inner.stmts;
    return s.t === 'set' && (!x || s.x === x) ? s : null;
  }

  /**
   * if c then x = a; if x then T else F end else F end -> x = c and a; if x then T else F end
   * Only where two nested ifs could not say the same: when T goes on behind F.
   */
  mergeTestedValue(b) {
    const { c, a, b: e } = b.term;
    for (const [inner, other, op] of [[a, e, both], [e, a, either]]) {
      const value = this.onlyValue(inner, b, null);
      if (!value || inner.term.t !== 'if') continue;
      const { x } = value, t = inner.term;
      if (t.c.t !== 'v' || t.c.x !== x || x.captures || (op === both ? t.b : t.a) !== other) continue;
      if (this.isRead(x, other) || !this.skips(op === both ? t.a : t.b, other, b)) continue;
      this.remove(inner);
      this.setTerm(b, t);
      value.e = op(c, value.e);
      this.rebuilder.append(b, [value], b.term);
      return true;
    }
    return false;
  }

  /** Does code from t on meet the code of `other` somewhere behind its start? `break` and `continue` of the loop around b do not count. */
  skips(t, other, b) {
    const ahead = (from, stop) => {
      const seen = new Set([from]), todo = [from];
      for (let n; (n = todo.pop()) && seen.size < WALK_LIMIT;) {
        for (const s of successors(n.term)) {
          if (s === stop || seen.has(s) || s.n <= n.n || (b.loop && !inside(s, b.loop))) continue;
          seen.add(s);
          todo.push(s);
        }
      }
      return seen;
    };
    if (t === other || (b.loop && b.loop.header === other)) return false;
    const behind = ahead(other, null);
    for (const s of ahead(t, other)) if (behind.has(s)) return true;
    return false;
  }

  /** May the value x has at the start of block b be read? Gives up after a while and says yes. */
  isRead(x, b) {
    const seen = new Set([b]), todo = [b];
    let budget = 400;
    while (todo.length) {
      const n = todo.pop();
      let state = null;
      const look = s => {
        budget--;
        visit(s, e => eachVarOf(e, y => { if (y === x && !state) state = 'read'; }));
        if (!state) eachDef(s, y => { if (y === x) state = 'set'; });
      };
      for (const s of n.stmts) { look(s); if (state || budget < 0) break; }
      if (!state && budget >= 0) look(n.term);
      if (state === 'read' || budget < 0) return true;
      if (state === 'set') continue;
      for (const s of successors(n.term)) if (!seen.has(s)) { seen.add(s); todo.push(s); }
    }
    return false;
  }

  // ---- if c then x = a else x = b end ----
  mergeChoice(b) {
    const { a, b: e } = b.term;
    const yes = this.onlyValue(a, b, null), no = yes && this.onlyValue(e, b, yes.x);
    if (!no || a.term.t !== 'goto' || e.term.t !== 'goto' || a.term.to !== e.term.to) return false;
    const { x } = yes, join = a.term.to;
    if (x.shared || x.watched || (x.captures && !(yes.fresh && no.fresh))) return false;
    if (changes(yes) && changes(no)) return false; // if c then x += a else x += b end
    const value = this.choice(b.term, yes.e, no.e, x, b, join);
    if (!value) return false;
    this.remove(a);
    this.remove(e);
    this.setTerm(b, { t: 'goto', to: join });
    x.defs = x.defs.filter(s => s !== no);
    yes.e = value;
    keepMarks(yes, no);
    this.rebuilder.append(b, [yes], b.term);
    return true;
  }

  choice({ c, near }, a, b, x, block, join) {
    const isPure = e => effect(e, this.f.ups) <= READS, against = near ? oppose : negate;
    // `not x` is a boolean and its opposite is not: as a value that is `not not x`
    const opposite = () => { const e = against(c); return isBoolean(e) ? e : not(c); };
    if (isPure(c)) {
      if (sameExpr(a, c)) { this.forget(a); return either(c, b); }
      if (sameExpr(b, c)) { this.forget(b); return both(c, a); }
    }
    if (a.t === 'true' && b.t === 'false') return isBoolean(c) ? c : not(negate(c));
    if (a.t === 'false' && b.t === 'true') return opposite();
    if (isBoolean(c)) {
      if (a.t === 'true') return either(c, b);
      if (b.t === 'false') return both(c, a);
      if (a.t === 'false') return both(opposite(), b);
      if (b.t === 'true') return either(opposite(), a);
    }
    if (isTruthy(a)) return either(both(c, a), b);
    if (isTruthy(b)) return either(both(against(c), b), a);
    // the middle of a larger expression: values computed in front of the branch wait to be used behind it
    if (this.dialect.ifexp && x.uses === 1 && size(c) + size(a) + size(b) <= SMALL_CHOICE && this.hasWaitingValue(block, join)) {
      return { t: 'ifexp', c, a, b };
    }
    return null;
  }

  // an expression that is dropped no longer reads its variables
  forget(e) {
    const go = x => { eachVarOf(x, y => { y.uses--; }); };
    visit({ t: 'eval', e }, go);
  }

  hasWaitingValue(b, join) {
    const last = b.stmts[b.stmts.length - 1];
    if (!last || last.t !== 'set' || last.x.uses !== 1 || last.x.captures || last.x.defs.length !== 1) return false;
    const { x } = last;
    let found = false;
    for (const s of [...join.stmts.slice(0, 4), join.term]) visit(s, e => eachVarOf(e, y => { if (y === x) found = true; }));
    return found;
  }
}

// x = x + e
const changes = s => s.e.t === 'bin' && s.e.l.t === 'v' && s.e.l.x === s.x && !isLogic(s.e);

// two assignments become one: what registers.js found out about either of them holds for the result
function keepMarks(s, other) {
  if (other.named) s.named = true;
  if (other.owner && !s.owner) s.owner = other.owner;
}

function reads(s, x) {
  let found = false;
  visit(s, e => eachVarOf(e, y => { if (y === x) found = true; }));
  return found;
}

function size(e) {
  let n = 0;
  visit({ t: 'eval', e }, () => { n++; });
  return n;
}

/** Needs rebuild(). Returns whether something changed. */
function reduceLogic(f, rebuilder, dialect) {
  return new LogicReducer(f, rebuilder, dialect).run();
}

module.exports = { reduceLogic, isLogic, isConst };

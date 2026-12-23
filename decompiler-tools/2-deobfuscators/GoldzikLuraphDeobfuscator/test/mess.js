'use strict';
/*
 * Behaviour-preserving obfuscation of Program IR, modelled on what the evaluator leaves behind for real samples:
 * blocks split at random, dead stores and junk moves, duplicated blocks, inverted and opaque conditions, arms of conditionals that
 * contain whole blocks, control flow flattened through a state register, blocks in random order with random ids, branches that do not
 * tell which arm the source had first, a second copy of everything.
 *
 *   mess(program, { seed, passes, threads }) -> new Program
 * passes: names of methods, default is a random selection of PASSES and, unless threads is false, of THREADS in front of them.
 */
const { E, S, T, walkExpr, eachExpr, walkBlock, targets, blocksOf, functionsOf } = require('../lib/ir/ir');
const { random } = require('./minicompiler');

const clone = x => structuredClone(x);
const INVERSE = { '==': '~=', '~=': '==' }; // the others are not inverses for NaN
const COMPLEMENT = { '<': '<=', '<=': '<' }; // a < b and b <= a

class FunctionMess {
  constructor(f, rng) {
    this.f = f;
    this.rng = rng;
    this.nextId = Math.max(0, ...blocksOf(f).map(b => +b.id)) + 1;
    this.registers = 0;
    this.captured = new Set();
    const expr = e => walkExpr(e, x => {
      if (x.t === 'reg') this.registers = Math.max(this.registers, x.i + 1);
      if (x.t === 'closure') for (const u of x.ups) if (u.kind === 'reg') this.captured.add(u.r);
    });
    const stmt = s => { if (s.t === 'set' && s.d.t === 'reg') this.registers = Math.max(this.registers, s.d.i + 1); };
    for (const b of blocksOf(f)) walkBlock(b, { expr, stmt });
  }

  add(stmts, term, pc = null) {
    const b = { id: this.nextId++, stmts, term, pc };
    this.f.blocks[b.id] = b;
    return b;
  }
  fresh() { return this.registers++; }

  // f(goto) for every jump of a terminator
  jumps(term, f) {
    if (term.t === 'goto') f(term);
    else if (term.t === 'if') { this.jumps(term.a.term, f); this.jumps(term.b.term, f); }
  }
  predecessors() {
    const preds = new Map(blocksOf(this.f).map(b => [b.id, []]));
    for (const b of blocksOf(this.f)) this.jumps(b.term, g => preds.get(g.to).push(g));
    preds.get(this.f.entry).push(null);
    return preds;
  }
  dropUnreachable() {
    const seen = new Set(), todo = [this.f.entry];
    while (todo.length) {
      const id = todo.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      todo.push(...targets(this.f.blocks[id].term));
    }
    for (const b of blocksOf(this.f)) if (!seen.has(b.id)) delete this.f.blocks[b.id];
  }

  split() {
    for (const b of blocksOf(this.f)) {
      let cur = b;
      while (cur.stmts.length > 1 && this.rng.chance(0.4)) {
        const at = 1 + this.rng.int(cur.stmts.length - 1);
        const rest = this.add(cur.stmts.splice(at), cur.term, cur.pc === null ? null : cur.pc + at / 1000);
        cur.term = T.goto(rest.id);
        cur = rest;
      }
    }
  }

  // a jump to a test that is already decided goes where the test leads, here and there: `x = x and f(x)` in front of `if x`
  thread() {
    const shortcut = (arm, c, isTrue) => {
      if (arm.stmts.length || arm.term.t !== 'goto' || !this.rng.chance(0.5)) return;
      const { stmts, term } = this.f.blocks[arm.term.to];
      if (stmts.length || term.t !== 'if' || term.c.t !== 'reg' || term.c.i !== c.i) return;
      const to = isTrue ? term.a : term.b;
      if (!to.stmts.length && to.term.t === 'goto') arm.term = T.goto(to.term.to);
    };
    for (const { term } of blocksOf(this.f)) {
      if (term.t !== 'if' || term.c.t !== 'reg') continue;
      shortcut(term.a, term.c, true);
      shortcut(term.b, term.c, false);
    }
  }

  // A jump to a test goes where the test leads when an earlier one has asked for the same register, with other work in between: some ways
  // go around the test, the others through it. No part of PASSES.
  detour() {
    const blocks = blocksOf(this.f), before = new Map(blocks.map(b => [b.id, []]));
    const end = (id, n = 0) => { const { stmts, term } = this.f.blocks[id]; return stmts.length || term.t !== 'goto' || n > 9 ? id : end(term.to, n + 1); };
    for (const b of blocks) this.jumps(b.term, g => { g.to = end(g.to); before.get(g.to).push([b, g]); });
    const isSet = (b, i) => b.stmts.some(s => s.t === 'set' && s.d.t === 'reg' && s.d.i === i) || this.captured.has(i);
    const answer = (b, i) => {
      for (let n = 0; n < 9 && !isSet(b, i) && before.get(b.id).length === 1; n++) {
        const [[p]] = before.get(b.id), { term } = p;
        if (term.t === 'if' && term.c.t === 'reg' && term.c.i === i) return term.a.term.to === b.id;
        b = p;
      }
      return null;
    };
    for (const t of blocks) {
      const { c, a, b } = t.term;
      if (t.stmts.length || t.term.t !== 'if' || c.t !== 'reg' || before.get(t.id).length < 2) continue;
      for (const [from, g] of before.get(t.id)) {
        const isTrue = from.term === g ? answer(from, c.i) : null;
        if (isTrue !== null) g.to = (isTrue ? a : b).term.to;
      }
    }
  }

  // tests what a register was set to instead of the register
  source() {
    for (const { stmts, term } of blocksOf(this.f)) {
      const last = stmts[stmts.length - 1];
      if (term.t !== 'if' || term.c.t !== 'reg' || !last || last.t !== 'set' || last.d.t !== 'reg' || last.d.i !== term.c.i) continue;
      if ((last.e.t === 'up' || (last.e.t === 'reg' && last.e.i !== last.d.i)) && this.rng.chance(0.5)) term.c = clone(last.e);
    }
  }

  // moves blocks with one predecessor into the arm that jumps to them
  nest() {
    const preds = this.predecessors();
    const visit = (arm, depth) => {
      const t = arm.term;
      if (t.t === 'if') { visit(t.a, depth + 1); visit(t.b, depth + 1); return; }
      if (t.t !== 'goto' || !depth || preds.get(t.to).length !== 1 || !this.rng.chance(0.3)) return;
      const b = this.f.blocks[t.to];
      if (!b) return;
      delete this.f.blocks[t.to];
      arm.stmts.push(...b.stmts);
      arm.term = b.term;
      visit(arm, depth);
    };
    for (const b of blocksOf(this.f)) if (this.f.blocks[b.id]) visit(b, 0);
  }

  invert() {
    const visit = t => {
      if (t.t !== 'if') return;
      visit(t.a.term);
      visit(t.b.term);
      if (!this.rng.chance(0.4)) return;
      const c = t.c;
      t.c = c.t === 'un' && c.op === 'not' ? c.e : c.t === 'bin' && INVERSE[c.op] ? { ...c, op: INVERSE[c.op] } : E.un('not', c);
      [t.a, t.b] = [t.b, t.a];
      if (t.near) t.near = t.near === 'a' ? 'b' : 'a';
    };
    for (const b of blocksOf(this.f)) visit(b.term);
  }

  // Tests the opposite of orderings, like many VMs do. Wrong for NaN, so this is no part of PASSES.
  complement() {
    const visit = t => {
      if (t.t !== 'if') return;
      visit(t.a.term);
      visit(t.b.term);
      if (t.c.t === 'bin' && COMPLEMENT[t.c.op]) t.c = E.un('not', E.bin(COMPLEMENT[t.c.op], t.c.r, t.c.l));
    };
    for (const b of blocksOf(this.f)) visit(b.term);
  }

  // drops the information which arm follows a branch, everywhere or here and there
  blind() {
    const all = this.rng.chance(0.5);
    const visit = t => {
      if (t.t !== 'if') return;
      visit(t.a.term);
      visit(t.b.term);
      if (all || this.rng.chance(0.3)) delete t.near;
    };
    for (const b of blocksOf(this.f)) visit(b.term);
  }

  // registers whose value may still be read, at the start of every block (captured ones count as always read)
  liveness() {
    const live = new Map(blocksOf(this.f).map(b => [b.id, new Set()]));
    const read = (e, set) => walkExpr(e, x => { if (x.t === 'reg') set.add(x.i); });
    this.before = (s, set) => {
      if (s.t === 'set' && s.d.t === 'reg') set.delete(s.d.i);
      eachExpr(s, e => read(e, set));
    };
    const body = b => {
      const t = b.term;
      let set = new Set();
      if (t.t === 'goto') set = new Set(live.get(t.to));
      else if (t.t === 'if') { set = new Set([...body(t.a), ...body(t.b)]); read(t.c, set); } else if (t.t === 'return') t.e.forEach(e => read(e, set));
      for (let i = b.stmts.length - 1; i >= 0; i--) this.before(b.stmts[i], set);
      return set;
    };
    this.liveAfter = b => {
      const copy = { ...b, stmts: [] };
      return body(copy);
    };
    for (let changed = true; changed;) {
      changed = false;
      for (const b of blocksOf(this.f).reverse()) {
        const set = body(b);
        if (set.size > live.get(b.id).size) { live.set(b.id, set); changed = true; }
      }
    }
    return live;
  }

  // writes to registers nobody reads any more, copies into registers nobody reads, temporaries that take a detour
  junk() {
    const { rng } = this;
    this.liveness();
    const spare = [this.fresh(), this.fresh(), this.fresh()];
    const value = () => rng.pick([() => E.num(rng.int(1000)), () => E.nil(), () => E.str('junk'), () => E.bool(true), () => E.reg(rng.int(this.registers))])();
    for (const b of blocksOf(this.f)) {
      const set = this.liveAfter(b), out = [];
      for (let i = b.stmts.length; i >= 0; i--) {
        if (rng.chance(0.25)) {
          const dead = [...Array(this.registers).keys()].filter(r => !set.has(r) && !this.captured.has(r));
          const target = rng.chance(0.5) && dead.length ? rng.pick(dead) : rng.pick(spare);
          if (!set.has(target)) out.push(S.set(E.reg(target), value()));
        }
        if (i > 0) {
          out.push(b.stmts[i - 1]);
          this.before(b.stmts[i - 1], set);
        }
      }
      b.stmts = out.reverse();
    }
  }

  duplicate() {
    const preds = this.predecessors();
    const total = blocksOf(this.f).length;
    let budget = 3 + total * 0.2;
    for (const [id, list] of preds) {
      const real = list.filter(Boolean);
      if (real.length < 2 || !this.rng.chance(0.3) || budget-- < 0) continue;
      const b = this.f.blocks[id];
      real.slice(1).forEach(g => { if (this.rng.chance(0.6)) g.to = this.add(clone(b.stmts), clone(b.term), b.pc).id; });
    }
  }

  // Every jump to a short block that ends with a branch gets a copy of it, from another place in the code: v15 does that with the steps of
  // loops and with `until c`, compilers with `while c do`. No part of PASSES.
  copyTests() {
    for (const [id, list] of this.predecessors()) {
      const b = this.f.blocks[id];
      if (b.term.t !== 'if' || b.stmts.length > 3) continue;
      list.filter(Boolean).slice(1).forEach((g, i) => { g.to = this.add(clone(b.stmts), clone(b.term), b.pc === null ? null : b.pc + (i + 1) / 1000).id; });
    }
  }

  // Every block twice, and some jumps lead into the second copy, where the program stays: the evaluator does that when it knows more on
  // one way than on the other. A loop may go on in its own copy. No part of PASSES.
  twice() {
    const blocks = blocksOf(this.f), twin = new Map(blocks.map(b => [b.id, this.add(clone(b.stmts), clone(b.term), b.pc)]));
    for (const b of blocks) {
      this.jumps(twin.get(b.id).term, g => { g.to = twin.get(g.to).id; });
      this.jumps(b.term, g => { if (this.rng.chance(0.2)) g.to = twin.get(g.to).id; });
    }
  }

  opaque() {
    const { rng } = this;
    for (const b of blocksOf(this.f)) {
      if (!rng.chance(0.08) || b.term.t !== 'goto') continue;
      const n = rng.int(100), wrong = this.add([S.set(E.reg(this.fresh()), E.num(1))], T.goto(b.term.to));
      const good = T.arm([], b.term), bad = T.arm([], T.goto(wrong.id));
      b.term = rng.pick([
        () => T.if(E.bin('==', E.num(n), E.num(n)), good, bad),
        () => T.if(E.bin('<', E.num(n), E.num(n - 1)), bad, good),
        () => T.if(E.bool(true), good, bad),
        () => T.if(E.nil(), bad, good),
      ])();
    }
  }

  // every jump becomes `state = n; goto dispatcher`
  flatten() {
    const { rng } = this, blocks = blocksOf(this.f);
    if (blocks.length < 3) return;
    const state = this.fresh(), numbers = new Map(), used = new Set();
    const number = id => {
      if (!numbers.has(id)) {
        let n;
        do n = rng.int(blocks.length * 8 + 20); while (used.has(n));
        used.add(n);
        numbers.set(id, n);
      }
      return numbers.get(id);
    };
    const jumps = [];
    for (const b of blocks) this.jumps(b.term, g => jumps.push([b, g]));
    const dispatcher = this.add([], null);
    const direct = 0.15 * rng.next();
    for (const [b, g] of jumps) {
      if (rng.chance(direct)) continue;
      const set = S.set(E.reg(state), E.num(number(g.to)));
      g.to = dispatcher.id;
      if (b.term === g) {
        // the state may be set well before the jump
        b.stmts.splice(rng.chance(0.2) ? rng.int(b.stmts.length + 1) : b.stmts.length, 0, set);
      } else {
        const find = arm => {
          if (arm.term === g) arm.stmts.push(set);
          else if (arm.term.t === 'if') { find(arm.term.a); find(arm.term.b); }
        };
        find(b.term.a);
        find(b.term.b);
      }
    }
    if (!numbers.size) { delete this.f.blocks[dispatcher.id]; return; }
    const cases = [...numbers].sort((a, b) => a[1] - b[1]);
    const chain = rng.chance(0.3);
    const build = (lo, hi) => {
      if (hi - lo === 1) return T.goto(cases[lo][0]);
      const wrap = t => (t.t === 'goto' ? T.arm([], t) : rng.chance(0.5) ? T.arm([], t) : T.arm([], T.goto(this.add([], t).id)));
      if (chain) return T.if(E.bin('==', E.reg(state), E.num(cases[lo][1])), wrap(T.goto(cases[lo][0])), wrap(build(lo + 1, hi)));
      const mid = (lo + hi) >> 1;
      const below = wrap(build(lo, mid)), above = wrap(build(mid, hi));
      return rng.chance(0.5)
        ? T.if(E.bin('<', E.reg(state), E.num(cases[mid][1])), below, above)
        : T.if(E.bin('<', E.num(cases[mid - 1][1]), E.reg(state)), above, below);
    };
    dispatcher.term = build(0, cases.length);
  }

  shuffle() {
    const blocks = blocksOf(this.f), ids = blocks.map(b => b.id), order = [...ids];
    for (let i = order.length - 1; i > 0; i--) { const j = this.rng.int(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const map = new Map(ids.map((id, i) => [id, order[i] * 3 + 1]));
    for (const b of blocks) { this.jumps(b.term, g => { g.to = map.get(g.to); }); b.id = map.get(b.id); }
    this.f.entry = map.get(this.f.entry);
    this.f.blocks = {};
    for (const b of blocks.sort((x, y) => x.id - y.id)) this.f.blocks[b.id] = b;
    this.nextId = Math.max(...Object.keys(this.f.blocks).map(Number)) + 1;
  }
}

const PASSES = ['split', 'junk', 'duplicate', 'opaque', 'flatten', 'junk', 'invert', 'nest', 'shuffle', 'blind'];
const THREADS = ['source', 'thread', 'duplicate', 'thread'];

function mess(program, opt = {}) {
  const seed = opt.seed === undefined ? 1 : opt.seed, rng = random(seed * 7919 + 17), p = clone(program);
  const other = random(seed * 104729 + 5); // seeds of PASSES mean the same with and without THREADS
  for (const f of functionsOf(p)) {
    const m = new FunctionMess(f, rng);
    m.dropUnreachable();
    if (!opt.passes && opt.threads !== false) {
      m.rng = other;
      for (const pass of THREADS) if (other.chance(0.75)) m[pass]();
      m.rng = rng;
    }
    for (const pass of opt.passes || PASSES) if (opt.passes || rng.chance(pass === 'blind' ? 0.3 : 0.75)) m[pass]();
    m.dropUnreachable();
  }
  return p;
}

module.exports = { mess, PASSES };

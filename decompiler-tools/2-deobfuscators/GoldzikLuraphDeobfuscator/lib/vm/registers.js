'use strict';
/*
 * Which values had a name in the source? The registers tell.
 *
 * A Lua compiler hands out registers like a stack: a local variable keeps its register until its block ends, a temporary value gives it
 * back to the instruction that uses it. So the first register that is written behind the only use of a value shows what the value was:
 *
 *   r5 = char.Head                                 r5 = char.Head
 *   part.Position = r5                             r5 = r5.Position          r5 was free again: char.Head.Position
 *   r6 = $print ...     r5 is still taken: local
 *
 * A copy into a higher register is such a write as well, and the usual one: `r7 = r5` in front of a call with r5 as an argument. A copy
 * into a lower register is an assignment to a variable that existed before.
 *
 * This only works on the complete trace, with all writes the clean-up in simplify.js is going to remove. The findings are optional
 * fields of `set` statements:
 *   named    the value is used once, and the source had a local variable for it
 *   unused   the source had a local variable for it that nobody reads
 *   owner    number of the variable: assignments with the same number belong to one variable of the source
 * What cannot be decided stays unmarked. The VMs from v15.0 on take the operands of an instruction from any registers, and a value goes
 * wherever there is room (isStack): only functions nobody uses are found there.
 */

const MAX_NODES = 600; // looked at behind one assignment
const MAX_PARTS = 40; // of a condition
const MIN_ORDER = 0.95; // share of the calls with their arguments in place; 0.98 and more up to v14.9, less than 0.94 from v15.0 on

const isRegister = e => e.t === 'reg';
const isConstant = e => e.t === 'num' || e.t === 'str' || e.t === 'nil' || e.t === 'true' || e.t === 'false';

const isStoreInto = (s, r) => (s.t === 'setidx' || s.t === 'setlist') && isRegister(s.o) && s.o.i === r;
const isComparison = e => (e.t === 'un' && e.op === 'not' ? isComparison(e.e) : e.t === 'bin' && /^([=~]=|[<>]=?)$/.test(e.op));

// `k, v = f(s, c)` with c = k behind it, all three in locals of the interpreter: a generic `for` it runs itself
function isStep(s, { stmts, term }) {
  if (s.t !== 'mcall' || s.e.a.length !== 2 || ![s.e.f, ...s.e.a].every(e => e.t === 'var')) return false;
  const goesOn = x => x.t === 'set' && x.d.t === 'var' && x.d.n === s.e.a[1].n && x.e.t === 'res' && x.e.id === s.id && x.e.i === 1;
  return [stmts, ...(term.t === 'if' ? [term.a.stmts, term.b.stmts] : [])].some(list => list.some(goesOn));
}

/** The step of a generic `for` as an ordinary call: r5(r6, r7), whose results go behind the registers of the loop, r8, r9, ... */
function isCallStep(s, next) {
  if (s.t !== 'mcall' || s.e.t !== 'call' || !isRegister(s.e.f) || s.e.a.length !== 2) return false;
  const { f: { i }, a } = s.e;
  return a.every((e, k) => isRegister(e) && e.i === i + 1 + k)
    && Boolean(next) && next.t === 'set' && isRegister(next.d) && next.d.i === i + 3 && next.e.t === 'res' && next.e.id === s.id;
}

/** f(e) for every expression node of a statement or terminator; the arms of a branch are not entered. */
function eachExpr(s, f) {
  const go = e => {
    if (!e || typeof e !== 'object') return;
    if (Array.isArray(e)) { for (const x of e) go(x); return; }
    if (typeof e.t === 'string') f(e);
    for (const k in e) if (typeof e[k] === 'object') go(e[k]);
  };
  for (const k of s.t === 'if' ? ['c'] : ['o', 'k', 'v', 'e', 'a', 'vals', 'tail']) if (typeof s[k] === 'object') go(s[k]);
}

// a node that computes a value and tests it, nothing else
const isOperand = n => n.term.t === 'if' && n.stmts.every(s => s.t === 'set' || s.t === 'mcall');

class RegisterTrace {
  /**
   * @param {Set} dead statements that are going to be removed because nobody reads their value
   * @param {function} isProtection does the function with this id belong to the protection?
   */
  constructor(fn, dead, isProtection) {
    this.dead = dead;
    this.isProtection = isProtection;
    this.nodes = [];
    this.captured = new Set(); // registers some closure holds by reference
    this.steps = new Set(); // ids of loop steps, whose results are the loop variables: these have a name anyway
    this.build(fn);
  }

  // ---- the graph: an arm of a branch is a node of its own unless it is only a jump ----

  build(fn) {
    const byId = new Map(), arms = [];
    const add = ({ stmts, term }) => {
      const node = { stmts, term, next: [], preds: [], number: -1, touched: null };
      this.nodes.push(node);
      arms.push(node);
      return node;
    };
    for (const id in fn.blocks) byId.set(String(fn.blocks[id].id), add(fn.blocks[id]));
    const target = arm => (!arm.stmts.length && arm.term.t === 'goto' ? byId.get(String(arm.term.to)) : add(arm));
    while (arms.length) {
      const node = arms.pop(), { term } = node;
      if (term.t === 'goto') node.next.push(byId.get(String(term.to)));
      else if (term.t === 'if') node.next.push(target(term.a), target(term.b));
      node.next = node.next.filter(Boolean);
      for (const n of node.next) n.preds.push(node);
    }
    for (const node of this.nodes) this.summarise(node);
    this.order(byId.get(String(fn.entry)));
  }

  // node.touched: registers the node reads or writes
  summarise(node) {
    const { touched } = node, set = new Set();
    node.touched = touched || set;
    for (const [at, s] of [...node.stmts, node.term].entries()) {
      if (s.t === 'set' && isRegister(s.d)) set.add(s.d.i);
      if (s.t === 'gennext' || isStep(s, node) || isCallStep(s, node.stmts[at + 1])) this.steps.add(s.id);
      eachExpr(s, e => {
        if (isRegister(e)) set.add(e.i);
        else if (e.t === 'closure') for (const u of e.ups) if (u && u.kind === 'reg') this.captured.add(u.r);
      });
    }
  }

  // reverse postorder: an edge to a smaller number starts the next round of a loop
  order(entry) {
    if (!entry) return;
    const seen = new Set([entry]), stack = [[entry, 0]], done = [];
    while (stack.length) {
      const top = stack[stack.length - 1], [node] = top;
      if (top[1] === node.next.length) { stack.pop(); done.push(node); continue; }
      const next = node.next[top[1]++];
      if (!seen.has(next)) { seen.add(next); stack.push([next, 0]); }
    }
    done.reverse().forEach((node, i) => { node.number = i; });
  }

  isRound(from, to) { return to.number <= from.number; }

  // ---- marks ----

  run() {
    const owners = new Owners();
    for (const node of this.nodes) {
      if (node.number < 0) continue;
      node.stmts.forEach((s, at) => {
        if (s.t !== 'set' || !isRegister(s.d)) return;
        if (!this.captured.has(s.d.i) || this.dead.has(s)) this.look(node, at, s); // nobody notices a dead value, not even a closure
        if (isRegister(s.e) && s.e.i > s.d.i && !this.dead.has(s)) this.assign(node, at, s, owners);
      });
    }
    owners.finish();
  }

  // `r5 = r9`: r5 was taken before, so this assigns the variable that is in r5
  assign(node, at, s, owners) {
    const before = this.assignments(s.d.i, node, at);
    if (before) for (const b of before) owners.join(s, b);
  }

  // All assignments whose value register r can hold at this place, or null if it may hold none.
  assignments(r, node, at) {
    const found = new Set(), seen = new Set(), todo = [[node, at]];
    let budget = MAX_NODES;
    while (todo.length) {
      const [n, from] = todo.pop();
      if (--budget < 0) return null;
      let last = null;
      for (let i = from - 1; i >= 0 && !last; i--) {
        const s = n.stmts[i];
        if (s.t === 'close' && s.i === r) return null; // that variable is gone
        if (s.t !== 'set' || !isRegister(s.d) || s.d.i > r) continue;
        if (s.d.i === r) last = s;
        else {
          const w = this.written(n, i);
          if (w && !w.isStore && !w.isJunk) return null; // a new value below r: r was free
        }
      }
      if (last) { found.add(last); continue; }
      if (!n.preds.length) return null;
      for (const p of n.preds) if (!seen.has(p)) { seen.add(p); todo.push([p, p.stmts.length]); }
    }
    return found;
  }

  look(node, at, s) {
    const r = s.d.i, isTable = s.e.t === 'table';
    if (s.e.t === 'res' && this.steps.has(s.e.id)) return;
    if (this.dead.has(s) && !this.isWorthKeeping(s.e)) return;
    const uses = this.uses(r, node, at + 1, isTable);
    if (!uses) return;
    if (uses.length === 0) {
      if (this.isKept(r, node, at + 1)) s.named = s.unused = true;
    } else if (uses.length === 1 && !this.isCalled(r, node, at, uses[0]) && this.isNamed(r, uses[0])) s.named = true;
  }

  // `r5 = r1; r5()`: nobody gives a function another name to call it once. That r5 is taken afterwards proves nothing here: v14 has no code for
  // variables that only hold a constant, but it keeps their registers. The same goes for the function and the object of a method call.
  isCalled(r, node, at, use) {
    const { e } = node.stmts[at], s = use.at < use.node.stmts.length ? use.node.stmts[use.at] : use.node.term;
    if ((s.t !== 'mcall' && s.t !== 'call') || s.e.t !== 'call' || !isRegister(s.e.f)) return false;
    const { f: { i }, a: [self] } = s.e;
    if (i === r && (isRegister(e) || e.t === 'up')) return true;
    return (i === r || i === r - 1) && Boolean(self) && isRegister(self) && self.i === i + 1 && this.isMethod(i, node, at);
  }

  // Does this statement belong to a method call with its function in r? One instruction fills both registers, so there was no variable.
  isMethod(r, node, at) {
    for (let i = Math.max(0, at - 3); i <= at; i++) {
      const pair = this.methodCall(node, i);
      if (pair && pair.r === r && pair.last >= at) return true;
    }
    return false;
  }

  // a value nobody reads: worth a variable in the output?
  isWorthKeeping(e) {
    return (e.t === 'closure' && !this.isProtection(e.fn)) || e.t === 'res';
  }

  // The places that read what register r holds at this point: { node, at }, at most two. null: too far away.
  // Stores into a new table do not count, they may belong to its constructor.
  uses(r, node, at, isTable) {
    const found = [], seen = new Set(), todo = [[node, at]];
    let budget = MAX_NODES;
    while (todo.length) {
      const [n, from] = todo.pop();
      if (--budget < 0) return null;
      let open = true;
      if (n.touched.has(r)) {
        for (let i = from; i <= n.stmts.length && open; i++) {
          const s = i < n.stmts.length ? n.stmts[i] : n.term;
          if (this.reads(s, r) && !(isTable && isStoreInto(s, r)) && !found.some(u => u.node === n && this.isOneInstruction(n, u.at, i))) {
            found.push({ node: n, at: i });
            if (found.length > 1) return found;
          }
          if (s.t === 'set' && isRegister(s.d) && s.d.i === r) open = false;
        }
      }
      if (!open) continue;
      for (const next of n.next) if (!seen.has(next)) { seen.add(next); todo.push([next, 0]); }
    }
    return found;
  }

  reads(s, r) {
    if (this.dead.has(s)) return false;
    let found = false;
    eachExpr(s, e => { if (isRegister(e) && e.i === r) found = true; });
    return found;
  }

  // the two halves of a method call
  isOneInstruction(n, i, j) {
    const pair = this.methodCall(n, i);
    return pair !== null && j <= pair.last;
  }

  // Did the value in register r outlive its only use?
  isNamed(r, { node, at }) {
    const s = at < node.stmts.length ? node.stmts[at] : node.term;
    if (s.t === 'geninit' || (s.t === 'mcall' && this.steps.has(s.id))) return false; // the loop keeps the register for itself
    if (s.t === 'set' && s.d.t === 'var' && !this.isReadSoon(s.d.n, node, at + 1)) return false; // the real use is somewhere else
    if (s.t === 'if' && (this.isLoopTest(node) || this.isReused(r, node))) return false;
    let isCaptured = false;
    eachExpr(s, e => { if (e.t === 'closure') for (const u of e.ups) if (u && u.kind === 'val' && u.e.t === 'reg' && u.e.i === r) isCaptured = true; });
    return isCaptured || this.isKept(r, node, at, s.t === 'if' && isComparison(s.c));
  }

  // Does one side of this test begin with a new value in r? A variable would still have its register there. The other side can say the opposite:
  // in `a and b or c` the operands of c lie above those of a.
  isReused(r, node) {
    return node.next.some(side => {
      if (side.preds.length > 1) return false; // behind the whole statement, where a variable may have ended
      for (let i = 0; i < side.stmts.length; i++) {
        const w = this.written(side, i);
        if (w && !w.isJunk) return w.regs.includes(r) && !w.isStore;
      }
      return false;
    });
  }

  // interpreter local n is read by the same instruction
  isReadSoon(n, node, at) {
    for (let i = at; i <= at + 2 && i <= node.stmts.length; i++) {
      let found = false;
      eachExpr(i < node.stmts.length ? node.stmts[i] : node.term, e => { if (e.t === 'var' && e.n === n) found = true; });
      if (found) return true;
    }
    return false;
  }

  /**
   * Is register r still taken behind this place?
   * @param {boolean} inCondition the place is a comparison: its registers are free when the whole condition is decided, not earlier
   */
  isKept(r, node, at, inCondition = false) {
    const seen = new Set(), todo = [[node, at]], condition = inCondition ? this.conditionAround(node) : null;
    let budget = MAX_NODES;
    while (todo.length) {
      const [n, from] = todo.pop();
      if (--budget < 0) return false;
      let open = true;
      for (let i = from; i < n.stmts.length && open; i++) {
        const w = this.written(n, i);
        if (!w) continue;
        i = w.last;
        if (w.regs.includes(r)) { open = false; continue; }
        if (w.isJunk) continue;
        const lowest = Math.min(...w.regs);
        if (lowest > r) {
          // opaque code of the protection uses registers high above those of the program, and nobody reads its values
          if ((w.isDead && lowest > r + 1) || (condition && condition.has(n))) continue;
          return true;
        }
        if (!w.isStore) open = false; // a new value below r: r is out of use
      }
      if (!open) continue;
      for (const next of n.next) if (!seen.has(next) && !this.isRound(n, next)) { seen.add(next); todo.push([next, 0]); }
    }
    return false;
  }

  /*
   * What the instruction at this place writes: { regs, last: index of its last statement, isDead, isJunk, isStore } or null.
   * isDead: nobody reads the value. The evaluator knows it, like the function in `r5 = $print`, or
   * isJunk: it says nothing at all
   * isStore: may be an assignment to a variable that existed before
   */
  written(n, at) {
    const s = n.stmts[at], pair = this.methodCall(n, at);
    if (pair) return { regs: [pair.r, pair.r + 1], last: pair.last, isDead: false, isJunk: false, isStore: false };
    if (s.t !== 'set' || !isRegister(s.d)) return null;
    const r = s.d.i, { e } = s, isDead = this.dead.has(s);
    const isJunk = isDead && (e.t === 'nil' || e.t === 'num' || e.t === 'true' || e.t === 'false' || (e.t === 'global' && e.v.startsWith('__vm'))) && !this.isPassedOn(n, at);
    return { regs: [r], last: at, isDead, isJunk, isStore: isConstant(e) || (isRegister(e) && e.i > r) };
  }

  // `r11 = true; return true`, `r11 = 0; u2 = 0`: the program needed the constant, the evaluator only knows it. nil proves nothing.
  isPassedOn(n, at) {
    const { d, e } = n.stmts[at], isIt = x => Boolean(x) && x.t === e.t && x.v === e.v;
    if (e.t === 'nil' || !isConstant(e)) return false;
    for (let i = at + 1; i < n.stmts.length; i++) {
      const s = n.stmts[i];
      if (s.t !== 'set') return s.t === 'setidx' && isIt(s.v);
      if (!isRegister(s.d)) return s.d.t !== 'var' && isIt(s.e);
      if (s.d.i === d.i || !this.dead.has(s)) return false;
    }
    return n.term.t === 'return' && n.term.e.length === 1 && isIt(n.term.e[0]);
  }

  // `r6 = o; r5 = o.name` at this place, in any order and with interpreter locals between: { r: 5, last } or null
  methodCall(n, at) {
    const first = n.stmts[at];
    if (!first || first.t !== 'set' || !isRegister(first.d)) return null; // the terminator has the index behind the last statement
    for (let i = at + 1; i < n.stmts.length && i <= at + 3; i++) {
      const s = n.stmts[i];
      if (s.t !== 'set') return null;
      if (!isRegister(s.d)) continue;
      const [self, method] = s.d.i < first.d.i ? [first, s] : [s, first];
      if (self.d.i !== method.d.i + 1 || method.e.t !== 'index' || method.e.k.t !== 'str') return null;
      return method.e.o.t !== 'reg' || method.e.o.i === self.d.i || isRegister(self.e) || self.e.t === 'var' ? { r: method.d.i, last: i } : null;
    }
    return null;
  }

  // The nodes that decide the condition this one is a part of: `a == b and (c or d)`.
  conditionAround(node) {
    let best = new Set();
    for (let first = node, i = 0; first && i < MAX_PARTS; i++) {
      const parts = this.conditionFrom(first, node), before = this.sources(first);
      if (parts.size > best.size) best = parts;
      first = before.length === 1 && isOperand(first) && before[0].term.t === 'if' ? before[0] : null;
    }
    return best;
  }

  // The largest set of tests from `first` on that is only entered there and leads to two places, if `node` belongs to it.
  conditionFrom(first, node) {
    const parts = new Set([first]), targets = new Set(first.next.map(x => this.landing(x)));
    let best = new Set();
    const next = () => { for (const n of targets) if (isOperand(n) && this.sources(n).every(p => parts.has(p))) return n; return null; };
    for (let n; parts.size < MAX_PARTS && (n = next());) {
      parts.add(n);
      targets.delete(n);
      for (const x of n.next.map(y => this.landing(y))) if (!parts.has(x)) targets.add(x);
      if (targets.size === 2 && parts.has(node)) best = new Set(parts);
    }
    return best;
  }

  // Does this node only jump on?
  isJump(node) { return node.term.t === 'goto' && node.next.length > 0 && node.stmts.every(s => this.dead.has(s)); }

  // Where control gets to from the start of this node, past nodes that only jump on.
  landing(node) {
    for (let steps = 0; steps < 40 && this.isJump(node); steps++) [node] = node.next;
    return node;
  }

  // The nodes control comes from, past nodes that only jump on.
  sources(node) {
    const found = new Set(), seen = new Set(), todo = [...node.preds];
    while (todo.length) {
      const p = todo.pop();
      if (seen.has(p)) continue;
      seen.add(p);
      if (this.isJump(p) && p.preds.length) todo.push(...p.preds); else found.add(p);
    }
    return [...found];
  }

  // Is this the condition of a `while` loop? Some compilers leave its registers taken for the whole loop.
  isLoopTest(node) {
    for (let n = node, steps = 0; steps < 40; steps++) {
      const preds = n.preds.filter(p => p.number >= 0);
      if (preds.some(p => this.isRound(p, n))) return true;
      if (preds.length !== 1) return false;
      [n] = preds;
      if (n.stmts.some(s => s.t !== 'set' && s.t !== 'mcall')) return false;
    }
    return false;
  }
}

/** Groups of assignments that belong to one variable. */
class Owners {
  constructor() { this.up = new Map(); }
  find(s) {
    while (this.up.has(s) && this.up.get(s) !== s) s = this.up.get(s);
    return s;
  }
  join(s, t) {
    const a = this.find(s), b = this.find(t);
    this.up.set(b, b);
    this.up.set(a, b);
  }
  finish() {
    const numbers = new Map();
    for (const s of this.up.keys()) {
      const root = this.find(s);
      if (!numbers.has(root)) numbers.set(root, numbers.size + 1);
      s.owner = numbers.get(root);
    }
  }
}

/**
 * Are the registers of this program handed out like a stack? Then the arguments of a call are in the registers behind the function.
 * @param {object} program Program IR whose clean-up has not started yet
 */
function isStack(program) {
  let calls = 0, inPlace = 0;
  for (const fn of Object.values(program.fns)) {
    for (const id in fn.blocks) {
      eachStatement(fn.blocks[id], s => {
        if ((s.t !== 'mcall' && s.t !== 'call') || s.e.t !== 'call') return;
        const values = [s.e.f, ...s.e.a], places = [];
        values.forEach((e, i) => { if (isRegister(e)) places.push(e.i - i); });
        if (places.length < 2) return;
        calls++;
        if (places.every(p => p === places[0])) inPlace++;
      });
    }
  }
  return inPlace >= calls * MIN_ORDER;
}

/** f(s) for the statements of a block and of the arms of its branches. */
function eachStatement({ stmts, term }, f) {
  stmts.forEach(f);
  if (term.t === 'if') { eachStatement(term.a, f); eachStatement(term.b, f); }
}

/**
 * Adds the marks to a function whose clean-up has not started yet.
 * @param {Set} dead statements that are going to be removed because nobody reads their value
 * @param {{isProtection?: (id: string) => boolean, isStack?: boolean}} program what is known about its functions and registers
 */
function findLocals(fn, dead, { isProtection = () => false, isStack: areInOrder = true } = {}) {
  if (fn.entry === null) return;
  if (areInOrder) new RegisterTrace(fn, dead, isProtection).run();
  else for (const s of dead) if (s.t === 'set' && isRegister(s.d) && s.e.t === 'closure' && !isProtection(s.e.fn)) s.named = s.unused = true;
}

module.exports = { findLocals, isStack };

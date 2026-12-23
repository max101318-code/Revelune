'use strict';
// Static analysis of one interpreter function (or helper / native closure): frame slots, dispatch loops ("heads": the points where nodes of the
// residual graph start), the register table, open-upvalue lists, induction variables and the locals that live from one instruction to the next.

const { LOOPS, INFINITE, strip, subBlocks, subExprs, eachExpr, eachStat, inlineCall } = require('./syntax');
const { Liveness } = require('./liveness');

// The start of a dispatch loop: `local op = OPS[pc]`, or, when every instruction is a record, `local ins = CODE[pc]; local op = ins[key]`.
// A variant that was generated for a single function (v13.8.1) has only one handler, and declarations of the handler can stand in front of the
// load: `local cell = UPS[0]; local ins = CODE[pc]; pc = pc + 1`. The handler loads its instruction itself then.
function fetchOf(loop) {
  if (!INFINITE(loop)) return null;
  const defs = [];
  loop.b.slice(0, 6).every((s, at) => {
    if (s.t === 'local') s.vs.forEach((b, i) => { if (s.r[i]) defs.push({ at, b, e: strip(s.r[i]) }); });
    else if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'local_' && s.r[i]) defs.push({ at, b: l.b, e: strip(s.r[i]) }); });
    else return s.t === 'compound';
    return true;
  });
  const local = e => (e.t === 'local_' ? e.b : null);
  const declares = at => loop.b.slice(0, at).every(s => s.t === 'local');
  const load = defs.find(({ at, e }) => e.t === 'index' && local(strip(e.o)) && local(strip(e.k)) && declares(at) && changedIn(loop, local(strip(e.k))));
  if (!load) return null;
  const code = { ops: local(strip(load.e.o)), pc: local(strip(load.e.k)) };
  if (load.at > 0) return { ...code, op: load.b, ins: null, inside: true };
  for (const { at, b, e } of defs) {
    if (at === 0 || e.t !== 'index' || local(strip(e.o)) !== load.b) continue;
    const k = strip(e.k);
    if (k.t === 'num' || k.t === 'str') return { ...code, op: b, ins: load.b, key: k.v };
  }
  return { ...code, op: load.b, ins: null };
}

// Some versions flatten the source of their interpreter (v13.2), and the instruction is loaded somewhere inside of a state machine:
//     local ins, op  for s = 0, 3 do if s == 0 then ins = CODE[pc] elseif s == 1 then op = ins[3] ... end end
// What tells such a loop from others is the use of the field: it is compared with a lot of different numbers.
const MANY_OPCODES = 16;
function fetchInside(loop) {
  if (!INFINITE(loop)) return null;
  const { loads, hasOpcode } = usesOf(loop);
  const load = loads.find(({ ins, pc }) => hasOpcode(ins) && changedIn(loop, pc));
  return load ? { ops: load.ops, pc: load.pc, op: load.ins, ins: null, inside: true } : null;
}

// What a loop does with the things it loads. loads: `ins = ops[pc]`; isOpcode(b): is this variable compared with as many numbers as an interpreter
// has instructions? hasOpcode(b): is a field of it?
function usesOf(loop) {
  const local = e => (e.t === 'local_' ? e.b : null), loads = [], fields = [], numbers = new Map();
  const define = (b, value) => {
    const e = strip(value), o = e.t === 'index' && local(strip(e.o)), k = o && strip(e.k);
    if (!o) return;
    if (local(k)) loads.push({ ins: b, ops: o, pc: local(k) }); else if (k.t === 'num' || k.t === 'str') fields.push({ op: b, ins: o });
  };
  const compare = x => {
    if (x.t !== 'bin') return;
    const a = strip(x.l), b = strip(x.r), v = local(a) || local(b), n = a.t === 'num' ? a : b;
    if (!v || n.t !== 'num') return;
    if (!numbers.has(v)) numbers.set(v, new Set());
    numbers.get(v).add(n.v);
  };
  eachStat(loop.b, s => {
    if (s.t === 'local') s.vs.forEach((b, i) => { if (s.r[i]) define(b, s.r[i]); });
    else if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'local_' && s.r[i]) define(l.b, s.r[i]); });
    for (const e of subExprs(s)) eachExpr(e, compare);
  }, false); // a flattened loader around the interpreter is none
  const isOpcode = b => numbers.has(b) && numbers.get(b).size >= MANY_OPCODES;
  return { loads, isOpcode, hasOpcode: b => fields.some(f => f.ins === b && isOpcode(f.op)) };
}

/** Does a dispatch loop tell instructions apart? One that is made for a single function does not, and neither does a loop of the author. */
function hasHandlers({ s, f }) {
  const { isOpcode, hasOpcode } = usesOf(s);
  return isOpcode(f.op) || hasOpcode(f.ins || f.op);
}

// is a local variable assigned in a loop?
function changedIn(loop, b) {
  let hit = false;
  eachStat(loop.b, s => {
    if (s.t === 'assign') { for (const l of s.l) if (l.t === 'local_' && l.b === b) hit = true; }
    else if (s.t === 'compound' && s.l.t === 'local_' && s.l.b === b) hit = true;
  }, true);
  return hit;
}

// Dispatch loops of a function: [{ s: loop, f: fetchOf(loop), loops: the loops around it }]
function dispatchLoops(node) {
  const found = [];
  const walk = (list, loops) => {
    for (const s of list) {
      const inner = LOOPS.has(s.t) ? [...loops, s] : loops;
      if (INFINITE(s)) {
        const f = fetchOf(s) || fetchInside(s);
        if (f) found.push({ s, f, loops });
      }
      for (const b of subBlocks(s)) walk(b, inner);
      const c = inlineCall(s);
      if (c) walk(c.a[0].body, loops);
    }
  };
  walk(node.body, []);
  return found;
}
const isInterpreter = node => dispatchLoops(node).length > 0;

class Head {
  constructor(unit, id, loop, fetch) {
    this.unit = unit; this.id = id; this.loop = loop;
    // slots when the loop is an instruction dispatcher: op, ops, pc; with instruction records also ins (else -1) and the key of the opcode;
    // inside: the loop loads its instruction itself, somewhere in the middle
    this.fetch = fetch;
    // Statements at the start of the loop that runHead replaces. An instruction record has to be loaded for real, the handlers read their operands
    // from it, and so has a statement that sets other locals as well (`local op, tmp = OPS[pc]`).
    const s = loop.b[0], single = s && (s.t === 'local' ? s.vs.length === 1 : s.t === 'assign' && s.l.length === 1);
    this.skip = fetch && fetch.ins < 0 && !fetch.inside && single ? 1 : 0;
    this.up = null;          // continuation context of the loop statement (compile.js)
    this.live = null;        // slots that may be read before they are written when the loop head is reached
    this.handlers = new Map(); this.body = null; this.code = null;
  }

  // slots of the tables that are indexed with the instruction pointer: opcodes, operands, constants
  codeSlots() {
    if (this.code) return this.code;
    const found = new Set(), slotOf = e => { const x = strip(e); return x.t === 'local_' ? this.unit.slot(x.b) : -1; };
    const look = e => eachExpr(e, x => { if (x.t === 'index' && slotOf(x.k) === this.fetch.pc && slotOf(x.o) >= 0) found.add(slotOf(x.o)); });
    eachStat(this.loop.b, s => { for (const e of subExprs(s)) look(e); }, false);
    return this.code = [...found];
  }
}

class Unit {
  constructor(node) {
    this.node = node; this.slots = new Map(); this.names = []; this.heads = []; this.headOf = new Map();
    this.regSlot = -1; this.openSlots = new Set(); this.openOuter = new Set(); this.induction = new Set(); this.persistent = [];
    this.shared = new Set(); this.flow = null;
    this.code = new Map();   // AST object -> compiled closure
    this.entry = null;
    this.free = [...node.free];
    for (const b of this.free) this.slot(b);
    this.declare(node);
    this.findHeads();
    if (this.heads.length) { this.findTables(); this.findShared(); this.findPersistent(); }
    this.mutatesFree = this.assigned.some(b => node.free.has(b));
  }

  slot(b) {
    let i = this.slots.get(b);
    if (i === undefined) { i = this.names.length; this.slots.set(b, i); this.names.push(b.name); }
    return i;
  }

  declare(node) {
    this.assigned = []; // bindings written after their declaration
    const fn = f => {
      f.params.forEach(b => this.slot(b));
      eachStat(f.body, s => {
        if (s.t === 'local' || s.t === 'forin') s.vs.forEach(b => this.slot(b));
        else if (s.t === 'localfunc') this.slot(s.b);
        else if (s.t === 'fornum') this.slot(s.v);
        else if (s.t === 'assign') { for (const l of s.l) if (l.t === 'local_') this.assigned.push(l.b); }
        else if (s.t === 'compound' && s.l.t === 'local_') this.assigned.push(s.l.b);
        for (const e of subExprs(s)) eachExpr(e, x => { if (x.t === 'func') fn(x); });
      }, false);
    };
    fn(node);
  }

  // Dispatch loops and the infinite loops around them. A function without dispatch loop is ordinary Lua code: there every loop is a head.
  findHeads() {
    const bodies = dispatchLoops(this.node);
    const add = (s, f) => {
      if (this.headOf.has(s)) return;
      const h = new Head(this, this.heads.length, s, f && {
        op: this.slot(f.op), ops: this.slot(f.ops), pc: this.slot(f.pc), ins: f.ins ? this.slot(f.ins) : -1, key: f.key, inside: !!f.inside,
      });
      this.heads.push(h); this.headOf.set(s, h);
    };
    for (const b of bodies) { for (const l of b.loops) if (INFINITE(l)) add(l, null); add(b.s, b.f); }
    this.isVM = bodies.length > 0;
  }

  // ---- tables and counters of the interpreter ----

  findTables() {
    const outside = this.localsBefore();
    this.regSlot = this.findRegisters(outside);
    this.findOpenLists(outside);
    this.findCounters();
  }

  // locals of the function that exist when a dispatch loop starts
  localsBefore() {
    const found = new Set();
    const walk = list => {
      for (const s of list) {
        if (this.headOf.has(s)) continue;
        if (s.t === 'local') s.vs.forEach(b => found.add(b));
        for (const b of subBlocks(s)) walk(b);
        const c = inlineCall(s);
        if (c) walk(c.a[0].body);
      }
    };
    walk(this.node.body);
    return found;
  }

  // The register table is indexed more often than any other local that lives as long as the loop, apart from the code and the instruction. An
  // instruction that is a record is asked for every operand, and some builds load it into a local from before the loop, the one that held the
  // arguments for example. Tables indexed by the pc are code and operands. Small VMs use literal register numbers, so what the index looks like
  // does not matter.
  findRegisters(outside) {
    const loops = this.heads.filter(h => h.fetch), pcs = new Set(loops.map(h => h.fetch.pc)), count = new Map();
    const code = new Set(loops.flatMap(({ fetch }) => [fetch.ops, fetch.ins, fetch.op])); // op is the instruction when the loop loads it inside
    const tally = e => eachExpr(e, x => {
      if (x.t !== 'index') return;
      const o = strip(x.o), k = strip(x.k);
      if (o.t !== 'local_' || !outside.has(o.b) || code.has(this.slot(o.b)) || (k.t === 'local_' && pcs.has(this.slot(k.b)))) return;
      count.set(o.b, (count.get(o.b) || 0) + 1);
    });
    for (const h of loops) eachStat(h.loop.b, s => { for (const e of subExprs(s)) tally(e); }, true);
    let best = null;
    for (const [b, n] of count) if (!best || n > count.get(best)) best = b;
    return best ? this.slot(best) : -1;
  }

  // Lists of open upvalues: `for r, cell in OPEN do ... OPEN[r] = nil end`, also under another name (`local list = OPEN; if list then for ...`).
  // Older VMs search all upvalue lists instead: `for _, cells in next, LISTS do for _, cell in next, cells do ... end end`, LISTS may be a copy, too.
  findOpenLists(outside) {
    const over = s => strip(s.ex.length >= 2 ? s.ex[1] : s.ex[0]), lists = new Set(), outer = new Set();
    const cleared = (list, x, k) => { // x[k] = nil
      let hit = false;
      eachStat(list, s => {
        if (s.t === 'assign') s.l.forEach((l, i) => {
          if (l.t === 'index' && l.o.t === 'local_' && l.o.b === x && l.k.t === 'local_' && l.k.b === k && s.r[i] && s.r[i].t === 'nil') hit = true;
        });
      }, false);
      return hit;
    };
    eachStat(this.node.body, s => {
      if (s.t !== 'forin') return;
      const src = over(s), inner = s.body.find(x => x.t === 'forin'), of = inner && over(inner);
      if (src.t !== 'local_') return;
      if (cleared(s.body, src.b, s.vs[0])) lists.add(src.b);
      if (of && of.t === 'local_' && s.vs.includes(of.b)) outer.add(src.b);
    }, true);
    for (const b of this.collectors()) outer.add(b);
    // Other names of the same list. Such a copy may be used for other things later: when there are variables that never hold anything else than an
    // open list, they are the ones to know. Junk code that never runs assigns whatever the tables of the VM contain, that proves nothing.
    const copies = new Map(), mixed = new Set(), doubtful = new Set(), fromVM = e => {
      let own = true;
      eachExpr(e, x => { if (x.t === 'call' || x.t === 'method' || x.t === 'vararg' || (x.t === 'local_' && !this.node.free.has(x.b))) own = false; });
      return own;
    };
    const assigned = (b, e) => {
      e = strip(e);
      if (e.t === 'nil' || e.t === 'table') return;
      if (e.t === 'bin' && e.op === 'or' && strip(e.r).t === 'table') e = strip(e.l);
      if (e.t !== 'local_') { (fromVM(e) ? doubtful : mixed).add(b); return; }
      if (!copies.has(b)) copies.set(b, new Set());
      copies.get(b).add(e.b);
    };
    eachStat(this.node.body, s => {
      const open = (s.t === 'local' || s.t === 'assign') && s.r.length && ['call', 'method', 'vararg'].includes(s.r[s.r.length - 1].t);
      const set = (b, i) => { if (i < s.r.length) assigned(b, s.r[i]); else if (open) mixed.add(b); };
      if (s.t === 'local') s.vs.forEach(set);
      else if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'local_') set(l.b, i); });
      else if (s.t === 'compound' && s.l.t === 'local_') mixed.add(s.l.b);
      else if (s.t === 'fornum') mixed.add(s.v);
      else if (s.t === 'forin') s.vs.forEach(b => mixed.add(b));
    }, true);
    // locals of a handler get it by assignment, only the variables it comes from have to be known
    for (const b of outer) for (const c of copies.get(b) || []) outer.add(c);
    for (const b of outer) if (this.node.free.has(b) || outside.has(b)) this.openOuter.add(this.slot(b));
    for (const list of lists) {
      const group = new Set([list]);
      for (const b of group) for (const c of copies.get(b) || []) group.add(c);
      // `for r in R do if r > top then R[r] = nil end end` clears registers; names inside handlers get their value by assignment
      const known = [...group].filter(b => outside.has(b) && this.slot(b) !== this.regSlot), likely = known.filter(b => !mixed.has(b));
      const pure = likely.filter(b => !doubtful.has(b));
      for (const b of [pure, likely, known].find(x => x.length) || []) this.openSlots.add(this.slot(b));
    }
  }

  // The same list seen from the instruction that makes closures: `cells[i] = { R, n } ... insert(LISTS, cells)`. Some builds have a variant of the
  // interpreter for functions that never close a register, and there nothing else says what the list is.
  collectors() {
    const local = e => (e && strip(e).t === 'local_' ? strip(e).b : null), cells = new Set(), found = new Set();
    const ofRegister = e => e && strip(e).t === 'table' && strip(e).it.some(x => local(x.v) && this.slot(local(x.v)) === this.regSlot);
    eachStat(this.node.body, s => {
      if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'index' && local(l.o) && ofRegister(s.r[i])) cells.add(local(l.o)); });
    }, true);
    eachStat(this.node.body, s => {
      const c = s.t === 'call' ? strip(s.e) : null;
      if (c && c.t === 'call' && c.a.length === 2 && local(c.a[0]) && cells.has(local(c.a[1]))) found.add(local(c.a[0]));
    }, true);
    return found;
  }

  // Counters of numeric for loops: `y = y + step`, saved when another loop starts, either in a linked list (`stack = {[k] = stack, ...}`) or in an
  // array (`STACK[sp] = {...}`). They must stay symbolic, or every loop of the program would be unrolled.
  findCounters() {
    const grows = new Set(), saved = new Set(), local = e => (e && strip(e).t === 'local_' ? strip(e).b : null);
    const push = (l, r) => {
      const linked = r.it.some(x => local(x.v) && local(x.v) === local(l)), stored = l.t === 'index' && r.it.filter(x => local(x.v)).length >= 3;
      if (linked || stored) for (const x of r.it) if (local(x.v) && local(x.v) !== local(l)) saved.add(this.slot(local(x.v)));
    };
    eachStat(this.node.body, s => {
      if (s.t === 'compound' && s.op === '+' && local(s.l) && local(s.r)) grows.add(this.slot(local(s.l)));
      if (s.t === 'assign') s.l.forEach((l, i) => {
        const r = s.r[i] && strip(s.r[i]);
        if (!r) return;
        if (r.t === 'bin' && r.op === '+' && local(l) && local(r.l) === local(l) && local(r.r)) grows.add(this.slot(local(l)));
        if (r.t === 'table') push(l, r);
      });
    }, true);
    for (const i of grows) if (saved.has(i)) this.induction.add(i);
  }

  // Locals that function literals inside of this function refer to: they are read whenever such a function runs.
  findShared() {
    const walk = list => eachStat(list, s => {
      const c = inlineCall(s), inPlace = c && this.containsHead(c.a[0].body) ? c.a[0] : null;
      for (const e of subExprs(s)) eachExpr(e, x => {
        if (x.t !== 'func') return;
        if (x === inPlace) walk(x.body); else for (const b of x.free) this.shared.add(this.slot(b));
      });
    }, false);
    walk(this.node.body);
  }

  // Which locals does a node have to remember? Those that some dispatch loop still needs and that do not keep their first value.
  findPersistent() {
    this.flow = new Liveness(this);
    const written = new Set(this.assigned.map(b => this.slots.get(b))), all = new Set();
    // so are tables of the function that change in place (loop stacks)
    eachStat(this.node.body, s => {
      if (s.t === 'assign') for (const l of s.l) if (l.t === 'index' && strip(l.o).t === 'local_' && !this.node.free.has(strip(l.o).b)) written.add(this.slots.get(strip(l.o).b));
    }, true);
    for (const i of [...this.openSlots, ...this.openOuter]) written.delete(i);
    for (const h of this.heads) {
      h.live = this.flow.starts.get(h.loop) || new Set();
      for (const i of h.live) all.add(i);
    }
    this.persistent = [...all].filter(i => written.has(i) && i !== this.regSlot).sort((x, y) => x - y);
  }

  containsHead(list) {
    let hit = false;
    const walk = l => { for (const s of l) { if (this.headOf.has(s)) hit = true; for (const b of subBlocks(s)) walk(b); const c = inlineCall(s); if (c) walk(c.a[0].body); } };
    walk(list);
    return hit;
  }
}

const units = new WeakMap();
const unitOf = node => { let u = units.get(node); if (!u) units.set(node, u = new Unit(node)); return u; };

module.exports = { Unit, Head, unitOf, isInterpreter, dispatchLoops, hasHandlers, inlineCall, eachExpr, eachStat, subBlocks, subExprs, strip, INFINITE, LOOPS };

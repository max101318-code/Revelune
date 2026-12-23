'use strict';
// Abstract machine: runs compiled interpreter code (compile.js) on partially known values and emits the statements that remain.
// One machine works for one function; explore.js starts it at a node, looks at the outcome and starts it again somewhere else.
const V = require('./values');
const { Abs, Dyn, Info, UNK, TRUTHY, Lost, LOST, VTab, LinLen, EachPos, EachVal, OpenRegs, RegFile, UpRange, OpenList, Cell, Sealed, VClosure, GenIter, NONE, PEError, CtlDyn } = V;
const { isStatic, NIL, TRUE, FALSE, reg, num, oid, fixed, truthOf, NS, freshSamples, STOP, RT } = V;
const { LuaTable, LuaBuffer, LuaError } = RT;
const { SLOT, UPV, ARG, RES, CH, OUTSIDE, newChunk, copyChunk, State, cloneTab, nameOf, giveUpObject, mapInfo } = require('./state');
const host = require('./host');
const objects = require('./objects');
const facts = require('./facts');
const keys = require('./keys');
const constants = require('./constants');
const truths = require('./truths');
const COUNT = new Info(true, undefined, undefined, undefined, undefined, facts.LENGTH); // of the values in a list with an open end

const FORK = { control: 'fork' };       // thrown when a branch depends on an unknown value: both ways are explored
const LOSTREAD = { control: 'lost' };   // thrown when a value is used that got lost where paths met
class Fails { constructor(e) { this.e = e; } } // thrown for an operation of the program that raises an error whenever it runs

const isSoft = c => (typeof c === 'number' ? c < 0 : c.charCodeAt(0) === 126);
const soft = c => (isSoft(c) ? c : typeof c === 'number' ? ~c : '~' + c);
const firm = c => (!isSoft(c) ? c : typeof c === 'number' ? ~c : c.slice(1));

// Is e the residual variable of interpreter local i? See Machine.varName.
const isVarOf = (i, e) => e.t === 'var' && (e.n === 'v' + i || e.n.startsWith(`v${i}_`));

// Values that loops of the program build up step by step: i = i + 1, s = s .. x
const counts = v => typeof v === 'number' || typeof v === 'string';
const isConstant = v => typeof v === 'boolean' || typeof v === 'string' || V.isNumber(v) || (typeof v === 'function' && !!v.lname);

const FEW_READS = 24; // so many components are compared one by one, a Set only pays for more
const MAX_FIELDS = 600, MAX_OBJECTS = 96;
const MAX_SPREAD = 6;      // instructions of the VM that together are one operation
const MAX_STEPS = 1e6; // rounds of loops in one instruction; block decryptors need some 10000
const NEW = '*'; // ends the name of a tracked object while the instruction that creates it is running
const MAX_SIZE = 12; // larger expressions get a variable when they are stored in an interpreter local

// Pseudo field of a tracked table: its length, a number as long as that is certain. As a component of its own (and not the sum of what is known about
// the elements) it behaves like a counter: a loop that appends to a list is recognised as a loop instead of being unrolled element by element.
// The residual program keeps asking for it (`#list`); the number is a Fact about the answer.
const LENGTH = Object.freeze({ pseudo: 'length' });
const isIndex = k => typeof k === 'number' && k >= 1 && k === Math.floor(k);

// tracked table or engine object of the residual program: field -> value or Info. `full`: fields that are not listed are nil
class Obj {
  constructor(cls, f, full, steps) { this.cls = cls; this.f = f; this.full = full; this.steps = steps || null; }
  with(k, v, steps) {
    const f = new Map(this.f);
    let s = this.steps;
    f.set(k, v);
    if (steps || (s && s.has(k))) { s = new Map(s || []); s.set(k, steps); } // like the numbers beside the registers, see stepsOf
    return new Obj(this.cls, f, this.full, s);
  }
  // true / false when it is certain that field k is / is not nil
  has(k) {
    if (!this.f.has(k)) return this.full ? false : undefined;
    const v = this.f.get(k);
    return v instanceof Info ? v.truth || undefined : v !== undefined;
  }
  // length counted from the elements; undefined when a value may be nil or something lies behind a gap
  count() {
    let n = 0;
    while (this.has(n + 1)) n++;
    if (this.has(n + 1) === undefined) return undefined;
    for (const k of this.f.keys()) if (isIndex(k) && k > n && this.has(k) !== false) return undefined;
    return n;
  }
  // length after a write to field k
  lengthAfter(k) {
    const n = this.f.get(LENGTH);
    if (typeof n !== 'number' || !isIndex(k) || (k <= n && this.has(k))) return n;
    const there = this.has(k);
    if (k > n && there === false) return n;
    if (k === n && there === false) return n - 1;
    if (k !== n + 1 || !there) return UNK;
    let m = k;
    while (this.has(m + 1)) m++;
    return m;
  }
  // the object with g applied to every field
  map(g) {
    let f = null;
    for (const [k, v] of this.f) { const w = g(v); if (w !== v) (f || (f = new Map(this.f))).set(k, w); }
    return f ? new Obj(this.cls, f, this.full, this.steps) : this;
  }
}

// Decryptors write single bytes and words: for so few a plain array costs much less than a typed one.
const FEW_BYTES = 8;
function getBytes(u8, from, n) {
  if (n > FEW_BYTES) return u8.slice(from, from + n);
  const bytes = [];
  for (let i = from, end = Math.min(from + n, u8.length); i < end; i++) bytes.push(u8[i]);
  return bytes;
}
function putBytes(u8, at, bytes) {
  if (bytes.length > FEW_BYTES) u8.set(bytes, at); else for (let i = 0; i < bytes.length; i++) u8[at + i] = bytes[i];
}

/** An interpreter table without anything unknown in it as a real table, else null. */
function plainTable(v) {
  if (v.tail) return null;
  const t = new LuaTable();
  for (const [k, x] of v.m) {
    const y = x instanceof VTab ? plainTable(x) : isStatic(x) ? x : null;
    if (y === null) return null;
    t.set(k, y);
  }
  return t;
}

class Machine {
  constructor(world, fn) {
    const unit = fn.unit, n = unit.names.length;
    this.w = world; this.fn = fn; this.unit = unit; this.root = unit;
    this.run = 0; this.steps = 0; this.depth = 0;
    this.E = fn.frame.slice(); this.P = new Array(n).fill(null); this.D = new Array(n).fill(0);
    this.rootE = this.E;
    this.self = Array.from({ length: n }, (_, i) => [SLOT + i]);        // provenance of a local that was not touched yet
    this.softSelf = this.self.map(p => [soft(p[0])]);
    this.lost = this.self.map(p => new Lost(p));
    this.args = NONE;        // the value of `...` in the function itself
    this.varargs = NONE; this.ret = NONE; this.next = null;
    this.R = []; this.own = []; this.U = []; this.C = null; this.H = null; this.ownH = 0;
    this.regFile = new RegFile(); this.open = new OpenList(); this.openLists = new OpenList(true); this.cellKeys = null;
    this.upIds = new Map(); this.upKeys = []; this.upWrites = new Set();
    this.loose = new Set();    // captured registers and upvalues (UPV + number) that got a value which may be nil or false, see truths.js
    this.heapComps = new Map(); this.fieldComps = new Map(); // name of a field as component -> [object, key], and back
    this.facts = new Map();
    this.results = []; this.resultIds = new Map(); // results of calls that were read: number -> { id, i }, "id|i" -> number
    this.callees = new Map();                      // id of a call -> functions of the program that it calls, see keys.js
    this.madeFrom = new Map();                     // id of a call of a built-in function -> components its arguments came from
    this.fitting = new Set();                      // ids of calls of this run that pass the numbers in Fn.under
    this.passes = new Map();                       // id of a call of a function of the program -> components its arguments came from
    this.saved = new Map();                        // temporary -> components its value was computed from
    this.strict = false;     // also keep paths apart that differ in nil / boolean values
    this.floats = world.R.style.floats; // numbers have an integer and a float subtype
    this.comparesLarge = false; // the function compares something unknown with a large number, see constants.js
    this.node = null; this.begin(null, null);
  }

  // ---- node life cycle ----

  begin(node, head) {
    this.run++; this.began = this.steps; this.node = node; this.id = node && node.base ? node.base.id : 'e';
    this.reads = []; this.rd = []; this.out = []; this.wl = []; this.uses = new Set(); this.pend = []; this.places = new Map(); this.undo = [];
    this.late = null; this.sealed = node && node.base ? node.base.sealed : null;
    this.origins = null; this.several = null;
    this.dec = null; this.di = 0; this.forkC = null; this.forkAt = 0; this.patched = false;
    this.kept = 0; // writes to tables of the interpreter
    // for merge.js: something that is known about a value was used, although the value itself is not known (it is true or false, a Fact);
    // reads that only went into locals of the interpreter (from, to, from, to ..); the reads before `spent` went into code or memory
    this.decided = false; this.passed = []; this.spent = 0;
    this.isNilCaptured = false; // the list of what the function captured was asked for a variable that is nil for ever
    this.fitting.clear();
    this.compared = []; // components of unknown values that are compared with large numbers, see keys.js
    this.facts.clear(); // about the results of calls: id of the call -> Fact
    this.ntemp = 0; this.ncall = 0; this.nsample = 0; this.nobj = 0; this.depth = 0; this.helper = null;
    this.unit = this.root; this.E = this.rootE; this.varargs = this.args;
    if (!node || !node.base) return; // the entry sets itself up, see Explorer.enter
    const st = node.state, per = this.root.persistent;
    this.R = st.R.slice(); this.U = st.U; this.C = st.C; this.H = st.H; this.ownH = 0;
    for (let j = 0; j < per.length; j++) {
      const i = per[j], v = st.S[j], p = this.self[i];
      this.D[i] = st.D[j];
      if (!(v instanceof Abs)) { this.E[i] = v; this.P[i] = p; continue; }
      if (v instanceof Dyn) { this.E[i] = new Dyn(v.e, v.i); this.P[i] = this.softSelf[i]; continue; }
      this.E[i] = v instanceof Lost ? this.lost[i] : v instanceof VTab && !v.frozen ? cloneTab(v, p) : v;
      this.P[i] = p;
    }
    if (head && head.fetch) this.P[head.fetch.pc] = null; // part of the node's name
    this.setOpenLists();
  }

  setOpenLists() {
    for (const i of this.root.openSlots) { this.E[i] = this.open; this.P[i] = null; }
    for (const i of this.root.openOuter) if (this.fn.frame[i] !== undefined || i >= this.root.free.length) { this.E[i] = this.openLists; this.P[i] = null; }
  }

  // counts rounds of loops; with a value that came out wrong, a state machine inside an instruction would never end
  tick() {
    if ((++this.steps & 1023) !== 0) return;
    this.w.checkTime(this);
    if (this.steps - this.began > MAX_STEPS) throw new PEError('endless loop inside an instruction');
  }

  // VM tables and buffers written by the instruction (self-modifying code) are restored before anything else runs, see Explorer.moveTo
  rollback() { Machine.undo(this.undo); }
  static undo(log) {
    for (let i = log.length - 1; i >= 0; i--) { const u = log[i]; if (u.bytes) putBytes(u.o.u8, u.k, u.bytes); else u.o.set(u.k, u.old); }
  }
  static redo(log) { for (const u of log) { if (u.bytes) putBytes(u.o.u8, u.k, u.now); else u.o.set(u.k, u.v); } }

  // ---- provenance ----
  // `reads` logs the state components a value is computed from. Components whose content is not known are logged in "soft" form: they do not
  // matter for a value that is known in spite of them, but when the interpreter cannot go on without the result they are the ones to blame.

  note(p) { const r = this.reads; for (let i = 0; i < p.length; i++) r.push(p[i]); }
  // a component written earlier in this node stands for whatever that value was computed from
  noteComp(c) {
    for (let i = this.wl.length - 1; i >= 0; i--) if (this.wl[i][0] === c) { const d = this.wl[i][1]; if (d) this.note(d); return; }
    this.reads.push(c);
  }
  noteSoft(c) {
    for (let i = this.wl.length - 1; i >= 0; i--) if (this.wl[i][0] === c) { const d = this.wl[i][1]; if (d) this.note(d.map(soft)); return; }
    this.reads.push(soft(c));
  }
  control(r0) { for (let i = r0; i < this.reads.length; i++) if (!isSoft(this.reads[i])) this.uses.add(this.reads[i]); }
  since(r0, n = this.reads.length) {
    if (n <= r0) return null;
    if (n === r0 + 1) return [this.reads[r0]];
    if (n - r0 > FEW_READS) return [...new Set(this.reads.slice(r0, n))];
    const { reads } = this, found = [reads[r0]];
    for (let i = r0 + 1; i < n; i++) if (!found.includes(reads[i])) found.push(reads[i]);
    return found;
  }
  // how many steps a number or string is away from constants of the bytecode: tells loop counters from state variables.
  // An unknown value has the depth of what it was computed from: total = total + x is a counter as well.
  stepsOf(deps, unknown) {
    if (!deps) return 0;
    let d = 0;
    for (let c of deps) {
      if (isSoft(c)) { if (!unknown) continue; c = firm(c); }
      if (typeof c === 'string') { const [h, k] = this.heapComps.get(c), o = this.H && this.H.get(h); if (o && o.steps) d = Math.max(d, o.steps.get(k) || 0); continue; }
      if (c >= UPV) continue;
      if (c >= SLOT) { d = Math.max(d, this.D[c - SLOT]); continue; }
      const ch = this.R[c >> 4];
      if (ch !== undefined) d = Math.max(d, ch[CH + (c & 15)]);
    }
    return unknown ? d : d + 1;
  }
  lostUse(v) {
    if (!v.p) throw new PEError('lost value');
    for (const c of v.p) if (!isSoft(c)) this.misses(c);
    throw LOSTREAD;
  }
  // The interpreter needs component c, but it got lost where paths met. `insists`: that has happened to the end, see isMissing in explore.js.
  misses(c) { this.uses.add(c); if (this.insists) this.blame.add(c); }

  // ---- interpreter locals ----

  // the value comes from the reads r0 .. r1 of the log
  setSlot(i, v, r0, r1 = this.reads.length) {
    if (this.E === this.rootE) {
      if (i === this.unit.regSlot) { if (!(v instanceof RegFile)) this.E[i] = this.regFile; return; }
      // Some builds use a local again when nothing reads it any more: until the list of open registers exists, its local may hold the arguments.
      const filled = v instanceof VTab && (v.tail !== null || v.m.size > 0);
      if (!filled && this.unit.openSlots.has(i)) { this.E[i] = this.open; return; }
      if (!filled && this.unit.openOuter.has(i)) { this.E[i] = this.openLists; return; }
    }
    if (v instanceof Dyn) {
      if (v.e.n > MAX_SIZE) v = new Dyn(this.save(v.e), v.i);
      else if (this.places.has(v.e)) v = new Dyn(this.places.get(v.e), v.i);
      if (!fixed(v.e)) this.pend.push(this.E, i);
    }
    this.E[i] = v; this.P[i] = this.since(r0, r1);
    if (this.spent <= r0 && r0 < r1) this.passed.push(r0, r1);
  }
  // Counter of a numeric for loop: always a variable of the residual program, never a known number. Otherwise every loop would be unrolled.
  setCounter(i, v, r0, r1) {
    if (!V.isNumber(v) && !(v instanceof Dyn)) { this.setSlot(i, v, r0, r1); return; }
    // the counter of the enclosing loop comes back from the stack: it never left its variable, the inner loop used another name
    const info = TRUTHY.withFact(v instanceof Dyn ? v.i && v.i.f : facts.constant(v));
    this.E[i] = v instanceof Dyn && isVarOf(i, v.e) ? new Dyn(v.e, info) : this.assignVar(i, v, info);
    this.P[i] = null;
  }
  assignVar(i, v, info) {
    const e = this.toE(v), n = this.varName(i);
    if (!(e.t === 'var' && e.n === n.n)) this.assignPlace(n, e, info);
    return new Dyn(n, info);
  }
  // what enclosing loops saved: all values in tables that interpreter locals hold
  eachSaved(f) {
    const seen = new Set();
    const walk = t => {
      if (seen.has(t)) return;
      seen.add(t);
      for (const v of t.m.values()) if (v instanceof VTab) walk(v); else f(v);
    };
    for (const s of this.root.persistent) if (this.rootE[s] instanceof VTab) walk(this.rootE[s]);
  }
  // Residual variable of local i. Values that enclosing loops saved on their stack live in variables of the same name: a suffix keeps them apart.
  varName(i) {
    const base = 'v' + i, used = new Set();
    this.eachSaved(v => { if (v instanceof Dyn && v.e.t === 'var') used.add(v.e.n); });
    if (!used.has(base)) return { t: 'var', n: base };
    let k = 1;
    while (used.has(base + '_' + k)) k++;
    return { t: 'var', n: base + '_' + k };
  }
  // Name for the driver of a new generic for loop: one that no enclosing loop uses.
  iterName() {
    const used = new Set(), add = v => { if (v instanceof GenIter) used.add(v.d); };
    this.eachSaved(add);
    for (const s of this.root.persistent) add(this.rootE[s]);
    for (const c of this.R) if (c) for (let j = 0; j < CH; j++) add(c[j]); // older versions keep the driver in a register
    let k = 0;
    while (used.has('g' + k)) k++;
    return 'g' + k;
  }
  temp() { return { t: 'var', n: `t${this.id}_${this.ntemp++}` }; }
  callId() { return `${this.id}_${this.ncall++}`; }

  emit(s) {
    if (this.late) this.bindLate();
    this.out.push(s); this.spent = this.reads.length;
    if (this.C && (s.t === 'set' ? s.d.t === 'up' || s.d.t === 'global' : s.t !== 'close')) this.expose();
  }

  // ---- registers ----

  peek(k) { const c = this.R[k >> 4]; return c === undefined ? undefined : c[k & 15]; }
  poke(k, v, d) {
    const i = k >> 4;
    let c = this.R[i];
    if (this.own[i] !== this.run) { this.R[i] = c = c === undefined ? newChunk() : copyChunk(c); this.own[i] = this.run; }
    c[k & 15] = v; c[CH + (k & 15)] = d || 0;
  }
  index(k) {
    if (k instanceof Lost) this.lostUse(k);
    k = V.plainKey(this.certain(k));
    if (typeof k !== 'number' || k < 0 || k >= SLOT || k !== Math.floor(k)) throw k instanceof Dyn ? new CtlDyn('register index', k.e) : new PEError('register ' + String(k));
    return k;
  }
  getReg(k) {
    this.index(k);
    const v = this.peek(k);
    if (this.sealed && this.sealed.has(k) && (v === UNK || v instanceof Info) && !this.wl.some(w => w[0] === k)) return new Sealed(reg(k), reg(k));
    if (v === UNK) { this.noteSoft(k); return new Dyn(reg(k), null); }
    this.rd.push(k);
    if (v instanceof Info) {
      if (v.h || v.c || v.m || this.strict) this.noteComp(k); else this.noteSoft(k);
      return new Dyn(reg(k), v);
    }
    if (v === LOST) { this.misses(k); throw LOSTREAD; }
    if ((v !== undefined && typeof v !== 'boolean') || this.strict) this.noteComp(k);
    if (v instanceof OpenRegs) return this.tailGet(v.tail, 1);
    if (v === undefined || typeof v === 'number' || typeof v === 'string') this.cameFrom(v, k);
    return v instanceof VTab ? this.homed(v, k) : v;
  }

  // ---- where constants come from ----
  // `local LIMIT = 50 ... if x > LIMIT`: the evaluator puts 50 where the source read a variable. The constants an instruction writes into the
  // residual program say where it read them: `r` register, `up` number of the captured value. constants.js decides which ones had a name.

  cameFrom(v, place) {
    if (this.origins === null) this.origins = new Map();
    else if (this.origins.has(v) && this.origins.get(v) !== place) (this.several || (this.several = new Set())).add(v);
    this.origins.set(v, place);
  }
  constant(e, v) {
    if (this.origins === null || (this.several !== null && this.several.has(v))) return e;
    const from = this.origins.get(v);
    if (from >= 0) e.r = from; else if (from < 0) e.up = -from;
    return e;
  }
  forgetOrigin(k) { for (const [v, from] of this.origins) if (from === k) this.origins.delete(v); }

  setReg(k, v, r0) {
    if (v instanceof Dyn && v.i && v.i.f === facts.NOT_TIMED) { this.decided = true; v = false; }
    this.index(k);
    if (this.late) this.bindLate();
    if (v instanceof Sealed) v = new Dyn(v.e);
    if (this.C && this.C.has(k)) truths.note(this, k, v);
    if (this.origins !== null) this.forgetOrigin(k);
    if (!(v instanceof Abs)) {
      const deps = this.since(r0);
      this.flushReg(k); this.poke(k, v, counts(v) ? this.stepsOf(deps) : 0); this.wl.push([k, deps]);
      this.emit({ t: 'set', d: reg(k), e: this.toE(v) });
      if (typeof v === 'number' && this.C && this.C.has(k)) keys.assigned(this, k, v);
      return;
    }
    if (v instanceof VClosure && !v.made) { this.setLate(k, v); return; }
    if (v instanceof VClosure) { v = this.closure(v); if (v.i && v.i.c) v.i.c.home = [this.fn, k]; }
    if (v instanceof LinLen) v = new Dyn(this.toE(v), COUNT);
    if (v instanceof Lost) this.lostUse(v);
    if (v instanceof VTab) { this.setTable(k, v, r0); return; }
    if (!(v instanceof Dyn)) { // object of the interpreter: only this evaluator knows it
      if (v instanceof RegFile) this.fn.guarded = true;
      this.flushReg(k); this.poke(k, v); this.wl.push([k, this.since(r0)]);
      return;
    }
    if (v.e.t === 'reg' && v.e.i === k) return;
    const i = v.i || (truthOf(v.e) ? TRUTHY : UNK), deps = this.since(r0);
    this.assignPlace(reg(k), v.e, i === UNK ? null : i);
    this.poke(k, i, this.stepsOf(deps, true)); this.wl.push([k, deps]);
  }

  // Tables in registers. A constructor of the program becomes a tracked table. A list with an open end (`{...}`, table.pack) stays an
  // interpreter table that knows the register it is in (`home`): instructions that unpack it use the values, all others the register.
  setTable(k, v, r0) {
    const e = this.toE(v), list = v.pack || !!v.tail;
    if (list) this.fixTab(v);
    const h = list ? undefined : this.newObject(null, v, r0);
    if (list) this.escape(v); // the values are in a real table now
    this.flushReg(k);
    if (list) { const t = cloneTab(v, null); t.id = v.id; this.poke(k, t); } else this.poke(k, new Info(true, h));
    this.wl.push([k, list ? this.since(r0) : null]);
    this.emit({ t: 'set', d: reg(k), e });
    if (!list) this.nowInRegister(v, k);
  }
  // The new table v is in register k now. Interpreter locals and tables that hold it as well mean the one in the register from here on:
  // `local t = {} R[a] = t t[1] = x` stores into the register's table.
  nowInRegister(v, k) {
    const seen = new Set(), now = new Dyn(reg(k), this.peek(k)), inside = t => {
      if (t.frozen || seen.has(t)) return;
      seen.add(t);
      for (const [q, x] of t.m) if (x === v) { t.m.set(q, now); this.pend.push(t.m, q); } else if (x instanceof VTab) inside(x);
    };
    for (const E of this.E === this.rootE ? [this.E] : [this.E, this.rootE]) {
      for (let i = 0; i < E.length; i++) if (E[i] === v) { E[i] = now; this.pend.push(E, i); } else if (E[i] instanceof VTab) inside(E[i]);
    }
  }
  homed(v, k) {
    const t = cloneTab(v, [k]);
    t.id = v.id; t.home = k; t.at = v;
    return t;
  }
  // register that holds the list v, or -1
  homeOf(v) { return v.home !== undefined && this.peek(v.home) === v.at ? v.home : -1; }
  // write to a list in a register: all registers that hold it see the change
  putList(o, k, v, r0) {
    const [oe, ke, ve] = this.once([this.toE(o), this.toE(k), this.toE(v)]), known = isStatic(k), deps = this.since(r0);
    this.flushHeap(); this.escape(v); this.emit({ t: 'setidx', o: oe, k: ke, v: ve });
    if (known) { o.set(k, v); if (k === 'n') o.counted = true; this.fixTab(o); }
    for (const r of this.holdersOf(o)) {
      const t = known ? cloneTab(o, null) : TRUTHY;
      if (known) { t.id = o.id; if (o.home === r) o.at = t; }
      this.poke(r, t); this.wl.push([r, deps]);
    }
  }
  // registers that hold the list o
  holdersOf(o) {
    const found = [];
    this.R.forEach((c, i) => { for (let j = 0; c && j < CH; j++) if (c[j] instanceof VTab && c[j].id === o.id) found.push(i * CH + j); });
    return found;
  }
  // The interpreter moved the values of a list with an open end. In the program that is a new list for all registers that hold it.
  rewriteList(o) {
    const first = this.homeOf(o);
    if (first < 0) return;
    this.fixTab(o);
    const e = this.tableE(o), holders = this.holdersOf(o);
    this.flushHeap();
    for (const r of [first, ...holders.filter(x => x !== first)]) {
      const t = cloneTab(o, null);
      t.id = o.id; if (r === first) o.at = t;
      this.flushReg(r);
      this.poke(r, t); this.wl.push([r, []]);
      this.emit({ t: 'set', d: reg(r), e: r === first ? e : reg(first) });
    }
  }

  // Some handlers store a new closure in its register and fill its list of upvalues afterwards (a recursive function needs itself). The function
  // is bound when the instruction goes on with something else: the next statement, a branch, the end.
  setLate(k, v) {
    this.flushReg(k); this.poke(k, TRUTHY); this.wl.push([k, null]);
    const s = { t: 'set', d: reg(k), e: NIL };
    this.emit(s);
    this.late = { k, v, s };
  }
  bindLate() {
    const { k, v, s } = this.late;
    this.late = null;
    this.out.pop(); // what the closure needs comes first
    const { e, i } = this.closure(v);
    if (e.t !== 'closure') { // an encrypted function: register k holds it already, or a call that was just emitted returns it
      if (e.t !== 'reg' || e.i !== k) { s.e = e; this.emit(s); }
      this.poke(k, i);
      return;
    }
    i.c.home = [this.fn, k];
    [s.e] = this.once([e], true);
    this.emit(s); this.poke(k, i);
    // Register k read behind the assignment is the function itself: it holds the variable it is assigned to. Its copy does not change when the
    // register is used for something else later, so the register gets another variable then.
    let recursive = false;
    for (const u of s.e.ups) if (u.kind === 'val' && u.e.t === 'reg' && u.e.i === k) { delete u.e; u.kind = 'reg'; u.r = k; recursive = true; }
    if (!recursive) return;
    if (this.C && this.C.has(k)) this.flag(k, 4); else this.closeReg(k);
  }

  // the instruction ended early
  settle() {
    if (!this.late) return;
    try { this.bindLate(); } catch (e) { if (!(e instanceof Error) && !e.control) throw e; }
  }

  // Interpreter tables that outlive the instruction must not refer to registers or to values that change. The list of captured values belongs
  // to the function, all its nodes read it, and nothing in it changes.
  fixTab(t, seen = new Set()) {
    if (t.frozen || seen.has(t)) return;
    seen.add(t);
    for (const [k, v] of t.m) {
      if (v instanceof VTab) this.fixTab(v, seen);
      else if (v instanceof VClosure) t.m.set(k, this.closure(v));
      else if (v instanceof Sealed) t.m.set(k, new Dyn(v.e));
      else if (v instanceof Dyn && !fixed(v.e) && v.e.t !== 'var') t.m.set(k, new Dyn(this.save(v.e), v.i));
    }
  }

  // ---- upvalues ----

  upComp(i) {
    let j = this.upIds.get(i);
    if (j === undefined) { j = this.upKeys.length; this.upIds.set(i, j); this.upKeys.push(i); }
    return j;
  }
  getUp(i, off) {
    off = V.plainKey(off);
    if (typeof off !== 'number') throw new PEError('upvalue offset');
    i += off;
    const j = this.upComp(i), v = j < this.U.length ? this.U[j] : UNK, e = { t: 'up', i, off: 0 };
    if (v instanceof Info) {
      if (v.h || v.c || v.m) this.noteComp(UPV + j); else this.noteSoft(UPV + j);
      return new Dyn(e, v !== UNK ? v : this.fn.solid.has(UPV + i) ? TRUTHY : null);
    }
    if ((v !== undefined && typeof v !== 'boolean') || this.strict) this.noteComp(UPV + j);
    return v;
  }
  setUp(i, off, v, r0) {
    off = V.plainKey(off);
    if (typeof off !== 'number') throw new PEError('upvalue offset');
    i += off;
    if (constants.holdsAlready(this, i, v)) return;
    this.upWrites.add(i); truths.note(this, UPV + i, v);
    const j = this.upComp(i), U = this.U.slice(), [e] = this.once([this.toE(v)]);
    while (U.length <= j) U.push(UNK);
    this.escape(v); this.flushHeap();
    U[j] = isStatic(v) ? v : v instanceof Dyn && v.i ? new Info(v.i.truth, undefined, v.i.s, v.i.c) : UNK;
    this.U = U; this.wl.push([UPV + j, this.since(r0)]);
    this.emit({ t: 'set', d: { t: 'up', i, off: 0 }, e });
  }

  // ---- what the function is given from outside, see keys.js ----

  /** Upvalues at the entry: unknown, except for the ones that are known to hold a constant. */
  givenUps() {
    const U = [];
    for (const [c, v] of this.fn.given) {
      if (c >= ARG) continue;
      const j = this.upComp(c - UPV);
      while (U.length <= j) U.push(UNK);
      U[j] = v;
    }
    return U;
  }
  arg(i) {
    const v = this.fn.given.get(ARG + i);
    if (v !== undefined) return v;
    this.reads.push(soft(ARG + i));
    return new Dyn({ t: 'param', i });
  }

  // ---- tracked tables ----

  heapWritable() { if (this.ownH !== this.run) { this.H = new Map(this.H || []); this.ownH = this.run; } return this.H; }
  tracked(v) { const h = nameOf(v); return h && this.H ? this.H.get(h) : undefined; }

  // Objects are named after the instruction that creates them. In a loop the same instruction may have made one before, and there may still be
  // references to it: until the instruction ends the new object goes by a name of its own, see nameObjects.
  newObject(cls, vtab, r0) {
    const h = `${this.id}.${this.nobj++}${NEW}`, f = new Map(), steps = new Map();
    if (vtab) {
      if (vtab.tail) { this.escape(vtab); return undefined; }
      const deps = this.since(r0);
      for (const [k, v] of vtab.m) {
        f.set(k, this.fieldInfo(v));
        if (deps && counts(v)) steps.set(k, this.stepsOf(deps));
        this.wl.push([this.heapComp(h, k), deps]);
      }
    }
    const H = this.heapWritable();
    if (H.size >= MAX_OBJECTS) this.drop(H.keys().next().value);
    const o = new Obj(cls, f, cls === null, steps.size ? steps : null);
    if (o.full) { const n = o.count(); f.set(LENGTH, n === undefined ? UNK : n); if (vtab) this.wl.push([this.heapComp(h, LENGTH), this.since(r0)]); }
    H.set(h, o);
    return h;
  }
  // The instruction ends and its objects take their lasting names. What an earlier run of it made is not followed any longer; if something still
  // refers to such an older object, everything that one leads to is given up as well.
  nameObjects() {
    const lasting = new Map(), older = new Set(), found = new Set();
    for (let i = 0; i < this.nobj; i++) { const h = `${this.id}.${i}`; lasting.set(h + NEW, h); older.add(h); }
    const rename = i => {
      if (!lasting.has(i.h) && !older.has(i.h)) return i;
      if (older.has(i.h)) found.add(i.h);
      return new Info(i.truth, lasting.get(i.h), i.s, i.c, i.m, i.f);
    };
    for (let i = 0; i < this.R.length * CH; i++) {
      const v = this.peek(i), w = mapInfo(v, rename);
      if (w !== v) this.poke(i, w, this.R[i >> 4][CH + (i & 15)]);
    }
    const inside = new Set(), renameIn = t => { // in place, `pend` refers to these tables
      if (t.frozen || inside.has(t)) return;
      inside.add(t);
      for (const [k, v] of t.m) if (v instanceof VTab) renameIn(v); else t.m.set(k, mapInfo(v, rename));
    };
    for (const i of this.root.persistent) { const v = this.rootE[i]; if (v instanceof VTab) renameIn(v); else this.rootE[i] = mapInfo(v, rename); }
    const H = this.heapWritable(), renamed = new Map();
    for (const [h, o] of H) if (!older.has(h)) renamed.set(h, o.map(v => mapInfo(v, rename)));
    for (const h of found) giveUpObject(H, h);
    for (const h of older) H.delete(h);
    this.H = new Map();
    for (const h of H.keys()) this.H.set(lasting.get(h) || h, renamed.get(h));
    this.wl = this.wl.filter(w => {
      if (typeof w[0] !== 'string') return true;
      const [h, k] = this.heapComps.get(w[0]);
      if (lasting.has(h)) w[0] = this.heapComp(lasting.get(h), k);
      return !older.has(h);
    });
  }
  fieldInfo(v) { if (isStatic(v)) return v; if (v instanceof Dyn) return v.i || UNK; this.escape(v); return UNK; }
  drop(h) { if (this.H && this.H.has(h)) giveUpObject(this.heapWritable(), h); }
  // the value becomes visible to code that is not followed
  escape(v) {
    if (v instanceof VTab) { for (const x of v.m.values()) if (x !== v) this.escape(x); return; }
    const h = nameOf(v);
    if (h) this.drop(h);
  }
  heapComp(h, k) {
    let of = this.fieldComps.get(h);
    if (!of) this.fieldComps.set(h, of = new Map());
    let c = of.get(k);
    if (!c) {
      of.set(k, c = `h|${h}|${typeof k}|${typeof k === 'object' || typeof k === 'function' ? oid(k) : k}`);
      this.heapComps.set(c, [h, k]);
    }
    return c;
  }
  // Something depends on the content of a field. A field of an object that this instruction creates has no past beyond the write log.
  noteField(h, k) {
    const c = this.heapComp(h, k);
    if (h.endsWith(NEW) && !this.wl.some(w => w[0] === c)) return;
    if (this.H.get(h).f.get(k) === UNK) this.noteSoft(c); else this.noteComp(c);
  }
  setField(h, k, v, r0) {
    const o = this.H && this.H.get(h);
    if (!o) return; // given up in the middle of a long list
    if (o.f.size > MAX_FIELDS && !o.f.has(k)) { this.drop(h); this.escape(v); return; }
    const deps = this.since(r0), steps = this.stepsOf(deps), before = o.f.get(LENGTH);
    let next = o.with(k, this.fieldInfo(v), counts(v) ? steps : 0);
    const n = next.lengthAfter(k);
    this.wl.push([this.heapComp(h, k), deps]);
    if (n !== before) {
      this.noteField(h, LENGTH);
      next = next.with(LENGTH, n, typeof n === 'number' ? steps : 0);
      this.wl.push([this.heapComp(h, LENGTH), this.since(r0)]);
    }
    this.heapWritable().set(h, next);
  }
  // length of a tracked table when it is certain
  lengthOf(h) {
    const o = this.H && this.H.get(h);
    if (!o || !o.f.has(LENGTH)) return undefined;
    this.noteField(h, LENGTH);
    const n = o.f.get(LENGTH);
    return typeof n === 'number' ? n : undefined;
  }

  // ---- reading and writing tables ----

  get(o, k) {
    if (this.floats) k = V.plainKey(k);
    if (o instanceof Abs) return this.getAbs(o, k);
    if (k instanceof Lost) this.lostUse(k);
    if (o instanceof LuaTable) {
      if (this.w.hostTables.has(o)) return host.libraryField(this, o, k);
      if (k instanceof Abs) return this.lookup(o, k);
      const v = o.meta === null ? o.get(k) : this.w.field(o, k, this.node.base);
      return typeof v === 'object' ? this.w.own(v) : v;
    }
    if (o instanceof RT.Ctor) {
      const v = isStatic(k) ? host.field(o, k) : undefined;
      return v !== undefined ? v : new Dyn(V.index(this.toE(o), this.toE(k)));
    }
    if (typeof o === 'string' && isStatic(k)) {
      const v = this.w.exec.index(o, k);
      // The script may add it to the library, and if it does not, the error should say what is missing. In code that was decrypted with a wrong key
      // texts are asked for anything: that has to fail, it is how such a key is found out.
      const isKnown = v !== undefined || (this.w.keyed && !this.w.assigned.has(`string.${String(k)}`));
      return isKnown ? v : new Dyn(V.index(this.toE(o), this.toE(k)));
    }
    if (o === undefined || typeof o === 'number' || typeof o === 'boolean' || typeof o === 'function') {
      const error = new LuaError(`attempt to index ${RT.type(o)} with ${String(isStatic(k) ? k : '?')}`);
      this.fails(error, [o], () => V.index(this.toE(o), this.toE(k)));
    }
    return new Dyn(V.index(this.toE(o), this.toE(k)));
  }
  // a table of the VM read with an unknown key: the protection code does that in its hashes
  lookup(o, k) { return new Dyn(V.index({ t: 'object', o }, this.toE(k))); }

  getAbs(o, k) {
    if (k instanceof EachPos) return this.eachGet(o, k);
    if (o instanceof Dyn) {
      this.outlived(o);
      const h = nameOf(o), obj = this.tracked(o), at = this.certain(k);
      if (at instanceof Abs) { // any of the objects in the table may come out
        if (obj) for (const v of obj.f.values()) this.escape(v);
        return new Dyn(V.index(o.e, this.toE(k)));
      }
      if (obj) {
        if (obj.f.has(at)) {
          const v = obj.f.get(at);
          this.noteField(h, at);
          if (!(v instanceof Info)) return v;
          return new Dyn(V.index(o.e, this.toE(k)), v === UNK ? null : v);
        }
        if (obj.full) { this.noteField(h, at); return undefined; }
        const m = objects.method(obj.cls, at);
        if (m) return new Dyn(V.index(o.e, this.toE(k)), new Info(true, undefined, undefined, undefined, m));
      }
      return new Dyn(V.index(o.e, this.toE(k)));
    }
    if (o instanceof RegFile) return this.getReg(k);
    if (o instanceof VTab) {
      if (k === 'n' && o.tail) return new LinLen(o.tail, o.shift);
      if (k instanceof Lost) this.lostUse(k);
      if (this.homeOf(o) < 0) k = this.certain(k);
      if (k instanceof Abs) {
        if (this.homeOf(o) >= 0) return new Dyn(V.index(this.toE(o), this.toE(k)));
        throw new CtlDyn('index of an interpreter table', this.toE(k));
      }
      if (o.tail && typeof k === 'number' && k > o.shift) return this.tailGet(o.tail, k - o.shift);
      const v = o.m.get(k);
      if (o.frozen && v === undefined) this.isNilCaptured = true;
      if (o.frozen && o.origins !== null && o.origins.has(k)) this.cameFrom(v, -o.origins.get(k));
      // What a built-in function made of unknown arguments depends on them, also when the interpreter moves it from a list to the registers.
      // Only a key is ever followed that far: bit32.bxor(key, 4049128260) can be a call that the protection put into the program.
      const from = v instanceof Dyn && v.e.t === 'res' ? this.madeFrom.get(v.e.id) : undefined;
      if (from) for (const c of from) this.reads.push(soft(c));
      return v;
    }
    if (o instanceof UpRange) return this.getUp(o.i, k);
    if (o instanceof Sealed) return new Sealed(o.whole, V.index(o.e, this.toE(k)));
    if (o instanceof OpenList) { if (k instanceof Lost) this.lostUse(k); return this.C && this.C.get(k) & 2 ? new Cell(k, true) : undefined; }
    if (o instanceof Cell) { const [kt, ki] = this.cellKeys; return k === kt ? this.regFile : k === ki ? o.r : undefined; }
    if (o instanceof Lost) this.lostUse(o);
    throw new PEError('index into ' + o.constructor.name);
  }

  put(o, k, v, r0) {
    if (this.floats) k = V.plainKey(k);
    if (k instanceof EachPos || v instanceof EachVal) { this.eachPut(o, k, v, r0); return; }
    if (o instanceof RegFile) { this.setReg(k, v, r0); return; }
    if (o instanceof LuaTable) {
      if (!this.w.hostTables.has(o)) { this.patch(o, k, v, r0); return; }
      if (o.isEnv && host.isName(k)) { this.setGlobal(k, v); return; }
      if (isStatic(k)) this.w.assigns(`${this.w.hostTables.get(o)}.${String(k)}`, o.get(k));
    }
    if (o instanceof VTab) {
      if (k instanceof Lost) this.lostUse(k);
      if (this.homeOf(o) >= 0) { this.putList(o, k, v, r0); return; }
      k = this.certain(k);
      if (k instanceof Abs) throw new CtlDyn('key of an interpreter table', this.toE(k));
      if (o.frozen || o.bound) throw new PEError('write to a captured interpreter table');
      if (k === 'n' && v instanceof LinLen) { o.counted = true; return; }
      this.keep(o, k, v);
      return;
    }
    if (o instanceof UpRange) { this.setUp(o.i, k, v, r0); return; }
    if (o instanceof Cell) { if (o.open && k === this.cellKeys[0]) { this.closeReg(o.r); o.open = false; } return; }
    if (o instanceof OpenList) { if (v instanceof VTab) this.openReg(k, v); return; }
    if (o instanceof Lost) this.lostUse(o);
    if (o instanceof Abs && !(o instanceof Dyn)) throw new PEError('store into ' + o.constructor.name);
    if (!(o instanceof Dyn) && !(o instanceof LuaTable)) this.fails(new LuaError('attempt to index ' + RT.type(o)), [o], () => this.storesNowhere(o, k, v));
    const [oe, ke, ve] = this.once([this.toE(o), this.toE(k), this.toE(v)]), h = o instanceof Dyn && o.i ? o.i.h : null, at = this.certain(k);
    this.flushHeap();
    if (h && this.H && this.H.has(h) && isStatic(at)) { this.setField(h, at, v, r0); this.emit({ t: 'setidx', o: oe, k: ke, v: ve }); return; }
    this.escape(v); if (h) this.escape(o);
    this.flushCaptured(true); this.clobber(true); // __newindex, events of the engine
    this.emit({ t: 'setidx', o: oe, k: ke, v: ve });
  }
  // `nil.x = 1`: the values are computed, then the statement fails
  storesNowhere(o, k, v) {
    const [oe, ke, ve] = this.once([this.toE(o), this.toE(k), this.toE(v)]);
    this.emit({ t: 'setidx', o: oe, k: ke, v: ve });
    throw STOP;
  }
  // write to a table of the VM: patched code, decoded constants, caches
  patch(o, k, v, r0) {
    if (k instanceof Lost) this.lostUse(k);
    if (v instanceof Lost) this.lostUse(v);
    if (k instanceof Dyn && this.isCode(o)) { this.emit(this.crash()); throw STOP; }
    if (k instanceof Abs) throw new CtlDyn('key of an interpreter table', this.toE(k));
    if (v instanceof VClosure) v = this.closure(v);
    if (v instanceof VTab && this.isCode(o)) v = plainTable(v) || v; // an instruction is replaced by another one: `CODE[pc] = {[1] = 60, ...}`
    if (v instanceof Dyn && v.i && v.i.c) v = this.hook(o, k, v);
    const old = o.get(k);
    if (old === v) return;
    if (v instanceof VTab && (old instanceof LuaTable || this.isCode(o))) v = this.record(v);
    // records of the VM serve as argument lists for a moment: what is not known does not survive the instruction
    if (V.isNumber(old)) v = this.certain(v);
    const passing = v instanceof Abs && !(v instanceof Dyn && v.i && v.i.c);
    if (passing && V.isNumber(old)) throw new CtlDyn('decrypted code', this.toE(v));
    this.undo.push({ o, k, old, v, passing }); this.spent = this.reads.length;
    if (v instanceof Abs) { o.set(k, v); return; }
    this.patched = true;
    // decryption with a key out of a register; the crash macro, which has the table itself in a register, does not count
    if (V.isNumber(v) && !this.w.keyed && !this.isInRegister(o)) this.w.keyed = this.reads.slice(r0).some(c => !isSoft(c));
    if (o.meta === null) o.set(k, v); else this.w.exec.store(o, k, v);
  }
  // An instruction that is a table of its own is patched by putting another table in its place: once everything in it is known, it is a real one.
  record(v) {
    const t = new LuaTable();
    if (v.tail) return v;
    for (const [k, x] of v.m) {
      const y = x instanceof VTab ? this.record(x) : x;
      if (y instanceof Abs) return v;
      t.set(k, y);
    }
    v.bound = true; // the copy would not notice later changes
    return t;
  }
  // The macro LPH_CRASH() puts the code array into a register and overwrites it in a loop; nothing behind it runs. In some builds the loop
  // fails before its first round, because its counter was used as a temporary register.
  crash() { return { t: 'call', e: { t: 'call', f: { t: 'global', v: 'LPH_CRASH' }, a: [] } }; }
  isCode(o) { return this.root.heads.some(h => h.fetch && this.rootE[h.fetch.ops] === o); }
  get crashing() { return this.R.some(c => c && c.some(v => v instanceof LuaTable && this.isCode(v))); }
  isInRegister(o) { return this.R.some(c => c && c.includes(o)); }
  // The protection code hands one of its functions to the interpreter (crash handler, replacement of a helper).
  hook(o, k, v) {
    const n = { t: 'global', v: `__vm${oid(o)}_${String(k)}` }, [e] = this.once([v.e], true);
    this.emit({ t: 'set', d: n, e });
    return new Dyn(n, new Info(true, undefined, undefined, v.i.c));
  }
  // write to a buffer of the VM
  patchBuffer(b, from, n, write) {
    const bytes = getBytes(b.u8, from, n);
    write();
    this.undo.push({ o: b, k: from, bytes, now: getBytes(b.u8, from, n) }); this.patched = true;
  }

  global(n) {
    // since 5.2 the table of the globals is a variable of its own; a host with getfenv() only knows it as an ordinary name
    if (n === '_ENV' && this.w.R.style.version > 5.1) return this.w.env;
    const v = this.w.builtin(n, this.w.g[n]);
    return v === undefined ? new Dyn({ t: 'global', v: n }) : v;
  }
  setGlobal(n, v) {
    this.w.assigns(n, this.w.g[n]);
    const [e] = this.once([this.toE(v)]);
    this.escape(v); this.flushHeap(); this.emit({ t: 'set', d: { t: 'global', v: n }, e });
  }

  // ---- captured registers ----

  flag(r, f) {
    const c = this.C ? this.C.get(r) || 0 : 0;
    if ((c | f) === c) return;
    this.C = new Map(this.C || []); this.C.set(r, c | f);
  }
  // A value went to a place outside of the registers. From now on code that is not followed can call the closures made so far.
  expose() { for (const r of this.C.keys()) this.flag(r, OUTSIDE); }
  // open[r] = {registers, r}: the interpreter remembers that a closure refers to register r
  openReg(r, cell) {
    for (const [k, x] of cell.m) if (x instanceof RegFile) for (const [q, y] of cell.m) if (q !== k && y === r) this.cellKeys = [k, q];
    this.flag(r, 2);
  }
  closeReg(r) {
    if (this.C && this.C.has(r)) {
      this.escape(this.peek(r)); // from now on only the closures know that they can reach it
      this.partFrom(r);
    }
    this.emit({ t: 'close', i: r });
    if (this.C && this.C.has(r)) { this.C = new Map(this.C); this.C.delete(r); }
  }

  // Closures that assign register r keep the variable it held until now: nobody may take the register for what they assign, see concrete.js.
  partFrom(r) {
    for (let k = 0; k < this.R.length * CH; k++) {
      const v = this.peek(k), clo = v instanceof Info ? v.c : null;
      if (!clo || !clo.home || !clo.ups.some((u, i) => u.kind === 'reg' && u.r === r && clo.fn.writes(i + 1))) continue;
      this.poke(k, new Info(v.truth, v.h, v.s, clo.away(), v.m, v.f), this.R[k >> 4][CH + (k & 15)]);
    }
  }

  // ---- truth and branches ----

  truth(v) {
    if (v instanceof Dyn) {
      if (v.i && v.i.truth !== undefined) { this.decided = true; return v.i.truth; }
      const t = truthOf(v.e);
      return t === undefined ? v : t;
    }
    if (v instanceof Lost) this.lostUse(v);
    if (v instanceof EachVal) throw new PEError('test of the values of an open list');
    return !(v === undefined || v === false);
  }
  decide(v) {
    if (this.late) this.bindLate();
    const c = this.forkC = this.condition(v.e);
    if (this.di < this.dec.length) { const d = this.dec[this.di++]; this.learnHolders(v.e, d); this.learn(c, d); return d; }
    this.forkAt = this.out.length;
    throw FORK;
  }
  learn(c, d) {
    while (c.t === 'un' && c.op === 'not') { c = c.e; d = !d; }
    if (c.t === 'reg') { const v = this.peek(c.i); if (v instanceof Info) this.poke(c.i, v.withTruth(d)); }
    if (c.t === 'bin') { this.learnFact(c.l, c.op, c.r, d); this.learnFact(c.r, facts.TURNED[c.op] || c.op, c.l, d); }
  }
  // Indexing nil or false is an error, so behind it the value v is neither. Where code is decrypted with keys the protection asks that once
  // more, `x.enabled ... if x then <key> else <wrong key> end`. Without keys such a test was written by the author, and it stays.
  outlived(v) {
    if (!this.w.keyed || !this.w.nilFails || v.e.t !== 'reg') return;
    const { i } = v.e, known = this.peek(i);
    if (known instanceof Info && known.truth === undefined) this.poke(i, known.withTruth(true), this.R[i >> 4][CH + (i & 15)]);
  }
  // behind a comparison of register or variable x with a constant, see facts.js
  learnFact(x, op, k, d) {
    if (k.t !== 'num' && k.t !== 'str') { if (d && facts.TURNED[op]) this.learnOrder(x); return; }
    if (x.t === 'var') {
      for (const s of this.root.persistent) {
        const v = this.rootE[s];
        if (v instanceof Dyn && v.e.t === 'var' && v.e.n === x.n) this.rootE[s] = new Dyn(v.e, (v.i || UNK).withFact(facts.learn(v.i && v.i.f, op, k.v, d)));
      }
    }
    if (x.t !== 'reg') return;
    const v = this.peek(x.i);
    if (!(v instanceof Info) || v.h || v.c || v.m) return;
    const f = facts.learn(v.f, op, k.v, d);
    if (f !== v.f) this.poke(x.i, v.withFact(f));
  }
  // Register x was less or greater than something. Only code that is decrypted with keys asks `x == x` behind that, see outlived().
  learnOrder(x) {
    if (!this.w.keyed || x.t !== 'reg') return;
    const v = this.peek(x.i);
    if (v instanceof Info && !v.f && !v.h && !v.c && !v.m) this.poke(x.i, v.withFact(facts.ORDERED), this.R[x.i >> 4][CH + (x.i & 15)]);
  }
  // the value of the program that the interpreter cannot go on without, when only one is possible
  certain(v) {
    const x = v instanceof Dyn && v.i && v.i.f ? v.i.f.value : undefined;
    if (x === undefined) return v;
    this.decided = true;
    return x;
  }

  // ---- operators ----

  un(op, v) {
    try { return host.unary(this, op, v); } catch (e) { return this.fails(e, [v], () => V.un(op, this.toE(v))); }
  }
  bin(op, a, b) {
    try { return host.binary(this, op, a, b); } catch (e) { return this.fails(e, [a, b], () => V.bin(op, this.toE(a), this.toE(b))); }
  }
  // Protection code provokes errors on purpose, `nil .. "nt"`, to look at the message. The operation stays in the program and nothing behind it runs.
  // That is only certain when the value that does not fit comes out of a register. Where code is decrypted with keys out of registers, an
  // impossible operation is the sign of a path that does not exist, unless every call of the function gets there.
  fails(error, values, operation) {
    const misfits = values.includes(undefined) ? [undefined] : values.filter(isConstant);
    const isCertain = v => this.rd.some(k => this.peek(k) === v) || this.wasPrepared(v)
      || (!this.w.keyed && (v !== undefined || this.isNilCaptured)); // no keys, no wrong paths: what does not fit is a constant of the program
    if (!(error instanceof LuaError) || this.depth > 0 || !misfits.some(v => isCertain(v) && (!this.w.keyed || this.inevitable(v)))) throw error;
    throw new Fails(operation());
  }
  // Is v in a local of the interpreter since one of the last instructions put it there? Operations are often spread over several of them. A
  // number may be one of the interpreter's own, unless it comes from a register; nil is what a local has that got no value at all.
  wasPrepared(v) {
    const isLocal = c => typeof c === 'number' && c >= SLOT && c < UPV;
    const isLoaded = (n, c, left) => {
      for (; n && left > 0; left--) {
        const [before] = n.preds, edge = before && before.edges.find(e => e.to === n), write = edge && edge.wl.findLast(w => w[0] === c);
        if (write) return v === undefined || (write[1] || []).map(firm).some(q => q < SLOT || (isLocal(q) && isLoaded(before, q, left - 1)));
        n = before;
      }
      return false;
    };
    const { base } = this.node || {};
    return Boolean(base) && this.root.persistent.some(i => base.head.live.has(i) && this.rootE[i] === v && isLoaded(this.node, SLOT + i, MAX_SPREAD));
  }
  // Is there no branch between the start of the function and this place, where v does not fit? A key from outside can be the wrong one, then its code
  // proves nothing, unless the key is proven and an instruction behind it loaded v: in garbage a register that nobody assigned is nil as well.
  inevitable(v) {
    if (this.dec && this.dec.length) return false;
    const holders = this.rd.filter(k => this.peek(k) === v);
    let n = this.node, isLoaded = false;
    while (n && n.base && n.preds.size === 1) {
      [n] = n.preds;
      if (n.edges.length !== 1) return false;
      isLoaded = isLoaded || n.edges[0].wl.some(w => holders.includes(w[0]));
    }
    return !!n && !n.base && (!this.fn.given.size || (this.fn.isProven && isLoaded));
  }

  // samples of a number that is not known (values.js), null when the value cannot be a plain number
  smp(v) {
    if (V.isNumber(v)) return new Array(NS).fill(Number(V.plainKey(v)));
    if (!(v instanceof Dyn) || (v.i && (v.i.h || v.i.c || v.i.m))) return null;
    if (v.i && v.i.s) return v.i.s;
    const e = v.e, seed = this.node ? this.node.id : 0;
    let s;
    if (e.t === 'param') s = freshSamples(1e6 + e.i, 1);
    else if (e.t === 'reg') s = freshSamples(seed, e.i + 1000 * this.wl.reduce((n, w) => n + (w[0] === e.i), 0));
    else s = freshSamples(seed, 5e5 + this.nsample++);
    const i = (v.i || UNK).withSamples(s);
    if (e.t === 'reg' && this.peek(e.i) === (v.i || UNK)) this.poke(e.i, i);
    v.i = i;
    return s;
  }
  // f(...args) for all samples -> { s, constant: is the result the same whatever the unknown numbers are? }, or null
  sampled(f, args) {
    const S = [];
    for (const v of args) { const s = this.smp(v); if (!s) return null; S.push(s); }
    const r = new Array(NS);
    try {
      for (let i = 0; i < NS; i++) {
        let x = f(...S.map(s => s[i]));
        if (Array.isArray(x)) x = x[0];
        x = V.plainKey(x);
        if (typeof x !== 'number') return null;
        r[i] = x;
      }
    } catch (e) { if (e instanceof LuaError) return null; throw e; }
    return { s: r, constant: V.agree(r) && args.every((v, i) => V.isNumber(v) || V.isTelling(S[i])) };
  }

  // ---- values -> expressions ----

  toE(v) {
    if (v instanceof Dyn) return v.e;
    switch (typeof v) {
      case 'undefined': return this.origins !== null && this.origins.has(v) ? this.constant({ t: 'nil' }, v) : NIL;
      case 'number': case 'bigint': return this.constant(num(v), v);
      case 'string': return this.constant({ t: 'str', v }, v);
      case 'boolean': return v ? TRUE : FALSE;
      case 'function': return v.lname ? { t: 'global', v: v.lname } : { t: 'object', o: v };
    }
    if (v instanceof LuaTable) { const n = this.w.hostTables.get(v); return n ? { t: 'global', v: n } : { t: 'object', o: v }; }
    if (v instanceof RT.LuaFloat) return num(v);
    if (v instanceof RT.Ctor) return this.ctorE(v);
    if (v instanceof LuaBuffer) return { t: 'object', o: v };
    if (v instanceof VTab) { const k = this.homeOf(v); return k < 0 ? this.tableE(v) : reg(k); }
    if (v instanceof Sealed) return v.e;
    if (v instanceof LinLen) { const l = { t: 'taillen', tail: this.tailE(v.tail) }; return v.add ? V.bin('+', l, num(v.add)) : l; }
    if (v instanceof VClosure) return this.closure(v).e;
    if (this.w.objects.has(v)) return { t: 'global', v: this.w.objects.get(v) };
    if (v instanceof Lost) this.lostUse(v);
    if (v instanceof RegFile || v instanceof UpRange || v instanceof OpenList || v instanceof GenIter || v instanceof Cell) return { t: 'object', o: v };
    throw new PEError('no expression for ' + (v && v.constructor && v.constructor.name));
  }
  ctorE(v) {
    if (v.global) return { t: 'global', v: v.global };
    const a = v.a.map(x => this.toE(x));
    return v.name === 'list' ? { t: 'table', it: a.map(x => ({ k: null, v: x })) } : { t: 'call', f: { t: 'global', v: v.name }, a };
  }
  tableE(v) {
    const it = [];
    let i = 1;
    for (; v.tail ? i <= v.shift : v.m.has(i); i++) it.push({ k: null, v: this.toE(v.m.get(i)) });
    for (const [k, x] of v.m) {
      if ((typeof k === 'number' && k >= 1 && k < i && k === Math.floor(k)) || (v.counted && k === 'n')) continue;
      it.push({ k: this.toE(k), v: this.toE(x) });
    }
    if (v.counted) it.push({ k: { t: 'str', v: 'n' }, v: this.toE(v.tail ? new LinLen(v.tail, v.shift) : v.m.get('n')) });
    if (v.tail) it.push({ k: null, v: this.tailE(v.tail) });
    return { t: 'table', it, packed: v.counted };
  }
  tailE(t) { return t.kind === 'va' ? { t: 'va', from: t.from } : { t: 'mres', id: t.id }; }
  tailGet(t, i) {
    if (t.kind === 'va') return this.arg(t.from + i - 1);
    const known = keys.known(this, t.id, i);
    if (known !== undefined) return known;
    this.reads.push(soft(RES + this.resultComp(t.id, i)));
    const fact = i === 1 && this.facts.has(t.id) ? UNK.withFact(this.facts.get(t.id)) : null;
    return new Dyn({ t: 'res', id: t.id, i }, fact || (keys.isTrueResult(this, t.id, i) ? TRUTHY : null));
  }
  resultComp(id, i) {
    const k = `${id}|${i}`;
    let j = this.resultIds.get(k);
    if (j === undefined) { j = this.results.length; this.resultIds.set(k, j); this.results.push({ id, i }); }
    return j;
  }
  /** Register r after a call that may have written to it: it can be asked for like a result of the call, see keys.js. */
  leftComp(id, r) { return soft(RES + this.resultComp(id, 'r' + r)); }
  /** Components that expression e was computed from, as they were when the node began. */
  originsOf(e) {
    const from = this.reads.length;
    V.visit(e, x => {
      if (x.t === 'reg') this.noteComp(x.i);
      else if (x.t === 'param') this.reads.push(ARG + x.i);
      else if (x.t === 'up') this.noteComp(UPV + this.upComp(x.i));
      else if (x.t === 'res') this.reads.push(RES + this.resultComp(x.id, x.i));
      else if (x.t === 'var') {
        const local = /^v(\d+)/.exec(x.n);
        if (local) this.noteComp(SLOT + Number(local[1])); else if (this.saved.has(x.n)) this.note(this.saved.get(x.n));
      }
    });
    return [...new Set(this.reads.splice(from).map(firm))];
  }
  nth(m, i) { return i < m.pre.length ? m.pre[i] : m.tail ? this.tailGet(m.tail, i - m.pre.length + 1) : undefined; }

  // ---- end of a node ----

  // State at the dispatch loop `h`: dynamic interpreter locals move to variables, everything else is only remembered.
  snapshot(h) {
    if (this.nobj) this.nameObjects();
    const per = this.root.persistent, E = this.rootE, S = new Array(per.length), D = new Array(per.length);
    for (let j = 0; j < per.length; j++) if (h.live.has(per[j]) && E[per[j]] instanceof VTab) this.fixTab(E[per[j]]);
    for (let j = 0; j < per.length; j++) {
      const i = per[j];
      D[j] = 0;
      if (!h.live.has(i)) { S[j] = undefined; continue; }
      let v = E[i];
      // a function literal from before this function started (its own name, helpers) is known, it is not a value of the program
      if (v instanceof VClosure && v !== this.fn.frame[i]) v = this.closure(v);
      if (v instanceof Sealed) v = v.e === v.whole ? new Dyn(v.e) : LOST; // what the closure instruction read from the prototype is of no use later
      if (v instanceof Dyn) {
        const own = isVarOf(i, v.e);
        D[j] = this.P[i] === this.softSelf[i] ? this.D[i] : this.stepsOf(this.P[i], true);
        S[j] = own ? v : E[i] = this.assignVar(i, v, v.i && v.i.s ? v.i.withSamples(undefined) : v.i);
        // also when it is the variable of the local already: the counter of the enclosing loop comes back from the stack. The last one: for merge.js
        if (!own || this.P[i] !== this.softSelf[i]) this.wl.push([SLOT + i, this.P[i] && this.P[i].map(soft), this.P[i]]);
        continue;
      }
      S[j] = v instanceof Lost ? LOST : v;
      if (this.P[i] !== this.self[i]) { this.wl.push([SLOT + i, this.P[i]]); if (counts(v)) D[j] = this.stepsOf(this.P[i]); } else D[j] = this.D[i];
    }
    return new State(this.R, this.U, this.C, this.H, S, D);
  }
}

Object.assign(Machine.prototype, require('./places'), require('./calls'));

module.exports = { Machine, Obj, FORK, LOSTREAD, STOP, Fails, isSoft, firm };

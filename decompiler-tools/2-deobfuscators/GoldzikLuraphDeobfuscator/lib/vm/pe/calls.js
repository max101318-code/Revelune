'use strict';
// Calls made by the interpreter (mixed into Machine): built-ins are modelled (host.js), helper functions of the interpreter run in place,
// function literals of the interpreter become closures of the program, and calls made by the program stay calls.
const V = require('./values');
const { Dyn, Info, UNK, Lost, RegFile, VClosure, GenIter, Multi, NONE, PEError, Recursion, CtlDyn, STOP, isStatic, isNumber, plainKey, NIL, RT } = V;
const { LuaTable, LuaError } = RT;
const { UPV, OUTSIDE } = require('./state');
const { unitOf, eachStat, eachExpr, subExprs } = require('./analyse');
const { block, RETURN, HEAD } = require('./compile');
const host = require('./host');
const objects = require('./objects');
const sealed = require('./sealed');
const keys = require('./keys');
const constants = require('./constants');

// Function literals that assign variables of the function around them when they are called. What a closure with a dispatch loop assigns does not
// count: the interpreter's helpers create such closures, only the program calls them.
const assigning = new WeakMap();
function mutatesFree(node) {
  let r = assigning.get(node);
  if (r === undefined) {
    r = false;
    const hit = l => { if (l.t === 'local_' && node.free.has(l.b)) r = true; };
    const scan = list => eachStat(list, s => {
      if (s.t === 'assign') s.l.forEach(hit);
      else if (s.t === 'compound') hit(s.l);
      for (const e of subExprs(s)) eachExpr(e, x => { if (x.t === 'func' && !unitOf(x).isVM) scan(x.body); });
    }, false);
    scan(node.body);
    assigning.set(node, r);
  }
  return r;
}

const calls = {
  // fromState: the callee was read from a register or upvalue, so the call was written by the author of the program
  // r0: where the reads of the callee and the arguments begin in the log
  apply(f, A, tail, fromState, r0 = this.reads.length) {
    if (typeof f === 'function') {
      if (f.lname) { const r = host.call(this, f, A, tail, fromState); if (r) return r; } else if (f.node && !this.staysCall(f, A, tail, fromState)) return this.callNative(f, A, tail, fromState);
    } else if (f instanceof VClosure) return this.callVirtual(f, new Multi(A, tail));
    else if (f instanceof GenIter) return host.generator(this, f, A, tail);
    else if (f instanceof Lost) this.lostUse(f);
    else if (f instanceof Dyn) {
      const i = f.i;
      let r = null;
      if (i && i.m && A[0] instanceof Dyn && A[0].i && A[0].i.h) r = objects.callMethod(this, i.m, A[0].i.h, f, A, tail);
      else if (i && i.c) r = this.w.knownCall(this, i.c, f, A, tail, r0);
      else if (!i) r = objects.callFunction(this, f, A, tail);
      if (r) return r;
      if (i && i.c) return this.residualCall(f, A, tail, null, i.c.fn);
    } else if (!(f instanceof LuaTable)) {
      const error = new LuaError(`attempt to call a ${f instanceof V.Abs ? 'interpreter' : RT.type(f)} value`);
      this.fails(error, [f], () => this.callsNothing(f, A, tail)); // `nil(1)`: some authors end their scripts like that
    }
    return this.residualCall(f, A, tail);
  },

  callsNothing(f, A, tail) {
    const [fe, ...a] = this.once([this.toE(f), ...A.map(v => this.toE(v))]);
    if (tail) a.push(this.tailE(tail));
    this.emit({ t: 'call', e: { t: 'call', f: fe, a } });
    throw STOP;
  },

  residualCall(f, A, tail, info, callee) {
    const nm = typeof f === 'function' ? f.lname : f instanceof Dyn && f.e.t === 'global' ? f.e.v : null;
    const [fe, ...a] = this.once([this.toE(f), ...A.map(v => this.toE(v))]);
    if (tail) a.push(this.tailE(tail));
    const id = this.callId(), pure = host.isPure(nm, A), quiet = host.keepsLocals(nm, A);
    if (!pure) this.flushHeap();
    if (!pure || nm === 'select') for (const v of A) this.escape(v); // select hands its arguments back
    if (!quiet) this.flushCaptured();
    this.emit({ t: 'mcall', id, e: { t: 'call', f: fe, a } });
    if (callee) keys.site(this, id, callee, A);
    if (!quiet) this.clobber(false, callee && { id, fn: callee, A });
    if (info && pure) this.madeFrom.set(id, [...new Set(a.flatMap(x => this.originsOf(x)))]);
    if (info) return new Multi([new Dyn({ t: 'res', id, i: 1 }, info)], null);
    return new Multi([], { kind: 'call', id });
  },

  // Unknown code may run: closures can write captured registers and upvalues, and change everything they can reach. A call may be given a
  // closure and run it, a store can only run closures that were `known` outside before. A `call` of a function of the program can be asked for
  // the number it leaves in a register, see keys.js.
  clobber(known = false, call = null) {
    this.origins = null;
    if (this.C) for (const [r, f] of this.C) {
      if (known && !(f & OUTSIDE)) continue;
      const v = this.peek(r);
      if (v instanceof Info && v.h) this.escape(v);
      if (!(f & 1) || (v === UNK && !call)) continue;
      const left = call ? keys.left(this, call, r) : UNK;
      this.poke(r, left); this.wl.push([r, left === UNK && call ? [this.leftComp(call.id, r)] : null]);
    }
    const { given } = this.fn, constant = (v, j) => given.has(UPV + this.upKeys[j]) || constants.survives(this, j, v);
    if (this.U.some((v, j) => v !== UNK && !constant(v, j))) {
      this.U = this.U.map((v, j) => {
        if (v === UNK || constant(v, j)) return v;
        if (v instanceof Info && v.h) this.escape(v);
        this.wl.push([UPV + j, null]);
        return UNK;
      });
    }
  },

  // The protection code calls functions of the VM as well (hashes, checks). With unknown arguments that is an ordinary call. The same goes for
  // a helper that would branch without end on them, unless it works on the registers: no program does that, what it asks for must be found out.
  staysCall(f, A, tail, fromState) {
    const unknown = this.node.calls && this.node.calls.get(f.node);
    if (!unknown) return fromState && (!!tail || !A.every(isStatic));
    if (A.some(v => v instanceof RegFile)) for (const c of unknown) this.blame.add(c);
    return true;
  },

  // helper function of the interpreter: a closure that exists since the VM was set up
  callNative(f, A, tail, fromState) {
    const u = unitOf(f.node), frame = this.w.frameOf(f, u);
    // a function of the protection may itself be byte code for the interpreter, e.g. one that mixes keys: it is no part of the program
    if (u.isVM && !tail && A.every(isStatic)) {
      const r = this.w.runVirtual(f, A), failed = !r || (A.some(v => typeof v === 'string') && r.pre.every(v => v === undefined)); // data in, nothing out
      if (!failed) return r;
      if (fromState) return this.residualCall(f, A, tail);
    }
    this.spent = this.reads.length;
    if (u.isVM || mutatesFree(f.node)) { const r = this.w.runConcrete(this, f, A, tail); if (r) return r; }
    if (this.depth > 0) return this.callFrame(u, f.node, frame, new Multi(A, tail));
    this.helper = f.node;
    const r = this.callFrame(u, f.node, frame, new Multi(A, tail));
    this.helper = null;
    return r;
  },
  callVirtual(c, args) {
    // a closure over interpreter locals sees their current values
    return this.callFrame(c.unit, c.node, mutatesFree(c.node) ? c.frame : c.frame.slice(), args, c.prov);
  },
  callFrame(u, node, frame, args) {
    if (this.depth > 60) throw new Recursion();
    const { E, P, varargs, unit } = this, np = this.pend.length;
    let code = u.code.get(node);
    if (!code || !code.params) u.code.set(node, code = { body: block(u, node.body, null), params: node.params.map(b => u.slot(b)) });
    this.depth++;
    this.E = frame; this.P = frame === E ? P : new Array(frame.length).fill(null); this.unit = u;
    try {
      const n = code.params.length;
      for (let i = 0; i < n; i++) this.setSlot(code.params[i], this.nth(args, i), this.reads.length);
      this.spent = this.reads.length; // what the arguments decide in there is not in the log again
      if (node.va) this.varargs = new Multi(args.pre.slice(n), args.tail && args.pre.length < n ? this.skipTail(args.tail, n - args.pre.length) : args.tail);
      const r = code.body(this);
      if (r === HEAD) throw new PEError('dispatch loop in a helper');
      return r === RETURN ? this.ret : NONE;
    } finally { this.E = E; this.P = P; this.varargs = varargs; this.unit = unit; this.depth--; if (frame !== E) this.dropLocals(np); }
  },
  skipTail(t, n) {
    if (!n) return t;
    if (t.kind !== 'va') throw new PEError('results of an open call are split');
    return { kind: 'va', from: t.from + n };
  },

  // a function literal of the interpreter becomes a value of the program
  closure(c) {
    if (c.dyn) return c.dyn;
    const unknown = sealed.closureOf(this, c);
    if (unknown) return c.dyn = unknown;
    const { e, clo, captured } = this.w.makeClosure(this, c);
    for (const [r, writes] of captured) this.flag(r, writes ? 1 : 4);
    return new Dyn(e, new Info(true, undefined, undefined, clo));
  },

  // simultaneous assignment of [table, key, value, what the value was computed from]: later targets and values must not see earlier writes
  parallel(ws, r0) {
    for (const w of ws) this.hold(w);
    for (const w of ws) {
      this.unhold(w);
      const [o, k, v, deps] = w, from = deps ? this.reads.length : r0;
      if (deps) this.note(deps);
      if (o !== null) this.put(o, k, v, from); else if (k.set) k.set(this, v, from); else this.setGlobal(k.name, v);
    }
  },

  fetch(ops, pc, how) {
    if (pc instanceof Lost) this.lostUse(pc);
    pc = plainKey(pc);
    if (typeof pc !== 'number') throw new CtlDyn('pc', pc instanceof Dyn ? pc.e : NIL);
    if (!(ops instanceof LuaTable)) throw new PEError('no code array');
    let op = ops.get(pc);
    if (how.ins >= 0 && op instanceof LuaTable) op = op.get(how.key);
    // a record can also be all there is: some versions read the opcode somewhere inside of flattened code
    if (!isNumber(op) && !(op instanceof LuaTable)) throw new PEError('no instruction at ' + pc);
    return op;
  },

  iterate(m) { return host.iterate(this, m); },

};

Object.assign(calls, require('./open').open);
module.exports = calls;

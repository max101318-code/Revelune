'use strict';
// Which interpreter locals are still read later? Backward data flow over the statement tree of one function. It tells
//   - what a dispatch loop needs when it goes on (Head.live): the rest is no part of the state of a node;
//   - where in a handler a local is read for the last time: from there on its value need not be saved when what it was read from changes.
const { constTruth, inlineCall, subExprs, eachExpr } = require('./syntax');

const NONE = new Set();
const union = (a, b) => { const r = new Set(a); for (const x of b) r.add(x); return r; };
const minus = (a, b) => { const r = []; for (const x of a) if (!b.has(x)) r.push(x); return r; };

/** Where control goes when a statement list is left: sets of slots that are live behind `break`, at `continue`, after `return` and at labels. */
const target = (brk, cont, ret, labels = new Map()) => ({ brk, cont, ret, labels });
const EXIT = { break: 'brk', continue: 'cont', return: 'ret' };
const leaves = (s, exits) => (s.t === 'goto' ? exits.labels.get(s.n) || NONE : EXIT[s.t] ? exits[EXIT[s.t]] : null);

class Liveness {
  constructor(unit) {
    this.unit = unit;
    this.starts = new Map(); // loop -> live slots at its start
    this.exits = new Map();  // loop -> where control goes from its body
    this.after = null;       // while a handler is examined: statement -> live slots behind it, statement list -> live slots at its start
    this.block(unit.node.body, NONE, target(NONE, NONE, NONE));
  }

  slot(b) { return this.unit.slots.get(b); }

  /**
   * Locals that die in the statements of a handler of the dispatch loop `head`.
   * @returns {Map} statement -> slots nothing reads behind it; nested statement list -> slots nothing reads from its start on
   */
  deaths(list, head) {
    const live = this.starts.get(head.loop), exits = this.exits.get(head.loop), dead = new Map();
    this.after = new Map();
    this.block(list, live, exits);
    const { after } = this, shared = this.unit.shared;
    const own = slots => slots.filter(i => !shared.has(i));
    const walk = (stmts, before) => {
      for (const s of stmts) {
        const end = after.get(s), touched = union(before, this.written(s));
        const kills = own(minus(touched, end));
        if (kills.length) dead.set(s, kills);
        for (const b of nested(s)) {
          const start = after.get(b) || end, atStart = own(minus(before, start));
          if (atStart.length) dead.set(b, atStart);
          walk(b, start);
        }
        before = end;
      }
    };
    walk(list, after.get(list));
    this.after = null;
    return dead;
  }

  written(s) {
    switch (s.t) {
      case 'local': return s.vs.map(b => this.slot(b));
      case 'localfunc': return [this.slot(s.b)];
      case 'assign': return s.l.filter(l => l.t === 'local_').map(l => this.slot(l.b));
      case 'compound': return s.l.t === 'local_' ? [this.slot(s.l.b)] : [];
    }
    return [];
  }

  uses(e, live) {
    eachExpr(e, x => {
      if (x.t === 'local_') live.add(this.slot(x.b));
      else if (x.t === 'func') for (const b of x.free) { const i = this.slot(b); if (i !== undefined) live.add(i); }
    });
  }

  block(list, live, exits) {
    if (!list.some(s => s.t === 'label')) return this.sweep(list, live, exits);
    // jumps may go back as well: repeated until nothing changes
    const labels = new Map(exits.labels), own = list.filter(s => s.t === 'label'), size = () => own.reduce((n, s) => n + labels.get(s.n).size, 0);
    for (const s of own) labels.set(s.n, NONE);
    for (;;) {
      const before = size(), start = this.sweep(list, live, { ...exits, labels });
      if (size() === before) return start;
    }
  }

  sweep(list, live, exits) {
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i];
      if (this.after) this.after.set(s, leaves(s, exits) || live);
      if (s.t === 'label') exits.labels.set(s.n, union(exits.labels.get(s.n), live));
      live = this.stat(s, live, exits);
    }
    if (this.after) this.after.set(list, live);
    return live;
  }

  // body(exits, head) -> live slots at the start of the loop when `head` is live at its next round
  loop(s, live, exits, body) {
    let head = new Set(this.starts.get(s) || []);
    for (;;) {
      const inner = target(live, head, exits.ret, exits.labels), next = union(head, body(inner, head));
      if (next.size === head.size) break;
      head = next;
    }
    if (!this.after) { // a handler alone knows less about the loops in it than the whole function
      this.starts.set(s, head);
      this.exits.set(s, target(live, head, exits.ret, exits.labels));
    }
    return head;
  }

  stat(s, live, exits) {
    switch (s.t) {
      case 'local': case 'assign': case 'return': return this.values(s, live, exits);
      case 'localfunc': { const out = new Set(live); out.delete(this.slot(s.b)); this.uses(s.f, out); return out; }
      case 'compound': case 'call': { const out = new Set(live); for (const e of subExprs(s)) this.uses(e, out); return out; }
      case 'do': return this.block(s.b, live, exits);
      case 'if': {
        let rest = s.els ? this.block(s.els, live, exits) : live;
        for (let i = s.cl.length - 1; i >= 0; i--) { rest = union(rest, this.block(s.cl[i].b, live, exits)); this.uses(s.cl[i].c, rest); }
        return rest;
      }
      case 'while': return this.loop(s, live, exits, (inner, head) => {
        const start = union(this.block(s.b, head, inner), constTruth(s.c) === true ? NONE : live);
        this.uses(s.c, start);
        return start;
      });
      case 'repeat': return this.loop(s, live, exits, (inner, head) => {
        const end = constTruth(s.c) === false ? new Set(head) : union(head, live);
        this.uses(s.c, end);
        return this.block(s.b, end, target(inner.brk, end, inner.ret, inner.labels));
      });
      case 'fornum': return this.counted(s, live, exits, [s.v], subExprs(s));
      case 'forin': return this.counted(s, live, exits, s.vs, s.ex);
      case 'break': case 'continue': case 'goto': return new Set(leaves(s, exits));
    }
    return live;
  }

  values(s, live, exits) {
    const call = inlineCall(s);
    let out = s.t === 'return' ? new Set(exits.ret) : new Set(live);
    for (const i of this.written(s)) out.delete(i);
    if (s.t === 'assign') for (const l of s.l) if (l.t !== 'local_') this.uses(l, out);
    if (call && this.unit.containsHead(call.a[0].body)) { // pcall(function() <dispatch loop> end) runs in place
      out = this.block(call.a[0].body, out, target(out, out, out));
      this.uses(call.f, out);
      for (const a of call.a.slice(1)) this.uses(a, out);
    } else for (const r of s.r) this.uses(r, out);
    return out;
  }

  counted(s, live, exits, vars, bounds) {
    const start = this.loop(s, live, exits, (inner, head) => {
      const r = union(this.block(s.body, head, inner), live);
      for (const b of vars) r.delete(this.slot(b));
      return r;
    });
    const out = new Set(start);
    for (const e of bounds) this.uses(e, out);
    return out;
  }
}

function nested(s) {
  switch (s.t) {
    case 'do': case 'while': case 'repeat': return [s.b];
    case 'fornum': case 'forin': return [s.body];
    case 'if': return s.els ? [...s.cl.map(c => c.b), s.els] : s.cl.map(c => c.b);
  }
  return [];
}

module.exports = { Liveness };

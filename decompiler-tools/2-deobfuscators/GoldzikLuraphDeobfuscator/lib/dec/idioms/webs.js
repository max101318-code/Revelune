'use strict';
/*
 * Splits variables that are used for several unrelated values:
 *
 *   local data = child:FindFirstChild("Data")             local data = child:FindFirstChild("Data")
 *   data = data and data:FindFirstChild("Owner")    ->    local owner = data and data:FindFirstChild("Owner")
 *
 * A web is a set of assignments whose values can reach a common use. The assignments are followed through a control flow graph of the
 * function; every web but one becomes a variable of its own, declared beside the original one (sink.js moves the declaration).
 */
const { eachSub, eachExpr, eachBody } = require('../scope');

class Node {
  constructor() {
    this.events = []; // { k: 'use' | 'def' | 'capture', v, nodes, def }
    this.next = [];
  }
}

class Flow {
  /** vars: the variables (scope.js Var) to follow; captures: function node -> Map(Var -> reference nodes inside it) */
  constructor(fn, vars, captures) {
    this.vars = vars; // binding -> index
    this.captures = captures;
    this.nodes = [];
    this.defs = []; // { v, node | null, stat }
    this.fixed = new Set(); // variables that cannot be split
    this.loops = [];
    const start = this.node();
    for (const p of fn.params) this.define(start, p, null, fn, true);
    this.block(fn.body, start);
  }

  node(from) {
    const n = new Node();
    this.nodes.push(n);
    if (from) from.next.push(n);
    return n;
  }

  define(n, b, node, stat, fresh) {
    if (!this.vars.has(b)) return;
    const v = this.vars.get(b);
    n.events.push({ k: 'def', v, def: this.defs.length, fresh });
    this.defs.push({ v, node, stat, fresh });
  }

  expr(e, n) {
    if (e.t === 'local_') {
      if (this.vars.has(e.b)) n.events.push({ k: 'use', v: this.vars.get(e.b), nodes: [e] });
    } else if (e.t === 'func') {
      const inside = this.captures.get(e);
      if (inside) for (const [b, nodes] of inside) n.events.push({ k: 'capture', v: this.vars.get(b), nodes });
    } else eachSub(e, x => this.expr(x, n));
  }

  // Returns the node control continues in, null when it never gets there.
  block(list, n) {
    for (const s of list) {
      if (!n) n = this.node(); // unreachable, but its variables have to be known
      n = this.stat(s, n);
    }
    return n;
  }

  stat(s, n) {
    switch (s.t) {
      case 'local':
        eachExpr(s, e => this.expr(e, n));
        for (const b of s.vs) this.define(n, b, null, s, true);
        return n;
      case 'localfunc':
        this.define(n, s.b, null, s, true);
        this.expr(s.f, n);
        return n;
      case 'assign': {
        for (const l of s.l) if (l.t !== 'local_') eachSub(l, e => this.expr(e, n));
        for (const e of s.r) this.expr(e, n);
        const targets = new Set();
        for (const l of s.l) {
          if (l.t !== 'local_') continue;
          if (targets.has(l.b) && this.vars.has(l.b)) this.fixed.add(this.vars.get(l.b)); // which value wins depends on the Lua version
          targets.add(l.b);
          this.define(n, l.b, l, s, false);
        }
        return n;
      }
      case 'compound':
        this.expr(s.l, n);
        this.expr(s.r, n);
        if (s.l.t === 'local_') this.define(n, s.l.b, s.l, s, false);
        return n;
      case 'return':
        eachExpr(s, e => this.expr(e, n));
        return null;
      case 'break': case 'continue': {
        const loop = this.loops[this.loops.length - 1];
        if (loop) n.next.push(s.t === 'break' ? loop.exit : loop.again);
        return null;
      }
      case 'if': return this.branch(s, n);
      case 'do': return this.block(s.b, n);
      case 'while': {
        const head = this.node(n), exit = this.node();
        this.expr(s.c, head);
        if (s.c.t !== 'true') head.next.push(exit);
        this.loop(s.b, this.node(head), head, exit);
        return exit;
      }
      case 'repeat': {
        const body = this.node(n), test = this.node(), exit = this.node();
        this.loop(s.b, body, test, exit);
        this.expr(s.c, test);
        test.next.push(body);
        if (s.c.t !== 'false') test.next.push(exit);
        return exit;
      }
      case 'fornum': case 'forin': {
        eachExpr(s, e => this.expr(e, n));
        const head = this.node(n), body = this.node(head), exit = this.node(head);
        for (const b of s.t === 'fornum' ? [s.v] : s.vs) this.define(body, b, null, s, true);
        this.loop(s.body, body, head, exit);
        return exit;
      }
    }
    eachExpr(s, e => this.expr(e, n));
    eachBody(s, b => { n = this.block(b, n) || this.node(); });
    return n;
  }

  branch(s, n) {
    const end = this.node();
    for (const c of s.cl) {
      this.expr(c.c, n);
      const last = this.block(c.b, this.node(n));
      if (last) last.next.push(end);
      n = this.node(n);
    }
    const last = s.els ? this.block(s.els, n) : n;
    if (last) last.next.push(end);
    return end;
  }

  loop(list, body, again, exit) {
    this.loops.push({ again, exit });
    const last = this.block(list, body);
    if (last) last.next.push(again);
    this.loops.pop();
  }
}

const words = n => (n + 31) >>> 5;

/** Values reaching the start of every node (one bit per assignment, then one bit per variable: held by a closure). */
function reach(flow, count) {
  const { nodes, defs } = flow;
  const D = defs.length, W = words(D + count);
  const ofVar = Array.from({ length: count }, () => []);
  defs.forEach((d, i) => ofVar[d.v].push(i));
  const clear = (set, i) => { set[i >>> 5] &= ~(1 << (i & 31)); };
  const add = (set, i) => { set[i >>> 5] |= 1 << (i & 31); };
  const apply = (n, set, visit) => {
    for (const ev of n.events) {
      if (visit) visit(ev, set);
      if (ev.k === 'def') {
        for (const d of ofVar[ev.v]) clear(set, d);
        add(set, ev.def);
        if (ev.fresh) clear(set, D + ev.v);
      } else if (ev.k === 'capture') add(set, D + ev.v);
    }
  };
  const input = new Map(nodes.map(n => [n, new Uint32Array(W)]));
  const work = nodes.slice().reverse(), queued = new Set(nodes);
  const set = new Uint32Array(W);
  while (work.length) {
    const n = work.pop();
    queued.delete(n);
    set.set(input.get(n));
    apply(n, set, null);
    for (const m of n.next) {
      const to = input.get(m);
      let changed = false;
      for (let i = 0; i < W; i++) {
        const x = (to[i] | set[i]) >>> 0;
        if (x !== to[i]) { to[i] = x; changed = true; }
      }
      if (changed && !queued.has(m)) { queued.add(m); work.push(m); }
    }
  }
  return { input, apply, ofVar, has: (s, i) => (s[i >>> 5] >>> (i & 31) & 1) === 1, D };
}

/** Splits the variables of one function. facts: scope.js analyze(); fresh(b): a new binding like b; room: see idioms.js */
function splitWebs(fn, facts, own, fresh, room) {
  const vars = new Map(), list = [];
  for (const v of own) {
    if (!v.nw || v.cw || v.b.attr || v.b.isSource || v.kind === 'unknown') continue;
    vars.set(v.b, list.length);
    list.push(v);
  }
  if (!list.length) return 0;

  const captures = new Map();
  for (const v of list) {
    if (!v.captured) continue;
    for (const r of v.refs) {
      if (r.fn === fn) continue;
      let g = r.block;
      while (!(g.role === 'func' && g.up && g.up.fn === fn)) g = g.up;
      if (!captures.has(g.fn)) captures.set(g.fn, new Map());
      const inside = captures.get(g.fn);
      if (!inside.has(v.b)) inside.set(v.b, []);
      inside.get(v.b).push(r.e);
    }
  }

  const flow = new Flow(fn, vars, captures);
  const { input, apply, ofVar, has, D } = reach(flow, list.length);
  const parent = flow.defs.map((_, i) => i);
  const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const { fixed } = flow; // below: variables that change while a closure holds them
  const uses = []; // [assignment, reference nodes]
  for (const n of flow.nodes) {
    apply(n, Uint32Array.from(input.get(n)), (ev, set) => {
      if (ev.k === 'def') {
        if (!ev.fresh && has(set, D + ev.v)) fixed.add(ev.v);
        const { stat } = flow.defs[ev.def];
        if (stat.t === 'compound') for (const d of ofVar[ev.v]) if (has(set, d)) parent[root(d)] = root(ev.def); // read and written by one node
        return;
      }
      let first = -1;
      for (const d of ofVar[ev.v]) {
        if (!has(set, d)) continue;
        if (first < 0) first = d;
        else parent[root(d)] = root(first);
      }
      if (first >= 0) uses.push([first, ev.nodes]);
      else fixed.add(ev.v); // never assigned on the way here (unreachable code)
    });
  }

  let split = 0;
  const target = new Map(); // web -> binding
  for (let i = 0; i < list.length; i++) {
    if (fixed.has(i)) continue;
    const roots = [...new Set(ofVar[i].map(root))];
    if (roots.length < 2) continue;
    const v = list[i], used = new Set(uses.filter(u => flow.defs[u[0]].v === i).map(u => root(u[0])));
    const first = ofVar[i][0]; // the declaration (or parameter)
    const valueless = flow.defs[first].stat.t === 'local' && !flow.defs[first].stat.r.length;
    // an empty declaration nobody reads leaves its name to the first value
    const keep = valueless && !used.has(root(first)) ? root(ofVar[i][1]) : root(first);
    const others = roots.filter(r => r !== keep && r !== root(first));
    if (!others.length || !room.take(fn, others.length)) continue;
    const added = others.map(r => {
      const b = fresh(v.b);
      target.set(r, b);
      return b;
    });
    declare(v, added);
    split += others.length;
  }
  if (!split) return 0;
  flow.defs.forEach((d, i) => { if (d.node && target.has(root(i))) d.node.b = target.get(root(i)); });
  for (const [d, nodes] of uses) if (target.has(root(d))) for (const e of nodes) e.b = target.get(root(d));
  return split;
}

// Declares the new variables where the old one is declared.
function declare(v, added) {
  const { decl, block } = v;
  if (v.kind === 'local' && !decl.r.length) {
    decl.vs.push(...added);
    return;
  }
  const stat = { t: 'local', vs: added, r: [] };
  const list = block.list, at = v.kind === 'local' || v.kind === 'localfunc' ? list.indexOf(decl) : 0;
  list.splice(at, 0, stat);
}

module.exports = { splitWebs, Flow };

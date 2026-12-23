'use strict';
/*
 * Splits every variable into its independent lifetimes ("webs"): the register compiler of the source reused registers, the source
 * itself had one local per lifetime. Two assignments belong to one web if some read can see both.
 *
 * Variables captured by reference need care. While a closure may hold the variable ("exposed"), an assignment changes what the
 * closure sees, so it continues the web although the old value is dead. close{x} ends the exposure: what follows is a new variable
 * with the same value, and if that value is still needed close{x} becomes a copy into it. No close{} is left afterwards; assignments
 * that start a new captured variable are marked `fresh` instead (for mset: a list of marks), so that later runs know about them.
 */
const { visit, eachDef, eachVarOf, successors, use } = require('./code');
const { dominates } = require('./graph');

const USE = 0, CAPTURE = 1, DEF = 2, CLOSE = 3;

/** occurrences of every variable in block order: { n: block number, kind, h, k: h[k] is the variable, s: statement, fresh } */
function collect(f) {
  for (const x of f.vars) x.at = [];
  const add = (x, n, kind, h, k, s, fresh = false) => x.at.push({ n, kind, h, k, s, fresh: fresh === true, node: -1 });
  for (const b of f.blocks) {
    const { n } = b;
    // f = function() ... f() ... end: nobody calls the function before it is assigned, so what it holds is the new content of f
    const holdsItself = (s, e, x) => e === s.e && e.t === 'closure' && s.t === 'set' && x === s.x;
    const reads = s => visit(s, e => eachVarOf(e, (x, holder) => {
      if (!holdsItself(s, e, x)) add(x, n, e.t === 'closure' ? CAPTURE : USE, holder, 'x', s);
    }));
    for (const s of b.stmts) {
      reads(s);
      switch (s.t) {
        case 'set': case 'geninit':
          add(s.x, n, DEF, s, 'x', s, s.fresh);
          if (s.t === 'set') eachVarOf(s.e, (x, holder) => { if (holdsItself(s, s.e, x)) add(x, n, CAPTURE, holder, 'x', s); });
          break;
        case 'close': add(s.x, n, CLOSE, s, 'x', s); break;
        case 'mset': case 'gennext': case 'fornext':
          // a `for` loop makes new variables for every iteration
          s.xs.forEach((x, i) => { if (x) add(x, n, DEF, s.xs, i, s, s.t === 'fornext' || (s.fresh && s.fresh[i])); });
          if (s.open) add(s.open, n, DEF, s, 'open', s);
      }
    }
    reads(b.term);
  }
}

function markFresh({ h, k, s }, fresh) {
  if (h === s) { if (k === 'x') s.fresh = fresh; return; }
  if (!s.fresh) s.fresh = s.xs.map(() => false);
  s.fresh[k] = fresh;
}

class Splitter {
  constructor(f, headers) {
    const count = f.blocks.length;
    this.f = f;
    this.headers = headers; // record in b.liveIn which variables are live at the start of loops
    this.from = new Int32Array(count); // occurrences of the current variable in block n: at[from[n] .. to[n] - 1]
    this.to = new Int32Array(count);
    this.exposedIn = new Uint8Array(count);
    this.liveIn = new Uint8Array(count);
    this.liveNode = new Int32Array(count);
    this.touched = [];
    this.succ = f.blocks.map(b => successors(b.term).map(s => s.n));
    this.pred = f.blocks.map(b => b.preds.map(p => p.n));
    this.conflicts = [];
    this.newVars = [];
    this.dropped = new Set(); // close statements that mean nothing any more
    this.copies = new Map(); // close statement -> copy that replaces it
  }

  touch(n) {
    if (this.touchedFlag[n]) return;
    this.touchedFlag[n] = 1;
    this.touched.push(n);
  }

  run() {
    const { f } = this;
    this.touchedFlag = new Uint8Array(f.blocks.length);
    collect(f);
    for (const x of f.vars) {
      if (x.at.length || x.param) this.split(x);
      x.at = null;
      for (const n of this.touched) {
        this.touchedFlag[n] = this.exposedIn[n] = this.liveIn[n] = 0;
        this.from[n] = this.to[n] = 0;
      }
      this.touched.length = 0;
    }
    f.vars = this.newVars;
    f.vars.forEach((x, i) => { x.id = i; });
    if (this.dropped.size || this.copies.size) {
      for (const b of f.blocks) {
        if (b.stmts.some(s => s.t === 'close')) b.stmts = b.stmts.filter(s => !this.dropped.has(s)).map(s => this.copies.get(s) || s);
      }
    }
    return this.conflicts;
  }

  split(x) {
    const { at } = x;
    for (let i = 0; i < at.length;) {
      const { n } = at[i];
      this.touch(n);
      this.from[n] = i;
      while (i < at.length && at[i].n === n) i++;
      this.to[n] = i;
    }
    const captured = at.some(o => o.kind === CAPTURE);
    if (captured) this.spreadExposure(at);
    this.spreadLiveness(at);
    this.makeWebs(x, captured);
  }

  // ---- where may a closure hold the variable? ----
  exposedAfter(at, n, exposed) {
    for (let i = this.from[n]; i < this.to[n]; i++) {
      if (at[i].kind === CAPTURE) exposed = true;
      else if (at[i].kind === CLOSE || at[i].fresh) exposed = false;
    }
    return exposed;
  }

  spreadExposure(at) {
    const todo = [];
    const reach = n => {
      for (const s of this.succ[n]) {
        if (this.exposedIn[s]) continue;
        this.touch(s);
        this.exposedIn[s] = 1;
        todo.push(s);
      }
    };
    for (const n of [...this.touched]) if (this.exposedAfter(at, n, false)) reach(n);
    while (todo.length) {
      const n = todo.pop();
      if (this.exposedAfter(at, n, true)) reach(n);
    }
  }

  // ---- where is its value needed? ----

  // Is the value at position i of block n read before it is replaced? undefined if the block does not say.
  needed(at, n, i, exposed) {
    for (; i < this.to[n]; i++) {
      const o = at[i];
      if (o.kind === USE || o.kind === CAPTURE) return true;
      if (o.kind === CLOSE) exposed = false;
      else return exposed && !o.fresh;
    }
    return undefined;
  }

  spreadLiveness(at) {
    const todo = [];
    const mark = n => {
      if (this.liveIn[n]) return;
      this.touch(n);
      this.liveIn[n] = 1;
      todo.push(n);
    };
    for (const n of [...this.touched]) if (this.needed(at, n, this.from[n], this.exposedIn[n] === 1)) mark(n);
    while (todo.length) {
      const n = todo.pop();
      for (const p of this.pred[n]) if (!this.liveIn[p] && this.needed(at, p, this.from[p], this.exposedIn[p] === 1) === undefined) mark(p);
    }
  }

  liveOut(n) { return this.succ[n].some(s => this.liveIn[s]); }

  // ---- union-find over the places a value can come from ----
  find(a) {
    const { up } = this;
    while (up[a] !== a) { up[a] = up[up[a]]; a = up[a]; }
    return a;
  }
  union(a, b) {
    a = this.find(a);
    b = this.find(b);
    if (a !== b) this.up[Math.max(a, b)] = Math.min(a, b);
  }
  node() { this.up.push(this.up.length); return this.up.length - 1; }

  makeWebs(x, captured) {
    const { at } = x, { blocks } = this.f, last = new Map();
    this.up = [];
    const parameter = x.param ? this.node() : -1; // the value the caller passed
    for (const n of this.touched) if (this.liveIn[n]) this.liveNode[n] = this.node();
    if (x.param && this.liveIn[0]) this.union(parameter, this.liveNode[0]);

    for (const n of this.touched) {
      let cur = this.liveIn[n] ? this.liveNode[n] : -1, exposed = this.exposedIn[n] === 1;
      for (let i = this.from[n]; i < this.to[n]; i++) {
        const o = at[i];
        if (o.kind === CLOSE) {
          let needed = this.needed(at, n, i + 1, false);
          if (needed === undefined) needed = this.liveOut(n);
          if (exposed && needed) {
            o.old = cur;
            o.node = cur = this.node();
          } else this.dropped.add(o.s);
          exposed = false;
        } else if (o.kind === DEF) {
          o.exposed = exposed && !o.fresh;
          if (!o.exposed) { cur = this.node(); exposed = false; }
          o.node = cur;
          if (captured) markFresh(o, !o.exposed);
        } else {
          o.node = cur;
          if (o.kind === CAPTURE) exposed = true;
        }
      }
      last.set(n, cur);
    }
    for (const n of this.touched) {
      if (!this.liveIn[n]) continue;
      for (const p of this.pred[n]) this.union(this.liveNode[n], last.get(p));
    }
    this.joinOwners(x, parameter);
    this.rename(x, parameter);
    if (captured) this.checkCaptures(x, at, blocks);
  }

  // assignments to one variable of the source stay together, even when no read can see both (see vm/registers.js)
  joinOwners(x, parameter) {
    const owners = new Map();
    if (x.param && x.owner) owners.set(x.owner, parameter);
    for (const o of x.at) {
      if (o.kind !== DEF || !o.s.owner) continue;
      if (owners.has(o.s.owner)) this.union(owners.get(o.s.owner), o.node);
      else owners.set(o.s.owner, o.node);
    }
  }

  rename(x, parameter) {
    const { Var } = require('./code'), webs = new Map();
    const web = node => {
      const root = this.find(node);
      let w = webs.get(root);
      if (!w) {
        w = webs.size === 0 && !x.param ? x : new Var(0, x.origin);
        webs.set(root, w);
        this.newVars.push(w);
      }
      return w;
    };
    if (x.param) { webs.set(this.find(parameter), x); this.newVars.push(x); }
    x.unset = false;
    if (this.liveIn[0] && !x.param) web(this.liveNode[0]).unset = true;
    for (const o of x.at) {
      if (o.kind === CLOSE) {
        if (o.node >= 0) this.copies.set(o.s, { t: 'set', x: web(o.node), e: use(web(o.old)), fresh: true });
      } else o.h[o.k] = web(o.node);
    }
    if (this.headers) {
      for (const n of this.touched) {
        const b = this.f.blocks[n];
        if (this.liveIn[n] && b.liveIn) b.liveIn.add(web(this.liveNode[n]));
      }
    }
    this.webOf = web;
  }

  /*
   * A new variable for every lifetime only works if the declaration is passed again before the variable is reused. That fails if a
   * captured variable is closed and assigned again while it stays alive around a loop, or if a branch closes it and the paths join.
   */
  checkCaptures(x, at, blocks) {
    const fresh = at.filter(o => (o.kind === DEF && !o.exposed && o.s.t !== 'fornext') || (o.kind === CLOSE && o.node >= 0));
    if (!fresh.length) return;
    const targets = new Map(); // web -> blocks with an assignment that starts a new variable
    for (const o of fresh) {
      const w = this.find(o.node);
      if (!targets.has(w)) targets.set(w, new Set());
      targets.get(w).add(o.n);
    }
    for (const o of at) {
      if (o.kind !== CAPTURE) continue;
      const w = this.find(o.node), goal = targets.get(w);
      if (!goal) continue;
      const seen = new Set(), todo = [];
      const reach = n => {
        for (const s of this.succ[n]) {
          if (seen.has(s)) continue;
          if (s <= n && dominates(blocks[s], blocks[n]) && !(this.liveIn[s] && this.find(this.liveNode[s]) === w)) continue; // declared again
          seen.add(s);
          todo.push(s);
        }
      };
      const i = at.indexOf(o);
      let hit = at.some((p, j) => j > i && p.n === o.n && fresh.includes(p) && this.find(p.node) === w);
      reach(o.n);
      while (todo.length && !hit) {
        const n = todo.pop();
        hit = goal.has(n);
        reach(n);
      }
      if (hit) { this.conflicts.push(this.webOf(o.node)); return; }
    }
  }
}

/**
 * Needs order() and dominators().
 * @param {boolean} headers fill the sets b.liveIn that the caller has put on some blocks
 * @returns {Var[]} captured variables that cannot be expressed as Lua locals
 */
function splitWebs(f, headers = false) {
  return new Splitter(f, headers).run();
}

module.exports = { splitWebs, eachDef };

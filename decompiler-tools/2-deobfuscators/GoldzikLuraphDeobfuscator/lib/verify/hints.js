'use strict';
/*
 * What a function compares the things it gets from outside with. The made-up values of invented.js are taken from here, because the branch
 * behind `if game.PlaceId == 6284583030` is only entered in a world where the place id is just that.
 *
 *   hintsOf([ir function]) -> { numbers, strings, wishes }
 *     numbers, strings   a few ordinary values and all constants something is compared with
 *     wishes             name -> [{ value } | { like: name } | { type }]: values worth trying for a thing of that name
 *
 * A thing is named by the last step on the way to it: 'PlaceId' (a member), 'FindFirstChild()' (a result), 'arg1', 'up2'.
 */
const IR = require('../ir/ir');

const EQUALITY = new Set(['==', '~=']), ORDERING = new Set(['<', '<=', '>', '>=']);
const TYPE_FUNCTIONS = new Set(['type', 'typeof']);
const MAX_NAMES = 6; // of one value; behind a loop over many assignments the names say little

const isTypeName = name => name.startsWith('type:');

class Reader {
  constructor(f, compared) {
    this.f = f;
    this.compared = compared; // compared(names, op, other names, other expression)
    this.results = new Map(); // id of a call -> names of its results
    this.entry = new Map([[String(f.entry), new Map()]]); // block -> storage -> names, on arrival
    const work = [String(f.entry)], next = (id, state) => { if (this.arrive(String(id), state)) work.push(String(id)); };
    for (let n = 0; work.length && n < 20 * Object.keys(f.blocks).length; n++) {
      const id = work.pop();
      if (f.blocks[id]) this.block(f.blocks[id], new Map(this.entry.get(id)), next);
    }
  }

  /** Merges a state into the one a block starts with; true when that changed it. */
  arrive(id, state) {
    const known = this.entry.get(id);
    if (!known) { this.entry.set(id, new Map(state)); return true; }
    let changed = false;
    for (const [key, names] of state) {
      const old = known.get(key) || [], all = [...new Set([...old, ...names])].slice(0, MAX_NAMES);
      if (all.length > old.length) { known.set(key, all); changed = true; }
    }
    return changed;
  }

  names(e, state) {
    switch (e.t) {
      case 'param': return ['arg' + e.i];
      case 'up': return state.get('up' + e.i) || ['up' + e.i];
      case 'index': return e.k.t === 'str' ? [e.k.v] : [];
      case 'reg': case 'var': return state.get(e.t + (e.i ?? e.n)) || [];
      case 'res': return this.results.get(e.id) || [];
      case 'global': return [e.v];
    }
    return [];
  }

  block(b, state, next) {
    const look = e => IR.walkExpr(e, x => {
      if (x.t !== 'bin' || !(EQUALITY.has(x.op) || ORDERING.has(x.op))) return;
      const l = this.names(x.l, state), r = this.names(x.r, state);
      this.compared(l, x.op, r, x.r);
      this.compared(r, x.op, l, x.l);
    });
    for (const s of b.stmts) {
      IR.eachExpr(s, look);
      if (s.t === 'set' && s.d.t !== 'global') state.set(s.d.t + (s.d.i ?? s.d.n), this.names(s.e, state));
      else if (s.t === 'mcall' && s.e.t === 'call') this.results.set(s.id, this.resultNames(s.e, state));
    }
    const { term } = b;
    if (term.t === 'goto') next(term.to, state);
    if (term.t !== 'if') return;
    look(term.c);
    this.block(term.a, new Map(state), next);
    this.block(term.b, new Map(state), next);
  }

  resultNames(call, state) {
    const names = this.names(call.f, state);
    if (names.some(name => TYPE_FUNCTIONS.has(name)) && call.a.length) return this.names(call.a[0], state).filter(name => !isTypeName(name)).map(name => 'type:' + name);
    return names.filter(name => !name.endsWith(')')).map(name => name + '()');
  }
}

function hintsOf(functions) {
  const numbers = new Set([0, 1, 2, 3, 0.5, -1, 10]), strings = new Set(['', 'a', 'b']), wishes = new Map();
  const wish = (name, w) => {
    if (!wishes.has(name)) wishes.set(name, new Map());
    wishes.get(name).set(Object.values(w)[0], w);
  };
  const compared = (names, op, others, other) => {
    const v = other.t === 'num' ? IR.numIn(other.v) : other.v;
    if (other.t === 'num' && Number.isFinite(v)) {
      for (const x of [v, v + 1, v - 1]) numbers.add(x);
      for (const name of names) for (const x of [v, v + 1, v - 1]) wish(name, { value: x });
    } else if (other.t === 'str' && v.length < 80) {
      strings.add(v);
      for (const name of names) wish(...(isTypeName(name) ? [name.slice(5), { type: v }] : [name, { value: v }]));
    } else if (ORDERING.has(op)) {
      for (const name of names) for (const x of [0, 1, 10]) wish(name, { value: x });
    } else {
      for (const name of names) for (const o of others) wish(name, { like: o });
    }
  };
  for (const f of functions) new Reader(f, compared);
  return { numbers: [...numbers], strings: [...strings], wishes: new Map([...wishes].map(([name, w]) => [name, [...w.values()]])) };
}

module.exports = { hintsOf };

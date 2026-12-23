'use strict';
// Upvalue ranges: `up{i, off}` with off > 0 means "the register `off` places behind the one captured as upvalue i". Consumers want one
// number per variable, so every (i, off) pair that occurs gets its own upvalue number behind the declared ones.
const { functionsOf, facts, walkBlock, walkExpr, blocksOf } = require('./ir');

class UpvalueMap {
  constructor(program) {
    this.extra = new Map(); // function id -> Map 'i,off' -> upvalue number
    this.nups = new Map();
    const closures = [];
    for (const f of functionsOf(program)) {
      this.extra.set(String(f.id), new Map());
      this.nups.set(String(f.id), f.nups);
      this.collect(f);
      for (const c of facts(f).closures) closures.push([f, c]);
    }
    // a child that reaches behind an upvalue its parent only passes on makes the parent need the same range
    for (let changed = true; changed;) {
      changed = false;
      for (const [f, c] of closures) {
        for (const key of this.of(c.fn).keys()) {
          const [i, off] = key.split(',').map(Number), u = c.ups[i - 1];
          if (u && u.kind === 'up' && this.add(f, u.i, off)) changed = true;
        }
      }
    }
  }

  of(fnId) { return this.extra.get(String(fnId)) || new Map(); }

  collect(f) {
    const visit = e => walkExpr(e, x => { if (x.t === 'up' && x.off) this.add(f, x.i, x.off); });
    const stmt = s => { if (s.t === 'set' && s.d.t === 'up') visit(s.d); };
    for (const b of blocksOf(f)) walkBlock(b, { stmt, expr: visit });
  }

  add(f, i, off) {
    const m = this.of(f.id), key = i + ',' + off;
    if (m.has(key)) return false;
    m.set(key, f.nups + m.size + 1);
    return true;
  }

  /** Number of upvalues including the added ones. */
  count(fnId) { return (this.nups.get(String(fnId)) || 0) + this.of(fnId).size; }

  /** Upvalue number (from 1) for up{i, off}. */
  number(fnId, i, off = 0) { return off ? this.of(fnId).get(i + ',' + off) : i; }

  /** Captures of a closure expression in function `fnId`, one per upvalue number of the new function. */
  captures(fnId, closure) {
    const out = closure.ups.map(u => (u && u.kind === 'up' ? { kind: 'up', i: this.number(fnId, u.i, u.off || 0) } : u));
    for (const [key, n] of this.of(closure.fn)) {
      const [i, off] = key.split(',').map(Number), u = closure.ups[i - 1];
      if (u && u.kind === 'reg') out[n - 1] = { kind: 'reg', r: u.r + off };
      else if (u && u.kind === 'up') out[n - 1] = { kind: 'up', i: this.number(fnId, u.i, off) };
      else out[n - 1] = { kind: 'val', e: { t: 'nil' } };
    }
    return out;
  }
}

module.exports = { UpvalueMap };

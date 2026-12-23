'use strict';
/*
 * Headers of generic loops. The compiler puts the three values of a loop into registers, and the results of a call at the end of the list
 * come out as variables of their own:
 *
 *   local children, value = folder:GetChildren()
 *   for _, child in next, children, value do          ->   for _, child in next, folder:GetChildren() do
 *
 * What is missing in a header is nil, so nil at its end goes away: `in next, list, nil do`. Behind a call one nil stays, because
 * `in f() do` takes all results of the call.
 */
const { eachBody, effects, isConst, isMulti, CALLS } = require('../scope');

const VALUES = 3; // iterator, state, first value of the control variable

class Headers {
  constructor({ facts }) {
    this.facts = facts;
    this.changed = 0;
  }

  function(f) { this.block(f.body); }

  block(list) {
    for (let i = 0; i < list.length; i++) {
      eachBody(list[i], b => this.block(b));
      if (list[i].t === 'forin' && this.header(list, i)) i--;
    }
  }

  /** Improves the header of loop list[at]; true when a statement in front of it is gone. */
  header(list, at) {
    const { ex } = list[at];
    while (ex.length > 1 && ex[ex.length - 1].t === 'nil' && !isMulti(ex[ex.length - 2])) {
      ex.pop();
      this.changed++;
    }
    const from = this.source(list, at, ex);
    if (from < 0) return false;
    const { vs, r: [call] } = list[from];
    ex.splice(VALUES - vs.length, vs.length, call);
    list.splice(from, 1);
    this.changed++;
    return true;
  }

  /** Index of `local a, b = call()` whose variables fill the end of the header and are used nowhere else, or -1. */
  source(list, at, ex) {
    if (ex.length !== VALUES) return -1;
    for (let i = at - 1; i >= 0; i--) {
      const s = list[i];
      if (s.t !== 'local') return -1;
      const isSource = s.vs.includes(ex[VALUES - 1].b);
      if (!isSource) { // stays in front of the call
        if (s.r.some(e => effects(e, this.facts) || !(isConst(e) || e.t === 'table' || e.t === 'func'))) return -1;
        continue;
      }
      const first = VALUES - s.vs.length;
      if (first < 0 || s.r.length !== 1 || !(s.r[0].t === 'call' || s.r[0].t === 'method')) return -1;
      if (!s.vs.every((b, j) => ex[first + j].t === 'local_' && ex[first + j].b === b && this.isUsedOnce(b))) return -1;
      // the values in front of the call are read before it now
      return ex.slice(0, first).every(e => !(effects(e, this.facts) & CALLS)) ? i : -1;
    }
    return -1;
  }

  isUsedOnce(b) {
    const v = this.facts.vars.get(b);
    return !!v && v.nr === 1 && v.nw === 0 && !v.captured;
  }
}

module.exports = { Headers };

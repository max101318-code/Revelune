'use strict';
// Captured variables that are never nil or false.
//
//     local count = 0
//     local function play() count = count + 1 ... end
//
// The protection asks `not not count` at the start of play to choose between two keys for the next block, and one of them is wrong. The function
// cannot answer that itself: any other function that shares the variable may assign it. So it is looked up when the program is finished, for the
// functions that have gaps. When such a function has none with the answer, the program is evaluated once more, because the code that came to light
// can assign variables, too. After that the answer has to be right for everything that was found.
const { Dyn, Info, Abs, VTab, VClosure, truthOf } = require('./values');
const { UPV } = require('./state');
const keys = require('./keys');

const NONE = new Set();
const ROUNDS = 3; // evaluations of the program
const SHARE = 0.4; // of the time for the program: with more of it gone nothing is evaluated again

/** Is the value certainly neither nil nor false? */
function isSolid(v) {
  if (v instanceof Dyn) return (v.i && v.i.truth !== undefined ? v.i.truth : truthOf(v.e)) === true;
  if (v instanceof Info) return v.truth === true;
  return v instanceof VTab || v instanceof VClosure || !(v instanceof Abs || v === undefined || v === false);
}

/** The value v is in register or upvalue c, where closures can see it. */
function note(M, c, v) { if (!isSolid(v)) M.loose.add(c); }

class Variables {
  constructor(world) { this.fns = new Set(world.fns); }

  /** Is upvalue c of fn (UPV + its number) such a variable? `open`: a function with gaps that counts as if it had none. */
  isSolid(fn, c, open = null) {
    let isShared = false;
    for (const owner of this.fns) {
      for (const [place, to] of owner.shares) {
        if (![...to.values()].some(([f, q]) => f === fn && q === c)) continue;
        const n = Number(place.slice(1));
        if (place[0] === 'u' ? !this.isSolid(owner, UPV + n, open) : !this.keeps(owner, n, open)) return false;
        isShared = true;
      }
    }
    return isShared;
  }

  /** Do fn and the closures it gave the variable to only assign values that are neither nil nor false? c: its register or upvalue in fn */
  keeps(fn, c, open, seen = new Set()) {
    const name = `${fn.id}/${c}`;
    if (seen.has(name)) return true;
    seen.add(name);
    if (fn.tree) return !fn.tree.writes.includes(c - UPV);
    if (!fn.graph || (!fn.complete && fn !== open) || fn.graph.M.loose.has(c)) return false;
    const to = fn.shares.get(c >= UPV ? `u${c - UPV}` : `r${c}`);
    return !to || [...to.values()].every(([f, q]) => !this.fns.has(f) || this.keeps(f, q, open, seen));
  }
}

/** Looks at the finished program. Returns whether it has to be evaluated once more, with what World.solid says then. */
function learn(world, used) {
  const { fns, solid } = world, variables = new Variables(world);
  if (fns.some(fn => [...fn.solid].some(c => !variables.isSolid(fn, c)))) { // it was wrong: once more without
    world.solid = null;
    return true;
  }
  if (!world.keyed || !solid || ++world.rounds >= ROUNDS || used > SHARE) return false;
  let isNews = false;
  for (const fn of [...fns]) {
    if (fn.complete || fn.error || !fn.graph || solid.has(fn.key)) continue;
    const found = Array.from({ length: fn.nups }, (_, i) => UPV + i + 1).filter(c => variables.isSolid(fn, c, fn));
    solid.set(fn.key, NONE);
    if (!found.length) continue;
    fn.solid = new Set(found);
    if (keys.attempt(world, fn, fn.given, now => !now.failed.size)) { solid.set(fn.key, fn.solid); isNews = true; } else fn.solid = NONE;
  }
  return isNews;
}

module.exports = { NONE, note, learn };

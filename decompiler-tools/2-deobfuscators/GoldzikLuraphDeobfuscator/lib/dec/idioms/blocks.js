'use strict';
/*
 * do ... end around statements whose variables nobody needs afterwards.
 *
 * A function can have 200 local variables at the same time, in every version of Lua. A long script that declares more of them had such blocks
 * in its source. They leave no trace in the byte code, and without them no host loads the result. Which statements the author had put into
 * them cannot be told any more, so there are only as many as necessary, and each one is as short as possible. A few variables of a block may be
 * needed behind it; they are declared in front of it:
 *
 *   local window
 *   do
 *     local theme = loadTheme()
 *     window = createWindow(theme)
 *   end
 */
const { walk, eachBody, declared, loopVars, peakLocals } = require('../scope');

const MAX_LOCALS = 200;
const WANTED = 198; // Lua 5.1 adds a variable of its own to a function with "...", and one stays free
const HIDDEN = 3; // variables that a for loop has for itself
const KEPT = [5, 25, Infinity]; // variables of one block that are declared in front of it: more of them only when nothing else helps

/**
 * The place where a function has more than `limit` variables for the first time: every list of statements around it, from the outside inwards,
 * with the index of the statement; `until`: the condition of the repeat loop the list belongs to, which sees its variables.
 */
function firstOver(list, count, limit, until = null) {
  for (let at = 0; at < list.length; at++) {
    const s = list[at], own = count + loopVars(s).length + (s.t === 'fornum' || s.t === 'forin' ? HIDDEN : 0);
    let inside = null;
    eachBody(s, (body, role) => { inside = inside || firstOver(body, own, limit, role === 'repeat' ? s.c : null); });
    if (inside) return [{ list, at, until }, ...inside];
    count += declared(s).length;
    if (count > limit) return [{ list, at, until }];
  }
  return null;
}

/** What is known about the statements of a list: how many are in each of them, and the last one that mentions a variable declared in the list. */
class Uses {
  constructor(list, until) {
    this.last = new Map(list.flatMap(declared).map(b => [b, -1]));
    const seen = i => ({ expr: e => { if (e.t === 'local_' && this.last.has(e.b)) this.last.set(e.b, i); } });
    this.weights = list.map((s, i) => {
      let n = 0;
      walk([s], { ...seen(i), stat: () => { n++; } });
      return n;
    });
    if (until) walk([{ t: 'return', r: [until] }], seen(list.length));
  }

  /** The statements from .. to became `size` statements, the last of them is a block. */
  replaced(from, to, size) {
    const shift = to - from + 1 - size, inside = this.weights.slice(from, to + 1).reduce((a, b) => a + b, 1);
    for (const [b, i] of this.last) if (i > to) this.last.set(b, i - shift); else if (i >= from) this.last.set(b, from + size - 1);
    this.weights.splice(from, to - from + 1, ...(size > 1 ? [1] : []), inside);
  }
}

// Is part a better than part b? Enough is better than not enough; few variables in front of the block count more than its length.
function isBetter(a, b, need) {
  if (!b) return true;
  const enough = a.freed >= need;
  if (enough !== b.freed >= need) return enough;
  const gain = part => part.freed - 2 * part.kept;
  if (!enough && gain(a) !== gain(b)) return gain(a) > gain(b);
  return a.kept === b.kept ? a.size < b.size : a.kept < b.kept;
}

/**
 * The best part of a list in front of statement `at`: { list, from, to, kept: how many variables are needed behind it, freed: how many are not, size }
 * All variables of a declaration are kept when one of them is.
 */
function partOf({ list, at }, { last, weights }, need, most) {
  const made = list.map(s => declared(s).length), ends = list.map((s, i) => Math.max(i, ...declared(s).map(b => last.get(b))));
  let best = null;
  for (let from = 0; from < at; from++) {
    if (!made[from]) continue;
    const ending = new Uint32Array(list.length + 1); // how many of the variables declared so far are needed until statement i
    let size = 0, count = 0, kept = 0;
    // a label inside of a block cannot be reached from the outside
    for (let to = from; to < at && list[to].t !== 'label' && count - kept < need; to++) {
      size += weights[to];
      count += made[to];
      kept += made[to];
      ending[ends[to]] += made[to];
      kept -= ending[to];
      const part = { list, from, to, kept, freed: count - kept, size };
      if (kept <= most && part.freed > kept && isBetter(part, best, need)) best = part;
    }
  }
  return best;
}

/** A declaration in front of the block takes the place of the one in it. */
function assigned(s) {
  if (s.t === 'localfunc') return [{ t: 'assign', l: [{ t: 'local_', b: s.b }], r: [s.f] }];
  return s.r.length ? [{ t: 'assign', l: s.vs.map(b => ({ t: 'local_', b })), r: s.r }] : [];
}

/** Makes a block of a part. Returns the number of statements that take its place. */
function wrap({ list, from, to }, { last }) {
  const outside = [], needed = s => declared(s).some(b => last.get(b) > to);
  const block = { t: 'do', b: list.slice(from, to + 1).flatMap(s => {
    if (!needed(s)) return [s];
    outside.push(...declared(s));
    return assigned(s);
  }) };
  const made = outside.length ? [{ t: 'local', vs: outside, r: [] }, block] : [block];
  list.splice(from, to - from + 1, ...made);
  return made.length;
}

/** Puts blocks into a function with too many variables. Returns their number. */
function addBlocks(f) {
  if (peakLocals(f) <= MAX_LOCALS) return 0;
  const known = new Map(); // list -> Uses
  for (let added = 0; ; added++) {
    const place = firstOver(f.body, f.params.length, WANTED), need = peakLocals(f) - WANTED;
    if (!place) return added;
    for (const { list, until } of place) if (!known.has(list)) known.set(list, new Uses(list, until));
    let best = null;
    for (const most of KEPT) {
      for (const step of best ? [] : place) {
        const part = partOf(step, known.get(step.list), need, most);
        if (part && isBetter(part, best, need)) best = part;
      }
    }
    if (!best) return added;
    const uses = known.get(best.list);
    uses.replaced(best.from, best.to, wrap(best, uses));
  }
}

module.exports = { addBlocks, MAX_LOCALS };

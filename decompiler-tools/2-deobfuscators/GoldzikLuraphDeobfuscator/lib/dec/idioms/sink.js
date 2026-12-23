'use strict';
/*
 * Moves declarations without a value to the place where the variable is first needed and joins them with the first assignment:
 *
 *   local a, b                         local a = f()
 *   a = f()                     ->     if a then
 *   if a then b = g(a); h(b) end           local b = g(a); h(b)
 *                                      end
 *
 * A declaration may enter a loop only when no value survives from one round to the next: nothing holds the variable (closures), and every
 * round assigns it before reading it.
 */
const { eachExpr, eachSub, walk, leaves } = require('../scope');
const { jumps } = require('./control');

const isLoop = role => role === 'loop' || role === 'repeat';

// Does the expression mention the variable, closures included?
function mentions(e, b) {
  if (e.t === 'local_') return e.b === b;
  if (e.t === 'func') {
    let found = false;
    walk(e.body, { expr: x => { if (x.t === 'local_' && x.b === b) found = true; } });
    return found;
  }
  let found = false;
  eachSub(e, x => { if (!found && mentions(x, b)) found = true; });
  return found;
}

class Sinker {
  constructor(facts) {
    this.facts = facts;
    this.insert = new Map(); // block list -> Map(index -> [binding])
    this.emptied = new Set(); // block lists that lost declarations
    this.moved = 0;
  }

  /** Handles all variables of one function. */
  function(vars) {
    const places = new Map(); // binding -> { v, block, at }
    for (const v of vars) {
      if (v.kind !== 'local' || !isEmpty(v.decl) || v.b.attr || !v.refs.length) continue;
      const place = this.place(v);
      if (place) places.set(v.b, { v, ...place });
    }
    for (const p of places.values()) if (this.worthwhile(p, places)) this.move(p);
  }

  // The statement a declaration can stand in front of, null when it has to stay.
  place(v) {
    const places = v.refs.map(r => this.inFunction(r, v.fn));
    let place = places[0];
    for (let i = 1; i < places.length; i++) place = common(place, places[i]);
    const home = v.block;
    if (place.block.depth < home.depth) return null; // cannot happen in a well-formed tree
    let touched = null;
    for (let b = place.block; b !== home; b = b.up) {
      if (!isLoop(b.role)) continue;
      if (!touched) touched = touchedBy(places);
      if (v.captured || this.carried(b, v, touched)) place = { block: b.up, at: b.at };
    }
    if (home.role === 'repeat' && places.some(p => p.block === home && p.at === home.list.length)) {
      // the condition reads it: Luau refuses a "continue" that jumps over its declaration
      const next = home.list.findIndex((s, i) => i > v.at && jumps([s], 'continue'));
      if (next >= 0 && next < place.at) place = { block: home, at: next };
    }
    if (place.at >= place.block.list.length) place = { block: place.block.up, at: place.block.at }; // only read by "until"
    return place.block === home && place.at <= v.at ? null : place;
  }

  worthwhile(p, places) {
    return p.block !== p.v.block || !this.nothingBetween(p.block, p.v.at, p.at) || this.joins(p, places);
  }

  move({ v, block, at }) {
    let there = this.insert.get(block.list);
    if (!there) this.insert.set(block.list, there = new Map());
    if (!there.has(at)) there.set(at, []);
    there.get(at).push(v.b);
    v.decl.vs = v.decl.vs.filter(b => b !== v.b);
    v.decl.r = [];
    if (!v.decl.vs.length) this.emptied.add(v.block.list);
    this.moved++;
  }

  // The statement of the variable's own function a reference belongs to.
  inFunction(r, fn) {
    let { block, at } = r;
    while (block.fn !== fn) ({ up: block, at } = { up: block.up, at: block.at });
    return { block, at };
  }

  // Only other empty declarations between the declaration and its new place: leave it where it is.
  nothingBetween(home, from, to) {
    for (let i = from + 1; i < to; i++) if (!isEmpty(home.list[i])) return false;
    return true;
  }
  // The assignment there can become the declaration: all its variables arrive together.
  joins({ v, block, at }, places) {
    const s = block.list[at];
    if (s.t !== 'assign' || !s.l.some(l => l.t === 'local_' && l.b === v.b)) return false;
    const arrives = l => {
      const p = l.t === 'local_' && places.get(l.b);
      return p && p.block === block && p.at === at;
    };
    if (!s.l.every(arrives) || new Set(s.l.map(l => l.b)).size < s.l.length) return false;
    return !s.r.some(e => s.l.some(l => mentions(e, l.b))) || (s.l.length === 1 && s.r.length === 1 && s.r[0].t === 'func');
  }

  // May a round of the loop read the value of the round before?
  carried(loop, v, touched) {
    const owner = loop.up.list[loop.at];
    const test = owner.t === 'repeat' && mentions(owner.c, v.b);
    if (test && jumps(loop.list, 'continue')) return true; // the test could run before the assignment
    const r = this.scan(loop.list, v.b, touched, false);
    return r.read || (test && !r.written);
  }

  // Follows a block: read = a read may come first, written = every way through it assigns the variable
  scan(list, b, touched, written) {
    const at = touched.get(list);
    if (!at) return { read: false, written };
    for (const i of [...at].sort((x, y) => x - y)) {
      const s = list[i];
      if (!s) continue; // the condition of a repeat loop
      const r = this.scanStat(s, b, touched, written);
      if (r.read) return r;
      written = r.written;
      if (written) break;
    }
    return { read: false, written };
  }

  scanStat(s, b, touched, written) {
    const READ = { read: true, written: false };
    const reads = e => mentions(e, b);
    switch (s.t) {
      case 'assign':
        if (s.r.some(reads) || s.l.some(l => l.t !== 'local_' && reads(l))) return READ;
        return { read: false, written: written || s.l.some(l => l.t === 'local_' && l.b === b) };
      case 'if': {
        let all = !!s.els;
        for (const c of s.cl) {
          if (reads(c.c)) return READ;
          const r = this.scan(c.b, b, touched, written);
          if (r.read) return r;
          all = all && (r.written || leaves(c.b));
        }
        if (s.els) {
          const r = this.scan(s.els, b, touched, written);
          if (r.read) return r;
          all = all && (r.written || leaves(s.els));
        }
        return { read: false, written: written || all };
      }
      case 'do': return this.scan(s.b, b, touched, written);
      case 'while': case 'fornum': case 'forin': {
        let first = false;
        eachExpr(s, e => { if (reads(e)) first = true; });
        if (first) return READ;
        const r = this.scan(s.body || s.b, b, touched, written);
        return r.read ? r : { read: false, written };
      }
      case 'repeat': {
        const r = this.scan(s.b, b, touched, written);
        if (r.read) return r;
        const sure = r.written && !jumps(s.b, 'break') && !jumps(s.b, 'continue');
        return !r.written && reads(s.c) ? READ : { read: false, written: written || sure };
      }
    }
    let read = false; // compound assignments read their target
    eachExpr(s, e => { if (reads(e)) read = true; });
    return read ? READ : { read: false, written };
  }

  /** Writes the new declarations into the tree. */
  apply() {
    for (const [list, places] of this.insert) {
      const out = [];
      list.forEach((s, i) => {
        const wanted = places.get(i);
        if (wanted) this.write(out, wanted, s);
        else out.push(s);
      });
      replace(list, out);
    }
    for (const list of this.emptied) replace(list, list.filter(s => s.t !== 'local' || s.vs.length));
    return this.moved;
  }

  write(out, wanted, s) {
    if (s.t === 'assign' && s.l.every(l => l.t === 'local_' && wanted.includes(l.b)) && new Set(s.l.map(l => l.b)).size === s.l.length &&
      !s.l.some(l => s.r.some(e => mentions(e, l.b)))) {
      const own = s.l.map(l => l.b), rest = wanted.filter(b => !own.includes(b));
      if (rest.length) out.push({ t: 'local', vs: rest, r: [] });
      out.push({ t: 'local', p: s.p, vs: own, r: s.r });
      return;
    }
    if (s.t === 'assign' && s.l.length === 1 && s.r.length === 1 && s.r[0].t === 'func' && s.l[0].t === 'local_' && wanted.includes(s.l[0].b)) {
      const rest = wanted.filter(b => b !== s.l[0].b); // a function that calls itself
      if (rest.length) out.push({ t: 'local', vs: rest, r: [] });
      out.push({ t: 'localfunc', p: s.p, b: s.l[0].b, f: s.r[0] });
      return;
    }
    out.push({ t: 'local', vs: wanted, r: [] }, s);
  }
}

// The same array with other contents; blocks can be longer than the number of arguments a call takes.
function replace(list, contents) {
  list.length = 0;
  for (const s of contents) list.push(s);
}

// "local a, b" or "local a = nil"
const isEmpty = s => s.t === 'local' && s.r.length <= s.vs.length && s.r.every(e => e.t === 'nil');

function common(p, q) {
  let { block: a, at: i } = p, { block: b, at: j } = q;
  while (a !== b) {
    if (a.depth >= b.depth) ({ up: a, at: i } = { up: a.up, at: a.at });
    else ({ up: b, at: j } = { up: b.up, at: b.at });
  }
  return { block: a, at: Math.min(i, j) };
}

// Statements with references, for every block on the way to them.
function touchedBy(places) {
  const r = new Map();
  for (const p of places) {
    for (let { block, at } = p; block; { up: block, at } = { up: block.up, at: block.at }) {
      const known = r.get(block.list);
      if (known && known.has(at)) break;
      if (known) known.add(at);
      else r.set(block.list, new Set([at]));
      if (!block.up || block.role === 'func') break;
    }
  }
  return r;
}

module.exports = { Sinker, mentions, isEmpty };

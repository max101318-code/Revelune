'use strict';
// Functions whose code is decrypted with a key that comes from outside.
//
// Newer versions decrypt the blocks of a function with numbers the function does not contain. The protection adds a variable to the function
// around it, `local key = 894283238`, which the closure captures, or an argument to the function that every call passes: f(x, 237367316).
// Without the number the interpreter comes to "decrypted code" that depends on an upvalue or an argument (Explorer.wanted). The number is what
// the captured variable holds when the closure is created, or what the first call passes: the code is decrypted when it runs for the first time
// and stays decrypted. The function is evaluated once more with it (Fn.given), beginning with the encrypted code (Explorer.leave).
// The protection uses the same variable for the keys of several functions: one that is called later finds a later number. So every number the
// variable gets while closures share it is tried as well (assigned).
//
// Keys travel the other way as well: a function returns a number next to its real results, and its caller decrypts the next block with it
// or computes the argument of another call from it. When the interpreter cannot go on without the result of a call, the function that was
// called is asked for it. It is evaluated again and follows what it returns there (Fn.traced); when that is the same number at every return
// (Fn.yields), the call gives the number and the caller goes on behind it. The next key can also be left in a variable that the function shares
// with its caller, `mix(369617777)` changes `key`: the function is asked for the number in its upvalue at every return in the same way.
//
// Only code that cannot be decrypted without a number proves that the number is a key. When nothing but a result depends on it, as in
// state = step(state, v), the code has to stay right for every other number: the result only counts for calls that pass the same (Fn.under).
const V = require('./values');
const { UPV, ARG, RES, sameCode } = require('./state');
const { Dyn, UNK } = V;

/** Numbers the variables hold that a new closure captures: UPV + number of the upvalue -> number. */
function captured(M, ups) {
  const values = new Map();
  ups.forEach((u, i) => {
    const v = u.kind === 'reg' ? M.peek(u.r) : u.kind === 'up' ? outer(M, u.i) : undefined;
    if (typeof v === 'number') values.set(UPV + i + 1, v);
  });
  return values;
}
/** What is known about upvalue i of the running function, which passes it on. */
function outer(M, i) {
  const j = M.upIds.get(i), v = j === undefined ? undefined : M.U[j];
  if (typeof v === 'number') return v;
  return M.upWrites.has(i) ? undefined : M.fn.holds.get(UPV + i);
}

const ATTEMPTS = 12; // most sets of numbers one function is evaluated with

/** Evaluates fn again as long as it needs something that `values` contains. */
function supply(world, fn, values) {
  while (needs(fn) && !fn.busy) {
    const { wanted, tested, failed } = fn.graph, isKey = failed.size > 0;
    if (!isKey) {
      const given = withNumbers(fn, wanted, values);
      if (given) suppose(world, fn, given);
      return;
    }
    const given = withNumbers(fn, wanted, values);
    if (given && attempt(world, fn, given)) continue;
    const isKeyFound = [...tested].some(c => {
      const test = withNumbers(fn, [c], values);
      return test && attempt(world, fn, test, hadWrongCode);
    });
    if (isKeyFound) continue;
    if (fn.trusts || !fn.graph.offers) return;
    fn.trusts = true;
    if (!attempt(world, fn, fn.given, solves)) { fn.trusts = false; return; }
  }
}
const needs = ({ graph }) => !!graph && (graph.wanted.size > 0 || (graph.failed.size > 0 && (graph.tested.size > 0 || graph.offers)));
/** What fn is given now and the numbers among `values` that it asks for, or null when that is nothing new. */
function withNumbers(fn, asked, values) {
  const given = new Map(fn.given);
  for (const c of asked) if (!given.has(c) && values.has(c)) given.set(c, values.get(c));
  const attempted = JSON.stringify([fn.trusts, ...given]);
  if (given.size === fn.given.size || fn.tried.has(attempted) || fn.tried.size >= ATTEMPTS) return null;
  fn.tried.add(attempted);
  return given;
}

/** Finds out what fn returns when it gets these numbers. Its code stays as it is. */
function suppose(world, fn, given) {
  const { graph, error, given: before } = fn, first = world.fns.length;
  fn.given = given;
  world.explore(fn);
  const found = [...fn.traced].map(i => [i, constantResult(fn, i)]).filter(([i, v]) => v !== undefined && !fn.yields.has(i));
  if (fn.complete && found.length) {
    for (const [i, v] of found) fn.yields.set(i, v);
    for (const [c, v] of given) if (!before.has(c)) fn.under.set(c, v);
  }
  world.forget(first);
  Object.assign(fn, { graph, error, given: before });
}
/** Does the call that is being evaluated pass the numbers the results of fn were found with? */
const fits = (M, fn, A, numbers) => [...numbers].every(([c, x]) => (c >= ARG ? A[c - ARG - 1] === x : !holdsOther(M, fn, c, x)));
/** Does the running function know that its variable which fn captured as c holds something else than x? */
function holdsOther(M, fn, c, x) {
  return [...M.fn.shares].some(([place, to]) => place[0] === 'r' && [...to.values()].some(([f, q]) => f === fn && q === c) && M.peek(Number(place.slice(1))) !== x);
}

/** A closure of fn takes the variables `ups` of the running function. */
function share(M, fn, ups) {
  ups.forEach((u, i) => {
    if (u.kind === 'val') return;
    const place = u.kind === 'reg' ? 'r' + u.r : 'u' + u.i, { shares, numbers } = M.fn, name = `${fn.id}/${i}`, c = UPV + i + 1;
    if (!shares.has(place)) shares.set(place, new Map());
    if (shares.get(place).has(name)) return;
    shares.get(place).set(name, [fn, c]);
    // When more becomes known about what a closure captures, its instruction makes another function. The instructions that assign the variable
    // later may have run for the first one already, and they do not run again. So their numbers are tried, too; the variable holds what it did.
    const current = fn.holds.get(c);
    for (const v of numbers.get(place) || []) holds(M.w, fn, c, v);
    if (current !== undefined) holds(M.w, fn, c, current);
  });
}
/** The variable in register r, which closures share, gets the number v: functions that are called from now on find this one. */
function assigned(M, r, v) { changed(M.w, M.fn, 'r' + r, v); }
function changed(world, parent, place, v) {
  const { shares, numbers } = parent;
  if (!numbers.has(place)) numbers.set(place, new Set());
  numbers.get(place).add(v);
  for (const [fn, c] of (shares.get(place) || new Map()).values()) holds(world, fn, c, v);
}
function holds(world, fn, c, v) {
  if (fn.holds.get(c) === v) return;
  fn.holds.set(c, v);
  if (fn.graph && (fn.graph.wanted.has(c) || fn.graph.tested.has(c))) supply(world, fn, outside(fn));
  changed(world, fn, 'u' + (c - UPV), v);
}

// isGain(now, before): what this has to achieve when the interpreter did not come to a stop without the knowledge
function attempt(world, fn, given, isGain = () => true) {
  const { graph, error } = fn, before = fn.given, first = world.fns.length;
  fn.given = given;
  world.explore(fn);
  if (plausible(fn.graph, graph) && isGain(fn.graph, graph)) {
    if (fn.graph.M.upWrites.size > graph.M.upWrites.size) restartParents(fn);
    return true;
  }
  // a wrong key makes garbage of the code: everything is taken back
  world.forget(first);
  Object.assign(fn, { graph, error, given: before });
  return false;
}

/**
 * All functions are evaluated. A number that decrypts one of them completely is no wrong key: what is impossible behind it in another one that
 * was given the same number is a mistake of the author, `pcall(function() handler(tool) end)` with a handler that he never assigned.
 */
function confirm(world) {
  const isProven = ([c, v]) => world.fns.some(f => f.complete && f.given.get(c) === v);
  for (const fn of world.fns.filter(f => f.given.size && f.graph && !f.complete && [...f.graph.failed.values()].every(msg => IMPOSSIBLE.test(msg)))) {
    fn.isProven = [...fn.given].every(isProven);
    if (fn.isProven) attempt(world, fn, fn.given, solves);
  }
}

// Code that was decrypted correctly leads to no new problems, except that the next block may need another key. An instruction that waited for a
// key and is impossible now was decrypted with a wrong one.
function plausible(now, before) {
  const placeOf = n => (n.base ? n.base.pc : 0), isEncrypted = msg => msg.startsWith('decrypted code');
  const places = new Set([...before.failed.keys()].map(placeOf)), waited = new Set([...before.failed].filter(([, msg]) => isEncrypted(msg)).map(([n]) => placeOf(n)));
  for (const [n, msg] of now.failed) {
    if (isEncrypted(msg)) continue;
    if (!places.has(placeOf(n)) || (waited.has(placeOf(n)) && IMPOSSIBLE.test(msg))) return false;
  }
  return true;
}
const IMPOSSIBLE = /attempt to |invalid argument |out of bounds/; // errors of the interpreter itself

const solves = (now, before) => now.failed.size < before.failed.size;
/**
 * Were all problems that are gone now behind code that a wrong key had decrypted? The same places have other instructions then. Where a place is just
 * not reached any more, the number has decided a test of the author, and one of his branches would be lost: other callers may bring other numbers.
 */
function hadWrongCode(now, before) {
  if (!solves(now, before)) return false;
  const placeOf = ({ base }) => (base ? `${base.head.id}|${base.pc}` : ''), codes = new Map(), garbage = new Set();
  for (const n of now.order) if (n.base) { const p = placeOf(n); if (codes.has(p)) codes.get(p).push(n.base.code); else codes.set(p, [n.base.code]); }
  const todo = before.order.filter(n => codes.has(placeOf(n)) && !codes.get(placeOf(n)).some(code => sameCode(code, n.base.code)));
  const follow = term => { if (term && term.t === 'goto') todo.push(term.to); else if (term && term.t === 'if') { follow(term.a.term); follow(term.b.term); } };
  while (todo.length) { const n = todo.pop(); if (!garbage.has(n)) { garbage.add(n); follow(n.term); } }
  const failing = new Set([...now.failed.keys()].map(placeOf));
  return [...before.failed.keys()].every(n => garbage.has(n) || failing.has(placeOf(n)));
}

// The function turned out to write more variables than its creators thought when they went on.
function restartParents(fn) {
  for (let p = fn.parent; p; p = p.parent) if (p.busy && p.graph) p.graph.restart = true;
}

/** A closure whose function is known is called with the arguments A. */
function called(world, M, fn, A) {
  A.forEach((v, i) => { if (typeof v === 'number' && !fn.passed.has(ARG + i + 1)) fn.passed.set(ARG + i + 1, v); });
  if (!fn.busy && needs(fn)) supply(world, fn, outside(fn));
  // an argument the function is evaluated with has to be a number here as well: it may come out of an earlier call
  for (const c of fn.given.keys()) {
    const v = c >= ARG ? A[c - ARG - 1] : undefined;
    if (v instanceof Dyn) for (const q of M.originsOf(v.e)) M.blame.add(q);
  }
}
/** Everything that is known about the numbers fn gets from outside. */
const outside = fn => new Map([...fn.holds, ...fn.passed]);

// ---- results ----------------------------------------------------------------------------------------------------------------------------

/** The call with this id goes to fn and passes the arguments A. */
function site(M, id, fn, A) {
  const fns = M.callees.get(id);
  if (fns) fns.add(fn); else M.callees.set(id, new Set([fn]));
  M.passes.set(id, new Set(A.flatMap(v => (v instanceof Dyn ? M.originsOf(v.e) : []))));
  if (fn.under.size && fits(M, fn, A, fn.under)) M.fitting.add(id);
}

/** Result i of the call when it is certain: a number that every function it may go to always returns there. */
function known(M, id, i) {
  const fns = M.callees.get(id);
  let v;
  if (fns) for (const fn of fns) { const x = fn.under.size && !M.fitting.has(id) ? undefined : fn.yields.get(i); if (x === undefined || (v !== undefined && x !== v)) return undefined; v = x; }
  return v;
}

/** 'u3': the function captured the variable in this register as its upvalue 3. */
function upvalueOf(M, fn, place) {
  for (const [f, c] of (M.fn.shares.get(place) || new Map()).values()) if (f === fn) return 'u' + (c - UPV);
  return null;
}
/** What the call leaves in register r, a number when that is certain. */
function left(M, { fn, A }, r) {
  const u = upvalueOf(M, fn, 'r' + r), v = u ? fn.yields.get(u) : undefined;
  if (v === undefined) return UNK;
  // it was found out with these numbers, another call may leave another one
  return fits(M, fn, A, fn.given) && fits(M, fn, A, fn.under) ? v : UNK;
}

// is a value certainly neither nil nor false?
function isTrue(v) {
  if (v instanceof Dyn) return v.i && v.i.truth !== undefined ? v.i.truth : V.truthOf(v.e) === true;
  return !(v instanceof V.Abs) && v !== undefined && v !== false;
}
/**
 * Is result i of the call neither nil nor false, whatever happens in the function? The interpreter asks that where the program does not:
 * `not not text` behind `text = clock(time())` chooses between two keys for the next block, and one of them is wrong. Most tests are those of the
 * author, and he wants to read what he wrote: only a function with gaps makes use of it (Fn.trusts).
 */
function isTrueResult(M, id, i) {
  const fns = M.w.keyed ? M.callees.get(id) : null;
  const isTrueThere = !!fns && [...fns].every(fn => {
    if (!fn.complete || fn.busy || !fn.graph) return false;
    if (!fn.truths || fn.truths.graph !== fn.graph) {
      const lists = fn.graph.order.flatMap(n => n.truths || []);
      fn.truths = { graph: fn.graph, all: lists.length ? lists.reduce((a, b) => a.map((x, k) => x && !!b[k])) : [] };
    }
    return !!fn.truths.all[i - 1];
  });
  if (isTrueThere) M.fn.graph.offers = true;
  return isTrueThere && M.fn.trusts;
}

/** Node n returns: notes which results are neither nil nor false, the ones callers wait for, and what those are computed from. */
function returned(graph, n) {
  const { M, fn } = graph;
  (n.truths || (n.truths = [])).push(M.ret.pre.map(isTrue));
  if (!fn.traced.size) return;
  const values = new Map();
  for (const i of fn.traced) {
    const v = typeof i === 'number' ? M.nth(M.ret, i - 1) : shared(M, Number(i.slice(1)));
    values.set(i, v);
    if (v instanceof Dyn && !isOwn(M, fn, v, i)) for (const c of M.originsOf(v.e)) M.blame.add(c);
  }
  (n.returns || (n.returns = [])).push(values);
}
// what upvalue n of the running function holds
function shared(M, n) {
  const j = M.upIds.get(n), v = j === undefined ? undefined : M.U[j];
  return typeof v === 'number' ? v : new Dyn({ t: 'up', i: n, off: 0 });
}
// a function that returns what it got from calling itself says nothing new
function isOwn(M, fn, v, i) {
  const fns = v instanceof Dyn && v.e.t === 'res' && v.e.i === i ? M.callees.get(v.e.id) : null;
  return !!fns && fns.size === 1 && fns.has(fn);
}

/** The number that is result i at every return of fn. */
function constantResult(fn, i) {
  let v;
  for (const n of fn.graph.order) {
    for (const values of n.returns || []) {
      const x = values.get(i);
      if (isOwn(fn.graph.M, fn, x, i)) continue;
      if (typeof x !== 'number' || (v !== undefined && x !== v)) return undefined;
      v = x;
    }
  }
  return v;
}

function trace(world, fn, i) {
  if (fn.busy || !fn.graph || fn.error) return false;
  const before = fn.yields.get(i);
  if (!fn.traced.has(i)) {
    fn.traced.add(i);
    world.explore(fn);
    supply(world, fn, outside(fn));
  }
  const v = constantResult(fn, i);
  if (v !== undefined) fn.yields.set(i, v);
  return fn.yields.get(i) !== before;
}

/** Looks for the results of calls the evaluation of the graph waits for, and lets it go on behind the calls. */
function answer(graph) {
  const { M, w } = graph;
  for (const c of graph.wanted) {
    if (c < RES || graph.tried.has(c)) continue;
    graph.tried.add(c);
    const { id, i } = M.results[c - RES];
    let news = false;
    for (const fn of M.callees.get(id) || []) {
      const asked = typeof i === 'number' ? i : upvalueOf(M, fn, i);
      if (asked && trace(w, fn, asked)) news = true;
    }
    if (news) graph.callAgain(id);
  }
}

/**
 * The program compares these components of node n with a large number. When they come from calls of its own functions, the test can be one of the
 * protection:
 *
 *     service, key = getService("Lighting", 289601205) ... if key == 290964933 then <fake> end
 *
 * Nothing in the fake has to be impossible. It can lead back to the beginning and change the keys on the way, which looks like a loop that
 * decrypts its code anew in every round and never ends. So the functions are asked for these results, too. Every call of them is evaluated once
 * more then: the numbers are arguments of other calls.
 *
 * A captured variable or an argument that is compared like that can choose between two keys for the same block. With the wrong one the code there is
 * garbage, so its number is tried when the function has gaps (Explorer.tested, hadWrongCode).
 */
function compared(graph, n, comps) {
  const { M, w } = graph, answered = new Set();
  for (const c of graph.resultsBehind(n, comps)) {
    const { id, i } = M.results[c - RES];
    if (typeof i === 'number') for (const fn of M.callees.get(id)) if (consult(w, fn, i)) answered.add(fn);
  }
  if (answered.size) for (const [id, fns] of M.callees) if ([...fns].some(fn => answered.has(fn))) graph.callAgain(id);
}
/**
 * Asks fn for result i. Most comparisons are those of the author, and following one of his values can unroll a loop without end. A key is found
 * with little effort, and the code of fn stays what it was.
 */
function consult(world, fn, i) {
  if (!fn.complete || fn.busy || fn.yields.has(i) || fn.consulted.has(i)) return false;
  fn.consulted.add(i);
  const { graph, error, traced } = fn, first = world.fns.length, { runs } = world.opt;
  fn.traced = new Set(traced).add(i);
  world.opt.runs = Math.min(runs, 2 * graph.runs + 500);
  world.explore(fn);
  supply(world, fn, outside(fn));
  const v = fn.complete ? constantResult(fn, i) : undefined;
  if (v !== undefined) fn.yields.set(i, v);
  world.opt.runs = runs;
  world.forget(first);
  Object.assign(fn, { graph, error, traced });
  return fn.yields.has(i);
}

module.exports = { captured, supply, attempt, confirm, share, assigned, called, site, known, isTrueResult, left, returned, answer, compared };

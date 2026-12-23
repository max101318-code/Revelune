'use strict';
// Captured variables that hold the same number all the time.
//
// Newer versions add variables with large numbers to the functions of a program and test them wherever closures can see them:
//
//     key = 899427181 ... if 733499852 < key then <the author's code> else <a fake> end
//
// The fake never runs. It ends in bytes that are no code, and it assigns the keys, so that they look like variables that change. As soon as a
// function compares such a number the program is evaluated on the assumption that whoever assigns the variable assigns this number again: calls
// do not change it, and closures find it when they start. The function that owns the variable checks that when it is finished, in the code that
// is left. If the assumption was wrong it is evaluated once more and hands the variable on as what it is.
//
// v15.2 gives the variable its number only when the closure exists:
//
//     key = 150619185; button.Activated:Connect(function() if key + 442992790 ~= 298360580 then ... end end); key = 215125436
//
// Nobody can see the first number, so the closure finds the second one whenever it runs. That is the next assumption (Fn.later).
const { visit } = require('./values');
const { UPV } = require('./state');

const ROUNDS = 6; // evaluations of an owner; after that none of its variables counts as a constant
const VARIOUS = null; // instead of the number: more than one value

const isLarge = v => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) > 65536;

/**
 * What a new closure can rely on: `values`, UPV + number of the upvalue -> number, and `unsure`, the upvalues that proved to be no constants.
 * `early`: what those variables hold now that get their number later.
 */
function captured(M, ups) {
  const values = new Map(), unsure = new Set(), early = new Map(), { fn } = M;
  ups.forEach((u, i) => {
    if (u.kind === 'val') return;
    const own = u.kind === 'reg';
    if (own ? fn.changing.has(u.r) : fn.unsure.has(UPV + u.i)) { unsure.add(UPV + i + 1); return; }
    const v = own ? M.peek(u.r) : M.U[M.upComp(u.i)], later = own ? fn.later.get(variableOf(u.r, v)) : undefined;
    if (later !== undefined) early.set(UPV + i + 1, v);
    if (isLarge(v)) values.set(UPV + i + 1, later === undefined ? v : later);
  });
  return { values, unsure, early };
}

/** A register has one variable after the other. The number a variable begins with is its own: the protection draws them at random. */
const variableOf = (r, v) => `${r}=${v}`;

/** Part of the identity of a function that is evaluated with these constants. */
const identity = ({ values, unsure, early }) => [...values].map(([c, v]) => `|${c - UPV}=${v}`).join('') + [...unsure].map(c => `|${c - UPV}?`).join('')
  + [...early].map(([c, v]) => `|${c - UPV}<${v}`).join('');

/**
 * Does the program use such keys? It does when a function that captures a large number compares one with something it does not know, or
 * compares a variable that holds one: `if key == otherKey then <fake> end`.
 */
function wanted(world, fn) {
  if (world.predicates || !fn.graph || !fn.known.values.size || !(fn.graph.M.comparesLarge || comparesKeys(fn))) return false;
  world.predicates = true;
  return true;
}

const COMPARISONS = new Set(['==', '~=', '<', '<=', '>', '>=']);
function comparesKeys({ graph, known }) {
  const isKey = e => e.t === 'up' && known.values.has(UPV + e.i), copies = new Set(), compared = [];
  walk(graph, s => { if (s.t === 'set' && s.d.t === 'reg' && isKey(s.e)) copies.add(s.d.i); },
    e => { if (e.t === 'bin' && COMPARISONS.has(e.op)) compared.push(e.l, e.r); });
  return compared.some(e => isKey(e) || (e.t === 'reg' && copies.has(e.i)));
}

/** The function assigns upvalue i the value v: is that what the variable holds anyway? Most variables are no constants, and nil is a value, too. */
function holdsAlready(M, i, v) {
  const { values } = M.fn.known, c = UPV + i;
  return M.w.predicates && values.has(c) && values.get(c) === v;
}

/** Unknown code runs: does upvalue component j, which holds v, survive that? */
function survives(M, j, v) {
  const { fn } = M, c = UPV + M.upKeys[j];
  if (!M.w.predicates || !isLarge(v) || fn.unsure.has(c)) return false;
  note(fn.assumes, c, v);
  return true;
}

const note = (map, k, v) => { map.set(k, map.has(k) && map.get(k) !== v ? VARIOUS : v); };

// ---- proof ----------------------------------------------------------------------------------------------------------

/** Calls f for the expressions of a statement. */
function parts(s, f) {
  for (const k of ['d', 'e', 'o', 'k', 'v', 'a', 'vals', 'tail']) {
    if (Array.isArray(s[k])) s[k].forEach(f); else if (s[k] && s[k].t) f(s[k]);
  }
}

/** Calls onStatement(s, node) and onExpression(e) for everything in the graph. */
function walk(graph, onStatement, onExpression) {
  const expr = x => visit(x, onExpression);
  const stmt = (s, n) => { onStatement(s, n); parts(s, expr); };
  const term = (t, n) => {
    if (!t) return;
    if (t.t === 'return') t.e.forEach(expr);
    if (t.t !== 'if') return;
    expr(t.c);
    for (const arm of [t.a, t.b]) { arm.stmts.forEach(s => stmt(s, n)); term(arm.term, n); }
  };
  for (const n of graph.order) { (n.stmts || []).forEach(s => stmt(s, n)); term(n.term, n); }
}

const valueOf = s => (s.e.t === 'num' ? s.e.v : VARIOUS);
const isCrash = s => s.t === 'call' && s.e.f.t === 'global' && s.e.f.v === 'LPH_CRASH';

/**
 * Nodes behind which somebody can still see a variable: a call, an access to a table with metamethods, the way back to the caller, a gap. The macro
 * LPH_CRASH() clears all registers, the captured ones as well, and then never ends: what it assigns is no other value of a key.
 */
function watched(graph) {
  const seen = new Set(), before = new Map(), todo = [];
  const watch = n => { if (!seen.has(n)) { seen.add(n); todo.push(n); } };
  const look = (n, { stmts, term }) => {
    for (const s of stmts || []) {
      if (isCrash(s)) return;
      if (s.t !== 'set' || s.d.t === 'global') watch(n);
      else visit(s.e, e => { if (e.t === 'index' || e.t === 'call') watch(n); });
    }
    if (!term || (term.t !== 'goto' && term.t !== 'if')) watch(n);
    else if (term.t === 'if') { look(n, term.a); look(n, term.b); } else if (before.has(term.to)) before.get(term.to).push(n); else before.set(term.to, [n]);
  };
  for (const n of graph.order) look(n, n);
  while (todo.length) (before.get(todo.pop()) || []).forEach(watch);
  return seen;
}

/**
 * The closures fn creates and what it assigns where somebody can see it, itself and through them: upvalues (UPV + number) and its own registers ->
 * number or VARIOUS.
 */
function summary(world, fn) {
  const { graph } = fn;
  if (fn.summary && fn.summary.graph === graph) return fn.summary;
  const sum = fn.summary = { graph, closures: [], up: new Map(), own: new Map() };
  if (fn.tree) for (const i of fn.tree.writes) sum.up.set(UPV + i, VARIOUS);
  if (!graph) return sum;
  const visible = watched(graph);
  walk(graph, (s, n) => {
    if (s.t !== 'set' || !visible.has(n)) return;
    const v = valueOf(s);
    if (s.d.t === 'up') note(sum.up, UPV + s.d.i, v);
    else if (s.d.t === 'reg' && n.captured && n.captured.has(s.d.i)) note(sum.own, s.d.i, v);
  }, e => { if (e.t === 'closure') sum.closures.push(e); });
  for (const e of sum.closures) {
    const { up } = summary(world, world.fnById(e.fn));
    e.ups.forEach((u, i) => {
      if (u.kind !== 'val' && up.has(UPV + i + 1)) note(u.kind === 'reg' ? sum.own : sum.up, u.kind === 'reg' ? u.r : UPV + u.i, up.get(UPV + i + 1));
    });
  }
  return sum;
}

const isWritten = e => e.t === 'num' || e.t === 'str' || e.t === 'nil' || e.t === 'true' || e.t === 'false';
/**
 * Can somebody look at captured variables while the expression is computed? Operators call metamethods like calls and fields do, and when one fails
 * the function is left with what the variables hold at this moment. `x == 1` does neither.
 */
function isWatched(x) {
  let found = false;
  visit(x, e => {
    if (e.t === 'index' || e.t === 'call') found = true;
    else if (e.t === 'un') found = found || (e.op !== 'not' && !isWritten(e.e));
    else if (e.t === 'bin' && e.op !== 'and' && e.op !== 'or') {
      const written = isWritten(e.l) + isWritten(e.r);
      if (written < (e.op === '==' || e.op === '~=' ? 1 : 2)) found = true;
    }
  });
  return found;
}
/** Does the statement let other code run, which may look at captured variables? */
const letsRun = s => s.t !== 'set' || s.d.t === 'global' || isWatched(s.e);
const setsRegister = (s, r) => s.t === 'set' && s.d.t === 'reg' && s.d.i === r;
const closes = (s, r) => s.t === 'closeall' || (s.t === 'close' && s.i === r);
/** Calls f(function, upvalue) for the new closures of a statement that take register r: the upvalue is UPV + its number. */
function captures(world, s, r, f) {
  parts(s, x => visit(x, e => {
    if (e.t === 'closure') e.ups.forEach((u, i) => { if (u.kind === 'reg' && u.r === r) f(world.fnById(e.fn), UPV + i + 1); });
  }));
}

/**
 * Who can run the closures that took the variable in register r? A local function is nobody else's as long as it only lies in registers. Once it
 * is called, stored or passed on it is `out`, and from then on every call may lead to it. `places`: registers and temporaries that hold such a
 * closure, or one that can reach it.
 */
class Reach {
  // `shared`: registers that got into the hands of a closure since the node began. The set `places` belongs to several states, it is never changed.
  constructor(r, places = NOWHERE, out = false, shared = NOWHERE) { this.r = r; this.places = places; this.out = out; this.shared = shared; }
  copy() { return new Reach(this.r, this.places, this.out, this.shared); }
  /** The same at the start of the next node. */
  next() { return new Reach(this.r, this.places, this.out); }
  /** Takes over what holds on another path, returns whether that was more. */
  join({ places, out }) {
    const isMore = (out && !this.out) || [...places].some(p => !this.places.has(p));
    if (isMore) { this.places = new Set([...this.places, ...places]); this.out = this.out || out; }
    return isMore;
  }
  /** Is there such a closure in the expression, or a new one that takes the variable or can reach one that has it? */
  isIn(x) {
    let found = false;
    visit(x, e => {
      if (this.places.has(placeOf(e)) || (e.t === 'closure' && e.ups.some(u => u.kind === 'reg' && (u.r === this.r || this.places.has('r' + u.r))))) found = true;
    });
    return found;
  }
  /** The statement s of node n runs. */
  pass(s, n) {
    if (closes(s, this.r)) { this.places = NOWHERE; this.shared = without(this.shared, this.r); this.out = false; return; } // a new variable
    if (s.t === 'set') this.assign(s, n); else parts(s, x => { if (this.isIn(x)) this.out = true; });
    parts(s, x => visit(x, e => { if (e.t === 'closure') this.shared = new Set([...this.shared, ...e.ups.filter(u => u.kind === 'reg').map(u => u.r)]); }));
  }
  assign({ d, e }, n) {
    const has = this.isIn(e), to = placeOf(d), isMoved = e.t === 'closure' || placeOf(e) !== null;
    // whoever captured the register it is moved to may be out already
    const isShared = d.t === 'reg' && ((n.captured && n.captured.has(d.i)) || this.shared.has(d.i));
    if (has && (!isMoved || !to || isShared)) this.out = true;
    if (to) this.places = has ? new Set([...this.places, to]) : without(this.places, to);
  }
}
const NOWHERE = new Set(), without = (set, x) => (set.has(x) ? new Set([...set].filter(y => y !== x)) : set);
const placeOf = e => (e.t === 'reg' ? 'r' + e.i : e.t === 'var' ? 'v' + e.n : null);

/** What Reach says about register r at the start of every node. */
function reaches(graph, r) {
  const at = new Map([[graph.order[0], new Reach(r)]]), todo = [graph.order[0]], waits = new Set(todo);
  const follow = (n, { stmts, term }, state) => {
    for (const s of stmts || []) { if (isCrash(s)) return; state.pass(s, n); }
    if (!term) return;
    if (term.t === 'if') { follow(n, term.a, state.copy()); follow(n, term.b, state); }
    if (term.t !== 'goto') return;
    const known = at.get(term.to);
    if (!known) at.set(term.to, state.next()); else if (!known.join(state)) return;
    if (!waits.has(term.to)) { waits.add(term.to); todo.push(term.to); }
  };
  while (todo.length) { const n = todo.pop(); waits.delete(n); follow(n, n, at.get(n).copy()); }
  return at;
}

/**
 * Can somebody see what register r holds at a place, before it gets another value? Returns a function that answers that for the place in front of
 * statement i of a block (of node n, or of the arm of a branch in it), where `state` is what Reach says.
 */
function sight(graph, r, at) {
  const seen = new Set(), before = new Map(), todo = [];
  const look = (n, { stmts, term }, i, state, further) => {
    for (const s of (stmts || []).slice(i)) {
      if (isCrash(s)) return false;
      if (closes(s, r)) return state.out || state.places.size > 0; // the closures keep the variable with what it holds now
      state.pass(s, n);
      if (state.out && letsRun(s)) return true;
      if (setsRegister(s, r)) return false;
    }
    if (!term) return true; // the time was up
    if (term.t === 'goto') return further(term.to);
    if (term.t === 'if') {
      if (state.out && isWatched(term.c)) return true;
      const a = look(n, term.a, 0, state.copy(), further), b = look(n, term.b, 0, state, further);
      return a || b;
    }
    if (term.t === 'return' && term.e.some(x => state.isIn(x))) return true;
    return state.out || term.t === 'unknown';
  };
  const reach = n => { if (!seen.has(n)) { seen.add(n); todo.push(n); } };
  for (const [n, state] of at) {
    const note = to => { if (before.has(to)) before.get(to).push(n); else before.set(to, [n]); return false; };
    if (look(n, n, 0, state.copy(), note)) reach(n);
  }
  while (todo.length) (before.get(todo.pop()) || []).forEach(reach);
  return (n, block, i, state) => look(n, block, i, state.copy(), to => seen.has(to));
}

/**
 * Registers are used again: when the scope of a key ends, its register may go to a variable of the author. As both are captured, a `close` lies
 * between them. Looks at the variables of register r that closures take for constants, and returns those that hold something else when somebody can
 * see them: { assumed: number or VARIOUS, own: the values the function itself leaves there }.
 */
function doubtful(world, fn, r) {
  const { graph } = fn, takes = e => e.ups.some(u => u.kind === 'reg' && u.r === r), at = reaches(graph, r);
  // calls that were replaced by their results are not in the graph: then every value counts that is there before anything else runs
  const isRun = summary(world, fn).closures.some(e => takes(e) && world.fnById(e.fn).hidden), visible = isRun && watched(graph);
  const isSeen = isRun ? n => visible.has(n) : sight(graph, r, at), isCaptured = n => Boolean(n.captured) && n.captured.has(r);
  const joined = new Map(), assumed = new Map(), own = new Map(), assigned = new Map(), uses = [];
  // A variable is named by a place where it is in the register: a node, or an object of its own behind a `close`.
  const variable = x => {
    for (let to = joined.get(x); to !== undefined; to = joined.get(x)) {
      if (joined.has(to)) joined.set(x, joined.get(to)); // the next search is shorter: main can have 100000 nodes in a row
      x = to;
    }
    return x;
  };
  const holds = (place, v) => uses.push([own, place, v], [assigned, place, v]);
  const take = (s, place, isSeenNow) => captures(world, s, r, ({ assumes, known, summary: { up } }, c) => {
    if (assumes.has(c)) uses.push([assumed, place, assumes.get(c)]);
    if (up.has(c)) uses.push([assigned, place, up.get(c)]);
    const v = known.early.has(c) ? known.early.get(c) : known.values.get(c); // what the variable holds when the closure is made
    if (v !== undefined && isSeenNow()) holds(place, v);
  });
  const follow = (n, block, place, isHeld, state) => {
    const { stmts, term } = block;
    (stmts || []).forEach((s, i) => {
      const isSeenBehind = () => isSeen(n, block, i + 1, state);
      state.pass(s, n);
      take(s, place, isSeenBehind);
      isHeld = isHeld || state.shared.has(r);
      if (closes(s, r)) { place = {}; isHeld = false; } else if (isHeld && setsRegister(s, r) && isSeenBehind()) holds(place, valueOf(s));
    });
    if (!term) return;
    if (term.t === 'return') take(term, place, () => true);
    if (term.t === 'if') { take({ e: term.c }, place, () => true); follow(n, term.a, place, isHeld, state.copy()); follow(n, term.b, place, isHeld, state); }
    if (term.t !== 'goto' || !isCaptured(term.to)) return; // no closure has it there: whoever captures it next begins a variable
    const [a, b] = [variable(place), variable(term.to)];
    if (a !== b) joined.set(a, b);
  };
  for (const [n, state] of at) follow(n, n, n, isCaptured(n), state.copy());
  for (const [map, place, v] of uses) note(map, variable(place), v);
  return [...assumed].filter(([x, v]) => v === VARIOUS || (assigned.has(x) && assigned.get(x) !== v)).map(([x, v]) => ({ assumed: v, own: own.get(x) }));
}

/**
 * Looks at the finished function fn: what do its closures and the function itself take for constant, and what is assigned? Returns true when one
 * of its own variables was taken for a constant and is none: then fn has to be evaluated again.
 */
function refuted(world, fn) {
  const { graph } = fn;
  if (!world.predicates || !graph) return false;
  const assumed = new Map(), early = new Set(), { closures, up, own } = summary(world, fn);
  for (const e of closures) {
    const { assumes, known } = world.fnById(e.fn);
    e.ups.forEach((u, i) => {
      if (u.kind !== 'val' && assumes.has(UPV + i + 1)) note(u.kind === 'reg' ? assumed : fn.assumes, u.kind === 'reg' ? u.r : UPV + u.i, assumes.get(UPV + i + 1));
      if (known.early.has(UPV + i + 1)) early.add(u.r);
    });
  }
  graph.M.upWrites = new Set([...up.keys()].map(c => c - UPV));
  const wrong = new Map();
  for (const [r, v] of assumed) {
    if (v !== VARIOUS && !early.has(r) && (!own.has(r) || own.get(r) === v)) continue;
    const variables = doubtful(world, fn, r);
    if (variables.length) wrong.set(r, variables);
  }
  if (!wrong.size) return false;
  if (++fn.rounds >= ROUNDS) for (const r of assumed.keys()) fn.changing.add(r);
  else for (const [r, variables] of wrong) if (!variables.every(x => supposeLater(fn, r, x))) fn.changing.add(r);
  return true;
}

/** The function itself gives the variable one other number, before anybody can see it: does it hold that one all the time? Each is tried once. */
function supposeLater(fn, r, { assumed, own }) {
  if (assumed === VARIOUS || !isLarge(own) || own === assumed) return false;
  const x = variableOf(r, assumed);
  if (fn.later.has(x) || [...fn.later].some(([y, v]) => v === assumed && y.startsWith(`${r}=`))) return false;
  fn.later.set(x, own);
  return true;
}

module.exports = { captured, identity, wanted, holdsAlready, survives, refuted };

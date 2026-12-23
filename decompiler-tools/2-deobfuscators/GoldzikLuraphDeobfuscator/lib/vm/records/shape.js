'use strict';
/*
 * Interpreters whose instructions are records (v1 - v12): code[pc] = { opcode, A, B, C, ... }, one handler per opcode of Lua 5.1.
 *
 *   while true do                                          while true do
 *     local ins = code[pc]                                   local ins = code[pc]
 *     pc = pc + 1                                            local op = ins[1]  pc = pc + 1
 *     local done, a, b = handlers[ins[1] + 1](ins)           if op <= 17 then ... <binary search> ... end
 *     if done then return a, b end
 *   end                                                    end
 *
 * Only the shape of the source counts, no names and no opcodes.
 */
const { strip, INFINITE, eachStat, eachExpr, subExprs } = require('../pe/syntax');

const localOf = e => (e && strip(e).t === 'local_' ? strip(e).b : null);
const isConstant = e => ['num', 'str'].includes(strip(e).t);
const COMPARISONS = new Set(['<', '<=', '>', '>=', '==', '~=']);

/** f(e) for every expression below the statements, those of nested functions included if `deep`. */
function eachExprIn(list, f, deep) {
  eachStat(list, s => { for (const e of subExprs(s)) eachExpr(e, f); }, deep);
}

/** Is e `b + 1`? */
const isNext = (e, b) => e.t === 'bin' && e.op === '+' && localOf(e.l) === b && strip(e.r).t === 'num' && strip(e.r).v === 1;

/** [variable, expression] for every variable that the statement sets to a value of its own. */
function assignments(s) {
  if (s.t !== 'local' && s.t !== 'assign') return [];
  const targets = s.t === 'local' ? s.vs : s.l.map(localOf);
  return targets.map((b, i) => [b, s.r[i] && strip(s.r[i])]).filter(([b, e]) => b && e);
}

/** `ins = code[pc]` and `pc = pc + 1` side by side in the body of a loop: { ins, code, pc }, or null. */
function fetchOf(loop) {
  const loads = [], counted = new Set();
  for (const s of loop.b) {
    if (s.t === 'compound' && s.op === '+' && localOf(s.l) && strip(s.r).t === 'num' && strip(s.r).v === 1) counted.add(localOf(s.l));
    for (const [b, e] of assignments(s)) {
      if (e.t === 'index' && localOf(e.k)) loads.push({ ins: b, code: strip(e.o), pc: localOf(e.k) });
      if (isNext(e, b)) counted.add(b);
    }
  }
  return loads.find(x => counted.has(x.pc)) || null;
}

/**
 * Is the fetched value a record that selects a handler? Its fields are read, it is never compared or calculated with itself.
 * -> 'table' (handlers[ins.op](ins)), 'search' (comparisons in the loop) or null
 */
function selectsHandler(loop, ins) {
  let fields = 0, plain = 0, calls = 0, comparisons = 0;
  eachExprIn(loop.b, e => {
    if (e.t === 'index' && localOf(e.o) === ins) fields++;
    if (e.t === 'bin' && (localOf(e.l) === ins || localOf(e.r) === ins)) plain++;
    if (e.t === 'bin' && COMPARISONS.has(e.op) && (isConstant(e.l) || isConstant(e.r))) comparisons++;
    if (e.t === 'call' && strip(e.f).t === 'index' && e.a.some(a => localOf(a) === ins)) calls++;
  }, false);
  if (fields === 0 || plain > 0) return null;
  return calls > 0 ? 'table' : comparisons > 3 ? 'search' : null;
}

/**
 * The jumps of Lua 5.1 are relative: pc = pc + sBx. Later versions of the obfuscator (v13 on) have instructions of their own, which do more
 * than one opcode of Lua and jump to absolute positions: pc = ins[7].
 */
function jumpsRelatively(pc) {
  let absolute = false;
  eachStat(pc.fn.body, s => {
    if (s.t !== 'assign') return;
    for (const [b, e] of assignments(s)) {
      const isStart = e.t === 'num'; // the oldest version sets the variable up with an assignment
      if (b === pc && !isStart && !(e.t === 'bin' && e.op === '+' && (localOf(e.l) === pc || localOf(e.r) === pc))) absolute = true;
    }
  }, true);
  return !absolute;
}

/**
 * Is `inner` only called in place by the function around it, `pcall(inner)` or `inner()`? Then both together are one function of the program.
 * The variable that holds it is needed later, so the answer is { name } (null for a function literal), or null for "no".
 */
function calledInPlace(inner) {
  const outer = inner.parent;
  if (!outer) return null;
  let name = null, called = false, escapes = false;
  eachStat(outer.body, s => {
    if (s.t === 'localfunc' && s.f === inner) name = s.b;
    for (const [b, e] of assignments(s)) if (e === inner) name = b;
  });
  const isInner = e => strip(e) === inner || (name !== null && localOf(e) === name);
  eachStat(outer.body, s => {
    if (s.t === 'return' && s.r.some(isInner)) escapes = true;
    for (const x of subExprs(s)) {
      eachExpr(x, e => {
        if (e.t === 'call' && (isInner(e.f) || (e.a.length > 0 && isInner(e.a[0])))) called = true;
        if (e.t === 'table' && e.it.some(item => isInner(item.v))) escapes = true;
      });
    }
  });
  return called && !escapes ? { name } : null;
}

/** The record interpreter that starts in function `f`: { node, runner, name, loop, fetch }, or null. */
function interpreterIn(f) {
  let found = null;
  eachStat(f.body, s => {
    if (found || !INFINITE(s)) return;
    const fetch = fetchOf(s), way = fetch && selectsHandler(s, fetch.ins);
    if (way && jumpsRelatively(fetch.pc)) found = { node: f, runner: f, name: null, loop: s, fetch, byTable: way === 'table' };
  });
  for (let place; found && (place = calledInPlace(found.node));) {
    if (found.node === found.runner) found.name = place.name;
    found.node = found.node.parent;
  }
  return found;
}

/**
 * All of them in a parsed chunk.
 *   node    function that stands for one function of the program: the maker returns closures of it
 *   runner  function that contains the dispatch loop: node itself or a helper that node calls in place
 *   name    variable of node that holds the runner
 *   byTable the handlers are functions in a table, not branches in the loop
 */
const recordInterpreters = ast => ast.funcs.map(interpreterIn).filter(x => x !== null);

module.exports = { recordInterpreters, eachExprIn, assignments, localOf, isNext };

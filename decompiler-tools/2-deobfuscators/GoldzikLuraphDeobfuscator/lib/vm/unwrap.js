'use strict';
/*
 * From v6 on the script is not started directly. The main function of the byte code is one of the obfuscator, which only does this:
 *
 *   getfenv()[35998] = F1   local f = getfenv()[35998]   getfenv()[35998] = nil   return f(...)
 *
 * with a random number in every script. v6 - v12 always take 1337, do not clear the place and pass nothing on. That is no part of the
 * program: F1 takes its place, provided that nobody can see the difference.
 */
const isEnvironment = e => e.t === 'global' && (e.v === 'getfenv()' || e.v === '_G');
const isRegister = (e, r) => e.t === 'reg' && r.t === 'reg' && e.i === r.i;
/** The place getfenv()[key], in an expression or in an assignment. */
const isPlace = (x, key) => (x.t === 'index' || x.t === 'setidx') && isEnvironment(x.o) && x.k.t === 'num' && x.k.v === key;

/** What `main` starts, if it does nothing else: { id, key, isCleared, passesArguments }, or null. */
function startedBy(main) {
  const blocks = Object.values(main.blocks);
  if (blocks.length !== 1 || main.failures.length) return null;
  const { stmts, term } = blocks[0], isCleared = stmts.length === 5;
  if (term.t !== 'return' || (stmts.length !== 4 && !isCleared)) return null;
  const [made, stored, read] = stmts, called = stmts[stmts.length - 1], key = stored.t === 'setidx' ? stored.k.v : null;
  if (made.t !== 'set' || made.e.t !== 'closure' || made.e.ups.length) return null;
  if (!isPlace(stored, key) || !isRegister(stored.v, made.d)) return null;
  if (read.t !== 'set' || !isPlace(read.e, key)) return null;
  if (isCleared && !(isPlace(stmts[3], key) && stmts[3].v.t === 'nil')) return null;
  if ((called.t !== 'mcall' && called.t !== 'call') || !isRegister(called.e.f, read.d)) return null;
  const [args] = called.e.a, [result] = term.e, passesArguments = called.e.a.length === 1 && args.t === 'va' && args.from === 1;
  if ((called.e.a.length && !passesArguments) || term.e.length > 1 || (result && !(result.t === 'mres' && result.id === called.id))) return null;
  return { id: made.e.fn, key, isCleared, passesArguments };
}

function mentions(node, test) {
  if (node === null || typeof node !== 'object') return false;
  return test(node) || Object.values(node).some(x => mentions(x, test));
}

/** Changes the program (see DESIGN.md) in place. -> was there such a function? */
function unwrapMain(program) {
  const { main, fns } = program, started = startedBy(fns[main]), inner = started && fns[started.id];
  if (!inner || inner.tree || (!started.passesArguments && (inner.vararg || inner.nparams))) return false;
  const isKnown = x => (x.t === 'closure' && x.fn === inner.id) || (!started.isCleared && isPlace(x, started.key));
  if (Object.values(fns).some(f => f.id !== main && mentions(f.blocks, isKnown))) return false;
  delete fns[inner.id];
  for (const f of Object.values(fns)) if (f.parent === inner.id) f.parent = main;
  fns[main] = Object.assign(inner, { id: main, parent: null });
  return true;
}

module.exports = { startedBy, unwrapMain };

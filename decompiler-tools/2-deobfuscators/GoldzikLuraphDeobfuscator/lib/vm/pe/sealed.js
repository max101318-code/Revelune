'use strict';
// Functions that the program decrypts while it runs. The macro LPH_ENCFUNC(function, key, key at run time) leaves a call of a virtualised helper,
// decrypt(key, data, nonce), that returns a prototype; the next instruction makes a closure of it. A constant key is no obstacle: the helper runs
// for real. When the key only exists at run time (a server sends it), nobody can know the function. Then the call itself stands for it:
// `f = LPH_ENCFUNC(key, data, nonce)`.
const V = require('./values');
const { Dyn, Info, Sealed, UNK, TRUTHY, CtlDyn, visit } = V;
const { unitOf, dispatchLoops, hasHandlers } = require('./analyse');

const MACRO = 'LPH_ENCFUNC';

// the opcode array a new closure is going to run, as far as it is known; undefined when the function is no dispatch loop
function codeOf(c) {
  const u = unitOf(c.node), h = u.heads.find(x => x.fetch), b = h && u.free.find(x => u.slot(x) === h.fetch.ops);
  return b ? c.frame[c.unit.slot(b)] : undefined;
}

// Is the "code" a list that a function of the author walks through (see runsCode in native.js)? The code of a prototype that nobody knows is a field
// of that prototype, never a variable of the program.
const isList = ({ t }, node) => t === 'reg' || t === 'up' || t === 'param' || (t !== 'index' && !dispatchLoops(node).some(hasHandlers));

// Closure whose code is not a known array: null when that is not the case.
function closureOf(M, c) {
  const code = codeOf(c);
  if (!(code instanceof V.Abs)) return null;
  if (!(code instanceof Sealed)) {
    if (code instanceof Dyn && !isList(code.e, c.node)) throw new CtlDyn('code of a closure', code.e);
    return null;
  }
  const b = M.node.base;
  b.opened = true;
  if (!b.wrap) return new Dyn(code.whole, TRUTHY);
  const id = M.callId();
  M.emit({ t: 'mcall', id, e: { t: 'call', f: { t: 'global', v: MACRO }, a: M.once([code.whole]) } });
  return new Dyn({ t: 'res', id, i: 1 }, TRUTHY);
}

const plain = v => v === UNK || (v instanceof Info && !v.h && !v.c && !v.m);

// registers that `list` of expressions depends on and that nothing is known about when node n starts
function unknownRegisters(x, n, list) {
  const regs = new Set();
  for (const e of list) visit(e, q => { if (q.t === 'reg' && plain(x.value(n.state, q.i))) regs.add(q.i); });
  return regs;
}

function eachStatement(tree, f) {
  tree.stmts.forEach(f);
  if (tree.term && tree.term.t === 'if') { eachStatement(tree.term.a, f); eachStatement(tree.term.b, f); }
}

// functions of the VM whose first result arrives in register r at node n
function producers(n, r) {
  const found = new Set(), seen = new Set([n]), todo = [n];
  while (todo.length) {
    const y = todo.pop();
    for (const p of y.preds) {
      if (!p.edges.some(e => e.to === y && e.wl.some(w => w[0] === r))) { if (!seen.has(p)) { seen.add(p); todo.push(p); } continue; }
      const calls = new Map();
      eachStatement(p, s => {
        if (s.t === 'mcall') calls.set(s.id, s.e.f);
        if (s.t !== 'set' || s.d.t !== 'reg' || s.d.i !== r) return;
        const f = s.e.t === 'res' && s.e.i === 1 ? calls.get(s.e.id) : null;
        found.add(f && f.t === 'object' && typeof f.o === 'function' ? f.o : null);
      });
    }
  }
  return found;
}

// Is the value that instruction n fails for the result of a function of the VM on every way that leads here? Then it is probably an encrypted
// prototype. Nothing is gained by looking for the place where such a value got lost: everything the key depends on would keep paths apart,
// and all that was explored behind them would be thrown away. The question waits until retry has had its turn.
function likely(x, n) {
  const b = n.base;
  if (!b || b.tried || b.sealed || !n.unknowns) return false;
  if (b.likely === undefined) b.likely = [...unknownRegisters(x, n, n.unknowns)].some(r => { const from = producers(n, r); return from.size > 0 && !from.has(null); });
  return b.likely;
}

/**
 * Called when an explorer has nothing left to do. Instructions that failed because of an unknown value may be closure instructions with an
 * encrypted prototype: they run again with their registers sealed. If no closure is made of them, the failure was the right answer. Otherwise
 * the function is explored from the beginning if its paths were kept apart in search of the prototype. Returns true when there is work.
 */
function retry(x) {
  const groups = new Map();
  let again = false, restart = false;
  x.reach();
  for (const n of x.order) {
    const b = n.base;
    if (!b || !(b.sealed ? !b.named : n.unknowns && !b.tried)) continue;
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push(n);
  }
  for (const [b, nodes] of groups) {
    if (b.settled) continue;
    if (b.sealed && b.opened) { b.settled = true; if (!b.likely) restart = true; continue; }
    if (b.sealed) b.sealed = null;
    else {
      b.tried = true;
      const regs = new Set(nodes.flatMap(n => [...unknownRegisters(x, n, n.unknowns || [])]));
      if (!regs.size) continue;
      b.sealed = regs;
    }
    for (const n of nodes) x.push(n);
    again = true;
  }
  if (restart) x.begin(true);
  if (again || restart) return true;
  for (const [b, nodes] of groups) if (b.settled) again = name(x, b, nodes) || again;
  return again;
}

// The helper that decrypts gets the name of the macro. When it is not clear where the prototype comes from, the closure instruction becomes a
// call of its own; returns true in that case, because the instruction has to run once more.
function name(x, b, nodes) {
  const from = new Set(nodes.flatMap(n => [...b.sealed].flatMap(r => [...producers(n, r)])));
  b.named = true;
  b.wrap = !from.size || from.has(null);
  if (b.wrap) for (const n of nodes) x.push(n); else for (const f of from) x.w.macros.set(f, MACRO);
  return b.wrap;
}

module.exports = { closureOf, retry, likely, MACRO };

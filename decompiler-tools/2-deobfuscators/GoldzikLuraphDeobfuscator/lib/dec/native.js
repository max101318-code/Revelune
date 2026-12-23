'use strict';
// Functions that were never virtualised (vm/native.js) keep their syntax tree. This gives them variables of the output program.
const A = require('./ast');
const { numIn } = require('../ir/ir');

class Rebuild {
  /** @param host { upvalue(i) -> expression, name(isParameter) -> name of a new variable } */
  constructor(tree, host) {
    this.host = host;
    this.vars = new Map(); // number -> binding
    this.assigned = new Set(); // variables with more than one definition
    this.registers = !!tree.compiled;
    this.findAssigned(tree.body);
  }

  findAssigned(node) {
    if (Array.isArray(node)) { for (const x of node) this.findAssigned(x); return; }
    if (!node || typeof node !== 'object') return;
    if (node.t === 'assign') for (const l of node.l) if (l.t === 'local_') this.assigned.add(l.b);
    if (node.t === 'compound' && node.l.t === 'local_') this.assigned.add(node.l.b);
    for (const k in node) if (typeof node[k] === 'object') this.findAssigned(node[k]);
  }

  declare(i, kind, def = null) {
    const b = A.binding(this.host.name(kind === 'param'), kind, this.assigned.has(i) ? null : def);
    if (this.registers && kind === 'local') b.register = true; // not a variable of the author: idioms/vars.js
    this.vars.set(i, b);
    return b;
  }

  func(f) {
    const params = f.params.map(i => this.declare(i, 'param'));
    return A.func(params, f.va, this.block(f.body));
  }
  block(list) { return list.map(s => this.stat(s)); }
  exprs(list) { return list.map(e => this.expr(e)); }

  expr(e) {
    switch (e.t) {
      case 'up': return this.host.upvalue(e.i);
      case 'local_': return A.local(this.vars.get(e.b));
      case 'num': return { ...e, v: numIn(e.v) };
      case 'index': return { ...e, o: this.expr(e.o), k: this.expr(e.k) };
      case 'call': return { ...e, f: this.expr(e.f), a: this.exprs(e.a) };
      case 'method': return { ...e, o: this.expr(e.o), a: this.exprs(e.a) };
      case 'paren': case 'un': return { ...e, e: this.expr(e.e) };
      case 'bin': return { ...e, l: this.expr(e.l), r: this.expr(e.r) };
      case 'ifexp': return { ...e, c: this.expr(e.c), a: this.expr(e.a), b: this.expr(e.b) };
      case 'table': return A.table(e.it.map(x => ({ k: x.k && this.expr(x.k), v: this.expr(x.v) })));
      case 'interp': return { ...e, parts: e.parts.map(x => (typeof x === 'string' ? x : this.expr(x))) };
      case 'func': return this.func(e);
    }
    return { ...e };
  }

  stat(s) {
    switch (s.t) {
      case 'local': {
        const r = this.exprs(s.r), last = r.length - 1;
        const vs = s.vs.map((v, i) => {
          const several = i >= last && last >= 0 && A.isMulti(r[last]), b = this.declare(v, 'local', several ? r[last] : r[i] || null);
          if (several) b.result = i - last + 1;
          return b;
        });
        return A.sLocal(vs, r);
      }
      case 'localfunc': { const b = this.declare(s.b, 'local'); return A.sLocalFunc(b, b.def = this.func(s.f)); }
      case 'assign': return A.sAssign(this.exprs(s.l), this.exprs(s.r));
      case 'compound': return { ...s, l: this.expr(s.l), r: this.expr(s.r) };
      case 'call': return A.sCall(this.expr(s.e));
      case 'do': return A.sDo(this.block(s.b));
      case 'while': return A.sWhile(this.expr(s.c), this.block(s.b));
      case 'repeat': { const b = this.block(s.b); return A.sRepeat(b, this.expr(s.c)); }
      case 'if': return A.sIf(s.cl.map(c => ({ c: this.expr(c.c), b: this.block(c.b) })), s.els && this.block(s.els));
      case 'fornum': {
        const [a, b, c] = [s.a, s.b, s.c].map(e => e && this.expr(e));
        return A.sForNum(this.declare(s.v, 'loop'), a, b, c, this.block(s.body));
      }
      case 'forin': {
        const ex = this.exprs(s.ex);
        return A.sForIn(s.vs.map(v => this.declare(v, 'loop')), ex, this.block(s.body));
      }
      case 'return': return A.sReturn(this.exprs(s.r));
    }
    return { ...s }; // break, continue, goto, label
  }
}

/** Syntax tree with numbered variables -> func node */
const nativeFunction = (tree, host) => new Rebuild(tree, host).func(tree);

/** Names of the globals that the function assigns. */
function assignedGlobals(tree) {
  const names = new Set();
  const visit = x => {
    if (Array.isArray(x)) { x.forEach(visit); return; }
    if (!x || typeof x !== 'object') return;
    for (const l of x.t === 'assign' ? x.l : x.t === 'compound' ? [x.l] : []) if (l.t === 'global') names.add(l.v);
    for (const k in x) if (typeof x[k] === 'object') visit(x[k]);
  };
  visit(tree.body);
  return names;
}

module.exports = { nativeFunction, assignedGlobals };

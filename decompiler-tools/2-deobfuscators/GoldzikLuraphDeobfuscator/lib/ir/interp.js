'use strict';
/*
 * Executes a Program on lib/rt/runtime.js without the decompiler: every IR function becomes one Lua function whose body is a loop
 * around a binary search over the current block. Nothing is optimised or analysed, so if this and the protected script disagree the
 * evaluator is wrong, and if this and the decompiled source disagree the decompiler is.
 *
 *   toAst(program)               the naive program in the AST format of lang/parser.js
 *   load(program, globals)       main function of the program, ready to be called: (...args) => [results]
 *
 * Representation: registers, temporaries and call results are locals; registers captured by a closure are cells { v = value }, passed
 * to the function factories `F<id>(cell, ...)`; `close` replaces a cell by a copy.
 */
const { numIn, blocksOf, functionsOf, walkBlock, walkExpr, validate } = require('./ir');
const { UpvalueMap } = require('./upvalues');
const A = require('../dec/ast');
const { nativeFunction } = require('../dec/native');

const PRELUDE = `
local select, type, next, getmetatable, error = select, type, next, getmetatable, error
local function pack(...) return { n = select("#", ...), ... } end
local function spread(t, i) if i <= t.n then return t[i], spread(t, i + 1) end end
local function iterator(f, s, c)
  if type(f) ~= "table" then return f, s, c end
  local mt = getmetatable(f)
  if type(mt) == "table" and mt.__iter then return mt.__iter(f) end
  if type(mt) == "table" and mt.__call then return f, s, c end
  return next, f, nil
end
`;

class FunctionTranslator {
  constructor(program, f, ups, shared) {
    this.f = f;
    this.ups = ups;
    this.shared = shared; // bindings of the prelude and of the function factories
    this.locals = new Map();
    this.cells = new Set(); // registers some closure captures
    this.packed = new Set(); // ids of calls whose results are read
    const expr = e => walkExpr(e, x => {
      if (x.t === 'closure') for (const u of ups.captures(f.id, x)) if (u && u.kind === 'reg') this.cells.add(u.r);
      if (x.t === 'res' || x.t === 'mres') this.packed.add(String(x.id));
    });
    for (const b of blocksOf(f)) walkBlock(b, { expr });
    this.upvalues = Array.from({ length: ups.count(f.id) }, (_, i) => A.binding('u' + (i + 1), 'param'));
  }

  variable(name) {
    if (!this.locals.has(name)) this.locals.set(name, A.binding(name));
    return A.local(this.locals.get(name));
  }

  helper(name) { return A.local(this.shared.get(name)); }
  cellValue(cell) { return A.field(cell, 'v'); }

  register(i) {
    const v = this.variable((this.cells.has(i) ? 'c' : 'r') + i);
    return this.cells.has(i) ? this.cellValue(v) : v;
  }

  // ---- expressions ----
  expr(e) {
    switch (e.t) {
      case 'nil': return A.NIL();
      case 'true': return A.TRUE();
      case 'false': return A.FALSE();
      case 'num': return A.num(numIn(e.v));
      case 'str': return A.str(e.v);
      case 'reg': return this.register(e.i);
      case 'var': return this.variable('t_' + e.n);
      case 'up': return this.cellValue(A.local(this.upvalues[this.ups.number(this.f.id, e.i, e.off) - 1]));
      case 'param': return A.paren(A.call(this.helper('select'), [A.num(e.i), A.vararg()]));
      case 'va': return e.from === 1 ? A.vararg() : A.call(this.helper('select'), [A.num(e.from), A.vararg()]);
      case 'res': return A.index(this.variable('R_' + e.id), A.num(e.i));
      case 'mres': return A.call(this.helper('spread'), [this.variable('R_' + e.id), A.num(1)]);
      case 'tailidx':
        return e.tail.t === 'va' ? this.expr({ t: 'param', i: e.tail.from + e.i - 1 }) : this.expr({ t: 'res', id: e.tail.id, i: e.i });
      case 'taillen': return A.call(this.helper('select'), [A.str('#'), this.expr(e.tail)]);
      case 'global': return A.globalRef(e.v);
      case 'index': return A.index(this.expr(e.o), this.expr(e.k));
      case 'bin': return A.bin(e.op, this.expr(e.l), this.expr(e.r));
      case 'un': return A.un(e.op, this.expr(e.e));
      case 'call': return A.paren(this.call(e));
      case 'table': return A.table(e.it.map(x => ({ k: x.k ? this.expr(x.k) : null, v: this.expr(x.v) })));
      case 'ifexp': return A.ifexp(this.expr(e.c), this.expr(e.a), this.expr(e.b));
      case 'closure': return this.closure(e);
    }
    throw new Error(`interp: unknown expression ${e.t}`);
  }

  call(e) { return A.call(this.expr(e.f), e.a.map(x => this.expr(x))); }

  closure(e) {
    const cells = this.ups.captures(this.f.id, e).map(u => {
      if (!u) return A.table([]);
      if (u.kind === 'reg') return this.variable('c' + u.r);
      if (u.kind === 'up') return A.local(this.upvalues[u.i - 1]);
      return this.cell(this.expr(u.e));
    });
    return A.call(this.helper('F' + e.fn), cells);
  }

  cell(value) { return A.table([{ k: A.str('v'), v: value }]); }

  // ---- statements ----
  stmts(list, out) { for (const s of list) this.stmt(s, out); }

  stmt(s, out) {
    switch (s.t) {
      case 'set': out.push(A.sAssign([s.d.t === 'global' ? A.globalRef(s.d.v) : this.expr(s.d)], [this.expr(s.e)])); return;
      case 'call': out.push(A.sCall(this.call(s.e))); return;
      case 'mcall':
        if (!this.packed.has(String(s.id))) out.push(A.sCall(this.call(s.e)));
        else out.push(A.sAssign([this.variable('R_' + s.id)], [A.call(this.helper('pack'), [this.call(s.e)])]));
        return;
      case 'setidx': out.push(A.sAssign([A.index(this.expr(s.o), this.expr(s.k))], [this.expr(s.v)])); return;
      case 'setlist': this.setlist(s, out); return;
      case 'close': if (this.cells.has(s.i)) this.close(s.i, out); return;
      case 'closeall': for (const r of this.cells) this.close(r, out); return;
      case 'geninit': {
        const targets = ['f', 's', 'c'].map(x => this.variable(`g${s.d}_${x}`));
        out.push(A.sAssign(targets, [A.call(this.helper('iterator'), s.a.map(x => this.expr(x)))]));
        return;
      }
      case 'gennext': {
        const [f, state, control] = ['f', 's', 'c'].map(x => this.variable(`g${s.d}_${x}`));
        const results = this.variable('R_' + s.id);
        out.push(A.sAssign([results], [A.call(this.helper('pack'), [A.call(f, [state, control])])]));
        out.push(A.sAssign([control], [A.index(results, A.num(1))]));
        return;
      }
    }
    throw new Error(`interp: unknown statement ${s.t}`);
  }

  close(r, out) {
    const c = () => this.variable('c' + r);
    out.push(A.sAssign([c()], [this.cell(this.cellValue(c()))]));
  }

  // o[start], o[start+1], ... = vals, tail: all operands are read before the first store
  setlist(s, out) {
    const o = A.binding('o'), list = A.binding('list'), i = A.binding('i', 'loop');
    const items = s.vals.map(x => ({ k: null, v: this.expr(x) }));
    if (s.tail) items.push({ k: null, v: this.expr(s.tail) });
    const pack = A.call(this.helper('pack'), items.map(x => x.v));
    const store = A.sAssign([A.index(A.local(o), A.bin('+', A.local(i), A.num(s.start - 1)))], [A.index(A.local(list), A.local(i))]);
    out.push(A.sDo([
      A.sLocal([o, list], [this.expr(s.o), pack]),
      A.sForNum(i, A.num(1), A.field(A.local(list), 'n'), null, [store]),
    ]));
  }

  // a block or an arm of a conditional; jumps set `pc` and let the loop come around
  body(b) {
    const out = [];
    this.stmts(b.stmts, out);
    const t = b.term;
    if (t.t === 'goto') out.push(A.sAssign([A.local(this.pc)], [A.num(this.order.get(String(t.to)))]));
    else if (t.t === 'return') out.push(A.sReturn(t.e.map(x => this.expr(x))));
    else if (t.t === 'if') out.push(A.sIf([{ c: this.expr(t.c), b: this.body(t.a) }], this.body(t.b)));
    else out.push(...A.devirtualizerError(t.msg || t.t));
    return out;
  }

  dispatch(blocks, lo, hi) {
    if (hi - lo === 1) return this.body(blocks[lo]);
    const mid = (lo + hi) >> 1;
    return [A.sIf([{ c: A.bin('<', A.local(this.pc), A.num(mid)), b: this.dispatch(blocks, lo, mid) }], this.dispatch(blocks, mid, hi))];
  }

  // function(u1, u2, ...) return function(...) ... end end
  factory() {
    if (this.f.tree) {
      const upvalue = i => this.cellValue(A.local(this.upvalues[i - 1]));
      let names = 0; // the program may be printed and read again, then variables are told apart by their names
      return A.func(this.upvalues, false, [A.sReturn([nativeFunction(this.f.tree, { upvalue, name: () => `n${++names}` })])]);
    }
    const blocks = blocksOf(this.f);
    this.pc = A.binding('pc');
    this.order = new Map(blocks.map((b, i) => [String(b.id), i]));
    const loop = A.sWhile(A.TRUE(), this.dispatch(blocks, 0, blocks.length));
    const head = [A.sLocal([this.pc], [A.num(this.order.get(String(this.f.entry)))])];
    for (const [name, b] of this.locals) if (!name.startsWith('c')) head.push(A.sLocal([b], []));
    for (const r of this.cells) { this.variable('c' + r); head.push(A.sLocal([this.locals.get('c' + r)], [A.table([])])); }
    return A.func(this.upvalues, false, [A.sReturn([A.func([], true, [...head, loop])])]);
  }
}

function toAst(program) {
  const problems = validate(program, 5);
  if (problems.length) throw new Error('interp: invalid program: ' + problems.join('; '));
  const { parse } = require('../lang/parser');
  const main = parse(PRELUDE).main, ups = new UpvalueMap(program), shared = new Map();
  for (const s of main.body) for (const b of s.t === 'localfunc' ? [s.b] : s.vs) shared.set(b.name, b);
  const fns = functionsOf(program), factories = fns.map(f => A.binding('F' + f.id));
  fns.forEach((f, i) => shared.set('F' + f.id, factories[i]));
  main.body.push(A.sLocal(factories, []));
  fns.forEach((f, i) => main.body.push(A.sAssign([A.local(factories[i])], [new FunctionTranslator(program, f, ups, shared).factory()])));
  main.body.push(A.sReturn([A.call(A.call(A.local(shared.get('F' + program.main)), []), [A.vararg()])]));
  return A.finish(main);
}

function load(program, globals) {
  return require('../rt/runtime').compile(toAst(program), globals);
}

module.exports = { toAst, load };

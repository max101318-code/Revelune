// Not strict on purpose, see where.js.
// Compiled chunks: turns the output of writer.js into callable closures, one function at a time and only when it is needed.
//
// A closure is a JS function with
//   node     its AST
//   scope()  values of the variables it captures, as an object: name$id -> value (names as in writer.js)
//   ups      the upvalue list: [{ t: environment }, value or cell, ...]
const vm = require('vm');
const { lineStarts } = require('../lang/parser');
const values = require('./value');
const { fromBig } = require('./ops');
const { analyse } = require('./analysis');
const { FunctionWriter, jsName } = require('./writer');
const { NONE, Cell, NumCell } = require('./support');
const limits = require('./limits');
const { register } = require('./where');

const BIG_FUNCTION = 60000; // source length from which on a function is only translated when somebody calls it

const chunks = new WeakMap(); // function node -> Chunk

const isCell = x => x instanceof Cell || x instanceof NumCell;

// closure.scope(): shared by all closures, so it needs `this`
function scope() {
  const r = {};
  let i = 0;
  for (const b of this.node.free) { const x = this.ups[++i]; r[jsName(b)] = isCell(x) ? x.v : x; }
  return r;
}

// factory of a function that is translated by its first call
function lateFactory(chunk, f, self) {
  return U => {
    let run = null;
    const $ = (...args) => {
      if (run === null) run = chunk.body(f, false)(U, $);
      return run(...args);
    };
    $.node = f;
    $.scope = scope;
    $.ups = U;
    if (self) U[self] = $;
    return $;
  };
}

class Chunk {
  constructor(ast, R, name) {
    this.funcs = ast.funcs;
    this.R = R;
    this.style = R.style;
    this.values = { ...values, fromBig };
    this.name = name;
    this.analysis = analyse(ast.funcs, { inferNumbers: !R.style.floats });
    this.starts = ast.src === undefined ? null : lineStarts(ast.src);
    this.factories = [];
    this.generators = [];
    this.at = 0; // lineOf(): offsets mostly come in ascending order
    this.watched = new Set(); // functions (AST nodes) that report every call to entered(closure, arguments)
    this.entered = null;
  }

  lineOf(p) {
    const { starts } = this;
    if (starts === null || p === undefined) return 0;
    let i = this.at;
    if (i >= starts.length || starts[i] > p) i = 0;
    if (starts.length - i > 64) { // far away: binary search
      let high = starts.length;
      while (high - i > 1) { const mid = (i + high) >> 1; if (starts[mid] <= p) i = mid; else high = mid; }
    }
    while (i + 1 < starts.length && starts[i + 1] <= p) i++;
    this.at = i;
    return i + 1;
  }

  // evaluates `code` with the helpers that `writer` found necessary
  build(f, writer, head, body, tail, lines) {
    const mk = [...writer.children].map(id => `let mk${id}=U=>(mk${id}=C.factory(${id}))(U);`).join('');
    const used = writer.used.size ? `const {${[...writer.used].join(',')}}=R;` : '';
    const text = `(function(R,C,K,N,L,NONE,scope){${used}${mk}${head}\n${body}\n${tail}})`;
    const file = register({ lines: [0, ...lines, 0], chunk: this, node: f });
    return new vm.Script(text, { filename: file }).runInThisContext()(this.R, this, writer.consts, f, limits, NONE, scope);
  }
  // `const x$1=U[1],...;` for everything f captures
  captures(f) {
    const names = [...f.free].map((b, i) => (this.analysis.self.get(b) === f ? '' : `${jsName(b)}=U[${i + 1}]`)).filter(x => x);
    return names.length ? `const ${names.join(',')};` : '';
  }

  // factory(id)(upvalues) -> closure
  factory(id) {
    if (this.factories[id]) return this.factories[id];
    const f = this.funcs[id];
    chunks.set(f, this);
    const self = [...f.free].findIndex(b => this.analysis.self.get(b) === f) + 1;
    const make = f.e - f.p > BIG_FUNCTION ? lateFactory(this, f, self) : this.directFactory(f, self);
    return (this.factories[id] = make);
  }
  // A closure of function f (AST) as if the code around it had run: valueOf(binding) is the value of a variable it captures.
  // Variables that are assigned later may hold the function itself: made(closure) is called before their values are asked for.
  instantiate(f, env, valueOf, made) {
    const { cells, self } = this.analysis, ups = [env], open = [];
    for (const b of f.free) {
      const cell = cells.has(b) ? new Cell(undefined) : null;
      if (cell) open.push([b, cell]);
      ups.push(self.get(b) === f ? undefined : cell || valueOf(b));
    }
    const closure = this.factory(f.id)(ups);
    made(closure);
    for (const [b, cell] of open) cell.v = valueOf(b);
    return closure;
  }
  // closure over an upvalue list that is not complete yet: U is read when somebody calls the closure for the first time
  closure(id, U) {
    const f = this.funcs[id];
    chunks.set(f, this);
    return lateFactory(this, f, [...f.free].findIndex(b => this.analysis.self.get(b) === f) + 1)(U);
  }
  directFactory(f, self) {
    const w = new FunctionWriter(this, f, false), { params, body, lines } = w.write();
    const head = `return U=>{${this.captures(f)}const $=function F${f.id}(${params}){`;
    const tail = `};$.node=N;$.scope=scope;$.ups=U;${self ? `U[${self}]=$;` : ''}return $;}`;
    return this.build(f, w, head, body.join('\n'), tail, lines);
  }
  // (upvalues, closure) -> function that runs the body
  body(f, gen) {
    const w = new FunctionWriter(this, f, gen), { params, body, lines } = w.write();
    const head = `return (U,$)=>{${this.captures(f)}const run=function${gen ? '*' : ''} F${f.id}(${params}){`;
    return this.build(f, w, head, body.join('\n'), '};run.closure=$;return run;}', lines);
  }

  // generator version of a closure
  generator($) {
    const { id } = $.node;
    if (!this.generators[id]) this.generators[id] = this.body($.node, true);
    return this.generators[id]($.ups, $);
  }
}

module.exports = { Chunk, chunkOf: node => chunks.get(node) };

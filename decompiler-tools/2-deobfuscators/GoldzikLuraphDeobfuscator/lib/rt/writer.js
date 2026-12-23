'use strict';
/*
 * One Lua function (AST) -> JavaScript source.
 *
 * A Lua function becomes the JS function `$(p1, p2, ...va)` that returns an array with its results. The code around it is a factory:
 *     (R, C, K, N) => U => { const captured = U[1], ...; const $ = function F12(...) {...}; $.node = N; ...; return $; }
 * U is the closure's upvalue list: U[0] = { t: environment table }, then what the function captures, in the order of node.free.
 * Closures never use JS scoping to reach outer variables. That makes it possible to compile every function on its own when it is
 * needed, and to have a second version of it on the same upvalues: with { gen: true } the result is a generator function that can
 * suspend inside of calls. It is used for everything that runs in a coroutine (coroutine.js).
 *
 * Names in the generated code: x$12 local variable with binding id 12 (x$12.v if it is a cell, see analysis.js), t3 temporary,
 * va varargs, mk7 factory of function 7. Every Lua statement starts a new line, and lines[] remembers its position in the source.
 */
const { isMulti } = require('../lang/parser');
const { isNumeric } = require('./analysis');

const COMPARE = { '<': ['less', '<'], '<=': ['lessEqual', '<='], '>': ['less', '<', true], '>=': ['lessEqual', '<=', true] };
const ARITH = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '//': 'idiv', '%': 'mod', '^': 'pow' };
const BITS = { '&': 'band', '|': 'bor', '~': 'bxor', '<<': 'shl', '>>': 'shr' };
const TICK = 'if(--L.n<0)L.out();';
const LONG_STRING = 120; // longer constants are not written into the code

const jsName = b => `${b.name.replace(/[^A-Za-z0-9_]/g, '_')}$${b.id}`;
const quote = s => JSON.stringify(s);

class FunctionWriter {
  // chunk: { analysis, style, lineOf(offset) }
  constructor(chunk, f, gen) {
    this.chunk = chunk;
    this.f = f;
    this.gen = gen;
    this.floats = chunk.style.floats;
    this.numeric = chunk.analysis.numeric;
    this.out = [];
    this.lines = [];
    this.line = 0;
    this.used = new Set(); // members of R the code refers to
    this.children = new Set(); // ids of nested functions
    this.consts = [];
    this.freeTemps = [];
    this.temps = 0;
    this.labels = 0;
    this.loops = []; // enclosing loops: { label, at: index of the line that opens it, depth, named, resume }
    this.depth = 0; // enclosing state machines
    this.scopes = []; // labels of enclosing blocks: name -> jump code
    this.hoisted = false; // block level variables of the current block are declared already
  }

  // ---- output ----
  emit(text) { this.out.push(text); this.lines.push(this.line); }
  need(name) { this.used.add(name); return name; }
  constant(v) { this.consts.push(v); return `K[${this.consts.length - 1}]`; }
  temp() { return this.freeTemps.pop() || `t${++this.temps}`; }
  release(...ts) { for (const t of ts) if (t) this.freeTemps.push(t); }
  label(prefix) { return prefix + ++this.labels; }

  // ---- variables ----
  isCell(b) { return this.chunk.analysis.cells.has(b); }
  isSelf(b) { return this.chunk.analysis.self.get(b) === this.f; }
  value(b) { return this.isSelf(b) ? '$' : this.isCell(b) ? jsName(b) + '.v' : jsName(b); }
  newCell(b, v) { return `new ${this.need(this.numeric.has(b) ? 'NumCell' : 'Cell')}(${v})`; }
  declare(b, v) { this.emit(`${this.hoisted ? '' : 'let '}${jsName(b)}=${this.isCell(b) ? this.newCell(b, v) : v};`); }
  // a captured variable of this function: a call can change it while an expression is evaluated
  isShared(e) { return e.t === 'local_' && e.b.fn === this.f && this.isCell(e.b); }

  // ---- expressions: one value -----------------------------------------------------------------------------------------------------
  // text that can be repeated without evaluating anything twice, or null
  simple(e) {
    switch (e.t) {
      case 'local_': return this.isCell(e.b) ? null : this.value(e.b);
      case 'num': case 'nil': case 'true': case 'false': return this.expr(e);
      case 'str': return e.v.length < 24 ? quote(e.v) : null;
      case 'raw': return e.s;
    }
    return null;
  }

  // besides the nodes of the parser there is raw{s}: generated text that takes part in a larger expression
  expr(e) {
    switch (e.t) {
      case 'raw': return e.s;
      case 'nil': return 'undefined';
      case 'true': case 'false': return e.t;
      case 'num': return this.number(e);
      case 'str': return e.v.length > LONG_STRING ? this.constant(e.v) : quote(e.v);
      case 'local_': return this.value(e.b);
      case 'global': return e.v === '_ENV' && this.chunk.style.version > 5.1 ? 'U[0].t' : `${this.need('indexName')}(U[0].t,${quote(e.v)})`;
      case 'paren': case 'cast': return this.expr(e.e);
      case 'index': return this.index(e);
      case 'call': case 'method': case 'vararg': return this.multi(e) + '[0]';
      case 'func': return this.closure(e);
      case 'ifexp': return `(${this.cond(e.c)}?${this.expr(e.a)}:${this.expr(e.b)})`;
      case 'un': return this.unary(e);
      case 'bin': return this.binary(e);
      case 'table': return this.table(e);
      case 'interp': return `(${e.parts.map(x => (typeof x === 'string' ? quote(x) : `${this.need('tostr')}(${this.expr(x)})`)).join('+') || '""'})`;
      case 'int64': return this.constant(new (this.chunk.values.Int64)(BigInt(e.v), e.u));
      case 'imag': throw new Error('imaginary numbers are not supported');
    }
    throw new Error(`unknown expression node '${e.t}'`);
  }

  number(e) {
    if (this.floats) {
      if (e.fl) return this.constant(new (this.chunk.values.LuaFloat)(e.v));
      if (e.i64 !== undefined) return this.constant(this.chunk.values.fromBig(BigInt(e.i64)));
    }
    if (Object.is(e.v, -0)) return this.floats ? '0' : '(-0)'; // -0 is an integer in 5.3+
    return e.v < 0 ? `(${e.v})` : String(e.v);
  }

  isNum(e) { return !this.floats && isNumeric(e, this.numeric); }
  isStr(e) { return e.t === 'str' || e.t === 'interp' || (e.t === 'bin' && e.op === '..' && this.isStr(e.l) && this.isStr(e.r)); }
  isBool(e) {
    switch (e.t) {
      case 'true': case 'false': return true;
      case 'un': return e.op === 'not';
      case 'bin': return e.op in COMPARE || e.op === '==' || e.op === '~=' || ((e.op === 'and' || e.op === 'or') && this.isBool(e.l) && this.isBool(e.r));
    }
    return false;
  }

  // text for the condition of a JS `if`
  cond(e) {
    if (this.isBool(e)) return this.expr(e);
    if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) return `(${this.cond(e.l)}${e.op === 'and' ? '&&' : '||'}${this.cond(e.r)})`;
    if (e.t === 'nil') return 'false';
    const s = this.simple(e);
    if (s !== null) return `(${s}!==undefined&&${s}!==false)`;
    const t = this.temp(), text = `((${t}=${this.expr(e)})!==undefined&&${t}!==false)`;
    this.release(t);
    return text;
  }

  // Evaluates two operands in the order of the reference implementation and calls use(a, b) with texts that can be repeated.
  // A captured local is read by the operation itself, i.e. behind calls in the right operand.
  operands(l, r, use) {
    let a = this.simple(l), pre = '', ta, tb;
    if (a === null) {
      const text = this.expr(l);
      a = ta = this.temp();
      pre = `${ta}=${text},`;
    }
    let b = this.simple(r);
    if (b === null) {
      const text = this.expr(r);
      b = tb = this.temp();
      pre = this.isShared(l) && mayCall(r) ? `${tb}=${text},${pre}` : `${pre}${tb}=${text},`;
    }
    const text = use(a, b);
    this.release(ta, tb);
    return pre ? `(${pre}${text})` : `(${text})`;
  }

  binary(e) {
    const { op, l, r } = e;
    if (op === 'and' || op === 'or') return this.logical(e);
    if (op === '==' || op === '~=') return this.equality(e);
    if (op === '..') return this.concat(e);
    if (op in BITS) return `${this.need(BITS[op])}(${this.expr(l)},${this.expr(r)})`;
    const numL = this.isNum(l), numR = this.isNum(r);
    if (op in COMPARE) {
      const [slow, js, swap] = COMPARE[op];
      if (numL && numR) return `(${this.expr(l)}${op}${this.expr(r)})`;
      return this.operands(l, r, (a, b) => {
        if (swap) [a, b] = [b, a];
        return `${this.guard(swap ? numR : numL, a, swap ? numL : numR, b, 'number')}?${a}${js}${b}:${this.need(slow)}(${a},${b})`;
      });
    }
    if (this.floats) return `${this.need(ARITH[op])}(${this.expr(l)},${this.expr(r)})`;
    if (numL && numR && op !== '%' && op !== '^') {
      const a = this.expr(l), b = this.expr(r);
      return op === '//' ? `${this.need('floor')}(${a}/${b})` : `(${a}${op}${b})`;
    }
    return this.operands(l, r, (a, b) => {
      const fast = this.arithmetic(op, a, b, r);
      return numL && numR ? fast : `${this.guard(numL, a, numR, b, 'number')}?${fast}:${this.need('arith')}(${quote(op)},${a},${b})`;
    });
  }
  guard(sureA, a, sureB, b, type) {
    return [sureA ? '' : `typeof ${a}==='${type}'`, sureB || a === b ? '' : `typeof ${b}==='${type}'`].filter(x => x).join('&&') || 'true';
  }
  arithmetic(op, a, b, right) {
    switch (op) {
      case '//': return `${this.need('floor')}(${a}/${b})`;
      case '%': return this.chunk.style.version < 5.3 ? `${a}-${this.need('floor')}(${a}/${b})*${b}` : `${this.need('mod')}(${a},${b})`;
      case '^': return right.t === 'num' && right.v === 2 ? `${a}*${a}` : `${this.need('pow')}(${a},${b})`;
      default: return `${a}${op}${b}`;
    }
  }

  logical({ op, l, r }) {
    if (this.isBool(l)) return `(${this.expr(l)}${op === 'and' ? '&&' : '||'}${this.expr(r)})`;
    const s = this.simple(l), t = s === null ? this.temp() : null;
    const test = s === null ? `(${t}=${this.expr(l)})` : s, value = s === null ? t : s;
    this.release(t); // the right operand is only evaluated when the left one is not needed any more
    if (op === 'and') return `(${test}===undefined||${value}===false?${value}:${this.expr(r)})`;
    return `(${test}!==undefined&&${value}!==false?${value}:${this.expr(r)})`;
  }

  equality({ op, l, r }) {
    const plain = e => e.t === 'nil' || e.t === 'true' || e.t === 'false' || this.isStr(e) || this.isBool(e) || (this.floats ? false : this.isNum(e));
    if (plain(l) || plain(r)) return `(${this.expr(l)}${op === '==' ? '===' : '!=='}${this.expr(r)})`;
    const text = this.isShared(l) && mayCall(r) ? this.operands(l, r, (a, b) => `${this.need('equal')}(${a},${b})`) : `${this.need('equal')}(${this.expr(l)},${this.expr(r)})`;
    return op === '==' ? text : `!${text}`;
  }

  concat(e) {
    const parts = [e.l];
    let last = e.r;
    for (; last.t === 'bin' && last.op === '..'; last = last.r) parts.push(last.l);
    parts.push(last);
    if (parts.length > 2) return `${this.need('concatAll')}([${parts.map(x => this.expr(x)).join(',')}])`;
    const [l, r] = parts;
    if (this.isStr(l) && this.isStr(r)) return `(${this.expr(l)}+${this.expr(r)})`;
    return this.operands(l, r, (a, b) => `${this.guard(this.isStr(l), a, this.isStr(r), b, 'string')}?${a}+${b}:${this.need('concat')}(${a},${b})`);
  }

  unary({ op, e }) {
    switch (op) {
      case 'not': return `!${this.cond(e)}`;
      case '#': return `${this.need('length')}(${this.expr(e)})`;
      case '~': return `${this.need('bnot')}(${this.expr(e)})`;
    }
    if (this.isNum(e)) return `(-${this.expr(e)})`;
    return `${this.need('unm')}(${this.expr(e)})`;
  }

  index(e) {
    if (e.safe) {
      const o = this.expr(e.o), t = this.temp(), k = this.expr(e.k);
      this.release(t);
      return `((${t}=${o})===undefined?undefined:${this.need('index')}(${t},${k}))`;
    }
    if (e.k.t === 'str') return `${this.need('indexName')}(${this.expr(e.o)},${this.expr(e.k)})`;
    if (this.isShared(e.o) && mayCall(e.k)) return this.operands(e.o, e.k, (o, k) => `${this.need('index')}(${o},${k})`);
    return `${this.need('index')}(${this.expr(e.o)},${this.expr(e.k)})`;
  }

  closure(f, self) {
    this.children.add(f.id);
    const ups = [...f.free].map(b => (b === self ? 'undefined' : this.isCell(b) && !this.isSelf(b) ? jsName(b) : this.value(b)));
    return `mk${f.id}([U[0]${ups.map(x => ',' + x).join('')}])`;
  }

  table({ it }) {
    if (!it.length) return `new ${this.need('LuaTable')}()`;
    const last = it[it.length - 1], tail = last.k === null && isMulti(last.v) ? last.v : null;
    const items = tail ? it.slice(0, -1) : it;
    if (items.every(x => x.k === null)) {
      const list = ['undefined', ...items.map(x => this.expr(x.v))].join(',');
      return tail ? `${this.need('tableFrom')}([${list},...${this.multi(tail)}])` : `${this.need('tableFrom')}([${list}])`;
    }
    const values = items.flatMap(x => (x.k === null ? [this.expr(x.v)] : [this.expr(x.k), this.expr(x.v)])).join(',');
    if (!tail && items.every(x => x.k !== null)) return `${this.need('tableOf')}([${values}])`;
    const shape = items.map(x => (x.k === null ? 'v' : 'k')).join('');
    return `${this.need('tableMixed')}(${quote(shape)},[${values}]${tail ? ',' + this.multi(tail) : ''})`;
  }

  // ---- expressions: all values, as an array ----------------------------------------------------------------------------------------
  multi(e) {
    if (e.t === 'vararg') return 'va';
    if (e.safe) return this.safeCall(e);
    if (e.t === 'method') {
      const o = this.temp(), f = this.temp();
      const callee = `(${o}=${this.expr(e.o)},typeof (${f}=${this.need('indexName')}(${o},${quote(e.name)}))==='function'?${f}:${this.need('noMethod')}(${o},${quote(e.name)}))`;
      this.release(o, f);
      return this.invoke(callee, e.a.length ? `${o},${this.args(e.a)}` : o);
    }
    const s = this.simple(e.f);
    if (s !== null && (s === '$' || this.chunk.analysis.self.has(e.f.b))) return this.invoke(s, this.args(e.a));
    if (s !== null) return this.invoke(this.gen ? s : `(typeof ${s}==='function'?${s}:${this.need('callable')}(${s}))`, this.args(e.a));
    if (this.gen) return this.invoke(this.expr(e.f), this.args(e.a));
    const f = this.temp(), callee = `(typeof (${f}=${this.expr(e.f)})==='function'?${f}:${this.need('callable')}(${f}))`;
    this.release(f);
    return this.invoke(callee, this.args(e.a));
  }
  invoke(callee, args) {
    if (!this.gen) return `${callee}(${args})`;
    const t = this.temp(), text = `(${this.need('isArray')}(${t}=${this.need('start')}(${callee},[${args}]))?${t}:yield*${t})`;
    this.release(t);
    return text;
  }
  // f?.(x) and o?:m(x)
  safeCall(e) {
    const t = this.temp(), subject = e.t === 'method' ? e.o : e.f;
    const inner = { ...e, safe: false, [e.t === 'method' ? 'o' : 'f']: { t: 'raw', s: t } };
    const text = `((${t}=${this.expr(subject)})===undefined?[]:${this.multi(inner)})`;
    this.release(t);
    return text;
  }

  // argument list; the last expression contributes all its values
  args(list) {
    return list.map((x, i) => (i === list.length - 1 && isMulti(x) ? '...' + this.multi(x) : this.expr(x))).join(',');
  }
  array(list) { return list.length === 1 && isMulti(list[0]) ? this.multi(list[0]) : `[${this.args(list)}]`; }

  // ---- statements ------------------------------------------------------------------------------------------------------------------
  block(list) {
    const hoisted = this.hoisted, scopes = this.scopes.length;
    if (!list.some(s => s.t === 'label') || !this.blockWithLabels(list)) {
      this.hoisted = false;
      this.statements(list, 0);
    }
    this.hoisted = hoisted;
    this.scopes.length = scopes;
  }
  statements(list, from) {
    for (let i = from; i < list.length; i++) {
      const s = list[i];
      this.line = this.chunk.lineOf(s.p);
      const closing = closes(s);
      if (closing) { this.scopeExit(closing, s, list, i + 1); return; }
      this.stat(s);
    }
  }
  // `local x <close>`, `defer`: the rest of the block runs under try
  scopeExit(closing, s, list, next) {
    const failure = this.label('err');
    if (s.t !== 'defer') { this.stat(s); this.emit(`${this.need('checkClosable')}(${this.value(closing)});`); }
    this.emit(`let ${failure};try{`);
    this.statements(list, next);
    this.emit(`}catch(e){${failure}=e;throw e;}finally{`);
    if (s.t === 'defer') this.block(s.b); else this.emit(`${this.need('closeValue')}(${this.value(closing)},${failure});`);
    this.emit('}');
  }

  // Block that contains labels. Jumps that only go forward leave a labelled JS block, everything else becomes a state machine.
  // Returns false if nobody jumps to the labels.
  blockWithLabels(list) {
    const jumps = list.map(s => gotosOf(s)), targets = [];
    let backward = false;
    list.forEach((s, at) => {
      if (s.t !== 'label') return;
      const from = jumps.flatMap((set, i) => (set.has(s.n) ? [i] : []));
      if (!from.length) return;
      targets.push({ n: s.n, at });
      if (from.some(i => i > at)) backward = true;
    });
    if (!targets.length) return false;
    if (backward && list.some(closes)) throw new Error('goto beside a to-be-closed variable is not supported');
    const vars = list.flatMap(s => (s.t === 'local' || s.t === 'localin' ? s.vs : s.t === 'localfunc' ? [s.b] : []));
    if (vars.length) this.emit(`let ${vars.map(jsName).join(',')};`);
    this.hoisted = true;
    const scope = new Map();
    this.scopes.push(scope);
    if (!backward) {
      targets.forEach(t => { t.label = this.label('g'); scope.set(t.n, `break ${t.label};`); });
      this.emit(targets.map(t => `${t.label}:{`).reverse().join(''));
      let i = 0;
      for (const t of targets) { this.statements(list.slice(i, t.at), 0); this.emit('}'); i = t.at; }
      this.hoisted = true;
      this.statements(list.slice(i), 0);
      return true;
    }
    const state = this.label('s'), loop = this.label('g');
    targets.forEach((t, i) => scope.set(t.n, `{${state}=${i + 1};continue ${loop};}`));
    this.emit(`let ${state}=0;${loop}:for(;;){${TICK}switch(${state}){case 0:`);
    this.depth++;
    let i = 0;
    targets.forEach((t, k) => { this.statements(list.slice(i, t.at), 0); this.emit(`case ${k + 1}:`); i = t.at; });
    this.statements(list.slice(i), 0);
    this.depth--;
    this.emit('}break;}');
    return true;
  }

  stat(s) {
    switch (s.t) {
      case 'local': return this.localStat(s);
      case 'localfunc':
        if (!this.isCell(s.b)) return this.declare(s.b, this.closure(s.f, s.b));
        this.declare(s.b, 'undefined'); // the function captures its own cell
        return this.emit(`${this.value(s.b)}=${this.closure(s.f)};`);
      case 'assign': return this.assign(s);
      case 'compound': return this.compound(s);
      case 'call': return this.emit(`${this.multi(s.e)};`);
      case 'do': this.emit('{'); this.block(s.b); return this.emit('}');
      case 'while': {
        this.openLoop(`while(${this.cond(s.c)}){${TICK}`);
        this.block(s.b);
        return this.closeLoop('}');
      }
      case 'repeat': return this.repeat(s);
      case 'if': return this.ifStat(s);
      case 'fornum': return this.forNum(s);
      case 'forin': return this.forIn(s);
      case 'return': return this.emit(s.r.length ? `return ${this.array(s.r)};` : 'return NONE;');
      case 'break': case 'continue': return this.leave(s.t);
      case 'goto': {
        for (let i = this.scopes.length - 1; i >= 0; i--) { const jump = this.scopes[i].get(s.n); if (jump) return this.emit(jump); }
        throw new Error(`no visible label '${s.n}'`);
      }
      case 'localin': {
        const t = this.temp();
        this.emit(`${t}=${this.expr(s.e)};`);
        for (const b of s.vs) this.declare(b, `${this.need('indexName')}(${t},${quote(b.name)})`);
        return this.release(t);
      }
      case 'assignin': {
        const t = this.temp();
        this.emit(`${t}=${this.expr(s.e)};`);
        for (const l of s.l) this.store(l, `${this.need('index')}(${t},${l.t === 'index' ? this.expr(l.k) : quote(l.t === 'local_' ? l.b.name : l.v)})`);
        return this.release(t);
      }
      case 'label': case 'type': case 'comment': return undefined;
    }
    throw new Error(`unknown statement node '${s.t}'`);
  }

  localStat({ vs, r }) {
    const n = vs.length;
    if (r.length && r.length <= n && isMulti(r[r.length - 1]) && !(n === 1 && r.length === 1)) { // several variables from one call
      const t = this.temp();
      this.emit(`${t}=${this.array(r)};`);
      vs.forEach((b, i) => this.declare(b, `${t}[${i}]`));
      this.release(t);
      return;
    }
    vs.forEach((b, i) => this.declare(b, i < r.length ? this.expr(r[i]) : 'undefined'));
    for (const e of r.slice(n)) this.emit(`${this.expr(e)};`);
  }

  // l = value; l is a local, a global or an indexed expression
  store(l, v) {
    if (l.t === 'local_') return this.emit(`${this.value(l.b)}=${v};`);
    if (l.t === 'global') {
      if (l.v === '_ENV' && this.chunk.style.version > 5.1) return this.emit(`U[0].t=${v};`);
      return this.emit(`${this.need('setIndex')}(U[0].t,${quote(l.v)},${v});`);
    }
    return this.emit(`${this.need('setIndex')}(${this.expr(l.o)},${this.expr(l.k)},${v});`);
  }

  assign({ l, r }) {
    if (l.length === 1 && r.length === 1) {
      const d = l[0];
      if (d.t === 'index' && this.isShared(d.o) && !mayCall(d.k) && mayCall(r[0])) { // the table is read behind the call
        const t = this.temp();
        this.emit(`${t}=${this.expr(r[0])};`);
        this.store(d, t);
        return this.release(t);
      }
      return this.store(d, this.expr(r[0]));
    }
    // tables and keys first, then the values, then the stores
    const ts = [], keep = text => { const t = this.temp(); ts.push(t); this.emit(`${t}=${text};`); return { t: 'raw', s: t }; };
    const targets = l.map(d => (d.t === 'index' ? { t: 'index', o: this.stable(d.o) ? d.o : keep(this.expr(d.o)), k: this.stable(d.k) ? d.k : keep(this.expr(d.k)) } : d));
    let values;
    if (r.length <= l.length && isMulti(r[r.length - 1])) {
      const all = keep(this.array(r)).s;
      values = l.map((_, i) => `${all}[${i}]`);
    } else {
      values = r.map((e, i) => (i >= l.length ? this.emit(`${this.expr(e)};`) : this.constantText(e) || keep(this.expr(e)).s));
      while (values.length < l.length) values.push('undefined');
    }
    const order = l.map((_, i) => i);
    if (!this.chunk.style.luau) order.reverse(); // Luau stores from left to right, the reference implementation the other way round
    for (const i of order) this.store(targets[i], values[i]);
    this.release(...ts);
  }
  stable(e) { return e.t === 'str' || e.t === 'num' || (e.t === 'local_' && this.isSelf(e.b)); }
  constantText(e) { return e.t === 'nil' || e.t === 'true' || e.t === 'false' || e.t === 'num' || (e.t === 'str' && e.v.length < 24) ? this.expr(e) : null; }

  compound({ op, l, r }) {
    const e = x => ({ t: 'bin', op, l: x, r });
    if (l.t !== 'index') return this.store(l, this.expr(e(l)));
    const o = this.temp(), k = this.temp();
    this.emit(`${o}=${this.expr(l.o)};${k}=${this.expr(l.k)};`);
    const target = { t: 'index', o: { t: 'raw', s: o }, k: { t: 'raw', s: k } };
    this.store(target, this.expr(e(target)));
    return this.release(o, k);
  }

  ifStat({ cl, els }) {
    cl.forEach((c, i) => {
      if (i) { this.line = this.chunk.lineOf(c.c.p) || this.line; this.emit('}else '); }
      this.emit(`if(${this.cond(c.c)}){`);
      this.block(c.b);
    });
    if (els) { this.emit('}else{'); this.block(els); }
    this.emit('}');
  }

  // ---- loops ----
  openLoop(text, resume) {
    this.loops.push({ label: this.label('l'), at: this.out.length, depth: this.depth, named: false, resume });
    this.emit(text);
  }
  closeLoop(text) {
    const loop = this.loops.pop();
    if (loop.named) this.out[loop.at] = `${loop.label}:${this.out[loop.at]}`;
    this.emit(text);
  }
  leave(kind) {
    const loop = this.loops[this.loops.length - 1];
    if (kind === 'continue' && loop.resume) return this.emit(`break ${loop.resume};`);
    if (loop.depth === this.depth) return this.emit(`${kind};`);
    loop.named = true; // a switch is in between
    return this.emit(`${kind} ${loop.label};`);
  }

  repeat({ b, c }) {
    const continues = hasContinue(b);
    if (!continues) {
      this.openLoop(`for(;;){${TICK}`);
      this.block(b);
      if (c.t !== 'false') this.emit(`if(${this.cond(c)})break;`);
      return this.closeLoop('}');
    }
    // `continue` goes on with the condition, which can see the variables of the body
    const label = this.label('c');
    this.openLoop(`for(;;){${TICK}`, label);
    const vars = b.flatMap(s => (s.t === 'local' ? s.vs : s.t === 'localfunc' ? [s.b] : []));
    if (vars.length) this.emit(`let ${vars.map(jsName).join(',')};`);
    this.emit(`${label}:{`);
    const hoisted = this.hoisted;
    this.hoisted = true;
    this.statements(b, 0);
    this.hoisted = hoisted;
    this.emit(`}if(${this.cond(c)})break;`);
    return this.closeLoop('}');
  }

  forNum({ v, a, b, c, body }) {
    const own = this.isCell(v) || this.chunk.analysis.assigned.has(v);
    if (this.floats) { // the values have the subtype of the bounds
      const it = this.label('i');
      this.openLoop(`for(const ${it}=${this.need('forRange')}(${this.expr(a)},${this.expr(b)},${c ? this.expr(c) : 1});${it}.step();){${TICK}`);
      this.loopVariable(v, `${it}.v`);
      this.block(body);
      return this.closeLoop('}');
    }
    const bound = (e, what) => (this.isNum(e) ? this.expr(e) : `${this.need('forNumber')}(${this.expr(e)},${quote(what)})`);
    const i = own ? this.label('i') : jsName(v), end = this.label('n');
    const from = bound(a, 'initial'), to = bound(b, 'limit');
    let test, step, more = '';
    if (!c || c.t === 'num') {
      const k = c ? c.v : 1;
      step = k < 0 ? `${i}-=${-k}` : `${i}+=${k}`;
      test = k > 0 ? `${i}<=${end}` : `${i}>=${end}`;
    } else {
      const s = this.label('d');
      more = `,${s}=${bound(c, 'step')}`;
      step = `${i}+=${s}`;
      test = `(${s}>0?${i}<=${end}:${i}>=${end})`;
    }
    this.openLoop(`for(let ${i}=${from},${end}=${to}${more};${test};${step}){${TICK}`);
    if (own) this.loopVariable(v, i);
    this.block(body);
    return this.closeLoop('}');
  }
  loopVariable(b, v) {
    const hoisted = this.hoisted;
    this.hoisted = false;
    this.declare(b, v);
    this.hoisted = hoisted;
  }

  forIn({ vs, ex, body }) {
    const it = this.label('i');
    const start = ex.length === 1 && isMulti(ex[0]) ? `${this.need('iterateAll')}(${this.multi(ex[0])})` : `${this.need('iterate')}(${this.args(ex)})`;
    const next = `(${it}.f===undefined?${it}.step():${it}.take(${this.gen ? this.invoke(`${it}.f`, `${it}.s,${it}.c`) : `(0,${it}.f)(${it}.s,${it}.c)`}))`;
    this.openLoop(`for(const ${it}=${start};${next};){${TICK}`);
    vs.forEach((b, i) => this.loopVariable(b, i === 0 ? `${it}.k` : i === 1 ? `${it}.v` : `${it}.r[${i}]`));
    this.block(body);
    return this.closeLoop('}');
  }

  // ---- the whole function --------------------------------------------------------------------------------------------------------
  // -> { params, body: [text], lines }
  write() {
    const { f } = this, params = f.params.map(b => (this.isCell(b) ? 'p' + jsName(b) : jsName(b)));
    if (f.va) params.push('...va');
    this.line = this.chunk.lineOf(f.p);
    this.emit(TICK);
    if (this.chunk.watched.has(f)) this.emit(`C.entered($,[${params}]);`);
    for (const b of f.params) if (this.isCell(b)) this.emit(`let ${jsName(b)}=${this.newCell(b, 'p' + jsName(b))};`);
    this.block(f.body);
    if (!endsWithReturn(f.body)) this.emit('return NONE;');
    if (this.temps) this.out[0] = `let ${Array.from({ length: this.temps }, (_, i) => `t${i + 1}`).join(',')};${this.out[0]}`;
    return { params: params.join(','), body: this.out, lines: this.lines };
  }
}

// what has to happen at the end of the block because of statement s: a defer statement, a <close> variable, or nothing
const closes = s => (s.t === 'defer' ? s : s.t === 'local' ? s.vs.find(b => b.attr === 'close') : undefined);

const endsWithReturn = b => b.length > 0 && b[b.length - 1].t === 'return';

// can evaluating e run Lua code that assigns variables?
function mayCall(e) {
  switch (e.t) {
    case 'call': case 'method': return true;
    case 'index': return mayCall(e.o) || mayCall(e.k);
    case 'bin': return mayCall(e.l) || mayCall(e.r);
    case 'un': case 'paren': case 'cast': return mayCall(e.e);
    case 'ifexp': return mayCall(e.c) || mayCall(e.a) || mayCall(e.b);
    case 'table': return e.it.some(x => (x.k && mayCall(x.k)) || mayCall(x.v));
    case 'interp': return e.parts.some(x => typeof x !== 'string' && mayCall(x));
  }
  return false;
}

const innerBlocks = s => {
  switch (s.t) {
    case 'do': case 'while': case 'repeat': case 'defer': return [s.b];
    case 'fornum': case 'forin': return [s.body];
    case 'if': return s.els ? [...s.cl.map(c => c.b), s.els] : s.cl.map(c => c.b);
  }
  return [];
};
// names of the labels outside of s that statements in s jump to
function gotosOf(s) {
  if (s.t === 'goto') return new Set([s.n]);
  const names = new Set();
  for (const b of innerBlocks(s)) {
    const own = new Set(b.filter(x => x.t === 'label').map(x => x.n));
    for (const x of b) for (const n of gotosOf(x)) if (!own.has(n)) names.add(n);
  }
  return names;
}
// is there a `continue` that belongs to the loop with this body?
function hasContinue(b) {
  return b.some(s => s.t === 'continue' || ((s.t === 'do' || s.t === 'if') && innerBlocks(s).some(hasContinue)));
}

module.exports = { FunctionWriter, jsName };

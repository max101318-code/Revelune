'use strict';
// AST (lib/lang/parser) -> JS for the concrete executor (exec.js).
//
// Every function that contains a call becomes a generator function, so a thread can suspend at any depth. Calls test whether the callee has
// a generator (`yield*`) or is a native (plain call). Functions without calls become ordinary functions.
// Generators are slow, and most threads that run the code of a protection never suspend. Functions that do not contain much other functions
// get a second version for them, an ordinary function as well (exec.js, LuaThread.plain).
// A mark \x01<line>\x02 in front of everything that can raise an error or make a call becomes a table "offset in the JS code -> Lua line";
// exec.js looks positions of JS stack traces up in it, so line numbers cost nothing until an error needs one.
const vm = require('vm');
const E = require('./exec');

const BIN = {
  '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '//': 'idiv', '%': 'mod', '^': 'pow', '..': 'concat',
  '&': 'band', '|': 'bor', '~': 'bxor', '<<': 'shl', '>>': 'shr',
};
const INLINE = { '+': '+', '-': '-', '*': '*', '/': '/' };
const COMPARE = { '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge' };
const LOOPS = new Set(['while', 'repeat', 'fornum', 'forin']);

const jsnum = v => {
  if (v !== v) return 'NaN';
  if (Object.is(v, -0)) return '(-0)';
  return v < 0 ? `(${v})` : String(v);
};
const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';
const isConst = e => ['num', 'str', 'nil', 'true', 'false'].includes(e.t);
const isSimple = e => isConst(e) || e.t === 'local_';
/** Expressions whose JS code yields a JS boolean. */
const isBool = e => e.t === 'true' || e.t === 'false' || (e.t === 'un' && e.op === 'not')
  || (e.t === 'bin' && (e.op in COMPARE || e.op === '==' || e.op === '~=' || ((e.op === 'and' || e.op === 'or') && isBool(e.l) && isBool(e.r))));

// links of the AST that lead out of a subtree (scopes, enclosing functions)
const LINKS = new Set(['parent', 'free', 'fn', 'up', 'scope']);

/** Calls visit(node) for the statements and expressions of a subtree; visit returns true to skip what is below the node. */
function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (typeof node.t === 'string' && visit(node)) return;
  for (const key in node) {
    const v = node[key];
    if (v && typeof v === 'object' && !LINKS.has(key)) walk(v, visit);
  }
}

const INNER = 2; // how much longer than a function itself the functions inside of it may be

/** Functions that get a second version: every level of functions doubles the code, so those with many functions inside are left out. */
function twoVersions(funcs) {
  const found = new Set();
  const size = new Map(); // function -> length of its code with all copies
  // funcs lists functions in the order of their ids; inner ones have to be known first
  for (const f of [...funcs].sort((a, b) => (a.e - a.p) - (b.e - b.p))) {
    const inner = funcs.filter(g => g.parent === f);
    const own = f.e - f.p - inner.reduce((n, g) => n + g.e - g.p, 0);
    const copies = inner.reduce((n, g) => n + size.get(g), 0);
    if (copies <= INNER * own) found.add(f);
    size.set(f, (own + copies) * (found.has(f) ? 2 : 1));
  }
  return found;
}

class Codegen {
  constructor(ast, chunk, probe, loose) {
    this.integers = Boolean(ast.integers); // set by hosts of Lua 5.3+: integers have 64 bits
    this.funcs = ast.funcs;
    this.main = ast.main;
    this.lineStarts = ast.lineStarts;
    this.at = 0; // source offset of the statement being generated, for nodes without their own
    this.chunk = chunk;
    this.probe = probe; // see compile()
    this.loose = loose; // see compile()
    this.consts = [];
    this.labels = 0;
    this.fn = null; // state of the function being generated
    this.twice = twoVersions(ast.funcs);
  }

  constant(v) {
    this.consts.push(v);
    return `K[${this.consts.length - 1}]`;
  }

  name(b) {
    return b.name.replace(/[^A-Za-z0-9_]/g, '_') + '$' + b.id;
  }

  /** Position mark for code that can raise an error. */
  mark(node) {
    return `\x01${this.lineOf(node.p === undefined ? this.at : node.p)}\x02`;
  }

  lineOf(p) {
    const starts = this.lineStarts;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  temp(kind) {
    const n = `$${kind}${this.fn.depth}`;
    this.fn.temps.add(n);
    return n;
  }

  // ---- expressions ----

  /** Single value. */
  ex(e) {
    switch (e.t) {
      case 'nil': return 'undefined';
      case 'true': return 'true';
      case 'false': return 'false';
      case 'num': return e.i64 !== undefined && this.integers ? `${BigInt.asIntN(64, BigInt(e.i64))}n` : jsnum(e.v);
      case 'str': return e.v.length > 200 ? this.constant(e.v) : JSON.stringify(e.v);
      case 'js': return this.constant(e.v);
      case 'local_': return this.name(e.b);
      case 'global': return `${this.mark(e)}idx($e.v,${JSON.stringify(e.v)})`;
      case 'paren': return this.ex(e.e);
      case 'index': return this.index(e);
      case 'call': case 'method': case 'vararg': return this.mex(e) + '[0]';
      case 'func': return this.func(e);
      case 'ifexp': return `(${this.cond(e.c)}?${this.ex(e.a)}:${this.ex(e.b)})`;
      case 'un': return this.unary(e);
      case 'bin': return this.binary(e);
      case 'table': return this.table(e);
      case 'interp': return this.interpolated(e);
      case 'cast': return this.ex(e.e);
      case 'int64': return this.constant(e.u ? BigInt.asUintN(64, BigInt(e.v)) : BigInt.asIntN(64, BigInt(e.v)));
    }
    throw new Error('codegen: unknown expression ' + e.t);
  }

  index(e) {
    const get = e.k.t === 'str' ? 'idx' : 'ix';
    if (e.safe) {
      const o = this.temp('s');
      return `((${o}=${this.ex(e.o)})===undefined?undefined:${this.mark(e)}${get}(${o},${this.ex(e.k)}))`;
    }
    return `${this.mark(e)}${get}(${this.ex(e.o)},${this.ex(e.k)})`;
  }

  interpolated(e) {
    const parts = e.parts.map(p => (typeof p === 'string' ? JSON.stringify(p) : `${this.mark(e)}str(${this.ex(p)})`));
    return `(${['""', ...parts].join('+')})`;
  }

  unary(e) {
    if (e.op === 'not') return `!${this.cond(e.e)}`;
    const v = this.ex(e.e);
    if (e.op === '-') return `${this.mark(e)}unm(${v})`;
    if (e.op === '#') return `${this.mark(e)}len(${v})`;
    if (e.op === '~') return `${this.mark(e)}bnot(${v})`;
    throw new Error('codegen: unknown operator ' + e.op);
  }

  /** JS boolean for a condition. */
  cond(e) {
    if (e.t === 'paren') return this.cond(e.e);
    if (e.t === 'bin' && e.op === 'and') return `(${this.cond(e.l)}&&${this.cond(e.r)})`;
    if (e.t === 'bin' && e.op === 'or') return `(${this.cond(e.l)}||${this.cond(e.r)})`;
    if (isBool(e)) return this.ex(e);
    if (e.t === 'local_') {
      const n = this.name(e.b);
      return `(${n}!==undefined&&${n}!==false)`;
    }
    return `(($t=${this.ex(e)})!==undefined&&$t!==false)`;
  }

  binary(e) {
    const { op, l, r } = e;
    if (op === 'and' || op === 'or') {
      if (isBool(l) && isBool(r)) return this.cond(e);
      const test = `($t=${this.ex(l)})!==undefined&&$t!==false`;
      return op === 'and' ? `(${test}?${this.ex(r)}:$t)` : `(${test}?$t:${this.ex(r)})`;
    }
    const a = this.ex(l);
    const b = this.ex(r);
    if (op === '==' || op === '~=') {
      const constant = isConst(r) ? r : isConst(l) ? l : null;
      if (constant && !(this.loose && (constant.t === 'num' || constant.t === 'str'))) return `(${a}${op === '==' ? '===' : '!=='}${b})`;
      return `${op === '==' ? '' : '!'}${this.mark(e)}eq(${a},${b})`;
    }
    if (op === '*' && this.integers) return `${this.mark(e)}mulExact(${a},${b})`;
    const call = op in COMPARE ? COMPARE[op] : BIN[op];
    if (!call) throw new Error('codegen: unknown operator ' + op);
    const js = op in COMPARE ? op : INLINE[op];
    if (js) {
      // the common case of VM code: a local against a numeral
      if (l.t === 'local_' && r.t === 'num') return `(typeof ${a}==='number'?${a}${js}${b}:${this.mark(e)}${call}(${a},${b}))`;
      if (l.t === 'num' && r.t === 'local_') return `(typeof ${b}==='number'?${a}${js}${b}:${this.mark(e)}${call}(${a},${b}))`;
    }
    return `${this.mark(e)}${call}(${a},${b})`;
  }

  table(e) {
    if (!e.it.length) return 'new LuaTable()';
    const items = e.it.slice();
    const last = items[items.length - 1];
    let tail = '';
    if (last.k === null && isMulti(last.v)) {
      items.pop();
      tail = last.v;
    }
    const positional = items.every(x => x.k === null);
    const code = items.map(x => (positional ? this.ex(x.v) : `[${x.k === null ? 'null' : this.ex(x.k)},${this.ex(x.v)}]`)).join(',');
    return `${this.mark(e)}${positional ? 'list' : 'record'}([${code}]${tail ? ',' + this.mex(tail) : ''})`;
  }

  /** All values of an expression as a JS array. */
  mex(e) {
    if (e.t === 'vararg') return 'va';
    if (e.t === 'call') return this.call(this.ex(e.f), null, e.a, e);
    if (e.t === 'method') return this.call(null, e, e.a, e);
    return `[${this.ex(e)}]`;
  }

  /** Values of an expression list as the inside of a JS array or argument list. */
  exprList(a) {
    return a.map((x, i) => (i === a.length - 1 && isMulti(x) ? '...' + this.mex(x) : this.ex(x))).join(',');
  }

  /**
   * Call: `callee` is the code of the function, or null for a method call described by `m`. The result is the array of results.
   * The method is looked up in front of the arguments, as Lua 5.1 and the VM of a protected script do; Luau does it behind them. A script
   * can only tell the difference when one of them fails. That a method does not exist is noticed behind the arguments everywhere.
   */
  call(callee, m, args, node) {
    const f = this.temp('f');
    const setup = [];
    const pass = [];
    let found = null; // code of the check that the method exists
    const kinds = ['a', 'b', 'c', 'd', 'e', 'g'];
    if (m) {
      const self = this.temp('a');
      setup.push(`${self}=${this.ex(m.o)}`, `${f}=${this.mark(node)}idx(${self},${JSON.stringify(m.name)})`);
      found = `${f}===undefined&&noMethod(${self},${JSON.stringify(m.name)})`;
      pass.push(self);
    } else {
      setup.push(`${f}=${callee}`);
    }
    const spread = args.length && isMulti(args[args.length - 1]);
    const count = pass.length + args.length;
    const plain = args.every(isSimple);
    if (spread || count > kinds.length) {
      const v = this.temp('v');
      this.fn.depth++;
      const items = [...pass, this.exprList(args)].filter(Boolean).join(',');
      this.fn.depth--;
      setup.push(`${v}=${spread && args.length === 1 && !m ? this.deeper(() => this.mex(args[0])) : `[${items}]`}`);
      if (found) setup.push(found);
      return this.dispatch(f, setup, `...${v}`, `cv(${f},${v})`, node);
    }
    for (const x of args) {
      const code = this.deeper(() => this.ex(x));
      if (plain) {
        pass.push(code);
      } else {
        const t = this.temp(kinds[pass.length]);
        setup.push(`${t}=${code}`);
        pass.push(t);
      }
    }
    if (found) setup.push(found);
    return this.dispatch(f, setup, pass.join(','), `c${count}(${[f, ...pass].join(',')})`, node);
  }

  /** Runs `make` with the temporaries of the next nesting level. */
  deeper(make) {
    this.fn.depth++;
    const code = make();
    this.fn.depth--;
    return code;
  }

  dispatch(f, setup, pass, plainCall, node) {
    const mark = this.mark(node);
    const code = this.fn.plain ? mark + plainCall
      : `(typeof ${f}==='function'?${f}:${f}=${mark}callable(${f})).gen!==undefined&&!(X.plain&&${f}.plain)?`
        + `(${mark}enter(${f}),${f}=yield* ${mark}${f}.gen(${pass}),X.ci--,${f}):${mark}${plainCall}`;
    if (!node.safe) return `(${setup.join(',')},${code})`;
    // CfxLua: `f?.(x)` and `o?:m(x)` give nil when f or o is nil
    const [first, ...rest] = setup;
    const tested = first.slice(0, first.indexOf('='));
    return `(${first},${tested}===undefined?NONE:(${[...rest, code].join(',')}))`;
  }

  // ---- functions ----

  func(f) {
    const outer = this.fn;
    let calls = false;
    let labels = false;
    let env = false; // reads globals or passes its environment on to inner functions
    walk(f.body, n => {
      if (n.t === 'call' || n.t === 'method' || n.t === 'forin') calls = true;
      if (n.t === 'label' || n.t === 'goto') labels = true;
      if (n.t === 'global' || n.t === 'func') env = true;
      return n.t === 'func';
    });
    f.chunk = this.chunk;
    f.line = this.lineOf(f.p);
    const params = f.params.map(b => this.name(b));
    if (f.va) params.push('...va');
    const version = plain => {
      this.fn = { depth: 0, temps: new Set(), labels, loops: [], gotos: [], plain };
      const body = this.block(f.body);
      const temps = [...this.fn.temps];
      this.fn = outer;
      return `function${plain ? '' : '*'}(${params.join(',')}){let ${['$t', ...temps].join(',')};if(--X.fuel<0)outOfFuel();${this.cells(f.params)}${body}return NONE;}`;
    };
    const make = calls ? 'makeFunction' : 'makeLeaf';
    const js = version(!calls);
    const second = calls && this.twice.has(f) ? version(true) : null;
    // `$e` is the environment box of the enclosing function: { v: globals table }. A function that uses its environment gets its own box,
    // so that setfenv can change it.
    f.ownEnv = env;
    const peek = this.probe ? `()=>[${[...f.free].map(b => this.captured(b)).join(',')}]` : second && 'undefined';
    const rest = [peek, second].filter(Boolean).map(x => ',' + x).join('');
    if (!env) return `${make}(${js},F[${f.id}],$e${rest})`;
    return `($n={v:$e.v},($e=>${make}(${js},F[${f.id}],$e${rest}))($n))`;
  }

  // ---- captured variables for a probe ----

  isShared(b) { return this.probe !== undefined && this.probe.shared.has(b); }

  /** Value of a captured variable, or its cell, which stands for this instance of the variable in all closures that share it. */
  captured(b) {
    const n = this.name(b);
    return this.isShared(b) ? `(${n}$c.v=${n},${n}$c)` : n;
  }

  /** Cells of the shared variables among newly declared ones. */
  cells(bindings) {
    return bindings.filter(b => this.isShared(b)).map(b => `const ${this.name(b)}$c=${this.constant(this.probe.cell)}(K[${this.consts.push(b) - 1}]);`).join('');
  }

  // ---- statements ----

  block(stmts) {
    if (this.fn.labels && stmts.some(s => s.t === 'label')) return this.labelledBlock(stmts);
    const at = stmts.findIndex(s => s.t === 'defer');
    if (at >= 0) return `${this.block(stmts.slice(0, at))}try{${this.block(stmts.slice(at + 1))}}finally{${this.block(stmts[at].b)}}`;
    return stmts.map(s => this.statement(s)).join('');
  }

  /** Declares the locals of a block in front of it. */
  declareAhead(stmts) {
    const locals = [];
    for (const s of stmts) {
      if (s.t === 'local') locals.push(...s.vs);
      if (s.t === 'localfunc') locals.push(s.b);
    }
    return locals.length ? `let ${locals.map(b => this.name(b)).join(',')};${this.cells(locals)}` : '';
  }

  /**
   * A block with goto labels: a switch over the label to continue at, inside a loop. Locals of the block are hoisted out of it, because a
   * backward jump must still see those declared before the label. `hoisted`: that has been done already.
   */
  labelledBlock(stmts, hoisted) {
    const id = ++this.labels;
    const targets = new Map();
    for (const s of stmts) if (s.t === 'label') targets.set(s.n, targets.size + 1);
    this.fn.gotos.push({ id, targets });
    let body = 'case 0:';
    for (const s of stmts) {
      if (s.t === 'label') body += `case ${targets.get(s.n)}:`;
      else body += this.statement(s, true);
    }
    this.fn.gotos.pop();
    return `{${hoisted ? '' : this.declareAhead(stmts)}let $g${id}=0;G${id}:for(;;){switch($g${id}){${body}}break;}}`;
  }

  /** `hoisted`: the locals of the statement are declared already. */
  statement(s, hoisted) {
    if (s.p !== undefined) this.at = s.p;
    switch (s.t) {
      case 'local': return this.local(s, hoisted);
      case 'localfunc': {
        const n = this.name(s.b);
        s.f.name = s.b.name;
        return `${hoisted ? '' : `let ${n};${this.cells([s.b])}`}${n}=${this.func(s.f)};`;
      }
      case 'assign': {
        // `function a.b()` is an assignment whose function starts where the statement does
        const f = s.r[0];
        if (f.t === 'func' && f.p === s.p) f.name = s.l[0].t === 'index' ? s.l[0].k.v : s.l[0].t === 'global' ? s.l[0].v : s.l[0].b.name;
        return this.assign(s);
      }
      case 'compound': return this.compound(s);
      case 'call': return this.mex(s.e) + ';';
      case 'do': return `{${this.block(s.b)}}`;
      case 'if': return this.ifStatement(s);
      case 'while': return this.loop(s, l => `${l}while(${this.cond(s.c)}){if(--X.fuel<0)outOfFuel();${this.block(s.b)}}`);
      case 'repeat': return this.repeat(s);
      case 'fornum': return this.forNumeric(s);
      case 'forin': return this.forGeneric(s);
      case 'return': return this.returnStatement(s);
      case 'break': return this.fn.labels ? `break L${this.fn.loops[this.fn.loops.length - 1].id};` : 'break;';
      case 'continue': return this.continueStatement();
      case 'goto': return this.gotoStatement(s);
      case 'label': case 'type': return '';
      case 'localin': return this.localIn(s, hoisted);
      case 'assignin': return this.assignIn(s);
      case 'defer': return ''; // handled by block()
      // inserted through options.instrument of the host (host.js): calls a JS function that the running program cannot notice
      case 'hook': return `${this.constant(s.v)}(${s.a.map(x => this.ex(x)).join(',')});`;
    }
    throw new Error('codegen: unknown statement ' + s.t);
  }

  local(s, hoisted) {
    const names = s.vs.map(b => this.name(b));
    const kw = hoisted ? '' : 'let ';
    const { vs, r } = s;
    const spread = r.length > 0 && r.length <= vs.length && isMulti(r[r.length - 1]) && !(r.length === vs.length);
    const cells = hoisted ? '' : this.cells(vs);
    if (spread) return `${hoisted ? ';' : 'let '}[${names.join(',')}]=[${this.exprList(r)}];${cells}`;
    const code = names.map((n, i) => {
      if (i < r.length) return `${n}=${this.ex(r[i])}`;
      return hoisted ? `${n}=undefined` : n;
    });
    const extra = r.slice(vs.length).map(x => this.ex(x) + ';').join('');
    return `${kw}${code.join(',')};${cells}${extra}`;
  }

  /** CfxLua: `local a, b in t` */
  localIn(s, hoisted) {
    const t = this.temp('s');
    const code = s.vs.map(b => `${this.name(b)}=${this.mark(s)}idx(${t},${JSON.stringify(b.name)})`).join(',');
    return `${t}=${this.ex(s.e)};${hoisted ? '' : 'let '}${code};${hoisted ? '' : this.cells(s.vs)}`;
  }

  assignIn(s) {
    const t = this.temp('s');
    const key = x => (x.t === 'local_' ? x.b.name : x.t === 'global' ? x.v : x.k.v);
    return `${t}=${this.ex(s.e)};` + s.l.map(x => this.store(x, `${this.mark(s)}idx(${t},${JSON.stringify(key(x))})`)).join('');
  }

  store(target, value) {
    if (target.t === 'local_') return `${this.name(target.b)}=${value};`;
    if (target.t === 'global') return `${this.mark(target)}set($e.v,${JSON.stringify(target.v)},${value});`;
    if (target.t === 'index') return `${this.mark(target)}st(${this.ex(target.o)},${this.ex(target.k)},${value});`;
    throw new Error('codegen: cannot assign to ' + target.t);
  }

  assign(s) {
    const { l, r } = s;
    if (l.length === 1 && r.length === 1) return this.store(l[0], this.ex(r[0]));
    // targets are evaluated first, then the values, then everything is stored from left to right
    const id = ++this.labels;
    const pre = [];
    const targets = l.map((x, i) => {
      if (x.t !== 'index') return x;
      pre.push(`$o${i}_${id}=${this.ex(x.o)}`, `$k${i}_${id}=${this.ex(x.k)}`);
      return { o: `$o${i}_${id}`, k: `$k${i}_${id}`, mark: this.mark(x) };
    });
    const spread = r.length < l.length && isMulti(r[r.length - 1]);
    if (spread) {
      pre.push(`$v_${id}=[${this.exprList(r)}]`);
    } else {
      r.forEach((x, i) => pre.push(`$v${i}_${id}=${this.ex(x)}`));
    }
    const value = i => (spread ? `$v_${id}[${i}]` : i < r.length ? `$v${i}_${id}` : 'undefined');
    const stores = targets.map((x, i) => (x.t ? this.store(x, value(i)) : `${x.mark}st(${x.o},${x.k},${value(i)});`));
    return `{const ${pre.join(',')};${stores.join('')}}`;
  }

  compound(s) {
    const op = BIN[s.op];
    const mark = this.mark(s);
    if (s.l.t === 'index') {
      const id = ++this.labels;
      return `{const $o_${id}=${this.ex(s.l.o)},$k_${id}=${this.ex(s.l.k)};`
        + `${mark}st($o_${id},$k_${id},${mark}${op}(idx($o_${id},$k_${id}),${this.ex(s.r)}));}`;
    }
    return this.store(s.l, `${mark}${op}(${this.ex(s.l)},${this.ex(s.r)})`);
  }

  ifStatement(s) {
    let code = s.cl.map((c, i) => `${i ? 'else ' : ''}if(${this.cond(c.c)}){${this.block(c.b)}}`).join('');
    if (s.els) code += `else{${this.block(s.els)}}`;
    return code;
  }

  /** Emits a loop; loops carry a JS label only in functions with gotos, where break and continue cannot rely on nesting. */
  loop(s, make) {
    const id = ++this.labels;
    this.fn.loops.push({ id });
    const code = make(this.fn.labels ? `L${id}:` : '');
    this.fn.loops.pop();
    return code;
  }

  repeat(s) {
    return this.loop(s, label => {
      const loop = this.fn.loops[this.fn.loops.length - 1];
      let jumps = false;
      walk(s.b, n => {
        if (n.t === 'continue') jumps = true;
        return n.t === 'func' || LOOPS.has(n.t);
      });
      const hasLabels = this.fn.labels && s.b.some(x => x.t === 'label');
      if (!jumps && !hasLabels) return `${label}for(;;){if(--X.fuel<0)outOfFuel();${this.block(s.b)}if(${this.cond(s.c)})break;}`;
      // `continue` goes to the condition, which sees the locals of the body
      const decl = this.declareAhead(s.b);
      loop.body = `B${loop.id}`;
      const body = hasLabels ? this.labelledBlock(s.b, true) : s.b.map(x => this.statement(x, true)).join('');
      return `${label}for(;;){if(--X.fuel<0)outOfFuel();${decl}${loop.body}:{${body}}if(${this.cond(s.c)})break;}`;
    });
  }

  continueStatement() {
    const top = this.fn.loops[this.fn.loops.length - 1];
    if (top && top.body) return `break ${top.body};`;
    return this.fn.labels ? `continue L${top.id};` : 'continue;';
  }

  gotoStatement(s) {
    for (let i = this.fn.gotos.length - 1; i >= 0; i--) {
      const g = this.fn.gotos[i];
      if (g.targets.has(s.n)) return `{$g${g.id}=${g.targets.get(s.n)};continue G${g.id};}`;
    }
    throw new Error(`codegen: no visible label '${s.n}'`);
  }

  forNumeric(s) {
    return this.loop(s, label => {
      const v = this.name(s.v);
      const bound = (e, what) => (e.t === 'num' ? jsnum(e.v) : `${this.mark(e)}forNumber(${this.ex(e)},"${what}")`);
      const a = `let _i${v}=${bound(s.a, 'initial value')}`;
      const b = `_b${v}=${bound(s.b, 'limit')}`;
      const constantStep = !s.c || s.c.t === 'num';
      const step = s.c ? bound(s.c, 'step') : '1';
      const c = constantStep ? '' : `,_c${v}=${step}`;
      const i = `_i${v}`;
      let test;
      if (constantStep) test = (s.c ? s.c.v : 1) > 0 ? `${i}<=_b${v}` : `${i}>=_b${v}`;
      else test = `_c${v}>0?${i}<=_b${v}:${i}>=_b${v}`;
      return `{${a},${b}${c};${label}for(;${test};${i}+=${constantStep ? step : `_c${v}`}){`
        + `if(--X.fuel<0)outOfFuel();let ${v}=${i};${this.cells([s.v])}${this.block(s.body)}}}`;
    });
  }

  forGeneric(s) {
    return this.loop(s, label => {
      const id = ++this.labels;
      const mark = this.mark(s);
      const names = s.vs.map((b, i) => `${this.name(b)}=_r${id}[${i}]`).join(',');
      const step = this.fn.plain ? `_t${id}.next()` : `_t${id}.gen&&!X.plain?yield* _t${id}.gen():_t${id}.next()`;
      return `{const _t${id}=${mark}forIn([${this.exprList(s.ex)}]);let _r${id};`
        + `${label}while((_r${id}=${mark}${step})!==null){if(--X.fuel<0)outOfFuel();let ${names};${this.cells(s.vs)}${this.block(s.body)}}}`;
    });
  }

  returnStatement(s) {
    if (!s.r.length) return 'return NONE;';
    if (s.r.length === 1 && isMulti(s.r[0])) return `return ${this.mex(s.r[0])};`;
    return `return [${this.exprList(s.r)}];`;
  }

  // ---- whole chunk ----

  generate() {
    const helpers = 'X,LuaTable,makeFunction,makeLeaf,enter,callable,outOfFuel,noMethod,c0,c1,c2,c3,c4,c5,c6,cv,idx,ix,set,st,add,sub,mul,mulExact,div,idiv,mod,pow,'
      + 'unm,band,bor,bxor,shl,shr,bnot,concat,str,len,eq,lt,le,gt,ge,forNumber,list,record,forIn';
    const code = `(function(H,K,F){'use strict';const {${helpers}}=H;const NONE=Object.freeze([]);let $n;return $e=>${this.func(this.main)};})`;
    // turn the marks into the position table
    const pos = [];
    const line = [];
    let out = '';
    let from = 0;
    const re = /\x01(\d+)\x02/g;
    for (let m; (m = re.exec(code)) !== null;) {
      out += code.slice(from, m.index);
      from = m.index + m[0].length;
      if (line.length && line[line.length - 1] === +m[1]) continue;
      pos.push(out.length);
      line.push(+m[1]);
    }
    out += code.slice(from);
    return { code: out, pos, line };
  }
}

let chunkCount = 0;

/**
 * Compiles a parsed chunk. Returns `env => function`, where env is the globals table (LuaTable) the chunk runs with.
 * `chunk` is the name shown in error messages.
 * `probe` = { shared: Set of bindings, cell(binding) -> { v } } makes captured variables readable from outside: every function value gets
 * peek(), which returns the values in the order of node.free. For the variables in `shared` it returns their cell instead.
 * `loose`: objects of the host may be equal to numbers and strings.
 */
function compile(ast, chunk = 'input', probe = undefined, loose = false) {
  const g = new Codegen(ast, chunk, probe, loose);
  const { code, pos, line } = g.generate();
  const file = `lua:${++chunkCount}`;
  E.chunks.set(file, { name: chunk, pos, line });
  const make = vm.runInThisContext(code, { filename: file })(E, g.consts, ast.funcs);
  return env => make({ v: env });
}

module.exports = { compile, walk };

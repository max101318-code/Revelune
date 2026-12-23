'use strict';
/*
 * Random Lua programs for differential tests: generate(seed, size, { luau }) -> source text.
 *
 * The programs are typed, terminate, catch the errors they raise and print most of what they compute. They stick to Lua 5.1 syntax unless
 * `luau` is set, which adds continue, compound assignments and conditional expressions, and
 * nothing in them depends on details in which Lua implementations differ: a function that changes variables is only called where
 * nothing else in the statement can notice. Whether the order of side effects survives is checked with "tracers": objects that print
 * every access and every operation.
 */
const { random } = require('./minicompiler');

const NAMES = 'a b c d e f g h m n o p q r s t u w x y z'.split(' ');
const WORDS = ['red', 'blue', 'x', 'left side', 'k_1', '', 'end', '10', 'a\\nb', 'Zeta'];

class Generator {
  constructor(seed, size, { luau = false } = {}) {
    this.rng = random(seed * 7919 + 13);
    this.lines = [];
    this.indent = '';
    this.scopes = [[]];
    this.functions = [{ returns: 0, vararg: false }];
    this.loops = 0; // loops around the current statement, inside the current function
    this.mayContinue = []; // for every loop around: it still ends when `continue` leaves out the rest of its body
    this.luau = luau;
    this.depth = 0;
    this.budget = size;
    this.counter = 0;
  }

  run() {
    this.declareSome();
    while (this.budget > 0) this.statement();
    this.show();
    return this.lines.join('\n') + '\n';
  }

  // ---- output and scopes ----
  line(s) { this.lines.push(this.indent + s); this.budget--; }

  inner(work, { loop = false, mayContinue = true } = {}) {
    this.indent += '  ';
    this.scopes.push([]);
    this.depth++;
    if (loop) { this.loops++; this.mayContinue.push(mayContinue); }
    work();
    if (loop) { this.loops--; this.mayContinue.pop(); }
    this.depth--;
    this.scopes.pop();
    this.indent = this.indent.slice(2);
  }

  declare(type, more = {}) {
    const old = this.rng.chance(0.12) ? this.rng.pick(this.visible(v => !v.fixed).concat([null])) : null; // shadowing
    const name = old && !more.name ? old.name : more.name || this.rng.pick(NAMES) + ++this.counter;
    const v = { name, type, level: this.functions.length, fixed: false, ...more, name };
    this.scopes[this.scopes.length - 1].push(v);
    return v;
  }

  /** Variables that can be named here, innermost first. */
  visible(filter) {
    const out = [], seen = new Set();
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      for (let j = this.scopes[i].length - 1; j >= 0; j--) {
        const v = this.scopes[i][j];
        if (seen.has(v.name)) continue;
        seen.add(v.name);
        if (filter(v)) out.push(v);
      }
    }
    return out;
  }
  find(type, filter = () => true) {
    const all = this.visible(v => v.type === type && filter(v));
    return all.length ? this.rng.pick(all) : null;
  }
  // a variable an assignment may change
  target(type) {
    const v = this.find(type, x => !x.fixed && (x.level === this.functions.length || !this.functions[this.functions.length - 1].pure));
    if (v && v.level !== this.functions.length) this.functions[this.functions.length - 1].hasEffect = true;
    return v;
  }

  // ---- expressions ----
  expr(type, depth = 2) {
    switch (type) {
      case 'num': return this.num(depth);
      case 'str': return this.str(depth);
      case 'bool': return this.bool(depth);
      case 'list': return this.list();
    }
    throw new Error(type);
  }

  num(depth) {
    const { rng } = this, v = this.find('num');
    if (depth > 0 && this.tracing && rng.chance(0.3)) return this.traced(depth - 1);
    if (depth <= 0 || rng.chance(0.25)) return v && rng.chance(0.7) ? v.name : String(rng.pick([0, 1, 2, 3, 5, 7, 10, 100, 0.5, -1, -4]));
    const maybe = this.find('maybe');
    if (maybe && rng.chance(0.15)) return `(${maybe.name} or ${this.num(0)})`;
    if (this.luau && rng.chance(0.05)) return `(if ${this.bool(depth - 1)} then ${this.num(depth - 1)} else ${this.num(depth - 1)})`;
    switch (rng.int(12)) {
      case 0: case 1: return `(${this.num(depth - 1)} ${rng.pick(['+', '-'])} ${this.num(depth - 1)})`;
      case 2: return `(${this.num(depth - 1)} * ${this.num(depth - 1)}) % ${rng.pick([97, 1009, 7])}`;
      case 3: return `${this.num(depth - 1)} % ${rng.pick([2, 3, 10])}`;
      case 4: { const l = this.find('list'); return l ? `#${l.name}` : this.num(depth - 1); }
      case 5: { const l = this.find('list'); return l ? `${l.name}[math.floor(${this.num(0)}) % #${l.name} + 1]` : this.num(depth - 1); }
      case 6: return `(${this.bool(depth - 1)} and ${this.num(depth - 1)} or ${this.num(depth - 1)})`;
      case 7: { const o = this.find('obj'); return o ? `${o.name}.n` : this.num(depth - 1); }
      case 8: { const f = this.find('fun', x => x.pure && x.returns > 0); return f ? `(${this.callOf(f, depth - 1)})` : this.num(depth - 1); }
      case 9: return `math.floor(${this.num(depth - 1)} / 2)`;
      case 10: return this.functions[this.functions.length - 1].vararg ? 'select("#", ...)' : `-${this.num(0)}`.replace('--', '');
    }
    return v ? v.name : '4';
  }

  // a number that takes a visible operation to get; only used in functions that may have effects
  traced(depth) {
    const { rng } = this, t = this.find('tracer');
    if (!t) return '1';
    switch (rng.int(4)) {
      case 0: return `(${t.name} + ${this.num(depth)})`;
      case 1: return `${t.name}[${this.str(0)}]`;
      case 2: return `#${t.name}`;
    }
    return `${t.name}.${rng.pick(['a', 'bc', 'def'])}`;
  }

  str(depth) {
    const { rng } = this, v = this.find('str');
    if (depth <= 0 || rng.chance(0.3)) return v && rng.chance(0.6) ? v.name : `"${rng.pick(WORDS)}"`;
    switch (rng.int(6)) {
      case 0: case 1: return `(${this.str(depth - 1)} .. ${rng.chance(0.4) ? this.num(0).replace(/^-(.*)/, '(-$1)') : this.str(depth - 1)})`;
      case 2: return `tostring(${this.expr(rng.pick(['num', 'bool']), depth - 1)})`;
      case 3: return v ? `${v.name}:${rng.pick(['upper()', 'sub(1, 2)', 'rep(2)', 'lower()'])}` : this.str(depth - 1);
      case 4: return `(${this.bool(depth - 1)} and ${this.str(depth - 1)} or ${this.str(depth - 1)})`;
    }
    return this.str(depth - 1);
  }

  bool(depth) {
    const { rng } = this, v = this.find('bool'), maybe = this.find('maybe');
    if (maybe && rng.chance(0.2)) return `${rng.pick(['', '', 'not '])}${maybe.name}`;
    if (maybe && rng.chance(0.1)) return `${maybe.name} ${rng.pick(['==', '~='])} nil`;
    if (depth <= 0 || rng.chance(0.15)) return v && rng.chance(0.7) ? v.name : `${this.num(0)} ${rng.pick(['<', '>', '<=', '>=', '==', '~='])} ${this.num(0)}`;
    switch (rng.int(8)) {
      case 0: case 1: case 2: return `${this.num(depth - 1)} ${rng.pick(['<', '>', '<=', '>=', '==', '~='])} ${this.num(depth - 1)}`;
      case 3: return `(${this.bool(depth - 1)} and ${this.bool(depth - 1)})`;
      case 4: return `(${this.bool(depth - 1)} or ${this.bool(depth - 1)})`;
      case 5: return `not (${this.bool(depth - 1)})`;
      case 6: return `${this.str(depth - 1)} ${rng.pick(['==', '~='])} ${this.str(0)}`;
    }
    return rng.pick(['true', 'false']);
  }

  list() {
    const n = this.rng.range(1, 4), items = [];
    for (let i = 0; i < n; i++) items.push(this.num(1));
    if (this.functions[this.functions.length - 1].vararg && this.rng.chance(0.5)) return `{${items.join(', ')}, ...}`;
    return `{${items.join(', ')}}`;
  }

  callOf(f, depth) {
    const a = [];
    for (let i = 0; i < f.params; i++) a.push(this.num(depth));
    if (f.vararg) for (let i = this.rng.int(4); i > 0; i--) a.push(this.num(0));
    return `${f.name}(${a.join(', ')})`;
  }

  // ---- statements ----
  statement() {
    const { rng } = this;
    const nested = this.depth < 4 && this.budget > 4;
    const choices = [
      [10, () => this.declareSome()], [12, () => this.assign()], [5, () => this.print()], [4, () => this.storeInto()], [5, () => this.callStatement()],
      [5, () => this.maybeStatement()], [4, () => this.stateStatement()],
    ];
    if (nested) {
      choices.push(
        [12, () => this.ifStatement()], [6, () => this.numericFor()], [5, () => this.genericFor()], [4, () => this.whileLoop()],
        [3, () => this.repeatLoop()], [3, () => this.chainLoop()], [2, () => this.doBlock()],
      );
      if (this.functions.length < 3) choices.push([7, () => this.defineFunction()], [3, () => this.defineObject()], [3, () => this.closuresInLoop()], [2, () => this.iterator()], [1, () => this.protectedCall()],
        [3, () => this.kindFunction()], [2, () => this.listFunction()], [1, () => this.varargFunction()], [1, () => this.coroutine()],
        [2, () => this.classStatement()], [2, () => this.closureFamily()], [2, () => this.globalStatement()], [2, () => this.heirStatement()], [2, () => this.passedOn()],
        [2, () => this.errorStatement()], [2, () => this.capturedByLoop()]);
      choices.push([2, () => this.listWork()]);
    }
    choices.push([2, () => this.textStatement()], [2, () => this.placesStatement()], [2, () => this.falseStatement()], [1, () => this.literalStatement()]);
    const f = this.functions[this.functions.length - 1];
    if (this.find('tracer') ? !f.pure : this.functions.length === 1) choices.push([8, () => this.traceStatement()]);
    let n = rng.int(choices.reduce((a, [w]) => a + w, 0));
    for (const [w, work] of choices) { if (n < w) { work(); return; } n -= w; }
  }

  traceStatement() {
    const { rng } = this, t = this.find('tracer'), f = this.functions[this.functions.length - 1];
    f.hasEffect = true;
    if (!t) {
      const name = 'tr' + ++this.counter;
      this.line(`local ${name} = setmetatable({}, {`);
      this.line(`  __index = function(_, k) print("get", k) return #k end, __newindex = function(_, k, v) print("set", k, v) end,`);
      this.line(`  __add = function(_, v) print("add", v) return v end, __len = function() print("len") return 3 end,`);
      this.line('})');
      this.declare('tracer', { name, fixed: true });
      return;
    }
    this.tracing = true;
    const statements = [
      () => `${t.name}[${this.str(1)}] = ${this.num(2)}`, () => `print(${this.num(2)}, ${this.num(2)})`, () => `${t.name}.k = ${this.bool(2)}`,
      () => `local _ = ${this.num(2)}`, () => `if ${this.bool(3)} then print("yes") else ${t.name}.no = ${this.num(1)} end`,
      () => `do local p, q = ${this.num(2)}, ${this.num(2)} print(q, p) end`, () => `do local p = ${this.num(2)} local q = ${this.num(2)} print(q, p) end`,
      () => `print({ ${this.num(2)}, x = ${this.num(1)}, ${this.num(1)} }[1])`.replace('print({', 'print(({').replace('}[1]', '})[1]'),
      () => `print(${this.bool(3)} and ${this.num(1)} or ${this.num(1)})`,
    ];
    this.line(rng.pick(statements)());
    this.tracing = false;
  }

  body(count) {
    for (let i = this.rng.range(1, count); i > 0; i--) this.statement();
    if (this.rng.chance(0.25)) this.leave();
  }

  // a jump out of the statement list, always the last statement in it
  leave() {
    const { rng } = this, f = this.functions[this.functions.length - 1];
    if (this.loops && rng.chance(0.6)) this.line(this.luau && this.mayContinue[this.mayContinue.length - 1] && rng.chance(0.6) ? 'continue' : 'break');
    else if (f.name) this.line(this.returnStatement());
  }

  returnStatement() {
    const f = this.functions[this.functions.length - 1], values = [];
    for (let i = 0; i < f.returns; i++) values.push(this.num(2));
    if (f.vararg && this.rng.chance(0.2)) values.push('...');
    return values.length ? `return ${values.join(', ')}` : 'return';
  }

  declareSome() {
    const { rng } = this, kinds = ['num', 'num', 'num', 'str', 'bool', 'list'];
    if (rng.chance(0.15)) {
      const types = [rng.pick(['num', 'str', 'bool']), rng.pick(['num', 'str']), 'num'].slice(0, rng.range(2, 3));
      const values = types.map(t => this.expr(t));
      const vars = types.map(t => this.declare(t, { name: rng.pick(NAMES) + ++this.counter }));
      this.line(`local ${vars.map(v => v.name).join(', ')} = ${values.join(', ')}`);
      return;
    }
    const f = this.find('fun', x => x.returns > 1);
    if (f && rng.chance(0.3)) {
      const call = this.effectCall(f), vars = [];
      for (let i = rng.range(1, f.returns); i > 0; i--) vars.push(this.declare('num', { name: rng.pick(NAMES) + ++this.counter }));
      this.line(`local ${vars.map(v => v.name).join(', ')} = ${call}`);
      return;
    }
    const type = rng.pick(kinds), value = this.expr(type, 3);
    if (rng.chance(0.15) && this.depth < 4 && type !== 'list') {
      // declared first, assigned by a branch
      const v = this.declare(type, { name: rng.pick(NAMES) + ++this.counter, hidden: true });
      this.scopes[this.scopes.length - 1].pop();
      const c = this.bool(2), other = this.expr(type, 2);
      this.line(`local ${v.name}`);
      this.line(`if ${c} then ${v.name} = ${value} else ${v.name} = ${other} end`);
      this.scopes[this.scopes.length - 1].push(v);
      return;
    }
    const v = this.declare(type);
    this.line(`local ${v.name} = ${value}`);
  }

  // a call that may have side effects; marks the current function if so
  effectCall(f) {
    if (!f.pure) this.functions[this.functions.length - 1].hasEffect = true;
    return this.callOf(f, 1);
  }
  // functions this one may call: a pure function only calls pure ones
  callable(filter = () => true) {
    const f = this.functions[this.functions.length - 1];
    return this.find('fun', x => (x.pure || !f.pure) && filter(x));
  }

  assign() {
    const { rng } = this, type = rng.pick(['num', 'num', 'num', 'str', 'bool']), v = this.target(type);
    if (!v) return this.declareSome();
    if (type === 'num' && rng.chance(0.2)) {
      const f = this.callable(x => x.returns > 0);
      if (f) return this.line(`${v.name} = ${this.effectCall(f)}`);
    }
    if (type === 'num' && rng.chance(0.15)) {
      const w = this.target('num');
      if (w && w !== v) return this.line(rng.chance(0.5) ? `${v.name}, ${w.name} = ${w.name}, ${v.name}` : `${v.name}, ${w.name} = ${this.num(1)}, ${this.num(1)}`);
    }
    if (type === 'num' && rng.chance(0.4)) {
      const op = rng.pick(['+', '-']);
      return this.line(this.luau && rng.chance(0.5) ? `${v.name} ${op}= ${this.num(1)}` : `${v.name} = ${v.name} ${op} ${this.num(1)}`);
    }
    if (type === 'str') return this.line(`${v.name} = (${this.str(2)}):sub(1, 12)`);
    return this.line(`${v.name} = ${this.expr(type, 3)}`);
  }

  print() {
    const f = this.functions[this.functions.length - 1];
    if (f.pure) return this.assign();
    f.hasEffect = true;
    const values = [];
    for (let i = this.rng.range(1, 3); i > 0; i--) values.push(this.expr(this.rng.pick(['num', 'num', 'str', 'bool']), 2));
    if (f.vararg && this.rng.chance(0.3)) values.push('...');
    return this.line(`print(${values.join(', ')})`);
  }

  // into lists that live in this function, or anywhere if effects are allowed
  storeInto() {
    const { rng } = this, l = this.target('list');
    if (!l) return this.declareSome();
    if (rng.chance(0.5)) return this.line(`${l.name}[#${l.name} + 1] = ${this.num(2)}`);
    if (rng.chance(0.3)) return this.line(`table.insert(${l.name}, ${this.num(1)})`);
    return this.line(`${l.name}[${rng.pick(['1', `#${l.name}`])}] = ${this.num(2)}`);
  }

  callStatement() {
    const { rng } = this, f = this.functions[this.functions.length - 1], o = this.find('obj');
    if (o && !f.pure && rng.chance(0.5)) {
      f.hasEffect = true;
      if (rng.chance(0.4)) return this.line(`print(${o.name}:add(${this.num(1)}):add(${this.num(1)}).n)`);
      return this.line(`${o.name}:add(${this.num(1)})`);
    }
    const g = this.callable();
    if (!g) return this.print();
    if (f.pure) return this.assign();
    f.hasEffect = true;
    return this.line(rng.chance(0.5) ? `print(${this.effectCall(g)})` : this.effectCall(g));
  }

  ifStatement() {
    const { rng } = this;
    this.line(`if ${this.bool(3)} then`);
    this.inner(() => this.body(3));
    for (let i = rng.pick([0, 0, 0, 1, 2]); i > 0; i--) {
      this.line(`elseif ${this.bool(2)} then`);
      this.inner(() => this.body(2));
    }
    if (rng.chance(0.4)) {
      this.line('else');
      this.inner(() => this.body(3));
    }
    this.line('end');
  }

  numericFor() {
    const { rng } = this, l = this.find('list');
    const range = rng.pick([
      () => `1, ${rng.range(0, 6)}`, () => `${rng.range(3, 9)}, ${rng.range(0, 3)}, -${rng.range(1, 3)}`, () => `${rng.range(0, 3)}, ${rng.range(3, 12)}, ${rng.range(2, 4)}`,
      () => (l ? `1, #${l.name} % 9` : '1, 3'), () => `1, ${this.num(1)} % 6`, () => `0, 1, 0.25`, () => '2, 2',
    ])();
    this.line(`for %i = ${range} do`);
    const at = this.lines.length - 1;
    this.inner(() => {
      const i = this.declare('num', { fixed: true });
      this.lines[at] = this.lines[at].replace('%i', i.name);
      this.body(4);
    }, { loop: true });
    this.line('end');
  }

  genericFor() {
    const { rng } = this, l = this.find('list'), list = l && rng.chance(0.7) ? l.name : this.list();
    const onlyValue = rng.chance(0.3);
    this.line(`for %i, %v in ${rng.pick(['ipairs', 'pairs'])}(${list}) do`);
    const at = this.lines.length - 1;
    // the list must not grow while the loop runs
    const wasFixed = l && l.fixed;
    if (l) l.fixed = true;
    this.inner(() => {
      const i = onlyValue ? { name: '_' } : this.declare('num', { fixed: true, name: rng.pick(NAMES) + ++this.counter });
      const v = this.declare('num', { name: rng.pick(NAMES) + ++this.counter });
      this.lines[at] = this.lines[at].replace('%i', i.name).replace('%v', v.name);
      this.body(3);
    }, { loop: true });
    if (l) l.fixed = wasFixed;
    this.line('end');
  }

  whileLoop() {
    const { rng } = this, n = this.declare('num', { fixed: true, name: 'n' + ++this.counter }), limit = rng.range(1, 6);
    this.line(`local ${n.name} = 0`);
    this.line(rng.chance(0.2) ? 'while true do' : `while ${n.name} < ${limit}${rng.chance(0.4) ? ` and ${this.bool(1)}` : ''} do`);
    const isEndless = this.lines[this.lines.length - 1].endsWith('while true do');
    this.inner(() => {
      this.line(`${n.name} = ${n.name} + 1`);
      if (isEndless) this.line(`if ${n.name} > ${limit} then break end`);
      this.body(3);
    }, { loop: true });
    this.line('end');
  }

  repeatLoop() {
    const { rng } = this, n = this.declare('num', { fixed: true, name: 'n' + ++this.counter }), limit = rng.range(1, 5);
    this.line(`local ${n.name} = 0`);
    this.line('repeat');
    this.inner(() => {
      this.line(`${n.name} = ${n.name} + 1`);
      const isLocal = rng.chance(0.2), last = 'last' + this.counter; // a variable of the body in the condition
      if (isLocal) this.line(`local ${last} = ${n.name} * 2`);
      for (let i = rng.range(1, 3); i > 0; i--) this.statement();
      // Luau refuses a condition with a variable that `continue` jumps over
      this.untilCondition = isLocal ? `${last} >= ${2 * limit}` : `${n.name} >= ${limit}${!this.luau && rng.chance(0.4) ? ` or ${this.bool(1)}` : ''}`;
    }, { loop: true });
    this.line(`until ${this.untilCondition}`);
  }

  /** Loops about nothing but their own variable: `while node do node = node.next end`, `while not found do found = look() end`. */
  chainLoop() {
    const { rng } = this, id = ++this.counter, isChain = rng.chance(0.6), x = (isChain ? 'node' : 'found') + id, look = 'look' + id;
    if (isChain) {
      let list = 'nil';
      for (let i = rng.range(0, 3); i > 0; i--) list = `{ v = ${this.num(1)}, next = ${list} }`;
      this.line(`local ${x} = ${list}`);
    } else {
      this.line(`local at${id} = 0`);
      this.line(`local function ${look}() at${id} = at${id} + 1 return at${id} > ${rng.range(0, 3)} and at${id} end`);
      this.line(`local ${x}${rng.chance(0.5) ? ` = ${look}()` : ''}`);
    }
    const step = `${x} = ${isChain ? `${x}.next` : `${look}()`}`, use = () => {
      const v = this.target('num');
      if (v) this.line(`${v.name} = ${v.name} + ${isChain ? `${x}.v` : `at${id}`}`);
    };
    const shape = rng.int(6);
    this.line(shape === 0 ? 'repeat' : `while ${isChain ? x : `not ${x}`}${shape === 1 ? ` and ${this.bool(1)}` : ''} do`);
    this.inner(() => {
      if (shape === 2) use();
      if (shape === 3) this.statement();
      if (shape === 4) this.leaveLoop();
      this.line(shape === 0 ? `${x} = ${isChain ? `${x} and ${x}.next` : `${x} or ${look}()`}` : step);
      if (shape === 5) {
        this.line(`if ${x} then`);
        this.inner(use);
        this.line('end');
      }
    }, { loop: true, mayContinue: false });
    this.line(shape === 0 ? `until ${isChain ? `not ${x}` : x}` : 'end');
    const last = this.declare('bool', { name: 'last' + id });
    this.line(`local ${last.name} = ${x} == nil`);
  }

  /** A variable that is a number or nil. */
  maybeStatement() {
    const { rng } = this, m = this.target('maybe');
    if (!m || rng.chance(0.3)) {
      const value = this.num(1), c = this.bool(1), list = this.list(), v = this.declare('maybe', { name: 'm' + ++this.counter });
      if (rng.chance(0.4)) return this.line(`local ${v.name} = ${c} and ${value} or nil`);
      if (rng.chance(0.3)) return this.line(`local ${v.name} = (${list})[${rng.range(1, 4)}]`);
      this.line(`local ${v.name}`);
      return this.line(`if ${c} then ${v.name} = ${value} end`);
    }
    const { name } = m;
    return this.line(rng.pick([
      () => `if not ${name} then ${name} = ${this.num(1)} end`, () => `${name} = ${name} or ${this.num(1)}`, () => `${name} = ${name} and ${name} + ${this.num(1)}`,
      () => `${name} = nil`, () => `while ${name} do ${name} = ${name} > 3 and math.floor(${name} / 2) or nil end`,
      () => `if ${name} and ${name} > ${this.num(0)} then ${name} = nil end`, () => `if ${name} == nil or ${this.bool(1)} then ${name} = ${this.num(1)} end`,
    ])());
  }

  /** What scripts keep in a table: counters, switches, the best value so far. */
  stateStatement() {
    const { rng } = this, t = this.target('state');
    if (!t) {
      const name = 'state' + ++this.counter;
      this.line(`local ${name} = { hits = ${this.num(0)}, isOn = ${rng.pick(['true', 'false'])}, items = {} }`);
      this.declare('state', { name });
      return;
    }
    const { name } = t, n = this.num(1);
    this.line(rng.pick([
      `${name}.hits = ${name}.hits + 1`, `${name}.isOn = not ${name}.isOn`, `${name}.items[#${name}.items + 1] = ${n}`, `${name}.best = ${name}.best or ${n}`,
      `if not ${name}.best or ${name}.best < ${n} then ${name}.best = ${n} end`, `if ${name}.isOn then ${name}.hits = ${name}.hits + ${n} else ${name}.isOn = true end`,
      `for i, item in ipairs(${name}.items) do ${name}.hits = ${name}.hits + i * item end`, this.luau ? `${name}.hits += ${n}` : `${name}.last = ${name}.items[#${name}.items]`,
    ]));
    const v = this.target('num');
    if (v && rng.chance(0.5)) this.line(`${v.name} = ${v.name} + ${name}.hits % 7`);
  }

  /** Defines a function without effects; `body` writes it, behind it stands a statement that prints the results of `calls`. */
  helper(name, params, options, body, calls) {
    const { loops } = this, isPure = this.functions[this.functions.length - 1].pure;
    this.loops = 0;
    this.line(`local function ${name}(${params.join(', ')})`);
    this.functions.push({ name, returns: 1, vararg: false, pure: true, ...options });
    this.inner(body);
    this.functions.pop();
    this.loops = loops;
    this.line('end');
    if (isPure) return;
    this.functions[this.functions.length - 1].hasEffect = true;
    this.line(`print(${calls.join(', ')})`);
  }

  /** if kind == "a" then .. return .. end if kind == "b" then .. */
  kindFunction() {
    const { rng } = this, id = ++this.counter, name = 'pick' + id, kind = 'kind' + id, count = rng.range(2, 5), isChain = rng.chance(0.5);
    this.helper(name, [kind, 'a' + id], {}, () => {
      this.declare('num', { name: 'a' + id });
      for (let i = 0; i < count; i++) {
        const more = rng.chance(0.2) ? ` ${rng.pick(['and', 'or'])} ${this.bool(1)}` : '';
        this.line(`${isChain && i ? 'elseif' : 'if'} ${kind} ${rng.chance(0.25) ? '~=' : '=='} "${WORDS[i]}"${more} then`);
        this.inner(() => {
          if (rng.chance(0.6)) this.statement();
          if (rng.chance(0.7)) this.line(this.returnStatement());
        });
        if (!isChain) this.line('end');
      }
      if (isChain) this.line('end');
      this.line(this.returnStatement());
    }, Array.from({ length: count + 1 }, (_, i) => `${name}("${WORDS[i]}", ${i})`));
  }

  /** for i, v in ipairs(list) do if v == wanted then return i, v end end */
  listFunction() {
    const { rng } = this, id = ++this.counter, name = 'search' + id, [list, wanted, i, v] = ['list', 'wanted', 'i', 'v'].map(x => x + id);
    this.helper(name, [list, wanted], {}, () => {
      this.declare('num', { name: wanted, fixed: true });
      this.line(rng.pick([`for ${i}, ${v} in ipairs(${list}) do`, `for ${i}, ${v} in next, ${list} do`, `for ${i} = 1, #${list} do local ${v} = ${list}[${i}]`]));
      this.inner(() => {
        this.declare('num', { name: i, fixed: true });
        this.declare('num', { name: v, fixed: true });
        if (rng.chance(0.4)) this.statement();
        this.line(`if ${v} ${rng.pick(['==', '>', '~='])} ${wanted}${rng.chance(0.3) ? ` and ${this.bool(1)}` : ''} then return ${rng.pick([`${i}, ${v}`, v, `{ ${v} }[1]`]).replace(/^(\{.*\})/, '($1)')} end`);
        if (rng.chance(0.3)) this.leaveLoop();
      }, { loop: true });
      this.line('end');
      if (rng.chance(0.7)) this.line(`return ${rng.pick(['nil', this.num(1), 'false, "none"'])}`);
    }, [`${name}(${this.list()}, ${this.num(1)})`, `(${name}(${this.list()}, 3))`]);
  }

  varargFunction() {
    const { rng } = this, id = ++this.counter, name = 'all' + id, total = 'total' + id;
    this.helper(name, ['...'], { vararg: true }, () => {
      this.line(`local args${id}, ${total} = { ... }, 0`);
      this.declare('num', { name: total, fixed: true });
      this.line(`for i = 1, select("#", ...) do ${total} = ${total} + (args${id}[i] or ${this.num(0)}) end`);
      if (rng.chance(0.5)) this.statement();
      this.line(`return ${rng.pick([`${total}, ...`, `(select(2, ${total}, ...))`, `${total}, (...)`, `select("#", ${total}, ...)`])}`);
    }, [`${name}()`, `(${name}(${this.num(1)}, nil, ${this.num(1)}))`, `${name}(nil, ${this.num(1)})`]);
  }

  /** A coroutine that gives and takes a value in every round. */
  coroutine() {
    const { rng } = this, f = this.functions[this.functions.length - 1];
    if (f.pure) return this.assign();
    const id = ++this.counter, name = 'co' + id, value = 'x' + id, rounds = rng.range(1, 3), { loops } = this;
    f.hasEffect = true;
    this.loops = 0;
    this.line(`local ${name} = coroutine.wrap(function(${value})`);
    this.functions.push({ name, returns: 1, vararg: false, pure: false });
    this.inner(() => {
      this.declare('num', { name: value });
      this.line(`for i = 1, ${rounds} do`);
      this.inner(() => {
        this.line(rng.pick([`${value} = ${value} + coroutine.yield(${value} * i)`, `${value} = coroutine.yield(${value}, i)`, `local got = coroutine.yield(${value} + i) if got > 2 then ${value} = got end`]));
        if (rng.chance(0.3)) this.assign();
      }, { loop: true });
      this.line('end');
      this.line(`return "end", ${value}`);
    });
    this.functions.pop();
    this.loops = loops;
    this.line('end)');
    for (let i = 0; i <= rounds; i++) this.line(`print(${name}(${i + 1}))`);
    return undefined;
  }

  /** A class the way scripts write one: a constructor, methods that hand back self, methods that call each other. */
  classStatement() {
    const { rng } = this, f = this.functions[this.functions.length - 1];
    if (f.pure) return this.assign();
    const id = ++this.counter, name = 'Class' + id, object = 'object' + id;
    f.hasEffect = true;
    const method = (head, params, body) => {
      const { loops } = this;
      this.loops = 0;
      this.line(`function ${name}${head}(${params.join(', ')})`);
      this.functions.push({ name, returns: 1, vararg: false, pure: false });
      this.inner(() => { params.forEach(p => this.declare('num', { name: p })); body(); });
      this.functions.pop();
      this.loops = loops;
      this.line('end');
    };
    this.line(`local ${name} = { made = 0 }`);
    this.line(`${name}.__index = ${name}`);
    method('.new', ['size' + id], () => {
      this.line(`local self = setmetatable({ items = {}, size = size${id} }, ${name})`);
      this.line(`${name}.made = ${name}.made + 1`);
      if (rng.chance(0.4)) this.line(`if size${id} > ${this.num(0)} then self.isLarge = true end`);
      this.line('return self');
    });
    method(':push', ['v' + id], () => {
      if (rng.chance(0.5)) this.line(`if ${rng.pick(['self.isLarge', 'not self.isLarge', `v${id} == ${this.num(0)}`])} then return self end`);
      this.line(rng.pick([`self.items[#self.items + 1] = v${id}`, `table.insert(self.items, v${id})`, `self.items[#self.items + 1], self.last = v${id}, self.last or v${id}`]));
      if (rng.chance(0.3)) this.statement();
      this.line('return self');
    });
    method(':total', [], () => {
      const total = 'total' + id;
      this.line(`local ${total} = self.size`);
      this.line(`for _, item in ipairs(self.items) do ${total} = ${total} + item${rng.chance(0.3) ? ` if ${total} > 50 then break end` : ''} end`);
      this.line(`return ${total}, #self.items, self.isLarge`);
    });
    this.line(`local ${object} = ${name}.new(${this.num(1)})`);
    this.line(rng.pick([`print(${object}:push(${this.num(1)}):push(${this.num(1)}):total())`, `for i = 1, 3 do ${object}:push(i * 2) end`, `${object}:push(1) ${object}.size = 5`]));
    this.line(`print(${name}.made, (${object}:total()), ${object}.last)`);
    return undefined;
  }

  /** The statement prints or changes something: false in functions without effects, which get an assignment instead. */
  acts() {
    const f = this.functions[this.functions.length - 1];
    if (f.pure) this.assign();
    else f.hasEffect = true;
    return !f.pure;
  }

  /** A class that inherits from another one, with operators. */
  heirStatement() {
    if (!this.acts()) return;
    const { rng } = this, id = ++this.counter, base = 'Base' + id, heir = 'Heir' + id, [a, b] = [this.num(1), this.num(1)];
    this.line(`local ${base} = { kind = "base" }`);
    this.line(`${base}.__index = ${base}`);
    this.line(`function ${base}:describe(prefix) return (prefix or "is ") .. self.kind .. " " .. tostring(self.n) end`);
    this.line(`function ${base}:grow(by) self.n = self.n + (by or 1) if self.n > ${this.num(0)} then return self, true end return self end`);
    this.line(`local ${heir} = setmetatable({ kind = ${this.str(0)} }, ${base})`);
    this.line(`${heir}.__index = ${heir}`);
    this.line(`${heir}.${rng.pick(['__add = function(x, y) return x.n + (type(y) == "table" and y.n or y) end', '__call = function(self, k, ...) return k, select("#", ...), self.n end', '__eq = function(x, y) return x.n == y.n end', '__lt = function(x, y) return x.n < y.n end'])}`);
    if (rng.chance(0.5)) this.line(`function ${heir}:describe(...) return "heir " .. ${base}.describe(self, ...) end`);
    this.line(`local x${id}, y${id} = setmetatable({ n = ${a} }, ${heir}), setmetatable({ n = ${b} }, ${heir})`);
    this.line(`print(x${id}:describe(), y${id}:grow(${this.num(0)}):describe("now "), (select(2, y${id}:grow())))`);
    this.line(`print(pcall(function() return ${rng.pick([`x${id} + y${id}`, `x${id} + 1`])} end) and x${id} == y${id}, rawequal(x${id}, y${id}))`);
    this.line(`if getmetatable(x${id}).__call then print(x${id}(${this.num(1)}, nil, nil)) end`);
    this.line(`if getmetatable(x${id}).__lt then print(x${id} < y${id}, x${id} >= y${id}) end`);
  }

  /** Results and arguments that are handed on: all of them, the first one, some in the middle of a list. */
  passedOn() {
    if (!this.acts()) return;
    const { rng } = this, id = ++this.counter, [many, all] = ['many' + id, 'pass' + id];
    this.line(`local function ${many}(n) if n <= 0 then return end return n, ${rng.pick([`${many}(n - 1)`, `(${many}(n - 1))`, 'n * 2'])} end`);
    this.line(`local function ${all}(...) ${rng.pick(['return ...', 'local a, b = ... return b, a, ...', 'return select("#", ...), ..., "last"', 'return (...), select(2, 0, ...)', 'local t = { n = select("#", ...), ... } return t.n, t[1], t[t.n]', 'if ... then return "some", ... end return "none"'])} end`);
    const n = () => rng.range(0, 3);
    this.line(`print(${all}(${many}(${n()})))`);
    this.line(`print(${all}(${many}(${n()}), ${many}(${n()})), ${all}((${many}(2))))`);
    this.line(`print(#{ ${many}(${rng.range(1, 3)}), ${many}(3) }, #{ ${many}(3), (${many}(2)) }, (${all}(${many}(1))))`);
    this.line(`local p${id}, q${id}, r${id} = ${all}(${this.num(0)}, ${many}(${n()}))`);
    this.line(`print(p${id}, q${id}, r${id})`);
  }

  /** Errors that are tables, are raised again, or come out of assert. */
  errorStatement() {
    if (!this.acts()) return;
    const { rng } = this, id = ++this.counter, ok = 'ok' + id, e = 'e' + id;
    this.line(`local ${ok}, ${e} = pcall(function(a)`);
    this.line(`  ${rng.pick([`if a > ${this.num(0)} then error({ code = a }) end`, `assert(a ${rng.pick(['>', '<', '=='])} ${this.num(0)}, { code = -a })`, 'local inner, why = pcall(error, { code = a }) if not inner then error(why) end', 'error({ code = select("#", a, nil) }, 0)'])}`);
    this.line(`  return { code = "fine" }`);
    this.line(`end, ${this.num(1)})`);
    this.line(`print(${ok}, type(${e}) == "table" and ${e}.code)`);
  }

  /** Variables of a loop that functions keep, also when the loop changes them or leaves early. */
  capturedByLoop() {
    if (!this.acts()) return;
    const { rng } = this, id = ++this.counter, kept = 'kept' + id, n = rng.range(1, 4);
    this.line(`local ${kept}, at${id} = {}, 0`);
    const add = v => `${kept}[#${kept} + 1] = function(by) ${v} = ${v} + (by or 0) return ${v} end`;
    if (rng.chance(0.4)) {
      this.line(`repeat at${id} = at${id} + 1 local x = at${id} * 2 ${add('x')} until x >= ${n * 2}`);
    } else if (rng.chance(0.5)) {
      this.line(`while at${id} < ${n} do at${id} = at${id} + 1 local x = at${id} if x == ${rng.range(1, 4)} then ${add('x')} break end ${add('x')} x = x * 10 end`);
    } else {
      this.line(`for i = ${n}, 1, -1 do ${rng.chance(0.5) ? 'i = i * 2 ' : ''}${add('i')} if i == ${rng.range(1, 6)} then break end end`);
    }
    this.line(`for i, f in ipairs(${kept}) do print(i, f(${this.num(0)}), f()) end`);
    this.line(`print(#${kept}, at${id})`);
  }

  /** Lists as scripts use them: sorted, searched from the end, emptied, joined. */
  listWork() {
    const { rng } = this, id = ++this.counter, name = 'work' + id, items = Array.from({ length: rng.pick([3, 5, 60]) }, (_, i) => (i * 7) % 11);
    this.line(`local ${name} = { ${items.join(', ')} }`);
    this.line(rng.pick([
      `table.sort(${name}, function(a, b) return a > b end)`, `for i = #${name}, 1, -1 do if ${name}[i] % 2 == 0 then table.remove(${name}, i) end end`,
      `while #${name} > 2 do ${name}[#${name}] = nil end`, `local sum${id} = 0 for _, v in ipairs(${name}) do if v > 5 then break end sum${id} = sum${id} + v end ${name}[1] = sum${id}`,
      `for i = 1, #${name} do for j = i + 1, #${name} do if ${name}[i] > ${name}[j] then ${name}[i], ${name}[j] = ${name}[j], ${name}[i] end end end`,
      `${name} = { ${name}[1], { ${name}[2], deep = { ${name}[3], x = ${this.num(1)} } } } ${name} = { ${name}[1], ${name}[2][1], ${name}[2].deep.x, ${name}[2].deep[1] }`,
    ]));
    const v = this.declare('str', { name: 'joined' + id });
    this.line(`local ${v.name} = table.concat(${name}, ",")`);
  }

  /** Texts with bytes that need an escape, numbers that need all their digits. */
  literalStatement() {
    const { rng } = this, id = ++this.counter;
    if (rng.chance(0.5)) {
      const v = this.declare('str', { name: 'bytes' + id });
      this.line(`local ${v.name} = ${rng.pick(['"\\0\\1\\255"', '"tab\\tquote\\"back\\\\slash"', '"\\27[0m\\r\\n"', "'it\\'s'", '"caf\\195\\169 \\226\\130\\172"', '"\\0070"', '"]]--[["'])}`);
      return;
    }
    const v = this.declare('num', { name: 'large' + id });
    this.line(`local ${v.name} = ${rng.pick(['0.1', '1e15', '123456789012', '0xFF', '2 ^ 31', '4294967296', '1 / 3', '1e-3', '65535.5', '16777217', '-2147483648'])}`);
  }

  /** Functions that share the variables of the one that made them, over more than one level. */
  closureFamily() {
    const { rng } = this, f = this.functions[this.functions.length - 1];
    if (f.pure) return this.assign();
    const id = ++this.counter, [make, n, step, add, change] = ['make', 'n', 'step', 'add', 'change'].map(x => x + id);
    f.hasEffect = true;
    this.line(`local function ${make}(${n})`);
    this.line(`  local ${step} = ${this.num(0)}`);
    if (rng.chance(0.5)) this.line(`  if ${n} > 5 then ${step} = ${n} end`);
    this.line(`  local function ${add}() ${n} = ${n} + ${step} return ${n} end`);
    this.line(`  local function ${change}(by)`);
    this.line(`    ${step} = by or ${step}`);
    this.line(`    return function(${rng.chance(0.5) ? n : 'other'}) ${rng.pick([`${n} = ${n} - ${step} return ${n}, ${step}`, `by = (by or 1) + 1 return by, ${step}, ${add}()`, `return ${n}, ${add}() + ${add}()`])} end`);
    this.line('  end');
    this.line(`  return ${add}, ${change}`);
    this.line('end');
    this.line(`local ${add}, ${change} = ${make}(${this.num(1)})`);
    this.line(`print(${add}(), ${add}())`);
    this.line(`local again${id} = ${change}(${rng.pick(['2', 'nil', this.num(0)])})`);
    this.line(`print(again${id}(1))`);
    this.line(`print(again${id}(2))`);
    this.line(`print(${add}())`);
    return undefined;
  }

  globalStatement() {
    const { rng } = this, f = this.functions[this.functions.length - 1];
    if (f.pure) return this.assign();
    const id = ++this.counter, name = 'shared' + id;
    f.hasEffect = true;
    this.line(rng.pick([`${name} = ${name} or ${this.num(1)}`, `${name} = ${this.num(1)}`, `if not ${name} then ${name} = ${this.num(1)} end`]));
    this.line(`function change${id}(by) ${name} = ${name} + by if ${name} > ${this.num(0)} then return ${name} end return by, ${name} end`);
    this.line(`print(change${id}(${this.num(1)}))`);
    this.line(`print(${name}, ${rng.pick([`missing${id}`, `missing${id} == nil`, `missing${id} or "none"`])})`);
    return undefined;
  }

  textStatement() {
    const { rng } = this, id = ++this.counter, s = this.str(1), n = this.num(0), v = this.declare('str', { name: 'text' + id });
    this.line(rng.pick([
      `local ${v.name} = (${s}):gsub("%w", function(c) if c == "a" then return "<" .. c .. ">" end end)`,
      `local ${v.name} = string.format("%d:%s:%05.1f", ${rng.range(0, 99)}, ${s}, ${n})`,
      `local ${v.name} = "" for part in (${s} .. ",b,c"):gmatch("[^,]+") do ${v.name} = part .. ${v.name} end`,
      `local ${v.name} = table.concat({ ${s}, ${rng.range(1, 9)}, "z" }, "-")`,
      `local ${v.name} = ((${s}):gsub("(%w)(%w)", "%2%1"))`,
      `local ${v.name} = ({ a = "first", ["b c"] = ${s} })["b c"]`,
    ]));
  }

  /** Assignments to several places at once: everything on the right and every key is evaluated before the first of them happens. */
  placesStatement() {
    const { rng } = this, id = ++this.counter, t = 't' + id, values = [this.num(1), this.num(1), this.num(1)], at = this.declare('num', { name: 'at' + id });
    this.line(`local ${t}, ${at.name} = { ${values.join(', ')} }, 1`);
    this.line(rng.pick([
      `${at.name}, ${t}[${at.name}] = ${at.name} + 1, ${this.num(1)}`, `${t}[${at.name}], ${t}[${at.name} + 1] = ${t}[${at.name} + 1], ${t}[${at.name}]`,
      `${t}[1], ${t}[2], ${t}[3] = ${t}[3], ${t}[1], ${t}[2]`, `${t}.deep = { ${t}[1], { ${t}[2] } } ${t}.deep[2][1], ${at.name} = ${at.name}, ${t}.deep[2][1]`,
      `${t}[${at.name}], ${at.name} = ${at.name} + 5, #${t}`,
    ]));
    if (rng.chance(0.4)) this.line(`${t}.deep = ${t}.deep or { 0, { ${at.name} } }`);
    const f = this.functions[this.functions.length - 1];
    if (!f.pure) {
      f.hasEffect = true;
      this.line(`print(${t}[1], ${t}[2], ${t}[3], ${at.name}, ${t}.deep and ${t}.deep[2][1])`);
    }
  }

  /** `and` and `or` with values that are false or nil themselves, infinities and other numbers that are easily mistaken. */
  falseStatement() {
    const { rng } = this, id = ++this.counter, c = this.bool(1), d = this.bool(1), n = this.num(1), m = this.find('maybe'), v = this.declare('bool', { name: 'is' + id });
    const x = m ? m.name : `(${c} and ${n} or nil)`;
    this.line(`local ${v.name} = ${rng.pick([
      `${c} and false or ${d}`, `${c} and nil or ${d}`, `not not ${x}`, `(${c} and nil) == nil`, `(${x} or false) == false`, `(${c}) == (${d})`, `(${c} and ${x}) ~= false`,
      `${n} / 0 == 1 / 0`, `0 / 0 ~= 0 / 0`, `-1 / 0 < ${n}`, `1 / -(${n} * 0) < 0`, `${n} == ${n} + 0.5`, `${n} ~= nil and ${d}`,
    ])}`);
  }

  doBlock() {
    this.line('do');
    this.inner(() => this.body(3));
    this.line('end');
  }

  defineFunction() {
    const { rng } = this, params = rng.range(0, 3), returns = rng.range(0, 3), vararg = rng.chance(0.2), wantsPure = rng.chance(0.4);
    const isRecursive = rng.chance(0.15) && params > 0, name = rng.pick(NAMES) + ++this.counter;
    const f = { name, params, returns, vararg, pure: wantsPure || isRecursive, hasEffect: false };
    const names = Array.from({ length: params }, () => rng.pick(NAMES) + ++this.counter);
    const head = `(${names.concat(vararg ? ['...'] : []).join(', ')})`;
    this.line(rng.chance(0.7) || isRecursive ? `local function ${name}${head}` : `local ${name} = function${head}`);
    const loops = this.loops;
    this.loops = 0;
    this.functions.push(f);
    this.inner(() => {
      for (const n of names) this.declare('num', { name: n });
      if (isRecursive) {
        this.line(`if ${names[0]} <= 0 or ${names[0]} > 9 then`);
        this.inner(() => this.line(this.returnStatement()));
        this.line('end');
        if (returns) this.line(`local r${++this.counter} = ${name}(${[`${names[0]} - 1`, ...names.slice(1)].join(', ')})`);
        if (returns) this.declare('num', { name: `r${this.counter}` });
      }
      for (let i = rng.range(1, 4); i > 0; i--) this.statement();
      if (returns || rng.chance(0.3)) this.line(this.returnStatement());
    });
    this.functions.pop();
    this.loops = loops;
    this.line('end');
    this.declare('fun', { name, params, returns, vararg, pure: !f.hasEffect, fixed: true });
  }

  defineObject() {
    const { rng } = this, name = 'obj' + ++this.counter;
    if (rng.chance(0.5)) {
      this.line(`local ${name} = { n = ${this.num(1)}, label = ${this.str(0)} }`);
      this.line(`function ${name}:add(k) self.n = self.n + k return self end`);
    } else {
      this.line(`local ${name} = { n = ${this.num(1)}, add = function(self, k) if k > 3 then k = 3 end self.n = self.n + k return self end }`);
    }
    this.declare('obj', { name, fixed: true });
  }

  // closures that share or do not share the variables of an iteration
  closuresInLoop() {
    const { rng } = this, fs = 'fs' + ++this.counter, i = 'i' + ++this.counter, v = 'v' + ++this.counter;
    this.line(`local ${fs} = {}`);
    this.line(`for ${i} = 1, ${rng.range(1, 4)} do`);
    this.functions[this.functions.length - 1].hasEffect = true;
    this.functions[this.functions.length - 1].pure = false;
    this.inner(() => {
      this.declare('num', { name: i, fixed: true });
      this.line(`local ${v} = ${this.num(2)}`);
      this.declare('num', { name: v });
      this.functions.push({ name: 'closure', returns: 1, vararg: false, pure: false });
      const loops = this.loops;
      this.loops = 0;
      this.line(`${fs}[#${fs} + 1] = function(q)`);
      this.inner(() => {
        this.declare('num', { name: 'q' });
        if (rng.chance(0.7)) this.line(`${v} = ${v} + q`);
        if (rng.chance(0.4)) this.statement();
        this.line(`return ${rng.pick([v, `${v} * ${i}`, i])}`);
      });
      this.line('end');
      this.functions.pop();
      this.loops = loops;
      if (rng.chance(0.4)) this.line(`${fs}[#${fs} + 1] = function() ${v} = ${v} * 2 return ${v} end`);
      if (rng.chance(0.4)) this.statement();
      if (rng.chance(0.2)) this.leaveLoop();
    }, { loop: true });
    this.line('end');
    this.line(`for _, g in ipairs(${fs}) do print(g(1), g(2)) end`);
  }
  leaveLoop() { this.line(`if ${this.bool(1)} then break end`); }

  iterator() {
    const name = 'iter' + ++this.counter, k = 'k' + ++this.counter;
    this.line(`local function ${name}(limit)`);
    this.line('  local at = 0');
    this.line('  return function() at = at + 1 if at <= limit then return at, at * at end end');
    this.line('end');
    this.line(`for ${k}, sq in ${name}(${this.rng.range(0, 4)}) do`);
    this.inner(() => {
      this.declare('num', { name: k, fixed: true });
      this.declare('num', { name: 'sq', fixed: true });
      this.body(3);
    }, { loop: true });
    this.line('end');
  }

  protectedCall() {
    this.functions[this.functions.length - 1].hasEffect = true;
    const ok = 'ok' + ++this.counter, { rng } = this;
    if (rng.chance(0.6)) {
      // an error in the middle: everything in front of it has to happen, nothing behind it
      const bad = rng.pick(['none.x', 'none[1]', '1 + none', 'none()', '#none', 'none < 1', '-none', 'none.a.b', '"a" .. none', '{} + 1']);
      const v = 'x' + this.counter;
      this.line(`local ${ok} = pcall(function(none)`);
      this.functions.push({ name: 'protected', returns: 0, vararg: false, pure: false });
      const { loops } = this;
      this.loops = 0;
      this.inner(() => {
        this.statement();
        this.line(rng.pick([`local ${v} = ${bad}`, `if ${this.bool(1)} then local ${v} = ${bad} end`, `local ${v} = ${this.num(1)} + (${bad})`, `print(${this.num(1)}, ${bad})`]));
        this.statement();
        this.line('print("still here")');
      });
      this.loops = loops;
      this.functions.pop();
      this.line('end)');
      this.line(`print(${ok})`);
      return;
    }
    this.line(`local ${ok}, err = pcall(function(...) if ${this.bool(1)} then error("stop") end return ${this.functions[0] ? this.num(1).replace(/select\("#", \.\.\.\)/g, '2') : 1} end)`);
    this.line(`print(${ok}, ${ok} and err or "failed")`);
  }

  show() {
    const all = this.visible(v => ['num', 'str', 'bool'].includes(v.type)).slice(0, 12).map(v => v.name);
    if (all.length) this.line(`print(${all.join(', ')})`);
    for (const l of this.visible(v => v.type === 'list').slice(0, 4)) this.line(`print(#${l.name}, ${l.name}[1], ${l.name}[#${l.name}])`);
  }
}

/** @param {number} size about the number of lines */
function generate(seed, size = 40, options = {}) {
  return new Generator(seed, size, options).run();
}

module.exports = { generate };

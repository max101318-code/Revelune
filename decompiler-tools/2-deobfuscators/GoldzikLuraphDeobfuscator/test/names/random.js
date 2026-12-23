'use strict';
/*
 * Random Lua programs for the readability passes: they always end, print a lot, and are full of the shapes the passes look for
 * (variables declared far from their use or used for several values, nested and inverted conditions, "while true" loops,
 * temporaries, tables filled line by line, closures over variables that change).
 *
 *   randomProgram(seed, { size, luau, goto }) -> source text      luau: with continue, compound assignments and if expressions
 */

// mulberry32
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Program {
  constructor(seed, opt) {
    this.next = generator(seed * 7919 + 13);
    this.luau = opt.luau !== false;
    this.budget = opt.size || 40;
    this.count = 0;
    this.scopes = [[]]; // visible variables, { name, fn: depth of the function they belong to }
    this.depth = 0;
    this.loops = 0;
    this.goto = !!opt.goto;
    this.labels = []; // labels of this function that can be jumped to
    this.fn = 0;
    this.lines = [];
    this.indent = '';
  }

  int(n) { return Math.floor(this.next() * n); }
  chance(p) { return this.next() < p; }
  pick(list) { return list[this.int(list.length)]; }

  line(s) { this.lines.push(this.indent + s); }
  inside(f) {
    this.scopes.push([]);
    this.indent += '  ';
    this.depth++;
    f();
    this.depth--;
    this.indent = this.indent.slice(2);
    this.scopes.pop();
  }

  declare(kind = 'any') {
    const name = 'v' + ++this.count;
    this.scopes[this.scopes.length - 1].push({ name, kind });
    return name;
  }
  visible(kind) {
    const all = this.scopes.flat();
    return kind ? all.filter(v => v.kind === kind) : all;
  }
  variable(kind) {
    const all = this.visible(kind);
    if (!all.length) return null;
    return (this.chance(0.6) ? all[all.length - 1 - this.int(Math.min(4, all.length))] : this.pick(all)).name;
  }

  // ---- expressions ----
  constant() {
    return this.pick(['nil', 'true', 'false', '0', '1', '2', '3', '7', '-1', '"a"', '"b"', '""', '10']);
  }
  atom() {
    const v = this.variable();
    if (v && this.chance(0.7)) return v;
    return this.constant();
  }
  value(d = 2) {
    if (d <= 0 || this.chance(0.25)) return this.atom();
    switch (this.int(13)) {
      case 0: return `${this.value(d - 1)} and ${this.value(d - 1)}`.replace(/^(.*)$/, '($1)');
      case 1: return `(${this.value(d - 1)} or ${this.value(d - 1)})`;
      case 2: return `not ${this.operand(d - 1)}`;
      case 3: return `(${this.value(d - 1)} ${this.pick(['==', '~='])} ${this.value(d - 1)})`;
      case 4: case 5: return `add(${this.value(d - 1)}, ${this.value(d - 1)})`;
      case 6: case 7: return `f(${this.value(d - 1)})`;
      case 8: return `less(${this.value(d - 1)}, ${this.value(d - 1)})`;
      case 9: { const t = this.variable('table'); return t ? `${t}.${this.pick(['a', 'b', 'c'])}` : this.atom(); }
      case 10: { const g = this.variable('function'); return g ? `${g}(${this.value(d - 1)})` : this.atom(); }
      case 11: return this.luau && this.chance(0.3) ? `(if ${this.value(d - 1)} then ${this.value(d - 1)} else ${this.value(d - 1)})` : this.atom();
      default: return this.number(d - 1);
    }
  }
  operand(d) {
    const v = this.value(d);
    return /^[\w.]+(\(.*\))?$/.test(v) ? v : `(${v})`;
  }
  number(d = 1) {
    const n = this.variable('number');
    if (d <= 0 || this.chance(0.4)) return n && this.chance(0.7) ? n : this.chance(0.05) ? 'nan' : String(this.int(6));
    return `(${this.number(d - 1)} ${this.pick(['+', '-', '*'])} ${this.number(d - 1)})`;
  }
  condition() {
    switch (this.int(8)) {
      case 0: return `not ${this.operand(1)}`;
      case 1: return `${this.number()} ${this.pick(['<', '<=', '>', '>=', '==', '~='])} ${this.number()}`;
      case 2: return `${this.operand(1)} and ${this.operand(1)}`;
      case 3: return `${this.operand(1)} or ${this.operand(1)}`;
      case 4: return `not (${this.operand(1)} ${this.pick(['and', 'or'])} ${this.operand(1)})`;
      case 5: return `f(${this.atom()})`;
    }
    return this.value(1);
  }

  // ---- statements ----
  block(n) { for (let i = 0; i < n && this.budget > 0; i++) if (this.statement()) return true; return false; }

  statement() {
    this.budget--;
    const kind = this.int(this.depth > 5 ? 12 : this.goto ? 38 : 35);
    switch (kind) {
      case 0: { const v = this.declare(); this.line(`local ${v}`); return; }
      case 1: case 2: { const e = this.value(); this.line(`local ${this.declare()} = ${e}`); return; }
      case 3: { const a = this.number(), v = this.declare('number'); this.line(`local ${v} = ${a}`); return; }
      case 4: case 5: case 6: { const v = this.variable('any'); if (v) this.line(`${v} = ${this.value()}`); return; }
      case 7: { const v = this.variable(); this.line(`p(${this.value()}, ${v || 0})`); return; }
      case 8: { const v = this.variable('any'); if (v) this.line(`${v} = ${v} ${this.pick(['and', 'or'])} ${this.operand(1)}`); return; }
      case 9: { const v = this.variable('number'); if (v) this.line(this.luau && this.chance(0.5) ? `${v} += ${this.number()}` : `${v} = ${v} + ${this.number()}`); return; }
      case 10: { const a = this.variable('any'), b = this.variable('any'); if (a && b && a !== b) this.line(`${a}, ${b} = ${this.chance(0.5) ? `${b}, ${a}` : `${this.value(1)}, ${this.value(1)}`}`); return; }
      case 11: return this.leave();
      case 12: case 13: case 14: case 15: this.ifStatement(); return;
      case 16: this.endless(); return;
      case 17: this.numeric(); return;
      case 18: this.generic(); return;
      case 19: this.repeatLoop(); return;
      case 20: this.line('do'); this.inside(() => this.block(1 + this.int(4))); this.line('end'); return;
      case 21: this.functionStatement(); return;
      case 22: this.table(); return;
      case 23: this.temporaries(); return;
      case 24: this.swap(); return;
      case 25: this.method(); return;
      case 26: case 27: this.registers(); return;
      case 28: this.closures(); return;
      case 29: this.several(); return;
      case 30: this.guarded(); return;
      case 31: this.counter(); return;
      case 32: this.text(); return;
      case 33: this.bump(); return;
      case 34: this.line(`if not (${this.number()} ${this.pick(['<', '<=', '>', '>='])} ${this.pick(['nan', this.number()])}) then p("no") else p("yes") end`); return;
      case 35: case 36: this.escape(); return;
      case 37: this.backwards(); return;
    }
  }

  // return, break, continue; true when nothing may follow
  leave() {
    if (this.depth < 2) return false;
    const k = this.int(4);
    if (this.loops && k === 0) { this.line('break'); return true; }
    if (this.loops && k === 1 && this.luau) { this.line('continue'); return true; }
    if (this.labels.length && this.chance(0.7)) { this.line('goto ' + this.pick(this.labels)); return true; }
    if (this.fn && k === 2) { this.line(this.chance(0.3) ? 'return' : `return ${this.value()}`); return true; }
    return false;
  }

  ifStatement() {
    this.line(`if ${this.condition()} then`);
    this.inside(() => this.block(this.int(4)));
    while (this.chance(0.2)) {
      this.line(`elseif ${this.condition()} then`);
      this.inside(() => this.block(1 + this.int(3)));
    }
    if (this.chance(0.45)) {
      this.line('else');
      this.inside(() => this.block(this.int(4)));
    }
    this.line('end');
  }

  loop(f) {
    const label = this.goto && this.chance(0.5) ? 'c' + ++this.count : null;
    if (label) this.labels.push(label);
    this.loops++;
    this.inside(() => {
      f();
      if (!label) return;
      this.labels.pop();
      if (/^\s*(return|break|goto)/.test(this.lines[this.lines.length - 1])) { // must be the last statement of a block
        const s = this.lines.pop();
        this.lines.push(s.replace(/\S.*/, 'do $& end'));
      }
      this.line(`::${label}::`);
    });
    this.loops--;
  }
  // every loop gets its own counter, so it ends whatever the body does
  endless() {
    const n = 'n' + ++this.count;
    this.line(`local ${n} = 0`);
    const early = this.chance(0.5), open = this.chance(0.3);
    this.line(open ? `while ${this.condition()} do` : 'while true do');
    this.loop(() => {
      if (early) this.line(this.chance(0.5) ? `if ${n} >= ${1 + this.int(4)} then break end` : `if not (${n} < ${1 + this.int(4)}) then p("out") break end`);
      this.line(`${n} = ${n} + 1`);
      if (!early) this.line(`if ${n} > 5 then break end`);
      const left = this.block(1 + this.int(4));
      if (!left && this.chance(0.4)) this.line(this.chance(0.5) ? `if ${this.condition()} then break end` : `if ${this.condition()} then p(${this.atom()}) break end`);
    });
    this.line('end');
    if (this.chance(0.3)) this.line(`p(${n})`);
  }
  numeric() {
    const a = this.int(3), b = this.int(5), range = this.chance(0.8) ? `${a}, ${b}` : `${b}, ${a}, -1`;
    if (this.chance(0.35)) { // written as a while loop
      const i = this.declare('counter');
      this.line(`local ${i} = ${a}`);
      this.line(`while ${i} <= ${b} do`);
      const was = this.loops;
      this.loops = 0; // no break / continue: the counter has to move on
      this.inside(() => {
        if (this.chance(0.1)) this.line(`if ${this.condition()} then ${i} = ${i} + 1 end`);
        if (!this.block(1 + this.int(3))) this.line(`${i} = ${i} + 1`);
      });
      this.loops = was;
      this.line('end');
      return;
    }
    const at = this.lines.length;
    this.line('');
    this.loop(() => {
      const i = this.declare('number');
      this.lines[at] = this.indent.slice(2) + `for ${i} = ${range} do`;
      this.block(1 + this.int(4));
    });
    this.line('end');
  }
  generic() {
    const list = this.pick(['{ 1, 2, 3 }', '{ "x", "y" }', '{ f(1), f(2) }']), at = this.lines.length;
    this.line('');
    this.loop(() => {
      const i = this.declare('number'), v = this.declare();
      this.lines[at] = this.indent.slice(2) + `for ${i}, ${v} in ipairs(${list}) do`;
      this.block(1 + this.int(4));
    });
    this.line('end');
  }
  repeatLoop() {
    const n = 'n' + ++this.count;
    this.line(`local ${n} = 0`);
    this.line('repeat');
    this.loops++;
    this.scopes.push([]);
    this.indent += '  ';
    this.depth++;
    this.line(`${n} = ${n} + 1`);
    this.line(`if ${n} > 4 then break end`);
    const from = this.lines.length;
    const left = this.block(1 + this.int(4));
    // Luau refuses a condition that uses a local which a "continue" may have skipped
    const jumps = this.lines.slice(from).some(l => /\bcontinue\b/.test(l));
    if (jumps || left) this.scopes[this.scopes.length - 1] = [];
    const c = this.condition();
    this.depth--;
    this.indent = this.indent.slice(2);
    this.scopes.pop();
    this.loops--;
    this.line(`until ${c}`);
  }

  functionStatement() {
    const recursive = this.chance(0.2), way = this.int(3);
    const name = this.declare('function');
    const outer = this.loops, labels = this.labels;
    this.loops = 0;
    this.labels = [];
    this.fn++;
    const at = this.lines.length;
    this.line('');
    this.inside(() => {
      const a = this.declare(), b = this.declare();
      const head = `(${a}, ${b})`;
      this.lines[at] = this.indent.slice(2) + (way === 0 ? `local function ${name}${head}` : way === 1 ? `local ${name} ${name} = function${head}` : `local ${name} ${name} = nil ${name} = function${head}`);
      this.line(`calls = calls + 1 if calls > 60 then return ${a} end`);
      const left = this.block(1 + this.int(6));
      if (!left && this.chance(0.7)) this.line(`return ${recursive ? `${name}(${this.atom()})` : this.value()}`);
    });
    this.fn--;
    this.loops = outer;
    this.labels = labels;
    this.line('end');
    if (this.chance(0.6)) this.line(`p(${name}(${this.value(1)}, ${this.value(1)}))`);
  }

  table() {
    const t = this.declare('table');
    this.line(`local ${t} = {}`);
    for (const k of ['a', 'b', 'c']) if (this.chance(0.7)) this.line(`${t}.${k} = ${this.value(1)}`);
    if (this.chance(0.4)) { this.line(`${t}[1] = ${this.value(1)}`); this.line(`${t}[2] = ${this.value(1)}`); }
    if (this.chance(0.5)) this.line(`p(${t}.a, ${t}.b, ${t}.c, ${t}[1], ${t}[2])`);
  }
  // values computed one by one, as in register code
  temporaries() {
    const a = 't' + ++this.count, b = 't' + ++this.count;
    this.line(`local ${a} = ${this.value(1)}`);
    this.line(`local ${b} = ${this.value(1)}`);
    switch (this.int(4)) {
      case 0: this.line(`p(${a}, ${b})`); return;
      case 1: this.line(`p(${b}, ${a})`); return;
      case 2: this.line(`if ${a} then p(${b}) end`); return;
      default: this.line(`if ${a} and ${b} then p(1) else p(2) end`);
    }
  }
  swap() {
    const a = this.variable('any'), b = this.variable('any');
    if (!a || !b || a === b) return;
    const t = 't' + ++this.count;
    this.line(`local ${t} = ${a}`);
    this.line(`${a} = ${b}`);
    this.line(`${b} = ${t}`);
    this.line(`p(${a}, ${b})`);
  }
  // A few variables declared together and used for one value after another, as a register machine does it.
  registers() {
    const r = Array.from({ length: 2 + this.int(3) }, () => 'r' + ++this.count);
    const any = () => this.pick(r);
    const read = () => (this.chance(0.7) ? any() : this.atom());
    this.line(`local ${r.join(', ')}`);
    const steps = depth => {
      for (let n = 2 + this.int(5); n > 0; n--) {
        switch (this.int(depth > 2 ? 7 : 12)) {
          case 0: case 1: this.line(`${any()} = f(${read()})`); break;
          case 2: this.line(`${any()} = ${read()}`); break;
          case 3: this.line(`${any()} = add(${read()}, ${read()})`); break;
          case 4: this.line(`p(${read()}, ${read()})`); break;
          case 5: this.line(`${any()} = ${read()} ${this.pick(['==', '~=', 'and', 'or'])} ${read()}`); break;
          case 6: this.line(`${r[0]}, ${r[1]} = ${read()}, f(${read()})`); break;
          case 7: case 8: case 9:
            this.line(`if ${this.chance(0.3) ? 'not ' : ''}${read()} then`);
            this.inside(() => steps(depth + 1));
            if (this.chance(0.5)) {
              this.line('else');
              this.inside(() => steps(depth + 1));
            }
            this.line('end');
            break;
          case 10: {
            const n1 = 'n' + ++this.count;
            this.line(`for ${n1} = 1, ${1 + this.int(3)} do`);
            this.loop(() => steps(depth + 1));
            this.line('end');
            break;
          }
          default: {
            const g = 'g' + ++this.count;
            this.line(`local ${g} = function(x) ${this.chance(0.5) ? `${any()} = x ` : ''}return ${any()} end`);
            this.line(`p(${g}(${read()}))`);
          }
        }
      }
    };
    steps(0);
    this.line(`p(${r.join(', ')})`);
  }

  // goto out of nested loops
  escape() {
    const done = 'done' + ++this.count;
    this.line('do');
    this.inside(() => {
      this.labels.push(done);
      this.numeric();
      if (this.chance(0.5)) this.line(`if ${this.condition()} then goto ${done} end`);
      this.line('do');
      this.inside(() => this.block(2));
      this.line('end');
      this.labels.pop();
      this.line(`p("${done}")`);
      this.line(`::${done}::`);
    });
    this.line('end');
  }
  backwards() {
    const n = 'n' + ++this.count, top = 'top' + this.count;
    this.line(`local ${n} = 0`);
    this.line(`::${top}::`);
    this.line(`${n} = ${n} + 1`);
    this.line('do');
    this.inside(() => this.block(2));
    this.line('end');
    this.line(`if ${n} < 3 then goto ${top} end`);
  }

  // functions made in a loop, called after it: every round has its own variables
  closures() {
    const list = 'l' + ++this.count, i = 'i' + ++this.count, x = 'x' + ++this.count;
    const outer = this.chance(0.4);
    this.line(`local ${list} = {}`);
    if (outer) this.line(`local ${x}`);
    this.line(`for ${i} = 1, 3 do`);
    this.loop(() => {
      this.line(`${outer ? '' : 'local '}${x} = ${this.chance(0.5) ? i : `add(${i}, ${this.atom()})`}`);
      if (this.chance(0.3)) {
        this.line('do');
        this.inside(() => this.block(1));
        this.line('end');
      }
      this.line(`${list}[${i}] = function(y) ${this.chance(0.5) ? `${x} = add(${x}, y) ` : ''}return ${x}, ${i} end`);
      if (this.chance(0.4)) this.line(`${x} = ${this.atom()}`);
    });
    this.line('end');
    this.line(`for ${i} = 1, 3 do if ${list}[${i}] then p(${list}[${i}](1)) p(${list}[${i}](2)) end end`);
  }

  // calls and "..." in places where all their values count, and in places where only one does
  several() {
    const g = 'm' + ++this.count, a = this.declare(), b = this.declare();
    this.line(`local function ${g}(...) return ${this.pick(['...', '1, ...', '(...)', 'f(1), 2', ''])} end`);
    this.line(`local ${a}, ${b} = ${this.pick([`${g}(${this.atom()}, ${this.atom()})`, `${g}(1), ${this.atom()}`, `(${g}(1, 2))`, `${this.atom()}, ${g}(3)`])}`);
    const t = 't' + ++this.count;
    const call = `${g}(${this.atom()}, ${this.atom()})`;
    switch (this.int(5)) {
      case 0: this.line(`p(${call})`); return;
      case 1: this.line(`local ${t} = ${call}`); this.line(`p(${t})`); return;
      case 2: this.line(`local ${t} = { ${this.atom()}, ${call} }`); this.line(`p(#${t}, ${t}[1], ${t}[2], ${t}[3])`); return;
      case 3: this.line(`p(${this.atom()} and ${call})`); return;
      default: this.line(`local ${t} = ${call}`); this.line(`p(1, ${t}, ${g}(${t}))`);
    }
  }

  // errors in the middle of things: what ran before them must not change
  guarded() {
    const ok = 'ok' + ++this.count, x = this.declare();
    this.line(`local ${x}`);
    this.line(`local ${ok} = pcall(function()`);
    const was = this.loops, labels = this.labels;
    this.loops = 0;
    this.labels = [];
    this.inside(() => {
      const t = 'e' + ++this.count;
      this.line(`${x} = ${this.value(1)}`);
      this.line(`local ${t} = ${this.pick([this.atom() + '.a', this.atom() + ' + 1', '#' + this.atom(), 'f(1)'].map(e => e.replace(/^(nil|true|false|-?\d+|"\w*")\./, '($1).')))}`);
      if (this.chance(0.5)) this.line(`p(${this.atom()})`);
      if (this.chance(0.5)) this.line(`${x} = f(${this.atom()})`);
      this.line(this.chance(0.5) ? `p(${t})` : `if ${t} then p(${x}, ${t}) end`);
      this.line(`${x} = ${this.atom()}`);
      if (this.chance(0.3)) this.line('error("stop")');
    });
    this.loops = was;
    this.labels = labels;
    this.line('end)');
    this.line(`p(${ok}, ${x})`);
  }

  // a function that changes a variable between two reads of it
  bump() {
    const x = 'x' + ++this.count, g = 'b' + this.count, t = 't' + this.count;
    this.line(`local ${x} = ${this.atom()}`);
    if (this.chance(0.4)) this.line(`${x} = ${this.value(1)}`);
    this.line(`local function ${g}(v) ${x} = add(${x}, 1) return v end`);
    if (this.chance(0.5)) this.line(`${x} = ${this.atom()}`);
    if (this.chance(0.3)) this.line(`${x} = ${g}(${this.pick([x, "2"])})`);
    const read = this.pick([x, `${x} == ${this.atom()}`, `add(${x}, 0)`, `${g}(${this.atom()})`, `(${x} and ${this.atom()})`]);
    this.line(`local ${t} = ${read}`);
    switch (this.int(6)) {
      case 0: this.line(`p(${g}(2), ${t})`); break;
      case 1: this.line(`p(${x}, ${t})`); break;
      case 2: this.line(`if ${g}(${this.atom()}) and ${t} then p(${x}) end`); break;
      case 3: this.line(`local u${t} = ${g}(1)`); this.line(`p(${t}, u${t}, ${x})`); break;
      case 4: this.line(`p({ ${g}(3), ${t} }, ${t} == ${x})`); break;
      default: this.line(`if ${t} == ${g}(1) then p(1) end`);
    }
    this.line(`p(${x})`);
  }

  counter() {
    const make = 'c' + ++this.count, n = 'n' + ++this.count;
    this.line(`local function ${make}(${n})`);
    this.line(`  local old = ${n}`);
    this.line(`  return function(by) ${n} = add(${n}, by) return ${n}, old end, function() old = ${n} return old end`);
    this.line('end');
    this.line(`local up${n}, get${n} = ${make}(${this.number()})`);
    this.line(`p(up${n}(1)) p(up${n}(${this.atom()})) p(get${n}()) p(up${n}(2))`);
  }

  text() {
    const s = 's' + ++this.count;
    this.line(`local ${s} = ${this.pick(['""', '"x"', 'tostring(' + this.number() + ')'])}`);
    this.line(`${s} = ${s} .. "-" .. tostring(${this.number()})`);
    if (this.chance(0.5)) this.line(`if ${this.condition()} then ${s} = ${s} .. "!" end`);
    if (this.chance(0.5)) this.line(`for i = 1, 3 do ${s} = ${s} .. i end`);
    this.line(`p(${s}, #${s})`);
  }

  method() {
    const t = 'o' + ++this.count;
    this.line(`local ${t} = { n = ${this.int(5)} }`);
    this.line(`${t}.get = function(self, x) p(self.n, x) return self.n end`);
    if (this.chance(0.5)) this.line(`p(${t}.get(${t}, ${this.value(1)}))`);
    else {
      this.line(`local m${this.count} = ${t}.get`);
      this.line(`local a${this.count} = ${this.value(1)}`);
      this.line(`p(m${this.count}(${t}, a${this.count}))`);
    }
  }
}

// What the programs call: p prints, f prints and gives its argument back, add and less accept any values.
const PRELUDE = `
local calls, lines, nan = 0, 0, 0/0
local function show(v) return type(v) == "table" and "table" or type(v) == "function" and "function" or v ~= v and "nan" or tostring(v) end
local function p(...)
  local s = ""
  for i = 1, select("#", ...) do s = s .. " " .. show((select(i, ...))) end
  print(s)
  lines = lines + 1
  if lines > 400 then error("enough") end
end
local function f(v) p("f", v) return v end
local function add(a, b) if type(a) ~= "number" then a = 1 end if type(b) ~= "number" then b = 2 end return (a + b) % 1000 end
local function less(a, b) return type(a) == "number" and type(b) == "number" and a < b end
`;

function randomProgram(seed, opt = {}) {
  const g = new Program(seed, opt);
  while (g.budget > 0) g.block(6);
  for (const v of g.scopes[0]) g.line(`p(${v.name})`);
  return PRELUDE + g.lines.join('\n') + '\n';
}

module.exports = { randomProgram, generator };

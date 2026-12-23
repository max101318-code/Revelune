'use strict';
/*
 * Random syntax trees of a dialect: every node, every operator, in places where parentheses and line breaks matter.
 *
 *   randomTree(seed, { dialect, size }) -> ast in the form of lang/parser.js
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

const BINARY = ['or', 'and', '<', '>', '<=', '>=', '~=', '==', '..', '+', '-', '*', '/', '%', '^'];
const BITS = ['|', '~', '&', '<<', '>>'];
const WORDS = ['alpha', 'Beta', 'x', 'text', 'Position', 'someLongerName', 'WaitForChild', 'end', 'goto', 'not an identifier', '1st'];
const TEXTS = ['', 'ok', 'a "quoted" word', "it's", 'line\nbreak', '\0\x01\xff', 'https://example.org/some/long/path/that/does/not/fit', '\ntext', '\tlocal x = 1\n\tif x then\n\t\ty()\n\tend\n'];

const FEATURES = {
  luau: { compound: true, continues: true, ifexp: true, interp: true, floorDiv: true },
  lua51: {},
  luajit: { jumps: true, int64: true },
  lua52: { jumps: true },
  lua53: { jumps: true, bits: true, floorDiv: true },
  lua54: { jumps: true, bits: true, floorDiv: true, attributes: true },
  cfx: { jumps: true, bits: true, floorDiv: true, attributes: true, compound: true, safe: true, hashes: true },
};

class Trees {
  constructor(seed, { dialect = 'luau', size = 5 } = {}) {
    this.next = generator(seed * 104729 + 7);
    this.can = FEATURES[dialect];
    this.size = size;
    this.left = size * 40; // nodes; what comes behind them are leaves
    this.bindings = 0;
    this.scope = [];
    this.loops = 0;
    this.varargs = true;
    this.operators = [...BINARY, ...(this.can.bits ? BITS : []), ...(this.can.floorDiv ? ['//'] : [])];
  }

  int(n) { return Math.floor(this.next() * n); }
  chance(p) { return this.next() < p; }
  pick(list) { return list[this.int(list.length)]; }
  many(n, make) { return Array.from({ length: n }, make); }

  binding() { return { name: `v${++this.bindings}`, id: this.bindings }; }

  // ---- expressions; depth: how much deeper the tree may get ----
  expr(depth = 4) {
    if (depth <= 0 || this.left-- <= 0 || this.chance(0.15)) return this.leaf();
    const kinds = ['bin', 'bin', 'bin', 'un', 'index', 'call', 'call', 'method', 'table', 'func', 'ifexp', 'interp', 'paren'];
    switch (this.pick(kinds)) {
      case 'bin': return { t: 'bin', op: this.pick(this.operators), l: this.expr(depth - 1), r: this.expr(depth - 1) };
      case 'un': return this.unary(this.pick(['-', 'not', '#', ...(this.can.bits ? ['~'] : [])]), this.expr(depth - 1));
      case 'index': return this.index(depth);
      case 'call': return this.call(depth);
      case 'method': return this.method(depth);
      case 'table': return { t: 'table', it: this.many(this.int(5), () => ({ k: this.chance(0.5) ? this.key(depth - 1) : null, v: this.expr(depth - 1) })) };
      case 'func': return this.func(depth - 2);
      case 'ifexp': return this.can.ifexp ? { t: 'ifexp', c: this.expr(depth - 1), a: this.expr(depth - 1), b: this.expr(depth - 1) } : this.leaf();
      case 'interp': return this.can.interp ? { t: 'interp', parts: this.many(1 + this.int(4), (x, i) => (i % 2 ? this.expr(depth - 2) : this.pick(TEXTS))) } : this.leaf();
      default: return { t: 'paren', e: this.varargs && this.chance(0.3) ? { t: 'vararg' } : this.call(depth - 1) };
    }
  }

  // the parser folds the sign into a number
  unary(op, e) {
    if (op === '-' && e.t === 'num' && !e.hash) return { ...e, v: -e.v, ...(e.v === 0 && this.can.bits ? { fl: true } : {}), ...(e.i64 === undefined ? {} : { i64: String(-BigInt(e.i64)) }) };
    return { t: 'un', op, e };
  }

  leaf() {
    switch (this.int(9)) {
      case 0: return { t: this.pick(['nil', 'true', 'false']) };
      case 1: return this.varargs ? { t: 'vararg' } : { t: 'nil' };
      case 2: case 3: return this.number();
      case 4: return { t: 'str', v: this.pick(TEXTS) };
      case 5: return { t: 'global', v: this.pick(['print', 'game', 'math', 'aGlobalWithALongName']) };
      default: return this.scope.length ? { t: 'local_', b: this.pick(this.scope) } : { t: 'global', v: 'g' };
    }
  }

  number() {
    if (this.can.int64 && this.chance(0.2)) return { t: 'int64', v: String(this.int(1000)), u: this.chance(0.5) };
    if (this.can.hashes && this.chance(0.2)) return { t: 'num', v: 453432689, hash: 'weapon_pistol' };
    const v = this.pick([0, 1, 2, 3, 0.5, 255, 0.1, 1e10, 123456, -1, -0.25, -7, 65535, 4294967295, 1e300]);
    return { t: 'num', v, ...(this.can.bits && Math.abs(v) >= 1e300 ? { fl: true } : {}) };
  }

  key(depth) { return this.chance(0.7) ? { t: 'str', v: this.pick(WORDS) } : this.expr(depth); }

  // Anything may be called or indexed; what is not a name, a call or an index then needs parentheses, and the parser keeps
  // those only around calls and varargs
  prefix(depth) {
    const e = this.expr(depth - 1);
    return e.t === 'vararg' ? { t: 'paren', e } : e;
  }

  safe() { return this.can.safe && this.chance(0.2) ? { safe: true } : {}; }
  index(depth) { return { t: 'index', o: this.prefix(depth), k: this.key(depth - 1), ...this.safe() }; }
  args(depth) { return this.many(this.int(4), () => this.expr(depth - 1)); }
  call(depth) { return { t: 'call', f: this.prefix(depth), a: this.args(depth) }; }
  method(depth) { return { t: 'method', o: this.prefix(depth), name: this.pick(['Connect', 'go', 'WaitForChild']), a: this.args(depth) }; }

  func(depth) {
    const outer = this.scope, loops = this.loops, varargs = this.varargs;
    const params = this.many(this.int(4), () => this.binding());
    this.scope = [...outer, ...params];
    this.loops = 0;
    this.varargs = this.chance(0.3);
    const f = { t: 'func', params, va: this.varargs, body: this.block(1 + this.int(3), depth) };
    this.scope = outer;
    this.loops = loops;
    this.varargs = varargs;
    return f;
  }

  // ---- statements ----
  block(count, depth) {
    const outer = this.scope;
    this.scope = [...outer];
    const list = [];
    for (let i = 0; i < count; i++) list.push(this.statement(depth));
    if (this.loops && this.chance(0.3)) list.push({ t: this.can.continues && this.chance(0.5) ? 'continue' : 'break' });
    else if (this.chance(0.2)) list.push({ t: 'return', r: this.many(this.int(3), () => this.expr(2)) });
    this.scope = outer;
    return list;
  }

  loop(count, depth, bindings = []) {
    const outer = this.scope;
    this.scope = [...outer, ...bindings];
    this.loops++;
    const list = this.block(count, depth);
    this.loops--;
    this.scope = outer;
    return list;
  }

  target(depth) {
    if (this.scope.length && this.chance(0.4)) return { t: 'local_', b: this.pick(this.scope) };
    return this.chance(0.2) ? { t: 'global', v: 'someGlobal' } : this.index(depth);
  }

  statement(depth) {
    const simple = depth <= 0 || this.left <= 0, size = 1 + this.int(3);
    switch (this.int(simple ? 7 : 16)) {
      case 0: case 1: {
        const r = this.many(this.int(3), () => this.expr(3)), vs = this.many(1 + this.int(3), () => this.binding());
        if (this.can.attributes && r.length && this.chance(0.1)) vs[0].attr = 'const';
        this.scope.push(...vs);
        return { t: 'local', vs, r };
      }
      case 2: case 3: return { t: 'assign', l: this.many(1 + this.int(2), () => this.target(3)), r: this.many(1 + this.int(2), () => this.expr(4)) };
      case 4: return { t: 'call', e: this.chance(0.5) ? this.call(4) : this.method(4) };
      case 5: {
        if (!this.can.compound) return { t: 'call', e: this.call(2) };
        return { t: 'compound', op: this.pick(['+', '-', '*', '/']), l: this.target(2), r: this.expr(3) };
      }
      case 6: return { t: 'call', e: { t: 'call', f: this.func(1), a: [] } };
      case 7: return { t: 'do', b: this.block(size, depth - 1) };
      case 8: return { t: 'while', c: this.expr(3), b: this.loop(size, depth - 1) };
      case 9: return { t: 'repeat', b: this.loop(size, depth - 1), c: this.expr(3) };
      case 10: case 11: return {
        t: 'if',
        cl: this.many(1 + this.int(3), () => ({ c: this.expr(4), b: this.block(size, depth - 1) })),
        els: this.chance(0.5) ? this.block(size, depth - 1) : null,
      };
      case 12: {
        const v = this.binding();
        return { t: 'fornum', v, a: this.expr(2), b: this.expr(2), c: this.chance(0.3) ? this.expr(1) : null, body: this.loop(size, depth - 1, [v]) };
      }
      case 13: {
        const vs = this.many(1 + this.int(3), () => this.binding());
        return { t: 'forin', vs, ex: this.many(1 + this.int(2), () => this.expr(3)), body: this.loop(size, depth - 1, vs) };
      }
      case 14: {
        const b = this.binding();
        this.scope.push(b);
        return { t: 'localfunc', b, f: this.func(depth) };
      }
      default: {
        const root = { t: 'global', v: 'Module' }, f = this.func(depth);
        return { t: 'assign', l: [{ t: 'index', o: root, k: { t: 'str', v: 'method' } }], r: [f] };
      }
    }
  }
}

function randomTree(seed, options = {}) {
  const trees = new Trees(seed, options);
  return { t: 'func', params: [], va: true, body: trees.block(trees.size, 3) };
}

module.exports = { randomTree, generator };

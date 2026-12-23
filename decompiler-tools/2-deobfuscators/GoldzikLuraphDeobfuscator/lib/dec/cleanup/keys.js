'use strict';
/*
 * From v15.1 on functions are encrypted with keys that travel through the script: a call passes one or two numbers more than its author
 * wrote, some calls give one back, and captured variables hold others. The functions check them and compute the next ones:
 *
 *   local function area(_, w, h, key)                   area(462471124, 3, 4, 107068146)
 *     local n = key % 4294967296
 *     if n - n % 1 ~= 39026952 then key = bit32.bxor(key, 0x48BB7CC3) end
 *
 * Once the code is decrypted these numbers only serve each other. A key variable gets nothing but large numbers and what arithmetic makes
 * of them. Where the check of a key has the same result for all values it can have, the check goes; key variables, parameters, arguments
 * and results that nothing else needs go as well. Only functions whose every call is known are changed (cleanup/flow.js). The arithmetic
 * of opaque constants, which starts with a number of the script modulo 2^32, goes the same way when nobody uses its result.
 */
const { analyze, eachSub, eachExpr, eachBody, mapBodies, mapExpr, mapSub, walk, leaves, sameStat, ARITH, COMPARE } = require('../scope');
const { Flow, valueAt, NIL } = require('./flow');

const BITS = {
  band: (...a) => a.reduce((x, y) => x & y, -1) >>> 0,
  bor: (...a) => a.reduce((x, y) => x | y, 0) >>> 0,
  bxor: (...a) => a.reduce((x, y) => x ^ y, 0) >>> 0,
  bnot: a => ~a >>> 0,
  lshift: (a, n) => shift(a, n),
  rshift: (a, n) => shift(a, -n),
  lrotate: (a, n) => rotate(a, n),
  rrotate: (a, n) => rotate(a, -n),
  countlz: a => Math.clz32(a),
  countrz: a => (a === 0 ? 32 : 31 - Math.clz32(a & -a)),
};
const shift = (a, n) => (n >= 32 || n <= -32 ? 0 : n >= 0 ? (a << n) >>> 0 : a >>> -n);
const rotate = (a, n) => (((n %= 32) + 32) % 32 === 0 ? a >>> 0 : ((a << ((n + 32) % 32)) | (a >>> (32 - (n + 32) % 32))) >>> 0);
const word = v => v - Math.floor(v / 4294967296) * 4294967296;
const MATH = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '^': (a, b) => a ** b,
  '%': (a, b) => a - Math.floor(a / b) * b, '//': (a, b) => Math.floor(a / b),
};
const TESTS = {
  '==': (a, b) => a === b, '~=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
};
const LARGE = 65536; // keys are random numbers of up to 32 bits
const MANY = 12; // a variable with more values than this can have any

const isNil = e => e.t === 'nil';
const isSeed = e => e.t === 'num' && Number.isInteger(e.v) && e.v >= LARGE && e.v < 4294967296;
// variable % 2^32: opaque constants such as k * x + k * ~x start with it, x being any number of the script
const isWord = e => e.t === 'bin' && e.op === '%' && e.r.t === 'num' && e.r.v === 4294967296 && e.l.t === 'local_';
const bitOf = e => (e.f.t === 'index' && e.f.o.t === 'global' && e.f.o.v === 'bit32' && e.f.k.t === 'str' && Object.hasOwn(BITS, e.f.k.v) ? e.f.k.v : null);

// calls of bit32 are arithmetic, not calls
const direct = s => (s && s.call && bitOf(s.call) !== null ? { e: s.i === 0 ? s.call : NIL } : s);
const sourceAt = (list, i) => direct(valueAt(list, i));

/** Does the script contain anything that looks like a key? Most do not, and the analysis is expensive. */
function hasKeys(main) {
  let found = false;
  walk(main.body, {
    stat: s => { if (s.t === 'local' || s.t === 'assign') found = found || s.r.some(isSeed); },
    expr: e => { found = found || (e.t === 'call' ? e.a.some(isSeed) : isWord(e)); },
  });
  return found;
}

class Keys {
  constructor(main) {
    this.main = main;
    this.flow = new Flow(main);
    this.slots = new Map(); // function -> [slot or null] per result
    this.findKeys();
  }

  // ---- which variables and results hold keys ----
  callArgs(b) {
    const at = this.flow.owner.get(b);
    return at ? this.flow.callsOf.get(at.fn).map(c => sourceAt(c.a, at.i)) : [];
  }
  findKeys() {
    const { flow } = this;
    this.keys = new Set();
    const sources = new Map();
    for (const b of new Set([...flow.sources.keys(), ...flow.owner.keys()])) {
      const at = flow.owner.get(b);
      if (at && (!flow.isClosed(at.fn) || !flow.callsOf.get(at.fn).length)) continue;
      const list = [...(flow.sources.get(b) || []).map(direct), ...this.callArgs(b)];
      sources.set(b, list);
      if (list.length) this.keys.add(b);
    }
    for (let again = true; again;) {
      again = false;
      for (const b of this.keys) {
        const list = sources.get(b), isParam = flow.owner.has(b);
        const fine = list.every(s => this.givesKey(s, !isParam)) && list.some(s => !(s.e && isNil(s.e)));
        if (!fine) { this.keys.delete(b); again = true; }
      }
    }
    for (const f of flow.functions) {
      if (!flow.isClosed(f)) continue;
      const width = Math.max(0, ...flow.returns.get(f).map(r => r.length));
      this.slots.set(f, Array.from({ length: width }, (_, i) => (this.isKeyResult(f, i) ? { f, i } : null)));
    }
  }
  givesKey(s, nil) {
    if (!s) return false;
    if (s.e) return isSeed(s.e) || this.isKeyValue(s.e) || (nil && isNil(s.e));
    const to = this.flow.targets(s.call.f);
    return !to.unknown && to.fns.size > 0 && [...to.fns].every(f => this.isKeyResult(f, s.i));
  }
  isKeyResult(f, i) {
    if (!this.flow.isClosed(f)) return false;
    const values = this.flow.returns.get(f).map(list => sourceAt(list, i));
    return values.every(v => v && v.e && (isNil(v.e) || isSeed(v.e) || this.isKeyValue(v.e))) && values.some(v => !isNil(v.e));
  }
  /** Arithmetic on numbers and at least one key: evaluating it cannot fail. */
  isKeyValue(e) {
    let keys = 0;
    const fine = x => {
      switch (x.t) {
        case 'num': return true;
        case 'local_': keys++; return this.keys.has(x.b);
        case 'paren': return fine(x.e);
        case 'un': return x.op === '-' && fine(x.e);
        case 'bin':
          if (isWord(x)) { keys++; return true; }
          return ARITH.has(x.op) && (!/^(%|\/\/)$/.test(x.op) || (x.r.t === 'num' && x.r.v !== 0)) && fine(x.l) && fine(x.r);
        case 'call': return bitOf(x) !== null && x.a.length > 0 && x.a.every(fine);
      }
      return false;
    };
    return fine(e) && keys > 0;
  }
  isKeyTest(e) {
    switch (e.t) {
      case 'paren': return this.isKeyTest(e.e);
      case 'un': return e.op === 'not' && this.isKeyTest(e.e);
      case 'bin':
        if (e.op === 'and' || e.op === 'or') return this.isKeyTest(e.l) && this.isKeyTest(e.r);
        if (e.op !== '==' && e.op !== '~=' && !COMPARE.has(e.op)) return false;
        return (this.isKeyValue(e.l) && (isSeed(e.r) || this.isKeyValue(e.r))) || (isSeed(e.l) && this.isKeyValue(e.r));
    }
    return false;
  }

  // ---- the values a key can have ----
  evaluate(e, env) {
    switch (e.t) {
      case 'num': return e.v;
      case 'local_': return env.get(e.b);
      case 'paren': return this.evaluate(e.e, env);
      case 'un': return e.op === '-' ? -this.evaluate(e.e, env) : !this.evaluate(e.e, env);
      case 'call': return BITS[bitOf(e)](...e.a.map(a => word(this.evaluate(a, env))));
      case 'bin': {
        const l = this.evaluate(e.l, env);
        if (e.op === 'and') return l && this.evaluate(e.r, env);
        if (e.op === 'or') return l || this.evaluate(e.r, env);
        const r = this.evaluate(e.r, env);
        return (MATH[e.op] || TESTS[e.op])(l, r);
      }
    }
    return undefined;
  }
  /** All results an expression can have, null when there are too many. */
  results(e) {
    if (isNil(e)) return new Set([undefined]);
    const names = new Set();
    walk([{ t: 'call', e }], { expr: x => { if (x.t === 'local_') names.add(x.b); } });
    let envs = [new Map()];
    for (const b of names) {
      if (!this.keys.has(b)) return null;
      const values = this.values.get(b);
      if (!values || values.size * envs.length > 64) return values ? null : new Set();
      envs = envs.flatMap(env => [...values].map(v => new Map(env).set(b, v)));
      if (values.any) return null;
    }
    return new Set(envs.map(env => this.evaluate(e, env)));
  }

  // Flow-insensitive, but what a check keeps from running does not count: its other arm, and everything behind it when the arm that runs leaves.
  findValues() {
    this.values = new Map();
    let changed = true;
    const into = (b, found) => {
      const has = this.values.get(b) || new Set();
      this.values.set(b, has);
      if (has.any) return;
      const before = has.size;
      if (found) found.forEach(v => has.add(v));
      if (!found || has.size > MANY) has.any = true;
      if (has.any || has.size !== before) changed = true;
    };
    const from = s => {
      if (s.e) return this.results(s.e);
      const all = new Set();
      for (const f of this.flow.targets(s.call.f).fns) {
        const found = this.values.get(this.slots.get(f)[s.i]);
        if (!found) continue;
        if (found.any) return null;
        found.forEach(v => all.add(v));
      }
      return all;
    };
    const expression = e => {
      if (e.t === 'func') {
        block(e.body, e);
        if (!leaves(e.body) && this.slots.has(e)) this.slots.get(e).forEach(slot => { if (slot) into(slot, new Set([undefined])); });
        return;
      }
      if (e.t === 'call') {
        for (const f of this.flow.targets(e.f).fns) f.params.forEach((b, i) => { if (this.keys.has(b)) into(b, from(sourceAt(e.a, i))); });
      }
      eachSub(e, expression);
    };
    const block = (list, fn) => {
      for (const [at, s] of list.entries()) {
        if (s.t === 'local') s.vs.forEach((b, i) => { if (this.keys.has(b)) into(b, from(sourceAt(s.r, i))); });
        else if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'local_' && this.keys.has(l.b)) into(l.b, from(sourceAt(s.r, i))); });
        else if (s.t === 'compound' && s.l.t === 'local_' && this.keys.has(s.l.b)) into(s.l.b, this.results({ t: 'bin', op: s.op, l: s.l, r: s.r }));
        else if (s.t === 'return' && this.slots.has(fn)) this.slots.get(fn).forEach((slot, i) => { if (slot) into(slot, from(sourceAt(s.r, i))); });
        eachExpr(s, expression);
        if (s.t !== 'if') { eachBody(s, b => block(b, fn)); continue; }
        let taken = null; // the arm that runs whenever control gets there
        for (const c of s.cl) {
          const truth = this.isKeyTest(c.c) ? this.results(c.c) : null;
          if (!truth || truth.has(true)) block(c.b, fn);
          if (truth && !truth.has(false)) { taken = c.b; break; }
        }
        if (!taken && s.els) block(s.els, fn);
        if (taken && isEnd(taken, list, at)) return;
      }
    };
    for (let n = 0; changed && n < 40; n++) {
      changed = false;
      block(this.main.body, this.main);
    }
    return !changed;
  }

  /** Replaces checks with a known result and removes what does not run because of them. Returns their number. */
  foldTests() {
    let count = 0;
    const folded = new Set(), facts = analyze(this.main);
    const test = e => {
      if (e.t === 'func') { block(e.body); return e; }
      if (this.isKeyTest(e)) {
        const truth = this.results(e);
        if (!truth || truth.size !== 1) return e;
        count++;
        const known = { t: [...truth][0] ? 'true' : 'false' };
        folded.add(known);
        return known;
      }
      return mapSub(e, test);
    };
    const block = list => {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        mapExpr(s, test);
        mapBodies(s, b => { block(b); return b; });
        // r = <check>; if not r then ... end
        const known = (s.t === 'local' || s.t === 'assign') && s.r.length === 1 && folded.has(s.r[0]) ? s.r[0] : null;
        const b = known && (s.t === 'local' ? s.vs[0] : s.l.length === 1 && s.l[0].t === 'local_' ? s.l[0].b : null);
        if (b && !facts.vars.get(b).cw) this.carry(list, i + 1, b, known, folded);
      }
      for (let i = 0; i < list.length; i++) if (list[i].t === 'if') i += this.foldIf(list, i, folded);
    };
    block(this.main.body);
    return count;
  }
  // the next if statements that test variable b before it changes
  carry(list, from, b, known, folded) {
    const put = e => {
      if (e.t !== 'local_' || e.b !== b) return e.t === 'func' ? e : mapSub(e, put);
      const copy = { t: known.t };
      folded.add(copy);
      return copy;
    };
    const writes = s => {
      let found = false;
      walk([s], { stat: x => { if (x.t === 'assign' || x.t === 'compound') found = found || [].concat(x.l).some(l => l.t === 'local_' && l.b === b); } });
      return found;
    };
    for (let i = from; i < list.length; i++) {
      const s = list[i];
      if (s.t === 'if') s.cl[0].c = truthOf(put(s.cl[0].c), folded);
      if (s.t === 'while' || s.t === 'repeat' || s.t === 'label' || writes(s)) return;
    }
  }
  // Clauses with a known result; returns how many statements to step over.
  foldIf(list, i, folded) {
    const s = list[i], kept = [];
    let rest = s.els || null;
    for (const c of s.cl) {
      if (!folded.has(c.c)) { kept.push(c); continue; }
      if (c.c.t === 'false') continue;
      rest = c.b;
      break;
    }
    if (kept.length === s.cl.length) return 0;
    if (kept.length) {
      s.cl = kept;
      s.els = rest;
      return 0;
    }
    if (rest && isEnd(rest, list, i)) list.length = i + 1;
    list.splice(i, 1, ...rest || []);
    return (rest ? rest.length : 0) - 1;
  }

  // ---- what needs a key ----
  findNeeded() {
    this.edges = new Map();
    this.roots = new Set();
    this.block(this.main.body, this.main);
    this.needed = new Set();
    const queue = [...this.roots];
    while (queue.length) {
      const x = queue.pop();
      if (this.needed.has(x)) continue;
      this.needed.add(x);
      for (const y of this.edges.get(x) || []) queue.push(y);
    }
  }
  edge(from, to) {
    if (!this.edges.has(from)) this.edges.set(from, new Set());
    this.edges.get(from).add(to);
  }
  link(nodes) { nodes.forEach((x, i) => { if (i) { this.edge(nodes[0], x); this.edge(x, nodes[0]); } }); }
  // node needs everything that e reads
  reads(node, e) {
    if (e.t === 'local_' && this.keys.has(e.b)) this.edge(node, e.b);
    eachSub(e, x => this.reads(node, x));
  }

  /** Statements that only compute keys. tail: nothing runs behind this statement, so that a plain return does nothing. */
  isKeyStatement(s, tail) {
    const value = e => isSeed(e) || isNil(e) || this.isKeyValue(e);
    switch (s.t) {
      case 'comment': return true;
      case 'local': return s.vs.every(b => this.keys.has(b)) && (!s.r.length || s.r.length === s.vs.length) && s.r.every(value);
      case 'assign': return s.l.every(l => l.t === 'local_' && this.keys.has(l.b)) && s.r.length === s.l.length && s.r.every(value);
      case 'compound': return s.l.t === 'local_' && this.keys.has(s.l.b) && value(s.r);
      case 'call': return this.isKeyValue(s.e);
      case 'return': return tail && !s.r.length;
      case 'do': return this.areKeyStatements(s.b, tail);
      case 'if': return s.cl.every(c => this.isKeyTest(c.c) && this.areKeyStatements(c.b, tail)) && (!s.els || this.areKeyStatements(s.els, tail));
    }
    return false;
  }
  /** `if <check> then return x end key = .. return x`: the check only decides which key comes next. */
  isTwin(list, i) {
    const s = list[i];
    if (s.t !== 'if' || s.cl.length !== 1 || s.els || !this.isKeyTest(s.cl[0].c) || !leaves(s.cl[0].b)) return false;
    const [a, b] = [s.cl[0].b, list.slice(i + 1)].map(part => part.filter(x => !this.isKeyStatement(x, false)));
    return a.length === b.length && a.every((x, j) => sameStat(x, b[j]));
  }
  areKeyStatements(list, tail) { return list.every((s, i) => this.isKeyStatement(s, tail && i === list.length - 1)); }
  // From which statement on does the body of a function only compute keys?
  tailOf(list) {
    let i = list.length;
    while (i > 0 && this.isKeyStatement(list[i - 1], true)) i--;
    return i;
  }

  block(list, fn) {
    const tail = fn.body === list || list === this.main.body ? this.tailOf(list) : Infinity;
    list.forEach((s, i) => {
      if (this.isKeyStatement(s, i >= tail)) this.keyStatement(s);
      else if (this.isTwin(list, i)) this.twin(s, list.slice(i + 1), fn);
      else this.statement(s, fn);
    });
  }
  twin(s, rest, fn) {
    const [{ c, b }] = s.cl;
    walk([...b, ...rest], { stat: x => {
      const written = x.t === 'local' ? x.vs : x.t === 'assign' || x.t === 'compound' ? [].concat(x.l).map(l => l.b) : [];
      for (const k of written) if (this.keys.has(k)) this.reads(k, c);
    } });
    this.block(b, fn);
  }
  keyStatement(s) {
    const written = [];
    walk([s], { stat: x => {
      if (x.t === 'local') x.vs.forEach((b, i) => { written.push(b); if (x.r[i]) this.reads(b, x.r[i]); });
      else if (x.t === 'assign') x.l.forEach((l, i) => { written.push(l.b); this.reads(l.b, x.r[i]); });
      else if (x.t === 'compound') { written.push(x.l.b); this.reads(x.l.b, x.r); }
    } });
    walk([s], { stat: x => { if (x.t === 'if') for (const c of x.cl) for (const b of written) this.reads(b, c.c); } });
  }
  statement(s, fn) {
    if (s.t === 'local' || s.t === 'assign') {
      const targets = s.t === 'local' ? s.vs : s.l.map(l => (l.t === 'local_' ? l.b : null)), last = s.r.length - 1;
      if (s.t === 'assign') for (const l of s.l) if (l.t !== 'local_') this.use(l);
      s.r.forEach((e, i) => {
        if (i === last && e.t === 'call' && bitOf(e) === null && targets.length > last) { this.call(e, targets.slice(last)); return; }
        if (targets[i] && this.keys.has(targets[i])) this.reads(targets[i], e);
        else this.use(e);
      });
    } else if (s.t === 'return' && this.slots.has(fn)) {
      const slots = this.slots.get(fn);
      s.r.forEach((e, i) => {
        if (slots[i]) this.reads(slots[i], e);
        else this.use(e, i === s.r.length - 1);
      });
    } else if (s.t === 'call') this.call(s.e, []);
    else if (s.t === 'compound' && s.l.t === 'local_') { this.use(s.l); this.use(s.r); }
    else {
      const list = [];
      eachExpr(s, e => list.push(e));
      list.forEach((e, i) => this.use(e, i === list.length - 1 && (s.t === 'return' || s.t === 'forin')));
    }
    eachBody(s, b => this.block(b, fn));
  }
  // An expression whose value matters; many: all results of a call at the end of a list
  use(e, many = false) {
    if (e.t === 'func') { this.block(e.body, e); return; }
    if (e.t === 'local_') { if (this.keys.has(e.b)) this.roots.add(e.b); return; }
    if (e.t === 'call') { this.call(e, null, many); return; }
    const list = [];
    eachSub(e, x => list.push(x));
    const open = e.t === 'method' || (e.t === 'table' && e.it.length > 0 && !e.it[e.it.length - 1].k); // { x = f() } takes one result of f
    list.forEach((x, i) => this.use(x, open && i === list.length - 1));
  }
  // bound: the variables that take the results, null for other uses
  call(e, bound, many) {
    if (e.t !== 'call') { this.use(e); return; }
    const to = this.flow.targets(e.f), fns = [...to.fns], known = !to.unknown && fns.length > 0;
    this.use(e.f);
    e.a.forEach((a, i) => {
      const last = i === e.a.length - 1, value = sourceAt(e.a, i);
      const params = known && value && value.e ? fns.map(f => f.params[i]) : [];
      if (params.length && params.every(b => b && this.keys.has(b))) {
        this.link(params);
        params.forEach(b => this.reads(b, a));
      } else {
        params.forEach(b => { if (b && this.keys.has(b)) this.roots.add(b); });
        this.use(a, last);
      }
    });
    if (!known) return;
    const width = Math.max(...fns.map(f => (this.slots.get(f) || []).length));
    for (let i = 0; i < width; i++) {
      const slots = fns.map(f => (this.slots.get(f) || [])[i] || null), all = slots.every(Boolean);
      const used = bound ? i < bound.length && !(bound[i] && this.keys.has(bound[i])) : many || i === 0;
      if (used || (!all && (!bound || i < bound.length))) slots.forEach(x => { if (x) this.roots.add(x); });
      else if (bound && i < bound.length) slots.forEach(x => this.edge(bound[i], x));
      if (all) this.link(slots);
    }
    if (bound && !known) bound.forEach(b => { if (b && this.keys.has(b)) this.roots.add(b); });
  }

  // ---- removal ----
  remove() {
    const counts = { variables: 0, parameters: 0, results: 0 };
    const gone = b => b && this.keys.has(b) && !this.needed.has(b);
    const slotGone = (f, i) => { const slot = (this.slots.get(f) || [])[i]; return !!slot && !this.needed.has(slot); };
    const params = new Map(); // function -> indices, descending
    for (const f of this.flow.functions) {
      const list = f.params.map((b, i) => (gone(b) ? i : -1)).filter(i => i >= 0).reverse();
      if (this.flow.isClosed(f) && list.length) params.set(f, list);
    }
    const args = new Map();
    for (const c of this.flow.calls) {
      const f = [...this.flow.targets(c.f).fns].find(x => params.has(x));
      if (f) args.set(c, params.get(f));
    }
    const results = new Map(); // call -> which results do not exist any more
    for (const c of this.flow.calls) {
      const fns = [...this.flow.targets(c.f).fns];
      if (fns.some(f => (this.slots.get(f) || []).some((_, i) => slotGone(f, i)))) results.set(c, i => fns.every(f => slotGone(f, i)));
    }

    const changed = new Set(); // functions that lose something
    const block = (list, fn) => {
      const tail = fn.body === list ? this.tailOf(list) : Infinity;
      const kept = list.filter((s, i) => {
        if (this.isKeyStatement(s, i >= tail) && this.isDead(s, gone)) {
          if (s.t !== 'comment' && s.t !== 'return') counts.variables++;
          return s.t === 'comment' || (s.t === 'return' && false);
        }
        if (this.isTwin(list, i) && !readsOther(s.cl[0].c, gone)) {
          counts.variables++;
          return false;
        }
        mapBodies(s, b => block(b, fn));
        eachExpr(s, functions);
        if (mentionsCall(s, c => args.has(c) || results.has(c))) changed.add(fn);
        if (s.t === 'return') s.r = s.r.filter((_, j) => !slotGone(fn, j));
        return !((s.t === 'local' || s.t === 'assign') && dropTargets(s));
      });
      if (kept.length !== list.length) changed.add(fn);
      return kept;
    };
    const functions = e => {
      if (e.t === 'func') e.body = block(e.body, e);
      else eachSub(e, functions);
    };
    // Variables of a list that take a key; true when nothing is left of the statement.
    const dropTargets = s => {
      const list = s.t === 'local' ? s.vs : s.l, at = i => (s.t === 'local' ? list[i] : list[i].t === 'local_' ? list[i].b : null);
      const last = s.r.length - 1, call = last >= 0 && s.r[last].t === 'call' && bitOf(s.r[last]) === null ? s.r[last] : null;
      for (let i = list.length - 1; i >= 0; i--) {
        if (!gone(at(i))) continue;
        if (call && i >= last) {
          const lost = results.get(call), exists = !(lost && lost(i - last));
          if (exists && i !== list.length - 1) continue; // its place in the list is needed
          if (list.length === 1 && last === 0) { Object.assign(s, { t: 'call', e: call }); delete s.vs; delete s.l; delete s.r; counts.variables++; return false; }
          if (list.length === 1) continue;
          list.splice(i, 1);
        } else {
          if (list.length === 1) return true;
          list.splice(i, 1);
          s.r.splice(i, 1);
        }
        counts.variables++;
      }
      return false;
    };
    this.main.body = block(this.main.body, this.main);
    // keys for functions that do not even have a parameter for them
    for (const c of this.flow.calls) {
      const to = this.flow.targets(c.f), width = Math.max(0, ...[...to.fns].map(f => (f.va ? Infinity : f.params.length)));
      while (to.fns.size && !to.unknown && c.a.length > width && isSeed(c.a[c.a.length - 1])) { c.a.pop(); counts.parameters++; }
    }
    for (const [c, list] of args) for (const i of list) c.a.splice(i, 1);
    for (const [f, list] of params) {
      counts.parameters += list.length;
      for (const i of list) f.params.splice(i, 1);
    }
    for (const [f, slots] of this.slots) counts.results += slots.filter((_, i) => slotGone(f, i)).length;
    for (const f of changed) markRegisters(f.body);
    return counts;
  }
  isDead(s, gone) {
    let dead = true;
    walk([s], { stat: x => {
      if (x.t === 'local') dead = dead && x.vs.every(gone);
      else if (x.t === 'assign') dead = dead && x.l.every(l => gone(l.b));
      else if (x.t === 'compound') dead = dead && gone(x.l.b);
    } });
    return dead;
  }
}

// Does nothing behind statement number `at` of the list run when `arm` is executed there?
const isEnd = (arm, list, at) => leaves(arm) && !list.some((s, i) => i > at && s.t === 'label');

// Does the statement itself, without the blocks and functions in it, contain a call like that?
function mentionsCall(s, isWanted) {
  let found = false;
  const look = e => {
    if (found || e.t === 'func') return;
    if (e.t === 'call' && isWanted(e)) found = true;
    else eachSub(e, look);
  };
  eachExpr(s, look);
  return found;
}

// Does the expression read a variable that stays?
function readsOther(e, gone) {
  let found = false;
  walk([{ t: 'call', e }], { expr: x => { if (x.t === 'local_' && !gone(x.b)) found = true; } });
  return found;
}

// Values that had to stay in variables because a key was computed between them and their use can become part of an expression
// (idioms/vars.js), as long as the source is not known to have had a name for them.
function markRegisters(list) {
  for (const s of list) {
    if (s.t === 'local') for (const b of s.vs) if (!b.isSource) b.register = true;
    eachBody(s, markRegisters);
  }
}

// not false, false or x: only as far as the test of an if statement needs it
function truthOf(e, folded) {
  const known = v => { const r = { t: v ? 'true' : 'false' }; folded.add(r); return r; };
  if (e.t === 'paren') return truthOf(e.e, folded);
  if (e.t === 'un' && e.op === 'not') {
    const inner = truthOf(e.e, folded);
    return folded.has(inner) ? known(inner.t !== 'true') : e;
  }
  if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) {
    const l = truthOf(e.l, folded);
    if (folded.has(l)) return (l.t === 'true') === (e.op === 'and') ? truthOf(e.r, folded) : l;
  }
  return e;
}

/** Removes the keys from a script: { checks, variables, parameters, results }, null when there are none. */
/** Does `ref`, a use of the variable v, certainly run before the function literal exists that `late` stands in? */
function runsBefore(v, ref, late) {
  const wayUp = ({ block, at }) => {
    const way = [];
    for (let b = block, i = at; b; i = b.at, b = b.up) if (b.fn === v.fn) way.push([b, i]);
    return way;
  };
  const here = new Map(wayUp(ref)), common = wayUp(late).find(([b]) => here.has(b));
  // a loop around both that does not contain the declaration comes back to the use when the function is there
  return Boolean(common) && here.get(common[0]) < common[1] && common[0].loops === v.block.loops;
}

/**
 * A key variable can live in the register of a variable of the author that is not used any more. Then they are one variable here:
 *
 *   local service = game.GetService(object, "TweenService")
 *   local function play(goal) object = 97701498 ... end
 *
 * Every use of it runs before the function exists that sets the key, so nobody reads the number. Returns how many such assignments went.
 */
function removeUnread(main) {
  const { vars, blocks, labels } = analyze(main), gone = new Set();
  const statementOf = ({ block, at }) => block.list[at];
  const setsKey = r => {
    const s = statementOf(r);
    return r.w === true && s !== undefined && s.t === 'assign' && s.l.length === 1 && s.l[0] === r.e && s.r.length === 1 && isSeed(s.r[0]);
  };
  for (const v of vars.values()) {
    if (!v.cw || labels.has(v.fn)) continue;
    const late = v.refs.filter(r => r.fn !== v.fn), uses = v.refs.filter(r => r.fn === v.fn && r.w !== true);
    if (late.every(setsKey) && uses.every(r => late.every(x => runsBefore(v, r, x)))) late.forEach(r => gone.add(statementOf(r)));
  }
  if (gone.size) for (const { list } of blocks.values()) list.splice(0, list.length, ...list.filter(s => !gone.has(s)));
  return gone.size;
}

function removeKeys(main) {
  if (!hasKeys(main)) return null;
  const total = { checks: 0, variables: removeUnread(main), parameters: 0, results: 0 };
  for (let round = 0; round < 3; round++) {
    let keys = new Keys(main);
    if (!keys.keys.size) break;
    const checks = keys.findValues() ? keys.foldTests() : 0;
    if (checks) keys = new Keys(main);
    keys.findNeeded();
    const counts = keys.remove();
    total.checks += checks;
    for (const name of Object.keys(counts)) total[name] += counts[name];
    if (!checks && !counts.variables && !counts.parameters && !counts.results) break;
  }
  return Object.values(total).some(Boolean) ? total : null;
}

module.exports = { removeKeys, Keys };

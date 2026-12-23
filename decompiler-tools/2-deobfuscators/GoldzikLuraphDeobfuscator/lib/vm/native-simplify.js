'use strict';
/*
 * Second step for functions outside of the VM (native.js). Luraph's compiler has worked on them before they were put into the interpreter:
 *
 *   key = bit32.bxor(key, 279606389)                        keys of the protection, carried through every function
 *   f, list = ipairs, table.pack(g()); f(spread(vm, list))  stands for f(g())
 *   t = {}; store(vm, t, 0, "a", "b")                       stands for t = { "a", "b" }
 *
 * native.js leaves calls of the interpreter's helpers (helpers.js) as special nodes, which are resolved here:
 *   calc{ f, a, name }   number made by helper f; name: it is an ordinary builtin
 *   pack{ a }            table.pack(...)
 *   spread{ v }          all values of such a list
 *   store{ o, n, a }     statement: o[n + 1], o[n + 2], ... = a
 */
const LITERALS = new Set(['num', 'str', 'nil', 'true', 'false']);
const ARITHMETIC = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a - Math.floor(a / b) * b,
};
const isMulti = e => e !== undefined && (e.t === 'call' || e.t === 'method' || e.t === 'vararg' || e.t === 'spread');
const isLocal = e => e.t === 'local_';
const targets = s => (s.t === 'local' ? s.vs : s.l.map(l => (isLocal(l) ? l.b : null)));

/** Calls visit(node, parent) for everything in a tree; statements, expressions and lists alike. */
function walk(x, visit) {
  if (Array.isArray(x)) { for (const y of x) walk(y, visit); return; }
  if (!x || typeof x !== 'object') return;
  if (typeof x.t === 'string') visit(x);
  for (const k in x) walk(x[k], visit);
}

/** Variables that are assigned (not declared) in a part of the tree. */
function assignedIn(part) {
  const found = new Set();
  walk(part, x => {
    if (x.t === 'assign') for (const l of x.l) { if (isLocal(l)) found.add(l.b); } else if (x.t === 'compound' && isLocal(x.l)) found.add(x.l.b);
  });
  return found;
}
function declaredIn(func) {
  const found = new Set(func.params);
  walk(func.body, x => {
    if (x.t === 'local' || x.t === 'forin') x.vs.forEach(b => found.add(b));
    else if (x.t === 'localfunc') found.add(x.b);
    else if (x.t === 'fornum') found.add(x.v);
    else if (x.t === 'func') x.params.forEach(b => found.add(b));
  });
  return found;
}

// ---- keys -----------------------------------------------------------------------------------------------------------------------------------

/**
 * Follows the numbers in the local variables. What is known about a variable is { v: its number or undefined, key: may it hold a key }.
 * Calculated keys are replaced by numbers, and stores of keys that nothing but such calculations reads are removed.
 */
class Keys {
  constructor(tree, run) {
    this.run = run;
    this.dry = 0;            // > 0 while a loop is examined for the first time: the tree must not change
    this.loops = [];         // { breaks, continues }: what is known where the loops around the current statement are left
    this.needed = new Set(); // variables whose keys are read by something else
    this.sources = [];       // [variable, variables its key was calculated from] where the numbers are not known
    this.reader = null;      // list that notes the variables read in such a calculation
    this.moving = new Set(); // variables that nested functions assign: their values are never certain
    walk(tree.body, x => {
      if (x.t !== 'func') return;
      const own = declaredIn(x);
      for (const b of assignedIn(x.body)) if (!own.has(b)) this.moving.add(b);
    });
    this.function(tree);
    for (let size = -1; size !== this.needed.size;) {
      size = this.needed.size;
      for (const [b, from] of this.sources) if (this.needed.has(b)) from.forEach(x => this.needed.add(x));
    }
  }

  function(f) {
    const { loops, own } = this;
    this.loops = []; this.own = declaredIn(f);
    this.block(f.body, new Map());
    this.loops = loops; this.own = own;
  }

  merge(a, b) {
    if (!a || !b) return a || b;
    const r = new Map();
    for (const [x, i] of a) {
      const j = b.get(x), v = j && Object.is(i.v, j.v) ? i.v : undefined, key = i.key || (!!j && j.key);
      if (v !== undefined || key) r.set(x, { v, key });
    }
    for (const [x, j] of b) if (j.key && !a.has(x)) r.set(x, { v: undefined, key: true });
    return r;
  }
  same(a, b) {
    if (a.size !== b.size) return false;
    for (const [x, i] of a) { const j = b.get(x); if (!j || j.key !== i.key || !Object.is(j.v, i.v)) return false; }
    return true;
  }

  // ---- expressions ----

  value(e, env) {
    switch (e.t) {
      case 'num': return typeof e.v === 'number' && !e.i64 && !e.u ? e.v : undefined;
      case 'local_': return env.has(e.b) ? env.get(e.b).v : undefined;
      case 'paren': return this.value(e.e, env);
      case 'un': { const v = e.op === '-' ? this.value(e.e, env) : undefined; return v === undefined ? v : -v; }
      case 'bin': {
        const f = ARITHMETIC[e.op], l = f && this.value(e.l, env), r = f && this.value(e.r, env);
        return l === undefined || r === undefined ? undefined : f(l, r);
      }
      case 'calc': {
        const a = e.a.map(x => this.value(x, env));
        return a.includes(undefined) ? undefined : this.run(e.f, a);
      }
    }
    return undefined;
  }
  /** What a variable knows that gets the value of e. */
  fact(e, env) {
    if (!e) return null;
    const v = this.value(e, env), key = e.t === 'calc' || (isLocal(e) && env.has(e.b) && env.get(e.b).key);
    return v === undefined && !key ? null : { v, key };
  }

  list(list, env) { return list.map(e => this.expr(e, env)); }
  expr(e, env) {
    if (this.dry) return e;
    if (e.t === 'calc') {
      const v = this.value(e, env);
      if (v !== undefined) return { t: 'num', v };
    } else if (isLocal(e)) {
      if (this.reader) this.reader.push(e.b);
      else if ((env.has(e.b) && env.get(e.b).key) || (!this.own.has(e.b))) this.needed.add(e.b);
    } else if (e.t === 'func') { this.function(e); return e; }
    const r = { ...e };
    for (const k of ['o', 'k', 'l', 'r', 'e', 'c', 'a', 'b', 'v', 'f', 'it', 'parts']) {
      const x = e[k];
      if (Array.isArray(x)) r[k] = k === 'it' ? x.map(i => ({ k: i.k && this.expr(i.k, env), v: this.expr(i.v, env) })) : x.map(i => (i.t ? this.expr(i, env) : i));
      else if (x && typeof x === 'object' && x.t) r[k] = this.expr(x, env);
    }
    return r;
  }

  // ---- statements ----

  block(list, env) {
    for (const s of list) {
      if (!env) env = new Map(); // behind a jump: nothing gets here, except through a label
      env = this.stat(s, env);
    }
    return env;
  }
  set(env, b, fact) {
    if (fact && !this.moving.has(b)) env.set(b, fact); else env.delete(b);
  }
  /** Assignments: a copy of a key is a key as well, so it becomes a number of its own. */
  assign(s, env) {
    const facts = s.r.map(e => this.fact(e, env));
    if (!this.dry) {
      s.r = s.r.map((e, i) => {
        const b = targets(s)[i];
        if (!facts[i] || !facts[i].key || b === null || b === undefined || this.reader) return this.expr(e, env);
        if (facts[i].v !== undefined) return { t: 'num', v: facts[i].v, key: true };
        this.sources.push([b, this.reader = []]);
        const r = { ...this.expr(e, env), key: true };
        this.reader = null;
        return r;
      });
      if (s.t === 'assign') s.l = s.l.map(l => (isLocal(l) ? l : this.expr(l, env)));
    }
    targets(s).forEach((b, i) => { if (b !== null) this.set(env, b, facts[i]); });
    return env;
  }

  stat(s, env) {
    const branch = body => this.block(body, new Map(env));
    switch (s.t) {
      case 'local': case 'assign': return this.assign(s, env);
      case 'compound': {
        const fact = isLocal(s.l) ? this.fact({ t: 'bin', op: s.op, l: s.l, r: s.r }, env) : null;
        s.r = this.expr(s.r, env); s.l = this.expr(s.l, env);
        if (isLocal(s.l)) this.set(env, s.l.b, fact);
        return env;
      }
      case 'localfunc': env.delete(s.b); this.expr(s.f, env); return env;
      case 'call': s.e = this.expr(s.e, env); return env;
      case 'store': s.o = this.expr(s.o, env); s.n = this.expr(s.n, env); s.a = this.list(s.a, env); return env;
      case 'return': s.r = this.list(s.r, env); return null;
      case 'do': return this.block(s.b, env);
      case 'if': {
        let after = null;
        for (const c of s.cl) { c.c = this.expr(c.c, env); after = this.merge(after, branch(c.b)); }
        return this.merge(after, s.els ? branch(s.els) : env);
      }
      case 'while': return this.loop(s, env, at => { s.c = this.expr(s.c, at); return this.block(s.b, at); });
      case 'repeat': return this.loop(s, env, (at, loop) => {
        const end = this.merge(this.block(s.b, at), loop.continues);
        s.c = this.expr(s.c, end || new Map());
        return end;
      });
      case 'fornum':
        s.a = this.expr(s.a, env); s.b = this.expr(s.b, env); if (s.c) s.c = this.expr(s.c, env);
        return this.loop(s, env, at => { at.delete(s.v); return this.block(s.body, at); });
      case 'forin':
        s.ex = this.list(s.ex, env);
        return this.loop(s, env, at => { s.vs.forEach(b => at.delete(b)); return this.block(s.body, at); });
      case 'break': { const l = this.loops[this.loops.length - 1]; if (l) l.breaks = this.merge(l.breaks, env); return null; }
      case 'continue': { const l = this.loops[this.loops.length - 1]; if (l) l.continues = this.merge(l.continues, env); return null; }
      case 'goto': return null;
      case 'label': return new Map(); // reached from somewhere else
    }
    return env;
  }

  /** body(what is known at the start) -> what is known at the end of a round */
  loop(s, env, body) {
    const round = at => {
      const loop = { breaks: null, continues: null };
      this.loops.push(loop);
      const end = body(new Map(at), loop);
      this.loops.pop();
      return { ...loop, end: this.merge(end, loop.continues) };
    };
    let head = env;
    const moved = assignedIn(s);
    if ([...moved].some(b => env.has(b))) {
      for (;;) {
        this.dry++;
        const next = this.merge(head, round(head).end);
        this.dry--;
        if (this.same(next, head)) break;
        head = next;
      }
    }
    const { end, breaks } = round(head);
    return this.merge(s.t === 'repeat' ? end : head, breaks);
  }
}

const blocksOf = s => [...['b', 'body', 'els'].filter(k => Array.isArray(s[k])).map(k => [s, k]), ...(s.cl || []).map(c => [c, 'b'])];
/** Rewrites every list of statements, the inner ones first. */
function eachBlock(tree, rewrite) {
  const visit = (o, k) => {
    for (const s of o[k]) {
      blocksOf(s).forEach(([p, q]) => visit(p, q));
      walk(s.t === 'if' ? s.cl.map(c => c.c) : Object.keys(s).filter(k => !blocksOf(s).some(([, q]) => q === k)).map(k => s[k]), x => {
        if (x.t === 'func' && !x.seen) { x.seen = true; visit(x, 'body'); }
      });
    }
    o[k] = rewrite(o[k]);
  };
  visit(tree, 'body');
  walk(tree.body, x => { delete x.seen; });
}
const effects = e => (e.t === 'call' || e.t === 'method' ? [{ t: 'call', e }] : []);

/** Takes stores of keys out of the statements. */
function dropKeys(tree, needed) {
  const goneIn = s => targets(s).map((b, i) => b !== null && !needed.has(b) && !!s.r[i] && s.r[i].key === true);
  const mentions = new Map(), count = (b, n) => mentions.set(b, (mentions.get(b) || 0) + n);
  walk(tree.body, x => {
    if (isLocal(x)) count(x.b, 1);
    else if (x.t === 'assign') goneIn(x).forEach((gone, i) => { if (gone) count(x.l[i].b, -1); });
  });
  eachBlock(tree, list => list.flatMap(s => {
    if (s.t !== 'local' && s.t !== 'assign') return [s];
    const gone = goneIn(s), keep = (_, i) => !gone[i], isDecl = s.t === 'local';
    // registers that were only declared for the keys
    const unused = isDecl ? s.vs.map((b, i) => !mentions.get(b) && (gone[i] || i >= s.r.length) && !(i >= s.r.length && isMulti(s.r[s.r.length - 1]))) : [];
    if (!gone.includes(true) && !unused.includes(true)) return [s];
    const values = s.r.filter(keep);
    const left = isDecl ? [...s.vs.filter((_, i) => !gone[i] && !unused[i]), ...s.vs.filter((_, i) => gone[i] && !unused[i])] : s.l.filter(keep);
    // the last value must not fill more variables than before
    if (left.length > values.length && isMulti(values[values.length - 1])) values.push({ t: 'paren', e: values.pop() });
    if (!left.length) return values.flatMap(effects);
    return [isDecl ? { ...s, vs: left, r: values } : { ...s, l: left, r: values.length ? values : [{ t: 'nil' }] }];
  }));
}

// ---- lists ----------------------------------------------------------------------------------------------------------------------------------

const name = (...path) => path.reduce((o, k) => (o ? { t: 'index', o, k: { t: 'str', v: k } } : { t: 'global', v: k }), null);
const mentions = (x, b) => { let hit = false; walk(x, y => { if (isLocal(y) && y.b === b) hit = true; }); return hit; };
// evaluating it can neither do nor notice anything: constants, variables, members of libraries
const quiet = e => LITERALS.has(e.t) || ['local_', 'global', 'up', 'func'].includes(e.t) || (e.t === 'paren' && quiet(e.e)) || isMember(e);
const isMember = e => e.t === 'index' && e.k.t === 'str' && (e.o.t === 'global' || isMember(e.o));

/**
 * The argument list in statement s that ends in spread(b), when nothing with effects is evaluated before that list. Such a list was built in
 * the statement in front of it only because the compiler evaluates every argument on its own.
 */
function openListIn(s, b) {
  const isIt = e => e.t === 'spread' && isLocal(e.v) && e.v.b === b;
  let found = null, stop = false;
  const visitList = list => {
    list.forEach((e, i) => {
      if (stop || found) return;
      if (isIt(e)) { if (i === list.length - 1) found = list; else stop = true; } else visit(e);
    });
  };
  const visit = e => {
    if (stop || found || quiet(e)) return;
    switch (e.t) {
      case 'paren': case 'un': visit(e.e); return;
      case 'bin': visit(e.l); if (e.op === 'and' || e.op === 'or') { if (!found) stop = true; } else visit(e.r); return;
      case 'call': visit(e.f); visitList(e.a); break;
      case 'method': visit(e.o); visitList(e.a); break;
      case 'index': visit(e.o); visit(e.k); break;
    }
    if (!found) stop = true;
  };
  switch (s.t) {
    case 'local': case 'return': visitList(s.r); break;
    case 'assign': if (s.l.every(isLocal)) visitList(s.r); break;
    case 'call': visit(s.e); break;
    case 'forin': visitList(s.ex); break;
    case 'if': visit(s.cl[0].c); break;
  }
  return found;
}

/** f, list = ipairs, table.pack(g()); ... f(unpack(list, 1, list.n)) -> f(g()) */
function joinLists(tree) {
  const spreads = new Map(), matched = new Map(), add = (map, b) => map.set(b, (map.get(b) || 0) + 1);
  walk(tree.body, x => { if (x.t === 'spread' && isLocal(x.v)) add(spreads, x.v.b); });
  const consider = (list, apply) => {
    for (let i = 0; i + 1 < list.length; i++) {
      const s = list[i];
      if (s.t !== 'local' && s.t !== 'assign') continue;
      const names = targets(s), p = s.r.findIndex((e, j) => e.t === 'pack' && names[j] !== null && names[j] !== undefined);
      if (p < 0 || !s.r.slice(p + 1).every(quiet) || names.includes(null) || names.some(b => mentions(s.r[p], b))) continue;
      const into = openListIn(list[i + 1], names[p]);
      if (into) apply(s, p, names[p], into);
    }
    return list;
  };
  eachBlock(tree, list => consider(list, (s, p, b) => add(matched, b)));
  eachBlock(tree, list => consider(list, (s, p, b, into) => {
    if (matched.get(b) !== spreads.get(b)) return; // the list is needed somewhere else as well
    into.splice(-1, 1, ...s.r[p].a);
    s.r[p] = { t: 'num', v: 0, key: true };
  }));
}

/** t = {}; store(t, 0, a, b) -> t = { a, b } */
function joinItems(tree) {
  eachBlock(tree, list => {
    const out = [];
    for (const s of list) if (s.t !== 'store' || !intoConstructor(out, s)) out.push(...(s.t === 'store' ? itemByItem(s) : [s]));
    return out;
  });
}
function intoConstructor(out, s) {
  if (!isLocal(s.o) || s.n.t !== 'num' || s.a.some(e => mentions(e, s.o.b))) return false;
  let i = out.length - 1;
  while (i >= 0 && !((out[i].t === 'local' || out[i].t === 'assign') && targets(out[i]).includes(s.o.b))) { if (mentions(out[i], s.o.b)) return false; i--; }
  if (i < 0) return false;
  const def = out[i], p = targets(def).indexOf(s.o.b), table = def.r[p], items = s.a.map(v => ({ k: null, v }));
  if (!table || table.t !== 'table' || table.it.filter(x => !x.k).length !== s.n.v || (table.it.length && isMulti(table.it[table.it.length - 1].v))) return false;
  const isFree = !targets(def).some(b => b !== null && b !== s.o.b && s.a.some(e => mentions(e, b)));
  if (i === out.length - 1 && isFree && def.r.slice(p + 1).every(quiet)) { table.it.push(...items); return true; }
  // the items may need what is assigned together with the table or behind it: the whole constructor moves down
  if (!table.it.every(x => (!x.k || LITERALS.has(x.k.t)) && LITERALS.has(x.v.t))) return false;
  if (def.t === 'assign' && def.l.length === 1) out.splice(i, 1);
  else if (def.t === 'assign' && def.l.length === def.r.length) { def.l.splice(p, 1); def.r.splice(p, 1); }
  else if (p < def.r.length - 1) def.r[p] = { t: 'nil' };
  else {
    def.r.pop();
    if (isMulti(def.r[p - 1])) def.r[p - 1] = { t: 'paren', e: def.r[p - 1] };
  }
  out.push({ t: 'assign', l: [{ t: 'local_', b: s.o.b }], r: [{ t: 'table', it: [...table.it, ...items] }] });
  return true;
}
function itemByItem(s) {
  if (!quiet(s.o) || s.n.t !== 'num' || isMulti(s.a[s.a.length - 1])) return [s];
  return s.a.map((v, i) => ({ t: 'assign', l: [{ t: 'index', o: s.o, k: { t: 'num', v: s.n.v + i + 1 } }], r: [v] }));
}

// ---- registers ------------------------------------------------------------------------------------------------------------------------------

/**
 * a, t.x = v, w -> a = v; t.x = w: the compiler wrote moves between registers that do not disturb each other as one statement. Apart they are
 * easier to follow for everything that comes later.
 */
function separate(tree) {
  const captured = new Set();
  walk(tree.body, x => {
    if (x.t !== 'func') return;
    const own = declaredIn(x);
    walk(x.body, y => { if (isLocal(y) && !own.has(y.b)) captured.add(y.b); });
  });
  const apart = s => {
    if (s.t === 'local') return true;
    for (let i = 0; i < s.l.length; i++) {
      const b = isLocal(s.l[i]) ? s.l[i].b : null, later = [...s.r.slice(i + 1), ...s.l.slice(i + 1).filter(l => !isLocal(l))];
      if (b === null || captured.has(b) ? !later.every(quiet) : later.some(e => mentions(e, b))) return false;
    }
    return true;
  };
  eachBlock(tree, list => list.flatMap(s => {
    if ((s.t !== 'local' && s.t !== 'assign') || targets(s).length < 2 || !s.r.length || !apart(s)) return [s];
    const isDecl = s.t === 'local', names = isDecl ? s.vs : s.l, last = s.r.length - 1;
    if (s.r.length > names.length || (s.r.length < names.length && (isMulti(s.r[last]) || !isDecl))) return [s];
    const out = s.r.map((e, i) => (isDecl ? { t: 'local', vs: [names[i]], r: [e] } : { t: 'assign', l: [names[i]], r: [e] }));
    return s.r.length < names.length ? [...out, { t: 'local', vs: names.slice(s.r.length), r: [] }] : out;
  }));
}
/** Parentheses and steps the compiler adds. */
function tidy(tree) {
  const bare = e => { while (e && e.t === 'paren') e = e.e; return e; };
  walk(tree.body, x => {
    if (x.t === 'bin') { x.l = bare(x.l); x.r = bare(x.r); } else if (x.t === 'un') x.e = bare(x.e);
    else if (x.t === 'fornum' && x.c && x.c.t === 'num' && x.c.v === 1) x.c = null;
  });
}

/** For functions that went through the compiler: their variables are registers. */
function registers(tree) {
  tree.compiled = true;
  separate(tree);
  tidy(tree);
}

/** What is left becomes ordinary calls. @returns what cannot be expressed, or null */
function ordinary(tree) {
  let left = null;
  walk(tree.body, x => {
    const become = e => { for (const k of Object.keys(x)) delete x[k]; Object.assign(x, e); };
    if (x.t === 'pack') become({ t: 'call', f: name('table', 'pack'), a: x.a });
    else if (x.t === 'spread' && isLocal(x.v)) become({ t: 'call', f: name('table', 'unpack'), a: [x.v, { t: 'num', v: 1 }, { t: 'index', o: { ...x.v }, k: { t: 'str', v: 'n' } }] });
    else if (x.t === 'calc' && x.name) become({ t: 'call', f: name(...x.name.split('.')), a: x.a });
    else if (x.t === 'spread' || x.t === 'calc' || x.t === 'store' || x.t === 'inner') left = left || x.t;
    delete x.key;
  });
  return left;
}

/**
 * @param tree of native.js, is changed; `compiled` is set when it has gone through the compiler: its variables are registers then
 * @param run  (function of the interpreter, arguments) -> number
 * @returns {string|null} kind of node that still needs the interpreter
 */
function simplify(tree, run) {
  let compiled = false;
  walk(tree.body, x => { if (x.t === 'calc' || x.t === 'pack' || x.t === 'spread' || x.t === 'store') compiled = true; });
  if (!compiled) return ordinary(tree);
  const { needed } = new Keys(tree, run);
  dropKeys(tree, needed);
  joinLists(tree);
  dropKeys(tree, needed);
  joinItems(tree);
  registers(tree);
  return ordinary(tree);
}

module.exports = { simplify, registers };

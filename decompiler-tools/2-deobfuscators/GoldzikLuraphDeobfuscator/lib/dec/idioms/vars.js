'use strict';
/*
 * Local rewriting of statements next to each other: temporaries go into the only expression that uses them, copies of variables
 * disappear, tables are written as constructors, o.m(o, x) becomes o:m(x), x = x + 1 becomes x += 1 where the dialect has it.
 *
 * Every block is read once from top to bottom; `out` holds the finished statements and each new statement is first combined with the
 * last one as long as that is possible. This rebuilds nested expressions in one go, whatever their depth.
 */
const S = require('../scope');
const { eachSub, eachExpr, mapSub, mapExpr, mapBodies, isConst, isMulti, isTruthy, isFalsy, isNumber, same, effects, CALLS, THROWS, READS, leaves, ownEffects } = S;
const { simplify, TRUTH, bin, width, weight } = require('./expr');
const { mentions, isEmpty } = require('./sink');
const { compact, jumps, LINE } = require('./control');
const { isId, BUILTINS } = require('../naming/words');
const { HOST } = require('../globals');

const LIBRARY = /^(string|table|math|os|io|coroutine|bit32|bit|utf8|debug|buffer|task|Instance|Vector3|Vector2|CFrame|Color3|UDim2|UDim|Enum|TweenInfo|json|Random)$/;

class Variables {
  /** cx: { facts, dialect, compound: Set of operators } */
  constructor(cx) {
    this.cx = cx;
    this.vars = cx.facts.vars;
    this.changed = 0;
    this.here = null; // { list, at }: the statement that is being added
  }

  // Labels are no obstacle: they are statements of their own, so statements next to each other always run one after the other.
  function(f) {
    this.fn = f;
    f.body = this.block(f.body);
  }

  info(b) { return this.vars.get(b) || NOTHING; }

  block(list) {
    const out = [];
    list.forEach((s, at) => {
      mapBodies(s, b => this.block(b));
      this.here = { list, at };
      for (const part of this.apart(s)) this.push(out, part);
    });
    return out;
  }

  push(out, s) {
    s = this.methods(s);
    while (out.length) {
      const top = out[out.length - 1];
      const r = this.combine(top, s, out);
      if (r === null) break;
      this.changed++;
      if (r === top) return; // s went into the statement in front of it
      out.pop();
      s = this.methods(r);
    }
    s = this.single(s);
    if (s) out.push(s);
  }

  // ---- one statement ----
  single(s) {
    if (s.t === 'local') return this.declaration(uncut(s, s.vs));
    if (s.t === 'assign') return this.assignment(uncut(s, s.l));
    if (s.t === 'localfunc' && s.b.helper && this.unused(s.b)) {
      this.changed++;
      return null;
    }
    if (s.t === 'forin' || s.t === 'fornum') this.loopVariables(s);
    if (s.t === 'forin') return this.iterator(s);
    return s;
  }

  // `for _, x in ... do local y = x` where nothing else reads x: y is the loop variable, the body gives it another value later on
  loopVariables(s) {
    const own = s.t === 'forin' ? s.vs : [s.v];
    for (let [top] = s.body; top && top.t === 'local' && top.vs.length === 1 && top.r.length === 1 && top.r[0].t === 'local_'; [top] = s.body) {
      const x = top.r[0].b, [y] = top.vs, v = this.info(x), w = this.info(y);
      if (!own.includes(x) || v.nr !== 1 || v.nw || w === NOTHING || y.attr) return;
      for (const r of w.refs) r.e.b = x;
      for (const fact of ['refs', 'nr', 'nw', 'captured', 'cw']) v[fact] = w[fact];
      Object.assign(w, { refs: [], nr: 0, nw: 0 });
      if (y.isSource) x.isSource = true;
      s.body.shift();
      this.changed++;
    }
  }

  // `for k, v in t, nil, nil do`: missing values are nil anyway
  iterator(s) {
    const { ex } = s;
    while (ex.length > 1 && ex[ex.length - 1].t === 'nil' && !isMulti(ex[ex.length - 2])) {
      ex.pop();
      this.changed++;
    }
    return s;
  }

  declaration(s) {
    if (s.vs.some(b => b.attr)) return s;
    if (s.r.length === s.vs.length) this.aliases(s);
    if (!s.vs.length) {
      this.changed++;
      return null;
    }
    // unused variables: "local x = 5", the last names of "local a, b = f()"
    while (s.vs.length && this.unused(s.vs[s.vs.length - 1])) {
      const i = s.vs.length - 1;
      if (i >= s.r.length || (s.r.length > s.vs.length)) {
        if (!i && s.r.length) break; // local x = f(): stays a declaration unless the value is pure
        s.vs.pop();
      } else if (s.r.length === s.vs.length && removable(s.r[i])) {
        s.vs.pop();
        this.forget(s.r.pop());
      } else break;
      this.changed++;
    }
    if (!s.vs.length) return null;
    if (s.vs.length === 1 && s.r.length === 1 && s.r[0].t === 'func') {
      this.changed++;
      return { t: 'localfunc', p: s.p, b: s.vs[0], f: s.r[0] };
    }
    if (s.r.length === s.vs.length && s.r.length && s.r.every(e => e.t === 'nil')) s.r = s.vs.length > 1 ? [] : s.r;
    return s;
  }

  // `local game2 = game`: the global itself is easier to read, as long as the program never gives it another value
  aliases(s) {
    for (let i = s.vs.length - 1; i >= 0; i--) {
      const e = s.r[i], v = this.info(s.vs[i]);
      if (e.t !== 'global' || !HOST.has(e.v) || v === NOTHING || v.nw || v.b.attr) continue;
      const known = this.cx.facts.globals.get(e.v);
      if (known && known.w) continue;
      for (const { e: use } of v.refs) {
        use.t = 'global';
        use.v = e.v;
        delete use.b;
      }
      v.refs = [];
      v.nr = 0;
      s.vs.splice(i, 1);
      s.r.splice(i, 1);
      this.changed++;
    }
  }

  unused(b) {
    const v = this.info(b);
    return v !== NOTHING && !v.nr && !v.nw && !b.isSource;
  }

  assignment(s) {
    if (s.l.length !== 1 || s.r.length !== 1) return s;
    const [l] = s.l, [r] = s.r;
    if (l.t === 'local_') {
      const v = this.info(l.b);
      if (v !== NOTHING && !v.nr && !v.captured && !l.b.isSource) { // nobody reads it
        if (removable(r)) {
          this.forget(r);
          v.nw--;
          this.changed++;
          return null;
        }
        if (r.t === 'call' || r.t === 'method') {
          v.nw--;
          this.changed++;
          return { t: 'call', p: s.p, e: r };
        }
      }
      if (r.t === 'local_' && r.b === l.b) {
        v.nw--;
        v.nr--;
        this.changed++;
        return null;
      }
    }
    if (r.t === 'bin' && this.cx.compound.has(r.op) && same(l, r.l) && isPath(l)) {
      this.changed++;
      if (l.t === 'local_') this.info(l.b).nr--;
      return { t: 'compound', p: s.p, op: r.op, l, r: r.r };
    }
    return s;
  }

  // ---- calls: o.name(o, ...) ----
  methods(s) {
    const visit = e => {
      if (e.t === 'func') return e;
      mapSub(e, visit);
      return this.method(e);
    };
    mapExpr(s, visit);
    return s;
  }
  method(e) {
    if (e.t !== 'call' || !e.a.length || e.f.t !== 'index' || e.f.k.t !== 'str' || !isId(e.f.k.v) || e.f.safe || e.safe) return e;
    if (!isPath(e.f.o) || !same(e.f.o, e.a[0]) || (e.f.o.t === 'global' && LIBRARY.test(e.f.o.v))) return e;
    this.changed++;
    this.forget(e.a[0]);
    return { t: 'method', o: e.f.o, name: e.f.k.v, a: e.a.slice(1) };
  }
  // An expression has been dropped: its variables are read less often.
  forget(e) { S.deepExpr(e, x => { if (x.t === 'local_') this.info(x.b).nr--; }); }

  // ---- two statements ----
  // Returns null (nothing to do), the statement that replaces both, or `top` itself when s was added to it.
  combine(top, s, out) {
    if (s.t === 'assign' && s.l.length === 1 && s.r.length === 1) {
      const r = this.initial(top, s) || this.field(top, s, out) || this.swap(top, s, out) || this.several(s, out);
      if (r) return r;
    }
    if (top.t === 'localfunc') return this.inline({ ...top, vs: [top.b], r: [top.f] }, s);
    if (top.t !== 'local' || top.vs.length !== 1 || top.r.length !== 1 || top.vs[0].attr) return null;
    if (s.t === 'while' && s.c.t === 'bin') {
      const r = this.counted(top, s);
      if (r) return r;
    }
    return this.step(top, s) || this.copy(top, s) || this.passedOn(top, s) || this.unread(top, s) || this.inline(top, s);
  }

  // local x = a; if x then local y = b end, and nobody reads y  ->  local y = a and b
  // In the byte code both are one variable. Without a use of it nothing shows that its two values belong together.
  unread(top, s) {
    const [x] = top.vs, [a] = top.r, v = this.info(x);
    if (s.t !== 'if' || s.els || s.cl.length !== 1 || s.cl[0].b.length !== 1 || v.nr !== 1 || v.nw || v.captured) return null;
    const [{ c, b: [inner] }] = s.cl, isNegated = c.t === 'un' && c.op === 'not', tested = isNegated ? c.e : c;
    if (tested.t !== 'local_' || tested.b !== x || inner.t !== 'local' || inner.vs.length !== 1 || inner.r.length !== 1 || inner.vs[0].attr) return null;
    const w = this.info(inner.vs[0]), [b] = inner.r;
    if (w === NOTHING || w.nr || w.nw || !compact(b)) return null;
    v.nr = 0;
    return { ...inner, p: top.p, r: [simplify(bin(isNegated ? 'or' : 'and', a, b))] };
  }

  // local packed = table.pack(f()); return table.unpack(packed, 1, packed.n)  ->  return f()
  // The decompiler saves all values of a call where something stands between the call and their use, such as a test of a key that is gone by now.
  passedOn(top, s) {
    const [list] = top.vs, [e] = top.r, v = this.info(list), isList = x => x.t === 'local_' && x.b === list;
    if (v.nr !== 2 || v.nw || v.captured || !this.isListCall(e, 'pack') || e.a.length !== 1 || !isMulti(e.a[0])) return null;
    const spot = this.find(s, list, effects(e, this.cx.facts), false), all = spot && spot.parent;
    if (!all || !this.isListCall(all, 'unpack') || all.a.length !== 3 || !isList(all.a[0]) || all.a[1].t !== 'num' || all.a[1].v !== 1) return null;
    const [, , n] = all.a;
    if (n.t !== 'index' || !isList(n.o) || n.k.t !== 'str' || n.k.v !== 'n') return null;
    v.nr = 0;
    const put = y => (y === all ? e.a[0] : y.t === 'func' ? y : mapSub(y, put));
    mapExpr(s, put);
    return s;
  }
  // table.pack(..), or the function that stands for it in the output for hosts without one
  isListCall(e, name) {
    if (e.t !== 'call') return false;
    if (e.f.t === 'global') return name === 'unpack' && e.f.v === name && this.isBuiltin(name);
    return e.f.t === 'local_' ? e.f.b.helper === name : e.f.t === 'index' && e.f.o.t === 'global' && e.f.o.v === 'table' && e.f.k.t === 'str' && e.f.k.v === name;
  }

  // local old = t.n; t.n = old + 1  ->  t.n += 1
  // The compiler of v14 takes the operator apart like this and never frees the register of the old value, so it looks like a variable of the
  // source. A call on the right may give a variable another object, then it matters which one is changed.
  step(top, s) {
    if (s.t !== 'assign' || s.l.length !== 1 || s.r.length !== 1) return null;
    const [b] = top.vs, [old] = top.r, [l] = s.l, [r] = s.r, v = this.info(b);
    if (r.t !== 'bin' || !this.cx.compound.has(r.op) || r.l.t !== 'local_' || r.l.b !== b || v.nr !== 1 || v.nw || v.captured) return null;
    if (old.t !== 'index' || !isPath(old) || !same(l, old)) return null;
    const isFixed = old.o.t === 'local_' && !this.info(old.o.b).cw && isConst(old.k);
    if (!isFixed && effects(r.r, this.cx.facts) & CALLS) return null;
    v.nr = 0;
    this.forget(old);
    return { t: 'compound', p: s.p, op: r.op, l, r: r.r };
  }

  // local x; x = v    local x = nil; x = v    local x = a; x = x and b
  initial(top, s) {
    const [l] = s.l, [v] = s.r;
    if (l.t !== 'local_') return null;
    if (top.t === 'local' && top.vs.length === 1 && top.vs[0] === l.b && !l.b.attr && top.r.length <= 1) {
      const info = this.info(l.b), before = top.r[0];
      const merged = this.logical(before, l, v);
      if (merged) {
        info.nw--;
        info.nr--;
        return { ...top, r: [merged] };
      }
      if (mentions(v, l.b)) {
        if (v.t !== 'func' || before) return null;
        info.nw--;
        return { t: 'localfunc', p: s.p, b: l.b, f: v };
      }
      if (before && !removable(before)) return null;
      if (before) this.forget(before);
      info.nw--;
      return { t: 'local', p: s.p, vs: top.vs, r: [v] };
    }
    if (top.t === 'assign' && top.l.length === 1 && top.r.length === 1 && top.l[0].t === 'local_' && top.l[0].b === l.b) {
      const info = this.info(l.b);
      if (info.captured && effects(v) & CALLS) return null; // the called function may look at the variable
      const merged = this.logical(top.r[0], l, v);
      if (merged) {
        info.nw--;
        info.nr--;
        return { ...top, r: [merged] };
      }
      if (!mentions(v, l.b) && removable(top.r[0])) { // overwritten at once
        this.forget(top.r[0]);
        info.nw--;
        return s;
      }
    }
    return null;
  }
  // x = a; x = x and b  ->  a and b
  logical(a, x, v) {
    if (!a || v.t !== 'bin' || (v.op !== 'and' && v.op !== 'or') || !same(v.l, x) || mentions(v.r, x.b)) return null;
    if (!compact(a) || !compact(v.r) || width(a) + width(v.r) > LINE - 20 || weight(a) + weight(v.r) > 5) return null;
    return simplify(bin(v.op, a, v.r));
  }

  // t.k = v right behind local t = { ... }
  // local t = { k = f() }  ->  local t = {} t.k = f()      when it gets its other fields later on
  apart(s) {
    const [e] = s.t === 'local' && s.vs.length === 1 ? s.r : [], [item] = e && e.t === 'table' ? e.it : [];
    if (!item || e.it.length > 1 || !item.k || !isConst(item.k) || !isMulti(item.v) || !this.isFilledLater(s.vs[0])) return [s];
    const [b] = s.vs;
    this.changed++;
    this.info(b).nr++;
    return [{ ...s, r: [{ ...e, it: [] }] }, { t: 'assign', p: s.p, l: [{ t: 'index', o: { t: 'local_', b }, k: item.k }], r: [item.v] }];
  }

  // Are there more statements that fill the table, with other work between them? A constructor with one field of many would only confuse.
  isFilledLater(b) {
    const { list, at } = this.here, rest = list.slice(at + 1);
    const isField = s => s.t === 'assign' && s.l.length === 1 && s.l[0].t === 'index' && s.l[0].o.t === 'local_' && s.l[0].o.b === b && isConst(s.l[0].k);
    const goesOn = rest.length > 0 && isField(rest[0]) && !rest[0].r.some(e => mentions(e, b));
    return !goesOn && rest.filter(isField).length > 1;
  }

  field(top, s, out) {
    const [l] = s.l, [v] = s.r;
    if (l.t !== 'index' || l.o.t !== 'local_' || top.t !== 'local' || top.vs.length !== 1 || top.vs[0] !== l.o.b || top.r.length !== 1) return null;
    const [t] = top.r, { b } = l.o;
    if (t.t !== 'table' || mentions(l.k, b) || mentions(v, b) || !isConst(l.k) || l.k.t === 'nil') return null;
    const info = this.info(b);
    if (info.nw) return null;
    const last = t.it[t.it.length - 1];
    if (last && !last.k && isMulti(last.v)) return null; // { f() } takes all values: its length is unknown
    if (t.it.some(x => x.k && same(x.k, l.k))) return null;
    if (v.t === 'func' && !this.isOptions(b, t, out)) return null;
    if (!t.it.length && isMulti(v) && this.isFilledLater(b)) return null;
    if (l.k.t === 'num') {
      const listed = t.it.every(x => !x.k), next = t.it.length + 1;
      if (listed && l.k.v === next && isTruthy(v)) {
        t.it.push({ k: null, v });
        info.nr--;
        return top;
      }
      if (listed && l.k.v >= 1 && l.k.v <= next) return null;
    } else if (l.k.t !== 'str') return null;
    t.it.push({ k: l.k, v });
    info.nr--;
    return top;
  }
  // A table with functions is only written in one piece when it is an argument or the like; modules keep "function M.name()".
  isOptions(b, t) {
    const { refs } = this.info(b);
    if (t.it.some(x => x.v.t === 'func')) return true;
    const uses = refs.filter(r => r.fn === this.fn).length;
    return refs.length === uses && this.finalUses(b) <= 1;
  }
  // Uses of a table that are no "t.k = v" statements.
  finalUses(b) {
    if (!this.stores) {
      this.stores = new Map();
      S.walk(this.cx.main.body, { stat: s => {
        if (s.t !== 'assign' || s.l.length !== 1 || s.l[0].t !== 'index' || s.l[0].o.t !== 'local_') return;
        this.stores.set(s.l[0].o.b, (this.stores.get(s.l[0].o.b) || 0) + 1);
      } });
    }
    return this.info(b).refs.length - (this.stores.get(b) || 0);
  }

  // local t = a; a = b; b = t
  swap(top, s, out) {
    const [b] = s.l, [t] = s.r, first = out[out.length - 2];
    if (t.t !== 'local_' || !first || first.t !== 'local' || first.vs.length !== 1 || first.vs[0] !== t.b || first.r.length !== 1) return null;
    if (top.t !== 'assign' || top.l.length !== 1 || top.r.length !== 1) return null;
    const [a] = top.l, info = this.info(t.b);
    if (info.nr !== 1 || info.nw || info.captured || t.b.isSource || !same(first.r[0], a) || !same(top.r[0], b) || !isPath(a) || !isPath(b)) return null;
    out.splice(out.length - 2, 1);
    return { t: 'assign', p: first.p, l: [a, b], r: [top.r[0], first.r[0]] };
  }

  // local a, b = f(); y = b; x = a  ->  x, y = f()
  several(s, out) {
    const isResult = (b, { l, r }) => l.length === 1 && r.length === 1 && r[0].t === 'local_' && r[0].b === b;
    let n = 1; // stores up to s, all of them behind the call
    while (n <= out.length && out[out.length - n].t === 'assign') n++;
    const first = out[out.length - n];
    if (n < 2 || !first || first.t !== 'local' || first.vs.length !== n || first.r.length !== 1 || !isMulti(first.r[0])) return null;
    const stores = [...out.slice(out.length - n + 1), s], targets = [];
    if (first.vs.some(b => { const v = this.info(b); return v.nr !== 1 || v.nw || v.captured || b.attr || b.isSource; })) return null;
    for (const b of first.vs) {
      const store = stores.find(x => isResult(b, x));
      if (!store || targets.some(l => same(l, store.l[0]))) return null;
      targets.push(store.l[0]);
    }
    // a, b = f() stores the last value first, only Luau starts with the first one; nobody notices the order of variables
    const inOrder = stores.every((x, i) => isResult(first.vs[this.cx.dialect === 'luau' ? i : n - 1 - i], x));
    if (!targets.every(l => l.t === 'local_' || l.t === 'global' || (inOrder && this.isFixedPlace(l, targets)))) return null;
    for (const b of first.vs) Object.assign(this.info(b), { refs: [], nr: 0 });
    out.splice(out.length - n, n - 1);
    return { t: 'assign', p: first.p, l: targets, r: first.r };
  }
  // t.name, whatever a call in between does and whichever of the targets gets its value first
  isFixedPlace(l, targets) {
    const isFixed = e => isConst(e) || (e.t === 'local_' && !(this.info(e.b).captured && this.info(e.b).nw) && !targets.some(x => x.b === e.b));
    return l.t === 'index' && l.o.t === 'local_' && isFixed(l.o) && isFixed(l.k);
  }

  // local i = 1; while i <= n do ...; i = i + 1 end  ->  for i = 1, n do ... end
  counted(top, s) {
    const [i] = top.vs, [start] = top.r, v = this.info(i), { c, b } = s, last = b[b.length - 1];
    if (v === NOTHING || v.captured || v.nw !== 1 || !isNumber(start) || c.l.t !== 'local_' || c.l.b !== i || !last) return null;
    let step = null;
    if (last.t === 'compound' && last.op === '+' && same(last.l, c.l)) step = last.r;
    else if (last.t === 'compound' && last.op === '-' && same(last.l, c.l) && last.r.t === 'num') step = { ...last.r, v: -last.r.v };
    else if (last.t === 'assign' && last.l.length === 1 && last.r.length === 1 && same(last.l[0], c.l) && last.r[0].t === 'bin' &&
      /^[+-]$/.test(last.r[0].op) && same(last.r[0].l, c.l) && last.r[0].r.t === 'num') step = { ...last.r[0].r, v: last.r[0].op === '+' ? last.r[0].r.v : -last.r[0].r.v };
    if (!step || step.t !== 'num' || !Number.isInteger(step.v) || !step.v || !Number.isInteger(start.v)) return null;
    if (c.op !== (step.v > 0 ? '<=' : '>=')) return null;
    const limit = c.r;
    if (!(limit.t === 'num' && Number.isInteger(limit.v))) return null;
    if (jumps(b, 'continue')) return null;
    let inside = 0;
    S.walk([s], { expr: e => { if (e.t === 'local_' && e.b === i) inside++; } });
    if (inside !== v.refs.length) return null; // still needed behind the loop
    return { t: 'fornum', p: s.p, v: i, a: start, b: limit, c: step.v === 1 ? null : step, body: b.slice(0, -1) };
  }

  // local a = b, neither of them ever changes: a is b
  copy(top, s) {
    const [a] = top.vs, [e] = top.r;
    if (e.t !== 'local_') return null;
    const v = this.info(a), w = this.info(e.b);
    if (v === NOTHING || w === NOTHING || v.nw || w.nw || w.kind === 'unknown' || a.isSource) return null;
    for (const r of v.refs) r.e.b = e.b;
    w.refs.push(...v.refs);
    w.nr += v.nr - 1;
    w.captured = w.captured || v.captured;
    v.refs = [];
    v.nr = 0;
    return s;
  }

  // The temporary in front goes into s when s uses it once, in a place where it is evaluated at the same moment.
  inline(top, s) {
    const [x] = top.vs, [e] = top.r, v = this.info(x);
    if (v === NOTHING || v.nr !== 1 || v.nw || x.isSource) return null;
    const fx = effects(e, this.cx.facts);
    if (v.captured) return isConst(e) && !(e.t === 'str' && e.v.length > 40) ? this.anywhere(top, s, x, e) : null;
    const spot = this.find(s, x, fx, e.t === 'local_' && this.info(e.b).cw);
    if (!spot || !(this.wanted(e, spot, s) || (spot.method && x.register && this.isCallee(e)))) return null;
    v.nr = 0;
    if (spot.method && !(x.register && this.isCallee(e))) {
      this.forget(spot.call.a[0]);
      const { call } = spot;
      const put = y => (y === call ? { t: 'method', o: e.o, name: e.k.v, a: call.a.slice(1) } : y.t === 'func' ? y : mapSub(y, put));
      mapExpr(s, put);
      return s;
    }
    const put = y => (y === spot.e ? e : y.t === 'func' ? y : mapSub(y, put));
    mapExpr(s, put);
    return s;
  }
  // f = pcall; f(...): nobody writes that, the compiler does when it takes a call apart
  isCallee(e) { return e.t === 'local_' || e.t === 'global' || isLibraryPath(e); }
  // A constant used in a closure further down.
  anywhere(top, s, x, e) {
    if (!S.walk || !mentionsStat(s, x)) return null;
    let done = false;
    const put = y => {
      if (y.t === 'local_' && y.b === x) { done = true; return { ...e }; }
      if (y.t === 'func') { inBody(y.body); return y; }
      return mapSub(y, put);
    };
    const inBody = list => { for (const z of list) { mapExpr(z, put); S.eachBody(z, inBody); } };
    inBody([s]);
    if (done) this.info(x).nr = 0;
    return done ? s : null;
  }

  // Looks for the use of x among the expressions s evaluates exactly once. Everything evaluated in front of it now runs before the
  // temporary's value, so it must not matter which comes first (fx: effects of that value). A local variable as operand is read when
  // the operator runs, behind the calls in the other operands: a variable functions can change (late) must not get such a place.
  // Two operations that may run metamethods keep their order as well: the author had a reason to work one of them out in advance.
  find(s, x, fx, late) {
    if (s.t === 'while' || s.t === 'repeat' || s.t === 'do' || s.t === 'localfunc') return null;
    let result = null, blocked = false;
    const block = () => { blocked = true; };
    const visit = (e, parent, role, sure) => {
      if (result && late && effects(e) & CALLS) block();
      if (result || blocked) return;
      if (e.t === 'local_' && e.b === x) {
        if (!sure && fx & (CALLS | THROWS)) block();
        else result = { e, parent, role };
        return;
      }
      switch (e.t) {
        case 'local_': if (fx & CALLS && this.info(e.b).cw) block(); return;
        case 'global': if (fx & CALLS && !this.isBuiltin(e.v)) block(); return;
        case 'func': if (mentions(e, x)) block(); return;
        case 'bin': case 'ifexp':
          if (e.t === 'ifexp' || e.op === 'and' || e.op === 'or') {
            const [first, ...rest] = e.t === 'ifexp' ? [e.c, e.a, e.b] : [e.l, e.r];
            visit(first, e, 'operand', sure);
            for (const r of rest) visit(r, e, 'operand', false);
            return;
          }
          visit(e.l, e, 'operand', sure);
          visit(e.r, e, 'operand', sure);
          if (!result && (fx & CALLS || (fx & THROWS && ownEffects(e) & THROWS))) block();
          return;
        case 'call': case 'method': {
          if (e.t === 'method') {
            visit(e.o, e, 'object', sure);
            if (!result && fx & (CALLS | THROWS)) block(); // the method is looked up before the arguments
          } else if (e.f.t === 'local_' && e.f.b === x) { visit(e.f, e, 'callee', sure); return; } else if (!isLibrary(e.f)) visit(e.f, e, 'object', sure);
          e.a.forEach((a, i) => visit(a, e, i === e.a.length - 1 ? 'last' : 'argument', sure));
          if (!result && fx) block(); // a call before the value
          return;
        }
        case 'index':
          if (isLibraryPath(e)) return;
          visit(e.o, e, 'object', sure);
          visit(e.k, e, 'operand', sure);
          if (!result && fx & (CALLS | THROWS)) block();
          return;
        case 'table':
          e.it.forEach((it, i) => {
            if (it.k) visit(it.k, e, 'operand', sure);
            visit(it.v, e, !it.k && i === e.it.length - 1 ? 'last' : 'item', sure);
          });
          return;
        case 'un': visit(e.e, e, 'operand', sure); if (!result && fx & (CALLS | THROWS) && e.op !== 'not') block(); return;
      }
      eachSub(e, y => visit(y, e, 'operand', sure));
    };
    if (s.t === 'if') visit(s.cl[0].c, s, 'condition', true);
    else {
      let n = 0;
      eachExpr(s, () => { n++; });
      eachExpr(s, (e, key) => {
        n--;
        if (s.t === 'assign' && key === 'l') {
          if (e.t !== 'local_') eachSub(e, y => visit(y, e, 'object', true));
          return;
        }
        visit(e, s, !n && s.t !== 'fornum' && s.t !== 'compound' ? 'last' : s.t === 'fornum' ? 'operand' : 'argument', true);
      });
    }
    if (!result || blocked) return null;
    if (result.role === 'callee') {
      result.call = result.parent;
      result.method = true;
    }
    return result;
  }

  isBuiltin(name) {
    const g = this.cx.facts.globals.get(name);
    return BUILTINS.has(name) && !(g && g.w);
  }

  // Is the statement easier to read with the value in place?
  wanted(e, spot, s) {
    if (spot.method) {
      const { call } = spot;
      return e.t === 'index' && e.k.t === 'str' && isId(e.k.v) && call.a.length > 0 && isPath(e.o) && same(e.o, call.a[0]) &&
        !(e.o.t === 'global' && LIBRARY.test(e.o.v));
    }
    // the last place of a list would take all values of a call
    const single = s.t === 'local' ? s.vs.length === s.r.length : s.t === 'assign' && s.l.length === s.r.length;
    if (isMulti(e) && spot.role === 'last' && !(spot.parent === s && single)) return false;
    if (isConst(e)) return e.t !== 'str' || e.v.length <= 60;
    if (e.t === 'local_' || e.t === 'global') return true;
    if (e.t === 'func') {
      if (s.t === 'assign') return spot.parent !== s || (s.l.length === 1 && s.l[0].t !== 'local_');
      return s.t === 'return' || (spot.parent !== s && s.t !== 'if');
    }
    if (e.t === 'table') return s.t !== 'if' && spot.role !== 'object' && !(spot.parent === s && s.t === 'local');
    if (spot.e.b.register) return true; // no variable of the author
    const total = this.width(s) + width(e);
    if (total > LINE) return false;
    if (e.t === 'bin' || e.t === 'un' || e.t === 'ifexp') return weight(e) + this.weight(s) <= 6;
    if (s.t === 'if' || s.t === 'return') {
      if (e.t === 'index') return weight(e) === 0 && width(e) <= 40 && this.weight(s) <= 3;
      return s.t === 'if' && width(e) <= 60 && this.weight(s) <= 1 && isTest(spot, s);
    }
    return false;
  }
  width(s) {
    let n = 0;
    if (s.t === 'if') return width(s.cl[0].c);
    eachExpr(s, e => { n += width(e); });
    return n;
  }
  weight(s) {
    let n = 0;
    if (s.t === 'if') return weight(s.cl[0].c);
    eachExpr(s, e => { n += weight(e); });
    return n;
  }
}

const NOTHING = { nr: 1e9, nw: 1e9, captured: true, cw: true, refs: [], kind: 'unknown' };

// "if x then", "if not x then", "if x == 5 then"
function isTest(spot, s) {
  const { c } = s.cl[0];
  if (c === spot.e || (c.t === 'un' && c.e === spot.e)) return true;
  return c.t === 'bin' && c.l === spot.e && isConst(c.r);
}

function mentionsStat(s, b) {
  let found = false;
  S.walk([s], { expr: e => { if (e.t === 'local_' && e.b === b) found = true; } });
  return found;
}

// Values that can be left out: nothing happens while they are worked out.
const removable = e => !(effects(e) & (CALLS | THROWS)) && e.t !== 'func' && !(e.t === 'table' && e.it.length) && e.t !== 'vararg' || e.t === 'vararg';

// A variable or a chain of constant fields: reading it twice gives the same object.
function isPath(e) {
  if (e.t === 'local_' || e.t === 'global') return true;
  return e.t === 'index' && !e.safe && (isConst(e.k) || e.k.t === 'local_') && isPath(e.o);
}
// Enum.KeyCode.E
const isLibraryPath = e => isLibrary(e) || (e.t === 'index' && e.k.t === 'str' && isLibraryPath(e.o));
const isLibrary = e => e.t === 'index' && e.o.t === 'global' && LIBRARY.test(e.o.v) && e.k.t === 'str';

/** `local x = (...)`, `a, b = 1, (f())`: as many values as variables, so the brackets cut nothing off. */
function uncut(s, targets) {
  const last = s.r[s.r.length - 1];
  if (last && s.r.length === targets.length && last.t === 'paren' && isMulti(last.e)) s.r[s.r.length - 1] = last.e;
  return s;
}

module.exports = { Variables, isPath, READS, isEmpty, isFalsy, TRUTH, leaves };

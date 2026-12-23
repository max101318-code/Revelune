'use strict';
// Interpreter source (AST) -> closures that run on abstract values. `M` is the machine (machine.js): M.E frame, M.P provenance of the static values
// in the frame (which state components they were read from), M.reads log of the components read so far in this node.
// Statement closures return a completion code; heads (dispatch loops) end the current node instead of looping.
const { Abs, VTab, VClosure, Multi, NONE, PEError, isStatic, plainKey, isNumber, RT } = require('./values');
const { inlineCall, strip } = require('./analyse');
const { LuaTable, LuaFloat, R } = RT;

const NEXT = 0, BREAK = 1, CONTINUE = 2, RETURN = 3, HEAD = 4, JUMP = 5; // JUMP: a goto on its way to the label M.label
const isMulti = x => x.t === 'call' || x.t === 'method' || x.t === 'vararg';

// ---- expressions ----------------------------------------------------------------------------------------------------

function expr(u, x) {
  const c = u.code.get(x);
  if (c) return c;
  const f = makeExpr(u, x);
  u.code.set(x, f);
  return f;
}

function makeExpr(u, x) {
  switch (x.t) {
    case 'nil': return () => undefined;
    case 'true': return () => true;
    case 'false': return () => false;
    case 'num': return literal(x);
    case 'str': { const v = x.v; return () => v; }
    case 'local_': {
      const i = u.slot(x.b);
      return M => { const p = M.P[i]; if (p !== null) M.note(p); return M.E[i]; }; // may be a Lost value: only its use is a problem
    }
    case 'global': { const n = x.v; return M => M.global(n); }
    case 'paren': return isMulti(x.e) ? first(u, x.e) : expr(u, x.e);
    case 'call': case 'method': case 'vararg': return first(u, x);
    case 'index': {
      const o = expr(u, x.o), k = expr(u, x.k);
      return M => {
        const t = o(M), i = k(M);
        if (t instanceof LuaTable && t.meta === null && typeof i === 'number') { const v = t.get(i); if (v !== undefined && typeof v !== 'object') return v; }
        return M.get(t, i);
      };
    }
    case 'func': return M => new VClosure(x, M.E, u);
    case 'ifexp': {
      const c = test(u, x.c), a = expr(u, x.a), b = expr(u, x.b);
      return M => (c(M) ? a(M) : b(M));
    }
    case 'un': {
      const e = expr(u, x.e), op = x.op;
      return M => M.un(op, e(M));
    }
    case 'bin': return binary(u, x);
    case 'table': return table(u, x);
  }
  throw new PEError('expression ' + x.t);
}

// 1.0 and integers beyond 2^53 are numbers of their own where numbers have subtypes
function literal(x) {
  const { v } = x;
  if (!x.fl && x.i64 === undefined) return () => v;
  const exact = x.fl ? new LuaFloat(v) : R.fromBig(BigInt(x.i64));
  return M => (M.floats ? exact : v);
}

function first(u, x, kills) {
  const f = multi(u, x, kills);
  return M => { const m = f(M); return m.pre.length ? m.pre[0] : m.tail ? M.tailGet(m.tail, 1) : undefined; };
}

function binary(u, x) {
  const op = x.op, l = expr(u, x.l), r = expr(u, x.r);
  if (op === 'and' || op === 'or') {
    const stop = op === 'or';
    return M => {
      const r0 = M.reads.length, a = l(M), t = M.truth(a);
      if (typeof t === 'boolean') { M.control(r0); return t === stop ? a : r(M); }
      const [d, kept] = M.decideHeld(a);
      return d === stop ? kept : r(M);
    };
  }
  switch (op) {
    case '+': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' && !M.floats ? a + b : M.bin(op, a, b); };
    case '-': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' && !M.floats ? a - b : M.bin(op, a, b); };
    case '*': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' && !M.floats ? a * b : M.bin(op, a, b); };
    case '==': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a === b : M.bin(op, a, b); };
    case '~=': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a !== b : M.bin(op, a, b); };
    case '<': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a < b : M.bin(op, a, b); };
    case '<=': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a <= b : M.bin(op, a, b); };
    case '>': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a > b : M.bin(op, a, b); };
    case '>=': return M => { const a = l(M), b = r(M); return typeof a === 'number' && typeof b === 'number' ? a >= b : M.bin(op, a, b); };
  }
  return M => { const a = l(M), b = r(M); return M.bin(op, a, b); };
}

function table(u, x) {
  const items = x.it.map((it, i) => ({
    k: it.k === null ? null : expr(u, it.k),
    v: expr(u, it.v), many: it.k === null && i === x.it.length - 1 && isMulti(it.v) ? multi(u, it.v) : null,
  }));
  return M => {
    const t = new VTab();
    let n = 1;
    for (const it of items) {
      if (it.many) {
        const m = it.many(M);
        for (const v of m.pre) M.keep(t, n++, v);
        if (m.tail) { t.tail = m.tail; t.shift = n - 1; t.pack = true; }
      } else if (it.k === null) M.keep(t, n++, it.v(M));
      else { const k = plainKey(it.k(M)); if (k === 'n') t.pack = t.counted = true; M.keep(t, k, it.v(M)); }
    }
    return t;
  };
}

// expression in a context that takes all values
// kills: interpreter locals that nothing reads any more once the arguments are known
function multi(u, x, kills) {
  if (x.t === 'vararg') return M => M.varargs;
  const args = list(u, x.a);
  if (x.t === 'method') {
    const o = expr(u, x.o), name = x.name;
    return M => {
      const r0 = M.reads.length, s = o(M), f = M.get(s, name), a = args(M), fromState = M.reads.length > r0 && !isStatic(s);
      if (kills) M.release(kills);
      return M.apply(f, [s, ...a.pre], a.tail, fromState, r0);
    };
  }
  const f = expr(u, x.f);
  return M => {
    const r0 = M.reads.length, g = f(M), fromState = M.reads.length > r0, a = args(M);
    if (kills) M.release(kills);
    return M.apply(g, a.pre, a.tail, fromState, r0);
  };
}

// value of a statement that is over with this expression
const value = (u, x, kills) => (kills && (x.t === 'call' || x.t === 'method') ? first(u, x, kills) : expr(u, x));

function list(u, xs, kills) {
  const n = xs.length;
  if (!n) return () => NONE;
  const last = xs[n - 1], many = isMulti(last) ? multi(u, last, kills) : null, fs = xs.slice(0, many ? n - 1 : n).map(x => expr(u, x));
  if (!many) {
    if (n === 1) { const f = fs[0]; return M => new Multi([f(M)], null); }
    if (n === 2) { const [f, g] = fs; return M => new Multi([f(M), g(M)], null); }
    return M => { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = fs[i](M); return new Multi(a, null); };
  }
  if (n === 1) return many;
  return M => {
    const a = fs.map(f => f(M));
    M.hold(a); // the last call may change what the other values are read from
    const m = many(M);
    M.unhold(a);
    return new Multi(m.pre.length ? a.concat(m.pre) : a, m.tail);
  };
}

function test(u, x) {
  const f = expr(u, x);
  return M => {
    const r0 = M.reads.length, v = f(M);
    if (!(v instanceof Abs)) { M.control(r0); return v !== undefined && v !== false; }
    const t = M.truth(v);
    if (typeof t === 'boolean') { M.control(r0); return t; }
    return M.decide(v);
  };
}

// ---- statements -----------------------------------------------------------------------------------------------------
// ctx describes where a statement list sits, so that execution can go on behind a head: see unwind()

// dying: Liveness.deaths of the handler
function block(u, stmts, ctx, dying) {
  const c = stmts.map((s, i) => stat(u, s, ctx && u.headOf.size ? { kind: 'block', list: stmts, idx: i, up: ctx } : null, dying)).filter(f => f);
  const unread = dying && dying.get(stmts);
  if (stmts.some(s => s.t === 'label')) return labelled(stmts, c, unread);
  if (unread) c.unshift(M => { M.release(unread); return NEXT; });
  const n = c.length;
  if (n === 0) return () => NEXT;
  if (n === 1) return c[0];
  if (n === 2) { const [a, b] = c; return M => a(M) || b(M); }
  return M => { for (let i = 0; i < n; i++) { const r = c[i](M); if (r !== NEXT) return r; } return NEXT; };
}

// A list with labels in it. A jump that starts in a nested list comes out of there with the code JUMP.
function labelled(stmts, code, unread) {
  const behind = new Map();
  stmts.forEach((s, i) => { if (s.t === 'label') behind.set(s.n, i + 1); });
  return M => {
    if (unread) M.release(unread);
    for (let i = 0; i < code.length;) {
      const r = code[i](M);
      if (r === NEXT) i++;
      else if (r === JUMP && behind.has(M.label)) { i = behind.get(M.label); M.tick(); } else return r;
    }
    return NEXT;
  };
}

function assignTo(u, l) {
  if (l.t === 'local_') {
    const i = u.slot(l.b);
    return u.induction.has(i) ? (M, v, r0, r1) => M.setCounter(i, v, r0, r1) : (M, v, r0, r1) => M.setSlot(i, v, r0, r1);
  }
  return null;
}

function stat(u, s, ctx, dying) {
  const kills = dying ? dying.get(s) : undefined, f = action(u, s, ctx, dying, kills);
  return kills ? M => { const r = f(M); if (r === NEXT) M.release(kills); return r; } : f;
}

// `pc, x = pc + 1, y` for interpreter locals: every one of them depends on its own value only, or x would seem to steer the interpreter
function assignEach(u, targets, xs) {
  const sets = targets.map(l => assignTo(u, l)), fs = xs.map(x => expr(u, x)), n = fs.length;
  return M => {
    const from = new Array(n + 1), values = new Array(n);
    for (let i = 0; i < n; i++) { from[i] = M.reads.length; values[i] = fs[i](M); }
    from[n] = M.reads.length;
    for (let i = 0; i < n; i++) sets[i](M, values[i], from[i], from[i + 1]);
    return NEXT;
  };
}

function action(u, s, ctx, dying, kills) {
  switch (s.t) {
    case 'local': {
      const c = inlineCall(s);
      if (c && u.isVM && u.containsHead(c.a[0].body)) return inlined(u, s, c, ctx, s.vs.map(b => u.slot(b)));
      const slots = s.vs.map(b => u.slot(b));
      if (!s.r.length) return M => { for (const i of slots) M.setSlot(i, undefined, M.reads.length); return NEXT; };
      if (slots.length === 1 && s.r.length === 1) {
        const i = slots[0], f = value(u, s.r[0], kills), set = assignTo(u, { t: 'local_', b: s.vs[0] });
        return M => { const r0 = M.reads.length; set(M, f(M), r0); void i; return NEXT; };
      }
      if (slots.length === s.r.length && !isMulti(s.r[s.r.length - 1])) return assignEach(u, s.vs.map(b => ({ t: 'local_', b })), s.r);
      const f = list(u, s.r, kills);
      return M => { const r0 = M.reads.length, m = f(M); for (let i = 0; i < slots.length; i++) M.setSlot(slots[i], M.nth(m, i), r0); return NEXT; };
    }
    case 'localfunc': { const i = u.slot(s.b), node = s.f; return M => { M.setSlot(i, new VClosure(node, M.E, u), M.reads.length); return NEXT; }; }
    case 'assign': return assign(u, s, ctx, kills);
    case 'compound': {
      const r = expr(u, s.r), op = s.op;
      if (s.l.t === 'local_') {
        const l = expr(u, s.l), set = assignTo(u, s.l);
        return M => { const r0 = M.reads.length, a = l(M); set(M, M.bin(op, a, r(M)), r0); return NEXT; };
      }
      if (s.l.t !== 'index') throw new PEError('compound assignment to ' + s.l.t);
      const o = expr(u, s.l.o), k = expr(u, s.l.k);
      return M => {
        const r0 = M.reads.length, t = o(M), i = k(M), a = M.get(t, i), v = M.bin(op, a, r(M));
        if (kills) M.release(kills);
        M.put(t, i, v, r0);
        return NEXT;
      };
    }
    case 'call': { const f = multi(u, s.e, kills); return M => { f(M); return NEXT; }; }
    case 'do': return block(u, s.b, ctx, dying);
    case 'if': {
      const cs = s.cl.map(c => [test(u, c.c), block(u, c.b, ctx, dying)]), els = s.els ? block(u, s.els, ctx, dying) : null;
      if (cs.length === 1) {
        const [[c, a]] = cs;
        return els ? M => (c(M) ? a(M) : els(M)) : M => (c(M) ? a(M) : NEXT);
      }
      return M => { for (const [c, b] of cs) if (c(M)) return b(M); return els ? els(M) : NEXT; };
    }
    case 'while': {
      if (u.headOf.has(s)) return head(u, s, ctx);
      const c = test(u, s.c), b = block(u, s.b, null, dying);
      return M => { while (c(M)) { const r = b(M); if (r === BREAK) break; if (r >= RETURN) return r; M.tick(); } return NEXT; };
    }
    case 'repeat': {
      if (u.headOf.has(s)) return head(u, s, ctx);
      const c = test(u, s.c), b = block(u, s.b, null, dying);
      return M => { do { const r = b(M); if (r === BREAK) break; if (r >= RETURN) return r; M.tick(); } while (!c(M)); return NEXT; };
    }
    case 'fornum': {
      if (u.headOf.has(s)) return head(u, s, ctx);
      const a = expr(u, s.a), b = expr(u, s.b), c = s.c ? expr(u, s.c) : () => 1, body = block(u, s.body, null, dying), v = u.slot(s.v);
      const round = (M, i) => {
        M.setSlot(v, i, M.reads.length);
        const r = body(M);
        if (r === BREAK || r >= RETURN) return r;
        M.tick();
        return NEXT;
      };
      return M => {
        const r0 = M.reads.length, from = M.certain(a(M)), to = M.certain(b(M)), step = M.certain(c(M));
        M.control(r0);
        let r = NEXT;
        if (typeof from === 'number' && typeof to === 'number' && typeof step === 'number') {
          for (let i = from; r === NEXT && (step > 0 ? i <= to : i >= to); i += step) r = round(M, i);
        } else if (isNumber(from) && isNumber(to) && isNumber(step)) { // for i = 1.0, 3.0: the subtype of the bounds is that of i
          for (const values = M.w.R.forRange(from, to, step); r === NEXT && values.step();) r = round(M, values.v);
        } else return M.openLoop(u, s, from, to, step, body);
        return r === BREAK ? NEXT : r;
      };
    }
    case 'forin': {
      if (u.headOf.has(s)) return head(u, s, ctx);
      const ex = list(u, s.ex), body = block(u, s.body, null, dying), vs = s.vs.map(b => u.slot(b));
      return M => {
        const m = ex(M), items = M.iterate(m);
        if (!items) return NEXT;
        for (const it of items) {
          vs.forEach((i, j) => M.setSlot(i, it[j], M.reads.length));
          const r = body(M);
          if (r === BREAK) break;
          if (r >= RETURN) return r;
          M.tick();
        }
        return NEXT;
      };
    }
    case 'return': { const f = list(u, s.r, kills); return M => { M.ret = f(M); return RETURN; }; }
    case 'break': return () => BREAK;
    case 'continue': return () => CONTINUE;
    case 'goto': { const { n } = s; return M => { M.label = n; return JUMP; }; }
    case 'label': return () => NEXT;
  }
  throw new PEError('statement ' + s.t);
}

function assign(u, s, ctx, kills) {
  const c = inlineCall(s);
  if (c && u.isVM && u.containsHead(c.a[0].body) && s.l.every(l => l.t === 'local_')) return inlined(u, s, c, ctx, s.l.map(l => u.slot(l.b)));
  if (s.l.length === 1 && s.r.length === 1) {
    const l = s.l[0], v = value(u, s.r[0], kills);
    if (l.t === 'local_') { const set = assignTo(u, l); return M => { const r0 = M.reads.length; set(M, v(M), r0); return NEXT; }; }
    if (l.t === 'global') { const n = l.v; return M => { const x = v(M); if (kills) M.release(kills); M.setGlobal(n, x); return NEXT; }; }
    const o = expr(u, l.o), k = expr(u, l.k);
    return M => {
      const r0 = M.reads.length, t = o(M), i = k(M), x = v(M);
      if (kills) M.release(kills);
      M.put(t, i, x, r0);
      return NEXT;
    };
  }
  if (s.l.length === s.r.length && s.l.every(l => l.t === 'local_') && !isMulti(s.r[s.r.length - 1])) return assignEach(u, s.l, s.r);
  const tg = s.l.map(l => (l.t === 'index' ? { o: expr(u, l.o), k: expr(u, l.k) } : { set: assignTo(u, l), slot: l.t === 'local_' ? u.slot(l.b) : -1, name: l.v }));
  const vals = list(u, s.r, kills), local = s.l.every(l => l.t === 'local_');
  return M => {
    const r0 = M.reads.length;
    if (local) { const m = vals(M); for (let i = 0; i < tg.length; i++) tg[i].set(M, M.nth(m, i), r0); return NEXT; }
    const ws = tg.map(t => (t.o ? [t.o(M), t.k(M), undefined] : [null, t, undefined])), m = vals(M);
    ws.forEach((w, i) => { w[2] = M.nth(m, i); });
    if (kills) M.release(kills);
    M.parallel(ws, r0);
    return NEXT;
  };
}

// pcall(function(...) ... end, ...) around the dispatch loop: runs in place; errors propagate anyway
function inlined(u, s, call, ctx, slots) {
  const f = expr(u, call.f), args = list(u, call.a.slice(1)), node = call.a[0];
  const bind = M => { const m = new Multi([true, ...M.ret.pre], M.ret.tail); slots.forEach((x, i) => M.setSlot(x, M.nth(m, i), M.reads.length)); };
  const outer = { kind: 'fn', bind, up: ctx, varargs: null };
  const body = block(u, node.body, outer);
  const params = node.params.map(b => u.slot(b));
  return M => {
    const g = f(M);
    if (typeof g !== 'function' || !/^(pcall|xpcall)$/.test(g.lname)) throw new PEError('dispatch loop behind an unknown call');
    const a = args(M);
    params.forEach((x, i) => M.setSlot(x, M.nth(a, i), M.reads.length));
    if (node.va) M.varargs = new Multi(a.pre.slice(params.length), a.tail);
    const r = body(M);
    if (r === HEAD) return r;
    if (r !== RETURN) M.ret = NONE;
    bind(M);
    return NEXT;
  };
}

// ---- heads ----------------------------------------------------------------------------------------------------------

function head(u, s, ctx) {
  const h = u.headOf.get(s);
  h.up = ctx;
  if (h.fetch) h.handlers.clear(); else h.body = block(u, s.b, { kind: 'loop', head: h, up: ctx });
  return M => { M.next = h; return HEAD; };
}

// runs one iteration of the loop of head h: for a dispatcher that is one instruction
function runHead(M, h) {
  let body = h.body;
  if (h.fetch) {
    let kind = null; // null: the opcode is not known here, all of the loop is the handler
    if (!h.fetch.inside) {
      const E = M.E, op = M.fetch(E[h.fetch.ops], E[h.fetch.pc], h.fetch), code = plainKey(op);
      E[h.fetch.op] = op;
      M.P[h.fetch.op] = null;
      if (typeof code === 'number') kind = code;
    }
    body = h.handlers.get(kind);
    if (!body) h.handlers.set(kind, body = handler(h, kind));
  }
  return unwind(M, { kind: 'loop', head: h, up: h.up }, body(M));
}

const handlerSource = (h, op) => {
  const code = h.loop.b.slice(h.skip);
  return op === null ? code : specialise(code, h.unit, h.fetch.op, op);
};
function handler(h, op) {
  const source = handlerSource(h, op);
  return block(h.unit, source, { kind: 'loop', head: h, up: h.up }, h.unit.flow.deaths(source, h));
}

// continue behind the statement in which a nested list was left with completion code r
function unwind(M, ctx, r) {
  for (; ctx; ctx = ctx.up) {
    if (r === HEAD) return r;
    if (ctx.kind === 'block') {
      if (r === NEXT) r = rest(M, ctx, ctx.idx);
      while (r === JUMP && labelIn(ctx.list, M.label) >= 0) { M.tick(); r = rest(M, ctx, labelIn(ctx.list, M.label)); }
    } else if (ctx.kind === 'loop') {
      if (r === NEXT || r === CONTINUE) { M.next = ctx.head; return HEAD; }
      if (r === BREAK) r = NEXT;
    } else { // inlined function
      if (r !== RETURN) M.ret = NONE;
      if (!ctx.bind) return RETURN;
      ctx.bind(M); r = NEXT;
    }
  }
  if (r !== HEAD && r !== RETURN) { M.ret = NONE; r = RETURN; }
  return r;
}

const labelIn = (list, name) => list.findIndex(s => s.t === 'label' && s.n === name);

// the statements behind number i of a list
function rest(M, ctx, i) {
  if (!ctx.rest) ctx.rest = new Map();
  let code = ctx.rest.get(i);
  if (!code) ctx.rest.set(i, code = block(ctx.unit || M.unit, ctx.list.slice(i + 1), ctx.up));
  return code(M);
}

// ---- handler selection ----------------------------------------------------------------------------------------------
// The search tree over the opcode is decided once per opcode, so a node only runs the statements of its own handler.

function fold(e, u, slot, op) { // value of an expression over the opcode and literals, or undefined
  e = strip(e);
  switch (e.t) {
    case 'num': case 'str': return e.v;
    case 'true': return true;
    case 'false': return false;
    case 'local_': return u.slot(e.b) === slot ? op : undefined;
    case 'un': { const v = fold(e.e, u, slot, op); if (v === undefined) return undefined; if (e.op === 'not') return v === false; return e.op === '-' && typeof v === 'number' ? -v : undefined; }
    case 'bin': {
      const a = fold(e.l, u, slot, op);
      if (e.op === 'and' && a === false) return false;
      if (e.op === 'or' && a !== undefined && a !== false) return a;
      const b = fold(e.r, u, slot, op);
      if (a === undefined || b === undefined) return undefined;
      switch (e.op) {
        case 'and': case 'or': return b;
        case '==': return a === b;
        case '~=': return a !== b;
      }
      if (typeof a !== 'number' || typeof b !== 'number') return undefined;
      switch (e.op) { case '<': return a < b; case '<=': return a <= b; case '>': return a > b; case '>=': return a >= b; case '+': return a + b; case '-': return a - b; case '*': return a * b; }
    }
  }
  return undefined;
}

function specialise(stmts, u, slot, op) {
  const out = [];
  let changed = false;
  for (const s of stmts) {
    if (s.t === 'if') {
      let done = false;
      const cl = [];
      for (const c of s.cl) {
        const v = fold(c.c, u, slot, op);
        if (v === false) { changed = true; continue; }
        const b = specialise(c.b, u, slot, op);
        if (v !== undefined) { // this arm is taken when the earlier (undecided) ones are not
          changed = true; done = true;
          if (!cl.length) out.push(...b); else out.push({ t: 'if', cl, els: b });
          break;
        }
        if (b !== c.b) changed = true;
        cl.push(b === c.b ? c : { c: c.c, b });
      }
      if (done) continue;
      const els = s.els ? specialise(s.els, u, slot, op) : null;
      if (!cl.length) { if (els) out.push(...els); continue; }
      if (cl.length === s.cl.length && els === s.els && cl.every((c, i) => c === s.cl[i])) out.push(s);
      else { changed = true; out.push({ t: 'if', cl, els }); }
      continue;
    }
    out.push(s);
  }
  return changed ? out : stmts;
}

module.exports = { expr, block, runHead, handlerSource, NEXT, BREAK, CONTINUE, RETURN, HEAD, isMulti };

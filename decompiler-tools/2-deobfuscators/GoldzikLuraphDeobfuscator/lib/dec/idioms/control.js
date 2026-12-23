'use strict';
/*
 * Shapes of conditions and loops: guards instead of nesting, elseif chains, while / repeat instead of "while true", values chosen with
 * and / or. Every rewrite keeps the order in which conditions and statements run.
 *
 * A clause marked `asWritten` has the condition and the order of the source (see `near` in DESIGN.md). It is only turned around where the
 * code would otherwise be nested too deeply.
 */
const S = require('../scope');
const { eachExpr, eachBody, mapBodies, mapExpr, declared, loopVars, leaves, same, sameStat, isBool, isTruthy, isFalsy, isMulti, effects, isNumber, CALLS, THROWS } = S;
const X = require('./expr');
const { TRUTH, simplify, negate, negations, strain, width, weight, bin } = X;

const LINE = 110; // widest statement the rewrites below produce, without indentation
const LONGEST_EXIT = 4; // statements of an exit that takes the place of a branch: a message, a pause, the crash
const LONG = 25; // statements that are worth a second copy of the exit behind them
const GOOD_DEPTH = 7; // blocks inside each other, functions included, up to which the nesting of the source is kept

class Control {
  /** cx: { facts, dialect, room: how many more locals a function may have at once } */
  constructor(cx) {
    this.cx = cx;
    this.changed = 0;
    this.depth = 0; // of the statements in the list that is worked on
  }

  function(f) {
    this.fn = f;
    this.frozen = this.cx.facts.labels.has(f); // goto and labels: moving statements could change what a jump skips
    this.depth = this.cx.facts.blocks.get(f.body).depth;
    f.body = this.block(f.body, 'func');
    return f;
  }

  // role: 'func' | 'loop' | 'repeat' | 'branch' | 'do'; after: what happens at the end of the block ('func' returns, 'loop' starts again)
  block(list, role, after = role, owner = null) {
    const last = list.length - 1;
    this.depth++;
    list.forEach((s, i) => {
      const inner = i === last && (s.t === 'if' || s.t === 'do') ? after : null;
      mapBodies(s, (b, r) => this.block(b, r, r === 'loop' || r === 'repeat' ? r : inner, s));
    });
    if (!this.frozen) {
      list = this.reachable(list, role === 'repeat' ? owner : null);
      list = this.each(list, s => this.statement(s));
      // the only statement of a loop decides about the next iteration: that is for whileLoop() to see
      if (role !== 'loop' || list.length > 1) list = this.cases(this.sequence(list));
      list = this.tail(list, role, after);
    }
    this.depth--;
    return list;
  }

  isDeep(list) { return this.depth - 1 + height(list) > GOOD_DEPTH; }

  // May the branch with this clause, a statement of the list, be turned around?
  mayTurn(clause, list) { return !clause.asWritten || this.isDeep(list); }

  // Replaces every statement by the list f returns (null: keep it).
  each(list, f) {
    let out = null;
    for (let i = 0; i < list.length; i++) {
      const r = f(list[i], i, list);
      if (r === null) {
        if (out) out.push(list[i]);
        continue;
      }
      if (!out) out = list.slice(0, i);
      out.push(...r);
      this.changed++;
    }
    return out || list;
  }

  // Statements after return, break, ... never run. The condition of a repeat loop may still name their variables; it is not evaluated
  // then either (Luau refuses a "continue" that jumps over such a declaration).
  reachable(list, repeat) {
    const i = list.findIndex(s => leaves([s]));
    if (i < 0 || i === list.length - 1) return list;
    if (list.slice(i + 1).every(s => s.t === 'comment')) return list;
    this.changed++;
    if (repeat && usesLocals({ t: 'return', r: [repeat.c] }, list.slice(i + 1))) repeat.c = X.TRUE();
    return list.slice(0, i + 1);
  }

  // ---- single statements ----
  statement(s) {
    switch (s.t) {
      case 'if': return this.branch(s);
      case 'while': return this.whileLoop(s);
      case 'repeat': return this.repeatLoop(s);
      case 'do':
        if (!s.b.length) return [];
        return !s.b.some(x => declared(x).length) || this.fits(s.b) ? s.b : null;
    }
    return null;
  }

  // May the locals of a nested block live until the end of the enclosing one? Takes the room if they may. At the end of that block (isLast)
  // nothing is declared behind them, so there are never more at a time than before.
  fits(list, isLast = false) {
    const own = list.flatMap(declared);
    if (own.some(b => b.attr === 'close')) return false; // closed at the end of its own block
    return isLast || this.cx.room.take(this.fn, own.length);
  }

  branch(s) {
    // constant conditions
    for (let i = 0; i < s.cl.length; i++) {
      const { c } = s.cl[i];
      const never = isFalsy(c), always = isTruthy(c) && !effects(c);
      if (!never && !always) continue;
      const before = s.cl.slice(0, i), rest = never ? s.cl.slice(i + 1) : [];
      const els = never ? s.els : s.cl[i].b;
      if (before.length || rest.length) return [{ ...s, cl: before.concat(rest), els: els && els.length ? els : null }];
      return els && els.length ? [{ t: 'do', b: els }] : [];
    }
    if (s.els && !s.els.length) return [{ ...s, els: null }];
    const [first] = s.cl;
    if (s.cl.length === 1 && !first.b.length) {
      if (s.els) return [{ ...s, cl: [{ ...first, c: negate(first.c), b: s.els }], els: null }];
      return this.onlyEvaluated(first.c);
    }
    // else if ... end end
    if (s.els && s.els.length === 1 && s.els[0].t === 'if') return [{ ...s, cl: s.cl.concat(s.els[0].cl), els: s.els[0].els }];
    if (!s.els && s.cl.length > 1 && !s.cl[s.cl.length - 1].b.length && !acts(s.cl[s.cl.length - 1].c)) {
      return [{ ...s, cl: s.cl.slice(0, -1) }];
    }
    // if a then if b then ... end end
    if (s.cl.length === 1 && !s.els && first.b.length === 1) {
      const [inner] = first.b;
      if (inner.t === 'if' && inner.cl.length === 1 && !inner.els && weight(first.c) + weight(inner.cl[0].c) <= 6 &&
        width(first.c) + width(inner.cl[0].c) <= LINE) {
        const asWritten = first.asWritten && inner.cl[0].asWritten;
        return [{ ...s, cl: [{ c: simplify(bin('and', first.c, inner.cl[0].c), TRUTH), b: inner.cl[0].b, asWritten }] }];
      }
    }
    return this.choice(s) || this.sharedTail(s) || this.turned(s);
  }

  // A condition whose result nobody needs.
  onlyEvaluated(c) {
    if (!acts(c)) return [];
    if (c.t === 'call' || c.t === 'method') return [{ t: 'call', e: c }];
    if (c.t === 'un' && c.op === 'not' && isMulti(c.e) && c.e.t !== 'vararg') return [{ t: 'call', e: c.e }];
    return null;
  }

  // if c then x = a else x = b end
  choice(s) {
    if (s.cl.length !== 1) return null;
    const { c, b } = s.cl[0], els = s.els || [];
    const a = b.length === 1 ? b[0] : null, z = els.length === 1 ? els[0] : null;
    if (!a) return null;
    if (a.t === 'assign' && a.l.length === 1 && a.r.length === 1 && a.l[0].t === 'local_') {
      const [x] = a.l, [v] = a.r;
      if (!s.els) { // if x then x = v end
        if (!compact(v) || width(v) + width(x) > LINE) return null;
        if (same(c, x)) return [{ ...a, r: [bin('and', c, v)] }];
        if (c.t === 'un' && c.op === 'not' && same(c.e, x)) return [{ ...a, r: [bin('or', c.e, v)] }];
        return null;
      }
      if (!z || z.t !== 'assign' || z.l.length !== 1 || z.r.length !== 1 || !same(z.l[0], x)) return null;
      const r = this.select(c, v, z.r[0]);
      return r && [{ ...a, r: [r] }];
    }
    if (a.t === 'return' && z && z.t === 'return' && a.r.length === 1 && z.r.length === 1) {
      const r = isBoolConst(a.r[0]) && isBoolConst(z.r[0]) ? this.select(c, a.r[0], z.r[0]) : null;
      return r && [{ ...a, r: [r] }];
    }
    return null;
  }

  // One expression for "a if c, else b"; null when a statement is easier to read.
  select(c, a, b) {
    if (isMulti(a) && a.t === 'vararg') return null;
    if (!compact(a) || !compact(b) || width(c) + width(a) + width(b) > LINE - 20) return null;
    if (a.t === 'true' && b.t === 'false') return isBool(c) ? c : null;
    if (a.t === 'false' && b.t === 'true') return simplify(X.not(c));
    if (stable(c)) {
      if (same(b, c)) return bin('and', c, a);
      if (same(a, c)) return bin('or', c, b);
    }
    if (isBool(c) && b.t === 'false' && weight(c) + weight(a) <= 4) return bin('and', c, a);
    if (isBool(c) && a.t === 'true' && weight(c) + weight(b) <= 4) return bin('or', c, b);
    if (weight(c) + weight(a) + weight(b) > 4) return null;
    if (isTruthy(a)) return bin('or', bin('and', c, a), b);
    if (isTruthy(b)) return bin('or', bin('and', negate(c), b), a);
    return null;
  }

  // The same statement at the end of every branch runs once behind the if.
  sharedTail(s) {
    if (!s.els) return null;
    const lists = s.cl.map(c => c.b).concat([s.els]);
    let n = 0;
    while (lists.every(b => b.length > n) && lists.every(b => sameStat(b[b.length - 1 - n], lists[0][lists[0].length - 1 - n]))) n++;
    if (!n) return null;
    const moved = lists[0].slice(lists[0].length - n);
    if (moved.length && moved.some(m => m.t === 'local')) return null;
    const cut = b => b.slice(0, b.length - n);
    return [{ ...s, cl: s.cl.map(c => ({ ...c, b: cut(c.b) })), els: cut(s.els) }, ...moved];
  }

  // if not a then X else Y end  ->  if a then Y else X end, also the last test of a chain
  turned(s) {
    const last = s.cl.length - 1, { c, b, asWritten } = s.cl[last], other = s.els;
    if (!other || asWritten || (other.length === 1 && other[0].t === 'if')) return null;
    const n = negate(c);
    if (negations(n) >= negations(c) && !(c.t === 'bin' && c.op === '~=' && c.r.t !== 'nil')) return null;
    return leaves(b) && !leaves(other) ? null : [{ ...s, cl: [...s.cl.slice(0, last), { c: n, b: other }], els: b }];
  }

  // ---- neighbours in a block ----
  // Flattens "if c then ... return end else ... end" and moves short exits in front.
  sequence(list) {
    return this.each(list, (s, i, all) => {
      if (s.t !== 'if') return null;
      const next = all[i + 1], isRepeated = b => b.length > 0 && sameStat(b[b.length - 1], next);
      if (next && isBareJump(next) && s.cl.some(c => isRepeated(c.b))) { // if c then ... break end break
        return [{ ...s, cl: s.cl.map(c => (isRepeated(c.b) ? { ...c, b: c.b.slice(0, -1) } : c)) }];
      }
      if (!s.els) return null;
      const [first] = s.cl;
      const isExit = b => leaves(b) || isDeadEnd(b);
      if (s.cl.length === 1 && isExit(s.els) && (!leaves(first.b) || size(s.els) * 3 < size(first.b)) && this.mayTurn(first, [s]) && this.fits(first.b, !next)) {
        return [{ ...s, cl: [{ c: negate(first.c), b: s.els }], els: null }, ...first.b];
      }
      if (s.cl.every(c => isExit(c.b)) && this.fits(s.els, !next)) return [{ ...s, els: null }, ...s.els];
      return s.cl.length > 1 && bareExit(first.b) && !s.cl.every(c => leaves(c.b)) ? [{ ...s, cl: [first], els: null }, { ...s, cl: s.cl.slice(1) }] : null;
    });
  }

  // if x == "a" then return 1 end if x ~= "b" then return 2 end return 3  ->  .. if x == "b" then return 3 end return 2
  cases(list) {
    for (let i = 1; i < list.length - 1; i++) {
      if (!isCase(list, i, '~=')) continue;
      const s = list[i], [{ c, b, asWritten }] = s.cl, rest = list.slice(i + 1), turned = { ...s, cl: [{ c: negate(c), b: rest }] };
      if (asWritten || !leaves(b) || !leaves(rest) || (bareExit(b) && size(rest) > 8) || this.isDeep([turned]) || !this.fits(b, true)) continue;
      this.changed++;
      list = [...list.slice(0, i), turned, ...b];
    }
    return list;
  }

  // The end of a block, where falling off is the same as leaving.
  tail(list, role, after) {
    const s = list[list.length - 1], isRound = after === 'loop' || after === 'repeat';
    if (!s) return list;
    if ((after === 'func' && s.t === 'return' && !s.r.length) || (isRound && s.t === 'continue')) {
      this.changed++;
      return this.tail(list.slice(0, -1), role, after);
    }
    const round = isRound && (this.nextOrNever(list) || this.inOneRound(list));
    if (round) return this.tail(round, role, after);
    const exit = this.shortExit(list, role);
    if (exit) return this.tail(exit, role, after); // the branch that is now the end of the block may end with another one like it
    const stuck = after === 'func' && this.otherwiseStuck(list);
    if (stuck) return stuck;
    const guard = isCase(list, list.length - 1, '==') ? null : this.guard(s, role);
    if (!guard) return list;
    this.changed++;
    return this.tail([...list.slice(0, -1), ...guard], role, after);
  }

  // if c then .. continue end break  ->  if not c then break end ..      at the end of a loop
  nextOrNever(list) {
    const at = list.length - 2, s = list[at];
    if (at < 0 || list[at + 1].t !== 'break' || s.t !== 'if' || s.els || s.cl.length !== 1 || isCase(list, at, '==')) return null;
    const [{ c, b }] = s.cl;
    if (!b.length || b[b.length - 1].t !== 'continue' || !this.fits(b, true)) return null;
    this.changed++;
    return [...list.slice(0, at), { ...s, cl: [{ c: negate(c), b: [list[at + 1]] }] }, ...b.slice(0, -1)];
  }

  // repeat .. break .. until true at the end of a loop: every way out of it leads to the next round
  inOneRound(list) {
    const s = list[list.length - 1];
    if (this.cx.dialect !== 'luau' || s.t !== 'repeat' || !isTruthy(s.c) || effects(s.c)) return null;
    this.changed++;
    return [...list.slice(0, -1), { t: 'do', b: leavingWith(s.b, 'continue') }];
  }

  // if c then <long> end at the end of a function or loop  ->  if not c then return end; <long>
  guard(s, role) {
    const isLoop = role === 'loop' && this.cx.dialect === 'luau';
    if ((role !== 'func' && !isLoop) || s.t !== 'if' || s.cl.length !== 1 || s.els) return null;
    const [{ c, b, asWritten }] = s.cl, n = negate(c);
    if (b.length < 2 || strain(n) > strain(c) + 2) return null;
    if (this.isDeep([s]) ? size(b) < 4 : asWritten || isLoop || size(b) < 8 || leaves(b)) return null;
    if (!this.fits(b, true)) return null;
    return [{ ...s, cl: [{ c: n, b: [isLoop ? { t: 'continue' } : { t: 'return', r: [] }] }] }, ...b];
  }

  // if c then <long> return x end; return nil  ->  if not c then return nil end; <long> return x
  // Where the code would be nested too deeply, a long branch that goes on with the exit behind it is taken out as well: it gets a copy.
  shortExit(list, role) {
    for (let i = list.length - 2; i >= 0 && i >= list.length - 1 - LONGEST_EXIT; i--) {
      const s = list[i], rest = list.slice(i + 1);
      if (s.t !== 'if' || s.els || s.cl.length !== 1 || !(leaves(rest) || isDeadEnd(rest)) || isCase(list, i, '==')) continue;
      const [{ c, b }] = s.cl, isDeep = this.isDeep([s]), length = size(rest), goesOn = !leaves(b) && !isDeadEnd(b.slice(-1));
      if (goesOn && (!isDeep || length > 1 || size(b) < LONG)) continue;
      if (length > (isDeep ? LONGEST_EXIT : 2) || size(b) < 6 || size(b) < 4 * length || !this.mayTurn(s.cl[0], [s])) continue;
      // the condition of a repeat loop sees the variables of its body
      if ((role === 'repeat' && rest.some(r => declared(r).length)) || !this.fits(b, true)) continue;
      this.changed++;
      return [...list.slice(0, i), { ...s, cl: [{ c: negate(c), b: rest }] }, ...b, ...(goesOn ? rest.map(S.duplicate) : [])];
    }
    return null;
  }

  // if c then <long> return end; while true do end  ->  if c then <long> else while true do end end
  otherwiseStuck(list) {
    const at = list.findLastIndex(s => s.t === 'if'), s = list[at], rest = list.slice(at + 1);
    if (!s || s.els || s.cl.length !== 1 || !isDeadEnd(rest)) return null;
    const [first] = s.cl, last = first.b[first.b.length - 1];
    if (first.b.length < 2 || last.t !== 'return' || last.r.length) return null;
    this.changed++;
    return [...list.slice(0, at), { ...s, cl: [{ ...first, b: first.b.slice(0, -1) }], els: rest }];
  }

  // ---- loops ----
  whileLoop(s) {
    if (isFalsy(s.c)) return [];
    if (!isTruthy(s.c) || effects(s.c)) return this.numericLoop(s);
    const { b } = s;
    if (!b.length) return null;
    const [first] = b, last = b[b.length - 1];
    if (first.t === 'if' && first.cl.length === 1) {
      const [{ c, b: then, asWritten }] = first.cl;
      if (exits(then) && !first.els && !asWritten) { // while true do if c then break end ... end
        const out = then.slice(0, -1);
        if (!out.length || (!this.breaks(b.slice(1)) && this.movable(out))) return [{ ...s, c: negate(c), b: b.slice(1) }, ...out];
      }
      if (b.length === 1 && first.els && exits(first.els)) { // while true do if c then ... else break end end
        const out = first.els.slice(0, -1);
        if (!out.length || (!this.breaks(then) && this.movable(out))) return [{ ...s, c, b: then }, ...out];
      }
    }
    if (last.t === 'if' && last.cl.length === 1 && !last.els && exits(last.cl[0].b) && !this.continues(b)) {
      const out = last.cl[0].b.slice(0, -1), body = b.slice(0, -1); // while true do ... if c then break end end
      if ((!out.length || (!this.breaks(body) && this.movable(out))) && !out.some(x => usesLocals(x, body)) && !leaves(body)) {
        return [{ t: 'repeat', p: s.p, b: body, c: last.cl[0].c }, ...out];
      }
    }
    if (last.t === 'break' && !this.continues(b) && !this.breaks(b.slice(0, -1))) { // runs once
      const body = b.slice(0, -1);
      return body.some(x => declared(x).length) && !this.fits(body) ? [{ t: 'do', b: body }] : body;
    }
    return null;
  }

  repeatLoop(s) {
    if (isTruthy(s.c) && !effects(s.c) && !this.breaks(s.b) && !this.continues(s.b)) return [{ t: 'do', b: s.b }];
    if (isFalsy(s.c)) return [{ t: 'while', p: s.p, c: X.TRUE(), b: s.b }];
    const n = negate(s.c);
    if (!s.b.length && strain(n) < strain(s.c)) return [{ t: 'while', p: s.p, c: n, b: [] }]; // repeat until not wait()
    return null;
  }

  // local i = 1; while i <= n do ... i = i + 1 end   (the declaration in front is handled by the caller)
  numericLoop() { return null; }

  // Statements in front of a break can run behind the loop when they do not jump themselves.
  movable(list) { return !this.breaks(list) && !this.continues(list); }

  // break / continue statements of the loop these statements belong to
  breaks(list) { return jumps(list, 'break'); }
  continues(list) { return jumps(list, 'continue'); }
}

// Does evaluating e do more than give a value? Reading a variable is only an effect for what is moved past an assignment.
const acts = e => (effects(e) & (CALLS | THROWS)) !== 0;
const bareExit = list => list.length === 1 && leaves(list) && (list[0].t !== 'return' || !list[0].r.length || (list[0].r.length === 1 && isFalsy(list[0].r[0])));
// The end of the road for a script that fails a check: `while true do end` or LPH_CRASH(), with little in front.
const isDeadEnd = list => {
  const s = list[list.length - 1];
  if (!s || size(list) > 3) return false;
  return s.t === 'while' ? isTruthy(s.c) && !effects(s.c) && !jumps(s.b, 'break') : s.t === 'call' && leaves([s]);
};
// x in `if x == "a" then .. end`
function tested(s, op) {
  if (s.t !== 'if' || s.els || s.cl.length !== 1) return null;
  const [{ c }] = s.cl;
  return c.t === 'bin' && c.op === op && S.isConst(c.r) && c.r.t !== 'nil' ? c.l : null;
}
// Does list[i] test a value that the statement in front of it, `if x == "a" then .. return end`, compares with something else?
function isCase(list, i, op) {
  const before = i > 0 && tested(list[i - 1], '=='), x = before && leaves(list[i - 1].cl[0].b) && tested(list[i], op);
  return Boolean(x) && same(x, before);
}
const isBareJump = s => s.t === 'break' || s.t === 'continue' || (s.t === 'return' && !s.r.length);
const isBoolConst = e => e.t === 'true' || e.t === 'false';
const exits = list => list.length > 0 && list[list.length - 1].t === 'break' && !leaves(list.slice(0, -1));
const stable = e => e.t === 'local_' || (e.t === 'un' && e.op === 'not' && e.e.t === 'local_');

// No function bodies and no big tables: fits into the middle of a line.
function compact(e) {
  if (e.t === 'func') return false;
  if (e.t === 'table' && e.it.length > 2) return false;
  let ok = true;
  S.eachSub(e, x => { if (!compact(x)) ok = false; });
  return ok;
}

function jumps(list, kind) {
  for (const s of list) {
    if (s.t === kind) return true;
    if (s.t === 'while' || s.t === 'repeat' || s.t === 'fornum' || s.t === 'forin') continue;
    let found = false;
    eachBody(s, b => { if (!found && jumps(b, kind)) found = true; });
    if (found) return true;
  }
  return false;
}

/** The statements with every jump out of the loop they belong to, or to its next round, turned into another kind of jump. */
function leavingWith(list, kind) {
  return list.map(s => {
    if (s.t === 'break' || s.t === 'continue') return { ...s, t: kind };
    if (s.t !== 'while' && s.t !== 'repeat' && s.t !== 'fornum' && s.t !== 'forin') mapBodies(s, b => leavingWith(b, kind));
    return s;
  });
}

// How many blocks the innermost statement is in, this one included; functions count as blocks.
function height(list) {
  let most = 0;
  for (const s of list) {
    eachBody(s, b => { most = Math.max(most, height(b)); });
    eachExpr(s, e => S.deepExpr(e, x => { if (x.t === 'func') most = Math.max(most, height(x.body)); }));
  }
  return list.length ? most + 1 : 0;
}

// Statements including nested ones: roughly the number of lines.
function size(list) {
  let n = 0;
  for (const s of list) {
    n++;
    eachBody(s, b => { n += size(b) + 1; });
    eachExpr(s, e => S.deepExpr(e, x => { if (x.t === 'func') n += size(x.body) + 1; else if (x.t === 'table' && x.it.length > 4) n += x.it.length; }));
  }
  return n;
}

// Does s mention a variable declared directly in the block?
function usesLocals(s, list) {
  const own = new Set(list.flatMap(declared));
  if (!own.size) return false;
  let found = false;
  S.walk([s], { expr: e => { if (e.t === 'local_' && own.has(e.b)) found = true; } });
  return found;
}

module.exports = { Control, size, jumps, compact, exits, LINE, isNumber, mapExpr, loopVars };

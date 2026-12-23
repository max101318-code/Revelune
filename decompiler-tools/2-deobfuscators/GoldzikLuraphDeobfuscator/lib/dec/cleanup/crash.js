'use strict';
/*
 * The macro LPH_CRASH() stops a script for good. The protected script has code in its place that keeps the interpreter busy forever and
 * scrambles it on the way. This is what the evaluator leaves of it, depending on the version:
 *
 *   (function() ... end)()            (function(vm) ... end)(__vm_table_2)      uses nothing of the script and never comes back
 *   x = nil                           while true do end
 *   LPH_CRASH()
 *   return
 *
 * All of it becomes LPH_CRASH() again. The function is not recognised by what it computes but by what it can reach: its own variables,
 * objects of the virtual machine and pure library functions. Nobody can notice that such a function is gone.
 */
const { walk, eachExpr, eachSub, eachBody, declared, loopVars, isConst, isTruthy, isFalsy } = require('../scope');
const { effectOf, isMachine, TEXT } = require('./builtins');

const CRASH = 'LPH_CRASH';

const isCrashCall = s => s.t === 'call' && s.e.t === 'call' && s.e.f.t === 'global' && s.e.f.v === CRASH;
const crashCall = p => ({ t: 'call', p, e: { t: 'call', p, f: { t: 'global', p, v: CRASH }, a: [] } });
const isEndlessLoop = s => !!s && ((s.t === 'while' && isTruthy(s.c)) || (s.t === 'repeat' && isFalsy(s.c))) && !s.b.length;
const bare = e => (e.t === 'paren' ? bare(e.e) : e);

/** The function of a statement (function(...) ... end)(...), null for other statements. */
function calledAtOnce(s) {
  const f = s.t === 'call' && s.e.t === 'call' ? bare(s.e.f) : null;
  return f && f.t === 'func' ? f : null;
}

/** Can a call of function f, with arguments from inside the virtual machine, be noticed by anybody? */
class Closed {
  constructor(f, values) {
    this.values = values;
    this.own = new Set();
    const add = list => list.forEach(b => this.own.add(b));
    add(f.params);
    walk(f.body, { stat: s => { add(declared(s)); add(loopVars(s)); }, func: g => add(g.params) });
    this.holds = this.block(f.body);
  }

  block(list) {
    return list.every(s => {
      let fine = s.t !== 'rawst';
      const targets = s.t === 'assign' ? s.l : s.t === 'compound' ? [s.l] : [];
      if (!targets.every(l => l.t !== 'global' && (l.t !== 'local_' || this.own.has(l.b)))) return false;
      eachExpr(s, e => { fine = fine && this.expression(e); });
      eachBody(s, b => { fine = fine && this.block(b); });
      return fine;
    });
  }

  // Everything in the function is made by itself or belongs to the virtual machine. Other values are only looked at by pure functions.
  expression(e) {
    switch (e.t) {
      case 'local_': return this.own.has(e.b) || this.isPure(e);
      case 'global': return isMachine(e.v) || this.isPure(e);
      case 'func': return this.block(e.body);
      case 'raw': return false;
      case 'method': return TEXT.has(e.name) && this.all(e);
      case 'index': return this.isPure(e) || this.all(e);
      case 'call': {
        const name = this.values.nameOf(e.f), effect = name ? effectOf(name) : null;
        if (effect === 'pure') return e.a.every(a => a.t === 'local_' || this.expression(a));
        if (effect) return e.a.every(a => this.expression(a));
        return !name && this.all(e);
      }
    }
    return this.all(e);
  }
  all(e) {
    let fine = true;
    eachSub(e, x => { fine = fine && this.expression(x); });
    return fine;
  }
  isPure(e) {
    const name = this.values.nameOf(e);
    return name !== null && effectOf(name) === 'pure';
  }
}

// A function without a loop cannot hang; if nobody notices it, it is just useless code of the author.
function hasLoop(f) {
  let found = false;
  walk(f.body, { stat: s => { if (s.t === 'while' || s.t === 'repeat') found = true; } });
  return found;
}

/** Writes the expansions as LPH_CRASH() and returns their number. values: cleanup/values.js, facts: scope.js analyze */
function restoreCrashes(main, values, facts) {
  let count = 0;
  // a register the expansion used as scratch space
  const isScratch = s => (s.t === 'assign' || s.t === 'local') && s.r.length > 0 && s.r.every(e => isConst(e) || (e.t === 'table' && !e.it.length))
    && (s.t === 'local' ? s.vs.every(b => facts.vars.has(b) && !facts.vars.get(b).refs.length) : s.l.every(l => l.t === 'local_'));
  const isExpansion = s => {
    const f = calledAtOnce(s);
    return f !== null && hasLoop(f) && s.e.a.every(a => isConst(a) || (a.t === 'global' && isMachine(a.v))) && new Closed(f, values).holds;
  };

  const block = list => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (calledAtOnce(s)) {
        let end = i + 1;
        while (end < list.length && isScratch(list[end])) end++;
        const last = list[end];
        const crash = last && (isCrashCall(last) || (end === i + 1 && isEndlessLoop(last)));
        if (crash && isExpansion(s)) {
          list.splice(i, end - i + 1, crashCall(s.p));
          count++;
        }
      }
      // nothing runs behind the crash
      const next = list[i + 1];
      if (isCrashCall(list[i]) && next && next.t === 'return' && !next.r.length) list.splice(i + 1, 1);
      eachBody(list[i], block);
      eachExpr(list[i], functions);
    }
  };
  const functions = e => {
    if (e.t === 'func') block(e.body);
    else eachSub(e, functions);
  };
  block(main.body);
  return count;
}

module.exports = { restoreCrashes };

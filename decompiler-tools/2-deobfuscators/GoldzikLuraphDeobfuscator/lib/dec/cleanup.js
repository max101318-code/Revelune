'use strict';
/*
 * Removes what Luraph adds to a script and what is of no use once the script is readable:
 *
 *   removeProtection(ast, { dialect, profile, onError }) -> [{ what, count, names? }]        with onError a step that fails is left out (steps.js)
 *
 *   - the anti-tamper code at the start of the main function (v15.1 and later): probes of builtins and engine types, an integrity hash,
 *     and a crash whenever something looks wrong
 *   - what belongs to it in the functions of the script: more bytes for the hash
 *   - definitions and calls of the LPH_ macros; what LPH_CRASH() was replaced by is written as LPH_CRASH() again (cleanup/crash.js)
 *   - statements that only compute: ({})[1] = 120, bit32.bxor(n, 5)
 *
 * Strings the author had encrypted before the script was protected are written as text (cleanup/decoders.js, cleanup/lookups.js).
 *
 * The anti-tamper code is recognised by structure (cleanup/signs.js), but that only decides where to look. Statements go when nothing
 * that can be noticed outside depends on them (cleanup/liveness.js); whatever the script uses stays.
 */
const { analyze, unshare, walk, eachExpr, eachSub, eachBody, mapBodies, declared } = require('./scope');
const { Values } = require('./cleanup/values');
const { Liveness } = require('./cleanup/liveness');
const { removeMacros } = require('./cleanup/macros');
const { restoreCrashes } = require('./cleanup/crash');
const { removeKeys } = require('./cleanup/keys');
const { decodeStrings } = require('./cleanup/decoders');
const { decodeLookups } = require('./cleanup/lookups');
const { effectOf } = require('./cleanup/builtins');
const { isCrashLoop, mixed, logged, isNegation, isCheck, hasNotice } = require('./cleanup/signs');
const { inSteps } = require('./steps');

class Protection {
  constructor(main) {
    this.main = main;
    this.functions = [main];
    walk(main.body, { func: f => this.functions.push(f) });
    this.look();
    this.signs = new Set(); // kinds of signs found
    this.marked = new Set(); // functions that contain some themselves
    this.crashers = new Set(); // functions that always end in the crash loop
    for (const f of this.functions) this.functionSigns(f);
    this.findCrashers();
    this.counts = { statements: 0, functions: 0, crashes: 0 };
  }

  // facts about the present tree
  look() {
    this.facts = analyze(this.main);
    this.values = new Values(this.main, this.facts);
    this.liveness = new Liveness(this.main, this.values);
  }

  // ---- recognition ----
  functionSigns(f) {
    const found = kind => {
      this.signs.add(kind);
      if (f !== this.main) this.marked.add(f);
    };
    ownStatements(f.body, (s, list, i) => {
      if (isCrashLoop(s)) found('crash');
      else if (mixed(s)) found('mixer');
      else if (s.t === 'assign' && logged(s, list.slice(Math.max(0, i - 3), i))) found('log');
    });
  }

  findCrashers() {
    for (let again = true; again;) {
      again = false;
      for (const f of this.functions) {
        if (f === this.main || this.crashers.has(f) || !this.crashes(f.body)) continue;
        this.crashers.add(f);
        again = true;
      }
    }
  }
  // Does the block always end in the crash?
  crashes(list) { return list.some(s => this.isCrash(s)); }
  isCrash(s) {
    if (isCrashLoop(s)) return true;
    if (s.t === 'do') return this.crashes(s.b);
    if (s.t === 'if') return !!s.els && this.crashes(s.els) && s.cl.every(c => this.crashes(c.b));
    if (s.t !== 'call' || s.e.t !== 'call') return false;
    const to = this.values.callables(s.e.f);
    return !to.unknown && !to.names.size && to.fns.size > 0 && [...to.fns].every(f => this.crashers.has(f));
  }

  // The last statement of the main function that carries a sign and is no part of a crash: everything up to there is the prologue.
  findEnd() {
    this.end = null;
    const nameOf = e => this.values.nameOf(e);
    const visit = (list, crash) => {
      crash = crash || this.crashes(list);
      list.forEach((s, i) => {
        if (!crash && this.hasSign(s, list, i, nameOf)) this.end = s;
        eachBody(s, b => visit(b, crash));
      });
    };
    visit(this.main.body, false);
  }
  hasSign(s, list, i, nameOf) {
    if (mixed(s) || (s.t === 'assign' && logged(s, list.slice(Math.max(0, i - 3), i)))) return true;
    let found = false;
    const look = e => {
      if (found) return;
      if (e.t === 'func') {
        if (this.marked.has(e)) found = true;
        return;
      }
      if (isNegation(e)) this.note('negation', () => { found = true; });
      else if (e.t === 'call') {
        if (isCheck(e, nameOf)) this.note('check', () => { found = true; });
        for (const f of this.values.callables(e.f).fns) if (this.marked.has(f)) found = true;
      }
      eachSub(e, look);
    };
    eachExpr(s, look);
    if (!found && s.t !== 'if' && hasNotice(s)) this.note('notice', () => { found = true; });
    return found;
  }
  note(kind, f) {
    this.signs.add(kind);
    f();
  }

  /** Is there an anti-tamper prologue? One sign alone could be the script's own random number generator. */
  exists() {
    if (!this.signs.size) return false;
    this.findEnd();
    return this.end !== null && this.signs.size >= (this.signs.has('crash') ? 2 : 3);
  }

  // ---- removal ----
  remove() {
    const before = this.liveness.infos.get(this.end).order;
    this.cut(this.main.body, before);
    this.look();
    this.last = this.liveness.infos.get(this.end).order;
    this.restoreCrashMacro(this.main.body);
    this.look();
    this.last = this.liveness.infos.get(this.end).order;
    this.liveness.run(this.last);
    this.gone = new Set();
    this.lost = new Set(); // variables without a declaration from now on
    for (let n = -1; n !== this.lost.size;) {
      n = this.lost.size;
      this.gone.clear();
      this.decide(this.main.body);
    }
    this.main.body = this.sweep(this.main.body);
    return this.counts;
  }

  // if <tampered> then crash() else ... end: the script only goes on if the test fails, so what follows does not depend on it.
  cut(list, before) {
    for (let i = 0; i < list.length; i++) {
      const s = list[i], info = this.liveness.infos.get(s);
      mapBodies(s, b => { this.cut(b, before); return b; });
      if (s.t !== 'if' || info.order > before || info.root) continue;
      const kept = s.cl.filter(c => !this.crashes(c.b));
      const els = s.els && !this.crashes(s.els) ? s.els : null;
      if (kept.length === s.cl.length && !!els === !!s.els) continue;
      if (s.els && !els && kept.length) { // the last test decides between going on and the crash
        s.els = kept.pop().b;
        s.cl = kept;
      } else {
        s.cl = kept;
        s.els = els;
      }
      if (s.cl.length) continue;
      const rest = s.els || [];
      if (i === list.length - 1) list.splice(i, 1, ...rest);
      else list[i] = { t: 'do', p: s.p, b: rest };
      if (rest.includes(this.end) || !this.liveness.infos.has(list[i])) i--; // look at what has moved here
      if (i < 0 || !rest.length) continue;
    }
  }

  // The crash in the script's own code comes from the macro LPH_CRASH().
  restoreCrashMacro(list) {
    list.forEach((s, i) => {
      const { order } = this.liveness.infos.get(s);
      if (order > this.last && this.isCrash(s) && s.t !== 'if' && s.t !== 'do') {
        list[i] = { t: 'call', p: s.p, e: { t: 'call', f: { t: 'global', v: 'LPH_CRASH' }, a: [] } };
        this.counts.crashes++;
        return;
      }
      eachBody(s, b => this.restoreCrashMacro(b));
      if (order > this.last) functionsOf(s, f => this.restoreCrashMacro(f.body));
    });
  }

  // Marks the statements that go. In the prologue everything without effect does, elsewhere only what needs a variable of the prologue.
  decide(list) {
    const { live, infos } = this.liveness;
    for (const s of list) {
      const info = infos.get(s);
      const drop = () => {
        this.gone.add(s);
        for (const b of declared(s)) this.lost.add(b);
      };
      if (!live.has(s) && info.order <= this.last) {
        drop();
        continue;
      }
      eachBody(s, b => this.decide(b));
      functionsOf(s, f => this.decide(f.body));
      if (!live.has(s) && [...info.uses].some(b => this.lost.has(b))) drop();
    }
    // comments belong to the statement behind them
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].t !== 'comment') continue;
      const next = list.slice(i + 1).find(s => s.t !== 'comment') || list.slice(0, i).reverse().find(s => s.t !== 'comment');
      if (!next || !this.gone.has(next)) this.gone.delete(list[i]);
      else this.gone.add(list[i]);
    }
  }

  sweep(list) {
    return list.filter(s => {
      if (this.gone.has(s)) {
        this.count(s);
        return false;
      }
      mapBodies(s, b => this.sweep(b));
      functionsOf(s, f => { f.body = this.sweep(f.body); });
      return true;
    });
  }
  count(s) {
    walk([s], { stat: () => { this.counts.statements++; }, func: () => { this.counts.functions++; } });
  }
}

// Function expressions directly in a statement.
function functionsOf(s, f) {
  const look = e => {
    if (e.t === 'func') f(e);
    else eachSub(e, look);
  };
  eachExpr(s, look);
}

// Statements of a function without those of nested functions: f(statement, block, index)
function ownStatements(list, f) {
  list.forEach((s, i) => {
    f(s, list, i);
    eachBody(s, b => ownStatements(b, f));
  });
}

// Statements that only compute: a store into a table nobody has, arithmetic whose result is dropped. The protection leaves them behind where an
// opaque constant or a key lost its reader. Calls of other library functions are not touched, even if they only look at something: the script asks
// for their error, pcall(function() getfenv(f) end), or they stand in front of a gap and say what is missing there, pairs(list).
const ARITHMETIC = /^(bit32|bit|math)\./;
function removeJunk(main) {
  let count = 0;
  const globals = new Set(); // builtins the script replaces
  walk(main.body, { stat: s => { if (s.t === 'assign') s.l.forEach(l => { if (l.t === 'global') globals.add(l.v); }); } });
  const isArithmetic = e => e.t === 'index' && e.k.t === 'str' && e.o.t === 'global' && !globals.has(e.o.v) && ARITHMETIC.test(`${e.o.v}.${e.k.v}`);
  const computes = e => {
    switch (e.t) {
      case 'func': case 'local_': case 'global': case 'vararg': return true;
      case 'index': return isArithmetic(e); // math.pi
      case 'call': return isArithmetic(e.f) && effectOf(`${e.f.o.v}.${e.f.k.v}`) === 'pure' && e.a.every(computes);
      case 'method': case 'raw': return false;
    }
    let ok = true;
    eachSub(e, x => { if (!computes(x)) ok = false; });
    return ok;
  };
  const isThrownAway = e => (e.t === 'paren' ? isThrownAway(e.e) : e.t === 'table' && computes(e));
  const isJunk = s => {
    if (s.t === 'call') return s.e.t === 'call' && computes(s.e);
    return s.t === 'assign' && s.l.every(l => l.t === 'index' && isThrownAway(l.o) && computes(l.k)) && s.r.every(computes);
  };
  const block = list => {
    const kept = list.filter(s => {
      if (isJunk(s)) return false;
      mapBodies(s, block);
      functionsOf(s, f => { // a function that does nothing else is there to fail or not
        if (!f.body.length || !f.body.every(isJunk)) f.body = block(f.body);
      });
      return true;
    });
    count += list.length - kept.length;
    return kept.length === list.length ? list : kept;
  };
  main.body = block(main.body);
  return count;
}

/** The functions of the program that have a gap in this tree. */
function gaps(main) {
  const found = new Set();
  walk(main.body, { stat: s => { if (s.gap) found.add(s.gap); } });
  return found;
}

function clean(main, { dialect, profile }, step) {
  const removed = [];
  const report = (what, count, more) => { if (count) removed.push({ what, count, ...more }); };
  step('macros', () => {
    const macros = removeMacros(main);
    report('definitions of Luraph macros', macros.definitions.length, { names: macros.definitions });
    report('calls of Luraph macros', macros.calls);
  });
  let crashes = 0;
  step('anti-tamper code', () => {
    const protection = new Protection(main);
    if (!protection.exists()) return;
    const gone = protection.remove();
    crashes = gone.crashes;
    report('anti-tamper statements', gone.statements, { functions: gone.functions });
  });
  step('crashes', () => {
    const facts = analyze(main);
    crashes += restoreCrashes(main, new Values(main, facts), facts);
  });
  report('crashes written as LPH_CRASH()', crashes);
  step('keys', () => {
    const before = gaps(main), keys = removeKeys(main), after = gaps(main);
    // The arm of a check that never runs is no code. The evaluator could not get through it, and now it is proved that nothing is missing there.
    const closed = [...before].filter(fn => !after.has(fn));
    if (keys) report('keys that travel with the calls', keys.variables + keys.parameters + keys.results + keys.checks, { ...keys, ...(closed.length ? { gaps: closed } : {}) });
  });
  const decoded = [decodeLookups, decodeStrings].map(decode => step(decode.name, () => decode(main, { dialect, profile })) || { strings: 0, functions: 0 });
  report('strings the author had encrypted', decoded[0].strings + decoded[1].strings, { functions: decoded[0].functions + decoded[1].functions });
  step('statements without effect', () => report('statements without effect', removeJunk(main)));
  return removed;
}

function removeProtection(ast, { dialect = 'luau', profile = 'roblox', onError } = {}) {
  const main = ast.main || ast;
  unshare(main);
  return inSteps(main, step => clean(main, { dialect, profile }, step), onError) || [];
}

module.exports = { removeProtection, Protection };

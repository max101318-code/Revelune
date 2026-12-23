'use strict';
/*
 * Finds the statements that matter. Everything that can be noticed from outside is a root: calls of functions nobody knows, changes of
 * objects others know, globals, errors, waiting. From there the marks spread:
 *
 *   a statement needs    the statements around it, all variables it uses, the function it stands in, its breaks
 *   a variable needs     everything that assigns it or can change the object it holds
 *   a function needs     its returns, the statement it is created in and everything that can call it
 *
 * What has no mark at the end has no influence on the rest, however complicated it looks.
 */
const { eachExpr, eachBody, eachSub, declared, loopVars, isTruthy, isFalsy } = require('../scope');
const { effectOf, runs, LOOKING, TEXT } = require('./builtins');
const { baseOf } = require('./values');
const { isCrashLoop } = require('./signs');

const JUMPS = new Set(['break', 'continue']);
const LOOPS = new Set(['while', 'repeat', 'fornum', 'forin']);

/** What is known about one statement. */
class Info {
  constructor(s, fn, up, loop, order) {
    this.s = s;
    this.fn = fn;
    this.up = up; // Info of the statement around it in the same function
    this.loop = loop; // Info of the innermost loop
    this.order = order; // position in the main function, statements of nested functions have the one of the statement around them
    this.root = false;
    this.stops = false; // may end or stop the script: error, waiting, an endless loop
    this.yields = false; // hands values to whoever runs the coroutine
    this.uses = new Set(); // variables read or assigned
    this.touches = new Set(); // variables whose objects the statement can change or call
    this.functions = []; // function expressions in it
    this.jumps = []; // for loops: their breaks and continues
  }
}

class Liveness {
  constructor(main, values) {
    this.main = main;
    this.values = values;
    this.infos = new Map(); // statement -> Info
    this.returns = new Map(); // function -> [Info] of returns, gotos and labels
    this.birth = new Map(); // function -> Info of the statement it is created in
    this.assigns = new Map(); // variable -> [Info]
    this.touching = new Map(); // variable -> [Info]
    this.sameObject = new Map(); // variable -> variables that may hold the same object: copies, parameters it is passed to
    this.live = new Set();
    this.liveVars = new Set();
    this.liveFunctions = new Set();
    this.queue = [];
    this.order = 0;
    this.enter(main, null);
    for (const info of this.infos.values()) this.inspect(info);
  }

  // ---- facts per statement ----
  enter(f, at) {
    this.returns.set(f, []);
    this.block(f.body, f, null, null, at);
  }

  block(list, fn, up, loop, at) {
    for (const s of list) {
      const info = new Info(s, fn, up, loop, at === null ? this.order++ : at);
      this.infos.set(s, info);
      if (s.t === 'return' || s.t === 'goto' || s.t === 'label') this.returns.get(fn).push(info);
      if (JUMPS.has(s.t) && loop) loop.jumps.push(info);
      eachExpr(s, e => this.functionsIn(e, info));
      eachBody(s, b => this.block(b, fn, info, LOOPS.has(s.t) ? info : loop, at));
    }
  }
  functionsIn(e, info) {
    if (e.t === 'func') {
      info.functions.push(e);
      this.birth.set(e, info);
      this.enter(e, info.order);
    } else eachSub(e, x => this.functionsIn(x, info));
  }

  inspect(info) {
    const { s } = info;
    const add = (map, b) => {
      if (!map.has(b)) map.set(b, []);
      map.get(b).push(info);
    };
    for (const b of [...declared(s), ...loopVars(s)]) {
      info.uses.add(b);
      add(this.assigns, b);
    }
    if (s.t === 'assign' || s.t === 'compound') {
      for (const l of s.t === 'assign' ? s.l : [s.l]) {
        if (l.t === 'local_') add(this.assigns, l.b);
        else if (l.t === 'global') info.root = true;
        else if (l.t === 'index') this.store(l, s.t === 'assign' && s.l.length === s.r.length ? s.r[s.l.indexOf(l)] : null, info);
      }
    }
    if (s.t === 'return' && info.fn === this.main) info.root = true;
    if (this.isHang(s)) info.stops = true;
    eachExpr(s, e => this.expression(e, info));
    for (const b of info.touches) add(this.touching, b);
    if (s.t === 'local' || s.t === 'assign') {
      const targets = s.t === 'local' ? s.vs : s.l.map(l => (l.t === 'local_' ? l.b : null));
      targets.forEach((b, i) => { if (b && s.r[i]) this.copied(s.r[i], b); });
    }
  }

  // variable b may hold the object of e from now on
  copied(e, b) {
    if (e.t === 'local_') {
      if (!this.sameObject.has(e.b)) this.sameObject.set(e.b, new Set());
      this.sameObject.get(e.b).add(b);
    } else if (e.t === 'paren') this.copied(e.e, b);
    else if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) [e.l, e.r].forEach(x => this.copied(x, b));
    else if (e.t === 'ifexp') [e.a, e.b].forEach(x => this.copied(x, b));
    else if (e.t === 'call' && e.a.length && this.values.nameOf(e.f) === 'setmetatable') this.copied(e.a[0], b);
  }

  expression(e, info) {
    if (e.t === 'local_') info.uses.add(e.b);
    else if (e.t === 'call') this.call(e, info);
    else if (e.t === 'method') this.method(e, info);
    else if (e.t === 'raw') info.root = true;
    eachSub(e, x => this.expression(x, info));
  }

  touch(e, info) {
    const { base } = baseOf(e);
    if (base.t === 'local_') info.touches.add(base.b);
  }

  // o.k = v
  store(l, v, info) {
    const { base, depth } = baseOf(l);
    if (base.t === 'table' || this.values.isImpossible(l) || this.values.isMachinery(l.o)) return;
    if (base.t !== 'local_' || depth > 1 || !this.values.isOwn(base)) {
      info.root = true;
      return;
    }
    info.touches.add(base.b);
    // an instance becomes visible when it gets a visible parent
    if (l.k.t !== 'str' || l.k.v !== 'Parent' || !v || v.t === 'nil') return;
    if (this.values.isOwn(v)) this.touch(v, info);
    else info.root = true;
  }

  call(e, info) {
    const { values } = this;
    const to = values.callables(e.f);
    if (to.unknown) info.root = true;
    for (const f of to.fns) f.params.forEach((p, i) => { if (e.a[i]) this.copied(e.a[i], p); });
    if (to.fns.size) { // functions of the script: marked when what they do matters
      this.touch(e.f, info);
      for (const a of e.a) this.touch(a, info);
    }
    for (const name of to.names) this.builtin(name, e, e.a, info);
  }

  builtin(name, e, args, info) {
    const { values } = this;
    switch (name) {
      case 'assert':
        if (!this.alwaysHolds(args[0])) info.stops = true;
        return;
      case 'error': case 'wait': case 'task.wait':
        info.stops = true;
        return;
      case 'coroutine.yield': // like a return: it matters when the function does
        info.yields = true;
        if (info.fn === this.main) info.root = true; else this.returns.get(info.fn).push(info);
        return;
      case 'Instance.new':
        if (args.length > 1 && !values.isInstance(args[1])) info.root = true;
        else if (args.length > 1) this.touch(args[1], info);
        return;
      case 'setfenv':
        if (!args.length || values.callables(args[0]).unknown || args[0].t === 'num') info.root = true;
        else this.touch(args[0], info);
        return;
    }
    const effect = effectOf(name);
    if (!effect) info.root = true;
    else if (effect === 'changes') {
      const target = name === 'table.move' ? args[4] || args[0] : args[0];
      if (!target) return;
      if (!values.isOwn(target)) info.root = true;
      this.touch(target, info);
    } else if (effect === 'calls') {
      for (const a of args) this.touch(a, info);
      for (const i of runs(name)) {
        if (!args[i]) continue;
        const to = values.callables(args[i]);
        if (to.unknown && !(name === 'string.gsub' && args[i].t !== 'local_')) info.root = true;
        for (const f of to.names) this.builtin(f, e, args.slice(i + 1), info);
      }
    }
  }

  // assert(1), assert(debug, "..."): the argument is known not to be nil or false
  alwaysHolds(e) { return !!e && (isTruthy(e) || this.values.nameOf(e) !== null); }

  method(e, info) {
    if (this.values.isOwn(e.o)) {
      this.touch(e.o, info);
      for (const a of e.a) this.touch(a, info);
      if (/^(Connect|Once|ConnectParallel)$/.test(e.name) && e.a.length && this.values.callables(e.a[0]).unknown) info.root = true;
      return;
    }
    if (LOOKING.has(e.name)) return;
    if (TEXT.has(e.name) && e.o.t === 'str') return;
    info.root = true;
  }

  // An endless loop stops the script, that is an effect. The crash loop of the protection does not count.
  isHang(s) {
    if (!(s.t === 'while' && isTruthy(s.c)) && !(s.t === 'repeat' && isFalsy(s.c))) return false;
    if (isCrashLoop(s)) return false;
    let ends = false;
    const look = (list, inner) => list.forEach(x => {
      if (x.t === 'return' || x.t === 'goto' || (x.t === 'break' && !inner)) ends = true;
      eachBody(x, b => look(b, inner || LOOPS.has(x.t)));
    });
    look(s.b, false);
    return !ends;
  }

  // ---- marking ----
  /** last: end of the anti-tamper code; what its functions do to stop the script is no effect to keep. */
  run(last) {
    for (const info of this.infos.values()) {
      if (info.root || (info.stops && (info.order > last || info.fn === this.main))) this.statement(info);
    }
    this.spread();
    return this;
  }
  spread() {
    while (this.queue.length) {
      const info = this.queue.pop();
      for (const b of info.uses) this.variable(b);
      for (const b of info.touches) this.variable(b);
      if (info.up) this.statement(info.up);
      this.function(info.fn);
      for (const f of info.functions) for (const r of this.returns.get(f)) if (r.yields || (r.s.t === 'return' && r.s.r.length)) this.statement(r);
      for (const j of info.jumps) this.statement(j);
    }
  }
  statement(info) {
    if (this.live.has(info.s)) return;
    this.live.add(info.s);
    this.queue.push(info);
  }
  variable(b) {
    if (this.liveVars.has(b)) return;
    this.liveVars.add(b);
    for (const i of this.assigns.get(b) || []) this.statement(i);
    for (const i of this.touching.get(b) || []) this.statement(i);
    for (const c of this.sameObject.get(b) || []) this.variable(c);
  }
  function(f) {
    if (this.liveFunctions.has(f)) return;
    this.liveFunctions.add(f);
    for (const r of this.returns.get(f)) this.statement(r);
    const at = this.birth.get(f);
    if (at) this.statement(at);
  }
}

module.exports = { Liveness };

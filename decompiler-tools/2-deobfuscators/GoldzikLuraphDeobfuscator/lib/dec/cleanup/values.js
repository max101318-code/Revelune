'use strict';
// What variables can hold, as far as cleaning needs it: which builtin or function a call reaches, and whether an object is known only to
// the code at hand (then changing it is invisible outside).
const { walk, isConst } = require('../scope');
const { SHARED_RESULT, LOOKING, VALUES, effectOf, isMachine } = require('./builtins');

const UNKNOWN = null;
const PRIMITIVE = { t: 'num', v: 0 }; // stands for "some number"

class Values {
  constructor(main, facts) {
    this.facts = facts;
    this.defs = new Map(); // binding -> [expression | UNKNOWN]
    this.calleeOf = new Map(); // reference to a variable -> the call it is the callee of
    this.callOf = new Map(); // function node -> the call of a function expression: (function() ... end)()
    this.answers = new Map(); // question -> Map(variable or call -> answer), see once()
    this.collect(main.body);
    this.holders = new Map(); // function node -> variables whose only value it is
    for (const [b, list] of this.defs) {
      if (list.length === 1 && list[0] && list[0].t === 'func') this.holders.set(list[0], b);
    }
  }

  define(b, e) {
    if (!this.defs.has(b)) this.defs.set(b, []);
    this.defs.get(b).push(e);
  }

  collect(list) {
    walk(list, {
      stat: s => {
        if (s.t === 'local') s.vs.forEach((b, i) => this.assigned(b, s.r, i));
        else if (s.t === 'assign') s.l.forEach((l, i) => { if (l.t === 'local_') this.assigned(l.b, s.r, i); });
        else if (s.t === 'localfunc') this.define(s.b, s.f);
        else if (s.t === 'compound' && s.l.t === 'local_') this.define(s.l.b, PRIMITIVE);
        else if (s.t === 'fornum') this.define(s.v, PRIMITIVE);
        else if (s.t === 'forin') s.vs.forEach(b => this.define(b, UNKNOWN));
      },
      expr: e => {
        if (e.t !== 'call') return;
        const f = e.f.t === 'paren' ? e.f.e : e.f;
        if (f.t === 'local_') this.calleeOf.set(f, e);
        else if (f.t === 'func') this.callOf.set(f, e);
      },
    });
  }
  assigned(b, values, i) {
    const last = values[values.length - 1];
    if (i < values.length - 1 || (i === values.length - 1 && !(last.t === 'vararg'))) this.define(b, values[i]);
    else if (last && (last.t === 'call' || last.t === 'method' || last.t === 'vararg')) this.define(b, UNKNOWN);
    else this.define(b, { t: 'nil' });
  }

  /** Values a variable can have. For a parameter: the arguments of all calls when every call is known. */
  valuesOf(b) {
    const list = this.defs.get(b) || [], v = this.facts.vars.get(b);
    if (!v || v.kind === 'unknown') return [UNKNOWN];
    if (v.kind !== 'param') return list;
    const calls = this.callsOf(v.fn), i = v.fn.params.indexOf(b);
    if (!calls) return [UNKNOWN];
    return list.concat(calls.map(c => {
      if (i < c.a.length - 1 || (i === c.a.length - 1 && c.a[i].t !== 'vararg')) return c.a[i];
      const last = c.a[c.a.length - 1];
      return last && (last.t === 'call' || last.t === 'method' || last.t === 'vararg') ? UNKNOWN : { t: 'nil' };
    }));
  }

  // All calls of a function, null when it may be called from elsewhere.
  callsOf(f) {
    if (this.callOf.has(f)) return [this.callOf.get(f)];
    const holder = this.holders.get(f);
    if (!holder) return null;
    const calls = this.facts.vars.get(holder).refs.filter(r => r.w !== true).map(r => this.calleeOf.get(r.e));
    return calls.every(Boolean) ? calls : null;
  }

  /**
   * Works out the answer to a question about a variable or a call, once. Variables can depend on each other in a circle, a = b and b = a, or
   * next = list[2] and list = { next() }: a question that leads back to itself gets the answer `meanwhile`.
   */
  once(question, about, meanwhile, work) {
    if (!this.answers.has(question)) this.answers.set(question, new Map());
    const answers = this.answers.get(question);
    if (!answers.has(about)) {
      answers.set(about, meanwhile);
      answers.set(about, work());
    }
    return answers.get(about);
  }

  /** Dotted name of the builtin an expression stands for: string.char, also through local aliases. Null if it is something else. */
  nameOf(e, depth = 0) {
    if (depth > 20) return null;
    switch (e.t) {
      case 'paren': return this.nameOf(e.e, depth + 1);
      case 'global': {
        const g = this.facts.globals.get(e.v);
        return g && g.w ? null : e.v;
      }
      case 'index': {
        if (e.k.t !== 'str') return null;
        const o = this.nameOf(e.o, depth + 1);
        if (o === null) return this.isEnvironment(e.o) ? e.k.v : null;
        return `${o}.${e.k.v}`;
      }
      case 'local_': return this.once('name', e.b, null, () => {
        const v = this.facts.vars.get(e.b), list = v && v.kind !== 'param' ? this.valuesOf(e.b).filter(x => !x || x.t !== 'nil') : [];
        return list.length === 1 && list[0] ? this.nameOf(list[0], depth + 1) : null;
      });
      case 'call': // assert(x, message) gives x back
        return this.nameOf(e.f, depth + 1) === 'assert' && e.a.length ? this.nameOf(e.a[0], depth + 1) : null;
    }
    return null;
  }
  isEnvironment(e) {
    if (e.t === 'local_') {
      const list = this.valuesOf(e.b).filter(x => !x || x.t !== 'nil');
      return list.length === 1 && list[0] !== UNKNOWN && list[0].t !== 'local_' && this.isEnvironment(list[0]);
    }
    return e.t === 'call' && e.f.t === 'global' && e.f.v === 'getfenv' && !e.a.length;
  }

  /**
   * What calling e can reach: { fns: function nodes, names: builtins, unknown }. Two names stand for methods read from an object:
   * '(value)' only looks at the object, '(own)' may change it, but nobody else knows it.
   */
  callables(e, found = { fns: new Set(), names: new Set(), unknown: false }, seen = new Set()) {
    if (e === UNKNOWN || seen.has(e)) {
      if (!e) found.unknown = true;
      return found;
    }
    seen.add(e);
    const name = this.nameOf(e);
    if (name) {
      found.names.add(name);
      return found;
    }
    switch (e.t) {
      case 'func': found.fns.add(e); break;
      case 'nil': case 'false': case 'num': case 'str': case 'true': break; // calling these is an error
      case 'paren': this.callables(e.e, found, seen); break;
      case 'local_':
        if (seen.has(e.b)) break;
        seen.add(e.b);
        for (const v of this.valuesOf(e.b)) this.callables(v, found, seen);
        break;
      case 'bin':
        if (e.op === 'and' || e.op === 'or') { this.callables(e.l, found, seen); this.callables(e.r, found, seen); }
        break;
      case 'ifexp': this.callables(e.a, found, seen); this.callables(e.b, found, seen); break;
      case 'call': { // a coroutine runs its function
        const f = this.nameOf(e.f);
        if ((f === 'coroutine.wrap' || f === 'coroutine.create' || f === 'setfenv') && e.a.length) this.callables(e.a[0], found, seen);
        else if (f === 'pairs' || f === 'ipairs' || f === 'string.gmatch') found.names.add('next'); // an iterator
        else found.unknown = true;
        break;
      }
      case 'index': this.member(e, found, seen); break;
      case 'table': break;
      default: found.unknown = true;
    }
    return found;
  }

  // f = object.Method, called later
  member(e, found, seen) {
    if (this.isImpossible(e)) return;
    if (e.k.t === 'str' && (LOOKING.has(e.k.v) || this.isValue(e.o))) found.names.add('(value)');
    else if (this.isInstance(e.o)) found.names.add('(own)');
    else if (e.k.t === 'num' && e.o.t === 'local_') this.item(e.o.b, e.k.v, found, seen);
    else found.unknown = true;
  }
  // t[1] of a table that is only ever made by constructors
  item(b, i, found, seen) {
    for (const e of this.valuesOf(b)) {
      if (e && e.t === 'nil') continue;
      const it = e && e.t === 'table' ? e.it.filter(x => !x.k) : [], last = it[it.length - 1];
      if (it[i - 1]) this.callables(it[i - 1].v, found, seen);
      else if (last && last.v.t === 'method' && LOOKING.has(last.v.name)) found.names.add('(value)');
      else if (last && last.v.t === 'call' && this.callsBuiltin(last.v)) found.names.add('(value)');
      else found.unknown = true;
    }
  }
  callsBuiltin(call) {
    return this.once('builtin', call, false, () => {
      const to = this.callables(call.f);
      return to.names.size > 0 && !to.unknown;
    });
  }

  // Vector3.new(...) and the like, which never change
  isValue(e) {
    if (e.t === 'paren') return this.isValue(e.e);
    if (e.t === 'local_') {
      return this.once('value', e.b, false, () => {
        const list = this.valuesOf(e.b);
        return list.length === 1 && list[0] !== UNKNOWN && list[0].t !== 'local_' && this.isValue(list[0]);
      });
    }
    const name = e.t === 'call' ? this.nameOf(e.f) : this.nameOf(e);
    return name !== null && name.includes('.') && VALUES.has(name.split('.')[0]) && !name.startsWith('Random');
  }

  // An instance made here, or one that hangs below it.
  isInstance(e) {
    switch (e.t) {
      case 'paren': return this.isInstance(e.e);
      case 'method': return /^(Clone|WaitForChild|FindFirst.*)$/.test(e.name) && this.isInstance(e.o);
      case 'call': {
        if (this.nameOf(e.f) === 'Instance.new') return e.a.length < 2 || this.isInstance(e.a[1]);
        const f = e.f.t === 'local_' && this.valuesOf(e.f.b).length === 1 ? this.valuesOf(e.f.b)[0] : e.f;
        return !!f && f.t === 'index' && f.k.t === 'str' && /^(Clone|WaitForChild|FindFirst.*)$/.test(f.k.v) && e.a.length > 0 && this.isInstance(e.a[0]);
      }
      case 'local_': return this.once('instance', e.b, true, () => {
        const list = this.valuesOf(e.b).filter(x => !x || x.t !== 'nil');
        return list.length > 0 && list.every(x => x !== UNKNOWN && this.isInstance(x));
      });
    }
    return false;
  }

  // Fields and calls of nil or of a number: the evaluation ends there.
  isImpossible(e) {
    if (e.t === 'paren') return this.isImpossible(e.e);
    if (e.t === 'index') return e.o.t === 'nil' || e.o.t === 'num' || this.isImpossible(e.o);
    if (e.t === 'call') return e.f.t === 'nil' || e.f.t === 'num' || this.isImpossible(e.f);
    if (e.t !== 'local_') return false;
    return this.once('impossible', e.b, true, () => {
      const list = this.valuesOf(e.b);
      return list.length > 0 && list.every(x => x !== UNKNOWN && x.t !== 'nil' && this.isImpossible(x));
    });
  }

  // Something of the virtual machine, or a part of it.
  isMachinery(e) {
    if (e.t === 'index' || e.t === 'paren') return this.isMachinery(e.t === 'index' ? e.o : e.e);
    if (e.t === 'global') return isMachine(e.v);
    if (e.t !== 'local_') return false;
    return this.once('machinery', e.b, false, () => {
      const list = this.valuesOf(e.b);
      return list.length > 0 && list.every(x => x !== UNKNOWN && this.isMachinery(x));
    });
  }

  /** Is the value a new object (or a plain value) that nobody else knows? */
  isOwn(e) {
    if (e === UNKNOWN) return false;
    if (isConst(e)) return true;
    switch (e.t) {
      case 'table': case 'func': case 'un': return true;
      case 'paren': return this.isOwn(e.e);
      case 'bin': return e.op !== 'and' && e.op !== 'or' ? true : this.isOwn(e.l) && this.isOwn(e.r);
      case 'ifexp': return this.isOwn(e.a) && this.isOwn(e.b);
      case 'global': return isMachine(e.v);
      case 'index': // events and children of an own instance are its own, too
        if (this.isInstance(e.o)) return e.k.t !== 'str' || e.k.v !== 'Parent';
        return this.isImpossible(e) || VALUES.has(String(this.nameOf(e.o))) || this.isMachinery(e.o);
      case 'method': return this.isOwn(e.o) || (LOOKING.has(e.name) && /^(Get(Children|Descendants|Tags|Attributes|FullName)|Is)/.test(e.name));
      case 'local_': return this.once('own', e.b, true, () => this.valuesOf(e.b).every(x => this.isOwn(x)));
      case 'call': {
        const name = this.nameOf(e.f);
        if (!name) return this.isImpossible(e) || this.isInstance(e);
        if (name === 'setmetatable' || name === 'setfenv') return e.a.length > 0 && this.isOwn(e.a[0]);
        if (name === 'Instance.new') return this.isInstance(e);
        return effectOf(name) !== null && !SHARED_RESULT.test(name);
      }
    }
    return false;
  }
}

// The variable an expression like a.b.c starts with, and how many fields follow.
function baseOf(e) {
  let depth = 0;
  while (e.t === 'index' || e.t === 'paren') {
    if (e.t === 'index') depth++;
    e = e.t === 'index' ? e.o : e.e;
  }
  return { base: e, depth };
}

module.exports = { Values, baseOf };

'use strict';
/*
 * Runs a script in a world that answers everything: each unknown global is a "thing" whose fields and call results are things again,
 * or nil, a boolean, a number, a text now and then, decided by a hash of the seed and the thing's path. type() of a thing lies just as
 * reproducibly, functions handed to things are called afterwards, waiting ends after a few rounds. Two versions of a script that behave
 * the same leave the same trace for every seed; a few seeds reach most of the code, whatever the script needs from its real host.
 *
 *   trace(source, { seed, profile, direct }) -> { events: [text], calls: callbacks run, functions: total, reached: functions that ran }
 *   difference(before, after, options) -> null or text
 *
 * "x == y" is compiled as a call, so that comparisons of things with texts and numbers come out both ways.
 *
 * mark(main) puts "__fn(n)" at the start of every function. The number stays with the function whatever a pass does to it, and
 * functions that nothing in the script's world calls can then be called directly (direct: 'all' or a list of numbers).
 */
const { Runtime } = require('./run');
const { LuaTable, Interrupt } = require('../../lib/rt/value');
const { parse } = require('../../lib/lang/parser');
const { walk, mapExpr, mapSub, eachBody } = require('../../lib/dec/scope');

const MAX_EVENTS = 60000, MAX_CALLBACKS = 3000;
// per callback; the main chunk gets more
const MAX_WAITS = 5, MAX_EVENTS_OF_ONE = 1500, STEPS = 150000;
const STANDARD = ['assert', 'error', 'pcall', 'xpcall', 'select', 'setmetatable', 'getmetatable', 'rawget', 'rawset', 'rawequal', 'rawlen', 'unpack',
  'table', 'coroutine', 'bit32', 'bit', 'utf8', 'buffer'];
const PLAIN_MAIN = [0, 0, 0, 0, 0], PLAIN_FIELD = [5, 7, 11, 15, 19], PLAIN_CALL = [6, 9, 15, 19, 23];

function hash(text, seed) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  return (h ^ (h >>> 12)) >>> 0;
}

const builtin = (name, ...a) => ({ t: 'call', f: { t: 'global', v: name }, a });

function mark(main) {
  let n = 0;
  walk(main.body, { func: f => { f.body.unshift({ t: 'call', e: builtin('__fn', { t: 'num', v: n++ }) }); } });
}
const markOf = f => {
  const s = f.body[0], e = s && s.t === 'call' ? s.e : null;
  return e && e.f && e.f.t === 'global' && e.f.v === '__fn' ? e.a[0] : null;
};

// a == b -> __eq(a, b); loop bounds become numbers; every function reports that it runs
function instrument(main) {
  const compare = e => {
    if (e.t === 'func') return markOf(e) ? { t: 'paren', e: builtin('__made', markOf(e), e) } : e;
    mapSub(e, compare);
    if (e.t !== 'bin' || (e.op !== '==' && e.op !== '~=')) return e;
    const call = builtin('__eq', e.l, e.r);
    return e.op === '==' ? { t: 'paren', e: call } : { t: 'un', op: 'not', e: call };
  };
  const number = e => (!e || e.t === 'num' ? e : { t: 'paren', e: builtin('__num', e) });
  let n = 0;
  const after = [];
  walk(main.body, {
    stat: s => {
      if (s.t !== 'localfunc') mapExpr(s, compare);
      else if (markOf(s.f)) after.push([s, { t: 'call', e: builtin('__made', markOf(s.f), { t: 'local_', b: s.b }) }]);
      if (s.t === 'fornum') Object.assign(s, { a: number(s.a), b: number(s.b), c: number(s.c) });
    },
    func: f => { f.body.unshift({ t: 'call', e: builtin('__enter', { t: 'num', v: n++ }) }); },
  });
  if (after.length) {
    const next = new Map(after);
    const complete = list => {
      for (let i = list.length - 1; i >= 0; i--) if (next.has(list[i])) list.splice(i + 1, 0, next.get(list[i]));
    };
    complete(main.body);
    walk(main.body, { stat: s => eachBody(s, complete), func: f => complete(f.body) });
  }
  return n;
}

class Thing extends LuaTable {
  constructor(world, path) {
    super();
    this.path = path.length > 90 ? `#${hash(path, 0).toString(16)}${path.slice(-40)}` : path;
    this.meta = world.meta;
  }
}

class World {
  constructor({ seed = 1, profile = 'roblox', direct = null }) {
    this.seed = seed;
    this.direct = direct;
    this.made = new Map(); // number of a marked function -> its last closure
    this.ran = new Set(); // marked functions that ran
    this.sequence = []; // marked functions called directly
    this.events = [];
    this.queue = [];
    this.called = 0;
    this.main = true; // still in the main chunk: nothing fails there, or most scripts would end at once
    this.reached = new Set();
    this.waits = 0;
    this.last = MAX_EVENTS_OF_ONE * 4; // where the running callback has to stop
    this.clock = 0;
    this.counts = new Map(); // path -> number of calls so far
    this.rt = new Runtime(profile);
    this.rt.output = text => this.event('print', text);
    this.meta = this.metatable();
    this.install();
  }

  event(kind, text) {
    if (this.events.length >= Math.min(MAX_EVENTS, this.last)) throw new Interrupt('enough events');
    this.events.push(`${kind} ${text}`);
  }

  // ---- things ----
  roll(text) { return hash(text, this.seed); }
  number(path) { return this.roll(path) % 12; }

  // what reading a field or calling something gives
  value(path, plain) {
    const n = this.roll(path) % 100;
    if (/"(Is|Has)[A-Z]\w*"\(\)\d*$/.test(path)) return n < (/"Is(Studio|Server|RunMode)"/.test(path) ? 0 : 50);
    if (n < plain[0]) return undefined;
    if (n < plain[1]) return false;
    if (n < plain[2]) return true;
    if (n < plain[3]) return this.number(path);
    if (n < plain[4]) return `text${n}`;
    return new Thing(this, path);
  }

  metatable() {
    const m = new LuaTable(), num = v => (v instanceof Thing ? this.number(v.path) : Number(v) || 0);
    const define = (name, f) => { m.set(name, f); };
    define('__index', (t, k) => {
      const v = this.value(`${t.path}.${this.show(k, 1)}`, this.main ? PLAIN_MAIN : PLAIN_FIELD);
      t.set(k, v);
      return [v];
    });
    define('__newindex', (t, k, v) => {
      this.event('set', `${t.path}.${this.show(k, 1)} = ${this.show(v)}`);
      this.collect(v, 0);
      if (k !== undefined && k === k) t.set(k, v);
      return [];
    });
    define('__call', (t, ...args) => this.call(t.path, args));
    define('__tostring', t => [t.path]);
    define('__len', () => [2]);
    define('__iter', t => [this.iterator(t)]);
    define('__concat', (a, b) => [this.text(a) + this.text(b)]);
    define('__unm', t => [-num(t)]);
    const ops = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b, mod: (a, b) => a % b, pow: (a, b) => a ** b,
      idiv: (a, b) => Math.floor(a / b) };
    for (const [name, f] of Object.entries(ops)) define(`__${name}`, (a, b) => [f(num(a), num(b))]);
    this.num = num;
    return m;
  }

  text(v) { return v instanceof Thing ? v.path : this.rt.R.tostr(v); }

  iterator(t) {
    let i = 0;
    return () => {
      if (++i > 2) return [];
      return [i, this.read(t, i)];
    };
  }
  read(t, k) {
    const v = t.get(k);
    return v === undefined ? this.meta.get('__index')(t, k)[0] : v;
  }

  call(path, args) {
    const self = args[0] instanceof Thing && path.startsWith(`${args[0].path}.`) ? args.slice(1) : args;
    this.event('call', `${path}(${self.map(a => this.show(a)).join(', ')})`);
    if (/wait"?$/i.test(path)) this.wait();
    for (const a of args) this.collect(a, 0);
    const n = (this.counts.get(path) || 0) + 1;
    this.counts.set(path, n);
    const results = [1, 2, 3].slice(0, [1, 1, 1, 1, 1, 1, 1, 2, 3, 0][this.roll(`${path}()${n} results`) % (this.main ? 9 : 10)]);
    return results.map(i => this.value(`${path}()${n > 1 ? n : ''}${i > 1 ? `/${i}` : ''}`, this.main ? PLAIN_MAIN : PLAIN_CALL));
  }

  wait() { if (++this.waits > (this.main ? 60 : MAX_WAITS)) throw new Interrupt('waited long enough'); }

  // goes on with everything that happens, so that loops waiting for a moment end
  now() { return 1000 + this.events.length + (this.clock += 1 / 64); }

  // functions the outside world gets to know are called later
  collect(v, depth) {
    if (typeof v === 'function' && v.node) this.queue.push(v);
    else if (v instanceof LuaTable && !(v instanceof Thing) && depth < 3) for (const k of v.keys()) this.collect(v.get(k), depth + 1);
  }

  show(v, depth = 0) {
    if (v instanceof Thing) return v.path;
    if (v === undefined) return 'nil';
    if (typeof v === 'string') return JSON.stringify(v.replace(/script:\d+:/g, 'script:N:').replace(/0x[0-9a-f]{6,}/g, '0x'));
    if (typeof v === 'function') return '<function>';
    if (v instanceof LuaTable) {
      if (depth > 2) return '{...}';
      return `{ ${v.keys().slice(0, 40).map(k => `${this.show(k, depth + 1)} = ${this.show(v.get(k), depth + 1)}`).sort().join(', ')} }`;
    }
    return this.rt.R.type(v) === 'number' ? this.rt.R.tostr(v) : `<${this.rt.R.type(v)}>`;
  }

  // ---- globals ----
  install() {
    const { rt } = this, real = rt.env, env = new LuaTable();
    const things = new LuaTable();
    things.set('__index', (_, k) => {
      const v = new Thing(this, String(k));
      env.set(k, v);
      return [v];
    });
    env.meta = things;
    const { R } = rt;
    for (const name of STANDARD) if (real.get(name) !== undefined) env.set(name, real.get(name));
    // libraries that take numbers and texts get those of the things
    const plain = (library, convert) => {
      const from = real.get(library), to = new LuaTable();
      for (const k of from.keys()) {
        const f = from.get(k);
        to.set(k, typeof f === 'function' && !f.g ? (...a) => f(...a.map(x => (x instanceof Thing ? convert(x) : x))) : f);
      }
      env.set(library, to);
    };
    plain('math', x => this.number(x.path) + 1);
    plain('string', x => x.path);
    plain('table', x => x);
    const { create, concat } = Object.fromEntries(['create', 'concat'].map(name => [name, real.get('table').get(name)]));
    if (create) env.get('table').set('create', (n, v) => create(n instanceof Thing ? this.number(n.path) : n, v));
    env.get('table').set('concat', (t, ...a) => (t instanceof Thing ? [`concat ${t.path}`] : concat(t, ...a)));
    const { format } = env.get('string') ? { format: real.get('string').get('format') } : {};
    env.get('string').set('format', (f, ...a) => {
      const kinds = String(f).replace(/%%/g, '').match(/%[-+ #0-9.]*[a-zA-Z*]/g) || [];
      return format(f instanceof Thing ? f.path : f, ...a.map((x, i) => (!(x instanceof Thing) ? x : /[sq*]$/.test(kinds[i]) ? x.path : this.number(x.path))));
    });
    for (const name of ['sub', 'rep', 'byte']) {
      const f = real.get('string').get(name);
      env.get('string').set(name, (s, ...a) => f(s instanceof Thing ? s.path : s, ...a.map(x => (x instanceof Thing ? this.number(x.path) : x))));
    }
    env.get('math').set('random', (a, b) => [a === undefined ? 0.5 : b === undefined ? 1 : a]);
    const os = new LuaTable();
    for (const k of ['time', 'clock']) os.set(k, () => [this.now()]);
    os.set('date', () => ['2025-01-01']);
    env.set('os', os);
    const define = (name, f) => {
      f.lname = name;
      env.set(name, f);
    };
    const standard = name => real.get(name);
    define('type', v => [v instanceof Thing ? new Thing(this, `type ${v.path}`) : R.type(v)]);
    define('typeof', v => [v instanceof Thing ? new Thing(this, `type ${v.path}`) : R.type(v)]);
    define('__eq', (a, b) => {
      if (!(a instanceof Thing) && !(b instanceof Thing)) return [R.equal(a, b)];
      if (a === b) return [true];
      const [thing, other] = a instanceof Thing ? [a, b] : [b, a];
      if (other === undefined) return [false];
      const likely = thing.path.startsWith('type ') ? (this.main ? 97 : 75) : 40;
      return [this.roll(`${thing.path} == ${this.show(other)}`) % 100 < likely];
    });
    define('__num', v => [v instanceof Thing ? this.number(v.path) : v]);
    // code that another decompiler could not read
    const fail = real.get('error');
    define('error', (v, level) => {
      if (typeof v !== 'string' || !v.startsWith('devirt')) return fail(v, level);
      this.event('call', v);
      return [];
    });
    const { load } = rt;
    define('loadstring', (text, ...a) => {
      if (typeof text !== 'string' || !text.includes('LPH_')) return this.call('loadstring', [text, ...a]);
      return [load.call(rt, text, '=loaded')];
    });
    const debug = new Thing(this, 'debug'), info = new Thing(this, 'debug.info');
    debug.set('info', (f, what) => {
      if (what !== 'f') return this.call(info.path, [f, what]);
      return [typeof f === 'number' ? env.get('pcall') : f];
    });
    env.set('debug', debug);
    define('__fn', n => { this.ran.add(n); return []; });
    define('__made', (n, f) => { this.made.set(n, f); return [f]; });
    define('__enter', n => { this.reached.add(n); return []; });
    define('tostring', v => [this.text(v)]);
    define('tonumber', (v, b) => (v instanceof Thing ? [this.number(v.path)] : standard('tonumber')(v, b)));
    define('pairs', t => (t instanceof Thing ? [this.iterator(t)] : standard('pairs')(t)));
    define('ipairs', t => (t instanceof Thing ? [this.iterator(t)] : standard('ipairs')(t)));
    define('next', (t, k) => {
      if (!(t instanceof Thing)) return standard('next')(t, k);
      const i = k === undefined ? 1 : Number(k) + 1;
      return i > 2 ? [undefined] : [i, this.read(t, i)];
    });
    define('tick', () => [this.now()]);
    define('time', () => [this.now()]);
    define('print', (...a) => { this.event('print', a.map(x => this.show(x)).join(' ')); return []; });
    const task = new LuaTable();
    const start = name => (f, ...a) => {
      this.event('call', name);
      if (typeof f === 'function' && f.node) this.guarded(f, a);
      return [new Thing(this, 'thread')];
    };
    task.set('spawn', start('task.spawn'));
    task.set('defer', start('task.defer'));
    task.set('delay', (t, f, ...a) => start(`task.delay ${this.show(t)}`)(f, ...a));
    task.set('wait', t => {
      this.event('call', `task.wait ${this.show(t)}`);
      this.wait();
      return [0.1];
    });
    task.set('cancel', () => []);
    env.set('task', task);
    define('spawn', task.get('spawn'));
    define('delay', task.get('delay'));
    define('wait', task.get('wait'));
    rt.env = env;
    // comparisons of things: as numbers
    const compare = (f, order) => (a, b) => (a instanceof Thing || b instanceof Thing ? order(this.num(a), this.num(b)) : f(a, b));
    R.less = R.lt = compare(R.less, (a, b) => a < b);
    R.lessEqual = R.le = compare(R.lessEqual, (a, b) => a <= b);
  }

  // ---- running ----
  // calls a function; errors end up in the trace
  guarded(f, args) {
    const { waits, last } = this;
    this.waits = 0;
    this.last = Math.min(last, this.events.length + MAX_EVENTS_OF_ONE * (this.main ? 4 : 1));
    try {
      return f(...args);
    } catch (e) {
      if (e instanceof Interrupt || !('value' in e)) {
        if (!(e instanceof Interrupt) && !(e instanceof RangeError)) throw e;
        this.last = last + 1;
        this.event('stop', '');
      } else this.event('error', this.show(e.value));
      return [];
    } finally {
      this.waits = waits;
      this.last = last;
    }
  }

  run(source) {
    const { rt } = this;
    const go = (f, args) => {
      rt.limit({ steps: STEPS, ms: 20000 });
      return this.guarded(f, args);
    };
    try {
      const ast = parse(source, { dialect: rt.profile.dialect });
      this.functions = instrument(ast.main);
      const main = rt.compile(ast, '=script');
      for (const v of go(main, [])) this.collect(v, 0);
      this.main = false;
      for (let i = 0; i < this.queue.length && this.called < MAX_CALLBACKS; i++) {
        const f = this.queue[i];
        for (let round = 1; round <= 2; round++) {
          this.called++;
          this.event('callback', `${i}`);
          go(f, [1, 2, 3].map(n => this.value(`callback${i}.${round}.${n}`, round === 1 ? [0, 0, 2, 4, 6] : [10, 20, 40, 50, 60])));
        }
      }
      if (this.direct) this.callDirectly(go);
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
    }
    const { events, called: calls, functions, reached, sequence, missing } = this;
    return { events, calls, functions, reached, sequence, missing };
  }

  // marked functions that did not run yet
  callDirectly(go) {
    const call = n => {
      this.sequence.push(n);
      this.event('direct', String(n));
      go(this.made.get(n), [1, 2, 3].map(i => this.value(`direct${n}.${i}`, [0, 0, 2, 4, 6])));
    };
    this.missing = [];
    if (this.direct !== 'all') {
      for (const n of this.direct) {
        if (this.made.has(n)) call(n);
        else this.missing.push(n);
      }
      return;
    }
    for (let found = true; found;) {
      found = false;
      for (const n of [...this.made.keys()].sort((a, b) => a - b)) {
        if (this.ran.has(n)) continue;
        this.ran.add(n);
        call(n);
        found = true;
      }
    }
  }
}

const trace = (source, options = {}) => new World(options).run(source);

/** null when both traces are the same, otherwise the first difference. */
function compare(a, b) {
  const x = a.events, y = b.events;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  if (i === x.length && i === y.length) return null;
  return `event ${i + 1} of ${x.length}/${y.length}: expected ${String(x[i]).slice(0, 300)}, got ${String(y[i]).slice(0, 300)}`;
}

/** Runs both versions; functions are called directly in both, except those one of them does not create on its way. */
function difference(before, after, options = {}) {
  let a = trace(before, options), b;
  for (;;) {
    b = trace(after, options.direct ? { ...options, direct: a.sequence } : options);
    if (!b.missing || !b.missing.length) break;
    const missing = new Set(b.missing);
    a = trace(before, { ...options, direct: a.sequence.filter(n => !missing.has(n)) });
  }
  return { text: compare(a, b), before: a, after: b };
}

module.exports = { trace, compare, difference, mark };

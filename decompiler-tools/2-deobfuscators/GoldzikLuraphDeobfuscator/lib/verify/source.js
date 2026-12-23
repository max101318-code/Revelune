'use strict';
// What the text of a script says about the worlds it is worth running in.
//
//   const { readSource } = require('./lib/verify/source');
//   const { own, hints } = readSource(source, 'luau');
//     own     names of the globals the script defines. Hosts that make up what they do not know leave these alone: `if not Loaded then` stands
//             in front of the code that defines Loaded.
//     hints   what the script compares the things it gets from its host with, in the form of hints.js: the branch behind
//             `if game.PlaceId == 6284583030` is only entered in a world where the place id is just that. probed: names it only reads to see
//             whether they exist. kinds: name -> what the script makes sure type() says about it: a downloaded library nobody has here passes
//             `assert(type(Library.CreateWindow) == "function")` only when it is known what that asks for. parents: names of things it reads
//             members of, which are no texts and no numbers
//     settings  [{ table, name, value }]: globals the script reads and never assigns, i.e. what its user has to define in front of it
//             (`getgenv().SCRIPT_KEY = "..."`), if the host does not have them. table: '' for the environment of the script, '_G' or 'shared';
//             value: something the script can use, undefined for things it indexes or calls
//     asksForFrames  it looks at names of functions or at tracebacks, see Host.showsFrames
const { parse } = require('../lang/parser');
const { walk } = require('./codegen');

const EQUALITY = new Set(['==', '~=', '!=']);
const ORDERING = new Set(['<', '<=', '>', '>=']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '//', '%', '^']);
const TYPE_FUNCTIONS = new Set(['type', 'typeof']);
const CHUNK = 'loadstring()'; // the only result whose own result has a name: 'loadstring()()' is what downloaded code returns
/** Names of tables that hold globals -> name of the table in `settings`. */
const ENVIRONMENTS = new Map([['getgenv()', ''], ['getfenv()', ''], ['_G', '_G'], ['shared', 'shared']]);
const MAX_NAMES = 6; // of one value
const MAX_DEPTH = 4; // of a chain of local variables

const isDebug = e => e.t === 'index' && e.o.t === 'global' && e.o.v === 'debug' && e.k.t === 'str';

class Reader {
  constructor(ast) {
    this.ast = ast;
    this.values = new Map(); // local variable -> expressions it is assigned, or the name of a parameter
    this.known = Array.from({ length: MAX_DEPTH }, () => new Map()); // depth -> Map: local variable -> its names
    this.own = new Set();
    this.numbers = new Set([0, 1, 2, 3, 0.5, -1, 10]);
    this.strings = new Set(['', 'a', 'b']);
    this.wishes = new Map(); // name -> Map: value -> wish
    this.objects = new Set(); // names of things the script indexes or calls: they have to stay objects
    this.parents = new Set(); // names of things with members
    this.tested = new Set(); // names of things that are only asked whether they are true
    this.probed = new Set(); // names that are only read to see whether that raises an error
    this.asksForFrames = false; // names of functions or a traceback
    this.kinds = new Map(); // name -> type the script looks for
    this.globals = new Map(); // text for a global -> { table, name }
    this.numeric = new Set(); // names of things the script calculates with
    for (const f of ast.funcs) this.assignments(f);
    for (const f of ast.funcs) walk(f.body, n => this.visit(n));
    this.settings = [...this.globals.values()].filter(g => !this.own.has(g.name)).map(g => ({ ...g, value: this.usual(g.name) }));
    for (const name of this.tested) if (!this.objects.has(name) && !this.wishes.has(name)) [true, false].forEach(v => this.wish(name, v));
  }

  assignments(f) {
    const add = (b, v) => {
      if (!this.values.has(b)) this.values.set(b, []);
      this.values.get(b).push(v);
    };
    f.params.forEach((b, i) => add(b, `arg${i + 1}`));
    walk(f.body, n => {
      if (n.t === 'local') n.vs.forEach((b, i) => { if (n.r[i]) add(b, n.r[i]); });
      if (n.t !== 'assign') return n.t === 'func';
      n.l.forEach((x, i) => {
        if (x.t === 'local_' && n.r[i]) add(x.b, n.r[i]);
        if (x.t === 'global') this.own.add(x.v);
        if (x.t === 'index' && x.k.t === 'str' && x.o.t === 'global' && x.o.v === '_G') this.own.add(x.k.v);
      });
      return false;
    });
  }

  /** Last steps on the ways to a value: 'PlaceId' (a member), 'GetAttribute()' (a result), 'arg1' (a parameter). */
  names(e, depth = 0) {
    switch (e.t) {
      case 'paren': case 'cast': return this.names(e.e, depth);
      case 'global': return [e.v];
      case 'index': return e.k.t === 'str' ? [e.k.v] : [];
      case 'method': return [`${e.name}()`];
      case 'call': return this.names(e.f, depth).filter(n => !n.endsWith(')') || n === CHUNK).map(n => `${n}()`);
      case 'local_': return depth < MAX_DEPTH ? this.namesOfVariable(e.b, depth) : [];
      case 'bin': return e.op === 'or' || e.op === 'and' ? [...this.names(e.l, depth), ...this.names(e.r, depth)].slice(0, MAX_NAMES) : [];
    }
    return [];
  }

  /** Once per variable and depth: the registers of a virtual machine inside of the script have dozens of values each, made from each other. */
  namesOfVariable(b, depth) {
    const known = this.known[depth];
    if (!known.has(b)) {
      const names = (this.values.get(b) || []).flatMap(v => (typeof v === 'string' ? [v] : this.names(v, depth + 1)));
      known.set(b, [...new Set(names)].slice(0, MAX_NAMES));
    }
    return known.get(b);
  }

  wish(name, value) {
    if (!this.wishes.has(name)) this.wishes.set(name, new Map());
    this.wishes.get(name).set(value, { value });
  }

  visit(n) {
    switch (n.t) {
      case 'bin':
        if (EQUALITY.has(n.op) || ORDERING.has(n.op)) {
          this.compared(n.l, n.r, n.op);
          this.compared(n.r, n.l, n.op);
          this.typed(n.l, n.r);
          this.typed(n.r, n.l);
        } else if (n.op === 'and' || n.op === 'or') {
          this.test(n.l);
        } else if (ARITHMETIC.has(n.op)) {
          for (const x of [...this.names(n.l), ...this.names(n.r)]) this.numeric.add(x);
        }
        break;
      case 'un': if (n.op === 'not') this.test(n.e); break;
      case 'if': n.cl.forEach(c => this.test(c.c)); break;
      case 'while': case 'repeat': case 'ifexp': this.test(n.c); break;
      case 'global': this.global('', n.v); break;
      case 'index': {
        const names = this.names(n.o), table = this.environment(names);
        if (isDebug(n) && n.k.v === 'traceback') this.asksForFrames = true;
        if (table !== undefined && n.k.t === 'str') this.global(table, n.k.v);
        names.forEach(x => this.objects.add(x));
        if (n.k.t === 'str') names.forEach(x => this.parents.add(x));
        break;
      }
      case 'method': this.names(n.o).forEach(x => this.objects.add(x)); break;
      case 'assign':
        n.l.forEach((x, i) => {
          if (x.t !== 'index' || x.k.t !== 'str' || this.environment(this.names(x.o)) === undefined) return;
          const isPassedOn = n.r[i] && n.r[i].t === 'global' && n.r[i].v === x.k.v; // getgenv().KEY = KEY: the user has set it
          if (!isPassedOn) this.own.add(x.k.v);
        });
        break;
      case 'call':
        if (!n.f) break; // a statement: the call is in n.e
        this.names(n.f).forEach(x => this.objects.add(x));
        if (isDebug(n.f) && n.f.k.v === 'info' && n.a[1] && !(n.a[1].t === 'str' && !n.a[1].v.includes('n'))) this.asksForFrames = true;
        if (n.f.t === 'global' && n.f.v === 'pcall' && n.a[0] && n.a[0].t === 'func') this.probe(n.a[0].body);
        break;
    }
    return false;
  }

  /** A value for a global the script does not define. */
  usual(name) {
    if (this.objects.has(name)) return undefined;
    const [compared] = this.wishes.has(name) ? this.wishes.get(name).keys() : [];
    return compared ?? (this.numeric.has(name) ? 1 : name);
  }

  environment(names) { return ENVIRONMENTS.get(names.find(name => ENVIRONMENTS.has(name))); }
  global(table, name) { this.globals.set(`${table}.${name}`, { table, name }); }

  /** `pcall(function() local x = player.Picture end)`, or the same with return or FindFirstChild. */
  probe(body) {
    if (body.length !== 1) return;
    const [s] = body;
    const e = s.t === 'local' && s.r.length === 1 ? s.r[0] : s.t === 'return' && s.r.length === 1 ? s.r[0] : null;
    if (!e) return;
    if (e.t === 'index' && e.k.t === 'str') this.probed.add(e.k.v);
    if (e.t === 'method' && e.name === 'FindFirstChild' && e.a[0] && e.a[0].t === 'str') this.probed.add(e.a[0].v);
  }

  test(e) {
    if (e.t === 'index' || e.t === 'local_' || e.t === 'method' || e.t === 'call' || e.t === 'global') this.names(e).forEach(n => this.tested.add(n));
  }

  /** `type(e) == "function"` */
  typed(e, other) {
    if (other.t !== 'str' || e.t !== 'call' || !e.f || e.f.t !== 'global' || !TYPE_FUNCTIONS.has(e.f.v) || e.a.length !== 1) return;
    for (const name of this.names(e.a[0])) if (!this.kinds.has(name)) this.kinds.set(name, other.v);
  }

  /** The script compares `e` with `other`. */
  compared(e, other, op) {
    const values = [];
    if (other.t === 'num' && Number.isFinite(other.v)) values.push(other.v, ...(ORDERING.has(op) ? [other.v + 1, other.v - 1] : []));
    else if (other.t === 'str' && other.v.length < 80) values.push(other.v);
    else if (other.t === 'true' || other.t === 'false') values.push(true, false);
    for (const v of values) {
      if (typeof v === 'number') this.numbers.add(v);
      if (typeof v === 'string') this.strings.add(v);
      for (const name of this.names(e)) this.wish(name, v);
    }
  }
}

/** Nothing is known about a text that cannot be parsed. */
function readSource(source, dialect) {
  let ast;
  try {
    ast = parse(source, { dialect });
  } catch (e) {
    if (e.name !== 'LuaSyntaxError') throw e;
    return { own: [], settings: [], hints: { numbers: [0, 1], strings: [''], wishes: new Map(), probed: new Set(), kinds: new Map(), parents: new Set() } };
  }
  const r = new Reader(ast);
  const wishes = new Map([...r.wishes].map(([name, values]) => [name, [...values.values()]]));
  return { own: [...r.own], settings: r.settings, asksForFrames: r.asksForFrames, hints: { numbers: [...r.numbers], strings: [...r.strings], wishes, probed: r.probed, kinds: r.kinds, parents: r.parents } };
}

module.exports = { readSource };

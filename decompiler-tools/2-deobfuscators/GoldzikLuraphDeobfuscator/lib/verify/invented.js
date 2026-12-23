'use strict';
// A host that knows nothing: every global the standard library does not define, and every member and result of such a thing, is made up.
// All of it follows from the seed and from the way the value was reached, so two programs that do the same see the same world, and another
// seed is another world in which other branches are taken.
const { Host } = require('./host');
const { Unknown, hash } = require('./unknown');
const E = require('./exec');
const { hintsOf } = require('./hints');
const { LuaTable, native } = E;

// Calls that only make a value of an engine type. When they happen is nobody's business: decompilers treat their results as constants. For the
// same reason these functions and the items of enums exist in every world, otherwise two programs could fail in a different order.
const CONSTRUCTOR = new RegExp('^(?:Vector[23](?:int16)?|vector|UDim2?|Color3|BrickColor|CFrame|Rect|Ray|Font|TweenInfo|NumberRange|PhysicalProperties'
  + '|(?:Number|Color)Sequence(?:Keypoint)?|Path2DControlPoint)\\.(?:new|create|from[A-Z]\\w*)$');
const ENUM = /^Enum\.\w+(?:\.\w+)?$/;
// Whatever these operators make of an engine value and a number is a number. (Multiples of a vector are vectors.)
const NUMERIC = { add: E.add, sub: E.sub, mod: E.mod, pow: E.pow };

/** An unknown thing whose members and results are values of all types. */
class Invented extends Unknown {
  child(path) { return new Invented(this.host, path, this.type); }

  index(k) {
    if (this.members.has(k)) return this.members.get(k);
    const name = typeof k === 'string' && /^[A-Za-z_]\w*$/.test(k) ? `.${k}` : `[${this.host.show(k)}]`;
    const path = this.path + name;
    const v = CONSTRUCTOR.test(path) || ENUM.test(path) ? this.child(path) : this.host.invent(path, 'member', k);
    if (v instanceof Invented) Object.assign(v, { owner: this, key: k });
    this.members.set(k, v);
    return v;
  }

  callable() {
    if (!this.caller) this.caller = native(typeof this.key === 'string' ? this.key : '', (self, ...args) => this.results(args));
    return this.caller;
  }

  /** Whether this call is the step of a loop after two others: a thing that is called with what it returned last is an iterator, and those end. */
  exhausted(control) {
    this.steps = control !== undefined && control === this.last ? this.steps + 1 : 0;
    return this.steps === 2;
  }

  /** Constructors of engine values give one result, as decompilers take for granted. */
  results(args) {
    if (this.exhausted(args[1])) return [undefined];
    const values = this.made(args);
    [this.last] = values;
    return values;
  }

  made(args) {
    const { path } = this.call(args), count = this.host.resultsOf(this.key, args, path);
    return Array.from({ length: count }, (_, i) => this.host.invent(i ? `${path}~${i + 1}` : path, count > 1 ? 'one of several' : 'result', `${this.key}()`));
  }

  call(args) {
    if (!CONSTRUCTOR.test(this.path)) return super.call(args);
    return this.child(`${this.path}(${args.map(a => this.host.show(a)).join(', ')})`);
  }

  // A numeric for loop and the arithmetic a VM does for it have to come to the same numbers.
  arith(op, a, b) {
    if (!NUMERIC[op] || (typeof a !== 'number' && typeof b !== 'number')) return super.arith(op, a, b);
    const number = v => (typeof v === 'number' ? v : v.asNumber());
    return NUMERIC[op](number(a), number(b));
  }

  /** Mostly small, because it may be the bound of a loop. */
  asNumber() {
    const n = this.host.dice(this.path);
    return 1 + (n >>> 3) % (n % 8 === 0 ? 100 : 4);
  }
  asBound() { return this.asNumber(); }

  /** Texts must not contain the address of a table. */
  concat(a, b) { return [a, b].map(v => (typeof v === 'object' || typeof v === 'function' ? this.host.show(v) : E.str(v))).join(''); }
}

/*
 * How often a value has which type, in percent: members of unknown things, and everything else (results, arguments, upvalues). Every seed has
 * one of these moods. In most of them nearly everything exists, which gets a run deep into the code; the others are full of flags, numbers
 * or missing things. `again` is an object that was handed out before, so that two values can be equal. `wish` comes first: how often a value
 * the code is known to compare the thing with (hints.js) is taken.
 */
const MOODS = [
  { wish: 15, member: { unknown: 97, nil: 1, false: 1, number: 1 }, other: { unknown: 88, nil: 4, false: 4, true: 2, number: 2 } },
  {
    wish: 50,
    member: { unknown: 88, number: 4, string: 4, true: 1, false: 1, nil: 1, again: 1 },
    other: { unknown: 58, number: 12, string: 8, true: 6, false: 5, nil: 5, table: 4, again: 2 },
  },
  { wish: 30, member: { unknown: 95, number: 3, again: 2 }, other: { unknown: 80, number: 6, nil: 8, again: 6 } },
  {
    wish: 50,
    member: { unknown: 60, number: 6, string: 6, true: 6, false: 6, nil: 12, again: 4 },
    other: { unknown: 34, number: 8, string: 6, true: 14, false: 12, nil: 18, table: 4, again: 4 },
  },
  { wish: 80, member: { unknown: 90, true: 3, false: 4, nil: 3 }, other: { unknown: 74, true: 12, false: 12, nil: 2 } },
  {
    wish: 30,
    member: { unknown: 50, number: 26, string: 14, true: 3, false: 3, nil: 3, again: 1 },
    other: { unknown: 20, number: 40, string: 22, true: 5, false: 5, nil: 4, table: 4 },
  },
];

const KEPT = 6; // objects `again` chooses from, and values of one name
const NIL = Symbol('nil');

class InventedHost extends Host {
  /** options: seed; hints (hints.js), which the made-up values come from; missing: [names of globals there are not]; and those of Host */
  constructor(options) {
    super({ hints: hintsOf([]), ...options });
    this.made = new Map(); // global name -> value
    this.known = []; // the first objects that were made up
    this.settled = false; // true: no more objects are added to `known`
    this.named = new Map(); // name -> values it had
    this.mood = MOODS[this.options.seed % MOODS.length];
    const meta = new LuaTable();
    meta.set('__index', native('', (t, k) => [typeof k === 'string' ? this.global(k) : undefined]));
    this.G.meta = meta;
    const load = this.G.get('loadstring');
    this.G.set('loadstring', native('loadstring', (...a) => (
      typeof a[0] === 'string' ? load(...a) : [this.global(`loadstring(${this.show(a[0])})`)]))); // downloaded code
  }

  global(name) {
    if (this.options.missing && this.options.missing.includes(name)) return undefined;
    if (!this.made.has(name)) this.made.set(name, new Invented(this, name));
    return this.made.get(name);
  }

  /** A number that depends on nothing but the seed and the text. The low bits of the bare hash are not random enough for `%`. */
  dice(text) {
    let h = hash(`${this.options.seed}|${text}`);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  }

  pick(list, path) { return list[this.dice(path + '?') % list.length]; }

  /**
   * The value found at `path`; name: see hints.js; use: 'member' or anything else, see MOODS. 'one of several' is never nil: the length of a
   * list with holes depends on how the list was built, and a decompiler may choose another way.
   */
  invent(path, use, name) {
    let v = this.wished(path, name) ?? this.madeUp(this.type(path, use), path);
    if (v === NIL && use === 'one of several') v = this.madeUp('unknown', path);
    if (!this.named.has(name)) this.named.set(name, []);
    if (v !== undefined && this.named.get(name).length < KEPT) this.named.get(name).push(v);
    return v === NIL ? undefined : v;
  }

  /** How many results a call of something called `name` gives; path: of the first of them. */
  resultsOf(name, args, path) {
    if (this.mood.single || /^(?:new|from[A-Z]\w*)$/.test(name)) return 1;
    return [1, 1, 1, 1, 0, 2, 3, 1][this.dice(path + '#') % 8];
  }

  wish() { return undefined; } // the wishes of hosts that know more; here every value goes through invent()

  wished(path, name) {
    const wishes = this.options.hints.wishes.get(name);
    if (!wishes || this.dice(path + '!') % 100 >= this.mood.wish) return undefined;
    const { value, like, type } = this.pick(wishes, path);
    if (value !== undefined) return value;
    if (like !== undefined) return this.named.has(like) ? this.pick(this.named.get(like), path) : undefined;
    if (type === 'boolean') return this.dice(path + '#') % 2 === 0;
    return this.madeUp({ nil: 'nil', number: 'number', string: 'string', table: 'table' }[type] || 'unknown', path);
  }

  type(path, use) {
    let n = this.dice(path) % 100;
    for (const [type, share] of Object.entries(use === 'member' ? this.mood.member : this.mood.other)) {
      if (n < share) return type;
      n -= share;
    }
    return 'unknown';
  }

  madeUp(type, path) {
    switch (type) {
      case 'number': return this.pick(this.options.hints.numbers, path);
      case 'string': return this.pick(this.options.hints.strings, path);
      case 'true': return true;
      case 'false': return false;
      case 'nil': return NIL;
      case 'again': if (this.known.length) return this.pick(this.known, path); break;
      case 'table': {
        const length = this.dice(path + '#') % 4;
        return LuaTable.from(Array.from({ length }, (_, i) => this.invent(`${path}[${i + 1}]`, 'result')));
      }
    }
    const v = new Invented(this, path);
    if (!this.settled && this.known.length < KEPT) this.known.push(v);
    return v;
  }

  callbackArguments(label, round) { return [1, 2, 3].map(i => this.invent(`argument ${i} of ${label} in round ${round}`, 'one of several', 'arg' + i)); }
}

module.exports = { InventedHost, Invented };

'use strict';
// Recording proxies: what a host answers for things it knows nothing about (a downloaded UI library, a game's own modules, results of remote
// calls). Everything about them follows from their access path, so two runs that do the same see the same world.
const E = require('./exec');
const { HostObject, LuaTable, native } = E;

const MAX_PATH = 240;
const MAX_NESTING = 4; // of elements in elements: a script that walks through a table with everything in it has to come to an end
const OPERATOR = { add: '+', sub: '-', mul: '*', div: '/', idiv: '//', mod: '%', pow: '^' };

/** 32 bit FNV-1a, the source of all made-up values. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const shorten = path => (path.length <= MAX_PATH ? path : `${path.slice(0, MAX_PATH - 40)}...${hash(path).toString(16)}`);

class Unknown extends HostObject {
  /** `type` is what type() and typeof() say about it. */
  constructor(host, path, type = 'table') {
    super();
    this.host = host;
    this.path = shorten(path);
    this.type = type;
    this.members = new Map();
    this.owner = null;
    this.calls = 0;
    this.nesting = 0;
  }

  get tname() { return this.type; }
  get ltype() { return this.type === 'table' || this.type === 'function' ? this.type : 'userdata'; }
  get hash() { return hash(this.path); }
  toString() { return `<${this.path}>`; }

  /** Something reached through this one. `name` is the last step of the way: 'CreateWindow' or 'CreateWindow()'. */
  child(path, name) { return new Unknown(this.host, path, this.host.kindOf(name) || (this.type === 'function' ? 'table' : this.type)); }

  index(k) {
    if (this.members.has(k)) return this.members.get(k);
    const name = typeof k === 'string' && /^[A-Za-z_]\w*$/.test(k) ? `.${k}` : `[${this.host.show(k)}]`;
    const wished = this.host.wish(this.path + name, k);
    if (wished !== undefined) {
      this.members.set(k, wished);
      return wished;
    }
    const m = this.child(this.path + name, k);
    m.owner = this;
    m.key = k;
    this.members.set(k, m);
    return m;
  }

  newindex(k, v) {
    const name = typeof k === 'string' ? `.${k}` : `[${this.host.show(k)}]`;
    this.host.record('set', `${this.path}${name}`, [v]);
    this.members.set(k, v);
  }

  callable() {
    if (!this.caller) {
      this.caller = (self, ...args) => [this.call(args)];
      this.caller.lname = typeof this.key === 'string' ? this.key : '';
    }
    return this.caller;
  }

  /** Records the call; the result is a new unknown thing named after the callee and the number of the call. */
  call(args) {
    const method = this.owner !== null && args[0] === this.owner && typeof this.key === 'string';
    const name = method ? `${this.owner.path}:${this.key}` : this.path;
    const passed = method ? args.slice(1) : args;
    this.host.record('call', name, passed);
    this.host.addCallbacks(name, passed);
    this.calls++;
    const path = `${name}()${this.calls > 1 ? `#${this.calls}` : ''}`;
    const wished = this.host.wish(path, `${this.key}()`);
    return wished === undefined ? this.child(path, `${this.key}()`) : wished;
  }

  arith(op, a, b) {
    if (op === 'unm') return this.child(`-${this.path}`);
    if (op === 'add' && b === 0) return this.asBound(); // that is how a VM makes sure that the limit of a loop is a number
    return this.child(`(${this.host.show(a)} ${OPERATOR[op]} ${this.host.show(b)})`);
  }

  compare(op, a, b) {
    const order = this.order(a, b);
    return op === '<' ? order < 0 : order <= 0;
  }

  /** Which one is greater? Has to be the same for every way to ask: `a < b` in the original can be `not (a >= b)` in its other version. */
  order(a, b) {
    if (a === b) return 0;
    const number = text => (this.host.varied ? this.host.dice(text) : hash(text));
    if (a instanceof Unknown && b instanceof Unknown) return Math.sign(number(a.path) - number(b.path));
    const [unknown, other, sign] = a instanceof Unknown ? [a, b, 1] : [b, a, -1];
    return number(`${unknown.path} and ${this.host.show(other)}`) % 2 === 0 ? sign : -sign;
  }

  /** In other worlds an unknown thing can turn out to be the very text or number the script looks for. */
  equals(o) {
    if (this === o) return true;
    return this.host.varied && (typeof o === 'string' || typeof o === 'number') && this.host.dice(`${this.path} is ${this.host.show(o)}`) % 3 === 0;
  }
  concat(a, b) { return E.str(a) + E.str(b); }
  length() { return 2; }

  /** Element i for somebody who asks for all of them. */
  element(i) {
    if (this.nesting >= MAX_NESTING) return undefined;
    const v = this.index(i);
    if (v instanceof Unknown) v.nesting = this.nesting + 1;
    return v;
  }

  /** The elements next() finds in asTable(): one that is nil does not exist. */
  iterate() {
    let i = 0;
    const next = () => {
      while (++i <= 2) {
        const v = this.element(i);
        if (v !== undefined) return [i, v];
      }
      return null;
    };
    return { next };
  }

  // conversions for natives that insist on a type
  asNumber() { return 1 + (this.hash % 100); }
  asBound() { return Math.min(this.asNumber(), 3); } // of a for loop
  asString() { return this.toString(); }
  asTable() { return LuaTable.from([this.element(1), this.element(2)]); }
  asFunction() { return native('', (...args) => [this.call(args)]); }
}

module.exports = { Unknown, hash };

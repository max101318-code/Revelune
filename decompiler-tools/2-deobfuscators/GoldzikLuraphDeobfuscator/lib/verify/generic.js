'use strict';
// Hosts besides Roblox: programs with an ordinary Lua 5.1, LuaJIT, 5.3 or 5.4 inside (game bots, Counter-Strike), and FiveM.
//
// Each of them has hundreds of functions of its own. What the standard library does not define is therefore made up and recorded
// (invented.js); modelled is only what decides which code of a script runs at all: threads, waiting, timers, events and modules.
//
// In world 0 everything a script asks for exists; in the other worlds things are missing, are numbers, or have the values the script
// compares them with.
const E = require('./exec');
const A = require('./std/args');
const base = require('./std/base');
const json = require('./json');
const bit = require('./lua/bit');
const { InventedHost, Invented } = require('./invented');
const { PROFILES } = require('../rt/profiles');
const { LuaTable, LuaThread, LuaError, native, libError } = E;
const { NONE } = A;

const ROBLOX = ['game', 'Game', 'workspace', 'Workspace', 'script', 'Enum', 'Instance', 'shared', 'plugin', 'syn', 'getgenv', 'getrenv', 'gethui', 'identifyexecutor',
  'getexecutorname', 'hookfunction', 'fluxus', 'KRNL_LOADED', 'vector'];
const FIVEM = ['Citizen', 'RegisterNetEvent', 'RegisterServerEvent', 'AddEventHandler', 'TriggerEvent', 'TriggerServerEvent', 'CreateThread', 'exports'];
const LIBRARY_NAMES = new Set(ROBLOX.concat(...Object.values(PROFILES).map(p => p.globals)));

/** Members of the standard library that only Luau has. */
const LUAU_ONLY = {
  table: ['find', 'clear', 'freeze', 'isfrozen', 'clone', 'create'],
  string: ['split'],
  math: ['clamp', 'sign', 'round', 'noise', 'lerp', 'map', 'isnan', 'isinf', 'isfinite'],
  debug: ['info', 'profilebegin', 'profileend', 'setmemorycategory', 'resetmemorycategory', 'getmemorycategory'],
};
const SINCE_52 = { table: ['pack', 'unpack', 'move'], string: ['pack', 'packsize', 'unpack'] };
const UNTIL_52 = {
  table: ['getn', 'maxn', 'foreach', 'foreachi'],
  math: ['pow', 'ldexp', 'frexp', 'log10', 'cosh', 'sinh', 'tanh', 'atan2'],
};

/**
 * Library functions that are recorded, with a made-up result. Loaders check that they are natives (`getfenv(io.write)`), so they have to be
 * functions and not something made up.
 */
const RECORDED = {
  io: ['close', 'flush', 'input', 'lines', 'open', 'output', 'popen', 'read', 'tmpfile', 'type', 'write'],
  os: ['remove', 'rename', 'execute', 'exit', 'setlocale'],
  debug: ['debug', 'gethook', 'getlocal', 'getregistry', 'getupvalue', 'sethook', 'setlocal', 'setupvalue'],
  package: ['loadlib', 'seeall'],
};

/** Names scripts use for "suspend me for n milliseconds" where the host has no other way to wait. */
const WAITING = ['wait', 'sleep', 'Wait', 'Sleep'];
/** Everything exists; in the next worlds many things have the values the script compares them with, after that the moods of invented.js follow. */
const FRIENDLY = { wish: 0, single: true, member: { unknown: 100 }, other: { unknown: 100 } };
const HELPFUL = { ...FRIENDLY, wish: 70 };
const HELPFUL_WORLDS = 3;

/** Table of a host library: the given members, everything else is made up. */
function extensible(host, name, members) {
  const t = A.library(members);
  const meta = new LuaTable();
  const rest = new Invented(host, name);
  meta.set('__index', native('', (self, k) => [rest.index(k)]));
  t.meta = meta;
  return t;
}

/** Functions of the script hosts for Counter-Strike that give more than one result; everything else is taken to give one. */
const RESULTS = {
  screen_size: 2, eye_position: 3, camera_angles: 2, camera_position: 3, system_time: 4, trace_line: 2, trace_bullet: 2, scale_damage: 1,
  get_origin: 3, hitbox_position: 3, get_bounding_box: 5, mouse_position: 2, menu_position: 2, menu_size: 2, measure_text: 2, world_to_screen: 2,
  reference: 3, get_ui_position: 2, hsv_to_rgb: 3, rgb_to_hsv: 3,
};
const VECTOR_FIELD = /^m_(?:vec|ang)[A-Za-z]*$/;

/** string.rep of Lua 5.2 and later and of LuaJIT, with a separator. */
function repeat(...a) {
  const s = A.string(a, 1), n = A.integer(a, 2), separator = A.optString(a, 3, '');
  if (n <= 0) return [''];
  if ((s.length + separator.length) * n > 1 << 28) throw libError('resulting string too large');
  return [(s + separator).repeat(n - 1) + s];
}

class GenericHost extends InventedHost {
  /** options: profile: name in rt/profiles.js; world; own: names of globals the script defines itself, which are nil until it does */
  constructor(options = {}) {
    super({ profile: 'luajit', ...options, seed: options.world || 0 });
    this.profile = PROFILES[this.options.profile];
    this.kind = this.profile.name;
    this.dialect = this.profile.dialect;
    this.own = new Set(this.options.own || []);
    if (!this.options.world) this.mood = FRIENDLY;
    else if (this.options.world <= HELPFUL_WORLDS) this.mood = HELPFUL;
    this.handlers = new Map(); // FiveM: event name -> [handler]
    this.modules = new Map(); // name -> what require() gave
    this.count = new Map(); // name of a recorded library function -> number of calls
    this.waits = new Map(); // name -> function that suspends its thread
    this.standardLibrary();
    if (this.kind === 'fivem') this.fivem();
  }

  programStarts() {
    super.programStarts();
    this.made.clear();
    this.known.length = 0;
    this.count.clear();
    this.modules.clear();
    this.named.clear();
  }

  global(name) {
    if (this.loading || this.own.has(name)) return undefined;
    if (this.waits.has(name)) return this.waits.get(name);
    if (LIBRARY_NAMES.has(name) || (this.kind !== 'fivem' && FIVEM.includes(name))) return undefined;
    return super.global(name);
  }

  /** How many results a function of the unknown API gives. */
  resultsOf(name, args, path) {
    if (name === 'get_prop' && args.some(a => typeof a === 'string' && VECTOR_FIELD.test(a))) return 3;
    return Object.hasOwn(RESULTS, name) ? RESULTS[name] : super.resultsOf(name, args, path);
  }

  // ---- libraries ----

  standardLibrary() {
    const { G, profile } = this;
    const old = profile.version < 5.2;
    E.setStyle(profile);
    for (const k of G.keys()) if (LIBRARY_NAMES.has(k) && !profile.globals.includes(k)) G.set(k, undefined);
    const drop = lists => { for (const [lib, names] of Object.entries(lists)) for (const n of names) G.get(lib).set(n, undefined); };
    drop(LUAU_ONLY);
    drop(old ? SINCE_52 : UNTIL_52);
    if (!old || profile.jit) G.get('string').set('rep', native('rep', repeat));
    else G.get('math').set('log', native('log', (...a) => [Math.log(A.number(a, 1))]));
    G.set('_G', G);
    G.set('_VERSION', profile.versionText);
    if (!old) G.set('_ENV', G);
    const define = (name, f, gen) => { if (profile.globals.includes(name)) G.set(name, native(name, f, gen)); };

    if (old) {
      // the program that runs the script stands below it on the stack, with functions whose environment are the globals
      const getfenv = base.getfenv(() => G);
      define('getfenv', (...a) => {
        const level = a[0] === undefined ? 1 : E.num(a[0]);
        return level >= 0 && !E.levelInfo(Math.trunc(level)) ? [G] : getfenv(...a);
      });
    }
    define('load', (...a) => this.load(a));
    define('loadstring', (...a) => this.load(a));
    define('require', (...a) => this.requireModule(a));
    if (profile.jit) {
      G.set('bit', A.library(bit));
      G.set('jit', A.library({ version: 'LuaJIT 2.1.0-beta3', version_num: 20100, os: 'Windows', arch: 'x86', on: () => NONE, off: () => NONE, flush: () => NONE, status: () => [true] }));
    }
    for (const [lib, names] of Object.entries(RECORDED)) {
      if (!G.get(lib)) G.set(lib, extensible(this, lib, {}));
      for (const n of names) G.get(lib).set(n, native(n, (...a) => this.recorded(`${lib}.${n}`, a)));
    }
    const os = G.get('os');
    os.set('getenv', native('getenv', (...a) => { this.record('read', 'os.getenv', a); return [undefined]; }));
    os.set('tmpname', native('tmpname', () => ['/tmp/lua_1']));
    G.get('string').set('dump', native('dump', () => { throw libError('unable to dump given function'); }));
    G.get('debug').set('getinfo', native('getinfo', (...a) => this.functionInfo(a)));
    G.get('debug').set('traceback', native('traceback', (...a) => this.traceback(a)));
    G.get('debug').set('getmetatable', native('getmetatable', (...a) => [E.metaOf(a[0]) || undefined]));
    G.get('debug').set('setmetatable', native('setmetatable', (...a) => {
      const meta = a[1] === undefined ? null : A.table(a, 2);
      if (a[0] instanceof LuaTable) a[0].meta = meta;
      else if (typeof a[0] === 'string' && meta) E.setStringMeta(meta);
      return [a[0]];
    }));
    if (profile.floats) this.integers();
    for (const name of WAITING) {
      const wait = native(name, () => { throw E.libYieldError(); }, (...a) => this.waitMs(name, a));
      if (!this.own.has(name)) this.waits.set(name, wait);
    }
  }

  /**
   * Lua 5.3 and later: integers have 64 bits (exec.js). There is one kind of number here, so 1.0 is an integer, too: whether a recovered script
   * writes the right one of them is a matter of test/numbers.test.js.
   */
  integers() {
    const isInteger = v => typeof v === 'bigint' || Number.isInteger(v);
    const members = {
      maxinteger: 2n ** 63n - 1n,
      mininteger: -(2n ** 63n),
      type(...a) {
        const v = A.any(a, 1);
        return [isInteger(v) ? 'integer' : typeof v === 'number' ? 'float' : undefined];
      },
      tointeger(...a) {
        const v = typeof a[0] === 'bigint' ? a[0] : E.num(a[0]);
        return [isInteger(v) ? v : undefined];
      },
      ult(...a) {
        const [x, y] = a.map(v => BigInt.asUintN(64, BigInt(v)));
        return [x < y];
      },
      atan: (...a) => [Math.atan2(A.number(a, 1), A.optNumber(a, 2, 1))],
    };
    for (const [k, v] of Object.entries(members)) this.G.get('math').set(k, typeof v === 'function' ? native(k, v) : v);
  }

  compileAst(ast, ...rest) {
    ast.integers = this.profile.floats;
    return super.compileAst(ast, ...rest);
  }

  /** Result of a function nobody models. The protection asks for local variables that do not exist and expects nil. */
  recorded(name, a) {
    if (this.loading) return [undefined];
    this.record('call', name, a);
    this.addCallbacks(name, a);
    const n = this.count.get(name) || 0;
    this.count.set(name, n + 1);
    return [this.invent(`${name}()${n ? `#${n + 1}` : ''}`, 'result', `${name.slice(name.indexOf('.') + 1)}()`)];
  }

  load(a) {
    let chunk = a[0];
    if (chunk instanceof Invented) return [this.invent(`load(${this.show(chunk)})`, 'result', 'load()')]; // downloaded code
    if (typeof chunk === 'function') {
      const parts = [];
      for (let p; (p = E.call(chunk)[0]) !== undefined && p !== ''; ) parts.push(A.string([p], 1));
      chunk = parts.join('');
    } else {
      chunk = A.string(a, 1);
    }
    const name = A.optString(a, 2, chunk);
    try {
      return [this.compile(chunk, E.chunkId(name), a[3])];
    } catch (e) {
      if (e.name !== 'LuaSyntaxError') throw e;
      return [undefined, `${E.chunkId(name)}:${e.line}: ${e.reason}`];
    }
  }

  requireModule(a) {
    const name = A.string(a, 1);
    if (this.loading) throw libError(`module '${name}' not found`);
    const own = this.G.get(name);
    if (own instanceof LuaTable && this.profile.globals.includes(name)) return [own];
    if (!this.modules.has(name)) {
      this.record('call', 'require', [name]);
      this.modules.set(name, this.madeUp('unknown', name));
    }
    return [this.modules.get(name)];
  }

  /** debug.getinfo: just the fields that are asked for. The protection compares lines and names with those of error messages. */
  functionInfo(a) {
    if (a[0] instanceof LuaThread) a.shift();
    const at = typeof a[0] === 'function' ? { f: a[0], line: -1 } : E.levelInfo(A.integer(a, 1));
    if (!at) return [undefined];
    const { f } = at, node = f && f.node, chunk = node ? E.chunkOf(f) : '[C]';
    const line = node ? E.lineOf(node) : -1;
    const fields = {
      S: { source: node ? chunk.replace(/^\[string "(.*)"\]$/s, '$1') : '=[C]', short_src: chunk, what: node ? 'Lua' : 'C', linedefined: line, lastlinedefined: line },
      l: { currentline: this.lineOf(at) },
      n: { namewhat: '' },
      u: { nups: 0, nparams: node ? node.params.length : 0, isvararg: node ? node.va : true },
      f: { func: f },
      t: { istailcall: false },
      L: {},
      r: { ftransfer: 0, ntransfer: 0 },
    };
    const t = new LuaTable();
    for (const c of A.optString(a, 2, 'flnSu')) {
      if (!Object.hasOwn(fields, c)) throw E.argValueError(2, 'invalid option');
      for (const [k, v] of Object.entries(fields[c])) t.set(k, v);
    }
    return [t];
  }

  traceback(a) {
    if (a[0] instanceof LuaThread) a.shift();
    const [message] = a;
    if (message !== undefined && typeof message !== 'string' && typeof message !== 'number') return [message];
    const lines = message === undefined ? ['stack traceback:'] : [E.str(message), 'stack traceback:'];
    if (!this.showsFrames()) return [lines.join('\n')];
    const first = A.optInteger(a, 2, 1);
    for (let i = first, at; i < first + 200 && (at = E.levelInfo(i)); i++) {
      const chunk = at.f && at.f.node && E.chunkOf(at.f);
      lines.push(chunk ? `\t${chunk}:${at.line}: in function <${chunk}:${E.lineOf(at.f.node)}>` : '\t[C]: in ?');
    }
    return [lines.join('\n')];
  }

  // ---- time ----

  * waitMs(name, a) {
    this.record('call', name, a);
    yield* this.sleep((E.num(a[0]) || 0) / 1000);
    return NONE;
  }

  /** Runs `f` as a thread of its own after some seconds. `what`: name of these threads in the trace. */
  start(f, seconds, what) {
    if (typeof f !== 'function') throw libError(`bad argument #1 (function expected, got ${E.tname(f)})`);
    const co = this.newThread(f, `${this.context()} ${what}`.trim());
    this.schedule(co, this.now + seconds, []);
    return [co.id];
  }

  // ---- FiveM ----

  /** AddEventHandler and its relatives; with a function they install it as a handler. */
  listen(by, a) {
    const [name, f] = a;
    const event = this.show(name);
    if (typeof f !== 'function') {
      this.record('call', by, a);
      return NONE;
    }
    this.record('connect', `${by} ${event}`);
    if (!this.handlers.has(name)) this.handlers.set(name, []);
    this.handlers.get(name).push(f);
    const label = `event ${event}`;
    this.connections.push({
      label,
      fire: round => {
        this.G.set('source', 1);
        this.resume(this.newThread(f, label), this.callbackArguments(label, round), true);
      },
    });
    return [this.madeUp('unknown', `${by}(${event})`)];
  }

  fivem() {
    const { G } = this;
    const wait = [() => { throw E.libYieldError(); }, (...a) => this.waitMs('Wait', a)];
    const create = (...a) => { this.record('call', 'CreateThread', a); return this.start(a[0], 0, 'thread'); };
    const timeout = (...a) => { this.record('call', 'SetTimeout', a); return this.start(a[1], (E.num(a[0]) || 0) / 1000, 'timeout'); };
    const listen = by => (...a) => this.listen(by, a);
    const callback = name => (...a) => {
      this.record('call', name, a);
      this.addCallbacks(`${name} ${this.show(a[0])}`, a.slice(1));
      return NONE;
    };
    const members = {
      Wait: wait, CreateThread: create, SetTimeout: timeout, CreateThreadNow: create,
      Trace: (...a) => { this.record('print', '', [this.printText(a[0])], true); return NONE; },
    };
    G.set('Citizen', extensible(this, 'Citizen', members));
    const globals = {
      ...members,
      AddEventHandler: listen('AddEventHandler'),
      RegisterNetEvent: listen('RegisterNetEvent'),
      RegisterServerEvent: listen('RegisterServerEvent'),
      RegisterCommand: callback('RegisterCommand'),
      RegisterNUICallback: callback('RegisterNUICallback'),
      RegisterNuiCallback: callback('RegisterNuiCallback'),
      TriggerEvent: (...a) => {
        this.record('call', 'TriggerEvent', a);
        for (const f of this.handlers.get(a[0]) || []) this.schedule(this.newThread(f, `event ${this.show(a[0])}`), this.now, a.slice(1));
        return NONE;
      },
      GetCurrentResourceName: () => ['resource'],
      GetGameTimer: () => [Math.floor(this.cpu() * 1000)],
      IsDuplicityVersion: () => [(this.options.world || 0) % 2 === 1],
      GetHashKey: (...a) => [this.joaat(A.string(a, 1))],
      joaat: (...a) => [this.joaat(A.string(a, 1))],
    };
    for (const [name, f] of Object.entries(globals)) if (!this.own.has(name)) G.set(name, Array.isArray(f) ? native(name, f[0], f[1]) : native(name, f));
    G.set('source', 1);
    G.set('json', A.library({
      encode: (...a) => [json.encode(a[0], v => json.encode(this.show(v)))],
      decode: (...a) => {
        if (a[0] instanceof Invented) return [this.invent(`json.decode(${this.show(a[0])})`, 'result', 'decode()')];
        try {
          return [json.decode(A.string(a, 1))];
        } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;
          throw new LuaError('json.decode: malformed text');
        }
      },
    }));
  }

  /** Bob Jenkins' one-at-a-time hash of the lower case text, as a signed number. */
  joaat(text) {
    let h = 0;
    for (const c of text.toLowerCase()) {
      h = (h + c.charCodeAt(0)) >>> 0;
      h = (h + (h << 10)) >>> 0;
      h = (h ^ (h >>> 6)) >>> 0;
    }
    h = (h + (h << 3)) >>> 0;
    h = (h ^ (h >>> 11)) >>> 0;
    return (h + (h << 15)) | 0;
  }

  /** What a callback gets: made-up things, never more specific than the callback can tell. */
  callbackArguments(label, round) {
    if (!this.options.world && round === 1) return [1, 2, 3, 4].map(i => this.madeUp('unknown', `argument ${i > 1 ? `${i} ` : ''}of ${label}`));
    return super.callbackArguments(label, round);
  }
}

module.exports = { GenericHost };

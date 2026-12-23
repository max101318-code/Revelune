'use strict';
// Functions script executors add to the game's environment (the "UNC" set and common extras) and the Drawing library.
const E = require('../exec');
const T = require('./types');
const { Instance, NONE } = require('./instance');
const { content } = require('./methods');
const { hash } = require('../unknown');
const { HostObject, LuaTable, LuaError, LuaVector, native } = E;

// ---- Drawing --------------------------------------------------------------------------------------------------------------------------

const DRAWING_DEFAULTS = {
  Visible: false, ZIndex: 0, Transparency: 1, Color: new T.Color3(0, 0, 0), Thickness: 1, From: new T.Vector2(0, 0), To: new T.Vector2(0, 0),
  Position: new T.Vector2(0, 0), Size: new T.Vector2(0, 0), Radius: 0, NumSides: 0, Filled: false, Text: '', Center: false, Outline: false,
  OutlineColor: new T.Color3(0, 0, 0), Font: 0, TextBounds: new T.Vector2(20, 12), Data: '', Rounding: 0,
  PointA: new T.Vector2(0, 0), PointB: new T.Vector2(0, 0), PointC: new T.Vector2(0, 0), PointD: new T.Vector2(0, 0),
};

class DrawingObject extends HostObject {
  constructor(host, kind, serial) {
    super();
    Object.assign(this, { host, kind, label: `Drawing${kind}#${serial}`, values: new Map(), exists: true });
  }

  get tname() { return 'table'; }
  get ltype() { return 'table'; }
  toString() { return this.label; }

  index(k) {
    if (k === 'Remove' || k === 'Destroy') {
      return native(k, self => {
        self.exists = false;
        this.host.record('call', `${self.label}:${k}`);
        return NONE;
      });
    }
    if (k === '__OBJECT_EXISTS') return this.exists;
    if (this.values.has(k)) return this.values.get(k);
    if (k === 'Size' && this.kind === 'Text') return 13;
    return DRAWING_DEFAULTS[k];
  }

  newindex(k, v) {
    this.values.set(k, v);
    this.host.record('set', `${this.label}.${k}`, [v]);
  }
}

// ---- file system of the executor: lives in memory only ------------------------------------------------------------------------------------

function files(host) {
  const store = new Map();
  const path = v => E.str(v).replace(/\\/g, '/').replace(/^\.?\//, '');
  const need = p => {
    if (!store.has(p) || store.get(p) === null) throw new LuaError(`file '${p}' does not exist`);
    return store.get(p);
  };
  return {
    readfile: p => [need(path(p))],
    writefile(p, data) {
      host.record('call', 'writefile', [p, data]);
      store.set(path(p), E.str(data));
      return NONE;
    },
    appendfile(p, data) {
      host.record('call', 'appendfile', [p, data]);
      store.set(path(p), (store.get(path(p)) || '') + E.str(data));
      return NONE;
    },
    isfile: p => [typeof store.get(path(p)) === 'string'],
    isfolder: p => [store.get(path(p)) === null],
    makefolder(p) {
      host.record('call', 'makefolder', [p]);
      store.set(path(p), null);
      return NONE;
    },
    delfile(p) {
      host.record('call', 'delfile', [p]);
      store.delete(path(p));
      return NONE;
    },
    delfolder(p) {
      host.record('call', 'delfolder', [p]);
      store.delete(path(p));
      return NONE;
    },
    listfiles: p => [LuaTable.from([...store.keys()].filter(k => k.startsWith(path(p))))],
    loadfile: p => [host.G.get('loadstring')(need(path(p)))[0]],
    dofile: p => E.call(host.G.get('loadstring')(need(path(p)))[0]),
    getcustomasset: p => [`rbxasset://${path(p)}`],
  };
}

/** Another function value that does the same as `f` (scripts check that the two are not equal). */
function clone(f) {
  if (typeof f !== 'function') throw E.argError(1, 'function', [f]);
  const g = (...a) => f(...a);
  for (const k of ['gen', 'node', 'env', 'lname', 'peek']) if (f[k] !== undefined) g[k] = f[k];
  return g;
}

// ---- hooks and closures ----------------------------------------------------------------------------------------------------------------------

function closures(host) {
  const hooked = new Set();
  const metatables = new Map(); // metatables of host objects as scripts see them
  /** Metatable of anything. That of an instance has the engine's metamethods, so that scripts can hook them. */
  const raw = v => {
    if (!(v instanceof HostObject || v instanceof LuaVector)) return E.metaOf(v) || undefined;
    if (!metatables.has(v.tname)) {
      const m = new LuaTable();
      m.set('__index', native('__index', (self, k) => [E.idx(self, k)]));
      m.set('__newindex', native('__newindex', (self, k, x) => {
        E.set(self, k, x);
        return NONE;
      }));
      m.set('__namecall', native('__namecall', (self, ...a) => E.call(E.idx(self, 'GetFullName'), self, ...a)));
      m.set('__tostring', native('__tostring', self => [E.str(self)]));
      m.set('__metatable', 'The metatable is locked');
      m.frozen = true;
      metatables.set(v.tname, m);
    }
    return metatables.get(v.tname);
  };
  const isNative = f => typeof f === 'function' && !f.node;
  return {
    getrawmetatable: v => [raw(v)],
    setrawmetatable(v, m) {
      if (v instanceof LuaTable) v.meta = m || null;
      return [v];
    },
    setreadonly(t, on) {
      if (t instanceof LuaTable) t.frozen = on === true;
      return NONE;
    },
    make_writeable(t) {
      if (t instanceof LuaTable) t.frozen = false;
      return NONE;
    },
    isreadonly: t => [t instanceof LuaTable && t.frozen === true],
    // the hook itself is not installed: nobody but the script calls the hooked function here, and it gets the original back
    hookfunction(f, g) {
      host.record('call', 'hookfunction', [f, g]);
      host.addCallbacks('hookfunction', [g]);
      hooked.add(f);
      return [f];
    },
    restorefunction(f) {
      hooked.delete(f);
      return NONE;
    },
    isfunctionhooked: f => [hooked.has(f)],
    hookmetamethod(o, name, f) {
      host.record('call', 'hookmetamethod', [o, name, f]);
      return [raw(o) && raw(o).get(name)];
    },
    newcclosure(f) {
      const direct = (...a) => (f.gen && E.X.nc <= E.X.base ? E.cv(f, a) : E.call(f, ...a));
      const g = native('', direct, f.gen && (function* (...a) { return yield* E.callGen(f, a); }));
      return [g];
    },
    newlclosure: f => [f],
    clonefunction: f => [clone(f)],
    iscclosure: f => [isNative(f)],
    islclosure: f => [typeof f === 'function' && !!f.node],
    isexecutorclosure: () => [true],
    checkcaller: () => [true],
    getnamecallmethod: () => [undefined],
    setnamecallmethod: () => NONE,
    getcallingscript: () => [undefined],
    getgc: () => [new LuaTable()],
    getreg: () => [new LuaTable()],
    getinfo: () => [new LuaTable()],
    getconstants: () => [new LuaTable()],
    getupvalues: () => [new LuaTable()],
    getprotos: () => [new LuaTable()],
    getconnections: () => [new LuaTable()],
    cloneref: v => [v],
    compareinstances: (a, b) => [a === b],
    gethui: () => [host.world.service('CoreGui')],
    getinstances: () => [new LuaTable()],
    getnilinstances: () => [new LuaTable()],
    getscripts: () => [new LuaTable()],
    getloadedmodules: () => [new LuaTable()],
    getsenv: () => [new LuaTable()],
    getthreadidentity: () => [8],
    getidentity: () => [8],
    setthreadidentity: () => NONE,
    setidentity: () => NONE,
    gethiddenproperty: (i, k) => [i instanceof Instance ? i.property(k, 'string') : undefined, true],
    sethiddenproperty(i, k, v) {
      host.record('call', 'sethiddenproperty', [i, k, v]);
      return [true];
    },
  };
}

// ---- everything else --------------------------------------------------------------------------------------------------------------------------

/** Functions that only have an effect outside: recorded, no result. */
const EFFECTS = ['setclipboard', 'toclipboard', 'setrbxclipboard', 'queue_on_teleport', 'queueonteleport', 'keypress', 'keyrelease', 'mouse1click',
  'mouse1press', 'mouse1release', 'mouse2click', 'mouse2press', 'mouse2release', 'mousemoveabs', 'mousemoverel', 'mousescroll', 'setfpscap',
  'fireclickdetector', 'fireproximityprompt', 'firetouchinterest', 'firesignal', 'replicatesignal', 'rconsoleprint', 'rconsoleclear',
  'rconsolecreate', 'rconsoledestroy', 'rconsolesettitle', 'messagebox', 'setsimulationradius', 'setscriptable', 'saveinstance'];

function install(host) {
  const G = host.G;
  const define = members => {
    for (const [k, f] of Object.entries(members)) G.set(k, native(k, f));
  };
  define(files(host));
  define(closures(host));
  for (const k of EFFECTS) {
    G.set(k, native(k, (...a) => {
      host.record('call', k, a);
      return NONE;
    }));
  }
  const request = native('request', options => {
    if (!(options instanceof LuaTable)) throw E.argError(1, 'table', [options]);
    // with metamethods: a script finds out by their depth of calls that this is no Lua function somebody put in place of the real one
    const url = E.idx(options, 'Url') || E.idx(options, 'url');
    if (typeof url !== 'string') throw E.libError("invalid argument #1 to 'request' (Url must be a string)");
    host.record('call', 'request', [options]);
    const t = new LuaTable();
    const r = { Success: true, StatusCode: 200, StatusMessage: 'OK', Headers: new LuaTable(), Body: content(url) };
    for (const k in r) t.set(k, r[k]);
    return [t];
  });
  for (const k of ['request', 'http_request']) G.set(k, request);
  for (const [k, members] of Object.entries({ http: { request }, syn: { request }, fluxus: { request } })) {
    const t = new LuaTable();
    for (const [n, f] of Object.entries(members)) t.set(n, f);
    if (k === 'http') G.set(k, t);
  }
  define({
    getgenv: () => [host.env],
    getrenv: () => [host.gameEnv],
    identifyexecutor: () => ['Executor', '1.0'],
    getexecutorname: () => ['Executor', '1.0'],
    gethwid: () => ['0123456789abcdef0123456789abcdef'],
    isrbxactive: () => [true],
    iswindowactive: () => [true],
    getfpscap: () => [60],
    lz4compress: s => [s],
    lz4decompress: s => [s],
  });
  const crypt = new LuaTable();
  for (const k of ['base64encode', 'base64decode', 'hash', 'encrypt', 'decrypt', 'generatekey', 'generatebytes']) {
    crypt.set(k, native(k, (...a) => [base64(k, a) || hash(k + a.map(v => host.show(v)).join()).toString(16)]));
  }
  G.set('crypt', crypt);

  let serial = 0;
  const drawing = new LuaTable();
  drawing.set('new', native('new', kind => {
    const d = new DrawingObject(host, E.str(kind), ++serial);
    host.record('call', 'Drawing.new', [kind]);
    host.events[host.events.length - 1].result = d.label;
    return [d];
  }));
  const fonts = new LuaTable();
  ['UI', 'System', 'Plex', 'Monospace'].forEach((k, i) => fonts.set(k, i));
  drawing.set('Fonts', fonts);
  G.set('Drawing', drawing);
  G.set('cleardrawcache', native('cleardrawcache', () => NONE));
  G.set('isrenderobj', native('isrenderobj', v => [v instanceof DrawingObject]));
}

function base64(k, a) {
  if (k === 'base64encode') return Buffer.from(E.str(a[0]), 'latin1').toString('base64');
  if (k === 'base64decode') return Buffer.from(E.str(a[0]), 'base64').toString('latin1');
  return undefined;
}

module.exports = { install };

'use strict';
// Host for Roblox scripts: LocalScripts as well as scripts for executors (options.executor, on by default).
const E = require('../exec');
const A = require('../std/args');
const base = require('../std/base');
const { Host, FRAME } = require('../host');
const T = require('./types');
const { classInfo } = require('./api');
const { arg } = require('./value');
const { Instance, NONE } = require('./instance');
const { World } = require('./world');
const { PLACEHOLDER } = require('./methods');
const { X, LuaTable, LuaThread, LuaError, HostObject, native, libError, tname } = E;

/** Classes Instance.new refuses although the API has them. */
const ABSTRACT = /^(?:Instance|Object|DataModel|Player|Players|Workspace|BasePart|GuiObject|GuiButton|GuiLabel|GuiBase|GuiBase2d|GuiBase3d|LayerCollector|PVInstance|Light|JointInstance|Constraint|ValueBase|LuaSourceContainer|BaseScript|FormFactorPart|TriangleMeshPart|WorldRoot|ServiceProvider|TweenBase|Tween|InputObject|Mouse|PlayerMouse|AnimationTrack|Terrain|PlayerGui|Backpack|PlayerScripts)$/;

/** Services scripts of executors make instances of. */
const CREATABLE_SERVICES = new Set(['VirtualInputManager', 'VirtualUser']);

class RobloxHost extends Host {
  constructor(options = {}) {
    super({ executor: true, ...options });
    this.kind = 'roblox';
    this.world = new World(this);
    this.script = new Instance(this.world, 'LocalScript', { name: 'Script', open: true });
    this.script.label = 'script';
    this.script.parent = this.world.player.child('PlayerScripts');
    this.installGlobals();
    this.createEnvironments();
    if (this.options.executor) require('./executor').install(this);
  }

  programStarts() {
    super.programStarts();
    this.world.restart();
    this.configure();
  }

  /**
   * What the user of the script sets in front of it (options.settings, see source.js) is there in every second world, the usual one included:
   * without its key a script says so and stops. A plain global that is called or indexed is a function of some executor instead.
   */
  configure() {
    if (this.options.world % 2 === 1) return;
    for (const { table, name, value } of this.options.settings || []) {
      const values = table ? this.G.get(table) : this.G;
      if (values.get(name) === undefined && (table || value !== undefined)) values.set(name, value ?? this.unknown(name));
    }
  }

  showObject(v) {
    if (v instanceof Instance) return this.world.ref(v);
    if (v instanceof T.EnumItem) return String(v);
    if (v instanceof T.Value) return `${v.tname}(${v})`;
    return super.showObject(v);
  }

  installGlobals() {
    const { G, world } = this;
    const define = (k, f, gen) => G.set(k, native(k, f, gen));
    const library = (k, members) => {
      const t = G.get(k) instanceof LuaTable && k !== '_G' ? G.get(k) : new LuaTable();
      for (const [n, v] of Object.entries(members)) t.set(n, Array.isArray(v) ? native(n, v[0], v[1]) : typeof v === 'function' ? native(n, v) : v);
      G.set(k, t);
      return t;
    };
    for (const [k, members] of Object.entries(T.libraries(this))) library(k, members);
    library('Instance', { new: (...a) => this.newInstance(a), fromExisting: (...a) => E.call(world.method('Clone'), a[0]) });
    library('task', this.taskLibrary());
    library('SharedTable', { new: (...a) => [a[0] instanceof LuaTable ? a[0] : new LuaTable()] });
    G.set('Enum', T.enums);
    G.set('game', world.game);
    G.set('Game', world.game);
    G.set('workspace', world.workspace);
    G.set('Workspace', world.workspace);
    G.set('shared', new LuaTable());
    G.set('ypcall', G.get('pcall')); // its former name, still there: the same function

    const wait = [() => { throw E.libYieldError(); }, (...a) => this.wait('wait', A.optNumber(a, 1, 0), true)];
    define('wait', wait[0], wait[1]);
    define('Wait', wait[0], wait[1]);
    define('spawn', f => this.later('spawn', 0, f, []));
    define('Spawn', f => this.later('spawn', 0, f, []));
    define('delay', (t, f) => this.later('delay', E.num(t) || 0, f, []));
    define('Delay', (t, f) => this.later('delay', E.num(t) || 0, f, []));
    define('tick', () => [this.unix()]);
    define('time', () => [this.cpu()]);
    define('elapsedTime', () => [this.cpu()]);
    define('ElapsedTime', () => [this.cpu()]);
    define('version', () => ['0.650.0.6500000']);
    define('printidentity', () => {
      this.record('print', '', ['Current identity is 2'], true);
      return NONE;
    });
    const settings = ['GlobalSettings', 'UserSettings'].map(k => this.openObject(k));
    define('settings', () => [settings[0]]);
    define('UserSettings', () => [settings[1]]);
    define('stats', () => [world.service('Stats')]);
    define('require', (...a) => this.require(a));
    define('collectgarbage', (...a) => {
      if (A.optString(a, 1, 'collect') !== 'count') throw libError('collectgarbage must be called with \'count\'; use gcinfo() instead');
      return [1024];
    });
    const load = G.get('loadstring');
    define('loadstring', (...a) => {
      if (a[0] instanceof HostObject && a[0].asFunction) return [a[0].asFunction()];
      if (typeof a[0] === 'string' && a[0].startsWith(PLACEHOLDER)) return [this.downloaded(a[0].slice(PLACEHOLDER.length, -1))];
      // executors bring their own loadstring, and scripts call it with a second argument that is no name: loadstring(text, true)
      return load(...(typeof a[1] === 'string' ? a : a.slice(0, 1)));
    });
    // the game's libraries cannot be changed
    for (const k of G.keys()) if (G.get(k) instanceof LuaTable && k !== '_G' && k !== 'shared') G.get(k).frozen = true;
  }

  /** The function a downloaded script compiles to: running it gives an unknown library. */
  downloaded(url) {
    return native('', () => {
      this.record('call', `loadstring(${this.show(url)})`);
      return [this.unknown(`loadstring(${this.show(url)})()`, this.kindOf('loadstring()()'))];
    });
  }

  /**
   * A script sees its own table with little more than `script` in it; the globals behind it are reached through __index. Native functions
   * have the environment of the thread, which is the same table.
   */
  createEnvironments() {
    const behind = values => {
      const t = new LuaTable();
      const meta = new LuaTable();
      meta.set('__index', this.G);
      meta.set('__metatable', 'The metatable is locked');
      t.meta = meta;
      for (const [k, v] of Object.entries(values)) t.set(k, v);
      return t;
    };
    this.env = behind({ script: this.script });
    this.gameEnv = behind({ _G: new LuaTable(), shared: new LuaTable() });
    this.G.set('getfenv', native('getfenv', base.getfenv(() => this.env)));
  }

  openObject(className) {
    const known = classInfo(className) ? className : 'Folder';
    const i = new Instance(this.world, known, { open: true, name: className });
    i.label = className;
    return i;
  }

  newInstance(a) {
    if (a.length === 0) throw libError("invalid argument #1 to 'new' (string expected, got no value)");
    const className = arg(a, 1, 'string');
    if (!classInfo(className) || ABSTRACT.test(className) || (this.world.service(className) && !CREATABLE_SERVICES.has(className))) {
      throw new LuaError(`Unable to create an Instance of type "${className}"`);
    }
    const i = new Instance(this.world, className);
    this.record('call', 'Instance.new', a);
    this.events[this.events.length - 1].result = this.world.ref(i);
    if (a[1] !== undefined) i.setParent(a[1]);
    return [i];
  }

  require(a) {
    const v = a[0];
    if (v instanceof LuaTable) return [v];
    if (!(v instanceof HostObject) && typeof v !== 'number') throw new LuaError('Attempted to call require with invalid argument(s).');
    this.record('call', 'require', a);
    // a module returns the same value every time
    this.modules = this.modules || new Map();
    if (!this.modules.has(v)) this.modules.set(v, this.unknown(`require(${this.show(v)})`));
    return [this.modules.get(v)];
  }

  // ---- task ----

  /** Function or thread argument of the task library. */
  runnable(a, n) {
    const f = a[n - 1];
    if (typeof f === 'function' || f instanceof LuaThread) return f;
    if (f instanceof HostObject && f.asFunction) return f.asFunction();
    const name = X.fr[X.ci] ? X.fr[X.ci].lname : '';
    throw libError(`invalid argument #${n} to '${name}' (function or thread expected, got ${a.length < n ? 'no value' : tname(f)})`);
  }

  later(name, seconds, f, args) {
    if (typeof f !== 'function' && !(f instanceof LuaThread)) throw libError(`invalid argument #1 to '${name}' (function expected, got ${tname(f)})`);
    const co = this.newThread(f);
    this.schedule(co, this.now + seconds, args);
    return [co];
  }

  * wait(name, seconds, legacy) {
    this.record('wait', name, [seconds]);
    const passed = yield* this.sleep(legacy ? Math.max(seconds, 2 * FRAME) : seconds);
    return legacy ? [passed, this.now] : [passed];
  }

  taskLibrary() {
    const cannotYield = () => { throw E.libYieldError(); };
    // may only be called where the thread could suspend, but nothing happens here
    const nothing = [() => { if (E.X.nc > E.X.base) throw E.libYieldError(); return NONE; }, function* () { return NONE; }];
    return {
      spawn: (...a) => {
        const co = this.newThread(this.runnable(a, 1));
        this.resume(co, a.slice(1), false);
        return [co];
      },
      defer: (...a) => {
        const co = this.newThread(this.runnable(a, 1));
        this.schedule(co, this.now, a.slice(1));
        return [co];
      },
      delay: (...a) => {
        const seconds = arg(a, 1, 'number', 0);
        const co = this.newThread(this.runnable(a, 2));
        this.schedule(co, this.now + Math.max(0, seconds), a.slice(2));
        return [co];
      },
      wait: [cannotYield, (...a) => this.wait('task.wait', arg(a, 1, 'number', 0), false)],
      cancel(...a) {
        if (!(a[0] instanceof LuaThread)) {
          throw libError(`invalid argument #1 to 'cancel' (thread expected, got ${a.length ? tname(a[0]) : 'no value'})`);
        }
        if (a[0].status !== 'suspended' && a[0].status !== 'dead') throw libError('cannot cancel thread');
        E.closeThread(a[0]);
        return NONE;
      },
      synchronize: nothing,
      desynchronize: nothing,
    };
  }
}

module.exports = { RobloxHost };

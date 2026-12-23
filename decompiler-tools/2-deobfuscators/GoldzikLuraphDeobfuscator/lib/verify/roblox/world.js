'use strict';
// The data model a script sees: game, its services, the local player with a character, and what events deliver.
const E = require('../exec');
const T = require('./types');
const { classInfo } = require('./api');
const { Instance, NONE } = require('./instance');
const { find } = require('./methods');
const gui = require('./gui');
const { hash } = require('../unknown');
const { HostObject, LuaError, native, vector } = E;

/** Services whose content depends on the game: open containers, see instance.js. */
const OPEN = new Set(['Workspace', 'ReplicatedStorage', 'ReplicatedFirst', 'ServerStorage', 'ServerScriptService', 'StarterGui', 'StarterPack',
  'StarterPlayer', 'CoreGui', 'Lighting', 'Teams', 'Stats', 'SoundService', 'Players', 'TextChatService']);
const SERVICE = /(?:Service|Provider|Manager|Context|Client|Storage|Registry|Catalog|Shim)$/;
const OTHER_SERVICES = new Set(['Workspace', 'Players', 'Lighting', 'ReplicatedFirst', 'StarterGui', 'StarterPack', 'StarterPlayer', 'Teams',
  'Debris', 'Chat', 'CoreGui', 'VirtualUser', 'Stats', 'Selection', 'Geometry', 'CorePackages', 'Visit', 'RobloxGui']);

/** Methods executors add to the DataModel. */
const EXECUTOR_METHODS = new Set(['HttpGet', 'HttpGetAsync', 'HttpPost', 'HttpPostAsync', 'GetObjects', 'service', 'getService']);

/** Result of workspace:Raycast. */
class RaycastResult extends HostObject {
  constructor(values) {
    super();
    this.values = values;
  }

  get tname() { return 'RaycastResult'; }
  toString() { return `RaycastResult{${this.values.Instance}}`; }

  index(k) {
    if (Object.hasOwn(this.values, k)) return this.values[k];
    throw new LuaError(`${E.str(k)} is not a valid member of RaycastResult`);
  }
}

class World {
  constructor(host) {
    this.host = host;
    this.methods = new Map(); // name -> function: the engine shares method functions between all instances
    this.services = new Map();
    this.serials = new Map(); // class -> number of labelled instances
    this.guids = 0;
    this.teleportSettings = new Map(); // of TeleportService, scripts use them as a hidden place for values
    this.usedEnums = new Map(); // enum -> items the script looked at, for made-up input events
    T.enums.onAccess = item => this.enumUsed(item);

    this.game = new Instance(this, 'DataModel', { name: 'Game' });
    this.game.label = 'game';
    this.game.child = k => this.serviceNamed(k);
    this.workspace = this.service('Workspace');
    this.player = this.makePlayer('LocalUser', 1234567);
    this.player.label = 'LocalPlayer';
    this.otherPlayer = this.makePlayer('OtherUser', 7654321);
  }

  /** Counts objects from the beginning again: what exists by now belongs to the protection. */
  restart() {
    this.serials.clear();
    this.usedEnums.clear();
    this.teleportSettings.clear();
    this.guids = 0;
  }

  // ---- services and players ----

  service(name) {
    if (this.services.has(name)) return this.services.get(name);
    if (!classInfo(name) || !(SERVICE.test(name) || OTHER_SERVICES.has(name))) return undefined;
    const s = new Instance(this, name, { open: OPEN.has(name) });
    s.label = name;
    s.parent = this.game;
    this.game.children.push(s);
    this.services.set(name, s);
    return s;
  }

  /** `game.X`: services are children under their class name. */
  serviceNamed(name) {
    const alias = { workspace: 'Workspace', 'Run Service': 'RunService' }[name];
    return this.service(alias || name);
  }

  makePlayer(name, id) {
    const players = this.service('Players');
    const p = new Instance(this, 'Player', { open: true, name });
    p.values.set('UserId', id);
    p.values.set('DisplayName', name);
    p.parent = players;
    players.children.push(p);
    for (const c of ['PlayerGui', 'Backpack', 'PlayerScripts', 'StarterGear']) p.adopt(c);
    const character = this.workspace.adopt('Model', name);
    for (const part of ['HumanoidRootPart', 'Head']) character.adopt('Part', part);
    const humanoid = character.adopt('Humanoid');
    humanoid.adopt('Animator');
    character.values.set('PrimaryPart', character.child('HumanoidRootPart'));
    humanoid.values.set('RootPart', character.child('HumanoidRootPart'));
    p.values.set('Character', character);
    character.label = `${name === 'LocalUser' ? 'LocalPlayer' : `Players.${name}`}.Character`;
    return p;
  }

  mouse() {
    if (!this.mouseInstance) {
      const m = new Instance(this, 'PlayerMouse', { open: true, name: 'Mouse' });
      m.label = 'Mouse';
      m.values.set('Hit', new T.CFrame(vector(10, 0, 10), T.IDENTITY.m));
      m.values.set('Target', this.workspace.adopt('Part', 'Target'));
      m.values.set('X', 960);
      m.values.set('Y', 540);
      this.mouseInstance = m;
    }
    return this.mouseInstance;
  }

  raycastResult(origin, direction) {
    const part = this.workspace.child('Hit');
    if (part.unsure) part.become('Part');
    const at = vector(origin.x + direction.x / 2, origin.y + direction.y / 2, origin.z + direction.z / 2);
    const distance = Math.fround(Math.hypot(direction.x, direction.y, direction.z) / 2);
    return new RaycastResult({ Instance: part, Position: at, Normal: vector(0, 1, 0), Material: T.item('Material', 'Plastic'), Distance: distance });
  }

  // ---- names in the trace ----

  /** Stable name of an instance: its path for things of the game, "Class#n" for things the script made. */
  ref(i) {
    if (i.label) return i.label;
    if (i.open && i.parent) {
      const name = /^[A-Za-z_]\w*$/.test(i.name) ? `.${i.name}` : `[${JSON.stringify(i.name)}]`;
      i.label = this.ref(i.parent) + name;
    } else {
      const n = (this.serials.get(i.className) || 0) + 1;
      this.serials.set(i.className, n);
      i.label = `${i.className}#${n}`;
    }
    return i.label;
  }

  // ---- members the API data does not have, or whose value depends on the world ----

  extraMember(i, k) {
    if (i === this.game && EXECUTOR_METHODS.has(k)) return { kind: 'method' };
    return undefined;
  }

  specialProperty(i, k) {
    const absolute = gui.absolute(i, k);
    if (absolute !== undefined) return absolute;
    if (i.className === 'Players' && k === 'LocalPlayer') return this.player;
    if (i.className === 'Workspace' && k === 'CurrentCamera') return this.camera();
    if (i.className === 'Workspace' && k === 'Terrain') return i.child('Terrain');
    if (i.className === 'Workspace' && k === 'DistributedGameTime') return this.host.cpu();
    if (i === this.game && k === 'Workspace') return this.workspace;
    if (i.isA('BasePart') && (k === 'Position' || k === 'CFrame')) {
      // position and CFrame describe the same thing
      const other = i.values.get(k === 'CFrame' ? 'Position' : 'CFrame');
      if (other) return k === 'CFrame' ? new T.CFrame(other, T.IDENTITY.m) : other.p;
      if (!i.open) return undefined;
      const h = hash(this.ref(i));
      const p = vector(h % 200, 5 + (h >>> 8) % 20, (h >>> 16) % 200);
      return k === 'CFrame' ? new T.CFrame(p, T.IDENTITY.m) : p;
    }
    return undefined;
  }

  camera() {
    const c = this.workspace.children.find(x => x.className === 'Camera') || this.workspace.adopt('Camera');
    return c;
  }

  // ---- methods ----

  /** The function behind a method name, shared by all instances. */
  method(k) {
    if (this.methods.has(k)) return this.methods.get(k);
    const checked = self => {
      if (!(self instanceof Instance)) throw new LuaError(`Expected ':' not '.' calling member function ${k}`);
      return self;
    };
    let f;
    if (k === 'WaitForChild' || k === 'waitForChild') {
      f = native(k, (...a) => this.waitForChildNow(checked(a[0]), a), (...a) => this.waitForChild(checked(a[0]), a));
    } else {
      f = native(k, (...a) => this.invoke(checked(a[0]), k, a));
    }
    this.methods.set(k, f);
    return f;
  }

  invoke(self, k, a) {
    const m = find(self, k);
    if (!m) return this.defaultMethod(self, k, a);
    const label = `${this.ref(self)}:${k}`;
    if (m.read) {
      this.host.record('read', label, a.slice(1));
      return m.run(self, a);
    }
    this.host.record('call', label, a.slice(1));
    const event = this.host.events[this.host.events.length - 1];
    this.host.addCallbacks(label, a.slice(1));
    const r = m.run(self, a);
    if (r[0] instanceof Instance) event.result = this.host.show(r[0]);
    return r;
  }

  /** A method without a model: record it, answer with something that fits its name. */
  defaultMethod(self, k, a) {
    const label = `${this.ref(self)}:${k}`;
    this.host.record('call', label, a.slice(1));
    this.host.addCallbacks(label, a.slice(1));
    this.host.lacks(`${self.className}:${k}`);
    const wished = this.host.wish(label, `${k}()`);
    if (wished !== undefined) return [wished];
    if (/^(?:Is|Has|Can|Are)[A-Z]/.test(k)) return [(this.host.varied ? this.host.dice(label) : hash(label)) % 2 === 0];
    return [this.host.unknown(`${label}()`)];
  }

  waitForChildNow(self, a) {
    if (a[1] === undefined) throw new LuaError('Argument 1 missing or nil');
    const c = self.child(E.str(a[1]));
    if (!c) throw E.libYieldError();
    this.host.record('read', `${this.ref(self)}:WaitForChild`, a.slice(1));
    return [c];
  }

  * waitForChild(self, a) {
    if (a[1] === undefined) throw new LuaError('Argument 1 missing or nil');
    this.host.record('read', `${this.ref(self)}:WaitForChild`, a.slice(1));
    const name = E.str(a[1]);
    const limit = a[2] === undefined ? Infinity : E.num(a[2]);
    for (let waited = 0; ; waited++) {
      const c = self.child(name);
      if (c) return [c];
      if (waited > limit) return [undefined];
      if (waited && limit === Infinity && self.expects(name)) return [self.adopt('Folder', name, true)];
      yield* this.host.sleep(1);
    }
  }

  // ---- events ----

  changed(i, k) {
    const s = i.signals.get(`Changed(${k})`);
    if (s && s.waiting.length) s.fire([]);
  }

  childAdded(parent, c) {
    const s = parent.signals.get('ChildAdded');
    if (s && s.waiting.length) s.fire([c]);
  }

  enumUsed(item) {
    const list = this.usedEnums.get(item.type.name) || [];
    if (!list.includes(item)) list.push(item);
    this.usedEnums.set(item.type.name, list);
  }

  /** The item of an enum the script seems to wait for in this round. */
  usedItem(type, round, otherwise) {
    const list = this.usedEnums.get(type) || [];
    return list.length ? list[(round - 1) % list.length] : T.item(type, otherwise);
  }

  input(round) {
    const i = new Instance(this, 'InputObject');
    const kind = this.usedItem('UserInputType', round, 'Keyboard');
    i.label = `Input${round}`;
    i.values.set('UserInputType', kind);
    i.values.set('KeyCode', this.usedItem('KeyCode', round, 'E'));
    i.values.set('Position', vector(960, 540, 0));
    i.values.set('Delta', vector(1, 1, 0));
    i.values.set('UserInputState', T.item('UserInputState', 'Begin'));
    return i;
  }

  /** What handlers of a signal receive when the driver fires it. */
  eventArguments(signal, round) {
    const { name, owner } = signal;
    const make = EVENTS[name];
    if (make) return make(this, round, owner);
    if (/^(?:Changed|AttributeChanged)\(/.test(name)) return NONE;
    return [this.host.unknown(`argument of ${signal.label}`)];
  }
}

const frame = () => [1 / 60];
const nothing = () => NONE;
const input = (w, round) => [w.input(round), false];
const child = (w, round, owner) => [owner.list()[0] || w.workspace.child('Part')];
const EVENTS = {
  Heartbeat: frame, RenderStepped: frame, PreRender: frame, PreSimulation: frame, PostSimulation: frame, PreAnimation: frame,
  Stepped: w => [w.host.cpu(), 1 / 60],
  InputBegan: input, InputChanged: input, InputEnded: input, TouchStarted: input, TouchEnded: input, TouchMoved: input,
  CharacterAdded: (w, r, owner) => [owner.values.get('Character')],
  CharacterRemoving: (w, r, owner) => [owner.values.get('Character')],
  CharacterAppearanceLoaded: (w, r, owner) => [owner.values.get('Character')],
  PlayerAdded: w => [w.otherPlayer], PlayerRemoving: w => [w.otherPlayer],
  ChildAdded: child, ChildRemoved: child, DescendantAdded: child, DescendantRemoving: child,
  Touched: w => [w.workspace.child('Hit')],
  FocusLost: (w, round) => [true, w.input(round)],
  Focused: nothing,
  Activated: (w, round) => [w.input(round), 1],
  MouseButton1Click: nothing, MouseButton2Click: nothing, MouseButton1Down: () => [960, 540], MouseButton1Up: () => [960, 540],
  MouseEnter: () => [960, 540], MouseLeave: () => [960, 540], MouseMoved: () => [960, 540], Button1Down: nothing, Button1Up: nothing,
  Button2Down: nothing, Button2Up: nothing, Move: nothing, KeyDown: () => ['e'], KeyUp: () => ['e'],
  Changed: (w, round, owner) => [owner.isA('ValueBase') ? owner.property('Value', 'int') : 'Name'],
  Died: nothing, HealthChanged: () => [50], Jumping: () => [true], Running: () => [16],
  StateChanged: () => [T.item('HumanoidStateType', 'Running'), T.item('HumanoidStateType', 'Jumping')],
  Chatted: () => ['hello'], Idled: () => [1200], Triggered: w => [w.player], PromptTriggered: w => [w.player],
  Completed: () => [T.item('PlaybackState', 'Completed')], Ended: nothing, Stopped: nothing, Equipped: w => [w.mouse()], Unequipped: nothing,
  AncestryChanged: (w, round, owner) => [owner, owner.parent || undefined],
  Destroying: nothing, Close: nothing, WindowFocused: nothing, WindowFocusReleased: nothing,
};

module.exports = { World };

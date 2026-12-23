'use strict';
// Roblox instances, signals and connections.
//
// Two kinds of instances exist. Those a script creates follow the engine: their class decides what they have, everything else is an error.
// "Open" ones stand for content only the real game knows (the map in Workspace, remotes in ReplicatedStorage, a player's GUI): a name that
// is not a member becomes a child when it is first asked for. The class of such a child is unknown until the script tests for one with IsA.
const E = require('../exec');
const T = require('./types');
const { classInfo, anyMember, isA } = require('./api');
const { hash } = require('../unknown');
const { HostObject, LuaTable, LuaError, native, libError, tname, vector } = E;
const NONE = Object.freeze([]);

// ---- signals ------------------------------------------------------------------------------------------------------------------------

class Connection extends HostObject {
  constructor(signal, handler, once) {
    super();
    Object.assign(this, { signal, handler, once, connected: true });
  }

  get tname() { return 'RBXScriptConnection'; }
  toString() { return 'Connection'; }

  disconnect() {
    this.connected = false;
    this.signal.connections = this.signal.connections.filter(c => c !== this);
  }

  index(k) {
    if (k === 'Connected' || k === 'connected') return this.connected;
    if (k === 'Disconnect' || k === 'disconnect') {
      return native(k, self => {
        if (!(self instanceof Connection)) throw new LuaError(`Expected ':' not '.' calling member function ${k}`);
        self.disconnect();
        return NONE;
      });
    }
    throw new LuaError(`${E.str(k)} is not a valid member of RBXScriptConnection`);
  }
}

/**
 * What a script holds of a signal. The engine makes a new object each time a signal is read: they are equal, but not the same table key,
 * which the anti-tamper code checks.
 */
class SignalValue extends HostObject {
  constructor(signal) {
    super();
    this.signal = signal;
  }

  get tname() { return 'RBXScriptSignal'; }
  toString() { return `Signal ${this.signal.name}`; }
  equals(o) { return o instanceof SignalValue && o.signal === this.signal; }

  index(k) {
    const make = SIGNAL_METHODS[k];
    if (typeof k !== 'string' || !make) throw new LuaError(`${E.str(k)} is not a valid member of RBXScriptSignal`);
    return make(k);
  }
}

class Signal {
  constructor(world, label, name, owner) {
    Object.assign(this, { world, label, name, owner, connections: [], waiting: [] });
  }

  get value() { return new SignalValue(this); }

  connect(f, once) {
    if (typeof f !== 'function') throw new LuaError('Attempt to connect failed: Passed value is not a function');
    const c = new Connection(this, f, once);
    this.connections.push(c);
    this.world.host.record('connect', this.label);
    this.world.host.connections.push({
      label: this.label,
      fire: round => { if (c.connected) this.call(c, this.world.eventArguments(this, round)); },
    });
    return c;
  }

  /** Runs one handler in a thread of its own. */
  call(c, args) {
    if (c.once) c.disconnect();
    const host = this.world.host;
    host.resume(host.newThread(c.handler, `on ${this.label}`), args, true);
  }

  /** Fires the signal for everybody, as the engine does at the next resumption point. */
  fire(args) {
    const host = this.world.host;
    for (const c of [...this.connections]) {
      if (c.once) c.disconnect();
      host.schedule(host.newThread(c.handler, `on ${this.label}`), host.now, args);
    }
    for (const co of this.waiting.splice(0)) host.schedule(co, host.now, args);
  }
}

const selfSignal = (self, k) => {
  if (!(self instanceof SignalValue)) throw new LuaError(`Expected ':' not '.' calling member function ${k}`);
  return self.signal;
};
const connecting = once => k => native(k, (self, f) => [selfSignal(self, k).connect(f, once)]);
const waiting = k => native(k, () => { throw E.libYieldError(); }, function* (self) {
  const signal = selfSignal(self, k);
  const host = signal.world.host;
  // nothing else in the mock world makes events happen, so the engine "fires" it on the next frame
  yield* host.sleep(0);
  return signal.world.eventArguments(signal, 1);
});
const SIGNAL_METHODS = {
  Connect: connecting(false), connect: connecting(false), ConnectParallel: connecting(false), Once: connecting(true),
  Wait: waiting, wait: waiting,
};

// ---- property defaults ----------------------------------------------------------------------------------------------------------------

const LEVELS = 5; // of made-up children
const NUMBERS = new Set(['float', 'double', 'int', 'int64']);
const TEXTS = new Set(['string', 'Content', 'ContentId', 'BinaryString', 'ProtectedString', 'SharedString', 'UniqueId']);
const isPlain = ({ kind, type }) => kind === 'property' && (NUMBERS.has(type) || TEXTS.has(type) || type === 'bool');
const ZERO2 = T.udim2(0, 0, 0, 0);
const GREY = new T.Color3(163 / 255, 162 / 255, 165 / 255);

const BY_TYPE = {
  bool: () => false,
  Vector3: () => T.V0,
  Vector2: () => new T.Vector2(0, 0),
  CFrame: () => T.IDENTITY,
  UDim2: () => ZERO2,
  UDim: () => ZERO2.x,
  Color3: () => GREY,
  Color3uint8: () => GREY,
  BrickColor: () => new T.BrickColor('Medium stone grey'),
  Rect: () => new T.Rect(0, 0, 0, 0),
  NumberRange: () => new T.NumberRange(0, 0),
  Ray: () => new T.Ray(T.V0, T.V0),
  NumberSequence: () => T.NumberSequence.create(1)[0],
  ColorSequence: () => T.ColorSequence.create(new T.Color3(1, 1, 1))[0],
  DateTime: () => new T.DateTime(0),
};

/** Defaults that differ from the zero value of the type, by the class that declares or changes them. */
const DEFAULTS = {
  BasePart: { Size: vector(4, 1.2, 2), CanCollide: true, CanTouch: true, CanQuery: true, CastShadow: true, Mass: 6.72 },
  Humanoid: {
    Health: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50, JumpHeight: 7.2, HipHeight: 2, MaxSlopeAngle: 89, AutoRotate: true,
    UseJumpPower: true, RigType: T.item('HumanoidRigType', 'R15'), DisplayName: '', FloorMaterial: T.item('Material', 'Plastic'),
  },
  Camera: { ViewportSize: new T.Vector2(1920, 1080), FieldOfView: 70, CFrame: new T.CFrame(vector(0, 20, 20), T.IDENTITY.m), NearPlaneZ: -0.1 },
  Workspace: { Gravity: 196.2, FallenPartsDestroyHeight: -500, StreamingEnabled: true },
  DataModel: { PlaceId: 1234567890, GameId: 987654321, JobId: '00000000-1111-4222-8333-444444444444', PlaceVersion: 100, CreatorId: 1 },
  LayerCollector: { Enabled: true, ResetOnSpawn: true },
  GuiObject: { Visible: true, BorderSizePixel: 1, Interactable: true, ZIndex: 1 },
  UIScale: { Scale: 1 },
  UISizeConstraint: { MaxSize: new T.Vector2(Infinity, Infinity) },
  UIAspectRatioConstraint: { AspectRatio: 1 },
  UIGridStyleLayout: { HorizontalAlignment: T.item('HorizontalAlignment', 'Left'), VerticalAlignment: T.item('VerticalAlignment', 'Top') },
  UIListLayout: { FillDirection: T.item('FillDirection', 'Vertical') },
  GuiButton: { AutoButtonColor: true, Active: true },
  TextLabel: { Text: 'Label', TextSize: 14, TextColor3: new T.Color3(27 / 255, 42 / 255, 53 / 255) },
  TextButton: { Text: 'Button', TextSize: 14 },
  TextBox: { Text: 'TextBox', TextSize: 14, ClearTextOnFocus: true },
  Lighting: { ClockTime: 14, Brightness: 2, FogEnd: 100000, GlobalShadows: true, TimeOfDay: '14:00:00' },
  Sound: { Volume: 0.5, PlaybackSpeed: 1, IsLoaded: true, TimeLength: 60, RollOffMaxDistance: 10000 },
  UserInputService: { KeyboardEnabled: true, MouseEnabled: true, WindowFocused: true },
  Player: { UserId: 1234567, AccountAge: 1000, DisplayName: 'LocalUser', CharacterAppearanceId: 1234567, LocaleId: 'en-us' },
  Players: { MaxPlayers: 20, PreferredPlayers: 20, RespawnTime: 5, CharacterAutoLoads: true },
  LocalizationService: { RobloxLocaleId: 'en-us', SystemLocaleId: 'en-us' },
  Instance: { Archivable: true },
  Highlight: { Enabled: true, FillTransparency: 0.5 },
  ProximityPrompt: { Enabled: true, MaxActivationDistance: 10, HoldDuration: 0, RequiresLineOfSight: true },
  Tween: { PlaybackState: T.item('PlaybackState', 'Begin') },
  ParticleEmitter: { Enabled: true, Rate: 20 },
  Light: { Enabled: true, Range: 8, Brightness: 1 },
  Tool: { CanBeDropped: true, Enabled: true, RequiresHandle: true },
};

const MAX_NAME = 100; // the engine cuts longer names
/** Names an instance of a game can have; networking packages call their remotes "RE/Fishing/Cast". */
const PLAUSIBLE = /^[\w .'&!()-]{1,50}(?:\/[\w .'&!()-]{1,50})*$/;

/** Classes of children the engine or most games name this way. */
const CLASS_BY_NAME = {
  Humanoid: 'Humanoid', HumanoidRootPart: 'Part', Head: 'Part', Torso: 'Part', UpperTorso: 'MeshPart', LowerTorso: 'MeshPart', Handle: 'Part',
  Animator: 'Animator', PlayerGui: 'PlayerGui', Backpack: 'Backpack', PlayerScripts: 'PlayerScripts', leaderstats: 'Folder', Camera: 'Camera',
  Terrain: 'Terrain', StarterGear: 'StarterGear', RobloxGui: 'ScreenGui',
};
/** Classes whose children are all of one class. */
const CHILDREN = { Stats: 'StatsItem', StatsItem: 'StatsItem' };

// ---- instances --------------------------------------------------------------------------------------------------------------------------

class Instance extends HostObject {
  /** `open`: see the head of the file. `unsure`: the class is a guess. */
  constructor(world, className, { open = false, unsure = false, name = className } = {}) {
    super();
    Object.assign(this, { world, className, open, unsure, name });
    this.info = classInfo(className);
    this.parent = null;
    this.children = [];
    this.values = new Map();
    this.signals = new Map();
    this.attributes = new LuaTable();
    this.tags = new Set();
    this.locked = false; // destroyed: Parent can no longer change
    this.gone = new Set(); // names of open children that were destroyed or moved away
    this.filled = false; // GetChildren of an open instance has made up its content
    this.level = 0; // how many instances above this one were made up for GetChildren
  }

  get tname() { return 'Instance'; }
  toString() { return this.name; }
  isA(name) { return isA(this.className, name); }

  fullName() {
    const names = [];
    for (let i = this; i && i !== this.world.game; i = i.parent) names.unshift(i.name);
    return this === this.world.game ? this.name : names.join('.');
  }

  /** { kind, type } of a member; for instances of unknown class what the name means elsewhere in the API. */
  member(k) {
    const m = this.info.members.get(k) || this.world.extraMember(this, k);
    if (m || !this.unsure) return m;
    const other = anyMember(k);
    return other && isPlain(other) && this.world.host.hasMembers(k) ? undefined : other; // ReplicatedStorage.Modules.Asset.Rarity: a folder
  }

  index(k) {
    if (typeof k !== 'string') throw libError(`invalid argument #2 (string expected, got ${tname(k)})`);
    switch (k) {
      case 'Name': return this.name;
      case 'ClassName': case 'className': return this.className;
      case 'Parent': case 'parent': return this.parent || undefined;
    }
    const m = this.member(k);
    if (m) {
      if (m.kind === 'method') return this.world.method(k);
      if (m.kind === 'event') return this.signal(k).value;
      return this.property(k, m.type);
    }
    const c = this.child(k);
    if (c) return c;
    throw new LuaError(this.notMember(k));
  }

  notMember(k) { return `${k} is not a valid member of ${this.className} "${this.fullName()}"`; }

  // ---- properties ----

  property(k, type) {
    if (this.values.has(k)) return this.values.get(k);
    const v = this.defaultValue(k, type);
    // instances hand out the same object every time
    if (v instanceof Instance) this.values.set(k, v);
    return v;
  }

  /** In other worlds than the usual one: the value the script looks for, or another one for things that depend on the game. */
  variedValue(k, type) {
    const { host } = this.world;
    const path = `${this.world.ref(this)}.${k}`;
    const js = NUMBERS.has(type) ? 'number' : TEXTS.has(type) ? 'string' : type === 'bool' ? 'boolean' : null;
    if (js === null) return undefined;
    const wished = host.wish(path, k, js);
    if (wished !== undefined || !this.open) return wished;
    return js === 'boolean' ? host.dice(path) % 2 === 0 : undefined;
  }

  defaultValue(k, type) {
    if (this.world.host.varied) {
      const v = this.variedValue(k, type);
      if (v !== undefined) return v;
    }
    for (let c = this.info; c; c = classInfo(c.super)) {
      if (DEFAULTS[c.name] && Object.hasOwn(DEFAULTS[c.name], k)) return DEFAULTS[c.name][k];
    }
    const special = this.world.specialProperty(this, k);
    if (special !== undefined) return special;
    if (NUMBERS.has(type)) return this.open ? 1 + (hash(this.world.ref(this) + k) % 100) : 0;
    if (TEXTS.has(type)) return this.open && k === 'Text' ? `${this.name} text` : '';
    if (Object.hasOwn(BY_TYPE, type)) return BY_TYPE[type]();
    const e = T.enums.type(type);
    if (e) return [...e.items.values()].reduce((a, b) => (b.value < a.value ? b : a));
    if (this.open && classInfo(type)) {
      const c = new Instance(this.world, type === 'BasePart' ? 'Part' : type, { open: true, name: k });
      c.label = `${this.world.ref(this)}.${k}`;
      return c;
    }
    return undefined;
  }

  newindex(k, v) {
    if (typeof k !== 'string') throw libError(`invalid argument #2 (string expected, got ${tname(k)})`);
    if (k === 'Parent' || k === 'parent') {
      this.setParent(v);
      this.world.host.record('set', `${this.world.ref(this)}.Parent`, [v]);
      return;
    }
    const m = k === 'Name' ? { kind: 'property', type: 'string' } : this.member(k);
    if (!m || m.kind !== 'property') {
      if (!this.open) throw new LuaError(this.notMember(k));
    } else {
      if (k === 'ClassName' || k === 'className') throw new LuaError(`Unable to assign property ${k}. Property is read only`);
      v = this.convert(k, m.type, v);
    }
    if (k === 'Name') {
      v = String(v).slice(0, MAX_NAME); // a text nobody knows is an object here
      this.name = v;
    }
    this.world.host.record('set', `${this.world.ref(this)}.${k}`, [v]);
    this.values.set(k, v);
    this.world.changed(this, k);
  }

  /** Value a property takes when `v` is assigned to it. */
  convert(k, type, v) {
    const fail = expected => new LuaError(`Unable to assign property ${k}. ${expected} expected, got ${tname(v)}`);
    if (v instanceof HostObject && v.asType) return v; // unknown things fit everywhere
    if (v instanceof HostObject && v.asNumber) return v;
    if (NUMBERS.has(type)) {
      const n = E.num(v);
      if (n === undefined) throw fail('number');
      return type === 'float' ? Math.fround(n) : n;
    }
    if (type === 'bool') {
      if (typeof v !== 'boolean') throw fail('boolean');
      return v;
    }
    if (TEXTS.has(type)) {
      if (typeof v === 'number') return E.numstr(v);
      if (typeof v !== 'string' && tname(v) !== type) throw fail('string');
      return v;
    }
    const e = T.enums.type(type);
    if (e && tname(v) !== type) { // Font is an enum and a data type: label.Font = Enum.Font.Code, label.FontFace = Font.new(...)
      const item = [...e.items.values()].find(i => i === v || i.name === v || i.value === v);
      if (!item) throw new LuaError(`Unable to assign property ${k}. EnumItem of type ${type} expected, got ${tname(v)}`);
      return item;
    }
    if (Object.hasOwn(BY_TYPE, type) && tname(v) !== type && !this.unsure) throw fail(type);
    return v;
  }

  signal(k) {
    if (!this.signals.has(k)) this.signals.set(k, new Signal(this.world, `${this.world.ref(this)}.${k}`, k, this));
    return this.signals.get(k);
  }

  // ---- tree ----

  setParent(p) {
    if (p !== undefined && !(p instanceof Instance)) {
      if (p instanceof HostObject && p.asNumber) return; // unknown thing: keep the instance where it is
      throw new LuaError(`Unable to assign property Parent. Instance expected, got ${tname(p)}`);
    }
    const next = p || null;
    if (this.locked) {
      const text = i => (i ? i.name : 'NULL');
      throw new LuaError(`The Parent property of ${this.name} is locked, current parent: ${text(this.parent)}, new parent ${text(next)}`);
    }
    for (let i = next; i; i = i.parent) {
      if (i === this) {
        throw new LuaError(i === next ? `Attempt to set ${this.fullName()} as its own parent`
          : `Attempt to set parent of ${this.fullName()} to ${next.fullName()} would result in circular reference`);
      }
    }
    if (this.parent) this.parent.release(this);
    this.parent = next;
    if (next) {
      next.children.push(this);
      next.gone.delete(this.name);
      this.world.childAdded(next, this);
    }
  }

  release(c) {
    this.children = this.children.filter(x => x !== c);
    if (this.open) this.gone.add(c.name);
  }

  destroy() {
    if (this.parent) this.parent.release(this);
    this.parent = null;
    this.locked = true;
    for (const s of this.signals.values()) s.connections.slice().forEach(c => c.disconnect());
    this.children.slice().forEach(c => c.destroy());
  }

  /** Child by name; an open instance creates it when a game could plausibly have it. */
  child(k) {
    const c = this.children.find(x => x.name === k);
    if (c || !this.open || this.gone.has(k) || !PLAUSIBLE.test(k)) return c;
    const known = Object.hasOwn(CHILDREN, this.className) ? CHILDREN[this.className] : Object.hasOwn(CLASS_BY_NAME, k) ? CLASS_BY_NAME[k] : null;
    if (!known && this.world.host.hides(k)) return undefined;
    return this.adopt(known || 'Folder', k, !known);
  }

  /**
   * Whoever waits without a limit for a child knows the game: it has one, also with a strange name ("Mailbox: Send") or in a
   * service that is empty elsewhere. `child` has decided about the plausible names of an open instance.
   */
  expects(k) {
    if (this.gone.has(k)) return false;
    return this.open ? !PLAUSIBLE.test(k) : this.world.services.get(this.className) === this;
  }

  /** Adds a made-up child without telling the script. */
  adopt(className, name = className, unsure = false) {
    const c = new Instance(this.world, className, { open: true, unsure, name });
    c.parent = this;
    c.level = this.level;
    this.children.push(c);
    return c;
  }

  /** Children as GetChildren lists them: an open instance has at least two. A script that walks down such a tree gets to its end. */
  list() {
    if (this.open && !this.filled && this.level < LEVELS) {
      this.filled = true;
      for (let i = this.children.length + 1; i <= 2; i++) this.adopt('Folder', `Child${i}`, true).level++;
    }
    return this.children;
  }

  descendants(depth = 0) {
    if (depth > (this.open ? 2 : 100)) return [];
    return this.list().flatMap(c => [c, ...c.descendants(depth + 1)]);
  }

  /** IsA as a script asks it: an instance of unknown class becomes what it is first asked for; every second one refuses once. */
  askIsA(name) {
    if (this.isA(name)) return true;
    if (!this.unsure || !classInfo(name)) return false;
    if (!this.refused && this.name === 'Child2') {
      this.refused = true;
      return false;
    }
    this.become(CONCRETE[name] || name);
    return true;
  }

  become(className) {
    this.className = className;
    this.info = classInfo(className);
    this.unsure = false;
  }
}

/** Class an instance has when a script only knows it by an abstract one. */
const CONCRETE = {
  BasePart: 'Part', PVInstance: 'Model', GuiObject: 'Frame', GuiButton: 'TextButton', LuaSourceContainer: 'LocalScript', ValueBase: 'IntValue',
  Light: 'PointLight', JointInstance: 'Weld', Constraint: 'HingeConstraint', LayerCollector: 'ScreenGui', BaseScript: 'LocalScript',
  GuiBase2d: 'Frame', GuiLabel: 'TextLabel', TriangleMeshPart: 'MeshPart', FormFactorPart: 'Part', BodyMover: 'BodyVelocity', Instance: 'Folder',
};

module.exports = { Instance, Signal, Connection, NONE, CONCRETE };

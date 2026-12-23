'use strict';
// Methods of instances. Each gets (self, args) with args[0] === self and returns the result list. Methods that are not listed are recorded
// and answered by World.defaultMethod.
const E = require('../exec');
const T = require('./types');
const { arg } = require('./value');
const { classInfo } = require('./api');
const { Instance, NONE, CONCRETE } = require('./instance');
const { hash } = require('../unknown');
const json = require('../json');
const gui = require('./gui');
const { LuaTable, LuaError, HostObject, vector, libError } = E;

const list = a => [LuaTable.from(a)];
const name = (a, n = 2) => arg(a, n, 'string');

/** Name argument of the FindFirst... methods; they have their own text for a missing one. */
function nameArg(a) {
  if (a.length < 2 || a[1] === undefined) throw new LuaError('Argument 1 missing or nil');
  return name(a);
}

function instanceArg(a, n = 2) {
  const v = a[n - 1];
  if (v instanceof Instance) return v;
  if (v instanceof HostObject && v.asNumber) return null;
  if (a.length < n || v === undefined) throw new LuaError(`Argument ${n - 1} missing or nil`);
  throw new LuaError('Unable to cast value to Object');
}

/** First child of a class; open instances make one. */
function childOfClass(self, className, exact) {
  const fits = c => (exact ? c.className === className : c.isA(className));
  const c = self.children.find(fits);
  if (c || !self.open || !classInfo(className)) return c;
  const key = `class ${className}`;
  if (self.gone.has(key) || self.gone.has(CONCRETE[className] || className)) return undefined;
  return self.adopt(CONCRETE[className] || className);
}

function clone(self) {
  const c = new Instance(self.world, self.className, { open: self.open, unsure: self.unsure, name: self.name });
  c.values = new Map(self.values);
  c.tags = new Set(self.tags);
  for (const k of self.attributes.keys()) c.attributes.set(k, self.attributes.get(k));
  for (const x of self.children) {
    const y = clone(x);
    y.parent = c;
    c.children.push(y);
  }
  c.serialFor = self.className;
  return c;
}

// ---- every instance ----

const instanceMethods = {
  IsA: (self, a) => [self.askIsA(name(a))],
  FindFirstChild(self, a) {
    const n = nameArg(a);
    if (a[2] === true && !self.open) return [self.descendants().find(d => d.name === n)];
    const c = self.child(n);
    const { host } = self.world;
    const missing = c && c.unsure && host.varied && host.dice(`${self.world.ref(self)}:FindFirstChild(${n})`) % 4 === 0;
    return [missing ? undefined : c];
  },
  FindFirstChildOfClass: (self, a) => [childOfClass(self, nameArg(a), true)],
  FindFirstChildWhichIsA(self, a) {
    if (a[2] === true && !self.open) return [self.descendants().find(d => d.isA(nameArg(a)))];
    return [childOfClass(self, nameArg(a), false)];
  },
  FindFirstDescendant: (self, a) => [self.open ? self.child(nameArg(a)) : self.descendants().find(d => d.name === nameArg(a))],
  FindFirstAncestor(self, a) {
    const n = nameArg(a);
    for (let i = self.parent; i; i = i.parent) if (i.name === n) return [i];
    return [undefined];
  },
  FindFirstAncestorOfClass(self, a) {
    const n = nameArg(a);
    for (let i = self.parent; i; i = i.parent) if (i.className === n) return [i];
    return [undefined];
  },
  FindFirstAncestorWhichIsA(self, a) {
    const n = nameArg(a);
    for (let i = self.parent; i; i = i.parent) if (i.isA(n)) return [i];
    return [undefined];
  },
  GetChildren: self => list(self.list().slice()),
  GetDescendants: self => list(self.descendants()),
  IsDescendantOf(self, a) {
    const p = instanceArg(a);
    for (let i = self.parent; i; i = i.parent) if (i === p) return [true];
    return [false];
  },
  IsAncestorOf(self, a) {
    for (let i = (instanceArg(a) || self).parent; i; i = i.parent) if (i === self) return [true];
    return [false];
  },
  GetFullName: self => [self.fullName()],
  GetDebugId: self => [`0_${1000 + (hash(self.world.ref(self)) % 9000)}`],
  GetAttribute(self, a) {
    const v = self.attributes.get(name(a));
    if (v !== undefined || !self.open) return [v];
    return [self.world.host.wish(`${self.world.ref(self)}:GetAttribute(${name(a)})`, 'GetAttribute()')];
  },
  GetAttributes(self) {
    const t = new LuaTable();
    for (const k of self.attributes.keys()) t.set(k, self.attributes.get(k));
    return [t];
  },
  GetTags: self => list([...self.tags]),
  HasTag: (self, a) => [self.tags.has(name(a))],
  GetPropertyChangedSignal(self, a) {
    const k = name(a);
    const m = self.member(k);
    if (k !== 'Name' && k !== 'Parent' && !(m && m.kind === 'property') && !self.open) throw new LuaError(`${k} is not a valid property name.`);
    return [self.signal(`Changed(${k})`).value];
  },
  GetAttributeChangedSignal: (self, a) => [self.signal(`AttributeChanged(${name(a)})`).value],
  GetActor: () => [undefined],
  QueryDescendants: self => list(self.descendants()),
};

/** Methods that change something: recorded by World before they run. */
const instanceActions = {
  Destroy(self) {
    self.destroy();
    return NONE;
  },
  Remove(self) {
    self.setParent(undefined);
    return NONE;
  },
  ClearAllChildren(self) {
    self.children.slice().forEach(c => c.destroy());
    self.filled = true;
    return NONE;
  },
  SetAttribute(self, a) {
    self.attributes.set(name(a), a[2]);
    return NONE;
  },
  AddTag(self, a) {
    self.tags.add(name(a));
    return NONE;
  },
  RemoveTag(self, a) {
    self.tags.delete(name(a));
    return NONE;
  },
  Clone: self => [clone(self)],
};

// ---- classes: { class: { method } } ----

const PLACEHOLDER = '-- [content of ';
/** Text a download returns. loadstring and JSONDecode recognise it. */
const content = url => `${PLACEHOLDER}${url}]`;

const number = (a, n, otherwise) => arg(a, n, 'number', otherwise);
const hit = self => {
  const part = self.world.workspace.child('Hit') || self.world.workspace;
  return part;
};

/** What an item of the statistics shows: some number that is always the same. */
const statistic = item => 1 + (hash(item.world.ref(item)) % 9900) / 100;

const reads = {
  DataModel: {
    GetService(self, a) {
      const s = self.world.service(name(a));
      if (!s) throw new LuaError(`'${a[1]}' is not a valid Service name`);
      return [s];
    },
    FindService: (self, a) => [self.world.service(name(a))],
    IsLoaded: () => [true],
    GetJobsInfo: () => [new LuaTable()],
  },
  // settings() and UserSettings() have their groups of settings where game has its services
  GenericSettings: {
    GetService(self, a) {
      const k = name(a);
      if (!/Settings$/.test(k) || !classInfo(k)) throw new LuaError(`'${k}' is not a valid Service name`);
      return [self.children.find(c => c.className === k) || self.adopt(k)];
    },
  },
  Players: {
    GetPlayers: self => list([self.world.player, self.world.otherPlayer]),
    GetPlayerFromCharacter(self, a) {
      const c = instanceArg(a);
      return [[self.world.player, self.world.otherPlayer].find(p => p.values.get('Character') === c)];
    },
    GetPlayerByUserId: (self, a) => [[self.world.player, self.world.otherPlayer].find(p => p.values.get('UserId') === number(a, 2))],
    GetNameFromUserIdAsync: (self, a) => [`User${number(a, 2)}`],
    GetUserIdFromNameAsync: (self, a) => [hash(name(a)) % 1e8],
    GetUserThumbnailAsync: (self, a) => [`rbxthumb://type=AvatarHeadShot&id=${number(a, 2)}`, true],
  },
  Player: {
    GetMouse: self => [self.world.mouse()],
    IsInGroup: () => [false],
    GetRankInGroup: () => [0],
    GetRoleInGroup: () => ['Guest'],
    IsFriendsWith: () => [false],
    GetNetworkPing: () => [0.05],
    HasAppearanceLoaded: () => [true],
    DistanceFromCharacter: () => [10],
  },
  RunService: {
    IsClient: () => [true], IsServer: () => [false], IsStudio: () => [false], IsRunMode: () => [false], IsRunning: () => [true], IsEdit: () => [false],
  },
  EncodingService: require('./encoding'),
  HttpService: {
    JSONEncode(self, a) {
      return [json.encode(a[1], v => {
        if (v instanceof HostObject) return 'null';
        throw new LuaError("Can't convert to JSON");
      })];
    },
    JSONDecode(self, a) {
      if (a[1] instanceof HostObject) return [a[1]];
      const s = name(a);
      if (s.startsWith(PLACEHOLDER)) return [self.world.host.unknown(`JSON(${s.slice(PLACEHOLDER.length, -1)})`)];
      try {
        return [json.decode(s)];
      } catch {
        throw new LuaError("Can't parse JSON");
      }
    },
    UrlEncode: (self, a) => [encodeURIComponent(Buffer.from(name(a), 'latin1').toString('utf8'))],
    GenerateGUID(self, a) {
      const n = (++self.world.guids).toString(16).padStart(12, '0').toUpperCase();
      return [a[1] === false ? `00000000-0000-4000-8000-${n}` : `{00000000-0000-4000-8000-${n}}`];
    },
    GetSecret() { throw new LuaError("Can't find secret with given key"); },
  },
  StatsItem: {
    GetValue: self => [statistic(self)],
    GetValueString: self => [statistic(self).toFixed(2)],
  },
  TeleportService: { GetTeleportSetting: (self, a) => [self.world.teleportSettings.get(name(a))] },
  UserInputService: {
    IsKeyDown: () => [false], IsMouseButtonPressed: () => [false], GetFocusedTextBox: () => [undefined], GetKeysPressed: () => list([]),
    GetMouseLocation: () => [new T.Vector2(960, 540)], GetMouseDelta: () => [new T.Vector2(0, 0)], GetConnectedGamepads: () => list([]),
    GetPlatform: () => [T.item('Platform', 'Windows')], GetLastInputType: () => [T.item('UserInputType', 'Keyboard')],
    GetStringForKeyCode: (self, a) => [T.enumArg(a, 2, 'KeyCode').name], GamepadSupports: () => [false], IsGamepadButtonDown: () => [false],
  },
  GuiService: { GetGuiInset: () => [new T.Vector2(0, 36), new T.Vector2(0, 0)], IsTenFootInterface: () => [false] },
  CollectionService: {
    GetTagged(self, a) {
      const w = self.world;
      const tagged = w.workspace.open ? w.workspace.child(`Tagged ${name(a)}`.replace(/[^\w .'-]/g, '_')) : null;
      return list(tagged ? tagged.list().slice() : []);
    },
    HasTag: (self, a) => [instanceArg(a) ? instanceArg(a).tags.has(name(a, 3)) : false],
    GetTags: (self, a) => list([...(instanceArg(a) ? instanceArg(a).tags : [])]),
    GetInstanceAddedSignal: (self, a) => [self.signal(`InstanceAdded(${name(a)})`).value],
    GetInstanceRemovedSignal: (self, a) => [self.signal(`InstanceRemoved(${name(a)})`).value],
  },
  TextService: {
    GetTextSize: (self, a) => [new T.Vector2(Math.ceil(name(a).length * number(a, 3) * 0.5), number(a, 3))],
  },
  Camera: {
    WorldToViewportPoint: () => [vector(960, 540, 20), true],
    WorldToScreenPoint: () => [vector(960, 504, 20), true],
    ViewportPointToRay: self => [new T.Ray(self.property('CFrame', 'CFrame').p, vector(0, 0, -1))],
    ScreenPointToRay: self => [new T.Ray(self.property('CFrame', 'CFrame').p, vector(0, 0, -1))],
    GetRenderCFrame: self => [self.property('CFrame', 'CFrame')],
    GetPartsObscuringTarget: () => list([]),
  },
  WorldRoot: {
    Raycast: (self, a) => [self.world.raycastResult(arg(a, 2, 'Vector3'), arg(a, 3, 'Vector3'))],
    GetPartBoundsInBox: self => list([hit(self)]), GetPartBoundsInRadius: self => list([hit(self)]), GetPartsInPart: self => list([hit(self)]),
    FindPartOnRay: self => [hit(self), T.V0, vector(0, 1, 0), T.item('Material', 'Plastic')],
    FindPartOnRayWithIgnoreList: self => [hit(self), T.V0, vector(0, 1, 0), T.item('Material', 'Plastic')],
    FindPartOnRayWithWhitelist: self => [hit(self), T.V0, vector(0, 1, 0), T.item('Material', 'Plastic')],
  },
  Workspace: { GetServerTimeNow: self => [self.world.host.unix()], GetRealPhysicsFPS: () => [60] },
  Model: {
    GetPivot: self => [self.values.get('WorldPivot') || T.IDENTITY],
    GetBoundingBox: self => [self.values.get('WorldPivot') || T.IDENTITY, vector(4, 5, 2)],
    GetExtentsSize: () => [vector(4, 5, 2)],
    GetPrimaryPartCFrame: self => [self.values.get('WorldPivot') || T.IDENTITY],
    GetScale: () => [1],
  },
  BasePart: {
    GetPivot: self => [self.property('CFrame', 'CFrame')],
    GetMass: () => [6.72],
    GetTouchingParts: () => list([]),
    GetConnectedParts: self => list([self]),
    CanCollideWith: () => [true],
    GetVelocityAtPosition: () => [T.V0],
    IsGrounded: () => [false],
    CanSetNetworkOwnership: () => [true],
    GetNetworkOwner: self => [self.world.player],
  },
  Humanoid: {
    GetState: () => [T.item('HumanoidStateType', 'Running')],
    GetPlayingAnimationTracks: () => list([]),
    GetAccessories: () => list([]),
    GetLimb: () => [T.item('Limb', 'Torso')],
    GetStateEnabled: () => [true],
    GetMoveVelocity: () => [T.V0],
    GetAppliedDescription: self => [new Instance(self.world, 'HumanoidDescription')],
  },
  Animator: { GetPlayingAnimationTracks: () => list([]) },
  Path2D: {
    GetControlPoints: self => list(self.points || []),
    GetControlPoint: (self, a) => [(self.points || [])[number(a, 2) - 1]],
    GetMaxControlPoints: () => [100],
    GetLength: self => [path(self).length()],
    GetPositionOnCurve: (self, a) => [path(self).query('GetPositionOnCurve', number(a, 2))],
    GetPositionOnCurveArcLength: (self, a) => [path(self).query('GetPositionOnCurveArcLength', number(a, 2))],
    GetTangentOnCurve: (self, a) => [path(self).query('GetTangentOnCurve', number(a, 2))],
    GetTangentOnCurveArcLength: (self, a) => [path(self).query('GetTangentOnCurveArcLength', number(a, 2))],
  },
};

/** Geometry of a Path2D, computed by the engine model of the partial evaluator. */
function path(self) {
  const engine = require('../../vm/engine');
  const Ctor = engine.vec3(0, 0, 0).constructor; // the class of its values, wherever it is defined
  if (!self.parent || !self.parent.isA('GuiBase2d')) throw new LuaError('Attempting to use Path2D with invalid parent');
  const udim2 = u => new Ctor('UDim2.new', [u.x.scale, u.x.offset, u.y.scale, u.y.offset]);
  const points = (self.points || []).map(p => new Ctor('Path2DControlPoint.new', [udim2(p.position), udim2(p.left), udim2(p.right)]));
  const [width, height] = gui.box(self.parent).size;
  const size = new Ctor('UDim2.new', [0, width, 0, height]);
  return {
    length: () => engine.pathLength(points, size),
    query(method, t) {
      const v = engine.curve(method, points, size, t);
      return v.name === 'UDim2.new' ? T.udim2(...v.a) : new T.Vector2(...v.a);
    },
  };
}

const applyGoals = tween => {
  const { target, goals } = tween;
  if (target instanceof Instance) for (const k of goals.keys()) target.values.set(k, goals.get(k));
};

const actions = {
  TweenService: {
    Create(self, a) {
      const t = new Instance(self.world, 'Tween', { name: 'Tween' });
      t.target = a[1];
      t.goals = arg(a, 4, 'table');
      t.values.set('Instance', a[1]);
      t.values.set('TweenInfo', a[2]);
      return [t];
    },
  },
  TweenBase: {
    Play(self) {
      applyGoals(self);
      self.signal('Completed').fire([T.item('PlaybackState', 'Completed')]);
      return NONE;
    },
  },
  Humanoid: {
    TakeDamage(self, a) {
      self.values.set('Health', Math.max(0, self.property('Health', 'float') - number(a, 2)));
      return NONE;
    },
    LoadAnimation: self => [new Instance(self.world, 'AnimationTrack', { open: true })],
    MoveTo(self) {
      self.signal('MoveToFinished').fire([true]);
      return NONE;
    },
  },
  Animator: { LoadAnimation: self => [new Instance(self.world, 'AnimationTrack', { open: true })] },
  Model: {
    PivotTo(self, a) {
      self.values.set('WorldPivot', arg(a, 2, 'CFrame'));
      return NONE;
    },
    SetPrimaryPartCFrame(self, a) {
      self.values.set('WorldPivot', arg(a, 2, 'CFrame'));
      return NONE;
    },
  },
  BasePart: {
    PivotTo(self, a) {
      self.values.set('CFrame', arg(a, 2, 'CFrame'));
      return NONE;
    },
  },
  BindableEvent: {
    Fire(self, a) {
      self.signal('Event').fire(a.slice(1));
      return NONE;
    },
  },
  BindableFunction: {
    Invoke(self, a) {
      const f = self.values.get('OnInvoke');
      if (typeof f !== 'function') return [self.world.host.unknown(`${self.world.ref(self)}:Invoke()`)];
      return E.call(f, ...a.slice(1));
    },
  },
  CollectionService: {
    AddTag(self, a) {
      if (instanceArg(a)) instanceArg(a).tags.add(name(a, 3));
      return NONE;
    },
    RemoveTag(self, a) {
      if (instanceArg(a)) instanceArg(a).tags.delete(name(a, 3));
      return NONE;
    },
  },
  Path2D: {
    SetControlPoints(self, a) {
      const t = arg(a, 2, 'table');
      const points = t.keys().map(k => t.get(k));
      if (points.length > 100) throw libError('Path2D has too many control points');
      if (!points.every(p => p instanceof T.Path2DControlPoint)) throw libError('Unable to cast to Path2DControlPoint');
      self.points = points;
      return NONE;
    },
    InsertControlPoint(self, a) {
      self.points = self.points || [];
      self.points.splice(number(a, 2) - 1, 0, arg(a, 3, 'Path2DControlPoint'));
      return NONE;
    },
    UpdateControlPoint(self, a) {
      self.points[number(a, 2) - 1] = arg(a, 3, 'Path2DControlPoint');
      return NONE;
    },
    RemoveControlPoint(self, a) {
      self.points.splice(number(a, 2) - 1, 1);
      return NONE;
    },
  },
  DataModel: {
    HttpGet: (self, a) => [content(name(a))],
    HttpGetAsync: (self, a) => [content(name(a))],
    HttpPost: (self, a) => [content(name(a))],
    HttpPostAsync: (self, a) => [content(name(a))],
    GetObjects: self => list([new Instance(self.world, 'Model', { open: true, name: 'Object' })]),
    BindToClose: () => NONE,
  },
  HttpService: {
    GetAsync: (self, a) => [content(name(a))],
    PostAsync: (self, a) => [content(name(a))],
    RequestAsync(self, a) {
      const t = new LuaTable();
      const url = arg(a, 2, 'table').get('Url');
      Object.entries({ Success: true, StatusCode: 200, StatusMessage: 'OK', Headers: new LuaTable(), Body: content(E.str(url)) })
        .forEach(([k, v]) => t.set(k, v));
      return [t];
    },
  },
  Players: { Chat: () => NONE },
  TeleportService: {
    SetTeleportSetting(self, a) {
      self.world.teleportSettings.set(name(a), a[2]);
      return NONE;
    },
  },
};

/** Old spellings that are still the same function. */
const ALIASES = {
  isA: 'IsA', findFirstChild: 'FindFirstChild', getChildren: 'GetChildren', children: 'GetChildren', clone: 'Clone', destroy: 'Destroy',
  remove: 'Remove', isDescendantOf: 'IsDescendantOf', service: 'GetService', getService: 'GetService', getPlayers: 'GetPlayers',
  players: 'GetPlayers', loadAnimation: 'LoadAnimation', takeDamage: 'TakeDamage', isKeyDown: 'IsKeyDown', playerFromCharacter:
  'GetPlayerFromCharacter', findPartOnRay: 'FindPartOnRay', getMass: 'GetMass',
};

/** { run, read } for a method of an instance, or undefined. `read`: it only answers a question. */
function find(self, k) {
  const m = ALIASES[k] || k;
  if (Object.hasOwn(instanceMethods, m)) return { run: instanceMethods[m], read: true };
  if (Object.hasOwn(instanceActions, m)) return { run: instanceActions[m], read: false };
  for (const [table, read] of [[reads, true], [actions, false]]) {
    for (const c of Object.keys(table)) {
      if (Object.hasOwn(table[c], m) && (self.isA(c) || self.unsure)) return { run: table[c][m], read };
    }
  }
  return undefined;
}

module.exports = { find, content, PLACEHOLDER };

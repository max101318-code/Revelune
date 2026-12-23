'use strict';
// What is known about the Roblox API and executor functions, as far as it helps to name variables.
// Result names: a string, or an array for several results; '' means "says nothing". '$1' stands for the first argument (text or name).

// Parameters of event handlers.
const SIGNALS = {
  PlayerAdded: ['player'], PlayerRemoving: ['player'], PlayerMembershipChanged: ['player'],
  CharacterAdded: ['character'], CharacterRemoving: ['character'], CharacterAppearanceLoaded: ['character'],
  Chatted: ['message', 'recipient'], Idled: ['idleTime'], OnTeleport: ['teleportState', 'placeId'],
  HealthChanged: ['health'], StateChanged: ['oldState', 'newState'], MoveToFinished: ['reached'], Running: ['speed'], Climbing: ['speed'],
  Swimming: ['speed'], Jumping: ['isActive'], FreeFalling: ['isActive'], Seated: ['isSeated', 'seatPart'], AnimationPlayed: ['track'],
  StateEnabledChanged: ['state', 'isEnabled'],
  Touched: ['hit'], TouchEnded: ['hit'], MouseClick: ['player'], MouseHoverEnter: ['player'], MouseHoverLeave: ['player'],
  RightMouseClick: ['player'], Triggered: ['player'], TriggerEnded: ['player'], PromptTriggered: ['prompt', 'player'],
  PromptButtonHoldBegan: ['prompt', 'player'], PromptButtonHoldEnded: ['prompt', 'player'], PromptShown: ['prompt', 'inputType'],
  PromptHidden: ['prompt'],
  InputBegan: ['input', 'gameProcessed'], InputEnded: ['input', 'gameProcessed'], InputChanged: ['input', 'gameProcessed'],
  TouchTap: ['touchPositions', 'gameProcessed'], TouchTapInWorld: ['position', 'gameProcessed'], TouchStarted: ['touch', 'gameProcessed'],
  TouchMoved: ['touch', 'gameProcessed'], LastInputTypeChanged: ['inputType'], KeyDown: ['key'], KeyUp: ['key'],
  Heartbeat: ['dt'], RenderStepped: ['dt'], Stepped: ['elapsed', 'dt'], PreSimulation: ['dt'], PostSimulation: ['dt'], PreRender: ['dt'],
  PreAnimation: ['dt'],
  MouseButton1Down: ['x', 'y'], MouseButton1Up: ['x', 'y'], MouseButton2Down: ['x', 'y'], MouseButton2Up: ['x', 'y'],
  Activated: ['input', 'clickCount'], MouseEnter: ['x', 'y'], MouseLeave: ['x', 'y'], MouseMoved: ['x', 'y'],
  MouseWheelForward: ['x', 'y'], MouseWheelBackward: ['x', 'y'], FocusLost: ['enterPressed', 'input'],
  ChildAdded: ['child'], ChildRemoved: ['child'], DescendantAdded: ['descendant'], DescendantRemoving: ['descendant'],
  AncestryChanged: ['child', 'parent'], Changed: ['newValue'], AttributeChanged: ['attributeName'], ItemChanged: ['item', 'property'],
  OnServerEvent: ['player'], OnServerInvoke: ['player'], Completed: ['playbackState'], KeyframeReached: ['keyframeName'],
  TeleportInitFailed: ['player', 'teleportResult', 'errorMessage', 'placeId', 'teleportOptions'],
  PromptGamePassPurchaseFinished: ['player', 'gamePassId', 'wasPurchased'], PromptPurchaseFinished: ['player', 'assetId', 'wasPurchased'],
  PromptProductPurchaseFinished: ['userId', 'productId', 'wasPurchased'], ProcessReceipt: ['receiptInfo'],
  MessageOut: ['message', 'messageType'], ErrorMessageChanged: ['errorMessage'], Error: ['message', 'stackTrace', 'sourceScript'],
  MessageReceived: ['message'], OnIncomingMessage: ['message'], OnMessage: ['message'], SendingMessage: ['message'],
  Equipped: ['mouse'], LocalToolEquipped: ['tool'], ChildVoted: ['child'], PlayerEmoted: ['player', 'emote'],
};

// Names for what a method returns.
const METHODS = {
  GetChildren: 'children', GetDescendants: 'descendants', GetPlayers: 'players', GetPlayerFromCharacter: 'player',
  GetPlayerByUserId: 'player', GetMouse: 'mouse', Clone: 'clone', GetAttributes: 'attributes', GetTags: 'tags', GetPivot: 'pivot',
  GetBoundingBox: ['boxCFrame', 'boxSize'], GetExtentsSize: 'extents', GetPrimaryPartCFrame: 'primaryCFrame', GetModelCFrame: 'modelCFrame',
  ToObjectSpace: 'relativeCFrame', ToWorldSpace: 'worldCFrame', PointToObjectSpace: 'localPosition', PointToWorldSpace: 'worldPosition',
  VectorToWorldSpace: 'worldDirection', VectorToObjectSpace: 'localDirection', Dot: 'dot', Cross: 'cross',
  ToEulerAnglesXYZ: ['rx', 'ry', 'rz'], ToEulerAnglesYXZ: ['rx', 'ry', 'rz'], ToOrientation: ['rx', 'ry', 'rz'], components: ['x', 'y', 'z'],
  GetComponents: ['x', 'y', 'z'], WorldToViewportPoint: ['screenPosition', 'onScreen'], WorldToScreenPoint: ['screenPosition', 'onScreen'],
  ViewportPointToRay: 'ray', ScreenPointToRay: 'ray', GetMouseLocation: 'mouseLocation', GetFocusedTextBox: 'focusedTextBox',
  Raycast: 'raycastResult', FindPartOnRay: ['hit', 'hitPosition', 'hitNormal'], FindPartOnRayWithIgnoreList: ['hit', 'hitPosition', 'hitNormal'],
  FindPartOnRayWithWhitelist: ['hit', 'hitPosition', 'hitNormal'], GetPartsInPart: 'parts', GetPartBoundsInBox: 'parts',
  GetPartBoundsInRadius: 'parts', GetTouchingParts: 'touchingParts', FindPartsInRegion3: 'parts', LoadAnimation: 'track',
  GetPlayingAnimationTracks: 'tracks', GetState: 'state', GetAccessories: 'accessories', GetAppliedDescription: 'description',
  GetHumanoidDescriptionFromUserId: 'description', JSONDecode: 'data', JSONEncode: 'json', GenerateGUID: 'guid', UrlEncode: 'encodedText',
  HttpGet: 'response', HttpGetAsync: 'response', HttpPost: 'response', HttpPostAsync: 'response', PostAsync: 'response',
  RequestAsync: 'response', GetAsync: 'data', UpdateAsync: 'newData', GetSortedAsync: 'pages', GetCurrentPage: 'page',
  GetProductInfo: 'productInfo', UserOwnsGamePassAsync: 'ownsGamePass', PlayerOwnsAsset: 'ownsAsset', GetRankInGroup: 'rank',
  GetRoleInGroup: 'role', IsInGroup: 'isInGroup', IsFriendsWith: 'isFriend', GetUserThumbnailAsync: ['thumbnail', 'isReady'],
  GetNameFromUserIdAsync: 'username', GetUserIdFromNameAsync: 'userId', GetFriendsAsync: 'friendPages', GetGroupsAsync: 'groups',
  Create: 'tween', GetTextSize: 'textSize', GetTextBoundsAsync: 'textBounds', GetServerTimeNow: 'serverTime', GetClientId: 'clientId',
  NextInteger: 'randomNumber', NextNumber: 'randomNumber', CreatePath: 'path', FindPathAsync: 'path', GetWaypoints: 'waypoints',
  GetNetworkOwner: 'networkOwner', GetMass: 'mass', GetFullName: 'fullName', GetDebugId: 'debugId', ToHex: 'hex',
  ToHSV: ['hue', 'saturation', 'brightness'], GetRealPhysicsFPS: 'fps', GetLogHistory: 'logs', GetEnumItems: 'enumItems', GetTeams: 'teams',
  GetGuiInset: 'inset', GetPing: 'ping', GetNetworkPing: 'ping', GetStats: 'stats', GetTotalMemoryUsageMb: 'memoryUsage',
  FindFirstChildOfClass: '$1', FindFirstChildWhichIsA: '$1', FindFirstAncestorOfClass: '$1', FindFirstAncestorWhichIsA: '$1',
  FindFirstAncestor: '$1', FindFirstChild: '$1', WaitForChild: '$1', GetService: '$1', FindService: '$1', GetAttribute: '$1',
  IsDescendantOf: 'isDescendant', IsAncestorOf: 'isAncestor', IsLoaded: 'isLoaded', IsStudio: 'isStudio', IsServer: 'isServer',
  IsClient: 'isClient', IsKeyDown: 'isKeyDown', IsMouseButtonPressed: 'isPressed', HasTag: 'hasTag', HasAppearanceLoaded: 'hasLoaded',
  DistanceFromCharacter: 'distance', Lerp: '', Wait: '', Get: '', Fire: '', Inverse: 'inverse', GetRegionInfoAsync: 'regionInfo',
  GetLogs: 'logs', GetDevices: 'devices', GetNavigationGamepads: 'gamepads', GetConnectedGamepads: 'gamepads', GetLastInputType: 'inputType',
  GetAnimationTracks: 'tracks', GetMarkerReachedSignal: 'markerSignal', GetTeleportSetting: '$1', GetLocalPlayerTeleportData: 'teleportData',
  GetJoinData: 'joinData', SubscribeAsync: 'subscription', GetMemoryStoreQueue: 'queue', GetSortedMap: 'sortedMap', ReadVoxels: ['materials', 'occupancies'],
};

// Names for what methods get.
const METHOD_ARGS = {
  FindFirstChild: ['childName'], WaitForChild: ['childName', 'timeout'], FindFirstChildOfClass: ['className'],
  FindFirstChildWhichIsA: ['className'], FindFirstAncestor: ['ancestorName'], FindFirstAncestorOfClass: ['className'],
  FindFirstAncestorWhichIsA: ['className'], IsA: ['className'], GetAttribute: ['attributeName'], SetAttribute: ['attributeName', 'attributeValue'],
  GetAttributeChangedSignal: ['attributeName'], GetService: ['serviceName'], Kick: ['reason'], LoadAnimation: ['animation'],
  MoveTo: ['destination'], TakeDamage: ['damage'], ChangeState: ['state'], SetStateEnabled: ['state', 'isEnabled'], GetStateEnabled: ['state'],
  EquipTool: ['tool'], PivotTo: ['targetCFrame'], SetPrimaryPartCFrame: ['targetCFrame'], JSONEncode: ['data'], JSONDecode: ['json'],
  HttpGet: ['url'], HttpGetAsync: ['url'], HttpPost: ['url', 'body'], PostAsync: ['url', 'body', 'contentType'], RequestAsync: ['request'],
  GetAsync: ['key'], SetAsync: ['key', 'value'], UpdateAsync: ['key', 'transform'], IncrementAsync: ['key', 'delta'], RemoveAsync: ['key'],
  Teleport: ['placeId', 'player'], TeleportToPlaceInstance: ['placeId', 'jobId', 'player'], TeleportAsync: ['placeId', 'players', 'options'],
  Connect: ['callback'], Once: ['callback'], ConnectParallel: ['callback'], AdjustSpeed: ['speed'], AdjustWeight: ['weight'],
  Raycast: ['origin', 'direction', 'raycastParams'], GetPlayerFromCharacter: ['character'], GetPlayerByUserId: ['userId'],
  IsDescendantOf: ['ancestor'], IsAncestorOf: ['descendant'], SetCore: ['coreName', 'coreValue'], SetCoreGuiEnabled: ['guiType', 'isEnabled'],
  GetTagged: ['tag'], GetInstanceAddedSignal: ['tag'], GetPropertyChangedSignal: ['propertyName'], GetProductInfo: ['assetId'],
  UserOwnsGamePassAsync: ['userId', 'gamePassId'], PromptGamePassPurchase: ['player', 'gamePassId'],
  PromptProductPurchase: ['player', 'productId'], WorldToViewportPoint: ['worldPosition'], WorldToScreenPoint: ['worldPosition'],
  ViewportPointToRay: ['x', 'y'], ScreenPointToRay: ['x', 'y'], NextInteger: ['minimum', 'maximum'], NextNumber: ['minimum', 'maximum'],
  PointToObjectSpace: ['worldPosition'], PointToWorldSpace: ['localPosition'], ToObjectSpace: ['worldCFrame'], Lerp: ['goal', 'alpha'],
  AddItem: ['item', 'lifetime'], SendKeyEvent: ['isPressed', 'keyCode'], SendMouseButtonEvent: ['x', 'y', 'button', 'isDown'],
  ComputeAsync: ['startPosition', 'goalPosition'], SetNetworkOwner: ['player'], FireClient: ['player'], InvokeClient: ['player'],
  ApplyImpulse: ['impulse'], GetRankInGroup: ['groupId'], IsInGroup: ['groupId'], IsKeyDown: ['keyCode'], GetDataStore: ['storeName'],
  IsMouseButtonPressed: ['button'], SetTeleportSetting: ['settingName', 'settingValue'], GetNameFromUserIdAsync: ['userId'],
  GetUserIdFromNameAsync: ['username'], FireServer: [], InvokeServer: [], Notify: ['title', 'message', 'duration'], GetPartBoundsInRadius: ['center', 'radius'],
  GetPartBoundsInBox: ['boxCFrame', 'boxSize'], Chat: ['part', 'message'], SetTopbarTransparency: ['transparency'], Emit: ['particleCount'],
  BindToRenderStep: ['bindingName', 'priority', 'callback'], UnbindFromRenderStep: ['bindingName'], BindToClose: ['callback'],
  BindAction: ['actionName', 'callback'], UnbindAction: ['actionName'], SetMinutesAfterMidnight: ['minutes'], CreateTool: [],
};

// Parameters of functions passed to methods (first function argument), and of callbacks assigned to properties.
const CALLBACK_ARGS = {
  UpdateAsync: ['oldData'], BindToRenderStep: ['dt'], BindAction: ['actionName', 'inputState', 'input'], OnServerInvoke: ['player'],
  ProcessReceipt: ['receiptInfo'], OnIncomingMessage: ['message'], OnClientInvoke: [], OnInvoke: [],
};

// Properties and methods that give away what an object is: member -> [name, weight].
const OWNERS = {
  player: { Character: 3, UserId: 3, DisplayName: 2, Backpack: 2, PlayerGui: 3, CharacterAdded: 3, CharacterRemoving: 3, leaderstats: 3,
    AccountAge: 3, TeamColor: 2, Team: 2, ':Kick': 3, ':GetMouse': 3, ':LoadCharacter': 3, ':DistanceFromCharacter': 3, ':GetRankInGroup': 3,
    ':IsInGroup': 3, Chatted: 3, PlayerScripts: 3, Idled: 3, RespawnLocation: 3, ':GetNetworkPing': 3 },
  character: { HumanoidRootPart: 3, Humanoid: 3, Head: 2, UpperTorso: 3, LowerTorso: 3, Torso: 3, PrimaryPart: 1, 'child:HumanoidRootPart': 4,
    'child:Humanoid': 4, 'child:Head': 3, 'class:Humanoid': 4, 'child:Torso': 3, 'child:UpperTorso': 3, ':EquipTool': 0, Animate: 3 },
  humanoid: { Health: 2, MaxHealth: 3, WalkSpeed: 4, JumpPower: 4, JumpHeight: 3, UseJumpPower: 4, PlatformStand: 3, MoveDirection: 3,
    HipHeight: 3, ':TakeDamage': 4, ':ChangeState': 4, ':EquipTool': 4, ':UnequipTools': 4, ':GetState': 2, ':SetStateEnabled': 4, SeatPart: 3,
    Sit: 3, AutoRotate: 3, Died: 3, HealthChanged: 3, FloorMaterial: 3, RigType: 3, ':MoveTo': 1, Jump: 3, StateChanged: 3,
    ':GetPlayingAnimationTracks': 2, RootPart: 3, BreakJointsOnDeath: 4, NameDisplayDistance: 3 },
  part: { Anchored: 2, CanCollide: 3, CanTouch: 3, CanQuery: 3, Transparency: 1, AssemblyLinearVelocity: 3, AssemblyAngularVelocity: 3,
    Velocity: 2, Material: 2, BrickColor: 2, ':ApplyImpulse': 3, ':GetMass': 2, Orientation: 1, Touched: 2, Massless: 3, CFrame: 1, Size: 1,
    ':SetNetworkOwner': 3, CustomPhysicalProperties: 3, ':GetTouchingParts': 3, LocalTransparencyModifier: 3, CastShadow: 2, RotVelocity: 3 },
  model: { PrimaryPart: 2, ':SetPrimaryPartCFrame': 3, ':PivotTo': 2, ':GetPivot': 2, ':GetBoundingBox': 3, ':GetExtentsSize': 3, ':MoveTo': 1 },
  input: { UserInputType: 4, KeyCode: 4, UserInputState: 4 },
  remote: { ':FireServer': 5, ':InvokeServer': 5, OnClientEvent: 5, ':FireClient': 5, ':FireAllClients': 5, OnServerEvent: 5, OnServerInvoke: 5 },
  connection: { ':Disconnect': 5, Connected: 3 },
  signal: { ':Connect': 4, ':Once': 4 },
  color: { ':ToHSV': 5, ':ToHex': 5 },
  tween: { PlaybackState: 4, Completed: 2 },
  track: { ':AdjustSpeed': 5, ':AdjustWeight': 5, TimePosition: 3, IsPlaying: 2, KeyframeReached: 4, Looped: 1 },
  sound: { SoundId: 5, PlaybackSpeed: 4, Volume: 2, TimeLength: 3 },
  tool: { ToolTip: 5, Handle: 2, ':Activate': 3, ':Deactivate': 3, Equipped: 3, Unequipped: 3, RequiresHandle: 4, CanBeDropped: 4, 'child:Handle': 3 },
  prompt: { HoldDuration: 5, ActionText: 5, MaxActivationDistance: 4, ':InputHoldBegin': 5, ':InputHoldEnd': 5, ObjectText: 3,
    RequiresLineOfSight: 4, KeyboardKeyCode: 5 },
  camera: { CameraType: 5, CameraSubject: 5, ViewportSize: 4, FieldOfView: 4, ':WorldToViewportPoint': 5, ':WorldToScreenPoint': 5 },
  mouse: { Hit: 3, Button1Down: 4, Button1Up: 4, UnitRay: 4, KeyDown: 3, TargetFilter: 5 },
  label: { TextColor3: 2, Text: 1, TextSize: 2, TextTransparency: 2, TextStrokeTransparency: 3, TextXAlignment: 2, RichText: 2, TextScaled: 2,
    FontFace: 2 },
  button: { MouseButton1Click: 5, MouseButton1Down: 4, MouseButton1Up: 4, AutoButtonColor: 5, MouseButton2Click: 5 },
  textBox: { FocusLost: 5, PlaceholderText: 5, ClearTextOnFocus: 5, ':CaptureFocus': 5, ':ReleaseFocus': 5 },
  image: { ImageColor3: 4, ImageTransparency: 4, ScaleType: 3, ImageRectOffset: 4 },
  frame: { AbsoluteSize: 1, AbsolutePosition: 1, BackgroundColor3: 1, BackgroundTransparency: 1, ClipsDescendants: 2, ':TweenSize': 2,
    ':TweenPosition': 2, LayoutOrder: 1 },
  scrollingFrame: { CanvasSize: 5, CanvasPosition: 5, ScrollBarThickness: 5, AutomaticCanvasSize: 5, AbsoluteCanvasSize: 5 },
  billboard: { AlwaysOnTop: 3, StudsOffset: 5, StudsOffsetWorldSpace: 5 },
  highlight: { FillColor: 5, OutlineColor: 5, FillTransparency: 5, OutlineTransparency: 5, DepthMode: 4 },
  raycastResult: { Normal: 2, Instance: 1 },
  response: { StatusCode: 5, StatusMessage: 4, Body: 3 },
  cframe: { LookVector: 4, RightVector: 4, UpVector: 4, ':ToObjectSpace': 4, ':Inverse': 4, ':PointToObjectSpace': 4, ':ToOrientation': 4,
    ':ToEulerAnglesXYZ': 4, ':PointToWorldSpace': 4, Rotation: 1 },
  vector3: { Magnitude: 2, Unit: 3, ':Dot': 3, ':Cross': 3 },
  raycastParams: { FilterDescendantsInstances: 5, FilterType: 5, IgnoreWater: 4 },
  humanoidDescription: { HatAccessory: 4, ShirtTemplate: 3 },
  waypoint: { Action: 1 },
  emitter: { ':Emit': 4, LightEmission: 3 },
  weld: { Part0: 3, Part1: 3, C0: 3, C1: 3 },
  thread: {}, animation: { AnimationId: 5 }, animator: {}, decal: { Texture: 2 }, mesh: { MeshId: 4, TextureID: 4, TextureId: 3 },
  seat: { Occupant: 4, ThrottleFloat: 4, SteerFloat: 4, Throttle: 3, Steer: 3 },
};
delete OWNERS.thread; delete OWNERS.animator; delete OWNERS.waypoint;
const MEMBERS = {}; // member -> [[owner, weight], ...]
for (const owner of Object.keys(OWNERS)) for (const m of Object.keys(OWNERS[owner])) (MEMBERS[m] = MEMBERS[m] || []).push([owner, OWNERS[owner][m]]);

// Local names for new instances; the noun is also the suffix when the instance gets a Name or Text: Name = "Main" -> mainFrame.
const CLASSES = {
  TextButton: 'button', TextLabel: 'label', TextBox: 'textBox', ImageLabel: 'image', ImageButton: 'imageButton', Frame: 'frame',
  ScrollingFrame: 'scrollingFrame', ScreenGui: 'screenGui', BillboardGui: 'billboard', SurfaceGui: 'surfaceGui', UICorner: 'corner',
  UIStroke: 'stroke', UIListLayout: 'listLayout', UIGridLayout: 'gridLayout', UIPadding: 'padding', UIGradient: 'gradient',
  UIAspectRatioConstraint: 'aspectRatio', UISizeConstraint: 'sizeConstraint', UITextSizeConstraint: 'textSizeConstraint',
  UIPageLayout: 'pageLayout', UITableLayout: 'tableLayout', UIScale: 'uiScale', CanvasGroup: 'canvasGroup', ViewportFrame: 'viewport',
  Part: 'part', MeshPart: 'meshPart', WedgePart: 'wedge', Model: 'model', Folder: 'folder', Sound: 'sound', Highlight: 'highlight', Weld: 'weld',
  WeldConstraint: 'weld', Motor6D: 'motor', Animation: 'animation', Attachment: 'attachment', ParticleEmitter: 'emitter', Beam: 'beam',
  Trail: 'trail', RemoteEvent: 'remoteEvent', RemoteFunction: 'remoteFunction', BindableEvent: 'bindable', BindableFunction: 'bindableFunction',
  BodyVelocity: 'bodyVelocity', BodyGyro: 'bodyGyro', BodyPosition: 'bodyPosition', LinearVelocity: 'linearVelocity',
  AlignPosition: 'alignPosition', AlignOrientation: 'alignOrientation', IntValue: 'intValue', StringValue: 'stringValue', BoolValue: 'boolValue',
  NumberValue: 'numberValue', ObjectValue: 'objectValue', Tool: 'tool', Humanoid: 'humanoid', Decal: 'decal', PointLight: 'light',
  SpotLight: 'light', SurfaceLight: 'light', ClickDetector: 'clickDetector', ProximityPrompt: 'prompt', BlurEffect: 'blur',
  ColorCorrectionEffect: 'colorCorrection', BloomEffect: 'bloom', Explosion: 'explosion', ForceField: 'forceField', BoxHandleAdornment: 'adornment',
  SelectionBox: 'selectionBox', Configuration: 'configuration', Seat: 'seat', VirtualInputManager: 'virtualInputManager',
};
// Instances that only decorate their parent are best named after it: mainFrameCorner.
const DECORATIONS = new Set(['UICorner', 'UIStroke', 'UIListLayout', 'UIGridLayout', 'UIPadding', 'UIGradient', 'UIAspectRatioConstraint',
  'UISizeConstraint', 'UITextSizeConstraint', 'UIPageLayout', 'UIScale', 'UITableLayout']);

// Constructors and library functions: names for the result and for the arguments.
const RESULTS = {
  'Vector3.new': 'vector3', 'Vector2.new': 'vector2', 'CFrame.new': 'cframe', 'CFrame.lookAt': 'cframe', 'CFrame.Angles': 'rotation',
  'CFrame.fromEulerAnglesXYZ': 'rotation', 'CFrame.fromOrientation': 'rotation', 'Color3.new': 'color', 'Color3.fromRGB': 'color',
  'Color3.fromHSV': 'color', 'Color3.fromHex': 'color', 'BrickColor.new': 'brickColor', 'BrickColor.random': 'brickColor',
  'UDim2.new': 'udim2', 'UDim2.fromScale': 'udim2', 'UDim2.fromOffset': 'udim2', 'UDim.new': 'udim', 'TweenInfo.new': 'tweenInfo',
  'NumberRange.new': 'numberRange', 'NumberSequence.new': 'numberSequence', 'ColorSequence.new': 'colorSequence', 'Ray.new': 'ray',
  'Region3.new': 'region', 'Rect.new': 'rect', 'Random.new': 'rng', 'RaycastParams.new': 'raycastParams', 'OverlapParams.new': 'overlapParams',
  'DateTime.now': 'now', 'Font.new': 'font', 'Font.fromEnum': 'font', 'Font.fromId': 'font', 'PhysicalProperties.new': 'physicalProperties',
  'task.spawn': 'thread', 'task.defer': 'thread', 'task.delay': 'thread', 'task.wait': 'elapsed', wait: 'elapsed', tick: 'now', time: 'now',
  'os.clock': 'now', elapsedTime: 'now', 'workspace.GetServerTimeNow': 'serverTime', UserSettings: 'userSettings', settings: 'renderSettings',
  'vector.create': 'vector3',
  // executor functions
  getgenv: 'genv', getrenv: 'renv', getsenv: 'scriptEnv', gethui: 'hiddenGui', getgc: 'gcObjects', getreg: 'registry',
  getconnections: 'connections', getupvalues: 'upvalues', getupvalue: 'upvalue', 'debug.getupvalues': 'upvalues', 'debug.getupvalue': 'upvalue',
  getconstants: 'constants', 'debug.getconstants': 'constants', getprotos: 'protos', getnilinstances: 'nilInstances', getinstances: 'instances',
  getloadedmodules: 'loadedModules', getrunningscripts: 'runningScripts', getrawmetatable: 'metatable', identifyexecutor: ['executorName', 'executorVersion'],
  getexecutorname: 'executorName', getnameexecutor: 'executorName', getnamecallmethod: 'method', checkcaller: 'isOwnCall', isfile: 'fileExists',
  isfolder: 'folderExists', readfile: 'contents', listfiles: 'files', getcustomasset: 'assetId', getsynasset: 'assetId', gethwid: 'hwid',
  request: 'response', http_request: 'response', 'http.request': 'response', 'syn.request': 'response', 'fluxus.request': 'response',
  getclipboard: 'clipboard', getcallingscript: 'callingScript', getscripthash: 'scriptHash', decompile: 'decompiled', getidentity: 'identity',
  getthreadidentity: 'identity', gethiddenproperty: 'hiddenValue', getcallbackvalue: 'callback', islclosure: 'isLuaClosure',
  iscclosure: 'isCClosure', isexecutorclosure: 'isExecutorClosure', 'WebSocket.connect': 'socket', getscriptbytecode: 'bytecode',
};

const ARGS = {
  'Vector3.new': ['x', 'y', 'z'], 'Vector2.new': ['x', 'y'], 'UDim2.new': ['xScale', 'xOffset', 'yScale', 'yOffset'], 'UDim.new': ['scale', 'offset'],
  'UDim2.fromOffset': ['xOffset', 'yOffset'], 'UDim2.fromScale': ['xScale', 'yScale'], 'Color3.new': ['r', 'g', 'b'],
  'Color3.fromRGB': ['r', 'g', 'b'], 'Color3.fromHSV': ['hue', 'saturation', 'brightness'], 'Color3.fromHex': ['hex'],
  'CFrame.new': ['position', 'lookAt'], 'CFrame.lookAt': ['position', 'lookAt'], 'CFrame.Angles': ['rx', 'ry', 'rz'],
  'TweenInfo.new': ['duration', 'easingStyle', 'easingDirection', 'repeatCount', 'reverses', 'delayTime'], 'Instance.new': ['className', 'parent'],
  'NumberRange.new': ['minimum', 'maximum'], 'ColorSequenceKeypoint.new': ['keypointTime', 'color'], 'NumberSequenceKeypoint.new': ['keypointTime', 'value'],
  'task.wait': ['duration'], wait: ['duration'], 'task.delay': ['duration', 'callback'], delay: ['duration', 'callback'], 'task.spawn': ['callback'],
  'task.defer': ['callback'], spawn: ['callback'], 'task.cancel': ['thread'], 'Random.new': ['seed'], 'Region3.new': ['minimum', 'maximum'],
  'Ray.new': ['origin', 'direction'], 'BrickColor.new': ['colorName'], require: ['module'], loadstring: ['code'],
  hookfunction: ['target', 'hook'], hookmetamethod: ['object', 'metamethod', 'hook'], getrawmetatable: ['object'], setreadonly: ['object', 'isReadOnly'],
  setclipboard: ['text'], toclipboard: ['text'], writefile: ['path', 'contents'], appendfile: ['path', 'contents'], readfile: ['path'],
  isfile: ['path'], isfolder: ['path'], makefolder: ['path'], delfile: ['path'], delfolder: ['path'], listfiles: ['path'], loadfile: ['path'],
  fireproximityprompt: ['prompt'], fireclickdetector: ['clickDetector'], firetouchinterest: ['part', 'touchPart', 'toggle'],
  request: ['request'], http_request: ['request'], 'syn.request': ['request'], queue_on_teleport: ['code'], queueonteleport: ['code'],
  getconnections: ['signal'], firesignal: ['signal'], setfpscap: ['fps'], sethiddenproperty: ['object', 'propertyName', 'value'],
  gethiddenproperty: ['object', 'propertyName'], setthreadidentity: ['identity'], cloneref: ['object'], newcclosure: ['callback'],
  getcustomasset: ['path'], setsimulationradius: ['radius'], 'Font.new': ['family', 'weight', 'style'], getsenv: ['scriptObject'],
  mousemoverel: ['x', 'y'], mousemoveabs: ['x', 'y'], keypress: ['keyCode'], keyrelease: ['keyCode'],
};

// Methods of the usual UI libraries that make an element: verb + kind. The title is the first string argument or Name / Title / Text of the options.
const UI_ELEMENT = /^(?:Create|Add|Make|New)?(MultiDropdown|Window|Tab|TabSection|Page|Section|LeftGroupbox|RightGroupbox|Groupbox|Toggle|Checkbox|Button|Slider|Dropdown|Input|Textbox|TextBox|Box|Keybind|KeyPicker|Bind|ColorPicker|Colorpicker|Label|Text|Paragraph|Divider|Separator|Folder|Category|Menu)$/;
const UI_NOUN = { MultiDropdown: 'Dropdown', TabSection: 'Section', LeftGroupbox: 'Group', RightGroupbox: 'Group', Groupbox: 'Group', Checkbox: 'Toggle',
  Textbox: 'Input', TextBox: 'Input', Box: 'Input', KeyPicker: 'Keybind', Bind: 'Keybind', Colorpicker: 'ColorPicker' };
// The parameter of an element's callback.
const UI_VALUE = { Toggle: 'enabled', Slider: 'value', Dropdown: 'selected', Input: 'text', Keybind: 'key', ColorPicker: 'color', Button: null };
const UI_TITLE_KEYS = ['Name', 'Title', 'Text', 'name', 'title', 'text', 'Label', 'Flag', 'Header'];
const UI_CALLBACK_KEYS = /^(Callback|callback|OnChanged|onChanged|OnClick|Func|Changed|OnChange|Function)$/;

module.exports = { SIGNALS, METHODS, METHOD_ARGS, CALLBACK_ARGS, OWNERS, MEMBERS, CLASSES, DECORATIONS, RESULTS, ARGS, UI_ELEMENT, UI_NOUN, UI_VALUE,
  UI_TITLE_KEYS, UI_CALLBACK_KEYS };

'use strict';
// Names of the host's own functions and objects. Reading one of them gives the same value at any time, unless the program itself
// assigns the name, so such reads may change places with calls. (`source` of FiveM is not one of them: every event sets it.)

const names = {
  lua: `_G _VERSION assert collectgarbage dofile error getfenv getmetatable ipairs load loadfile loadstring module next pairs pcall print
    rawequal rawget rawlen rawset require select setfenv setmetatable tonumber tostring type unpack xpcall newproxy gcinfo
    coroutine debug io math os package string table bit bit32 utf8 jit ffi buffer vector`,
  roblox: `game workspace script plugin shared task tick time wait spawn delay typeof warn elapsedTime settings UserSettings Enum Instance
    Vector2 Vector2int16 Vector3 Vector3int16 CFrame Color3 BrickColor UDim UDim2 Rect Ray Region3 Region3int16 NumberRange NumberSequence
    NumberSequenceKeypoint ColorSequence ColorSequenceKeypoint TweenInfo PhysicalProperties Random DateTime RaycastParams OverlapParams
    PathWaypoint Axes Faces Font CatalogSearchParams FloatCurveKey RotationCurveKey SharedTable Game Workspace
    getgenv getrenv`,
  fivem: `Citizen CreateThread Wait SetTimeout RegisterNetEvent RegisterServerEvent AddEventHandler TriggerEvent TriggerServerEvent
    TriggerClientEvent RemoveEventHandler exports json msgpack promise PlayerPedId GetPlayerPed GetEntityCoords vector2 vector3 vector4
    quat GetHashKey RegisterCommand GetGameTimer NetworkGetEntity GetCurrentResourceName GetResourceState LoadResourceFile GetConvar`,
};

const HOST = new Set(Object.values(names).join(' ').split(/\s+/));

// Functions that only give a value: they call nothing the program wrote, not even a metamethod, and change nothing it could notice.
const answers = {
  '': 'tick time elapsedTime GetGameTimer vector2 vector3 vector4',
  os: 'clock time',
  math: `abs acos asin atan atan2 ceil clamp cos cosh deg exp floor fmod frexp ldexp lerp log log10 max min modf noise pow rad random round sign
    sin sinh sqrt tan tanh`,
  string: 'byte char len lower rep reverse sub upper',
  Vector2: 'new', Vector3: 'new fromAxis fromNormalId', CFrame: 'new Angles fromEulerAnglesXYZ fromEulerAnglesYXZ fromAxisAngle fromMatrix lookAt',
  Color3: 'new fromRGB fromHSV fromHex', BrickColor: 'new', UDim: 'new', UDim2: 'new fromScale fromOffset', NumberRange: 'new', TweenInfo: 'new',
  Rect: 'new', Ray: 'new',
};
const ANSWERS = new Set(Object.entries(answers).flatMap(([lib, list]) => list.split(/\s+/).map(name => (lib ? `${lib}.${name}` : name))));

/** First name of `bit32.band` or `getfenv()`. */
const rootOf = v => /^[^.()]*/.exec(v)[0];

module.exports = { HOST, ANSWERS, rootOf };

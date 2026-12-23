'use strict';
// What calling a builtin does besides giving a result. Everything that is not listed here may be noticed outside and has to stay.
//   'pure'     nothing
//   'changes'  changes the object in its first argument
//   'calls'    runs the functions among its arguments
//   'advances' changes the state of a generator: nobody misses it in the anti-tamper code, but a script that does it means it
const EFFECT = new Map();
const add = (effect, library, names) => {
  for (const n of names.split(' ')) EFFECT.set(library ? `${library}.${n}` : n, effect);
};

add('pure', '', 'type typeof tostring tonumber select next pairs ipairs rawequal rawlen rawget getmetatable unpack newproxy loadstring '
  + 'getfenv tick time elapsedTime gcinfo');
add('changes', '', 'rawset setmetatable setfenv');
add('calls', '', 'pcall xpcall spawn delay');
add('pure', 'math', 'abs acos asin atan atan2 ceil clamp cos cosh deg exp floor fmod frexp huge ldexp log log10 max min modf noise pow '
  + 'rad round sign sin sinh sqrt tan tanh tointeger type ult');
add('advances', 'math', 'random'); // the next random number is another one
add('pure', 'string', 'byte char find format gmatch len lower match pack packsize rep reverse split sub unpack upper');
add('calls', 'string', 'gsub');
add('pure', 'table', 'concat create find getn maxn pack unpack isfrozen clone');
add('changes', 'table', 'insert remove clear freeze move');
add('calls', 'table', 'sort foreach foreachi');
add('pure', 'bit32', 'arshift band bnot bor btest bxor byteswap countlz countrz extract lrotate lshift replace rrotate rshift');
add('pure', 'bit', 'arshift band bnot bor bswap bxor lshift rol ror rshift tobit tohex');
add('pure', 'utf8', 'char codepoint codes graphemes len nfcnormalize nfdnormalize offset');
add('pure', 'buffer', 'create fromstring len tostring readi8 readu8 readi16 readu16 readi32 readu32 readf32 readf64 readstring readbits');
add('changes', 'buffer', 'copy fill writei8 writeu8 writei16 writeu16 writei32 writeu32 writef32 writef64 writestring writebits');
add('pure', 'coroutine', 'isyieldable running status'); // yield hands values to whoever resumes, and waits
add('calls', 'coroutine', 'create wrap resume close');
add('calls', 'task', 'spawn defer delay cancel');
add('pure', 'debug', 'info traceback getinfo getmemorycategory');
add('pure', 'os', 'clock time date difftime');

// Which arguments a builtin calls.
const RUNS = { xpcall: [0, 1], delay: [1], 'task.delay': [1], 'string.gsub': [2], 'table.sort': [1], 'table.foreach': [1], 'table.foreachi': [1],
  'coroutine.close': [], 'task.cancel': [] };
const runs = name => RUNS[name] || [0];

// Objects of the virtual machine that the evaluator could not get rid of (vm/lift.js names them like this).
const isMachine = name => /^__[a-z]+_\w*\d$/.test(name);

// Libraries of immutable values: every function only makes a new one.
const VALUES = new Set(['Vector2', 'Vector3', 'Vector2int16', 'Vector3int16', 'CFrame', 'Color3', 'UDim', 'UDim2', 'BrickColor', 'NumberRange',
  'NumberSequence', 'NumberSequenceKeypoint', 'ColorSequence', 'ColorSequenceKeypoint', 'TweenInfo', 'Ray', 'Rect', 'Region3', 'PhysicalProperties',
  'Path2DControlPoint', 'Font', 'RaycastParams', 'OverlapParams', 'Faces', 'Axes', 'DateTime', 'Random', 'Enum', 'vector']);

// These results are objects other code can know, too: changing them would be noticed.
const SHARED_RESULT = /^(getmetatable|rawget|next|select|unpack|getfenv|pcall|xpcall|assert|table\.(unpack|remove|clone)|coroutine\.(resume|running|wrap))$/;

// Methods of Roblox instances that only look, and methods of strings.
const LOOKING = new Set(('GetService FindService IsA GetChildren GetDescendants FindFirstChild FindFirstChildOfClass FindFirstChildWhichIsA '
  + 'FindFirstAncestor FindFirstAncestorOfClass FindFirstAncestorWhichIsA FindFirstDescendant WaitForChild GetFullName GetAttribute GetAttributes '
  + 'IsDescendantOf IsAncestorOf GetPropertyChangedSignal GetAttributeChangedSignal GetDebugId GetTags HasTag IsStudio IsClient IsServer '
  + 'IsRunning IsRunMode IsEdit GetPlayers IsLoaded GetEnumItems GetEnums FromName FromValue').split(' '));
const TEXT = new Set('byte char find format gmatch len lower match pack rep reverse split sub unpack upper'.split(' '));

/** Effect of the builtin with this dotted name, null when it is unknown or visible. */
function effectOf(name) {
  const known = EFFECT.get(name);
  if (known) return known;
  if (name === '(value)' || isMachine(name)) return 'pure'; // see Values.callables
  if (name === '(own)') return 'changes';
  return VALUES.has(name.split('.')[0]) && name.includes('.') ? 'pure' : null;
}

module.exports = { effectOf, runs, isMachine, SHARED_RESULT, LOOKING, TEXT, VALUES };

'use strict';
// Turning arbitrary text ("RE/RegisterAttack", "HumanoidRootPart", "Auto Farm [BETA]") into identifiers, and small English helpers.

const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in', 'local', 'nil', 'not',
  'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'continue', 'export', 'defer', 'const']);

// Names a reader (and every syntax highlighter) takes for the builtin, so a local never gets them even when the script does not use them.
const BUILTINS = new Set(['_G', '_ENV', '_VERSION', 'assert', 'error', 'getfenv', 'getmetatable', 'ipairs', 'load', 'loadstring', 'next', 'pairs',
  'pcall', 'print', 'rawequal', 'rawget', 'rawlen', 'rawset', 'require', 'select', 'setfenv', 'setmetatable', 'tonumber', 'tostring', 'type',
  'typeof', 'unpack', 'xpcall', 'string', 'table', 'math', 'os', 'io', 'debug', 'coroutine', 'bit32', 'bit', 'utf8', 'buffer', 'vector', 'task',
  'package', 'jit', 'ffi', 'game', 'workspace', 'script', 'Instance', 'Enum', 'Vector2', 'Vector3', 'CFrame', 'Color3', 'UDim', 'UDim2',
  'BrickColor', 'TweenInfo', 'Ray', 'Rect', 'Region3', 'Random', 'shared', 'plugin', 'tick', 'time', 'wait', 'delay', 'spawn', 'warn',
  'newproxy', 'gcinfo', 'collectgarbage', 'dofile', 'loadfile', 'Citizen', 'exports', 'source', 'arg', 'love', 'ngx', 'redis']);

// Replacements for good names that would hide a builtin or a keyword.
const INSTEAD = {
  type: 'kind', string: 'text', table: 'list', error: 'err', next: 'nextItem', select: 'selected', time: 'timeValue', tick: 'ticks',
  delay: 'delayTime', wait: 'waitTime', spawn: 'spawnPoint', end: 'finish', function: 'callback', repeat: 'repeated', source: 'src',
  math: 'mathLib', vector: 'vec', buffer: 'buf', script: 'scriptObject', game: 'gameObject', workspace: 'world', print: 'printer',
  task: 'taskItem', load: 'loader', local: 'isLocal', not: 'inverted', in: 'input', or: 'alternative', and: 'both', then: 'thenValue',
  else: 'elseValue', until: 'untilTime', arg: 'argument', plugin: 'pluginObject', require: 'requireModule', export: 'exported',
  defer: 'deferred', bit: 'bitLib', goto: 'target', break: 'breakpoint', continue: 'shouldContinue', return: 'returned', if: 'condition',
  for: 'reason', while: 'whileValue', true: 'yes', false: 'no', nil: 'none', do: 'action', warn: 'warning', debug: 'debugMode',
  package: 'packageName', exports: 'exportTable', const: 'constant', unpack: 'unpackValues', shared: 'sharedTable', io: 'ioLib', os: 'osLib',
  love: 'loveLib', assert: 'check', pairs: 'pairList', coroutine: 'thread', redis: 'redisClient',
};

const ACRONYM = /^[A-Z0-9]{2,}$/;

// "RE/EasterServiceRE" -> [RE, Easter, Service, RE]; "UIListLayout" -> [UI, List, Layout]; "petUUIDs" -> [pet, UUIDs]
function words(s) {
  const out = [];
  for (const part of s.replace(/['`]/g, '').replace(/CFrame/g, 'Cframe').split(/[^A-Za-z0-9]+/)) {
    if (!part) continue;
    const m = part.match(/[A-Z]{2,}s(?![a-z])|[A-Z]+(?![a-z])[0-9]*|[A-Z]?[a-z]+[0-9]*|[A-Z][0-9]*|[0-9]+/g);
    if (m) for (const w of m) out.push(w);
  }
  return out;
}
const cap = w => (/^cframe(?![a-z])/.test(w) ? 'CF' + w.slice(2) : w.charAt(0).toUpperCase() + w.slice(1)); // targetCFrame
/** "player" with "other" in front is otherPlayer, "otherPlayer" stays what it is. */
const prefixed = (prefix, name) => (name.startsWith(prefix) && !/^[a-z]/.test(name.slice(prefix.length)) ? name : prefix + cap(name));
const low = w => ACRONYM.test(w) || /^[A-Z]{2,}s$/.test(w) ? w.toLowerCase() : w[0].toLowerCase() + w.slice(1);

// Capitals that stay capitals inside a name; other long runs are ordinary words ("WALKSpeed").
const KNOWN_ACRONYM = /^(?:HTTPS?|JSON|HTML|UUID|GUID|ASCII|UTF8|RGBA?|IPV4|IPV6|HWID|BASE64|SHA256|SHA1|MD5|NUI|ESX|XML|CSV|MOTD)$/;
const FILLER = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'at', 'by', 'with', 'from', 'is', 'are', 'your', 'you',
  'this', 'that', 'it', 'be', 'when', 'if', 'beta', 'new', 'wip', 'op', 'v1']);
const MAX = 34;

// Joins words into an identifier; long sentences are cut at a word boundary. Returns null when nothing usable is left.
function join(ws, pascal) {
  if (ws.length > 3) {
    const short = ws.filter((w, i) => i === 0 || !FILLER.has(w.toLowerCase()));
    ws = (short.length > 1 ? short : ws).slice(0, 5);
  }
  if (ws.length > 1 && /^[0-9]+$/.test(ws[0])) ws = ws.slice(1).concat(ws[0]);
  if (!ws.length || !/^[A-Za-z]/.test(ws[0])) return null;
  let r = '';
  for (const w of ws) {
    const shout = ACRONYM.test(w) && (/[A-Z]$/.test(r) || (w.length > 3 && !KNOWN_ACRONYM.test(w)));
    const x = r ? cap(shout ? w.toLowerCase() : w) : pascal ? cap(w.length > 4 && shout ? w.toLowerCase() : w) : low(w);
    if (r && r.length + x.length > MAX) break;
    r += x;
  }
  return r.replace(/(^C|[a-z0-9]C)frame/g, (m, c) => pascal || m.length > 6 ? c + 'Frame' : m);
}
const safe = n => Object.prototype.hasOwnProperty.call(INSTEAD, n) ? INSTEAD[n] : KEYWORDS.has(n) || BUILTINS.has(n) ? n + 'Value' : n;
const camel = s => { const n = join(words(s), false); return n && safe(n); };
const pascal = s => { const n = join(words(s), true); return n && safe(n); };
const isId = s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !KEYWORDS.has(s);

// ---- English -------------------------------------------------------------------------------------------------------

const IRREGULAR = {
  children: 'child', people: 'person', mice: 'mouse', men: 'man', women: 'woman', feet: 'foot', teeth: 'tooth', indices: 'index',
  vertices: 'vertex', matrices: 'matrix', leaves: 'leaf', knives: 'knife', lives: 'life', wolves: 'wolf', shelves: 'shelf', thieves: 'thief',
  halves: 'half', wives: 'wife', series: 'series', species: 'species', data: 'entry', coords: 'coord', boxes: 'box', axes: 'axis',
  statuses: 'status', bonuses: 'bonus', viruses: 'virus', buses: 'bus', aliases: 'alias', canvases: 'canvas', caches: 'cache',
  heroes: 'hero', potatoes: 'potato', tomatoes: 'tomato', echoes: 'echo', movies: 'movie', cookies: 'cookie', zombies: 'zombie', ties: 'tie',
  dies: 'die', pies: 'pie', shoes: 'shoe', toes: 'toe', slaves: 'slave',
};
const NOT_PLURAL = new Set(['info', 'news', 'gas', 'bus', 'status', 'bonus', 'radius', 'progress', 'process', 'success', 'access', 'address', 'class',
  'canvas', 'alias', 'atlas', 'chassis', 'debris', 'crisis', 'thesis', 'iris', 'christmas', 'xmas', 'focus', 'virus', 'basis', 'axis', 'analysis', 'plus', 'minus', 'pass', 'boss', 'loss', 'cross', 'dress', 'glass',
  'grass', 'mass', 'press', 'stress', 'this', 'is', 'has', 'was', 'does', 'always', 'perhaps', 'lens', 'js', 'css', 'os', 'dps', 'fps', 'gps',
  'https', 'sms', 'pos', 'yes', 'res', 'gps', 'less', 'exists', 'contains', 'equals', 'needs', 'uses', 'abs', 'args', 'bounds', 'params',
  'physics', 'graphics', 'credits', 'statistics']);
const PLURAL = {};
for (const k of Object.keys(IRREGULAR)) if (k !== 'data' && !(IRREGULAR[k] in PLURAL)) PLURAL[IRREGULAR[k]] = k;
const COLLECTION = /^(list|array|table|map|set|pool|queue|stack|registry|collection|group|folder|dictionary|lookup|cache)$/;

// Splits the last word off an identifier: "nearbyPlayers2" -> ["nearby", "Players", "2"]
function tail(name) {
  const m = /^(.*?)([A-Z]{2,}s|[A-Z]?[a-z]+|[A-Z]+|[a-z]+)([0-9]*)$/.exec(name);
  return m ? [m[1], m[2], m[3]] : [name, '', ''];
}
const recase = (w, like) => /^[A-Z]/.test(like) ? cap(w) : w;

// What several of a thing are called that has only a description for a name: many "enabled" are flags.
const MANY = { enabled: 'flags', disabled: 'flags', visible: 'flags', active: 'flags', running: 'flags', done: 'flags', found: 'flags', locked: 'flags', selected: 'selections' };

// "players" -> "player", "enemies" -> "enemy", "playerList" -> "player"; null when the word is not a plural.
function singular(name) {
  if (!name) return null;
  const [head, last, num] = tail(name), w = last.toLowerCase();
  if (!w || NOT_PLURAL.has(w)) return w === 'args' ? head + recase('argument', last) + num : null;
  let r = null;
  if (/^[A-Z]{2,}s$/.test(last)) return head + (head ? last.slice(0, -1) : last.slice(0, -1).toLowerCase()) + num;
  if (Object.prototype.hasOwnProperty.call(IRREGULAR, w)) r = IRREGULAR[w];
  else if (w.length > 4 && w.endsWith('ies')) r = w.slice(0, -3) + 'y';
  else if (/(ss|sh|ch|x|zz)es$/.test(w)) r = w.slice(0, -2);
  else if (w.length > 2 && w.endsWith('s') && !w.endsWith('ss')) r = w.slice(0, -1);
  else if (head && COLLECTION.test(w)) return singular(head) || head;
  return r === null ? null : head + recase(r, last) + num;
}
function plural(name) {
  if (!name || name.length < 2) return null; // no "is" for several "i"
  const [head, last, num] = tail(name), w = last.toLowerCase();
  if (!w) return name + 'List';
  if (num) return name + 'List';
  if (singular(name)) return name;
  if (Object.prototype.hasOwnProperty.call(MANY, w)) return /^(?:is|has|can)?$/.test(head) ? MANY[w] : head + recase(MANY[w], last);
  let r;
  if (/^[A-Z]{2,}$/.test(last)) return name + 's';
  if (Object.prototype.hasOwnProperty.call(PLURAL, w)) r = PLURAL[w];
  else if (/[^aeiou]y$/.test(w)) r = w.slice(0, -1) + 'ies';
  else if (/(s|x|z|ch|sh)$/.test(w)) r = w + 'es';
  else r = w + 's';
  return head + recase(r, last);
}
const isPlural = name => singular(name) !== null;

// Verbs at the start of a function or method name and what is left without them: "GetPlayerBoat" -> [get, PlayerBoat]
const VERBS = new Set(['get', 'fetch', 'find', 'create', 'make', 'build', 'new', 'load', 'read', 'parse', 'calculate', 'calc', 'compute',
  'collect', 'gather', 'generate', 'resolve', 'select', 'pick', 'choose', 'try', 'safe', 'query', 'lookup', 'obtain', 'retrieve', 'request',
  'receive', 'open', 'wait', 'await', 'ensure', 'init', 'initialize', 'setup', 'register', 'add', 'insert', 'clone', 'copy', 'spawn', 'decode',
  'encode', 'convert', 'to', 'from', 'peek', 'scan', 'search', 'locate', 'derive', 'capture', 'extract', 'list', 'draw', 'render']);
function splitVerb(name) {
  const m = /^_*([A-Za-z][a-z]*)_?(?=[A-Z0-9_]|$)/.exec(name);
  if (!m || !VERBS.has(m[1].toLowerCase())) return null;
  return [m[1].toLowerCase(), name.slice(m[0].length)];
}

// Verbs that make the name of a remote, a button or a function of the host a good function name as it stands.
const ACTION = new RegExp('^(?:' + [
  'equip', 'unequip', 'buy', 'sell', 'claim', 'open', 'close', 'hatch', 'use', 'delete', 'upgrade', 'collect', 'purchase', 'select', 'update',
  'spawn', 'unlock', 'place', 'pick', 'plant', 'harvest', 'attack', 'fire', 'shoot', 'reload', 'send', 'request', 'get', 'set', 'toggle', 'start',
  'stop', 'join', 'leave', 'create', 'remove', 'add', 'load', 'save', 'reset', 'teleport', 'tp', 'kick', 'ban', 'respawn', 'revive', 'heal', 'repair',
  'craft', 'enchant', 'fuse', 'merge', 'trade', 'accept', 'decline', 'deposit', 'withdraw', 'drop', 'grab', 'throw', 'activate', 'deactivate', 'enable',
  'disable', 'show', 'hide', 'play', 'pause', 'register', 'redeem', 'submit', 'vote', 'mark', 'refresh', 'sync', 'check', 'notify', 'copy', 'rejoin',
  'store', 'hit', 'damage', 'kill', 'interact', 'feed', 'water', 'steal', 'break', 'mine', 'dig', 'fish', 'cast', 'reel', 'summon', 'roll', 'spin',
  'rebirth', 'prestige', 'evolve', 'train', 'complete', 'finish', 'skip', 'execute', 'run', 'do', 'apply', 'clear', 'change', 'switch', 'server',
].map(verb => `[${verb[0]}${verb[0].toUpperCase()}]${verb.slice(1)}`).join('|') + ')(?![a-z])');

// Joins two name parts, dropping words both share: ("mainFrame", "FrameLabel") -> "mainFrameLabel".
// A part may be missing: camel() finds no name in a text like "0" or "$5".
function glue(a, b) {
  const x = words(a || ''), y = words(b || '');
  let k = Math.min(x.length, y.length);
  for (; k > 0; k--) if (y.slice(0, k).every((w, i) => w.toLowerCase() === x[x.length - k + i].toLowerCase())) break;
  return join(x.concat(y.slice(k)), /^[A-Z]/.test(a || ''));
}

module.exports = { KEYWORDS, BUILTINS, ACTION, words, camel, pascal, join, safe, isId, cap, prefixed, low, singular, plural, isPlural, splitVerb, glue };

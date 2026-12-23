'use strict';
// "What would a person call the value of this expression?" - describe(e) returns {n: name or null, s: confidence 0..100, k: kind of value, alt: other names}.
const { globalPath } = require('./collect');
const W = require('./words'); const { words, camel, pascal, singular, plural, isPlural, splitVerb, glue, cap } = W;
const { eachSub } = require('../scope');
const { unparen, fieldOf } = require('./nodes');
const RBX = require('./roblox'), FX = require('./fivem'), STD = require('./stdlib'), CS = require('./csgo'), BOT = require('./bot');

const D = (n, s, k, alt) => n ? { n, s, k: k || 'any', alt: alt || null } : { n: null, s: 0, k: k || 'any', alt: null };
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const str = e => e && e.t === 'str' ? e.v : null;
const HOSTS = [CS, BOT, FX]; // each may know more about a call than its tables say
const TABLES = { roblox: [RBX.RESULTS, STD.RESULTS], other: [CS.RESULTS, BOT.RESULTS, FX.FRAMEWORK, FX.RESULTS, STD.RESULTS, RBX.RESULTS] };
const CLOCKS = /^(tick|time|os\.clock|os\.time|GetGameTimer|love\.timer\.getTime|elapsedTime|socket\.gettime|ngx\.now|globals\.(?:realtime|curtime|tickcount))$/;
const uncap = w => w[0].toLowerCase() + w.slice(1);
// HTTP requests of the executors
const REQUEST = /^(?:request|http_request|(?:syn|http|fluxus|krnl)\.request)$/;
const COMPARE = new Set(['==', '~=', '<', '>', '<=', '>=']), ARITH = new Set(['+', '-', '*', '/', '%', '^', '//']);

// Field names that say little without their owner: item.Name -> itemName is the fallback when "name" is taken.
const GENERIC = new Set(['name', 'position', 'size', 'parent', 'text', 'kind', 'id', 'data', 'color', 'enabled', 'index', 'key', 'title', 'count', 'amount',
  'state', 'status', 'value', 'cframe', 'info', 'config', 'level', 'price', 'x', 'y', 'z', 'options', 'result', 'items', 'list', 'image', 'model', 'label',
  'offset', 'scale', 'width', 'height', 'coords', 'health', 'distance', 'frame', 'button', 'object', 'target', 'visible', 'magnitude', 'timeValue', 'callback']);

// Fields that hold "all of them": Eggs.List are eggs.
const WHOLE_FIELD = /^(?:List|Items?|Table|All|Entries|Registry|Array|Contents|Data)$/i;
// Tables whose entries are all the same sort of thing, whatever the entry is called.
const ONE_SORT = /^(?:messages|labels|texts|urls|webhooks|colors|sounds|images|icons|titles|phrases)$/;
// Names that say only which class of GUI object something is.
const WIDGET = /^(?:text|label|textLabel|box|textBox|button|textButton|input|child|object|frame|item|element|value|descendant|parent|gui)$/;
// What a function calls its result when it has nothing to say about it; the name of the function is worth more.
const DULL_RESULT = new Set(['result', 'results', 'data', 'value', 'response', 'object', 'instance', 'item', 'list', 'text', 'entry', 'success', 'found',
  'child', 'number', 'count', 'total', 'index', 'returned', 'output', 'args', 'self', 'module', 'chunk']);
// Nouns of functions that load one of many things: loadModule("Mutations") are the mutations.
const ONE_OF_MANY = /^(?:module|data|service|remote|event|child|item|asset|library|file|config|object|instance|folder|value|table|info|part|element)$/i;

const UI_LIBS = [[/rayfield/i, 'Rayfield'], [/fluent/i, 'Fluent'], [/orion/i, 'OrionLib'], [/wind-?ui/i, 'WindUI'], [/savemanager/i, 'SaveManager'],
  [/thememanager/i, 'ThemeManager'], [/interfacemanager/i, 'InterfaceManager'], [/linoria|obsidian|kavo|uilib|uilibrary|ui-lib|wally/i, 'Library'], [/venyx/i, 'Venyx'],
  [/mercury/i, 'Mercury'], [/\besp\b|\/esp/i, 'ESP']];
const DULL_FILES = /^(main|init|source|script|raw|latest|loader|index|lib|library|module|src|new|test|code|download|refs|heads|master|dist|release|releases)$/i;

const EXECUTOR_ALIAS = { isfile: 'isFile', isfolder: 'isFolder', makefolder: 'makeFolder', writefile: 'writeFile', readfile: 'readFile', listfiles: 'listFiles',
  delfile: 'deleteFile', delfolder: 'deleteFolder', appendfile: 'appendFile', loadfile: 'loadFile', request: 'httpRequest', http_request: 'httpRequest',
  queue_on_teleport: 'queueOnTeleport', queueonteleport: 'queueOnTeleport', setclipboard: 'setClipboard', toclipboard: 'setClipboard', getclipboard: 'getClipboard',
  fireproximityprompt: 'firePrompt', fireclickdetector: 'fireClickDetector', firetouchinterest: 'fireTouch', hookfunction: 'hookFunction', cloneref: 'cloneRef',
  getgenv: 'getGenv', getrenv: 'getRenv', gethui: 'getHiddenGui', getconnections: 'getConnections', firesignal: 'fireSignal', newcclosure: 'wrapClosure',
  identifyexecutor: 'identifyExecutor', getnamecallmethod: 'getNamecallMethod', setfpscap: 'setFpsCap', getrawmetatable: 'getRawMetatable', setreadonly: 'setReadonly',
  sethiddenproperty: 'setHiddenProperty', gethiddenproperty: 'getHiddenProperty', getcustomasset: 'getCustomAsset', getgc: 'getGc', getupvalues: 'getUpvalues' };

// isValidPosition(p), isAlive(player): the function has the full name already, its result is isValid, alive
const CONDITION = /^(?:alive|visible|ready|valid|open|equipped|enabled|active|locked|owned|empty|full|dead|near|close|loaded|running|done|busy)$/;
function shorter(name) {
  const parts = words(name);
  if (parts.length > 2) return [camel(parts.slice(0, 2).join(' '))];
  return parts.length === 2 && CONDITION.test(parts[1].toLowerCase()) ? [parts[1].toLowerCase()] : null;
}

// local currentMode = mode: the value of a variable that changes, as it is now
function copies(v) {
  if (!v.writes || v.fn || !/^[a-z]/.test(v.name) || v.kind === 'function' || /^(?:current|last|next|previous|old|new|first|start|initial|min|max|total|is|has|can|best|closest)(?![a-z])/.test(v.name)) return v.alts;
  return [...(v.alts || []), 'current' + cap(v.name)];
}

// CFrame.new(-7674, 5626, -1142) is somewhere in the world, CFrame.new(0, 3, 0) a step
function isPlace(args) {
  const numbers = args.slice(0, 3).map(x => { const y = unparen(x), z = y.t === 'un' && y.op === '-' ? unparen(y.e) : y; return z.t === 'num' ? Math.abs(z.v) : NaN; });
  return numbers.length === 3 && numbers.every(x => !Number.isNaN(x)) && numbers.some(x => x > 60);
}

class Describer {
  constructor(collector, profile) { this.c = collector; this.vars = collector.vars; this.roblox = !profile || profile === 'roblox'; }

  // Dotted name of a callee, seen through constant aliases ("local fmt = string.format"). An argument may be asked for that a call does not have.
  global(e) { const p = e && this.c.path(e); return p && p[0] === 'G' ? p.slice(1) : ''; }

  /** The same for a called function, which may be one of several: local send = syn and syn.request or http_request or request */
  called(f) {
    const path = this.global(f), v = !path && f.t === 'local_' && this.vars.get(f.b);
    if (!v || v.defs.length !== 1 || !v.defs[0].e || v.defs[0].i) return path;
    const choices = [];
    const look = e => {
      e = unparen(e);
      if (e.t === 'bin' && e.op === 'or') look(e.l);
      if (e.t === 'bin' && (e.op === 'or' || e.op === 'and')) look(e.r);
      else choices.push(this.global(e));
    };
    look(v.defs[0].e);
    return choices.length > 1 && choices.every(p => REQUEST.test(p)) ? 'request' : '';
  }

  /** The text an expression stands for: a constant or a local that never holds anything else. */
  constant(e) {
    e = e && unparen(e);
    if (!e || e.t === 'str') return str(e);
    const v = e.t === 'local_' && this.vars.get(e.b);
    return v && v.role === 'local' && v.defs.length === 1 && !v.defs[0].i ? str(v.defs[0].e) : null;
  }

  describe(e, i = 0, depth = 0) {
    if (!e || depth > 7) return null;
    switch (e.t) {
      case 'nil': return null;
      case 'true': case 'false': return D(null, 0, 'boolean');
      case 'num': return D(null, 0, 'number');
      case 'str': return this.text(e.v);
      case 'vararg': return i === 0 ? D('args', 25, 'any') : null;
      case 'paren': return this.describe(e.e, 0, depth);
      case 'local_': { const v = this.vars.get(e.b); return v && v.name && v.score >= 28 ? D(v.name, Math.min(v.score - 4, 78), v.kind, copies(v)) : D(null, 0, v && v.kind); }
      case 'global': return this.globalName(e.v);
      case 'index': return this.index(e, depth);
      case 'call': return this.call(e, i, depth);
      case 'method': return this.method(e, i, depth);
      case 'bin': return this.binary(e, depth);
      case 'un':
        if (e.op === '#') return this.length(e.e, depth);
        if (e.op === 'not') { const d = this.describe(e.e, 0, depth + 1); return d && d.n && d.k === 'boolean' && /^is(?!Not)[A-Z]/.test(d.n) ? D('isNot' + d.n.slice(2), 45, 'boolean') : D(null, 0, 'boolean'); }
        return Object.assign({}, this.describe(e.e, 0, depth + 1), { k: 'number' });
      case 'ifexp': return this.either(this.describe(e.a, 0, depth + 1), this.describe(e.b, 0, depth + 1));
      case 'table': return this.table(e, depth);
      case 'func': return D(null, 0, 'function');
    }
    return null;
  }

  // #list is a count, #(a - b) the length of a vector (CfxLua, Luau's magnitude)
  length(x, depth) {
    while (x.t === 'paren') x = x.e;
    const d = this.describe(x, 0, depth + 1);
    if (x.t === 'bin' && x.op === '-') return D('distance', 84, 'number');
    if (d && d.k === 'vector') return D(/elocity/.test(d.n || '') ? 'speed' : 'distance', 60, 'number');
    if (d && d.k === 'string') return D('length', 48, 'number', d.n ? [glue(d.n, 'Length')] : null);
    return d && d.n && d.s >= 40 && d.n !== 'list' ? D((singular(d.n) || d.n) + 'Count', 60, 'number', ['count']) : D('count', 34, 'number');
  }

  either(a, b) {
    if (!a || !a.n) return b && b.n ? D(b.n, b.s - 3, b.k, b.alt) : a || b;
    if (!b || !b.n || a.s + 6 >= b.s) return D(a.n, a.s - 2, a.k, a.alt);
    return D(b.n, b.s - 3, b.k, b.alt);
  }

  // Text constants: only addresses and paths tell what they are.
  text(s) {
    if (/^https?:\/\//.test(s)) return D(/webhook/i.test(s) ? 'webhookUrl' : 'url', 50, 'string');
    if (/^rbxassetid:\/\//.test(s)) return D('assetId', 45, 'string');
    if (/^[\w ./-]+\.(json|txt|lua|luau|cfg|png|mp3)$/i.test(s)) return D('fileName', 42, 'string');
    if (s.length >= 26 && /^[A-Za-z0-9+/=]+$/.test(s) && /abcdef/i.test(s)) return D('alphabet', 70, 'string');
    if (isSentence(s)) return D('message', 40, 'string');
    return D(null, 0, 'string');
  }

  globalName(v) {
    if (v === 'workspace' || v === 'Workspace') return D('workspace', 60, 'instance', ['Workspace', 'world']);
    if (v === 'game') return D('game', 60, 'instance', ['gameObject', 'dataModel']);
    if (v === '_G' || v === 'shared' || v === '_ENV') return D('globalTable', 40, 'table');
    if (has(EXECUTOR_ALIAS, v)) return D(EXECUTOR_ALIAS[v], 80, 'function');
    if (v === 'source') return D('src', 85, 'number');
    return D(camel(v), 45, 'any');
  }

  // ---- fields ----
  index(e, depth) {
    const { o, k } = e;
    if (k.t !== 'str') return this.element(e, depth);
    const key = k.v, path = this.global(e);
    if (path) {
      const alias = CS.alias(path); if (alias) return D(alias, 82, 'function', [camel(key)]);
      const m = /^Enum\.(\w+)\.\w+$/.exec(path); if (m) return D(camel(m[1]), 58, 'enum');
      if (path === 'math.huge' || path === 'math.pi') return D(null, 0, 'number');
      if (/^(Vector3|Vector2|vector)\.(zero|one|[xyz]Axis)$|^CFrame\.identity$/.test(path)) return D(null, 0, 'vector');
      if (/^(string|table|math|os|io|coroutine|bit32|bit|utf8|buffer|debug|task|Vector3|CFrame|Instance|Color3|UDim2)\./.test(path) && path.split('.').length === 2) {
        const [lib, fn] = path.split('.'); return D(fn === 'new' || fn === 'create' ? 'new' + cap(lib) : camel(fn), 72, 'function', [lib + cap(fn)]);
      }
      if (/^game\.(PlaceId|JobId|GameId|PlaceVersion|CreatorId)$/.test(path)) return D(camel(key), 88, 'number');
      if (path.startsWith('game.') && path.split('.').length === 2) return D(pascal(key), 90, 'instance');
    }
    if (key === 'LocalPlayer') return D('LocalPlayer', 97, 'instance', ['localPlayer', 'player']);
    if (key === 'CurrentCamera') return D('camera', 90, 'instance');
    const owner = this.describe(o, 0, depth + 1), on = owner && owner.n;
    if (key === 'Value') return on && owner.s >= 40 ? D(on, Math.min(owner.s - 4, 70), 'any', [glue(on, 'Value')]) : D('value', 45, 'any');
    if (key === 'Magnitude' || key === 'magnitude') return D(/elocity/.test(on || '') ? 'speed' : this.isDifference(o) ? 'distance' : 'magnitude', 82, 'number');
    if (key === 'Unit') return D('direction', 74, 'vector');
    if (key === 'Text' && on && owner.s >= 80 && !WIDGET.test(on)) {
      const of = uncap(on).replace(/(?:Text)?(?:Label|Box|Button)$/, '');
      if (of.length > 2) return D(glue(of, 'Text'), 67, 'string', ['text']);
    }
    const n = camel(key); if (!n) return on ? D(singular(on), 45) : null;
    if (on && owner.s >= 45 && ONE_SORT.test(on)) return D(singular(on), 66, 'any', [n]); // messages.NOT_FOUND is a message
    if (WHOLE_FIELD.test(key) && on && owner.s >= 45 && isPlural(on) && on !== n) return D(uncap(on), Math.min(owner.s, 72), 'table', [glue(singular(on), cap(n))]);
    if (/^[xyzXYZ]$/.test(key)) return D(key.toLowerCase(), 58, 'number', on ? [glue(on, key.toUpperCase())] : null);
    const kind = kindByName(n);
    if (GENERIC.has(n)) return D(n, 66, kind, on && owner.s >= 40 && on !== n && !on.toLowerCase().endsWith(n.toLowerCase()) ? [glue(singular(on) || on, cap(n))] : null);
    return D(n, 80, kind, this.owned(o, n, depth));
  }
  isDifference(o) { while (o.t === 'paren') o = o.e; return o.t === 'bin' && o.op === '-'; }

  // t[key]: one of the things in t
  element(e, depth) {
    const t = this.describe(e.o, 0, depth + 1), tn = t && t.n;
    if (tn && t.s >= 35) {
      const by = /^(.+)By[A-Z]\w*$/.exec(tn); let one = by ? by[1] : singular(tn);
      if (one && /^[A-Z][a-z]/.test(one)) one = uncap(one); // Eggs[name] is an egg
      if (one) { const random = e.k.t === 'call' && /^math\.random$|^love\.math\.random$/.test(this.global(e.k.f)) || (e.k.t === 'local_' && /^random/.test((this.describe(e.k) || {}).n || '')); return D(random ? 'random' + cap(one) : one, Math.min(t.s + 4, 72), 'any', e.k.t === 'num' && e.k.v === 1 ? ['first' + cap(one)] : null); }
    }
    if (e.k.t === 'call' && /^math\.random$|^love\.math\.random$/.test(this.global(e.k.f)) && e.k.a.some(x => x.t === 'un' && x.op === '#')) return D('randomItem', 46, 'any', ['choice']);
    const kn = e.k.t === 'local_' ? this.describe(e.k) : null;
    const m = kn && kn.n && /^(.*[a-z])(Name|Id|Key|Index|Type)$/.exec(kn.n);
    if (m && kn.s >= 40 && !/^(child|class|event|field|attribute)$/.test(m[1])) return D(m[1], 48);
    if (tn && t.s >= 40 && tn.length <= 18) return D(/^(?:list|table|data|values)$/.test(tn) ? 'entry' : uncap(tn) + 'Entry', 40);
    return D(null, 0);
  }

  // ---- calls ----
  call(e, i, depth) {
    const f = e.f.t === 'paren' ? e.f.e : e.f;
    if (f.t === 'call') { // loadstring(source)()
      const inner = this.global(f.f); if (inner === 'loadstring' || inner === 'load') return i === 0 ? this.library(f.a[0], depth) : null;
      const module = inner === 'require' && moduleName(f.a[0]), said = module && this.byName(module, e, i, depth, null);
      if (said) return said; // require(ReplicatedStorage.GetLocalPlayerStats)()
    }
    const path = this.called(f);
    if (isRequest(e.a[0])) return i ? null : D('response', 82, 'any', ['result']);
    if (path) { const r = this.byPath(path, e, i, depth); if (r !== undefined) return r; }
    if (f.t === 'method' && f.name === 'HttpGet') return null;
    if (this.roblox && !i && e.a.length === 1 && SERVICE.test(str(e.a[0]) || '')) return D(str(e.a[0]), 82, 'instance'); // getService("TweenService")
    if (f.t === 'bin' && f.op === 'or' && this.global(f.l) === 'cloneref') return this.describe(e.a[0], 0, depth + 1); // (cloneref or same)(x)
    const target = this.c.callee(e);
    if (e.a.length > 1 && i < e.a.length && e.a[i].t === 'table') { const r = this.oneOfMany(f, e.a[i]); if (r) return r; }
    const wanted = target && this.c.required(e, i);
    if (wanted && wanted.t === 'str') return this.module(wanted); // local http = tryRequire("socket.http")
    if (target && !i && e.a.length === 1 && target.v && target.v.name === 'trim') { // still the same text
      const d = this.describe(e.a[0], 0, depth + 1);
      if (d && d.n) return D(d.n, Math.min(d.s - 8, 60), 'string', ['trimmed' + cap(d.n)]);
    }
    const inside = target && this.result(target, i, depth, e);
    if (inside && inside.n && !DULL_RESULT.has(inside.n)) return inside;
    let name = f.t === 'index' && f.k.t === 'str' ? f.k.v : f.t === 'global' ? f.v : null, said = null;
    if (name) said = this.byName(name, e, i, depth, f.t === 'index' ? f.o : null);
    if (!said && f.t === 'local_') {
      const v = this.vars.get(f.b);
      name = v && v.name && v.score >= 40 ? v.name : null;
      if (name) said = this.byName(name, e, i, depth, null);
      if (name === 'chunk') return i ? null : D('result', 50);
    }
    if (!said) return inside && inside.n ? inside : this.ofToggle(e, i) || inside || null;
    const known = inside && inside.k !== 'any' ? inside.k : said.k;
    return D(said.n, said.s, known, inside && inside.n ? [...(said.alt || []), inside.n] : said.alt);
  }

  // isOn(autoFarmToggle, false): what a function says about a toggle
  ofToggle(e, i) {
    if (i > 0) return null;
    for (const a of e.a) {
      const d = this.describe(a), m = d && d.n && /^(\w+[a-z])Toggle$/.exec(d.n);
      if (m) return D(m[1] + 'Enabled', 58, 'boolean');
    }
    return null;
  }

  // local mainTab, shopTab = makeTabs({ "Main", 1 }, { "Shop", 2 })
  oneOfMany(f, options) {
    const first = options.it.find(x => str(x.v)), title = first && clean(str(first.v)), name = title && title.length <= 24 && camel(title);
    if (!name) return null;
    const own = f.t === 'local_' ? (this.vars.get(f.b) || {}).name : f.t === 'index' ? str(f.k) : null;
    const noun = own && singular(words(own).pop());
    return D(noun ? glue(name, cap(noun)) : name, 74);
  }

  pick(r, e, i) {
    if (typeof r === 'function') r = r(e.a.map(str));
    if (Array.isArray(r)) r = i < r.length ? r[i] : ''; else if (i > 0) return null;
    return r;
  }

  // Functions reached through globals: string.format, Instance.new, PlayerPedId, ESX.GetPlayerFromId, ...
  // undefined = nothing special known about this function
  byPath(path, e, i, depth) {
    const a = e.a, last = path.slice(path.lastIndexOf('.') + 1);
    if (/^(?:JSON|CJSON|Json)\./.test(path)) path = path.toLowerCase();
    for (const host of HOSTS) { const d = host.result(this, D, path, e, i, depth); if (d !== undefined) return d; }
    switch (path) {
      case 'Instance.new': return i ? null : this.instance(str(a[0]), 60);
      case 'Vector3.new': case 'vector3': case 'vec3': return i ? null : this.vector(e, depth);
      case 'CFrame.new': if (!i && isPlace(a)) return D('cframe', 60, 'vector', ['location', 'targetCFrame']); break;
      case 'Vector2.new': if (!i && this.isCenter(a)) return D('screenCenter', 80, 'vector', ['center']); break;
      case 'Drawing.new': return i ? null : D(camel(str(a[0]) || 'drawing'), 72, 'drawing');
      case 'tostring': {
        const d = i ? null : this.describe(a[0], 0, depth + 1);
        return i ? null : d && d.n ? D(d.n, Math.min(d.s - 8, 62), 'string', [d.n + 'Text']) : D(null, 0, 'string');
      }
      case 'tonumber': {
        const d = i ? null : this.describe(a[0], 0, depth + 1), of = d && d.n && asNumber(d.n);
        const digits = a[1] && a[1].v === 16 && a[0].t === 'local_' && this.vars.get(a[0].b); // hex:gsub("%x%x", function(digits) return char(tonumber(digits, 16)) end)
        if (!i && digits && digits.role === 'param') return D('byte', 50, 'number', ['hexValue']);
        return i ? null : of ? D(of, Math.min(d.s - 8, 62), 'number', [of + 'Number']) : D(null, 0, 'number');
      }
      case 'math.floor': case 'math.ceil': case 'math.round': case 'math.abs': case 'math.clamp': case 'math.max': case 'math.min': return i ? null : this.rounded(path, e, depth);
      case 'string.lower': case 'string.upper': { const d = this.describe(a[0], 0, depth + 1); return d && d.n ? D((last === 'lower' ? 'lower' : 'upper') + cap(d.n), Math.min(d.s, 60), 'string') : D(null, 0, 'string'); }
      case 'string.sub': case 'string.gsub': case 'string.rep': {
        if (!i && last === 'sub' && a.length === 3 && isOne(a[1], a[2])) return D('char', unparen(a[1]).t === 'num' ? 54 : 86, 'string', ['character', 'letter']);
        if (i) return D('count', 40, 'number');
        const d = this.describe(a[0], 0, depth + 1), less = last === 'gsub' && TRIMS.test(str(a[1]) || '') ? 1 : 10;
        return d && d.n ? D(d.n, Math.min(d.s - less, 55), 'string', d.alt) : D(null, 0, 'string');
      }
      case 'math.sqrt': return i ? null : D(this.lengthOf(a[0], depth) || 'root', 78, 'number');
      case 'string.match': {
        const pattern = str(a[1]) || '', captures = (pattern.replace(/%./g, '').match(/\((?!\))/g) || []).length;
        if (STD.captured(pattern, i)) return D(camel(STD.captured(pattern, i)), 74, 'string', ['match']);
        if (/^\^?\(%d[+*]\)(?:%s\*)?(?:\/|of|%s)+(?:%s\*)?\(%d[+*]\)\$?$/.test(pattern) && i < 2) return D(['current', 'maximum'][i], 72, 'string', [['done', 'total'][i]]); // "3 / 10"
        const said = labelBefore(pattern, i); // "Level (%d+)"
        if (said) return D(said, 72, 'string', [said + 'Text']);
        const from = captures < 2 && !i ? this.describe(a[0], 0, depth + 1) : null; // Client.getVersion():match("%d+") is still a version
        if (from && from.n && from.s >= 55 && !GENERIC.has(from.n) && !DULL_RESULT.has(from.n) && !/^(?:line|str|message|contents?|url|input|body|args?|pattern|match|part|word|description)$|(?:Text|Name|Url|Message|Path)$/.test(from.n)) return D(from.n, 52, 'string', ['match']);
        if (!i && captures < 2 && !/^\^?\(?(?:%d|\[%d[^\]]*\])[+*-]?\)?/.test(pattern)) { // tool.Name:match("^(.-) %[") is still the name of the tool
          const d = this.describe(a[0], 0, depth + 1), of = d && (d.n === 'name' && d.alt ? d.alt[0] : d.n);
          if (of && d.s >= 50 && /(?:Name|Text|Id)$/.test(of)) return D(of, Math.min(d.s - 16, 50), 'string', ['match']);
        }
        if (captures === 2 && /[=:]/.test(pattern.replace(/\[[^\]]*\]/g, '')) && i < 2) return D(['key', 'value'][i], i ? 78 : 80, 'string');
        break;
      }
      case 'http.request': case 'https.request':
        if (a[0] && a[0].t === 'table') return D(['success', 'statusCode', 'headers', 'statusLine'][i] || null, 80, 'any'); // the body goes into the sink
        break;
      case 'bit32.band': case 'bit.band': { // limited to 32 bits it is still the same number
        const d = !i && a[1] && a[1].v === 4294967295 ? this.describe(a[0], 0, depth + 1) : null;
        if (d && d.n && d.s >= 45) return D(d.n, d.s - 8, 'number', d.alt);
        break;
      }
      case 'setmetatable': return i ? null : this.object(e, depth);
      case 'table.remove': { const d = this.describe(a[0], 0, depth + 1), one = d && singular(d.n); return D(one || 'removed', one ? 58 : 40); }
      case 'select': return str(a[0]) === '#' ? D('argCount', 70, 'number') : null;
      case 'rawget': return str(a[1]) ? D(camel(str(a[1])), 70) : null;
      case 'next': return i ? D('firstValue', 40) : D('firstKey', 45);
      case 'assert': return a[i] ? this.describe(a[i], 0, depth + 1) : a.length === 1 ? this.describe(a[0], i, depth + 1) : null;
      case 'require': return i ? null : this.module(a[0]);
      case 'cloneref': case 'newcclosure': case 'newlclosure': case 'clonefunction': return this.describe(a[0], 0, depth + 1);
      case 'hookmetamethod': case 'hookfunction': case 'replaceclosure': return this.original(path, a, depth);
      case 'pcall': case 'xpcall': return this.protected(path, a, i, depth);
      case 'getgenv': return D('genv', 80, 'table');
      case 'os.date': {
        const pattern = str(a[0]) || '';
        return D(/^!?\*t/.test(pattern) ? 'date' : /%[HMSIpX]/.test(pattern) && !/%[dmyYaAbBcDx]/.test(pattern) ? 'timeText' : 'dateText', 62, 'string', ['timeText']);
      }
      case 'os.getenv': return str(a[0]) ? D(camel(str(a[0]).toLowerCase()), 75, 'string') : D('envValue', 50, 'string');
      case 'string.gmatch': return D('matches', 40, 'function');
      case 'GetHashKey': case 'joaat': { const d = str(a[0]) ? { n: camel(str(a[0])) } : this.describe(a[0], 0, depth + 1); return D(d && d.n ? glue(d.n.replace(/Name$/, ''), 'Hash') : 'hash', 80, 'number', ['hash']); }
      case 'exports.es_extended.getSharedObject': return D('ESX', 95, 'table');
    }
    for (const table of this.roblox ? TABLES.roblox : TABLES.other) if (has(table, path)) {
      let n = this.pick(table[path], e, i); if (n === null || n === '') return D(null, 0, kindByPath(path));
      if (n === '$1') n = str(a[0]) ? camel(str(a[0])) : null;
      return D(n, path.startsWith('string.') || path.startsWith('bit32.') ? 34 : 76, kindByPath(path) || kindByName(n), FX.ALTERNATIVES[n]);
    }
    if (has(FX.LAST, last) && path.includes('.')) { const n = this.pick(FX.LAST[last], e, i); return n ? D(n, 84, 'any', FX.ALTERNATIVES[n]) : null; }
    return undefined;
  }

  // Vector2.new(viewportSize.X / 2, viewportSize.Y / 2)
  isCenter(a) {
    if (a.length !== 2) return false;
    return a.every((x, i) => {
      x = unparen(x);
      if (x.t !== 'bin' || !((x.op === '/' && x.r.v === 2) || (x.op === '*' && x.r.v === 0.5))) return false;
      const side = unparen(x.l), d = fieldOf(side) === 'XY'[i] && (fieldOf(unparen(side.o)) ? { n: fieldOf(unparen(side.o)) } : this.describe(side.o, 0, 3));
      return Boolean(d) && /^(?:viewport|screen)Size$/i.test(d.n || '');
    });
  }

  // Vector3.new(p.X, y, p.Z) is a position, Vector3.new(a.X - b.X, 0, a.Z - b.Z) the way between two
  vector(e, depth) {
    let position = false, offset = false;
    const look = x => {
      while (x.t === 'paren') x = x.e;
      if (x.t === 'bin') { if (x.op === '-' && x.r.t === 'index') offset = true; look(x.l); look(x.r); return; }
      if (x.t !== 'index' || x.k.t !== 'str' || !/^[XYZxyz]$/.test(x.k.v)) return;
      const d = this.describe(x.o, 0, depth + 1);
      if (d && d.n && /osition|oords|point|vector3|goal|target/i.test(d.n)) position = true;
    };
    e.a.forEach(look);
    if (offset) return D('offset', 58, 'vector', ['difference', 'direction']);
    return position ? D('position', 58, 'vector', ['point', 'flatPosition']) : D('vector3', 44, 'vector', isPlace(e.a) ? ['location', 'position'] : ['position']);
  }

  // Rounding keeps the name; dividing seconds gives minutes, hours, ...
  rounded(path, e, depth) {
    const a = e.a[0]; if (!a) return null;
    let x = a; while (x.t === 'paren') x = x.e;
    const unit = this.duration(x); if (unit) return D(unit, 74, 'number');
    if (path === 'math.max' || path === 'math.min' || path === 'math.clamp') {
      for (const y of e.a) { const d = this.describe(y, 0, depth + 1); if (d && d.n && d.s >= 40) return D(d.n, d.s - 12, 'number', ['clamped' + cap(d.n)]); }
      return D(null, 0, 'number');
    }
    const d = this.describe(x, 0, depth + 1); return d && d.n ? D(d.n, d.s - 10, 'number', ['rounded' + cap(d.n)]) : D(null, 0, 'number');
  }
  duration(x) {
    if (x.t !== 'bin' || x.r.t !== 'num') return null;
    let l = x.l; while (l.t === 'paren') l = l.e; const inner = l.t === 'bin' && l.op === '%' && l.r.t === 'num' ? l.r.v : 0;
    if (x.op === '/') { if (x.r.v === 86400) return 'days'; if (x.r.v === 3600) return 'hours'; if (x.r.v === 60) return inner === 86400 || inner === 3600 || !inner ? 'minutes' : null; }
    if (x.op === '%' && x.r.v === 60) return l.t === 'bin' || l.t === 'call' ? 'minutes' : 'seconds';
    return null;
  }

  // setmetatable({}, Class) in a constructor
  object(e, depth) {
    const d = this.describe(e.a[0], 0, depth + 1);
    if (d && d.n && d.s >= 45) return d;
    const m = e.a[1]; const weak = m && m.t === 'table' && m.it.length === 1 && m.it[0].k && m.it[0].k.v === '__mode';
    if (weak) return D('weakTable', 30, 'table');
    return D('self', m && m.t === 'table' ? 45 : 76, 'table', ['object', 'instance']);
  }

  original(path, a, depth) {
    if (path === 'hookmetamethod' && str(a[1])) return D('old' + pascal(str(a[1])), 94, 'function');
    const d = this.describe(a[0], 0, depth + 1); return D(d && d.n ? 'original' + cap(d.n) : 'originalFunction', 78, 'function');
  }

  // pcall(function() return X end): success, X
  protected(path, a, i, depth) {
    if (i === 0) return D('success', 90, 'boolean', ['ok', 'succeeded']);
    if (i === 1 && this.global(a[0]) === 'require') return this.module(a[path === 'pcall' ? 1 : 2]);
    const f = a[0]; let d = null;
    if (f && f.t === 'func') { const rec = this.c.byNode.get(f); if (rec) { if (!rec.rets.some(r => r.length)) return D('err', 82, 'any', ['message']); d = this.result(rec, i - 1, depth + 1); } }
    else if (f) d = this.describe({ t: 'call', f, a: a.slice(path === 'pcall' ? 1 : 2) }, i - 1, depth + 1);
    if (d && d.n && d.s >= 62) return D(d.n, 78, d.k, ['result']);
    return i === 1 ? D('result', 76, d && d.k) : null;
  }

  module(x) {
    if (!x) return null;
    if (x.t === 'str') { const m = x.v.replace(/^@/, '').split(/[./\\:]/).filter(Boolean); const n = m[m.length - 1]; return n ? D(W.isId(n) ? n : camel(n), 92, 'table', [camel(n)]) : null; }
    if (x.t === 'index' && x.k.t === 'str') return D(pascal(x.k.v), 92, 'table');
    if (x.t === 'method' && str(x.a[0])) return D(pascal(str(x.a[0])), 92, 'table');
    if (x.t === 'local_' || x.t === 'call') { const d = this.describe(x); if (d && d.n && d.s >= 60 && !/(?:^name|Name|^path|Path|^text)$/.test(d.n)) return D(d.n === 'module' ? 'module' : pascal(d.n.replace(/(Script|Module)$/, '') || d.n), 70, 'table', [d.n === 'module' ? 'loadedModule' : cap(d.n) + 'Module']); }
    return D('module', 45, 'table');
  }

  /** The first web address in the arguments of an expression, also behind variables that are set once. */
  addressIn(source) {
    const seen = new Set(); // code = decode(code) in a loop: the value of a variable can come from the variable itself
    const find = e => {
      if (!e || seen.has(e)) return null;
      seen.add(e);
      switch (e.t) {
        case 'str': return /^https?:/.test(e.v) ? e.v : null;
        case 'paren': return find(e.e);
        case 'bin': return find(e.l);
        case 'local_': {
          const v = this.vars.get(e.b);
          return v && v.defs.length === 1 ? find(v.defs[0].e) : null;
        }
        case 'call': case 'method':
          for (const a of e.a) {
            const url = find(a);
            if (url) return url;
          }
      }
      return null;
    };
    return find(source);
  }

  // loadstring(game:HttpGet(url))(): the library is named after its file
  library(source, depth) {
    const url = this.addressIn(source);
    if (!url) return D('loadedModule', 30, 'any');
    for (const [re, n] of UI_LIBS) if (re.test(url)) return D(n, 88, 'table');
    let parts; try { parts = decodeURIComponent(url).replace(/^https?:\/\//, '').split(/[?#]/)[0].split('/').filter(Boolean); } catch { parts = url.split('/').filter(Boolean); }
    const file = p => p.replace(/\.(lua|luau|txt)$/i, '').replace(/[ _-]?v?[0-9]+([._][0-9]+)+$/i, '');
    for (let j = parts.length - 1; j > 0; j--) { const f = file(parts[j]); if (!DULL_FILES.test(f) && !/^[0-9a-f]{16,}$/i.test(f)) { const n = pascal(f); if (n) return D(n, j === parts.length - 1 ? 80 : 62, 'table', ['Library']); } }
    return D('Library', 60, 'table');
  }

  // A new instance: the class gives the noun; names.js refines it with Name, Text and Parent.
  instance(cls, s) { return cls ? D(has(RBX.CLASSES, cls) ? RBX.CLASSES[cls] : camel(cls), s, 'instance') : D('instance', 45, 'instance', ['object']); }

  // ---- methods ----
  method(e, i, depth) {
    const { name, o, a } = e, first = str(a[0]);
    const lib = this.roblox ? this.uiElement(name, a, i) : CS.method(this, D, e, i) || (this.fivem && FX.result(this, D, '', e, i, depth)); if (lib) return lib;
    if (name === 'GetService' || name === 'FindService' || (name === 'service' && this.global(o) === 'game')) return i ? null : first ? D(pascal(first), 100, 'instance') : D('service', 60, 'instance');
    if (name === 'InvokeServer' || name === 'Invoke' || name === 'InvokeClient') return this.remoteResult(e, i, depth);
    if (name === 'Connect' || name === 'connect' || name === 'Once' || name === 'ConnectParallel') { if (i) return null; const g = this.handlerName(a[0]) || this.signalName(o, depth); return D(g ? g + 'Connection' : 'connection', g ? 84 : 70, 'connection', ['connection']); }
    if (name === 'GetPropertyChangedSignal' || name === 'GetAttributeChangedSignal') return D(first ? glue(camel(first), 'ChangedSignal') : 'changedSignal', 78, 'signal');
    if (name === 'HttpGet' || name === 'HttpGetAsync') return i ? null : D('response', 66, 'string');
    if (name === 'IsA') { if (i) return null; const n = first && pascal(first); return D(n ? 'is' + cap(n) : 'isInstance', 62, 'boolean'); }
    if (name === 'GetChildren' || name === 'GetDescendants') { // the children of "Plots" are plots
      const d = this.describe(o, 0, depth + 1), n = d && d.n && d.s >= 45 && isPlural(d.n) ? d.n[0].toLowerCase() + d.n.slice(1) : null;
      if (d && /^(?:[a-z]+B|b|B)ackpack$/.test(d.n || '')) return D('tools', 78, 'table', ['children']);
      if (n && !GENERIC.has(n)) return D(n, 78, 'table', [name === 'GetChildren' ? 'children' : 'descendants']);
    }
    if (name === 'GetTagged') return D(first ? plural(camel(first)) : 'taggedObjects', first ? 84 : 60, 'table');
    if (name === 'Clone') { const d = this.describe(o, 0, depth + 1); return D(d && d.n && d.s >= 45 ? glue(d.n.replace(/Template$/, '') || d.n, 'Clone') : 'clone', 66, 'instance', ['clone']); }
    if (name === 'GetDataStore' || name === 'GetOrderedDataStore') return D(first ? glue(camel(first), 'Store') : 'dataStore', 84, 'instance');
    if (name === 'Wait' || name === 'wait') { const g = o.t === 'index' && o.k.t === 'str' ? o.k.v : null; const p = g && has(RBX.SIGNALS, g) ? RBX.SIGNALS[g][i] : null; return p ? D(p, 80) : null; }
    if (name === 'getSharedObject') return D('ESX', 96, 'table');
    if (name === 'GetCoreObject') return D('QBCore', 96, 'table');
    if (/^FindFirst|^WaitForChild$|^GetAttribute$|^FindFirstChild/.test(name)) return i ? null : this.lookup(e, first, depth);
    if (this.roblox && has(RBX.METHODS, name)) { let n = this.pick(RBX.METHODS[name], e, i); if (!n) return n === null ? null : D(null, 0); if (n === '$1') n = first ? camel(first) : null; return D(n, 82, kindByName(n)); }
    if (name === 'match') return this.byPath('string.match', { a: [o, ...a] }, i, depth);
    if (['sub', 'gsub', 'lower', 'upper', 'rep', 'format'].includes(name)) return i ? D('count', 40, 'number') : this.byPath('string.' + name, { a: [o, ...a] }, 0, depth);
    if (has(FX.LAST, name)) { const n = this.pick(FX.LAST[name], e, i); return n ? D(n, 80, 'any', FX.ALTERNATIVES[n]) : null; }
    if (name === 'getPosition' && this.targets(e) === 1) return D('position', 80, 'vector', ['pos']);
    if (has(STD.METHODS, name)) { if (name === 'read' || name === 'lines') return D('contents', 60, 'string'); const n = this.pick(STD.METHODS[name], e, i); return n ? D(n, 50, kindByName(n)) : null; }
    if (name === 'read') return i ? null : D(first === '*l' || first === 'l' || first === '*line' ? 'line' : first === '*n' || first === 'n' ? 'number' : 'contents', 72, 'string');
    const target = this.c.callee(e), inside = target ? this.result(target, i, depth, e) : null;
    if (inside && inside.n && !DULL_RESULT.has(inside.n)) return inside;
    return this.byName(name, e, i, depth, o) || (inside && inside.n ? inside : null);
  }

  /** How many variables take the results of a call. */
  targets(e) {
    const v = this.c.valueOf.get(e), d = v && v.defs.find(x => unparen(x.e) === e), list = d && (d.s.t === 'local' ? d.s.vs : d.s.l);
    return list ? list.length - (d.s.r.length || 1) + 1 : 1;
  }

  // x:FindFirstChild("Remotes"), x:FindFirstChildOfClass("Humanoid"), x:FindFirstChild(toolName)
  lookup(e, first, depth) {
    const child = /^(FindFirstChild|WaitForChild|FindFirstAncestor)$/.test(e.name), attribute = e.name === 'GetAttribute', kind = attribute ? 'any' : 'instance';
    if (first) {
      const remote = /^(RE|RF|RemoteEvent|RemoteFunction)[/_.:-](.+)$/.exec(first); // names of the "Net" package
      if (remote && child) { const tail = remote[2].split('/').filter(Boolean).slice(-2).join(' '); return D(glue(camel(tail) || 'unnamed', 'Remote'), 90, 'instance'); }
      const n = this.childName(child ? first.split('/').pop() || first : first, e.o, depth);
      if (n) return D(n, attribute ? 84 : child ? 90 : 86, kind, this.owned(e.o, n, depth));
    }
    const arg = e.a[0]; if (!arg) return D(null, 0, kind);
    const d = this.describe(arg, 0, depth + 1);
    if (d && d.n && d.s >= 40) { const m = /^(.*[a-z0-9])(Name|ClassName|Id)$/.exec(d.n); if (m && m[1] !== 'child' && m[1] !== 'class') return D(m[1], 60, kind, [m[1] + 'Object']); if (d.n !== 'name' && d.n !== 'childName' && d.n !== 'attributeName' && d.n !== 'className') return D(d.n, 44, kind, [glue(d.n, attribute ? 'Value' : 'Object')]); }
    return D(attribute ? 'attribute' : 'child', 48, kind);
  }

  // "Game" below "Remotes" is gameRemotes: a name that would read like a builtin borrows the owner's
  childName(text, o, depth) {
    const n = camel(text), plain = W.join(words(text), false);
    if (n === plain) return n;
    const d = this.describe(o, 0, depth + 1);
    return d && d.n && d.s >= 45 && plain ? glue(plain, cap(d.n)) : n;
  }
  // Second choice for a member's name: characterHumanoid, targetHumanoid
  owned(o, n, depth) {
    const d = this.describe(o, 0, depth + 1);
    if (!d || !d.n || d.s < 45 || d.n.length > 14 || /^(LocalPlayer|self|workspace|game|script|value|child|object)$/.test(d.n) || /^[A-Z]/.test(d.n)) return null;
    const long = glue(d.n, cap(n));
    return long && long !== n && long.length <= 28 ? [long] : null;
  }

  remoteResult(e, i, depth) {
    if (i) return null; const bare = n => { const m = splitVerb(n.replace(/(Remote|Event|Function|RemoteFunction|RemoteEvent)$/, '') || n); return m && m[1] ? camel(m[1]) : null; };
    const first = str(e.a[0]); if (first) { const n = bare(first); if (n) return D(n, 66); }
    const d = this.describe(e.o, 0, depth + 1); if (d && d.n) { const n = bare(d.n); if (n) return D(n, 68); }
    return D('response', 56);
  }

  // RunService.Heartbeat -> heartbeat; remote.OnClientEvent -> remote's name; x:GetPropertyChangedSignal("Text") -> textChanged
  signalName(o, depth) {
    while (o.t === 'paren') o = o.e;
    if (o.t === 'index' && o.k.t === 'str') {
      const k = o.k.v;
      if (/^(OnClientEvent|OnServerEvent|Event|Changed|OnMessage)$/.test(k)) { const d = this.describe(o.o, 0, depth + 1); if (d && d.n && d.s >= 45) return k === 'Changed' ? glue(d.n, 'Changed') : d.n.replace(/(Remote|Event)$/, '') || d.n; }
      return camel(k);
    }
    if (o.t === 'method' && /ChangedSignal$/.test(o.name) && str(o.a[0])) return glue(camel(str(o.a[0])) || 'property', 'Changed');
    if (o.t === 'local_') { const d = this.describe(o); return d && d.n && d.n !== 'signal' ? d.n.replace(/Signal$/, '') : null; }
    return null;
  }

  // Window:CreateTab("Main") -> mainTab, Tab:AddToggle("Farm", {Title = "Auto Farm"}) -> autoFarmToggle
  uiElement(name, a, i) {
    const m = RBX.UI_ELEMENT.exec(name); if (!m || i || !a.length) return null;
    const noun = RBX.UI_NOUN[m[1]] || m[1]; if (noun === 'Window') return D('Window', 88, 'table');
    const title = this.title(a), n = title && camel(title);
    if (!n && !/^(Create|Add|Make|New)/.test(name)) return null;
    return n ? D(glue(n, noun), 88, 'table') : D(camel(noun), 62, 'table');
  }
  title(a) {
    for (const x of a) if (x.t === 'table') for (const k of RBX.UI_TITLE_KEYS) { const it = x.it.find(y => y.k && y.k.t === 'str' && y.k.v === k && y.v.t === 'str'); if (it) { const t = clean(it.v.v); if (t) return t; } }
    for (const x of a) if (x.t === 'str') { const t = clean(x.v); if (t) return t; }
    return null;
  }

  // ---- functions defined in the script ----
  // What a call of f returns: the noun of its return values, else the function's own name without the verb.
  result(f, i, depth, call) {
    if (depth > 6 || f.busy) return null;
    const status = this.status(f, i); if (status) return status;
    const helper = this.helper ? this.helper(f) : null;
    if (helper && helper.isBits) return D('bits', 34, 'number');
    const part = helper && helper.results && helper.results[i];
    if (part) { // hexToRgb(theme.accent): r, g, b, or accentR
      const of = part.length === 1 && call && call.a[0] ? this.describe(call.a[0], 0, depth + 1) : null;
      return D(part, 84, 'number', of && of.n && of.s >= 45 && of.n.length <= 14 ? [of.n + part.toUpperCase()] : null);
    }
    f.busy = true; let best = null;
    try {
      const votes = new Map();
      for (const r of f.rets) {
        const last = r[r.length - 1]; const e = i < r.length ? r[i] : last && (last.t === 'call' || last.t === 'method') ? last : null; if (!e) continue;
        const d = this.describe(e, i < r.length ? 0 : i - r.length + 1, depth + 1); if (!d) continue;
        if (!d.n) { if (!best) best = d; continue; }
        const o = votes.get(d.n); votes.set(d.n, o ? D(d.n, Math.min(Math.max(o.s, d.s) + 4, 84), o.k, o.alt) : d);
      }
      for (const d of votes.values()) if (!best || !best.n || d.s > best.s) best = d;
    } finally { f.busy = false; }
    const own = f.v ? f.v.score >= 50 && f.v.name : f.slot && f.slot.name;
    if (own && i === 0) { const d = this.byName(own, call || { a: [] }, 0, depth + 1, null); if (d && d.n && (!best || !best.n || best.s < 62 || d.s > best.s)) { if (best && best.k !== 'any') d.k = best.k; return d; } }
    return best && best.n ? D(best.n, Math.min(best.s - 4, 76), best.k, best.alt) : best;
  }

  // return true, value / return false, message / return nil, message
  status(f, i) {
    if (i > 1) return null;
    const lists = f.rets.filter(r => r.length > 1);
    if (!lists.length) return null;
    const failed = r => r[0].t === 'nil' || r[0].t === 'false';
    if (i === 0) return f.rets.every(r => r.length && (r[0].t === 'true' || r[0].t === 'false')) ? D('success', 76, 'boolean') : null;
    return lists.every(failed) ? D('err', 74, 'string') : null;
  }

  // GetPlayerBoat -> playerBoat, isAlive -> isAlive, Root -> root
  byName(name, e, i, depth, owner) {
    if (i > 0) return null;
    if (/^_*(is|has|can|should|does|was|are|did|will|needs|contains)[A-Z_]/i.test(name) && /^_*(is|has|can|should|does|was|are|did|will|needs|contains)(?=[A-Z_])/.test(name.replace(/^_*[A-Z]/, c => c.toLowerCase()))) return D(camel(name), 60, 'boolean', shorter(camel(name)));
    if (/^_*http_?(?:get|post|request)(?:async)?$/i.test(name)) return D('response', 62, 'any', ['result']);
    if (/^(?:try|safe)Require$/.test(name)) return D('module', 60, 'any', ['result']);
    const m = splitVerb(name);
    if (m) {
      const first = str(e.a[0]);
      if (m[1]) {
        if (/(?:Exists?|IsValid|Loaded|Ready)$|^(?:By|From|For|With|In|At|Of)[A-Z]/.test(m[1])) return null; // ensureFileExists, getByPath
        const by = /^(.+?)(By|From|For|With|In|At|Of)[A-Z]\w*$/.exec(m[1]), n = camel(by ? by[1] : m[1]);
        if (n === 'file' && /^(?:load|read|parse|get|fetch|decode)$/.test(m[0])) return D('contents', 48, 'any', ['data']);
        if (n === 'url' && /^(?:load|read|request|fetch|query)$/.test(m[0])) return D('body', 58, 'string', ['response']);
        const which = n && ONE_OF_MANY.test(n) && first && first.length <= 32 && /^[A-Za-z][\w ]*$/.test(first) ? camel(first) : null;
        return which ? D(which, 66, 'any', [glue(which, cap(n))]) : n ? D(n, 60, kindByName(n)) : null;
      }
      if (first && /^https?:/.test(first)) return this.library(e.a[0], depth);
      if (first && first.length <= 32 && !/[/:\\]/.test(first) && camel(first)) return D(camel(first), 56);
      if (owner) {
        const d = this.describe(owner, 0, depth + 1);
        if (d && d.n && /^(new|create)$/i.test(name) && /^(?:class|object|prototype|module)$/i.test(d.n)) return D('object', 46, 'table', ['instance']);
        const kept = d && d.n && d.s >= 45 && /^get$/i.test(name) && /^(.{3,}?)(?:Cache|Store|Manager|Service|Controller|Handler|Provider|Registry|Module)$/.exec(d.n);
        if (kept) return D(uncap(kept[1]), 58); // ClientStatCache:Get()
        if (d && d.n && d.s >= 45 && /^(new|create)$/i.test(name) && !isPlural(d.n)) return D(d.n[0].toLowerCase() + d.n.slice(1), 66); // Creature.new(id): creature
        if (d && d.n && d.s >= 45) return D(singular(d.n) || d.n + 'Value', 42);
      }
      return null;
    }
    const into = /^_*[A-Za-z]\w*[a-z0-9]To([A-Z]\w*)$/.exec(name);
    if (into && !DOES.test(cap(name.replace(/^_+/, '')))) return D(camel(into[1]), 58, kindByName(camel(into[1])));
    if (/^[A-Z]/.test(name) && !DOES.test(name)) return D(camel(name), 50);
    return null;
  }

  // ---- operators ----
  binary(e, depth) {
    const { op, l, r } = e, clock = op === '-' || op === '+' ? this.isClock(l) : false;
    if (op === 'or') {
      if (this.guiParents(e)) return D('guiParent', 84, 'instance');
      const own = this.describe(l, 0, depth + 1), other = this.describe(r, 0, depth + 1);
      if (own && !own.n && other && /^(?:min|max|default)(?![a-z])|^(?:minimum|maximum)$/.test(other.n || '')) return own; // the default says nothing about the value
      return this.either(own, other);
    }
    if (op === 'and' && isTest(r) && !leadsTo(l, r)) return D(null, 0, 'boolean'); // two conditions: the second alone says too little
    if (op === 'and') { const d = this.describe(r, 0, depth + 1); if (d && (d.n || r.t !== 'local_')) return d.n ? D(d.n, d.s - 1, d.k, d.alt) : d; return this.describe(l, 0, depth + 1); }
    if (COMPARE.has(op)) return this.condition(e, depth);
    if (op === '..') return this.concat(e, depth);
    if (!ARITH.has(op)) return D(null, 0, 'number');
    if (op === '*' && r.t === 'num' && r.v === 100 && unparen(l).t === 'bin' && unparen(l).op === '/') return D('percent', 64, 'number', ['percentage']);
    if (op === '^' && r.t === 'num' && r.v === 0.5) return D(this.lengthOf(l, depth) || 'root', 78, 'number');
    const unit = this.duration(e); if (unit) return D(unit, 60, 'number');
    const a = this.describe(l, 0, depth + 1), b = this.describe(r, 0, depth + 1);
    if (clock && op === '-') return D('elapsed', 80, 'number');
    if (clock && clock !== 'globals.tickcount') return D('deadline', 72, 'number');
    if (op === '-' && b && b.n === 'dragStart') return D('delta', 84, 'vector', ['dragDelta']);
    const axis = AXIS.test(fieldName(l)) ? fieldName(l) : null; // a.x - b.x, p.x + 32
    if (axis && op === '-' && fieldName(r) === axis) return D('delta' + axis.toUpperCase(), 60, 'number', ['d' + axis.toLowerCase(), 'offset' + axis.toUpperCase()]);
    if (axis && (op === '+' || op === '-') && r.t === 'num') return D(axis.toLowerCase(), 44, 'number', a && a.alt);
    const fields = [l, r].map(x => fieldOf(unparen(x)) || ''), sides = [l, r].map(x => fieldOf(unparen(unparen(x).o || x)));
    if (op === '-') { if ([a, b].some(d => d && d.n && /osition|oords|cframe/i.test(d.n)) && !/^[xyz]$/i.test((a || b).n || '')) return D('offset', 60, 'vector', ['direction', 'difference']); return D(a && a.n && a.s >= 50 && r.t === 'num' ? a.n : 'difference', 40, 'number'); }
    if (op === '/' && fields[0] === 'Health' && fields[1] === 'MaxHealth') return D('healthPercent', 76, 'number', ['healthRatio']);
    if (op === '/' && /^[XY]$/.test(fields[1]) && sides[1] === 'AbsoluteSize') return D('percent', 64, 'number', ['ratio', 'alpha']);
    if (op === '/' && a && a.k === 'vector' && r.t !== 'num') return D('offset', 44, 'vector');
    if (op === '/') return D(a && a.n && a.s >= 50 && r.t === 'num' ? a.n : 'ratio', 42, 'number');
    if (op === '%') return D('remainder', 38, 'number');
    if (op === '*' && [a, b].some(d => d && d.n && /^(?:up|right|look)Vector$|irection$/.test(d.n))) return D('offset', 44, 'vector');
    const d = a && a.n && !/^[xyz]$/.test(a.n) ? a : b; return d && d.n && d.s >= 45 && !/^[xyz]$/.test(d.n) ? D(d.n, d.s - 20, d.k === 'any' ? 'number' : d.k) : D(null, 0, 'number');
  }
  // gethui() or CoreGui or LocalPlayer.PlayerGui
  guiParents(e) {
    const parts = [];
    const look = x => {
      x = unparen(x);
      if (x.t !== 'bin' || (x.op !== 'or' && x.op !== 'and')) return parts.push(x);
      if (x.op === 'or') look(x.l);
      look(x.r);
    };
    look(e);
    const is = x => {
      const d = this.describe(x, 0, 3);
      return Boolean(d) && /^(?:hiddenGui|coreGui|playerGui)$/i.test(d.n || '');
    };
    return parts.length > 1 && parts.every(is);
  }
  // The square root of x^2 + y^2 is a distance, of velocityX^2 + velocityY^2 a speed.
  lengthOf(e, depth) {
    const terms = this.formulas ? this.formulas.squares(e) : null;
    if (!terms || terms.length < 2) return null;
    return terms.some(t => /[vV]eloc|[sS]peed/.test((this.describe(t, 0, depth + 1) || {}).n || '')) ? 'speed' : 'distance';
  }
  // The function that tells the time when e comes straight from it, else false.
  isClock(e, depth = 0) {
    while (e.t === 'paren') e = e.e;
    if (e.t === 'call') return CLOCKS.test(this.global(e.f)) && this.global(e.f);
    if (e.t === 'method') return e.name === 'GetServerTimeNow';
    if (e.t !== 'local_' || depth > 3) return false;
    const v = this.vars.get(e.b), d = v && v.defs.length === 1 && v.defs[0]; // local now = os.time()
    return !!d && !!d.e && !d.i && this.isClock(d.e, depth + 1);
  }

  // Comparisons: isX, hasX
  condition(e, depth) {
    let { op, l, r } = e; if (l.t === 'nil' || l.t === 'str' || l.t === 'num') [l, r] = [r, l];
    const a = this.describe(l, 0, depth + 1), n = a && a.s >= 40 ? a.n : null;
    const said = this.wellKnown(op, l, r, n, depth);
    if (said) return said;
    const enumItem = /^Enum\.\w+\.(\w+)$/.exec(this.global(r));
    if (enumItem && op === '==') return D('is' + pascal(enumItem[1]), 60, 'boolean');
    if (op === '==' && r.t === 'un' && r.op === '#') { const t = this.describe(r.e, 0, depth + 1), one = t && t.n && singular(t.n); return D('isLast' + (one && t.s >= 40 ? cap(one) : ''), 58, 'boolean', ['isLast']); }
    if (r.t === 'nil') return n ? D(op === '~=' ? 'has' + cap(n) : 'isMissing' + cap(n), op === '~=' ? 60 : 44, 'boolean') : D(null, 0, 'boolean');
    if (r.t === 'str' && op === '==') { const v = words(r.v); if (v.length && v.length <= 3 && r.v.length <= 20) return D('is' + pascal(r.v), l.t === 'call' ? 40 : 56, 'boolean'); }
    if (r.t === 'true' && op === '==' || r.t === 'false' && op === '~=') return n ? D(/^(is|has|can)[A-Z]/.test(n) ? n : camel('is ' + n), 50, 'boolean') : D(null, 0, 'boolean');
    if (l.t === 'un' && l.op === '#' && r.t === 'num' && (op === '>' || op === '~=' || op === '>=')) { const t = this.describe(l.e, 0, depth + 1); if (t && t.n) return D('has' + cap(t.n), 58, 'boolean'); }
    const b = this.describe(r, 0, depth + 1), m = b && b.s >= 40 ? b.n : null;
    if (op === '==' && m) return D('is' + cap(m.replace(/^(selected|current|target)(?=[A-Z])/, x => x)), 44, 'boolean');
    if (n && r.t === 'num' && (op === '>' || op === '>=')) return D('has' + cap(n), 40, 'boolean');
    return D(null, 0, 'boolean');
  }

  // humanoid.Health > 0, coins >= price, table.find(owned, id) ~= nil
  wellKnown(op, l, r, n, depth) {
    const bit = r.t === 'num' && l.t === 'call' && /^bit(?:32)?\.band$/.test(this.global(l.f)) && l.a.length === 2 && /(?:^f|F)lags$/.test((this.describe(l.a[0], 0, depth + 1) || {}).n || '') && l.a[1];
    if (bit && this.isEntityFlags(l.a[0], depth) && /^[=~]=$/.test(op)) {
      const mask = bit.t === 'call' && /lshift$/.test(this.global(bit.f)) && bit.a.every(x => x.t === 'num') ? bit.a[0].v << bit.a[1].v : bit.t === 'num' ? bit.v : 0;
      const isSet = (r.v !== 0) === (op === '==');
      if (mask === 1) return D(isSet ? 'isOnGround' : 'isInAir', 82, 'boolean', isSet ? ['onGround'] : ['inAir']);
      if (mask === 2 || mask === 4) return D(isSet ? 'isDucking' : 'isStanding', 78, 'boolean', isSet ? ['isCrouching'] : null);
    }
    const field = fieldOf(unparen(l));
    if (/^[=~]=$/.test(op) && /^Team(?:Color)?$/.test(field || '') && fieldOf(unparen(r)) === field) {
      return op === '==' ? D('isTeammate', 80, 'boolean', ['isSameTeam']) : D('isEnemy', 80, 'boolean', ['isOnOtherTeam']);
    }
    if (n === 'health' && r.t === 'num' && r.v === 0) return D(op === '>' ? 'isAlive' : op === '<=' ? 'isDead' : null, 80, 'boolean');
    if (/^[<>]=?$/.test(op)) {
      const b = this.describe(r, 0, depth + 1), m = b && b.n, more = op[0] === '>';
      const [have, need] = more ? [n, m] : [m, n];
      if (have && need && WEALTH.test(have) && PRICE.test(need)) return D('canAfford', 80, 'boolean', ['hasEnough']);
    }
    if (r.t !== 'nil' || (op !== '~=' && op !== '==')) return null;
    if (l.t === 'call' && this.global(l.f) === 'next' && op === '==') return D('isEmpty', 60, 'boolean');
    if (l.t !== 'call' || this.global(l.f) !== 'table.find' || op !== '~=') return null;
    const list = this.describe(l.a[0], 0, depth + 1), state = list && stateOf(list.n);
    return D(state ? 'is' + state : 'isListed', state ? 70 : 52, 'boolean', ['found']);
  }

  // Engine flags of a player: entity.get_prop(player, "m_fFlags")
  isEntityFlags(e, depth = 0) {
    e = unparen(e);
    if (e.t === 'local_' && depth < 8) {
      const v = this.vars.get(e.b);
      return Boolean(v) && v.defs.length > 0 && Boolean(v.defs[0].e) && this.isEntityFlags(v.defs[0].e, depth + 1);
    }
    return e.t === 'call' && e.a.some(x => str(x) === 'm_fFlags');
  }

  concat(e, depth) {
    let first = e; while (first.t === 'bin' && first.op === '..') first = first.l;
    const s = str(first);
    if (s) {
      if (/^https?:/.test(s) || /^(?:[\w-]+\.)+(?:com|net|org|gg|io|me|xyz|dev|app)(?:\.[a-z]{2})?(?:\/|$)/.test(s)) return D('url', 70, 'string');
      if (/^rbxassetid:\/\/|^rbxthumb:/.test(s)) return D('assetId', 64, 'string');
      if (/^[A-Za-z0-9_.-]*\//.test(s)) return D('path', 50, 'string');
    }
    let last = e; while (last.t === 'bin' && last.op === '..') last = last.r;
    if (str(last) && /\.(json|txt|lua|cfg|png|wav|mp3|db|dll|log|ini|csv)$/.test(last.v)) {
      const about = /(config|setting|log|sound|image|icon|save|backup|script|cache|dat[ab])(?:s|abase)?[^/\\]*(?:[/\\][^/\\]*)?$/i.exec(last.v);
      return D('path', 62, 'string', [...(about ? [camel(about[1]) + 'Path'] : []), 'filePath', 'fileName']);
    }
    const from = s ? null : this.describe(first, 0, depth + 1), to = str(last) ? null : this.describe(last, 0, depth + 1);
    if (from && from.n && from.s >= 40 && /(?:^url|Url)$/.test(from.n)) return D('url', 62, 'string', ['fullUrl']);
    const folder = from && from.n && from.s >= 40 && /(?:^dir|Dir|[dD]irectory|[fF]older|^path|Path)$/.test(from.n);
    if (folder) return /^[/\\]$/.test(str(last) || '') && e.l === first ? D(from.n, from.s - 2, 'string', [glue(from.n, 'Path')]) : D('path', 62, 'string', ['fullPath', 'filePath']);
    if (to && to.n && to.s >= 45 && /(?:^path|Path|^fileName|FileName)$/.test(to.n)) return D('path', 62, 'string', ['fullPath', 'filePath']);
    // "Elapsed Time: " .. x
    const label = s && /^\s*([A-Za-z][A-Za-z ]{1,22}?)\s*:\s*$/.exec(s), text = label && camel(label[1]);
    if (text) return D(glue(text, 'Text'), 54, 'string', ['text']);
    return s && isSentence(s) ? D('message', 44, 'string') : D(null, 0, 'string');
  }

  // ---- tables ----
  table(e, depth) {
    const items = e.it; if (!items.length) return D(null, 0, 'table');
    if (items.length === 1 && items[0].k === null && items[0].v.t === 'vararg') return D('args', 82, 'table');
    const whole = items.length === 1 && !items[0].k && this.together(unparen(items[0].v), depth);
    if (whole) return whole;
    const named = items.filter(x => x.k && x.k.t === 'str'), listed = items.filter(x => x.k === null);
    if (listed.length === items.length) return this.list(listed.map(x => x.v), depth);
    const kind = items.length > 1 ? enumOf(items.map(x => x.k && unparen(x.k))) : null;
    if (kind) return D(plural(camel(kind)), 58, 'table'); // { [Enums.Vocations.KNIGHT] = ..., [Enums.Vocations.DRUID] = ... }: vocations
    const values = items.map(x => x.v), keys = named.map(x => x.k.v);
    if (keys.includes('__index') || keys.includes('__newindex') || keys.includes('__call') || keys.includes('__mode')) return D('metatable', 74, 'table');
    if (keys.filter(k => /^(print|pairs|ipairs|next|type|tostring|tonumber|pcall|unpack|select|error|string|table|math|_G)$/.test(k)).length >= 3) return D('env', 78, 'table');
    if (keys.includes('Url') && (keys.includes('Method') || keys.includes('Headers'))) return D('request', 76, 'table');
    if (keys.includes('embeds') || (keys.includes('content') && keys.includes('username'))) return D('payload', 72, 'table');
    if (named.length === items.length && named.length > 1) {
      if (values.every(v => v.t === 'func')) return D('helpers', 42, 'table');
      const kinds = values.filter(v => v.t !== 'nil').map(v => this.valueKind(v)); const k = kinds[0];
      const same = k && kinds.filter(x => x === k).length >= kinds.length * (k === 'values' || k === 'labels' ? 1 : 0.7);
      if (same) return D(k === 'labels' ? textsAre(values) : k, 54, 'table');
      if (values.filter(v => v.t === 'func').length * 2 >= values.length) return D('helpers', 40, 'table');
      if (kinds.filter(x => x === 'modules').length > values.length / 2) return D('modules', 54, 'table');
    }
    if (named.length === items.length && values.every(v => v.t === 'str') && textsAre(values) !== 'labels') return D(textsAre(values), 54, 'table');
    if (values.length > 1 && values.every(v => v.t === 'true' || v.t === 'false')) return D(named.length === items.length ? 'flags' : 'lookup', 36, 'table');
    return D(null, 0, 'table');
  }
  // { client.screen_size() }: all results of one call in a table, "screenSize"
  together(e, depth) {
    if (e.t !== 'call' && e.t !== 'method') return null;
    const [a, b] = [0, 1].map(i => this.describe(e, i, depth + 1)).map(d => (d && d.n && d.s >= 40 ? d.n : ''));
    const m = /^(.*?)(Width|X|[xr]|[pP]itch|1)$/.exec(a);
    if (!m || !b || !b.startsWith(m[1]) || a === b) return null;
    const what = { width: 'Size', x: /^(?:velocity|origin|coords)$/i.test(m[1]) ? '' : 'Position', r: 'Color', pitch: 'Angles', 1: 'Bounds' }[m[2].toLowerCase()];
    return D(m[1] ? m[1] + what : what[0].toLowerCase() + what.slice(1), 62, 'table');
  }

  // Tables whose values are all of one sort are named after it.
  valueKind(v) {
    if (v.t === 'method' && v.name === 'GetService') return 'services';
    if (v.t === 'call') {
      const p = this.global(v.f); if (p === 'require') return 'modules'; if (/^Color3\./.test(p)) return 'colors'; if (/^(CFrame|Vector3|vector3|vec3|vector4|vec4)(\.|$)/.test(p)) return 'positions';
      const f = this.c.callee(v); if (f) { const s = JSON.stringify([...new Set(f.acts.map(a => a.k === 'call' ? this.global(a.node.f) : a.k === 'method' ? a.node.name : ''))]); if (/"require"/.test(s)) return 'modules'; if (/"GetService"/.test(s)) return 'services'; }
    }
    if (v.t === 'method' && /^(WaitForChild|FindFirstChild)$/.test(v.name)) { const d = this.describe(v.o); return d && d.n && /remote|event|net/i.test(d.n) ? 'remotes' : 'instances'; }
    if (v.t === 'table') return 'configs'; if (v.t === 'num') return 'values'; if (v.t === 'str') return 'labels';
    return null;
  }
  // {"Rocket Fruit", "Spin Fruit"} -> fruits; {"Common", "Rare", "Epic"} -> rarities
  list(values, depth) {
    const texts = values.filter(v => v.t === 'str').map(v => v.v);
    if (texts.length === values.length) {
      for (const [n, set] of VOCABULARY) { let hit = 0; for (const t of texts) if (set.has(t.toLowerCase())) hit++; if (hit >= 2 && hit * 2 >= texts.length || (hit === texts.length && hit > 0 && set.sure)) return D(n, 74, 'table'); }
      if (texts.length >= 3) {
        const lastWord = new Map(), firstWord = new Map(); const add = (m, w) => m.set(w, (m.get(w) || 0) + 1);
        for (const t of texts) { const w = words(t); if (w.length > 1) { add(lastWord, w[w.length - 1].toLowerCase()); add(firstWord, w[0].toLowerCase()); } }
        for (const m of [lastWord, firstWord]) for (const [w, c] of m) if (c >= 3 && c * 2 > texts.length && /^[a-z]{3,}$/.test(w) && !/^(the|and|for|new|old|big|auto|get|set)$/.test(w)) return D(plural(w), 72, 'table');
      }
      const kind = textsAre(values);
      return kind === 'labels' ? D(texts.every(t => /^[A-Za-z_]\w*$/.test(t)) ? 'names' : 'labels', 30, 'table') : D(kind, 54, 'table');
    }
    if (values.length === 2 && values[0].t === 'index' && (str(values[1]) || values[1].t === 'true')) { // { menu.tab, "Main" }: a choice in the menu
      const of = this.describe(values[0], 0, depth + 1), choice = str(values[1]) && words(str(values[1])).length < 4 ? camel(str(values[1])) : null;
      if (of && of.n && of.s >= 45 && of.n.length <= 16 && (choice || values[1].t === 'true')) return D(choice ? glue(choice, cap(of.n)) : of.n + 'Condition', 46, 'table', ['condition']);
    }
    if (values.every(v => v.t === 'num')) {
      const table = values.length > 15 && CONSTANTS[values[0].v];
      if (table) return D(table, 82, 'table');
      const isColor = (values.length === 3 || values.length === 4) && values.some(v => v.v === 255) && values.every(v => v.v >= 0 && v.v <= 255 && v.v % 1 === 0);
      return isColor ? D('color', 58, 'table') : D('numbers', 30, 'table');
    }
    const records = values.every(v => v.t === 'table') ? values.map(v => v.it.map(x => str(x.k))) : [];
    if (records.length && records.every(keys => keys.includes('x') && keys.includes('y'))) return D(!this.roblox && records.some(keys => keys.length > 3) ? 'waypoints' : 'positions', 56, 'table', ['points']);
    const ds = values.slice(0, 8).map(v => this.describe(v, 0, depth + 1)); const n = ds[0] && ds[0].n;
    if (n && ds[0].s >= 45 && ds.every(d => d && d.n === n)) return D(plural(n), 60, 'table');
    const first = ds.find(d => d && d.k && d.k !== 'any'); if (first && first.k === 'vector' && ds.every(d => d && d.k === 'vector')) return D('positions', 52, 'table');
    if (values.length > 1 && values.every(v => v.t === 'func')) return D('callbacks', 45, 'table');
    if (records.length > 1) return D('entries', 34, 'table');
    return D(null, 0, 'table');
  }
}

// The first of the constants a hash function adds in its rounds
const CONSTANTS = { 1116352408: 'sha256Constants', 3614090360: 'md5Constants' };

const WEALTH = /(?:coins?|cash|money|gold|gems?|balance|currency|tokens?|points|honey|sheckles|beli|robux|credits|diamonds|bucks|leaves|bank|wallet)(?:Value|Amount|Count)?$/i;
const PRICE = /(?:price|cost)$/i;

const TRIMS = /^\^?%s[*+]\(\.-\)%s[*+]\$?$|^\^?%s[*+]$|^%s[*+]\$$/;
const SERVICE = /^(?:Players|Lighting|CoreGui|Teams|Debris|StarterGui|StarterPack|StarterPlayer|Chat|Stats|Workspace|[A-Z][A-Za-z]+(?:Service|InputManager|Storage))$/;

// The last step of require(ReplicatedStorage.Modules.GetStats) or require(folder:WaitForChild("GetStats"))
function moduleName(e) {
  e = e && unparen(e);
  return e ? fieldOf(e) || (e.t === 'method' && /^(?:WaitForChild|FindFirstChild)$/.test(e.name) ? str(e.a[0]) : null) : null;
}

// The number in a text is no text: tonumber(levelText) is the level.
function asNumber(name) {
  const bare = name.replace(/(?:[a-z0-9])(?:Text|String|Label|Input|Match)$/, x => x[0]);
  return /^(?:text|string|input|label|match|line|message|char|word|value|result)\d*$/.test(bare) ? null : bare;
}

// { Url = ..., Method = "GET" }: whatever function of an executor gets it, it sends a request.
function isRequest(e) {
  const keys = e && e.t === 'table' ? e.it.map(it => str(it.k)) : [];
  return keys.includes('Url') && (keys.length === 1 || ['Method', 'Headers', 'Body', 'Cookies'].some(k => keys.includes(k)));
}

// Is this an expression that is only true or false?
const isTest = e => {
  e = unparen(e);
  return e.t === 'true' || e.t === 'false' || (e.t === 'un' && e.op === 'not') || (e.t === 'bin' && (COMPARE.has(e.op) || ((e.op === 'and' || e.op === 'or') && isTest(e.l) && isTest(e.r))));
};
// "x and x.Health > 0": the first part only makes sure that the second can be asked.
function leadsTo(l, r) {
  l = unparen(l);
  if (l.t === 'bin' && l.op === 'and') return leadsTo(l.l, r) && leadsTo(l.r, r);
  if (l.t === 'bin' && l.op === '~=' && l.r.t === 'nil') l = unparen(l.l);
  if (l.t !== 'local_' && l.t !== 'index' && l.t !== 'global') return false;
  let found = false;
  const look = x => {
    if (samePath(x, l)) found = true;
    if (!found) eachSub(x, look);
  };
  look(r);
  return found;
}
const samePath = (a, b) => a.t === b.t && (a.t === 'local_' ? a.b === b.b : a.t === 'global' ? a.v === b.v
  : a.t === 'index' && a.k.t === 'str' && b.k.t === 'str' && a.k.v === b.k.v && samePath(a.o, b.o));

// Functions named after an action: their result has no name of its own.
const DOES = new RegExp('^(?:Fire|Set|Update|Run|Start|Stop|Do|Handle|Process|Call|Invoke|Send|Play|Toggle|Enable|Disable|Remove|Delete|Clear|Reset|' +
  'Apply|On|Notify|Fly|Move|Walk|Go|Teleport|Tween|Equip|Unequip|Claim|Release|Use|Attack|Collect|Sell|Buy|Place|Drop|Pick|Press|Click|Wait|Sleep|' +
  'Refresh|Reload|Sync|Switch|Change|Increase|Decrease|Give|Take|Hatch|Swap|Shuffle|Sort|Merge|Filter|Execute|Perform|Enter|Exit|Kill|Heal|Dash|Jump|Shoot|' +
  'Validate|Verify|Scroll|Animate|Fade|Trigger|Retry|Pause|Resume|Cancel|Finish|Complete|End|Begin|Try|Check|Lerp|Round|Clamp|Map|Format|Convert|Abbreviate|Translate|Save|Store|Add|Insert|Push|Pop|Destroy|Close|Open|Hide|Show|Print|Log|Kick|Join|Leave|Connect|Disconnect|Bind|Hook)(?![a-z])');

const set = (s, sure) => { const r = new Set(s.split('|')); r.sure = !!sure; return r; };
const VOCABULARY = [
  ['rarities', set('common|uncommon|rare|epic|legendary|mythic|mythical|divine|secret|exotic|ethereal|celestial|godly|exclusive|prismatic|transcendent|brainrot god', true)],
  ['bodyParts', set('head|torso|uppertorso|lowertorso|humanoidrootpart|left arm|right arm|left leg|right leg|leftupperarm|rightupperarm|leftlowerarm|rightlowerarm|lefthand|righthand|leftfoot|rightfoot|leftupperleg|rightupperleg|leftlowerleg|rightlowerleg')],
  ['weekdays', set('monday|tuesday|wednesday|thursday|friday|saturday|sunday')],
  ['months', set('january|february|march|april|may|june|july|august|september|october|november|december')],
  ['directions', set('north|south|east|west|up|down|left|right|forward|backward|front|back')],
  ['colorNames', set('red|green|blue|yellow|orange|purple|pink|black|white|cyan|magenta|gray|grey|brown')],
  ['weathers', set('clear|rain|snow|fog|storm|thunderstorm|blizzard|sunny|cloudy|xmas|extrasunny|clouds|overcast|thunder|clearing|neutral|smog|foggy|halloween')],
];

// The word in front of the i-th capture of a pattern: "You see (.-) %(Level (%d+)%)" -> null, "level"; behind a number: "(%d+) Coins" -> "coins"
function labelBefore(pattern, i) {
  const parts = pattern.replace(/%\(|%\)/g, ' ').split('(');
  const unit = i + 1 < parts.length && /^%d[+*-]?\)(?:\s|%s[*+-]?)+([A-Za-z]{3,})/.exec(parts[i + 1]);
  if (unit) return camel(unit[1]);
  const m = i + 1 < parts.length && /(?:^|[^%\w])([A-Za-z]{3,})\s*[:=]?\s*$/.exec(parts[i + 1].startsWith('%d') ? parts[i].replace(/%[.\-*+]/g, ' ') : '');
  return m ? camel(m[1]) : null;
}

// The word the keys X.Kind.A, X.Kind.B, ... have in common: "Kind"
function enumOf(keys) {
  const owners = keys.map(k => (k && k.t === 'index' && str(k.k) && unparen(k.o).t === 'index' ? str(unparen(k.o).k) : null));
  return owners[0] && /^[A-Z]/.test(owners[0]) && owners.every(o => o === owners[0]) ? owners[0] : null;
}

const AXIS = /^[xyz]$/i;
const fieldName = e => (unparen(e).t === 'index' && str(unparen(e).k)) || '';
// "Failed to load the settings": four words or more
const isSentence = s => s.length >= 16 && !/^[%<{[]/.test(s) && s.trim().split(/\s+/).filter(w => /^[^\s%]*\p{L}{2,}/u.test(w)).length >= 4;

const STATE = new RegExp('^(owned|selected|unlocked|equipped|blocked|allowed|ignored|friend|enabled|active|completed|favou?rite|locked|saved|collected|claimed|' +
  'visited|seen|known|used|hidden|banned|excluded|protected|registered|opened|targeted|trusted|muted|purchased|discovered|processed|whitelist|blacklist)(?:s|ed)?(?![a-z])', 'i');
/** "ownedPets" -> "Owned": what is true for everything in the list */
function stateOf(name) {
  const m = STATE.exec(name || '');
  return m ? cap(m[1].toLowerCase()) + (/list$/i.test(m[1]) ? 'ed' : '') : null;
}

// Addresses, sentences or single words?
function textsAre(values) {
  const texts = values.filter(v => v.t === 'str').map(v => v.v);
  if (!texts.length) return 'labels';
  if (texts.every(t => /^https?:/.test(t))) return texts.every(t => /webhook/i.test(t)) ? 'webhooks' : 'urls';
  if (texts.every(t => /\?/.test(t) && /[\\/.]\w+$/.test(t))) return 'patterns'; // "lua/?.lua" for package.path
  if (texts.every(t => /^[\w .:-]*[\\/][\w ./\\:-]*$/.test(t))) return 'paths';
  return texts.filter(t => t.split(/\s+/).length >= 4).length * 2 > texts.length ? 'messages' : 'labels';
}
// i, i: the same variable or number twice
function isOne(a, b) {
  a = unparen(a);
  b = unparen(b);
  return a.t === b.t && (a.t === 'local_' ? a.b === b.b : a.t === 'num' && a.v === b.v);
}

// Title text of a UI element without tags, icons and trailing notes: "Auto Farm [BETA]" -> "Auto Farm"
function clean(s) { const t = s.replace(/<[^>]*>/g, ' ').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^\x20-\x7e]/g, ' ').trim(); return words(t).length ? t : null; }

function kindByPath(p) {
  if (/^string\.(byte|len|find)$/.test(p)) return 'number'; if (/^string\.|^table\.concat$|^os\.(date|getenv)$/.test(p)) return 'string';
  if (/^math\.|^bit32\.|^bit\.|^os\.(time|clock)$|^tick$|^time$/.test(p)) return 'number'; if (/^(Vector3|Vector2|CFrame|vector|vector3)\./.test(p)) return 'vector';
  if (/^(table\.(create|clone|pack)|getconnections|getgc|setmetatable)$/.test(p)) return 'table'; return null;
}
function kindByName(n) {
  if (!n) return 'any'; if (/^(is|has|can|should|was|does)[A-Z]|[Ee]nabled$|[Vv]isible$/.test(n)) return 'boolean';
  if (/([Nn]ame|[Tt]ext|[Tt]itle|[Mm]essage|[Uu]rl|[Ll]abelText|[Dd]escription)$/.test(n)) return 'string';
  if (/([Cc]ount|[Ss]peed|[Hh]ealth|[Dd]istance|[Aa]mount|[Ii]ndex|[Ss]ize|[Tt]ime|[Pp]rice|[Ll]evel|Id|[Tt]ransparency)$/.test(n)) return 'number';
  return isPlural(n) ? 'table' : 'any';
}

/** What a text says about the value written behind it: "Level: " -> level, "Failed to open file > " -> file */
function labelled(text) {
  const m = /(?:^|[^\p{L}\w])(\p{L}[\w]{2,})[%)\]]*\s*(?::|=|>|->|\()\s*["'(\[]?$/u.exec(text), word = m && /^[A-Za-z]\w*$/.test(m[1]) ? m[1] : null;
  return word && !NO_LABEL.test(word) ? camel(word) : null;
}
const NO_LABEL = /(?:ed|ing)$|^(?:error|warning|info|debug|note|usage|result|value|with|from|for|the|and|this|that|here|now|please|more|only|failure|success|invalid|unknown|data|text|got)$/i;

module.exports = { Describer, D, GENERIC, REQUEST, labelled, stateOf, clean, str, has, kindByName, globalPath };

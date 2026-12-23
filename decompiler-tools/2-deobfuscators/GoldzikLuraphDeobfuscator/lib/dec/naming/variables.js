'use strict';
// Name candidates for one variable: from the values it gets, from what is done with it, from the calls it takes part in.
const { D, GENERIC, str, has, kindByName, labelled } = require('./describe');
const { ACTION, words, camel, pascal, singular, plural, glue, cap, prefixed } = require('./words');
const RBX = require('./roblox'), FX = require('./fivem'), STD = require('./stdlib'), CS = require('./csgo'), BOT = require('./bot');
const { known } = require('./known');
const { sortOf } = require('./sorts');
const { fieldOf, TEXT_METHODS } = require('./nodes');
const { eachSub, eachExpr } = require('../scope');
const HOSTS = [CS, BOT, FX];

const { unparen, isTrue, refers } = require('./nodes');

// t[#t + 1] = x, the key is k and the variable of t is b
function isAppend(k, b) {
  k = unparen(k);
  if (k.t !== 'bin' || k.op !== '+' || k.r.t !== 'num' || k.r.v !== 1) return false;
  const length = unparen(k.l), list = length.t === 'un' && length.op === '#' && unparen(length.e);
  return !!list && list.t === 'local_' && list.b === b;
}

// Words that say little about a thing: any better idea wins against them.
const VAGUE = new Set(['child', 'object', 'instance', 'value', 'item', 'entry', 'thing', 'element', 'content', 'list', 'argument', 'number']);

const EMPTY_WORD = /^(?:is|are|was|has|can|the|of|to|by|at|be)$/; // table.is, options.by

// Collects candidates; several sources for the same name support each other.
class Votes {
  constructor() { this.m = new Map(); }
  add(name, s, alt) {
    if (!name || s <= 0 || EMPTY_WORD.test(name)) return;
    if (s > 52 && VAGUE.has(name)) s = 52;
    const o = this.m.get(name);
    if (!o) this.m.set(name, { s, n: 1, alt: alt || null }); else { o.n++; if (s > o.s) o.s = s; if (alt && !o.alt) o.alt = alt; }
  }
  /** A name that is known for sure, even when it says little: the list of shuffle(list). */
  sure(name, s, alt) { this.m.set(name, { s, n: 1, alt: alt || null }); }
  addAll(d, factor = 1, cut = 100) { if (d && d.n) this.add(d.n, Math.min(d.s * factor, cut), d.alt); }
  /** The best name that isWrong(name) does not reject. */
  best(isWrong = () => false) {
    let r = null, top = 0;
    for (const [name, o] of this.m) { if (isWrong(name)) continue; const s = o.s + Math.min(6, 2 * (o.n - 1)); if (s > top) { top = s; r = { n: name, s, alt: o.alt }; } }
    if (r) { // other good candidates are the first choice when the name is taken
      const rest = [...this.m].filter(([k, o]) => k !== r.n && o.s >= Math.max(50, r.s - 22)).sort((a, b) => b[1].s - a[1].s).map(x => x[0]);
      const all = (r.alt || []).concat(rest).filter(name => !isWrong(name)), vague = name => VAGUE.has(name);
      r.alt = [...all.filter(x => !vague(x)), ...all.filter(vague)].slice(0, 5); // duration is more than value
    }
    return r;
  }
}

// ---- parameters by the place where the function is used ---------------------------------------------------------------

// Every place a function is handed to: where it is written, or where the variable holding it is passed on.
function contexts(f) {
  if (f.ctx) return f.ctx;
  const r = [{ r: f.role, p: f.p, x: f.x, s: f.stat }];
  if (f.v) for (const u of f.v.uses) if (u.r === 'arg' || u.r === 'item' || u.r === 'assign') r.push(u);
  return f.ctx = r;
}

const HANDLER_METHODS = new Set(['Connect', 'connect', 'Once', 'ConnectParallel', 'connectParallel']);

const WRAPS = /^(?:newcclosure|newlclosure|clonefunction|LPH_NO_VIRTUALIZE|LPH_JIT(?:_MAX)?|LPH_NO_UPVALUES)$/;

/** The signal a function handed to a call listens to: signal:Connect(f), or library:AddConnection(signal, f) with a signal of the engine. */
function signalFor({ r, p, x }) {
  if (r !== 'arg') return null;
  if (p.t === 'method' && HANDLER_METHODS.has(p.name)) return unparen(p.o);
  const e = x > 0 ? unparen(p.a[x - 1]) : null;
  return e && has(RBX.SIGNALS, fieldOf(e) || '') ? e : null;
}

// Parameter names a context dictates: ['player'], or null when it says nothing.
function paramsFrom(n, c, f) {
  const { r, p, x } = c, signal = signalFor(c);
  if (r === 'arg') {
    const path = p.t === 'call' ? n.global(p.f) : '';
    for (const host of HOSTS) { const names = host.params(n, path, p, x, f); if (names) return names; }
  }
  if (signal) return signalParams(n, signal, f);
  if (r === 'arg' && p.t === 'method') {
    if (n.roblox && has(RBX.CALLBACK_ARGS, p.name)) return RBX.CALLBACK_ARGS[p.name];
    if (p.name === 'gsub') return x === 1 ? patternParams(str(p.a[0]), f) : null;
    const ui = n.roblox && uiParams(p.name, f); if (ui) return ui;
    if (has(FX.CALLBACKS, p.name)) return FX.CALLBACKS[p.name];
    if (/^(OnChanged|onChanged|OnClick|SetCallback)$/.test(p.name)) { const d = n.describe(p.o); const m = d && d.n && /(Toggle|Slider|Dropdown|Input|Keybind|ColorPicker)$/.exec(d.n); return [m ? RBX.UI_VALUE[m[1]] : 'value']; }
    return relayed(n, p, x, f);
  }
  if (r === 'arg' && p.t === 'call') {
    const path = n.global(p.f), last = path.slice(path.lastIndexOf('.') + 1);
    if (path === 'string.gsub') return x === 2 ? patternParams(str(p.a[1]), f) : null;
    if (path === 'xpcall') return x === 1 ? ['err'] : null;
    if (has(STD.CALLBACKS, path)) return STD.CALLBACKS[path];
    if (path === 'hookmetamethod') return STD.METAMETHODS[str(p.a[1])] || null;
    if (WRAPS.test(path)) { // mt.__index = newcclosure(function(self, key) ... end)
      const outer = n.c.placeOf.get(p);
      return outer ? paramsFrom(n, outer, f) : null;
    }
    if (/^(RegisterNetEvent|RegisterServerEvent|AddEventHandler|RegisterClientEvent)$/.test(path) && x === 1) return eventParams(n, str(p.a[0]), f);
    if (path === 'pcall') return null;
    if (has(FX.CALLBACKS, last)) return FX.CALLBACKS[last];
    return relayed(n, p, x, f);
  }
  if (r === 'item' && x.k && x.k.t === 'str') {
    const key = x.k.v;
    if (has(STD.METAMETHODS, key)) return STD.METAMETHODS[key];
    if (RBX.UI_CALLBACK_KEYS.test(key)) return [uiValue(n, p) || (f.params.length === 1 ? 'value' : null)];
    if (has(FX.FIELDS, key)) return FX.FIELDS[key];
    if (key === 'OnIncomingMessage') return ['message'];
  }
  if (r === 'assign' && x && x.t === 'index' && x.k.t === 'str') {
    const key = x.k.v, path = n.c.path(x) || '';
    if (/^Glove\.\w+$/.test(path) && has(STD.LOVE, key)) return STD.LOVE[key];
    if (has(STD.METAMETHODS, key)) return STD.METAMETHODS[key];
    if (has(RBX.CALLBACK_ARGS, key)) return RBX.CALLBACK_ARGS[key];
    if (has(RBX.SIGNALS, key) && /^On|Process/.test(key)) return RBX.SIGNALS[key];
  }
  return null;
}

function signalParams(n, o, f) {
  while (o.t === 'paren') o = o.e;
  const path = n.c.path(o), key = path && path.includes('.') ? path.slice(path.lastIndexOf('.') + 1) : o.t === 'index' && o.k.t === 'str' ? o.k.v : null;
  if (o.t === 'method') return /^GetInstance(Added|Removed)Signal$/.test(o.name) ? [str(o.a[0]) && camel(str(o.a[0])) || 'instance'] : null;
  if (!key) return null;
  if (has(RBX.SIGNALS, key)) {
    // the service signal passes the prompt first, a prompt's own signal does not
    if (/^PromptButton|^PromptShown|^PromptHidden/.test(key) && o.t === 'index') { const d = n.describe(o.o); if (d && d.n && /prompt$/i.test(d.n)) return key === 'PromptShown' ? ['inputType'] : ['player']; }
    return RBX.SIGNALS[key];
  }
  if (key === 'OnClientEvent' && f.params.length === 1 && o.t === 'index') { const d = n.describe(o.o); const m = d && d.n && /^(?:update|set|sync|receive|on|new|changed?)([A-Z]\w*?)(?:Remote|Event)?$/.exec(d.n); if (m) return [camel(m[1])]; }
  return null;
}

function eventParams(n, name, f) {
  if (!name) return null;
  if (has(FX.EVENTS, name)) { const e = FX.EVENTS[name]; return name === 'esx:playerLoaded' && f.params.length > 1 && n.server ? ['playerId', 'xPlayer'] : e; }
  return null;
}

function patternParams(p, f) {
  if (!p) return ['match'];
  const captures = (p.replace(/%./g, '').match(/\(/g) || []).length;
  if (captures === 2 && f.params.length === 2) return ['key', 'value'];
  for (const [re, name] of STD.PATTERNS) if (re.test(p)) return [name];
  return captures > 1 ? null : ['match'];
}

function uiParams(name) { const m = RBX.UI_ELEMENT.exec(name); if (!m) return null; const v = RBX.UI_VALUE[RBX.UI_NOUN[m[1]] || m[1]]; return v ? [v] : null; }
// { Name = "Auto Farm", Callback = f } as an argument of tab:CreateToggle(...)
function uiValue(n, table) { const e = n.uiTables.get(table); if (!e) return null; const m = RBX.UI_ELEMENT.exec(e.name); return m ? RBX.UI_VALUE[RBX.UI_NOUN[m[1]] || m[1]] : null; }

// forEachPlayer(function(arg) ... end): the called function gives its callback named values
function relayed(n, call, i, f) {
  const target = n.c.callee(call); if (!target || target === f) return null;
  const p = target.params[i + (call.t === 'method' ? 1 : 0)]; if (!p) return null;
  const use = p.uses.find(u => u.r === 'call'); if (!use) return null;
  return use.p.a.map(a => { const d = n.describe(a); return d && d.n && d.s >= 45 ? d.n : null; });
}

// ---- uses ------------------------------------------------------------------------------------------------------------

// What an object is, judged by the members used on it.
function ownerVotes(n, v, c) {
  const built = v.defs.some(d => d.e && d.e.t === 'table'); // a table made here is no engine object, whatever its fields are called
  const sum = new Map(), hits = new Map(), kinds = new Set(); let isa = 0, unknown = 0;
  const add = (member, w) => { const l = has(RBX.MEMBERS, member) ? RBX.MEMBERS[member] : null; if (l) for (const [o, x] of l) if (x) { sum.set(o, (sum.get(o) || 0) + x * w); hits.set(o, (hits.get(o) || 0) + 1); }
    if (!l && /^[A-Z]/.test(member) && !COMMON.test(member)) unknown++; if (n.fivem && has(FX.MEMBERS, member)) for (const [o, x] of FX.MEMBERS[member]) sum.set(o, (sum.get(o) || 0) + x); };
  const seen = new Set();
  for (const u of v.uses) {
    let m = null;
    if (u.r === 'field') m = u.x; else if (u.r === 'setfield') m = u.x.name;
    else if (u.r === 'method') {
      const a = str(u.p.a[0]); m = ':' + u.x;
      if (a && /^(FindFirstChild|WaitForChild)$/.test(u.x)) m = 'child:' + a; else if (a && /^FindFirstChild(OfClass|WhichIsA)$/.test(u.x)) m = 'class:' + a;
      else if (u.x === 'IsA' && a && !kinds.has(a)) { kinds.add(a); isa++; }
    }
    if (m && !seen.has(m)) { seen.add(m); add(m, 1); }
  }
  let best = null, top = 0; for (const [o, s] of sum) if (s > top) { top = s; best = o; }
  if (built) return 0;
  if (!n.roblox && seen.size && [...seen].every(m => /^:(?:set(?:Text|Pos|Color|FontSize|Size|ItemId|Opacity|Callback|Draggable|HorizontalAlignment|VerticalAlignment)|getPos|getText|show|hide|destroy)$/.test(m)) && [...seen].some(m => /^:set(?:Text|FontSize|ItemId)$/.test(m))) c.add('hud', 60, ['label']);
  if (best && top >= 3 && unknown <= 1 + 2 * hits.get(best)) c.add(best, Math.min(80, 50 + 5 * top));
  uiObject(seen, c);
  if (isa === 1) { const k = [...kinds][0]; const name = { BasePart: 'part', GuiObject: 'guiObject', Model: 'model' }[k] || (has(RBX.CLASSES, k) ? RBX.CLASSES[k] : camel(k)); c.add(name, top >= 3 ? 48 : 63); }
  if (isa > 1) c.add('object', 46);
  return top;
}

const COMMON = /^(Name|Parent|ClassName|Value|Position|Size|CFrame|Visible|Enabled|Text|Destroy)$/;

// Objects of UI libraries: the library makes windows, a window tabs, a tab sections and elements.
function uiObject(members, c) {
  // the add-ons of Fluent and Linoria
  if ([':SetIgnoreIndexes', ':IgnoreThemeSettings', ':BuildConfigSection', ':LoadAutoloadConfig'].some(m => members.has(m))) return void c.add('SaveManager', 88);
  if (members.has(':BuildInterfaceSection')) return void c.add('InterfaceManager', 88);
  if (members.has(':ApplyToTab') || members.has(':ApplyTheme')) return void c.add('ThemeManager', 88);
  let window = 0, tab = 0, section = 0, element = 0;
  for (const m of members) {
    if (/^:(Create|Make|Add)(Window|Lib)$/.test(m)) window++;
    else if (/^:(Create|Make|Add|New)Tab$/.test(m)) tab++;
    else if (/^:(Create|Make|Add|New)(Section|LeftGroupbox|RightGroupbox|Groupbox)$/.test(m)) section++;
    else if (/^:(Create|Make|Add|New)(Toggle|Button|Slider|Dropdown|Input|Textbox|Keybind|Label|Paragraph|ColorPicker|Colorpicker)$/.test(m)) element++;
  }
  if (window) c.add('Library', 86, ['UILibrary']);
  else if (tab) c.add('Window', 80);
  else if (section) c.add('tab', 62);
  else if (element) c.add('section', 56, ['tab']);
}


// "Level: " .. v
function behindLabel(e, side, c) {
  let before = side === 'r' ? unparen(e.l) : null;
  while (before && before.t === 'bin' && before.op === '..') before = unparen(before.r);
  if (/^%0?\.$/.test(str(before) || '') || (side === 'l' && str(unparen(e.r)) === 'f')) c.add('decimals', 72, ['places']); // "%." .. decimals .. "f"
  const label = before && str(before) ? (/rbxassetid:\/\/$|[?&]id=$/.test(str(before)) ? 'assetId' : labelled(str(before))) : null;
  if (label) c.add(label === 'file' ? 'fileName' : label, 54);
}

// url .. v, directory .. "/" .. v
function behindFolder(n, e, side, c) {
  if (side !== 'r') return;
  let before = unparen(e.l);
  while (before.t === 'bin' && before.op === '..') before = unparen(/^[/\\]$/.test(str(before.r) || '') ? before.l : before.r);
  const d = before.t === 'str' ? null : n.describe(before);
  if (d && d.n && d.s >= 45 && /(?:^url|Url)$/.test(d.n)) c.add('path', 56, ['endpoint']);
  else if (d && d.n && d.s >= 45 && /(?:^dir|[dD]irectory|[fF]older|DirectoryPath)$/.test(d.n)) c.add('fileName', 56, ['path']);
}

// f(path, defaults) with the same fields as "defaults": the settings of the user
function likeArgument(n, v, c) {
  const d = v.defs.length === 1 && v.role === 'local' && v.defs[0].e && !v.defs[0].i ? unparen(v.defs[0].e) : null;
  if (!d || (d.t !== 'call' && d.t !== 'method')) return;
  const fields = new Set(v.uses.filter(u => u.r === 'field').map(u => u.x));
  if (fields.size < 2) return;
  for (const a of d.a) {
    const w = a.t === 'local_' ? n.vars.get(a.b) : null, table = w && w.defs[0] && w.defs[0].e && unparen(w.defs[0].e);
    if (!table || table.t !== 'table' || !w.name || w.score < 40) continue;
    const own = new Set(table.it.map(it => str(it.k)).concat(w.uses.filter(u => u.r === 'setfield').map(u => u.x.name)));
    if ([...fields].every(key => own.has(key))) c.add(w.name, 62, ['saved' + cap(w.name), 'loaded' + cap(w.name)]);
  }
}

// if v.walk == nil then v.walk = true end, more than once: the options of a function with their defaults
function hasDefaults(v) {
  const asked = new Set(v.uses.filter(u => u.r === 'field' && u.p && u.p.t === 'index').map(u => u.x));
  const given = v.uses.filter(u => u.r === 'setfield' && asked.has(u.x.name) && u.x.v && /^(?:true|false|num|str|table)$/.test(unparen(u.x.v).t));
  return new Set(given.map(u => u.x.name)).size > 1;
}

const STEPS = /^\(?\[\^(?:%?\.|\/|\\)\]\+\)?$/; // "[^%.]+": the steps of a path like "window.width"
const isParameter = (n, f, e) => { e = unparen(e); return Boolean(e) && e.t === 'local_' && f.params.some(p => p.b === e.b); };

// "%." .. decimals .. "f"
const joined = e => (unparen(e).t === 'bin' && unparen(e).op === '..' ? [...joined(unparen(e).l), ...joined(unparen(e).r)] : [unparen(e)]);
const isRounding = e => {
  const parts = joined(e);
  return parts.length === 3 && /^%0?\.$/.test(str(parts[0]) || '') && str(parts[2]) === 'f';
};

// "%.2f":format(number)
function formatted(c, format, i) {
  const kinds = format === null ? [] : format.replace(/%%/g, '').match(/%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z]/g) || [];
  if (kinds[i] && /[dfgixXeE]$/.test(kinds[i])) c.add('number', 44, ['value']);
}

// Is the first value of the variable "given or something"?
function isDefaultOf(v, given) {
  const e = v.defs[0] && unparen(v.defs[0].e);
  return Boolean(e) && e.t === 'bin' && e.op === 'or' && refers(unparen(e.l), given.b);
}

// function(request) ... request.Url ... request.Method end
function isRequested(v) {
  const fields = new Set(v.uses.filter(u => u.r === 'field').map(u => u.x.toLowerCase()));
  return fields.has('url') && (fields.size === 1 || ['method', 'headers', 'body'].some(key => fields.has(key)));
}

// Everything a variable is used for says something about it.
function fromUses(n, v, c, isParam) {
  let calls = 0, conds = 0, numeric = 0, text = 0, listy = 0, others = 0, keyed = 0, fields = 0;
  ownerVotes(n, v, c);
  for (const u of v.uses) {
    const { r, p, x } = u;
    switch (r) {
      case 'arg': argument(n, v, c, p, x, u.s); break;
      case 'assign': if (x && x.t === 'index' && x.k.t === 'str') { const a = camel(x.k.v); if (a) c.add(a, a === 'parent' && v.role === 'local' ? 45 : GENERIC.has(a) ? a === 'value' ? 50 : 62 : 72); } else if (x && x.t === 'local_') { const o = n.vars.get(x.b); if (o && o !== v && o.name && o.score >= 50) c.add(o.name, Math.min(o.score - 14, 60)); }
        else if (x && x.t === 'global' && isParam) c.add('value', 46, ['newValue']); // function(value) setting = value end
        else if (x && x.t === 'index' && isParam && isParameter(n, v.F, x.k) && !v.uses.some(o => /^(?:field|setfield|method)$/.test(o.r))) c.add('value', 48, ['newValue']); // function(key, value) t[key] = value end
        break;
      case 'init':
        if (x && x !== v && x.name && x.score >= 46 && x.defs.length === 1) c.add(x.name, 40);
        else if (isParam && x && x !== v && x.role === 'local' && isDefaultOf(x, v)) { // local callback = given or function() end
          if (x.name) c.add(x.name, 29);
          else if (!v.kind || v.kind === 'any') v.kind = x.kind;
        }
        if (x && x.extreme === 'min' && /[dD]istance$/.test(x.name || '')) c.add('maxDistance', 58, ['range', 'radius']); // local closestDistance = maxDistance
        break;
      case 'item': {
        const column = !x.k && n.columns.has(p) && n.columns.get(p)[p.it.filter(y => !y.k).indexOf(x)], a = column ? camel(column) : x.k && x.k.t === 'str' ? camel(x.k.v) : null;
        if (a) c.add(a, a === 'url' ? 78 : a === 'parent' && v.role === 'local' ? 44 : GENERIC.has(a) ? a === 'value' ? 46 : 58 : 66);
        break;
      }
      case 'bin': operand(n, v, c, p, x, u); if (/^[-+*/%^]$/.test(p.op) || p.op === '//') numeric++; else if (p.op === '..') { text++; behindLabel(p, x, c); behindFolder(n, p, x, c); } else if (p.op !== '==' && p.op !== '~=') numeric++; break;
      case 'un': if (x === '#') listy++; else numeric++; break;
      case 'call': calls++; break;
      case 'method': if (TEXT_METHODS.test(x)) text++; else others++; if (x === 'gmatch' && isParam && STEPS.test(str(p.a[0]) || '')) c.add('path', 56, ['keyPath']); break;
      case 'field': case 'setfield':
        others++;
        fields++;
        if (r === 'field' && (x === 'Unit' || x === 'Magnitude')) c.add('offset', 50, ['delta', 'direction']); // asking for the length of a position makes no sense
        break;
      case 'idx': keyed++; listy++; break;
      case 'setidx': keyed++; listy++; if (x.v && isAppend(x.k, v.b)) listOf(n, v, c, x.v); break;
      case 'key': key(n, v, c, x); break;
      case 'iter': listy++; iterated(n, c, p); break;
      case 'cond': conds++; break;
      case 'for': numeric++; c.add(x === 'b' ? 'count' : x === 'a' ? 'startIndex' : 'step', x === 'b' ? 46 : 52); break;
      case 'ret': returned(n, v, c, u); break;
    }
  }
  likeArgument(n, v, c);
  if (v.role === 'local') constantRole(v, c);
  if (isParam && isRequested(v)) c.add('request', 60, ['options']);
  const first = v.defs.length === 1 && v.defs[0].e ? unparen(v.defs[0].e) : null, orEmpty = first && first.t === 'bin' && first.op === 'or' && unparen(first.r).t === 'table' && unparen(first.l).t === 'local_';
  if ((orEmpty || (isParam && !first)) && hasDefaults(v)) c.add('options', 60, ['opts', 'settings']); // local options = given or {}
  const caps = new Set(v.uses.filter(u => (u.r === 'field' && /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(u.x))).map(u => u.x)).size;
  if (caps > 1 && !v.defs.length) c.add('config', 56, ['settings']); // config.START_STOP_KEY
  const compared = new Set(v.uses.filter(u => u.r === 'bin' && /^[=~]=$/.test(u.p.op)).map(u => str(unparen(u.x === 'l' ? u.p.r : u.p.l))));
  if (compared.size > 1 && [...compared].every(t => /^(?:[-+*/%^]|\/\/|\.\.)$/.test(t || ''))) c.add('operator', 66, ['operation']);
  if (isParam && compared.size > 1 && !compared.has(null)) c.add([...compared].every(t => ACTION.test(t) || /^(?:increase|decrease|increment|decrement|up|down|next|previous|hire|promote|demote|invite)$/i.test(t)) ? 'action' : 'mode', 44);
  if (calls && !others) { if (isParam || !v.fn) c.add('callback', isParam ? 62 : 45); if (!v.kind || v.kind === 'any') v.kind = 'function'; }
  if (!n.roblox && (v.role === 'param' ? !v.defs.length : v.defs.some(d => d.e && /^(?:call|method)$/.test(unparen(d.e).t))) && ['x', 'y'].every(axis => v.uses.some(u => u.r === 'field' && u.x === axis))) c.add(n.fivem ? 'coords' : 'position', 52, ['position']);
  if (!v.kind || v.kind === 'any') v.kind = text && !numeric ? 'string' : numeric && !text && !others ? 'number' : listy && !others ? 'table' : conds && !others && !calls && !numeric && !text && v.uses.length === conds ? 'boolean' : v.kind || 'any';
  if (v.kind === 'string') c.add('text', 34); if (fields && !listy && (v.kind === 'table' || (fields > 1 && v.kind === 'any'))) c.add('data', 30, ['info', 'details', 'record']); else if (v.kind === 'table') c.add('list', 30); if (keyed && v.kind === 'table') c.add('entries', 29);
}

// v is passed as argument i of a call
function argument(n, v, c, call, i, s) {
  if (call.t === 'method') {
    let a = call.name === 'write' && call.a.length > 1 ? ['path', 'contents'][i] : undefined; // files:write(path, contents)
    if (call.name === 'find' && i === 0 && isTrue(unparen(call.a[2]))) return void c.add('word', 58, ['keyword', 'pattern']); // text:find(word, 1, true)
    if (!a) for (const t of [n.roblox ? RBX.METHOD_ARGS : BOT.METHOD_ARGS, STD.METHOD_ARGS]) if (has(t, call.name)) { a = t[call.name][i]; break; }
    if (!a && !n.roblox) a = CS.argument('', call, i) || FX.argument('', call, i, n);
    if (a) c.add(a, /^(callback|state|key|data|index|pattern|value|item)$/.test(a) ? 58 : a === 'condition' ? 42 : 70);
    if (i === 0 && /^(FindFirstChild|WaitForChild)$/.test(call.name) && /^backpack$/i.test((n.describe(call.o) || {}).n || '')) c.add('toolName', 78, ['itemName']);
    if (i === 0 && /^(FindFirstChild|WaitForChild|FindFirstAncestor)$/.test(call.name)) { // remote = folder:FindFirstChild(v)
      const found = n.c.valueOf.get(call), name = found && found.name;
      if (name && found.score > 52 && !VAGUE.has(name) && !/Name$/.test(name)) c.add(name + 'Name', 74);
    }
    const element = n.roblox && v.kind === 'table' && RBX.UI_ELEMENT.exec(call.name);
    if (element && v.defs.length === 1 && v.defs[0].e && v.defs[0].e.t === 'table') c.add(glue(camel(RBX.UI_NOUN[element[1]] || element[1]), 'Options'), 62, ['options', 'config']);
    if (call.name === 'Create' && i === 0) c.add('object', 50); if (call.name === 'Create' && i === 1) c.add('tweenInfo', 70); if (call.name === 'Create' && i === 2) c.add('goal', 66);
    if (/^(FireServer|InvokeServer|Fire|FireClient)$/.test(call.name)) remoteArgument(n, c, call, i);
  } else {
    const path = n.global(call.f);
    if (path === 'table.insert' || path === 'table.remove') { if (i === 0) { v.kind = 'table'; if (call.a.length > 1 && path === 'table.insert') listOf(n, v, c, call.a[call.a.length - 1]); } else if (!sortOf(n, s)) { const d = n.describe(call.a[0]); const one = d && d.n && singular(d.n); if (one && d.s >= 45) c.add(one, 60); else if (i === call.a.length - 1) c.add('item', 34); else c.add('index', 60); } return; }
    if (path === 'table.find' && i === 0 && call.a[1]) { // table.find(keys, settings.Key), table.find(enemyNames, enemy.Name)
      const d = n.describe(call.a[1]), one = d && (d.n === 'name' && d.alt ? d.alt[0] : d.n);
      const many = one && d.s >= 45 && !VAGUE.has(one) && !/^(?:result|random\w*|v)$|^(?:is|has)[A-Z]/.test(one) ? plural(one) : null;
      v.kind = 'table';
      return void c.add(many || 'list', many ? 58 : 30);
    }
    if (path === 'pairs' || path === 'ipairs' || path === 'next') { v.kind = v.kind && v.kind !== 'any' ? v.kind : 'table'; return; }
    if (path === 'type' || path === 'typeof' || path === 'print' || path === 'tostring' || path === 'warn') { c.add('value', 26); return; }
    if (/^(?:table\.)?unpack$/.test(path) && i === 0 && s && passesOn(n, s, call)) return void c.add('args', 66);
    if (path === 'string.format' && i > 0) return void (v.role === 'param' && formatted(c, isRounding(call.a[0]) ? '%f' : str(call.a[0]), i - 1));
    if (path === 'pcall' && i > 0) {
      const direct = n.global(call.a[0]);
      if (direct && has(STD.ARGS, direct) && STD.ARGS[direct][i - 1]) return void c.add(STD.ARGS[direct][i - 1], 70); // pcall(require, moduleName)
      const m = call.a[0]; if (m.t === 'index' && m.k.t === 'str') { const names = RBX.METHOD_ARGS[m.k.v]; if (names && names[i - 2]) c.add(names[i - 2], 62); } return; }
    if (path === 'string.find' && i === 1 && isTrue(unparen(call.a[3]))) return void c.add('word', 58, ['keyword', 'pattern']);
    let a = CS.argument(path, call, i); for (const t of [RBX.ARGS, BOT.ARGS, STD.ARGS]) if (!a && has(t, path)) a = t[path][i];
    if (!a) a = FX.argument(path, call, i, n);
    if (i === 0 && /^bit(?:32)?\.lshift$/.test(path) && call.a[1] && [8, 16, 24].includes(call.a[1].v)) return void c.add('byte', 58);
    if (a === 'ms' && v.role === 'local') a = /Wait$/.test(path) ? 'sleep' : 'delayTime';
    if (path === 'CFrame.new' && call.a.length >= 3) a = ['x', 'y', 'z'][i];
    if (path === 'math.clamp' && i > 0) { const d = n.describe(call.a[0]); if (d && d.n && d.s >= 50) { c.add((i === 1 ? 'min' : 'max') + cap(d.n), 60); return; } }
    if (a) c.add(a, /^(callback|value|object|text|list|number|entries|key|index|parts|message|condition|data|path|format|count|request)$/.test(a) ? /^(callback|path|message)$/.test(a) ? 60 : 44 : 70);
  }
  const f = n.c.callee(call); // the parameter's own name; deepCopy(original) does not make every table an original
  if (f && !known(n, f)) { const q = f.params[i + (call.t === 'method' && f.params.length && f.params[0].name === 'self' ? 1 : call.t === 'method' ? 1 : 0)]; if (q && q !== v && q.name && q.score >= 48 && q.name !== 'self') c.add(q.name, Math.min(q.score - 12, 62)); }
}

// remote:FireServer(unpack(args)), callback(unpack(args)); but Vector3.new(unpack(position))
function passesOn(n, s, unpacked) {
  let found = false;
  const look = e => {
    if ((e.t === 'call' || e.t === 'method') && e.a.length && unparen(e.a[e.a.length - 1]) === unpacked) found = e.t === 'method' || !/\.(?:new|from\w+|lookAt|format)$/.test(n.global(e.f) || '');
    else eachSub(e, look);
  };
  eachExpr(s, look);
  return found;
}

// remote:FireServer("Buy", item) says nothing about item, remote "EquipPet" with one argument does
function remoteArgument(n, c, call, i) {
  if (i !== 0 || call.a.length !== 1) return;
  const d = n.describe(call.o); const m = d && d.n && /^(?:equip|buy|sell|claim|open|hatch|use|delete|upgrade|collect|purchase|select|update|spawn|unlock|place|pick|plant)([A-Z]\w*?)(?:Remote|Event|Function)?$/.exec(d.n);
  if (m) c.add(camel(m[1]), 52);
}

// table.insert(v, x), v[#v + 1] = x: a list of x
function listOf(n, v, c, x) {
  v.kind = 'table';
  const d = n.describe(x);
  if (d && d.k === 'function') c.add('callbacks', 50);
  else if (d && d.n && d.s >= 40 && !['value', 'item', 'text', 'key'].includes(d.n)) c.add(d.n === 'vector3' ? 'positions' : plural(d.n), Math.min(d.s - 4, 72));
  else c.add(x.t === 'table' ? 'entries' : 'items', x.t === 'table' ? 38 : 34);
}

const HTTP_STATUS = new Set([200, 201, 202, 204, 400, 401, 403, 404, 429, 500, 502, 503]);
// The result of a call, or compared with more than one of the numbers
function isStatus(v) {
  if (v.defs.some(d => d.e && /^(?:call|method)$/.test(unparen(d.e).t))) return true;
  const numbers = v.uses.filter(u => u.r === 'bin' && /^[=~]=$/.test(u.p.op)).map(u => unparen(u.x === 'l' ? u.p.r : u.p.l)).filter(e => e.t === 'num').map(e => e.v);
  return new Set(numbers).size > 1 && numbers.every(x => HTTP_STATUS.has(x));
}

const DULL_LIMIT = /^(?:number|value|text|result|index|data|difference|ratio|remainder|i|j|k)$/;

/**
 * Does the code turn back when the comparison is true? "if level < required then return end" asks for a minimum,
 * "if level < limit then levelUp() end" for a maximum.
 */
function turnsBack(n, e, s) {
  if (!s || (s.t !== 'if' && s.t !== 'while')) return false;
  const clause = s.t === 'if' ? s.cl.map(x => [holds(x.c, e), x.b]).find(x => x[0]) : [holds(s.c, e), s.b];
  if (!clause || !clause[0]) return false;
  const [sign, body] = clause, last = body[body.length - 1];
  const waits = x => x.t === 'call' && (x.e.t === 'method' ? /^[wW]ait$/.test(x.e.name) : /^(?:task\.)?wait$/.test(n.global(x.e.f)));
  const leaves = s.t === 'while' ? body.length < 3 && body.some(waits)
    : Boolean(last) && (last.t === 'break' || last.t === 'continue' || (last.t === 'return' && last.r.every(r => /^(?:nil|false)$/.test(r.t))));
  return leaves ? sign > 0 : sign < 0;
}

// Is x part of the condition e: 1, inside of a "not": -1, no: 0
function holds(e, x) {
  e = unparen(e);
  if (e === x) return 1;
  if (e.t === 'un' && e.op === 'not') return -holds(e.e, x);
  return e.t === 'bin' ? holds(e.l, x) || holds(e.r, x) : 0;
}

// Clamping: the limit takes the place of a value that is beyond it. `if x < low then return low end`, `then x = low end`, `x < low and low or x`
function isReplaced(e, value, limit, s) {
  const is = (x, y) => x !== undefined && unparen(x).t === 'local_' && y.t === 'local_' && unparen(x).b === y.b;
  let found = false;
  const look = x => {
    if (x.t === 'bin' && x.op === 'and' && unparen(x.l) === e && is(x.r, limit)) found = true;
    else if (!found && x.t !== 'func') eachSub(x, look);
  };
  if (!s) return false;
  if (s.t !== 'if') { eachExpr(s, look); return found; }
  const clause = s.cl.find(x => unparen(x.c) === e), last = clause && clause.b[clause.b.length - 1];
  if (!last) return false;
  if (last.t === 'return') return last.r.length === 1 && is(last.r[0], limit);
  return last.t === 'assign' && last.l.length === 1 && is(last.l[0], value) && is(last.r[0], limit);
}

// attempts = attempts + 1: what it is compared with is where it ends
function countsUp(n, e) {
  const v = e.t === 'local_' && n.vars.get(e.b);
  return Boolean(v) && v.defs.some(d => d.e && d.e.t === 'bin' && d.e.op === '+' && unparen(d.e.l).t === 'local_' && unparen(d.e.l).b === e.b && unparen(d.e.r).v === 1);
}

function operand(n, v, c, e, side, use) {
  const other = side === 'l' ? e.r : e.l, { op } = e;
  if (op === '==' || op === '~=') {
    const path = n.global(other), m = /^Enum\.(\w+)\./.exec(path); if (m) { c.add(camel(m[1]), 74); return; }
    if (other.t === 'str') { v.kind = 'string'; c.add('mode', v.writes && v.defs.some(d => d.e && d.e.t === 'str' && d.e.v) ? 40 : 30); return; }
    if (other.t === 'num' && HTTP_STATUS.has(other.v) && isStatus(v)) return void c.add('statusCode', 72, ['status']);
    const d = n.describe(other);
    if (isParameterPair(v, unparen(other), n)) c.add(['a', 'b'][v.paramIndex], 40);
    if (!d || !d.n) return;
    if (d.n === 'LocalPlayer') { c.add('player', 80); return; }
    if (d.n === 'char' && v.role === 'param') return void c.add('char', 56, ['character', 'letter']); // text:sub(i, i) == char
    const field = other.t === 'index' && other.k.t === 'str' || other.t === 'method' && other.name === 'GetAttribute' && str(other.a[0]);
    if (field && d.s >= 50) { if (GENERIC.has(d.n)) { c.add(d.alt && d.alt[0] ? prefixed('target', d.n) : d.n, 56); } else c.add(d.n, 62); } else if (d.s >= 60 && other.t === 'local_') c.add(prefixed('other', d.n), 36);
    return;
  }
  if (op === '+' && n.isClock(other)) { c.add('duration', 64); return; }
  if (op === '-' && side === 'l' && n.isClock(other)) { c.add('deadline', 64, ['endTime']); return; } // v - now: the time that is left
  if (op === '-' && side === 'r' && n.isClock(other)) { const again = v.writes || v.defs.some(x => x.loop); c.add(again ? 'lastTime' : 'startTime', 86, again ? ['lastUpdate', 'lastCheck'] : ['startedAt']); return; }
  if ((op === '<' || op === '<=' || op === '>' || op === '>=') && n.isClock(other)) { if (!v.defs.some(d => d.e && n.isClock(d.e))) c.add('deadline', 66); return; }
  if (op === '+' && use.s && use.s.t === 'compound' && use.s.l === other) return void added(n, c, other); // stats.count += count
  if (op === '-' || op === '+') { const d = n.describe(other); if (d && d.n && /[pP]osition$/.test(d.n) && d.s >= 50) c.add(op === '-' ? side === 'r' ? 'targetPosition' : 'position' : 'offset', 58, ['position']); else if (d && d.n && /cframe$/i.test(d.n)) c.add('offset', 44); return; }
  if (op === '*' && fieldOf(unparen(other)) === 'Unit') return void c.add('distance', 48, ['length', 'range']);
  if (op === '*' && [256, 65536, 16777216].includes(other.v)) return void c.add('byte', 58);
  if (op === '/' && (side === 'l' ? other.v === 100 : /(?:^d|D)istance$/.test((n.describe(other) || {}).n || ''))) return void c.add(side === 'l' ? 'percent' : 'speed', 62);
  if (op === '*' && isPercentage(use.s, e)) return void c.add('percent', 62);
  if (op === '*' && other.t === 'local_') { const d = n.describe(other); if (d && d.n === 'dt') c.add('speed', 52); return; }
  if (/^[<>]=?$/.test(op)) {
    const d = n.describe(other); if (!d || !d.n || d.s < 50) return;
    const below = (op === '<' || op === '<=') === (side === 'l'); // v <= distance: at least; distance <= v: at most
    const isBeyond = turnsBack(n, e, use.s) || (v.role === 'param' && isReplaced(e, unparen(other), unparen(side === 'l' ? e.l : e.r), use.s));
    const bound = !countsUp(n, other) && below !== isBeyond ? 'min' : 'max';
    if (/^(?:max|min|total|lowest|highest|closest|farthest|best)(?![a-z])/.test(d.n) || DULL_LIMIT.test(d.n) || other.t === 'num') return;
    if (/^elapsed|^timeSince/.test(d.n)) { c.add('cooldown', 60, ['interval', 'timeout']); return; }
    if (/^distance$|[a-z]Distance$/.test(d.n) && bound === 'min') { c.add('range', 54, ['maxDistance', 'radius']); return; }
    c.add(bound + cap(d.n), d.k === 'number' ? 52 : 34);
  }
}

// function(a, b) ... return a == b end
function isParameterPair(v, other, n) {
  const w = v.role === 'param' && other.t === 'local_' && n.vars.get(other.b);
  return Boolean(w) && w.role === 'param' && w.F === v.F && w !== v && v.F.params.length === 2;
}

// capacity * percent / 100
function isPercentage(s, product) {
  let found = false;
  const look = e => {
    if (e.t === 'bin' && e.op === '/' && unparen(e.l) === product && e.r.v === 100) found = true;
    else if (!found && e.t !== 'func') eachSub(e, look);
  };
  if (s) eachExpr(s, look);
  return found;
}

function added(n, c, target) {
  const d = n.describe(target), what = d && d.n && d.s >= 40 && d.n.replace(/^total(?=[A-Z])/, '');
  if (what && !/^(?:total|sum|text|number|value|i|index)$/.test(what)) c.add(what[0].toLowerCase() + what.slice(1), 54);
}

/** What a number that is only ever a constant is good for: all that is done with it is the same calculation. */
function constantRole(v, c) {
  const values = v.defs.filter(d => d.e).map(d => unparen(d.e)), isPlain = e => e.t === 'num' || (e.t === 'un' && e.op === '-' && e.e.t === 'num');
  if (!values.length || !isPlain(values[0]) || !v.uses.length || !v.uses.every(u => u.r === 'bin')) return;
  const all = test => v.uses.every(u => test(u.p.op, u.x));
  if (all(op => op === '*') && (values.every(isPlain) || values[0].v === 1)) c.add('multiplier', 50, ['factor', 'scale']);
  else if (!values.every(isPlain)) return;
  else if (all((op, side) => op === '%' && side === 'r')) c.add('modulus', 50, ['divisor']);
  else if (all((op, side) => op === '/' && side === 'r')) c.add('divisor', 48);
  else if (all((op, side) => op === '+' && side === 'r')) c.add('increment', 42, ['step']);
}

// t[v]: a key; the table may be called "priceByItem", or v may be the index of a list
function key(n, v, c, t) {
  const d = n.describe(t); if (!d || !d.n) return;
  const by = /By([A-Z]\w*)$/.exec(d.n); if (by && d.s >= 40) c.add(camel(by[1]), 50);
  else if (v.kind === 'number') c.add('index', 46);
  else if (d.s >= 60 && singular(d.n) && !/^data$/.test(d.n)) c.add(singular(d.n) + (v.kind === 'string' ? 'Name' : 'Key'), 44);
  else c.add('key', 36);
}

// for _, player in pairs(v): players
function iterated(n, c, loop) {
  if (!loop || loop.t !== 'forin') return; const w = loop.vs[loop.vs.length > 1 ? 1 : 0], x = n.vars.get(w);
  if (x && x.name && x.score >= 55 && x.nameFrom !== 'table') c.add(plural(x.name), Math.min(x.score - 8, 64));
}

function returned(n, v, c, u) {
  const f = u.F; if (u.x !== 0) return;
  const own = f.v ? f.v.score >= 60 && f.v.name : f.slot && f.slot.name;
  if (own && f.role !== 'item') { const d = n.byName(own, { a: [] }, 0, 0, null); if (d && d.n) c.add(d.n, Math.min(d.s, 58)); }
  if (f === n.c.main) c.add('module', 58);
}

module.exports = { Votes, VAGUE, isAppend, contexts, signalFor, paramsFrom, fromUses, D, kindByName, words, pascal, cap, glue };

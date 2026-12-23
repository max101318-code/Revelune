'use strict';
/*
 * Functions named after what they do to the rest of the script and to the outside world:
 *   switches      running = not running -> toggleRunning, isOpen = false -> closeMenu, target = player -> setTarget
 *   answers       return names[i] with i = i + 1 -> getNextName, return "Duck" / "Stand" -> getState
 *   wrappers      function(text) print(text) Client.showMessage(text) end -> showMessage
 *   files         fileExists, saveFile, saveConfig, readFile, downloadFile
 *   web requests  sendWebhook, sendRequest
 *   databases     "INSERT INTO player_logs ..." -> addPlayerLog
 *   drawing       renderer.rectangle(...) -> drawRectangle
 *   builders      several HUD.new(...), ui.new_checkbox(...), Instance.new(...) -> createHuds, createMenu, createGui
 *
 *   deeds(n, f, list, c)   list: what functions.js found the function to do, c: the votes
 */
const { str } = require('./describe');
const { ACTION, words, camel, cap, singular, plural } = require('./words');
const { VAGUE } = require('./variables');
const { unparen, isTrue, isFalse, refers, fieldOf, mentions } = require('./nodes');
const SQL = require('./sql');
const FX = require('./fivem');

const NOTHING = new Set(['enabled', 'flag', 'state', 'value', 'debounce', 'found', 'done', 'running', 'active', 'isEnabled', 'isRunning', 'isActive', 'isValid', 'isFirst', 'isOpen', 'isVisible', 'count', 'index', 'text', 'number', 'list', 'result']);

// ---- values the function leaves behind ---------------------------------------------------------------------------------------

/** Everything the function assigns outside of itself: [{ name, how: 'flip' | 'on' | 'off' | 'param' | 'other' }] */
function changes(n, f) {
  if (!n.outside) n.outside = outside(n);
  const r = [];
  for (const { v, e } of n.outside.get(f) || []) r.push({ v, how: change(f, e, x => refers(x, v.b)) });
  for (const a of f.acts) {
    const key = a.k === 'set' && fieldOf(a.node);
    if (key && a.value) r.push({ key, owner: a.node.o, how: change(f, a.value, x => fieldOf(x) === key) });
  }
  return r;
}

// function -> assignments to variables of the functions around it
function outside(n) {
  const r = new Map();
  for (const v of n.vars.values()) {
    if (!v.writes) continue;
    for (const d of v.defs) {
      for (let g = d.F; g && g !== v.F && d.e; g = g.inline ? g.parent : null) {
        if (!r.has(g)) r.set(g, []);
        r.get(g).push({ v, e: d.e });
      }
    }
  }
  return r;
}

function change(f, e, itself) {
  e = unparen(e);
  if (isTrue(e)) return 'on';
  if (isFalse(e)) return 'off';
  if (e.t === 'un' && e.op === 'not' && itself(unparen(e.e))) return 'flip';
  return e.t === 'local_' && f.params.some(p => p.b === e.b) ? 'param' : 'other';
}

const nameOf = x => (x.v ? x.v.score >= 45 && x.v.name : camel(x.key)) || null;

// "isAutoFarmEnabled" -> ["AutoFarm", "Enabled"], "menuOpen" -> ["menu", "Open"]
function noun(name) {
  const m = /^(?:is|has|can)?(.*?)(Enabled|Active|Running|Started|Visible|Shown|Hidden|Open|Opened|Enable|Status|State)?$/.exec(name);
  return [m[1] && !/^(?:is|has|can)$/.test(m[1]) ? m[1] : '', m[2] || ''];
}
const VERBS = { Visible: ['show', 'hide'], Shown: ['show', 'hide'], Open: ['open', 'close'], Opened: ['open', 'close'], Running: ['start', 'stop'], Started: ['start', 'stop'], Active: ['start', 'stop'] };

function switches(n, f, list, c) {
  const all = changes(n, f);
  if (!all.length || f.rets.some(r => r.length)) return;
  const small = list.length <= 3 ? 6 : 0;
  const flips = all.filter(x => x.how === 'flip');
  if (flips.length) {
    if (new Set(flips.map(x => x.v || x.key)).size > 1) return;
    const [what, kind] = noun(nameOf(flips[0]) || '');
    c.add('toggle' + cap(what || kind || 'State'), what ? 66 + small : 56, what ? null : ['toggle']);
    return;
  }
  const onOff = all.filter(x => x.how === 'on' || x.how === 'off');
  if (onOff.length === 1 && onOff.length < all.length) return void guarded(n, f, onOff, c);
  if (onOff.length && onOff.length === all.length && new Set(onOff.map(x => x.how)).size === 1) {
    const named = onOff.map(nameOf).find(x => x && !NOTHING.has(x));
    if (!named) return void guarded(n, f, onOff, c);
    const [what, kind] = noun(named), verbs = VERBS[kind] || (kind ? ['enable', 'disable'] : null);
    if (what && verbs) c.add(verbs[onOff[0].how === 'on' ? 0 : 1] + cap(what), 54 + small);
    return;
  }
  if (all.length !== 1 || all[0].how !== 'param' || f.params.length > 2 || /^[A-Z]/.test(all[0].key || '')) return;
  const name = nameOf(all[0]);
  if (name && !NOTHING.has(name) && !VAGUE.has(name)) c.add('set' + cap(name), 56 + small);
}

// if isRunning then return end isRunning = true ...: start; if not isRunning then return end isRunning = false ...: stop
function guarded(n, f, [first], c) {
  const [s] = f.node.body, asked = s && s.t === 'if' && s.cl.length === 1 && !s.els && s.cl[0].b.length === 1 && s.cl[0].b[0].t === 'return' ? unparen(s.cl[0].c) : null;
  if (!asked) return;
  const isFlag = e => (first.v ? refers(e, first.v.b) : fieldOf(e) === first.key);
  const parts = asked.t === 'bin' && asked.op === 'or' ? [asked.l, asked.r].map(unparen) : [asked];
  if (first.how === 'on' ? parts.some(isFlag) : parts.some(e => e.t === 'un' && e.op === 'not' && isFlag(unparen(e.e)))) c.add(first.how === 'on' ? 'start' : 'stop', 50, first.how === 'on' ? ['begin'] : ['finish']);
}

// ---- one call and nothing else ----------------------------------------------------------------------------------------------

const PRINTS = /^(?:print|warn|io\.write|debugPrint)$/;
const CLEANS_UP = /^(?:Destroy|Remove|Disconnect|ClearAllChildren|delete|destroy|remove|close)$/; // functions.js knows more about these

// function(isVisible) ui.set_visible(a, isVisible) ui.set_visible(b, isVisible) ... end -> setVisible
function repeated(n, f, list, c) {
  if (list.length < 2 || !f.params.length || f.rets.some(r => r.length)) return;
  const setter = field => (field ? 'set' + cap(field) : null);
  const name = a => (a.k === 'method' ? a.node.name : a.k === 'call' && !n.c.callee(a.node) ? n.global(a.node.f).split('.').pop() : a.k === 'set' && fieldOf(a.node) ? setter(camel(fieldOf(a.node))) : null);
  const passes = a => (a.k === 'set' ? [a.value] : a.node.a).some(x => x && (unparen(x).t === 'local_' || a.k === 'call') && f.params.some(p => mentions(x, p.b)));
  const what = name(list[0]), said = what && camel(what);
  if (!said || words(said).length < 2 || !ACTION.test(said) || !list.every(a => name(a) === what) || !(list[0].k === 'call' ? list.some(passes) : list.every(passes))) return;
  c.add(said, 60);
}

// hud:setColor(style.color) hud:setSize(style.size) ...: the fields of a parameter go to the setters of something else -> applyStyle
function givesFields(n, f, list, c) {
  const [p] = f.params;
  if (!p || !p.name || p.score < 45 || VAGUE.has(p.name) || /^(?:self|data|config|options)$/.test(p.name) || f.rets.some(r => r.length)) return;
  const isField = x => fieldOf(unparen(x)) !== null && refers(unparen(unparen(x).o), p.b);
  const setters = list.filter(a => a.k === 'method' && /^[sS]et[A-Z_]/.test(a.node.name) && !refers(unparen(a.node.o), p.b) && a.node.a.length && a.node.a.every(isField));
  if (setters.length > 1) c.add('apply' + cap(p.name), 58, ['update' + cap(p.name)]);
}

// function(hud) ... hud:setText(text) end -> updateHudText
function writesText(n, f, list, c) {
  const [p] = f.params;
  if (!p || !p.name || p.score < 45 || p.name === 'self') return;
  const own = list.filter(a => a.k === 'method' && refers(unparen(a.node.o), p.b));
  if (own.length && own.every(a => /^[sS]et(?:Text|Color|FontSize|Pos|Position)$/.test(a.node.name)) && own.some(a => /^[sS]etText$/.test(a.node.name))) c.add('update' + cap(p.name) + (/[tT]ext$/.test(p.name) ? '' : 'Text'), 48, ['update' + cap(p.name)]);
}

// ui.set(x, "Off") ui.set(y, 14) ...: the same function gives many things a fixed value
function applies(n, f, list, c) {
  const sets = list.filter(a => a.k === 'call' && /^ui\.set$/.test(n.global(a.node.f)) && a.node.a.length === 2 && /^(?:str|num|true|false|un)$/.test(unparen(a.node.a[1]).t));
  if (sets.length >= 4 && sets.length * 5 >= list.length * 4) c.add('applySettings', 52, ['applyPreset']);
}

// local name = names[i]; i = i < #names and i + 1 or 1; return name: the next one of the names
function advances(n, f, c) {
  const [last] = f.rets.slice(-1), value = last && last.length === 1 ? unparen(last[0]) : null, v = value && value.t === 'local_' ? n.vars.get(value.b) : null;
  const item = v && v.role === 'local' && v.defs.length === 1 && v.defs[0].e ? unparen(v.defs[0].e) : value;
  if (!item || item.t !== 'index' || f.params.length) return;
  const at = unparen(item.k), counter = at.t === 'local_' ? n.vars.get(at.b) : null;
  if (!counter || counter.F === f) return;
  const steps = (n.outside.get(f) || []).filter(x => x.v === counter).map(x => x.e);
  const goesOn = e => {
    e = unparen(e);
    return e.t === 'bin' && ((e.op === '+' && refers(unparen(e.l), at.b) && unparen(e.r).t === 'num') || goesOn(e.l) || goesOn(e.r));
  };
  if (!steps.some(goesOn)) return;
  const d = n.describe(item.o), one = d && d.n && d.s >= 24 ? singular(d.n) : null;
  c.add('getNext' + cap(one || 'item'), one ? 66 : 54, ['next' + cap(one || 'item')]);
}

// if ... then return "Duck" end ... return "Stand": the function decides between words
function decides(n, f, c) {
  const values = f.rets.filter(r => r.length).map(r => unparen(r[0]));
  const texts = [...new Set(values.filter(e => str(e) !== null).map(str))];
  if (texts.length < 3 || values.some(e => e.t !== 'str' && e.t !== 'nil') || !texts.every(t => words(t).length && words(t).length < 4 && t.length < 24)) return;
  const d = n.list(texts.map(v => ({ t: 'str', v })), 0), kind = d && d.n && d.s >= 70 ? singular(d.n) : null;
  c.add('get' + cap(kind || 'state'), kind ? 68 : 56, kind ? null : ['getMode', 'getStatus']);
}

// for each pattern: path = path .. ";" .. pattern; return path -> extendPath
function extendsText(n, f, c) {
  const value = f.rets.length === 1 && f.rets[0].length === 1 ? unparen(f.rets[0][0]) : null, v = value && value.t === 'local_' ? n.vars.get(value.b) : null;
  if (!v || v.role !== 'param' || v.F !== f || !v.name || v.score < 38 || !v.defs.length) return;
  const grows = d => {
    let e = d.e && unparen(d.e);
    while (e && e.t === 'bin' && e.op === '..') e = unparen(e.l);
    return e && d.e.t === 'bin' && refers(e, v.b);
  };
  if (v.defs.every(d => d.loop && grows(d))) c.add('extend' + cap(v.name), 64, ['appendTo' + cap(v.name)]);
}

// local code = fetchCode(url) runCode(code): the function brings a part of the program from the web
function loadsCode(n, f, c) {
  const called = f.acts.filter(a => a.k === 'call').map(a => n.c.callee(a.node)).filter(g => g && g !== f).map(g => (g.v ? g.v.name : g.slot && camel(g.slot.name)) || '');
  if (f.params.length || !called.some(x => /^(?:fetch|download)[A-Z]/.test(x)) || !called.some(x => /^(?:run|execute|load)(?:Code|Script|String)/.test(x))) return;
  const texts = f.acts.filter(a => a.k === 'call').flatMap(a => a.node.a).map(e => n.constant(e) || '').join(' ');
  c.add(/\blib|core|\butils?\b/i.test(texts) ? 'loadLibrary' : 'loadScript', 62, ['loadCode']);
}

function wrapper(n, f, list, c) {
  if (list.length !== 1 || list[0].loop || f.acts.some(a => a.k === 'set')) return;
  const [a] = list, key = a.k === 'call' && !a.path && fieldOf(a.node.f), few = f.acts.filter(x => !(x.k === 'call' && PRINTS.test(n.global(x.node.f)))).length <= 4;
  if (a.node.a.some(x => x.t === 'func' && x.body.length > 1)) return; // what the function is for happens in its callback
  if (!ACTION.test(a.node.name || key || a.path.slice(a.path.lastIndexOf('.') + 1)) || (a.node.name && CLEANS_UP.test(a.node.name))) return;
  const answers = f.rets.filter(r => r.length);
  if (answers.length && !answers.some(r => comesFrom(n, r[0], a.node))) return; // it uses the call to find out something else
  if (a.k === 'call' && a.path) {
    const target = n.c.callee(a.node);
    if (target) return; // a function of the script: calling it is no reason to have its name
    const last = a.path.slice(a.path.lastIndexOf('.') + 1), name = camel(last);
    if (name && words(last).length > 1) c.add(name, few ? 63 : 44);
    else if (name && a.path.includes('.')) c.add(camel(`${last} ${a.path.split('.').slice(-2)[0]}`), few ? 58 : 40); // Sound.play -> playSound
  } else if (key) { // utils.StartLoop(name, callback)
    if (few && words(key).length > 1 && !n.c.callee(a.node)) c.add(camel(key), 60);
  } else if (a.k === 'method') {
    const name = camel(a.node.name), d = n.describe(a.node.o);
    if (!name || !few) return;
    const plain = /^(get|set)_?(?:raw_)?(?:int|float|string|bool|value|number)$/i.exec(a.node.name); // cvar.cam_idealdist:set_int(x) -> setCamIdealdist
    if (plain && d && d.n && d.s >= 45) c.add(plain[1].toLowerCase() + cap(camel(d.n)), 64);
    else if (words(name).length > 1) c.add(name, 58);
    else if (d && d.n && d.s >= 45 && d.n !== 'self') c.add(name + cap(d.n), 58);
  }
}

// Is the value what the call gave, as it is or with a default?
function comesFrom(n, e, call) {
  e = unparen(e);
  if (e === call) return true;
  if (e.t === 'bin' && e.op === 'or') return comesFrom(n, e.l, call);
  const v = e.t === 'local_' && n.vars.get(e.b);
  return Boolean(v) && v.defs.some(d => d.e && unparen(d.e) === call);
}

// ---- files and requests -------------------------------------------------------------------------------------------------------

/** What the function does with files: { reads, writes, appends, checks } */
function files(n, f) {
  const r = { opens: 0, reads: 0, writes: 0, appends: 0, encodes: 0, decodes: 0, requests: [] };
  for (const { k, node } of f.acts) {
    if (k === 'method') {
      if (node.name === 'read' || node.name === 'lines') r.reads++;
      else if (node.name === 'write') r.writes++;
      continue;
    }
    if (k !== 'call') continue;
    const direct = n.global(node.f), path = direct === 'pcall' && node.a[0] ? n.global(node.a[0]) : direct, last = path.slice(path.lastIndexOf('.') + 1);
    if (path === 'io.open') {
      r.opens++;
      if (/a/.test(str(node.a[1]) || '')) r.appends++;
    } else if (/^(?:json|JSON|cjson)\.(?:encode|stringify)$/.test(path)) r.encodes++;
    else if (/^(?:json|JSON|cjson)\.(?:decode|parse)$/.test(path)) r.decodes++;
    else if (/^(?:https?\.(?:request|get|post)|request|http_request|syn\.request|PerformHttpRequest)$/.test(path) || (last === 'request' && isWeb(n, node)) || isCurl(n, path, node)) r.requests.push(node);
  }
  return r;
}

// os.execute("curl -X POST ... " .. url)
function isCurl(n, path, call) {
  if (!/^(?:os\.execute|io\.popen)$/.test(path)) return false;
  let e = unparen(call.a[0]);
  const v = e && e.t === 'local_' ? n.vars.get(e.b) : null;
  if (v && v.defs.length === 1 && v.defs[0].e) e = unparen(v.defs[0].e);
  while (e && e.t === 'bin' && e.op === '..') e = unparen(e.l);
  return /^\s*curl(?:\.exe)?\s/.test(str(e) || '');
}

// x.request({ url = ... }) of a library whose name is not known
const isWeb = (n, call) => call.a.some(a => a.t === 'table' && a.it.some(it => it.k && /^url$/i.test(str(it.k) || '')));

function storage(n, f, c) {
  const d = files(n, f);
  if (d.requests.length) return web(n, f, d, c);
  if (!d.opens) return;
  const values = f.rets.map(r => unparen(r[0]));
  if (!d.reads && !d.writes) {
    if (values.length > 1 && values.every(e => isTrue(e) || isFalse(e))) c.add('fileExists', 84, ['doesFileExist']);
    return;
  }
  if (d.writes && !d.reads) {
    const what = f.params.map(p => p.name && p.score >= 50 && !/(?:^|[a-z])(?:[Pp]ath|[Ff]ile|[Nn]ame|[Tt]ext|[Cc]ontents?|[Dd]ata|[Jj]son)$/.test(p.name) && !VAGUE.has(p.name) && p.name).find(Boolean);
    if (d.appends && d.appends === d.opens) c.add('appendToFile', 64, ['writeLog', 'saveFile']);
    else if (what && what.length <= 16) c.add('save' + cap(what), 68, ['saveFile']);
    else c.add(d.encodes ? 'saveData' : 'writeFile', 68, d.encodes ? ['saveJson', 'saveFile'] : ['saveFile']);
  } else if (d.reads && !d.writes && !d.decodes && values.length) c.add('readFile', 60, ['loadFile']);
}

function web(n, f, d, c) {
  const text = [], seen = new Set();
  const look = e => {
    e = unparen(e);
    if (e.t === 'str') text.push(e.v);
    else if (e.t === 'index' && /webhook/i.test(fieldOf(e) || '')) text.push('webhook'); // config.WEBHOOK_URL
    else if (e.t === 'bin') [e.l, e.r].forEach(look);
    else if (e.t === 'call') e.a.forEach(look);
    else if (e.t === 'table') {
      for (const it of e.it) {
        if (it.k && /^(?:embeds|avatar_url)$/.test(str(it.k) || '')) text.push('webhook');
        look(it.v);
      }
    }
    else if (e.t === 'local_') {
      const v = n.vars.get(e.b);
      if (v && v.defs.length === 1 && v.defs[0].e && !seen.has(v)) {
        seen.add(v);
        look(v.defs[0].e);
      }
    }
  };
  for (const call of d.requests) call.a.forEach(look);
  const asks = text.join('/').split(/[/?&=]+/).map(t => t.trim()).filter(Boolean), at = asks.findIndex(t => /^(?:validate|verify|check|auth|login|activate|register|redeem|submit|report|upload)$/i.test(t));
  const webhook = text.some(t => /webhook/i.test(t)) || f.params.some(p => /[wW]ebhook/.test(p.name || ''));
  if (webhook) c.add('sendWebhook', 72, ['sendToDiscord', 'sendMessage']);
  else if (d.writes && d.opens) c.add('downloadFile', 70, ['download']);
  else if (at > 0) { // https://host/keys/validate/...
    const what = /^[a-z][a-z_]{2,15}$/.test(asks[at - 1]) ? singular(asks[at - 1]) || asks[at - 1] : '';
    c.add(camel(`${asks[at]} ${what}`), 66);
  } else if (text.includes('POST')) c.add('sendRequest', 64, ['postData']);
  else if (f.rets.some(r => r.length)) c.add('fetchUrl', 46, ['httpGet', 'download']);
}

// "UPDATE users SET ..." -> updateUser, "SELECT * FROM owned_vehicles" -> getOwnedVehicles
function queries(n, f, list, c) {
  const texts = [];
  for (const { k, node } of f.acts) if (k !== 'set') for (const x of node.a.slice(0, 2)) if (SQL.STATEMENT.test(n.constant(x) || '')) texts.push(n.constant(x));
  const parts = texts.map(t => /^\s*(select|insert|replace|update|delete)\b(?:[^;]*?\bfrom|\s+(?:ignore\s+)?into|)\s+[`"[]?(\w+)/i.exec(t)).filter(Boolean);
  if (parts.length !== 1 || list.length > 6) return;
  const [, verb, table] = parts[0], many = camel(table), one = many && (singular(many) || many);
  const reads = verb.toLowerCase() === 'select';
  if (!one || many.length > 24 || (reads && !f.rets.some(r => r.length))) return;
  c.add({ select: 'get', insert: 'add', replace: 'save', update: 'update', delete: 'delete' }[verb.toLowerCase()] + cap(reads ? many : one), 60);
}

// ---- drawing --------------------------------------------------------------------------------------------------------------------

const DRAWS = /^(?:renderer|surface|render|love\.graphics)\.(\w+)$|^Draw(Rect|Text|Line|Sprite|Box|Poly|Marker)$/;
const SHAPES = [[/text|print/i, 'Text'], [/gradient/i, 'Gradient'], [/circle|arc/i, 'Circle'], [/rect|^box/i, 'Rectangle'], [/line/i, 'Line'], [/triangle|poly/i, 'Triangle'],
  [/texture|image|sprite|^draw$/i, 'Image'], [/marker/i, 'Marker']];

// function(x, y, width, height, ...) that only paints
function draws(n, f, list, c) {
  const paths = list.map(a => (a.k === 'call' && DRAWS.exec(n.global(a.node.f))) || null);
  if (f.params.length < 2 || !paths.length || !paths.every(Boolean)) return;
  const shapes = new Set(paths.map(m => (SHAPES.find(([re]) => re.test(m[1] || m[2])) || [])[1]).filter(Boolean));
  if (shapes.size === 1) c.add('draw' + [...shapes][0], 64);
  else if (shapes.size === 2 && shapes.has('Rectangle') && shapes.has('Circle')) c.add('drawRoundedRectangle', 68, ['drawRoundedRect']);
  else if (shapes.has('Text') && shapes.size > 1) c.add('drawTextBox', 50, ['drawPanel']);
  else c.add('drawBox', 50, ['drawShape']);
}

// ---- builders -------------------------------------------------------------------------------------------------------------------

const BUILDS = [
  [/^(?:HUD\.new|HUD)$/, 'createHuds', 2], [/^(?:ui\.new_\w+|pui\.\w+)$/, 'createMenu', 3], [/^Instance\.new$/, 'createGui', 4], [/^Drawing\.new$/, 'createDrawings', 2],
  [/^AddBlipForCoord$/, 'createBlips', 1, true, 66], [/^(?:CreatePed|CreateNpc)$/, 'spawnPeds', 1, true], [/^CreateObject$/, 'spawnObjects', 1, true],
];

const GUI_CLASS = /Gui$|Frame$|^Text|^Image|^UI|^Canvas|^Viewport/;

function builder(n, f, c) {
  if (f.rets.some(r => r.length)) return;
  const calls = f.acts.filter(a => a.k === 'call').map(a => ({ path: n.global(a.node.f), loop: a.loop, what: str(a.node.a[0]) || '' })).filter(x => x.path !== 'Instance.new' || GUI_CLASS.test(x.what));
  for (const [path, name, least, looped, score] of BUILDS) {
    const own = calls.filter(x => path.test(x.path));
    if (own.length < least && !own.some(x => x.loop)) continue;
    if (own.length && (!looped || own.some(x => x.loop))) c.add(name, score || 62);
  }
  const made = new Map(); // calls of createButton(...) -> createButtons
  for (const a of f.acts) {
    const g = a.k === 'call' ? n.c.callee(a.node) : null, name = g && g !== f && (g.v ? g.v.score >= 50 && g.v.name : g.slot && camel(g.slot.name));
    if (name && /^(?:create|draw|spawn|add)[A-Z]/.test(name)) made.set(name, (made.get(name) || 0) + (a.loop ? 3 : 1));
  }
  const [most] = [...made].sort((a, b) => b[1] - a[1]);
  if (most && most[1] > 2) c.add(most[0].replace(/^(create|draw|spawn|add)(\w+)$/, (_, verb, noun) => verb + (plural(noun) || noun)), 54);
}

// function(key, value) values[key] = value end -> setValue
function stores(n, f, c) {
  const sets = f.acts.filter(a => a.k === 'set');
  if (sets.length !== 1 || f.params.length !== 2 || f.acts.length > 3 || sets[0].node.t !== 'index' || !sets[0].value) return;
  const { node, value } = sets[0], [k, v] = f.params;
  if (!refers(unparen(node.k), k.b) || !refers(unparen(value), v.b)) return;
  const d = n.describe(node.o), one = d && d.n && d.s >= 45 && !/^self$/.test(d.n) ? camel(singular(d.n) || '') : null;
  c.add('set' + cap(one && one !== 'entry' ? one : 'value'), 58, ['store']);
}

// ---- adding to a list ------------------------------------------------------------------------------------------------------------

// listeners[#listeners + 1] = callback -> addListener
function adds(n, f, list, c) {
  const sets = f.acts.filter(a => a.k === 'set' && a.node.t === 'index' && a.node.k.t !== 'str');
  if (sets.length !== 1 || list.length > 1 || f.rets.some(r => r.length)) return;
  const { node, value } = sets[0], key = unparen(node.k), d = n.describe(node.o);
  if (key.t !== 'bin' || key.op !== '+' || key.l.t !== 'un' || key.l.op !== '#' || !value) return;
  const one = d && d.n && d.s >= 45 ? singular(d.n) : null;
  if (one) c.add('add' + cap(one), 60);
}

// function(name) local ok, module = pcall(require, name) if ok then return module end end
function loadsModules(n, f, c) {
  if (n.c.requires(f) < 0) return;
  const guarded = f.acts.some(a => a.k === 'call' && n.global(a.node.f) === 'pcall');
  c.add(guarded ? 'tryRequire' : 'requireModule', 72, ['loadModule']);
}

// function(a, b) return a.x ~= b.x or a.y ~= b.y end
function compares(n, f, c) {
  const early = f.node.body.length === 2 && f.node.body[0].t === 'if' && f.rets.length === 2 && f.rets[0].length === 1 && isFalse(unparen(f.rets[0][0])); // if not a or not b then return false end
  if (!f.params.length || !(early || (f.node.body.length === 1 && f.rets.length === 1)) || f.rets[f.rets.length - 1].length !== 1) return;
  const a = f.params[0], fields = new Set(), ops = new Set();
  let b = f.params[1] || null; // or a variable of the script: return position.x == target.x and ...
  const look = e => {
    e = unparen(e);
    if (e.t !== 'bin') return false;
    if (e.op === 'and' || e.op === 'or') return look(e.l) && look(e.r);
    const l = unparen(e.l), r = unparen(e.r), key = fieldOf(l), other = key && [l, r].map(x => unparen(x.o)).find(x => x && x.t === 'local_' && x.b !== a.b);
    if (!b && other) b = n.vars.get(other.b);
    if (!b || !key || key !== fieldOf(r) || !((refers(l.o, a.b) && refers(r.o, b.b)) || (refers(l.o, b.b) && refers(r.o, a.b)))) return false;
    fields.add(key);
    ops.add(e.op);
    return /^[=~]=$/.test(e.op);
  };
  if (!look(f.rets[f.rets.length - 1][0]) || ops.size !== 1) return;
  const point = [...fields].every(x => /^[xyz]$/i.test(x)), what = fields.size === 1 ? cap(camel([...fields][0])) : point ? 'Position' : 'Values';
  if (/^Team(?:Color)?$/.test(what)) c.add(ops.has('==') ? 'isTeammate' : 'isEnemy', 78, [ops.has('==') ? 'isSameTeam' : 'isOnOtherTeam']);
  c.add((ops.has('==') ? 'isSame' : 'isDifferent') + what, 76);
}

// for line in text:gmatch("[^\r\n]+") do local key, value = line:match("(.-)=(.+)") ... -> parseConfig
function parses(n, f, c) {
  const patterns = [];
  for (const { k, node } of f.acts) {
    if (k === 'method' && /^(?:gmatch|match)$/.test(node.name)) patterns.push(str(node.a[0]) || '');
    else if (k === 'call' && /^string\.g?match$/.test(n.global(node.f))) patterns.push(str(node.a[1]) || '');
  }
  if (!patterns.some(p => /\[\^[^\]]*[\r\n]/.test(p)) || !f.rets.some(r => r.length)) return;
  c.add(patterns.some(p => /\(.*\).*=.*\(.*\)/.test(p)) ? 'parseConfig' : 'parseLines', 74, ['parseText']);
}

// local chunk = load(code) ... chunk()
function runs(n, f, c) {
  for (const { k, node } of f.acts) {
    if (k !== 'call') continue;
    const direct = n.global(node.f), protectedCall = direct === 'pcall', path = protectedCall && node.a[0] ? n.global(node.a[0]) : direct;
    if (!/^(?:load|loadstring)$/.test(path)) continue;
    const source = unparen(node.a[protectedCall ? 1 : 0]);
    if (source && source.t === 'local_' && f.params.some(p => p.b === source.b)) c.add('runCode', 64, ['executeCode', 'loadCode']);
  }
}

// AUTH:validate(key): validateAuth
function validates(n, f, c) {
  for (const { k, node } of f.acts) {
    const m = k !== 'set' && /^(?:validate|verify|authenticate|authorize)$/i.exec(k === 'method' ? node.name : n.global(node.f).split('.').pop());
    if (!m) continue;
    const owner = k === 'method' ? unparen(node.o) : node.f.t === 'index' ? unparen(node.f.o) : null, d = owner && (fieldOf(owner) ? { n: camel(fieldOf(owner)), s: 60 } : n.describe(owner));
    return void c.add(d && d.n && d.s >= 45 && !/^self$/.test(d.n) ? camel(`${m[0]} ${d.n}`) : m[0].toLowerCase() + 'Access', 62);
  }
}

// function print() end: disablePrint; print = originalPrint: restorePrint
function overrides(n, f, c) {
  const sets = f.acts.filter(a => a.k === 'set' && a.node.t === 'global' && a.value);
  if (!sets.length || sets.length !== f.acts.length || f.params.length) return;
  const isEmpty = e => e.t === 'func' && !e.body.length, saved = e => e.t === 'global' || (e.t === 'local_' && n.global(e) !== '');
  const values = sets.map(a => unparen(a.value)), name = cap((sets.find(a => a.node.v === 'print') || sets[0]).node.v);
  if (values.every(isEmpty)) c.add('disable' + name, 74, ['silence' + name]);
  else if (values.every(saved)) c.add('restore' + name, 74);
}

// Functions that everybody recognises by the natives or menu functions in them
function habits(n, f, c) {
  const calls = f.acts.filter(a => a.k !== 'set').map(a => ({ node: a.node, path: a.k === 'call' ? n.global(a.node.f) : a.node.name }));
  const known = FX.habit(calls.map(x => x.path));
  if (known) c.add(known[0], 76, known[1]);
  const inside = calls.length > 3 ? [] : calls.flatMap(x => x.node.a.filter(e => e.t === 'func')).map(e => n.c.byNode.get(e)).filter(Boolean); // the callback of its only request
  for (const a of [...f.acts, ...inside.flatMap(g => g.acts)]) {
    const name = a.k === 'set' ? null : FX.opensMenu(a.k === 'call' ? n.global(a.node.f) : a.node.name, a.node);
    if (name) return void c.add(name, inside.length && !f.acts.includes(a) ? 60 : 68, ['openMenu', 'showMenu']);
  }
}

// function() return ui.get(doubleTap) and ui.get(doubleTapKey) end -> isDoubleTapActive
function asksMenu(n, f, c) {
  let e = f.node.body.length === 1 && f.rets.length === 1 && f.rets[0].length === 1 && !f.params.length ? unparen(f.rets[0][0]) : null;
  if (!e || e.t !== 'bin' || e.op !== 'and') return;
  while (e.t === 'bin' && e.op === 'and') e = unparen(e.l);
  if (e.t !== 'call' || n.global(e.f) !== 'ui.get' || !e.a[0]) return;
  const d = n.describe(e.a[0]), what = d && d.n && d.s >= 45 ? camel(d.n.replace(/(?:Ref|Reference|Checkbox|Enabled?)$/, '')) : null;
  if (what) c.add('is' + cap(what) + 'Active', 72, ['is' + cap(what)]);
}

// Netprops of the next shot, compared with the time; a colour code in front of every character
function shots(n, f, c) {
  const texts = [];
  for (const { k, node } of f.acts) if (k !== 'set') for (const x of node.a) if (str(unparen(x)) !== null) texts.push(str(unparen(x)));
  const answers = f.rets.filter(r => r.length).map(r => unparen(r[0]));
  if (texts.some(t => /^m_flNext(?:Primary)?Attack$/.test(t)) && answers.length && answers.every(e => isTrue(e) || isFalse(e) || (e.t === 'bin' && /^(?:[<>]=?|and|or)$/.test(e.op)))) c.add('canShoot', 70, ['canFire', 'isCharged']);
}

// Natives that only ask: IsDoorRegisteredWithSystem(id), DoesEntityExist(ped)
const ASKS = /^(?:Network)?(?:Is|Does|Has|Can|Get)[A-Z]\w*$/;

function deeds(n, f, all, c) {
  const list = n.fivem ? all.filter(a => !(a.k === 'call' && ASKS.test(a.path || ''))) : all;
  if (n.fivem) habits(n, f, c);
  else if (!n.roblox) {
    asksMenu(n, f, c);
    shots(n, f, c);
  }
  validates(n, f, c);
  overrides(n, f, c);
  runs(n, f, c);
  compares(n, f, c);
  parses(n, f, c);
  loadsModules(n, f, c);
  switches(n, f, list, c);
  wrapper(n, f, list, c);
  repeated(n, f, list, c);
  applies(n, f, list, c);
  givesFields(n, f, list, c);
  writesText(n, f, list, c);
  advances(n, f, c);
  decides(n, f, c);
  extendsText(n, f, c);
  loadsCode(n, f, c);
  storage(n, f, c);
  queries(n, f, list, c);
  draws(n, f, list, c);
  builder(n, f, c);
  adds(n, f, list, c);
  stores(n, f, c);
}

module.exports = { deeds, DRAWS };

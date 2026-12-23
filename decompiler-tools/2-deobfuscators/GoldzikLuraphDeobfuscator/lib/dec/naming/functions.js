'use strict';
// Names for functions: from the field or event they are attached to, else from what they return, else from what they do.
const { str, has, stateOf } = require('./describe');
const { ACTION, words, camel, pascal, singular, plural, glue, cap, splitVerb } = require('./words');
const { Votes, VAGUE, contexts, signalFor } = require('./variables');
const { unparen, fieldOf, mentions, onlyWaits } = require('./nodes');
const { draggable } = require('./ui');
const { known, own } = require('./known');
const { optionSource } = require('./elements');
const { deeds } = require('./deeds');
const { effects } = require('./effects');
const { feature } = require('./features');
const RBX = require('./roblox'), FX = require('./fivem'), CS = require('./csgo'), BOT = require('./bot');

const OBJECT_NOISE = /(Remote|Event|Function|RemoteEvent|RemoteFunction|Signal|Bindable)$/;

// Every meaningful thing the function does, in order, without waits, prints of the debug kind and calls of plain library functions.
function actions(n, f) {
  if (f.actionList) return f.actionList;
  const out = [];
  for (const a of f.acts) {
    if (a.k === 'call') {
      const path = n.called(a.node.f), run = RUNNERS.test(path) ? started(a) : null;
      if (run) out.push(run);
      else if (!path || !PLAIN.test(path)) out.push({ ...a, path });
    } else if (a.k === 'method') {
      if (!LOOKUP.test(a.node.name)) out.push({ ...a, path: a.node.name });
    } else out.push({ ...a, path: null });
  }
  return f.actionList = out;
}
const RUNNERS = /^(?:pcall|task\.spawn|task\.defer|spawn|coroutine\.wrap)$/;
// pcall(library.Notify, library, text) is library:Notify(text), pcall(refresh) is refresh()
function started(a) {
  const [f, ...rest] = a.node.a;
  if (!f) return null;
  if (f.t === 'local_') return { ...a, node: { t: 'call', f, a: rest }, path: '' };
  if (f.t !== 'index' || f.k.t !== 'str' || LOOKUP.test(f.k.v)) return null;
  const self = rest[0] && rest[0].t === f.o.t && (f.o.t === 'local_' ? rest[0].b === f.o.b : true);
  return { ...a, k: 'method', node: { t: 'method', o: f.o, name: f.k.v, a: self ? rest.slice(1) : rest }, path: f.k.v };
}
const PLAIN = new RegExp('^(?:(?:string|math|table|bit32|bit|utf8|os|coroutine|debug|buffer|Vector3|Vector2|CFrame|Color3|UDim2|UDim|TweenInfo|' +
  'Enum|json|Random|RaycastParams|OverlapParams|NumberRange|vector)\\..*|pairs|ipairs|next|type|typeof|tostring|tonumber|select|pcall|xpcall|unpack|' +
  'assert|error|setmetatable|getmetatable|rawget|rawset|rawequal|tick|time|wait|Wait|Citizen\\.Wait|task\\.\\w+|spawn|delay|CreateThread|' +
  'Citizen\\.CreateThread|print|warn|require|newcclosure|vector3|vec3|vector2|vector4|GetHashKey|SetTimeout)$');
const LOOKUP = new RegExp('^(?:GetService|FindFirst\\w+|WaitForChild|IsA|GetChildren|GetDescendants|GetPlayers|Lerp|lower|upper|sub|gsub|format|find|' +
  'match|gmatch|rep|split|byte|len|Dot|Cross|GetAttribute|IsDescendantOf|Wait|wait|GetTagged|IsLoaded|ToObjectSpace|PointToObjectSpace)$');

function nameFunction(n, f) {
  const c = new Votes();
  attached(n, f, c);
  const formula = n.formulas.functions.get(f);
  if (formula) c.add(...formula);
  const best = c.best();
  if (best && best.s >= 74) return best;
  const helper = known(n, f);
  if (helper) c.add(helper.name, 82, helper.alt);
  const what = feature(n, f);
  if (what) c.add(what.name, what.s, what.alt);
  if (draggable(n, f)) c.add('makeDraggable', 78, ['enableDragging']);
  if (isEntry(n, f)) c.add('main', 72, ['init', 'run']);
  const source = optionSource(n, f);
  if (source) c.add(source, 66);
  if (!ignored(f)) returnsWhat(n, f, c);
  doesWhat(n, f, c);
  for (const name of c.m.keys()) if (LETTER.test(name)) c.m.delete(name);
  return c.best();
}
const LETTER = /^[a-z]+(?:Valid)?[A-Z]\d*$/; // a function that handles x is not called handleX

// Is the function only called for what it does? Then what it gives back has nothing to say.
function ignored(f) {
  return f.calls.length > 0 && Boolean(f.v) && f.v.uses.every(u => u.r === 'call') && f.calls.every(x => x.s && x.s.t === 'call' && unparen(x.s.e) === x.node);
}

// The whole script wrapped into a function that is called once.
function isEntry(n, f) {
  if (f.parent !== n.c.main || f.params.length || f.calls.length !== 1 || f.acts.length < 60) return false;
  const [call] = f.calls;
  return call.F === n.c.main && !call.loop;
}

// ---- where the function goes ---------------------------------------------------------------------------------------------

function attached(n, f, c) {
  if (f.slot && f.slot.name) {
    const own = camel(f.slot.name);
    if (own) c.add(own, 86, [own + 'Impl']);
  }
  if (!f.v) return;
  for (const { r, p, x } of contexts(f)) {
    if (r === 'assign' && x && x.t === 'global') c.add(camel(x.v), 84);
    else if (r === 'assign' && x && x.t === 'index' && x.k.t === 'str' && !/^__/.test(x.k.v)) c.add(camel(x.k.v), 80);
    else if (r === 'item' && x.k && x.k.t === 'str') {
      const title = n.elementTitle(p);
      if (RBX.UI_CALLBACK_KEYS.test(x.k.v)) {
        if (title) c.add(titled(title), 80);
      } else if (!/^__/.test(x.k.v)) c.add(camel(x.k.v), 80);
      else c.add(camel(x.k.v.slice(2)) + 'Handler', 72);
    } else if (r === 'arg') argument(n, p, x, c);
  }
}

// "Auto Farm" -> onAutoFarm, "Sell All" -> sellAll
function titled(title) {
  const name = camel(title);
  return name && ACTION.test(title) ? name : name && 'on' + cap(name);
}

function argument(n, call, i, c) {
  const signal = signalFor({ r: 'arg', p: call, x: i }), event = signal && n.signalName(signal, 0);
  if (event) return void c.add(/^on[A-Z]/.test(event) ? event : 'on' + cap(event), 80);
  if (call.t === 'method') {
    if (call.name === 'BindToRenderStep') c.add('on' + cap(camel(str(call.a[0]) || '') || 'renderStep'), 76);
    else if (call.name === 'BindAction') c.add('on' + cap(camel(str(call.a[0]) || '') || 'action'), 76);
    else if (RBX.UI_ELEMENT.test(call.name)) {
      const title = n.title(call.a);
      if (title) c.add(titled(title), 80);
    }
    return;
  }
  const path = n.global(call.f), first = str(call.a[0]);
  for (const host of [CS, BOT, FX]) {
    const named = host.handler(n, path, call);
    if (named) return void c.add(named[0], named[1]);
  }
  if (path === 'table.sort') c.add('compare', 74, ['sortByOrder']);
  else if (path === 'hookmetamethod' && str(call.a[1])) c.add('on' + pascal(str(call.a[1])), 78);
  else if (path === 'hookfunction') c.add('hook', 60, ['replacement']);
  else if (path === 'xpcall' && i === 1) c.add('onError', 72, ['handleError']);
  else if (path === 'RegisterCommand' && first) c.add(camel(first + ' command'), 78);
  else if (/^(RegisterNetEvent|RegisterServerEvent|AddEventHandler|RegisterNUICallback)$/.test(path) && first) {
    const event = camel(first.split(':').pop());
    if (event) c.add(/^on[A-Z]/.test(event) ? event : 'on' + cap(event), 78);
  }
}

// ---- what it returns ---------------------------------------------------------------------------------------------------

function returnsWhat(n, f, c) {
  const lists = f.rets.filter(r => r.length);
  if (!lists.length) return;
  const firsts = lists.map(r => unparen(r[0]));
  const real = firsts.filter(e => e.t !== 'nil');
  if (!real.length) return;
  if (real.every(e => e.t === 'local_' && f.params.some(p => p.b === e.b))) { // gives back what it got
    const p = f.params.find(x => x.b === real[0].b);
    if (p.name && p.score >= 50 && p.name !== 'self' && !VAGUE.has(p.name)) c.add('setup' + cap(p.name), 48, ['wrap' + cap(p.name)]);
    return;
  }
  const constants = real.filter(e => e.t === 'true' || e.t === 'false');
  if (constants.length === real.length) {
    if (constants.length > 1) predicate(n, f, c);
    return;
  }
  const d = n.result(f, 0, 0, null, true);
  if (!d) return;
  if (real.every(e => connects(n, e))) { // return button.MouseButton1Click:Connect(...)
    const what = (d.n || '').replace(/[cC]onnection$/, '');
    c.add('connect' + (what && cap(what)), 62);
    return;
  }
  if (d.k === 'boolean') {
    if (d.n) c.add(/^(is|has|can|should)[A-Z]/.test(d.n) ? d.n : 'is' + cap(d.n), Math.min(d.s + 6, 68));
    else predicate(n, f, c);
    return;
  }
  const takers = f.results.map(({ v, i }) => (i ? null : v)).filter(v => v && v.name && v.score >= 60 && !VAGUE.has(v.name) && !/^(success|result|data|response)$/.test(v.name));
  const what = takers.length && inCommon(takers.map(v => v.name)); // local library = f()
  const how = what && returnVerb(n, f, real, { n: what, k: takers[0].kind });
  if (how) c.add(how + cap(what), Math.min(takers[0].score - 10, 64));
  if (!d.n || d.s < 36 || d.n === 'list') { // only the kind of the result is known
    const plain = d.k === 'table' ? (f.looped ? 'collectItems' : 'getData') : d.k === 'string' ? 'getText' : d.k === 'number' ? 'getNumber' : null;
    if (plain) c.add(plain, 29);
    return;
  }
  if (VAGUE.has(d.n) || /^(result|data|response|contents|text|number|vector3)$/.test(d.n)) {
    if (f.acts.some(a => a.k === 'call' && n.global(a.node.f) === 'require')) c.add('loadModule', 60, ['tryRequire']);
    d.s = Math.min(d.s, 38);
  }
  const verb = returnVerb(n, f, real, d);
  if (verb) c.add(verb + cap(d.n), Math.min(d.s, 70), d.alt ? d.alt.map(x => verb + cap(x)) : null);
}

// The name all the results have, or its last word: TweenService, HttpService -> Service
function inCommon(names) {
  if (new Set(names).size === 1) return names[0];
  const last = new Set(names.map(name => words(name).pop()));
  return last.size === 1 ? [...last][0] : null;
}

function connects(n, e) {
  e = unparen(e);
  const v = e.t === 'local_' && n.vars.get(e.b);
  if (v && v.defs.length === 1 && v.defs[0].e) e = unparen(v.defs[0].e);
  return e.t === 'method' && /^(?:[cC]onnect|Once|[cC]onnectParallel)$/.test(e.name);
}

// return table.find(ownedPets, name) ~= nil -> Owned
function membership(n, f, p) {
  for (const e of own(f).exprs) {
    let list = null;
    if (e.t === 'index' && e.k.t !== 'str' && mentions(e.k, p.b)) list = e.o;
    else if (e.t === 'call' && /^(?:table|string)\.find$/.test(n.global(e.f)) && e.a[1] && mentions(e.a[1], p.b)) list = e.a[0];
    else if (e.t === 'method' && e.name === 'find' && e.a[0] && mentions(e.a[0], p.b)) list = e.o;
    const d = list && n.describe(list), state = d && d.s >= 45 && stateOf(d.n);
    if (state) return state;
  }
  return null;
}

// A function that answers a question about its parameter: "return p.Character ~= nil and ..."
function predicate(n, f, c) {
  const words = new Map();
  if (f.acts.length <= 4) for (const a of f.acts) if (a.k === 'method' && a.node.name === 'IsA' && str(a.node.a[0])) words.set('is' + pascal(str(a.node.a[0])), 50);
  for (const [name, s] of words) c.add(name, s);
  const p = f.params[0];
  const state = p && membership(n, f, p), looksAt = p && p.uses.some(u => /^(?:field|method|idx|un)$/.test(u.r)); // or does it only look for it somewhere?
  if (state) c.add('is' + state, 66, p.name ? ['is' + cap(p.name) + state] : null);
  if (p && p.name && p.score >= 50 && p.name !== 'self') c.add((looksAt ? 'isValid' : 'check') + cap(p.name), 46, [(looksAt ? 'check' : 'isAllowed') + cap(p.name)]);
  else c.add('check', 34, ['isAllowed', 'canRun']);
}

// Functions of the hosts that make a new object.
const CREATES = /^(?:Instance|Drawing|HUD|Timer)\.new$|^HUD$|^Create[A-Z]|^ui\.new_\w+$/;

function returnVerb(n, f, real, d) {
  if (/^(get|find|create|is|has|new|on)[A-Z]/.test(d.n)) return null;
  let creates = false, reads = false, fetches = false;
  for (const a of f.acts) {
    if (a.k === 'call') {
      const path = n.called(a.node.f);
      if (path === 'setmetatable' || CREATES.test(path)) creates = true;
      else if (/^(readfile|LoadResourceFile|io\.open|loadfile|isfile)$/.test(path)) reads = true;
      else if (/^(request|http_request|syn\.request|http\.request|https\.request|PerformHttpRequest)$/.test(path)) fetches = true;
      else if (/^Create[A-Z]\w+$/.test(path)) creates = true;
    } else if (a.k === 'method' && /^(HttpGet|HttpGetAsync|RequestAsync|GetAsync|InvokeServer)$/.test(a.node.name)) fetches = true;
  }
  if (creates && real.some(e => e.t === 'local_' && isCreated(n, e.b))) return 'create';
  if (creates && real.some(e => e.t === 'call' && n.global(e.f) === 'setmetatable')) return 'new';
  if (fetches) return 'fetch';
  if (reads) return 'load';
  if (/^(?:url|path)$/.test(d.n) && real.every(e => e.t === 'bin' && e.op === '..')) return 'build';
  if (f.looped && d.k === 'string' && real.some(e => e.t === 'local_' && grows(n, e.b))) return 'build';
  if (f.looped && real.some(e => e.t === 'local_')) return d.k === 'table' ? 'collect' : 'find';
  if (d.n === 'distance') return 'get';
  if (d.k === 'number' && real.every(e => e.t === 'bin' || (e.t === 'call' && /^math\./.test(n.global(e.f))))) return 'calculate';
  if (d.k === 'string' && f.params.length) return 'format';
  return 'get';
}
// text = text .. line
const grows = (n, b) => n.vars.get(b).defs.some(d => d.e && unparen(d.e).t === 'bin' && unparen(d.e).op === '..' && mentions(d.e, b));
function isCreated(n, b) {
  const v = n.vars.get(b);
  return !!v && v.defs.some(d => d.e && d.e.t === 'call' && CREATES.test(n.global(d.e.f)));
}

// ---- what it does --------------------------------------------------------------------------------------------------------

function doesWhat(n, f, c) {
  const list = actions(n, f);
  loopFlag(n, f, c);
  failureText(n, f, c);
  const remotes = new Map(), calls = new Map(), sets = new Map();
  let removed = 0, notified = 0, target = null;
  for (const a of list) {
    if (a.k === 'method') {
      const { node } = a;
      if (/^(FireServer|InvokeServer|Fire|FireClient|FireAllClients)$/.test(node.name)) {
        const name = remoteName(n, node);
        if (name) remotes.set(name, (remotes.get(name) || 0) + 1);
      } else if (/^(Destroy|Remove|ClearAllChildren|Disconnect)$/.test(node.name)) {
        removed++;
        target = target || node.o;
      } else if (/^(Notify|SetCore|MakeNotification|Notification|CreateNotification)$/.test(node.name)) notified++;
      else methodAction(n, f, node, c);
    } else if (a.k === 'call') {
      if (/^TriggerServerEvent$|^TriggerClientEvent$|^TriggerEvent$/.test(a.path)) {
        const event = str(a.node.a[0]) && camel(str(a.node.a[0]).split(':').pop());
        if (event) remotes.set(event, (remotes.get(event) || 0) + 1);
      } else callAction(n, f, a, c, calls);
    } else if (a.node.t === 'index' && a.node.k.t === 'str') {
      const key = a.node.k.v;
      sets.set(key, (sets.get(key) || 0) + 1);
      if (/^(CFrame|Position)$/.test(key) && f.params.length && /root|character|part/i.test((n.describe(a.node.o) || {}).n || '')) c.add('teleportTo', 60, ['moveTo']);
    }
  }
  if (remotes.size === 1 && list.length <= 6) {
    const [name] = remotes.keys();
    c.add(ACTION.test(name) ? name : 'fire' + cap(name), 66);
  } else if (remotes.size) {
    const [name] = [...remotes].sort((x, y) => y[1] - x[1])[0];
    c.add(ACTION.test(name) ? name : 'fire' + cap(name), 46);
  }
  if (notified && list.length <= 3) c.add('notify', 62, ['showNotification']);
  if (removed && list.length <= removed + 2) {
    const d = target && n.describe(target), noun = d && d.n && d.s >= 40 ? d.n : null;
    c.add(list.some(a => a.k === 'method' && a.node.name === 'Disconnect') ? 'disconnect' + (noun && !/^connection/.test(noun) ? cap(noun) : 'All') : noun ? 'clear' + cap(f.looped && plural(noun) || noun) : 'cleanUp', 52);
  }
  if (!list.length && f.acts.some(a => a.k === 'call' && /^(task\.wait|wait|Wait|Citizen\.Wait|os\.clock|tick)$/.test(n.global(a.node.f))) && f.looped) {
    c.add('waitFor', 54, ['pause']);
  }
  onlyPrints(n, f, list, c);
  deeds(n, f, list, c);
  propertySets(n, f, list, sets, c);
  tableOps(n, f, c);
  effects(n, f, list, c);
  fallback(n, f, list, c);
}

// "Remotes.Shop.BuyItem:FireServer()" -> buyItem; remote:FireServer("Buy", x) -> buy
function remoteName(n, node) {
  const first = str(node.a[0]);
  const d = n.describe(node.o);
  const own = d && d.n && d.s >= 45 ? camel(d.n.replace(OBJECT_NOISE, '') || d.n) : null;
  if (first && first.length <= 30 && /^[A-Za-z][\w ]*$/.test(first) && (!own || ACTION.test(first) || !ACTION.test(own))) return camel(first);
  return own;
}

function methodAction(n, f, node, c) {
  const few = f.acts.length <= 14;
  switch (node.name) {
    case 'Kick': c.add('kickPlayer', few ? 58 : 36); return;
    case 'Create': if (few && f.params.length) c.add('tween', 54, ['tweenTo', 'animate']); return;
    case 'MoveTo': c.add('moveTo', few ? 58 : 38); return;
    case 'EquipTool': c.add('equipTool', few ? 62 : 44); return;
    case 'Teleport': case 'TeleportToPlaceInstance': case 'TeleportAsync': c.add('teleport', few ? 58 : 40, ['rejoin', 'serverHop']); return;
    case 'SendKeyEvent': c.add('pressKey', few ? 62 : 40); return;
    case 'SendMouseButtonEvent': case 'ClickButton1': case 'Button1Down': c.add('click', few ? 58 : 38); return;
    case 'LoadAnimation': c.add('playAnimation', few ? 62 : 42); return;
    case 'JSONEncode': c.add('save', 30); return;
  }
}

function callAction(n, f, a, c, calls) {
  const few = f.acts.length <= 14;
  switch (a.path) {
    case 'fireproximityprompt': c.add('firePrompt', few ? 60 : 42); return;
    case 'fireclickdetector': c.add('clickDetector', few ? 56 : 38); return;
    case 'firetouchinterest': c.add('touchPart', few ? 62 : 44); return;
    case 'setclipboard': case 'toclipboard': c.add('copyToClipboard', few ? 62 : 40); return;
    case 'writefile': case 'SaveResourceFile': c.add('saveFile', few ? 60 : 44, ['saveConfig']); return;
    case 'readfile': c.add('loadFile', few ? 52 : 38, ['loadConfig']); return;
    case 'keypress': c.add('pressKey', few ? 60 : 38); return;
    case 'request': case 'http_request': case 'syn.request': c.add('sendRequest', few ? 60 : 42, ['sendWebhook']); return;
    case 'RequestModel': c.add('loadModel', few ? 66 : 40); return;
    case 'RequestAnimDict': c.add('loadAnimDict', few ? 66 : 40); return;
    case 'DrawText': case 'EndTextCommandDisplayText': case 'DrawText3D': c.add('drawText', few ? 60 : 36); return;
    case 'DrawMarker': c.add('drawMarker', few ? 56 : 36); return;
    case 'SendNUIMessage': c.add('sendNuiMessage', few ? 56 : 32); return;
    case 'SetEntityCoords': case 'SetEntityCoordsNoOffset': c.add('teleport', few ? 58 : 40); return;
    case 'DeleteEntity': case 'DeleteVehicle': c.add('deleteVehicle', few ? 56 : 38); return;
    case 'CreateVehicle': c.add('spawnVehicle', few ? 62 : 46); return;
    case 'CreatePed': c.add('spawnPed', few ? 62 : 46); return;
    case 'AddBlipForCoord': c.add('createBlip', few ? 62 : 46); return;
    case 'os.exit': c.add('quit', 50); return;
    case 'table.insert': return;
  }
  const g = n.c.callee(a.node);
  const name = g && g !== f ? (g.v ? g.v.score >= 60 && g.v.name : g.slot && camel(g.slot.name)) : null;
  if (name) calls.set(name, (calls.get(name) || 0) + 1);
  else if (a.path && /^[A-Z][a-z]+[A-Z]/.test(a.path) && !a.path.includes('.') && n.fivem) c.add(camel(a.path), f.acts.length <= 2 ? 50 : 24);
}

// while autoFarm do ... end  /  if not autoFarm then return end
function loopFlag(n, f, c) {
  for (const s of f.loops) {
    if (s.t !== 'while' || onlyWaits(s)) continue;
    const e = unparen(s.c), d = e.t === 'local_' || e.t === 'index' ? n.describe(e) : null;
    if (d && d.n && d.s >= 45) {
      const name = d.n.replace(/^is(?=[A-Z])|Enabled$/g, '');
      if (name) c.add(camel(name + ' loop'), 62);
      return;
    }
    const inner = s.b.find(x => x.t === 'if');
    const cond = inner && unparen(inner.cl[0].c), g = cond && (cond.t === 'local_' || cond.t === 'index') ? n.describe(cond) : null;
    if (g && g.n && g.s >= 55) {
      c.add(camel(g.n.replace(/^is(?=[A-Z])|Enabled$/g, '') + ' loop'), 58);
      return;
    }
  }
}

// warn("Failed to load the config: " .. err)
function failureText(n, f, c) {
  for (const a of f.acts) {
    if (a.k === 'set') continue;
    for (const x of a.node.a) {
      let e = unparen(x);
      while (e.t === 'bin' && e.op === '..') e = unparen(e.l);
      const text = str(e), m = text && /\b(?:failed|unable|could not|couldn'?t|cannot|can'?t|error)(?: to| while| when)? ([a-z]+(?:ing)?(?: [\w']+){1,3})/i.exec(text);
      if (!m) continue;
      const ws = words(m[1].replace(/\b(the|a|an|your|this|that|because|for|from|with|in|on|of|to)\b.*$/i, x2 => (/^(the|a|an|your|this)\b/i.test(x2) ? x2.replace(/^\w+ /, '') : '')));
      if (ws.length && ws.length <= 4 && ACTION.test(ws[0].replace(/ing$/, '')) || ws.length > 1 && splitVerb(camel(ws.join(' ')) || '')) c.add(camel(ws.join(' ')), 60);
      return;
    }
  }
}

function onlyPrints(n, f, list, c) {
  if (list.length) return;
  const prints = f.acts.filter(a => a.k === 'call' && /^(print|warn|io\.write|error)$/.test(n.global(a.node.f)));
  if (!prints.length || prints.length < f.acts.filter(a => a.k !== 'set').length / 2) return;
  if (f.params.length) c.add(n.global(prints[0].node.f) === 'warn' ? 'logWarning' : 'log', 58, ['printMessage']);
  else c.add('printInfo', 44, ['report']);
}

// What setting a property to true or false means
const SWITCHED = { Visible: ['show', 'hide'], Enabled: ['enable', 'disable'], Anchored: ['anchor', 'unanchor'] };

// function(on) humanoid.WalkSpeed = on end -> setWalkSpeed; label.Text = ... -> updateLabel
function propertySets(n, f, list, sets, c) {
  if (!sets.size) return;
  const share = [...sets.values()].reduce((a, b) => a + b, 0) / list.length;
  if (share < 0.6 && list.length > 3) return;
  const [key, count] = [...sets].sort((a, b) => b[1] - a[1])[0];
  const one = sets.size === 1 || count > 1;
  const objects = list.filter(a => a.k === 'set' && a.node.t === 'index' && a.node.k.v === key).map(a => n.describe(a.node.o));
  const object = objects[0] && objects[0].n && objects[0].s >= 45 && objects[0].n !== 'self' ? objects[0].n : null;
  const name = camel(key);
  if (!name) return;
  const values = list.filter(a => a.k === 'set' && a.node.t === 'index' && a.node.k.v === key).map(a => a.value && unparen(a.value));
  if (sets.size === 1 && SWITCHED[key] && !f.params.some(p => values.some(e => e && e.t === 'local_' && e.b === p.b))) {
    const state = ['true', 'false'].find(t => values.every(e => e && e.t === t));
    const verb = state && SWITCHED[key][state === 'true' ? 0 : 1], noun = object && (f.looped && plural(object) || object);
    if (verb) c.add(noun ? verb + cap(noun) : verb, 62, noun ? [verb] : null);
  }
  if (key === 'Value' && object && one) { // coins.Value = coins.Value + amount -> addCoins, status.Value = text -> setStatus
    const noun = object.replace(/(?:Value|Object)$/, '') || object, [e] = values;
    const more = e && e.t === 'bin' && /^[-+]$/.test(e.op) && fieldOf(unparen(e.l)) === 'Value';
    c.add((more ? (e.op === '+' ? 'add' : 'remove') : 'set') + cap(noun), 61);
  } else if (one && sets.size === 1) c.add('set' + cap(name), f.params.length ? 60 : 50, object ? ['set' + cap(glue(object, name) || name)] : null);
  else if (object) c.add('update' + cap(object), 48);
}

function tableOps(n, f, c) {
  const inserts = f.acts.filter(a => a.k === 'call' && n.global(a.node.f) === 'table.insert');
  if (inserts.length !== 1 || !inserts[0].node.a.length || f.acts.length > 3 || f.rets.some(r => r.length && !(r.length === 1 && r[0].t === 'local_' && f.params.some(p => p.b === r[0].b)))) return;
  const d = n.describe(inserts[0].node.a[0]), one = d && d.n && d.s >= 45 ? singular(d.n) : null;
  if (one) c.add('add' + cap(one), d.n === 'callbacks' ? 52 : 58);
  else if (f.params.length && unparen(inserts[0].node.a[inserts[0].node.a.length - 1]).t === 'table') c.add('addEntry', 44, ['push']);
}

// Something better than "fn12": the object most of the work is done on.
function fallback(n, f, list, c) {
  const nouns = new Map();
  for (const a of list) {
    const o = a.k === 'method' ? a.node.o : a.k === 'set' && a.node.t === 'index' ? a.node.o : null;
    const own = o && o.t === 'local_' && n.vars.get(o.b);
    if (own && own.role === 'local' && own.F === f && own.defs.some(x => x.e && unparen(x.e).t === 'table')) continue; // a table for its own use
    const d = o && n.describe(o);
    if (d && d.n && d.s >= 45 && d.n !== 'self' && !/^(LocalPlayer|camera|workspace|game|options)$/.test(d.n) && !/^[A-Z]/.test(d.n)) nouns.set(d.n, (nouns.get(d.n) || 0) + (a.k === 'set' ? 2 : 1));
  }
  const top = [...nouns].sort((a, b) => b[1] - a[1])[0];
  const p = f.params[0];
  if (p && p.name && p.score >= 50 && p.name !== 'self' && !/^(value|enabled|callback|text|key|item)$/.test(p.name)) c.add('handle' + cap(p.name), 38, ['process' + cap(p.name)]);
  if (top) c.add('update' + cap(top[0]), 36, ['handle' + cap(top[0])]);
}

module.exports = { nameFunction, ACTION, has };

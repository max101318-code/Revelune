'use strict';
// Elements of UI libraries: a toggle titled "Auto Farm" tells what the variable set by its callback, its list of options and the callback are.
const { contexts } = require('./variables');
const { words, camel, singular, glue, cap } = require('./words');
const { unparen, mentions } = require('./nodes');
const RBX = require('./roblox');

const kindOf = method => {
  const m = method && RBX.UI_ELEMENT.exec(method);
  return m ? RBX.UI_NOUN[m[1]] || m[1] : null;
};

/** The element a function is the callback of: { title: "Auto Farm", kind: "Toggle", call }; null for other functions. */
function elementOf(n, f) {
  if (f.element !== undefined) return f.element;
  f.element = null;
  for (const { r, p, x } of contexts(f)) {
    let title = null, kind = null, call = p;
    if (r === 'item' && x.k && x.k.t === 'str' && RBX.UI_CALLBACK_KEYS.test(x.k.v)) {
      call = n.uiTables.get(p);
      title = n.title([p]);
      kind = kindOf(call && call.name);
    } else if (r === 'arg' && p.t === 'method' && RBX.UI_ELEMENT.test(p.name)) {
      title = n.title(p.a);
      kind = kindOf(p.name);
    }
    if (title) return f.element = { title, kind, call };
  }
  return null;
}

// toggle:OnChanged(function(value) ... end): the element is known by the name of its variable, which may still change
function elementOfHandler(n, f) {
  if (f.role !== 'arg' || f.p.t !== 'method' || !/^(?:OnChanged|onChanged|OnClick)$/.test(f.p.name)) return null;
  const d = n.describe(f.p.o), m = d && d.n && /^(\w+?)(Toggle|Slider|Dropdown|Input|Keybind|ColorPicker)$/.exec(d.n);
  return m ? { title: m[1], kind: m[2] } : null;
}

/** Name for the setting an element changes: autoFarmEnabled, selectedFruit, walkSpeed, flyKey */
function settingName({ title, kind }, isFlag) {
  const name = camel(title);
  if (!name) return null;
  switch (kind) {
    case 'Slider': case 'Input': return name;
    case 'Dropdown': return chosen(name);
    case 'Keybind': return glue(name, 'Key');
    case 'ColorPicker': return glue(name, 'Color');
    case 'Toggle': return switchedOn(name);
  }
  return isFlag ? switchedOn(name) : name;
}

// "Select Fruit" -> selectedFruit, "Fruit" -> selectedFruit
function chosen(name) {
  const w = words(name);
  if (/^(?:select|selected|choose|pick)$/i.test(w[0])) w.shift();
  const rest = w.length && camel(w.join(' '));
  return rest ? 'selected' + cap(rest) : null;
}

// "Enable ESP" -> espEnabled, "Auto Farm" -> autoFarmEnabled
function switchedOn(name) {
  const w = words(name);
  if (w.length > 1 && /^(?:enable|toggle|activate)$/i.test(w[0])) w.shift();
  if (/^enabled?$/i.test(w[w.length - 1])) w.pop();
  const rest = w.length && camel(w.join(' '));
  return rest ? rest + 'Enabled' : 'isEnabled';
}

/** Votes for a local that callbacks of elements change: minRank = ranks[tostring(selected)] */
function setting(n, v, c) {
  for (const d of v.defs) {
    if (!d.e || d.F === v.F) continue;
    for (let f = d.F; f && f !== v.F; f = f.parent) {
      const element = elementOf(n, f) || elementOfHandler(n, f), [p] = f.params;
      if (!element || !p) continue;
      const e = unparen(d.e), direct = e.t === 'local_' && e.b === p.b;
      if (!direct && !mentions(e, p.b)) break;
      const name = settingName(element, v.kind === 'boolean' || (direct && p.kind === 'boolean'));
      if (name) c.add(name, direct ? 84 : 78, element.kind === 'Dropdown' ? [camel(element.title)] : null);
      return;
    }
  }
}

/** Votes for the list a dropdown offers: { Name = "Select Fruit", Options = fruits } -> fruitOptions */
function options(n, v, c) {
  for (const u of v.uses) {
    const name = u.r === 'item' && optionList(n, u.p, u.x);
    if (name) c.add(name, 63);
  }
}

function optionList(n, table, item) {
  if (!item.k || item.k.t !== 'str' || !/^(?:Options|Values|List|Choices|Items|options|values|list|items)$/.test(item.k.v)) return null;
  const call = n.uiTables.get(table);
  if (!call || kindOf(call.name) !== 'Dropdown') return null;
  return optionsOf(n.title([table]));
}

// "Select Fruit" -> fruitOptions
function optionsOf(title) {
  const name = title && chosen(camel(title) || ''), what = name && camel(words(name).slice(1).join(' '));
  return what ? glue(singular(what) || what, 'Options') : null;
}

// ---- tables with settings --------------------------------------------------------------------------------------------------------

const VALUE_KEY = /^(?:Default|default|CurrentValue|CurrentOption|CurrentKeybind|StartingValue|Value|value)$/;

// Properties of engine objects: a callback that changes one of them stores no setting.
const PROPERTY = new RegExp('^(?:Visible|Text|Size|Position|CFrame|Value|Parent|Transparency|Color3?|Thickness|Radius|Filled|NumSides|Volume|WalkSpeed|JumpPower|' +
  'JumpHeight|HipHeight|FieldOfView|Brightness|ClockTime|FogEnd|FogStart|Gravity|Enabled|Anchored|CanCollide|Image|Font|TextSize|ZIndex|Rotation|\\w+Color3|\\w+Transparency|\\w+Offset)$');

/** Variables that hold settings of the user interface: callbacks store the choice in them, elements show their fields. Map: variable -> calls of the elements */
function settingsUses(n) {
  if (n.settingsUses) return n.settingsUses;
  const uses = n.settingsUses = new Map();
  const note = (e, call) => {
    e = unparen(e);
    while (e.t === 'bin' && (e.op === 'or' || e.op === 'and')) e = unparen(e.l);
    const o = e.t === 'index' ? unparen(e.o) : e, v = e.t === 'index' && o.t === 'local_' && n.vars.get(o.b);
    if (!v || (PROPERTY.test(e.k.v) && !v.defs.some(d => d.e && unparen(d.e).t === 'table'))) return;
    if (!uses.has(v)) uses.set(v, []);
    uses.get(v).push(call);
  };
  // { Title = "Auto Farm", Default = settings.AutoFarm }
  for (const [table, call] of n.uiTables) for (const it of table.it) if (it.k && VALUE_KEY.test(it.k.v)) note(it.v, call);
  for (const f of n.c.funcs) { // Callback = function(enabled) settings.AutoFarm = enabled end
    const [p] = f.params, element = p && elementOf(n, f);
    if (element) for (const a of f.acts) if (a.k === 'set' && a.value && mentions(a.value, p.b)) note(a.node, element.call);
  }
  // data["Choose Bait"], a key that is the title of an element
  for (const v of n.vars.values()) {
    const keys = new Set(v.uses.filter(u => u.r === 'field' && n.uiTitles.has(u.x)).map(u => u.x));
    if (keys.size > 1) uses.set(v, [...(uses.get(v) || []), ...keys].map(x => (typeof x === 'string' ? null : x)));
  }
  return uses;
}

function settings(n, v, c) {
  const calls = settingsUses(n).get(v);
  if (!calls || v.uses.filter(u => u.r === 'setfield' && u.x.v && u.x.v.t === 'func').length > 1) return; // a module that keeps values, too
  const place = placeOf(n, calls);
  c.add('settings', calls.length > 1 ? 65 : 57, [...(place ? [glue(place, 'Settings')] : []), 'config', 'options']);
}

// "playerEsp" when most of the elements are in the playerEspSection
function placeOf(n, calls) {
  const count = new Map();
  for (const call of calls) {
    if (!call) continue;
    const names = [call.o, call.a[0]].map(e => (e ? (n.describe(e) || {}).n : null));
    const m = names.map(name => /^([a-z]\w*?)(?:Section|Tab|Group|Groupbox|Page)$/.exec(name || '')).find(Boolean);
    if (m) count.set(m[1], (count.get(m[1]) || 0) + 1);
  }
  const [top] = [...count].sort((a, b) => b[1] - a[1]);
  return top && top[1] * 2 > calls.length && !/^(?:main|settings?|misc)$/i.test(top[0]) ? top[0] : null;
}

/** Name for a function that supplies the options of a dropdown: { Title = "Combo Files", Values = f() } -> getComboFileOptions */
function optionSource(n, f) {
  if (!n.optionSources) {
    n.optionSources = new Map();
    const note = (e, name) => {
      e = unparen(e);
      while (e.t === 'bin' && e.op === 'or') e = unparen(e.l);
      const g = e.t === 'call' && n.c.callee(e);
      if (g && name && !n.optionSources.has(g)) n.optionSources.set(g, 'get' + cap(name));
    };
    for (const [table, call] of n.uiTables) for (const it of table.it) if (kindOf(call.name) === 'Dropdown' && it.k) note(it.v, optionList(n, table, it));
    for (const { node } of n.c.calls) { // library:Dropdown(section, "Choose Bait", false, f(), "Save", callback)
      if (node.t !== 'method' || kindOf(node.name) !== 'Dropdown' || node.a.some(a => a.t === 'table' && n.uiTables.has(a) && n.title([a]))) continue;
      const what = optionsOf(n.title(node.a));
      for (const a of node.a) note(a, what);
    }
  }
  return n.optionSources.get(f) || null;
}

module.exports = { switchedOn, setting, settings, options, optionSource };

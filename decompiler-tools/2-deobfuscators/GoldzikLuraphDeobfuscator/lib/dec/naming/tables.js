'use strict';
// Names for tables the script makes itself: from the fields they have, from what is put in, from what is done with them.
const { GENERIC, str } = require('./describe');
const { camel, pascal, singular, plural, isPlural, cap, glue } = require('./words');
const { unparen, isNil, isTrue, refers } = require('./nodes');
const { sortOf } = require('./sorts');
const { isAppend } = require('./variables');
const RBX = require('./roblox');

/** The table constructor behind a value: {...}, setmetatable({...}, x), table.create(n); null for anything else. */
function constructor_(n, e) {
  e = unparen(e);
  if (!e) return null;
  if (e.t === 'table') return e;
  if (e.t !== 'call') return null;
  const path = n.global(e.f);
  if (path === 'setmetatable' && e.a.length) return constructor_(n, e.a[0]);
  return path === 'table.create' ? { t: 'table', it: [] } : null;
}

// ---- records ---------------------------------------------------------------------------------------------------------------

// What a record with these fields is. All fields of "all" have to be there, and one of "any" when it is given.
const SHAPES = [
  { name: 'request', all: ['Url'], any: ['Method', 'Headers', 'Body'] },
  { name: 'request', all: ['url'], any: ['method', 'headers', 'body'] },
  { name: 'payload', any: ['embeds', 'avatar_url', 'tts'] },
  { name: 'payload', all: ['content', 'username'] },
  { name: 'embed', all: ['title', 'color'], any: ['description', 'fields', 'thumbnail', 'footer', 'type', 'author'] },
  { name: 'embed', all: ['description', 'color'] },
  { name: 'field', all: ['name', 'value'], any: ['inline'] },
  { name: 'headers', any: ['Content-Type', 'content-type', 'User-Agent', 'Authorization'] },
  { name: 'cached', any: ['ExpiresAt', 'expiresAt', 'Expires', 'expires', 'CachedAt', 'cachedAt'], alt: ['cacheEntry', 'cache'] },
  { name: 'task', all: ['name', 'priority'], alt: ['job'] },
  { name: 'task', all: ['Name', 'Priority'], alt: ['job'] },
  { name: 'bounds', all: ['Width', 'Height'], any: ['X', 'x'] },
  { name: 'bounds', all: ['width', 'height'], any: ['x', 'left'] },
];

function shapeOf(keys) {
  const has = key => keys.has(key);
  return SHAPES.find(s => (!s.all || s.all.every(has)) && (!s.any || s.any.some(has))) || null;
}

/** Field name -> value for everything stored under a constant name, in the constructor or later. */
function fieldsOf(n, v, e) {
  const fields = new Map();
  for (const it of e.it) if (it.k && it.k.t === 'str') fields.set(it.k.v, it.v);
  for (const u of v.uses) if (u.r === 'setfield' && u.x.v && !fields.has(u.x.name)) fields.set(u.x.name, u.x.v);
  return fields;
}

const ELEMENT_NOUN = { Button: 'buttons', Toggle: 'toggles', Section: 'sections', Tab: 'tabs', Page: 'tabs', Slider: 'sliders', Label: 'labels', Group: 'groups', Dropdown: 'dropdowns' };

function record(n, v, e, c) {
  const fields = fieldsOf(n, v, e);
  if (!fields.size) return;
  const shape = shapeOf(fields);
  if (shape) c.add(shape.name, 66, shape.alt);
  const title = fields.size === 2 && fields.has('value') && str(fields.get('name') || {}); // { name = "Swords", value = ... } of an embed
  if (title && title.length <= 24 && camel(title)) c.add(glue(camel(title), 'Field'), 62, ['field']);
  const values = [...fields.values()].map(unparen).filter(x => x && !isNil(x));
  const functions = values.filter(x => x.t === 'func' || (n.describe(x) || {}).k === 'function').length;
  const listed = e.it.some(it => !it.k);
  if (functions === values.length && functions && !listed) c.add('helpers', 42, ['handlers', 'actions']);
  const nouns = new Map();
  for (const x of values) {
    const noun = elementNoun(n, x);
    if (noun) nouns.set(noun, (nouns.get(noun) || 0) + 1);
  }
  const elements = [...nouns.values()].reduce((a, b) => a + b, 0);
  if (elements < 2 || elements * 2 < values.length) return;
  const [[noun, count]] = [...nouns].sort((a, b) => b[1] - a[1]);
  c.add(count * 1.5 >= elements && ELEMENT_NOUN[noun] ? ELEMENT_NOUN[noun] : 'elements', 58, ['controls', 'widgets']);
}

// "Tab" for Window:CreateTab(...), "" for another element or a new GUI instance, null for other values
function elementNoun(n, e) {
  if (e.t === 'method') {
    const m = RBX.UI_ELEMENT.exec(e.name);
    if (m && /^(?:Create|Add|Make|New)/.test(e.name)) return RBX.UI_NOUN[m[1]] || m[1];
    return /^(?:Text|Frame|Button|Image|Label|Icon|Row|Box)$/.test(e.name) && e.a.some(a => a.t === 'table') ? 'Element' : null;
  }
  return e.t === 'call' && n.global(e.f) === 'Instance.new' && /^(?:Text|Image|Frame|UI|Scrolling|Canvas|Viewport)/.test(str(e.a[0]) || '') ? 'Element' : null;
}

// ---- collections -------------------------------------------------------------------------------------------------------------

const NO_KEY = /^(?:.|key|index|value|count|total|number|item|vector3|\w*(?:Count|Index))$/; // positions in a list say nothing about it
const NO_VALUE = /^(?:.|value|entry|number|count|total)$/;
const PLAIN_KEY = /^(?:name|id|text)$/; // says too little to be part of a name
const PLAYER_KEY = /^(?:src|source|playerId|serverId|userId|user_id|player)$/;
const PART_NAME = { now: 'lastTime', vector3: 'position', self: 'object', metatable: 'object' }; // what one of many is called
const noun = d => (d && d.n && d.s >= 40 ? d.n : null);

// t[k] = t[k] or {}: only the second part says what goes in
function firstValue(e, b) {
  if (!e || e.t !== 'bin' || e.op !== 'or') return e;
  const old = unparen(e.l);
  return old.t === 'index' && refers(unparen(old.o), b) ? unparen(e.r) : e;
}

// local inventory = Inventory.new(player): the class of an inventory
function objectName(n, v) {
  const slot = n.c.slots.get(`L${v.order}.new`);
  const found = slot && slot.fn && slot.fn.results.find(x => !x.i && x.v.name && x.v.score >= 60 && !/^(?:self|object|instance|result|value|new)$/i.test(x.v.name));
  return found ? pascal(found.v.name) : null;
}

// if item.Type == "Sword" then swords[item.Name] = item end
function sorted(n, v, c) {
  const puts = v.uses.filter(u => u.r === 'setidx' || (u.r === 'arg' && u.x === 0 && u.p.t === 'call' && n.global(u.p.f) === 'table.insert'));
  if (!puts.length) return;
  const names = new Set(puts.map(u => sortOf(n, u.s))), [name] = names;
  const noun = names.size === 1 && name && name.length <= 24 && camel(name);
  if (noun && !GENERIC.has(noun)) c.add(isPlural(noun) ? noun : plural(noun), 64);
}

/** A table built up by the code: named after what is put in. */
function filled(n, v, c) {
  const values = [], keys = [];
  let flags = 0, methods = 0, stored = 0;
  for (const u of v.uses) {
    if (u.r === 'setidx') {
      const e = firstValue(unparen(u.x.v), v.b), x = e && n.describe(e);
      if (isNil(e)) continue;
      if (isAppend(u.x.k, v.b)) { // the same as table.insert(v, e)
        appended(n, v, c, e, u);
        continue;
      }
      stored++;
      const k = noun(n.describe(u.x.k));
      if (k && !NO_KEY.test(k)) keys.push(k);
      if (isTrue(e) || (x && x.k === 'boolean')) flags++;
      else if (x && x.k === 'function') values.push('callback');
      else if (isChar(n, e)) values.push('character');
      else if (noun(x) && !NO_VALUE.test(x.n)) values.push(PART_NAME[x.n] || x.n);
    } else if (u.r === 'setfield' && u.x.v && u.x.v.t === 'func') methods++;
    else if (u.r === 'setfield' && u.x.name === '__index') {
      c.add('Class', 74, ['Object', 'prototype']);
      v.isClass = true;
      const made = objectName(n, v);
      if (made) c.add(made, 79, ['Class']);
    } else if (u.r === 'arg' && u.p.t === 'call' && u.x === 0 && n.global(u.p.f) === 'table.insert' && u.p.a.length > 1) {
      appended(n, v, c, unparen(u.p.a[u.p.a.length - 1]), u);
    }
  }
  if (flags && keys.length && !PLAIN_KEY.test(keys[0])) c.add('seen' + cap(plural(keys[0])), 58, ['known' + cap(plural(keys[0]))]);
  else if (flags && !values.length) c.add('lookup', 40, ['flags']);
  if (values.length) {
    const key = keys.find(k => k !== values[0] && !PLAIN_KEY.test(k)), list = plural(values[0]);
    c.add(key && key.length + values[0].length <= 24 ? values[0] + 'By' + cap(key) : list, 60, [list]);
  } else if (stored && keys.length && !flags) {
    const key = keys[0].replace(/^(?:lower|upper)(?=[A-Z])/, ''), owner = PLAYER_KEY.test(key) ? 'player' : camel(key.replace(/(?:Id|Name|Key)$/, ''));
    if (!owner || PLAIN_KEY.test(key)) c.add('dataBy' + cap(key), 46); // lowerName, id
    else c.add(owner + 'Data', 46, [camel('data by ' + keys[0])]);
  }
  if (methods > 1) c.add('Module', 46, ['module', 'helpers', 'api']);
}

// A list of records made in a loop over eggs: sortedEggs when it gets sorted, else eggEntries. (Other lists: listOf in variables.js)
function appended(n, v, c, e, u) {
  if (e.t !== 'table') return;
  const sorted = v.uses.some(x => x.r === 'arg' && x.p.t === 'call' && n.global(x.p.f) === 'table.sort');
  const source = loopSource(n, u.loop);
  if (source) {
    const one = singular(source), many = sorted ? 'sorted' + cap(source) : one + 'Entries';
    c.add(many, 56, sorted ? [one + 'Entries', source] : [one + 'List']);
  } else if (sorted) c.add('sortedEntries', 44, ['entries']);
}

// for name, egg in pairs(eggs): the plural noun the loop goes through
function loopSource(n, loop) {
  if (!loop || loop.t !== 'forin') return null;
  let e = unparen(loop.ex[0]);
  if (e.t === 'call' && /^(?:pairs|ipairs)$/.test(n.global(e.f))) e = e.a[0];
  else if (loop.ex.length > 1 && n.global(e) === 'next') e = loop.ex[1];
  const d = e && n.describe(e);
  if (!d || !d.n || d.s < 45 || !singular(d.n) || /^(?:children|descendants|entries|items|values|names|keys|labels|list)$/.test(d.n)) return null;
  return d.n[0].toLowerCase() + d.n.slice(1);
}

// Constants looked up by one sort of key: spawns[game.PlaceId] -> dataByPlaceId
function lookedUp(n, v, c, e) {
  if (!e.it.length || e.it.some(x => !x.k)) return;
  const keys = new Set(v.uses.filter(u => u.r === 'idx').map(u => noun(n.describe(u.p.k))));
  const [key] = keys;
  if (keys.size === 1 && key && !NO_KEY.test(key) && !isPlural(key)) c.add('dataBy' + cap(key.replace(/^(?:lower|upper)(?=[A-Z])/, '')), 45, ['lookup']);
}

// ---- settings ----------------------------------------------------------------------------------------------------------------

/** Tables of plain values: { AutoFarm = false, Range = 50 } are settings, { Busy = false, Target = nil } the state of something. */
function settings(n, v, c, e) {
  if (e.it.length < 2) return;
  const named = e.it.filter(x => x.k && x.k.t === 'str');
  if (named.length !== e.it.length) return;
  if (isSaved(n, v)) c.add('config', 64, ['settings', 'options']);
  const isPlain = x => /^(?:true|false|nil|num|str)$/.test(x.t) || (x.t === 'table' && !x.it.length);
  const simple = named.filter(x => isPlain(x.v)).length;
  if (simple * 3 < named.length * 2) return;
  const flags = named.filter(x => x.v.t === 'true' || x.v.t === 'false').length, empty = named.filter(x => x.v.t === 'nil').length;
  const written = v.uses.filter(u => u.r === 'setfield').length;
  if (empty && written) c.add('state', 56, ['status', 'progress']);
  else if (flags) c.add(written ? 'state' : 'config', 48, written ? ['settings', 'config'] : ['settings', 'options']);
  else c.add('config', 40, ['settings', 'options']);
}

// { { x = 0, y = -1 }, { x = 1, y = 0 } }: single steps are directions, other places are positions
function places(n, c, e) {
  const rows = e.it.map(it => unparen(it.v));
  if (rows.length < 2 || !rows.every(r => r.t === 'table' && r.it.length > 1 && r.it.length < 4 && r.it.every(it => it.k && /^[xyz]$/i.test(str(it.k) || '')))) return;
  const signed = x => (x.t === 'un' && x.op === '-' ? unparen(x.e) : x), values = rows.flatMap(r => r.it.map(it => signed(unparen(it.v))));
  const isStep = x => x.t === 'num' && x.v <= 1, isFixed = x => x.t === 'num';
  if (!values.every(isFixed)) c.add('offsets', 62, ['steps']);
  else if (!values.every(isStep)) c.add('positions', 62, ['points', 'places']);
  else if (e.it.some(it => it.k)) c.add('offsets', 62, ['steps']); // by the number of the direction
  else c.add('directions', 62, ['offsets']);
}

// writefile(path, HttpService:JSONEncode(config))
function isSaved(n, v) {
  return v.uses.some(u => u.r === 'arg' && u.p.t === 'method' && u.p.name === 'JSONEncode' && u.F.acts.some(a => a.k === 'call' && n.global(a.node.f) === 'writefile'));
}

/** All votes for a local whose value is a new table. */
function madeHere(n, v, c, e) {
  const table = constructor_(n, e);
  if (!table) return false;
  v.kind = 'table';
  record(n, v, table, c);
  filled(n, v, c);
  sorted(n, v, c);
  settings(n, v, c, table);
  lookedUp(n, v, c, table);
  joined(n, v, c);
  places(n, c, table);
  return true;
}

// for i = 1, n do parts[i] = ... end; table.concat(parts)
function joined(n, v, c) {
  const reads = v.uses.filter(u => u.r !== 'setidx' && !(u.r === 'arg' && n.global(u.p.f || {}) === 'table.insert') && !(u.r === 'un' && u.x === '#'));
  if (!reads.length || !reads.every(u => u.r === 'arg' && u.p.t === 'call' && u.x === 0 && n.global(u.p.f) === 'table.concat')) return;
  const chars = v.uses.some(u => u.r === 'setidx' && u.x.v && isChar(n, unparen(u.x.v)));
  c.add(chars ? 'characters' : 'parts', 56, chars ? ['chars'] : ['pieces', 'lines']);
}
const isChar = (n, e) => (e.t === 'call' && n.global(e.f) === 'string.char')
  || (e.t === 'call' && n.global(e.f) === 'string.sub' && e.a.length === 3 && e.a[1].t === 'local_' && refers(unparen(e.a[2]), e.a[1].b));

/** local entry = { ... }; entries[key] = entry: one of the entries */
function elementOfTable(n, v, c) {
  for (const u of v.uses) {
    if (u.r !== 'assign' || !u.x || u.x.t !== 'index' || u.x.k.t === 'str') continue;
    const d = n.describe(u.x.o), by = d && d.n && /^(.+)By[A-Z]\w*$/.exec(d.n);
    const one = d && d.n && d.s >= 45 ? (by ? by[1] : singular(d.n)) : null;
    if (one && !GENERIC.has(one)) c.add(one[0].toLowerCase() + one.slice(1), 57);
    else if (d && d.n && /[a-z]Data$/.test(d.n)) c.add('data', 50, [glue(d.n.replace(/Data$/, ''), 'Info')]);
    return;
  }
}

module.exports = { madeHere, elementOfTable, constructor: constructor_, shapeOf };

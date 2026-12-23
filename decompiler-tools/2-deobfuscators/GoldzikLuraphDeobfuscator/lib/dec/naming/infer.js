'use strict';
// Decides what every variable and function of a script should be called. Names depend on each other (a parameter is named after the
// arguments, a list after its elements, ...), so the rules run a few times over the records of collect.js.
const { Collector } = require('./collect');
const { Describer, GENERIC, str, has } = require('./describe');
const { Votes, contexts, signalFor, paramsFrom, fromUses } = require('./variables');
const { nameFunction } = require('./functions');
const { camel, pascal, cap, words, singular } = require('./words');
const { DRAWS } = require('./deeds');
const locals = require('./locals');
const tables = require('./tables');
const ui = require('./ui');
const { flag, isFlip } = require('./flags');
const { isMisleading, isAgainst } = require('./contradictions');
const { known } = require('./known');
const { connected } = require('./features');
const elements = require('./elements');
const { findFormulas } = require('./formulas');
const SQL = require('./sql');
const { unparen, isNil, mentions, sameAs, fieldOf } = require('./nodes');
const RBX = require('./roblox');
const FX = require('./fivem');
const { walk } = require('../scope');

const ROUNDS = 3;

// Second choices for the parameters of well-known helpers
const SPARE = { list: ['items', 'array'], value: ['item', 'entry'], entries: ['items', 'source'], original: ['source'], text: ['input'], number: ['value'] };

// Properties of engine objects that hold plain values: "PlaceId" is no child of the DataModel.
const PLAIN_PROPERTY = new RegExp('^(?:PlaceId|JobId|GameId|PlaceVersion|CreatorId|MaxPlayers|Gravity|Name|Parent|ClassName|DistributedGameTime|ClockTime|' +
  'TimeOfDay|Ambient|Brightness|Fog\\w+|\\w+Enabled|GlobalShadows|OutdoorAmbient|FallenPartsDestroyHeight|RespawnTime|MouseBehavior|\\w+Transparency)$');
const PLAYER_CONTAINERS = /^(PlayerGui|PlayerScripts|Backpack|StarterGear)$/;

// Names of values that are true or false
const FLAG = /^(?:enabled|flag|(?:is|has|can)[A-Z]\w*|\w+Enabled)$/;

const OUTCOME = /^(?:succe(?:ss|eded)|fail(?:ed|ure)|error|ok|pending|waiting|loading|loaded|ready|idle|done|finished|running|stopped|(?:in)?active|online|offline)\W*$/i;

// What an arithmetic operation is called when nothing better is known.
const OPERATION = /^(?:ratio|difference|remainder)$/;

const SERVER_CALLS = /^(TriggerClientEvent|TriggerLatentClientEvent|GetPlayerIdentifiers|GetPlayerIdentifierByType|DropPlayer|PerformHttpRequest|MySQL\.\w+(\.\w+)?|RegisterServerEvent)$/;

class Namer extends Describer {
  constructor(main, profile) {
    super(new Collector(main), profile);
    this.fivem = profile === 'fivem';
    this.server = this.c.calls.some(x => x.node.t === 'call' && SERVER_CALLS.test(this.global(x.node.f)));
    this.uiTables = new Map(); // options table -> call that makes the UI element
    this.uiTitles = new Set(); // titles of UI elements as they are written
    for (const { node } of this.c.calls) {
      if (node.t !== 'method' || !RBX.UI_ELEMENT.test(node.name)) continue;
      for (const a of node.a) {
        if (a.t === 'str') this.uiTitles.add(a.v);
        if (a.t !== 'table') continue;
        this.uiTables.set(a, node);
        for (const it of a.it) if (it.k && RBX.UI_TITLE_KEYS.includes(it.k.v) && it.v.t === 'str') this.uiTitles.add(it.v.v);
      }
    }
    this.columns = new Map(); // list of the values of an SQL statement -> names of their columns
    for (const { node: { a } } of this.c.calls) {
      const at = a.findIndex(x => x.t === 'table'), names = at > 0 && SQL.columns(this.constant(a[at - 1]) || '');
      if (names) this.columns.set(a[at], names);
    }
    this.blockOf = new Map(); // assignment -> the block it stands in
    this.testOf = new Map(); // block -> the condition it depends on
    this.replaced = new Map(); // variable that keeps what a field held before -> what the field holds afterwards
    walk(main.body, { block: list => list.forEach((s, i) => {
      if (s.t === 'assign') this.blockOf.set(s, list);
      if (s.t !== 'local' || s.vs.length !== 1 || s.r.length !== 1 || unparen(s.r[0]).t !== 'index') return;
      const next = list.slice(i + 1, i + 6).find(x => x.t === 'assign' && x.l.length === 1 && x.r.length === 1 && sameAs(x.l[0], s.r[0]));
      if (next && !mentions(next.r[0], s.vs[0])) this.replaced.set(s.vs[0], next.r[0]);
    }), stat: s => { if (s.t === 'if') for (const { c, b } of s.cl) this.testOf.set(b, c); } });
    this.statics = new Map();
    this.formulas = findFormulas(this);
  }

  /** @param {(error: Error) => void} [onError] rules only look at the tree, so one that fails is passed over: it has nothing to say then */
  infer(onError) {
    const ask = rule => {
      if (!onError) return rule();
      try {
        return rule();
      } catch (error) {
        onError(error);
        return null;
      }
    };
    for (let i = 0; i < ROUNDS; i++) {
      for (const f of this.c.funcs) {
        const r = ask(() => nameFunction(this, f));
        f.name = r ? r.n : null;
        f.score = r ? r.s : 0;
        f.alts = r ? r.alt : null;
      }
      for (const v of this.c.vars.values()) ask(() => this.variable(v));
    }
    return this;
  }

  /** What well-known helper the function is, null for all others. */
  helper(f) { return known(this, f); }

  variable(v) {
    if (v.fixed) {
      v.name = v.b.name;
      v.score = 100;
      return;
    }
    const best = this.candidates(v).best(name => isMisleading(v, name));
    if (!best && isAgainst(v, v.kind)) v.kind = 'any'; // the kind gives the generic name
    v.name = best ? best.n : null;
    v.score = best ? best.s : 0;
    v.alts = best ? best.alt : null;
    if (best && v.role === 'local' && this.isStatic(v)) {
      const name = pascal(best.n);
      if (name && !/^(camera)$/.test(best.n)) {
        v.name = name;
        v.alts = (v.alts || []).map(x => pascal(x)).filter(Boolean);
      }
    }
  }

  candidates(v) {
    const c = new Votes(), formula = this.formulas.variables.get(v);
    if (formula) c.add(...formula);
    if (v.role === 'num') locals.counter(this, v, c);
    else if (v.role === 'gen') locals.loopValue(this, v, c);
    else if (v.role === 'param') this.parameter(v, c);
    if (v.fn && v.role !== 'param') {
      const f = v.fn;
      if (f.name) c.add(f.name, f.score, f.alts);
      return c;
    }
    this.definitions(v, c);
    if (v.role !== 'num') fromUses(this, v, c, v.role === 'param');
    if (v.role === 'local') elements.options(this, v, c);
    if (v.role !== 'num') elements.settings(this, v, c);
    return c;
  }

  // ---- parameters ----
  parameter(v, c) {
    const f = v.F, i = v.paramIndex;
    if (i === 0 && this.isMethod(f)) {
      c.add('self', 99);
      return;
    }
    for (const x of contexts(f)) {
      const names = paramsFrom(this, x, f);
      if (names && names[i]) c.add(names[i], names.score || (names[i] === 'value' ? 60 : 87), this.newcomer(x, names[i]));
    }
    const helper = known(this, f);
    if (helper && helper.params[i]) { // what it is handed in this script says nothing about it
      c.sure(helper.params[i], 78, SPARE[helper.params[i]]);
      return;
    }
    const drag = ui.draggable(this, f);
    if (drag && drag.handle !== drag.frame && drag.handle === v) c.add('handle', 71, ['dragHandle']);
    if (drag && drag.frame === v) c.add('frame', 66, ['window']);
    this.callSites(v, f, i, c);
    const own = f.slot ? f.slot.name : f.v && f.v.score >= 60 ? f.v.name : null, set = own && /^set_?([A-Z]\w*)$/i.exec(own);
    if (set && f.params.length - (this.isMethod(f) ? 1 : 0) === 1 && v.uses.every(u => /^(?:arg|assign|init|bin|cond|item|un)$/.test(u.r))) c.add(camel(set[1]), 58); // setVolume(volume)
    const place = this.place(f, i);
    if (place) c.add(place, 76);
    const record = this.recordOf(v, f, own);
    if (record) c.add(record, 56, [record + 'Data']);
    if (!v.uses.length && !v.defs.length) c.add('_', 20);
  }

  // editDoor(door): one table with several fields is what the function is about
  recordOf(v, f, own) {
    const m = own && f.params.length - (this.isMethod(f) ? 1 : 0) === 1 && /^(?:create|add|new|edit|remove|delete|update|save|spawn|load|register|handle|process|show|open|draw|send|store|setup|init)_?([A-Z]\w*)$/i.exec(own);
    if (!m || new Set(v.uses.filter(u => u.r === 'field').map(u => u.x)).size < 2) return null;
    const noun = camel(singular(m[1]) || m[1]);
    return noun && noun.length > 2 && !GENERIC.has(noun) ? noun : null;
  }

  // drawBox(x, y, width, height, r, g, b, a): numbers in front of a colour are a place on the screen
  place(f, i) {
    const names = f.params.map(p => p.name), at = names.findIndex((name, k) => name === 'r' && names[k + 1] === 'g' && names[k + 2] === 'b');
    if ((at !== 2 && at !== 4) || i >= at || !f.acts.some(a => a.k === 'call' && DRAWS.test(this.global(a.node.f)))) return null;
    const isNumber = p => p.uses.every(u => u.r === 'arg' || u.r === 'item' || u.r === 'init' || (u.r === 'bin' && /^[-+*/<>]=?$/.test(u.p.op)));
    return f.params.slice(0, at).every(isNumber) ? ['x', 'y', 'width', 'height'][i] : null;
  }

  // CharacterAdded(character): "newCharacter" when "character" is taken
  newcomer({ r, p }, name) {
    if (name === 'source') return ['src', 'playerId']; // the function also uses the global of this name
    const signal = r === 'arg' && p.t === 'method' && p.o.t === 'index' && p.o.k.t === 'str' ? p.o.k.v : '';
    return /Added$|Appearance/.test(signal) ? ['new' + cap(name)] : null;
  }

  callSites(v, f, i, c) {
    if (checksType(f, v)) { // isTable(x) gets all kinds of things
      c.add('value', 52);
      return;
    }
    const names = new Map();
    const called = v.uses.some(u => u.r === 'call');
    const isWord = v.uses.some(u => u.r === 'bin' && /^[=~]=$/.test(u.p.op) && (u.x === 'l' ? u.p.r : u.p.l).t === 'str'); // compared with a text: no flag
    let sites = 0;
    for (const { node } of f.calls) {
      const args = node.a, at = node.t === 'method' ? i - 1 : i;
      if (at < 0 || at >= args.length || ++sites > 12) continue;
      const d = this.describe(args[at]);
      if (!d) continue;
      if (d.k && d.k !== 'any' && (!v.kind || v.kind === 'any')) v.kind = d.k;
      if (d.k === 'function' && !called) c.add('callback', 50);
      if (!d.n || d.s < 40 || OPERATION.test(d.n) || (called && d.k === 'function') || (isWord && FLAG.test(d.n))) continue;
      if (/^[ijkmn]$/.test(d.n)) d.n = 'index';
      const name = d.n.replace(/^(?:best|closest|nearest|current|selected|random|first|other|new|old|saved|my)(?=[A-Z][a-z])/, '');
      let plain = name === d.n ? name : name[0].toLowerCase() + name.slice(1);
      const own = f.slot ? f.slot.name : f.v && f.v.name, last = own && words(own).pop(); // Toggle(autoFarmToggle): toggle
      if (last && words(plain).length > 1 && words(plain).pop().toLowerCase() === last.toLowerCase()) plain = camel(last);
      names.set(plain, Math.max(names.get(plain) || 0, d.s));
    }
    if (names.size === 1) {
      const [[name, s]] = names;
      c.add(name === 'LocalPlayer' ? 'player' : /^[A-Z]/.test(name) ? camel(name) : name, Math.min(s - 6, 70));
    } else if (names.size) {
      const common = lastWord([...names.keys()]) || firstWord([...names.keys()]);
      if (common) c.add(common, 58);
      for (const [name, s] of names) c.add(/^[A-Z]/.test(name) ? camel(name) : name, Math.min(s - 6, 70) * 0.6);
    }
  }

  // Is the first parameter the object the method was called on?
  isMethod(f) {
    if (f.method !== undefined) return f.method;
    f.method = false;
    if (f.node.self) return f.method = true;
    const p = f.params[0];
    if (!p || !f.slot || p.defs.length) return false;
    if (f.calls.length) return f.method = f.calls.some(x => x.node.t === 'method') && f.calls.every(x => x.node.t === 'method' || this.passesSelf(x.node));
    // never called by name here: a method works on the fields and methods its own table has
    const dot = f.slot.path.lastIndexOf('.'), table = f.slot.path.slice(0, dot);
    for (const u of p.uses) {
      const member = u.r === 'method' ? u.x : u.r === 'field' ? u.x : u.r === 'setfield' ? u.x.name : null;
      if (!member) continue;
      if (this.c.slots.has(table + '.' + member)) return f.method = true;
      const others = this.c.byName.get(member);
      if (u.r === 'method' && others && others.some(g => g.slot && g.slot.path.slice(0, g.slot.path.lastIndexOf('.')) === table)) return f.method = true;
    }
    return false;
  }
  passesSelf(node) { return node.a.length > 0 && node.a[0].t === 'local_' && (this.vars.get(node.a[0].b) || {}).name === 'self'; }

  // ---- values ----
  definitions(v, c) {
    const defs = v.defs.filter(d => !isNil(d.e));
    if (!defs.length) return;
    const first = defs[0];
    if (v.role === 'local') {
      const made = ui.created(this, first.e);
      if (made) {
        v.kind = 'instance';
        ui.instance(this, v, c, made);
        if (defs.length === 1) return;
      }
    }
    const found = [];
    for (const d of defs.slice(0, 12)) {
      if (isFlip(unparen(d.e), v.b)) continue; // x = not x says nothing about x
      const r = this.describe(d.e, d.i);
      if (!r || (OPERATION.test(r.n) && mentions(d.e, v.b))) continue;
      if (/^[ijkmn]$/.test(r.n)) Object.assign(r, { n: 'index', s: 50, alt: ['foundIndex'] });
      if (r.k && r.k !== 'any' && (!v.kind || v.kind === 'any')) v.kind = r.k;
      if (r.n) found.push(r);
    }
    const operations = new Set(defs.map(d => unparen(d.e)).map(e => (e.t === 'bin' && /^[-+*/%^]$/.test(e.op) && !mentions(e, v.b) ? e.op : '')));
    if (operations.size > 2 && !operations.has('')) c.add('result', 58); // a + b, a - b or a * b
    if (defs.length > 1 && defs.every(d => OUTCOME.test(str(unparen(d.e)) || ''))) c.add('status', 62, ['outcome']);
    const factor = new Set(found.map(r => r.n)).size > 1 ? 0.88 : 1;
    if (!found.length && v.role === 'local' && !first.i && /^(?:call|method)$/.test(unparen(first.e).t)) c.add('result', 29, ['returned']);
    const share = v.role === 'param' ? 0.8 : v.role === 'gen' ? 0.4 : 1; // a loop variable is named by the loop
    found.forEach((r, i) => c.add(r.n, r.s * factor * share + (i ? 0 : 2), r.alt));
    if (v.role !== 'local') return;
    const helper = known(this, v.F);
    if (helper && helper.locals.has(v.b)) c.sure(helper.locals.get(v.b), 80);
    ui.dragging(this, v, c);
    this.kept(v, c);
    if (v.defs.length > 1) {
      locals.changing(this, v, c);
      elements.setting(this, v, c);
    }
    flag(this, v, c);
    if (tables.madeHere(this, v, c, first.e)) {
      const f = v.uses.find(u => u.r === 'ret' && u.F === this.c.main);
      if (f && v.uses.some(u => u.r === 'setfield')) c.add('module', 60, ['Module']);
    }
    tables.elementOfTable(this, v, c);
  }

  // local oldValue = values[key]; values[key] = value
  kept(v, c) {
    const now = v.defs.length === 1 && this.replaced.get(v.b), field = now && camel(fieldOf(unparen(v.defs[0].e)) || '');
    if (!now || isNil(now) || (field && /^(?:old|original|last|prev|saved)/i.test(field))) return;
    if (unparen(now).t === 'func') c.add('original' + cap(field || 'callback'), 74, ['old' + cap(field || 'callback')]);
    else c.add('old' + cap(field || 'value'), field ? 62 : 56, ['previous' + cap(field || 'value')]);
  }

  // Objects of the static instance tree get PascalCase like services: local Remotes = ReplicatedStorage:WaitForChild("Remotes")
  isStatic(v) {
    if (this.statics.has(v)) return this.statics.get(v);
    this.statics.set(v, false);
    const defs = v.defs.filter(x => !isNil(x.e)), d = defs[0];
    const cleared = v.defs.some(x => isNil(x.e) && !x.first);
    const r = v.role === 'local' && defs.length === 1 && !cleared && v.F === this.c.main && !d.loop && !!d.e && d.i === 0 && this.isTreePath(unparen(d.e));
    this.statics.set(v, r);
    return r;
  }
  isTreePath(e) {
    if (e.t === 'method') {
      if (!/^(WaitForChild|FindFirstChild|GetService|FindService|service)$/.test(e.name) || !str(e.a[0])) return false;
      return (PLAYER_CONTAINERS.test(str(e.a[0])) && this.isPlayer(e.o)) || this.isTreeRoot(e.o) || this.isTreePath(unparen(e.o));
    }
    if (e.t !== 'index' || e.k.t !== 'str' || PLAIN_PROPERTY.test(e.k.v) || has(RBX.SIGNALS, e.k.v)) return false;
    if (e.k.v === 'LocalPlayer' || e.k.v === 'CurrentCamera') return false;
    return (PLAYER_CONTAINERS.test(e.k.v) && this.isPlayer(e.o)) || this.isTreeRoot(e.o) || this.isTreePath(unparen(e.o));
  }
  isTreeRoot(o) {
    o = unparen(o);
    if (o.t === 'global') return /^(game|workspace|Workspace|script)$/.test(o.v);
    const v = o.t === 'local_' && this.vars.get(o.b);
    return !!v && this.isStatic(v);
  }
  isPlayer(o) {
    o = unparen(o);
    if (o.t === 'index') return o.k.v === 'LocalPlayer';
    const v = o.t === 'local_' && this.vars.get(o.b);
    return !!v && v.name === 'LocalPlayer';
  }

  /** Names of the events the function handles: x.InputBegan:Connect(f), also when f is stored in a variable first. */
  signalsOf(f) {
    if (f.signals) return f.signals;
    f.signals = [];
    for (const x of contexts(f)) {
      const signal = signalFor(x);
      if (!signal) continue;
      const path = this.c.path(signal) || fieldOf(signal) || '';
      f.signals.push(path.slice(path.lastIndexOf('.') + 1));
    }
    return f.signals;
  }

  /** What the handler of an event is for ("noclip"), null when it is nothing well known. */
  handlerName(e) {
    e = unparen(e);
    const v = e && e.t === 'local_' && this.vars.get(e.b), f = v ? v.fn : e && this.c.byNode.get(e);
    return f && this.roblox ? connected(this, f) : null;
  }

  // ---- UI libraries ----
  // Title of the element an options table belongs to: { Name = "Auto Farm", Callback = f }
  elementTitle(table) { return table && table.t === 'table' ? this.title([table]) : null; }
}

// function(x) return type(x) == "table" end
function checksType(f, v) {
  const e = f.params.length === 1 && f.node.body.length === 1 && f.rets.length === 1 && f.rets[0].length === 1 && unparen(f.rets[0][0]);
  return Boolean(e) && e.t === 'bin' && v.uses.every(u => u.r === 'arg' && u.p.t === 'call' && u.p.f.t === 'global' && /^(?:type|typeof)$/.test(u.p.f.v));
}

// ["mainFrame", "settingsFrame"] -> "frame"
function lastWord(names) {
  const last = names.map(x => words(x).pop().toLowerCase());
  return last.every(w => w === last[0]) && last[0].length > 2 ? camel(last[0]) : null;
}

// ["yawLeft", "yawRight"] -> "yaw"
function firstWord(names) {
  const first = names.map(x => words(x)), [[w]] = first;
  return first.every(x => x.length > 1 && x[0] === w) && w.length > 2 && !/^(?:is|has|can|should|the|new|old|get|set|text|value|number)$/i.test(w) ? camel(w) : null;
}

module.exports = { Namer, GENERIC, FX };

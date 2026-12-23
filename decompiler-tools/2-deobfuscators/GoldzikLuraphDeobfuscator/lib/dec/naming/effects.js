'use strict';
// Function names from the one thing a short function does to the world outside: cancel a tween, set a variable, make a record or an instance.
const { str } = require('./describe');
const { camel, pascal, cap, plural, glue, words } = require('./words');
const { unparen, isNil, isTrue, isFalse, mentions, fieldOf, refers } = require('./nodes');

// Methods named after an action; with one of the bare verbs the object has to be named as well: tween:Cancel() -> cancelTween.
const BARE = /^(?:Cancel|Stop|Play|Pause|Resume|Start|Destroy|Disconnect|Fire|Activate|Deactivate|Show|Hide|Open|Close|Toggle|Refresh|Reset|Clear|Update|Remove|Enable|Disable|Select|Save|Load|Set|Unload)$/;
const TELLING = new RegExp('^(?:Set|Update|Play|Stop|Start|Toggle|Open|Close|Show|Hide|Equip|Unequip|Remove|Add|Clear|Reset|Send|Save|Load|Teleport|' +
  'Tween|Attack|Use|Buy|Sell|Claim|Collect|Refresh|Notify|Apply|Cancel|Register|Select|Create|Spawn|Take|Break|Change|Enable|Disable)[A-Z]\\w+$');
const PROTOCOL = /^(?:SetAttribute|SetPrimaryPartCFrame|SetAsync|UpdateAsync|SetCore|SetValue|CreateDirectory|AddTag|RemoveTag|SetEnabled|SetText|Set|Create)$/;

/** Assignments the function makes to variables of the functions around it: [{ v, e }] */
function outerSets(n, f) {
  if (!n.setsByFunction) {
    n.setsByFunction = new Map();
    for (const v of n.vars.values()) {
      for (const d of v.defs) {
        if (d.first || d.F === v.F || !d.s || d.s.t !== 'assign') continue;
        const list = n.setsByFunction.get(d.F) || [];
        list.push({ v, e: d.e });
        n.setsByFunction.set(d.F, list);
      }
    }
  }
  return n.setsByFunction.get(f) || [];
}

// function(id) selectedId = id end -> setSelectedId; function() target = nil; busy = false end -> reset
function variables(n, f, list, c) {
  const sets = outerSets(n, f);
  if (!sets.length || list.length > 4) return;
  const [p] = f.params;
  if (p) {
    const from = sets.filter(x => mentions(x.e, p.b));
    // function(data) name = data.Name; level = data.Level; ... end
    if (from.length > 2 && from.every(x => fieldOf(unparen(x.e)) && refers(unparen(unparen(x.e).o), p.b))) c.add('apply' + cap(p.name && p.score >= 30 ? p.name : 'data'), 60, ['setData']);
    if (from.length !== 1) return;
    const [{ v }] = from;
    if (v.name && v.score >= (v.name === 'mode' ? 40 : 50)) c.add('set' + cap(v.name.replace(/^(?:is|has)(?=[A-Z])/, '')), list.length ? 50 : 60);
    return;
  }
  const empty = e => isNil(e) || isFalse(unparen(e)) || (e.t === 'num' && e.v === 0) || (e.t === 'table' && !e.it.length);
  if (sets.length > 1 && sets.every(x => empty(x.e))) c.add('reset', list.length ? 48 : 58, ['clearState', 'stop']);
}

// function(x, y) return { Type = "WaitPosition", Position = x } end -> createWaitPosition
function records(n, f, c) {
  const values = f.rets.filter(r => r.length).map(r => unparen(r[0]));
  if (values.length !== 1 || values[0].t !== 'table') return;
  const kind = values[0].it.find(x => x.k && x.k.t === 'str' && /^(?:Type|type|Kind|kind)$/.test(x.k.v)), text = kind && str(unparen(kind.v));
  const name = text && text.length <= 28 && pascal(text);
  if (name) c.add('create' + name, 66, ['new' + name]);
}

// for tween in pairs(tweens) do tween:Cancel() end -> cancelTweens; a single call and nothing else: wrapper in deeds.js
function methods(n, f, list, c) {
  const done = list.filter(a => a.k === 'method');
  if (!done.length || list.length > 3) return;
  const [{ node }] = done, { name } = node;
  if (done.some(a => a.node.name !== name)) return;
  if (TELLING.test(name) && !PROTOCOL.test(name)) {
    c.add(camel(name), 58);
    return;
  }
  if (!BARE.test(name)) return;
  const d = n.describe(node.o), noun = d && d.n && d.s >= 45 && d.n !== 'self' ? d.n : null;
  if (noun && noun.length <= 24) c.add(name[0].toLowerCase() + name.slice(1) + cap(f.looped && plural(noun) || noun), 56);
}

// function() for p in pairs(cache) do clearBox(cache, p) end end -> clearBoxes
function repeats(n, f, list, c) {
  if (!list.length || !f.looped || list.some(a => a.k !== 'call' || !a.loop)) return;
  const called = new Set(list.map(a => n.c.callee(a.node)));
  const [g] = called;
  if (called.size !== 1 || !g || g === f || !g.v || g.v.score < 55 || !g.v.name) return;
  const w = words(g.v.name), last = w.length > 1 && plural(w[w.length - 1].toLowerCase());
  c.add(last ? camel(w.slice(0, -1).concat(last).join(' ')) : g.v.name + 'All', 56);
}

// A function that makes instances and puts them somewhere: createBillboard instead of updateBillboard
function makes(n, f, c) {
  let first = null;
  for (const a of f.acts) {
    if (a.k !== 'call' || !/^(?:Instance|Drawing)\.new$/.test(n.global(a.node.f))) continue;
    const v = n.c.valueOf.get(a.node);
    if (v && v.F === f && v.name && v.score >= 50) {
      first = v;
      break;
    }
  }
  if (first) c.add('create' + cap(first.name), 47, ['add' + cap(first.name), glue('build', cap(first.name))]);
}

// function f() f() end or a loop that does nothing: only there to stop whoever looks at the script
function crashes(n, f, c) {
  const { body } = f.node, last = body[body.length - 1];
  if (!last || body.length > 4 || !body.slice(0, -1).every(s => /^(?:assign|compound|local|call)$/.test(s.t))) return;
  const e = last.t === 'return' && last.r.length === 1 ? unparen(last.r[0]) : last.t === 'call' ? last.e : null;
  const again = e && e.t === 'call' && n.c.callee(e) === f, hangs = last.t === 'while' && isTrue(unparen(last.c)) && !last.b.length;
  if (again || hangs) c.add('crash', 72, ['freeze', 'hang']);
}

/** Votes from all rules; "list" are the actions of the function, see functions.js. */
function effects(n, f, list, c) {
  crashes(n, f, c);
  records(n, f, c);
  variables(n, f, list, c);
  methods(n, f, list, c);
  repeats(n, f, list, c);
  makes(n, f, c);
}

module.exports = { effects };

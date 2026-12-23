'use strict';
// What the script itself says about a switch: print("Aimbot", on and "enabled" or "disabled"), button.Text = "Fly: ON", notify("Fly disabled").
const { str } = require('./describe');
const { switchedOn } = require('./elements');
const { words, camel } = require('./words');
const { unparen, isTrue, isFalse, refers, fieldOf } = require('./nodes');
const { eachSub, eachExpr } = require('../scope');

const ON = /^(?:on|enable|enabled|activate|activated|active|started|start|running|resumed)$/i;
const OFF = /^(?:off|disable|disabled|deactivate|deactivated|inactive|stopped|stop|paused)$/i;
const EMPTY = /^(?:is|are|was|now|currently|status|state|toggle|toggled|mode|the|script|successfully|has|been|text|label|button|send|notification)$/i;
const NEAR = 4; // so many statements behind a change still talk about it

/** Votes for a variable that is true or false: the name of the thing that is on or off. */
function named(n, v, c) {
  const labels = new Map();
  const note = label => { if (label) labels.set(label, (labels.get(label) || 0) + 1); };
  for (const u of v.uses) {
    if (u.r !== 'cond') continue;
    if (u.p.t === 'bin' && u.p.op === 'and' && refers(unparen(u.p.l), v.b)) note(ofChoice(n, u.s, u.p));
    if (u.p.t === 'if') ofBranches(u.p, v.b).forEach(note);
  }
  for (const d of v.defs) {
    const list = n.blockOf.get(d.s), on = d.e && isTrue(unparen(d.e));
    if (!list || (!on && !(d.e && isFalse(unparen(d.e))))) continue;
    const at = list.indexOf(d.s);
    note(inTexts(list.slice(at + 1, at + 1 + NEAR), on));
    note(inTexts(list.slice(Math.max(0, at - 2), at), on));
  }
  const [top] = [...labels].sort((a, b) => b[1] - a[1]);
  if (top) c.add(switchedOn(top[0]), 78);
}

// "Auto Farm: " .. (on and "ON" or "OFF"), on and "Fly: ON" or "Fly: OFF"
function ofChoice(n, s, both) {
  const yes = str(unparen(both.r));
  if (yes === null || !s) return null;
  const inside = about(yes, ON) || about(yes, OFF); // a button that is on says "Stop Farm"
  if (inside) return inside;
  if (!ON.test(yes.trim())) return null;
  let before = null, found = null;
  eachText(s, text => { before = text; }, e => {
    if (e === both && found === null) found = before || '';
  });
  const label = found && plain(words(found));
  if (label || s.t !== 'assign' || fieldOf(s.l[0]) !== 'Text') return label;
  const owner = n.describe(s.l[0].o), name = owner && owner.n && owner.s >= 50 && owner.n.replace(/(?:Text)?(?:Button|Label|Toggle|Box)$/, '');
  return name && name.length > 2 ? plain(words(name)) : null; // flyButton.Text = on and "ON" or "OFF"
}

// if on then print("Fly enabled") else print("Fly disabled") end
function ofBranches(s, b) {
  const test = unparen(s.cl[0].c), isNot = test.t === 'un' && test.op === 'not';
  if (!refers(isNot ? unparen(test.e) : test, b)) return [];
  const other = s.cl.length === 1 && s.els;
  return [inTexts(s.cl[0].b, !isNot), other ? inTexts(other, isNot) : null];
}

/** The thing the statements say to be on (or off). */
function inTexts(list, on) {
  const state = on ? ON : OFF;
  for (const s of list.slice(0, NEAR)) {
    const texts = [];
    eachText(s, text => texts.push(text));
    for (let i = 0; i < texts.length; i++) {
      const alone = state.test(texts[i].trim()) && i > 0, label = alone ? plain(words(texts[i - 1])) : about(texts[i], state);
      if (label) return label;
    }
  }
  return null;
}

// The texts of a statement in their order; the names of fields are none.
function eachText(s, visit, enter = () => {}) {
  const look = e => {
    enter(e);
    if (e.t === 'str') visit(e.v);
    else if (e.t === 'index' && e.k.t === 'str') look(e.o);
    else if (e.t === 'table') e.it.forEach(it => look(it.v));
    else if (e.t !== 'func') eachSub(e, look);
  };
  eachExpr(s, look);
}

// "Fly: ON" -> "Fly", "Stop Farm" -> "Farm"
function about(text, state) {
  const w = words(text);
  if (w.length < 2) return null;
  if (state.test(w[w.length - 1])) return plain(w.slice(0, -1));
  return state.test(w[0]) ? plain(w.slice(1)) : null;
}

// The words as a name, null when they are a sentence or say nothing
function plain(w) {
  const rest = w.filter(x => !EMPTY.test(x)), name = rest.length && rest.length === w.filter(x => !/^(?:is|now|has|been|the)$/i.test(x)).length && rest.length < 4 && camel(rest.join(' '));
  return name && name.length > 1 && name.length <= 24 ? name : null;
}

module.exports = { named };

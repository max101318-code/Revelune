'use strict';
// Variables that are only ever true or false: toggles, guards against running twice, search results, "first time" markers.
const switches = require('./switches');
const { camel, cap } = require('./words');
const { unparen, isNil, isTrue, isFalse, isBool, refers, fieldOf, sameAs, mentions, onlyWaits } = require('./nodes');

const isFlip = (e, b) => Boolean(e) && e.t === 'un' && e.op === 'not' && refers(unparen(e.e), b);

/** Names for a local that holds a switch; v.defs are its values. */
function flag(n, v, c) {
  const defs = v.defs.filter(d => !isNil(d.e)), values = defs.map(d => unparen(d.e));
  const flips = values.some(e => isFlip(e, v.b)), constant = values.every(e => isBool(e) || isFlip(e, v.b));
  if (flips) v.kind = 'boolean';
  if (!constant && v.kind !== 'boolean') return;

  // a loop that only waits does not run because of its flag, it waits for the end of something
  const loops = v.uses.filter(u => u.r === 'cond' && u.p.t === 'while').map(u => u.p);
  if (loops.some(s => !onlyWaits(s))) c.add('isRunning', 58, ['running', 'isActive']);
  else if (loops.some(s => !negated(s.c, v.b))) c.add('isBusy', 45, ['isWaiting', 'isBlocked']);
  if (guards(v)) c.add('debounce', 76, ['isBusy', 'busy']);
  const [first] = values, later = defs.slice(1), happens = isNil(v.defs[0].e) ? isTrue(first) : isFalse(first);
  if (values.length > 1) {
    const inLoop = test => later.some(d => d.loop && test(unparen(d.e)));
    if (isFalse(first) && inLoop(isTrue)) c.add('found', 56, ['matched', 'done']);
    if (isTrue(first) && inLoop(isFalse)) c.add('isValid', 50, ['allowed', 'isClear']);
    if (isTrue(first) && onlyOnce(v)) c.add('isFirst', 72, ['isFirstTime', 'isInitial']);
  }
  shown(v, c);
  switched(n, v, c);
  signalled(n, v, c);
  switches.named(n, v, c);
  if (!constant && !flips) return;
  if (happens && defs.slice(isTrue(first) ? 0 : 1).every(d => isTrue(unparen(d.e)))) happened(n, v, defs.filter(d => isTrue(unparen(d.e))), c);
  else if (values.length > 1 && isTrue(first) && later.every(d => isFalse(unparen(d.e)))) c.add(later.some(d => testOf(n, d)) ? 'isValid' : 'isActive', 41, ['isEnabled', 'isOn']);
  else if (values.length > 1) c.add('isEnabled', 40, ['isActive', 'isOn']);
}

// The condition under which a value is assigned, null when there is none in the same block.
const testOf = (n, d) => n.testOf.get(n.blockOf.get(d.s)) || null;

/** Set to true and never taken back: no switch, but something that has happened. The test in front of it says what. */
function happened(n, v, sets, c) {
  if (!sets.length) return;
  const tests = sets.map(d => testOf(n, d));
  if (tests.some(e => e && hasFailed(n, e))) c.add('failed', 60, ['hasFailed']);
  if (v.uses.some(u => awaits(u, v.b))) c.add('isDone', 58, ['isReady', 'isFinished']);
  const names = new Set(tests.map((e, i) => (e ? conditionName(n, e, n.blockOf.get(sets[i].s)) : null))), [name] = names;
  if (names.size === 1 && name) c.add(name, 59);
  if (tests.every(Boolean) && sets.every(d => d.F === v.F)) return void c.add('isMatch', 41, ['applies']); // the result of a longer test
  const begins = d => d.F !== v.F && d.F.node.body.indexOf(d.s) >= 0 && d.F.node.body.indexOf(d.s) < 2;
  if (sets.every(begins)) c.add('hasStarted', 57, ['hasRun']);
  else if (sets.every(d => n.c.main.node.body.includes(d.s))) c.add('isReady', 61, ['isLoaded']);
  c.add('isDone', 41, ['isFinished', 'isComplete']);
}

// while not isDone do wait() end, repeat wait() until isDone
function awaits(u, b) {
  if (u.r !== 'cond' && u.r !== 'bin') return false;
  const { s } = u, isFlagged = s && /^(?:while|repeat)$/.test(s.t) && mentions(s.c, b);
  return Boolean(isFlagged) && negated(s.c, b) === (s.t === 'while');
}

// if not success then failed = true end
function hasFailed(n, e) {
  e = unparen(e);
  if (e.t === 'bin' && (e.op === 'or' || e.op === 'and')) return hasFailed(n, e.l) || hasFailed(n, e.r);
  const d = e.t === 'un' && e.op === 'not' ? n.describe(e.e) : null;
  return Boolean(d) && /^(?:success|ok|succeeded)$/.test(d.n || '');
}

// if AutoFarm then paused = true; AutoFarm = false end: wasAutoFarm; if tool.Name == "Sword" then x = true end: isSword
function conditionName(n, e, list) {
  e = unparen(e);
  if (e.t === 'bin' && e.op === '==' && unparen(e.r).t === 'num') { // game.PlaceId == 2753915549
    const d = n.describe(e.l), what = d && d.n && d.s >= 50 && d.n.replace(/(?:[a-z])Id$/, x => x[0]);
    return what ? 'is' + cap(what) : null;
  }
  const d = n.describe(e);
  if (!d || !d.n || d.s < 45) return null;
  if (list.some(s => s.t === 'assign' && sameAs(s.l[0], e) && isFalse(unparen(s.r[0])))) return 'was' + cap(d.n.replace(/^is(?=[A-Z])/, ''));
  if (/^(?:is|has|can)[A-Z]/.test(d.n)) return d.s >= 50 ? d.n : null;
  return /^(?:local_|global|index)$/.test(e.t) && d.k !== 'boolean' && !/^(?:value|flag|enabled|found|success|text|number)$/.test(d.n) ? 'has' + cap(d.n) : null;
}

// window.Visible = opened, fly.Enabled = flying
function shown(v, c) {
  for (const u of v.uses) {
    const field = u.r === 'assign' && fieldOf(u.x);
    if (field === 'Visible') c.add('isOpen', 58, ['isVisible', 'isShown']);
    else if (field === 'Enabled') c.add('isEnabled', 58, ['isActive']);
  }
}

// Set by toggleShop, startFlying, openMenu ...
function switched(n, v, c) {
  const f = v.defs.length > 1 && v.defs[v.defs.length - 1].F;
  if (!f || f === v.F) return;
  const name = f.v ? f.v.score >= 50 && f.v.name : f.score >= 50 && f.name;
  const m = name && /^(toggle|start|stop|enable|disable|begin|set|open|close|show|hide|on)([A-Z]\w*)$/.exec(name);
  if (!m || (m[1] === 'on' && n.signalsOf(f).length)) return; // onMouseClick is an event, onAutoFarm a toggle
  const what = m[2].replace(/(?:Enabled|Visible|Active)$/, '') || m[2];
  if (/^(?:State|Enabled|Text|Value|Color|Label)$/.test(what)) return; // the function was named after the variable, or says too little
  if (/^(open|close)$/.test(m[1])) c.add('is' + cap(what) + 'Open', 60);
  else if (/^(show|hide)$/.test(m[1])) c.add('is' + cap(what) + 'Visible', 60);
  else c.add(camel(what) + 'Enabled', 54);
}

// GuiService.MenuOpened:Connect(function() x = true end), MenuClosed:Connect(function() x = false end): isMenuOpen
function signalled(n, v, c) {
  const signalOf = test => {
    const d = v.defs.find(({ e, s, F }) => F !== v.F && test(unparen(e)) && F.node.body.includes(s) && n.signalsOf(F).length);
    return d ? n.signalsOf(d.F)[0] : null;
  };
  const begins = signalOf(isTrue), ends = signalOf(isFalse);
  const m = begins && ends && begins !== ends && /^((?:[A-Z][a-z]+)*?)(Opened|Equipped|Focused)$/.exec(begins);
  if (m) c.add(`is${m[1]}${m[2] === 'Opened' ? 'Open' : m[2]}`, 60);
}

// if first then first = false ... end
function onlyOnce(v) {
  return v.uses.some(u => u.r === 'cond' && u.p.t === 'if' && u.p.cl.some(({ c, b }) => {
    const [s] = b;
    return refers(unparen(c), v.b) && s && s.t === 'assign' && refers(s.l[0], v.b) && isFalse(s.r[0]);
  }));
}

/**
 * if busy then return end; busy = true; ...; busy = false
 * if not busy then busy = true; ...; busy = false end
 */
function guards(v) {
  const sets = (list, test) => list.some(s => s.t === 'assign' && s.l.length === 1 && refers(s.l[0], v.b) && test(unparen(s.r[0])));
  for (const u of v.uses) {
    if (u.r !== 'cond' || u.F === v.F) continue; // the state has to outlive the call
    const inside = v.defs.filter(d => d.F === u.F || d.F.parent === u.F);
    if (!inside.some(d => isTrue(unparen(d.e))) || !inside.some(d => isFalse(unparen(d.e)))) continue;
    const s = u.p.t === 'if' ? u.p : u.s;
    if (!s || s.t !== 'if') continue;
    const leaves = s.cl.length === 1 && !s.els && s.cl[0].b.length === 1 && s.cl[0].b[0].t === 'return';
    if (leaves && !negated(s.cl[0].c, v.b)) return true;
    if (s.cl.some(x => negated(x.c, v.b) && sets(x.b.slice(0, 2), isTrue))) return true;
  }
  return false;
}

// Is "not b" (part of) the condition?
function negated(e, b) {
  e = unparen(e);
  if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) return negated(e.l, b) || negated(e.r, b);
  return isFlip(e, b);
}

module.exports = { flag, isFlip };

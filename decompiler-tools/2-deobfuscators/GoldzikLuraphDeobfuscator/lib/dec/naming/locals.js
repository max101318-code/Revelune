'use strict';
// Name candidates from the values a variable gets: loops, accumulators, search loops.
const { GENERIC, str } = require('./describe');
const { camel, singular, cap } = require('./words');
const { unparen, isNil, refers, mentions } = require('./nodes');
const { eachSub } = require('../scope');
const STD = require('./stdlib');

// ---- loops -----------------------------------------------------------------------------------------------------------

const COUNTERS = ['i', 'j', 'k', 'm', 'n'];

function counter(n, v, c) {
  if (!v.uses.length && !v.defs.length) c.add('_', 99);
  c.add('i', 67, COUNTERS.slice(1));
}

// What pairs(x), ipairs(x), next, x or a bare x iterates over: { list, kind: 'pairs' | 'ipairs' | 'gmatch' | 'other', call }
function iterated(n, s) {
  const e = unparen(s.ex[0]);
  if (s.ex.length > 1) return n.global(e) === 'next' ? { list: s.ex[1], kind: 'pairs' } : { list: null, kind: 'other', call: e };
  if (e.t === 'call') {
    const path = n.global(e.f);
    if (path === 'pairs' || path === 'ipairs') return { list: e.a[0], kind: path };
    if (path === 'string.gmatch') return { list: e.a[0], kind: 'gmatch', pattern: str(e.a[1]) };
    if (path === 'io.lines') return { list: null, kind: 'lines' };
    return { list: null, kind: 'other', call: e };
  }
  if (e.t === 'method') {
    if (e.name === 'gmatch') return { list: e.o, kind: 'gmatch', pattern: str(e.a[0]) };
    if (e.name === 'lines') return { list: null, kind: 'lines' };
    return { list: e, kind: 'luau', call: e };
  }
  return { list: e, kind: 'luau' };
}

// Tables that are spoken of as a whole: an "originalEntry" says no more than a value.
const WHOLE = /^(?:original|copy|source|target|entries|merged|filtered|mapped|dictionary|contents|config|settings|state)$/;
const ENUMERATORS = /^(?:Enumerate|Each|Iter(?:ate)?|All|Get(?:All)?)_?([A-Z]\w*)$/;

function loopValue(n, v, c) {
  const s = v.loop, i = v.loopIndex, it = iterated(n, s);
  const used = v.uses.length > 0 || v.defs.length > 0;
  if (it.kind === 'gmatch' || it.kind === 'lines') {
    if (it.kind === 'lines') c.add(i ? 'rest' : 'line', 84);
    else patternPart(it.pattern, s.vs.length, i, c);
    return;
  }
  if (it.kind === 'other') {
    const name = it.call && (it.call.t === 'call' || it.call.t === 'method') ? calledName(it.call) : null;
    const m = name && ENUMERATORS.exec(name);
    if (m && i === 0) c.add(camel(singular(m[1]) || m[1]), 78);
    if (!used) c.add('_', 90);
    c.add(i ? 'extra' : 'item', 28);
    return;
  }
  const isKey = i === 0;
  if (!used && (isKey || i > 1)) {
    c.add('_', 95);
    return;
  }
  const d = it.list && n.describe(it.list);
  const list = d && d.n && d.s >= 28 ? d.n : null;
  const by = list && /^(\w+?)By([A-Z]\w*)$/.exec(list);
  if (isKey) {
    if (by) c.add(camel(by[2]), 72);
    else if (it.kind === 'ipairs' || v.kind === 'number') c.add('i', 68, ['j', 'k', 'index']);
    else if (v.kind === 'string' && list && singular(list)) c.add(singular(list) + 'Name', 46, ['name', 'key']);
    if (list && /^(seen|visited|active|known|used|blocked|allowed|ignored)[A-Z]/.test(list) && singular(list)) {
      c.add(camel(singular(list).replace(/^[a-z]+/, '')), 62); // for player in pairs(seenPlayers)
    }
    c.add('key', 40, ['k', 'index']);
    return;
  }
  if (list && /[a-z]Data$/.test(list) && s.vs.length > 1) c.add('data', 60, ['info', 'saved']);
  const one = by ? by[1] : list && singular(list);
  if (one) c.add(one, one === 'descendant' ? 52 : Math.min(d.s + 4, 84));
  else if (list && !GENERIC.has(list) && !WHOLE.test(list) && list.length <= 16) c.add(list + 'Entry', 42);
  c.add('value', 34, ['v', 'entry']);
}

function calledName(e) {
  if (e.t === 'method') return e.name;
  if (e.f.t === 'global') return e.f.v;
  return e.f.t === 'index' && e.f.k.t === 'str' ? e.f.k.v : null;
}

// The parts a string pattern captures: "(%w+)=(%w+)" -> key, value
function patternPart(p, count, i, c) {
  if (p) {
    const own = STD.captured(p, i);
    if (own) c.add(camel(own), 83);
    for (const [re, name] of STD.PATTERNS) {
      if (re.test(p) && i === 0) {
        c.add(name === 'digits' ? 'digits' : name, 82);
        return;
      }
    }
    if (count === 2 && /=|:/.test(p)) {
      c.add(i ? 'value' : 'key', 72);
      return;
    }
  }
  c.add(count > 1 ? ['first', 'second', 'third'][i] || 'match' : 'match', 56);
}

// ---- values that change ------------------------------------------------------------------------------------------------

// x = x + 1, total = total + price, text = text .. line, best = distance inside "if distance < best"
function changing(n, v, c) {
  const { b } = v;
  const first = v.defs[0], later = v.defs.filter(d => d !== first && d.e);
  if (isNumber(first.e, 1) && later.length && later.every(d => isDoubled(unparen(d.e), b))) c.add('bitValue', 64, ['placeValue', 'weight']);
  if (later.some(d => mixesBytes(n, unparen(d.e), b))) c.add('hash', 72, ['checksum']);
  const steps = later.map(d => unparen(d.e)).filter(e => e.t === 'bin' && refers(unparen(e.l), b) && /^[-+*/]$|^\.\.$/.test(e.op));
  if (steps.length) {
    const one = steps.filter(e => e.op === '+' && e.r.t === 'num' && e.r.v === 1).length;
    if (steps[0].op === '..') {
      v.kind = 'string';
      c.add('text', 48, ['output', 'result']);
    } else if (one === steps.length) {
      v.kind = 'number';
      const key = v.uses.some(u => u.r === 'key');
      c.add(key ? 'index' : 'count', key ? 64 : 60, key ? ['position', 'i'] : ['counter', 'total']);
    } else {
      v.kind = 'number';
      for (const e of steps) {
        const d = e.op === '+' && n.describe(e.r);
        if (d && d.n && d.s >= 45 && !/^(?:bitValue|byte|bits)$/.test(d.n)) c.add(/^total/.test(d.n) ? d.n : 'total' + cap(d.n), 62, ['sum']);
      }
      const ops = new Set(steps.map(e => e.op));
      if (ops.has('+')) c.add('total', 44, ['sum', 'amount']);
      else if (ops.has('-') && ops.size === 1) c.add('remaining', 50, ['left', 'amount']);
    }
  }
  extreme(n, v, c, first, later);
}

const isNumber = (e, value) => Boolean(e) && unparen(e).t === 'num' && unparen(e).v === value;
// x = x * 2, x = x + x
const isDoubled = (e, b) => e.t === 'bin' && refers(unparen(e.l), b) && ((e.op === '*' && isNumber(e.r, 2)) || (e.op === '+' && refers(unparen(e.r), b)));

// hash = (hash * 31 + text:byte(i)) % 2 ^ 32
function mixesBytes(n, e, b) {
  if (!mentions(e, b)) return false;
  let bytes = false, mixes = false;
  const look = x => {
    if (x.t === 'method' && x.name === 'byte') bytes = true;
    else if (x.t === 'call') {
      const path = n.global(x.f), g = n.c.callee(x);
      if (path === 'string.byte') bytes = true;
      if (/^bit(?:32)?\.bxor$/.test(path) || (g && (n.helper(g) || {}).isBits)) mixes = true;
    } else if (x.t === 'local_' && x.b !== b) bytes = bytes || /^byte\d*$/.test((n.vars.get(x.b) || {}).name || '');
    else if (x.t === 'bin' && x.op === '*') mixes = true;
    if (x.t !== 'func') eachSub(x, look);
  };
  look(e);
  return bytes && mixes;
}

// "closestTarget" -> "target": the word comes in front once
const bareNoun = noun => {
  const bare = noun.replace(/^(?:(?:[cC]losest|[nN]earest|[bB]est|[lL]owest|[hH]ighest|[fF]arthest|[mM]inimum|[mM]aximum|[mM]in|[mM]ax)(?=[A-Z]))+/, '');
  return bare === noun ? noun : bare[0].toLowerCase() + bare.slice(1);
};
const COLOURLESS = /^(?:lowest|highest|closest|farthest|best|value|match|text|number|result|count|total|index|data|difference|ratio|remainder|item|entry|key)$/;

// Search for the nearest / largest: the variable compared and then overwritten with what it was compared with.
function extreme(n, v, c, first, later) {
  const steps = [];
  for (const u of v.uses) {
    if (u.r !== 'bin' || !/^[<>]=?$/.test(u.p.op)) continue;
    const other = unparen(u.x === 'l' ? u.p.r : u.p.l);
    if (other.t !== 'local_' || !later.some(d => { const e = unparen(d.e); return refers(e, other.b); })) continue;
    steps.push({ other, smaller: (u.p.op[0] === '<') === (u.x === 'r') }); // smaller: the new value is smaller than the old one
  }
  if (steps.some(x => x.smaller) && steps.some(x => !x.smaller)) return; // kept between two limits: if x < min then x = min elseif x > max then x = max end
  for (const { other, smaller } of steps) {
    const d = n.describe(other);
    const plain = d && d.n && d.s >= 28 ? bareNoun(d.n) : '', noun = plain && !COLOURLESS.test(plain) ? plain : null;
    v.extreme = smaller ? 'min' : 'max';
    v.companions = later.map(x => x.s);
    const isDistance = noun && /[dD]istance|magnitude/.test(noun);
    const word = smaller ? (isDistance ? 'closest' : 'lowest') : isDistance ? 'farthest' : 'highest';
    c.add(noun ? word + cap(isDistance ? 'distance' : noun) : word, noun ? 84 : 56, [smaller ? 'minimum' : 'maximum']);
    return;
  }
  // assigned next to such a variable: the thing the distance belongs to
  if (first && !isNil(first.e) && first.e.t !== 'false') return;
  for (const d of later) {
    const list = n.blockOf.get(d.s);
    if (!list) continue;
    for (const s of list) {
      if (s === d.s && s.l && s.l.length < 2) continue;
      for (const l of s.t === 'assign' ? s.l : []) {
        const w = l.t === 'local_' && n.vars.get(l.b);
        if (!w || w === v || !w.extreme) continue;
        const value = n.describe(d.e, d.i);
        const noun = value && value.n && value.s >= 28 && value.n !== 'value' ? value.n : 'target';
        const prefix = /^(closest|lowest|farthest|highest)/.exec(w.name || '');
        const word = prefix ? { lowest: 'best', highest: 'best' }[prefix[1]] || prefix[1] : 'best';
        c.add(word + cap(bareNoun(noun)), 86, ['best' + cap(bareNoun(noun))]);
        return;
      }
    }
  }
}

module.exports = { counter, loopValue, changing };

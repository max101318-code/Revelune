'use strict';
// Names the use of a variable speaks against: a table called url, a number called text, a flag with fields. A generic name only says little,
// a wrong one misleads.
const { unparen, fieldOf, TEXT_METHODS } = require('./nodes');
const { camel } = require('./words');

const WORDS = {
  string: /^(?:text|message|title|url|reason|json|name)$|[a-z](?:Text|Message|Title|Url|Reason|Json|Name)$/,
  boolean: /^(?:enabled|disabled)$|^(?:is|has|can|should|was|were)[A-Z]|[a-z]Enabled$/,
  number: /^(?:number|count|index|amount|total|sum|distance|speed|duration|percent|hash|byte|remainder|ratio)$|[a-z](?:Count|Index|Amount|Number|Distance|Speed|Duration)$/,
};
const AGAINST = { string: ['number', 'table', 'function'], boolean: ['number', 'table', 'object', 'function'], number: ['table', 'object', 'function'] };
const OBJECTS = /^(?:text|url|reason)$/; // a message or a title may well be an object of the engine, json what has been decoded
const OTHER_THINGS = /By[A-Z]|^(?:old|original|previous)[A-Z]/; // dataByName is a table, oldIndex may be the function __index had
const ARITHMETIC = /^(?:[-+*/%^]|\/\/)$/;

/** What the variable is, as far as its values and uses leave no doubt. */
function usedAs(v) {
  if (v.usedAs) return v.usedAs;
  const found = v.usedAs = new Set();
  for (const d of v.defs) {
    const e = unparen(d.e);
    if (!e || d.i) continue;
    if (e.t === 'table') found.add('table');
    if ((e.t === 'bin' && ARITHMETIC.test(e.op)) || (firstChoice(e).t === 'call' && firstChoice(e).f.t === 'global' && firstChoice(e).f.v === 'tonumber')) found.add('number');
  }
  for (const { r, p, x } of v.uses) {
    if (r === 'field' && TEXT_METHODS.test(x)) continue; // text.byte("a")
    if ((r === 'bin' && ARITHMETIC.test(p.op)) || r === 'for') found.add('number');
    else if (r === 'idx' || r === 'setidx') found.add('table');
    else if (r === 'field' || r === 'setfield' || (r === 'method' && !TEXT_METHODS.test(x))) found.add('object');
    else if (r === 'call') found.add('function');
  }
  return found;
}

const firstChoice = e => {
  while (e.t === 'bin' && e.op === 'or') e = unparen(e.l);
  return e;
};

// local isFile = isfile, local title = frame:FindFirstChild("Title"): the author's own word for it
function saysSo(v, name) {
  const same = word => typeof word === 'string' && (camel(word) || '').toLowerCase() === name.toLowerCase();
  return v.defs.some(d => {
    const e = d.e && firstChoice(unparen(d.e));
    if (!e) return false;
    if (e.t === 'global') return same(e.v);
    return e.t === 'call' || e.t === 'method' ? e.a.some(a => a.t === 'str' && same(a.v)) : same(fieldOf(e));
  });
}

/** Does the use of the variable say that it is not of this kind? */
const isAgainst = (v, kind) => (AGAINST[kind] || []).some(use => usedAs(v).has(use));

/** Does the use of the variable say that it cannot be what the name says? */
function isMisleading(v, name) {
  if (v.fn || v.kind === 'instance' || OTHER_THINGS.test(name)) return false;
  const kind = Object.keys(WORDS).find(k => WORDS[k].test(name));
  if (!kind || (name === 'json' && !usedAs(v).has('number'))) return false;
  return (isAgainst(v, kind) || (usedAs(v).has('object') && OBJECTS.test(name))) && !saysSo(v, name);
}

module.exports = { isMisleading, isAgainst };

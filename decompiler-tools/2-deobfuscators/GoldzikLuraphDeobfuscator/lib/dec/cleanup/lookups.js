'use strict';
/*
 * Encrypted strings that are looked up in a table. The function that decrypts them puts the text into the table and gives its key back, and the
 * generator of the key stream lives in variables around it, which the script fills when it starts:
 *
 *   local texts, state, letters = {}, 0, {}
 *   for i = 1, 256 do letters[i] = string.char(i - 1) end
 *   local function decode(text, seed) if not texts[seed] then state = seed ... texts[seed] = plain end return seed end
 *   print(texts[decode("\165\0v\220", 22438667669921)])
 *
 * These variables and the statements that fill them need nothing else of the script, and nothing else needs them. So they run here, twice: with
 * other random numbers and the lookups in the opposite order. Where both runs agree, the lookup is replaced by its text, and when no lookup is
 * left the statements go as well.
 */
const { analyze, walk, eachExpr, eachSub, eachBody, declared, loopVars } = require('../scope');
const { Values } = require('./values');
const { TEXT } = require('./builtins');
const { isReadable, isPlain, valueOf, replacedNames, isRepeatable, textsOf, replaceExpressions, named } = require('./decoders');

/** Expressions of the form list[decode(constants)] that belong together: [{ table, decode, uses }] */
function lookupsIn(main) {
  const found = new Map(); // variable with the function -> variable with the table -> expressions
  walk(main.body, {
    expr: e => {
      const call = e.t === 'index' && e.o.t === 'local_' ? (e.k.t === 'paren' ? e.k.e : e.k) : null;
      if (!call || call.t !== 'call' || call.f.t !== 'local_' || !call.a.length || !call.a.every(isPlain)) return;
      if (!found.has(call.f.b)) found.set(call.f.b, new Map());
      const tables = found.get(call.f.b);
      if (!tables.has(e.o.b)) tables.set(e.o.b, []);
      tables.get(e.o.b).push(e);
    },
  });
  return [...found].flatMap(([decode, tables]) => [...tables].map(([table, uses]) => ({ table, decode, uses })));
}

const argumentsOf = use => (use.k.t === 'paren' ? use.k.e : use.k).a;

/** Variable -> list of statements that declares it. */
function homesIn(main) {
  const homes = new Map();
  const inside = e => { if (e.t === 'func') visit(e.body); else eachSub(e, inside); };
  const visit = list => list.forEach(s => {
    for (const b of declared(s)) homes.set(b, list);
    eachBody(s, b => visit(b));
    eachExpr(s, e => inside(e));
  });
  visit(main.body);
  return homes;
}

/**
 * What a statement has to do with the script around it: { variables it declares or mentions, inner: variables inside of it, aliases: variables that
 * stand for library functions -> name, pure: does it depend on anything else, looksUp: is one of the lookups in it }
 */
function describe(s, lookups, values, mayUse) {
  const it = { variables: new Set(declared(s)), inner: new Set(), aliases: new Map(), pure: !/^(?:return|goto|label|rawst)$/.test(s.t), looksUp: false };
  const expression = e => {
    if (lookups.has(e)) { it.looksUp = true; return; }
    const name = (e.t === 'local_' && !it.inner.has(e.b)) || e.t === 'global' || e.t === 'index' ? values.nameOf(e) : null;
    if (name !== null) {
      if (!mayUse(name)) it.pure = false;
      else if (e.t === 'local_') it.aliases.set(e.b, name);
      return;
    }
    if (e.t === 'local_') {
      if (!it.inner.has(e.b)) it.variables.add(e.b);
    } else if (e.t === 'func') {
      e.params.forEach(b => it.inner.add(b));
      block(e.body);
    } else {
      if (e.t === 'global' || e.t === 'vararg' || e.t === 'raw') it.pure = false;
      if (e.t === 'method' && !(TEXT.has(e.name) && mayUse(`string.${e.name}`))) it.pure = false;
      eachSub(e, expression);
    }
  };
  const block = list => list.forEach(x => {
    if (x.t === 'rawst') it.pure = false;
    for (const b of declared(x)) it.inner.add(b);
    parts(x);
  });
  const parts = x => {
    for (const b of loopVars(x)) it.inner.add(b);
    eachExpr(x, e => expression(e));
    eachBody(x, b => block(b));
  };
  parts(s);
  return it;
}

/** The statements that make a decoder and its table: { list, makers: indexes, inner, aliases }; null when more of the script is involved. */
function makersOf({ table, decode, uses }, homes, values, mayUse) {
  const list = homes.get(decode);
  if (!list || homes.get(table) !== list) return null;
  const lookups = new Set(uses), facts = list.map(s => describe(s, lookups, values, mayUse));
  const own = new Set([table, decode]), makers = new Set();
  for (let size = -1; size !== makers.size;) {
    size = makers.size;
    facts.forEach((it, i) => {
      if (makers.has(i) || ![...it.variables].some(b => own.has(b))) return;
      makers.add(i);
      it.variables.forEach(b => own.add(b));
    });
  }
  const last = Math.max(...makers), chosen = [...makers].sort((a, b) => a - b);
  if ([...own].some(b => homes.get(b) !== list) || chosen.some(i => !facts[i].pure) || facts.some((it, i) => it.looksUp && i <= last)) return null;
  return {
    list, makers: chosen,
    variables: new Set([...own, ...chosen.flatMap(i => [...facts[i].inner, ...facts[i].aliases.keys()])]),
    aliases: new Map(chosen.flatMap(i => [...facts[i].aliases])),
  };
}

/** The text of every lookup, undefined where it has none or it depends on chance. */
function evaluate({ table, decode, uses }, { list, makers, variables, aliases }, options) {
  const local = b => ({ t: 'local_', b }), one = e => ({ t: 'paren', e });
  const chunk = seed => [
    { t: 'call', e: { t: 'call', f: named('math.randomseed'), a: [{ t: 'num', v: seed }] } },
    ...[...aliases].map(([b, name]) => ({ t: 'local', vs: [b], r: [named(name)] })),
    ...makers.map(i => list[i]),
    { t: 'return', r: [{ t: 'func', params: [], va: true, body: [{ t: 'return', r: [{ t: 'index', o: local(table), k: one({ t: 'call', f: local(decode), a: [{ t: 'vararg' }] }) }] }] }] },
  ];
  const names = new Map([...variables].map(b => [b, b.name]));
  try {
    [...variables].forEach((b, i) => { b.name = `v${i}`; }); // two variables of the script may have the same name
    const calls = uses.map(use => argumentsOf(use).map(valueOf));
    const forth = textsOf(chunk(1), calls, options), back = textsOf(chunk(2), [...calls].reverse(), options).reverse();
    return forth.map((text, i) => (text === back[i] ? text : undefined));
  } finally {
    names.forEach((name, b) => { b.name = name; });
  }
}

/** Replaces such lookups by their texts. Returns { strings, functions }: how many lookups, how many decoders are gone. */
function decodeLookups(main, options) {
  const sum = { strings: 0, functions: 0 }, groups = lookupsIn(main);
  if (!groups.length) return sum;
  const values = new Values(main, analyze(main)), replaced = replacedNames(main, values), homes = homesIn(main);
  const mayUse = name => name === 'math.random' || isRepeatable(name, replaced);
  let seeds = false; // the script starts the random numbers itself: then how many of them are drawn can be seen
  walk(main.body, { expr: e => { if (e.t === 'index' && e.k.t === 'str' && e.k.v === 'randomseed') seeds = true; } });
  for (const group of groups) {
    const hidden = group.uses.filter(use => argumentsOf(use).some(a => a.t === 'str' && !isReadable(a.v))).length;
    const made = hidden * 2 > group.uses.length ? makersOf(group, homes, values, mayUse) : null;
    if (!made) continue;
    const texts = evaluate(group, made, options), known = new Map(group.uses.map((use, i) => [use, texts[i]]).filter(([, text]) => text !== undefined));
    if (!known.size || [...known.values()].filter(isReadable).length < known.size * 0.9) continue;
    sum.strings += replaceExpressions(main, known);
    if (known.size < group.uses.length || seeds) continue;
    for (const i of [...made.makers].reverse()) made.list.splice(i, 1);
    sum.functions++;
  }
  return sum;
}

module.exports = { decodeLookups };

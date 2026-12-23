'use strict';
/*
 * Some authors encrypt the strings of a script themselves before they have it protected. What is left of that is a function of the script
 * that gets unreadable constants and makes text of them:
 *
 *   local function decode(text, key) ... return table.concat(parts) end
 *   print(decode("\254\244\245\0", "~\177\163\187"))
 *
 * Such a function reaches nothing but its arguments and library functions that always give the same results, so it does not matter where and
 * when it runs. Its calls are replaced by what it really returns, and it goes itself when nobody is left who uses it.
 * lookups.js does the same for functions that keep the texts in a table.
 */
const { analyze, walk, mapExpr, mapSub, mapBodies, eachExpr, eachSub, eachBody, declared, loopVars, isConst } = require('../scope');
const { Values } = require('./values');
const { TEXT } = require('./builtins');
const printer = require('../../lang/printer');
const { Runtime } = require('../../rt/runtime');
const limits = require('../../rt/limits');

const STEPS = 2e7; // for all calls of one function
const MS = 4000;

const REPEATABLE = /^(?:(?:string|bit32|bit|utf8|buffer)\.\w+|table\.(?!foreach)\w+|math\.(?!random)\w+|type|typeof|tostring|tonumber|select|next|pairs|ipairs|rawequal|rawlen|rawget|rawset|unpack|setmetatable|assert|error)$/;

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });
/** Is a byte string something a person could have written? */
function isReadable(text) {
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return false;
  try {
    TEXT_DECODER.decode(Buffer.from(text, 'latin1'));
    return true;
  } catch {
    return false;
  }
}

const valueOf = e => (e.t === 'nil' ? undefined : e.t === 'true' ? true : e.t === 'false' ? false : e.v);
const isPlain = e => isConst(e) && (e.t !== 'num' || typeof e.v === 'number');

/** Library functions the script replaces: their names, 'string.*' when it cannot be told which. */
function replacedNames(main, values) {
  const names = new Set();
  const field = (o, k) => {
    const library = values.nameOf(o);
    if (library) names.add(`${library.replace(/^_G\.(?=.)/, '')}.${k && k.t === 'str' ? k.v : '*'}`);
  };
  walk(main.body, {
    stat: s => {
      for (const l of s.t === 'assign' ? s.l : s.t === 'compound' ? [s.l] : []) if (l.t === 'index') field(l.o, l.k);
    },
    expr: e => {
      const name = e.t === 'call' && e.a.length ? values.nameOf(e.f) : null;
      if (name === 'rawset') field(e.a[0], e.a[1]);
      else if (name && /^(?:hook|replace)/.test(name)) names.add(values.nameOf(e.a[0]) || ''); // hookfunction(string.char, f)
    },
  });
  return names;
}

/** Does a library function always give the same results for the same arguments? replaced: see replacedNames() */
const isRepeatable = (name, replaced) => REPEATABLE.test(name) && !replaced.has(name) && !replaced.has(name.replace(/\.\w+$/, '.*'));

/** The expression for a name like 'string.char'. */
const named = name => name.split('.').reduce((o, k) => (o ? { t: 'index', o, k: { t: 'str', v: k } } : { t: 'global', v: k }), null);

/** Which variables around function f it needs, as [binding, expression]; null when its results can depend on anything but its arguments. */
function surroundings(f, values, replaced) {
  const own = new Set(f.params), outside = new Map();
  walk(f.body, { stat: s => { for (const b of [...declared(s), ...loopVars(s)]) own.add(b); }, func: g => g.params.forEach(b => own.add(b)) });
  let holds = true;
  const expression = e => {
    if (!holds) return;
    const name = e.t === 'local_' && own.has(e.b) ? null : values.nameOf(e);
    if (name) {
      if (!isRepeatable(name, replaced)) holds = false;
      else if (e.t === 'local_') outside.set(e.b, named(name));
    } else if (e.t === 'local_') {
      if (own.has(e.b)) return;
      const list = values.valuesOf(e.b);
      if (list.length === 1 && list[0] && isPlain(list[0])) outside.set(e.b, list[0]);
      else holds = false;
    } else if (e.t === 'func') block(e.body);
    else if (e.t === 'global' || e.t === 'raw' || (e.t === 'method' && !((TEXT.has(e.name) || e.name === 'gsub') && isRepeatable(`string.${e.name}`, replaced)))) holds = false;
    else eachSub(e, expression);
  };
  const target = l => {
    if (l.t === 'local_' ? !own.has(l.b) : l.t !== 'index') holds = false;
    else if (l.t === 'index') eachSub(l, expression);
  };
  const block = list => {
    for (const s of list) {
      if (s.t === 'rawst') holds = false;
      if (s.t === 'assign' || s.t === 'compound') {
        for (const l of s.t === 'assign' ? s.l : [s.l]) target(l);
        for (const r of s.t === 'assign' ? s.r : [s.r]) expression(r);
      } else eachExpr(s, expression);
      eachBody(s, block);
    }
  };
  block(f.body);
  return holds ? [...outside] : null;
}

/** Runs statements that return a function, then this function with every list of arguments: its texts, undefined where it fails or gives anything else. */
function textsOf(body, calls, { dialect, profile }) {
  const texts = calls.map(() => undefined), { fuel, deadline } = limits;
  try {
    const rt = new Runtime(profile);
    rt.limit({ steps: STEPS, ms: MS });
    const [run] = rt.load(printer.print({ main: { t: 'func', params: [], body } }, { dialect }), '=decoder')();
    rt.seal();
    for (let i = 0; i < calls.length; i++) {
      try {
        const values = run(...calls[i]);
        if (values.length === 1 && typeof values[0] === 'string') texts[i] = values[0];
      } catch (e) {
        if (e.constructor.name === 'Interrupt') break;
      }
    }
  } catch { // not runnable on its own
  } finally {
    Object.assign(limits, { fuel, deadline });
  }
  return texts;
}

/** Puts texts in the place of expressions (Map expression -> text). Returns their number. */
function replaceExpressions(main, texts) {
  let strings = 0;
  const expression = e => {
    if (texts.has(e)) {
      strings++;
      return { t: 'str', p: e.p, v: texts.get(e) };
    }
    if (e.t === 'func') e.body = block(e.body);
    return mapSub(e, expression);
  };
  const block = list => {
    for (const s of list) {
      if (s.t === 'call') mapSub(s.e, expression); // a statement has to stay a call
      else mapExpr(s, expression);
      mapBodies(s, block);
    }
    return list;
  };
  block(main.body);
  return strings;
}

function decodeOnce(main, options) {
  const facts = analyze(main), values = new Values(main, facts), replaced = replacedNames(main, values), texts = new Map(), decoders = new Set();
  for (const [f, b] of values.holders) {
    const refs = facts.vars.get(b).refs.filter(r => r.w !== true);
    const calls = refs.map(r => values.calleeOf.get(r.e)).filter(c => c && c.a.length && c.a.every(isPlain));
    if (!calls.length || calls.filter(c => c.a.some(a => a.t === 'str' && !isReadable(a.v))).length * 2 <= calls.length) continue;
    const around = surroundings(f, values, replaced);
    if (!around) continue;
    const chunk = [...around.map(([v, e]) => ({ t: 'local', vs: [v], r: [e] })), { t: 'return', r: [f] }];
    const results = textsOf(chunk, calls.map(call => call.a.map(valueOf)), options), found = results.filter(text => text !== undefined);
    if (!found.length || found.filter(isReadable).length < found.length * 0.9) continue;
    results.forEach((text, i) => { if (text !== undefined) texts.set(calls[i], text); });
    decoders.add(b);
  }
  if (!texts.size) return { strings: 0, functions: 0 };

  const strings = replaceExpressions(main, texts);
  const { vars } = analyze(main);
  let functions = 0;
  const isUnused = s => (s.t === 'localfunc' || (s.t === 'local' && s.vs.length === 1)) && decoders.has(declared(s)[0]) && !vars.get(declared(s)[0]).refs.length;
  const sweep = list => list.filter(s => {
    if (isUnused(s)) {
      functions++;
      return false;
    }
    mapBodies(s, sweep);
    eachExpr(s, inside);
    return true;
  });
  const inside = e => {
    if (e.t === 'func') e.body = sweep(e.body);
    else eachSub(e, inside);
  };
  main.body = sweep(main.body);
  return { strings, functions };
}

/** Replaces calls of such functions by their results. Returns { strings, functions }: how many calls, how many functions are gone. */
function decodeStrings(main, options) {
  const sum = { strings: 0, functions: 0 };
  for (let round = 0; round < 8; round++) { // decode(decode("..."))
    const { strings, functions } = decodeOnce(main, options);
    if (!strings) break;
    sum.strings += strings;
    sum.functions += functions;
  }
  return sum;
}

module.exports = { decodeStrings, isReadable, isPlain, isRepeatable, valueOf, named, replacedNames, textsOf, replaceExpressions };

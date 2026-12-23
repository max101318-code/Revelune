'use strict';
// Small helpers that every second script brings along (deepCopy, shuffle, round, formatTime, ...), recognised by what they do.
//
//   known(n, f) -> { name, alt, params: [name or null], locals: Map(binding -> name), results: [name] or null }, or null
//
// The rules look at the structure only, never at guessed names, so one look at every function is enough.
const { eachSub, eachExpr, eachBody } = require('../scope');
const { str } = require('./describe');
const { unparen, isNil, isTrue, isFalse, refers, mentions, fieldOf } = require('./nodes');
const bits = require('./bits');

// ---- the function as a flat list -----------------------------------------------------------------------------------------

// Its own statements and expressions, without those of the functions inside it.
function own(f) {
  if (f.own) return f.own;
  const r = { stats: [], exprs: [] };
  const expr = e => {
    r.exprs.push(e);
    if (e.t !== 'func') eachSub(e, expr);
  };
  const block = list => {
    for (const s of list) {
      r.stats.push(s);
      eachExpr(s, expr);
      eachBody(s, block);
    }
  };
  block(f.node.body);
  return f.own = r;
}

class Shape {
  constructor(n, f) {
    this.n = n;
    this.f = f;
    this.params = f.params.map(p => p.b);
    const { stats, exprs } = own(f);
    this.stats = stats;
    this.exprs = exprs;
    this.returns = f.rets.filter(r => r.length).map(r => unparen(r[0]));
    this.loops = stats.filter(s => s.t === 'forin' || s.t === 'fornum' || s.t === 'while' || s.t === 'repeat');
  }

  /** Position of the parameter the expression is, -1 for anything else. */
  param(e) {
    e = unparen(e);
    return e && e.t === 'local_' ? this.params.indexOf(e.b) : -1;
  }

  /** The value of a local that is set once, else the expression itself. */
  behind(e) {
    e = unparen(e);
    const v = e && e.t === 'local_' && this.param(e) < 0 && this.n.vars.get(e.b);
    return v && v.defs.length === 1 && v.defs[0].e && !v.defs[0].i ? unparen(v.defs[0].e) : e;
  }

  is(e, path) {
    e = unparen(e);
    return Boolean(e) && e.t === 'call' && this.n.global(e.f) === path;
  }

  calls(path) { return this.exprs.filter(e => e.t === 'call' && this.n.global(e.f) === path); }

  /** "string.sub(a, 1, 2)" and "a:sub(1, 2)" -> { name: "sub", args: [a, 1, 2] } */
  textCall(e) {
    e = unparen(e);
    if (!e) return null;
    if (e.t === 'method' && TEXT.test(e.name)) return { name: e.name, args: [e.o, ...e.a] };
    const path = e.t === 'call' ? this.n.global(e.f) : '';
    return path.startsWith('string.') ? { name: path.slice(7), args: e.a } : null;
  }
  textCalls(name) { return this.exprs.map(e => (e.t === 'paren' ? null : this.textCall(e))).filter(c => c && c.name === name); }

  /** Does the text occur in a string constant of the function? */
  says(re) { return this.exprs.some(e => e.t === 'str' && re.test(e.v)); }

  /** math.random(...), rng:NextInteger(...) */
  isRandom(e) {
    e = unparen(e);
    return Boolean(e) && ((e.t === 'call' && this.n.global(e.f) === 'math.random') || (e.t === 'method' && /^Next(?:Integer|Number)$/.test(e.name)));
  }
  get random() { return this.exprs.some(e => this.isRandom(e)); }

  /**
   * The loop "for k, v in pairs(<parameter i>)" or "for k = 1, #<parameter i>": { loop, i, k, v, body, isValue }
   * body: the statements of the loop without "local v = list[k]", isValue(e): is e the element?
   */
  get overParam() {
    for (const loop of this.loops) {
      if (loop.t === 'fornum') {
        const i = number(loop.a) === 1 && !loop.c ? this.param(lengthOf(loop.b)) : -1;
        if (i < 0) continue;
        const isElement = e => e && e.t === 'index' && this.param(e.o) === i && refers(unparen(e.k), loop.v);
        const [first] = loop.body, v = first && first.t === 'local' && first.vs.length === 1 && isElement(unparen(first.r[0])) ? first.vs[0] : null;
        return { loop, i, k: loop.v, v, body: v ? loop.body.slice(1) : loop.body, isValue: e => isElement(e) || (v !== null && refers(e, v)) };
      }
      if (loop.t !== 'forin') continue;
      let e = unparen(loop.ex[0]);
      if (this.is(e, 'pairs') || this.is(e, 'ipairs')) e = e.a[0];
      else if (loop.ex.length > 1 && this.n.global(e) === 'next') e = loop.ex[1];
      e = this.behind(e); // local list = given or {}
      if (!e) continue;
      const i = this.param(e.t === 'bin' && e.op === 'or' && unparen(e.r).t === 'table' ? e.l : e);
      const v = loop.vs[1] || null;
      if (i >= 0) return { loop, i, k: loop.vs[0], v, body: loop.body, isValue: e => v !== null && refers(e, v) };
    }
    return null;
  }

  /** Everything appended to a list: table.insert(list, value), list[#list + 1] = value */
  get appended() {
    const r = this.calls('table.insert').filter(c => c.a.length === 2).map(c => ({ list: unparen(c.a[0]), value: unparen(c.a[1]) }));
    for (const s of this.stats) {
      if (s.t !== 'assign' || s.l.length !== 1 || s.l[0].t !== 'index') continue;
      const { o, k } = s.l[0], key = unparen(k);
      if (key.t === 'bin' && key.op === '+' && key.l.t === 'un' && key.l.op === '#' && o.t === 'local_' && refers(unparen(key.l.e), o.b)) {
        r.push({ list: o, value: unparen(s.r[0]), at: s });
      }
    }
    return r;
  }

  /** Is this local variable what the function gives back? */
  isResult(e) { return e.t === 'local_' && this.returns.length > 0 && this.returns.every(x => refers(x, e.b)); }

  /** Did the local begin as "{}"? */
  startsEmpty(e) {
    const v = this.n.vars.get(e.b);
    return Boolean(v) && v.defs.some(d => d.e && unparen(d.e).t === 'table' && !unparen(d.e).it.length);
  }

}

const TEXT = /^(?:sub|gsub|lower|upper|match|gmatch|find|rep|byte|format|reverse|split|len)$/;
const number = e => {
  e = unparen(e);
  return e && e.t === 'num' ? e.v : null;
};
const one = (s, test) => s.t === 'if' && s.cl.length === 1 && !s.els && test(unparen(s.cl[0].c), s.cl[0].b);
const lengthOf = e => {
  e = unparen(e);
  return e && e.t === 'un' && e.op === '#' ? unparen(e.e) : null;
};

const named = (name, params, extra = {}) => ({ name, params: params || [], alt: extra.alt || null, locals: new Map(extra.locals || []), results: extra.results || null });
/** Parameter names by position: at(['value', 1], ['list', 0]) -> ["list", "value"] */
const at = (...pairs) => {
  const r = [];
  for (const [name, i] of pairs) if (i >= 0) r[i] = name;
  return r;
};

// ---- tables ------------------------------------------------------------------------------------------------------------

function copies(s) {
  const over = s.overParam;
  if (!over || !over.v || over.loop.t !== 'forin') return null;
  const { loop, i, k, v } = over;
  const again = s.exprs.filter(e => e.t === 'call' && s.n.c.callee(e) === s.f);
  const isKey = e => refers(e, k) || (again.includes(e) && e.a.some(a => refers(unparen(a), k)));
  const stores = s.stats.filter(x => x.t === 'assign' && x.l.length === 1 && x.l[0].t === 'index' && isKey(unparen(x.l[0].k)));
  if (!stores.length) return null;
  const target = unparen(stores[0].l[0].o);
  if (target.t !== 'local_' || !stores.every(x => refers(unparen(x.l[0].o), target.b))) return null;
  const values = stores.map(x => unparen(x.r[0]));
  const into = s.params.indexOf(target.b);
  if (into >= 0) { // for k, v in pairs(source) do target[k] = v end
    if (loop.body.length === 1 && loop.body[0] === stores[0] && refers(values[0], v)) return named('merge', at(['target', into], ['source', i]), { alt: ['mergeInto'] });
    return null;
  }
  const given = s.returns.filter(e => s.param(e) !== i).map(e => (s.is(e, 'setmetatable') ? unparen(e.a[0]) : e)); // values that are no table come back as they are
  if (!given.length || !given.every(e => refers(e, target.b)) || !s.startsEmpty(target)) return null;
  if (again.some(e => e.a.some(a => refers(unparen(a), v)))) return named('deepCopy', at(['original', i]), { locals: [[target.b, 'copy']] });
  if (loop.body.length === 1 && loop.body[0] === stores[0] && refers(values[0], v)) {
    return named('copyTable', at(['original', i]), { alt: ['shallowCopy', 'cloneTable'], locals: [[target.b, 'copy']] });
  }
  return null;
}

// for k, v in pairs(source) do if type(v) == "table" ... then merge(target[k], v) elseif target[k] == nil then target[k] = v end end
function merges(s) {
  const over = s.overParam;
  if (!over || !over.v || over.loop.t !== 'forin' || s.params.length > 3) return null;
  const stores = s.stats.filter(x => x.t === 'assign' && x.l.length === 1 && x.l[0].t === 'index' && refers(unparen(x.l[0].k), over.k));
  const into = stores.length ? s.param(stores[0].l[0].o) : -1;
  if (into < 0 || into === over.i || !stores.every(x => s.param(x.l[0].o) === into) || !stores.some(x => over.isValue(unparen(x.r[0])))) return null;
  const isOwn = e => e.t === 'index' && s.param(e.o) === into && refers(unparen(e.k), over.k);
  const missing = s.exprs.some(e => e.t === 'bin' && e.op === '==' && isOwn(unparen(e.l)) && isNil(unparen(e.r)));
  const again = s.exprs.some(e => e.t === 'call' && s.n.c.callee(e) === s.f && e.a.some(a => isOwn(unparen(a))));
  if (missing) return named('applyDefaults', at(['target', into], ['defaults', over.i]), { alt: ['fillDefaults', 'mergeDefaults'] });
  return again ? named('mergeTables', at(['target', into], ['source', over.i]), { alt: ['deepMerge'] }) : null;
}

function shuffles(s) {
  if (!s.random || !s.loops.length || s.stats.length > 12) return null;
  for (const x of s.stats) {
    if (x.t !== 'assign' || x.l.length !== 2 || x.r.length !== 2) continue;
    const parts = [...x.l, ...x.r].map(unparen);
    if (!parts.every(e => e.t === 'index' && unparen(e.o).t === 'local_')) continue;
    const list = unparen(parts[0].o).b, keys = parts.map(e => unparen(e.k));
    if (!parts.every(e => refers(unparen(e.o), list)) || !keys.every(k => k.t === 'local_')) continue;
    if (keys[0].b !== keys[3].b || keys[1].b !== keys[2].b) continue;
    const i = s.params.indexOf(list);
    return i >= 0 || s.returns.some(e => refers(e, list)) ? named('shuffle', at(['list', i])) : null;
  }
  return null;
}

function searches(s) {
  const over = s.overParam;
  if (!over || over.body.length !== 1) return null;
  const { i, k, isValue } = over;
  let found = null;
  one(over.body[0], (c, b) => {
    if (b.length !== 1 || b[0].t !== 'return' || b[0].r.length < 1) return;
    const value = unparen(b[0].r[0]);
    if (c.t === 'bin' && c.op === '==') {
      const other = isValue(unparen(c.l)) ? s.param(c.r) : isValue(unparen(c.r)) ? s.param(c.l) : -1;
      if (other >= 0 && isTrue(value)) found = named('contains', at(['list', i], ['value', other]), { alt: ['includes'] });
      else if (other >= 0 && refers(value, k)) found = named('indexOf', at(['list', i], ['value', other]), { alt: ['findIndex'] });
    } else if (c.t === 'call' && s.param(c.f) >= 0 && isValue(value)) {
      found = named('findFirst', at(['list', i], ['predicate', s.param(c.f)]), { alt: ['findWhere'] });
    }
  });
  return found;
}

function counts(s) {
  const over = s.overParam;
  if (!over || over.body.length !== 1) return null;
  const { body: [x], i } = over;
  const target = x.t === 'compound' ? x.l : x.t === 'assign' && x.l.length === 1 ? x.l[0] : null;
  if (!target || !s.isResult(target)) return null;
  const step = x.t === 'compound' ? x.op === '+' && x.r : unparen(x.r[0]).t === 'bin' && unparen(x.r[0]).op === '+' && refers(unparen(unparen(x.r[0]).l), target.b) && unparen(x.r[0]).r;
  if (!step) return null;
  if (number(step) === 1 && over.loop.t === 'forin') return named('countEntries', at(['entries', i]), { alt: ['countKeys'], locals: [[target.b, 'count']] });
  if (over.isValue(unparen(step))) return named('sum', at(['numbers', i]), { locals: [[target.b, 'total']] });
  return null;
}

function collects(s) {
  const over = s.overParam, appended = s.appended;
  if (!over || appended.length !== 1 || !s.isResult(appended[0].list) || !s.startsEmpty(appended[0].list)) return null;
  if (s.n.vars.get(appended[0].list.b).uses.some(u => u.r === 'setidx' && u.s !== appended[0].at)) return null;
  const { i, k, isValue } = over, [{ list, value }] = appended;
  const calls = s.exprs.filter(e => e.t === 'call' && s.param(e.f) >= 0 && e.a.some(a => isValue(unparen(a))));
  if (calls.length === 1) {
    const f = s.param(calls[0].f);
    if (isValue(value)) return named('filter', at(['list', i], ['predicate', f]), { locals: [[list.b, 'filtered']] });
    if (value === calls[0] || value.t === 'local_') return named('map', at(['list', i], ['transform', f]), { locals: [[list.b, 'mapped']] });
    return null;
  }
  if (over.body.length !== 1 || over.loop.t !== 'forin') return null;
  if (refers(value, k)) return named('getKeys', at(['entries', i]), { locals: [[list.b, 'keys']] });
  if (isValue(value)) return named('getValues', at(['entries', i]), { locals: [[list.b, 'values']] });
  return null;
}

function visits(s) {
  const over = s.overParam;
  if (!over || over.body.length !== 1 || s.returns.length) return null;
  const [x] = over.body;
  if (x.t !== 'call' || x.e.t !== 'call' || s.param(x.e.f) < 0) return null;
  return named('forEach', at(['list', over.i], ['callback', s.param(x.e.f)]));
}

function reverses(s) {
  const [loop] = s.loops;
  if (!loop || loop.t !== 'fornum' || number(loop.c) !== -1 && !(loop.c && loop.c.t === 'un' && number(loop.c.e) === 1)) return null;
  const list = lengthOf(loop.a), i = s.param(list);
  if (i < 0) return null;
  const [x] = s.appended;
  if (!x || !s.isResult(x.list) || x.value.t !== 'index' || s.param(x.value.o) !== i) return null;
  return named('reverse', at(['list', i]), { locals: [[x.list.b, 'reversed']] });
}

function tests(s) {
  if (s.returns.length !== 1 || s.stats.length !== 1) return null;
  const [e] = s.returns, asked = e.t === 'bin' && e.op === '~=' && isNil(unparen(e.r)) ? unparen(e.l) : e, found = s.textCall(asked);
  if (found && found.name === 'find' && s.f.rets[0].length === 1 && s.param(found.args[0]) >= 0 && s.param(found.args[1]) >= 0) { // text:find(word, 1, true) ~= nil
    return named('contains', at(['text', s.param(found.args[0])], [isTrue(unparen(found.args[3])) ? 'word' : 'pattern', s.param(found.args[1])]), { alt: ['containsText'] });
  }
  if (e.t !== 'bin') return null;
  const l = unparen(e.l), r = unparen(e.r);
  if (e.op === '==' && isNil(r) && s.is(l, 'next') && s.param(l.a[0]) >= 0) return named('isEmpty', at(['entries', s.param(l.a[0])]));
  if (e.op === '==') {
    const call = s.textCall(l), end = s.param(r);
    if (call && call.name === 'sub' && end >= 0 && call.args.length > 1) {
      const [text, from, to] = call.args;
      if (number(from) === 1 && s.param(lengthOf(to)) === end) return named('startsWith', at(['text', s.param(text)], ['prefix', end]));
      const back = unparen(from);
      if (back.t === 'un' && back.op === '-' && s.param(lengthOf(back.e)) === end) return named('endsWith', at(['text', s.param(text)], ['suffix', end]));
    }
  }
  if (/^<=?$/.test(e.op) && s.isRandom(l) && s.param(r) >= 0) return named('rollChance', at(['chance', s.param(r)]), { alt: ['chance'] });
  if (/^>=?$/.test(e.op) && s.isRandom(r) && s.param(l) >= 0) return named('rollChance', at(['chance', s.param(l)]), { alt: ['chance'] });
  return null;
}

function gives(s) {
  if (s.stats.length !== 1 || s.params.length !== 1 || s.returns.length !== 1 || s.f.rets[0].length !== 1) return null;
  return s.param(s.returns[0]) === 0 ? named('identity', ['value'], { alt: ['passThrough'] }) : null;
}

function picks(s) {
  if (s.returns.length !== 1 || s.stats.length > 2) return null;
  const [e] = s.returns;
  if (e.t !== 'index' || s.param(e.o) < 0) return null;
  let k = unparen(e.k);
  if (k.t === 'local_') {
    const v = s.n.vars.get(k.b), [d] = v ? v.defs : [];
    k = v && v.defs.length === 1 && d.e ? unparen(d.e) : k;
  }
  return s.isRandom(k) ? named('pickRandom', at(['list', s.param(e.o)]), { alt: ['getRandomElement'] }) : null;
}

// function(className, properties) local object = Instance.new(className); for k, v in pairs(properties) do object[k] = v end; return object end
function creates(s) {
  const [call] = s.calls('Instance.new'), cls = call ? s.param(call.a[0]) : -1;
  if (cls < 0) return null;
  const v = s.n.c.valueOf.get(call), names = { locals: v && v.F === s.f ? [[v.b, 'instance']] : [], alt: ['createInstance', 'make'] };
  let properties = -1;
  for (const x of s.stats) {
    if (x.t !== 'assign' || x.l.length !== 1 || x.l[0].t !== 'index' || x.l[0].k.t === 'str' || !v || !refers(unparen(x.l[0].o), v.b)) continue;
    const loop = s.loops.find(l => l.t === 'forin' && refers(unparen(x.l[0].k), l.vs[0]));
    if (!loop) continue;
    let e = unparen(loop.ex[loop.ex.length > 1 ? 1 : 0]);
    if (s.is(e, 'pairs')) e = unparen(e.a[0]);
    if (e) properties = s.param(e.t === 'bin' && e.op === 'or' ? e.l : e);
  }
  return properties < 0 ? null : named('create', at(['className', cls], ['properties', properties]), names);
}

// ---- numbers and text ----------------------------------------------------------------------------------------------------

const isPowerOfTen = (s, e) => {
  e = unparen(e);
  return Boolean(e) && e.t === 'bin' && e.op === '^' && number(e.l) === 10;
};
// "p1" or "p1 or 0"
const orDefault = (s, e) => {
  e = unparen(e);
  return s.param(e && e.t === 'bin' && e.op === 'or' ? e.l : e);
};

function rounds(s) {
  if (s.returns.length !== 1 || s.stats.length > 3 || !s.params.length) return null;
  const half = s.exprs.some(e => e.t === 'bin' && e.op === '+' && number(e.r) === 0.5);
  const floors = s.calls('math.floor').length + s.calls('math.round').length;
  if (!floors) return null;
  const power = s.exprs.find(e => isPowerOfTen(s, e));
  if (power) {
    const digits = orDefault(s, power.r), v = s.exprs.map(e => s.param(e)).find(i => i >= 0 && i !== digits);
    const factor = s.stats.find(x => x.t === 'local' && x.vs.length === 1 && isPowerOfTen(s, x.r[0]));
    return digits >= 0 && v !== undefined ? named('round', at(['number', v], ['decimals', digits]), { locals: factor ? [[factor.vs[0], 'multiplier']] : [] }) : null;
  }
  const [call] = s.calls('math.floor');
  if (!half || !call || s.stats.length > 1) return null;
  const x = unparen(call.a[0]), value = unparen(x.l);
  if (!value || x.t !== 'bin') return null;
  if (s.param(value) >= 0 && unparen(s.returns[0]) === call) return named('round', at(['number', s.param(value)]));
  if (value.t === 'bin' && value.op === '/' && s.param(value.l) >= 0 && s.param(value.r) >= 0) {
    return named('roundTo', at(['number', s.param(value.l)], ['step', s.param(value.r)]), { alt: ['snap'] });
  }
  return null;
}

function formats(s) {
  if (!s.params.length || !s.returns.length || s.stats.length > 24) return null;
  if (s.textCalls('gsub').some(c => /%d%d%d/.test(str(c.args[1])) && /,/.test(str(c.args[2])))) {
    return named('addCommas', at(['number', source(s, s.returns[0])]), { alt: ['formatNumber', 'commaValue'] });
  }
  const pattern = s.textCalls('gsub').concat(s.textCalls('match'), s.textCalls('gmatch')).map(c => str(c.args[1]) || '');
  if (pattern.some(p => /^\^%s\*\(\.-\)%s\*\$$/.test(p)) || (pattern.some(p => /^\^%s[*+]/.test(p)) && pattern.some(p => /%s[*+]\$$/.test(p)))) {
    if (s.stats.length <= 4) return named('trim', at(['text', source(s, s.returns[0])]));
  }
  const sixty = s.exprs.filter(e => e.t === 'bin' && /^(?:%|\/|\/\/)$/.test(e.op) && number(e.r) === 60);
  if (sixty.length && s.textCalls('format').some(c => /%0?\d*[di]\s*:\s*%0?\d*[di]/.test(str(c.args[0]) || ''))) {
    return named('formatTime', at(['seconds', Math.max(...sixty.map(e => source(s, e.l)))]), { alt: ['formatDuration'] });
  }
  // names[math.floor(math.log(number, 1000))]
  const steps = s.calls('math.log').find(c => number(c.a[1]) === 1000);
  if (steps && s.returns.some(e => e.t === 'bin' && e.op === '..')) return named('abbreviateNumber', at(['number', source(s, steps.a[0])]), { alt: ['formatNumber', 'shortenNumber'] });
  if (s.says(/^[Kk]$/) && s.says(/^[Mm]$/) && s.says(/^[Bb]$/)) {
    const isNumber = (e, depth = 0) => {
      e = unparen(e);
      if (!e || depth > 4) return false;
      if (e.t === 'local_') return s.n.vars.get(e.b).defs.some(d => isNumber(d.e, depth + 1));
      return s.is(e, 'tonumber') || (e.t === 'bin' && (e.op === '*' || (/^(?:or|and)$/.test(e.op) && isNumber(e.l, depth + 1))));
    };
    if (s.calls('tonumber').length && s.returns.some(e => isNumber(e))) return named('parseNumber', at(['text', 0]), { alt: ['parseAmount'] });
    if (s.returns.some(e => e.t === 'bin' && e.op === '..' || s.textCall(e))) return named('abbreviateNumber', at(['number', 0]), { alt: ['formatNumber', 'shortenNumber'] });
  }
  return null;
}

/** The parameter a value is made from: "tostring(p):reverse():gsub(...)", "math.floor(p % 3600)" -> position of p, -1 when it is none. */
function source(s, e, depth = 0) {
  e = unparen(e);
  if (!e || depth > 6) return -1;
  const i = s.param(e);
  if (i >= 0) return i;
  const text = s.textCall(e);
  if (text) return source(s, text.args[0], depth + 1);
  if (e.t === 'call' && /^(?:tostring|tonumber|math\.\w+)$/.test(s.n.global(e.f))) return source(s, e.a[0], depth + 1);
  if (e.t === 'bin') return source(s, e.l, depth + 1);
  if (e.t === 'local_') {
    const v = s.n.vars.get(e.b), d = v && v.F === s.f && v.defs.find(x => x.e);
    return d && !d.i ? source(s, d.e, depth + 1) : -1;
  }
  return -1;
}

// for i = 1, #text do total = total + string.byte(text, i) end return total % 256. With total * 31 the order counts as well: a hash
function sums(s) {
  if (s.stats.length > 10 || !s.loops.length || s.params.length > 1) return null;
  const byte = e => {
    const call = s.textCall(e);
    return call && call.name === 'byte' ? call : null;
  };
  for (const x of s.stats) {
    const step = x.t === 'assign' && x.l.length === 1 ? unparen(x.r[0]) : null, e = x.t === 'compound' && x.op === '+' ? x.r : step && step.t === 'bin' && step.op === '+' ? step.r : null;
    const call = e && byte(e), sum = x.t === 'compound' ? x.l : x.l && x.l[0];
    if (!call || sum.t !== 'local_' || !s.returns.some(r => mentions(r, sum.b))) continue;
    const text = at(['text', s.param(call.args[0])]);
    if (!step || refers(unparen(step.l), sum.b)) return named('calculateChecksum', text, { alt: ['getChecksum', 'hashText'], locals: [[sum.b, 'total']] });
    return mentions(step.l, sum.b) ? named('hashText', text, { alt: ['getHash', 'calculateHash'], locals: [[sum.b, 'hash']] }) : null;
  }
  return null;
}

// Both directions of the usual base64 code: text -> bits -> groups of six (eight) bits
function base64(s) {
  const groups = s.exprs.map(e => (e.t === 'str' && /^(?:%d){3}(?:%d\?)+$/.test(e.v) ? e.v.split('%d').length - 1 : 0));
  const i = Math.max(0, s.returns.length ? source(s, s.returns[0]) : 0);
  if (groups.includes(6)) return named('base64Encode', at(['text', i]), { alt: ['encodeBase64'] });
  return groups.includes(8) ? named('base64Decode', at(['text', i]), { alt: ['decodeBase64'] }) : null;
}

function splits(s) {
  if (s.params.length < 1 || s.params.length > 2) return null;
  const [append] = s.appended;
  if (!append || !s.isResult(append.list)) return null;
  for (const c of s.textCalls('gmatch')) {
    const text = s.param(c.args[0]), pattern = unparen(c.args[1]);
    if (text < 0) continue;
    const used = [];
    const look = e => {
      if (e.t === 'local_') used.push(e.b);
      eachSub(e, look);
    };
    if (pattern) look(pattern);
    const v = pattern && pattern.t === 'local_' ? s.n.vars.get(pattern.b) : null;
    if (v) for (const d of v.defs) if (d.e) look(d.e);
    const by = used.map(b => s.params.indexOf(b)).find(i => i >= 0 && i !== text);
    if (by !== undefined || /^\(?\[\^/.test(str(pattern) || '')) return named('split', at(['text', text], ['separator', by === undefined ? -1 : by]), { locals: [[append.list.b, 'parts']] });
  }
  return splitsByFind(s, append);
}

// The same with a loop around text:find(separator, position) or text:find("(.-)" .. separator, position)
function splitsByFind(s, append) {
  if (!s.loops.some(x => x.t === 'while' || x.t === 'repeat')) return null;
  for (const c of s.textCalls('find')) {
    const text = s.param(c.args[0]), pattern = s.behind(c.args[1]);
    if (text < 0 || !pattern) continue;
    const by = s.param(pattern.t === 'bin' && pattern.op === '..' ? pattern.r : pattern);
    if (by < 0 || by === text) continue;
    return named('split', at(['text', text], ['separator', by]), { locals: [[append.list.b, 'parts']] });
  }
  return null;
}

// for part in path:gmatch("[^%.]+") do value = value[part] end return value
function followsPath(s) {
  const loop = s.loops.find(x => x.t === 'forin'), c = loop && s.textCall(loop.ex[0]), path = c && c.name === 'gmatch' ? s.param(c.args[0]) : -1;
  if (path < 0) return null;
  const isStep = (l, e) => l.t === 'local_' && e.t === 'index' && refers(unparen(e.o), l.b) && refers(unparen(e.k), loop.vs[0]);
  const step = s.stats.find(x => x.t === 'assign' && x.l.length === 1 && isStep(x.l[0], unparen(x.r[0])));
  if (!step || !s.returns.some(e => refers(e, step.l[0].b))) return null;
  const v = s.n.vars.get(step.l[0].b), root = v.role === 'param' ? s.param(step.l[0]) : v.defs[0].e ? s.param(v.defs[0].e) : -1;
  return named('getByPath', at(['path', path], ['root', root]), { alt: ['resolvePath'], locals: root < 0 || v.role === 'param' ? [] : [[step.l[0].b, 'value']] });
}

// function(...) return ... end
function passesOn(s) {
  if (s.stats.length !== 1 || s.f.rets.length !== 1 || s.f.rets[0].length !== 1) return null;
  const [e] = s.returns;
  if (e.t === 'vararg' && !s.params.length) return named('identity', [], { alt: ['passThrough'] });
  return s.params.length === 1 && s.param(e) === 0 ? named('identity', ['value'], { alt: ['passThrough'] }) : null;
}

// return { n = select("#", ...), ... }
function packs(s) {
  if (s.params.length || s.stats.length !== 1 || s.returns.length !== 1 || s.returns[0].t !== 'table') return null;
  const { it } = s.returns[0], count = it.find(x => x.k && str(x.k) === 'n');
  if (it.length !== 2 || !count || !s.is(count.v, 'select') || str(unparen(count.v).a[0]) !== '#') return null;
  return it.some(x => !x.k && x.v.t === 'vararg') ? named('pack', [], { alt: ['packValues'] }) : null;
}

// position = position + length; return contents:sub(position - length + 1, position): the next piece of a text the functions around share
function reads(s) {
  const c = s.returns.length === 1 && s.params.length === 1 ? s.textCall(s.returns[0]) : null;
  if (!c || c.name !== 'sub' || c.args.length !== 3 || s.param(c.args[0]) >= 0) return null;
  const end = unparen(c.args[2]), isEnd = e => e.t === 'local_' && e.b === end.b;
  const moves = end.t === 'local_' && s.stats.some(x => (x.t === 'compound' && x.op === '+' && isEnd(x.l)) || (x.t === 'assign' && x.l.some(isEnd)));
  return moves ? named('readText', ['length'], { alt: ['readNext'] }) : null;
}

// local text = ""; for i = 1, length do text = text .. string.sub(alphabet, r, r) end
function invents(s) {
  if (!s.random || !s.loops.length || !s.returns.length || s.stats.length > 12) return null;
  const picked = s.textCalls('sub').some(c => c.args.length === 3 && sameValue(c.args[1], c.args[2]) && s.param(c.args[0]) < 0);
  const made = s.calls('string.char').some(c => s.isRandom(c.a[0]) || unparen(c.a[0] || {}).t === 'local_');
  const text = s.returns.every(e => s.is(e, 'table.concat') || isText(s, e));
  if (!text || !(picked || made)) return null;
  const loop = s.loops.find(x => x.t === 'fornum'), i = loop ? s.param(loop.b) : -1;
  return named('randomString', at(['length', i]), { alt: ['generateRandomString'] });
}
const sameValue = (a, b) => {
  a = unparen(a);
  b = unparen(b);
  return a.t === b.t && (a.t === 'local_' ? a.b === b.b : a.t === 'num' && a.v === b.v);
};
const isText = (s, e) => {
  const v = e.t === 'local_' && s.n.vars.get(e.b);
  return Boolean(v) && v.defs.some(d => d.e && unparen(d.e).t === 'bin' && unparen(d.e).op === '..');
};

// table.concat({ ... }, "/")
function joins(s) {
  const [call] = s.returns, list = s.stats.length === 1 && s.is(call, 'table.concat') ? unparen(call.a[0]) : null;
  if (!list || list.t !== 'table' || list.it.length !== 1 || list.it[0].k || list.it[0].v.t !== 'vararg') return null;
  const by = call.a[1] && s.behind(call.a[1]), cut = by && s.textCall(by); // package.config:sub(1, 1)
  const isPath = by && (/^[\\/]$/.test(str(by) || '') || (cut && cut.name === 'sub' && s.n.global(cut.args[0]) === 'package.config'));
  return isPath ? named('joinPath', [], { alt: ['buildPath'] }) : named('join', [], { alt: ['joinText', 'concat'] });
}

// string.format("%02d", number)
function pads(s) {
  const c = s.stats.length === 1 && s.returns.length === 1 && s.params.length === 1 ? s.textCall(s.returns[0]) : null;
  return c && c.name === 'format' && /^%0\dd$/.test(str(c.args[0]) || '') && source(s, c.args[1]) === 0 ? named('padNumber', ['number'], { alt: ['twoDigits'] }) : null;
}

// 1, -1 or 0 after a look at the numbers in both texts: "1.4.2" and "1.10"
function comparesVersions(s) {
  if (s.params.length !== 2 || !s.returns.length || !s.loops.length) return null;
  const patterns = s.textCalls('gmatch').concat(s.textCalls('match')).filter(c => /%d/.test(str(c.args[1]) || ''));
  if (![0, 1].every(i => patterns.some(c => s.param(c.args[0]) === i))) return null;
  const numbers = new Set();
  const look = e => {
    e = unparen(e);
    if (e.t === 'bin' && /^(?:and|or)$/.test(e.op)) [e.l, e.r].forEach(look);
    else if (e.t === 'un' && e.op === '-') numbers.add(-number(e.e));
    else numbers.add(number(e));
  };
  s.returns.forEach(look);
  if (numbers.has(1) && numbers.has(-1)) return named('compareVersions', ['version', 'otherVersion']);
  return s.returns.some(isTrue) && s.returns.some(isFalse) ? named('isNewerVersion', ['version', 'otherVersion'], { alt: ['compareVersions'] }) : null;
}

// "{" .. key .. " = " .. serialize(value) .. "}": the text of a value, with everything inside of a table
function serializes(s) {
  if (!s.params.length || !s.returns.length || !s.says(/[{[]/)) return null;
  const again = s.exprs.some(e => e.t === 'call' && s.n.c.callee(e) === s.f);
  if (!again || !s.calls('type').concat(s.calls('typeof')).some(c => s.param(c.a[0]) === 0)) return null;
  const isWritten = e => e.t === 'str' || (e.t === 'bin' && e.op === '..') || s.is(e, 'tostring') || s.is(e, 'table.concat') || (s.textCall(e) || {}).name === 'format' || isText(s, e);
  if (!s.returns.every(isWritten)) return null;
  const by = s.textCalls('rep').map(c => unparen(c.args[1])).map(e => s.param(e && e.t === 'bin' ? e.l : e)).find(i => i > 0);
  return named(s.says(/^null$/) ? 'encodeJson' : 'serialize', at(['value', 0], ['indent', by === undefined ? -1 : by]), { alt: s.says(/^null$/) ? ['toJson'] : ['tableToString', 'dumpTable'] });
}

// ("%02X"):format(byte) for every character of a text, and back
function hexes(s) {
  if (!s.params.length || !s.returns.length || s.stats.length > 12) return null;
  const pairs = s.calls('tonumber').filter(c => number(c.a[1]) === 16).map(c => s.textCall(c.a[0])).filter(c => c && c.name === 'sub' && number(c.args[2]) === number(c.args[1]) + 1);
  if (pairs.length >= 3) { // tonumber(hex:sub(1, 2), 16), tonumber(hex:sub(3, 4), 16), ...
    const several = s.f.rets.some(r => r.length >= 3);
    return named('hexToRgb', at(['hex', source(s, pairs[0].args[0])]), { alt: ['hexToColor'], results: several ? ['r', 'g', 'b', 'a'] : [several ? null : 'color'] });
  }
  if (s.says(/^0123456789abcdef$/i) && s.loops.length && s.params.length < 3) return named('toHex', ['number'], { alt: ['numberToHex'] });
  if (!s.loops.length && s.stats.length < 3 && s.textCalls('format').some(c => /^%02[xX]$/.test(str(c.args[0]) || '') && s.param(c.args[1]) >= 0)) return named('byteToHex', ['byte']);
  const [replaced] = s.textCalls('gsub'), byChar = replaced && unparen(replaced.args[2]), each = byChar && byChar.t === 'func' ? new Shape(s.n, s.n.c.byNode.get(byChar)) : null;
  if (each && str(replaced.args[1]) === '.' && each.says(/^%02[xX]$/) && each.textCalls('byte').length) return named('toHex', at(['text', s.param(replaced.args[0])]), { alt: ['stringToHex', 'encodeHex'] });
  const every = s.loops.length > 0 || s.textCalls('gsub').length > 0;
  if (!every) return null;
  const isHex = c => /^%02[xX]$/.test(str(c.args[0]) || '');
  if (s.textCalls('format').some(isHex) && s.textCalls('byte').length) return named('toHex', at(['text', 0]), { alt: ['stringToHex', 'encodeHex'] });
  if (s.calls('string.char').some(c => s.is(c.a[0], 'tonumber') && number(unparen(c.a[0]).a[1]) === 16)) return named('fromHex', at(['hex', 0]), { alt: ['hexToString', 'decodeHex'] });
  return null;
}

// string.char(bxor(byte of the text, byte of the key)) for every character
function ciphers(s) {
  if (s.params.length !== 2 || !s.loops.length || !s.returns.length || s.stats.length > 14) return null;
  const used = s.params.map((_, i) => s.textCalls('byte').concat(s.textCalls('sub')).some(c => s.param(c.args[0]) === i));
  if (!used.every(Boolean) || !s.calls('string.char').length) return null;
  const [loop] = s.loops, text = loop.t === 'fornum' ? s.param(lengthOf(loop.b)) : -1;
  if (text < 0) return null;
  const isXor = s.exprs.some(e => (e.t === 'call' && /^bit(?:32)?\.bxor$/.test(s.n.global(e.f))) || (e.t === 'bin' && e.op === '~'));
  const params = at(['text', text], ['key', 1 - text]);
  if (isXor) return named('xorText', params, { alt: ['xorCipher', 'encrypt'] });
  const isByte = e => {
    let found = (s.textCall(e) || {}).name === 'byte';
    if (!found) eachSub(e, x => { found = found || isByte(x); });
    return found;
  };
  const inner = s.exprs.filter(e => e.t === 'bin' && e.op === '%').map(e => unparen(e.l)).find(e => e.t === 'bin' && /^[-+]$/.test(e.op) && isByte(e));
  return inner ? named(firstSign(inner) === '-' ? 'decrypt' : 'encrypt', params) : null;
}
// "a - b + 256" takes the key away, "a + b - 1" adds it
const firstSign = e => {
  const l = unparen(e.l);
  return l && l.t === 'bin' && /^[-+]$/.test(l.op) ? firstSign(l) : e.op;
};

// number = number * 256 + byte(text, i)
function joinsBytes(s) {
  if (!s.params.length || s.stats.length > 5 || s.returns.length !== 1 || !s.loops.length || s.returns[0].t !== 'local_') return null;
  const grows = s.exprs.some(e => e.t === 'bin' && e.op === '+' && [e.l, e.r].map(unparen).some(x => x.t === 'bin' && x.op === '*' && number(x.r) === 256 && refers(unparen(x.l), s.returns[0].b)));
  return grows && s.textCalls('byte').length ? named('bytesToNumber', at(['bytes', source(s, s.textCalls('byte')[0].args[0])]), { alt: ['bytesToInt'] }) : null;
}

// string.char(number % 256) .. text, then number / 256
function splitsBytes(s) {
  if (s.params.length !== 2 || s.stats.length > 6 || !s.loops.length || !s.returns.length || !s.calls('string.char').length) return null;
  const divided = s.stats.some(x => x.t === 'assign' && s.param(x.l[0]) === 0 && s.exprs.some(e => e.t === 'bin' && e.op === '/' && number(e.r) === 256 && mentions(e.l, s.params[0])));
  const [loop] = s.loops, isCount = loop.t === 'fornum' && s.param(loop.b) === 1;
  return divided && isCount && s.exprs.some(e => e.t === 'bin' && e.op === '%' && number(e.r) === 256 && s.param(e.l) === 0) ? named('numberToBytes', ['number', 'count']) : null;
}

// text .. "\128" .. ("\0"):rep(n): what a hash function puts behind the text
function padsMessage(s) {
  const isPadded = s.params.length && s.stats.length < 12 && s.returns.length && s.says(/^\x80$/) && s.textCalls('rep').some(c => str(c.args[0]) === '\0');
  return isPadded ? named('padMessage', ['text', s.params.length > 1 ? 'length' : null]) : null;
}

// return value == "true"
function booleans(s) {
  if (s.params.length !== 1 || s.stats.length > 4 || !s.returns.length || !s.says(/^true$/)) return null;
  const isTest = e => e.t === 'bin' && e.op === '==' && str(e.r) === 'true' && source(s, e.l) === 0;
  return s.returns.some(isTest) || (s.says(/^false$/) && s.returns.some(isTrue) && s.returns.some(isFalse)) ? named('toBoolean', ['text'], { alt: ['parseBoolean'] }) : null;
}

// ---- places ----------------------------------------------------------------------------------------------------------------

// position.x: [position of the parameter, "x"]
const coordinate = (s, e) => {
  e = unparen(e);
  const key = e && fieldOf(e), i = key && /^[xyz]$/i.test(key) ? s.param(e.o) : -1;
  return i < 0 ? null : [i, key.toLowerCase()];
};

// position.x .. "," .. position.y
function writesPlace(s) {
  const value = s.returns.find(e => !isNil(e)), found = [];
  if (!value || s.returns.length > 2 || s.stats.length > 3) return null;
  const text = s.textCall(value);
  const part = e => {
    e = unparen(e);
    if (e.t === 'bin' && e.op === '..') return part(e.l) && part(e.r);
    if (e.t === 'str') return e.v.length < 4;
    while (e && e.t === 'call' && /^(?:tostring|math\.(?:floor|round|ceil))$/.test(s.n.global(e.f))) e = unparen(e.a[0]);
    const at = coordinate(s, e);
    if (at) found.push(at);
    return Boolean(at);
  };
  if (!(text && text.name === 'format' && !/[a-z]{3}/i.test(str(text.args[0]) || 'none') ? text.args.slice(1).every(part) : part(value))) return null;
  if (new Set(found.map(x => x[0])).size !== 1 || new Set(found.map(x => x[1])).size < 2) return null;
  return named('positionToString', at(['position', found[0][0]]), { alt: ['positionToKey'] });
}

// return math.abs(a.x - b.x) <= 7 and math.abs(a.y - b.y) <= 5
function ranges(s) {
  const e = s.returns[s.returns.length - 1];
  if (!e || !s.params.length || e.t !== 'bin' || s.stats.length > 8 || !s.returns.slice(0, -1).every(x => isFalse(x) || isNil(x))) return null;
  const isDistance = x => {
    const d = s.behind(x), path = d.t === 'call' ? s.n.global(d.f) : d.t === 'method' ? d.name : '';
    if (/^math\.(?:abs|sqrt)$/.test(path)) return true;
    const v = unparen(x).t === 'local_' ? s.n.vars.get(unparen(x).b) : null, call = v && v.defs.length === 1 && v.defs[0].e ? unparen(v.defs[0].e) : d;
    return /(?:dist|distance|magnitude)$/i.test(call.t === 'method' ? call.name : call.t === 'call' ? s.n.global(call.f) : fieldOf(call) || '') || (d.t === 'un' && d.op === '#' && unparen(d.e).t === 'bin');
  };
  let limits = 0;
  const look = (x, op, sign) => {
    x = unparen(x);
    if (x.t !== 'bin') return false;
    if (x.op === op) return look(x.l, op, sign) && look(x.r, op, sign);
    if (x.op === '==' || x.op === '~=') return x.op === (op === 'and' ? '==' : '~=');
    const [far, near] = x.op[0] === sign ? [x.l, x.r] : [x.r, x.l];
    if (!/^[<>]=?$/.test(x.op) || !isDistance(far) || isDistance(near)) return false;
    limits++;
    return true;
  };
  if (look(e, 'and', '<') && limits) return named('isInRange', [], { alt: ['isNearby', 'isClose'] });
  limits = 0;
  return look(e, 'or', '>') && limits ? named('isFarAway', [], { alt: ['isOutOfRange'] }) : null;
}

// 0, 1, 2 or 3, depending on the coordinates of two places
function headings(s) {
  if (s.params.length < 2 || s.returns.length < 3 || s.stats.length > 30) return null;
  const numbers = s.returns.filter(e => !isNil(e)).map(number);
  if (new Set(numbers).size < 3 || !numbers.every(x => x !== null && x >= 0 && x <= 8)) return null;
  const read = s.exprs.map(e => coordinate(s, e)).filter(Boolean), of = i => new Set(read.filter(x => x[0] === i).map(x => x[1]));
  return ['x', 'y'].every(axis => of(0).has(axis) && of(1).has(axis)) ? named('getDirection', ['from', 'to'], { alt: ['directionTo'] }) : null;
}

// ---- hashes ----------------------------------------------------------------------------------------------------------------

// The first word of the state that every implementation starts with
const STATES = { 1779033703: 'sha256', 3238371032: 'sha224', 1732584193: 'md5', 2166136261: 'fnv1a' };
function hashes(s) {
  if (s.f === s.n.c.main) return null;
  const constants = new Set(s.exprs.filter(e => e.t === 'num').map(e => e.v));
  const found = Object.keys(STATES).map(Number).find(v => constants.has(v));
  if (found) {
    const kind = STATES[found] === 'md5' && constants.has(3285377520) ? 'sha1' : STATES[found];
    if (s.returns.length && s.params.some((_, i) => s.exprs.some(e => s.param(lengthOf(e)) === i))) return named(kind, ['text']);
    if (s.exprs.some(e => e.t === 'func')) return s.params.length ? null : named('create' + kind[0].toUpperCase() + kind.slice(1)); // the whole library
    return kind === 'fnv1a' ? null : { ...named('init' + kind[0].toUpperCase() + kind.slice(1), ['state']), hash: kind };
  }
  for (const e of s.exprs) { // the function that starts with such a state and gives back the digest
    const g = e.t === 'call' ? s.n.c.callee(e) : null, start = g && g !== s.f && s.f.params.length && s.returns.length ? known(s.n, g) : null;
    if (start && start.hash) return named(start.hash, ['text']);
  }
  return null;
}

// bxor, rshift, ... without bit32
function calculatesBits(s) {
  const operationOf = (n, g) => (g && (known(n, g) || {}).isBits ? g.known.name : null), name = bits.operation(s, operationOf);
  return name ? { ...named(name, bits.PARAMS[name] || ['a', 'b']), isBits: true } : null;
}

// ---- calls ---------------------------------------------------------------------------------------------------------------

// function(callback, ...) local ok, err = pcall(callback, ...); if not ok then warn(err) end end
function protects(s) {
  if (s.stats.length > 6 || !s.params.length) return null;
  const [call] = s.calls('pcall').concat(s.calls('xpcall'));
  const i = call ? s.param(call.a[0]) : -1;
  if (i < 0) return null;
  if (s.loops.length) { // again until it works, but a limited number of times
    const [loop] = s.loops, ok = s.n.c.valueOf.get(call);
    const again = loop.t === 'fornum' || (loop.t === 'repeat' && ok && refers(unparen(loop.c), ok.b));
    return again ? named('retry', at(['callback', i]), { alt: ['tryRepeatedly'] }) : null;
  }
  return named('safeCall', at(['callback', i]), { alt: ['tryCall'] });
}

// while not condition() and tick() - started < timeout do wait() end
function waits(s) {
  const loop = s.loops.find(x => x.t === 'while' || x.t === 'repeat');
  if (!loop || s.stats.length > 8 || !(s.calls('task.wait').length || s.calls('wait').length)) return null;
  let i = -1;
  const look = e => {
    if (e.t === 'call' && s.param(e.f) >= 0) i = s.param(e.f);
    eachSub(e, look);
  };
  look(loop.c);
  return i < 0 ? null : named('waitUntil', at(['condition', i]), { alt: ['waitFor'] });
}

const RULES = [gives, creates, sums, copies, merges, serializes, comparesVersions, joins, pads, writesPlace, ranges, headings, shuffles, searches, counts, collects, visits, reverses, tests, picks, rounds, base64, hexes, ciphers, joinsBytes, splitsBytes, padsMessage, booleans, formats, splits, followsPath, packs, passesOn, invents, reads,
  protects, waits, calculatesBits];

/** What helper the function is, judged by its code. */
function known(n, f) {
  if (f.known !== undefined) return f.known;
  f.known = null;
  if (f === n.c.main || f.node.body.length > 40) return null;
  const s = new Shape(n, f);
  for (const rule of f.node.body.length > 12 ? [hashes] : [...RULES, hashes]) {
    const r = rule(s);
    if (r) return f.known = r;
  }
  return null;
}

module.exports = { known, own };

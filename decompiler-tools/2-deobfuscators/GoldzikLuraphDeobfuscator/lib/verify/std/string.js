'use strict';
// String library of Luau.
const E = require('../exec');
const A = require('./args');
const { Matcher, search } = require('./pattern');
const { format, pack, packsize, unpack } = require('./format');
const { LuaTable, call, libError, native, tname, numstr } = E;
const { NONE } = A;

const position = (i, n) => (i < 0 ? i + n + 1 : i); // may stay below 1
const SPECIALS = /[\^$*+?.()[\]%-]/;

function find(...a) {
  const s = A.string(a, 1);
  const p = A.string(a, 2);
  let init = position(A.optInteger(a, 3, 1), s.length);
  if (init < 1) init = 1;
  else if (init > s.length + 1) return [undefined];
  if ((a[3] !== undefined && a[3] !== false) || !SPECIALS.test(p)) {
    const at = s.indexOf(p, init - 1);
    return at < 0 ? [undefined] : [at + 1, at + p.length];
  }
  const r = search(s, p, init - 1);
  return r ? [r.from + 1, r.to, ...r.m.captures(r.from, r.to, false)] : [undefined];
}

function match(...a) {
  const s = A.string(a, 1);
  const p = A.string(a, 2);
  let init = position(A.optInteger(a, 3, 1), s.length);
  if (init < 1) init = 1;
  else if (init > s.length + 1) return [undefined];
  const r = search(s, p, init - 1);
  return r ? r.m.captures(r.from, r.to) : [undefined];
}

function gmatch(...a) {
  const s = A.string(a, 1);
  const p = A.string(a, 2);
  let from = 0;
  return [native('', () => {
    for (; from <= s.length; from++) {
      const m = new Matcher(s, p);
      const to = m.match(from, 0);
      if (to === -1) continue;
      const start = from;
      from = to === start ? to + 1 : to; // an empty match moves on by one
      return m.captures(start, to);
    }
    return NONE;
  })];
}

function gsub(...a) {
  const s = A.string(a, 1);
  const p = A.string(a, 2);
  const r = a[2];
  const isText = typeof r === 'string' || typeof r === 'number';
  if (!isText && typeof r !== 'function' && !(r instanceof LuaTable)) throw A.argError(3, 'string/function/table', a);
  const template = isText ? (typeof r === 'number' ? numstr(r) : r) : null;
  const limit = A.optInteger(a, 4, s.length + 1);
  const anchor = p[0] === '^';
  const pattern = anchor ? p.slice(1) : p;
  let out = '';
  let at = 0;
  let n = 0;
  while (n < limit) {
    const m = new Matcher(s, pattern);
    const to = m.match(at, 0);
    if (to !== -1) {
      n++;
      out += replacement(m, at, to, r, template);
    }
    if (to !== -1 && to > at) at = to;
    else if (at < s.length) out += s[at++];
    else break;
    if (anchor) break;
  }
  return [out + s.slice(at), n];
}

function replacement(m, from, to, r, template) {
  let v;
  if (template !== null) {
    if (!template.includes('%')) return template;
    return template.replace(/%([\s\S])?/g, (_, c) => {
      if (c === '%') return '%';
      if (c === '0') return m.s.slice(from, to);
      if (c === undefined || c < '1' || c > '9') throw libError("invalid use of '%' in replacement string");
      const x = m.capture(c.charCodeAt(0) - 49, from, to);
      return typeof x === 'number' ? numstr(x) : x;
    });
  }
  if (typeof r === 'function') v = call(r, ...m.captures(from, to))[0];
  else v = E.idx(r, m.capture(0, from, to));
  if (v === undefined || v === false) return m.s.slice(from, to);
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return numstr(v);
  throw libError(`invalid replacement value (a ${tname(v)})`);
}

function split(...a) {
  const s = A.string(a, 1);
  const sep = A.optString(a, 2, ',');
  return [LuaTable.from(s.split(sep))];
}

const functions = {
  len: (...a) => [A.string(a, 1).length],
  sub(...a) {
    const s = A.string(a, 1);
    let i = position(A.integer(a, 2), s.length);
    let j = position(A.optInteger(a, 3, -1), s.length);
    if (i < 1) i = 1;
    if (j > s.length) j = s.length;
    return [i <= j ? s.slice(i - 1, j) : ''];
  },
  reverse: (...a) => [A.string(a, 1).split('').reverse().join('')],
  lower: (...a) => [A.string(a, 1).replace(/[A-Z]+/g, x => x.toLowerCase())],
  upper: (...a) => [A.string(a, 1).replace(/[a-z]+/g, x => x.toUpperCase())],
  rep(...a) {
    const s = A.string(a, 1);
    const n = A.integer(a, 2);
    if (n <= 0) return [''];
    if (s.length * n > 1 << 28) throw libError('resulting string too large');
    return [s.repeat(n)];
  },
  byte(...a) {
    const s = A.string(a, 1);
    let i = position(A.optInteger(a, 2, 1), s.length);
    let j = position(A.optInteger(a, 3, i), s.length);
    if (i < 1) i = 1;
    if (j > s.length) j = s.length;
    if (i === j) return [s.charCodeAt(i - 1)];
    const r = [];
    for (; i <= j; i++) r.push(s.charCodeAt(i - 1));
    return r;
  },
  char(...a) {
    let s = '';
    for (let i = 1; i <= a.length; i++) {
      const c = A.integer(a, i);
      if ((c & 255) !== c) throw A.argValueError(i, 'invalid value');
      s += String.fromCharCode(c);
    }
    return [s];
  },
  find, match, gmatch, gsub, split, pack, packsize, unpack,
};

function install(G, tostring) {
  const lib = A.library({ ...functions, format: format(tostring) });
  G.set('string', lib);
  const meta = new LuaTable();
  meta.set('__index', lib);
  E.setStringMeta(meta);
}

module.exports = { install };

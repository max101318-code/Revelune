'use strict';
// utf8 library of Luau with Roblox's additions (graphemes, nfcnormalize, nfdnormalize). Strings are byte strings.
const { libError, native } = require('../exec');
const { utf8Bytes } = require('../../lang/parser');
const A = require('./args');
const { NONE } = A;

const LIMITS = [0, 0x80, 0x800, 0x10000]; // smallest code point of each sequence length
const continues = (s, i) => (s.charCodeAt(i) & 0xc0) === 0x80;
const position = (i, n) => (i >= 0 ? i : -i > n ? 0 : n + i + 1);

/** Code point at s[i] as { code, end }, or null for an invalid sequence. */
function decode(s, i) {
  let c = s.charCodeAt(i);
  if (c < 0x80) return { code: c, end: i + 1 };
  let n = 0;
  let code = 0;
  for (; c & 0x40; c = (c << 1) & 0xff) {
    const cc = s.charCodeAt(i + ++n);
    if ((cc & 0xc0) !== 0x80) return null;
    code = (code << 6) | (cc & 0x3f);
  }
  code |= (c & 0x7f) << (n * 5);
  if (n === 0 || n > 3 || code > 0x10ffff || code < LIMITS[n] || (code >= 0xd800 && code < 0xe000)) return null;
  return { code, end: i + n + 1 };
}

const toJs = s => Buffer.from(s, 'latin1').toString('utf8');
const fromJs = s => Buffer.from(s, 'utf8').toString('latin1');

function normalize(form) {
  return (...a) => {
    const s = A.string(a, 1);
    for (let i = 0; i < s.length;) {
      const d = decode(s, i);
      if (!d) throw A.argValueError(1, 'string is not valid UTF-8');
      i = d.end;
    }
    return [fromJs(toJs(s).normalize(form))];
  };
}

const step = native('', (...a) => {
  const s = A.string(a, 1);
  let n = A.integer(a, 2) - 1;
  if (n < 0) n = 0;
  else if (n < s.length) do n++; while (continues(s, n));
  if (n >= s.length) return NONE;
  const d = decode(s, n);
  if (!d || continues(s, d.end)) throw libError('invalid UTF-8 code');
  return [n + 1, d.code];
});

const functions = {
  charpattern: '[\0-\x7f\xc2-\xf4][\x80-\xbf]*',
  char: (...a) => [a.map((_, i) => {
    const c = A.integer(a, i + 1);
    if (c < 0 || c > 0x10ffff) throw A.argValueError(i + 1, 'value out of range');
    return utf8Bytes(c);
  }).join('')],
  codepoint(...a) {
    const s = A.string(a, 1);
    const from = position(A.optInteger(a, 2, 1), s.length);
    const to = position(A.optInteger(a, 3, from), s.length);
    if (from < 1) throw A.argValueError(2, 'out of range');
    if (to > s.length) throw A.argValueError(3, 'out of range');
    const r = [];
    for (let i = from - 1; i < to;) {
      const d = decode(s, i);
      if (!d) throw libError('invalid UTF-8 code');
      r.push(d.code);
      i = d.end;
    }
    return r;
  },
  len(...a) {
    const s = A.string(a, 1);
    const from = position(A.optInteger(a, 2, 1), s.length);
    const to = position(A.optInteger(a, 3, -1), s.length);
    if (from < 1 || from - 1 > s.length) throw A.argValueError(2, 'initial position out of string');
    if (to - 1 >= s.length) throw A.argValueError(3, 'final position out of string');
    let n = 0;
    for (let i = from - 1; i <= to - 1; n++) {
      const d = decode(s, i);
      if (!d) return [undefined, i + 1];
      i = d.end;
    }
    return [n];
  },
  offset(...a) {
    const s = A.string(a, 1);
    let n = A.integer(a, 2);
    let i = position(A.optInteger(a, 3, n > 0 ? 1 : s.length + 1), s.length) - 1;
    if (i < 0 || i > s.length) throw A.argValueError(3, 'position out of range');
    if (n === 0) {
      while (i > 0 && continues(s, i)) i--;
      return [i + 1];
    }
    if (continues(s, i)) throw libError('initial position is a continuation byte');
    if (n < 0) {
      for (; n < 0 && i > 0; n++) do i--; while (i > 0 && continues(s, i));
    } else {
      for (n--; n > 0 && i < s.length; n--) do i++; while (continues(s, i));
    }
    return n === 0 ? [i + 1] : [undefined];
  },
  codes(...a) {
    A.string(a, 1);
    return [step, a[0], 0];
  },
  graphemes(...a) {
    const s = A.string(a, 1);
    const from = position(A.optInteger(a, 2, 1), s.length);
    const to = position(A.optInteger(a, 3, -1), s.length);
    const text = toJs(s.slice(from - 1, to));
    const parts = new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)[Symbol.iterator]();
    let at = from;
    return [native('', () => {
      const r = parts.next();
      if (r.done) return NONE;
      const start = at;
      at += Buffer.byteLength(r.value.segment, 'utf8');
      return [start, at - 1];
    })];
  },
  nfcnormalize: normalize('NFC'),
  nfdnormalize: normalize('NFD'),
};

const install = G => G.set('utf8', A.library(functions));

module.exports = { install };

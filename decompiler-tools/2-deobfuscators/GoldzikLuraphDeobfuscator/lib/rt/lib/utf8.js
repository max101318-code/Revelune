// Not strict on purpose, see where.js.
// utf8 library
const { utf8Bytes } = require('../../lang/parser');
const { NONE } = require('../support');

const NIL = [undefined];

// decodes the sequence at offset i -> [code point, length] or null
function decode(s, i, strict) {
  const c = s.charCodeAt(i);
  if (c < 0x80) return [c, 1];
  if (c < 0xc0 || c > 0xfd) return null;
  let n = 1, v = 0;
  for (let mask = 0x40; c & mask; mask >>= 1, n++) {
    const cc = s.charCodeAt(i + n);
    if ((cc & 0xc0) !== 0x80) return null; // also behind the end: NaN & x is 0
    v = v * 64 + (cc & 0x3f);
  }
  const first = c & (0x7f >> n);
  v += first * 2 ** (6 * (n - 1));
  const least = [0, 0, 0x80, 0x800, 0x10000, 0x200000, 0x4000000][n];
  if (v < least || (strict && (v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff)))) return null;
  return [v, n];
}
const isTail = (s, i) => (s.charCodeAt(i) & 0xc0) === 0x80;

module.exports = (R, A) => {
  const { fail, style } = R, { luau } = style, limit = luau ? 0x10ffff : style.version >= 5.4 ? 0x7fffffff : 0x10ffff;
  const place = (v, d, len, n, name) => {
    const i = A.optInt(v, d, n, name);
    return i >= 0 ? i : -i > len ? 0 : len + i + 1;
  };
  const strict = lax => luau || style.version < 5.4 || lax === undefined || lax === false;
  const lib = {
    char: (...codes) => [codes.map((c, i) => {
      c = A.int(c, i + 1, 'char');
      if (c < 0 || c > limit) throw A.argError(i + 1, 'char', 'value out of range');
      return utf8Bytes(c);
    }).join('')],
    codepoint(s, i, j, lax) {
      s = A.str(s, 1, 'codepoint', arguments.length);
      const from = place(i, 1, s.length, 2, 'codepoint'), to = place(j, from, s.length, 3, 'codepoint'), r = [];
      if (from < 1) throw A.argError(2, 'codepoint', 'out of range');
      if (to > s.length) throw A.argError(3, 'codepoint', 'out of range');
      for (let p = from - 1; p < to;) {
        const d = decode(s, p, strict(lax));
        if (d === null) throw fail('invalid UTF-8 code');
        r.push(d[0]);
        p += d[1];
      }
      return r;
    },
    len(s, i, j, lax) {
      s = A.str(s, 1, 'len', arguments.length);
      let p = place(i, 1, s.length, 2, 'len') - 1;
      const end = place(j, -1, s.length, 3, 'len') - 1;
      if (p < 0 || p > s.length) throw A.argError(2, 'len', 'initial position out of string');
      if (end >= s.length) throw A.argError(3, 'len', 'final position out of string');
      let n = 0;
      while (p <= end) {
        const d = decode(s, p, strict(lax));
        if (d === null) return [undefined, p + 1];
        p += d[1];
        n++;
      }
      return [n];
    },
    offset(s, n, i) {
      s = A.str(s, 1, 'offset', arguments.length);
      n = A.int(n, 2, 'offset', arguments.length);
      let p = place(i, n > 0 ? 1 : s.length + 1, s.length, 3, 'offset') - 1;
      if (p < 0 || p > s.length) throw A.argError(3, 'offset', 'position out of range');
      if (n === 0) { while (p > 0 && isTail(s, p)) p--; return [p + 1]; }
      if (isTail(s, p)) throw fail('initial position is a continuation byte');
      if (n < 0) {
        while (n < 0 && p > 0) { do p--; while (p > 0 && isTail(s, p)); n++; }
      } else {
        n--;
        while (n > 0 && p < s.length) { do p++; while (isTail(s, p)); n--; }
      }
      return n === 0 ? [p + 1] : NIL;
    },
    codes(s, lax) {
      s = A.str(s, 1, 'codes', arguments.length);
      const step = (str, i) => {
        let p = i;
        while (p < str.length && isTail(str, p) && p > 0) p++;
        if (p >= str.length) return NONE;
        const d = decode(str, p, strict(lax));
        if (d === null || isTail(str, p + d[1])) throw fail('invalid UTF-8 code');
        return [p + 1, d[0]];
      };
      return [step, s, 0];
    },
  };
  const constants = { charpattern: luau || style.version < 5.4 ? '[\0-\x7F\xC2-\xF4][\x80-\xBF]*' : '[\0-\x7F\xC2-\xFD][\x80-\xBF]*' };
  if (luau) {
    const normalize = form => s => {
      const text = Buffer.from(A.str(s, 1, 'normalize'), 'latin1').toString('utf8');
      return [Buffer.from(text.normalize(form), 'utf8').toString('latin1')];
    };
    lib.nfcnormalize = normalize('NFC');
    lib.nfdnormalize = normalize('NFD');
    lib.graphemes = (s, i, j) => {
      s = A.str(s, 1, 'graphemes');
      const from = A.optInt(i, 1, 2, 'graphemes') - 1, to = A.optInt(j, s.length, 3, 'graphemes');
      const parts = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(Buffer.from(s.slice(from, to), 'latin1').toString('utf8'))];
      let k = 0, at = from;
      return [() => {
        if (k >= parts.length) return NIL;
        const start = at + 1;
        at += Buffer.byteLength(parts[k++].segment);
        return [start, at];
      }];
    };
  }
  return { functions: lib, constants };
};

'use strict';
/*
 * Constants -> source text, in the spelling a person would choose and exact to the last bit.
 *
 *   numberText(e, syntax, bits) -> { text, level }    e: `num` node; level: see LEVEL; bits: the number is a mask or the like,
 *                                                     'word': an entry of a table of 32 bit words
 *   isFamous(v)                 -> boolean            constant of a well-known algorithm
 *   stringText(s, syntax)       -> text               s: byte string; several lines when a long bracket reads better
 *   quoted(s, syntax, quote)    -> text               always on one line
 *   syntaxOf(dialect)           -> what the literals and names of a dialect may look like
 */

const RESERVED = ['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or',
  'repeat', 'return', 'then', 'true', 'until', 'while'];

// How tightly the text binds, on the scale of the binary operators in expressions.js
const LEVEL = { fraction: 11, minus: 12, atom: 20 };

const SYNTAX = {
  luau: { codePoints: true },
  lua51: {},
  luajit: { goto: true },
  lua52: { goto: true },
  lua53: { goto: true, codePoints: true, integers: true },
  lua54: { goto: true, codePoints: true, integers: true },
  cfx: { goto: true, codePoints: true, integers: true, hashes: true },
};

function syntaxOf(dialect = 'luau') {
  const { goto: jumps = false, codePoints = false, integers = false, hashes = false } = SYNTAX[dialect] || {};
  const reserved = new Set(jumps ? [...RESERVED, 'goto'] : RESERVED);
  return { dialect, codePoints, integers, hashes, reserved, isName: s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !reserved.has(s) };
}

// ---- numbers ----------------------------------------------------------------------------------------------------

// Constants everybody knows by their hexadecimal digits
const FAMOUS = new Set([
  0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xD76AA478, // MD5
  0xC3D2E1F0, 0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xCA62C1D6, // SHA-1
  0x428A2F98, 0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19, 0xC1059ED8, // SHA-2
  0xD728AE22, 0xF3BCC908, 0x243F6A88, 0xD1310BA6, // SHA-512, Blowfish
  0x77073096, 0xEDB88320, 0x04C11DB7, 0x82F63B78, // CRC-32
  0x811C9DC5, 0x01000193, 0x9E3779B9, 0xCC9E2D51, 0x1B873593, 0x85EBCA6B, 0xC2B2AE35, // FNV, TEA, MurmurHash
  0x61707865, 0x3320646E, 0x79622D32, 0x6B206574, // ChaCha20: "expand 32-byte k"
]);
const isFamous = v => FAMOUS.has(v);

const atom = text => ({ text, level: text[0] === '-' ? LEVEL.minus : LEVEL.atom });

function numberText(e, syntax, bits = false) {
  const { v } = e;
  if (e.hash !== undefined && syntax.hashes) return atom('`' + e.hash + '`');
  if (v !== v) return { text: '0 / 0', level: LEVEL.fraction };
  if (v === Infinity || v === -Infinity) return atom(v > 0 ? 'math.huge' : '-math.huge');
  if (Object.is(v, -0)) return atom(syntax.integers ? '-0.0' : '-0');
  if (syntax.integers && !e.fl && !bits) {
    if (e.i64 === '9223372036854775807') return atom('math.maxinteger');
    if (v === -(2 ** 63)) return atom('math.mininteger'); // there is no decimal literal for it
  }
  if (e.i64 !== undefined && syntax.integers) return atom(bits || e.i64[0] === '-' ? hex(BigInt.asUintN(64, BigInt(e.i64))) : e.i64); // wraps around
  if (Number.isInteger(v)) {
    if (bits === 'word' && v >= 0 && v < 2 ** 32) return atom('0x' + v.toString(16).toUpperCase().padStart(8, '0'));
    if ((bits || isFamous(v)) && v >= 0 && v < 2 ** 64 && !e.fl) return atom(looksLikeMask(v) ? hex(BigInt(v)) : String(v));
    return atom(integerText(v, e.fl, syntax));
  }
  return fraction(v) || atom(plainNumber(v));
}

const hex = v => '0x' + v.toString(16).toUpperCase();

// 0xFF, 0x80, 0x9E3779B9, but 3, 8 and 90: small numbers and key bytes are as clear in decimal
function looksLikeMask(v) {
  if (v < 15) return false;
  if (v > 0xffff) return true;
  return Number.isInteger(Math.log2(v + 1)) || (v >= 16 && Number.isInteger(Math.log2(v))) || (v > 0xff && /^(?:[0f]{2})+$/.test(v.toString(16).padStart(4, '0')));
}

function integerText(v, isFloat, { integers }) {
  const size = Math.abs(v);
  if (integers) {
    // 5.3 and newer: 1e15 and 1.0 are floats, 1000000000000000 and 1 are not
    if (isFloat) return size < 1e15 ? v + '.0' : exponentText(v);
    return size < 2 ** 63 ? String(BigInt(v)) : exponentText(v);
  }
  const short = exponentText(v), zeros = /0*$/.exec(String(BigInt(v)))[0].length;
  if (zeros >= 9 && short.length <= 7) return short; // 9e9, 1.5e10
  return size < 2 ** 64 ? String(BigInt(v)) : short;
}

// 9e9, 1.25e+30 -> 1.25e30
const exponentText = v => v.toExponential().replace('e+', 'e');
const plainNumber = v => String(v).replace('e+', 'e');

// 0.3333333333333333 is what a compiler makes of 1 / 3. Only exact quotients of small numbers count, so the value stays the same.
function fraction(v) {
  if (String(Math.abs(v)).replace(/^0\.0*|\.|e.*$/g, '').length < 15) return null;
  const size = Math.abs(v);
  let [h0, h1, k0, k1] = [0, 1, 1, 0], x = size;
  for (let i = 0; i < 12; i++) { // continued fraction
    const a = Math.floor(x);
    [h0, h1] = [h1, a * h1 + h0];
    [k0, k1] = [k1, a * k1 + k0];
    if (h1 > 1000 || k1 > 1000) return null;
    if (h1 / k1 === size) break;
    if (x === a) return null;
    x = 1 / (x - a);
  }
  if (h1 / k1 !== size) return null;
  if (k1 > 15 && 255 % k1 === 0) [h1, k1] = [h1 * (255 / k1), 255]; // a colour channel
  return h1 / k1 === size ? { text: `${v < 0 ? '-' : ''}${h1} / ${k1}`, level: LEVEL.fraction } : null;
}

// ---- strings ----------------------------------------------------------------------------------------------------

const NAMED = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\x07': '\\a', '\b': '\\b', '\f': '\\f', '\v': '\\v', '\\': '\\\\' };
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Characters nobody could see or tell apart in an editor: controls, separators, direction marks, private use, odd spaces.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u115f\u1160\u3164\uffa0]/u;
const PICTURE = /\p{Extended_Pictographic}|[\u{1f000}-\u{1ffff}]/u;

function stringText(s, syntax) {
  return longString(s) || quoted(s, syntax);
}

/** The text in quotes; `quote` is chosen so that fewer characters need an escape. "`": part of an interpolated string, without quotes */
function quoted(s, syntax, quote = count(s, '"') > count(s, "'") ? "'" : '"') {
  let characters = null;
  if (/[\x80-\xff]/.test(s)) {
    try {
      characters = [...decoder.decode(Buffer.from(s, 'latin1'))];
    } catch { /* not text: bytes */ }
  }
  const edge = quote === '`' ? '' : quote;
  let out = edge;
  if (!characters) {
    for (let i = 0; i < s.length; i++) out += s[i] >= ' ' && s[i] < '\x7f' ? printable(s[i], quote) : NAMED[s[i]] || byte(s, i);
    return out + edge;
  }
  characters.forEach((c, i) => {
    if (c >= ' ' && c < '\x7f') out += printable(c, quote);
    else if (c < '\x80') out += NAMED[c] || byte(characters, i);
    else if (visible(characters, i)) out += bytes(c);
    else if (syntax.codePoints) out += `\\u{${c.codePointAt(0).toString(16).toUpperCase()}}`;
    else out += [...bytes(c)].map((x, k, all) => (k < all.length - 1 ? byte(all, k) : byte([x, characters[i + 1]], 0))).join('');
  });
  return out + edge;
}

const count = (s, c) => s.split(c).length - 1;
const bytes = c => Buffer.from(c, 'utf8').toString('latin1');
const printable = (c, quote) => (c === quote || c === '\\' || (c === '{' && quote === '`') ? '\\' + c : c);

// \0, but \0001 in front of a digit
function byte(s, i) {
  const digits = String(s[i].charCodeAt(0)), next = s[i + 1];
  return '\\' + (next !== undefined && next >= '0' && next <= '9' ? digits.padStart(3, '0') : digits);
}

function visible(characters, i) {
  const c = characters[i], before = characters[i - 1];
  if (/\p{M}/u.test(c)) return before !== undefined && before > ' ' && !(HIDDEN.test(before)); // an accent needs a letter
  if (c === '\u200d') return before !== undefined && /\p{Extended_Pictographic}|[\ufe0f\u{1f3fb}-\u{1f3ff}]/u.test(before) && PICTURE.test(characters[i + 1] || '');
  return !HIDDEN.test(c) || PICTURE.test(c);
}

// Text of several lines, code in a string: [[ ... ]]
function longString(s) {
  const lines = s.split('\n');
  if (lines.length < 3 || /[\x00-\x08\x0b-\x1f\x7f]|\]$/.test(s)) return null;
  const isCode = lines.length > 3 && lines.filter(l => /^(?:\t| {2})\s*\S/.test(l)).length >= 2;
  if (!isCode && (lines.length < 5 || s.length < 100)) return null;
  // Nobody sees spaces at the end of a line. For a banner or a piece of code that is still better than one line with a hundred \n.
  if (/[ \t]\n/.test(s) && !isCode && lines.length < 9) return null;
  if (/[\x80-\xff]/.test(s)) {
    try {
      const characters = [...decoder.decode(Buffer.from(s, 'latin1'))];
      if (characters.some((c, i) => c > '\x7f' && !visible(characters, i))) return null;
    } catch {
      return null;
    }
  }
  let level = '';
  while (s.includes(`]${level}]`) || s.includes(`[${level}[`)) level += '=';
  return `[${level}[${s[0] === '\n' || isCode ? '\n' : ''}${s}]${level}]`;
}

module.exports = { LEVEL, RESERVED, syntaxOf, numberText, isFamous, stringText, quoted };

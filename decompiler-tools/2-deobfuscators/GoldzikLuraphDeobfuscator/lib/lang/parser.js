'use strict';
/*
 * One parser for Lua 5.1 - 5.4, LuaJIT, Luau and CfxLua (FiveM).
 *
 *   parse(src, opt) -> { main, funcs, src, lineStarts, dialect }
 *   lex(src, opt)   -> [{ k, v, p }]           token list, for tools
 *
 * src is a byte string (one char = one byte); a string with wider chars is converted to UTF-8 bytes first.
 * opt.dialect  'any' (default) accepts the union of all grammars. Naming a dialect only matters where the grammars disagree:
 *              'cfx'            `text` is a joaat hash (a number), elsewhere an interpolated string
 *              'luau' 'lua51' 'luajit'  a local called _ENV is an ordinary local, elsewhere it redirects globals
 *              'lua51'          \x, \z and \u in a string are these letters, elsewhere they begin an escape
 * opt.casts    keep Luau casts as { t:'cast' } nodes; by default `x :: T` is parsed as x
 * Errors are LuaSyntaxError with .line, .col, .pos and .eof (the input ended too early: a truncated file).
 *
 * AST. `funcs[i]` is the function with id i; funcs[0] === main is the vararg main chunk.
 *   Func     { t:'func', id, params:[B], va, body:[S], free:Set<B>, parent:Func|null, p, e }     p..e = source range
 *            optional: name (it was declared with), self (declared with ':'), attrs, generics, ret (raw Luau text)
 *            free = bindings of enclosing functions used here or in nested functions
 *   Binding  { name, id, fn }  one per local variable, id is unique in the chunk; optional: attr 'const'|'close', ty raw type text
 * Statements S (all carry p, their source offset)
 *   local{vs:[B], r:[E]}  localfunc{b:B, f:Func}  assign{l:[E], r:[E]}  compound{op, l:E, r:E}  call{e:E}
 *   do{b:[S]}  while{c:E, b:[S]}  repeat{b:[S], c:E}  if{cl:[{c:E, b:[S]}], els:[S]|null}
 *   fornum{v:B, a:E, b:E, c:E|null, body:[S]}  forin{vs:[B], ex:[E], body:[S]}  return{r:[E]}  break  continue
 *   goto{n}  label{n}                                                 5.2+, LuaJIT, CfxLua
 *   localin{vs:[B], e:E}  assignin{l:[E], e:E}  defer{b:[S]}          CfxLua: `local a, b in t`, `a, b in t`, `defer ... end`
 *   type{s}                                                           Luau type alias, raw text
 * Expressions E
 *   nil  true  false  vararg  num{v}  str{v}  local_{b:B}  global{v}  paren{e} (only around calls and `...`)
 *   index{o, k}  call{f, a:[E]}  method{o, name, a:[E]}  func{...}  un{op, e}  bin{op, l, r}
 *   table{it:[{k:E|null, v:E}]}  ifexp{c, a, b}
 *   interp{parts:[string|E]}  int64{v:'decimal', u:bool}  imag{v}  cast{e, ty}
 *   index/call/method carry safe:true for CfxLua's `?.`, `?[`; table items carry set:true for `{ .name }`
 *   num: v is the double. fl:true marks a float literal with an integral value (1.0, 1e3: a float in 5.3+);
 *        i64:'decimal' is the exact value of an integer literal beyond 2^53 as a 5.3+ integer; hash:'text' a joaat literal
 *   op of bin: or and < > <= >= ~= == | ~ & << >> .. + - * / // % ^     op of un: not - # ~
 *   a minus sign in front of a number literal is folded into the literal
 */

const KEYWORDS = ['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or',
  'repeat', 'return', 'then', 'true', 'until', 'while'];
const KW = new Set(KEYWORDS);

class LuaSyntaxError extends Error {
  constructor(msg, src, pos, near) {
    const { line, col } = position(src, pos);
    super(`${line}:${col}: ${msg}${near ? ` near ${near}` : ''}`);
    this.name = 'LuaSyntaxError';
    Object.assign(this, { line, col, pos, reason: msg, near, eof: near === '<eof>' });
  }
}

function position(src, pos) {
  let line = 1;
  let start = 0;
  for (let i = src.indexOf('\n'); i >= 0 && i < pos; i = src.indexOf('\n', i + 1)) { line++; start = i + 1; }
  return { line, col: pos - start + 1 };
}

// ---- characters ----
const ID_START = 1, DIGIT = 2, SPACE = 4, HEX = 8;
const CLASS = new Uint8Array(256);
for (let c = 0; c < 256; c++) {
  const s = String.fromCharCode(c);
  if (/[A-Za-z_]/.test(s) || c >= 128) CLASS[c] |= ID_START; // LuaJIT allows bytes >= 128 in names
  if (/[0-9]/.test(s)) CLASS[c] |= DIGIT;
  if (/[0-9A-Fa-f]/.test(s)) CLASS[c] |= HEX;
  if (/[ \t\n\r\v\f]/.test(s)) CLASS[c] |= SPACE;
}
const SIMPLE_ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '`': '`', '{': '{' };

// UTF-8 of any code point up to 2^31, as Lua 5.4 allows it
function utf8Bytes(cp) {
  if (cp < 0x80) return String.fromCharCode(cp);
  const out = [];
  let first = 0x3f;
  do { out.unshift(0x80 | (cp % 64)); cp = Math.floor(cp / 64); first >>= 1; } while (cp > first);
  out.unshift(((~first << 1) & 0xff) | cp);
  return String.fromCharCode(...out);
}

// Jenkins one-at-a-time hash as FiveM computes it for `text`: lower case, signed 32 bit
function joaat(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    h = (h + c) >>> 0;
    h = (h + (h << 10)) >>> 0;
    h = (h ^ (h >>> 6)) >>> 0;
  }
  h = (h + (h << 3)) >>> 0;
  h = (h ^ (h >>> 11)) >>> 0;
  return (h + (h << 15)) | 0;
}

// m * 2^e, correctly rounded
function scaleBig(m, e) {
  if (m === 0n) return 0;
  const bits = m.toString(2).length;
  const top = bits + e; // the value is below 2^top
  const keep = top < -1021 ? 53 - (-1021 - top) : 53; // fewer bits for subnormal results
  if (keep < 0) return 0;
  const drop = bits - keep;
  if (drop > 0) {
    const d = BigInt(drop), rest = m & ((1n << d) - 1n), half = 1n << (d - 1n);
    m >>= d;
    if (rest > half || (rest === half && (m & 1n))) m += 1n;
    e += drop;
  }
  let r = Number(m);
  for (; e > 1000; e -= 1000) r *= 2 ** 1000;
  for (; e < -1000; e += 1000) r *= 2 ** -1000;
  return r * 2 ** e;
}

const NUMERAL = new RegExp([
  '^(?:0_*[xX](?<hex>[0-9a-fA-F_]*)(?<point>\\.(?<hexfrac>[0-9a-fA-F_]*))?(?:[pP](?<bexp>[+-]?[0-9_]+))?',
  '0_*[bB](?<bin>[01_]+)',
  '(?<dec>[0-9][0-9_]*(?:\\.[0-9_]*)?|\\.[0-9][0-9_]*)(?<exp>[eE][+-]?[0-9_]+)?)(?<suffix>[uU]?[lL][lL]|[iI])?$'].join('|'));

// text of a numeral -> number, or { v, fl, i64 } / { int64, u } / { imag } when there is more to say; null if malformed
function readNumeral(text) {
  if (/^[0-9]{1,15}$/.test(text)) return +text;
  const m = NUMERAL.exec(text);
  if (!m) return null;
  const g = m.groups;
  const strip = s => (s ? s.replace(/_/g, '') : '');
  let v, big = null, isFloat = false;
  if (g.hex !== undefined) {
    const int = strip(g.hex), frac = strip(g.hexfrac);
    if (!int && !frac) return null;
    if (g.point || g.bexp) {
      isFloat = true;
      const exp = g.bexp ? Number(strip(g.bexp)) : 0;
      v = scaleBig(BigInt('0x' + (int + frac)), Math.max(-1e6, Math.min(1e6, exp)) - 4 * frac.length);
    } else if (int.length <= 13) v = parseInt(int, 16);
    else { big = BigInt('0x' + int); v = Number(big); }
  } else if (g.bin !== undefined) {
    const bits = strip(g.bin);
    if (!bits) return null;
    big = BigInt('0b' + bits);
    v = Number(big);
  } else {
    isFloat = !!g.exp || g.dec.includes('.');
    v = Number(strip(g.dec + (g.exp || '')));
    if (!isFloat && !Number.isSafeInteger(v)) big = BigInt(strip(g.dec));
  }
  const suffix = g.suffix && g.suffix.toUpperCase();
  if (suffix === 'I') return { imag: v };
  if (suffix) {
    if (isFloat) return null;
    const u = suffix === 'ULL';
    const b = big === null ? BigInt(v) : big;
    return { int64: String(u ? BigInt.asUintN(64, b) : BigInt.asIntN(64, b)), u };
  }
  if (isFloat) return Number.isInteger(v) ? { v, fl: true } : v;
  if (big !== null && !Number.isSafeInteger(v)) {
    // 5.3+: hexadecimal integers wrap around, decimal ones that do not fit become floats
    if (g.dec && big > 0x7fffffffffffffffn) return { v, fl: true };
    return { v, i64: String(BigInt.asIntN(64, big)) };
  }
  return v;
}

// ---- tokens ----
// Kinds: keywords and symbols stand for themselves; 'id', 'num', 'str', 'eof'; interpolated strings are
// 'interp' (no expression inside) or 'interp{' expr 'interp,' expr ... 'interp}'.
const SYMBOLS = [
  ['...', '..=', '//=', '<<=', '>>='],
  ['==', '~=', '<=', '>=', '..', '//', '::', '->', '<<', '>>', '+=', '-=', '*=', '/=', '%=', '^=', '&=', '|='],
];
const SYM3 = new Set(SYMBOLS[0]), SYM2 = new Set(SYMBOLS[1]);
const SYM1 = new Set([...'+-*/%^#&~|<>=(){}[];:,.?@']);

function tokenize(src, dialect) {
  const K = [], V = [], P = [], E = [];
  const n = src.length, isOld = dialect === 'lua51';
  let i = 0;
  const interp = []; // open interpolated strings: brace depth inside the current expression
  const fail = (msg, pos, near) => { throw new LuaSyntaxError(msg, src, pos, near || (i >= n ? '<eof>' : JSON.stringify(src.slice(pos, pos + 20)))); };
  const push = (k, v, p) => { K.push(k); V.push(v); P.push(p); E.push(i); };

  // at '[': returns the text of a long bracket and moves behind it, or null if this is not one
  function longBracket() {
    let j = i + 1;
    while (src.charCodeAt(j) === 61) j++;
    if (src.charCodeAt(j) !== 91) return null;
    const close = ']' + '='.repeat(j - i - 1) + ']';
    j++;
    if (src[j] === '\r') j++;
    if (src[j] === '\n') j++;
    const e = src.indexOf(close, j);
    if (e < 0) { const at = i; i = n; fail('unfinished long string/comment', at, '<eof>'); }
    const s = src.slice(j, e);
    i = e + close.length;
    return s.includes('\r') ? s.replace(/\r\n/g, '\n') : s;
  }

  // reads string contents up to an unescaped `quote` (or '{' in interpolated strings); i ends up on the terminator
  function stringBody(quote, open) {
    let out = '', from = i;
    for (;;) {
      const c = src.charCodeAt(i);
      if (c === quote || (open && c === 123)) return out + src.slice(from, i);
      if (c !== c) fail('unfinished string', open, '<eof>');
      if (c === 10 || (c === 13 && quote !== 96)) fail('unfinished string', i);
      if (c !== 92) { i++; continue; }
      out += src.slice(from, i);
      const e = src[++i];
      i++;
      if (e in SIMPLE_ESCAPES) out += SIMPLE_ESCAPES[e];
      else if (e === '\n' || e === '\r') {
        if ((src[i] === '\n' || src[i] === '\r') && src[i] !== e) i++;
        out += '\n';
      } else if (isOld && (e === 'x' || e === 'z' || e === 'u')) out += e;
      else if (e === 'x') {
        const h = src.substr(i, 2);
        if (!/^[0-9a-fA-F]{2}$/.test(h)) fail('hexadecimal digit expected', i);
        out += String.fromCharCode(parseInt(h, 16));
        i += 2;
      } else if (e === 'z') while (CLASS[src.charCodeAt(i)] & SPACE) i++;
      else if (e === 'u') {
        const m = /^\{([0-9a-fA-F]+)\}/.exec(src.substr(i, 40));
        const cp = m ? parseInt(m[1], 16) : NaN;
        if (!(cp < 0x80000000)) fail('invalid UTF-8 escape', i);
        out += utf8Bytes(cp);
        i += m[0].length;
      } else if (CLASS[e === undefined ? 0 : e.charCodeAt(0)] & DIGIT) {
        let d = e;
        while (d.length < 3 && CLASS[src.charCodeAt(i)] & DIGIT) d += src[i++];
        if (+d > 255) fail('decimal escape too large', i - d.length);
        out += String.fromCharCode(+d);
      } else if (e === undefined) fail('unfinished string', i - 1, '<eof>');
      else out += e; // Lua 5.1 and Luau: an unknown escape is the character itself
      from = i;
    }
  }

  function number() {
    const p = i;
    let x = i + 1;
    while (src[x] === '_') x++;
    const hex = src[i] === '0' && (src[x] === 'x' || src[x] === 'X');
    for (i++; i < n; i++) {
      const c = src.charCodeAt(i);
      if (CLASS[c] & (ID_START | DIGIT) && c < 128) continue;
      if (c === 46) { if (src.charCodeAt(i + 1) === 46) break; continue; }
      const prev = src[i - 1];
      if ((c === 43 || c === 45) && (hex ? prev === 'p' || prev === 'P' : prev === 'e' || prev === 'E')) continue;
      break;
    }
    const text = src.slice(p, i), v = readNumeral(text);
    if (v === null) fail('malformed number', p, i >= n && /^0_*[xXbB]_*$|[eEpP][+-]?$/.test(text) ? '<eof>' : `'${text}'`); // cut off: 0x, 1e+
    push('num', v, p);
  }

  if (src.startsWith('\xef\xbb\xbf')) i = 3;
  if (src[i] === '#') while (i < n && src[i] !== '\n') i++; // "#!" line

  while (i < n) {
    const c = src.charCodeAt(i), cl = CLASS[c], p = i;
    if (cl & SPACE) { i++; continue; }
    if (cl & ID_START) {
      do i++; while (CLASS[src.charCodeAt(i)] & (ID_START | DIGIT));
      const w = src.slice(p, i);
      push(KW.has(w) ? w : 'id', w, p);
      continue;
    }
    if (cl & DIGIT || (c === 46 && CLASS[src.charCodeAt(i + 1)] & DIGIT)) { number(); continue; }
    switch (c) {
      case 45: // -
        if (src.charCodeAt(i + 1) !== 45) break;
        i += 2;
        if (src[i] === '[' && longBracket() !== null) continue;
        i = src.indexOf('\n', i);
        if (i < 0) i = n;
        continue;
      case 47: // C comment, CfxLua; may be nested
        if (src.charCodeAt(i + 1) !== 42) break;
        i += 2;
        for (let depth = 1; depth;) {
          if (i >= n) fail('unfinished comment', p, '<eof>');
          if (src[i] === '*' && src[i + 1] === '/') { depth--; i += 2; } else if (src[i] === '/' && src[i + 1] === '*') { depth++; i += 2; } else i++;
        }
        continue;
      case 34: case 39: { // " '
        i++;
        const s = stringBody(c, 0);
        i++;
        push('str', s, p);
        continue;
      }
      case 91: // [
        if (src[i + 1] === '[' || src[i + 1] === '=') {
          const s = longBracket();
          if (s !== null) { push('str', s, p); continue; }
        }
        break;
      case 96: { // `
        i++;
        if (dialect === 'cfx') {
          const s = stringBody(96, 0);
          i++;
          push('num', { v: joaat(s), hash: s }, p);
          continue;
        }
        const s = stringBody(96, p + 1);
        if (src[i] === '{') interp.push(0);
        const kind = src[i++] === '{' ? 'interp{' : 'interp';
        push(kind, s, p);
        continue;
      }
      case 123: // {
        if (interp.length) interp[interp.length - 1]++;
        break;
      case 125: // }
        if (!interp.length || interp[interp.length - 1]-- > 0) break;
        i++;
        interp[interp.length - 1] = 0;
        {
          const s = stringBody(96, p + 1);
          if (src[i] === '`') interp.pop();
          push(src[i++] === '{' ? 'interp,' : 'interp}', s, p);
        }
        continue;
    }
    const s3 = src.substr(i, 3), s2 = s3.slice(0, 2), s1 = src[i];
    const sym = SYM3.has(s3) ? s3 : SYM2.has(s2) ? s2 : SYM1.has(s1) ? s1 : s1 === '!' && src[i + 1] === '=' ? '!=' : null;
    if (sym === null) fail('unexpected symbol', p);
    i += sym.length;
    push(sym === '!=' ? '~=' : sym, undefined, p);
  }
  i = n;
  push('eof', undefined, n);
  return { K, V, P, E };
}

function toBytes(src) {
  return /[^\x00-\xff]/.test(src) ? Buffer.from(src, 'utf8').toString('latin1') : src;
}

function lex(src, opt = {}) {
  const { K, V, P } = tokenize(toBytes(src), opt.dialect || 'any');
  return K.map((k, i) => (V[i] === undefined ? { k, p: P[i] } : { k, v: V[i] !== null && typeof V[i] === 'object' && 'v' in V[i] ? V[i].v : V[i], p: P[i] }));
}

// ---- grammar ----
// binding powers: left, right (right < left = right associative)
const BINARY = {
  or: [1, 1], and: [2, 2],
  '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
  '|': [4, 4], '~': [5, 5], '&': [6, 6], '<<': [7, 7], '>>': [7, 7],
  '..': [9, 8], '+': [10, 10], '-': [10, 10], '*': [11, 11], '/': [11, 11], '//': [11, 11], '%': [11, 11], '^': [14, 13],
};
const UNARY_POWER = 12;
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=', '&=', '|=', '<<=', '>>=']);
const BLOCK_END = new Set(['end', 'else', 'elseif', 'until', 'eof']);
// a name followed by one of these is an expression, so `continue`, `goto`, `type` ... is an ordinary variable there
const NAME_IS_VARIABLE = new Set(['=', '.', '[', '(', '{', ':', ',', 'str', '?', 'in', 'interp', 'interp{', ...COMPOUND]);

function parse(source, opt = {}) {
  const src = toBytes(source);
  const dialect = opt.dialect || 'any';
  const { K, V, P, E } = tokenize(src, dialect);
  const envIsSpecial = !['luau', 'lua51', 'luajit'].includes(dialect);
  const funcs = [];
  let i = 0, nextId = 0;
  let scope = null, fn = null;
  let loops = 0; // loops around the current statement in the current function
  let gotos = null; // unresolved gotos of the current block

  // ---- helpers ----
  const describe = at => (K[at] === 'eof' ? '<eof>' : `'${src.slice(P[at], Math.min(E[at], P[at] + 40))}'`);
  function err(msg, at = i) { throw new LuaSyntaxError(msg, src, P[at], describe(at)); }
  function expect(k, what) {
    if (K[i] !== k) err(what || `'${k === 'id' ? '<name>' : k}' expected`);
    return i++;
  }
  // closing token of something opened at token `open`
  function close(k, open) {
    if (K[i] === k) { i++; return; }
    const { line } = position(src, P[open]);
    err(`'${k}' expected (to close '${src.slice(P[open], E[open])}' at line ${line})`);
  }
  const accept = k => (K[i] === k ? (i++, true) : false);
  const name = () => V[expect('id')];
  const isWord = (w, at = i) => K[at] === 'id' && V[at] === w;

  const push = () => { scope = { up: scope, v: new Map() }; };
  const pop = () => { scope = scope.up; };
  function declare(nm) {
    const b = { name: nm, id: nextId++, fn };
    scope.v.set(nm, b);
    return b;
  }
  function resolve(nm) {
    for (let s = scope; s; s = s.up) {
      const b = s.v.get(nm);
      if (b) {
        for (let f = fn; f && f !== b.fn; f = f.parent) f.free.add(b);
        return b;
      }
    }
    return null;
  }
  function nameRef(nm) {
    const b = resolve(nm);
    if (b) return { t: 'local_', b };
    const env = envIsSpecial && nm !== '_ENV' ? resolve('_ENV') : null;
    return env ? { t: 'index', o: { t: 'local_', b: env }, k: { t: 'str', v: nm } } : { t: 'global', v: nm };
  }

  // ---- Luau types: checked and skipped, only their text is kept ----
  const textFrom = start => src.slice(P[start], E[i - 1]);
  function typeClose(open) { // '>' that may be glued to the next token
    if (K[i] !== '>' && K[i].startsWith('>')) { K[i] = K[i].slice(1); P[i]++; return; }
    close('>', open);
  }
  function genericList() {
    const open = expect('<');
    while (K[i] !== '>') {
      name();
      const pack = accept('...');
      if (accept('=')) { if (pack) returnType(); else type(); }
      if (!accept(',')) break;
    }
    typeClose(open);
  }
  function typeArgs() {
    const open = expect('<');
    while (!K[i].startsWith('>')) { returnType(); if (!accept(',')) break; }
    typeClose(open);
  }
  function type() {
    if (K[i] === '|' || K[i] === '&') i++;
    for (;;) {
      simpleType();
      while (accept('?'));
      if (!accept('|') && !accept('&')) return;
    }
  }
  function typeList(end) { // parameters of a function type; true if it can only be one
    let named = false;
    while (K[i] !== end) {
      if (accept('...')) { if (K[i] !== end) type(); named = true; break; }
      if (K[i] === 'id' && K[i + 1] === ':') { i += 2; named = true; }
      type();
      if (accept('...')) named = true;
      if (!accept(',')) break;
    }
    return named;
  }
  function returnType() {
    if (accept('...')) { type(); return; }
    if (K[i] === 'id' && K[i + 1] === '...') { i += 2; return; }
    type();
  }
  function simpleType() {
    const k = K[i];
    if (k === 'nil' || k === 'true' || k === 'false' || k === 'str' || k === 'interp') { i++; return; }
    if (k === '<') { genericList(); const o = expect('('); typeList(')'); close(')', o); expect('->'); returnType(); return; }
    if (k === '(') {
      i++;
      typeList(')');
      expect(')');
      if (accept('->')) returnType();
      return;
    }
    if (k === '{') {
      const open = i++;
      while (K[i] !== '}') {
        if (K[i] === 'id' && (V[i] === 'read' || V[i] === 'write') && (K[i + 1] === 'id' || K[i + 1] === '[')) i++;
        if (K[i] === '[') { const o = i++; type(); close(']', o); expect(':'); type(); } else if (K[i] === 'id' && K[i + 1] === ':') { i += 2; type(); } else type();
        if (!accept(',') && !accept(';')) break;
      }
      close('}', open);
      return;
    }
    if (isWord('typeof') && K[i + 1] === '(') { const o = ++i; i++; expr(0); close(')', o); return; }
    expect('id', 'type expected');
    while (accept('.')) name();
    if (K[i] === '<') typeArgs();
  }
  function annotation() { // [':' type]
    if (!accept(':')) return undefined;
    const s = i;
    type();
    return textFrom(s);
  }

  // ---- blocks ----
  function block() {
    const out = [];
    const outerGotos = gotos, labels = new Map();
    gotos = [];
    for (;;) {
      if (BLOCK_END.has(K[i])) break;
      if (accept(';')) continue;
      const p = P[i], s = stat();
      s.p = p;
      out.push(s);
      if (s.t === 'label') {
        if (labels.has(s.n)) err(`label '${s.n}' already defined`);
        labels.set(s.n, true);
      }
      if (s.t === 'return') { accept(';'); break; }
      // Lua 5.1: break ends a block too; everything newer allows statements after it
    }
    for (const g of gotos) {
      if (labels.has(g.n)) continue;
      if (outerGotos) outerGotos.push(g);
      else throw new LuaSyntaxError(`no visible label '${g.n}' for goto`, src, g.at);
    }
    gotos = outerGotos;
    return out;
  }
  function scoped() { push(); const b = block(); pop(); return b; }
  function loopBody(open) {
    loops++;
    const b = scoped();
    loops--;
    close('end', open);
    return b;
  }
  function exprList() {
    const r = [expr(0)];
    while (accept(',')) r.push(expr(0));
    return r;
  }

  // ---- statements ----
  function stat() {
    const start = i;
    switch (K[i]) {
      case 'if': return ifStat();
      case 'while': {
        i++;
        const c = expr(0);
        expect('do');
        return { t: 'while', c, b: loopBody(start) };
      }
      case 'do': {
        i++;
        const b = scoped();
        close('end', start);
        return { t: 'do', b };
      }
      case 'for': return forStat();
      case 'repeat': {
        i++;
        loops++;
        push();
        const b = block();
        close('until', start);
        const c = expr(0);
        pop();
        loops--;
        return { t: 'repeat', b, c };
      }
      case 'function': return functionStat();
      case 'local': return localStat();
      case 'return': i++; return { t: 'return', r: BLOCK_END.has(K[i]) || K[i] === ';' ? [] : exprList() };
      case 'break': i++; if (!loops) err('break outside a loop', start); return { t: 'break' };
      case '::': {
        i++;
        const n = name();
        expect('::');
        return { t: 'label', n };
      }
      case '@': {
        const attrs = attributes();
        const s = K[i] === 'local' ? localStat() : K[i] === 'function' ? functionStat() : err('function expected');
        (s.f || (s.r && s.r[0])).attrs = attrs;
        return s;
      }
      case 'id': {
        const next = K[i + 1];
        if (NAME_IS_VARIABLE.has(next)) break;
        const s = wordStat(V[i], next);
        if (s) return s;
      }
    }
    return exprStat();
  }

  // statements that start with a word which is not reserved everywhere
  function wordStat(w, next) {
    const start = i;
    switch (w) {
      case 'continue':
        i++;
        if (!loops) err('continue outside a loop', start);
        return { t: 'continue' };
      case 'goto':
        if (next !== 'id') return null;
        i += 2;
        gotos.push({ n: V[i - 1], at: P[start] });
        return { t: 'goto', n: V[i - 1] };
      case 'defer': {
        i++;
        const outer = loops;
        loops = 0;
        const b = scoped();
        loops = outer;
        close('end', start);
        return { t: 'defer', b };
      }
      case 'type': case 'export': {
        if (w === 'export') { if (!isWord('type', i + 1)) return null; i++; }
        if (K[i + 1] === 'function') { // type function: compile-time code, parsed for its extent only
          i += 2;
          name();
          functionBody(false, start);
        } else {
          if (K[i + 1] !== 'id') { i = start; return null; }
          i += 2;
          if (K[i] === '<') genericList();
          expect('=');
          type();
        }
        return { t: 'type', s: textFrom(start) };
      }
    }
    return null;
  }

  function ifStat() {
    const start = i++;
    const cl = [];
    let els = null;
    for (;;) {
      const c = expr(0);
      expect('then');
      cl.push({ c, b: scoped() });
      if (accept('elseif')) continue;
      if (accept('else')) els = scoped();
      close('end', start);
      return { t: 'if', cl, els };
    }
  }

  function forStat() {
    const start = i++;
    const names = [name()], types = [annotation()];
    if (accept('=')) {
      const a = expr(0);
      expect(',');
      const b = expr(0), c = accept(',') ? expr(0) : null;
      expect('do');
      push();
      const v = declareTyped(names[0], types[0]);
      const body = loopBody(start);
      pop();
      return { t: 'fornum', v, a, b, c, body };
    }
    while (accept(',')) { names.push(name()); types.push(annotation()); }
    expect('in', "'=' or 'in' expected");
    const ex = exprList();
    expect('do');
    push();
    const vs = names.map((n, j) => declareTyped(n, types[j]));
    const body = loopBody(start);
    pop();
    return { t: 'forin', vs, ex, body };
  }
  function declareTyped(n, ty) {
    const b = declare(n);
    if (ty) b.ty = ty;
    return b;
  }

  function functionStat() {
    const start = i++;
    let last = name(), e = nameRef(last), self = false;
    while (!self && (K[i] === '.' || K[i] === ':')) {
      self = K[i++] === ':';
      last = name();
      e = { t: 'index', o: e, k: { t: 'str', v: last } };
    }
    return { t: 'assign', l: [e], r: [named(last, functionBody(self, start))] };
  }

  function localStat() {
    const start = i++;
    if (accept('function')) {
      const b = declare(name());
      return { t: 'localfunc', b, f: named(b.name, functionBody(false, start)) };
    }
    const names = [], types = [], attrs = [];
    do {
      names.push(name());
      if (K[i] === '<') {
        const open = i++, a = name();
        if (a !== 'const' && a !== 'close') err(`unknown attribute '${a}'`, i - 1);
        typeClose(open);
        attrs[names.length - 1] = a;
      }
      types.push(annotation());
    } while (accept(','));
    const finish = () => names.map((n, j) => {
      const b = declareTyped(n, types[j]);
      if (attrs[j]) b.attr = attrs[j];
      return b;
    });
    if (accept('in')) { // CfxLua: local a, b in t
      const e = expr(0);
      return { t: 'localin', vs: finish(), e };
    }
    const r = accept('=') ? exprList() : [];
    return { t: 'local', vs: finish(), r };
  }

  function exprStat() {
    const start = i;
    const e = suffixed();
    const assignable = x => { if (x.t !== 'local_' && x.t !== 'global' && x.t !== 'index') err('cannot assign to this expression', start); };
    if (K[i] === '=' || K[i] === ',') {
      const l = [e];
      while (accept(',')) l.push(suffixed());
      l.forEach(assignable);
      if (accept('in')) return { t: 'assignin', l, e: expr(0) };
      expect('=');
      return { t: 'assign', l, r: exprList() };
    }
    if (COMPOUND.has(K[i])) {
      assignable(e);
      const op = K[i++].slice(0, -1);
      return { t: 'compound', op, l: e, r: expr(0) };
    }
    if (K[i] === 'in' && e.t !== 'call') { assignable(e); i++; return { t: 'assignin', l: [e], e: expr(0) }; }
    if (e.t !== 'call' && e.t !== 'method') err(i === start + 1 ? 'syntax error' : 'expression used as a statement', i);
    return { t: 'call', e };
  }

  // ---- functions ----
  function attributes() { // @name or @[name {...}, ...]
    const start = i;
    while (accept('@')) {
      if (K[i] !== '[') { name(); continue; }
      const open = i++;
      while (K[i] !== ']') {
        name();
        if (K[i] === '(' || K[i] === '{' || K[i] === 'str') args();
        if (!accept(',')) break;
      }
      close(']', open);
    }
    return textFrom(start);
  }
  const named = (n, f) => { f.name = n; return f; };
  // behind the word `function` and the name; `open` is the token that `end` closes
  function functionBody(self, open) {
    const f = { t: 'func', id: funcs.length, params: [], va: false, body: null, free: new Set(), parent: fn, p: P[open], e: 0 };
    funcs.push(f);
    const outerLoops = loops, outerGotos = gotos;
    loops = 0;
    gotos = null;
    fn = f;
    push();
    if (self) { f.self = true; f.params.push(declare('self')); }
    if (K[i] === '<') { const s = i; genericList(); f.generics = textFrom(s); }
    const paren = expect('(');
    while (K[i] !== ')') {
      if (accept('...')) {
        f.va = true;
        if (accept(':')) { const s = i; returnType(); f.vaTy = textFrom(s); }
        break;
      }
      const n = name(), ty = annotation();
      f.params.push(declareTyped(n, ty));
      if (!accept(',')) break;
      if (K[i] === ')') err('<name> expected');
    }
    close(')', paren);
    if (accept(':')) { const s = i; returnType(); f.ret = textFrom(s); }
    f.body = scoped();
    pop();
    close('end', open);
    f.e = E[i - 1];
    fn = f.parent;
    loops = outerLoops;
    gotos = outerGotos;
    return f;
  }

  // ---- expressions ----
  function primary() {
    const at = i;
    if (K[i] === 'id') return nameRef(V[i++]);
    if (K[i] === '(') {
      i++;
      const e = expr(0);
      close(')', at);
      return isMulti(e) ? { t: 'paren', e } : e;
    }
    err('unexpected symbol');
  }
  function args() {
    if (K[i] === 'str') return [{ t: 'str', v: V[i++] }];
    if (K[i] === '{') return [table()];
    const open = expect('(', 'function arguments expected');
    if (accept(')')) return [];
    const r = exprList();
    close(')', open);
    return r;
  }
  function suffixed() {
    let e = primary();
    for (;;) {
      const p = P[i];
      let safe = false;
      if (K[i] === '?' && (K[i + 1] === '.' || K[i + 1] === '[' || K[i + 1] === ':' || K[i + 1] === '(')) { safe = true; i++; }
      switch (K[i]) {
        case '.': i++; e = { t: 'index', o: e, k: { t: 'str', v: name() }, p }; break;
        case '[': {
          const open = i++, k = expr(0);
          close(']', open);
          e = { t: 'index', o: e, k, p };
          break;
        }
        case ':': {
          i++;
          const nm = name();
          e = { t: 'method', o: e, name: nm, a: args(), p };
          break;
        }
        case '(': case 'str': case '{': e = { t: 'call', f: e, a: args(), p }; break;
        default: return e;
      }
      if (safe) e.safe = true;
    }
  }
  function table() {
    const open = expect('{'), it = [];
    while (K[i] !== '}') {
      if (K[i] === '[') {
        const o = i++, k = expr(0);
        close(']', o);
        expect('=');
        it.push({ k, v: expr(0) });
      } else if (K[i] === 'id' && K[i + 1] === '=') {
        const n = V[i];
        i += 2;
        const v = expr(0);
        it.push({ k: { t: 'str', v: n }, v: v.t === 'func' ? named(n, v) : v });
      } else if (K[i] === '.' && K[i + 1] === 'id') { // CfxLua set constructor
        it.push({ k: { t: 'str', v: V[i + 1] }, v: { t: 'true' }, set: true });
        i += 2;
      } else it.push({ k: null, v: expr(0) });
      if (!accept(',') && !accept(';')) break;
    }
    close('}', open);
    return { t: 'table', it };
  }
  function numeral(v) {
    if (typeof v === 'number') return { t: 'num', v };
    if (v.imag !== undefined) return { t: 'imag', v: v.imag };
    if (v.int64 !== undefined) return { t: 'int64', v: v.int64, u: v.u };
    return { t: 'num', ...v };
  }
  function interpolated() {
    if (K[i] === 'interp') return { t: 'interp', parts: [V[i++]] };
    const parts = [V[i++]];
    for (;;) {
      parts.push(expr(0));
      if (K[i] !== 'interp,' && K[i] !== 'interp}') err("'}' expected in interpolated string");
      const last = K[i] === 'interp}';
      parts.push(V[i++]);
      if (last) return { t: 'interp', parts: parts.filter(x => x !== '') };
    }
  }
  function ifExpr() { // behind `if` / `elseif`
    const c = expr(0);
    expect('then');
    const a = expr(0);
    if (accept('elseif')) return { t: 'ifexp', c, a, b: ifExpr() };
    expect('else');
    return { t: 'ifexp', c, a, b: expr(0) };
  }
  function simple() {
    const start = i;
    switch (K[i]) {
      case 'num': return numeral(V[i++]);
      case 'str': return { t: 'str', v: V[i++] };
      case 'nil': case 'true': case 'false': return { t: K[i++] };
      case '...': if (!fn.va) err("cannot use '...' outside a vararg function"); i++; return { t: 'vararg' };
      case '{': return table();
      case 'function': i++; return functionBody(false, start);
      case 'if': i++; return ifExpr();
      case 'interp': case 'interp{': return interpolated();
      case '@': {
        const attrs = attributes(), at = expect('function'), f = functionBody(false, at);
        f.attrs = attrs;
        return f;
      }
    }
    return suffixed();
  }
  function castable() {
    let e = simple();
    // `x :: T`, but `x ::label::` ends the statement
    while (K[i] === '::' && !(K[i + 1] === 'id' && K[i + 2] === '::')) {
      const s = ++i;
      type();
      if (opt.casts) e = { t: 'cast', e, ty: textFrom(s) };
      else if (isMulti(e)) e = { t: 'paren', e };
    }
    return e;
  }
  function expr(limit) {
    let l;
    const k = K[i], p = P[i];
    if (k === 'not' || k === '-' || k === '#' || k === '~') {
      i++;
      const e = expr(UNARY_POWER);
      l = k === '-' && e.t === 'num' && !e.hash ? negate(e) : { t: 'un', op: k, e, p };
    } else l = castable();
    for (;;) {
      const op = K[i], bp = BINARY[op];
      if (bp === undefined || bp[0] <= limit) return l;
      const at = P[i++], r = expr(bp[1]);
      l = { t: 'bin', op, l, r, p: at };
    }
  }

  // ---- main chunk ----
  const main = { t: 'func', id: 0, params: [], va: true, body: null, free: new Set(), parent: null, p: 0, e: src.length };
  funcs.push(main);
  fn = main;
  push();
  main.body = block();
  if (K[i] !== 'eof') err("'<eof>' expected");
  return { main, funcs, src, dialect, get lineStarts() { return lineStarts(src); } };
}

const isMulti = e => e.t === 'call' || e.t === 'method' || e.t === 'vararg';

function negate(e) {
  const r = { ...e, v: -e.v };
  if (e.i64 !== undefined) r.i64 = String(BigInt.asIntN(64, -BigInt(e.i64)));
  return r;
}

function lineStarts(src) {
  const r = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) r.push(i + 1);
  return r;
}

module.exports = { parse, lex, joaat, utf8Bytes, isMulti, lineStarts, position, KEYWORDS, LuaSyntaxError };

if (require.main === module) {
  const fs = require('fs');
  for (const f of process.argv.slice(2)) {
    const t = Date.now();
    try {
      const r = parse(fs.readFileSync(f, 'latin1'));
      console.log(f.split(/[\\/]/).pop(), 'functions', r.funcs.length, `${Date.now() - t}ms`);
    } catch (e) {
      if (!(e instanceof LuaSyntaxError)) throw e;
      console.log(f.split(/[\\/]/).pop(), e.message);
      process.exitCode = 1;
    }
  }
}

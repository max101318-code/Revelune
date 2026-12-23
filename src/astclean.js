'use strict';
// Generic static cleanup pass (De4Lua-inspired, re-implemented token-aware).
//
// De4Lua's static passes (calculate_math / remove_garbage) run on a luaparse AST,
// which does not understand Luau syntax, folds `^` with JS XOR semantics, and its
// remove_un_used pass is an empty shell. This module keeps the *strategy*
// (constant folding + dead-branch elimination + fixpoint iteration) but works on
// a Lua/Luau tokenizer with byte offsets, so strings and comments are never
// rewritten and every edit is an exact source splice.
//
// Safety contract:
//  - Only semantics-preserving rewrites are applied (Lua number/string rules,
//    not JS: `//` floors, `%` follows the divisor, `^` is float power).
//  - The structural pass aborts with zero edits if the input does not fully
//    parse (unbalanced blocks, unterminated strings, exotic syntax).
//  - Blocks are only unwrapped when their body declares no locals/functions,
//    so variable scoping can never change.
//  - Luau if-EXPRESSIONS (`x = if c then a else b`) are parsed as expressions
//    and never touched by statement-level rewrites.

const { markers } = require('./luraph_macros');
const { eolAt, isEol } = require('./eol');

class ParseError extends Error {}
class BudgetError extends Error {}
const CLEAN_LIMITS = Object.freeze({ maxBytes: 16 * 1024 * 1024, maxTokens: 1000000,
  maxEdits: 100000, maxDepth: 100000 });

function cleanBudget(opts = {}) {
  const maxBytes = Number.isFinite(opts.maxBytes) ? Math.max(0, opts.maxBytes) : CLEAN_LIMITS.maxBytes;
  const maxTokens = Number.isFinite(opts.maxTokens) ? Math.max(0, opts.maxTokens) : CLEAN_LIMITS.maxTokens;
  const maxEdits = Number.isFinite(opts.maxEdits) ? Math.max(0, opts.maxEdits) : CLEAN_LIMITS.maxEdits;
  const maxDepth = Number.isFinite(opts.maxDepth) ? Math.max(0, opts.maxDepth) : CLEAN_LIMITS.maxDepth;
  const deadline = Number.isFinite(opts.deadlineAt) ? opts.deadlineAt : 0;
  return { maxBytes, maxTokens, maxEdits, maxDepth, deadline, ticks: 0 };
}

function checkDeadline(budget) {
  if (budget.deadline && Date.now() >= budget.deadline) throw new BudgetError('cleanup deadline exceeded');
}

function budgetTick(budget, force = false) {
  if (!budget) return;
  budget.ticks++;
  if (force || (budget.ticks & 255) === 0) checkDeadline(budget);
}

const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for',
  'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return',
  'then', 'true', 'until', 'while']);

const OPS3 = ['...', '..=', '//='];
const OPS2 = ['..', '==', '~=', '<=', '>=', '::', '//', '->', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '^=', '..='];
const OPS1 = ['+', '-', '*', '/', '%', '^', '#', '=', '<', '>', '(', ')', '{', '}',
  '[', ']', ';', ':', ',', '.', '&', '|', '~', '?'];

const BINOPS = new Set(['+', '-', '*', '/', '//', '%', '^', '..', '==', '~=', '<', '>',
  '<=', '>=', '<<', '>>', '&', '|', '~', 'and', 'or']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=']);

// ---------------------------------------------------------------- tokenizer

function longLevel(src, i) {
  // src[i] === '[' or ']'; returns level (number of '=') if a long bracket opens here, else -1
  let l = 0;
  while (src[i + 1 + l] === '=') l++;
  return src[i + 1 + l] === src[i] ? l : -1;
}

// One literal of any kind at i: the index just past it, or i when i starts none. The
// interpolated-string scan below needs it because its {expr} parts hold real source that can open
// another literal; the short-string and long-bracket rules match tokenize() exactly.
function scanLiteral(src, i) {
  const N = src.length;
  const c = src[i];
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < N && src[j] !== c) {
      if (src[j] === '\\') {
        if (src[j + 1] === 'z') {
          j += 2;
          while (j < N && ' \t\n\r\v\f'.includes(src[j])) j++;
          continue;
        }
        j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (isEol(src, j)) break;
      j++;
    }
    return j < N && src[j] === c ? j + 1 : j;
  }
  if (c === '[') {
    const lvl = longLevel(src, i);
    if (lvl < 0) return i;                       // an index bracket, not a long string
    const close = ']' + '='.repeat(lvl) + ']';
    const end = src.indexOf(close, i + 1 + lvl);
    return end < 0 ? N : end + close.length;
  }
  if (c === '`') { const e = scanInterp(src, i); return e < 0 ? N : e; }
  return i;
}

// Luau's interpolated string: `text {expr} text`. The braces hold real Lua source - which can
// open another literal, including another interpolated string - so they are matched here and the
// literals inside them skipped. Returns the index just past the closing backtick, or -1 when there
// is none. src/luafmt.js keeps the same scan.
function scanInterp(src, i) {
  const N = src.length;
  let j = i + 1, depth = 0;
  while (j < N) {
    const c = src[j];
    if (c === '\\') { j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2; continue; }
    // A doubled brace is not Luau syntax (measured: `a {{b}} c` is rejected by `luau-ast`), so
    // skipping the pair only keeps this scan bounded on a file the gate has already refused.
    // src/luafmt.js reads it the same way - two lexers disagreeing about one source is how a
    // later pass ends up handed a grouping the file never had.
    if (depth === 0 && (c === '{' || c === '}') && src[j + 1] === c) { j += 2; continue; }
    if (c === '{') { depth++; j++; continue; }
    if (c === '}') { if (depth === 0) return -1; depth--; j++; continue; }
    if (depth === 0 && c === '`') return j + 1;
    if (depth > 0) {
      if (c === '-' && src[j + 1] === '-') {
        j += 2;
        if (src[j] === '[') {
          const lvl = longLevel(src, j);
          if (lvl >= 0) {
            const close = ']' + '='.repeat(lvl) + ']';
            const end = src.indexOf(close, j + 1 + lvl);
            j = end < 0 ? N : end + close.length;
            continue;
          }
        }
        while (j < N && !isEol(src, j)) j++;
        continue;
      }
      const e = scanLiteral(src, j);
      if (e > j) { j = e; continue; }
    }
    j++;
  }
  return -1;
}

// An interpolated string is one token to the layout walkers, but its braces contain real code.
// Cleanup proofs must not treat that code as invisible: it can rebind an identity stub, mutate a
// constant array, or reach loadstring through an environment field. Until the expression is
// modelled by the proof engine, any identifier or assignment in it refuses semantic cleanup.
// Literal-only expressions remain safe and keep the rest of the file eligible for cleanup.
function unsafeInterpolation(src, budget = cleanBudget(), seen = new Set()) {
  if (!src.includes('`')) return false;
  if (seen.has(src)) return true;
  seen.add(src);
  let M;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    return true;
  }
  for (const tok of M) {
    budgetTick(budget);
    if (tok.t !== 'str' || tok.v[0] !== '`') continue;
    const lit = tok.v;
    let i = 1, depth = 0, start = -1;
    while (i < lit.length) {
      budgetTick(budget);
      const c = lit[i];
      if (c === '\\') { i += lit[i + 1] === '\r' && lit[i + 2] === '\n' ? 3 : 2; continue; }
      if (depth === 0) {
        if (c === '`') break;
        if (c === '{') { depth = 1; start = i + 1; }
        i++;
        continue;
      }
      if (c === '-' && lit[i + 1] === '-') {
        i += 2;
        if (lit[i] === '[') {
          const lvl = longLevel(lit, i);
          if (lvl >= 0) {
            const close = ']' + '='.repeat(lvl) + ']';
            const end = lit.indexOf(close, i + 1 + lvl);
            i = end < 0 ? lit.length : end + close.length;
            continue;
          }
        }
        while (i < lit.length && !isEol(lit, i)) i++;
        continue;
      }
      const e = scanLiteral(lit, i);
      if (e > i) { i = e; continue; }
      if (c === '{') { depth++; i++; continue; }
      if (c === '}') {
        depth--;
        i++;
        if (depth === 0) {
          let inner;
          try {
            inner = tokenize(lit.slice(start, i - 1), budget)
              .filter((t) => t.t !== 'ws' && t.t !== 'cmt');
          } catch (err) {
            if (!(err instanceof ParseError)) throw err;
            return true;
          }
          for (const t of inner) {
            if (t.t === 'id' || t.v === '...' || (t.t === 'op' && ASSIGN_OPS.has(t.v))) return true;
          }
          if (unsafeInterpolation(lit.slice(start, i - 1), budget, seen)) return true;
        }
        continue;
      }
      i++;
    }
  }
  return false;
}

function tokenize(src, budget = cleanBudget()) {
  budgetTick(budget, true);
  if (src.length > budget.maxBytes) throw new BudgetError('cleanup byte limit exceeded');
  const T = [];
  let i = 0;
  const N = src.length;
  const push = (t, s, e) => {
    budgetTick(budget);
    if (T.length >= budget.maxTokens) throw new BudgetError('cleanup token limit exceeded');
    T.push({ t, v: src.slice(s, e), s, e });
  };
  // `#!/usr/bin/env lua` on the first line is a shebang: Lua, Luau and `bin/luau-ast` all skip
  // it, so it is a comment here rather than the `#` operator followed by an illegal `!` - which
  // used to make this lexer refuse the whole file and cost such a script every cleanup pass.
  // src/luafmt.js has the matching branch; the two lexers have to agree.
  if (src.startsWith('#!')) {
    const e = eolAt(src, 0);
    const end = e < 0 ? N : e;
    push('cmt', 0, end);
    i = end;
  }
  while (i < N) {
    budgetTick(budget);
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f') {
      const s = i;
      while (i < N && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r' || src[i] === '\v' || src[i] === '\f')) {
        if ((i & 1023) === 0) budgetTick(budget);
        i++;
      }
      push('ws', s, i);
      continue;
    }
    if (c === '-' && src[i + 1] === '-') {
      const s = i;
      i += 2;
      if (src[i] === '[') {
        const lvl = longLevel(src, i);
        if (lvl >= 0) {
          const close = ']' + '='.repeat(lvl) + ']';
          const end = src.indexOf(close, i + 1 + lvl);
          if (end < 0) throw new ParseError('unterminated long comment');
          i = end + close.length;
          push('cmt', s, i);
          continue;
        }
      }
      while (i < N && !isEol(src, i)) {
        if ((i & 1023) === 0) budgetTick(budget);
        i++;
      }
      push('cmt', s, i);
      continue;
    }
    if (c === '"' || c === "'") {
      const s = i;
      i++;
      for (;;) {
        budgetTick(budget);
        if (i >= N || isEol(src, i)) throw new ParseError('unterminated string');
        if (src[i] === '\\') {
          // Lua 5.4's `\z` swallows all whitespace after it, newlines included, so
          // `"...%d\z\n   tail"` is one literal over several lines. src/luafmt.js honours it
          // the same way: the two lexers reading one source differently is how a later pass
          // ends up handed a grouping the file never had.
          if (src[i + 1] === 'z') {
            i += 2;
            while (i < N && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r' || src[i] === '\v' || src[i] === '\f')) i++;
            continue;
          }
          // `\` + a physical line break is ONE escape, and on a Windows file that break is a CRLF
          // pair: stepping over only the `\r` left the `\n` to be read as a raw newline, so this
          // lexer refused a file Luau accepts and the whole script lost every cleanup pass.
          // src/luafmt.js has the matching branch.
          i += src[i + 1] === '\r' && src[i + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (src[i] === c) { i++; break; }
        i++;
      }
      push('str', s, i);
      continue;
    }
    // Luau's interpolated string: `text {expr} text`. This lexer used to stop at the backtick
    // with `unexpected character`, and because a refused lex hands the whole file back untouched,
    // one such string cost the rest of the script every cleanup pass. It is pushed as a `str`
    // token so the generic walkers see one opaque value; strValue refuses its content, so no rule
    // folds it into a plain string this lexer cannot read. src/luafmt.js keeps the same scan.
    if (c === '`') {
      const s = i;
      const e = scanInterp(src, i);
      if (e < 0) throw new ParseError('unterminated interpolated string');
      i = e;
      push('str', s, i);
      continue;
    }

    if (c === '[') {
      const lvl = longLevel(src, i);
      if (lvl >= 0) {
        const s = i;
        const close = ']' + '='.repeat(lvl) + ']';
        const end = src.indexOf(close, i + 1 + lvl);
        if (end < 0) throw new ParseError('unterminated long string');
        i = end + close.length;
        push('str', s, i);
        continue;
      }
    }
    if ((c >= '0' && c <= '9') || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const s = i;
      // Lua 5.3+ and Luau both allow `_` as a digit separator (`1_000`, `0xFF_F`, `0b1_01`).
      // The separator is scanned so the literal stays ONE token - src/luafmt.js has always read
      // it that way, and the two lexers disagreeing is what handed the layout pass half a
      // constant - but numValue still refuses anything containing one, so nothing gets folded
      // through a conversion the source language never promised.
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        while (i < N && /[0-9a-fA-F._]/.test(src[i])) { if ((i & 1023) === 0) budgetTick(budget); i++; }
        if (src[i] === 'p' || src[i] === 'P') { i++; if (src[i] === '+' || src[i] === '-') i++; while (i < N && src[i] >= '0' && src[i] <= '9') i++; }
      } else if (c === '0' && (src[i + 1] === 'b' || src[i + 1] === 'B') && /[01_]/.test(src[i + 2] || '')) {
        // Lua 5.3 / Luau binary integer literal. Without this branch `0b10` scans as the
        // number `0` followed by the name `b10`, and every rule downstream then reads a
        // grouping the source never had - MoonVeil writes its whole ladder that way.
        i += 2;
        while (i < N && (src[i] === '0' || src[i] === '1' || src[i] === '_')) { if ((i & 1023) === 0) budgetTick(budget); i++; }
      } else {
        while (i < N && ((src[i] >= '0' && src[i] <= '9') || src[i] === '_')) { if ((i & 1023) === 0) budgetTick(budget); i++; }
        if (src[i] === '.') { i++; while (i < N && src[i] >= '0' && src[i] <= '9') { if ((i & 1023) === 0) budgetTick(budget); i++; } }
        if (src[i] === 'e' || src[i] === 'E') { i++; if (src[i] === '+' || src[i] === '-') i++; while (i < N && src[i] >= '0' && src[i] <= '9') { if ((i & 1023) === 0) budgetTick(budget); i++; } }
      }
      push('num', s, i);
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const s = i;
      while (i < N && /[A-Za-z0-9_]/.test(src[i])) { if ((i & 1023) === 0) budgetTick(budget); i++; }
      const v = src.slice(s, i);
      push(KEYWORDS.has(v) ? 'kw' : 'id', s, i);
      continue;
    }
    const three = src.slice(i, i + 3);
    if (OPS3.includes(three)) { push('op', i, i + 3); i += 3; continue; }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) { push('op', i, i + 2); i += 2; continue; }
    if (OPS1.includes(c)) { push('op', i, i + 1); i++; continue; }
    throw new ParseError(`unexpected character ${JSON.stringify(c)} at ${i}`);
  }
  return T;
}

// ------------------------------------------------------- literal value help

function numValue(tok) {
  if (!tok || tok.t !== 'num') return null;
  const v = tok.v;
  if (/^0[bB]/.test(v)) {
    // binary integer literal (see the tokenizer): the digits are the whole value, and an
    // out-of-range one is left as written rather than risked through a lossy conversion
    if (!/^[01]+$/.test(v.slice(2))) return null;
    const n = parseInt(v.slice(2), 2);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (/^0[xX]/.test(v)) {
    if (/[.pP]/.test(v)) return null; // hex floats: too rare to risk
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) return null;
  return n;
}

function isIntLit(tok) {
  return tok.t === 'num' && !/[.eEpP]/.test(tok.v.replace(/^0[xX][0-9a-fA-F]+$/i, '')) || (tok.t === 'num' && /^0[xX][0-9a-fA-F]+$/i.test(tok.v));
}

function fmtInt(r) {
  return Number.isSafeInteger(r) ? String(r) : null;
}

function fmtFloat(r) {
  if (!Number.isFinite(r)) return null;
  // String(-0) is "0" in JavaScript, but Lua keeps the sign: 1 / (0.0 / -1)
  // is negative infinity, not positive infinity. Emit a float spelling explicitly.
  if (Object.is(r, -0)) return '-0.0';
  let s = String(r);
  if (Number.isInteger(r) && Math.abs(r) < 1e15 && !s.includes('e')) s += '.0';
  return s;
}

function strUnescape(raw) {
  const q = raw[0];
  if (q !== '"' && q !== "'") return null; // long strings: never folded
  let out = '';
  for (let i = 1; i < raw.length - 1; i++) {
    const c = raw[i];
    if (c !== '\\') {
      const code = c.charCodeAt(0);
      if (code > 127 || (code < 32 && c !== '\t')) return null;
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) return null;
    const simple = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n' };
    if (simple[n] !== undefined) { out += simple[n]; continue; }
    if (n >= '0' && n <= '9') {
      let d = n;
      while (d.length < 3 && raw[i + 1] >= '0' && raw[i + 1] <= '9') d += raw[++i];
      const code = parseInt(d, 10);
      // Lua's \ddd escape is a byte value, not an octal digit and not a Unicode
      // code point. MoonVeil v1.x stores XOR keys and payloads above 127 here
      // (\181 is 181, never octal 0181). Raw non-ASCII source above is still
      // refused because its file encoding is not this pass's contract.
      if (code > 255) return null;
      out += String.fromCharCode(code);
      continue;
    }
    return null; // \x \u \z: refuse
  }
  return out;
}

function strValue(tok) {
  if (!tok || tok.t !== 'str') return null;
  if (tok.v[0] === '[') return null;
  // strUnescape reads the body between a `"` or `'` pair and refuses anything else, so a long
  // bracket and a Luau `text {expr}` interpolation both stay opaque here: the interpolation's
  // value depends on code inside its braces, and folding it would invent a constant the file
  // never had. The refusal is proven by removing strUnescape's quote test, not a line of its own.
  return strUnescape(tok.v);
}

function strEscape(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const code = c.charCodeAt(0);
    if (c === '"') out += '\\"';
    else if (c === '\\') out += '\\\\';
    else if (c === '\n') out += '\\n';
    else if (c === '\r') out += '\\r';
    else if (c === '\t') out += '\\t';
    else if (code < 32 || code === 127 || code > 127) out += '\\' + String(code).padStart(3, '0');
    else out += c;
  }
  return out + '"';
}

function isKw(tok, v) { return !!tok && tok.t === 'kw' && tok.v === v; }
function isOp(tok, v) { return !!tok && tok.t === 'op' && tok.v === v; }
function isLiteralTok(tok) {
  return !!tok && (tok.t === 'num' || tok.t === 'str' || (tok.t === 'kw' && ['true', 'false', 'nil'].includes(tok.v)));
}

// ------------------------------------------------------- bitwise constants
// Luau computes `& | ~ << >>` on 32-bit integers, Lua 5.3/5.4 on 64-bit ones.
// Folding with the wrong width silently changes the value (`1 << 31` is
// -2147483648 in Luau, 2147483648 in Lua 5.4), so both readings are computed and
// the fold is only applied while they agree.

const INT32_MIN = -0x80000000, INT32_MAX = 0x7fffffff;
const MASK64 = (1n << 64n) - 1n, SIGN64 = 1n << 63n, MOD64 = 1n << 64n;
const MASK32 = 0xffffffffn;

function wrap64(v) { const m = v & MASK64; return m >= SIGN64 ? m - MOD64 : m; }

function foldBitConst(a, b, op) {
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  if (a < INT32_MIN || a > INT32_MAX || b < INT32_MIN || b > INT32_MAX) return null;
  if ((op === '<<' || op === '>>') && (b < 0 || b > 31)) return null;
  const A = BigInt(a), B = BigInt(b);
  const wide = { '&': A & B, '|': A | B, '~': A ^ B, '<<': A << B, '>>': A >> B }[op];
  if (wide === undefined) return null;
  const narrow = { '&': a & b, '|': a | b, '~': a ^ b, '<<': a << b, '>>': a >> b }[op];
  if (narrow !== Number(wrap64(wide))) return null; // dialect-sensitive: leave as written
  return fmtInt(narrow);
}

function foldBitNot(n) {
  if (!Number.isInteger(n)) return null;
  if (n < INT32_MIN || n > INT32_MAX) return null;
  const narrow = ~n;
  if (narrow !== Number(wrap64(~BigInt(n)))) return null;
  return fmtInt(narrow);
}

// Lua arithmetic with version-safe formatting. Returns replacement text or null.
function foldBinary(aTok, opTok, bTok) {
  const op = opTok.t === 'op' || opTok.t === 'kw' ? opTok.v : null;
  if (!op || !BINOPS.has(op) || op === 'and' || op === 'or') return null;
  // nil compares equal only to nil; against any other literal it is unequal.
  // Ordering/arithmetic/concat with nil is a runtime error in Lua, so refuse.
  const aNil = isKw(aTok, 'nil');
  const bNil = isKw(bTok, 'nil');
  if (aNil || bNil) {
    const otherLit = aNil ? isLiteralTok(bTok) : isLiteralTok(aTok);
    if (op === '==') return aNil && bNil ? 'true' : otherLit ? 'false' : null;
    if (op === '~=') return aNil && bNil ? 'false' : otherLit ? 'true' : null;
    return null;
  }
  const aNum = numValue(aTok);
  const bNum = numValue(bTok);
  if (aNum !== null && bNum !== null) {
    const bothInt = isIntLit(aTok) && isIntLit(bTok);
    const intOut = (r) => (bothInt ? fmtInt(r) : fmtFloat(r));
    switch (op) {
      case '+': { const r = aNum + bNum; return Number.isFinite(r) ? intOut(r) : null; }
      case '-': { const r = aNum - bNum; return Number.isFinite(r) ? intOut(r) : null; }
      case '*': { const r = aNum * bNum; return Number.isFinite(r) ? intOut(r) : null; }
      case '/': if (bNum === 0) return null; return fmtFloat(aNum / bNum); // always float (Lua 5.3+/Luau)
      case '//': if (bNum === 0) return null; return intOut(Math.floor(aNum / bNum));
      case '%': {
        if (bNum === 0) return null;
        const r = aNum - Math.floor(aNum / bNum) * bNum; // Lua: sign follows divisor
        return Number.isFinite(r) ? intOut(r) : null;
      }
      case '^': { const r = Math.pow(aNum, bNum); return fmtFloat(r); } // always float; NaN/Inf refused by fmtFloat
      case '==': return String(aNum === bNum);
      case '~=': return String(aNum !== bNum);
      case '<': return String(aNum < bNum);
      case '<=': return String(aNum <= bNum);
      case '>': return String(aNum > bNum);
      case '>=': return String(aNum >= bNum);
      case '&': case '|': case '~': case '<<': case '>>':
        return bothInt ? foldBitConst(aNum, bNum, op) : null;
      default: return null; // concat on numbers: formatting differs per dialect, not folded
    }
  }
  const aStr = strValue(aTok);
  const bStr = strValue(bTok);
  if (aStr !== null && bStr !== null) {
    const ascii = (s) => /^[\x20-\x7e\t]*$/.test(s);
    switch (op) {
      case '..': { const j = strEscape(aStr + bStr); return j; }
      case '==': return String(aStr === bStr);
      case '~=': return String(aStr !== bStr);
      case '<': return ascii(aStr) && ascii(bStr) ? String(aStr < bStr) : null;
      case '<=': return ascii(aStr) && ascii(bStr) ? String(aStr <= bStr) : null;
      case '>': return ascii(aStr) && ascii(bStr) ? String(aStr > bStr) : null;
      case '>=': return ascii(aStr) && ascii(bStr) ? String(aStr >= bStr) : null;
      default: return null;
    }
  }
  // Lua never coerces in comparisons: number == string is always false
  if (aNum !== null && bStr !== null) return op === '==' ? 'false' : op === '~=' ? 'true' : null;
  if (aStr !== null && bNum !== null) return op === '==' ? 'false' : op === '~=' ? 'true' : null;
  return null;
}

// Rewriting text onto text can make two neighbouring tokens lex as one, which
// silently changes the program: `or` + `153001.5` becomes the identifier
// `or153001`, `-` + `-3` becomes a line comment, `..` + `.5` becomes `...5`
// (vararg). A space between them costs nothing and cannot change the parse.
const WORD_CHAR = /[A-Za-z0-9_]/;
const DIGIT_CHAR = /[0-9]/;
function tokenMergeHazard(left, right) {
  if (left === undefined || right === undefined || left === '' || right === '') return false;
  if (WORD_CHAR.test(left) && WORD_CHAR.test(right)) return true;
  if (left === '-' && right === '-') return true;
  if (left === '[' && right === '[') return true;
  if (left === '.' && right === '.') return true;
  if (DIGIT_CHAR.test(left) && right === '.') return true;
  if (left === '.' && DIGIT_CHAR.test(right)) return true;
  return false;
}

function spliceHazards(src, ed, next) {
  const text = ed.text;
  const prev = src[ed.s - 1];
  if (!text) {
    return `${tokenMergeHazard(prev, next) ? ' ' : ''}`;
  }
  const left = tokenMergeHazard(prev, text[0]) ? ' ' : '';
  const right = tokenMergeHazard(text[text.length - 1], next) ? ' ' : '';
  return `${left}${text}${right}`;
}

function applyEdits(src, edits, budget = cleanBudget()) {
  budgetTick(budget, true);
  if (edits.length > budget.maxEdits) throw new BudgetError('cleanup edit limit exceeded');
  edits.sort((a, b) => b.s - a.s);
  const chunks = [];
  let cursor = src.length;
  let last = Infinity;
  let nextChar;
  for (const ed of edits) {
    budgetTick(budget);
    if (ed.s < 0 || ed.e > src.length || ed.e < ed.s || ed.e > last) continue; // overlapping/garbage: skip
    const gap = src.slice(ed.e, cursor);
    const next = gap.length ? gap[0] : nextChar;
    const rendered = spliceHazards(src, ed, next);
    chunks.push(rendered + gap);
    nextChar = (rendered + gap)[0];
    cursor = ed.s;
    last = ed.s;
  }
  return src.slice(0, cursor) + chunks.reverse().join('');
}

function addEdit(edits, ed, budget = cleanBudget()) {
  if (edits.length >= budget.maxEdits) throw new BudgetError('cleanup edit limit exceeded');
  edits.push(ed);
}

function addEdits(edits, list, budget = cleanBudget()) {
  if (list.length > budget.maxEdits - edits.length) throw new BudgetError('cleanup edit limit exceeded');
  edits.push(...list);
}

// A folded result starting with '-' must not be followed by ^ . or .. :
// in Lua `^` binds tighter than unary minus and `N..` mis-lexes, so
// (-8)^2 -> -8^2 would silently change the value.
const unsafeMinus = (text, next) => text[0] === '-' && !!next && next.t === 'op' && ['^', '.', '..'].includes(next.v);
// Suffixes that index or call what precedes them. A bare literal is not a prefixexp in
// Lua, so all of them are parse errors after one - measured with `luac -p` on 5.1 and 5.4
// alike: `"a".x`, `"a":len()`, `"a"(1)`, `"a"[1]`, `"a"{1}`, `7{1}`, `nil{1}`.
const callOrIndex = (next) => !!next && next.t === 'op' && ['.', ':', '(', '[', '{'].includes(next.v);
// Numerals refuse `..` on top of that: `1..t` mis-lexes as `1.` `.t`.
const litSuffixDanger = (next) => callOrIndex(next) || (!!next && next.t === 'op' && next.v === '..');
// A literal replacement is only safe where the original was used as a value.
const literalOutSafe = (text, next) => !unsafeMinus(text, next) && !litSuffixDanger(next);
// A quoted string, a long bracket and the keywords `nil`/`true`/`false` do take a
// following `..` (`"s".."t"` and `nil..x` parse), so only the numeral case keeps that
// refusal; every index or call suffix is refused for all of them.
function foldOutSafe(text, next) {
  if (/^["']/.test(text) || /^\[=*\[/.test(text) || /^(?:nil|true|false)$/.test(text)) {
    return !callOrIndex(next);
  }
  return literalOutSafe(text, next);
}

// ------------------------------------------------- pure constant call folding

const BIT32_FNS = new Set(['band', 'bor', 'bxor', 'bnot', 'btest', 'extract', 'lshift', 'rshift', 'arshift', 'countlz', 'countsz']);
const STRING_FNS = new Set(['char', 'byte', 'len', 'sub', 'rep', 'upper', 'lower', 'reverse']);
const U32_MAX = 4294967295;

// Only literal arguments: a call, index or variable is never evaluated here.
function argLiteral(toks) {
  let list = toks;
  let neg = false;
  if (list.length === 2 && isOp(list[0], '-')) { neg = true; list = [list[1]]; }
  if (list.length !== 1) return null;
  const t = list[0];
  if (!t) return null;
  if (t.t === 'num') {
    const v = numValue(t);
    if (v === null || (neg && !isIntLit(t))) return null;
    return { k: 'num', v: neg ? -v : v, int: isIntLit(t) };
  }
  if (t.t === 'str' && !neg) {
    const s = strValue(t);
    return s === null ? null : { k: 'str', v: s };
  }
  if (!neg && t.t === 'kw' && ['true', 'false', 'nil'].includes(t.v)) return { k: 'kw', v: t.v };
  return null;
}

// Arguments of a call, split on top-level commas. `open` is the index after '('.
function readCallArgs(M, open, budget = cleanBudget(), matches) {
  budgetTick(budget, true);
  const args = [];
  let cur = [];
  let depth = 0;
  const knownClose = matches && matches.get(open - 1);
  const limit = knownClose === undefined ? M.length : knownClose;
  for (let i = open; i < limit; i++) {
    budgetTick(budget);
    const t = M[i];
    if (depth === 0 && isOp(t, ')')) {
      if (cur.length || args.length) args.push(cur);
      return { args, end: i + 1 };
    }
    if (depth === 0 && isOp(t, ',')) { args.push(cur); cur = []; continue; }
    if (t.t === 'op' && ['(', '[', '{'].includes(t.v)) depth++;
    else if (t.t === 'op' && [')', ']', '}'].includes(t.v)) { depth--; if (depth < 0) return null; }
    cur.push(t);
  }
  if (knownClose !== undefined && limit + 1 <= M.length && isOp(M[limit], ')')) {
    if (cur.length || args.length) args.push(cur);
    return { args, end: limit + 1 };
  }
  return null;
}

function bracketMatches(M, budget = cleanBudget()) {
  const stack = [];
  const matches = new Map();
  const closeFor = { '(': ')', '[': ']', '{': '}' };
  for (let i = 0; i < M.length; i++) {
    budgetTick(budget);
    const t = M[i];
    if (t.t !== 'op') continue;
    if (closeFor[t.v]) {
      if (stack.length >= budget.maxDepth) throw new BudgetError('cleanup nesting limit exceeded');
      stack.push(i);
    } else if (t.v === ')' || t.v === ']' || t.v === '}') {
      const open = stack.pop();
      if (open === undefined || closeFor[M[open].v] !== t.v) return new Map();
      matches.set(open, i);
    }
  }
  return matches;
}

// The argument accepted by the identity rule is either one atom or one balanced
// parenthesised expression. Knowing the matching ')' makes this O(1), instead of
// rescanning and allocating the whole nested argument at every identity layer.
function identityArg(M, open, close, matches) {
  if (close <= open + 1) return null;
  const first = M[open + 1];
  const one = M[open + 2];
  if (one === M[close]) {
    if (first.t === 'num' || first.t === 'str' || first.t === 'id'
      || isKw(first, 'true') || isKw(first, 'false') || isKw(first, 'nil')) {
      return { first, last: first };
    }
  }
  if (isOp(first, '(') && matches.get(open + 1) === close - 1) return { first, last: M[close - 1] };
  return null;
}

function isFunctionHeader(M, open) {
  let p = open - 1;
  while (p >= 0 && (M[p].t === 'id' || (M[p].t === 'op' && (M[p].v === '.' || M[p].v === ':')))) p--;
  return isKw(M[p], 'function');
}

function callCalleeBefore(M, open, closers) {
  let p = open - 1;
  while (p >= 0 && isOp(M[p], ')')) {
    const inner = closers.get(p);
    if (inner === p - 2 && M[p - 1] && M[p - 1].t === 'id') return p - 1;
    if (inner === undefined) return -2;
    p = inner - 1;
  }
  return M[p] && M[p].t === 'id' ? p : -2;
}

function identityEvaluationBarriers(M, matches, ident, prelude) {
  const closers = new Map();
  for (const [open, close] of matches) closers.set(close, open);
  const callCallee = new Int32Array(M.length); callCallee.fill(-1);
  for (let p = 0; p < M.length; p++) {
    if (!isOp(M[p], '(') || isFunctionHeader(M, p)) continue;
    const prev = M[p - 1];
    if (!prev || !(prev.t === 'id' || (prev.t === 'op' && [')', ']', '}'].includes(prev.v)))) continue;
    const close = matches.get(p);
    if (close !== undefined) callCallee[close] = callCalleeBefore(M, p, closers);
  }
  const unsafe = new Uint8Array(M.length);
  let tainted = false;
  for (let p = 0; p < M.length; p++) {
    const t = M[p];
    unsafe[p] = tainted ? 1 : 0;
    const callee = callCallee[p];
    if (callee !== -1 && !(prelude && t.s >= prelude.start && t.s <= prelude.end)
      && (callee === -2 || !ident.has(M[callee].v))) tainted = true;
  }
  return unsafe;
}

function foldIdentityChain(M, start, ident, proofs, barriers, matches, src, budget, scopes, declarations) {
  let j = start;
  let outerClose = -1;
  let folded = 0;
  for (;;) {
    budgetTick(budget);
    const t = M[j];
    const prev = M[j - 1];
    if (!t || t.t !== 'id' || !ident.has(t.v) || !isOp(M[j + 1], '(')) return null;
    if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':')) return null;
    if (isKw(prev, 'function') || startsStatement(prev)) return null;
    const proof = proofs.get(t.v);
    const binding = bindingDeclAt(M, scopes, declarations, t.v, j);
    // A spelling inside a nested function can resolve to a parameter, a nearer
    // local, or nothing at all. The declaration's name alone is not a proof for
    // every lexical occurrence of those letters.
    if (proof ? binding !== proof.declaration : binding !== -1) return null;
    if (proof) {
      if (j < proof.end || xorAliasRebound(barriers, t.v, proof.end, j)) return null;
    } else if (xorAliasRebound(barriers, t.v, 0, j)) return null;
    const open = j + 1;
    const close = matches.get(open);
    if (close === undefined) return null;
    if (outerClose < 0) outerClose = close;
    folded++;
    const inner = M[open + 1];
    if (inner && inner.t === 'id' && ident.has(inner.v) && isOp(M[open + 2], '(')
      && matches.has(open + 2)) {
      // The nested call must be the whole single argument, not `chain(x), y`.
      if (matches.get(open + 2) !== close - 1) return null;
      j = open + 1;
      continue;
    }
    const arg = identityArg(M, open, close, matches);
    if (!arg) return null;
    return { s: M[start].s, e: M[outerClose].e, text: src.slice(arg.first.s, arg.last.e),
      end: outerClose, folded };
  }
}

// Luraph's own macro wrappers: the shipped runtime defines them as
// `return <first argument>`, so a call outside the VM is a round trip through
// nothing. A name a file redefines itself is dropped from this set (below).
const DEFAULT_IDENTITY_MACROS = new Set(['LPH_ENCSTR', 'LPH_ENCNUM', 'LPH_ENCFUNC', 'LPH_ENCBUF', 'LPH_REWRITE']);

// Names this chunk binds: used to refuse folding a macro the file redefined.
function definedNames(M) {
  const out = new Set();
  for (let j = 0; j < M.length; j++) {
    const t = M[j];
    if ((isKw(t, 'function') || isKw(t, 'local')) && M[j + 1] && M[j + 1].t === 'id') out.add(M[j + 1].v);
    if (isOp(t, '=') && M[j - 1] && M[j - 1].t === 'id') out.add(M[j - 1].v);
  }
  return out;
}

// Names defined in this very chunk as `function NAME(a, ...) return a end`
// or `NAME = function (a, ...) return a end` - the Luraph macro stub shape.
// Keep the declaration's end so a later rebind can revoke the proof.
function identityStubProofs(M) {
  const out = new Map();
  for (let j = 0; j + 6 < M.length; j++) {
    if (!isKw(M[j], 'function')) continue;
    let name = null, declaration = -1;
    let k = j + 1;
    if (M[k] && M[k].t === 'id') { name = M[k].v; declaration = k; k++; }
    else if (M[j - 1] && isOp(M[j - 1], '=') && M[j - 2] && M[j - 2].t === 'id') {
      name = M[j - 2].v; declaration = j - 2;
    }
    if (!name || !isOp(M[k], '(')) continue;
    // bindingDeclAt reports the `local` token for a direct local declaration,
    // not the name token. Keep the proof addressed to that same binding.
    if (isKw(M[j - 1], 'local')) declaration = j - 1;
    else if (declaration >= 1 && isKw(M[declaration - 1], 'local')
      && isOp(M[declaration + 1], '=')) declaration -= 1;
    else declaration = -1; // a global definition, or an assignment this token proof cannot resolve
    const param = M[k + 1];
    if (!param || param.t !== 'id') continue;
    let p = k + 2;
    if (isOp(M[p], ',')) { if (!isOp(M[p + 1], '...') || !isOp(M[p + 2], ')')) continue; p += 3; }
    else if (isOp(M[p], ')')) p += 1;
    else continue;
    if (!isKw(M[p], 'return')) continue;
    if (!M[p + 1] || M[p + 1].t !== 'id' || M[p + 1].v !== param.v) continue;
    if (!isKw(M[p + 2], 'end')) continue;
    out.set(name, { declaration, end: p + 3 });
    j = p + 2;
  }
  return out;
}

function identityStubNames(M) { return new Set(identityStubProofs(M).keys()); }

const bitU = (l) => (l && l.k === 'num' && l.int && Number.isSafeInteger(l.v)
  ? BigInt.asUintN(32, BigInt(l.v)) : null);

function bit32Eval(fn, lits) {
  if (!lits.length) return null;
  const bits = lits.map(bitU);
  if (bits.some((b) => b === null)) return null;
  const show = (v) => String(Number(BigInt.asUintN(32, v)));
  switch (fn) {
    case 'band': return show(bits.reduce((a, b) => a & b));
    case 'bor': return show(bits.reduce((a, b) => a | b));
    case 'bxor': return show(bits.reduce((a, b) => a ^ b));
    case 'bnot': return bits.length === 1 ? show(~bits[0]) : null;
    case 'btest': return String(bits.reduce((a, b) => a & b) !== 0n);
    case 'extract': {
      const pos = lits[1] && lits[1].k === 'num' && lits[1].int ? lits[1].v : null;
      const width = lits[2] ? (lits[2].k === 'num' && lits[2].int ? lits[2].v : null) : 1;
      if (pos === null || width === null || pos < 0 || pos > 31 || width < 1 || width > 32) return null;
      const mask = (1n << BigInt(width)) - 1n;
      return String(Number((bits[0] >> BigInt(pos)) & mask));
    }
    case 'lshift': case 'rshift': case 'arshift': {
      const c = lits[1] && lits[1].k === 'num' && lits[1].int ? lits[1].v : null;
      if (c === null || c < 0 || c > 31 || bits.length !== 2) return null;
      if (fn === 'lshift') return show(bits[0] << BigInt(c));
      if (fn === 'rshift') return show(bits[0] >> BigInt(c));
      return show(BigInt.asIntN(32, bits[0]) >> BigInt(c)); // arithmetic: sign-filling
    }
    case 'countlz': case 'countsz': {
      if (bits.length !== 1) return null;
      const v = bits[0];
      let n = 0;
      for (; n < 32; n++) {
        const hit = fn === 'countlz' ? ((v >> BigInt(31 - n)) & 1n) : ((v >> BigInt(n)) & 1n);
        if (hit === 1n) break;
      }
      return String(n);
    }
    default: return null;
  }
}

// Lua's string.sub index rules, including negatives and clamping.
function luaSub(s, i, j) {
  const len = s.length;
  if (i < 0) i = len + i + 1;
  if (j < 0) j = len + j + 1;
  if (i < 1) i = 1;
  if (j > len) j = len;
  if (i > j) return '';
  return s.slice(i - 1, j);
}

function stringEval(fn, lits) {
  const intOf = (l) => (l && l.k === 'num' && l.int && Number.isSafeInteger(l.v) ? l.v : null);
  const strOf = (l) => (l && l.k === 'str' ? l.v : null);
  switch (fn) {
    case 'char': {
      if (!lits.length || lits.length > 4096) return null;
      const codes = lits.map(intOf);
      if (codes.some((c) => c === null || c < 0 || c > 255)) return null;
      let out = '';
      for (const code of codes) out += String.fromCharCode(code);
      return strEscape(out);
    }
    case 'byte': {
      const s = strOf(lits[0]);
      if (s === null || lits.length > 2) return null;
      if (s.length > 1 && lits.length === 1) return null; // multiple returns: would truncate
      const i = lits.length === 2 ? intOf(lits[1]) : 1;
      if (i === null) return null;
      const idx = i < 0 ? s.length + i + 1 : i;
      if (idx < 1 || idx > s.length) return 'nil';
      return String(s.charCodeAt(idx - 1));
    }
    case 'len': {
      const s = strOf(lits[0]);
      return s === null || lits.length !== 1 ? null : String(s.length);
    }
    case 'sub': {
      const s = strOf(lits[0]);
      if (s === null || (lits.length !== 2 && lits.length !== 3)) return null;
      const i = intOf(lits[1]);
      const j = lits.length === 3 ? intOf(lits[2]) : s.length;
      if (i === null || j === null) return null;
      return strEscape(luaSub(s, i, j));
    }
    case 'rep': {
      const s = strOf(lits[0]);
      const n = intOf(lits[1]);
      const sep = lits.length === 3 ? strOf(lits[2]) : '';
      if (s === null || n === null || n < 0 || (lits.length === 3 && sep === null)) return null;
      if (n === 0 || (!s.length && !sep.length)) return '""';
      if ((s.length + (sep || '').length) * n > 4096) return null;
      let out = '';
      for (let k = 0; k < n; k++) { if (k) out += sep; out += s; }
      return strEscape(out);
    }
    case 'upper': case 'lower': case 'reverse': {
      const s = strOf(lits[0]);
      if (s === null || lits.length !== 1) return null;
      if (fn === 'reverse') return strEscape([...s].reverse().join(''));
      // Lua 5.1's byte strings have no Unicode case mapping. JS would turn one
      // high byte into multiple code units (or above 255), so only ASCII is proved.
      if (/[^\x00-\x7f]/.test(s)) return null;
      return strEscape(fn === 'upper' ? s.toUpperCase() : s.toLowerCase());
    }
    default: return null;
  }
}

function isSimpleArgTok(toks) {
  if (toks.length === 1) return toks[0].t === 'num' || toks[0].t === 'str' || toks[0].t === 'id' || isKw(toks[0], 'true') || isKw(toks[0], 'false') || isKw(toks[0], 'nil');
  if (toks.length >= 2 && isOp(toks[0], '(')) {
    let depth = 0;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'op' && ['(', '[', '{'].includes(t.v)) depth++;
      else if (t.t === 'op' && [')', ']', '}'].includes(t.v)) { depth--; if (depth === 0 && i === toks.length - 1) return true; }
    }
  }
  return false;
}

// A call that IS a statement has its value thrown away, and a bare value where a statement
// belongs is not syntax at all: folding `one(1)` into `1` leaves the number standing alone
// (`Expected identifier when parsing expression, got '1'`), so the whole file loses the pass.
// With the whitespace tokens filtered out the only evidence of a statement boundary is the token
// before the callee, and these are the ones that can end a statement - `until` is not among them,
// because `repeat ... until f(1)` reads the value. A value token counts as an end too: nothing in
// Lua or Luau continues an expression with a bare name after `1` `"s"` `nil` `true` or `b`, so
// `local a = 1 one(2)` is two statements and that call's value is thrown away.
function startsStatement(prev) {
  if (!prev) return true;
  if (prev.t === 'id' || prev.t === 'num' || prev.t === 'str') return true;
  if (prev.t === 'op') return prev.v === ';' || prev.v === ')' || prev.v === ']' || prev.v === '}';
  if (prev.t !== 'kw') return false;
  return prev.v === 'end' || prev.v === 'then' || prev.v === 'do' || prev.v === 'else'
    || prev.v === 'repeat' || prev.v === 'nil' || prev.v === 'true' || prev.v === 'false';
}

// MoonVeil v1.x repeats this exact pure XOR decoder thousands of times. The
// aliases are bound once to string.char/string.byte/bit32.bxor; the body has no
// calls except those three aliases. Fold only that exact declaration and body,
// with literal byte strings, while the declaration is in scope and no alias has
// been shadowed or rebound before the call.
function xorLocalScopeEnd(scopes, p) {
  const block = scopes.at[p];
  if (block < 0) return scopes.size;
  const end = scopes.ends.get(block);
  if (end === undefined) return -1;
  for (const branch of scopes.branches.get(block) || []) if (branch > p) return branch;
  return end;
}

function xorScopeInfo(M, wanted) {
  const at = new Int32Array(M.length); at.fill(-1);
  const ends = new Map();
  const branches = new Map();
  const repeatBlocks = new Set();
  const stack = [];
  for (let p = 0; p < M.length; p++) {
    at[p] = stack.length ? stack[stack.length - 1].open : -1;
    const t = M[p];
    if (t.t !== 'kw') continue;
    if (t.v === 'function' || t.v === 'if' || t.v === 'repeat') {
      if (t.v === 'repeat') repeatBlocks.add(p);
      stack.push({ open: p, kind: t.v });
    } else if (t.v === 'for' || t.v === 'while') {
      stack.push({ open: p, kind: t.v, waitingDo: true });
    } else if (t.v === 'do') {
      const top = stack[stack.length - 1];
      if (top && top.waitingDo) top.waitingDo = false;
      else stack.push({ open: p, kind: 'do' });
    } else if (t.v === 'end' || t.v === 'until') {
      const top = stack.pop();
      if (!top || (t.v === 'until' && top.kind !== 'repeat')) return null;
      ends.set(top.open, p);
    } else if (t.v === 'else' || t.v === 'elseif') {
      if (!stack.length || stack[stack.length - 1].kind !== 'if') return null;
      const open = stack[stack.length - 1].open;
      if (!branches.has(open)) branches.set(open, []);
      branches.get(open).push(p);
    }
  }
  if (stack.length) return null;

  const shadows = new Map();
  const locals = new Map();
  const addShadow = (name, from, to) => {
    if ((wanted && !wanted.has(name)) || to === undefined) return;
    if (!shadows.has(name)) shadows.set(name, []);
    shadows.get(name).push({ from, to });
  };
  const addLocal = (name, from, to) => {
    if ((wanted && !wanted.has(name)) || to === undefined) return;
    if (!locals.has(name)) locals.set(name, []);
    locals.get(name).push({ from, to });
  };
  for (let p = 0; p < M.length; p++) {
    if (isKw(M[p], 'local')) {
      const names = [];
      let q = p + 1;
      while (M[q] && M[q].t === 'id') {
        names.push(M[q].v);
        if (!isOp(M[q + 1], ',')) { q++; break; }
        q += 2;
      }
      const to = xorLocalScopeEnd({ at, ends, branches, size: M.length }, p);
      const next = M[q];
      const noInitializer = !next || isOp(next, ';') || next.t === 'id'
        || (next.t === 'kw' && ['end', 'else', 'until', 'local', 'if', 'while', 'for',
          'repeat', 'return', 'function', 'do', 'break', 'goto'].includes(next.v));
      // A local is not visible inside its own initializer. For an initialized
      // declaration we cannot prove the expression's end with this token pass,
      // so it is deliberately unavailable to the outer-local assignment proof.
      for (const name of names) addLocal(name, noInitializer ? q : to, to);
      continue;
    }
    if (!isKw(M[p], 'function') && !isKw(M[p], 'for')) continue;
    const names = [];
    let q = p + 1;
    if (isKw(M[p], 'function')) {
      let method = false;
      while (M[q] && M[q].t === 'id' && (isOp(M[q + 1], '.') || isOp(M[q + 1], ':'))) {
        if (isOp(M[q + 1], ':')) method = true;
        q += 2;
      }
      if (M[q] && M[q].t === 'id') q++;
      if (isOp(M[q], '<')) {
        let depth = 0;
        do {
          if (isOp(M[q], '<')) depth++;
          else if (isOp(M[q], '>')) depth--;
          q++;
        } while (M[q] && depth > 0);
      }
      if (!isOp(M[q], '(')) return null;
      let depth = 0;
      for (q++; M[q]; q++) {
        if (isOp(M[q], '(')) depth++;
        else if (isOp(M[q], ')')) {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && M[q].t === 'id'
          && (isOp(M[q - 1], '(') || isOp(M[q - 1], ','))) names.push(M[q].v);
      }
      if (!M[q]) return null;
      if (method) names.push('self');
    } else {
      for (; M[q] && !isOp(M[q], '=') && !isKw(M[q], 'in'); q++) {
        if (M[q].t === 'id' && (q === p + 1 || isOp(M[q - 1], ','))) names.push(M[q].v);
      }
      if (!M[q]) return null;
    }
    for (const name of names) addShadow(name, p, ends.get(p));
  }
  return { at, ends, branches, repeatBlocks, shadows, locals, size: M.length };
}

function findXorAliasBindings(M, scopes) {
  const out = [];
  bindings: for (let i = 0; i + 23 < M.length; i++) {
    const a = M[i], b = M[i + 2], c = M[i + 4];
    if (a.t !== 'id' || b.t !== 'id' || c.t !== 'id') continue;
    const directLocal = isKw(M[i - 1], 'local');
    if (!directLocal && !startsStatement(M[i - 1])) continue;
    if (!isOp(M[i + 1], ',') || !isOp(M[i + 3], ',') || !isOp(M[i + 5], '=')) continue;
    if (!isOp(M[i + 6], '(') || M[i + 7].t !== 'id' || M[i + 7].v !== 'string'
      || !isOp(M[i + 8], '.') || M[i + 9].t !== 'id' || M[i + 9].v !== 'char'
      || !isOp(M[i + 10], ')') || !isOp(M[i + 11], ',')) continue;
    if (!isOp(M[i + 12], '(') || M[i + 13].t !== 'id' || M[i + 13].v !== 'string'
      || !isOp(M[i + 14], '.') || M[i + 15].t !== 'id' || M[i + 15].v !== 'byte'
      || !isOp(M[i + 16], ')') || !isOp(M[i + 17], ',')) continue;
    if (!isOp(M[i + 18], '(') || M[i + 19].t !== 'id' || M[i + 19].v !== 'bit32'
      || !isOp(M[i + 20], '.') || M[i + 21].t !== 'id' || M[i + 21].v !== 'bxor'
      || !isOp(M[i + 22], ')') || !isOp(M[i + 23], ';')) continue;
    if (a.v === b.v || a.v === c.v || b.v === c.v) continue;
    const blockTo = xorLocalScopeEnd(scopes, i);
    if (blockTo < 0) continue;
    for (const lib of ['string', 'bit32']) {
      if ((scopes.shadows.get(lib) || []).some((h) => h.from < i && i < h.to)) continue bindings;
    }
    const names = [a.v, b.v, c.v];
    const shadowed = names.some((name) =>
      (scopes.shadows.get(name) || []).some((h) => h.from < i && i < h.to));
    let hasGoto = false;
    if (!directLocal) {
      const blockFrom = scopes.at[i] < 0 ? 0 : scopes.at[i];
      for (let q = blockFrom; q < blockTo; q++) {
        if (isKw(M[q], 'goto')) { hasGoto = true; break; }
      }
    }
    // An assignment is dominant only inside the same lexical block and only
    // when that block has no goto that could skip it. A branch/loop/function
    // assignment is never used to prove a call after that construct.
    out.push({ char: a.v, byte: b.v, xor: c.v, start: i, end: i + 24, to: blockTo,
      directLocal, block: scopes.at[i], hasGoto, shadowed });
  }
  return out;
}

function xorHasBareBuiltinTable(M) {
  for (let p = 0; p < M.length; p++) {
    const t = M[p];
    if (t.t === 'id' && (t.v === 'string' || t.v === 'bit32') && !isOp(M[p + 1], '.')) return true;
    if (t.t === 'str') {
      const value = strValue(t);
      if (value === 'string' || value === 'bit32' || /^\[(=*)\[(string|bit32)\]\1\]$/.test(t.v)) return true;
    }
  }
  return false;
}

function simpleAliasTarget(M, rhs) {
  const target = M[rhs - 2];
  return isOp(M[rhs - 1], '=') && target && target.t === 'id'
    && (isKw(M[rhs - 3], 'local') || startsStatement(M[rhs - 4])) && !isOp(M[rhs + 1], ',');
}

function xorUnsafeEnvironment(M) {
  const environmentNames = new Set(['_G', '_ENV']);
  for (let p = 0; p < M.length; p++) {
    const t = M[p];
    // Reading the caller environment can reach any builtin through a computed name.
    if (t.t === 'id' && (t.v === 'getfenv' || t.v === 'setfenv')) return true;
    if (t.t === 'str' && (['getfenv', 'setfenv'].includes(strValue(t))
      || /^\[(=*)\[(?:getfenv|setfenv)\]\1\]$/.test(t.v))) return true;
    // Any mention of rawget/rawset taints the environment proof. They can be
    // aliased (`local r = rawget`) or reached through a field, so checking only
    // a direct `rawget(_G, ...)` call spelling is not enough.
    if (t.t === 'id' && (t.v === 'rawget' || t.v === 'rawset')) return true;
    if (t.t === 'str' && (['rawget', 'rawset'].includes(strValue(t))
      || /^\[(=*)\[(?:rawget|rawset)\]\1\]$/.test(t.v))) return true;
    if (t.t !== 'id') continue;
    if (t.v === '_G' || t.v === '_ENV' || environmentNames.has(t.v)) {
      if (isOp(M[p + 1], '[')) return true;
      if ((isOp(M[p + 1], '.') || isOp(M[p + 1], ':')) && M[p + 2]
        && M[p + 2].t === 'id' && M[p + 3] && ASSIGN_OPS.has(M[p + 3].v)) return true;
      if (isOp(M[p + 1], '=') && !(M[p + 2] && M[p + 2].t === 'id'
        && environmentNames.has(M[p + 2].v))) return true;
      if (!isOp(M[p + 1], '.') && !isOp(M[p + 1], ':') && !simpleAliasTarget(M, p)) return true;
    }
    // Track straightforward aliases in source order so `local e = _G` cannot
    // hide a later computed rawget/rawset or a field write.
    if (isOp(M[p + 1], '=') && M[p + 2]
      && M[p + 2].t === 'id' && environmentNames.has(M[p + 2].v)) environmentNames.add(t.v);
  }
  return false;
}

function xorUnsafeDynamicLoaders(M, src, budget) {
  const prelude = findStubPrelude(src, budget);
  const environmentNames = new Set(['_G', '_ENV']);
  const loaderNames = new Set(['loadstring', 'load']);
  for (let p = 0; p < M.length; p++) {
    const t = M[p];
    if (t.t !== 'id') continue;
    if (prelude && t.s >= prelude.start && t.e <= prelude.end) continue;
    if (loaderNames.has(t.v)) {
      if (isOp(M[p + 1], '(')) return true;
      const fieldAlias = (isOp(M[p - 1], '.') || isOp(M[p - 1], ':'))
        && isOp(M[p - 3], '=') && M[p - 4] && M[p - 4].t === 'id'
        && (isKw(M[p - 5], 'local') || startsStatement(M[p - 6])) && !isOp(M[p + 1], ',');
      if (!simpleAliasTarget(M, p) && !fieldAlias && !isOp(M[p + 1], '(')) return true;
    }
    if (environmentNames.has(t.v) && (isOp(M[p + 1], '.') || isOp(M[p + 1], ':'))
      && M[p + 2] && loaderNames.has(M[p + 2].v) && isOp(M[p + 3], '(')) return true;
    if (isOp(M[p + 1], '=') && M[p + 2] && M[p + 2].t === 'id') {
      if (environmentNames.has(M[p + 2].v)) environmentNames.add(t.v);
      else if (loaderNames.has(M[p + 2].v)) loaderNames.add(t.v);
      else if ((isOp(M[p + 3], '.') || isOp(M[p + 3], ':'))
        && M[p + 4] && loaderNames.has(M[p + 4].v)) loaderNames.add(t.v);
    }
  }
  return false;
}

function xorAliasBarriers(M, names, shadows) {
  const wanted = new Set(names);
  const out = new Map();
  for (const name of wanted) {
    out.set(name, []);
    for (const h of shadows.get(name) || []) out.get(name).push(h.from);
  }
  const add = (name, p) => { if (wanted.has(name)) out.get(name).push(p); };

  // Declarations are parsed once per statement, not once per occurrence.
  for (let p = 0; p < M.length; p++) {
    if (isKw(M[p], 'local')) {
      let q = p + 1;
      while (M[q] && M[q].t === 'id') {
        add(M[q].v, q);
        if (!isOp(M[q + 1], ',')) { q++; break; }
        q += 2;
      }
      p = q - 1;
    } else if (isKw(M[p], 'for')) {
      let q = p + 1;
      for (; M[q] && !isOp(M[q], '=') && !isKw(M[q], 'in'); q++) {
        if (M[q].t === 'id' && (q === p + 1 || isOp(M[q - 1], ','))) add(M[q].v, q);
      }
    } else if (isKw(M[p], 'function') && M[p + 1] && M[p + 1].t === 'id') {
      add(M[p + 1].v, p + 1);
    }
  }

  // Walk each comma-separated identifier chain once. This also makes a large
  // table constructor linear instead of rescanning its tail for every element.
  for (let p = 0; p < M.length;) {
    if (M[p].t !== 'id' || isOp(M[p - 1], '.') || isOp(M[p - 1], ':')) { p++; continue; }
    const chain = [];
    let q = p;
    while (M[q] && M[q].t === 'id') {
      chain.push(q);
      if (isOp(M[q + 1], ',') && M[q + 2] && M[q + 2].t === 'id') q += 2;
      else break;
    }
    let after = q + 1;
    if (isOp(M[after], ')')) after++;
    if (M[after] && M[after].t === 'op' && ASSIGN_OPS.has(M[after].v)) {
      for (const at of chain) add(M[at].v, at);
    }
    p = q + 1;
  }
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

function xorAliasRebound(barriers, name, from, to) {
  const list = barriers.get(name) || [];
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < list.length && list[lo] < to;
}

function matchXorDecoder(M, start, aliases) {
  let p = start;
  const op = (v) => isOp(M[p], v) && ++p;
  const kw = (v) => isKw(M[p], v) && ++p;
  const id = (v) => {
    if (!M[p] || M[p].t !== 'id' || (v && M[p].v !== v)) return null;
    return M[p++].v;
  };
  const num = (v) => M[p] && M[p].t === 'num' && numValue(M[p]) === v && ++p;
  if (!kw('function') || !op('(')) return null;
  const g = id(); if (!g) return null;
  if (!op(',')) return null;
  const i = id(); if (!i) return null;
  if (!op(')') || !kw('local')) return null;
  const acc = id(); if (!acc || !op('=')) return null;
  if (!(M[p] && M[p].t === 'str' && strValue(M[p]) === '')) return null;
  p++;
  if (!kw('for')) return null;
  const loop = id(); if (!loop || !op('=') || !num(0) || !op(',') || !op('#') || !id(g)) return null;
  if (!op('-') || !num(1) || !kw('do')) return null;
  const locals = [g, i, acc, loop];
  if (new Set(locals).size !== locals.length) return null;
  if (locals.some((name) => name === aliases.char || name === aliases.byte || name === aliases.xor)) return null;
  if (!id(acc) || !op('=') || !id(acc) || !op('..') || !id(aliases.char) || !op('(')) return null;
  if (!id(aliases.xor) || !op('(') || !id(aliases.byte) || !op('(') || !id(g) || !op(',')) return null;
  if (!id(loop) || !op('+') || !num(1) || !op(')') || !op(',')) return null;
  if (!id(aliases.byte) || !op('(') || !id(i) || !op(',') || !id(loop) || !op('%')) return null;
  if (!op('#') || !id(i) || !op('+') || !num(1) || !op(')') || !op(')') || !op(')')) return null;
  if (!kw('end') || !kw('return') || !id(acc) || !kw('end')) return null;
  const grouped = isOp(M[p], ')');
  if (grouped) p++; // grouped function expression: (function(...) end)(...)
  if (!op('(')) return null;
  const left = M[p], right = M[p + 2];
  if (!(left && right && left.t === 'str' && right.t === 'str' && isOp(M[p + 1], ','))) return null;
  const payload = strValue(left), key = strValue(right);
  if (payload === null || key === null || !key.length || payload.length > 4096 || key.length > 4096) return null;
  p += 3;
  if (!op(')')) return null;
  return { end: p, payload, key, grouped };
}

// -------------------------------------------------- dispatcher constant propagation
// MoonVeil 1.2.2 binds the three XOR builtins inside one arm of a state machine, but
// calls the decoder only after the dispatcher has exited. The old proof required a
// non-local assignment to dominate the call from the same lexical block, so all 370
// closures were refused. These helpers prove the much narrower claim actually needed:
// the state machine's literal-table lookups and arithmetic constants can be evaluated
// offline, so we can see that the alias arm is visited before the exit and that no
// other arm rebinds those names. Nothing here executes the obfuscated script.
function xorConstExpr(M, from, to) {
  let p = from;
  const num = () => {
    if (p >= to || M[p].t !== 'num') return null;
    const v = numValue(M[p]); p++;
    return v;
  };
  const unary = () => {
    if (p >= to) return null;
    if (isOp(M[p], '-') || isOp(M[p], '+')) {
      const sign = M[p++].v;
      const v = unary();
      return v === null ? null : (sign === '-' ? -v : v);
    }
    if (isOp(M[p], '(')) {
      p++;
      const v = addSub();
      if (v === null || !isOp(M[p], ')')) return null;
      p++;
      return v;
    }
    return num();
  };
  const mulDiv = () => {
    let lhs = unary();
    if (lhs === null) return null;
    while (p < to && (isOp(M[p], '*') || isOp(M[p], '/') || isOp(M[p], '//') || isOp(M[p], '%'))) {
      const op = M[p++].v;
      const rhs = unary();
      if (rhs === null || rhs === 0) return null;
      if (op === '*') lhs *= rhs;
      else if (op === '/') lhs /= rhs;
      else if (op === '//') lhs = Math.floor(lhs / rhs);
      else lhs = ((lhs % rhs) + rhs) % rhs;
      if (!Number.isSafeInteger(lhs)) return null;
    }
    return lhs;
  };
  const addSub = () => {
    let lhs = mulDiv();
    if (lhs === null) return null;
    while (p < to && (isOp(M[p], '+') || isOp(M[p], '-'))) {
      const op = M[p++].v;
      const rhs = mulDiv();
      if (rhs === null) return null;
      lhs = op === '+' ? lhs + rhs : lhs - rhs;
      if (!Number.isSafeInteger(lhs)) return null;
    }
    return lhs;
  };
  const value = addSub();
  return value === null || p !== to ? null : value;
}

function xorSignedArg(M, p) {
  let sign = 1, q = p;
  if (isOp(M[q], '-') || isOp(M[q], '+')) { sign = isOp(M[q], '-') ? -1 : 1; q++; }
  if (!M[q] || M[q].t !== 'num') return null;
  const v = numValue(M[q]);
  return v === null ? null : { value: sign * v, next: q + 1 };
}

function xorLiteralTable(M, name) {
  for (let p = 0; p + 1 < M.length; p++) {
    if (!isOp(M[p], '=') || !isOp(M[p + 1], '{')) continue;
    // MoonVeil writes `da,j={...},function(...) ... end`, so the table's name is
    // one of several comma-separated LHS identifiers, not necessarily `local da =`.
    const names = [];
    let k = p - 1;
    while (k >= 0 && M[k].t === 'id') {
      names.push(M[k].v);
      if (isOp(M[k - 1], ',')) k -= 2;
      else break;
    }
    if (!names.includes(name)) continue;
    const map = new Map();
    let depth = 1;
    let q = p + 2;
    while (q < M.length && depth) {
      if (isOp(M[q], '{')) depth++;
      else if (isOp(M[q], '}')) { depth--; if (!depth) break; }
      if (depth === 1 && isOp(M[q], '[')) {
        const key = xorSignedArg(M, q + 1);
        if (!key || !isOp(M[key.next], ']') || !isOp(M[key.next + 1], '=')) return null;
        const val = xorSignedArg(M, key.next + 2);
        if (!val) return null;
        map.set(key.value, val.value);
        q = val.next;
      } else q++;
    }
    if (!depth && map.size) return map;
  }
  return null;
}

function xorStateLookup(M, scopes, fnName) {
  for (let p = 0; p < M.length; p++) {
    if (!isKw(M[p], 'function') || !M[p + 1] || M[p + 1].t !== 'id' || M[p + 1].v !== fnName
      || !isOp(M[p + 2], '(')) continue;
    const param = M[p + 3];
    if (!param || param.t !== 'id' || !isOp(M[p + 4], ')')) continue;
    const end = scopes.ends.get(p);
    if (end === undefined) continue;
    let q = p + 5;
    if (!isKw(M[q], 'return')) continue;
    q++;
    const tbl = M[q];
    if (!tbl || tbl.t !== 'id' || !isOp(M[q + 1], '[')) continue;
    q += 2;
    let offset = null;
    if (M[q] && M[q].t === 'id' && M[q].v === param.v && isOp(M[q + 1], '+')
      && M[q + 2] && M[q + 2].t === 'num') { offset = numValue(M[q + 2]); q += 3; }
    else if (M[q] && M[q].t === 'num' && isOp(M[q + 1], '+')
      && M[q + 2] && M[q + 2].t === 'id' && M[q + 2].v === param.v) { offset = numValue(M[q]); q += 3; }
    if (offset === null || !isOp(M[q], ']') || !isKw(M[q + 1], 'end') || q + 1 !== end) continue;
    const map = xorLiteralTable(M, tbl.v);
    if (!map) continue;
    return (idx) => map.get(idx + offset);
  }
  // Anonymous form: `da,j={...},function(I) return da[I+371] end`. The table
  // literal's `=` entries must not be mistaken for the assignment being probed,
  // so walk backwards with a brace depth until the statement's real `=`.
  for (let p = 0; p < M.length; p++) {
    if (!isKw(M[p], 'function') || !isOp(M[p + 1], '(')) continue;
    const param = M[p + 2];
    if (!param || param.t !== 'id' || !isOp(M[p + 3], ')')) continue;
    const end = scopes.ends.get(p);
    if (end === undefined) continue;
    let q = p + 4;
    if (!isKw(M[q], 'return')) continue;
    q++;
    const tbl = M[q];
    if (!tbl || tbl.t !== 'id' || !isOp(M[q + 1], '[')) continue;
    q += 2;
    let offset = null;
    if (M[q] && M[q].t === 'id' && M[q].v === param.v && isOp(M[q + 1], '+')
      && M[q + 2] && M[q + 2].t === 'num') { offset = numValue(M[q + 2]); q += 3; }
    else if (M[q] && M[q].t === 'num' && isOp(M[q + 1], '+')
      && M[q + 2] && M[q + 2].t === 'id' && M[q + 2].v === param.v) { offset = numValue(M[q]); q += 3; }
    if (offset === null || !isOp(M[q], ']') || !isKw(M[q + 1], 'end') || q + 1 !== end) continue;
    let depth = 0, eq = -1;
    for (let k = p - 1; k >= 0; k--) {
      if (isOp(M[k], '}')) depth++;
      else if (isOp(M[k], '{')) { if (depth) depth--; }
      else if (depth) continue;
      else if (isOp(M[k], '=')) { eq = k; break; }
      else if (isKw(M[k], 'local') || isKw(M[k], 'end') || isKw(M[k], 'then')
        || isKw(M[k], 'do') || isKw(M[k], 'repeat') || isOp(M[k], ';')) break;
    }
    if (eq < 0) continue;
    const targets = [];
    for (let k = eq - 1; k >= 0 && M[k].t === 'id'; k -= 2) {
      targets.push(M[k].v);
      if (!isOp(M[k - 1], ',')) break;
    }
    if (!targets.includes(fnName)) continue;
    const map = xorLiteralTable(M, tbl.v);
    if (!map) continue;
    return (idx) => map.get(idx + offset);
  }
  return null;
}

function xorDispatcherInfo(M, scopes, bindings) {
  for (let r = 0; r < M.length; r++) {
    if (!isKw(M[r], 'repeat')) continue;
    const until = scopes.ends.get(r);
    if (until === undefined) continue;
    const own = bindings.filter((b) => b.start > r && b.start < until && !b.hasGoto);
    if (own.length !== 1) continue;
    const binding = own[0];
    const ifOpen = scopes.at[binding.start];
    if (ifOpen < 0 || ifOpen <= r || ifOpen >= until) continue;
    const branches = scopes.branches.get(ifOpen) || [];
    const ifEnd = scopes.ends.get(ifOpen);
    if (ifEnd === undefined) continue;
    const heads = [ifOpen, ...branches, ifEnd];
    const segments = [];
    for (let k = 0; k + 1 < heads.length; k++) {
      const head = heads[k], next = heads[k + 1];
      let p = head + 1;
      const stateTok = M[p++];
      if (!stateTok || stateTok.t !== 'id' || !isOp(M[p++], '==')) break;
      const condStart = p;
      while (p < next && !isKw(M[p], 'then')) p++;
      if (p >= next) break;
      const cond = xorConstExpr(M, condStart, p);
      if (cond === null) break;
      segments.push({ head, from: head + 1, to: next, state: stateTok.v, cond, body: p + 1 });
    }
    if (segments.length !== heads.length - 1) continue;
    const update = (seg) => {
      for (let p = seg.body; p < seg.to; p++) {
        if (M[p].t !== 'id' || M[p].v !== seg.state || !isOp(M[p + 1], '=')
          || !M[p + 2] || M[p + 2].t !== 'id' || !isOp(M[p + 3], '(')) continue;
        const argv = xorSignedArg(M, p + 4);
        if (!argv || !isOp(M[argv.next], ')')) continue;
        return { fn: M[p + 2].v, arg: argv.value };
      }
      return null;
    };
    const updates = segments.map(update);
    if (updates.some((u) => !u || u.arg === null)) continue;
    const fnName = updates[0].fn;
    if (updates.some((u) => u.fn !== fnName)) continue;
    const lookup = xorStateLookup(M, scopes, fnName);
    if (!lookup) continue;
    let init = null;
    for (let p = r - 1; p >= 0; p--) {
      if (M[p].t !== 'id' || !isOp(M[p + 1], '=') || !M[p + 2] || M[p + 2].t !== 'id'
        || M[p + 2].v !== fnName || !isOp(M[p + 3], '(')) continue;
      const argv = xorSignedArg(M, p + 4);
      if (!argv || !isOp(M[argv.next], ')')) continue;
      init = { state: M[p].v, arg: argv.value };
      break;
    }
    if (!init || init.arg === null) continue;
    let u = until + 1;
    if (!M[u] || M[u].t !== 'id' || M[u].v !== init.state || !isOp(M[u + 1], '==')) continue;
    u += 2;
    const exprEnd = u;
    while (u < M.length && !(M[u].t === 'kw' && KEYWORDS.has(M[u].v)) && !isOp(M[u], ';')
      && !isOp(M[u], ')')) u++;
    const exitValue = xorConstExpr(M, exprEnd, u);
    if (exitValue === null) continue;
    const names = [binding.char, binding.byte, binding.xor];
    const barriers = xorAliasBarriers(M, names, new Map());
    let otherArm = false;
    for (let p = r; p < until; p++) {
      if (p >= binding.start && p < binding.end) continue;
      if (names.some((n) => (barriers.get(n) || []).includes(p))) { otherArm = true; break; }
    }
    if (otherArm) continue;
    const aliasSeg = segments.find((s) => binding.start >= s.from && binding.start < s.to);
    if (!aliasSeg) continue;
    let state = lookup(init.arg), visited = false, exited = false;
    for (let step = 0; step < 64; step++) {
      if (state === undefined || state === null) break;
      const idx = segments.findIndex((s) => s.cond === state);
      if (idx < 0) break;
      const seg = segments[idx];
      if (seg === aliasSeg) visited = true;
      state = lookup(updates[idx].arg);
      if (state === undefined || state === null) break;
      if (state === exitValue) { exited = true; break; }
      for (let p = seg.body; p < seg.to; p++) if (isKw(M[p], 'break')) { p = seg.to; break; }
    }
    if (!visited || !exited) continue;
    return { proven: true, binding, from: r, to: until };
  }
  return null;
}

// A deliberately narrow permission for the dispatcher path only. `getfenv` may be
// read into a local, but that local may never be written through, and no environment
// mutation or dynamic loader may appear anywhere in the proven range.
function xorDispatcherEnvSafe(M, from, to) {
  const hard = new Set(['setfenv', 'rawget', 'rawset', '_ENV', 'loadstring', 'load']);
  const envNames = new Set();
  for (let p = from; p < to; p++) {
    const t = M[p];
    if (t.t !== 'id') continue;
    if (hard.has(t.v)) return false;
    if (t.v !== 'getfenv') continue;
    if (!isOp(M[p + 1], '(') || !isOp(M[p + 2], ')')) return false;
    let q = p - 1;
    if (isOp(M[q], '(')) q--; // `(getfenv())` grouping open
    if (!isOp(M[q], '=') || !M[q - 1] || M[q - 1].t !== 'id') return false;
    envNames.add(M[q - 1].v);
  }
  for (let p = from; p < to; p++) {
    const t = M[p];
    if (t.t !== 'id' || !envNames.has(t.v)) continue;
    if (isOp(M[p + 1], '.') && M[p + 2] && M[p + 3] && ASSIGN_OPS.has(M[p + 3].v)) return false;
    if (isOp(M[p + 1], '[')) {
      let depth = 1, q = p + 2;
      while (q < M.length && depth) {
        if (isOp(M[q], '[')) depth++;
        else if (isOp(M[q], ']')) depth--;
        q++;
      }
      if (depth || (M[q] && ASSIGN_OPS.has(M[q].v))) return false;
    }
    // Writes through the environment local are handled above. Reads and passing
    // the table to a call cannot rebind the captured aliases by themselves; the
    // mutation primitives (`setfenv`/`rawset`) are already rejected globally.
  }
  return true;
}

// One bounded pass over the token stream. A nested decoder argument can hide a
// second decoder whose arguments only become string literals after the inner one
// folds (MoonVeil 1.2.2 has `Aa[(function(g,i)...)("...","...")]` inside outer
// decoder calls), so xorDecoderPass below iterates this pass to a fixed point.
function xorDecoderPassOnce(src, budget = cleanBudget()) {
  const stats = { folded: 0, dispatcher_folds: 0 };
  if (unsafeInterpolation(src, budget)) return { text: src, stats: { ...stats, stopped: 'interpolation' } };
  const deadline = Date.now() + 1000;
  let M;
  try { M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt'); }
  catch (e) { if (e instanceof ParseError) return { text: src, stats }; throw e; }
  if (M.length > 250000 || Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  // A bare table use may alias the mutable builtin table (local s=string,
  // local b=bit32, _G.string, ...). Refuse rather than guess whether an alias
  // was changed before the three function values were captured.
  if (xorHasBareBuiltinTable(M) || xorUnsafeDynamicLoaders(M, src, budget)) return { text: src, stats };
  const envUnsafe = xorUnsafeEnvironment(M);
  const scopes = xorScopeInfo(M, null);
  if (scopes === null) return { text: src, stats };
  if (Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  const written = writtenGlobals(M);
  if (written.has('string') || written.has('bit32')) return { text: src, stats };
  if (Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  const found = findXorAliasBindings(M, scopes);
  if (!found.length) return { text: src, stats };
  if (Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  const bindings = found.slice(-64);
  const names = new Set();
  for (const b of bindings) { names.add(b.char); names.add(b.byte); names.add(b.xor); }
  const barriers = xorAliasBarriers(M, names, scopes.shadows);
  if (Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  // Only the dispatcher path may relax the environment and same-block dominance
  // proofs, and only when both narrower proofs below actually succeed.
  const dispatcher = xorDispatcherInfo(M, scopes, bindings);
  const dispatcherOk = !!(dispatcher && dispatcher.proven
    && xorDispatcherEnvSafe(M, 0, M.length));
  if (envUnsafe && !dispatcherOk) return { text: src, stats };
  const edits = [];
  let functionsSeen = 0;
  for (let i = 0; i < M.length; i++) {
    budgetTick(budget);
    if (edits.length >= 4096) break;
    if (!isKw(M[i], 'function')) continue;
    if ((++functionsSeen & 31) === 0 && Date.now() > deadline) break;
    for (let n = bindings.length - 1; n >= 0; n--) {
      const aliases = bindings[n];
      const viaDispatcher = !!(dispatcherOk && dispatcher.binding === aliases);
      if (aliases.end > i) continue;
      // A dispatcher-proven binding stays live until the state machine exits, not
      // merely until the next `elseif`; the decoder calls come after that exit.
      if (viaDispatcher ? i < dispatcher.to : aliases.to <= i) continue;
      if (!aliases.directLocal && (scopes.at[i] !== aliases.block || aliases.hasGoto)
        && !viaDispatcher) continue;
      if (xorAliasRebound(barriers, aliases.char, aliases.end, i)
        || xorAliasRebound(barriers, aliases.byte, aliases.end, i)
        || xorAliasRebound(barriers, aliases.xor, aliases.end, i)) continue;
      const hit = matchXorDecoder(M, i, aliases);
      if (!hit) continue;
      const startIndex = hit.grouped && isOp(M[i - 1], '(') ? i - 1 : i;
      if (startsStatement(M[startIndex - 1])) { i = hit.end - 1; break; }
      let out = '';
      for (let k = 0; k < hit.payload.length; k++) {
        out += String.fromCharCode(hit.payload.charCodeAt(k) ^ hit.key.charCodeAt(k % hit.key.length));
      }
      const text = strEscape(out);
      const next = M[hit.end];
      if (!foldOutSafe(text, next) || (next && (next.t === 'str' || next.t === 'num'))) {
        i = hit.end - 1; break;
      }
      addEdit(edits, { s: M[startIndex].s, e: M[hit.end - 1].e, text });
      stats.folded++;
      if (viaDispatcher) stats.dispatcher_folds++;
      i = hit.end - 1;
      break;
    }
  }
  if (Date.now() > deadline) return { text: src, stats: { ...stats, stopped: 'budget' } };
  return { text: edits.length ? applyEdits(src, edits, budget) : src, stats };
}

// Bounded convergence of the proven decoder pass. Every round re-runs the exact
// same guards on already-proven output; no guard is relaxed and no Lua is executed.
// Stops at a fixed point, a strict 4-round bound, or a budget/deadline stop. When
// a later round stops on budget, earlier proven folds are kept and `stopped` is
// reported honestly. The result is idempotent.
function xorDecoderPass(src, budget = cleanBudget()) {
  let text = src;
  const stats = { folded: 0, dispatcher_folds: 0 };
  for (let round = 0; round < 4; round++) {
    const r = xorDecoderPassOnce(text, budget);
    stats.folded += r.stats.folded || 0;
    stats.dispatcher_folds += r.stats.dispatcher_folds || 0;
    if (r.stats.stopped) { stats.stopped = r.stats.stopped; return { text, stats }; }
    if (r.text === text || !r.stats.folded) break;
    text = r.text;
  }
  return { text, stats };
}

// bit32/string calls on literal arguments, plus identity stubs (LPH_ENCSTR & co).
// Nothing is executed: every argument has to be a literal or a plain atom first.
function constCallPass(src, extraIdentityNames, budget = cleanBudget(), prelude = null) {
  const stats = { folded: 0 };
  if (unsafeInterpolation(src, budget)) return { text: src, stats: { ...stats, stopped: 'interpolation' } };
  let M;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return { text: src, stats };
    throw e;
  }
  const matches = bracketMatches(M, budget);
  const proofs = identityStubProofs(M);
  const ident = new Set([...DEFAULT_IDENTITY_MACROS, ...proofs.keys()]);
  if (extraIdentityNames) for (const n of extraIdentityNames) ident.add(n);
  const scopes = xorScopeInfo(M, null);
  if (scopes === null) ident.clear();
  const declarations = localBindingDeclarations(M, scopes);
  const barriers = xorAliasBarriers(M, ident, scopes ? scopes.shadows : new Map());
  const evaluationBarriers = identityEvaluationBarriers(M, matches, ident, prelude);
  const written = writtenGlobals(M);
  const environmentUnsafe = xorUnsafeEnvironment(M) || xorUnsafeDynamicLoaders(M, src, budget);
  const builtinsSafe = !xorHasBareBuiltinTable(M) && !environmentUnsafe
    && !written.has('string') && !written.has('bit32');
  const edits = [];
  for (let j = 0; j < M.length; j++) {
    budgetTick(budget);
    const t = M[j];
    if (t.t !== 'id') continue;
    const prev = M[j - 1];
    if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':')) continue; // field/method, not a callee
    // `function f(a) return a end` defines the very stub this pass folds, and to the
    // token scanner its header `f(a)` looks exactly like a call: folding it here would
    // rewrite the definition into `function a`, which is not Lua at any dialect.
    if (isKw(prev, 'function')) continue;
    if (startsStatement(prev)) continue;          // value thrown away: a bare value is no statement
    let kind = null;
    let fnTok = t;
    if ((t.v === 'bit32' || t.v === 'string') && isOp(M[j + 1], '.') && M[j + 2] && M[j + 2].t === 'id') {
      if (!builtinsSafe) continue;
      kind = t.v;
      fnTok = M[j + 2];
      j += 2;
    } else if (ident.has(t.v)) {
      if (environmentUnsafe) continue;
      kind = 'identity';
    } else continue;
    if (kind === 'bit32' && !BIT32_FNS.has(fnTok.v)) continue;
    if (kind === 'string' && !STRING_FNS.has(fnTok.v)) continue;
    if (!isOp(M[j + 1], '(')) continue;
    if (kind === 'identity') {
      if (evaluationBarriers[j]) continue;
      const chain = foldIdentityChain(M, j, ident, proofs, barriers, matches, src, budget, scopes, declarations);
      if (!chain || !literalOutSafe(chain.text, M[chain.end + 1])) continue;
      addEdit(edits, { s: chain.s, e: chain.e, text: chain.text });
      stats.folded += chain.folded;
      j = chain.end;
      continue;
    }
    const firstArg = M[j + 2];
    const literalFirst = firstArg && (firstArg.t === 'num' || firstArg.t === 'str'
      || isKw(firstArg, 'true') || isKw(firstArg, 'false') || isKw(firstArg, 'nil')
      || (isOp(firstArg, '-') && M[j + 3] && M[j + 3].t === 'num'));
    if (!literalFirst) continue; // nested calls cannot become a literal-only argument list
    const parsed = readCallArgs(M, j + 2, budget, matches);
    if (!parsed) continue;
    const closeTok = M[parsed.end - 1];
    const next = M[parsed.end];
    let text = null;
    const lits = parsed.args.map(argLiteral);
    if (!lits.length || lits.some((l) => l === null)) continue;
    if (kind === 'bit32') text = bit32Eval(fnTok.v, lits);
    else text = stringEval(fnTok.v, lits);
    if (text === null || text === undefined) continue;
    if (!literalOutSafe(text, next)) continue;
    addEdit(edits, { s: t.s, e: closeTok.e, text });
    stats.folded++;
    j = parsed.end - 1;
  }
  return { text: edits.length ? applyEdits(src, edits, budget) : src, stats };
}

// ---------------------------------------------------------- constant arrays

// Prometheus' ConstantArray - and the same trick in other protectors - is a local
// table of literals the program only reads by constant index:
//   local K = {"a", "b"}  print(K[1])  local function g(i) return K[i] end
// Folding the reads puts the value back where the author wrote it, and the table goes
// away once nothing reads it. The proof obligations, all checked below:
//  - every entry of the constructor is a literal (a call/index/name can read back
//    differently each time);
//  - the name is never used for anything but `K[...]`: a write, a field access, a call,
//    a re-binding, `#K` or handing it to another function disqualifies the whole table;
//  - the index is a literal key the table actually has;
//  - the declaration is only deleted after its last read was folded.

// Lua keys are typed: `K[1]` and `K["1"]` are different entries, and so are the value
// `nil` and the string "nil", so the kind has to be part of the map key.
function entryKey(lit) {
  return `${lit.k}:${lit.k === 'num' ? lit.v : JSON.stringify(lit.v)}`;
}

// One value of a list: the tokens up to the next top-level ',' / ';' / '}'. The
// closing bracket of the enclosing group is the terminator too, so a depth that goes
// negative stops the run instead of failing it (`K[1]` is scanned from inside `[ ]`).
function literalRun(M, i, budget = cleanBudget()) {
  const toks = [];
  let depth = 0;
  for (; i < M.length; i++) {
    budgetTick(budget);
    const t = M[i];
    if (depth === 0 && (isOp(t, ',') || isOp(t, ';') || isOp(t, '}'))) break;
    if (t.t === 'op' && ['(', '[', '{'].includes(t.v)) depth++;
    else if (t.t === 'op' && [')', ']', '}'].includes(t.v)) { if (depth === 0) break; depth--; }
    toks.push(t);
  }
  if (!toks.length) return null;
  return { lit: argLiteral(toks), toks, end: i };
}

// `{ ... }` holding nothing but literals. Returns the key -> value map and the index
// after the closing brace, or null for any entry we cannot prove constant.
function readConstantTable(M, open, budget = cleanBudget()) {
  const entries = new Map();
  let i = open + 1, pos = 1;
  let shape = null;
  for (;;) {
    budgetTick(budget);
    while (isOp(M[i], ',') || isOp(M[i], ';')) i++;
    if (isOp(M[i], '}')) return { entries, end: i };
    let key = null;
    const entryShape = isOp(M[i], '[') ? 'record' : 'list';
    if (shape && shape !== entryShape) return null; // record/list constructors advance different cursors
    shape = entryShape;
    if (isOp(M[i], '[')) {
      const k = literalRun(M, i + 1, budget);
      if (!k || !k.lit || !isOp(M[k.end], ']') || !isOp(M[k.end + 1], '=')) return null;
      key = k.lit;
      i = k.end + 2;
    }
    const v = literalRun(M, i, budget);
    if (!v || !v.lit) return null;
    i = v.end;
    const kk = key || { k: 'num', v: pos, int: true };
    if (kk.k === 'num') {
      if (!Number.isInteger(kk.v) || kk.v < 1) return null;
      if (!key) pos = kk.v + 1;
    }
    // a repeated key means the last write wins at runtime; the map would say otherwise
    if (entries.has(entryKey(kk))) return null;
    entries.set(entryKey(kk), v);
  }
}

function localBindingDeclarations(M, scopes) {
  const out = new Map();
  if (!scopes) return out;
  const add = (name, idx, block, to, initialized = false) => {
    if (!out.has(name)) out.set(name, []);
    const list = out.get(name);
    list.push({ name, idx, block, to, initialized, ordinal: list.length });
  };
  for (let p = 0; p < M.length; p++) {
    if (!isKw(M[p], 'local')) continue;
    const names = [];
    let initialized = false;
    if (isKw(M[p + 1], 'function') && M[p + 2] && M[p + 2].t === 'id') names.push(M[p + 2].v);
    else {
      let q = p + 1;
      while (M[q] && M[q].t === 'id') {
        names.push(M[q].v);
        if (!isOp(M[q + 1], ',')) break;
        q += 2;
      }
      initialized = isOp(M[q + 1], '=');
    }
    if (!names.length) continue;
    const to = xorLocalScopeEnd(scopes, p);
    if (to < 0) continue;
    const block = scopes.at[p];
    for (const name of names) add(name, p, block, to, initialized);
  }
  return out;
}

// Resolve a spelling to the nearest visible direct local. -2 means a parameter or
// loop variable owns it; -1 means no local binding is visible. The constant-array
// proof rejects overlapping competing bindings before relying on this answer.
function bindingDeclAt(M, scopes, declarations, name, idx) {
  if (!scopes) return -1;
  for (const h of scopes.shadows.get(name) || []) if (h.from < idx && idx < h.to) return -2;
  const decls = declarations.get(name) || [];
  let block = scopes.at[idx];
  for (;;) {
    let found = null;
    for (const d of decls) {
      if (d.block === block && d.idx < idx && idx < d.to && (!found || d.idx > found.idx)) found = d;
    }
    if (found) return found.idx;
    if (block < 0) return -1;
    block = scopes.at[block];
  }
}

function bindingConflicts(declarations, name, idx, to) {
  for (const d of declarations.get(name) || []) {
    if (d.idx !== idx && d.idx < to && idx < d.to) return true;
  }
  return false;
}

// Reads of `name` outside its own declaration. A field name (`t.K`) is another
// namespace and is ignored; anything that is not `K[...]` voids the proof. A subscript
// that is the left-hand side of an assignment is a *write*: the table can hold a
// different value than the literal that folded out of it, so it voids the proof too.
function indexReads(M, name, declIdx, to, occurrences) {
  const reads = [];
  for (const i of occurrences.get(name) || []) {
    if (i <= declIdx + 1 || i >= to) continue;
    budgetTick();
    const t = M[i];
    if (t.t !== 'id' || t.v !== name) continue;
    const prev = M[i - 1];
    if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':')) continue;
    if (!isOp(M[i + 1], '[')) return null;
    const close = subscriptEnd(M, i + 1);
    if (close < 0 || isWriteTarget(M, close)) return null;
    reads.push(i);
  }
  return reads;
}

// Index of the `]` matching the `[` at `open`, or -1 when the file never closes it.
function subscriptEnd(M, open) {
  let depth = 0;
  for (let i = open; i < M.length; i++) {
    const t = M[i];
    if (t.t !== 'op') continue;
    if (t.v === '[') depth++;
    else if (t.v === ']') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// `K[1] = v` and `K[1], x = v, w` write; `print(K[1], K[2])` and `K[1] == v` do not.
// Only a comma-separated list of further subexpressions can sit between the subscript
// and the `=`, so a `,` that is followed by something else ends the check.
function isWriteTarget(M, close) {
  let i = close + 1;
  for (let guard = 0; guard < 8 && i < M.length; guard++) {
    if (M[i].t === 'op' && ASSIGN_OPS.has(M[i].v)) return true;
    if (!isOp(M[i], ',')) return false;
    const run = literalRun(M, i + 1);
    if (!run) return false;
    i = run.end;
  }
  return false;
}

// `local function G(p) return K[p] end` and `local G = function(p) return K[p] end`
// are a getter over a constant array: the same lookup written one level up. Prometheus'
// ConstantArray writes the shifted form instead - `return K[p + 3298]` (also `K[3298 + p]`
// and `K[p - 3298]`) - and hands out `G(-3297)` at the call sites, so the offset has to be
// applied before the lookup or the wrong entry would be folded in.
function readGetter(M, i) {
  let g, k, body;
  if (isKw(M[i], 'local') && isKw(M[i + 1], 'function')) {
    g = i + 2;
    if (!isOp(M[g + 1], '(') || !M[g + 2] || M[g + 2].t !== 'id') return null;
    body = g + 2;
  } else if (isKw(M[i], 'local') && M[i + 1] && M[i + 1].t === 'id' && isOp(M[i + 2], '=') && isKw(M[i + 3], 'function')) {
    g = i + 1;
    body = i + 5;
  } else return null;
  const param = M[body];
  if (!param || param.t !== 'id') return null;
  if (!isOp(M[body + 1], ')')) return null;
  if (!isKw(M[body + 2], 'return')) return null;
  k = body + 3;
  if (!M[k] || M[k].t !== 'id') return null;
  if (!isOp(M[k + 1], '[')) return null;
  // The subscript is the parameter, optionally shifted by one numeric literal:
  // `K[p]`, `K[p + 3298]`, `K[p - 3298]`, `K[3298 + p]`. `K[3298 - p]` cannot be turned
  // back into a single lookup of the argument, so it stays unfolded.
  const par = (tok) => !!tok && tok.t === 'id' && tok.v === param.v;
  const num = (tok) => (tok && tok.t === 'num' ? numValue(tok) : null);
  let off = null;
  let e = k + 2;
  if (par(M[e])) {
    e += 1;
    if (isOp(M[e], '+') && num(M[e + 1]) !== null) { off = num(M[e + 1]); e += 2; }
    else if (isOp(M[e], '-') && num(M[e + 1]) !== null) { off = -num(M[e + 1]); e += 2; }
  } else if (num(M[e]) !== null && isOp(M[e + 1], '+') && par(M[e + 2])) {
    off = num(M[e]);
    e += 3;
  } else return null;
  if (!isOp(M[e], ']')) return null;
  if (!isKw(M[e + 1], 'end')) return null;
  return { nameTok: g, keyTok: k, param: param.v, offset: off, end: e + 1 };
}

function constantArrayPass(src, budget = cleanBudget()) {
  const stats = { folded: 0, arrays: 0 };
  if (unsafeInterpolation(src, budget)) return { text: src, stats: { ...stats, stopped: 'interpolation' } };
  let M;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return { text: src, stats };
    throw e;
  }
  // Reflection can construct or replace upvalues without spelling a fixed field name.
  if (M.some((t) => t.t === 'id' && ['debug', 'getfenv', '_G', '_ENV'].includes(t.v))) {
    return { text: src, stats };
  }
  const scopes = xorScopeInfo(M, null);
  if (!scopes) return { text: src, stats };
  const declarations = localBindingDeclarations(M, scopes);
  const occurrences = new Map();
  for (let i = 0; i < M.length; i++) {
    budgetTick(budget);
    const t = M[i];
    if (t.t !== 'id') continue;
    if (!occurrences.has(t.v)) occurrences.set(t.v, []);
    occurrences.get(t.v).push(i);
  }
  const edits = [];
  const tables = new Map(); // declaring `local` token -> literal constructor proof

  // Mark tokens inside any subscript with a difference array. Nested K[K[...]]
  // used to rescan the same suffix for every layer; coverage is now linear.
  const matches = bracketMatches(M, budget);
  const cover = new Int32Array(M.length + 1);
  for (let i = 0; i + 1 < M.length; i++) {
    if (M[i].t !== 'id' || !isOp(M[i + 1], '[')) continue;
    const close = matches.get(i + 1);
    if (close === undefined) continue;
    cover[i + 1]++;
    cover[close + 1]--;
  }
  const subKey = new Uint8Array(M.length);
  let inside = 0;
  for (let i = 0; i < M.length; i++) {
    inside += cover[i];
    subKey[i] = inside > 0 ? 1 : 0;
  }
  const inSubscript = (i) => subKey[i] === 1;

  // `local NAME = { literals }` with no reader left is a dead container: the values are
  // already inlined where they were used. Deleting the statement needs at least three
  // tokens after the `}`, otherwise only its own `local NAME` head would survive it.
  const dropContainer = (startIdx, ctor) => {
    if (M.length - ctor.end <= 2) return false;
    const after = M[ctor.end + 1];
    addEdit(edits, { s: M[startIdx].s,
                 e: after && isOp(after, ';') ? after.e : M[ctor.end].e, text: '' });
    stats.arrays++;
    return true;
  };

  for (let j = 0; j < M.length; j++) {
    budgetTick(budget);
    // local NAME = { literals }
    if (inSubscript(j)) continue; // this `local` is a key inside another table, not a statement
    if (!isKw(M[j], 'local') || !M[j + 1] || M[j + 1].t !== 'id') continue;
    if (isKw(M[j + 1], 'function')) continue;
    if (!isOp(M[j + 2], '=')) continue;
    if (!isOp(M[j + 3], '{')) continue;
    const name = M[j + 1].v;
    if (scopes.repeatBlocks.has(scopes.at[j])) continue;
    if (name === '_') continue; // conventional throwaway: two of them are not the same table
    const ctor = readConstantTable(M, j + 3, budget);
    if (!ctor) continue;
    const to = xorLocalScopeEnd(scopes, j);
    if (to < 0 || bindingConflicts(declarations, name, j, to)) continue;
    const reads = indexReads(M, name, j, to, occurrences);
    // Nothing was registered before this proof: a getter over the same name is folded in
    // the second loop off `tables`, so a table that any write touches (`E[i] = i` in a
    // rotation loop) has to stay out of it entirely, or the getter would fold to a literal
    // the program never actually reads back.
    if (reads === null) continue;
    // remembered even when this round cannot fold every read: a getter over the same
    // array (`local function g(i) return K[i] end`) is resolved in the loop below.
    tables.set(j, { entries: ctor.entries, name, declIdx: j, to });
    if (!reads.length) {
      // A same-named global/outer binding above this declaration is unrelated to
      // the new local. Keep the unused local rather than rewriting around a name
      // whose earlier reads we deliberately did not claim.
      let prior = false;
      for (const p of occurrences.get(name) || []) {
        if (p >= j) break;
        const prev = M[p - 1];
        if (!(prev && prev.t === 'op' && ['.', ':'].includes(prev.v))) { prior = true; break; }
      }
      if (prior) continue;
      dropContainer(j, ctor); j = ctor.end; continue;
    }
    const foldable = [];
    for (const i of reads) {
      const f = foldArrayRead(src, M, i, ctor.entries, budget);
      if (f) foldable.push(f);
    }
    if (!foldable.length) continue; // not one read is provable: leave the table alone
    addEdits(edits, foldable);
    stats.folded += foldable.length;
    // the container goes only when its very last read became a literal
    if (foldable.length === reads.length) dropContainer(j, ctor);
    j = ctor.end;
  }

  for (let j = 0; j < M.length; j++) {
    budgetTick(budget);
    if (inSubscript(j)) continue;
    const getter = readGetter(M, j);
    if (!getter) continue;
    const arrName = M[getter.keyTok].v;
    const arrDecl = bindingDeclAt(M, scopes, declarations, arrName, getter.keyTok);
    const table = arrDecl >= 0 ? tables.get(arrDecl) : null;
    if (!table) continue;
    const entries = table.entries;
    const gName = M[getter.nameTok].v;
    const getterTo = xorLocalScopeEnd(scopes, j);
    if (getterTo < 0 || bindingConflicts(declarations, gName, j, getterTo)) continue;
    const calls = [];
    let uses = 0;
    let bad = false;
    for (const i of occurrences.get(gName) || []) {
      if (i <= getter.end || i >= getterTo) continue;
      if (inSubscript(i)) continue;
      const t = M[i];
      if (t.t !== 'id' || t.v !== gName) continue;
      if (bindingDeclAt(M, scopes, declarations, gName, i) !== j) continue;
      const prev = M[i - 1];
      if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':')) continue;
      if (!isOp(M[i + 1], '(')) { bad = true; break; } // passed around, not called
      uses++;
      const args = readCallArgs(M, i + 2, budget);
      if (!args || args.args.length !== 1) continue;   // (a, b) / no args: not our lookup
      const lit = argLiteral(args.args[0]);
      if (!lit) continue;
      let keyLit = lit;
      if (getter.offset !== null) {
        // the wrapper adds a constant to its argument before indexing: the entry the
        // program reads is `argument + offset`, not the argument itself
        if (lit.k !== 'num' || !Number.isFinite(getter.offset)) continue;
        const idx = lit.v + getter.offset;
        if (!Number.isSafeInteger(idx)) continue;
        keyLit = { k: 'num', v: idx, int: true };
      }
      const hit = entries.get(entryKey(keyLit));
      if (!hit) continue;
      const text = literalText(src, hit);
      if (!foldOutSafe(text, M[args.end])) continue;
      calls.push({ s: t.s, e: M[args.end - 1].e, text });
    }
    if (bad || !calls.length) continue;
    addEdits(edits, calls);
    stats.folded += calls.length;
    if (calls.length === uses) {
      addEdit(edits, { s: M[j].s, e: M[getter.end].e, text: '' });
      stats.arrays++;
    }
    j = getter.end;
  }

  return { text: edits.length ? applyEdits(src, edits, budget) : src, stats };
}

// The literal as it was written, parenthesised when it starts with '-' so a following
// binary operator cannot merge into it (`0 - -1` lexes as `0 --1`, a comment).
function literalText(src, run) {
  const toks = run.toks;
  const text = src.slice(toks[0].s, toks[toks.length - 1].e);
  return text[0] === '-' ? `(${text})` : text;
}

function foldArrayRead(src, M, i, entries, budget = cleanBudget()) {
  const key = literalRun(M, i + 2, budget);
  if (!key || !key.lit || !isOp(M[key.end], ']')) return null;
  const hit = entries.get(entryKey(key.lit));
  if (!hit) return null;
  const text = literalText(src, hit);
  if (!foldOutSafe(text, M[key.end + 1])) return null;
  return { s: M[i].s, e: M[key.end].e, text };
}

// ------------------------------------------------------------- local passes

// Tokens that can end a value: the next `~` / `-` / `#` is then binary, not unary.
function valueEndingTok(t) {
  if (!t) return false;
  if (t.t === 'id' || t.t === 'num' || t.t === 'str') return true;
  if (t.t === 'kw' && ['true', 'false', 'nil'].includes(t.v)) return true;
  return t.t === 'op' && ([')', ']', '}'].includes(t.v) || t.v === '...');
}

// `x`, `~x` as one operand of an MBA identity. Calls and indexes are refused:
// they would be read a different number of times after the rewrite.
function readMbaAtom(M, i) {
  const neg = isOp(M[i], '~');
  const k = neg ? i + 1 : i;
  const t = M[k];
  if (!t || t.t !== 'id') return null;
  const nx = M[k + 1];
  if (nx && ((nx.t === 'op' && ['.', ':', '(', '[', '{'].includes(nx.v)) || nx.t === 'str')) return null;
  return { name: t.v, neg, end: k };
}

function mbaSimplify(M, openIdx) {
  const lhs = readMbaAtom(M, openIdx + 1);
  if (!lhs) return null;
  // A bare name has no integer-subtype proof. In Lua 5.3+ `1.0 & 1.0`
  // produces an integer while `1.0` remains a float, and `1.5 & 1.5` must
  // still raise "no integer representation". Folding either to `x` or `0`
  // would change an observable result, so unknown names are left untouched.
  return null;
}

// Whether a brand-new expression begins right after this token.
function startsExpression(t) {
  if (!t) return true;                                  // start of the chunk
  if (t.t === 'op') return [',', '(', '[', '{', ';', '='].includes(t.v);
  if (t.t === 'kw') return ['return', 'if', 'elseif', 'else', 'then', 'do',
    'repeat', 'until', 'in', 'while'].includes(t.v);
  return false;   // a value, a closing bracket, `not`, `and`/`or`, or any operator binding tighter
}

// A discarded RHS must be the whole operand. `false and x + 1` cannot become
// `false + 1`, and `nil and x == y` cannot become `nil == y`: arithmetic and
// comparison bind more tightly than `and`/`or` in Lua.
function shortCircuitRhsEnds(t) {
  if (!t) return true;
  if (t.t === 'op') return [',', ';', ')', ']', '}'].includes(t.v);
  return t.t === 'kw' && ['and', 'or', 'end', 'else', 'elseif', 'until', 'then', 'do', 'return',
    'break', 'goto', 'in'].includes(t.v);
}

// Constant folding, boolean simplification, empty-statement removal.
// One pass over the token stream; clean() iterates to a fixpoint.
function localPass(src, budget = cleanBudget(), selfOnly = false) {
  const stats = { folded: 0, simplified: 0, semicolons: 0 };
  if (unsafeInterpolation(src, budget)) return { text: src, stats: { ...stats, stopped: 'interpolation' } };
  let M;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return { text: src, stats };
    throw e;
  }
  const scopes = xorScopeInfo(M, null);
  const declarations = localBindingDeclarations(M, scopes);
  const blockFunction = scopes ? new Int32Array(M.length) : null;
  if (blockFunction) {
    blockFunction.fill(-1);
    for (let p = 0; p < M.length; p++) {
      const parent = scopes.at[p];
      blockFunction[p] = isKw(M[p], 'function') ? p : parent >= 0 ? blockFunction[parent] : -1;
    }
  }
  const edits = [];
  for (let j = 0; j < M.length; j++) {
    budgetTick(budget);
    const a = M[j];
    const rhs = M[j + 2], tail = M[j + 3];
    const proof = scopes ? bindingDeclAt(M, scopes, declarations, a.v, j) : -1;
    const decl = proof >= 0 ? (declarations.get(a.v) || []).find((d) => d.idx === proof) : null;
    const at = scopes ? scopes.at[j] : -1;
    const fn = blockFunction && at >= 0 ? blockFunction[at] : -1;
    const localSafe = proof !== -1 && !(decl && decl.initialized && fn > decl.idx);
    const tailEnds = tail && (isOp(tail, ';') || startsStatement(tail)
      || (tail.t === 'kw' && ['function', 'local', 'if', 'while', 'for', 'return', 'break', 'goto'].includes(tail.v)));
    // Globals may invoke environment metamethods; a local self-assignment is a no-op.
    if (a.t === 'id' && !isOp(M[j - 1], '.') && !isOp(M[j - 1], ':')
        && !isKw(M[j - 1], 'local') && isOp(M[j + 1], '=')
        && rhs && rhs.t === 'id' && rhs.v === a.v && tailEnds
        && localSafe) {
      addEdit(edits, { s: a.s, e: (tail && isOp(tail, ';') ? tail : rhs).e, text: '' });
      stats.simplified++;
      j += 2;
      continue;
    }
    if (selfOnly) continue;
    // A '(' directly after an identifier/string/')' /'}' /']' is a CALL or index
    // paren, never a grouping paren - rewriting it would splice the call apart.
    const prev = M[j - 1];
    const suffixParen = !!prev && (prev.t === 'id' || prev.t === 'str' || prev.t === 'num'
      || (prev.t === 'op' && [')', '}', ']'].includes(prev.v)));
    // ( [-]A op [-]B ) -> folded literal
    if (isOp(a, '(') && !suffixParen) {
      let k = j + 1;
      let aNeg = false;
      if (isOp(M[k], '-')) { aNeg = true; k++; }
      const aRaw = M[k];
      if (aRaw && (aRaw.t === 'num' || (!aNeg && (aRaw.t === 'str' || isKw(aRaw, 'nil'))))) {
        const aTok = aNeg ? { t: 'num', v: '-' + aRaw.v, s: aRaw.s - 1, e: aRaw.e } : aRaw;
        k++;
        const opTok = M[k];
        if (opTok && (opTok.t === 'op' || isKw(opTok, 'and') || isKw(opTok, 'or'))) {
          k++;
          let bNeg = false;
          if (isOp(M[k], '-')) { bNeg = true; k++; }
          const bRaw = M[k];
          if (bRaw && (bRaw.t === 'num' || (!bNeg && (bRaw.t === 'str' || isKw(bRaw, 'nil'))))) {
            const bTok = bNeg ? { t: 'num', v: '-' + bRaw.v, s: bRaw.s - 1, e: bRaw.e } : bRaw;
            k++;
            const close = M[k];
            // aNeg + '^': -8^2 means -(8^2), not (-8)^2 - refuse
            if (isOp(close, ')') && !(aNeg && isOp(opTok, '^'))) {
              const f = foldBinary(aTok, opTok, bTok);
              if (f !== null && !unsafeMinus(f, M[k + 1]) && !litSuffixDanger(M[k + 1])) {
                addEdit(edits, { s: a.s, e: close.e, text: f });
                stats.folded++;
                j = k;
                continue;
              }
            }
          }
        }
      }
    }
    // ( X & ~X ) / ( X | X ) / ( X + ~X ) ... : LPH_REWRITE hides a value behind
    // mixed boolean algebra. Only a whole parenthesised group with two plain
    // variables of the same name, so nothing is read differently than before.
    if (isOp(a, '(') && !suffixParen) {
      const m = mbaSimplify(M, j);
      if (m && literalOutSafe(m.text, M[m.end + 1])) {
        addEdit(edits, { s: a.s, e: M[m.end].e, text: m.text });
        stats.folded++;
        j = m.end;
        continue;
      }
    }
    // ~ INT / ~ -INT : bitwise complement in prefix position
    if (isOp(a, '~') && !valueEndingTok(prev)) {
      let k = j + 1;
      let neg = false;
      if (isOp(M[k], '-')) { neg = true; k++; }
      const nTok = M[k];
      if (nTok && nTok.t === 'num' && isIntLit(nTok)) {
        const v = numValue(nTok);
        const f = v === null ? null : foldBitNot(neg ? -v : v);
        if (f !== null && literalOutSafe(f, M[k + 1])) {
          addEdit(edits, { s: a.s, e: nTok.e, text: f });
          stats.folded++;
          j = k;
          continue;
        }
      }
    }
    const b = M[j + 1], c = M[j + 2], d = M[j + 3];
    // ( - NUM ) / ( # STR ) / ( not LIT )
    if (isOp(a, '(') && !suffixParen && b && c && isOp(d, ')')) {
      if (isOp(b, '-')) {
        const n = numValue(c);
        // (-0) is refused: 1/-0 is -inf while 1/0 is inf, so dropping the sign is observable
        if (n !== null && n !== 0) {
          const f = n === 0 ? '0' : isIntLit(c) ? fmtInt(-n) : fmtFloat(-n);
          if (f !== null && !unsafeMinus(f, M[j + 4]) && !litSuffixDanger(M[j + 4])) { addEdit(edits, { s: a.s, e: d.e, text: f }); stats.folded++; j += 3; continue; }
        }
      }
      if (isOp(b, '#')) {
        const s = strValue(c);
        if (s !== null && !litSuffixDanger(M[j + 4])) { addEdit(edits, { s: a.s, e: d.e, text: String(s.length) }); stats.folded++; j += 3; continue; }
      }
      if (isKw(b, 'not') && (isKw(c, 'true') || isKw(c, 'false') || isKw(c, 'nil'))) {
        if (!litSuffixDanger(M[j + 4])) { addEdit(edits, { s: a.s, e: d.e, text: isKw(c, 'true') ? 'false' : 'true' }); stats.folded++; j += 3; continue; }
      }
    }
    // ( LIT ) -> LIT  (strip redundant parens; literals only, so return-count truncation cannot change)
    if (isOp(a, '(') && !suffixParen && isLiteralTok(b) && isOp(c, ')') && !litSuffixDanger(d)) {
      addEdit(edits, { s: a.s, e: c.e, text: src.slice(b.s, b.e) }); stats.simplified++; j += 2; continue;
    }
    // not true/false/nil  (keyword positions are unambiguous)
    if (isKw(a, 'not') && (isKw(b, 'true') || isKw(b, 'false') || isKw(b, 'nil'))) {
      const f = isKw(b, 'true') ? 'false' : 'true';
      addEdit(edits, { s: a.s, e: b.e, text: f }); stats.simplified++; j += 1; continue;
    }
    // LIT/nil and-or ATOM short-circuits (nil or X == X; nil and X == nil)
    // `startsExpression(prev)` is the guard that matters: in `n == nil and 45 or X` the `nil`
    // is the comparison's right operand (`==` binds tighter than `and`), so the conjunction's
    // left operand is `n == nil` - which is unknown, and folding it would rewrite the
    // comparison itself. That shape is the common Lua `x == nil and default or value`.
    if (startsExpression(prev)
        && (isKw(a, 'true') || isKw(a, 'false') || isKw(a, 'nil')) && (isKw(b, 'and') || isKw(b, 'or')) && b) {
      const keep = (isKw(a, 'true') && isKw(b, 'and')) || ((isKw(a, 'false') || isKw(a, 'nil')) && isKw(b, 'or'));
      const atom = M[j + 2];
      if (atom && (isLiteralTok(atom) || atom.t === 'id')) {
        const nxt = M[j + 3];
        const atomPure = isLiteralTok(atom) || !(nxt && ((nxt.t === 'op' && ['(', '[', '.', ':', '{'].includes(nxt.v)) || nxt.t === 'str'));
        if (keep || (atomPure && shortCircuitRhsEnds(nxt))) {
          const text = keep ? src.slice(atom.s, atom.e) : a.v;
          addEdit(edits, { s: a.s, e: atom.e, text });
          stats.simplified++; j += 2; continue;
        }
      }
    }
    // empty statement: ';' right after do/then/else/repeat or another ';'
    if (isOp(a, ';')) {
      const prev = M[j - 1];
      if (prev && ((prev.t === 'kw' && ['do', 'then', 'else', 'repeat'].includes(prev.v)) || isOp(prev, ';'))) {
        addEdit(edits, { s: a.s, e: a.e, text: '' }); stats.semicolons++; continue;
      }
    }
  }
  return { text: edits.length ? applyEdits(src, edits, budget) : src, stats };
}

function selfAssignmentPass(src, budget = cleanBudget()) {
  return localPass(src, budget, true);
}

// --------------------------------------------------------- structural pass

// Full statement/expression scanner. Either the chunk parses completely (and we
// get exact block records) or a ParseError aborts the pass with zero edits.
// `jumpRule` switches on the extra check in parseChunk that Luau's contextual `continue` needs;
// the file being read is parsed without it, the text this pass produces is parsed with it.
function makeScanner(M, jumpRule, budget = cleanBudget()) {
  const recs = { ifs: [], dos: [], whiles: [] };
  let pos = 0;
  const tk = () => { budgetTick(budget); return M[pos]; };
  const err = (m) => { throw new ParseError(`${m} at token ${pos} (${M[pos] ? M[pos].v : 'EOF'})`); };

  function expectOp(v) { if (!isOp(tk(), v)) err(`expected '${v}'`); pos++; }
  function expectKw(v) { if (!isKw(tk(), v)) err(`expected '${v}'`); pos++; }
  function expectId() { if (!tk() || tk().t !== 'id') err('expected identifier'); pos++; }

  function skipAngle() {
    // generics <...>; the tokenizer may glue the final '>' with '=' or another '>'
    let depth = 0;
    let ateEquals = false;
    for (;;) {
      const t = tk();
      if (!t) err('unterminated generic');
      if (isOp(t, '<')) { depth++; pos++; }
      else if (isOp(t, '>')) { depth--; pos++; if (depth <= 0) break; }
      else if (isOp(t, '>>')) { depth -= 2; pos++; if (depth <= 0) break; }
      else if (isOp(t, '>=')) { depth--; pos++; if (depth <= 0) { ateEquals = true; break; } }
      else pos++;
    }
    return { ateEquals };
  }

  function skipType() {
    for (;;) {
      const t = tk();
      if (!t) err('expected type');
      if (t.t === 'id' || isKw(t, 'nil')) { pos++; if (isOp(tk(), '<')) skipAngle(); }
      else if (isOp(t, '(')) { skipBalanced('(', ')'); }
      else if (isOp(t, '{')) { skipBalanced('{', '}'); }
      else if (isOp(t, '...')) { pos++; }
      else err('expected type');
      while (isOp(tk(), '?')) pos++;
      if (isOp(tk(), '|')) { pos++; continue; }
      if (isOp(tk(), '->')) { pos++; continue; }
      break;
    }
  }

  function skipBalanced(open, close) {
    let depth = 0;
    for (;;) {
      const t = tk();
      if (!t) err(`unbalanced '${open}'`);
      if (isOp(t, open)) depth++;
      else if (isOp(t, close)) { depth--; if (depth === 0) { pos++; return; } }
      pos++;
    }
  }

  function skipParams() {
    if (isOp(tk(), ')')) { pos++; return; }
    for (;;) {
      if (isOp(tk(), '...')) { pos++; if (isOp(tk(), ':')) { pos++; skipType(); } }
      else { expectId(); if (isOp(tk(), ':')) { pos++; skipType(); } }
      if (isOp(tk(), ',')) { pos++; continue; }
      expectOp(')');
      return;
    }
  }

  function skipFunctionBody() {
    expectOp('(');
    skipParams();
    if (isOp(tk(), ':')) { pos++; skipType(); } // return type annotation
    const closer = parseChunk(new Set(['end']));
    if (!closer || closer.v !== 'end') err("expected 'end' for function");
    pos++;
  }

  function skipSuffixes() {
    for (;;) {
      const t = tk();
      if (!t) return;
      if (isOp(t, '.')) { pos++; expectId(); }
      else if (isOp(t, '[')) { pos++; skipExpr(); expectOp(']'); }
      else if (isOp(t, '(')) {
        pos++;
        if (!isOp(tk(), ')')) { skipExpr(); while (isOp(tk(), ',')) { pos++; skipExpr(); } }
        expectOp(')');
      }
      else if (isOp(t, ':')) {
        pos++; expectId();
        const c = tk();
        if (isOp(c, '(')) { pos++; if (!isOp(tk(), ')')) { skipExpr(); while (isOp(tk(), ',')) { pos++; skipExpr(); } } expectOp(')'); }
        else if (c && c.t === 'str') pos++;
        else if (isOp(c, '{')) skipTable();
        else err('expected call after :name');
      }
      else if (t.t === 'str') pos++; // f"str" call
      else if (isOp(t, '{')) skipTable(); // f{...} call
      else return;
    }
  }

  function skipTable() {
    expectOp('{');
    while (!isOp(tk(), '}')) {
      if (!tk()) err('unterminated table');
      if (isOp(tk(), '[')) { pos++; skipExpr(); expectOp(']'); expectOp('='); skipExpr(); }
      else if (tk().t === 'id' && isOp(M[pos + 1], '=')) { pos += 2; skipExpr(); }
      else skipExpr();
      if (isOp(tk(), ',') || isOp(tk(), ';')) pos++;
    }
    pos++;
  }

  function skipAtom() {
    const t = tk();
    if (!t) err('expected expression');
    if (t.t === 'num' || t.t === 'str' || t.t === 'id') { pos++; return; }
    if (t.t === 'kw' && ['true', 'false', 'nil'].includes(t.v)) { pos++; return; }
    if (isOp(t, '...')) { pos++; return; }
    if (isOp(t, '(')) { pos++; skipExpr(); expectOp(')'); return; }
    if (isOp(t, '{')) { skipTable(); return; }
    if (isKw(t, 'function')) { pos++; skipFunctionBody(); return; }
    if (isKw(t, 'if')) { // Luau if-expression
      pos++; skipExpr(); expectKw('then'); skipExpr(); expectKw('else'); skipExpr();
      return;
    }
    err('expected expression');
  }

  function skipExpr() {
    for (;;) {
      const t = tk();
      if (t && ((isKw(t, 'not')) || (t.t === 'op' && (t.v === '-' || t.v === '#')))) pos++;
      else break;
    }
    skipAtom();
    skipSuffixes();
    for (;;) {
      const t = tk();
      if (!t) return;
      const isBin = (t.t === 'op' && BINOPS.has(t.v) && !ASSIGN_OPS.has(t.v)) || isKw(t, 'and') || isKw(t, 'or');
      if (!isBin) return;
      pos++;
      for (;;) {
        const u = tk();
        if (u && ((isKw(u, 'not')) || (u.t === 'op' && (u.v === '-' || u.v === '#')))) pos++;
        else break;
      }
      skipAtom();
      skipSuffixes();
    }
  }

  function skipExprList() { skipExpr(); while (isOp(tk(), ',')) { pos++; skipExpr(); } }

  // Does the current block end here? Luau requires `break` and `return` to be the last statement of
  // their block, and this parser is what `structuralPass` runs its OWN output through, so the rule
  // has to live here: a splice that lifted a `break` into the middle of a loop body has to fail the
  // check rather than come back as text Luau refuses.
  function atBlockEnd(stop) {
    const t = tk();
    if (!t) return true;
    return t.t === 'kw' && (stop.has(t.v) || t.v === 'end' || t.v === 'until' || t.v === 'else' || t.v === 'elseif');
  }

  function parseLocal() {
    pos++; // 'local'
    if (isKw(tk(), 'function')) { pos++; expectId(); skipFunctionBody(); return; }
    for (;;) {
      expectId();
      if (isOp(tk(), ':')) { pos++; skipType(); }
      if (isOp(tk(), ',')) { pos++; continue; }
      break;
    }
    if (isOp(tk(), '=')) { pos++; skipExprList(); }
  }

  function parseIf() {
    const ifIdx = pos;
    pos++;
    skipExpr();
    expectKw('then');
    const thenIdx = pos - 1;
    const elseifs = [];
    let closer = parseChunk(new Set(['else', 'elseif', 'end']));
    while (closer && closer.v === 'elseif') {
      elseifs.push(pos);
      pos++;
      skipExpr();
      expectKw('then');
      closer = parseChunk(new Set(['else', 'elseif', 'end']));
    }
    let elseIdx = null;
    if (closer && closer.v === 'else') { elseIdx = pos; pos++; closer = parseChunk(new Set(['end'])); }
    if (!closer || closer.v !== 'end') err("expected 'end' for if");
    const endIdx = pos;
    pos++;
    recs.ifs.push({ ifIdx, thenIdx, elseifs, elseIdx, endIdx });
  }

  function parseWhile() {
    const whileIdx = pos;
    pos++;
    const condLo = pos;
    skipExpr();
    const cond = M.slice(condLo, pos);
    expectKw('do');
    const closer = parseChunk(new Set(['end']));
    if (!closer || closer.v !== 'end') err("expected 'end' for while");
    const endIdx = pos;
    pos++;
    recs.whiles.push({ whileIdx, cond, endIdx });
  }

  function parseFor() {
    pos++;
    expectId();
    while (isOp(tk(), ',')) { pos++; expectId(); if (isOp(tk(), ':')) { pos++; skipType(); } }
    if (isOp(tk(), ':')) { pos++; skipType(); }
    if (isOp(tk(), '=')) { pos++; skipExprList(); }
    else { expectKw('in'); skipExprList(); }
    expectKw('do');
    const closer = parseChunk(new Set(['end']));
    if (!closer || closer.v !== 'end') err("expected 'end' for for");
    pos++;
  }

  function parseFunctionStat() {
    pos++;
    expectId();
    while (isOp(tk(), '.') || isOp(tk(), ':')) { pos++; expectId(); }
    skipFunctionBody();
  }

  function parseDo() {
    const doIdx = pos;
    pos++;
    const closer = parseChunk(new Set(['end']));
    if (!closer || closer.v !== 'end') err("expected 'end' for do");
    const endIdx = pos;
    pos++;
    recs.dos.push({ doIdx, endIdx });
  }

  function parseStatementExpr() {
    skipExpr();
    while (isOp(tk(), ',')) { pos++; skipExpr(); }
    if (tk() && tk().t === 'op' && ASSIGN_OPS.has(tk().v)) { pos++; skipExprList(); }
  }

  function parseChunk(stop) {
    for (;;) {
      const t = tk();
      if (!t) return null;
      if (t.t === 'kw' && stop.has(t.v)) return t;
      if (t.t === 'op' && t.v === '::') { pos++; expectId(); expectOp('::'); continue; }
      if (t.t !== 'kw') {
        // contextual Luau: `type X = ...` / `export type X = ...`
        if (t.t === 'id' && t.v === 'type' && M[pos + 1] && M[pos + 1].t === 'id' && M[pos + 2] && (isOp(M[pos + 2], '=') || isOp(M[pos + 2], '<'))) {
          pos += 2;
          const r = isOp(tk(), '<') ? (pos++, skipAngle()) : { ateEquals: false };
          if (!r.ateEquals) expectOp('=');
          skipType();
          continue;
        }
        if (t.t === 'id' && t.v === 'export' && M[pos + 1] && M[pos + 1].t === 'id' && M[pos + 1].v === 'type') { pos++; continue; }
        // Luau's `continue` is contextual, and measured against `bin/luau-ast` it is read as a NAME
        // wherever the next token can continue an expression: `for i=1,1 do continue = 2 end` and
        // `continue(1)` both parse, while `continue print(1)` and `continue + 1` do not. Only when
        // what follows starts a new statement is it the jump - and then it has to end the block.
        // This is checked on the text the splice produced (jumpRule), not on the file being read, so
        // a name use this rule cannot tell apart can never cost a file its cleanup.
        if (jumpRule && t.t === 'id' && t.v === 'continue' && continueIsJump(M, pos)) {
          pos++;
          if (!atBlockEnd(stop)) err("'continue' must be the last statement of its block");
          continue;
        }
        parseStatementExpr();
        continue;
      }
      switch (t.v) {
        case 'if': parseIf(); break;
        case 'while': parseWhile(); break;
        case 'for': parseFor(); break;
        case 'do': parseDo(); break;
        case 'function': parseFunctionStat(); break;
        case 'local': parseLocal(); break;
        case 'repeat': {
          pos++;
          const closer = parseChunk(new Set(['until']));
          if (!closer || closer.v !== 'until') err("expected 'until'");
          pos++;
          skipExpr();
          break;
        }
        case 'return': {
          pos++;
          const nx = tk();
          if (nx && !((nx.t === 'kw' && (stop.has(nx.v) || nx.v === 'end')))) skipExprList();
          if (!atBlockEnd(stop)) err("'return' must be the last statement of its block");
          break;
        }
        case 'break':
          pos++;
          if (!atBlockEnd(stop)) err("'break' must be the last statement of its block");
          break;
        case 'goto': pos++; expectId(); break;
        default: err(`unexpected keyword '${t.v}' in statement position`);
      }
    }
  }

  return { recs, parseChunk, get pos() { return pos; } };
}

// Is the `continue` at index `i` Luau's jump statement, or a name being used? `continue` is not a
// reserved word, so this has to be decided by what follows it, and `bin/luau-ast` says the answer
// is only "a name" where the next token can mean assignment target or call: `continue = 2`,
// `continue, b = 2, 3`, `continue.x = 2`, `continue[1] = 2`, `continue(2)`, `continue{1}`,
// `continue "s"`, `continue:f()`, `continue += 1` all parse, while `continue end`, `continue print(1)`,
// `continue + 1`, `continue .. 1`, `continue #t`, `continue nil`, `continue if c then ... end` and
// `continue continue` are the jump followed by something that must not be there.
const CONTINUE_NAME_OPS = new Set(['=', ',', '.', '[', '(', ':', '{', '&&=', '||=']);
function continueIsJump(M, i) {
  const next = M[i + 1];
  if (!next) return true;
  if (next.t === 'op') return !(ASSIGN_OPS.has(next.v) || CONTINUE_NAME_OPS.has(next.v));
  if (next.t === 'str') return false; // `continue "s"` is a call with a string argument
  return true;
}

// ---- block splicing, and the jumps that decide whether a splice is safe ------------------
//
// `break`, `return` and Luau's `continue` have to be the LAST statement of their block
// (measured: `while 1 do continue print(1) end` is rejected exactly like
// `while 1 do break print(1) end`). Splicing a block into the block around it moves its
// statements there, so a jump has to end up in a tail position - and "which jump counts as being
// in the spliced text" has two honest answers:
//
//   precise  a jump counts at the nesting level it sits on. A `break` inside `if c then break end`
//            belongs to that `if`, and unwrapping the block around the `if` leaves it inside the
//            `if`, so it is nobody's problem here.
//   strict   every jump token in the region counts, wherever it sits - because a nested `do` or
//            `if true` that THIS pass also splices lifts the jump out of that block.
//
// `precise` keeps what real code and decompilers actually write: `do if c then break end
// print(1) end` - the pseudo-goto idiom, written precisely because `break` used to have to be last
// - unwraps into a block that still has statements after it, and that is fine. `strict` is what the
// answer has to become when two splices compose: `while x do if true then do break end else
// print(0) end print(9) end` is valid Luau, each splice looks safe against the original token
// stream, and applying both yields `while x do break print(9) end`, which Luau refuses. So the pass
// runs `precise`, feeds the text it produced through the parser's own tail rule, and only re-runs
// with `strict` on a file where that check says no: one bad interaction cannot cost the rest of the
// script its cleanup.
//
// `continue` is the one of the three that is NOT a reserved word - `{continue = 1}`, `t.continue`
// and `print(continue)` all name a value - so it only counts where it starts a statement.
function blockJump(M, lo, hi, strict) {
  let depth = 0;
  for (let i = lo; i < hi; i++) {
    const t = M[i];
    if (t.t === 'kw') {
      if (!strict && (t.v === 'function' || t.v === 'if' || t.v === 'do' || t.v === 'repeat')) { depth++; continue; }
      if (!strict && (t.v === 'end' || t.v === 'until')) { depth--; continue; }
      if (depth === 0 && (t.v === 'break' || t.v === 'return')) return true;
    } else if (depth === 0 && t.t === 'id' && t.v === 'continue' && startsStatement(M[i - 1])
        && continueIsJump(M, i)) {
      return true;
    }
  }
  return false;
}

// Does the statement ending at `idx` close its block? `end`, `until` and the end of the file
// always count. `else`/`elseif` close a branch but only count as `precise`: under `strict` the `if`
// that owns them is itself a splice candidate, and once that happens the branch body - jump inside
// - lands in the block around the `if`, where whatever followed the `if` now follows the jump.
function endsBlock(M, idx, strict) {
  const next = M[idx + 1];
  if (!next) return true;
  if (next.t !== 'kw') return false;
  if (next.v === 'end' || next.v === 'until') return true;
  return !strict && (next.v === 'else' || next.v === 'elseif');
}

function declFree(M, lo, hi) {
  for (let i = lo; i < hi; i++) {
    const t = M[i];
    if (t.t === 'kw' && (t.v === 'local' || t.v === 'function')) return false;
  }
  return true;
}

// --- constant conditions for dead-branch removal ---------------------------------
// Luraph's stronger shells hide dispatch behind literal guards (`if 1==1 then`,
// `if N ~= N then`, `if 0 then`). The old structural pass only saw the bare
// keywords true/false/nil, so every one of those guards survived into the
// "deobfuscated" output. Decide truth ONLY when every operand is a literal:
// Lua truth is not JS truth - false and nil are false, 0 and "" are true.
function literalTruth(tok) {
  if (!tok) return null;
  if (tok.t === 'num' || tok.t === 'str') return true;   // includes 0 and ""
  if (tok.t === 'kw' && tok.v === 'true') return true;
  if (tok.t === 'kw' && (tok.v === 'false' || tok.v === 'nil')) return false;
  return null;
}

function wrapsWhole(toks) {
  if (toks.length < 2 || !isOp(toks[0], '(') || !isOp(toks[toks.length - 1], ')')) return false;
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    if (isOp(toks[i], '(')) depth++;
    else if (isOp(toks[i], ')')) { depth--; if (depth === 0) return i === toks.length - 1; }
  }
  return false;
}

// `-NUM` is folded by hand because tokenize() keeps the sign as a separate op.
// Only a sign in front of a numeral is accepted; `-x` is never a constant.
function literalOperand(toks, at) {
  const tok = toks[at];
  if (!tok) return null;
  if (isOp(tok, '-') && toks[at + 1] && toks[at + 1].t === 'num') {
    if (numValue(toks[at + 1]) === null) return null;
    return { tok: { t: 'num', v: '-' + toks[at + 1].v }, next: at + 2 };
  }
  if (literalTruth(tok) === null) return null;
  return { tok, next: at + 1 };
}

function foldedTruth(text) {
  if (text === 'true') return true;
  if (text === 'false' || text === 'nil') return false;
  if (!text) return null;
  try {
    const t = tokenize(text);
    if (t.length === 1 && (t[0].t === 'num' || t[0].t === 'str')) return true;
    if (t.length === 2 && isOp(t[0], '-') && t[1].t === 'num') return true;
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
  return null;
}

// true / false / null(= cannot prove constant). Refuses anything wider than
// one binary op so a state-dependent predicate is never mistaken for a guard.
function constCondTruth(toks) {
  let t = toks.slice();
  while (wrapsWhole(t)) t = t.slice(1, -1);
  if (!t.length) return null;
  if (t.length === 1) return literalTruth(t[0]);
  if (isKw(t[0], 'not')) {
    const rest = t.slice(1);
    if (wrapsWhole(rest)) {
      const v = constCondTruth(rest.slice(1, -1));
      return v === null ? null : !v;
    }
    if (rest.length === 1) {
      const v = literalTruth(rest[0]);
      return v === null ? null : !v;
    }
    if (rest.length === 2 && isOp(rest[0], '-') && rest[1].t === 'num') return false; // -NUM is true
    return null;
  }
  const a = literalOperand(t, 0);
  if (!a) return null;
  const op = t[a.next];
  if (!op) return null;
  const binary = (op.t === 'op' && ['+', '-', '*', '/', '//', '%', '^', '==', '~=', '<', '<=', '>', '>=', '&', '|', '~', '<<', '>>'].includes(op.v))
    || isKw(op, 'and') || isKw(op, 'or');
  if (!binary) return null;
  const b = literalOperand(t, a.next + 1);
  if (!b || b.next !== t.length) return null;
  if (isKw(op, 'and') || isKw(op, 'or')) {
    const av = literalTruth(a.tok), bv = literalTruth(b.tok);
    if (av === null || bv === null) return null;
    return isKw(op, 'and') ? (av ? bv : av) : (av ? av : bv);
  }
  return foldedTruth(foldBinary(a.tok, op, b.tok));
}

// One splicing round over `src`. All-or-nothing: bails on any parse error.
function splicePass(src, strict, budget = cleanBudget()) {
  const stats = { deadRemoved: 0, unwrapped: 0 };
  let M, sc;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
    sc = makeScanner(M, false, budget);
    const closer = sc.parseChunk(new Set());
    if (closer || sc.pos < M.length) return { text: src, stats };
  } catch (e) {
    if (e instanceof ParseError) return { text: src, stats };
    throw e;
  }
  const edits = [];
  const del = (a, b) => addEdit(edits, { s: a, e: b, text: '' });
  const { ifs, dos, whiles } = sc.recs;

  for (const r of ifs) {
    budgetTick(budget);
    const truth = constCondTruth(M.slice(r.ifIdx + 1, r.thenIdx));
    if (truth === null) continue;
    const ifTok = M[r.ifIdx], thenTok = M[r.thenIdx], endTok = M[r.endIdx];
    const firstElseif = r.elseifs.length ? M[r.elseifs[0]] : null;
    const elseTok = r.elseIdx != null ? M[r.elseIdx] : null;
    if (truth === false) {
      if (elseTok) {
        // The surviving branch moves into the block around the `if`, so a `local` in it would
        // outlive the branch: `local a = 1 print(a) if false then x else local a = 2 print(a) end
        // print(a)` prints 1, 2, 1 and would come out printing 1, 2, 2. Both texts parse as Luau, so
        // the parse gate cannot see it - only this rule can, and the then-branch below has had the
        // same rule all along.
        if (!declFree(M, r.elseIdx + 1, r.endIdx)) continue;
        if (blockJump(M, r.elseIdx + 1, r.endIdx, strict) && !endsBlock(M, r.endIdx, strict)) continue;
        del(ifTok.s, elseTok.e); del(endTok.s, endTok.e); stats.deadRemoved++;
      }
      else if (firstElseif) { addEdit(edits, { s: ifTok.s, e: firstElseif.e, text: 'if' }); stats.deadRemoved++; }
      else { del(ifTok.s, endTok.e); stats.deadRemoved++; }
    } else {
      const bodyHi = firstElseif ? r.elseifs[0] : r.elseIdx != null ? r.elseIdx : r.endIdx;
      if (!declFree(M, r.thenIdx + 1, bodyHi)) continue; // unwrapping would leak locals
      if (blockJump(M, r.thenIdx + 1, bodyHi, strict) && !endsBlock(M, r.endIdx, strict)) continue;
      del(ifTok.s, thenTok.e);
      if (firstElseif) del(firstElseif.s, endTok.e);
      else if (elseTok) del(elseTok.s, endTok.e);
      else del(endTok.s, endTok.e);
      stats.unwrapped++;
    }
  }
  for (const r of whiles) {
    if (constCondTruth(r.cond) === false) { del(M[r.whileIdx].s, M[r.endIdx].e); stats.deadRemoved++; }
  }
  for (const r of dos) {
    if (!declFree(M, r.doIdx + 1, r.endIdx)) continue;
    if (blockJump(M, r.doIdx + 1, r.endIdx, strict) && !endsBlock(M, r.endIdx, strict)) continue;
    del(M[r.doIdx].s, M[r.doIdx].e); del(M[r.endIdx].s, M[r.endIdx].e); stats.unwrapped++;
  }
  return { text: edits.length ? applyEdits(src, edits, budget) : src, stats };
}

// Does the text still hold the parser's own tail rule? `structuralPass` asks this about the text it
// just produced, which is why the rule lives in parseChunk and not only in the guards above.
function endsJumpRule(text, budget = cleanBudget()) {
  try {
    const M = tokenize(text, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
    const sc = makeScanner(M, true, budget);
    const closer = sc.parseChunk(new Set());
    return !closer && sc.pos >= M.length;
  } catch (e) {
    if (e instanceof ParseError) return false;
    throw e;
  }
}

// Dead-branch removal / block unwrapping, with the composed-splice fallback described above.
function structuralPass(src, budget = cleanBudget()) {
  if (unsafeInterpolation(src, budget)) return { text: src, stats: { deadRemoved: 0, unwrapped: 0, stopped: 'interpolation' } };
  try {
    const first = splicePass(src, false, budget);
    if (first.text === src || endsJumpRule(first.text, budget)) return first;
    const second = splicePass(src, true, budget);
    if (second.text === src || endsJumpRule(second.text, budget)) return second;
    return { text: src, stats: { deadRemoved: 0, unwrapped: 0 } };
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { text: src, stats: { deadRemoved: 0, unwrapped: 0, stopped: 'budget' } };
  }
}

// ------------------------------------------------------ v15 macro prelude
//
// What survives devirtualization of Luraph's marker region is one statement:
//
//   loadstring([[ function LPH_ENCSTR(s, ...) return s end; ... ;
//                 NONE, OPAL, ONYX = 0, 1, 2; ]])()
//
// It only creates globals. Once the wrapped constants are folded (see
// constCallPass, which is told about the identities found here) the block is
// dead weight, so it is dropped - but only when every statement of the body is
// a stub definition or a constant list, and nothing outside still names them.

// Only real dynamic-environment access can reach a global by name at runtime.
const DYNAMIC_ENV_WORDS = new Set(['_ENV', 'getfenv', 'setfenv', 'loadstring', 'load', 'rawget', 'rawset']);

function unwrapBodyText(tok) {
  const v = tok.v;
  const open = /^\[(=*)\[/.exec(v);
  if (open) {
    const close = ']' + open[1] + ']';
    if (!v.endsWith(close) || v.length < open[0].length + close.length) return null;
    return v.slice(open[0].length, v.length - close.length);
  }
  return strValue(tok); // quoted string: the escapes have to decode first
}

function skipSimpleParams(M, i) {
  // i = index of '('; returns the index after the matching ')'
  if (!isOp(M[i], '(')) return null;
  i++;
  if (isOp(M[i], ')')) return i + 1;
  for (;;) {
    if (!M[i]) return null;
    if (isOp(M[i], '...')) { i++; }
    else if (M[i].t === 'id') i++;
    else return null;
    if (isOp(M[i], ',')) { i++; continue; }
    return isOp(M[i], ')') ? i + 1 : null;
  }
}

// `function NAME(a, ...) <tiny> end`, also the anonymous `NAME = function (a, ...) ... end`.
// Returns { name, identity, end } or null. `identity` means the body is exactly
// `return <first parameter>`, which is what LPH_ENCSTR and friends compile to.
function stubFunction(M, i, name) {
  if (!isKw(M[i], 'function')) return null;
  let p = i + 1;
  if (name === undefined) {
    if (!M[p] || M[p].t !== 'id') return null;
    name = M[p].v;
    p++;
  } else if (M[p] && M[p].t === 'id') {
    name = M[p].v; // `local NAME = function NAME(...)` - the inner name wins
    p++;
  }
  const afterParams = skipSimpleParams(M, p);
  if (afterParams === null) return null;
  const firstParam = isOp(M[p], '(') && M[p + 1] && M[p + 1].t === 'id' ? M[p + 1].v : null;
  let k = afterParams;
  if (isKw(M[k], 'end')) return { name, identity: false, end: k + 1 };
  if (!isKw(M[k], 'return')) return null;
  k++;
  if (isKw(M[k], 'end')) return { name, identity: false, end: k + 1 };
  const valTok = M[k];
  if (!valTok) return null;
  const isBraces = isOp(valTok, '{') && isOp(M[k + 1], '}');
  const tail = isBraces ? 2 : 1;
  if (!isKw(M[k + tail], 'end')) return null;
  const identity = !isBraces && valTok.t === 'id' && valTok.v === firstParam;
  return { name, identity, end: k + tail + 1 };
}

function analyseStubBody(text, budget = cleanBudget()) {
  let M;
  try {
    M = tokenize(text, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
  if (!M.length) return null;
  const names = [];
  const identityNames = [];
  let i = 0;
  const literalVal = (t) => (t && (t.t === 'num' || t.t === 'str' || isKw(t, 'nil') || isKw(t, 'true') || isKw(t, 'false')));
  while (i < M.length) {
    while (isOp(M[i], ';')) i++;
    if (i >= M.length) break;
    if (isKw(M[i], 'local')) i++;
    const fn = stubFunction(M, i);
    if (fn) { names.push(fn.name); if (fn.identity) identityNames.push(fn.name); i = fn.end; continue; }
    // NAME = function (...) ... end   /   NAME[, NAME...] = <literal list>
    if (M[i] && M[i].t === 'id') {
      const targets = [M[i].v];
      let k = i + 1;
      while (isOp(M[k], ',') && M[k + 1] && M[k + 1].t === 'id') { targets.push(M[k + 1].v); k += 2; }
      if (!isOp(M[k], '=')) return null;
      k++;
      if (isKw(M[k], 'function')) {
        const anon = stubFunction(M, k, targets[0]);
        if (!anon || targets.length !== 1) return null;
        names.push(targets[0]);
        if (anon.identity) identityNames.push(targets[0]);
        i = anon.end;
        continue;
      }
      let count = 0;
      for (;;) {
        if (isOp(M[k], '{') && isOp(M[k + 1], '}')) { k += 2; count++; }
        else if (literalVal(M[k])) { k++; count++; }
        else return null;
        if (isOp(M[k], ',')) { k++; continue; }
        break;
      }
      if (!count || (count !== targets.length && count !== 1)) return null;
      names.push(...targets);
      i = k;
      continue;
    }
    return null;
  }
  if (names.length < 2 || new Set(names).size !== names.length) return null;
  if (!names.some((n) => n.startsWith('LPH_'))) return null;
  return { names, identityNames };
}

// Returns { start, end, names, identityNames, tokens } for the whole statement,
// or null when the file has no recognisable marker prelude.
function findStubPrelude(src, budget = cleanBudget()) {
  let M;
  try {
    M = tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
  const scopes = xorScopeInfo(M, null);
  if (!scopes || xorUnsafeEnvironment(M)) return null;
  const declarations = localBindingDeclarations(M, scopes);
  const written = writtenGlobals(M);
  if (written.has('loadstring') || written.has('load')) return null;
  for (let j = 0; j + 5 < M.length; j++) {
    budgetTick(budget);
    const t = M[j];
    if (t.t !== 'id' || (t.v !== 'loadstring' && t.v !== 'load')) continue;
    const prev = M[j - 1];
    if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':')) continue;
    if (bindingDeclAt(M, scopes, declarations, t.v, j) !== -1) continue;
    if (!isOp(M[j + 1], '(') || !M[j + 2] || M[j + 2].t !== 'str' || !isOp(M[j + 3], ')')) continue;
    if (!isOp(M[j + 4], '(') || !isOp(M[j + 5], ')')) continue;
    const body = unwrapBodyText(M[j + 2]);
    if (body === null) continue;
    const info = analyseStubBody(body, budget);
    if (!info) continue;
    let end = M[j + 5].e;
    if (isOp(M[j + 6], ';')) end = M[j + 6].e;
    return { start: t.s, end, names: info.names, identityNames: info.identityNames };
  }
  return null;
}

// Nothing outside the block may reach for the names it defines: `v.level` is a
// field, not the global, so only prefix positions count. A nested loadstring
// body is invisible to the token scan, so string literals are read too, and
// dynamic environment access could resolve any of them by name at runtime.
function preludeIsIsolated(prelude, src, budget = cleanBudget()) {
  const names = new Set(prelude.names);
  const inString = new RegExp(`\\b(?:${prelude.names.join('|')})\\b`);
  const head = tokenizeSafe(src.slice(0, prelude.start), budget);
  const tail = tokenizeSafe(src.slice(prelude.end), budget);
  if (!head || !tail) return false; // unreadable around the block: keep it
  const metaIndex = head.some((t) => t.t === 'id' && t.v === '__index')
    || tail.some((t) => t.t === 'id' && t.v === '__index');
  const blocks = (M) => {
    let braces = 0;
    for (let i = 0; i < M.length; i++) {
      budgetTick(budget);
      const t = M[i];
      const prev = M[i - 1];
      const next = M[i + 1];
      if (isOp(t, '{')) braces++;
      else if (isOp(t, '}')) braces--;
      if (t.t === 'id') {
        // A loader or raw environment function reached as a field is still dynamic.
        // Check before the field-name exemption: `_G.loadstring` is not a namespace.
        if (DYNAMIC_ENV_WORDS.has(t.v)) return true;
        if (prev && prev.t === 'op' && (prev.v === '.' || prev.v === ':' || prev.v === '::')) {
          // A metatable __index receiver can resolve a field through the global
          // environment, so `.NAME` is not proof of an unrelated namespace there.
          if (metaIndex && names.has(t.v)) return true;
          continue;
        }
        // `{ level = 3 }` names a field, not the global
        if (braces > 0 && isOp(next, '=') && prev && prev.t === 'op' && ['{', ',', ';'].includes(prev.v)) continue;
        if (names.has(t.v)) return true;
      } else if (t.t === 'str' && inString.test(t.v)) return true;
    }
    return false;
  };
  return !blocks(head) && !blocks(tail);
}

function tokenizeSafe(src, budget = cleanBudget()) {
  try {
    return tokenize(src, budget).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}

function stripStubPrelude(src, budget = cleanBudget()) {
  const prelude = findStubPrelude(src, budget);
  if (!prelude) return { text: src, removed: false, names: [], identityNames: [] };
  if (unsafeInterpolation(src, budget)) return { text: src, removed: false, names: prelude.names, identityNames: prelude.identityNames };
  if (!preludeIsIsolated(prelude, src, budget)) return { text: src, removed: false, names: prelude.names, identityNames: prelude.identityNames };
  let { start, end } = prelude;
  while (start > 0 && (src[start - 1] === ' ' || src[start - 1] === '\t')) start--;
  if (src[end] === '\r') end++;
  if (src[end] === '\n') end++;
  const text = src.slice(0, start) + src.slice(end);
  return { text, removed: true, names: prelude.names, identityNames: prelude.identityNames };
}

// ------------------------------------------------------------------ driver

// Names are gone for good once a script is obfuscated, but one class of them is recoverable
// with certainty: `local P = math` keeps meaning `math` inside the block that declared it, for
// as long as nothing rebinds the letters. A name qualifies only when all five hold:
//   1. the `=` is followed by that name and nothing else - `local debug = require "debug"` binds
//      a module and `local U = unpack or table.unpack` binds whichever of the two exists, so
//      neither is the library (see VALUE_ENDS);
//   2. the local is not already the library's own name - `local type = type` renames nothing, and
//      `local assert, module = assert, module` renames nothing either;
//   3. every spelling of it inside that block is a member access (`P.floor`) or, for a callable
//      global, a direct call (`L(x)`) - a reassignment, a second `local P`, a parameter of the
//      same name or a bare use disqualifies the whole bind;
//   4. the library name is not a parameter or a `for` control variable in the block that holds
//      the bind - inside `function f(math) … end`, inside the Luau spelling `function f<T>(math)
//      … end`, or inside `function f(x: (number) -> string, math) … end` where the annotation
//      carries parentheses of its own, the word `math` is that parameter, and a bind to it says
//      nothing about the library (see shadowRanges);
//   5. the block is where the proof stops: this rule has no scope table, so scopeEnd rebuilds the
//      region from the block grammar, and `function f() local P = math end print(P.floor(1))`
//      reads a global `P` that the note says nothing about.
// Reads that count have to sit inside that region, and at least one has to exist. The library
// itself also has to be untouched: `math = {}`, `P.floor = nil`, `_G.math = {}` and
// `rawset(_G, "math", f)` all say the same thing about `math`, and this rule reads every one of
// them (see writtenGlobals). This never rewrites the code; it only tells the reader what the
// single letters stand for, and only while the text alone proves it.
const ALIAS_LIBS = new Set(['math', 'table', 'string', 'os', 'io', 'bit32', 'utf8', 'coroutine', 'debug', 'game', 'workspace', 'shares']);
const ALIAS_FUNCS = new Set(['setmetatable', 'getmetatable', 'tonumber', 'tostring', 'type', 'pcall', 'xpcall', 'rawget', 'rawset', 'rawlen', 'select', 'unpack', 'require', 'print', 'warn', 'assert', 'error', 'next', 'ipairs', 'pairs', 'loadstring', 'load']);

// A local's value is followed by whatever starts the next statement, by a comma between two
// values of the same declaration, or by something that continues the expression - and only the
// first two mean "this is the library's own name". Everything else continues the value (`local
// debug = require "debug"`, `local U = unpack or table.unpack`, `local n = tonumber(2)`) and a
// bind whose value is an expression does not name the library, however the call site looks later.
//
// Block terminators (`end`, `else`, `elseif`, `until`) and the closers `)`/`]`/`}` are
// deliberately absent: past one of those the declaration is out of scope (see scopeEnd), so no
// read can be counted and the bind is refused either way. Listing them would be an accept-branch
// no test can reach. `do` is in the list because a `do ... end` block is a statement, not a
// terminator, and the declaration outlives it.
const VALUE_ENDS = new Set([',', ';', 'local', 'if', 'while', 'for', 'repeat', 'return', 'function',
  'do']);
function valueEnds(M, idx) {
  const t = M[idx];
  if (!t) return false; // a value at the end of the file has nothing left that could read it
  if (t.t === 'id') return true; // Lua has no way to continue `= math` with a name
  if (t.t !== 'kw' && t.t !== 'op') return false; // num/str literal: it is a call argument
  return VALUE_ENDS.has(t.v);
}

// Where the block that declares the name ends, as an index one past its last visible token. This
// rule has no scope table, so the region is rebuilt from the block grammar: `do`, `then`,
// `function` and `repeat` open a block, `end` and `until` close one, and `else`/`elseif` end the
// branch a local lives in without closing the enclosing `if`. A spelling past that boundary is a
// different binding (an outer local, or the global), so it proves nothing about this one:
// `function f() local P = math end print(P.floor(1))` reads a global `P`, not the library.
function scopeEnd(M, from) {
  let depth = 0;
  for (let q = from; q < M.length; q++) {
    const t = M[q];
    if (t.t !== 'kw') continue;
    if (t.v === 'do' || t.v === 'then' || t.v === 'function' || t.v === 'repeat') depth++;
    else if (t.v === 'end' || t.v === 'until') { if (depth === 0) return q; depth--; }
    else if (t.v === 'else' || t.v === 'elseif') { if (depth === 0) return q; depth--; }
  }
  return M.length;
}

// Which names a parameter list or a `for` control variable shadows, and how far that shadow
// reaches: inside `function f(math) … end` the word `math` is that parameter, so a bind to it in
// the same block is not a bind to the library, while the identical bind after that `end` still
// is. The range is the block itself, found with the same walk scopeEnd uses, started just past
// the token that opens it (the `)` of the parameter list, the `do` of a loop) so the header's own
// closer is the one that ends the shadow.
// A header whose closer never appears (`function f(math` at the end of a truncated file), or whose
// brackets never come back to the header's own level, has no
// range at all, and a bind inside it cannot be told from a bind outside it, so the answer there is
// `null`: not "no shadows", which would let the bind through, but "nothing in this file is
// knowable", which the caller reads as no claim. That is the safe direction - a header that does
// not close is not something Luau accepts either, so the only files this touches are ones no
// restored output would have shipped.
function shadowRanges(M) {
  const out = [];
  for (let p = 0; p < M.length; p++) {
    if (M[p].t !== 'kw') continue;
    let q = p + 1;
    const names = [];
    let body; // the first token of the block these names are visible in
    if (M[p].v === 'function') {
      while (M[q] && M[q].t === 'id' && (isOp(M[q + 1], '.') || isOp(M[q + 1], ':'))) q += 2;
      if (M[q] && M[q].t === 'id') q++; // `function f(`, `function t:m(`
      // Luau puts a type-parameter list between the name and the parameter list: in
      // `function f<T>(math) … end` the word `math` is still that parameter, so skipping the
      // `<…>` group is what lets the shadow below be recorded at all.
      if (isOp(M[q], '<')) {
        for (; M[q] && !isOp(M[q], '>'); q++) {}
        if (M[q]) q++;
      }
      if (!isOp(M[q], '(')) return null; // `function` with no parameter list is a torn-off header
      // A Luau annotation brings its own parentheses - `x: (number) -> string`, `typeof(y)`,
      // `x: (a: number, b: string) -> boolean` - and the parameter list does not end at the first
      // `)` inside one. Ending it there drops every name written after the annotation, which is the
      // parameter that shadows the library: `function f(x: (number) -> string, math)` then reports
      // `local P = math` for the word that is that parameter. Only depth 0 is the header's own list,
      // and a list whose own `)` never arrives is a header this scan cannot place.
      let depth = 0;
      for (q++; M[q]; q++) {
        if (isOp(M[q], '(')) depth++;
        else if (isOp(M[q], ')')) {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && M[q].t === 'id' && (isOp(M[q - 1], '(') || isOp(M[q - 1], ','))) names.push(M[q].v);
      }
      if (!M[q]) return null;
      body = q + 1;
      p = q;
    } else if (M[p].v === 'for') {
      for (; M[q] && !isOp(M[q], '=') && !isKw(M[q], 'in'); q++) {
        if (M[q].t === 'id' && (q === p + 1 || isOp(M[q - 1], ','))) names.push(M[q].v);
      }
      // the two expressions a loop carries only read their names, and one of them can wrap a
      // function with a `while … do` of its own: `for i = 1, (function() while true do break end
      // end)() do`. The loop's `do` is the first one at depth 0; an inner one starts the body inside
      // that expression, where the control variable was never bound.
      let d = q, open = 0;
      for (; M[d]; d++) {
        if (isOp(M[d], '(')) open++;
        else if (isOp(M[d], ')')) { if (open > 0) open--; }
        else if (open === 0 && isKw(M[d], 'do')) break;
      }
      if (!M[d]) return null; // a `for` with no `do` never opened a block
      body = d + 1;
    } else continue;
    const to = scopeEnd(M, body);
    for (const name of names) out.push({ name, from: p, to });
  }
  return out;
}

// where the member chain that starts at M[p] (an id token) ends, or -1 when that chain is not
// the left side of an assignment: `math.floor = f` and `math["floor"] = f` end on the `=`,
// while `math.floor(1)` and `math == nil` do not.
function assignEnd(M, p) {
  let q = p + 1;
  for (;;) {
    if ((isOp(M[q], '.') || isOp(M[q], ':')) && M[q + 1] && M[q + 1].t === 'id') { q += 2; continue; }
    if (isOp(M[q], '[') && M[q + 1] && M[q + 1].t === 'str' && isOp(M[q + 2], ']')) { q += 3; continue; }
    break;
  }
  return isOp(M[q], '=') ? q : -1;
}

const unquote = (s) => (typeof s === 'string' ? s.replace(/^(['"])([\s\S]*)\1$/, '$2') : '');

// Which globals the file writes itself. src/alias.js answers this with the parser, which can
// resolve each write to the declaration it reaches; this rule only has the token stream, so it
// reads the shapes: `math = {}`, `math.floor = f`, `math["floor"] = f`, `function bit32.bxor()
// end`, `function tostring(v) end`, the same writes through the environment table (`_G.math =
// {}`, `_G["math"] = f`, `rawset(_G, "math", f)`), and `rawset(string, "char", f)`. Anything on
// this list may not be claimed as an alias, and a name the rule cannot resolve simply lands on
// the list: over-eager is the right direction for a fallback, which must never say more than the
// proof does.
function writtenGlobals(M) {
  const out = new Set();
  for (let p = 0; p < M.length; p++) {
    if (M[p].t !== 'id') continue;
    const v = M[p].v;
    if (v === 'rawset' && isOp(M[p + 1], '(') && M[p + 2] && M[p + 2].t === 'id'
      && isOp(M[p + 3], ',') && M[p + 4] && M[p + 4].t === 'str') {
      out.add(M[p + 2].v === '_G' ? unquote(M[p + 4].v) : M[p + 2].v);
      continue;
    }
    // `function bit32.bxor() end` and `function tostring(v) end` are writes in statement form
    if (isKw(M[p - 1], 'function')) { out.add(v); continue; }
    // a numeric loop's control variable is a fresh local, not the global it is named after: the
    // `=` in `for math = 1, 10 do` belongs to the loop, and reading it as a write of `math` would
    // refuse every `math` claim in the file. The generic spelling (`for math in f() do`) carries no
    // `=` at all, and shadowRanges is what keeps either name from being read as the library inside
    // its own block.
    if (isKw(M[p - 1], 'for')) continue;
    if (assignEnd(M, p) < 0) continue;
    if (v !== '_G') { out.add(v); continue; }
    // a write through the environment table names the global by the key it spells
    if (M[p + 2] && (M[p + 2].t === 'id' || M[p + 2].t === 'str')) out.add(unquote(M[p + 2].v));
  }
  return out;
}

function aliasMap(src, opts = {}) {
  const deadlineAt = opts.deadlineAt !== undefined ? opts.deadlineAt
    : opts.deadlineMs !== undefined ? Date.now() + Math.max(0, opts.deadlineMs) : 0;
  const budget = cleanBudget({ deadlineAt });
  let M;
  try { M = tokenize(src, budget).filter((x) => x.t !== 'ws' && x.t !== 'cmt'); }
  catch (e) { if (e instanceof ParseError || e instanceof BudgetError) return []; throw e; }
  // One lexical index replaces repeated header/suffix walks. Nested functions
  // otherwise make this annotation-only fallback quadratic on hostile input.
  const scopes = xorScopeInfo(M, null);
  if (!scopes) return [];
  const written = writtenGlobals(M);
  const found = [];
  try {
  const occurrences = new Map();
  for (let p = 0; p < M.length; p++) {
    budgetTick(budget);
    if (M[p].t !== 'id') continue;
    if (!occurrences.has(M[p].v)) occurrences.set(M[p].v, []);
    occurrences.get(M[p].v).push(p);
  }
  for (let i = 0; i < M.length; i++) {
    budgetTick(budget);
    if (!isKw(M[i], 'local')) continue;
    const names = [];
    let k = i + 1;
    while (k < M.length && M[k].t === 'id') {
      names.push(M[k].v);
      if (isOp(M[k + 1], ',')) { k += 2; continue; }
      break;
    }
    if (!names.length || !isOp(M[k + 1], '=')) { i = k; continue; }
    const vals = [];
    let j = k + 2;
    while (j < M.length && M[j].t === 'id') {
      vals.push(M[j].v);
      if (isOp(M[j + 1], ',')) { j += 2; continue; }
      break;
    }
    if (vals.length !== names.length) { i = j; continue; }
    // the bound value has to be the library's own name with nothing continuing it, and the block
    // it was declared in says how far the readers of these names can be
    const bare = names.every((_, n) => valueEnds(M, k + 3 + 2 * n));
    if (!bare) { i = j; continue; }
    const visibleTo = xorLocalScopeEnd(scopes, j + 1);
    if (visibleTo < 0) return [];
    names.forEach((alias, n) => {
      const lib = vals[n];
      const isLib = ALIAS_LIBS.has(lib) || ALIAS_FUNCS.has(lib);
      if (!isLib || alias === lib || names.indexOf(alias) !== n) return;
      // the name is only the library while the file has not rewritten it (or shadowed it with
      // a local of that name, which this same scan reads as a write): that is what refuses the
      // single-name `local type = type`, whose `=` sits right after the name, while the
      // comparison above is the only guard for the multi-name form, where the write scan sees a
      // comma instead of an `=` after all but the last name (`local assert, type = assert, type`)
      if (written.has(lib)) return;
      // a parameter or loop variable of that name owns the word inside its own block
      if ((scopes.shadows.get(lib) || []).some((h) => h.from < j && j < h.to)) return;
      const callLib = ALIAS_FUNCS.has(lib);
      let ok = true;
      let reads = 0; // a name nothing in the file ever reads is not information about the file
      // nothing past the declaring block is this binding any more, so it can neither prove the
      // name nor break it: `function f() local P = math print(P.floor(1)) end print(P.floor(2))`
      // has one in-scope read and one read of a global `P` the note says nothing about
      for (const p of occurrences.get(alias) || []) {
        budgetTick(budget);
        if (p >= visibleTo) break;
        if (M[p].t !== 'id' || M[p].v !== alias) continue;
        if (p >= i && p <= j) continue; // the declaration itself
        const next = M[p + 1];
        const prev = M[p - 1];
        if (prev && (isOp(prev, '.') || isOp(prev, ':'))) continue; // someone else's field
        if (!next) { ok = false; break; }
        // the file defining this name, or writing a field of it, means it stopped being the
        // library: `function P() end`, `function P.char() end`, `P.floor = 1`, `P["floor"] = 1`
        if (isKw(prev, 'function')) { ok = false; break; }
        if (assignEnd(M, p) >= 0) { ok = false; break; }
        // a read *above* the declaration is a different binding - the global, or an outer local -
        // so it proves nothing about this one and does not count: `local type = type` inside a
        // `do` block whose only earlier spelling is line 121's call of the global is not a rename
        const after = p > j;
        if (isOp(next, '.') || isOp(next, ':')) { if (after) reads++; continue; }
        if (callLib && isOp(next, '(')) { if (after) reads++; continue; }
        ok = false;
      }
      if (ok && reads) found.push({ alias, lib });
    });
    i = j;
  }
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    return [];
  }
  return found;
}

function clean(src, opts = {}) {
  const maxIterations = Math.max(1, opts.maxIterations || 8);
  const stats = { folded: 0, dispatcher_folds: 0, simplified: 0, semicolons: 0, deadRemoved: 0, unwrapped: 0, arrays: 0, macroBlocks: 0, iterations: 0, changed: false, markers: [], stopped: null, bloatDropped: 0 };
  const deadlineAt = opts.deadlineAt !== undefined ? opts.deadlineAt
    : opts.deadlineMs !== undefined ? Date.now() + Math.max(0, opts.deadlineMs) : 0;
  const budget = cleanBudget({ maxBytes: opts.maxBytes, maxTokens: opts.maxTokens,
    maxEdits: opts.maxEdits, maxDepth: opts.maxDepth, deadlineAt });
  const refused = (reason = 'budget') => ({ text: src, stats: { ...stats, folded: 0, simplified: 0,
    semicolons: 0, deadRemoved: 0, unwrapped: 0, arrays: 0, macroBlocks: 0,
    iterations: 0, changed: false, stopped: reason, bloatDropped: 0, total: 0,
    markers: markers(src) } });
  try {
    if (unsafeInterpolation(src, budget)) return refused('interpolation');
    let text = src;
    // Junk code is designed to make a cleanup loop forever or balloon the file: a 4 MB
    // "recovery" is not a recovery. Both are refused here, and the run says which one bit.
    const growLimit = opts.maxGrowth !== undefined ? src.length + opts.maxGrowth : Math.round(src.length * 1.02) + 4096;
    // The marker prelude defines the identity macros, but it lives inside a string,
    // so constCallPass cannot see it: hand the names over explicitly.
    const prelude = findStubPrelude(src, budget);
    const identityNames = new Set(opts.identityNames || []);
    if (prelude) for (const n of prelude.identityNames) identityNames.add(n);
    for (let i = 0; i < maxIterations; i++) {
      budgetTick(budget, true);
      const before = text;
      const step = (fn) => {
        const prev = text;
        const r = fn(prev, budget);
        if (r.stats && r.stats.stopped === 'budget') throw new BudgetError('cleanup pass budget exceeded');
        if (r.text.length > growLimit) {
          stats.bloatDropped++;
          stats.stopped = stats.stopped || 'bloat';
          return { stats: {}, text: prev, grew: true };
        }
        text = r.text;
        return r;
      };
      let x = step((t) => xorDecoderPass(t, budget));
      stats.folded += x.stats.folded || 0;
      stats.dispatcher_folds += x.stats.dispatcher_folds || 0;
      let c = step((t) => constCallPass(t, identityNames, budget, prelude));
      stats.folded += c.stats.folded || 0;
      const arr = step((t) => constantArrayPass(t, budget));
      stats.folded += arr.stats.folded || 0; stats.arrays += arr.stats.arrays || 0;
      let a = step((t) => localPass(t, budget));
      stats.folded += a.stats.folded || 0; stats.simplified += a.stats.simplified || 0; stats.semicolons += a.stats.semicolons || 0;
      let b = step((t) => structuralPass(t, budget));
      stats.deadRemoved += b.stats.deadRemoved || 0; stats.unwrapped += b.stats.unwrapped || 0;
      stats.iterations = i + 1;
      if (text === before) break;
      if (budget.deadline && Date.now() >= budget.deadline) checkDeadline(budget);
    }
    if (!opts.noMacros) {
      const stripped = stripStubPrelude(text, budget);
      if (stripped.removed) { text = stripped.text; stats.macroBlocks = 1; }
    }
    stats.markers = markers(src);
    stats.changed = text !== src;
    stats.total = stats.folded + stats.simplified + stats.semicolons + stats.deadRemoved + stats.unwrapped + stats.macroBlocks;
    return { text, stats };
  } catch (e) {
    if (!(e instanceof BudgetError) && !(e instanceof RangeError)) throw e;
    return refused();
  }
}

module.exports = { clean, localPass, selfAssignmentPass, structuralPass, constCallPass, xorDecoderPass, constantArrayPass, identityStubNames, findStubPrelude, stripStubPrelude, analyseStubBody, tokenize, aliasMap, numValue, ParseError, BudgetError };

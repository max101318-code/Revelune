'use strict';
// Whitespace-only Lua formatter. It only ever ADDS line breaks/indent at token boundaries
// (never removes the separation between two tokens), so the program's meaning cannot change.

const { eolAt, isEol } = require('./eol');

const OPERATOR_BEFORE = new Set(['=', ',', '(', '{', '[', 'and', 'or', 'not', '..', '+', '-', '*', '/', '%', '^', '==', '~=', '<', '>', '<=', '>=', '#', ':', '.', 'in', 'return', 'local']);

// A value-final token followed by a plain identifier can only be two statements
// in Lua (`loadstring(response) assert(chunk, v2)`), so the formatter puts the
// second one on its own line. Most keywords are deliberately not triggers: `if` and
// `function` are expressions in Luau, and the existing break rule already covers
// the statement-starting ones.
const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'if', 'then', 'else', 'elseif', 'end', 'for', 'while', 'do', 'repeat', 'until', 'return', 'local', 'function', 'break', 'continue', 'goto', 'nil', 'true', 'false']);
// Luau's contextual keywords are ordinary identifiers everywhere else, and each one is
// followed by the name it declares (`type Foo =`, `export type Bar =`). So they may END a
// statement but never START one - i.e. they trigger a break, but never take one.
const CONTEXTUAL = new Set(['type', 'export', 'declare']);
// These few are never part of an expression, so after a value they start a statement.
const AFTER_VALUE = new Set(['return', 'break', 'continue', 'goto']);
const CONTINUE_AFTER = new Set(['end', 'break', 'continue']);

function endsValue(tok) {
  if (!tok) return false;
  if (tok.kind === 'num' || tok.kind === 'str') return true;
  if (tok.kind === 'op') return tok.t === ')' || tok.t === ']' || tok.t === '}';
  return tok.kind === 'word' && CONTINUE_AFTER.has(tok.t);
}

// Removing the space between two tokens is only safe when the pair cannot lex as one
// token: `t[ [[x]] ]` glued to `t[[[x]]]` is an index by `[x]` becoming a long string.
// Every one of these is a two-character operator the lexer would prefer.
function merges(a, b) {
  if (!a || !b) return false;
  const la = a[a.length - 1], lb = b[0];
  if (la === '[' && (lb === '[' || lb === '=')) return true;
  if (la === '-' && lb === '-') return true;
  if (la === '/' && lb === '/') return true;
  if (la === '.' && lb === '.') return true;
  // `.`+`=` is the tail of `..=` and `<`/`>`+ the same char is a Lua 5.3 shift: gluing two
  // operator tokens that the source kept apart would write an operator the program never had.
  if (la === '.' && lb === '=') return true;
  if (la === '<' && lb === '<') return true;
  if (la === '>' && lb === '>') return true;
  if (la === '=' && lb === '=') return true;
  if (la === '<' && (lb === '=' || lb === '>')) return true;
  if (la === '>' && lb === '=') return true;
  if (la === '~' && lb === '=') return true;
  return false;
}

// The three word-like patterns are sticky (/y) rather than run against a slice of a fixed
// length: a 100-digit constant (Lua's own literals.lua) or a 200-character name (a padded
// obfuscator identifier) is ONE token, and a window that cut it in half handed every layout
// rule a pair of tokens the source never contained - the same class of mistake as the `0b10`
// one, only found by running the lexer over the whole corpus instead of over fixtures.
const RE_WORD = /[A-Za-z_]\w*/y;
// the whitespace Lua itself recognises - deliberately not /\s/, which also matches
// non-ASCII spaces a Lua reader would treat as string content
const LUASPACE = /[ \t\r\n\v\f]/;
// The pipeline hands this formatter a LATIN1 view of the file's bytes, so a Chinese character is
// two or three separate code units each >= 0x80 here. Neither Lua nor Luau ever splits them: Lua
// 5.4's lexer calls any byte with the high bit set a name character, and Luau rejects the whole
// identifier. Reading each byte as its own operator token let the layout rules push a SPACE
// BETWEEN THE BYTES of one character (`本` = e6 9c ac came out e6 20 9c 20 ac), and the whitespace
// skip below used /\s/, which matches U+00A0, so the A0 of 丠 (e4 b8 a0) was DROPPED outright.
// Both changed bytes the file held outside any literal, and the conservation gate could not see
// it because it re-tokenizes with THIS lexer, which ignores whitespace on both sides. One opaque
// token per maximal run is what keeps every such byte where the source had it.
const RE_HIGH = /[\u0080-\uFFFF]+/y;
// Mirrors src/astclean.js's numeral scan exactly, INCLUDING the incomplete forms: a file
// truncated in the middle of a constant (`local x = 0x`, `1e+`) is one number to Lua's own
// lexer, so it has to be one token here too. With the strict pattern `0x` scanned as `0` + `x`
// and `1e+` as `1` + `e` + `+`, and the layout pass put a line break between the pieces -
// `local v = 1\ne + print(v)` - while the conservation gate, which uses THIS lexer on both
// sides, reported everything identical.
const RE_NUM = /(?:0[xX][0-9a-fA-F._]*(?:[pP][+-]?\d*)?|0[bB][01_]+|\d[\d_]*\.?\d*(?:[eE][+-]?\d*)?|\.\d+(?:[eE][+-]?\d*)?)/y;
// Longest-first, and the Luau compound assignments have to win over the plain operator they
// start with: `x ..= y` read as `..` + `=` becomes `.. = y`, a syntax error once a break is
// inserted between the two halves. `<<`/`>>` are Lua 5.3 shifts; src/astclean.js already
// reads all of these as single tokens, and the two lexers disagreeing is the bug.
const RE_OP = /(?:\.\.\.|\.\.=|\/\/=|==|~=|<=|>=|<<|>>|\.\.|\/\/|\+=|-=|\*=|\/=|%=|\^=|::|->)/y;

// How many bytes the escape starting at j covers. Lua reads `\` + a physical line break as ONE
// escape, and on a Windows file that break is a CRLF pair: stepping over just the `\r` left the
// `\n` to be read as the raw newline that ends a short string, so everything after it on that
// line was re-lexed as code and the literal this formatter wrote back was not the one the file
// had (measured on a CRLF corpus file: `[10]="\<CRLF>"` came out `[10]="\<CR> "`).
function escLen(src, j) {
  return src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2;
}

// End of a short string starting at i (quote char c): the index just past its closing quote,
// or the index it had to stop at (a raw newline, or the end of the file) when there is none.
function scanShort(src, i, c) {
  const n = src.length;
  let j = i + 1;
  while (j < n && src[j] !== c) {
    if (src[j] === '\\') {
      // Lua 5.4's `\z` swallows every whitespace after it, newlines included, so
      // `"...%d\z\n   tail"` is ONE literal spread over lines; honouring it is the only
      // reason a multi-line string stays intact here.
      if (src[j + 1] === 'z') {
        j += 2;
        while (j < n && LUASPACE.test(src[j])) j++;
        continue;
      }
      j += escLen(src, j);    // any other escape, `\` + a literal newline included
      continue;
    }
    // An unterminated quote is not a licence to read the rest of the file as its body:
    // Lua ends a literal string at a raw newline, and src/astclean.js refuses it there.
    // Swallowing the tail also made layout non-idempotent, because the newline this
    // formatter appends landed INSIDE the token and every pass grew the file.
    if (isEol(src, j)) return j;
    j++;
  }
  return j < n ? j + 1 : j;
}

// Luau's interpolated string: `text {expr} text`. The braces hold real Lua source, which can
// open another literal - even another interpolated string - so they have to be matched and the
// literals inside them skipped. Reading the body as tokens instead is what let the layout rules
// push line breaks and spaces into `a {b}` and hand back a DIFFERENT string than the file
// contained; the parse gate cannot see that corruption because the mangled text still parses.
function scanInterp(src, i) {
  const n = src.length;
  let j = i + 1, depth = 0;
  while (j < n) {
    const c = src[j];
    if (c === '\\') { j += escLen(src, j); continue; }
    // A doubled brace is not Luau syntax (measured: `a {{b}} c` is rejected by `luau-ast`), so
    // skipping the pair only keeps this scan bounded on a file the gate has already refused.
    // src/astclean.js reads it the same way - two lexers disagreeing about one source is how a
    // later pass ends up handed a grouping the file never had.
    if (depth === 0 && (c === '{' || c === '}') && src[j + 1] === c) { j += 2; continue; }
    if (c === '{') { depth++; j++; continue; }
    if (c === '}') { if (depth === 0) return -1; depth--; j++; continue; }
    if (depth === 0 && c === '`') return j + 1;
    if (depth > 0) {
      if (c === '-' && src[j + 1] === '-') {
        j += 2;
        const long = /^\[(=*)\[/.exec(src.slice(j, j + 32));
        if (long) {
          const close = ']' + long[1] + ']';
          const end = src.indexOf(close, j + long[0].length);
          j = end < 0 ? n : end + close.length;
          continue;
        }
        while (j < n && !isEol(src, j)) j++;
        continue;
      }
      const e = scanLiteral(src, j);
      if (e > j) { j = e; continue; }
    }
    j++;
  }
  return -1;
}

// One literal of any kind at i: the index just past it, or -1 when i does not start one.
function scanLiteral(src, i) {
  const c = src[i];
  if (c === '"' || c === "'") return scanShort(src, i, c);
  if (c === '`') return scanInterp(src, i);
  if (c === '[') {
    const m = /^\[(=*)\[/.exec(src.slice(i, i + 20));
    if (!m) return -1;                                  // an index bracket, not a long string
    const close = src.indexOf(']' + m[1] + ']', i + m[0].length);
    return close < 0 ? src.length : close + m[1].length + 2;
  }
  return -1;
}

function tokenize(src) {
  const toks = []; let i = 0; const n = src.length;
  const at = (re) => { re.lastIndex = i; const m = re.exec(src); return m ? m[0] : null; };
  // A file may start with a shebang (`#!/usr/bin/env lua`), and Lua, Luau and `luau-ast` all
  // skip that first line. Read as operators and names instead, the layout rules broke it in the
  // middle and moved `lua` onto line two - where it is a statement, so the delivered file no
  // longer parses. One token, kept verbatim on its own line.
  if (src.startsWith('#!')) {
    let e = eolAt(src, 0);
    e = e < 0 ? n : e;
    toks.push({ t: src.slice(0, e), kind: 'shebang' });
    i = e;
  }
  while (i < n) {
    const c = src[i];
    if (LUASPACE.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') {
      const m = /^--\[(=*)\[/.exec(src.slice(i, i + 20));
      let e, open = false;
      if (m) {
        const close = src.indexOf(']' + m[1] + ']', i);
        open = close < 0;                       // the file ends inside the comment
        e = open ? n : close + m[1].length + 2;
      } else { e = eolAt(src, i); if (e < 0) e = n; }
      toks.push({ t: src.slice(i, e), kind: m ? 'bcomment' : 'lcomment', open }); i = e; continue;
    }
    if (c === '"' || c === "'") {
      const e = scanShort(src, i, c);
      const closed = e > i + 1 && src[e - 1] === c;
      // running to the last byte WITHOUT a closing quote is the one case where the newline this
      // formatter appends would land inside the literal, so the token says `open` and layout
      // leaves the file ending exactly where the source did
      toks.push({ t: src.slice(i, e), kind: 'str', open: !closed && e >= n }); i = e; continue;
    }
    if (c === '`') {
      const e = scanInterp(src, i);
      // A backtick whose partner never comes is not something this formatter can lay out, and
      // Luau rejects it anyway: keep the rest of the line as one token, as the branch above does
      // for a quote that never closes.
      const nl = eolAt(src, i);
      const end = e >= 0 ? e : (nl < 0 ? n : nl);
      toks.push({ t: src.slice(i, end), kind: 'str', open: e < 0 && end >= n }); i = end; continue;
    }
    if (c === '[') {
      const m = /^\[(=*)\[/.exec(src.slice(i, i + 20));
      if (m) {
        const close = src.indexOf(']' + m[1] + ']', i);
        const open = close < 0;
        const e = open ? n : close + m[1].length + 2;
        toks.push({ t: src.slice(i, e), kind: 'str', open }); i = e; continue;
      }
    }
    let m = at(RE_HIGH);
    if (m) { toks.push({ t: m, kind: 'word' }); i += m.length; continue; }
    m = at(RE_WORD);
    if (m) { toks.push({ t: m, kind: 'word' }); i += m.length; continue; }
    // Hex must also cover the float form (`0x.8p2`, `0x1p-4`): src/astclean.js already scans it
    // as one number, and a beautifier that reads `0x.8p2` as `0` + `x` + `.8` + `p2` inserts
    // line breaks between the pieces - a syntax error in the file handed back to the user.
    // The dot only binds when a hex digit follows it, so `0xFF .. y` keeps its concat operator.
    m = at(RE_NUM);
    if (m) { toks.push({ t: m, kind: 'num' }); i += m.length; continue; }
    m = at(RE_OP);
    const op = m || c; toks.push({ t: op, kind: 'op' }); i += op.length;
  }
  return toks;
}

function format(src, { indent = '  ', maxDepth = 30 } = {}) {
  const toks = tokenize(src);
  const out = []; let depth = 0, line = '', atStart = true, parenFn = -1, tightTo = -1; const parenStack = []; const stack = [];
  // `line.trim()` was the old emptiness test, and JS trim treats U+00A0 - one BYTE of a UTF-8
  // sequence in this byte view - as whitespace: a line whose only content was such a byte was
  // discarded whole, so the formatter deleted a byte the source had (measured on a Luau bytecode
  // blob fed in by mistake: 23 non-ASCII spaces in, 22 out). Nothing but `put` ever writes to
  // `line`, so "a token landed here" is the exact condition, and it is identical to the old test
  // for every ASCII source.
  const flush = () => { if (!atStart) out.push(line); line = ''; atStart = true; };
  const pad = () => indent.repeat(Math.min(depth, maxDepth));
  const put = (t, spaceBefore) => { if (atStart) { line = pad() + t; atStart = false; } else line += (spaceBefore ? ' ' : '') + t; };
  let prev = null;
  for (let k = 0; k < toks.length; k++) {
    const { t, kind } = toks[k]; const w = kind === 'word' ? t : null;
    if (kind === 'lcomment') { put(t, true); flush(); prev = t; continue; }
    // a shebang is not code and not a comment either - it is a line the reader skips - so it
    // goes out exactly as it came in, on the first line, and nothing is ever appended to it.
    if (kind === 'shebang') { flush(); out.push(t); line = ''; atStart = true; prev = t; continue; }
    // line breaks / dedents that happen BEFORE the token
    if (w === 'end' || w === 'until') { flush(); depth = Math.max(0, depth - 1); }
    else if (w === 'else' || w === 'elseif') { flush(); depth = Math.max(0, depth - 1); }
    else if ((w === 'local' || w === 'if' || w === 'for' || w === 'while' || w === 'repeat' || w === 'function') && prev !== null && !OPERATOR_BEFORE.has(prev) && !(w === 'function' && prev === 'local')) {
      if (!(prev === 'then' || prev === 'do' || prev === 'else' || prev === 'repeat' || prev === ';')) flush();
    }
    // A value-final token followed by a plain identifier can only be the start of the
    // next statement, because Lua needs an operator between two expressions.
    const ptok = k > 0 ? toks[k - 1] : null;
    if (kind === 'word' && endsValue(ptok) && (!KEYWORDS.has(t) || AFTER_VALUE.has(t))) flush();
    // Two identifiers in a row are the same case for the shape Lua actually writes without a
    // value: `local tbl` is a complete statement, so a name (or `return`/`break`/`goto`) after
    // it opens the next one. Luau's `type Foo`/`export type Bar` stay together because the
    // contextual keyword on the left declares the name that follows it.
    if (ptok && ptok.kind === 'word' && !KEYWORDS.has(ptok.t) && !CONTEXTUAL.has(ptok.t)
      && kind === 'word' && (!KEYWORDS.has(t) || AFTER_VALUE.has(t))) flush();
    // A Lua 5.4 label is a statement: `::lbl::` never shares a line with what came before.
    const isLabel = t === '::' && toks[k + 1] && toks[k + 1].kind === 'word' && toks[k + 2] && toks[k + 2].t === '::';
    // Luau's `local x <const>` / `<close>` attribute is one unit, not a chained comparison.
    const isAttr = t === '<' && toks[k + 1] && toks[k + 1].kind === 'word'
      && /^(?:const|close)$/.test(toks[k + 1].t) && toks[k + 2] && toks[k + 2].t === '>';
    if (isLabel) flush();
    if (isLabel || isAttr) tightTo = k + 2;
    // table fields each get their own line; `}` returns to the constructor's level
    if (t === '}' && stack[stack.length - 1] === '{') { flush(); stack.pop(); depth = Math.max(0, depth - 1); }
    // space between tokens: keep it tight around brackets/dots, one space otherwise
    const tight = prev === null || ['(', '[', '.', ':', '#'].includes(prev) || [')', ']', ',', ';', '.', ':'].includes(t);
    let space = !tight;
    if (t === '(' && prev !== null && (/^[A-Za-z_]\w*$/.test(prev) && !['and', 'or', 'not', 'in', 'return', 'then', 'do', 'else', 'until', 'if', 'elseif', 'while', 'local', 'for'].includes(prev) || prev === ')' || prev === ']' || kindOfPrevIsStr(toks, k))) space = false;
    if (t === '[' && prev !== null && (/^[A-Za-z_]\w*$/.test(prev) || prev === ')' || prev === ']')) space = false;
    if (t === '}' && prev === '{') space = false;
    // `a:b()` is a method call and stays tight; `x: number` is a Luau type annotation
    // and reads better with the space it was written with.
    if (prev === ':' && kind === 'word') { const nx = toks[k + 1]; if (!(nx && nx.t === '(')) space = true; }
    // the two tokens following a label or attribute opener belong to it (`::lbl::`, `<const>`)
    if (k <= tightTo && k > tightTo - 2) space = false;
    if (!space && merges(prev, t)) space = true;
    put(t, space);
    // after-token breaks
    if (w === 'then' || w === 'do' || w === 'repeat') { depth++; flush(); }
    else if (w === 'else') { depth++; flush(); }
    else if (t === ';') { flush(); }
    else if (t === '::' && k === tightTo) { flush(); }
    else if (w === 'function') { parenFn = 1; }
    else if (t === '{') { if (toks[k + 1] && toks[k + 1].t !== '}') { stack.push('{'); depth++; flush(); } }
    else if (t === '(' ) { stack.push('('); parenStack.push(parenFn === 1); parenFn = 0; }
    else if (t === ')') { if (stack[stack.length - 1] === '(') stack.pop(); const fnParams = parenStack.pop(); if (fnParams) { depth++; flush(); } }
    else if (t === '[') { stack.push('['); }
    else if (t === ']') { if (stack[stack.length - 1] === '[') stack.pop(); }
    else if (t === ',' && stack[stack.length - 1] === '{') { flush(); }
    else if (parenFn === 1 && kind !== 'word' && t !== '.' && t !== ':') { parenFn = 0; }
    prev = t;
  }
  flush();
  // An open literal is the file's last byte: appending the usual newline would put it INSIDE
  // that token, so the next pass would read a different (longer) literal, the layout would not
  // be idempotent, and every run would grow the file by one more byte.
  const openTail = toks.length > 0 && toks[toks.length - 1].open === true;
  return out.join('\n') + (openTail ? '' : '\n');
}
function kindOfPrevIsStr(toks, k) { return k > 0 && toks[k - 1].kind === 'str'; }

module.exports = { format, tokenize, merges };

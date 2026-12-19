'use strict';
// Static recovery for the LuaXen AST shell (bytexenon/LuaXen, src/Obfuscator/AST). Nothing is
// executed: the generator hides every constant behind a one-use metatable proxy and splits every
// string into a list of triples, and both the proxy and its operands sit in the same expression,
// so the value is arithmetic the file already carries.
//
// The two shapes, exactly as the generator writes them:
//   setmetatable({},{["__mul"]=function(_,a)local x,y,z=a[1],a[2],a[3]return x*x-y*y+z end})*{A,B,C}
//   setmetatable({},{__concat=function(_,a)local str=""local i=1 while a[i]do
//       local x,y,z=a[i][1],a[i][2],a[i][3]str=str..str.char(x*x-y*y+z)i=i+1 end return str end})..{{a,b,c},...}
// The first is a number, the second a string (`str.char` is `string.char`: Lua 5.1 strings index
// into the string library). The metamethod *name* is picked per proxy and only has to agree with
// the operator it is written against - the real corpus contains `__concat` carrying a numeric body
// and `__div` carrying a string one - so the body, not the name, decides which fold applies.
// The variable names and the arithmetic template are read out of the body instead of assumed, and
// the template is evaluated by the restricted evaluator below - never by `eval`, so a file cannot
// ask this pass to run anything.
//
// Safety contract (same as src/zero_obf.js): a proxy whose body, operator or operand list does not
// match one of the two shapes exactly stays in the text and is counted in `refused`, so no fold
// can change what the program computes. The caller re-parses the result before keeping it.

const LUA_OPS = { '*': '__mul', '/': '__div', '%': '__mod', '^': '__pow', '..': '__concat',
  '+': '__add', '-': '__sub' };
const META_OPEN = /setmetatable\(\s*\{\s*\}\s*,\s*\{/g;

// the shape the dispatcher's luaxen row already keys on, plus the proxy that shell always writes:
// both together are not something a hand-written Lua script spells, and this is what makes the
// static pass safe to attempt at all (measured over the tree's own corpus: W/p670_lx_fp.log)
const SHAPE = [/local\s+state\s*=\s*\d+\s+while\s+0\.\d+\s+do\s+if\s+state\s*==\s*\d+\s+then/,
  /setmetatable\(\s*\{\s*\}\s*,\s*\{\s*\[?\s*["']?__\w+["']?\s*\]?\s*=\s*function\s*\(/];

function matches(src) {
  return SHAPE.every((re) => re.test(src));
}

// contents and end index of the {...} that starts at `i`
function balanced(src, i) {
  let d = 0, inStr = null;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (inStr) { if (c === '\\') j++; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'") { inStr = c; continue; }
    if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return [src.slice(i + 1, j), j + 1]; }
  }
  return null;
}

// split at top-level commas: nested braces, brackets and strings are not split points
function splitTop(body) {
  const out = [];
  let depth = 0, start = 0, inStr = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'") { inStr = c; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map((s) => s.trim()).filter((s) => s.length);
}

const META_KEY = /\[?\s*["']?(__\w+)["']?\s*\]?\s*=/g;

// Index just past the `end` that closes the block starting at the `function` at `from`, or -1.
// Lua's block keywords decide this: function/if/while/for each wait for one `end`, and the `do`
// of a while/for header is part of that header rather than a block of its own. Strings and
// comments are stepped over so a word inside one can never be read as a block.
function matchBlock(text, from) {
  const WORD = /-- [^\n]*\n?|--[^\n]*\n?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\]|\b(function|if|while|for|do|end|repeat|until)\b/g;
  let depth = 0, prev = '', m;
  WORD.lastIndex = from;
  while ((m = WORD.exec(text)) !== null) {
    const w = m[2];
    if (!w) { prev = ''; continue; }
    if (w === 'function' || w === 'if' || w === 'while' || w === 'for') { depth++; prev = w; }
    else if (w === 'do') { if (prev !== 'while' && prev !== 'for') depth++; prev = w; }
    else if (w === 'repeat') { depth++; prev = w; }
    else if (w === 'until') { depth--; prev = w; }
    else if (w === 'end') { depth--; prev = w; }
    if (depth === 0) return WORD.lastIndex;
    if (depth < 0) return -1;
  }
  return -1;
}

// the body of one metamethod, found by name: `function(_,a) ... end`, or null when the key is
// missing or its value is not a function
function metaMethod(body, want) {
  let m;
  META_KEY.lastIndex = 0;
  while ((m = META_KEY.exec(body)) !== null) {
    if (m[1] !== want) continue;
    let i = m.index + m[0].length;
    while (i < body.length && /\s/.test(body[i])) i++;
    if (!body.startsWith('function', i)) return null;
    const end = matchBlock(body, i);
    if (end < 0) return null;
    return body.slice(i, end);
  }
  return null;
}

const TOKEN = /\s*(?:(\d+\.\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|0[xX][0-9a-fA-F]+)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([A-Za-z_]\w*)|(\.\.|\/\/|==|~=|<=|>=|[+\-*%^#()\/<>=]))/y;

function lex(expr) {
  const out = [];
  let i = 0;
  for (;;) {
    while (/\s/.test(expr[i] || '')) i++;
    if (i >= expr.length) return out;
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(expr);
    if (!m) return null;
    out.push(m[1] || m[2] || m[3] || m[4]);
    i = TOKEN.lastIndex;
  }
}

// Lua's % follows the sign of the divisor; JS's follows the dividend
const luaMod = (a, b) => a - Math.floor(a / b) * b;

// byte length of a Lua string literal as the file wrote it. The file is read as latin1, so one
// character is one byte - which is also what Lua 5.1's `#` counts.
function literalBytes(lit) {
  const body = lit.slice(1, -1);
  let n = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') { n++; continue; }
    const c = body[++i];
    if (c === undefined) return NaN;
    if (c >= '0' && c <= '9') { i += 2; n++; continue; }
    n++;
  }
  return n;
}

// A restricted evaluator: numbers, string literals only under `#`, and the variables the caller
// hands in. A call, an index, an unknown name or a mixed string/number operand is a refusal.
function evalExpr(tokens, vars) {
  let i = 0;
  const at = (n) => tokens[n];

  function primary() {
    const t = at(i);
    if (t === undefined) return null;
    if (t === '(') {
      i++;
      const v = expr(1);
      if (v === null || at(i) !== ')') return null;
      i++;
      return v;
    }
    if (t === '#') {
      i++;
      const s = at(i);
      if (s === undefined || !/^["']/.test(s)) return null;
      i++;
      const n = literalBytes(s);
      return Number.isFinite(n) ? { k: 'num', v: n } : null;
    }
    if (/^["']/.test(t)) { i++; return { k: 'str', v: t }; }
    if (/^\d|^\.\d/.test(t)) { i++; return { k: 'num', v: Number(t) }; }
    if (/^[A-Za-z_]/.test(t)) {
      i++;
      return Object.prototype.hasOwnProperty.call(vars, t) ? { k: 'num', v: vars[t] } : null;
    }
    return null;
  }

  function unary() {
    const t = at(i);
    if (t === '-' || t === '+') {
      i++;
      const v = unary();
      if (v === null || v.k !== 'num') return null;
      return { k: 'num', v: t === '-' ? -v.v : v.v };
    }
    return primary();
  }

  function power() {
    let lhs = unary();
    if (lhs === null) return null;
    if (at(i) === '^') {
      if (lhs.k !== 'num') return null;
      i++;
      const rhs = power(); // right associative
      if (rhs === null || rhs.k !== 'num') return null;
      lhs = { k: 'num', v: lhs.v ** rhs.v };
    }
    return lhs;
  }

  const LEVELS = [
    { prec: 7, ops: { '*': (a, b) => a * b, '/': (a, b) => a / b, '%': luaMod, '//': (a, b) => Math.floor(a / b) } },
    { prec: 6, ops: { '+': (a, b) => a + b, '-': (a, b) => a - b } },
  ];

  function expr(minPrec) {
    let lhs = power();
    if (lhs === null) return null;
    for (;;) {
      const t = at(i);
      if (t === '..' && minPrec <= 5) {
        i++;
        const rhs = expr(5); // right associative, and it joins strings only
        if (rhs === null || lhs.k !== 'str' || rhs.k !== 'str') return null;
        lhs = { k: 'str', v: lhs.v.slice(0, -1) + rhs.v.slice(1) };
        continue;
      }
      const level = LEVELS.find((L) => L.prec >= minPrec && L.ops[t]);
      if (!level || lhs.k !== 'num') return lhs;
      i++;
      const rhs = expr(level.prec + 1);
      if (rhs === null || rhs.k !== 'num') return null;
      lhs = { k: 'num', v: level.ops[t](lhs.v, rhs.v) };
    }
  }

  const v = expr(1);
  return v !== null && i === tokens.length ? v : null;
}

function luaString(bytes) {
  let o = '"';
  for (const c of bytes) {
    if (c === 0x22) o += '\\"'; else if (c === 0x5c) o += '\\\\';
    else if (c === 0x0a) o += '\\n'; else if (c === 0x0d) o += '\\r'; else if (c === 0x09) o += '\\t';
    else if (c >= 0x20 && c < 0x7f) o += String.fromCharCode(c);
    else o += '\\' + String(c).padStart(3, '0');
  }
  return o + '"';
}

// a folded value is only written back when Lua reads the written text as the same value
function emitNumber(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (Number.isInteger(v) && Math.abs(v) <= 2 ** 53) return String(v);
  const s = v.toPrecision(17);
  return Number(s) === v ? s : null;
}

// The two bodies below are matched against the text after the keyword `function`, which is what
// `bodyOf()` strips.
const NUMERIC_BODY = /^\s*\(\s*\w+\s*,\s*(\w+)\s*\)\s*local\s+(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*=\s*\1\[1\]\s*,\s*\1\[2\]\s*,\s*\1\[3\]\s*return\s+([\s\S]+?)\s*end\s*$/;
const STRING_BODY = /^\s*\(\s*\w+\s*,\s*(\w+)\s*\)\s*local\s+(\w+)\s*=\s*(["'])\s*\3\s*local\s+(\w+)\s*=\s*1\s*while\s+\1\[\4\]\s*do\s*local\s+(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*=\s*\1\[\4\]\[1\]\s*,\s*\1\[\4\]\[2\]\s*,\s*\1\[\4\]\[3\]\s*\2\s*=\s*\2\.\.\s*\2\.char\(([\s\S]+?)\)\s*\4\s*=\s*\4\+\s*1\s*end\s*return\s+\2\s*end\s*$/;

// `function(_,a) ... end` -> `(_,a) ... end`
function bodyOf(fn) { return fn === null ? null : fn.slice('function'.length); }

// a folded literal has to sit where Lua still accepts it: a bare number or string is not a
// *prefix*, so a call/index/field/method right after the proxy keeps the parentheses the proxy
// itself carried (same rule src/zero_obf.js learned from its own parse gate).
function needsParens(src, after) {
  let k = after;
  while (k < src.length && /[ \t\r\n]/.test(src[k])) k++;
  return /^(?:[({[]|[.:](?!\.))/.test(src.slice(k, k + 2));
}

const NUM_LIST_ARG = /^[-\d.(]/;

// The text a fold writes back, adjusted so the file still lexes: parentheses when the literal sits
// where Lua wants a prefix expression, and a separating space when a bare number runs straight into
// a word or another number - `local s=0for i=...` is a *malformed number*, because the scanner reads
// `0f` as the start of a hex literal.
function place(src, end, literal, isNumber) {
  if (needsParens(src, end)) return `(${literal})`;
  if (isNumber && /^[\w.]/.test(src.slice(end, end + 1))) return `${literal} `;
  return literal;
}

// value of one operand written inside the table, e.g. `40815-#"..."` or `-928111850`
function operandValue(text) {
  if (!NUM_LIST_ARG.test(text)) return null;
  const tokens = lex(text);
  if (tokens === null) return null;
  const v = evalExpr(tokens, {});
  return v && v.k === 'num' ? v.v : null;
}

// ---- constant arithmetic the shell writes in plain view -------------------
// The generator does not hide every number behind a proxy: table items and `for` bounds are
// written as `1715319154%59972` (measured: that is the `10` the source carried). Only whole
// runs of *integer literals* joined by `+ - * % //` are folded, and never `/` or `^` - in Lua
// 5.3+ both turn an integer result into a float, and rewriting `8` for `2^3` would change the
// value's subtype. `#` is allowed only directly on a string literal, which is an integer in
// every dialect. Anything with a name, a call or an index in it is left alone.
const FOLD_OPS = new Set(['+', '-', '*', '%', '//']);
const INT_ONLY = /^\d+$/;

function skipLongBracket(src, i) {
  const lb = /^\[(=*)\[/.exec(src.slice(i, i + 40));
  if (!lb) return -1;
  const close = ']' + lb[1] + ']';
  const end = src.indexOf(close, i + lb[0].length);
  return end < 0 ? src.length : end + close.length;
}

function skipString(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === q) return j + 1;
    if (src[j] === '\n') return -1;
  }
  return -1;
}

// tokens with their span, comments and string bodies stepped over so neither can be read as
// an operator or a number
function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') {
      const lb = /^\[(=*)\[/.exec(src.slice(i + 2, i + 42));
      i = lb ? skipLongBracket(src, i + 2) : src.indexOf('\n', i);
      if (i < 0) return null;
      i++;
      continue;
    }
    if (c === '[') {
      const e = skipLongBracket(src, i);
      if (e > 0) { i = e; continue; }
    }
    if (c === '"' || c === "'") {
      const e = skipString(src, i);
      if (e < 0) return null;
      out.push({ t: src.slice(i, e), s: i, e, k: 'str' });
      i = e;
      continue;
    }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(src);
    if (!m || m.index !== i || m[0].trim() === '') { out.push({ t: c, s: i, e: i + 1, k: 'other' }); i++; continue; }
    const tok = m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    const k = /^\d|^\.\d/.test(tok) ? 'num' : /^[A-Za-z_]/.test(tok) ? 'name'
      : /^["']/.test(tok) ? 'str' : 'op';
    out.push({ t: tok, s: i, e: TOKEN.lastIndex, k });
    i = TOKEN.lastIndex;
  }
  return out;
}

// one foldable run = atom (op atom)*, at least one op, all integer literals
function runAt(tk, n) {
  let i = n;
  const atom = () => {
    if (!tk[i]) return false;
    if (tk[i].k === 'num' && INT_ONLY.test(tk[i].t)) { i++; return true; }
    if (tk[i].k === 'op' && tk[i].t === '#' && tk[i + 1] && tk[i + 1].k === 'str') { i += 2; return true; }
    return false;
  };
  if (!atom()) return null;
  let ops = 0;
  for (;;) {
    const cur = tk[i];
    if (!cur || cur.k !== 'op' || !FOLD_OPS.has(cur.t)) break;
    const save = i;
    i++;
    if (!atom()) { i = save; break; }
    ops++;
  }
  if (!ops) return null;
  // What sits around the run decides whether the literal means the same thing. A run touching
  // another operator is refused: `a - 1+2` folds to `a - 3`, which is not `a - 1 + 2`, and
  // `2^1+2` folded to `2^3` changes the value outright. `not` is refused on the left because Lua
  // parses `not 1+2` as `(not 1)+2`. A word on either side is fine - in Lua that can only be a
  // block keyword (`do`, `then`, `end`), since a literal never sits next to an identifier.
  const before = tk[n - 1];
  if (before && (before.k === 'num' || (before.k === 'name' && before.t === 'not')
    || before.k === 'str' || before.t === ')' || before.t === '}' || FOLD_OPS.has(before.t)
    || before.t === '^' || before.t === '..')) return null;
  const after = tk[i];
  if (after && (after.k === 'num' || after.k === 'str' || FOLD_OPS.has(after.t) || after.t === '^'
    || after.t === '..' || after.t === '#' || after.t === '(' || after.t === '{' || after.t === '['
    || after.t === '.')) return null;
  return [n, i];
}

// The same run evaluated with exact integer arithmetic. A fold is only written back when both
// evaluators agree: the double path is what a Lua 5.1 (all-doubles) file computes, BigInt is what
// Lua 5.3+ integer arithmetic computes, so agreement means the literal is correct in both dialects
// even when an intermediate leaves the 2^53 range the doubles can hold.
function evalInt(tkns) {
  let i = 0;
  const prim = () => {
    const t = tkns[i];
    if (t === undefined) return null;
    if (INT_ONLY.test(t)) { i++; return BigInt(t); }
    if (t === '#') {
      const s = tkns[i + 1];
      if (s === undefined || !/^["']/.test(s)) return null;
      const n = literalBytes(s);
      if (!Number.isInteger(n)) return null;
      i += 2;
      return BigInt(n);
    }
    return null;
  };
  // Lua's `%` follows the sign of the divisor and `//` floors; BigInt `%` truncates toward zero
  const floorMod = (a, b) => {
    const r = a % b;
    return r !== 0n && (r < 0n) !== (b < 0n) ? r + b : r;
  };
  const term = () => {
    let a = prim();
    if (a === null) return null;
    for (;;) {
      const op = tkns[i];
      if (op !== '*' && op !== '%' && op !== '//') return a;
      i++;
      const b = prim();
      if (b === null) return null;
      if (op === '*') a = a * b;
      else {
        if (b === 0n) return null;
        const m = floorMod(a, b);
        a = op === '%' ? m : (a - m) / b;
      }
    }
  };
  let lhs = term();
  if (lhs === null) return null;
  for (;;) {
    const op = tkns[i];
    if (op !== '+' && op !== '-') return lhs;
    i++;
    const rhs = term();
    if (rhs === null) return null;
    lhs = op === '+' ? lhs + rhs : lhs - rhs;
  }
}

// Returns { text, folded, refused }. A run is only written back when both evaluators above agree on
// an integer this emitter can print exactly; a refusal leaves the text untouched.
function foldConstants(src) {
  const tk = tokenize(src);
  if (!tk) return { text: src, folded: 0, refused: 0 };
  const cuts = [];
  let refused = 0;
  for (let n = 0; n < tk.length; n++) {
    const r = runAt(tk, n);
    if (!r) continue;
    const slice = tk.slice(r[0], r[1]).map((x) => x.t);
    const v = evalExpr(slice, {});
    const exact = evalInt(slice);
    // both paths must land on the same value *and* on one a double can hold: `+1` on 2^54 is 2^54
    // to the double evaluator and 2^54+1 to Lua 5.3 integers, and writing either literal would
    // change the number the file computes
    const safe = exact !== null && exact >= -(2n ** 53n) && exact <= 2n ** 53n;
    const written = v && v.k === 'num' && safe && Number(exact) === v.v ? emitNumber(v.v) : null;
    if (written === null) refused++;
    else cuts.push([tk[r[0]].s, tk[r[1] - 1].e, written]);
    n = r[1] - 1;
  }
  let text = '', cursor = 0;
  for (const [s, e, lit] of cuts) {
    text += src.slice(cursor, s) + place(src, e, lit, true);
    cursor = e;
  }
  if (!cuts.length) return { text: src, folded: 0, refused };
  return { text: text + src.slice(cursor), folded: cuts.length, refused };
}

// ---- the flat control flow -------------------------------------------------
// Exactly the generator template, per function:
//   local state = S0 while <nonzero constant> do
//     if state == S0 then state = S1 <body> end ... if state == Sn then <body> end
// Unwrapped only when the chain is provably linear: each block compares the counter to the
// value the previous block assigned, every compared value appears once, the counter is read
// nowhere else inside the block that holds the loop, and the condition is a nonzero number
// literal. A branch, a back edge or a dangling use is a refusal - the text stays as it was.
// The chain is read through `else` arms as well as through sibling blocks: two blocks written
// next to each other and two blocks nested one inside the other compute the same thing, and an
// arm only counts when it is nothing but the next block - the `end`s left at the tail have to be
// exactly the ones the walk descended through.
const STATE_HEAD = /local\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s+while\s+([0-9](?:[0-9]*\.?[0-9]*))\s+do\b/g;
// group 2 is the block word; group 1 is a long bracket's `=` run, so its closer is \1
const BLOCK_WORDS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\b(function|if|while|for|do|end|repeat|until)\b/g;

const escId = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const idUses = (text, id) => {
  const re = new RegExp('\\b' + escId(id) + '\\b', 'g');
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) out.push(m.index);
  return out;
};

// comments and string bodies blanked to spaces, same length, so a word inside one is never
// counted as a use of the counter
function codeOnly(text) {
  const out = text.split('');
  const SKIP = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*/g;
  let m;
  while ((m = SKIP.exec(text)) !== null) for (let i = m.index; i < m.index + m[0].length; i++) out[i] = ' ';
  return out.join('');
}

function repeatEnd(text, from) {
  const re = /\b(repeat|until)\b/g;
  re.lastIndex = from;
  let depth = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m[1] === 'repeat') depth++; else depth--;
    if (depth === 0) return re.lastIndex;
  }
  return -1;
}

// the innermost block holding [from, to) as [start, end), or null at chunk level
function enclosingBlock(text, from, to) {
  let best = null, prev = '', m;
  BLOCK_WORDS.lastIndex = 0;
  while ((m = BLOCK_WORDS.exec(text)) !== null) {
    const w = m[2];
    if (!w) { prev = ''; continue; }
    if (w === 'do' && (prev === 'while' || prev === 'for')) { prev = w; continue; }
    prev = w;
    if (m.index >= from) break;
    const end = w === 'repeat' ? repeatEnd(text, m.index) : matchBlock(text, m.index);
    if (end > to) best = [m.index, end];
  }
  return best;
}

// The words that decide statement structure, at the same relative depth as `matchBlock` counts:
// group 2 is the word (group 1 is a long bracket's `=` run).
const CTRL = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\b(return|break|goto|if|then|elseif|else|end|function|while|for|do|repeat|until)\b/g;

// Tokens a top-level statement of `text` is made of, or null when the text does not balance.
function topWords(text) {
  const out = [];
  CTRL.lastIndex = 0;
  let depth = 0, prev = '', m;
  while ((m = CTRL.exec(text)) !== null) {
    const w = m[2];
    if (!w) { prev = ''; continue; }
    const closes = w === 'end' || w === 'until';
    const branch = w === 'then' || w === 'else' || w === 'elseif';
    const lvl = closes || branch ? depth - 1 : depth;
    if (w === 'function' || w === 'if' || w === 'while' || w === 'for' || w === 'repeat') depth++;
    else if (w === 'do') { if (prev !== 'while' && prev !== 'for') depth++; }
    else if (closes) depth--;
    if (lvl === 0) out.push({ w, s: m.index, e: CTRL.lastIndex });
    prev = w;
    if (depth < 0) return null;
  }
  return depth === 0 ? out : null;
}

// Does control ever come back to the bottom of this body? Only a final `return`, or an
// `if ... then ... else ... end` whose both arms return, is provable - `elseif` and anything
// else fall through. This is what makes the unwrapped text equivalent to the loop: a body that
// fell through would have looped forever in the shell, and straight-line code cannot loop.
function provablyExits(body) {
  const words = topWords(codeOnly(body));
  if (!words || !words.length) return false;
  const last = words[words.length - 1];
  if (last.w === 'return') return true;
  if (last.w !== 'end') return false;
  let open = -1, d = 0;
  for (let i = words.length - 2; i >= 0; i--) {
    const w = words[i].w;
    if (w === 'end' || w === 'until') d++;
    else if (w === 'if' || w === 'function' || w === 'while' || w === 'for' || w === 'repeat' || w === 'do') {
      if (d === 0 && w === 'if') { open = i; break; }
      if (d === 0) return false;
      d--;
    }
  }
  if (open < 0) return false;
  if (body.slice(last.e).trim().replace(/^;+/, '') !== '') return false;
  let elseAt = -1;
  for (let i = open + 1; i < words.length - 1; i++) {
    if (words[i].w === 'elseif') return false;
    if (words[i].w === 'else') { if (elseAt >= 0) return false; elseAt = i; }
  }
  if (elseAt < 0) return false;
  const thenPart = body.slice(words[open + 1].e, words[elseAt].s);
  const elsePart = body.slice(words[elseAt].e, words[words.length - 1].s);
  return provablyExits(thenPart) && provablyExits(elsePart);
}

// Where the top-level `else` of the arm text of an `if` sits, as [bodyEnd, nextStart] - the end of
// the arm the block itself runs, and the start of the text just past the `else` word. -1 when the
// text has no single top-level else (none, two of them, or unbalanced). The counter never enters
// here: this walk only reads block words, and a `then`/`elseif` does not change the depth.
// The `at.length === 1` half is measured-redundant, not an unproven claim: two depth-0 else words
// in one arm text means legal Lua wrote `elseif ... else`, and the walk after an `elseif` can never
// match the chain head (`state==N then`, not `if state==N then`), so it is refused either way - only
// the error text differs, and errors are not surfaced. Kept as the cheaper read.
// Evidence: scratch/p340_g29_diff.js, 8 shapes (4 double-else, 4 controls), 0 outcome differences.
function topElse(inner) {
  const at = [];
  let depth = 0, prev = '', m;
  CTRL.lastIndex = 0;
  while ((m = CTRL.exec(inner)) !== null) {
    const w = m[2];
    if (!w) { prev = ''; continue; }
    if (depth === 0 && (w === 'else' || w === 'elseif')) at.push([m.index, CTRL.lastIndex]);
    if (w === 'function' || w === 'if' || w === 'while' || w === 'for' || w === 'repeat') depth++;
    else if (w === 'do') { if (prev !== 'while' && prev !== 'for') depth++; }
    else if (w === 'end' || w === 'until') depth--;
    prev = w;
    if (depth < 0) return null;
  }
  return depth === 0 && at.length === 1 ? at[0] : null;
}

// Is what is left of the loop body exactly the `k` `end` words of the blocks the walk descended
// through, and nothing else? `k` is 0 for a chain written as sibling blocks.
function endsLeft(text, k) {
  const code = codeOnly(text);
  let n = 0;
  const left = code.replace(/\bend\b/g, () => { n++; return ' '; });
  return n === k && /^[\s;]*$/.test(left);
}

function chainParts(region, id, init) {
  const headRe = new RegExp('^\\s*if\\s+' + escId(id) + '\\s*==\\s*(\\d+)\\s*then\\b');
  const transRe = new RegExp('^\\s*' + escId(id) + '\\s*=\\s*(\\d+)\\s*');
  const parts = [];
  const seen = new Set();
  let cur = init, pos = 0, closers = 0;
  for (;;) {
    const rest = region.slice(pos);
    const head = headRe.exec(rest);
    if (!head) return endsLeft(rest, closers) && parts.length ? { parts } : { error: 'loop body is not a chain of `if <counter> == N then` blocks' };
    const cmp = Number(head[1]);
    if (cmp !== cur || seen.has(cmp)) return { error: 'the state chain branches, revisits a state, or does not start at the declared value' };
    seen.add(cmp);
    const opener = pos + rest.search(/\bif\b/);
    const blockEnd = matchBlock(region, opener);
    if (blockEnd < 0) return { error: 'unbalanced `if` block' };
    const innerStart = pos + head[0].length;
    const arm = topElse(region.slice(innerStart, blockEnd - 3));
    // `if state==A then state=B <body> else if state==C then … end end` is how this generator
    // writes a chain longer than one state: the next link sits in the else arm of the block that
    // owns the current one, so the arm before that `else` - not the whole block - is this
    // link's statements.
    const inner = region.slice(innerStart, arm ? innerStart + arm[0] : blockEnd - 3);
    const trans = transRe.exec(inner);
    // the transition assignment is the block's first statement and the only place the counter may
    // be written; anything else that reads it inside the body is a refusal
    if (idUses(codeOnly(trans ? inner.slice(trans[0].length) : inner), id).length) {
      return { error: 'the counter is read inside its own block body' };
    }
    if (trans) cur = Number(trans[1]);
    parts.push(trans ? inner.slice(trans[0].length) : inner);
    if (!arm) {
      if (trans) { pos = blockEnd; continue; }
      return endsLeft(region.slice(blockEnd), closers) ? { parts } : { error: 'statements follow the terminal block inside the loop' };
    }
    pos = innerStart + arm[1];
    closers++;
  }
}

function unwrapLoops(src) {
  let text = '', cursor = 0, unwrapped = 0, refused = 0;
  STATE_HEAD.lastIndex = 0;
  let m;
  while ((m = STATE_HEAD.exec(src)) !== null) {
    if (m.index < cursor) continue;
    const id = m[1], init = Number(m[2]), cond = m[3];
    const loopStart = m.index;
    const wIdx = loopStart + m[0].search(/\bwhile\b/);
    const bodyFrom = loopStart + m[0].length;
    const loopEnd = matchBlock(src, wIdx);
    // `end` sits at the tail of the span matchBlock returns
    const region = loopEnd > 0 ? src.slice(bodyFrom, loopEnd - 3) : null;
    let fail = loopEnd < 0 || Number(cond) === 0 ? 'loop condition is not a nonzero constant' : null;
    let parts = null, scope = null;
    if (!fail) {
      // `break` would leave the loop and `goto` could leave the block; neither survives the rewrite
      if (/\b(break|goto)\b/.test(codeOnly(region))) fail = 'the loop body contains break or goto';
      else {
        const r = chainParts(region, id, init);
        if (r.error) fail = r.error; else parts = r.parts;
      }
    }
    if (!fail && !provablyExits(parts[parts.length - 1])) {
      fail = 'the last state block can fall through, so the loop never ends there';
    }
    if (!fail) {
      scope = enclosingBlock(src, loopStart, loopEnd) || [0, src.length];
      const code = codeOnly(src.slice(scope[0], scope[1]));
      if (!idUses(code, id).every((o) => loopStart <= o + scope[0] && o + scope[0] < loopEnd)) {
        fail = 'the counter name is used outside the loop inside the same block';
      }
    }
    // a state block that declares a `local` was an `if ... then` scope of its own, so that block
    // keeps its own `do ... end`: its names must not become visible to the next block or to the
    // code that followed the loop (joining bare would silently rebind those reads, the same class
    // as #163). A block with no `local` leaks nothing, so it is emitted as-is - and the
    // 200-locals-per-function budget stays per-block the way it was inside the loop
    const joined = parts
      ? parts.map((p) => p.trim()).filter((p) => p.length)
        .map((p) => (/\blocal\b/.test(codeOnly(p)) ? `do\n${p}\nend` : p)).join(';\n')
      : '';
    // A chain that ends in a bare `return` ended the whole function from inside the loop, so the
    // statements that followed the loop never ran. Inlined, they stop being post-return code: the
    // parser reads `return <next statement>` as ONE return with that call as its value (measured:
    // the lifted file printed 5 where the original printed nothing), or it rejects the file for a
    // return that is not last (measured: `Expected <eof>, got 'return'`). Both are wrong, so only a
    // loop that is the last statement of its own block may be unwrapped this way. The block's own
    // closing `end` sits in this slice and is not a statement; comments and string bodies are
    // blanked first, so a trailing comment never causes a refusal.
    if (!fail && joined) {
      const jw = topWords(codeOnly(joined));
      if (jw && jw.length && jw[jw.length - 1].w === 'return') {
        const tail = codeOnly(src.slice(loopEnd, scope[1])).replace(/[\s;]+/g, '');
        if (tail !== '' && tail !== 'end') fail = 'the chain returns and statements follow the loop';
      }
    }
    if (fail || !joined) {
      refused++;
      STATE_HEAD.lastIndex = bodyFrom;
      continue;
    }
    text += src.slice(cursor, loopStart) + joined;
    cursor = loopEnd;
    unwrapped++;
    STATE_HEAD.lastIndex = loopEnd;
  }
  text += src.slice(cursor);
  return { text, unwrapped, refused };
}

// Returns { ok, reason?, text, stats }. `source` is the file read as latin1.
function decode(source) {
  let numbers = 0, strings = 0, refused = 0;
  let text = '', cursor = 0;
  META_OPEN.lastIndex = 0;
  let m;
  while ((m = META_OPEN.exec(source)) !== null) {
    const meta = balanced(source, m.index + m[0].length - 1);
    if (!meta) { refused++; META_OPEN.lastIndex = m.index + m[0].length; continue; }
    const afterMeta = /^\s*\)/.exec(source.slice(meta[1]));
    if (!afterMeta) continue; // not a proxy call: leave it to the caller
    const opMatch = /^(\.\.|[+\-*/%^])\s*\{/.exec(source.slice(meta[1] + afterMeta[0].length));
    if (!opMatch) continue;
    const argBrace = meta[1] + afterMeta[0].length + opMatch[0].length - 1;
    const args = balanced(source, argBrace);
    if (!args) { refused++; META_OPEN.lastIndex = argBrace; continue; }
    const method = bodyOf(metaMethod(meta[0], LUA_OPS[opMatch[1]]));
    if (!method) { refused++; META_OPEN.lastIndex = args[1]; continue; }
    const end = args[1];

    const numeric = NUMERIC_BODY.exec(method);
    if (numeric) {
      const operands = splitTop(args[0]);
      if (operands.length !== 3) { refused++; continue; }
      const nums = operands.map(operandValue);
      if (nums.some((v) => v === null)) { refused++; continue; }
      const tokens = lex(numeric[5]);
      const folded = tokens === null ? null
        : evalExpr(tokens, { [numeric[2]]: nums[0], [numeric[3]]: nums[1], [numeric[4]]: nums[2] });
      const written = folded && folded.k === 'num' ? emitNumber(folded.v) : null;
      if (written === null) { refused++; continue; }
      text += source.slice(cursor, m.index) + place(source, end, written, true);
      cursor = end; numbers++;
      META_OPEN.lastIndex = end;
      continue;
    }

    const strBody = STRING_BODY.exec(method);
    if (strBody) {
      const tokens = lex(strBody[8]);
      if (tokens === null) { refused++; continue; }
      const bytes = [];
      let bad = false;
      for (const item of splitTop(args[0])) {
        if (!/^\{[\s\S]*\}$/.test(item)) { bad = true; break; }
        const parts = splitTop(item.slice(1, -1));
        if (parts.length !== 3) { bad = true; break; }
        const vals = parts.map(operandValue);
        if (vals.some((v) => v === null)) { bad = true; break; }
        const ch = evalExpr(tokens, { [strBody[5]]: vals[0], [strBody[6]]: vals[1], [strBody[7]]: vals[2] });
        if (!ch || ch.k !== 'num' || !Number.isInteger(ch.v) || ch.v < 0 || ch.v > 255) { bad = true; break; }
        bytes.push(ch.v);
      }
      if (bad) { refused++; continue; }
      const quoted = luaString(bytes);
      text += source.slice(cursor, m.index) + place(source, end, quoted, false);
      cursor = end; strings++;
      META_OPEN.lastIndex = end;
      continue;
    }
    refused++;
  }
  text += source.slice(cursor);
  const cf = foldConstants(text);
  const ul = unwrapLoops(cf.text);
  const stats = { numbers, strings, consts: cf.folded, loops: ul.unwrapped, refused: refused + cf.refused + ul.refused };
  if (!numbers && !strings && !stats.consts && !stats.loops) {
    return { ok: false, reason: 'no LuaXen proxy, constant run or state loop recovered' };
  }
  return { ok: true, text: ul.text, stats };
}

module.exports = { decode, matches, metaMethod, evalExpr, lex, luaString, literalBytes };

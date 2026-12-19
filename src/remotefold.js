'use strict';
const i18n = require('./i18n');

// Three provable facts about a script, from its text only - nothing is executed, nothing is fetched:
//
//  1. RUN-TIME CODE FROM OUTSIDE THE FILE. A script that pulls text over the network and runs it
//     does not contain its own whole program. We only claim this at the level the text proves:
//     'proven' (a fetch call is the argument of loadstring/load, or a local that holds one is),
//     'named' (a fetch API, a string-executing call, and at least one address written in the file
//     all appear - we say plainly that we did not prove the fetched text is what gets run).
//  2. LCG BYTE-ARRAY STRING POOLS. Protectors hide their strings (often: the address above) in a
//     number table plus  s=(s*mult+inc)%mod  and  char(bxor(byte,(s-s%win)/win%256)).  Both shapes
//     here are pure functions of literals in the file, so they fold without running anything.
//  3. WHICH ADDRESS THE FILE HANDS TO THE EXECUTOR. `proven` only says an edge exists somewhere;
//     `executed` names the addresses that sit on one, by following the fetch call's own arguments
//     and the name its response is captured into. Structure is read off a copy of the file with
//     comment and string bodies blanked, so a call written inside a comment or inside a long string
//     is not counted as code this file runs, and the capture is looked for on the enclosing call as
//     well as the fetch's own line, because this tool hands back reformatted files. `executedMutated`
//     marks the subset whose variable the file concatenates over before the call: for those, the
//     listed address is a prefix of what goes out on the wire, not the request.
//  4. WHICH SIDE OF THE WIRE EACH ADDRESS IS ON, again `proven` only. `sentUrls` are addresses the
//     file puts in the Url field of a table handed to a requester - those are requests this file
//     makes, not code coming back to it, and a loop beacon or a key endpoint is indistinguishable
//     from a payload by name alone, so nothing here guesses intent. `prefixedUrls` are addresses
//     whose literal is followed by `..` in the file: what is listed is only what the request starts
//     with, and must not be pasted back as if it were the whole thing. `fetchApis` is the same kind
//     of narrowing: a name is listed only where the file calls it, calls a method of it, or passes
//     the function itself, so holding a service handle for JSON encoding no longer counts as
//     carrying an HTTP fetch API.
//
// No host name appears anywhere in this file on purpose: the same construct fetches a protector's
// payload, a public GitHub/raw module, or a game's own CDN. Only the scheme is required.

const URL_IN_TEXT = /https?:\/\/[^\s"'`\\|<>()\[\]{}]+/g;
// Deliberately narrow: the bare word "request" is ordinary code in hundreds of scripts.
const FETCH_APIS = [
  ['HttpGetAsync', /\bHttpGetAsync\b/],
  ['HttpGet', /\bHttpGet\b/],
  ['HttpPost', /\bHttpPost\b/],
  ['HttpService', /\bHttpService\b/],
  ['syn.request', /\bsyn\.request\b/],
  ['http_request', /\bhttp_request\b/],
];
const EXEC_CALL = /\bloadstring\s*\(|\bload\s*\(/g;
// The bare word "request" is ordinary code in hundreds of scripts, so it is only a fetch call when
// it is called with a table that names a Url - that table is the executor HTTP API's own signature.
const FETCH_CALL = /(?:[\w.]+[,:])?(?:HttpGetAsync|HttpGet|HttpPost)\s*\(|\bsyn\.request\s*\(|\bhttp_request\s*\(|\bHttpService\b[^\n]{0,40}?\bGetAsync\b|\brequest\s*\(\s*\{[^]{0,120}?\b[Uu]rl\s*=/;
const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
// A literal, not a string: a dynamically built pattern needs two levels of escaping, and one of
// them is easy to lose silently (`[\s\S]` written as '\\s' becomes the class [sS], which matches
// nothing and reports no error). This one is the decoder-header shape.
const POOL_HEADER = new RegExp('function\\s+(' + IDENT + ')\\s*\\(\\s*' + IDENT + '\\s*\\)[\\s\\S]{0,900}?(?:bit32\\.bxor|bxor)\\s*\\(', 'g');

// ---- small, total integer-expression folder (digits and + - * with parentheses) --------------
// Only this subset is accepted: a seed written as (1240590575-861) is common, and anything that is
// not a plain integer expression is refused rather than evaluated.
function constInt(text) {
  const s = String(text).trim();
  if (!/^[\d+\-*()\s]+$/.test(s) || !/\d/.test(s)) return null;
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const product = () => {
    ws();
    let v = null;
    if (s[i] === '(') {
      i++;
      v = sum();
      if (v === null) return null;
      ws();
      if (s[i] !== ')') return null;
      i++;
    } else {
      let d = '';
      while (i < s.length && /\d/.test(s[i])) d += s[i++];
      if (!d) return null;
      v = BigInt(d);
    }
    for (;;) {
      ws();
      if (s[i] !== '*') break;
      i++;
      const r = product();
      if (r === null) return null;
      v = v * r;
    }
    return v;
  };
  const sum = () => {
    let v = product();
    if (v === null) return null;
    for (;;) {
      ws();
      const op = s[i];
      if (op !== '+' && op !== '-') break;
      i++;
      const r = product();
      if (r === null) return null;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = sum();
  if (v === null) return null;
  ws();
  if (i !== s.length) return null;
  if (v < 0n || v > 35184372088832n * 200n) return null;
  return v;
}

// ---- the decoder shape ----------------------------------------------------------------------
// s = (s*MULT+INC) % MOD, then char(bxor(<byte>, (s-s%WIN)/WIN%256))
const LCG = (state) => new RegExp('\\b' + state + '\\s*=\\s*\\(\\s*' + state + '\\s*\\*\\s*(\\d+)\\s*\\+\\s*(\\d+)\\s*\\)\\s*%\\s*(\\d+)');
const MIX = (state) => new RegExp('\\(\\s*(' + state + ')\\s*-\\s*\\1\\s*%\\s*(\\d+)\\s*\\)\\s*/\\s*\\2\\s*%\\s*256');
const BXOR = /(?:bit32|bit)\.bxor\s*\(|\bbxor\s*\(/;

function literalTable(decl) {
  // "{216,80,...}" or "{(67-67),(48*0+7),...}" - every entry must be a literal integer
  const body = decl.replace(/^\s*\{|\}\s*$/g, '');
  if (!/^[\d,()\s+\-*]*$/.test(body)) return null;
  const out = [];
  for (const part of body.split(',').map((x) => x.trim()).filter((x) => x.length)) {
    const v = constInt(part);
    if (v === null || v > 1000000n) return null;
    out.push(Number(v));
  }
  return out.length ? out : null;
}

function findTables(text) {
  const map = new Map();
  const re = new RegExp('local\\s+(' + IDENT + ')\\s*=\\s*(\\{\\s*[\\d,()\\s+\\-*]+\\})', 'g');
  let m;
  while ((m = re.exec(text))) {
    const nums = literalTable(m[2]);
    if (nums && nums.length >= 8 && !map.has(m[1])) map.set(m[1], nums);
  }
  return map;
}

const NUM_LIT = (name) => new RegExp('local\\s+' + name + '\\s*=\\s*(\\([^()]*\\)|\\d+)');

function findNumLocal(text, name) {
  const m = NUM_LIT(name).exec(text);
  return m ? constInt(m[1]) : null;
}

// A decoded pool is only shown when every byte of it is printable text; a shape match on a table
// of numbers would otherwise print junk as if it were the author's words.
function printableBytes(buf) {
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b >= 0x20 && b < 0x7f) continue;
    if (b >= 0x80) {
      const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0;
      if (!len) return false;
      for (let k = 1; k < len; k++) {
        if (i + k >= buf.length || (buf[i + k] & 0xc0) !== 0x80) return false;
      }
      i += len - 1;
      continue;
    }
    return false;
  }
  return true;
}

const MAX_POOL_CALLS = 400;
const MAX_STRING_BYTES = 4096;

function emit(mult, inc, mod, win, bytes, start, count, seed) {
  let s = seed;
  const out = [];
  for (let n = 0; n < count; n++) {
    s = (s * mult + inc) % mod;
    const hi = ((s - s % win) / win) % 256n;
    out.push(Number(bytes[start + n] ^ Number(hi)));
  }
  const buf = Buffer.from(out);
  // printableBytes() only accepts ASCII or a well-formed UTF-8 sequence, so decoding the accepted
  // bytes as UTF-8 is never a guess - and latin1 would turn a Chinese message into mojibake twice
  // over (once here, once when the header is written out as UTF-8). The bytes travel with the text
  // because a fold back into the file has to quote what the decoder produced, not a re-encoding of
  // it: `Buffer.from(str,'utf8')` is not the same sequence for an overlong or surrogate form.
  return printableBytes(buf) ? buf : null;
}

function poolFunction(text, fnName) {
  const re = new RegExp('function\\s+' + fnName + '\\s*\\(\\s*(' + IDENT + ')\\s*\\)', 'g');
  const hm = re.exec(text);
  if (!hm) return null;
  // The definition has to be the only one, or which body a call reaches is not in the text.
  if (re.exec(text)) return null;
  const from = hm.index + hm[0].length;
  // A decoder's own `end` comes after the loop's, so one window per `end` is tried and the first
  // that still carries the whole shape (feed, stream, concat) wins. Nothing is guessed from a
  // half-body: without table.concat in the window the function is refused.
  const tail = text.slice(from, from + 3000);
  for (const m of tail.matchAll(/\bend\b/g)) {
    const body = tail.slice(0, m.index);
    if (BXOR.test(body) && /table\.concat/.test(body)) {
      return { arg: hm[1], body, bodyFrom: hm.index, bodyTo: from + m.index + 3 };
    }
    if (m.index > 2600) break;
  }
  return null;
}

// Both variants share: a call-site list of literal numbers, an LCG state, and a xor feed.
function foldPool(text, fnName, tables) {
  const fn = poolFunction(text, fnName);
  if (!fn) return null;
  const { body, arg } = fn;
  const state = /(\w+)\s*=\s*\(\s*\1\s*\*\s*\d+\s*\+\s*\d+\s*\)\s*%/.exec(body);
  if (!state) return null;
  const lc = LCG(state[1]).exec(body);
  const mx = MIX(state[1]).exec(body);
  if (!lc || !mx) return null;
  const mult = BigInt(lc[1]), inc = BigInt(lc[2]), mod = BigInt(lc[3]), win = BigInt(mx[2]);
  if (!(mod > 1n && mult > 0n && inc >= 0n && win > 0n)) return null;
  const out = {
    fn: fnName, variant: null, strings: [], skipped: 0,
    argName: arg, stateName: state[1], bodyFrom: fn.bodyFrom, bodyTo: fn.bodyTo,
  };
  const esc = fnName.replace(/\$/g, '\\$');

  // variant W: D(i) reads (offset,len) from a pairs table, seeds with (SEED+offset)%MOD,
  // and feeds k[offset+1 .. offset+len]
  const pairSel = new RegExp('local\\s+(' + IDENT + ')\\s*,\\s*(' + IDENT + ')\\s*=\\s*(' + IDENT + ')\\s*\\[\\s*\\w+\\s*\\*\\s*2\\s*-\\s*1\\s*\\]\\s*,\\s*\\w+\\s*\\[\\s*\\w+\\s*\\*\\s*2\\s*\\]').exec(body);
  const wSeed = pairSel && new RegExp('local\\s+' + state[1] + '\\s*=\\s*\\(\\s*(' + IDENT + ')\\s*\\+\\s*' + pairSel[1] + '\\s*\\)\\s*%\\s*(\\d+)').exec(body);
  const feedName = pairSel && new RegExp('(' + IDENT + ')\\s*\\[\\s*' + pairSel[1] + '\\s*\\+\\s*\\w+\\s*\\]').exec(body);
  if (pairSel && wSeed && feedName && Number(wSeed[2]) === Number(mod)) {
    const pairs = tables.get(pairSel[3]);
    const data = tables.get(feedName[1]);
    const seed = findNumLocal(text, wSeed[1]);
    if (pairs && data && seed !== null) {
      out.variant = 'windowed';
      out.pairsName = pairSel[3];
      out.arrayName = feedName[1];
      out.arrayLen = data.length;
      out.seedName = wSeed[1];
      out.seed = seed;
      // the names this fold would freeze into the file: foldIntoText() refuses a site unless every
      // name its decoder reads is only ever written by its own declaration. Every windowed site
      // reads the same three tables, so they live on the pool, not on the entry.
      out.frozen = [{ name: feedName[1], kind: 'bytes' }, { name: pairSel[3], kind: 'pairs' },
        { name: wSeed[1], kind: 'seed' }];
      const callRe = new RegExp(esc + '\\s*\\(\\s*((?:\\([^()]*\\)|[\\d+*\\-\\s]*)?)\\s*\\)', 'g');
      const seen = new Set();
      let cm;
      while ((cm = callRe.exec(text)) && out.strings.length < MAX_POOL_CALLS) {
        const i = constInt(cm[1]);
        if (i === null || i <= 0n || Number(i) > Math.floor(pairs.length / 2)) { out.skipped++; continue; }
        const n = Number(i);
        // one pool entry is one string, however many places read it: `D(1)` in a loadstring call
        // and `D(1)` in the prelude are the same words, and counting them twice would inflate the
        // number the header prints.
        if (seen.has(n)) continue;
        seen.add(n);
        const off = pairs[n * 2 - 2], len = pairs[n * 2 - 1];
        if (!Number.isInteger(off) || !Number.isInteger(len) || len < 0 || len > MAX_STRING_BYTES || off + len > data.length) { out.skipped++; continue; }
        const b = emit(mult, inc, mod, win, data, off, len, (seed + BigInt(off)) % mod);
        if (b === null) { out.skipped++; continue; }
        out.strings.push({ arg: cm[1].trim(), index: n, value: b.toString('utf8'), bytes: b });
      }
      return out.strings.length ? out : null;
    }
  }

  // variant S: D(<the whole array>) - one call, one string, state seeded from a named literal
  const loop = new RegExp('for\\s+(' + IDENT + ')\\s*=\\s*1\\s*,\\s*#\\s*(' + IDENT + ')').exec(body);
  if (loop && (loop[2] === arg || tables.has(loop[2]))) {
    const initState = new RegExp('local\\s+' + state[1] + '\\s*=\\s*(' + IDENT + ')').exec(body);
    const seedName = initState && initState[1];
    const feed = new RegExp('\\[\\s*' + loop[1] + '\\s*\\]').exec(body);
    const dataName = feed && /(\w+)\s*\[\s*\w+\s*\]/.exec(feed[0]) ? /(\w+)\s*\[\s*\w+\s*\]/.exec(feed[0])[1] : loop[2];
    const callRe = new RegExp(esc + '\\s*\\(\\s*(' + IDENT + ')\\s*\\)', 'g');
    let cm;
    while ((cm = callRe.exec(text))) {
      const table = tables.get(cm[1]);
      if (!table || table.length < 8) continue;
      let seed = seedName ? findNumLocal(text, seedName) : null;
      let seedUsed = seed !== null ? seedName : dataName;
      if (seed === null) seed = findNumLocal(text, dataName);
      if (seed === null) { out.skipped++; continue; }
      const useData = loop[2] === arg ? table : (tables.get(loop[2]) || table);
      const dataUsed = loop[2] === arg || !tables.get(loop[2]) ? cm[1] : loop[2];
      const b = emit(mult, inc, mod, win, useData, 0, useData.length, seed);
      if (b === null) { out.skipped++; continue; }
      out.variant = out.variant || 'stream';
      out.arrayName = cm[1];
      out.arrayLen = useData.length;
      out.seedName = seedUsed;
      out.seed = seed;
      // a stream site freezes the array it was handed and the seed it reads, so these are per site
      out.strings.push({ arg: cm[1], value: b.toString('utf8'), bytes: b,
        frozen: [{ name: dataUsed, kind: 'bytes' }, { name: seedUsed, kind: 'seed' }] });
    }
    return out.strings.length ? out : null;
  }
  return null;
}

function foldPools(text) {
  const src = String(text);
  const tables = findTables(src);
  if (!tables.size) return [];
  const names = new Set();
  for (const m of src.matchAll(POOL_HEADER)) names.add(m[1]);
  const pools = [];
  for (const n of names) {
    if (pools.length >= 8) break;
    try {
      const p = foldPool(src, n, tables);
      if (p) pools.push(p);
    } catch { /* a shape that does not resolve claims nothing */ }
  }
  return pools;
}

// ---- writing the decoded strings back into the file's own text --------------------------------
//
// foldPools() answers a question for a report; this rewrites the program the user is handed, and
// that is only safe when every call site would have returned these bytes every time it ran. That
// is a static property of the decoder, not of the fold, so it is checked instead of assumed:
//   * the state variable is declared `local` inside the decoder - both variant regexes already
//     require that, because the seed line has to be `local s = …`. A file-scope accumulator would
//     make the nth call depend on how many calls ran before it, and no literal is then safe to
//     paste into a given position;
//   * every name the decoder reads (byte pool, pairs table, seed) appears nowhere in the file
//     except its own `local` declaration, the decoder body and the call sites - so nothing writes
//     it in between, and an alias like `local Q = K` puts the name outside those spans;
//   * the decoder is defined once (poolFunction refuses a second definition) and never assigned;
//   * the library calls are the qualified ones this module re-implements (`string.char`,
//     `bit32.bxor`, `table.concat`), the file never writes those library names or their fields -
//     directly, through a field, or through a local bound to the library - and never calls
//     `setfenv`, which is what would hand the decoder a different `bit32` than the one we read;
//   * the index is a literal integer expression, so the pair it selects is in the text.
// A site that fails any of this is left exactly as it was and counted in `notFolded`; the delivered
// header says both numbers. Nothing is executed and nothing is fetched here either.
//
// The calls can also sit inside the file's own long string, which is how the loader measured here
// carries its program: `local src=[[…]]  local fn=loadstring(src)`. Blanking string bodies is what
// stops a call written in a comment or in a stranger's quote from being read as code (#226/#227),
// so the fold needs a third view: carriers reopened, everything else still blank. A long-string
// body is Lua source verbatim (no escape processing), which is why a carrier may be scanned again
// at its own level - and why a folded string containing `]]` cannot be placed inside one at all.
const MAX_FOLD_SITES = 4000;
const MAX_FOLD_BYTES = 262144;
const LIB_NAMES = ['string', 'table', 'bit32', 'bit'];
const LUA_KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for',
  'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then',
  'true', 'until', 'while']);
const IDENT_ONLY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LONG_OPEN_AT = (t, i) => {
  if (t[i] !== '[') return -1;
  let k = i + 1, eq = 0;
  while (t[k] === '=') { eq++; k++; }
  return t[k] === '[' ? eq : -1;
};

// long-bracket string literal bodies at this one level, with their spans. `--[[ … ]]` is skipped
// for the same reason the fold skips a comment: it is not a value.
function longStrings(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '-' && text[i + 1] === '-') {
      const eq = LONG_OPEN_AT(text, i + 2);
      if (eq < 0) { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl; continue; }
      const close = text.indexOf(']' + '='.repeat(eq) + ']', i + 4 + eq);
      if (close < 0) break;
      i = close + eq + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      i = k + 1;
      continue;
    }
    const eq = LONG_OPEN_AT(text, i);
    if (eq >= 0) {
      const close = text.indexOf(']' + '='.repeat(eq) + ']', i + eq + 2);
      if (close < 0) break;
      // `open` is where the brackets start: the text that decides whether this body is code is
      // the assignment or the call before them, and `[[` itself is not part of that decision.
      out.push({ from: i + eq + 2, to: close, open: i, eq });
      i = close + eq + 2;
      continue;
    }
    i++;
  }
  return out;
}

const LOADS_DIRECT = /(?:^|[^.\w])(?:loadstring|load)\s*\(\s*$/;
const BINDS_ONE_LOCAL = /local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/;
// a write to `name`, whether plain, through an index, or a second `local` of the same name
const WRITE_TO = (name) => new RegExp('\\b' + esc(name) + '\\s*=(?!=)|\\b' + esc(name) +
  '\\s*(?:\\[[^\\]]*\\]|\\.[A-Za-z_]\\w*)\\s*=(?!=)|\\blocal\\s+(?!function\\b)' + esc(name) + '\\b');
const LOADS_OF_NAME = (name) => new RegExp('(?:^|[^.\\w])(?:loadstring|load)\\s*\\(\\s*' + esc(name) + '\\s*\\)', 'g');

// Which long strings does THIS file hand to a code-executing call? Either as the argument itself,
// or through one local that is not written again before the call reads it (`src=nil` afterwards is
// what the measured loader does, and it is after the link, so it does not break the binding).
function carriersOf(text, code) {
  const view = code || blankBodies(text, false);
  const found = [];
  for (const s of longStrings(text)) {
    const before = text.slice(Math.max(0, s.open - 80), s.open);
    let link = null;
    if (LOADS_DIRECT.test(before)) link = 'direct';
    const m = BINDS_ONE_LOCAL.exec(before);
    if (!link && m) {
      const name = m[1];
      const re = LOADS_OF_NAME(name);
      let lm;
      while ((lm = re.exec(view))) {
        if (lm.index < s.to) continue;
        // the name must not be written between the binding and the call that reads it
        if (!WRITE_TO(name).test(view.slice(s.to, lm.index))) { link = 'byName'; break; }
      }
    }
    if (!link) continue;
    found.push({ from: s.from, to: s.to, open: s.open, via: link });
    // a carrier may itself carry: scan its body at its own level, offsets translated
    for (const inner of carriersOf(text.slice(s.from, s.to))) {
      found.push({ from: inner.from + s.from, to: inner.to + s.from, open: inner.open + s.from, via: inner.via });
    }
  }
  return found;
}

// the file's text as the fold may read it: everything blanked except the carriers, recursively
function foldView(text, spans, from, to) {
  let v = blankBodies(text.slice(from, to), false);
  for (const c of spans) {
    if (c.from <= from || c.to > to) continue;
    const sub = foldView(text, spans, c.from, c.to);
    v = v.slice(0, c.from - from) + sub + v.slice(c.to - from);
  }
  return v;
}

// Where a decoded string sits decides what it may be written as - the same three facts that broke
// the ZERO decoder's output before #157/#158 pinned them, measured there against bin/luau-ast:
// a method name must be an identifier (`obj:GetPlayers(…)`, never `obj:"GetPlayers"`), a prefix
// expression needs the parentheses the reference carried (`("print")("x")`, `("s").field`,
// `("s")[1]`, `("s"):upper()`), and a value position takes the bare literal (`"a" .. "b"` is fine).
function isMethodNameAt(src, offset) {
  let k = offset - 1;
  while (k >= 0 && /[ \t\r\n]/.test(src[k])) k--;
  return k > 0 && src[k] === ':' && src[k - 1] !== ':';
}
const NEEDS_PARENS = /^[ \t]*(?:[({"']|\[|\.(?!\.)|:)/;

// True when the offset is the first token of its line. A parenthesised literal there can be read as
// the argument list of the statement above it (`f()\n("x")`), which Luau rejects outright and Lua
// joins without saying anything - so such a site is left alone rather than repaired with a `;`
// that would be wrong wherever the line is really a continuation.
function firstOnLine(src, at) {
  let k = at - 1;
  while (k >= 0 && (src[k] === ' ' || src[k] === '\t')) k--;
  return k < 0 || src[k] === '\n' || src[k] === '\r';
}

function luaQuoted(buf) {
  let o = '"';
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x22) o += '\\"'; else if (c === 0x5c) o += '\\\\';
    else if (c === 0x0a) o += '\\n'; else if (c === 0x0d) o += '\\r'; else if (c === 0x09) o += '\\t';
    else if (c >= 0x20 && c < 0x7f) o += String.fromCharCode(c);
    else o += '\\' + String(c).padStart(3, '0');
  }
  return o + '"';
}

function declSpan(view, name, kind) {
  const re = kind === 'seed'
    // `local S = (1240590575-861)` is the whole statement only when nothing that could continue
    // the expression follows it: `local S=(1)+2` would bind 3, not 1, and the fold would freeze
    // a number the file never computed.
    ? new RegExp('local\\s+' + esc(name) + '\\s*=\\s*(?:\\([^()]*\\)|\\d+)(?![ \\t]*[-+*/%^#~=<>."\'\\[(])')
    : new RegExp('local\\s+' + esc(name) + '\\s*=\\s*\\{[\\d,()\\s+\\-*]+\\}');
  const first = re.exec(view);
  if (!first) return null;
  re.lastIndex = 0;
  if (re.exec(view.slice(first.index + 1))) return null;   // two declarations: which one binds?
  return { from: first.index, to: first.index + first[0].length };
}

// `name` may only appear inside `spans`; anything else reading or writing it makes the value of a
// call site depend on something other than the text of the decoder.
function onlyInSpans(view, name, spans) {
  const re = new RegExp('\\b' + esc(name) + '\\b', 'g');
  let m;
  while ((m = re.exec(view))) {
    const end = m.index + m[0].length;
    if (!spans.some(([a, b]) => m.index >= a && end <= b)) return false;
  }
  return true;
}

// Being confined to the decoder's own text is not enough: a write inside the body
// (`K[i] = 0`) makes the second call read bytes the first one changed, so the value at a site
// would depend on the order the sites run in - and the fold has to hold without that order.
// Only the declaration itself may bind the name.
function writtenOnlyAtDecl(view, name, decl) {
  const re = new RegExp('\\b' + esc(name) + '\\s*=(?!=)|\\b' + esc(name) +
    '\\s*(?:\\[[^\\]]*\\]|\\.[A-Za-z_]\\w*)\\s*=(?!=)|\\blocal\\s+(?!function\\b)' + esc(name) + '\\b', 'g');
  let m;
  while ((m = re.exec(view))) {
    if (m.index < decl.from || m.index >= decl.to) return false;
  }
  return true;
}

// a library the decoder calls, written anywhere in the file - as the name, as one of its fields,
// as a local of the same name, or through a local bound to it (`local S = string; S.char = f`)
function libraryIsWritten(view, lib) {
  const names = [lib];
  for (const m of view.matchAll(new RegExp('local\\s+([A-Za-z_]\\w*)\\s*=\\s*' + esc(lib) + '\\s*(?:\n|$|;)', 'g'))) {
    names.push(m[1]);
  }
  for (const n of names) {
    const re = new RegExp('\\b' + esc(n) + '\\s*=(?!=)|\\b' + esc(n) +
      '\\.[A-Za-z_]\\w*\\s*=(?!=)|\\blocal\\s+(?!function\\b)' + esc(n) + '\\b|\\bfunction\\s+' + esc(n) + '\\b');
    if (re.test(view)) return true;
  }
  return false;
}

// The names a pool reads: windowed sites all share the pool's three tables, a stream site names
// the array it hands in, so the stream variant records them per entry.
function frozenNames(p) {
  const seen = new Map();
  for (const f of (p.frozen || []).concat(p.strings.flatMap((s) => s.frozen || []))) {
    if (!seen.has(f.name + ':' + f.kind)) seen.set(f.name + ':' + f.kind, f);
  }
  return [...seen.values()];
}

function pureDecoder(view, p, sites) {
  if (typeof p.bodyFrom !== 'number') return false;
  const frozen = frozenNames(p);
  if (!frozen.length) return false;
  const body = view.slice(p.bodyFrom, p.bodyTo);
  // this module re-implements the xor and the char, so the decoder it folds has to call the real
  // qualified library functions: a bare `bxor(` or a `local char = string.char` alias is the
  // decoder's own definition, and nothing here proves what it computes
  if (!/string\.char\s*\(/.test(body) || !/(?:bit32|bit)\.bxor\s*\(/.test(body)) return false;
  if (new RegExp('\\b' + esc(p.argName) + '\\s*=(?!=)').test(body)) return false;
  if (/\bsetfenv\s*\(/.test(view)) return false;
  for (const lib of LIB_NAMES) if (libraryIsWritten(view, lib)) return false;
  if (new RegExp('\\b' + esc(p.fn) + '\\s*=(?!=)').test(view)) return false;
  if (new RegExp('\\blocal\\s+(?!function\\b)' + esc(p.fn) + '\\b').test(view)) return false;
  const allowed = [[p.bodyFrom, p.bodyTo], ...sites.map((s) => [s.from, s.to])];
  for (const f of frozen) {
    const d = declSpan(view, f.name, f.kind);
    if (!d) return false;
    if (!onlyInSpans(view, f.name, [...allowed, [d.from, d.to]])) return false;
    if (!writtenOnlyAtDecl(view, f.name, d)) return false;
  }
  return true;
}

// every literal call of this decoder, at its exact span, in the fold's own view
function foldSites(view, p) {
  const re = p.variant === 'windowed'
    ? new RegExp('(?<![.\\w])' + esc(p.fn) + '\\s*\\(\\s*((?:\\([^()]*\\)|[\\d+*\\-\\s]*)?)\\s*\\)', 'g')
    : new RegExp('(?<![.\\w])' + esc(p.fn) + '\\s*\\(\\s*(' + IDENT + ')\\s*\\)', 'g');
  const out = [];
  let m;
  while ((m = re.exec(view)) && out.length < MAX_FOLD_SITES) {
    // the definition's own `function D(n)` matches the call shape, and a reference inside the
    // decoder's body is recursion, not a site: neither may be edited.
    if (m.index >= p.bodyFrom && m.index < p.bodyTo) continue;
    out.push({ from: m.index, to: m.index + m[0].length, arg: m[1].trim(),
      index: p.variant === 'windowed' ? constInt(m[1]) : null });
  }
  return out;
}

function foldIntoText(text) {
  const src = String(text);
  const spans = carriersOf(src);
  const view = spans.length ? foldView(src, spans, 0, src.length) : blankBodies(src, false);
  const pools = foldPools(view);
  if (!pools.length) return null;
  const insideCarrier = (at) => spans.some((c) => at >= c.from && at < c.to);
  const edits = [];
  let decoders = 0, refused = 0, kept = 0;
  for (const p of pools) {
    const sites = foldSites(view, p);
    if (!sites.length) continue;
    if (!pureDecoder(view, p, sites)) { refused += sites.length; continue; }
    decoders++;
    const byKey = new Map();
    for (const s of p.strings) byKey.set(p.variant === 'windowed' ? s.index : s.arg, s);
    for (const st of sites) {
      const e = byKey.get(p.variant === 'windowed' ? (st.index === null ? NaN : Number(st.index)) : st.arg);
      if (!e || !e.bytes) { kept++; continue; }
      const raw = e.bytes.toString('latin1');
      if (isMethodNameAt(view, st.from)) {
        // a method name has no legal spelling for anything but a bare identifier
        if (!IDENT_ONLY.test(raw) || LUA_KEYWORDS.has(raw)) { kept++; continue; }
        edits.push({ from: st.from, to: st.to, text: raw });
        continue;
      }
      let quoted = luaQuoted(e.bytes);
      // inside a long string nothing can be escaped, and `]]` would close the carrier early
      if (insideCarrier(st.from) && quoted.includes(']]')) { kept++; continue; }
      if (NEEDS_PARENS.test(view.slice(st.to))) {
        // the reference after this site wants parentheses, but this site is the first token of its
        // line, so the parenthesised literal would read as the call above it's argument list
        if (firstOnLine(view, st.from)) { kept++; continue; }
        quoted = '(' + quoted + ')';
      }
      edits.push({ from: st.from, to: st.to, text: quoted });
    }
  }
  if (!edits.length) return null;
  edits.sort((a, b) => a.from - b.from);
  // `folded` is counted here, not at the site: the two skips below take an edit back after the site
  // loop asked for it, and a header that said "1205 calls replaced" about a file where 590 of them
  // never landed is the same lie #154/#156 were about the cleanup counts.
  let out = '', last = 0, added = 0, folded = 0;
  for (const e of edits) {
    if (e.from < last) { kept++; continue; }           // overlapping site: keep the first
    if (added + e.text.length > MAX_FOLD_BYTES) { kept++; continue; }
    added += e.text.length;
    folded++;
    out += src.slice(last, e.from) + e.text;
    last = e.to;
  }
  out += src.slice(last);
  return { text: out, folded, notFolded: kept + refused, decoders,
    stats: { decoders, folded, notFolded: kept + refused, carriers: spans.length } };
}

// ---- the run-time-code fact ------------------------------------------------------------------
function nestedFetch(text) {
  const re = /(?:\bloadstring|\bload)\s*\(([^]{0,200}?)\)/g;
  let m;
  while ((m = re.exec(text))) if (FETCH_CALL.test(m[1])) return m[1].slice(0, 120);
  return null;
}

function localVarFetch(text) {
  const decl = new RegExp('local\\s+(' + IDENT + ')\\s*=\\s*([^\\n]{0,200})', 'g');
  let m;
  while ((m = decl.exec(text))) {
    if (!FETCH_CALL.test(m[2])) continue;
    const name = m[1];
    const use = new RegExp('(?:\\bloadstring|\\bload)\\s*\\((?:[^()]{0,80},\\s*)?' + name + '\\b');
    if (use.test(text)) return { varName: name, decl: m[2].slice(0, 120) };
  }
  return null;
}

// A script may hand the fetch and the executor to two locals first:
//   local A,B = game.HttpGet, loadstring
//   local ok, R = pcall(A, game, URL)
//   ... pcall(B, R) ...
// Each link of that chain is a textual fact in one file, so the edge is provable without running
// anything. Requiring all four parts is also what keeps ordinary code out: a lone `local f =
// game.HttpGet` proves nothing about execution.
const FETCH_REF = /(?:[\w.]+[.:])?(?:HttpGetAsync|HttpGet|HttpPost)\b|\bsyn\.request\b|\bhttp_request\b/;
const EXEC_REF = /^\s*(?:[\w.]+[.:])?(?:loadstring|load)\s*$/;

function splitTop(text) {
  // split on commas that are not inside () {} "" ''
  const out = [];
  let depth = 0, q = '', cur = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { cur += c; if (c === q && text[i - 1] !== '\\') q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    if (c === ')' || c === '}' || c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x) => x.length);
}

function aliasEdge(text) {
  const fetchAlias = new Set();
  const execAlias = new Set();
  const declRe = new RegExp('(?:local\\s+)?(' + IDENT + '(?:\\s*,\\s*' + IDENT + '){0,8})\\s*=\\s*([^\\n]{1,200})', 'g');
  let m;
  while ((m = declRe.exec(text))) {
    const names = splitTop(m[1]);
    const values = splitTop(m[2]);
    for (let i = 0; i < names.length && i < values.length; i++) {
      if (FETCH_REF.test(values[i])) fetchAlias.add(names[i]);
      if (EXEC_REF.test(values[i])) execAlias.add(names[i]);
    }
  }
  if (!fetchAlias.size || !execAlias.size) return null;
  for (const fa of fetchAlias) {
    // local a, R = pcall(<fa>, ...)   |   a, R = pcall(<fa>, ...)
    const cap = new RegExp('local\\s+(' + IDENT + '(?:\\s*,\\s*' + IDENT + '){0,4})\\s*=\\s*pcall\\s*\\(\\s*[^)]*' + fa + '\\b[^)]*\\)');
    const cm = cap.exec(text);
    if (!cm) continue;
    for (const rn of splitTop(cm[1])) {
      for (const ea of execAlias) {
        const use = new RegExp('\\b' + ea + '\\s*\\(\\s*[^)]*\\b' + rn + '\\b|pcall\\s*\\(\\s*[^)]*\\b' + ea + '\\b[^)]*,\\s*' + rn + '\\b');
        if (use.test(text)) return { fetchAlias: fa, execAlias: ea, resultVar: rn };
      }
    }
  }
  return null;
}

function urlsIn(text) {
  const seen = [];
  for (const m of String(text).matchAll(URL_IN_TEXT)) {
    const v = m[0].replace(/[.,;:]+$/, '');
    if (v && !seen.includes(v)) seen.push(v);
    if (seen.length >= 40) break;
  }
  return seen;
}

// ---- code and text are not the same thing ------------------------------------------------------
// An address lives in a string; a *call* lives in code. Every structural fact in this module is
// therefore read off a copy of the file whose comment and string bodies are replaced by spaces -
// the copy keeps the original length, so an offset found in it still points at the same place in
// the text the addresses are read from. Measured on a real script: a `loadstring(game:HttpGet(...))`
// chain written inside `local Payload = [[...]]` is data this file hands to the executor (it was
// passed to `queue_on_teleport`), not code this file runs, and reading the raw text reported it as
// a live call.
function blankBodies(text, keepShortStrings) {
  const s = String(text);
  const out = s.split('');
  // the line breaks stay: the line-based scans and every offset in this module depend on them
  const blank = (from, to) => {
    for (let k = Math.max(from, 0); k < Math.min(to, out.length); k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };
  // is a long bracket `[[` / `[==[` opening at i? -1 if not, else the number of '='
  const longOpen = (i) => {
    if (s[i] !== '[') return -1;
    let k = i + 1, eq = 0;
    while (s[k] === '=') { eq++; k++; }
    return s[k] === '[' ? eq : -1;
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '-' && s[i + 1] === '-') {
      const eq = longOpen(i + 2);
      if (eq < 0) {
        const nl = s.indexOf('\n', i);
        blank(i, nl < 0 ? s.length : nl);
        i = nl < 0 ? s.length : nl;
        continue;
      }
      const close = s.indexOf(']' + '='.repeat(eq) + ']', i + 4 + eq);
      // the delimiters themselves are kept, so brackets stay balanced for every scan below
      blank(i + 4 + eq, close < 0 ? s.length : close);
      i = close < 0 ? s.length : close + eq + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < s.length && s[k] !== c && s[k] !== '\n') k += s[k] === '\\' ? 2 : 1;
      if (!keepShortStrings) blank(i + 1, k);
      i = k + 1;
      continue;
    }
    const eq = longOpen(i);
    if (eq >= 0) {
      const close = s.indexOf(']' + '='.repeat(eq) + ']', i + eq + 2);
      blank(i + eq + 2, close < 0 ? s.length : close);
      i = close < 0 ? s.length : close + eq + 2;
      continue;
    }
    i++;
  }
  return out.join('');
}

// ---- which address this file itself hands to the executor --------------------------------------
// `proven` says a fetch-to-execute edge exists somewhere in the file. This answers the sharper
// question - *which* of the addresses sits on one. Two shapes are accepted, and only these: the
// fetch call is inside the executing call's own parentheses, or the name that receives a fetch
// response is used in an executing call's argument list. A name that merely could hold a response
// is not a link, and that restriction is what keeps ordinary code out of the answer - a webhook
// POST sitting next to an unrelated loadstring must produce nothing.
const FETCH_CALLEE = /^(?:HttpGetAsync|HttpGet|HttpPost|GetAsync|http_request|httpget|request)$/;
const EXEC_CALLEE = /^(?:loadstring|load)$/;
// `request` is only an HTTP call in an executor environment. A file that defines its own `request`
// is talking about something else, and that definition is in the same text, so refusing here is a
// fact about this file rather than a guess about what the author meant.
const GENERIC_FETCH = new Set(['request', 'http_request', 'httpget']);
const ARG_WINDOW = 1200;
const TRACE_HOPS = 3;
const IDENT_G = new RegExp(IDENT, 'g');
const esc = (n) => String(n).replace(/\$/g, '\\$');

function readArgs(text, openIdx) {
  let depth = 0, q = '';
  for (let i = openIdx; i < text.length && i - openIdx <= ARG_WINDOW; i++) {
    const c = text[i];
    if (q) { if (c === q && text[i - 1] !== '\\') q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return { close: i };
    }
  }
  return null;
}

// comma-separated value spans of an assignment, positions not text: the same slice is read twice
// below, once from the code copy (shape) and once from the original (addresses).
function valueSpans(text, from, to) {
  const out = [];
  let depth = 0, q = '', cur = from;
  for (let i = from; i < to; i++) {
    const c = text[i];
    if (q) { if (c === q && text[i - 1] !== '\\') q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push([cur, i]); cur = i + 1; }
  }
  out.push([cur, to]);
  return out.filter(([a, b]) => text.slice(a, b).trim().length);
}

function assignSpans(text) {
  const map = new Map();
  const re = new RegExp('(?:local\\s+)?((?:' + IDENT + '\\s*,\\s*){0,8}' + IDENT + ')\\s*=\\s*([^\\n]{1,400})', 'g');
  let m;
  while ((m = re.exec(text))) {
    const names = splitTop(m[1]);
    const from = m.index + m[0].length - m[2].length;
    const spans = valueSpans(text, from, from + m[2].length);
    // one call on the right feeds every name on the left (`local ok, body = pcall(...)`); a literal
    // list pairs by position (`local get, run = game.HttpGet, loadstring`)
    const each = spans.length === 1 && names.length > 1 ? names.map(() => spans[0]) : spans;
    for (let i = 0; i < names.length && i < each.length; i++) {
      if (!map.has(names[i])) map.set(names[i], []);
      map.get(names[i]).push(each[i]);
    }
  }
  return map;
}

// the names a statement captures the call's values into, given the offset of that call
function resultNames(text, at) {
  const prefix = text.slice(text.lastIndexOf('\n', at) + 1, at);
  let depth = 0, q = '';
  for (let i = 0; i < prefix.length; i++) {
    const c = prefix[i];
    if (q) { if (c === q && prefix[i - 1] !== '\\') q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (c === '=' && depth === 0 && prefix[i + 1] !== '=' && !'=~<>'.includes(prefix[i - 1] || '')) {
      const lhs = prefix.slice(0, i).replace(/^\s*local\s+/, '').trim();
      if (!/^[A-Za-z_][A-Za-z0-9_,\s]*$/.test(lhs)) return [];
      const names = splitTop(lhs);
      const wrapped = /^pcall\s*\(\s*(?:function\s*\([^)]*\)\s*return\s*)?$/.test(prefix.slice(i + 1).trim())
        || /pcall\s*\($/.test(prefix);
      // pcall(ok, result, ...) - the first captured name is the status flag, never the response
      return wrapped && names.length > 1 ? names.slice(1) : names;
    }
  }
  return [];
}

function executedUrls(code, data, urls, pools) {
  const spans = assignSpans(code);
  const defined = new Set();
  for (const m of code.matchAll(new RegExp('function\\s+(' + IDENT + ')\\s*[({=]', 'g'))) defined.add(m[1]);
  for (const m of code.matchAll(new RegExp('(?:local\\s+)?(' + IDENT + ')\\s*=\\s*function\\b', 'g'))) defined.add(m[1]);
  const execAlias = new Set();
  const fetchAlias = new Set();
  for (const [name, list] of spans) {
    for (const [a, b] of list) {
      const v = code.slice(a, b);
      if (EXEC_REF.test(v)) execAlias.add(name);
      else if (FETCH_REF.test(v)) fetchAlias.add(name);
    }
  }
  // a folded pool produces text the way a literal does: `local u = D(t)` hands the decoded address
  // to `u`, so an address inside the pool is on the same footing as one written out in plaintext.
  const poolUrls = new Map();
  for (const p of pools || []) {
    const found = [];
    for (const s of p.strings) for (const u of urlsIn(s.value)) if (!found.includes(u)) found.push(u);
    if (found.length) poolUrls.set(p.fn, found);
  }

  // a variable the file rewrites (`u = u .. "?rjr=" .. tostring(n)`, `u = u:gsub(...)`) is not the
  // address that goes out on the wire, so the trace marks everything reached through it as a prefix.
  const REWRITE = /\.\.|[:%.]gsub\b|[:%.]format\b/;
  const rewritten = new Set();
  for (const [name, list] of spans) {
    for (const [a, b] of list) if (REWRITE.test(code.slice(a, b))) { rewritten.add(name); break; }
  }

  const sites = [];
  for (const m of code.matchAll(/([A-Za-z_][A-Za-z0-9_.:]*)\s*\(/g)) {
    // the last name segment, whether the call is written `f(`, `a.f(` or `game:f(`
    const last = m[1].split(/[.:]/).pop();
    const generic = GENERIC_FETCH.has(last) && defined.has(last);
    const isFetch = !generic && (FETCH_CALLEE.test(last) || fetchAlias.has(last) || fetchAlias.has(m[1]));
    const isExec = EXEC_CALLEE.test(last) || execAlias.has(last) || execAlias.has(m[1]);
    if (!isFetch && !isExec && last !== 'pcall') continue;
    const open = m.index + m[0].length - 1;
    const got = readArgs(code, open);
    if (!got) continue;
    sites.push({ full: m[1], callee: last, at: m.index, open, close: got.close, args: [open + 1, got.close], isFetch, isExec });
  }
  // `pcall(get, game, url)` hands the fetcher to pcall instead of calling it, so the fetch call has
  // no parentheses of its own: the pcall site is the call, and its first argument says who runs.
  for (const s of sites) {
    if (s.callee !== 'pcall') continue;
    const parts = valueSpans(code, s.args[0], s.args[1]);
    if (!parts.length) continue;
    const head = code.slice(parts[0][0], parts[0][1]).trim();
    if (!s.isExec && (execAlias.has(head) || execAlias.has(s.full))) {
      s.isExec = true;
      const rest = parts.length > 1 ? parts[1][0] : parts[0][1];
      s.args = [rest, s.args[1]];
    } else if (!s.isFetch && (fetchAlias.has(head) || fetchAlias.has(s.full))) s.isFetch = true;
  }

  const execSites = sites.filter((s) => s.isExec);
  const execIdents = new Set();
  for (const s of execSites) {
    for (const x of code.slice(s.args[0], s.args[1]).matchAll(IDENT_G)) execIdents.add(x[0]);
  }

  const resolve = (from, to, depth, seen, mut, found, marked) => {
    const add = (u) => {
      if (!found.includes(u)) found.push(u);
      if (mut && !marked.includes(u)) marked.push(u);
    };
    for (const u of urlsIn(data.slice(from, to))) add(u);
    if (depth <= 0) return;
    for (const x of code.slice(from, to).matchAll(IDENT_G)) {
      const n = x[0];
      if (seen.has(n)) continue;
      seen.add(n);
      if (poolUrls.has(n) && new RegExp('(?:^|[^A-Za-z0-9_.])' + esc(n) + '\\s*\\(').test(code.slice(from, to))) {
        for (const u of poolUrls.get(n)) add(u);
      }
      // a name the file rewrites carries a value this trace cannot see, so everything reached through
      // it is only a prefix of what the request will ask for.
      const childMut = mut || rewritten.has(n);
      for (const [a, b] of spans.get(n) || []) resolve(a, b, depth - 1, seen, childMut, found, marked);
    }
  };

  const executed = [];
  const mutated = [];
  for (const s of sites) {
    if (!s.isFetch) continue;
    const nested = execSites.some((e) => s.at >= e.open && s.at <= e.close);
    // The response variable usually sits on the fetch call's own line (`local ok, body = pcall(...)`),
    // but the same statement spread over lines puts it on the enclosing call instead - and this tool
    // hands back reformatted files, so a role that vanished because of indentation would be a claim
    // about layout, not about the program.
    const holders = [s];
    for (const o of sites) if (o !== s && s.at > o.open && s.at < o.close) holders.push(o);
    const byName = holders.some((o) => resultNames(code, o.at).some((n) => execIdents.has(n)));
    if (!nested && !byName) continue;
    const found = [];
    const marked = [];
    resolve(s.args[0], s.args[1], TRACE_HOPS, new Set([s.callee]), false, found, marked);
    for (const u of found) {
      if (!urls.includes(u)) continue;
      if (!executed.includes(u)) executed.push(u);
      if (marked.includes(u) && !mutated.includes(u)) mutated.push(u);
    }
  }
  return { executed, mutated };
}

// ---- which name in the file is actually an HTTP call ------------------------------------------
// `FETCH_APIS` used to be a text search: a script that only ever held `local HttpService =
// game:GetService("HttpService")` for its JSON encoding was announced as carrying an HTTP fetch
// API, because the word appears. A service handle is not a request. This reports a name only where
// the file calls it, calls a method of it, or passes the function itself somewhere - all three are
// positions a name can only hold if it is being used as a callable.
// name as written -> the FETCH_APIS row it proves. `syn.request` is matched by its own branch below,
// so the bare `request` here belongs to no printed row and correctly drops out of the list.
const API_NAME = new Map([
  ['HttpGetAsync', 'HttpGetAsync'],
  ['HttpGet', 'HttpGet'],
  ['HttpPost', 'HttpPost'],
  ['HttpService', 'HttpService'],
  ['http_request', 'http_request'],
  ['request', 'request'],
  ['GetAsync', 'HttpService'],
  ['PostAsync', 'HttpService'],
]);
// the same name NOT being called: `local get = game.HttpGet`, `return (syn and syn.request) or
// http_request`, `if game.HttpPost then` - every one of these reads the name as a value, which a
// declaration or a table key does not.
const BARE_REF = new RegExp('(?:\\b' + IDENT + '[.:%])?(' + [...API_NAME.keys()].join('|') + ')\\b(?!\\s*\\()', 'g');
const SYN_REF = /\bsyn\.(request|HttpGet|HttpGetAsync|HttpPost)\b/g;
// the head of a function definition, with or without its name, a Luau generic list and a method path
const FUNC_HEAD = new RegExp('^\\s*(?:<' + IDENT + '(?:\\s*,\\s*' + IDENT + ')*>)?\\s*(?:' + IDENT + ')?(?:[.:]' + IDENT + ')*\\s*\\(', '');
// the names on the left of an assignment, including every name of a `local a, b = ...` list
const BIND_LHS = new RegExp('(?:local\\s+)?((?:' + IDENT + '\\s*,\\s*)*' + IDENT + ')\\s*=(?!=)', 'g');

// Names this file binds for itself. A bare reference to one of them is the file's own value wearing
// an API's clothes - `local HttpService = game:GetService("HttpService")` declares the name, so the
// text of it must not become a claim that the file carries a fetch API. Used ONLY by the bare
// branch: `game:HttpGet(` and `HttpService:GetAsync(` are the engine's own call paths however the
// file names its locals, and refusing them there would drop true claims.
function boundNames(text) {
  const out = new Set();
  for (const m of text.matchAll(BIND_LHS)) for (const n of m[1].matchAll(IDENT_G)) out.add(n[0]);
  for (const m of text.matchAll(new RegExp('function\\s+(' + IDENT + ')', 'g'))) out.add(m[1]);
  for (const m of text.matchAll(new RegExp('(' + IDENT + ')\\s*=\\s*function\\b', 'g'))) out.add(m[1]);
  for (const m of text.matchAll(/\bfunction\b/g)) {
    const head = FUNC_HEAD.exec(text.slice(m.index + 8, m.index + 120));
    if (!head) continue;
    const got = readArgs(text, m.index + 8 + head.index + head[0].length - 1);
    if (!got) continue;
    for (const [a, b] of valueSpans(text, m.index + 8 + head.index + head[0].length, got.close)) {
      const p = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(a, b).trim());
      if (p) out.add(p[0]);
    }
  }
  return out;
}

function fetchEvidence(code) {
  const named = new Set();
  const bound = boundNames(code);
  for (const m of code.matchAll(new RegExp('(' + IDENT + '(?:[.:%]' + IDENT + ')*)\\s*\\(', 'g'))) {
    const parts = m[1].split(/[.:%]/);
    const last = parts[parts.length - 1];
    if (API_NAME.has(last)) {
      if (parts.length === 1 && bound.has(last)) {
        // a bare call to a name this file defines for itself is the file's own function
      } else if (last === 'GetAsync' || last === 'PostAsync') {
        // `JSONEncode` on an HttpService is not a request; `GetAsync` on one is, so a method call must
        // name the service as its receiver before HttpService counts.
        if (parts[0] === 'HttpService') named.add('HttpService');
      } else named.add(API_NAME.get(last) || last);
    }
    if (m[1] === 'syn.request') named.add('syn.request');
  }
  // A name read as a value is used as a callable even where nothing calls it here: handed to another
  // call, returned from a resolver, tested for existence, chosen out of an `or` chain. The bound-name
  // set is what keeps the same scan off the declarations that merely write the name.
  for (const m of code.matchAll(BARE_REF)) {
    if (bound.has(m[1])) continue;
    named.add(API_NAME.get(m[1]) || m[1]);
  }
  // `syn.request` is the executor's own path, so a local that happens to be named `request` does not
  // make it the file's - only binding `syn` itself would.
  for (const m of code.matchAll(SYN_REF)) if (!bound.has('syn')) named.add('syn.' + m[1]);
  const order = FETCH_APIS.map(([n]) => n);
  return { apis: order.filter((n) => named.has(n)) };
}

// ---- the address this file sends rather than fetches back --------------------------------------
// A URL standing in the `Url` field of a table that is handed to a requester is a *request*, and a
// request is not code arriving to be run. Distinguishing them is a shape fact: the key, the table,
// and the call that receives it are all in this file. Nothing here claims intent (telemetry, a key
// server, a game API are all invisible from the text) - only which side of the wire the file puts it on.
function requestTargets(code, data, urls) {
  const defined = new Set();
  for (const m of code.matchAll(new RegExp('function\\s+(' + IDENT + ')\\s*[({=]', 'g'))) defined.add(m[1]);
  for (const m of code.matchAll(new RegExp('(?:local\\s+)?(' + IDENT + ')\\s*=\\s*function\\b', 'g'))) defined.add(m[1]);
  const isRequester = (path) => {
    const last = path[path.length - 1];
    if (GENERIC_FETCH.has(last)) return !defined.has(last);   // a `request` this file writes is not the executor's
    if (last === 'GetAsync' || last === 'PostAsync') return path[0] === 'HttpService';
    return FETCH_CALLEE.test(last) || (path[0] === 'syn' && last === 'request');
  };
  const found = [];
  for (const m of code.matchAll(new RegExp('(' + IDENT + '(?:[.:%]' + IDENT + ')*)\\s*\\(', 'g'))) {
    const open = m.index + m[0].length - 1;
    const got = readArgs(code, open);
    if (!got) continue;
    const parts = m[1].split(/[.:%]/);
    const spans = valueSpans(code, open + 1, got.close);
    const isTable = (a, b) => code.slice(a, b).trim().startsWith('{');
    const tables = spans.filter(([a, b]) => isTable(a, b));
    if (!tables.length) continue;
    const others = spans.filter(([a, b]) => !isTable(a, b)).map(([a, b]) => code.slice(a, b).trim());
    // `spawn(request, { Url = … })` names the requester as an argument instead of as the callee, so
    // either side of the call proves it - but only when the name is not one this file writes itself.
    const named = (t) => (/^[A-Za-z_][A-Za-z0-9_]*(?:[.:%][A-Za-z_][A-Za-z0-9_]*)*$/.test(t) ? isRequester(t.split(/[.:%]/)) : false);
    if (!isRequester(parts) && !others.some(named)) continue;
    for (const [ta, tb] of tables) {
      const at = [];
      // `Url =` written bare is code, so the shape reading sees the key.
      for (const k of code.slice(ta, tb).matchAll(/(?:^|[^\w'"])[Uu][Rr][Ll]\s*=\s*/g)) at.push(ta + k.index + k[0].length);
      // `['Url'] =` is a string used as a key, which that same reading blanks. Look for the shape in
      // the value reading, then require the brackets to still be there in the shape reading at those
      // offsets: text that is itself inside a longer string literal has been blanked there, so it
      // cannot pass for a field.
      for (const k of data.slice(ta, tb).matchAll(/\[\s*['"][Uu][Rr][Ll]['"]\s*\]\s*=\s*/g)) {
        const s = ta + k.index;
        if (code[s] !== '[' || code[s + k[0].lastIndexOf(']')] !== ']') continue;
        at.push(s + k[0].length);
      }
      for (const p of at) {
        // the quote lives in `data`; `code` has every string body blanked, which is exactly why the
        // shape scan and the value scan are two different readings of one file
        const q = data[p];
        if (q !== '"' && q !== "'") continue;        // a variable in the Url field tells us nothing to list
        let end = p + 1;
        while (end < data.length && data[end] !== q && data[end] !== '\n') end += data[end] === '\\' ? 2 : 1;
        for (const u of urlsIn(data.slice(p + 1, end))) if (urls.includes(u) && !found.includes(u)) found.push(u);
      }
    }
  }
  return found;
}

// ---- the address this file only shows the beginning of ------------------------------------------
// `'https://host/api/getkey?hwid=' .. tick()`: the literal is what the file *starts* the request
// with, and the rest is computed at run time. That is a fact about two adjacent tokens, so it is
// provable here even when the value being appended is not; the listed address must never be pasted
// back as if it were the whole request.
function literalSpans(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '[') {
      let k = i + 1, eq = 0;
      while (text[k] === '=') { eq++; k++; }
      if (text[k] === '[') {
        const close = text.indexOf(']' + '='.repeat(eq) + ']', k + 1);
        i = close < 0 ? text.length : close + eq + 2;
        continue;
      }
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      if (text[k] === c) out.push([i, k]);
      i = k + 1;
      continue;
    }
    i++;
  }
  return out;
}

function concatAppended(code, data, urls) {
  const found = [];
  for (const [a, b] of literalSpans(data)) {
    const after = code.slice(b + 1, b + 9);
    if (!/^\s*\.\./.test(after)) continue;
    // `"a=" .. "https://host/getkey?hwid=" .. tick()` - the address is a piece in the middle of the
    // build: what stands before it is not part of this literal, so this file proves no beginning
    // here. The bucket says "what is listed is the beginning of what the file builds"; a mid-chain
    // piece would make that false, so it is refused rather than renamed into a third claim.
    const before = code.slice(Math.max(0, a - 9), a);
    if (/\.\.\s*$/.test(before)) continue;
    for (const u of urlsIn(data.slice(a + 1, b))) if (urls.includes(u) && !found.includes(u)) found.push(u);
  }
  return found;
}

function analyze(text) {
  const src = String(text);
  // two readings of one file: `code` carries calls and shape, `data` carries what a program-text
  // value expands to. Addresses themselves are read from the original, because that is where they
  // are written - inside a string, and a file may show an address it never uses.
  const code = blankBodies(src, false);
  const data = blankBodies(src, true);
  const evidence = fetchEvidence(code);
  const fetchApis = evidence.apis;
  const execCalls = (code.match(EXEC_CALL) || []).length;
  // Folded strings only change an answer when this file both fetches and executes - and the whole
  // point is the case where the address is *inside* the pool, so a `http` text search would be
  // exactly the wrong gate to put in front of it.
  const pools = fetchApis.length && execCalls ? foldPools(code) : [];
  const decoded = [];
  for (const p of pools) for (const s of p.strings) for (const u of urlsIn(s.value)) if (!decoded.includes(u)) decoded.push(u);
  const literal = urlsIn(src);
  const urls = [];
  for (const u of [...literal, ...decoded]) if (!urls.includes(u)) urls.push(u);
  // `decoded` counts what the pool contained; `newUrls` counts what folding *exposed*. A loader can
  // carry the same address twice, once scrambled and once in plaintext (measured on one: 4 literal,
  // 1 folded, all 1 already in the plaintext), and then "only visible after folding" would be a
  // claim about a discovery this pass did not make.
  const newUrls = decoded.filter((u) => !literal.includes(u));
  const via = nestedFetch(code) ? 'nested' : localVarFetch(code) ? 'local-var' : aliasEdge(code) ? 'alias' : null;
  const level = urls.length && fetchApis.length && execCalls ? (via ? 'proven' : 'named') : null;
  // Roles are only claimed on top of the verdict, never beside a `named` one: at `named` we have
  // deliberately not said that the fetched text is what runs, so naming which address "is executed"
  // would be a stronger claim than the level above it supports. `executedMutated` is the subset whose
  // variable the file rewrites before the call, so the listed address is a prefix of the request.
  const roles = level === 'proven' ? executedUrls(code, data, urls, pools) : { executed: [], mutated: [] };
  // Both of these are one-step-shape facts about the file's own text, and both are only reached when
  // the verdict above is `proven`: a `named` file has not been told it executes anything, so sorting
  // its addresses by what they are *for* would be a stronger claim than its own level supports.
  // Neither is allowed to be summed with the others: one address can genuinely be in two of these
  // lists at once, and each line below counts exactly its own set.
  const sentUrls = level === 'proven' ? requestTargets(code, data, urls) : [];
  const prefixedUrls = level === 'proven' ? concatAppended(code, data, urls) : [];
  return {
    level,
    via,
    fetchApis,
    execCalls,
    urls,
    literalUrls: literal,
    decodedUrls: decoded,
    newUrls,
    executed: roles.executed,
    executedMutated: roles.mutated,
    sentUrls,
    prefixedUrls,
    pools,
    decodedStrings: pools.reduce((a, p) => a + p.strings.length, 0),
    skipped: pools.reduce((a, p) => a + p.skipped, 0),
  };
}

// A decoded pool is a stranger's bytes on its way into a comment line of a file the user will
// run. Nothing that could end the comment (CR/LF) or retitle the window may survive.
const SHOW_MAX = 96;
function show(value, max = SHOW_MAX) {
  let out = '';
  for (const ch of String(value)) {
    const c = ch.codePointAt(0);
    if (c === 10 || c === 13) out += '\\n';
    else if (c < 0x20 || c === 0x7f || c > 0xfffd) out += '\\x' + c.toString(16).padStart(2, '0');
    else out += ch;
    if (out.length > max) return out.slice(0, max) + '...';
  }
  return out;
}

// The same rule the dispatcher applies to a link it prints (auto-decompile.py::redact_url, whose
// secret-name list this regex mirrors on purpose): a protected-script URL often carries the buyer's
// own key in the query string, and a delivered header is a file the user may screenshot or share.
// Masking is on the display path only; this module never fetches, so nothing functional is touched.
const SECRET_QUERY = /key|token|secret|pass|pwd|auth|credential|session|sid|sig|bearer|cookie/i;

// A credential can sit in the PATH instead of the query, and for the addresses these scripts post to
// that is the usual shape: a Discord webhook is `/api/webhooks/<id>/<token>`, where the token is not
// *named* like a secret at all, it is simply the segment after one. So a segment whose name reads
// like a secret sink hides the segment that follows it. Everything else about the address stays
// printable, because the user is meant to see *that* a webhook is being posted to.
const SECRET_SEGMENT = /^(?:webhooks?|web_hooks?|tokens?|secrets?|passwords?|pwds?|credentials?|auth|authorizations?|sessions?|bearers?|api_?keys?|access_?keys?|private_?keys?)$/i;

// The mask is a printed word, so it comes from the catalogue like every other printed word. #275:
// this was `const URL_MASK = '<已遮罩>'`, which made a DEOB_LANG=en run write a Chinese token into the
// file it delivered - and tests/zh.test.js could not see it, because that guard compares message
// keys against each other and a module constant is not a key.
function urlMask() { return i18n.t('urlMask'); }

function redactPath(url) {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(String(url));
  if (!m) return String(url);
  const segs = (m[2] || '').split('/');
  let hiding = false, masked = 0;
  for (let i = 1; i < segs.length; i++) {
    // everything after a segment named like a secret sink is the secret: Discord's webhook address
    // is `/api/webhooks/<id>/<token>`, where the token is not named, it is just the next part.
    if (hiding) { if (segs[i]) { segs[i] = urlMask(); masked++; } continue; }
    if (segs[i] && SECRET_SEGMENT.test(segs[i - 1])) { hiding = true; if (segs[i].length >= 8) { segs[i] = urlMask(); masked++; } }
  }
  return masked ? m[1] + segs.join('/') + (m[3] || '') + (m[4] || '') : String(url);
}

function redactUrl(url) {
  const s = String(url);
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)?([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(s);
  if (!m) return s;
  let authority = m[2] || '';
  if (authority.includes('@')) {
    const at = authority.lastIndexOf('@');
    const creds = authority.slice(0, at);
    const colon = creds.indexOf(':');
    if (colon >= 0) authority = creds.slice(0, colon + 1) + urlMask() + '@' + authority.slice(at + 1);
  }
  const query = m[4] ? '?' + m[4].slice(1).split('&').map((pair) => {
    const eq = pair.indexOf('=');
    return eq > 0 && SECRET_QUERY.test(pair.slice(0, eq)) ? pair.slice(0, eq + 1) + urlMask() : pair;
  }).join('&') : '';
  // the path rule runs over the composed string, so one call is the whole display rule: the query
  // half, the host part, and the segment after a sink. deob.js's address list and the MoonVeil
  // carrier's string list both come through here, so neither can be the one that forgot a half.
  return redactPath((m[1] || '') + authority + (m[3] || '') + query + (m[5] || ''));
}

// An address is shown so the user can decide to fetch it themselves, so it gets a longer room than
// a pool string does - a cut address cannot be pasted back, and the note's closing sentence asks
// for it. The escaping is the same because both go into the same kind of comment line.
const URL_SHOW_MAX = 200;
function displayUrl(url) {
  return show(redactUrl(url), URL_SHOW_MAX);
}

module.exports = { analyze, foldPools, urlsIn, show, constInt, printableBytes, redactUrl, redactPath,
  SECRET_SEGMENT, urlMask, displayUrl, blankBodies,
  foldIntoText, carriersOf, foldView, longStrings };

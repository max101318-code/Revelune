'use strict';
// Static recovery for "ZERO Obfuscator" style scripts: strings are RC4-encrypted into
// arrays and fetched through  (POOL[i] or DECODE(i)). Everything needed is in the file,
// so nothing is executed. Names are randomised per build, so they are discovered by shape.

const exprvm = require('./exprvm');

const NUM = String.raw`(?:\d+|\(\s*\d+\s*[+\-*]\s*\d+\s*\))`;

function evalConst(expr) {
  const m = /^\(?\s*(\d+)\s*(?:([+\-*])\s*(\d+)\s*)?\)?$/.exec(expr.trim());
  if (!m) return null;
  const a = Number(m[1]);
  if (m[2] === undefined) return a;
  const b = Number(m[3]);
  return m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b;
}

function parseNumList(body) {
  const out = [];
  for (const t of body.split(',')) { const s = t.trim(); if (s) out.push(Number(s)); }
  return out;
}

// reads {...} balanced from index of '{'; returns [innerText, endIndex]
function balanced(src, i) {
  let d = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return [src.slice(i + 1, j), j + 1]; }
  }
  return null;
}

// `extra` is the v2.21 second round-key table: k[i]=(key[i]+extra[i%#extra]+seed)%256.
// Absent (v2.0) it degrades to the original k[i]=(key[i]+seed)%256 byte for byte.
function rc4(key, seed, data, extra) {
  const k = key.map((x, i) => (x + (extra && extra.length ? extra[i % extra.length] : 0) + seed) % 256);
  const s = new Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0; const l = k.length;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + k[i % l]) % 256; [s[i], s[j]] = [s[j], s[i]]; }
  let a = 0, b = 0; const out = Buffer.alloc(data.length);
  for (let p = 0; p < data.length; p++) {
    a = (a + 1) % 256; b = (b + s[a]) % 256; [s[a], s[b]] = [s[b], s[a]];
    out[p] = data[p] ^ s[(s[a] + s[b]) % 256];
  }
  return out;
}

// --- ZERO v2.21 ---------------------------------------------------------------
// The v2.21 build adds a second key table whose entries are compile-time bit32
// expressions, e.g.  local R={} R[1]=(bit32.band(172,210))%256 ...
// Everything is a constant, so it is recovered statically - no execution.  JS
// bitwise ops are 32-bit and match Lua 5.1's bit32 for these operands.
// p724：ROUND2 是產生器自己寫進碼的編譯期常數，運算子不限於四則位元組那一組。
// 這張表逐個對應 Lua 5.1 bit32 的語意（JS 位元運算先轉 int32，與 bit32 一致）；
// 沒列在表裡的運算子一律回 null，讓 indexedConstTable() 拒收整份殼，而不是猜一個值。
const BIT32_OPS = {
  band: { args: 2, fn: (a, b) => (a & b) >>> 0 },
  bor: { args: 2, fn: (a, b) => (a | b) >>> 0 },
  bxor: { args: 2, fn: (a, b) => (a ^ b) >>> 0 },
  lrotate: { args: 2, fn: (a, n) => (((a << n) | (a >>> (32 - n))) >>> 0) },
  // 算術右移把 a 當 signed int32；JS 的 >> 正是這個語意，再用 >>>0 轉回無號。
  arshift: { args: 2, fn: (a, n) => (a >> n) >>> 0 },
  // 右輪轉要同時取高低兩段，32-n 為 32 時 JS 位移會先 mod 32，結果恰好等於 n=0 的身分。
  rrotate: { args: 2, fn: (a, n) => (((a >>> n) | (a << (32 - n))) >>> 0) },
  // bnot 只有一個引數；~a 在 JS 已是 signed int32，>>>0 取回無號表示。
  bnot: { args: 1, fn: (a) => (~a) >>> 0 },
};
function staticBitExpr(expr) {
  const m = /^\s*bit32\.(\w+)\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)\s*(?:%\s*256\s*)?$/.exec(expr);
  if (!m) return null;
  const op = BIT32_OPS[m[1]];
  if (!op) return null;
  const hasB = m[3] !== undefined;
  if (op.args === 1 ? hasB : !hasB) return null;
  const a = Number(m[2]);
  const b = hasB ? Number(m[3]) : undefined;
  return op.fn(a, b) % 256;
}
// A table filled by indexed constant assignments rather than a flat literal.
// Every indexed assignment to `name` must be captured and must resolve to a static
// constant: an assignment the shape check skips (e.g. `_R[5]=(os.time()%256)`) would
// otherwise leave a hole that a "no undefined slots" test cannot see once later
// entries fill the gap, and the keystream would be silently wrong.
function indexedConstTable(src, name) {
  const idxRe = new RegExp(String.raw`\b${name}\s*\[\s*(\d+)\s*\]\s*=`, 'g');
  const total = new Set();
  let im;
  while ((im = idxRe.exec(src)) !== null) total.add(Number(im[1]));
  const out = [];
  const re = new RegExp(String.raw`\b${name}\s*\[\s*(\d+)\s*\]\s*=\s*\(([^()]+(?:\([^()]*\)[^()]*)*)\)\s*%\s*256`, 'g');
  let m, seen = 0;
  while ((m = re.exec(src)) !== null) {
    const i = Number(m[1]);
    if (!Number.isInteger(i) || i < 1 || i > 64) return null;
    const v = staticBitExpr(m[2].trim());
    if (v === null) return null;
    out[i - 1] = v; seen++;
  }
  // a hole is a refusal, and so is any assignment the shape check did not account for
  if (!seen || out.length !== seen) return null;
  if (total.size !== seen) return null;
  for (let i = 0; i < seen; i++) if (out[i] === undefined) return null;
  return out;
}

function luaString(buf) {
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

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);

// True when the reference at `offset` sits where Lua wants a method name:  obj:(POOL[..] or F(..))
// The `::` of a label is two colons, and only the second one would be adjacent here.
function isMethodName(src, offset) {
  let k = offset - 1;
  while (k >= 0 && /[ \t\r\n]/.test(src[k])) k--;
  return k > 0 && src[k] === ':' && src[k - 1] !== ':';
}

// Returns { ok, reason?, text, stats }.  `source` is the file read as latin1.
function decode(source) {
  // 1) the decoder wrapper:  local F=function(i) local v=Z(SEEDS[i],CIPHER[i]) POOL[i]=v return v end
  const w = /local\s+(\w+)\s*=\s*function\s*\(\s*(\w+)\s*\)\s*local\s+(\w+)\s*=\s*(\w+)\s*\(\s*(\w+)\s*\[\s*\2\s*\]\s*,\s*(\w+)\s*\[\s*\2\s*\]\s*\)\s*(\w+)\s*\[\s*\2\s*\]\s*=\s*\3\s*return\s+\3\s+end/.exec(source);
  if (!w) return { ok: false, reason: 'string decoder wrapper not found' };
  const [, F, , , Z, SEEDS, CIPHER, POOL] = w;

  // 2) RC4 routine Z: v2.0 shape first; v2.21 adds a second key table in k[i].
  //    v2.0:  k[i]=(KEY[i]+s)%256
  //    v2.21: k[i]=(KEY[i]+EXTRA[((i-1)%8)+1]+s)%256
  let z = new RegExp(String.raw`local\s+${Z}\s*=\s*function\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*local\s+(\w+)\s*=\s*\{\}\s*for\s+(\w+)\s*=\s*1\s*,\s*#(\w+)\s*do\s*\3\[\4\]\s*=\s*\(\5\[\4\]\s*\+\s*\1\)\s*%\s*256`).exec(source);
  let extra = null;
  if (!z) {
    // The second addend may be any indexed read of a table; its index expression is
    // intentionally not pinned (builders vary it), but the table must resolve to
    // static bit32 constants and the swap step must still be present.
    z = new RegExp(String.raw`local\s+${Z}\s*=\s*function\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*local\s+(\w+)\s*=\s*\{\}\s*for\s+(\w+)\s*=\s*1\s*,\s*#(\w+)\s*do\s*\3\[\4\]\s*=\s*\(\5\[\4\]\s*\+\s*(\w+)\s*\[[^\]]+\]\s*\+\s*\1\)\s*%\s*256`).exec(source);
    if (z) extra = indexedConstTable(source, z[6]);
    if (!z || !extra) return { ok: false, reason: 'RC4 routine shape not recognised' };
  }
  const KEY = z[5];
  if (!/%\s*256\s*(?:\w+\[\w+\],\s*\w+\[\w+\]\s*=\s*\w+\[\w+\],\s*\w+\[\w+\])/.test(source.slice(z.index, z.index + 900))) {
    return { ok: false, reason: 'RC4 swap step not found' };
  }

  // 3) data tables
  const flat = (name) => {
    const m = new RegExp(String.raw`local\s+${name}\s*=\s*\{`).exec(source);
    if (!m) return null;
    const r = balanced(source, m.index + m[0].length - 1);
    return r ? parseNumList(r[0]) : null;
  };
  const key = flat(KEY), seeds = flat(SEEDS);
  if (!key || !seeds) return { ok: false, reason: 'key or seed table not found' };
  const cm = new RegExp(String.raw`local\s+${CIPHER}\s*=\s*\{`).exec(source);
  if (!cm) return { ok: false, reason: 'cipher table not found' };
  const cr = balanced(source, cm.index + cm[0].length - 1);
  const ciphers = []; {
    const body = cr[0]; let i = 0;
    while (i < body.length) {
      if (body[i] === '{') { const r = balanced(body, i); ciphers.push(parseNumList(r[0])); i = r[1]; } else i++;
    }
  }
  if (ciphers.length !== seeds.length) return { ok: false, reason: `table size mismatch (${seeds.length} seeds, ${ciphers.length} ciphers)` };

  // 4) decrypt everything once (v2.21 passes the static second round-key table)
  const plain = ciphers.map((c, i) => rc4(key, seeds[i], c, extra));

  // 5) rewrite every  (POOL[expr] or F(expr))
  //
  // Where the reference sat decides what the decoded string may look like, and getting that
  // wrong turns a working file into a syntax error the parse gate then refuses:
  //   `(_M[1] or _F(1))("x")`  is a call whose prefix is an expression, so it becomes
  //                             `("print")("x")` - a bare `"print"("x")` is not Lua at all
  //   `game:(_M[3] or _F(3))` is a method name, which every Lua dialect requires to be an
  //                             identifier: `game:GetService(...)`, never `game:"GetService"`.
  //   `(_M[1] or _F(1)).x`    is the base of a field/method/index, and a string literal is only
  //                             a legal prefix there once it is parenthesised.
  // A method name that is not an identifier cannot be expressed there at all, so that site is
  // left as it was and counted in notReplaced rather than silently broken.
  let hits = 0, bad = 0;
  const re = new RegExp(String.raw`\(\s*${POOL}\s*\[\s*(${NUM})\s*\]\s*or\s*${F}\s*\(\s*(${NUM})\s*\)\s*\)`, 'g');
  let text = source.replace(re, (all, a, b, offset) => {
    const i = evalConst(a), j = evalConst(b);
    if (i === null || i !== j || !plain[i - 1]) { bad++; return all; }
    const quoted = luaString(plain[i - 1]);
    const raw = plain[i - 1].toString('latin1');
    if (isMethodName(source, offset)) {
      if (!IDENT.test(raw) || KEYWORDS.has(raw)) { bad++; return all; }
      hits++; return raw;
    }
    hits++;
    // Anything that continues a *prefix expression* - call args, an index, a field, a method -
    // needs the parentheses the reference itself carried. Luau parses `"print".field`,
    // `"print":upper()` and `"print"[1]` as errors, while `("print").field` is fine; a bare
    // string is only safe where the expression ends (concat, comma, operator, end of statement).
    // `..` is excluded: it continues the *value*, so `"a" .. "b"` needs no parentheses.
    return /^[ \t]*(?:[({"']|\[|\.(?!\.)|:)/.test(source.slice(offset + all.length)) ? `(${quoted})` : quoted;
  });

  // 6) fold plain constant arithmetic like (2 + 519)
  let folded = 0;
  text = text.replace(/\(\s*(\d+)\s*([+\-*])\s*(\d+)\s*\)/g, (all, a, op, b) => {
    const x = Number(a), y = Number(b);
    const v = op === '+' ? x + y : op === '-' ? x - y : x * y;
    if (v < 0 || !Number.isSafeInteger(v)) return all;
    folded++; return String(v);
  });

  // 7) the expression VM:  VM({{"L","x"},{"NOT"},...},{x=x})  ->  plain expression
  let vm = { ok: 0, failed: 0, name: null };
  const vmDef = /local\s+(\w+)\s*=\s*function\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*local\s+(\w+)\s*=\s*\{\}\s*local\s+(\w+)\s*=\s*0\s*local\s+(\w+)\s*=\s*1\s*local\s+\w+\s*=\s*#\2/.exec(text);
  if (vmDef) {
    const r = exprvm.inlineCalls(text, vmDef[1]);
    text = r.text; vm = { ok: r.ok, failed: r.failed, name: vmDef[1] };
  }

  // 8) leftover always-true predicates in conditions:  if X and (292 * 292 + 871 >= 871) then
  let junk = 0;
  text = text.replace(/\s+and\s+\(\s*(\d+)\s*\*\s*(\d+)\s*\+\s*(\d+)\s*>=\s*(\d+)\s*\)(?=\s*(?:then|do)\b)/g, (all, a, b, c, d) => {
    if (Number(a) * Number(b) + Number(c) >= Number(d)) { junk++; return ''; }
    return all;
  });

  // `if X and true then` / `while X and true do`: the `true` cannot change truthiness
  text = text.replace(/\s+and\s+true(?=\s*(?:then|do)\b)/g, () => { junk++; return ''; });

  const left = (text.match(new RegExp(`\\b${F}\\s*\\(`, 'g')) || []).length - 1; // minus its own definition
  return { ok: true, text, stats: { strings: plain.length, replaced: hits, notReplaced: bad, folded, vmInlined: vm.ok, vmFailed: vm.failed, junkRemoved: junk, decoderCallsLeft: Math.max(0, left) } };
}

module.exports = { decode, rc4, evalConst, luaString };

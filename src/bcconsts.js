'use strict';
// Constant-coverage evidence for bytecode deliveries (p693, the false_full_claims rework).
// A FULLY_RESOLVED claim on a decompiled bytecode must survive an independent check: every
// constant the instruction stream actually references has to appear in the delivered text.
// The marker count in status.js only sees what a lift LEFT BEHIND; a decompiler that silently
// drops a statement leaves no marker, and that is how Vararg04/Tables02/RepeatUntil01 were
// stamped 完全還原 while missing `local var0 = 1`, two table constructors, and an outer
// `repeat ... until a` (measured 2026-11-17/18 on the pinned benchmark fixtures).
//
// Two measured rules keep the check from crying wolf:
//   1. Only REFERENCED constants count. Obfuscators inject dead pool entries - sample-2753.luac
//      carries 522 dead strings + 74 dead numbers (253/252/250/9000000000 in every proto,
//      referenced by no instruction; two independent parsers agree). Requiring those would
//      false-FAIL every obfuscated Lua 5.1 file.
//   2. Comparison happens in latin1 byte space with CRLF normalised, and a spaced unary minus
//      (`- 1`, how unluac writes -1) pairs into the negative value. The pairing over-approximates
//      (binary `x - 1` also offers -1); coverage is a necessary-condition gate, not a proof of
//      semantics - the T1/T2 benchmark tiers remain the exactness instruments.
//
// Format layouts: vendored luau-decompiler/crates/luau-core/src/parser/mod.rs + parser/opcodes.rs
// (Luau v3-v9) and the Lua 5.1 official header. Nothing here executes the input.

const HAS_AUX = new Set([7, 8, 12, 15, 16, 20, 27, 28, 29, 30, 31, 32, 53, 55, 59,
  66, 74, 75, 78, 79, 80, 81, 83, 101, 106]);

// Luau VM luaS_hash (vendored lifter/mod.rs luau_hash): GETGLOBAL/SETGLOBAL/NAMECALL carry
// the hash of the name in AUX, not an index - the name is recovered by matching the hash
// against the chunk string table.
function luauHash(s) {
  const len = s.length;
  let h = len >>> 0;
  const step = (len >> 5) + 1;
  let i = len;
  while (i >= step) {
    h = (h ^ (((h << 5) >>> 0) + (h >>> 2) + s.charCodeAt(i - 1))) >>> 0;
    i -= step;
  }
  return h;
}

function luau(buf) {
  let o = 0;
  const byte = () => { if (o >= buf.length) throw new Error('eof'); return buf[o++]; };
  const u32 = () => { if (o + 4 > buf.length) throw new Error('eof'); const v = buf.readUInt32LE(o); o += 4; return v; };
  const f64 = () => { if (o + 8 > buf.length) throw new Error('eof'); const v = buf.readDoubleLE(o); o += 8; return v; };
  const f32 = () => { if (o + 4 > buf.length) throw new Error('eof'); const v = buf.readFloatLE(o); o += 4; return v; };
  const varint = () => { let r = 0, s = 0; for (;;) { const b = byte(); r |= (b & 0x7f) * Math.pow(2, s); if (!(b & 0x80)) break; s += 7; if (s > 63) throw new Error('varint too large'); } return r; };
  const bytes = (n) => { if (o + n > buf.length) throw new Error('eof'); const v = buf.slice(o, o + n); o += n; return v; };
  const version = byte();
  if (version === 0 || version < 3 || version > 9) return null;
  if (version >= 4) byte(); // types version
  const nstr = varint();
  const strings = [];
  for (let i = 0; i < nstr; i++) strings.push(bytes(varint()).toString('latin1'));
  if (version >= 5) { for (;;) { const idx = byte(); if (idx === 0) break; varint(); } }
  const nproto = varint();
  const refStrIdx = new Set(), refNum = new Set();
  const hashes = strings.map(luauHash);
  const markHash = (aux) => {
    for (let i = 0; i < strings.length; i++) if (hashes[i] === aux) refStrIdx.add(i);
  };
  for (let p = 0; p < nproto; p++) {
    byte(); byte(); byte(); byte(); // maxstack, params, nups, vararg
    if (version >= 4) { byte(); const ts = varint(); if (ts > 0) bytes(ts); }
    const nc = varint();
    const code = [];
    for (let i = 0; i < nc; i++) code.push(u32());
    const nk = varint();
    const K = [];
    for (let i = 0; i < nk; i++) {
      const tag = byte();
      if (tag === 0) K.push({ t: 0 });
      else if (tag === 1) K.push({ t: 1, v: byte() });
      else if (tag === 2) K.push({ t: 2, v: f64() });
      else if (tag === 3) K.push({ t: 3, v: varint() });
      else if (tag === 4) K.push({ t: 4, v: u32() });
      else if (tag === 5) { const n = varint(); const keys = []; for (let j = 0; j < n; j++) keys.push(varint()); K.push({ t: 5, keys }); }
      else if (tag === 6) K.push({ t: 6, v: varint() });
      else if (tag === 7 && version >= 5) K.push({ t: 7, v: [f32(), f32(), f32(), f32()] });
      else if (tag === 8 && version >= 7) { const n = varint(); const es = []; for (let j = 0; j < n; j++) { const k = varint(); const vi = u32(); es.push({ k, vi: vi >= 0x80000000 ? -1 : vi }); } K.push({ t: 8, es }); }
      else if (tag === 9 && version >= 8) { const neg = byte() !== 0; const mag = varint(); K.push({ t: 9, v: neg ? -mag : mag }); }
      else throw new Error('constant tag ' + tag);
    }
    const seen = new Set();
    const refK = (i) => {
      if (i == null || i < 0 || i >= K.length || seen.has(i)) return;
      seen.add(i);
      const k = K[i];
      if (k.t === 2 || k.t === 9) refNum.add(k.v);
      else if (k.t === 3) { if (k.v >= 1 && k.v <= strings.length) refStrIdx.add(k.v - 1); }
      else if (k.t === 4) {
        // import path ids index THIS proto's constant table (0-based), not the chunk string
        // table - measured RepeatUntil01: ids 0,2,4,6 -> K[0/2/4/6] = f/b/g/a while the chunk
        // string table holds only 4 entries. Matches the Luau VM's proto->k[id] resolution.
        const count = k.v >>> 30;
        const ids = [(k.v >>> 20) & 0x3ff, (k.v >>> 10) & 0x3ff, k.v & 0x3ff];
        for (let j = 0; j < count; j++) refK(ids[j]);
      } else if (k.t === 5) { for (const key of k.keys) if (key >= 1 && key <= strings.length) refStrIdx.add(key - 1); }
      else if (k.t === 8) { for (const e of k.es) { if (e.k >= 1 && e.k <= strings.length) refStrIdx.add(e.k - 1); if (e.vi >= 0) refK(e.vi); } }
      else if (k.t === 7) { for (const c of k.v) refNum.add(c); }
    };
    // Instruction walk: an AUX word is an operand, never an opcode. Scanning every word's low
    // byte instead misreads aux values as LOADN and invents numbers the program never had
    // (measured: luauDecBasic/LuauSample false-FAILed that way before this walk existed).
    for (let pc = 0; pc < code.length; pc++) {
      const w = code[pc];
      const op = w & 0xff, B = (w >>> 16) & 0xff, C = (w >>> 24) & 0xff;
      let D = (w >>> 16) & 0xffff;
      const aux = HAS_AUX.has(op) ? code[++pc] : null;
      if (op === 4) { if (D >= 0x8000) D -= 0x10000; refNum.add(D); } // LOADN immediate
      else if (op === 5) refK(D);
      else if (op === 7 || op === 8 || op === 20) markHash(aux);
      else if (op === 12) refK(D);
      else if (op === 15 || op === 16) { if (aux >= 1 && aux <= strings.length) refStrIdx.add(aux - 1); }
      else if ((op >= 39 && op <= 44) || op === 47 || op === 48 || op === 77 || op === 90 || op === 91) refK(C);
      else if (op === 71 || op === 72) refK(B);
      else if (op === 54) refK(D);
      else if (op === 66 || op === 75) refK(aux);
      else if (op === 80 || op === 81) refK(aux & 0x7fffffff);
      else if (op === 17 || op === 18) refNum.add(C - 1); // GETTABLEN/SETTABLEN implicit key
    }
    const np = varint();
    for (let i = 0; i < np; i++) varint();
    varint(); varint(); // linedefined, debugname
    if (byte()) { // lineinfo
      const gap = byte();
      if (gap >= 32) throw new Error('linegap');
      for (let i = 0; i < nc; i++) byte();
      const intervals = ((nc - 1) >> gap) + 1;
      for (let i = 0; i < intervals; i++) u32();
    }
    if (byte()) { // debuginfo: local/upvalue names are metadata, not code constants
      const nl = varint();
      for (let i = 0; i < nl; i++) { varint(); varint(); varint(); byte(); }
      const nu = varint();
      for (let i = 0; i < nu; i++) varint();
    }
  }
  varint(); // main proto index
  return { kind: 'luau', version, strings: [...refStrIdx].sort((a, b) => a - b).map((i) => strings[i]),
           numbers: [...refNum], protos: nproto, consumed: o, total: buf.length };
}

function lua51(buf) {
  if (buf.length < 12) return null;
  if (buf[0] !== 0x1b || buf[1] !== 0x4c || buf[2] !== 0x75 || buf[3] !== 0x61) return null;
  if (buf[4] !== 0x51 || buf[5] !== 0) return null; // 5.1 official format only
  const little = buf[6] === 1;
  const sizes = { int: buf[7], sizet: buf[8], instr: buf[9], number: buf[10], integral: buf[11] };
  if (sizes.instr !== 4 || sizes.number !== 8 || ![4, 8].includes(sizes.sizet) || sizes.int !== 4) return null;
  let o = 12;
  const rd = (n) => { if (o + n > buf.length) throw new Error('eof'); const v = buf.slice(o, o + n); o += n; return v; };
  const uint = (n) => { const b = rd(n); if (n === 8) return Number(little ? b.readBigUInt64LE(0) : b.readBigUInt64BE(0)); return little ? b.readUIntLE(0, n) : b.readUIntBE(0, n); };
  const num = () => { const b = rd(8); return little ? b.readDoubleLE(0) : b.readDoubleBE(0); };
  const sizeT = () => uint(sizes.sizet);
  const tstring = () => { const n = sizeT(); if (n === 0) return null; return rd(n).slice(0, n - 1).toString('latin1'); };
  const refStr = new Set(), refNum = new Set();
  let protos = 0;
  // Lua 5.1 opcodes whose B/C fields are RK (register-or-constant, bit 8 = constant):
  // GETTABLE SETTABLE SELF ADD SUB MUL DIV MOD POW EQ LT LE. LOADK/GETGLOBAL/SETGLOBAL use Bx.
  const RK_OPS = new Set([6, 9, 11, 12, 13, 14, 15, 16, 17, 23, 24, 25]);
  const proto = () => {
    protos++;
    tstring(); uint(4); uint(4); rd(4);
    const nc = uint(4);
    const code = [];
    for (let i = 0; i < nc; i++) code.push(uint(4));
    const nk = uint(4);
    const K = [];
    for (let i = 0; i < nk; i++) {
      const t = rd(1)[0];
      if (t === 0) K.push({ t: 0 });
      else if (t === 1) K.push({ t: 1, v: rd(1)[0] });
      else if (t === 3) K.push({ t: 3, v: num() });
      else if (t === 4) K.push({ t: 4, v: tstring() });
      else throw new Error('lua51 constant type ' + t);
    }
    const seen = new Set();
    const refK = (i) => {
      if (i == null || i < 0 || i >= K.length || seen.has(i)) return;
      seen.add(i);
      if (K[i].t === 3) refNum.add(K[i].v);
      else if (K[i].t === 4 && K[i].v != null) refStr.add(K[i].v);
    };
    for (const w of code) {
      const op = w & 0x3f, B = (w >>> 23) & 0x1ff, C = (w >>> 14) & 0x1ff, Bx = w >>> 14;
      if (op === 1 || op === 5 || op === 7) refK(Bx);
      else if (RK_OPS.has(op)) {
        if (B & 0x100) refK(B & 0xff);
        if (C & 0x100) refK(C & 0xff);
      }
    }
    const np = uint(4);
    for (let i = 0; i < np; i++) proto();
    const nl = uint(4);
    for (let i = 0; i < nl; i++) uint(4);
    const nv = uint(4);
    for (let i = 0; i < nv; i++) { tstring(); uint(4); uint(4); }
    const nu = uint(4);
    for (let i = 0; i < nu; i++) tstring();
  };
  proto();
  return { kind: 'lua51', version: 0x51, strings: [...refStr], numbers: [...refNum], protos,
           consumed: o, total: buf.length };
}

// {kind, version, strings, numbers, protos, consumed, total} or null when the format is not
// modelled (Luau v10+, Lua 5.2-5.4, LuaJIT, truncated/corrupt). null on a bytecode input means
// coverage UNKNOWN - the caller must not read that as coverage passed.
function inventory(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 2) return null;
    if (buf[0] === 0x1b) return lua51(buf);
    return luau(buf);
  } catch (e) { return null; }
}

// ── delivery-side token inventory (same shapes as tools/benchmark_pairs.py) ──────────────────

const COMMENT_LONG = /--\[(=*)\[[\s\S]*?\]\1\]/g;
const COMMENT_LINE = /--[^\n]*/g;
const TOKEN = /\[(=*)\[[\s\S]*?\]\1\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|\.\.\.|\.\.|==|~=|<=|>=|[+\-*/%^#<>=(){}\[\];:,.]/g;

function tokens(text) {
  const t = text.replace(COMMENT_LONG, ' ').replace(COMMENT_LINE, ' ');
  return t.match(TOKEN) || [];
}

const ESC = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n' };

function stringValue(tok) {
  if (tok.startsWith('[')) {
    const m = /^\[(=*)\[/.exec(tok);
    let body = tok.slice(m[0].length, tok.length - (m[1].length + 2));
    if (body.startsWith('\r\n')) body = body.slice(2); else if (body.startsWith('\n')) body = body.slice(1);
    return body.replace(/\r\n/g, '\n');
  }
  const body = tok.slice(1, -1);
  let out = '', i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c !== '\\') { out += c; i++; continue; }
    i++;
    if (i >= body.length) break;
    const e = body[i];
    if (e in ESC) { out += ESC[e]; i++; }
    else if (e === 'z') { i++; while (i < body.length && ' \t\r\n\v\f'.includes(body[i])) i++; }
    else if (e === 'x') { out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16)); i += 3; }
    else if (e === 'u' && body[i + 1] === '{') { const j = body.indexOf('}', i + 2); out += String.fromCodePoint(parseInt(body.slice(i + 2, j), 16)); i = j + 1; }
    else if (/[0-9]/.test(e)) { let j = i; while (j < body.length && j < i + 3 && /[0-9]/.test(body[j])) j++; out += String.fromCharCode(parseInt(body.slice(i, j), 10)); i = j; }
    else { out += e; i++; }
  }
  return out.replace(/\r\n/g, '\n');
}

function deliverySets(text) {
  const strs = new Set(), nums = new Set(), idents = new Set();
  const toks = tokens(text);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok[0] === '"' || tok[0] === "'" || /^\[(=*)\[/.test(tok)) strs.add(stringValue(tok));
    else if (/^(0[xX][0-9a-fA-F]+|\d|\.\d)/.test(tok)) {
      const v = Number(tok);
      if (!Number.isNaN(v)) {
        nums.add(v);
        if (i > 0 && toks[i - 1] === '-') nums.add(-v);
      }
    } else if (/^[A-Za-z_]\w*$/.test(tok)) idents.add(tok);
  }
  return { strs, nums, idents };
}

// Every referenced string constant must appear as a decoded string-literal value OR an
// identifier token (global/field names decompile to identifiers, not literals); every
// referenced number must appear as a value-equal number token. Both sides in latin1 byte
// space, CRLF normalised. Returns {ok, missingStrings, missingNumbers, checkedStrings,
// checkedNumbers}; missing lists are capped for the header, counts are not.
function coverage(inv, deliveryText) {
  const sets = deliverySets(deliveryText);
  const norm = (s) => s.replace(/\r\n/g, '\n');
  const missS = inv.strings.filter((s) => !sets.strs.has(norm(s)) && !sets.idents.has(s));
  const missN = inv.numbers.filter((n) => !sets.nums.has(n));
  return { ok: missS.length === 0 && missN.length === 0,
           missingStrings: missS, missingNumbers: missN,
           checkedStrings: inv.strings.length, checkedNumbers: inv.numbers.length };
}

module.exports = { inventory, coverage, luauHash, tokens, stringValue, deliverySets };
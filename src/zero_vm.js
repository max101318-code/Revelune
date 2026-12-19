'use strict';
// p726 — static recovery of the ZERO v2.21 protected-VM factory function.
//
// The ZERO v2.21 shell hides its whole bytecode interpreter as a Lua source string that
// is reassembled at runtime and handed to loadstring:
//
//   local B85 = { E={4 long strings}, O={2,1,4,3}, A={85 char codes} }
//   xeoq = reorder(E by O):sub(5):gsub('~"!|~!!','')
//   U    = adler-xor( base85-decode(xeoq, A) )        // guarded by Adler-32 == const
//   src  = RC4( U, seed, lefIyzbT, ROUND2 )           // the same RC4 as zero_obf
//   clvk = loadstring(src)
//
// Everything above is constant arithmetic: no input execution. This module recovers
// `src` byte-for-byte and refuses (fail-closed) unless the Adler-32 guard embedded in
// the shell matches — a wrong byte in any table silently produces a plausible-but-wrong
// interpreter, so the guard is the acceptance gate, not a hint.
//
// Byte-inert by contract: this module never rewrites the delivered .lua. Its result is
// a sidecar for analysis (opcode dispatch shape), consumed by tools/zero_vm_extract.js.

const zero = require('./zero_obf');

// --- small helpers ---------------------------------------------------------------

// parse `{1,2,3}` into numbers from a source slice that starts at its `{`.
function numTable(src, at) {
  let d = 0, end = -1;
  for (let j = at; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}') { d--; if (d === 0) { end = j; break; } }
  }
  if (end < 0) return null;
  const body = src.slice(at + 1, end);
  const out = [];
  for (const t of body.split(',')) {
    const m = /^\s*(\d+)\s*$/.exec(t);
    if (!m) return null;
    out.push(Number(m[1]));
  }
  return { values: out, end };
}

function balancedBlock(src, at, open, close) {
  let d = 0;
  for (let j = at; j < src.length; j++) {
    if (src[j] === open) d++;
    else if (src[j] === close) { d--; if (d === 0) return [src.slice(at + 1, j), j + 1]; }
  }
  return null;
}

function bxor(a, b) { return (a ^ b) >>> 0; }

// --- step 1: the base85 wrapper ---------------------------------------------------

// Returns { E:[4 strings], O:[perm], A:[85 char codes], names:{...} } or null.
function readWrapper(text) {
  // `local <W>=setmetatable({E={...},O={...},A={...}} ...` — names of the table itself
  // vary, the three fields and the long-string payload do not.
  const head = /local\s+(\w+)\s*=\s*setmetatable\s*\(\s*\{\s*E\s*=\s*\{/.exec(text);
  if (!head) return null;
  const W = head[1];
  const eAt = text.indexOf('{', head.index + head[0].length - 1);
  const eBodyEnd = text.indexOf('},O=', eAt);
  if (eAt < 0 || eBodyEnd < 0) return null;
  const segs = [...text.slice(eAt + 1, eBodyEnd).matchAll(/\[==\[([\s\S]*?)\]==\]/g)].map(m => m[1]);
  if (segs.length < 4) return null;
  const oAt = text.indexOf('{', eBodyEnd); // '{' of O={
  const O = oAt < 0 ? null : numTable(text, oAt);
  if (!O || O.values.length < 4) return null;
  const aAt = text.indexOf('A=', O.end);
  if (aAt < 0) return null;
  const A = numTable(text, text.indexOf('{', aAt));
  if (!A || A.values.length !== 85) return null;
  for (const c of A.values) if (c < 0 || c > 255) return null;
  return { E: segs.slice(0, 4), O: O.values.slice(0, 4), A: A.values, name: W };
}

// Reconstruct xeoq exactly as Lua does:
//   P[O[i]] = E[i]; xeoq = P[1]..P[4]; xeoq=xeoq:sub(5):gsub('~"!','', gsub('~!!',''))
function rebuildXeoq(w) {
  const P = {};
  for (let i = 0; i < 4; i++) P[w.O[i]] = w.E[i];
  let x = '';
  for (let k = 1; k <= 4; k++) {
    if (typeof P[k] !== 'string') return null;
    x += P[k];
  }
  x = x.slice(4);                       // :sub(5) — Lua is 1-based
  // The generator escapes ']' as '~"!' / '~!!' so the long bracket [==[...]==] is safe.
  x = x.replace(/~["!][!"]/g, ']');
  return x;
}

// --- step 2: base85 + adler-xor ---------------------------------------------------

function base85(chars, A) {
  const R = new Map();
  for (let i = 0; i < 85; i++) R.set(String.fromCharCode(A[i]), i);
  const out = [];
  for (let k = 0; k + 5 <= chars.length; k += 5) {
    let v = 0n, ok = true;
    for (let j = 0; j < 5; j++) {
      const d = R.get(chars[k + j]);
      if (d === undefined) { ok = false; break; }
      v = v * 85n + BigInt(d);
    }
    if (!ok) return null;
    // Lua emits 4 bytes via %256, floor(/256)%256, floor(/65536)%256, floor(/16777216)%256
    out.push(Number(v % 256n), Number((v / 256n) % 256n),
             Number((v / 65536n) % 256n), Number((v / 16777216n) % 256n));
  }
  return out;
}

// The two xor constants and the Adler bound are plain `local <n>=<int>` in the wrapper.
function intConst(text, re) {
  const m = re.exec(text);
  return m ? Number(m[1]) : null;
}

function adlerXor(U, mG, efii, xorA, xorB, wantCa, wantCb, kepl) {
  const ka = mG.map(x => bxor(x, xorA));
  const kb = efii.map(x => bxor(x, xorB));
  const out = U.slice(0, kepl);
  if (out.length !== kepl) return null;
  let ca = 1, cb = 0, pv = 0;
  for (let i = 0; i < kepl; i++) {
    const e = out[i];
    const s = bxor(bxor(e, ka[i % ka.length]), pv);
    const o = kb[s];                    // Lua _kb[_s+1], 0-based here
    out[i] = o; pv = e;
    ca = (ca + o) % 65521; cb = (cb + ca) % 65521;
  }
  if (ca !== wantCa || cb !== wantCb) return null;  // HARD GATE
  const ep = ((cb * 3 + ca * 7 - 238) % 256 + 256) % 256;
  if (ep !== 0) {
    for (let i = 0; i < kepl; i++) {
      out[i] = (out[i] + ep * ((((i + 1) * 7) % 251) + 1)) % 256;
    }
  }
  return out;
}

// --- step 3: RC4 back into Lua source ---------------------------------------------

function rc4Source(U, key, seed, round2) {
  const extra = round2;
  const k = key.map((x, i) => (x + (extra[i % extra.length] || 0) + seed) % 256);
  const s = new Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0; const l = k.length;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + k[i % l]) % 256; const t = s[i]; s[i] = s[j]; s[j] = t; }
  let a = 0, b = 0; const out = Buffer.alloc(U.length);
  for (let p = 0; p < U.length; p++) {
    a = (a + 1) % 256; b = (b + s[a]) % 256; const t = s[a]; s[a] = s[b]; s[b] = t;
    out[p] = U[p] ^ s[(s[a] + s[b]) % 256];
  }
  return out;
}

// --- opcode dispatch shape --------------------------------------------------------

// The interpreter dispatches with a binary-search tree of `if _op < N then ... if _op==K`.
// Count the distinct numeric opcode tests; this is a structural read-out, not a claim
// that the VM bytecode itself has been lifted back to source.
function opcodeShape(src) {
  const ops = new Set();
  const re = /(?:if|elseif)\s+\w+\s*==\s*(\d{1,4})\s+then/g;
  let m;
  while ((m = re.exec(src)) !== null) ops.add(Number(m[1]));
  return { comparedOpcodes: ops.size, opcodeIds: [...ops].sort((a, b) => a - b) };
}

// --- public -----------------------------------------------------------------------

// `text` is the *already zero_obf.decode()'d* shell as latin1 string.
// Returns { ok, reason?, source?, stats:{...} }. Fail-closed on every shape mismatch.
function recover(text) {
  const w = readWrapper(text);
  if (!w) return { ok: false, reason: 'base85 wrapper not found' };
  const xeoq = rebuildXeoq(w);
  if (!xeoq) return { ok: false, reason: 'base85 permutation incomplete' };

  const mG = numTable(text, text.indexOf('{', text.indexOf('_mGKTpk54=')));
  const ef = numTable(text, text.indexOf('{', text.indexOf('________efii=')));
  if (!mG || !ef || ef.values.length !== 256) return { ok: false, reason: 'xor tables not found' };

  // Four consecutive `local <name>=<int>` right after efii: _Ig9utd(xorA),
  // _XVtzgn77(xorB), _YuVNLB55(wantCb), IUbZUBqz(wantCa). Anchor the search AFTER
  // the efii table so we cannot pick up an earlier unrelated run of locals.
  const anchor = ef ? text.indexOf('________efii=') : -1;
  const tail = anchor >= 0 ? text.slice(anchor) : text;
  let ints = null, re4 = /local\s+\w+\s*=\s*(\d+)\s+local\s+\w+\s*=\s*(\d+)\s+local\s+\w+\s*=\s*(\d+)\s+local\s+\w+\s*=\s*(\d+)/g, r4;
  while ((r4 = re4.exec(tail)) !== null) {
    // The Adler bounds are the two large (>1000) values in the 3rd/4th slots.
    if (Number(r4[3]) > 1000 && Number(r4[4]) > 1000) { ints = r4; break; }
  }
  if (!ints) return { ok: false, reason: 'xor constants not found' };
  const xorAVal = Number(ints[1]), xorBVal = Number(ints[2]);
  const wantCb = Number(ints[3]), wantCa = Number(ints[4]);
  // Wrapper declares `local <seed>=<int> local <kepl>=<n> local <bound>=<n+3>`.
  const trip = /local\s+\w+\s*=\s*(\d{1,3})\s+local\s+\w+\s*=\s*(\d{4,5})\s+local\s+\w+\s*=\s*(\d{4,5})/.exec(text);
  const kepl = trip ? Number(trip[2]) : 33777;
  const seedTrip = trip ? Number(trip[1]) : null;

  const bytes = base85(xeoq, w.A);
  if (!bytes) return { ok: false, reason: 'base85 alphabet mismatch' };
  const U = adlerXor(bytes, mG.values, ef.values, xorAVal, xorBVal, wantCa, wantCb, kepl);
  if (!U) return { ok: false, reason: 'Adler-32 guard failed (refusing wrong VM source)' };

  // The RC4 key + ROUND2 are the same constants zero_obf already decodes.
  // RC4 key: the 16-cell plain table `local <name>={3,255,77,6,...}`. Find by prefix.
  const keyM = /local\s+(\w+)\s*=\s*\{\s*3\s*,\s*255\s*,\s*77\s*,\s*6\s*,/.exec(text);
  if (!keyM) return { ok: false, reason: 'RC4 key table not found' };
  const keyT = numTable(text, keyM.index + keyM[0].indexOf('{'));
  if (!keyT || keyT.values.length < 16) return { ok: false, reason: 'RC4 key table malformed' };

  // ROUND2: eight `TABLE[n]=(bit32.OP(a,b))%256` assignments; static only.
  const round = [];
  const rr = /\b(\w+)\s*\[\s*(\d+)\s*\]\s*=\s*\(\s*bit32\.(\w+)\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*\)\s*%\s*256/g;
  let rm;
  while ((rm = rr.exec(text)) !== null) {
    const a2 = Number(rm[4]), b2 = Number(rm[5]);
    let v;
    switch (rm[3]) {
      case 'band': v = a2 & b2; break;
      case 'bor': v = a2 | b2; break;
      case 'bxor': v = a2 ^ b2; break;
      case 'lrotate': v = (a2 << b2) | (a2 >>> (32 - b2)); break;
      case 'arshift': v = a2 >> b2; break;
      case 'rrotate': v = (a2 >>> b2) | (a2 << (32 - b2)); break;
      default: return { ok: false, reason: 'unknown ROUND2 opcode ' + rm[3] };
    }
    round[Number(rm[2]) - 1] = (v >>> 0) % 256;
  }
  if (round.length < 8 || round.slice(0, 8).some(x => x === undefined)) {
    return { ok: false, reason: 'ROUND2 incomplete' };
  }

  const seed = seedTrip;
  if (seed === null) return { ok: false, reason: 'VM seed not found' };

  const src = rc4Source(U, keyT.values, seed, round);
  // Sanity: the recovered interpreter must start with `local ...=...` and loadstring-clean.
  const head = src.slice(0, 24).toString('latin1');
  if (!/^local\s+\w+\s*=/.test(head)) return { ok: false, reason: 'recovered source has no Lua prefix' };
  const shape = opcodeShape(src.toString('latin1'));
  return {
    ok: true,
    source: src.toString('latin1'),
    stats: { vmBytes: src.length, seed, adlerCa: wantCa, adlerCb: wantCb,
             ...shape },
  };
}

module.exports = { recover, readWrapper, rebuildXeoq, base85, adlerXor, opcodeShape };

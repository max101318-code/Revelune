'use strict';
// ---- MoonVeil carrier container recovery (#280) --------------------------------------------------
// A MoonVeil carrier is `return({<method table>}):<bootstrap>(...)`, and the program it protects is
// not Lua text: it is bytes that the carrier's *own* methods turn back into a string at run time.
// Two of those methods are the container - one base-85-shaped decoder and one expander that reads
// the `ff` back-references the first one leaves behind - and calling them on the long literal in
// the carrier reproduces the payload byte for byte, offline, with the VM never started.
//
// Which methods those are is *derived*, never hard-coded: the carrier's letters change per script,
// so the rule is behavioural and measured on a real 2.0.23 file (scratch/p553_mv/p553_container.py,
// whose output is identical to the hand-derived payload in scratch/p552_moonveil/payload.bin):
//   stage 1  exactly one method turns the blob into a SHORTER string  -> the base decoder
//   stage 2  exactly one method turns THAT string into a LONGER one   -> the expander
// Any other count (0, or 2 and up) is a refusal, not a guess. A "largest output" heuristic is wrong:
// `n(blob)` and `n(n(blob))` expand decoys to 80,600 and 491,856 bytes on the same file.
//
// Two more measurements shape this file. The methods share a slot table, so a call through one
// copy changes what another returns (k works alone and errors with "invalid arg" after the others
// have run on the same table) - every call below gets a fresh copy. And the bootstrap method is
// excluded by name: it is the one the carrier's own outer call uses, so this pass never runs the
// loader, never runs the VM, and runs under stock `bin/luau.exe`, where `game` does not exist.
//
// What comes back is the payload *bytes* and the text constants that can be read out of them. The
// instruction stream is not recovered by any of this - it is a re-encoded ISA, and no tool here
// devirtualizes 2.0.23 - so every caller's status word stays whatever it was.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const harness = require('./harness');
const remotefold = require('./remotefold');

const BLOB_MIN = 512;          // shorter literals are not the container; they are ordinary strings
const BLOB_DISTINCT = 64;      // a base-85 body is spread over the alphabet; prose is not
const PROTO_MIN = 512;         // the method table of a real carrier is tens of kilobytes
const PROTO_MAX = 8 << 20;
const FUNCTIONS_MIN = 8;       // a table with 8 method definitions is a method table, not a config
const FIRSTS_MAX = 8;          // stage 2 is 26 x #firsts calls; a runaway stage 1 is a refusal too
const PAYLOAD_MAX = 4 << 20;   // hex comes back over stdout; 8 MB of it is already an abuse case
const STR_TAG = 0x01;          // string-type tag: <0x01> <len:1> <len raw UTF-8 bytes>
const MIN_KEEP = 4;            // below this a byte pair is more likely an opcode than a string
const LIST_MAX = 400;          // header lines; the measured carrier lists 219, so nothing is cut there
const TEXT_MAX = 200;          // characters per string before it is cut (same room as an address)
const SCAN_STEPS = 40e6;       // a quote in junk text must not turn the scan quadratic

// The framing is a *candidate* scan, not a proof: a packed walk of the same bytes desyncs at
// 0x016C1 (scratch/p552_moonveil/FINDINGS.md), so what is listed is "records that read as a
// length-prefixed string here", which is a true sentence about the bytes and nothing more.

function refused(reason, extra) {
  return { ok: false, reason, ...(extra || {}) };
}

// The vocabulary of refusals. `recover` can answer with any one of these and the caller has to put
// each into words for the user, so the list lives here rather than being guessed from the code: two
// of them (`timeout`, `crash`) are chosen by a conditional expression, which no literal search of
// this file would find.
const REASONS = ['shape', 'blob', 'roles', 'timeout', 'crash', 'length', 'hex', 'no-luau', 'size'];

// ---- reading the carrier's own text -------------------------------------------------------------
// One scanner for comments and literals, used both to find the method table and to find the blob,
// so a quote inside a comment can never be mistaken for the start of a string (a carrier's banner
// line is a comment, and an apostrophe in it used to pair with a quote 100 KB later).
function skipComment(text, i, n) {
  // text[i] === '-' and text[i+1] === '-'
  let j = i + 2;
  const m = /^\[(=*)\[/.exec(text.slice(j, j + 64));
  if (m) {
    const close = ']' + m[1] + ']';
    const at = text.indexOf(close, j + m[0].length);
    return at < 0 ? n : at + close.length;
  }
  while (j < n && text.charCodeAt(j) !== 10 && text.charCodeAt(j) !== 13) j++;
  return j;
}

const LONG_OPEN = /^\[(=*)\[/;

// Returns {start, end, size} over the *source text* of the literal at `i`, or null when `i` does
// not open one. `size` is the byte length of the literal's content, `start`/`end` its source span,
// so a caller can re-emit exactly this token without decoding its escapes a second time.
function literalAt(text, i, n) {
  const q = text.charCodeAt(i);
  if (q === 0x5b) { // '[' - maybe a long string
    const m = LONG_OPEN.exec(text.slice(i, i + 64));
    if (!m) return null;
    const close = ']' + m[1] + ']';
    const at = text.indexOf(close, i + m[0].length);
    if (at < 0) return null;
    const content = text.slice(i + m[0].length, at);
    return { start: i, end: at + close.length, size: content.length, long: true };
  }
  if (q !== 0x22 && q !== 0x27) return null; // '"' or "'"
  let j = i + 1, size = 0;
  while (j < n) {
    const c = text.charCodeAt(j);
    if (c === 0x5c) { size++; j += 2; continue; }  // an escape is at worst a couple of bytes shorter
    if (c === q) return { start: i, end: j + 1, size, long: false };
    if (c === 10 || c === 13) return null;         // a short string cannot hold a raw newline
    size++; j++;
  }
  return null;
}

// Walk the file once, calling `visit` for every literal outside comments. Stops at the first literal
// `visit` claims (return true) so the blob search can end early on a carrier.
function scanLiterals(text, visit) {
  const n = text.length;
  let i = 0, steps = 0;
  while (i < n && steps < SCAN_STEPS) {
    steps++;
    const c = text.charCodeAt(i);
    if (c === 0x2d) { // '-'
      if (text.charCodeAt(i + 1) === 0x2d) { i = skipComment(text, i, n); continue; }
      i++; continue;
    }
    if (c === 0x5b || c === 0x22 || c === 0x27) {
      const lit = literalAt(text, i, n);
      if (lit) {
        if (visit(text, lit)) return true;
        i = lit.end; continue;
      }
    }
    i++;
  }
  return false;
}

// The carrier's method table: `return` (outside strings and comments), then `{...}` balanced over
// the same walk, then `:name(`. Several `return {` exist in a real script, so every candidate is
// tested and the first one with a method table's shape wins. Null means "this is not a carrier we
// can read", which is the answer for an ordinary script and for a truncated one.
function findCarrier(text) {
  const n = text.length;
  let i = 0, steps = 0;
  while (i < n && steps < SCAN_STEPS) {
    steps++;
    const c = text.charCodeAt(i);
    if (c === 0x2d && text.charCodeAt(i + 1) === 0x2d) { i = skipComment(text, i, n); continue; }
    if (c === 0x22 || c === 0x27 || c === 0x5b) {
      const lit = literalAt(text, i, n);
      if (lit) { i = lit.end; continue; }
    }
    if (text.slice(i, i + 6) !== 'return') { i++; continue; }
    // `return` has to be the statement, not the tail of `myreturn` or of `a.return`
    if (/[A-Za-z0-9_.]/.test(text.charAt(i - 1) || '')) { i++; continue; }
    // reject `returnvalue` (one identifier), keep `return(`, `return {`, `return{`
    if (/[A-Za-z0-9_]/.test(text.charAt(i + 6) || '')) { i++; continue; }
    let j = i + 6;
    while (j < n && /[\s(]/.test(text.charAt(j))) j++;
    if (text.charCodeAt(j) !== 0x7b) { i += 6; continue; } // '{'
    const table = matchBrace(text, j, n);
    if (table < 0) { i += 6; continue; }
    const k = table + 1;
    // the carrier wraps its table in the call's own parentheses, so a `)` may sit between the
    // closing brace and the bootstrap method
    const m = /^\s*\)?\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\s*[({]/.exec(text.slice(k, k + 64));
    const protoLen = table - j + 1;
    if (!m || protoLen < PROTO_MIN || protoLen > PROTO_MAX) { i += 6; continue; }
    let functions = 0, from = j;
    for (;;) { from = text.indexOf('function', from); if (from < 0 || from > table) break; functions++; from += 8; }
    if (functions < FUNCTIONS_MIN) { i += 6; continue; }
    return { entry: m[1], protoStart: j, protoEnd: table, proto: text.slice(j, table + 1) };
  }
  return null;
}

// Index of the `}` closing the `{` at `i`, ignoring comments and literals. -1 when unbalanced.
function matchBrace(text, i, n) {
  let depth = 0, at = i, steps = 0;
  while (at < n && steps++ < SCAN_STEPS) {
    const c = text.charCodeAt(at);
    if (c === 0x2d && text.charCodeAt(at + 1) === 0x2d) { at = skipComment(text, at, n); continue; }
    if (c === 0x5b || c === 0x22 || c === 0x27) {
      const lit = literalAt(text, at, n);
      if (lit) { at = lit.end; continue; }
    }
    if (c === 0x7b) depth++;
    else if (c === 0x7d) { depth--; if (depth === 0) return at; }
    at++;
  }
  return -1;
}

// ---- the probe that runs in Lua -----------------------------------------------------------------
// Only the two derived roles print their result; every other method is called and discarded inside
// a pcall, so an obfuscator that errors on a wrong argument is counted, not fatal.
const PROBE = [
  '--!nocheck',
  'local proto = @@PROTO@@',
  'local blob = @@BLOB@@',
  'local ENTRY = "@@ENTRY@@"',
  'local MAXPAYLOAD = @@MAXPAYLOAD@@',
  'local function fresh()',
  '  local t = {}',
  '  for k, v in pairs(proto) do t[k] = v end',
  '  if type(rawget(proto, "H")) ~= "function" then t.H = {} end',
  '  return t',
  'end',
  'local KEYS = {}',
  'for k, v in pairs(proto) do',
  '  if type(v) == "function" and k ~= ENTRY then KEYS[#KEYS + 1] = tostring(k) end',
  'end',
  'table.sort(KEYS)',
  'print("KEYS\\t" .. #KEYS)',
  'local firsts = {}',
  'for _, key in ipairs(KEYS) do',
  '  local t = fresh()',
  '  local ok, fn = pcall(function() return t[key](t) end)',
  '  if ok and type(fn) == "function" then',
  '    local ok2, res = pcall(function() return fn(blob) end)',
  '    if ok2 and type(res) == "string" and #res > 0 and #res < #blob then',
  '      firsts[#firsts + 1] = { key = key, s = res }',
  '      print("S1\\t" .. key .. "\\t" .. #res)',
  '    end',
  '  end',
  'end',
  'if #firsts == 0 or #firsts > @@FIRSTSMAX@@ then',
  '  print("REFUSE\\t" .. #firsts .. "\\t0")',
  '  return',
  'end',
  'local seconds = {}',
  'for _, f in ipairs(firsts) do',
  '  for _, key2 in ipairs(KEYS) do',
  '    local t = fresh()',
  '    local ok3, efn = pcall(function() return t[key2](t) end)',
  '    if ok3 and type(efn) == "function" then',
  '      local ok4, out = pcall(function() return efn(f.s) end)',
  '      if ok4 and type(out) == "string" and #out > #f.s then',
  '        seconds[#seconds + 1] = { k1 = f.key, k2 = key2, len = #out, s = out }',
  '        print("S2\\t" .. f.key .. "\\t" .. key2 .. "\\t" .. #f.s .. "\\t" .. #out)',
  '      end',
  '    end',
  '  end',
  'end',
  'if #seconds ~= 1 then',
  '  print("REFUSE\\t" .. #firsts .. "\\t" .. #seconds)',
  '  return',
  'end',
  'local b = seconds[1]',
  'if b.len > MAXPAYLOAD then',
  '  print("REFUSE\\ttoo-large\\t" .. b.len)',
  '  return',
  'end',
  'print("PICKED\\t" .. b.k1 .. "\\t" .. b.k2 .. "\\t" .. b.len)',
  'local h = {}',
  'for i = 1, #b.s do h[#h + 1] = string.format("%02x", string.byte(b.s, i)) end',
  'print("HEXSTART")',
  'print(table.concat(h, ""))',
  'print("HEXEND")',
].join('\n') + '\n';

function buildProbe(carrier, blobRaw, maxPayload) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(carrier.entry)) return null;
  // The blob goes back as the token the file itself wrote, so Lua decodes its escapes exactly once
  // and this module never has to agree with Luau about \x, \u{}, or a long-bracket string.
  // A function replacer, not the text: `$&` and `$1` in a replacement *string* are patterns, and a
  // base-85 body is full of `$` - the carrier's own blob would rewrite itself on the way in.
  return PROBE
    .replace('@@PROTO@@', () => carrier.proto)
    .replace('@@BLOB@@', () => blobRaw)
    .replace('@@ENTRY@@', () => carrier.entry)
    .replace('@@MAXPAYLOAD@@', () => String(maxPayload || PAYLOAD_MAX))
    .replace('@@FIRSTSMAX@@', () => String(FIRSTS_MAX));
}

function runProbe(text, timeoutMs, maxPayloadBytes) {
  const carrier = findCarrier(text);
  if (!carrier) return { fail: 'shape' };
  // The container is the carrier's longest literal, measured on the real file (13,579 characters at
  // 112,501 while every other string in it is short). Collecting every candidate and keeping the
  // longest is also what refuses a file whose big string is prose: 64 distinct printable
  // characters in one run is a base-85 alphabet, not a sentence.
  let blob = null;
  scanLiterals(text, (_t, lit) => {
    if (lit.size < BLOB_MIN) return false;
    if (blob && lit.size <= blob.size) return false;
    const body = text.slice(lit.start + (lit.long ? 0 : 1), lit.end - (lit.long ? 0 : 1));
    const chars = new Set();
    for (const ch of body) { const c = ch.charCodeAt(0); if (c >= 0x20 && c < 0x7f) chars.add(ch); }
    if (chars.size < BLOB_DISTINCT) return false;
    blob = { raw: text.slice(lit.start, lit.end), size: lit.size };
    return false;
  });
  if (!blob) return { fail: 'blob' };
  const probe = buildProbe(carrier, blob.raw, maxPayloadBytes);
  if (!probe) return { fail: 'shape' };
  let exe;
  try { exe = harness.findLuau(); } catch (e) { return { fail: 'no-luau', error: e.message }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deob_mv_'));
  const file = path.join(dir, 'probe.lua');
  try {
    fs.writeFileSync(file, Buffer.from(probe, 'latin1'));
    let stdout;
    try {
      stdout = execFileSync(exe, [file], {
        timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true, killSignal: 'SIGKILL',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      // a killed probe can still have printed its answer before the budget ran out
      if (!e.stdout || !e.stdout.length) {
        return {
          fail: e.signal === 'SIGKILL' || e.code === 'ETIMEDOUT' ? 'timeout' : 'crash',
          error: String((e.stderr || '').toString('latin1')).split('\n')[0].slice(0, 160),
        };
      }
      stdout = e.stdout;
    }
    return { carrier, blob, out: stdout.toString('latin1') };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the temp dir is ours */ }
  }
}

// ---- the text constants inside the payload ------------------------------------------------------
// `0x01 <len>` framing read at every offset, then two refusals of our own: a body with a control
// byte is not text, and a body that is not valid UTF-8 is not text either. A misread long length
// cannot get past the first of those on its own: a candidate that swallowed the record after it
// would contain that record's 0x01 tag byte, which is a control byte, so the length that is too
// long is refused by the same rule that refuses a opcode run. (Measured, not assumed - an earlier
// version of this function also filtered on "contains a later candidate's start", and it turned out
// to be unreachable, because the only way to satisfy it was to already be refused.)
function utf8Valid(buf) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return true; } catch { return false; }
}

function readRecords(buf) {
  const kept = [];
  for (let i = 0; i + 2 < buf.length; i++) {
    if (buf[i] !== STR_TAG) continue;
    const len = buf[i + 1];
    if (len < 1 || i + 2 + len > buf.length) continue;
    const body = buf.subarray(i + 2, i + 2 + len);
    let control = false;
    for (const b of body) {
      if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) { control = true; break; }
    }
    if (control || !utf8Valid(body)) continue;
    kept.push({ off: i, len, text: body.toString('utf8') });
  }
  const seen = new Set();
  const shown = [];
  for (const r of kept) {
    if (r.len < MIN_KEEP || seen.has(r.text)) continue;
    seen.add(r.text);
    shown.push(r);
  }
  return {
    kept: kept.length,
    distinct: new Set(kept.map((r) => r.text)).size,
    shown,
  };
}

// The masking rule is src/remotefold.js's, for both halves of it (query, userinfo and the path
// segment after a secret sink): one helper two report routes share cannot drift the way two copies
// did - the address list deob.js prints used to run only the query half, so a MoonVeil-shaped
// webhook token reached a delivered header in the clear from the other route (#275).
function displayString(s) {
  const looksUrl = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\./i.test(s);
  const src = looksUrl ? remotefold.redactUrl(s) : s;
  // show() does the cutting and marks it with `...`, so a record that was shortened cannot read
  // like a complete one. The escape and the 200-character room are the same rule displayUrl uses
  // (#222: a cut address cannot be pasted back, and this list is for reading).
  const shown = remotefold.show(src, TEXT_MAX);
  return { shown, masked: looksUrl && src !== s, url: looksUrl };
}

// ---- the public call ----------------------------------------------------------------------------
// Executing anything is justified by the file naming its own protector, so a banner inside the
// first 4 KB is what lets this run. `branded` is the one other answer the caller may bring: the
// shared signature table's own name for the file, from src/detect.js, never a guess made here.
function licensed(text, opts) {
  const o = opts || {};
  const head = String(text).slice(0, 4096);
  return /MoonVeil|moonveil\.cc/i.test(head) || o.branded === true;
}

// The half of the analysis that calls nothing: does this text open as a carrier. `--static-only` is
// the user's instruction that this run executes nothing, and this is the only question such a run
// may still answer - the shape is read from the file's own bytes, no decoder is called.
function shape(text, opts) {
  return licensed(text, opts) && !!findCarrier(String(text));
}

function recover(text, opts) {
  const o = opts || {};
  if (!licensed(text, o)) return null;
  const r = runProbe(String(text), o.timeoutMs || 20000, o.maxPayloadBytes);
  if (r.fail) return refused(r.fail, { error: r.error });
  // \r?\n, not \n: on Windows Luau ends every line with CRLF, and a lone split('\n') leaves the
  // '\r' on the last field - which is exactly what made the marker line below read 'HEXSTART\r'
  // and never match (the same anchor bug #194 recorded for the run-status line).
  const lines = r.out.split(/\r?\n/);
  let picked = null, refusedTo = null, hex = null;
  for (let i = 0; i < lines.length; i++) {
    const p = lines[i].split('\t');
    if (p[0] === 'PICKED' && p.length === 4) picked = { k1: p[1], k2: p[2], len: Number(p[3]) };
    if (p[0] === 'REFUSE' && p.length === 3) refusedTo = { firsts: p[1], seconds: p[2] };
    if (p[0] === 'HEXSTART') {
      const end = lines.findIndex((l, j) => j > i && l.trim() === 'HEXEND');
      if (end > i) hex = lines.slice(i + 1, end).join('').trim();
    }
  }
  if (!picked || !hex) {
    // the cap prints its own cause, and that cause is not an ambiguous role: saying 「the two
    // decoder roles were not unique」 about a file whose roles WERE unique would be a claim about
    // the file the probe never complained about.
    if (refusedTo && refusedTo.firsts === 'too-large') return refused('size', { bytes: refusedTo.seconds });
    return refused('roles', refusedTo
      ? { firsts: refusedTo.firsts, seconds: refusedTo.seconds }
      : { firsts: 'unknown', seconds: 'unknown' });
  }
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2) return refused('hex');
  const buf = Buffer.from(hex, 'hex');
  if (!buf.length || buf.length !== picked.len) return refused('length');
  const rec = readRecords(buf);
  // every record goes through the masking rule before the list is cut, so the counts describe the
  // payload and not the lines that fit in a header - and a secret past the cut is unlisted rather
  // than unmasked, which is the safe direction for a file the user will screenshot.
  const displays = rec.shown.map((r) => ({ r, d: displayString(r.text) }));
  let masked = 0, urls = 0;
  for (const x of displays) { if (x.d.masked) masked++; if (x.d.url) urls++; }
  const listed = displays.slice(0, LIST_MAX).map((x) => ({
    off: x.r.off, len: x.r.len, shown: x.d.shown, url: x.d.url, masked: x.d.masked,
  }));
  return {
    ok: true,
    k1: picked.k1, k2: picked.k2,
    entry: r.carrier.entry,
    size: buf.length,
    md5: crypto.createHash('md5').update(buf).digest('hex'),
    kept: rec.kept,
    distinct: rec.distinct,
    listed,
    listTotal: rec.shown.length,
    masked, urls,
  };
}

module.exports = { recover, shape, findCarrier, scanLiterals, readRecords, PROBE, REASONS };

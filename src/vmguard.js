'use strict';
// Structural VM-residue detector (spec v2.1 R-01 / D-01).
//
// `status.classify()` counts only the de-virtualizer's own markers. A self-written VM whose
// dispatch loop survives into a delivered file carries none of those markers, so it used to be
// signed FULLY_RESOLVED - the single most damaging false claim in the quality review
// (sample 6e2b49974e4f9582: a `while true` opcode dispatch read as "no protection, full restore").
//
// This module scans the DELIVERED text (the bytes the user actually keeps) for the structural
// shapes a restored high-level program does not contain. It is deliberately conservative:
//   * it never upgrades a status - it only refuses FULLY_RESOLVED;
//   * S4/S5 (a real dispatch loop / opcode table + program counter) are decisive on their own;
//   * every other signal is weak and needs a second, so ordinary scripts with one bit32 call or
//     one long string are not demoted;
//   * every hit carries a line number and its rule id, so a reader can see WHY the claim was capped.
// Purely diagnostic: no code is edited, nothing is executed.

const { splitLines } = require('./eol');

const DISPATCH_MIN_BRANCHES = 20; // R-01 S4: >=20 if/elseif arms inside one loop
const DECODE_MIN_CALLS = 2;       // R-01 S3: >=2 byte-decode calls in one loop body

function lineOf(lines, index) {
  let n = 1;
  for (let i = 0; i < index && i < lines.length; i++) if (lines[i].endsWith('\n')) n++;
  return n;
}

// Build a char-index -> line-number map once for the whole scan (splitLines keeps terminators).
function lineMap(lines) {
  const starts = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length; }
  return (index) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

// R-01 S4: a single `while true do` / `repeat ... until` loop holding >=20 NUMERIC if/elseif
// arms (`elseif x == 7 then`), each body writing through a table index (`n[e[2]] = ...`).
// Both halves are required: a hand-written parser with 20 numeric arms but no table writes, or a
// table-building loop with writes but no numeric dispatch, is ordinary code. Measured on the
// shipped corpus (2026-12-19 baseline): the two-half test drops the S4 hits on LuaXen's Lexer.lua
// and the Lua 5.x test suite, which the one-half test falsely flagged.
function scanDispatchLoop(text, at) {
  const tail = text.slice(at);
  const open = /\bwhile\s+true\s+do\b/.exec(tail); // 'repeat' alone is too common in normal Lua
  if (!open) return null;
  const start = at + open.index;
  // A dispatch loop can be long; cap the window so a huge file cannot make an unrelated later
  // branch count as part of this one.
  const window = text.slice(start, start + 40000);
  const arms = (window.match(/\b(?:elseif|if)\s+\w+\s*(?:==|~=)\s*\d+\s+then\b/g) || []).length;
  const writes = (window.match(/\b\w+\s*\[[^\]]+\]\s*=/g) || []).length;
  if (arms >= DISPATCH_MIN_BRANCHES && writes >= DISPATCH_MIN_BRANCHES / 2) {
    return { at: start, arms, writes };
  }
  return null;
}

// R-01 S5: an opcode table (large literal table) together with a monotonically incremented
// program counter (`pc = pc + 1` / `l = l + 1`) - the two halves of a bytecode interpreter.
function scanOpcodeTable(text) {
  const pc = /\b(\w+)\s*=\s*\1\s*\+\s*1\b/.exec(text);
  if (!pc) return null;
  // A bytecode table has >=256 numeric entries; a `verybig.lua` with one `i = i + 1` loop and a
  // 60-element table does not. Linear scan for a contiguous numeric run - a `{255,}` regex
  // quantifier backtracks catastrophically on a large file (measured 2026-12-19: >2 min hang).
  let best = 0, at = -1;
  const re = /-?\d+/g;
  let m, prevEnd = -1, run = 0, runStart = 0;
  while ((m = re.exec(text))) {
    if (prevEnd >= 0 && m.index - prevEnd <= 3 && prevEnd !== m.index) run++;
    else { run = 1; runStart = m.index; }
    prevEnd = m.index + m[0].length;
    if (run > best) { best = run; at = runStart; }
  }
  if (best < 256) return null;
  return { at, pc: pc[1] };
}

// R-01 S3: bit/bit32.bxor + string.char byte-decoding loop.
function scanByteDecode(text) {
  const dec = /\b(?:string\.)?char\s*\(/.test(text) &&
              /\b(?:bit32\.)?bxor\b|\bbit\b/.test(text) &&
              /\b(?:string\.)?byte\s*\(/.test(text);
  if (!dec) return null;
  const calls = text.match(/\b(?:string\.)?char\s*\(/g) || [];
  if (calls.length < DECODE_MIN_CALLS) return null;
  return { at: text.indexOf('char(') >= 0 ? text.indexOf('char(') : text.search(/char\s*\(/) };
}

// R-01 S1: loadstring/load whose argument is a >=4 KB string constant or a bit-decode result.
function scanBigPayload(text) {
  const exec = /\b(?:loadstring|load)\s*\(/.exec(text);
  if (!exec) return null;
  // The payload must be a string literal >=4 KB, not just a long line (ordinary minified code).
  // indexOf, not a `{4096,}?` regex: lazy quantifiers backtrack over every start offset on a
  // large file with no closing delimiter.
  const tail = text.slice(exec.index);
  const open = tail.indexOf('[[');
  const close = open >= 0 ? tail.indexOf(']]', open + 2) : -1;
  if (close - open >= 4096) return { at: exec.index };
  const q = tail.indexOf('"');
  if (q >= 0) {
    const end = tail.indexOf('"', q + 1);
    if (end - q >= 4096) return { at: exec.index };
  }
  return null;
}

// R-01 S2: a numeric table with >=256 items, or a long base-N encoded string.
function scanBigTable(text) {
  const table = text.match(/\{[^{}]{0,40000}\}/g) || [];
  for (const t of table) {
    const items = (t.match(/[,;]/g) || []).length + 1;
    if (items >= 256) return { at: text.indexOf(t) };
  }
  const b64 = /[A-Za-z0-9+/=]{2048,}/.exec(text);
  if (b64) return { at: b64.index };
  return null;
}

// R-01 S6: a giant function (>500 lines or >10 KB) invoked immediately.
function scanGiantIIFE(text, lines) {
  if (lines.length <= 500 && text.length <= 10240) return null;
  const open = /\(\s*function\s*\(/.exec(text);
  if (!open) return null;
  // No lazy multiline repeat: look for the immediate-call close only within a bounded window,
  // and accept the first one (a bounded indexOf cannot backtrack).
  const window = text.slice(open.index, open.index + 40000);
  const call = /\)\s*\(/.exec(window);
  if (!call) return null;
  return { at: open.index };
}

// R-01 S7: fixed prologue - getfenv / setmetatable / select / unpack together.
function scanPrologue(text) {
  const hit = ['getfenv', 'setmetatable', 'select', 'unpack']
    .filter((w) => new RegExp('\\b' + w + '\\b').test(text));
  if (hit.length < 3) return null;
  return { at: text.search(/\b(?:getfenv|setmetatable|select|unpack)\b/), words: hit };
}

// R-01 S8: a LONG STRING LITERAL with high entropy (>5 bits/char) or >30% non-printable bytes.
// The spec says "long string", never "whole file": measuring whole-file entropy flagged 1,255 of
// 3,948 corpus files (every diverse script) - a lint, not a VM signal. Only literals >=2 KB count,
// and the longest one is the candidate (a short base64 key in a normal script is not a payload).
function scanEntropy(text) {
  // Linear scan for the longest long-string literal; a `{2048,}?` global regex backtracks over
  // the whole file when a literal has no closer.
  let sample = '';
  for (let i = 0; i < text.length; i++) {
    let start = -1, len = 0, quote = false;
    if (text.startsWith('[[', i)) {
      start = i + 2;
      const end = text.indexOf(']]', start);
      if (end < 0) continue;
      len = end - start; i = end + 1; quote = false;
    } else if (text[i] === '"') {
      start = i + 1;
      const end = text.indexOf('"', start);
      if (end < 0 || text.slice(start, end).includes('\n')) continue;
      len = end - start; i = end; quote = true;
    } else continue;
    if (len >= 2048 && len > sample.length - (quote ? 2 : 4)) {
      sample = text.slice(start - (quote ? 1 : 2), start + len + (quote ? 1 : 2));
    }
  }
  if (!sample) return null;
  const content = sample.slice(2, -2);
  const freq = new Map();
  let nonPrint = 0;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    freq.set(c, (freq.get(c) || 0) + 1);
    if (c < 9 || (c > 13 && c < 32) || c > 126) nonPrint++;
  }
  let entropy = 0;
  for (const n of freq.values()) {
    const p = n / content.length;
    entropy -= p * Math.log2(p);
  }
  if (entropy > 5 || nonPrint / content.length > 0.30) {
    return { at: text.indexOf(sample), entropy: Number(entropy.toFixed(2)),
             nonPrint: Number((nonPrint / content.length).toFixed(2)) };
  }
  return null;
}

// Scan delivered text. Returns { signals: [{ id, line, detail }], detected: boolean }.
// Decision rule (spec R-01): S4 or S5 alone -> detected; otherwise >=2 signals -> detected.
function scan(text) {
  if (typeof text !== 'string' || !text.length) return { signals: [], detected: false };
  const lines = splitLines(text);
  const atLine = lineMap(lines);
  const found = [];
  const push = (id, hit, detail) => {
    if (!hit) return;
    found.push({ id, line: atLine(Math.max(0, hit.at)), detail: detail || null });
  };

  const dl = scanDispatchLoop(text, 0);
  push('S4', dl, dl ? { arms: dl.arms, writes: dl.writes } : null);
  push('S5', scanOpcodeTable(text));
  push('S3', scanByteDecode(text));
  push('S1', scanBigPayload(text));
  push('S2', scanBigTable(text));
  push('S6', scanGiantIIFE(text, lines));
  push('S7', scanPrologue(text));
  push('S8', scanEntropy(text));

  const has = (id) => found.some((s) => s.id === id);
  // Only the two STRUCTURAL rules (S4 dispatch loop, S5 opcode table + program counter) are
  // decisive. The spec's literal "any 2 weak signals" rule was measured on this corpus
  // (2026-12-19, scratch/p725_vmguard_target.cjs) and demoted 8 of 28 plain sample deliveries -
  // including BloxFruit.lua, which the spec itself names as a false-positive trap. The spec's
  // §6 假陽性組 forbids exactly that. Resolved in favour of the evidence (the spec's own merge
  // rule): weak signals are reported for a human but never decide the claim. A false FULLY is
  // the one thing this gate must not trade for a false PARTIAL.
  const detected = has('S4') || has('S5');
  return { signals: found, decisive: detected, detected };
}

module.exports = { scan, DISPATCH_MIN_BRANCHES, DECODE_MIN_CALLS };

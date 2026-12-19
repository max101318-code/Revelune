'use strict';
// Bytecode front end: recognise compiled Lua/Luau inputs by their magic header so
// deob.js can route them to a decompiler engine (engines.json) instead of trying
// to parse binary as source. Nothing here executes the input.
//
//   Lua 5.x   : 1B 4C 75 61 ("ESC Lua") + version byte (0x51..0x54) + format byte
//   LuaJIT    : 1B 4C 4A    ("ESC LJ")   + version byte (1 = BC 5.1-era, 2 = GC64)
//   Luau      : the BCVersion byte alone. There is no magic string in the format: measured
//               2026-10-18 with official luau-compile 0.743, 30/30 chunks start 0e 03, and
//               the vendored parser reads that one byte then the types-encoding byte
//               (luau-decompiler/crates/luau-core/src/parser/mod.rs:546-608). The rule and
//               its limits live in src/signatures.json, shared with the Python dispatcher.
const SIG = require('./signatures.json');
const V_MIN = Number(SIG.magic.luau.version_byte_min);
const V_MAX = Number(SIG.magic.luau.version_byte_max);
const V_TEXT_FREE = Number(SIG.magic.luau.text_free_version_max);
const LJ_VERSIONS = new Set(SIG.magic.luajit_versions);

function isLuauHead(buf) {
  if (!buf || buf.length < 2) return false;
  const version = buf[0];
  if (version < V_MIN || version > V_MAX) return false;
  // 9..16 are also tab/LF/VT/FF/CR/SO/SI/DLE, so the byte after them has to be the chunk's
  // proto count (v3) or types version (v4+) - always >= 1. A UTF-16 file that opens with a
  // whitespace character has 0x00 there and is not bytecode.
  return version <= V_TEXT_FREE || (buf[1] >= 1 && buf[1] <= V_TEXT_FREE);
}

function classifyBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x1b && buf[1] === 0x4c && buf[2] === 0x75 && buf[3] === 0x61) {
    const version = buf.length > 4 ? buf[4] : null;
    const format = buf.length > 5 ? buf[5] : null;
    const names = { 0x51: '5.1', 0x52: '5.2', 0x53: '5.3', 0x54: '5.4' };
    const vname = version != null ? (names[version] || `0x${version.toString(16)}`) : '?';
    return { kind: 'lua', version, format, label: `Lua ${vname} bytecode${format != null ? ` (format ${format})` : ''}` };
  }
  if (buf[0] === 0x1b && buf[1] === 0x4c && buf[2] === 0x4a && LJ_VERSIONS.has(buf[3])) {
    const version = buf[3];
    return { kind: 'luajit', version, format: null, label: `LuaJIT bytecode (version ${version})` };
  }
  if (isLuauHead(buf)) {
    return { kind: 'luau', version: buf[0], format: null,
             label: `Luau bytecode (BCVersion ${buf[0]})` };
  }
  return null;
}

// Accepts a Buffer or a latin1 string (deob.js reads inputs as latin1, which
// preserves every byte as one char code, so magic headers survive intact).
function classify(source) {
  if (Buffer.isBuffer(source)) return classifyBuffer(source);
  if (typeof source !== 'string') return null;
  return classifyBuffer(Buffer.from(source.slice(0, 16), 'latin1'));
}

// The same rule as an anchored regex, for src/engines.js: that layer matches an engine's
// detect pattern against the input read as latin1, so it needs a RegExp, not a byte test.
// Both branches carry their own ^: in a JavaScript alternation "^a|b" means "a at 0, or b
// anywhere", which would make the second byte optional and call ordinary source bytecode.
// The 01 in the second class is isLuauHead's non-zero proto-count/types-version byte.
function luauDetectRe() {
  const hx = (n) => n.toString(16).padStart(2, '0');
  return new RegExp(`^[\\x${hx(V_MIN)}-\\x${hx(V_TEXT_FREE)}]` +
                    `|^[\\x${hx(V_TEXT_FREE + 1)}-\\x${hx(V_MAX)}][\\x01-\\x${hx(V_TEXT_FREE)}]`);
}

// Bytecode extensions we accept on the command line, alongside .lua/.luau/.txt
const BYTECODE_EXTENSIONS = ['.luac', '.luauc', '.ljbc', '.bin'];

module.exports = { classify, classifyBuffer, isLuauHead, luauDetectRe, BYTECODE_EXTENSIONS };

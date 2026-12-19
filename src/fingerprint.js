'use strict';

const { countLines } = require('./eol');
const { provableBannerBrand, brandNamed } = require('./detect');
const staticPass = require('./static');
// Plan 2 helper: work out WHAT a script was protected with, even when the brand is unknown.
// Returns { family, label, version, known, features: [{id, note}], advice }.
// Pure static analysis of the text; nothing is executed.

const BRANDS = [
  { id: 'zero_obf', label: 'ZERO Obfuscator', re: /protected using ZERO Obfuscator v?([\d.]+)/i, staticDecoder: 'zero_obf' },
  { id: 'luraph', label: 'Luraph', re: /protected using Luraph Obfuscator v?([\d.]+)/i },
  { id: 'moonsec', label: 'MoonSec', re: /MoonSec\s*V?([\d.]+)?/i },
  { id: 'moonveil', label: 'MoonVeil', re: /generated using MoonVeil\s*v?([\d.]+)/i },
  { id: 'prometheus', label: 'Prometheus', re: /Prometheus(?: Obfuscator)?\s*v?([\d.]+)?/i },
  { id: 'ironbrew', label: 'IronBrew', re: /Iron\s?Brew\s*v?(\d+)?/i },
  { id: 'wearedevs', label: 'WeAreDevs', re: /wearedevs/i },
  { id: 'hercules', label: 'Hercules', re: /Hercules(?: Obfuscator)?\s*v?([\d.]+)?/i },
  { id: 'psu', label: 'PSU', re: /PSU\|[0-9A-Za-z]+/ },
];

// `renamed_locals` is supposed to mean "a protector renamed this script's identifiers", but
// measured 2026-11-02 it fires on our OWN readers instead: of the 2,244 plain-text files in the
// shipped tree, 0 trip it, while the one file that does is jte_dec's restored source of the
// vendored defense_witches/game.lua - 328 matches whose distinct names are only `_vN` (303) and
// `_tN` (25); unluac-rs writes `_GN` (16 in the same run). A decompiler numbering its slots is
// not a protector renaming identifiers, and reading it as one is what sent an already-restored
// 176,912 B / 8,453 line script back through the sandbox for a 697 B behaviour trace
// (scratch/p687_renamed_probe.log, scratch/p687_renamed_shapes.log). Only names outside the
// shapes these three readers were measured writing still count as evidence.
const DECOMPILER_LOCAL = /^_[vtG]\d+$/;

function features(src) {
  const f = [];
  const n = src.length;
  const lines = countLines(src);
  // `soft` marks the two rules that fire on ordinary hand-written scripts as often as on
  // protected ones: getfenv/setfenv/debug and loadstring/load are normal Roblox API, not a
  // protector's work. They stay listed for the reader, but they are not evidence that
  // anything in the file is hidden - which is what lets deob.js pass such a script through
  // instead of executing it. Measured on sample/BloxFruit.lua: a readable 191 KB game
  // script whose only features were these two, and the trace delivered 734 of its 6,764
  // lines.
  const add = (id, note, soft) => f.push({ id, note, soft: !!soft });
  if (lines <= 5 && n > 100000) add('minified', `${n} bytes on ${lines} line(s)`);
  if (/for\s+\w+\s*=\s*0\s*,\s*255\s+do[^]{0,200}%\s*256[^]{0,300}\w+\[\w+\]\s*,\s*\w+\[\w+\]\s*=\s*\w+\[\w+\]\s*,\s*\w+\[\w+\]/.test(src.slice(0, 400000))) add('rc4_strings', 'RC4 key schedule in the prelude: strings are stored encrypted');
  if (/\(\s*\w+\[\s*[\d(][^\]]{0,20}\]\s*or\s*\w+\(\s*[\d(][^)]{0,20}\)\s*\)/.test(src)) add('lazy_string_pool', 'string pool accessed as (POOL[i] or DECODE(i))');
  if (/while\s+\w+\s*<=\s*\w+\s+do\s+local\s+\w+\s*=\s*\w+\[\w+\]\s+\w+\s*=\s*\w+\s*\+\s*1\s+local\s+\w+\s*=\s*\w+\[1\]\s*;?\s*if\s+\w+\s*==\s*"/.test(src)) add('expr_vm', 'small stack VM used for expressions');
  const dispatch = (src.match(/\bif\s+\w+\s*==\s*\d+\s+then\b|\belseif\s+\w+\s*==\s*\d+\s+then\b/g) || []).length;
  if (dispatch > 40) add('numeric_dispatch', `${dispatch} numeric opcode comparisons (likely a bytecode VM)`);
  if (/os\.clock\(\)[^]{0,200}for\s+\w+\s*=\s*1\s*,\s*\d{4,}/.test(src.slice(0, 5000))) add('anti_debug_timing', 'timing loop checks for a slow (debugged) run');
  if (/\bgetfenv\b|\bsetfenv\b|\bdebug\.\w+/.test(src)) add('env_tricks', 'uses getfenv/setfenv/debug library', 'soft');
  // the carrier measured in a real MoonVeil 2.0.23 script rebinds every library function
  // through a two-key table that then points at itself; ordinary scripts do not write that
  const ladder = (src.match(/\{\[0b10\]=0b11,\[0b11\]=\w+\}\w+\[1\]=\w+/g) || []).length;
  if (ladder) add('rebound_stdlib_ladder', `${ladder} library binding(s) rebound through a {[0b10]=0b11,[0b11]=X}X[1]=X ladder`);
  // Prometheus's ConstantArray step hands out its lookup table already shuffled and leaves
  // the shuffle loop in the file, so the loop is both a name and a count. The dispatcher
  // routes on the same shape (signatures.json -> prometheus token); this line is what the
  // behaviour-trace side can say about it without naming a protector it cannot prove.
  const shuffled = (src.match(/in ipairs\(\{\{\d+[,;]\d+\}[^)]{0,200}\)do while \w+\[\w+\]<\w+\[\w+\]do/g) || []).length;
  if (shuffled) add('shuffled_lookup_tables', `${shuffled} table(s) each shuffled by an "in ipairs({{a,b}...})do while i[1]<i[2]do swap" loop (Prometheus ConstantArray shape)`);
  const ls = (src.match(/\bloadstring\b|\bload\s*\(/g) || []).length;
  if (ls) add('dynamic_code', `${ls} loadstring/load call(s): payload may be built at run time`, 'soft');
  const renamed = (src.match(/\blocal\s+_[0-9a-zA-Z]{2,5}\b/g) || [])
    .filter((s) => !DECOMPILER_LOCAL.test(s.slice(6))).length;
  if (renamed > 200) add('renamed_locals', `${renamed} machine-named locals`);
  const junk = (src.match(/\(\s*\d+\s*[+*-]\s*\d+\s*\)/g) || []).length;
  if (junk > 200) add('junk_arithmetic', `${junk} constant arithmetic fragments like (2 + 519)`);
  const arrays = (src.match(/\{\s*\d{1,3}(?:\s*,\s*\d{1,3}){15,}\s*\}/g) || []).length;
  if (arrays > 20) add('byte_tables', `${arrays} large byte tables (encrypted data)`);
  return f;
}

function fingerprint(src) {
  const head = src.slice(0, 2000);
  let brand = null, version = null;
  for (const b of BRANDS) {
    const m = b.re.exec(head);
    if (m) { brand = b; version = m[1] || null; break; }
  }
  if (!brand) {
    // The shared banner table first (src/signatures.json -> unknown_shell, read through
    // src/detect.js): it is the same evidence the dispatcher's `[分析]` line and this file's own
    // detector are built from, so a script whose protector wrote its name inside a string -
    // `PSU Obfuscator 4.0.A | https://…` - is no longer named on one line of the same run and
    // called `unknown` on the next (bug #250).
    const b = provableBannerBrand(src);
    if (b) {
      brand = { id: 'header_' + b.name.trim().toLowerCase().replace(/\W+/g, '_'), label: b.name };
      version = b.version;
    }
  }
  if (!brand) {
    // `[\[\n\r(]`: a brand line can end at a lone `\r` (an old-Mac file, which Lua and Luau both
    // run), and requiring `\n` there made the whole script look unprotected - no brand, no engine,
    // no trace - while the `\r` had been swallowed by the lazy `\s*` in front of it.
    const g = /(?:protected|obfuscated|generated|encrypted)\s+(?:using|by|with)\s+([A-Za-z0-9 _.\-]{2,40}?)(?:\s+v?([\d.]+))?(?:\s*[\[\n\r(]|$)/i.exec(head);
    if (g) { brand = { id: 'header_' + g[1].trim().toLowerCase().replace(/\W+/g, '_'), label: g[1].trim() }; version = g[2] || null; }
  }
  const feats = features(src);
  const hasDecoder = feats.some((x) => x.id === 'rc4_strings') && feats.some((x) => x.id === 'lazy_string_pool');
  // A brand the shared signature table names from a *body* shape (`where: token`, `name: true`) can
  // have a static pass registered for it in src/static.js. That row is the same evidence the
  // dispatcher's `[分析]` line is printed from, so naming the brand here contradicts nothing: it is
  // #250's rule one layer down - the two lines of one run must not disagree about one file.
  const tableBrand = brandNamed(src);
  const shapePass = staticPass.passForBrand(tableBrand);
  if (!brand && shapePass) brand = { id: tableBrand, label: tableBrand };
  return {
    family: brand ? brand.id : 'unknown',
    label: brand ? brand.label + (version ? ' v' + version : '') : 'unknown',
    version,
    known: !!brand,
    staticDecoder: (brand && brand.staticDecoder) || (hasDecoder ? 'zero_obf' : null) || shapePass,
    features: feats,
  };
}

module.exports = { fingerprint, features };

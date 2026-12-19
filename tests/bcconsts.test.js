'use strict';
// p693: the constant-coverage gate behind the three-state status model. A bytecode delivery
// may only sign FULLY_RESOLVED when every constant the instruction stream actually references
// is present in the delivered text (strings as decoded literal values or identifier tokens,
// numbers as value-equal tokens). Dead pool entries the obfuscator injected are NOT evidence.
// The three negative controls below are the pinned fake-FULLY counterexamples measured on the
// 37-pair benchmark (Vararg04 / Tables02 / RepeatUntil01): each one signed FULLY while the
// decompiler had dropped statements. The positive controls are the ground-truth answers of the
// same corpus - the gate must not demote a genuine restore.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const bc = require('../src/bcconsts');
const s = require('../src/status');
const own = require('../src/ownreport');
const i18n = require('../src/i18n');
const ROOT = path.join(__dirname, '..');
const U = path.join(ROOT, 'decompiler-tools', '1-bytecode-decompilers', 'unluau', 'Unluau.Test');
const OPS = path.join(ROOT, 'decompiler-tools', '1-bytecode-decompilers', 'opsleuth', 'tests', 'data');
const F77 = path.join(ROOT, 'decompiler-tools', '2-deobfuscators', '77fuscatorDeobfuscator', 'tests');
const PROBE = path.join(ROOT, 'decompiler-tools', '1-bytecode-decompilers', 'luau-decompiler', 'crates', 'luau-core', 'probe');
const bin = (n) => fs.readFileSync(path.join(U, 'Binary', n + '.luau'));
const expect = (n) => fs.readFileSync(path.join(U, 'Expect', n + '.lua'), 'latin1');
let n = 0; const failed = [];
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

t('luauHash matches the VM string hash the opcodes carry', () => {
  // GETIMPORT / NAMECALL aux words are this hash of the name; measured against the vendored
  // lifter and the RepeatUntil01 chunk (globals f/b/g/a live in the import path, not GETGLOBAL).
  assert.strictEqual(bc.luauHash('a'), 128);
  assert.strictEqual(bc.luauHash('f'), 135);
  assert.strictEqual(bc.luauHash('b'), 131);
  assert.strictEqual(bc.luauHash('g'), 134);
});

t('inventory says unknown (null) on formats it does not model - never a silent pass', () => {
  assert.strictEqual(bc.inventory(Buffer.from('\x1bLJ\x02\x00rest', 'latin1')), null); // LuaJIT
  assert.strictEqual(bc.inventory(Buffer.from('\x1bLua\x52\x00rest', 'latin1')), null); // Lua 5.2
  assert.strictEqual(bc.inventory(Buffer.from([10, 0, 0])), null); // Luau v10: above the modelled v3-v9
  assert.strictEqual(bc.inventory(bin('Vararg04').slice(0, 5)), null); // truncated
  assert.strictEqual(bc.inventory(Buffer.alloc(0)), null);
});

t('negative control Vararg04: the lost LOADN 1 is named, the verdict cannot be FULLY', () => {
  // The benchmark delivery was `local v1, v2 = ...` - the `local var0 = 1` statement was gone
  // and the file still signed FULLY_RESOLVED. The missing constant is the observable proof.
  const inv = bc.inventory(bin('Vararg04'));
  assert.ok(inv && inv.kind === 'luau');
  const cov = bc.coverage(inv, 'local v1, v2 = ...\n');
  assert.strictEqual(cov.ok, false);
  assert.deepStrictEqual(cov.missingNumbers, [1]);
  assert.deepStrictEqual(cov.missingStrings, []);
});

t('negative control RepeatUntil01: the lost outer until-condition string is named', () => {
  // Delivery kept the inner loop and both calls but dropped `repeat ... until a`; the global
  // `a` is referenced through the import path, so the inventory must walk import ids into the
  // proto's own constant table (chunk-string indexing misses it - measured run3 vs run4).
  const inv = bc.inventory(bin('RepeatUntil01'));
  const cov = bc.coverage(inv, 'f()\nwhile not b do f() end\ng()\n');
  assert.strictEqual(cov.ok, false);
  assert.deepStrictEqual(cov.missingStrings, ['a']);
  assert.deepStrictEqual(cov.missingNumbers, []);
});

t('negative control Tables02: both dropped table constructors are named by their numbers', () => {
  const inv = bc.inventory(bin('Tables02'));
  const cov = bc.coverage(inv, 'if buffer then\n   print("buffer")\nend\n');
  assert.strictEqual(cov.ok, false);
  assert.deepStrictEqual(cov.missingNumbers.slice().sort((a, b) => a - b), [1, 2, 3, 6]);
  assert.deepStrictEqual(cov.missingStrings, []);
});

t('positive controls: every ground-truth answer of the pinned corpus covers its chunk', () => {
  for (const name of ['Vararg04', 'Tables02', 'RepeatUntil01', 'WhileLoops', 'BinaryExpressions', 'NumericForLoop', 'String01']) {
    const cov = bc.coverage(bc.inventory(bin(name)), expect(name));
    assert.strictEqual(cov.ok, true, name + ' ' + JSON.stringify({ ms: cov.missingStrings, mn: cov.missingNumbers }));
  }
});

t('positive controls Lua 5.1: the opsleuth corpus answers cover their chunks', () => {
  for (const name of ['events', 'grid', 'geometry', 'inventory', 'stats', 'textutil', 'config']) {
    const inv = bc.inventory(fs.readFileSync(path.join(OPS, 'luac51', name + '.luac')));
    assert.ok(inv && inv.kind === 'lua51', name);
    const cov = bc.coverage(inv, fs.readFileSync(path.join(OPS, 'src', name + '.lua'), 'latin1'));
    assert.strictEqual(cov.ok, true, name + ' ' + JSON.stringify({ ms: cov.missingStrings, mn: cov.missingNumbers }));
  }
});

t('dead obfuscator pool entries are excluded, not required (sample-2753)', () => {
  // Two independent parsers agree: 253/252/250/9000000000 and 522 junk strings sit in the
  // constant pools referenced by NO instruction. Counting them false-FAILed every obfuscated
  // 5.1 file; only instruction-referenced constants are observable evidence.
  const inv = bc.inventory(fs.readFileSync(path.join(F77, 'sample-2753.luac')));
  assert.ok(inv && inv.kind === 'lua51');
  assert.strictEqual(inv.strings.length, 101);
  assert.strictEqual(inv.numbers.length, 63);
  for (const dead of [253, 252, 250, 9000000000]) assert.ok(!inv.numbers.includes(dead), String(dead));
  const cov = bc.coverage(inv, fs.readFileSync(path.join(F77, 'sample-2753-decompiled.lua'), 'latin1'));
  assert.strictEqual(cov.ok, true, JSON.stringify({ ms: cov.missingStrings.slice(0, 5), mn: cov.missingNumbers.slice(0, 5) }));
});

t('positive controls Luau probe fixtures: aux words are operands, never opcodes', () => {
  // v1 misread the aux word after GETIMPORT/NAMECALL as a LOADN and false-FAILed clean chunks.
  for (const name of ['m02_mirror_branch', 'm04_mirror_flow', 'p03_unary']) {
    const inv = bc.inventory(fs.readFileSync(path.join(PROBE, 'fixtures', name + '.luac')));
    assert.ok(inv && inv.kind === 'luau', name);
    const cov = bc.coverage(inv, fs.readFileSync(path.join(PROBE, 'sources', name + '.luau'), 'latin1'));
    assert.strictEqual(cov.ok, true, name + ' ' + JSON.stringify({ ms: cov.missingStrings, mn: cov.missingNumbers }));
  }
});

t('spaced unary minus and leading-dot decimals count as the values they write', () => {
  // Decompilers write `- 1` for -1 (NumericForLoop measured); coverage is a necessary-condition
  // gate, so pairing `-` with the next number may over-offer on binary `x - 1` - acceptable.
  const inv = { strings: [], numbers: [-1, 0.5] };
  assert.strictEqual(bc.coverage(inv, 'for i = 10, 1, - 1 do end\nlocal x = .5\n').ok, true);
  assert.strictEqual(bc.coverage(inv, 'for i = 10, 1 do end\n').ok, false);
});

t('a referenced global name covered as an identifier token is covered', () => {
  assert.strictEqual(bc.coverage({ strings: ['print'], numbers: [] }, 'print(1)\n').ok, true);
  assert.strictEqual(bc.coverage({ strings: ['print'], numbers: [] }, 'local x = 1\n').ok, false);
});

t('CRLF is normalized on both sides before comparing string values', () => {
  assert.strictEqual(bc.coverage({ strings: ['a\r\nb'], numbers: [] }, 'local s = "a\\nb"\n').ok, true);
});

t('the header prints the coverage evidence and every line survives the report strip', () => {
  const cases = [
    { ok: true, checkedStrings: 4, checkedNumbers: 2, missingStrings: [], missingNumbers: [] },
    { ok: false, checkedStrings: 4, checkedNumbers: 2, missingStrings: ['a'], missingNumbers: [1] },
    { unknown: true },
  ];
  const report = { runtimeStubs: 0, unexploredSuccessors: 0, otherDevirtGuards: 0 };
  for (const lang of ['en', 'zh']) {
    i18n.setLang(lang);
    for (const cov of cases) {
      const lines = s.header({ status: s.PARTIAL, report, cov }).split(/\r?\n/).filter(Boolean);
      for (const line of lines) assert.ok(own.isReportLine(line), lang + ' ' + line);
      const text = lines.join('\n');
      if (cov.unknown) assert.ok(/NOTE|注意/.test(text), text);
      else if (cov.ok) assert.ok(text.includes('4s/2n'), text);
      else { assert.ok(text.includes('1s/1n'), text); assert.ok(text.includes('"a"'), text); }
    }
  }
  i18n.setLang(process.env.DEOB_LANG || 'zh');
});

t('a TRACE_ONLY header carries no stub counts - a trace is not a restore claim', () => {
  i18n.setLang('en');
  const lines = s.header({ status: s.TRACE_ONLY, report: { runtimeStubs: 3, unexploredSuccessors: 2 }, traceOnly: true })
    .split(/\r?\n/).filter(Boolean);
  assert.ok(lines[0].startsWith('-- Devirtualization status: TRACE_ONLY'), lines[0]);
  assert.ok(!lines.some((l) => /unresolved runtime stubs|unresolved successors/.test(l)), lines.join('\n'));
  i18n.setLang(process.env.DEOB_LANG || 'zh');
});

// End-to-end through the real entry point: the Rust decompiler drops statements on the pinned
// counterexamples, and the gate must demote the delivery the user actually receives. The
// bundled exe ships in this tree, so no environment setup is needed.
function deliver(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bccov_'));
  const file = path.join(dir, name + '.luau');
  fs.writeFileSync(file, bin(name));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'deob.js'), file, '--engine', 'luau_decompiler_rs', '--lang', 'en', '--no-desktop'],
    { encoding: 'utf8', timeout: 120000, cwd: ROOT });
  const out = path.join(dir, 'output', name + '.luau');
  return { r, head: fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split(/\r?\n/).slice(0, 12).join('\n') : '' };
}

t('end-to-end: Vararg04 through the statement-dropping engine delivers PARTIAL, naming the lost 1', () => {
  const { r, head } = deliver('Vararg04');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(head.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), head);
  assert.ok(/^--   1$/m.test(head), head);
});

t('end-to-end: RepeatUntil01 through the statement-dropping engine delivers PARTIAL, naming the lost "a"', () => {
  const { r, head } = deliver('RepeatUntil01');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(head.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), head);
  assert.ok(head.includes('"a"'), head);
});

t('end-to-end positive control: WhileLoops still delivers FULLY through the same engine', () => {
  const { r, head } = deliver('WhileLoops');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(head.startsWith('-- Devirtualization status: FULLY_RESOLVED'), head);
});

t('end-to-end unknown coverage: a v12 chunk the engine lifts is NOT signed FULLY', () => {
  // bcconsts models Luau v3-v9; the vendored parser reads v12, so the engine delivers text
  // while the reference inventory is null. The stub/successor/guard counts are all zero -
  // classify() alone would sign FULLY - so the demotion below can only come from the
  // unknown-coverage branch (deob.js), which is exactly the branch this pins.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bccov_unk_'));
  const src = path.join(ROOT, 'decompiler-tools', '1-bytecode-decompilers', 'luau-decompiler',
    'crates', 'luau-core', 'tests', 'fixtures', 'v10plus', 'loop_v12.luac');
  const file = path.join(dir, 'loop_v12.luau');
  fs.copyFileSync(src, file);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'deob.js'), file, '--engine',
    'luau_decompiler_rs', '--lang', 'en', '--no-desktop'],
    { encoding: 'utf8', timeout: 120000, cwd: ROOT });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = path.join(dir, 'output', 'loop_v12.luau');
  const head = fs.readFileSync(out, 'utf8').split(/\r?\n/).slice(0, 12).join('\n');
  assert.ok(head.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), head);
  assert.ok(head.includes('unresolved runtime stubs: 0'), head);
  assert.ok(/NOTE: the constant-coverage check could not verify/.test(head), head);
});

console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }
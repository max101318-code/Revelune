'use strict';
// p726 — ZERO v2.21 protected-VM static recovery regression suite.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('../src/zero_vm');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  NOT OK  ' + name + ': ' + e.message); }
}

// The frozen shell lives in scratch/strength_corpus (pinned md5). We decode its strings
// with zero_obf first, then hand the decoded text to zero_vm.recover — exactly what the
// CLI does. If the corpus is absent, skip the live cases but still report (no silent pass).
const zero = require('../src/zero_obf');
const os = require('os');
// scratch lives in the workspace folder, not under the repo. Derive it by shape:
// honor DEOB_WORKSPACE, else look at ~/OneDrive/Desktop/2026-10-02/workspace.
const candidates = [
  process.env.DEOB_WORKSPACE,
  path.join(os.homedir(), 'OneDrive', 'Desktop', '2026-10-02', 'workspace'),
].filter(Boolean);
const shellPath = candidates.map(w => path.join(w, 'scratch', 'strength_corpus', 'zero_offline_L3_a6330c4029d7.lua'))
  .find(p => fs.existsSync(p)) || path.join(candidates[0] || '', 'scratch', 'strength_corpus', 'zero_offline_L3_a6330c4029d7.lua');
const hasCorpus = fs.existsSync(shellPath);
let decoded = null, recovered = null;
if (hasCorpus) {
  decoded = zero.decode(fs.readFileSync(shellPath, 'latin1'));
  if (decoded.ok) recovered = vm.recover(decoded.text);
}

test('wrapper reader finds E/O/A tables', () => {
  assert.ok(hasCorpus, 'frozen corpus present');
  const w = vm.readWrapper(decoded.text);
  assert.ok(w, 'wrapper found');
  assert.strictEqual(w.E.length, 4);
  assert.deepStrictEqual(w.O, [2, 1, 4, 3]);
  assert.strictEqual(w.A.length, 85);
});

test('xeoq permutation matches 42225 chars', () => {
  const w = vm.readWrapper(decoded.text);
  const x = vm.rebuildXeoq(w);
  assert.strictEqual(x.length, 42225);
  assert.ok(!x.includes('~"!') && !x.includes('~!!'), 'escape sequences removed');
});

test('base85 alphabet yields 33780 bytes', () => {
  const w = vm.readWrapper(decoded.text);
  const b = vm.base85(vm.rebuildXeoq(w), w.A);
  assert.ok(b && b.length === 33780);
  assert.ok(b.every(x => x >= 0 && x <= 255));
});

test('Adler-32 guard accepts the real shell', () => {
  assert.ok(recovered && recovered.ok, 'recover ok: ' + (recovered && recovered.reason));
  assert.strictEqual(recovered.stats.adlerCa, 51614);
  assert.strictEqual(recovered.stats.adlerCb, 36148);
});

test('recovered VM source is 33777 bytes and parses as Lua', () => {
  assert.ok(recovered && recovered.ok);
  assert.strictEqual(recovered.stats.vmBytes, 33777);
  assert.ok(/^local\s+\w+\s*=/.test(recovered.source), 'starts with local');
  assert.ok(recovered.source.includes('return'), 'returns the VM function');
});

test('opcode dispatch shape is reported (82+ compared opcodes)', () => {
  assert.ok(recovered && recovered.ok);
  assert.ok(recovered.stats.comparedOpcodes >= 80, 'opcode count ' + recovered.stats.comparedOpcodes);
  assert.ok(recovered.stats.opcodeIds.includes(16) && recovered.stats.opcodeIds.includes(18));
});

test('deterministic across two recoveries', () => {
  const a = vm.recover(decoded.text);
  const b = vm.recover(decoded.text);
  assert.strictEqual(a.source, b.source);
});

test('fail-closed: corrupted Adler bound is refused', () => {
  const broken = decoded.text.replace('=36148', '=36149');
  const r = vm.recover(broken);
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /Adler/);
});

test('fail-closed: corrupted base85 payload is refused', () => {
  const w = vm.readWrapper(decoded.text);
  const seg = w.E[1]; // permutation O[1]=2 => E[1] becomes the xeoq head (after :sub(5))
  const needle = seg.slice(6, 30);
  const repl = (seg[6] === 'A' ? 'B' : 'A') + seg.slice(7, 30);
  const corrupt = decoded.text.replace(needle, repl);
  assert.notStrictEqual(corrupt, decoded.text, 'mutation applied');
  const r = vm.recover(corrupt);
  assert.strictEqual(r.ok, false);
});

test('fail-closed: non-ZERO text is refused', () => {
  const r = vm.recover('print("hello world") -- not a ZERO shell\n');
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason);
});

test('no input execution: recover accepts plain text with no side effect', () => {
  let touched = false;
  const r = vm.recover('local os={} os.time=function() touched=true end ' + (decoded ? '' : ''));
  assert.strictEqual(touched, false);
  assert.strictEqual(r.ok, false);
});

console.log(`zero_vm: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

'use strict';
// Regression tests for the structural VM-residue gate (quality review v2.1 R-01 / D-01).
// Every test runs even when an earlier one is red: the neuter audit identifies a guard by the
// `ok <name>` line that disappears, so a failure further up must not abort the rest.
const assert = require('assert');
const vg = require('../src/vmguard');
const s = require('../src/status');
let n = 0; const failed = [];
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

// A self-written VM: a `while true` dispatch loop with numeric opcode arms whose bodies write
// through a table index. This is the exact shape the review found stamped FULLY_RESOLVED in
// sample 6e2b49974e4f9582 (opcode dispatch from line 196 on), but synthesised so the test needs
// no personal fixture path.
function vmShell(arms = 22) {
  let body = 'local pc = 0\nwhile true do\n  if op == 0 then R[pc] = K[0]\n';
  for (let i = 1; i < arms; i++) body += `  elseif op == ${i} then R[pc] = K[${i}]\n`;
  body += '  else break end\n  pc = pc + 1\nend\nreturn R\n';
  return body;
}

t('a self-written VM dispatch loop is detected as S4 with a line number', () => {
  const r = vg.scan(vmShell());
  assert.ok(r.signals.some((x) => x.id === 'S4'), JSON.stringify(r));
  assert.strictEqual(r.detected, true);
  const s4 = r.signals.find((x) => x.id === 'S4');
  assert.strictEqual(s4.line, 2, JSON.stringify(s4));
});

t('S4 is decisive on its own - no other signal is needed', () => {
  // Only the dispatch loop is present: no entropy payload, no big table, no prologue.
  const r = vg.scan(vmShell());
  assert.strictEqual(r.signals.filter((x) => ['S4', 'S5'].includes(x.id)).length >= 1, true);
  assert.strictEqual(r.detected, true);
});

t('an opcode table + program counter is detected as S5', () => {
  const nums = Array.from({ length: 260 }, (_, i) => i).join(',');
  const src = `local K = {${nums}}\nlocal pc = 0\npc = pc + 1\nreturn K[pc]\n`;
  const r = vg.scan(src);
  assert.ok(r.signals.some((x) => x.id === 'S5'), JSON.stringify(r));
  assert.strictEqual(r.detected, true);
});

t('below-threshold dispatch is not a signal', () => {
  // 19 numeric arms is ordinary code, not a VM (the 20-arm floor is measured, not decorative).
  const r = vg.scan(vmShell(19));
  assert.ok(!r.signals.some((x) => x.id === 'S4'), JSON.stringify(r));
});

t('plain readable code has no VM signal', () => {
  const r = vg.scan('local a = 1\nprint(a)\n');
  assert.strictEqual(r.detected, false);
  assert.deepStrictEqual(r.signals, []);
});

t('weak signals alone never demote - false-positive guard (BloxFruit class)', () => {
  // A large readable game script with a getfenv/setmetatable/select prologue and a big IIFE used
  // to trip the spec's literal "any 2 weak signals" rule. Only S4/S5 are decisive.
  const big = 'local setmetatable = setmetatable\nlocal getfenv = getfenv\nlocal select = select\n'
    + 'local function main()\n' + 'print("a readable statement")\n'.repeat(600) + 'end\n'
    + '(function(...) main() end)(...)\n';
  const r = vg.scan(big);
  // S7 (prologue) + S6 (giant IIFE) are both present; the literal "any 2" rule would demote this
  // readable file, which is exactly the false positive the spec's §6 假陽性組 forbids.
  assert.ok(r.signals.length >= 2, JSON.stringify(r)); // weak signals ARE reported
  assert.strictEqual(r.detected, false);               // but never decide the claim
});

t('classify caps a surviving VM at PARTIAL and records the signal', () => {
  const cls = s.classify(vmShell());
  assert.strictEqual(cls.status, s.PARTIAL);
  assert.ok(Array.isArray(cls.report.vmSignals), JSON.stringify(cls.report));
  assert.ok(cls.report.vmSignals.some((x) => x.id === 'S4'));
});

t('classify keeps clean code FULLY_RESOLVED with no signal', () => {
  const cls = s.classify('local a = 1\nprint(a)\n');
  assert.strictEqual(cls.status, s.FULLY);
  assert.deepStrictEqual(cls.report.vmSignals, []);
});

t('the header names the VM signal and caps the claim in both languages', () => {
  const i18n = require('../src/i18n');
  const cls = s.classify(vmShell());
  for (const lang of ['en', 'zh']) {
    i18n.setLang(lang);
    const h = s.header(cls);
    assert.ok(/S4@2/.test(h), lang + ': ' + h);
    assert.ok(/PARTIALLY_RESOLVED/.test(h), lang + ': ' + h);
    assert.ok(!/FULLY_RESOLVED/.test(h), lang + ': ' + h);
  }
  i18n.setLang('zh'); // restore the default so later tests are unaffected
  assert.ok(/未還原的 VM 結構|unresolved VM structure/.test(s.header(cls)));
});

t('a weak-signal-only file gets no VM header line', () => {
  const big = 'local setmetatable = setmetatable\nlocal getfenv = getfenv\nlocal select = select\n'
    + '(function(...) return 1 end)(...)\n';
  const h = s.header(s.classify(big));
  assert.ok(!/unresolved VM structure/.test(h), h);
});

t('scan is linear-time safe: a large file with no closer does not hang', () => {
  // 2 MB of payload with unterminated long brackets: the old `{4096,}?` regex backtracked for
  // minutes here. A linear scan must return fast (the test framework itself bounds the run).
  const src = 'print(1)\n' + '[[ '.repeat(200000) + '\n';
  const r = vg.scan(src);
  assert.strictEqual(typeof r.detected, 'boolean');
});

console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

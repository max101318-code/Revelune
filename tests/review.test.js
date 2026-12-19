'use strict';
// Regression tests for the quality-review sidecar (v2.1 R-02/R-05/R-06/R-07/R-08/R-12).
// Fail-soft like the rest of the suites so the neuter audit can name a guard by its `ok` line.
const assert = require('assert');
const rev = require('../src/review');
let n = 0; const failed = [];
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

function vmShell(arms = 22) {
  let body = 'local pc = 0\nwhile true do\n  if op == 0 then R[pc] = K[0]\n';
  for (let i = 1; i < arms; i++) body += `  elseif op == ${i} then R[pc] = K[${i}]\n`;
  return body + '  else break end\n  pc = pc + 1\nend\nreturn R\n';
}
function symbioteLike() {
  let b = 'local CoreGui = game:GetService("CoreGui")\n';
  for (let i = 0; i < 21; i++) b += 'makewriteable(getfenv())\n';
  b += 'Frame5.InputBegan = function(...)\nend\n';
  b += 'Frame5.InputEnded = function(...)\nend\n';
  b += 'UserInputService.InputChanged = function(...)\nend\n';
  b += 'task.delay(2, function(...) end)\n';
  b += 'setclipboard("https://discord.gg/x")\n';
  b += 'request({Url="https://symbiote.cc/getlink"})\n';
  return b;
}

// --- R-12: confidence is the fixed §5.2.1 formula, hand-reproducible -----------------------
t('confidence reproduces the spec worked example (0.36 for symbiote)', () => {
  const prov = { observed: 0.52, traced: 0.31, inferred: 0.17 };
  assert.strictEqual(rev.confidence('UI_ONLY', new Array(6), prov, 'PASS'), 0.36);
});
t('confidence clamps to 0 and never exceeds 1', () => {
  assert.strictEqual(rev.confidence('UNRESOLVED', new Array(10), { observed: 0, inferred: 1 }, 'NOT_RUN'), 0);
  assert.strictEqual(rev.confidence('FULLY_RESOLVED', [], { observed: 1, inferred: 0 }, 'PASS'), 1);
});
t('confidence cannot upgrade a status: a high score stays PARTIAL_DEOBF', () => {
  const r = rev.build('local a=1\nprint(a)\n', 'local a=1\nprint(a)\n', { v1Status: 'FULLY_RESOLVED' });
  assert.ok(r.confidence > 0.9, JSON.stringify(r));
  assert.strictEqual(r.transform_status, 'FULLY_RESOLVED'); // no threat -> no forced cap
});

// --- R-02: two dimensions, no upgrade, threat mapped from R-01 signals ---------------------
t('a surviving VM maps to CUSTOM_VM and caps transform below FULLY', () => {
  const vm = vmShell();
  const r = rev.build(vm, vm, { v1Status: 'FULLY_RESOLVED' });
  assert.strictEqual(r.threat_or_vm_status, 'CUSTOM_VM');
  assert.ok(!['FULLY_RESOLVED', 'PARTIAL_AST', 'UNPACKED'].includes(r.transform_status), JSON.stringify(r));
  assert.ok(r.vm_signals.some((s) => s.id === 'S4'));
});
t('plain readable code is NONE and keeps FULLY', () => {
  const r = rev.build('local a=1\nprint(a)\n', 'local a=1\nprint(a)\n', { v1Status: 'FULLY_RESOLVED' });
  assert.strictEqual(r.threat_or_vm_status, 'NONE');
  assert.strictEqual(r.transform_status, 'FULLY_RESOLVED');
});
t('remote loader flag maps to REMOTE_LOADER and caps FULLY', () => {
  const r = rev.build('x', 'loadstring(game:HttpGet("https://x/y"))()\n', { v1Status: 'FULLY_RESOLVED', remoteLoader: true });
  assert.strictEqual(r.threat_or_vm_status, 'REMOTE_LOADER');
  assert.strictEqual(r.transform_status, 'PARTIAL_DEOBF');
});
t('traceOnly never claims FULLY', () => {
  const r = rev.build('x', 'print(1)\n', { v1Status: 'FULLY_RESOLVED', traceOnly: true });
  assert.strictEqual(r.transform_status, 'TRACE_ONLY');
});

// --- R-05: syntax gate never rewrites, never guesses broken --------------------------------
t('balanced code passes syntax; unbalanced is BROKEN_SYNTAX', () => {
  assert.strictEqual(rev.syntaxProbe('local t = {1,2}\nprint(t[1])\n').status, 'PASS');
  assert.strictEqual(rev.syntaxProbe('if x then print(1)\n').status, 'BROKEN_SYNTAX');
});
t('long brackets and quoted parentheses do not trip the balance counter', () => {
  const src = 'local s = [[ ( ) { ]] \nlocal q = "([{"\nprint(s, q)\n';
  assert.strictEqual(rev.syntaxProbe(src).status, 'PASS', JSON.stringify(rev.syntaxProbe(src)));
});
t('multi-statement lines are reported but do not lower syntax_check', () => {
  const p = rev.syntaxProbe('a = 1 b = 2\n');
  assert.strictEqual(p.multiStatementLines, 1);
  assert.strictEqual(p.status, 'PASS');
});

// --- R-06: gap map, unknown originals, no fabrication --------------------------------------
t('empty handlers and unhandled http are located with unknown originals', () => {
  const r = rev.build(symbioteLike(), symbioteLike(), { v1Status: 'PARTIALLY_RESOLVED', traceOnly: true });
  const kinds = r.gaps.map((g) => g.kind);
  assert.ok(kinds.includes('empty_handler'), JSON.stringify(r.gaps));
  assert.ok(kinds.includes('unhandled_http'), JSON.stringify(r.gaps));
  assert.ok(r.gaps.every((g) => g.original === 'unknown'));
});
t('a caller-supplied gap is kept; an unlocatable one stays unknown', () => {
  const r = rev.build('print(1)\n', 'print(1)\n', { gaps: [{ kind: 'missing_upvalue', symbol: 'Continue' }] });
  assert.strictEqual(r.gaps[0].kind, 'missing_upvalue');
  assert.strictEqual(r.gaps[0].line, null);
  assert.strictEqual(r.gaps[0].original, 'unknown');
});

// --- R-07: sinks, urls, executor-only separation -------------------------------------------
t('sensitive sinks collapse repeated makewriteable into one count', () => {
  const r = rev.build(symbioteLike(), symbioteLike(), { v1Status: 'PARTIALLY_RESOLVED' });
  const mw = r.sensitive_sinks.filter((s) => s.api === 'makewriteable');
  assert.strictEqual(mw.length, 1, JSON.stringify(mw));
  assert.strictEqual(mw[0].count, 21);
});
t('external urls carry line, sink and callback flag', () => {
  const r = rev.build(symbioteLike(), symbioteLike(), { v1Status: 'PARTIALLY_RESOLVED' });
  const u = r.external_urls.find((x) => x.url.includes('symbiote.cc'));
  assert.ok(u, JSON.stringify(r.external_urls));
  assert.strictEqual(typeof u.line, 'number');
  assert.strictEqual(u.callback, false);
});
t('executor-only APIs are separated from standard Luau', () => {
  const r = rev.build(symbioteLike(), symbioteLike(), { v1Status: 'PARTIALLY_RESOLVED' });
  assert.ok(r.executor_only_apis.includes('makewriteable'));
  assert.ok(r.executor_only_apis.includes('request'));
  assert.ok(!r.executor_only_apis.includes('print'));
});

// --- R-08: count only, never rewrite the delivery ------------------------------------------
t('cleanup counts repeated calls but marks applied=false', () => {
  const r = rev.build(symbioteLike(), symbioteLike(), { v1Status: 'PARTIALLY_RESOLVED' });
  assert.strictEqual(r.cleanup.collapsed_calls, 21);
  assert.strictEqual(r.cleanup.applied_to_delivery, false);
});

// --- R-12: provenance sums to 1, honest diff, sha256 of input -------------------------------
t('provenance breakdown sums to exactly 1 and rejects a bad split', () => {
  const r = rev.build('print(1)\n', 'print(1)\n', {});
  assert.strictEqual((r.provenance_breakdown.observed + r.provenance_breakdown.traced + r.provenance_breakdown.inferred).toFixed(2), '1.00');
  assert.throws(() => rev.provenance({ provenance: { observed: 0.5, traced: 0.2, inferred: 0.2 } }, false));
});
t('diff without a base is honest not_run; with a base counts line changes', () => {
  assert.strictEqual(rev.diff('a\n', undefined).method, 'not_run');
  const d = rev.diff('a\nb\n', 'a\n');
  assert.strictEqual(d.added_lines, 1);
  assert.strictEqual(d.removed_lines, 0);
  assert.strictEqual(d.method, 'multiset_line_diff');
});
t('input_sha256 is the sha256 of the exact input bytes', () => {
  const crypto = require('crypto');
  const inp = 'local a = 1\n';
  const r = rev.build(inp, 'local a = 1\n', {});
  assert.strictEqual(r.input_sha256, crypto.createHash('sha256').update(Buffer.from(inp, 'latin1')).digest('hex'));
  assert.strictEqual(r.input_bytes, Buffer.from(inp, 'latin1').length);
});
t('schema has every field the v2.1 §5.2 table requires', () => {
  const r = rev.build('x', 'print(1)\n', {});
  for (const k of ['schema_version', 'input_sha256', 'input_bytes', 'env_profile', 'brand',
    'transform_status', 'threat_or_vm_status', 'confidence', 'syntax_check', 'vm_signals',
    'external_loaders', 'external_urls', 'sensitive_sinks', 'executor_only_apis', 'gaps',
    'provenance_breakdown', 'cleanup', 'diff']) {
    assert.ok(Object.hasOwn(r, k), 'missing ' + k);
  }
  assert.strictEqual(r.brand, null, 'unrecognised brand must be null, never "no protection"');
});

console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

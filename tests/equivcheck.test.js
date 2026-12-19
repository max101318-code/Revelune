'use strict';

// src/equivcheck.js is what turns "whitespace only, no token changed" from a promise in a
// message into a measurement of the file being delivered. These tests pin both halves: that
// a rewrite which moved a token is caught and refused, and that the refusal says which token
// it was - and that the two layout call sites actually ask instead of trusting the formatter.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const eq = require('../src/equivcheck');
const { format } = require('../src/luafmt');

const ROOT = path.join(__dirname, '..');
let passed = 0;
function t(name, fn) { fn(); passed++; console.log(`ok ${name}`); }

const SAMPLE = [
  'local a = 1\nif a then\nprint("x", a)\nend\n-- note\nreturn a\n',
  'local t = {}\nfor i = 1, 10 do\n  t[i] = i * 2\nend\nreturn t\n',
].join('\n');

t('a whitespace-only rewrite is measured token by token', () => {
  const laid = format(SAMPLE);
  assert.notStrictEqual(laid, SAMPLE, 'the formatter did nothing, so this proved nothing');
  const r = eq.conserved(SAMPLE, laid);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.tokens > 20, r.tokens);
});

t('the kind is part of the token, so 1 is not the string "1"', () => {
  assert.notStrictEqual(eq.tokens('a = 1'), eq.tokens('a = "1"'));
  assert.strictEqual(eq.tokens('a=1'), eq.tokens('a\n  =   1'));
});

t('a token that went missing is refused, and named', () => {
  const lost = eq.conserved(SAMPLE, SAMPLE.replace('print(', '('));
  assert.strictEqual(lost.ok, false);
  assert.strictEqual(lost.why, 'code');
  const said = eq.describe(lost.diff);
  assert.ok(/print/.test(said) || /str:x/.test(said), said);
  assert.ok(/token #\d+/.test(said), said);
});

t('the tokens a disagreement quotes cannot talk back to the console', () => {
  // describe() prints five tokens from around the disagreement, and those tokens are the
  // user's file. A string literal full of escape sequences would otherwise be written
  // straight to the terminal - the same rule the 取證 line in auto-decompile.py follows.
  const r = eq.conserved('local a = "\x1b[2J"\nlocal b = 1\n', 'local a = "x"\nlocal b = 1\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  const said = eq.describe(r.diff);
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(said), JSON.stringify(said));
  assert.ok(/<ESC>/.test(said), said);
  assert.ok(/token #\d+/.test(said), said);
  // describe() has a second shape, for a token that exists on one side only. It quotes the
  // same stranger's file, so it goes through the same rule - and this branch is reached by
  // a real case: a layout pass that deletes a statement reports the tokens it dropped.
  for (const [dir, before, after] of [
    ['only before', 'local b = 1\nprint(b)\nx = "\x1b[2Jhidden\x00"\n', 'local b = 1\nprint(b)\n'],
    ['only after', 'local b = 1\nprint(b)\n', 'local b = 1\nprint(b)\nx = "\x1b[9mhidden\x7f"\n'],
  ]) {
    const one = eq.conserved(before, after);
    assert.strictEqual(one.ok, false, dir);
    const quoted = eq.describe(one.diff);
    assert.ok(quoted.includes(dir), `${dir}: ${quoted}`);
    assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(quoted), JSON.stringify(quoted));
    assert.ok(/<ESC>/.test(quoted), `${dir}: ${quoted}`);
  }
});

t('the bug that started this, A-(-B) becoming A--B, does not read as conserved', () => {
  const r = eq.conserved('local x = A - (-B)\n', 'local x = A --B\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.strictEqual(r.why, 'code');
});

t('a dropped comment is refused, and called a comment rather than code', () => {
  const src = 'local a = 1\n-- keep me\n';
  const r = eq.conserved(src, 'local a = 1\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.strictEqual(r.why, 'comment', 'a lost note must not be reported as changed code');
});

t('a shebang is measured as a note, never as code', () => {
  // `#!/usr/bin/env lua` is a line every Lua reader skips, so it belongs on the comment side of
  // the check: it must not appear in the code-only stream, and losing it must be named a lost
  // note rather than changed code. Classified as an operator instead, the same rewrite is
  // refused for the wrong reason - and a reader chasing a phantom code change finds nothing.
  const src = '#!/usr/bin/env lua\nlocal a = 1\n';
  assert.strictEqual(eq.tokens(src, false), eq.tokens('local a = 1\n', false));
  assert.strictEqual(eq.conserved(src, format(src)).ok, true, JSON.stringify(eq.conserved(src, format(src))));
  const lost = eq.conserved(src, 'local a = 1\n');
  assert.strictEqual(lost.ok, false, JSON.stringify(lost));
  assert.strictEqual(lost.why, 'comment', JSON.stringify(lost));
});

t('both layout call sites ask equivcheck instead of trusting the formatter', () => {
  for (const rel of ['deob.js', 'src/static.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(/equiv(check| = require\(.\/equivcheck.\))/.test(src) || /equiv\./.test(src),
              `${rel} no longer loads equivcheck`);
    assert.ok(/conserved\(/.test(src), `${rel} formats without measuring the tokens`);
    // measuring is not deciding: a call whose verdict nothing reads accepts every rewrite,
    // which is the failure this layer exists to catch, so the gate itself is pinned too.
    assert.ok(/\bsame\.ok\b|conserved\([^)]*\)\.ok/.test(src),
              `${rel} measures the tokens but never reads the answer`);
  }
});

t('the report runs on a real file and says what it does not prove', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'equiv_'));
  const f = path.join(dir, 'one.lua');
  fs.writeFileSync(f, SAMPLE, 'latin1');
  const r = cp.spawnSync(process.execPath,
                         [path.join(ROOT, 'tools', 'equivalence_report.js'), f],
                         { encoding: 'utf8', cwd: ROOT, timeout: 120000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/tokens preserved/.test(r.stdout), r.stdout);
  assert.ok(/NOT a semantic equivalence proof/.test(r.stdout), r.stdout);
  assert.ok(/behaves like the protected file/.test(r.stdout), r.stdout);
  fs.rmSync(dir, { recursive: true, force: true });
});

t('a CR-terminated script is measured by its real tokens, not by one comment', () => {
  // The gate only guards what it can see. Before #189 a file whose lines end with a lone `\r`
  // lexed as ONE line comment, so this compared one comment with one comment and reported
  // success with 0 significant tokens - measured over the bundled corpus, 10 of the 11 samples
  // collapsed that way, a 105 KB protected script among them.
  const src = '-- Obfuscated by TestBrand v1.0\nlocal a = 1\nif a then print(a) end\nreturn a\n';
  const cr = src.replace(/\n/g, '\r');
  const lf = eq.conserved(src, format(src));
  const got = eq.conserved(cr, format(cr));
  assert.ok(lf.ok && got.ok, JSON.stringify({ lf, got }));
  assert.ok(got.tokens >= 10, `the CR file was measured as ${got.tokens} tokens`);
  assert.strictEqual(got.tokens, lf.tokens);
});

console.log(`${passed} tests passed`);

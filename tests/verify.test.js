'use strict';

// The last gate before a file reaches the user: nothing goes out unless Luau itself can
// parse it. These tests pin both halves - that a broken text is actually detected, and that
// a detected break never becomes the delivered file.
//
// Half of these cases are about the machine NOT having bin/luau-ast, so they must not depend
// on it. An earlier version of this file skipped itself entirely when the binary was absent
// and never exercised that branch - which is how the "no verifier" path ended up handing back
// the raw input while the log still claimed the file had been laid out.

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const verify = require('../src/verify');
const { luauAst } = require('../src/harness');

let passed = 0;
const failed = [];
// Every test runs even when an earlier one is red: the neuter audit proves a guard by showing
// that one named `ok <name>` line disappears, which only identifies the right test if a
// failure further up the file does not abort the rest of it.
function t(name, fn) {
  try { fn(); passed++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
}

// the same path verify.check() will actually ask for, so a machine without the parser skips
// the cases that need one and says so, rather than failing them
const exe = luauAst();
const hasVerifier = fs.existsSync(exe);
if (!hasVerifier) console.log(`note: ${exe} is not present, the cases that need a real parser will report skip`);

// a case that only means something when an actual parser can answer
function tVerifier(name, fn) {
  if (!hasVerifier) { console.log(`skip ${name}`); return; }
  t(name, fn);
}

// point the verifier path at something that does not exist, then put it back
function withoutVerifier(fn) {
  const saved = process.env.DEOB_LUAU_AST_EXE;
  process.env.DEOB_LUAU_AST_EXE = path.join(os.tmpdir(), 'no_such_luau_ast_' + process.pid);
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.DEOB_LUAU_AST_EXE; else process.env.DEOB_LUAU_AST_EXE = saved;
  }
}

tVerifier('a readable file is accepted', () => {
  const r = verify.check('local t = {}\nfor i = 1, 10 do t[i] = i end\nreturn t\n');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.skipped, false);
});

tVerifier('a file with a syntax error is refused and says where', () => {
  const r = verify.check('print(1\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.ok(/Parse errors/.test(r.error), r.error);
  assert.ok(/\(\d+, \d+\)/.test(r.error), `expected a position in: ${r.error}`);
});

tVerifier('a parse check removes its temporary directory as well as its file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_cleanup_test_'));
  const savedTemp = process.env.TEMP, savedTmp = process.env.TMP;
  process.env.TEMP = root;
  process.env.TMP = root;
  try {
    assert.strictEqual(verify.check('print(1)\n').ok, true);
    assert.deepStrictEqual(fs.readdirSync(root), [], 'deobchk directory leaked after verification');
  } finally {
    if (savedTemp === undefined) delete process.env.TEMP; else process.env.TEMP = savedTemp;
    if (savedTmp === undefined) delete process.env.TMP; else process.env.TMP = savedTmp;
    fs.rmdirSync(root);
  }
});

t('an empty body is not reported as broken', () => {
  assert.strictEqual(verify.check('').ok, true);
  assert.strictEqual(verify.check('   \n').ok, true);
});

t('without a verifier the gate reports skipped, never a failure', () => {
  withoutVerifier(() => {
    const r = verify.check('print(1\n');
    assert.strictEqual(r.ok, null, JSON.stringify(r));
    assert.strictEqual(r.skipped, true);
    const p = verify.pick([{ text: 'print(1\n', label: 'bad' }]);
    assert.strictEqual(p.skipped, true);
    assert.strictEqual(p.reverted, false);
  });
});

// The regression this whole branch exists for: with no verifier nothing has been refused, so
// dropping to the last candidate silently un-does the layout the console has just announced.
t('without a verifier the nicest candidate is the one delivered', () => {
  const laid = 'local t = {}\nfor i = 1, 10 do\n  t[i] = i\nend\nreturn t\n';
  const raw = 'local t={} for i=1,10 do t[i]=i end return t\n';
  withoutVerifier(() => {
    const p = verify.pick([
      { text: laid, label: 'cleanup + layout' },
      { text: raw, label: 'cleanup' },
      { text: raw + 'print(t)\n', label: 'original input' },
    ]);
    assert.strictEqual(p.text, laid, p.text);
    assert.strictEqual(p.noVerifier, true, JSON.stringify(p));
    assert.strictEqual(p.skipped, true, JSON.stringify(p));
    assert.strictEqual(p.reverted, false, JSON.stringify(p));
    assert.strictEqual(p.error, null, JSON.stringify(p));
    assert.strictEqual(p.unparseableInput, false, JSON.stringify(p));
  });
});

tVerifier('pick hands back the prettiest text that still parses', () => {
  const p = verify.pick([
    { text: 'local x=1\nprint(x)\n', label: 'layout' },
    { text: 'print(1\n', label: 'broken cleanup' },
    { text: 'print(2)\n', label: 'original' },
  ]);
  assert.strictEqual(p.text, 'local x=1\nprint(x)\n');
  assert.strictEqual(p.reverted, false);
  assert.strictEqual(p.error, null);
  assert.strictEqual(p.noVerifier, false);
});

// The gate has to look at the bytes that actually get delivered. The same text re-encoded as
// latin1 is a different file: each UTF-8 byte of a Chinese string becomes two bytes, or gets
// cut to junk, and Luau then legitimately reports a malformed string. Before this parameter
// existed the engine-output gate checked latin1 bytes while the writer shipped UTF-8 ones, so
// every non-ASCII script was accused of arriving broken and lost its layout.
const CJK = 'local s = "\u73a9\u5bb6\u540d\u7a31 \u{1F436} (Username)"\nprint(s)\n';
tVerifier('a UTF-8 candidate is checked as the bytes it will be written as', () => {
  const right = verify.check(CJK, 'utf8');
  assert.strictEqual(right.ok, true, JSON.stringify(right));
  const wrong = verify.check(CJK, 'latin1');
  assert.strictEqual(wrong.ok, false, 'the gate must not certify a byte sequence it never checked');
  const p = verify.pick([{ text: CJK, label: 'cleanup + layout' }, { text: 'print(1)\n', label: 'engine output' }], 'utf8');
  assert.strictEqual(p.text, CJK, p.text);
  assert.strictEqual(p.error, null, JSON.stringify(p));
  assert.strictEqual(p.reverted, false, JSON.stringify(p));
  assert.strictEqual(p.unparseableInput, false, JSON.stringify(p));
});

tVerifier('a broken cleanup is reverted to the version before it', () => {
  // the real hazard: a folded literal glued onto a keyword reads as one name
  const p = verify.pick([
    { text: 'x = or153001.5\n', label: 'cleanup' },
    { text: 'x = true or 153001.5\n', label: 'original' },
  ]);
  assert.strictEqual(p.text, 'x = true or 153001.5\n', p.text);
  assert.strictEqual(p.reverted, true);
  assert.strictEqual(p.unparseableInput, false);
  assert.ok(p.error && /Parse errors/.test(p.error), JSON.stringify(p));
});

tVerifier('an input that was never valid is called what it is', () => {
  // control for the no-verifier case above: the verifier DID run and refused everything,
  // so the most original text comes back and says so instead of looking like a clean pass
  const p = verify.pick([
    { text: 'print(1\n', label: 'cleanup' },
    { text: 'print(2\n', label: 'original' },
  ]);
  assert.strictEqual(p.unparseableInput, true, JSON.stringify(p));
  assert.strictEqual(p.skipped, false, JSON.stringify(p));
  assert.strictEqual(p.noVerifier, false, JSON.stringify(p));
  assert.strictEqual(p.reverted, true, JSON.stringify(p));
  assert.strictEqual(p.text, 'print(2\n');
});

t('an empty candidate list is not a verdict', () => {
  const p = verify.pick([]);
  assert.strictEqual(p.text, '');
  assert.strictEqual(p.skipped, true);
  assert.strictEqual(p.noVerifier, false);
  assert.strictEqual(p.error, null);
});

// Luau names the character it choked on, so this message is a quote of the input file, and
// it goes both to the console and into the delivered file's header comment. Measured
// 2026-10-07: a script whose first byte was 0x1b produced `got '<raw ESC>'`, which retitled
// the window and put a control byte inside a `-- ` header line the dispatcher later parses.
const C0 = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
t('a parse error that quotes a control byte is spelled out, not printed', () => {
  const hostile = 'Parse errors were encountered:\n(0, 0) - (0, 1) - Expected identifier when parsing expression, got \'\x1b\'\n(0, 1) - (0, 2) - Expected identifier when parsing expression, got \']\'\n';
  const msg = verify.firstError(hostile);
  assert.ok(!C0.test(msg), JSON.stringify(msg));
  assert.ok(msg.includes("<ESC>'"), `the escape was hidden instead of spelled out: ${JSON.stringify(msg)}`);
  assert.ok(/\(0, 0\) - \(0, 1\)/.test(msg), msg);
  assert.ok(/\(0, 1\) - \(0, 2\)/.test(msg), `the second position was dropped: ${msg}`);
  assert.ok(/Parse errors/.test(msg), msg);
});

tVerifier('a file whose own bytes are control characters is refused safely', () => {
  // the same message reached through the real gate, on the real parser
  const r = verify.check('\x1bprint(1\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.ok(!C0.test(r.error), JSON.stringify(r.error));
  assert.ok(r.error.includes('<ESC>'), JSON.stringify(r.error));
  const p = verify.pick([{ text: '\x1bprint(1\n', label: 'cleanup' }]);
  assert.ok(!C0.test(p.error), JSON.stringify(p.error));
});

console.log(`${passed} tests passed`);
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

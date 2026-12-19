'use strict';

// One rule for what this program prints: a byte that came out of somebody else's protected
// script must not be able to drive the console it is quoted in.
//
// The per-site calls in src/i18n.js's users are the belt; installConsoleGuard() at each Node
// entry point is the braces, so a `[!]` line added next month that echoes an engine's stderr
// is safe without its author having to know this file exists. Measured 2026-10-07: the parse
// gate's own message (`Expected identifier ... got '<ESC>'`) reached the console and the
// delivered file's header that way.

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { consoleSafe, visible } = require('../src/i18n');

let passed = 0;
const failed = [];
// fail-soft, like the other suites: the neuter audit proves a guard by showing that one named
// `ok <name>` line disappears, which needs a red test not to hide the ones after it.
function t(name, fn) {
  try { fn(); passed++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
}

const C0_OR_C1 = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

// visible() flattens a quote into one line; the console rule must not, or every progress
// block this program prints arrives as a single run-on sentence.
t('consoleSafe neutralises what can act on a terminal and nothing else', () => {
  assert.strictEqual(consoleSafe('a\x1b[2Jb'), 'a<ESC>[2Jb');
  assert.strictEqual(consoleSafe('x\x00y\x1fz'), 'x.y.z');
  assert.strictEqual(consoleSafe('\x7f'), '.');
  assert.strictEqual(consoleSafe('\x85\x9f'), '..');       // C1 really arrives from UTF-8 files
  assert.strictEqual(consoleSafe('one\ntwo\r\nthree\n'), 'one\ntwo\r\nthree\n');
  assert.strictEqual(consoleSafe('\tindented\n'), '\tindented\n');
  assert.strictEqual(consoleSafe('正常中文與 emoji \u{1F436}'), '正常中文與 emoji \u{1F436}');
  assert.strictEqual(consoleSafe(''), '');
  assert.strictEqual(consoleSafe(undefined), '');
  assert.strictEqual(consoleSafe(null), '');
});

t('the two rules agree on what is unsafe and differ only in reflow', () => {
  const hostile = 'a\x1b[0mb\x00c\nd\té\x85';
  const flat = visible(hostile);
  const kept = consoleSafe(hostile);
  for (const out of [flat, kept]) {
    assert.ok(!C0_OR_C1.test(out), JSON.stringify(out));
    assert.ok(!out.includes('\x1b'), JSON.stringify(out));
  }
  assert.ok(kept.includes('\n') && kept.includes('\t'), JSON.stringify(kept));
  assert.ok(!flat.includes('\n') && !flat.includes('\t'), flat);
  assert.strictEqual(consoleSafe(consoleSafe(hostile)), consoleSafe(hostile));
});

// In-process installation would scrub this suite's own output, so the interception is proven
// in a child that does what an entry point does: install, then write.
t('installConsoleGuard intercepts what the process writes', () => {
  const lib = JSON.stringify(path.join(__dirname, '..', 'src', 'i18n.js'));
  const child = 'const g = require(' + lib + ');'
    + 'g.installConsoleGuard(); g.installConsoleGuard();'   // a second entry must not wrap twice
    + 'process.stdout.write("line1\\n\\x1b]0;pwned\\x07still line1\\n");'
    + 'process.stderr.write("a\\x00b\\n");'
    + 'process.stdout.write("callback kept", function () {});';
  const r = spawnSync(process.execPath, ['-e', child], { encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!C0_OR_C1.test(r.stdout), JSON.stringify(r.stdout));
  assert.ok(!C0_OR_C1.test(r.stderr), JSON.stringify(r.stderr));
  assert.ok(r.stdout.includes('<ESC>]0;pwned.still line1'), JSON.stringify(r.stdout));
  assert.strictEqual(r.stderr, 'a.b\n', JSON.stringify(r.stderr));
  // two lines stayed two lines: the guard reflows nothing
  assert.strictEqual(r.stdout, 'line1\n<ESC>]0;pwned.still line1\ncallback kept');
});

t('a Buffer written to the console stays the bytes it was', () => {
  // a Buffer is deliberate data (piping a file through stdout), not a message this program
  // wrote, so the guard passes it through - and must not throw on the way
  const r = spawnSync(process.execPath, ['-e',
    'process.stdout.write(Buffer.from([0x61, 0x00, 0x62]))'], { encoding: 'buffer', timeout: 60000 });
  assert.strictEqual(r.status, 0, r.stderr && r.stderr.toString());
  assert.deepStrictEqual([...r.stdout], [0x61, 0x00, 0x62]);
});

// Wiring: the behaviour above only protects a process that actually installs it, so each of
// the three entry points is checked for the call, and for it coming before the first print.
t('every Node entry point installs the guard before it can print', () => {
  for (const name of ['deob.js', 'deobx.js', 'auto_tool_launcher.js']) {
    const file = path.join(__dirname, '..', name);
    const text = fs.readFileSync(file, 'utf8');
    const at = text.indexOf('installConsoleGuard(');
    assert.ok(at > -1, `${name} never installs the console guard`);
    const firstPrint = Math.min(
      ...['process.stdout.write', 'process.stderr.write', 'console.log(', 'console.error(']
        .map((needle) => { const i = text.indexOf(needle); return i === -1 ? Infinity : i; }));
    assert.ok(at < firstPrint, `${name} installs it after it already prints`);
  }
});

console.log(`${passed} tests passed`);
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

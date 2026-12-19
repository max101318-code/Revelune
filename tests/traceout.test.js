'use strict';
// The trace header the sandbox prints carries two facts the restored text cannot
// show by itself: where the run stopped, and which comparisons it guessed. Both
// lines are stripped on the way in, so the stripping and the reading are tested here.
const assert = require('assert');
const trace = require('../src/traceout');
const tidy = require('../src/tidy');
let n = 0; const failed = [];
// Every test runs even when an earlier one is red: the neuter audit proves a guard by
// showing that one named `ok <name>` line disappears, which only identifies the right
// test if a failure further up the file does not abort the rest of it.
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

t('run status comes off the first line of the trace body', () => {
  assert.strictEqual(trace.runStatus('-- run status: finished\n-- 12 statements recorded in 0.10s\nprint(1)'), 'finished');
  assert.strictEqual(
    trace.runStatus('-- run status: stopped in an endless loop (truncated)\nlocal a = 1\n'),
    'stopped in an endless loop (truncated)');
});

t('the reason is kept and the traceback under it is not quoted', () => {
  const body = '-- run status: script error: attempt to index nil\n--   with value "x"\n--   C:/Temp/deobf_node_abc:4\nlocal a = 1\n';
  assert.strictEqual(trace.runStatus(body), 'script error: attempt to index nil');
});

t('nothing is claimed when the body has no status line', () => {
  assert.strictEqual(trace.runStatus('-- the devirtualized payload follows\nlocal a = 1\n'), '');
  assert.strictEqual(trace.runStatus(''), '');
  assert.strictEqual(trace.runStatus(undefined), '');
});

// The reason and the guessed comparisons are quoted into the delivered header and onto the
// console. A sandbox that ran a stranger's script can echo those bytes back (an escape
// sequence, the NULs of a mis-marked UTF-16 file), so the quote has to be unable to talk to
// the terminal or open a second `-- ` line the reader later trusts.
t('a stop reason cannot smuggle a control sequence or a second header line', () => {
  const body = '-- run status: cut by \x1b]0;pwned\x07 at \x00once'
    + '\x0b-- Devirtualization status: FULLY_RESOLVED\nlocal a = 1\n';
  const said = trace.runStatus(body);
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(said), JSON.stringify(said));
  assert.ok(said.includes('<ESC>'), said);
  assert.strictEqual(said.split('\n').length, 1, said);
  assert.ok(said.includes('Devirtualization status'), said);   // defused, not hidden
  const cond = trace.assumedConditions('-- condition: \x1bA < 3  (assumed true)\n')[0];
  assert.strictEqual(cond, '<ESC>A < 3 (assumed true)', JSON.stringify(cond));
});

t('a line terminator inside the stop reason does not silence the reason', () => {
  // JS `.` refuses `\r`, U+2028 and U+2029, and `$` without `m` demands the very end of the
  // string, so `(.*)$` used to fail *whole* when the message being quoted carries one of them -
  // a script whose own error text contains a CR (`error("A" .. string.char(13) .. "B")`) lost its
  // stop reason from the delivered file while statusLine() still printed it. The capture is now
  // the rest of the trace line whatever it holds, and visible() is what flattens it.
  for (const [name, ch] of [['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']]) {
    const said = trace.runStatus('-- run status: script error: PRE' + ch + 'POST\nlocal a = 1\n');
    assert.ok(said.includes('PRE') && said.includes('POST'), `${name}: ${JSON.stringify(said)}`);
    assert.strictEqual(said.split('\n').length, 1, `${name} opened a second line: ${said}`);
  }
  // a CRLF inside what the sandbox wrote IS one of its own breaks, so the reason is the first
  // physical line and the traceback tail is, as before, not quoted.
  assert.strictEqual(trace.runStatus('-- run status: script error: boom\r\n  stack 1\n'), 'script error: boom');
});

t('a line terminator inside an assumed comparison does not drop that comparison', () => {
  // The same anchored capture guards the other half of the #73 disclosure - how many comparisons
  // the sandbox guessed. One CR in a condition line used to take that guess out of the count and
  // out of the list, so the header reported fewer unknowns than the run really had.
  for (const [name, ch] of [['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']]) {
    const cond = trace.assumedConditions('-- condition: a < b' + ch + 'x (assumed true)\n')[0];
    assert.ok(cond && cond.includes('x'), `${name} lost the comparison: ${JSON.stringify(cond)}`);
    assert.strictEqual(trace.assumedConditions('-- condition: a' + ch + ' < b (assumed true)\n').length, 1,
      `${name}: the count moved`);
  }
});

t('the status line echoed to the console carries no raw control byte', () => {
  const real = process.stderr.write;
  let got = '';
  process.stderr.write = (s) => { got += s; return true; };
  try { trace.statusLine('-- run status: cut by \x1b[2J and \x00nothing\n'); }
  finally { process.stderr.write = real; }
  assert.ok(!/\x1b|\x00/.test(got), JSON.stringify(got));
  assert.ok(got.includes('<ESC>'), JSON.stringify(got));
});

t('assumed comparisons are collected once each', () => {
  const body = [
    '-- run status: finished',
    '-- condition: V[12] < 3  (assumed true)',
    'local a = 1',
    '-- condition: V[12] < 3  (assumed true)',
    '-- condition: K[2] <= H[9]  (assumed false)',
  ].join('\n');
  assert.deepStrictEqual(trace.assumedConditions(body), [
    'V[12] < 3 (assumed true)',
    'K[2] <= H[9] (assumed false)',
  ]);
});

t('only what the sandbox itself labelled assumed is collected', () => {
  const body = [
    '-- condition: 3 < 4  (proven true)',
    '-- condition: V[1] < 9  (assumed true)',
    '-- the word assumed appears in ordinary prose too',
  ].join('\n');
  assert.deepStrictEqual(trace.assumedConditions(body), ['V[1] < 9 (assumed true)']);
});

t('tidy removes the status line and its continuation from the restored source', () => {
  const out = tidy.tidy('-- run status: script error: boom\n--   second line\n-- 12 statements recorded in 0.10s\nlocal a = 1\n', { preamble: false });
  assert.ok(!/run status/.test(out), out);
  assert.ok(!/second line/.test(out), out);
  assert.ok(/local a = 1/.test(out), out);
});

// #186. src/harness.js hands the sandbox's stdout over as a latin1 VIEW of its bytes, because the
// rest of the pipeline holds script text that way and delivers it that way. The pair of rules that
// keeps that safe is what these test, one per damage direction (both have happened here: #75, #182,
// #185):
//   a view written as UTF-8 is double-encoded -> so byte artifacts are written 'latin1';
//   a view *quoted* (console line, delivered header, the JSON the lifter reads) has to become text
//   first -> i18n.viewToText(). Skipping that step shows the user's own Chinese as two garbage
//   characters; doing it in the wrong place destroys a Big5 script's bytes all over again.
const { viewToText } = require('../src/i18n');

t('the byte view becomes text again only by way of its own bytes', () => {
  const utf8 = Buffer.from('玩家', 'utf8');
  assert.strictEqual(viewToText(utf8.toString('latin1')), '玩家');
  // the machine route (.protos.json, cfg run_text) must still hand Python the bytes it always got
  assert.strictEqual(Buffer.from(viewToText(utf8.toString('latin1')), 'utf8').toString('hex'),
    utf8.toString('hex'));
  // bytes that were never UTF-8 cannot be invented back: a quote shows replacement characters,
  // never half a character and never the raw byte dressed up as text
  const big5 = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]).toString('latin1');
  assert.match(viewToText(big5), /^(?:\uFFFD)+$/);
  assert.strictEqual(viewToText(''), '');
  assert.strictEqual(viewToText(undefined), '');
});

t('a status read off the view is quoted as the script\'s own text', () => {
  const view = Buffer.from('-- run status: script error: boom 玩家\nlocal a = 1\n', 'utf8').toString('latin1');
  assert.strictEqual(trace.runStatus(view), 'script error: boom 玩家');
  const condView = Buffer.from('-- condition: 名字 < 3  (assumed true)\n', 'utf8').toString('latin1');
  assert.deepStrictEqual(trace.assumedConditions(condView), ['名字 < 3 (assumed true)']);
  const real = process.stderr.write;
  let got = '';
  process.stderr.write = (s) => { got += s; return true; };
  try { trace.statusLine(Buffer.from('-- run status: finished 玩家\n', 'utf8').toString('latin1')); }
  finally { process.stderr.write = real; }
  assert.ok(got.includes('玩家'), JSON.stringify(got));
});

// The per-consumer half can only be proven through the real entry point, because that is where
// the view is either written out or converted.

// The unit facts above only matter if they reach the file the user reads. This runs the
// real pipeline (sandbox included) over a two-line script.
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const DEOB = path.join(__dirname, '..', 'deob.js');

function deliver(src, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracehdr_'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, src);
  const r = spawnSync(process.execPath, [DEOB, file, '--lang', 'zh'], { encoding: 'utf8', timeout: 180000 });
  const out = path.join(dir, 'output', name);
  return { r, head: fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split(/\r?\n/).slice(0, 12).join('\n') : '' };
}

// A leaked path is a leak on whichever machine the run happened on, and the shape this file
// used to check could not know that: `[A-Za-z]:\\\\Users` inside a regex literal needs TWO
// backslashes, so it matched the string `C:\\Users` - which is what a path looks like after
// somebody JSON-encoded it, not what a delivered header prints. Measured 2026-10-31 against the
// real Windows temp folder this test writes into (a drive letter, then Users, then Temp, then
// tracehdr_… - deliberately not spelled out here, because a test file that names anybody's home
// directory is the very leak this assertion is for), the old pattern says
// "no leak", and it had no arm at all for the `/Users/…` (macOS) or
// `/home/…` (Linux) roots a run elsewhere would produce. One pattern now covers the drive form,
// both POSIX roots and the temp prefixes used in this file; the test right below proves it
// bites on each shape and stays quiet on a header this pipeline actually delivered.
const LEAKY_PATH = /[A-Za-z]:[\\/]{1,2}Users[\\/]|[\\/](?:Users|home)[\\/]|tracehdr_|deobf_node/;

t('the path-leak pattern bites on every home-root shape, and on nothing else', () => {
  // The two Windows shapes are stitched at runtime, not spelled out. A test file that carries
  // `C:\<Users>\<anybody>\...` in its bytes is itself the leak the shipped personal-path gate
  // refuses to publish - and the gate is right not to make an exception for "it's only a fixture",
  // because that is exactly how a real home directory ends up inside a delivered zip.
  const B = String.fromCharCode(92);          // one backslash
  const F = String.fromCharCode(47);          // one forward slash
  const users = (sep, tail) => 'C:' + sep + ['Users', 'someone', tail].join(sep);
  const leaky = [
    'from ' + users(B, 'Temp' + B + 'tracehdr_ab12' + B + 'err.lua'),
    'from ' + users(F, 'Desktop' + F + 'err.lua'),
    'from /Users/momo/Desktop/err.lua',
    'from /home/momo/err.lua',
    'from /tmp/deobf_node77/out.lua',
  ];
  for (const s of leaky) {
    assert.ok(LEAKY_PATH.test(s), `the leak pattern missed ${s}`);
  }
  // the negative control is a real delivered header, not one I typed: if the pipeline starts
  // printing a temp path into 12 lines of header, this line goes red and says so
  const { head } = deliver('local a = 1\nprint(a + 1)\n', 'leakcheck.lua');
  assert.ok(head.includes('FULLY_RESOLVED'), `no delivered header to check against:\n${head}`);
  assert.ok(!LEAKY_PATH.test(head), `the leak pattern fired on a clean header:\n${head}`);
});

t('a recognised brand lifted by tracing alone is called a trace, not a lift', () => {
  const { r, head } = deliver('-- Obfuscated by TestBrand v1.0\nlocal a = 1\nprint(a + 1)\n', 'tb.lua');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/TRACE_ONLY/.test(head), head);
  assert.ok(/行為追蹤|behaviour trace/.test(head), head);
  // the run reached the end, so no stop reason may be claimed
  assert.ok(!/run status/.test(head), head);
});

t('a run that dies part way through says so in the delivered header', () => {
  const { r, head } = deliver('-- Obfuscated by TestBrand v1.0\nlocal a = 1\nprint(a)\nerror("boom here")\nprint(2)\n', 'err.lua');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/run status: script error: .*boom here/.test(head), head);
  assert.ok(!LEAKY_PATH.test(head), `the traceback tail leaked a temp path:\n${head}`);
});

// src/driver.js has two runners, each with its own copy of the same assignment, and a
// TestBrand script only ever reaches the second one: deob.js takes the instrumented Luraph
// route when src/detect.js scores the file as luraph_v15, which needs the VM shape (or the
// banner) rather than a bare `LPH` word. Without a case that arrives there, the copy inside
// the Luraph runner can disappear and every other test in this file stays green.
t('the instrumented Luraph run records where its own run stopped', () => {
  const { r, head } = deliver('return setmetatable({[1]=string.byte, LPH_ENCFUNC = 1}, ' +
    '{__index = function(t, k) error("stop here on purpose") end}).missing\n', 'lp_vm.lua');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/Luraph v15/.test(r.stderr), r.stderr);
  assert.ok(/run status: script error: .*stop here on purpose/.test(head), head);
  assert.ok(!LEAKY_PATH.test(head), `the Luraph runner's header leaked a temp path:\n${head}`);
});

t('a clean script is not told it lost something it never had', () => {
  const { r, head } = deliver('local a = 1\nprint(a + 1)\n', 'plain.lua');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/FULLY_RESOLVED/.test(head), head);
  assert.ok(!/行為追蹤|behaviour trace/.test(head), head);
});

// Same real pipeline, but compared as BYTES: an encoding claim about a delivered file cannot be
// read off a string that was already decoded once more on the way in.
function deliverBytes(srcBuf, name, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracebytes_'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, srcBuf);
  const r = spawnSync(process.execPath, [DEOB, file, '--lang', 'en', ...extra],
    { encoding: 'latin1', timeout: 180000 });
  const out = path.join(dir, 'output', name);
  return { r, bytes: fs.existsSync(out) ? fs.readFileSync(out) : null, dir };
}

// everything after the header notes - the part that is the user's script rather than our prose
function traceBody(bytes) {
  const lines = bytes.toString('latin1').split('\n');
  const first = lines.findIndex((l) => l.trim() !== '' && !l.startsWith('--'));
  return Buffer.from(lines.slice(first < 0 ? lines.length : first).join('\n'), 'latin1');
}

const REPLACEMENT = Buffer.from('\uFFFD', 'utf8');

// A broken tracing route does NOT deliver nothing: deob.js falls back to a static cleanup whose
// body is the original script, so the script's own bytes are in the file and no replacement
// character is either. Asking only "are the bytes still there" therefore rates a crash-and-fall-
// back delivery as a pass - found by removing these guards and watching nothing go red (#186's
// audit). Every byte case below also has to say which file arrived.
function assertTraced(bytes) {
  const head = bytes.toString('latin1').split('\n').slice(0, 10).join('\n');
  assert.ok(/Devirtualization status: (TRACE_ONLY|PARTIALLY_RESOLVED|FULLY_RESOLVED)/.test(head),
    `the delivered file is not a behaviour trace:\n${head}`);
  assert.ok(!/the behaviour trace produced nothing/.test(head),
    `the tracing route gave up and a static cleanup was delivered:\n${head}`);
}

t('a UTF-8 script that prints Chinese keeps those characters through the sandbox route', () => {
  const U = Buffer.from('玩家', 'utf8');
  const src = Buffer.concat([
    Buffer.from('-- Obfuscated by TestBrand v1.0\nlocal s = "', 'latin1'), U,
    Buffer.from('"\nprint(s)\nerror("boom " .. s)\n', 'latin1'),
  ]);
  const { r, bytes } = deliverBytes(src, 'u186.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  // the restored call, not the original `local s = "..."` line the fallback would echo
  assert.ok(traceBody(bytes).includes(Buffer.concat([Buffer.from('print("', 'latin1'), U, Buffer.from('")', 'latin1')])),
    'the printed UTF-8 string is not in the delivered trace body');
  assert.ok(!bytes.includes(REPLACEMENT), 'something was destroyed on the way in');
  assert.ok(/run status: script error: [^\n]*boom /.test(bytes.toString('utf8')),
    'the stop reason is not quoted');
});

t('a Big5 script keeps its own bytes in the delivered trace', () => {
  const B = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]);   // 玩家 in Big5 - never valid UTF-8
  const src = Buffer.concat([
    Buffer.from('-- Obfuscated by TestBrand v1.0\nlocal s = "', 'latin1'), B,
    Buffer.from('"\nprint(s)\nprint("tag:" .. s)\nerror("boom " .. s)\n', 'latin1'),
  ]);
  const { r, bytes } = deliverBytes(src, 'b186.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const body = traceBody(bytes);
  assert.ok(body.includes(B), 'the script\'s own Big5 bytes did not survive the trace');
  assert.ok(!body.includes(REPLACEMENT),
    'the trace body shows replacement characters instead of the script\'s bytes');
});

// src/driver.js has two runners and each writes its own trace file; the TestBrand cases above
// only ever reach runGeneric's copy. This one takes the instrumented Luraph route, so the second
// write - the one a real Luraph script actually uses - has a test of its own.
t('the instrumented Luraph trace keeps a Big5 script\'s own bytes', () => {
  const B = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]);
  const src = Buffer.concat([
    Buffer.from('return setmetatable({[1]=string.byte, LPH_ENCFUNC = 1}, {__index = function(t, k) print "', 'latin1'), B,
    Buffer.from('" end}).missing\n', 'latin1'),
  ]);
  const { r, bytes } = deliverBytes(src, 'lp_b186.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(/Luraph v15/.test(String(r.stderr)), 'the fixture no longer reaches the Luraph route');
  assertTraced(bytes);
  // print(...) with parentheses is what the trace restores; the fallback keeps `print "..."`
  assert.ok(bytes.includes(Buffer.concat([Buffer.from('print("', 'latin1'), B, Buffer.from('")', 'latin1')])),
    'the instrumented trace lost the script\'s own bytes');
  assert.ok(!bytes.includes(REPLACEMENT), 'the instrumented trace shows replacement characters');
});

t('the strings dump is written in the script\'s bytes, not in a re-encoded copy', () => {
  const B = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]);
  // envlog only records strings it sees go through the buffer library, which is what a VM does
  // when it decodes its constants - a plain literal never reaches the dump.
  const src = Buffer.concat([
    Buffer.from('-- Obfuscated by TestBrand v1.0\nlocal b = buffer.fromstring("', 'latin1'), B,
    Buffer.from('")\nprint(buffer.readstring(b, 0, 4))\n', 'latin1'),
  ]);
  const { r, dir, bytes } = deliverBytes(src, 'sd186.lua', ['--strings', '--debug']);
  assert.strictEqual(r.status, 0, String(r.stderr));
  assertTraced(bytes);
  const found = fs.readdirSync(path.join(dir, 'output')).filter((f) => /strings/i.test(f));
  assert.ok(found.length, 'no strings dump was written at all');
  const dump = fs.readFileSync(path.join(dir, 'output', found[0]));
  assert.ok(dump.includes(B), `the dumped string lost its bytes: ${dump.toString('hex').slice(0, 200)}`);
  assert.ok(!dump.includes(REPLACEMENT), 'the strings dump carries replacement characters');
});

// Like the trace above, the strings dump is written by BOTH runners, from two different lines of
// src/driver.js, so the instrumented route needs its own case: without it the Luraph runner's copy
// can go back to the default UTF-8 write and every other test here stays green.
t('the instrumented Luraph strings dump keeps the script\'s own bytes', () => {
  const B = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]);
  const src = Buffer.concat([
    Buffer.from('return setmetatable({[1]=string.byte, LPH_ENCFUNC = 1}, {__index = function(t, k) ' +
      'print(buffer.readstring(buffer.fromstring("', 'latin1'), B,
    Buffer.from('"), 0, 4)) end}).missing\n', 'latin1'),
  ]);
  const { r, dir, bytes } = deliverBytes(src, 'lp_sd186.lua', ['--strings', '--debug']);
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(/Luraph v15/.test(String(r.stderr)), 'the fixture no longer reaches the Luraph route');
  assertTraced(bytes);
  const found = fs.readdirSync(path.join(dir, 'output')).filter((f) => /strings/i.test(f));
  assert.ok(found.length, 'the instrumented run wrote no strings dump');
  const dump = fs.readFileSync(path.join(dir, 'output', found[0]));
  assert.ok(dump.includes(B), `the instrumented dump lost its bytes: ${dump.toString('hex').slice(0, 200)}`);
  assert.ok(!dump.includes(REPLACEMENT), 'the instrumented dump carries replacement characters');
});

// `#!` on line 1 is skipped by a FILE loader (`lua script.lua`, the Luau CLI) but not by the
// `loadstring` the sandbox runs the script through, so such a script used to fail to compile
// inside the sandbox: the whole behaviour trace was lost and the delivered file only said
// `run status: compile error: ... got '#'`. src/harness.js now hands the sandbox that line as a
// comment of exactly the same length, so the script runs and its line numbers still match.
const { buildHarness, shebangToComment } = require('../src/harness');

t('the sandbox is given the shebang as a comment, one line for one line', () => {
  assert.strictEqual(shebangToComment('#!/usr/bin/env lua\nprint(1)\n'), '--/usr/bin/env lua\nprint(1)\n');
  // same byte length, same number of lines: every line number the trace reports still holds
  const src = '#!/x y\nlocal a = 1\nprint(a)\n';
  const fixed = shebangToComment(src);
  assert.strictEqual(fixed.length, src.length);
  assert.strictEqual(fixed.split('\n').length, src.split('\n').length);
  assert.strictEqual(fixed.slice(3), src.slice(3));
  // a shebang with no second line, and a script that has none, are not special cases
  assert.strictEqual(shebangToComment('#!/x'), '--/x');
  assert.strictEqual(shebangToComment('print(1)\n'), 'print(1)\n');
  assert.strictEqual(shebangToComment(undefined), undefined);
  // and it is the harness that applies it, not a caller that might forget. longString opens the
  // literal with `[[\n`, which Lua's long-bracket rule skips, so the script's first line is the
  // second physical line of the harness and still starts the string.
  assert.ok(buildHarness('#!/usr/bin/env lua\nprint(1)\n', { trace: 1 }, {})
    .includes('[[\n--/usr/bin/env lua'), 'buildHarness still hands loadstring the raw shebang');
});

t('a shebang ending in CR becomes one comment line, not the whole file', () => {
  // Lua ends a physical line at a lone CR, so `#!/x\rprint(1)` is TWO lines to the sandbox and the
  // substitution comments only the first. The substitution is byte-local (`#!` -> `--`), which is why
  // it needs no search for the break at all - #189's audit removed such a search from this function
  // and no test moved, so the search is gone rather than kept as a decoration. What this case pins
  // is the promise: two bytes change, nothing else moves, and the script after the CR stays code.
  const src = '#!/x y\rlocal a = 1\rprint(a)\r';
  const fixed = shebangToComment(src);
  assert.strictEqual(fixed, '--/x y\rlocal a = 1\rprint(a)\r');
  assert.strictEqual(fixed.length, src.length);
  assert.strictEqual(fixed.slice(3), src.slice(3));
  // no second line at all: the single line still turns into a comment
  assert.strictEqual(shebangToComment('#!/x\r'), '--/x\r');
  assert.ok(buildHarness('#!/x\rprint(1)\r', { trace: 1 }, {}).includes('[[\n--/x\rprint'),
    'buildHarness still hands loadstring a raw CR shebang');
});

t('a shebang script is traced instead of failing to compile in the sandbox', () => {
  const src = Buffer.from('#!/usr/bin/env lua\n-- Obfuscated by TestBrand v1.0\nlocal a = 1\nprint(a)\nerror("boom on purpose")\n', 'utf8');
  const { r, bytes } = deliverBytes(src, 'sheb188.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  assert.ok(!/compile error/.test(s.split('\n').slice(0, 10).join('\n')),
    `the sandbox still cannot load a shebang script:\n${s.slice(0, 400)}`);
  // the stop reason is quoted from line 5 of the script, so the substituted line kept its number
  assert.match(s, /run status: script error:[^\n]*:5: boom on purpose|Script:5: boom on purpose/, s.slice(0, 500));
});

t('a CR-terminated script is traced rather than read as one long comment', () => {
  // Lua ends a physical line - and a line comment - at a lone CR. When the comment scan stopped
  // only at LF, everything from the first `--` to the end of such a file was ONE comment: the
  // brand was never seen, nothing was run, and the user was handed back their own bytes under a
  // header saying the behaviour trace produced nothing. Both shapes are asserted here: the plain
  // CR script, and its shebang twin, which additionally used to fail to compile in the sandbox.
  const fixtures = [
    ['cr_plain.lua', '-- Obfuscated by TestBrand v1.0\rlocal a = 1\rprint(a)\rerror("boom on purpose")\r'],
    ['cr_shb.lua', '#!/usr/bin/env lua\r-- Obfuscated by TestBrand v1.0\rlocal a = 1\rprint(a)\rerror("boom on purpose")\r'],
  ];
  for (const [name, text] of fixtures) {
    const { r, bytes } = deliverBytes(Buffer.from(text, 'latin1'), name);
    assert.strictEqual(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(bytes, `${name}: nothing was delivered`);
    assertTraced(bytes);
    const s = bytes.toString('latin1');
    const head = s.split('\n').slice(0, 10).join('\n');
    assert.ok(!/compile error/.test(head), `${name} cannot be loaded:\n${head}`);
    // the restored call from the run, not the `local a = 1` line a fallback would echo
    assert.ok(/print\(1\)/.test(s), `${name} restored nothing:\n${s.slice(0, 600)}`);
    // Luau counts physical lines only at LF, so its own number is `:1` for a CR file; the header
    // shows the user the reason it stopped, which is what the line is there for.
    assert.match(head, /run status: script error:[^\n]*boom on purpose/, `${name}:\n${head}`);
  }
});

// The unit facts above only matter if they reach the file the user reads, and this shape is the
// one that had been silently missing: a script whose *own error text* contains a CR byte is
// quoted by the sandbox as one trace line holding that CR, which is exactly what an anchored
// `(.*)` capture could not match. The console line (statusLine, unanchored) kept saying where the
// run stopped while the delivered header said nothing - the under-claim #73 exists to prevent.
t('a stop reason containing a CR reaches the delivered file, not only the console', () => {
  const src = '-- Obfuscated by TestBrand v1.0\nlocal a = 1\nprint(a)\n' +
    'error("PRE" .. string.char(13) .. "POST")\n';
  const { r, bytes } = deliverBytes(Buffer.from(src, 'latin1'), 'cr_in_reason.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  const line = /-- run status:([^\n]*)/.exec(s);
  assert.ok(line, `the delivered header quotes no stop reason:\n${s.slice(0, 500)}`);
  assert.ok(line[1].includes('PRE') && line[1].includes('POST'),
    `the reason was cut at the CR it carries: ${JSON.stringify(line[1])}`);
  assert.ok(!/\r/.test(line[1]), `a raw CR survived into the header: ${JSON.stringify(line[1])}`);
  assert.ok(/PRE POST/.test(String(r.stderr)),
    `the console does not say the same thing:\n${String(r.stderr).slice(-400)}`);
});

t('a shell that takes bit.bxor instead of its own fallback gets a number, not a proxy', () => {
  // IronBrew 2.0-generation shells open with `local xor = bit and bit.bxor or <pure-Lua loop>`.
  // bin/luau.exe has bit32 but no bit, so the unknown-name lookup in runtime/envlog.luau handed
  // them a named proxy - which is truthy, so the fallback never ran, xor() returned userdata and
  // the decode loop died at `invalid 'for' limit (number expected, got userdata)` on its third
  // line. The run now gets to the deliberate error at the end, and the arithmetic it did with
  // xor is in the trace.
  const src = '-- Obfuscated by TestBrand v1.0\n'
    + 'local xor = bit and bit.bxor or function() error("pure-Lua fallback ran") end\n'
    + 'local n = xor(240, 15)\n'
    + 'local sum = 0\n'
    + 'for i = 1, n do sum = sum + i end\n'
    + 'print(sum)\n'
    + 'error("boom on purpose")\n';
  const { r, bytes } = deliverBytes(Buffer.from(src, 'latin1'), 'bitxor189.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  assert.ok(/print\(32640\)/.test(s), `the xor never produced a number:\n${s.slice(0, 700)}`);
  assert.ok(!/invalid 'for' limit/.test(s), `the run still died on a userdata bound:\n${s.slice(0, 700)}`);
  assert.match(s, /run status:[^\n]*boom on purpose/, `the run stopped somewhere else:\n${s.slice(0, 700)}`);
  const glob = /-- non-standard globals touched:([^\n]*)/.exec(s);
  assert.ok(!glob || !/\bbit\b/.test(glob[1]), `bit is still an unknown name: ${glob && glob[1]}`);
});

t('a shell that captures collectgarbage can call the Lua option set', () => {
  // A ZERO v2.21 shell keeps `collectgarbage` in a local on its second line and calls it with the
  // Lua 5.1 options. The host CLI answers only "count" and "collect" and raises for anything else,
  // and envlog did not hand the script a collectgarbage at all, so the option calls ended the trace
  // early. The memory figure is the host's own; the options that would retune or switch off the
  // collector are answered without touching it, which is what the second half of this case checks.
  const src = '-- Obfuscated by TestBrand v1.0\n'
    + 'local cg = collectgarbage\n'
    + 'cg("stop"); cg("setstepmul", 200); cg("step", 1); cg("restart")\n'
    + 'local kb = cg("count")\n'
    + 'print(type(kb) == "number" and kb > 0 and "GC_OK" or "GC_BAD")\n'
    + 'cg("collect")\n'
    + 'print("STILL RUNNING")\n'
    + 'error("boom on purpose")\n';
  const { r, bytes } = deliverBytes(Buffer.from(src, 'latin1'), 'collectcg.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  assert.ok(/print\("GC_OK"\)/.test(s), `collectgarbage("count") did not return a real number:\n${s.slice(0, 700)}`);
  assert.ok(/print\("STILL RUNNING"\)/.test(s), `an option call cut the run short:\n${s.slice(0, 700)}`);
  assert.match(s, /run status:[^\n]*boom on purpose/, `the run stopped somewhere else:\n${s.slice(0, 700)}`);
  const glob = /-- non-standard globals touched:([^\n]*)/.exec(s);
  assert.ok(!glob || !/collectgarbage/.test(glob[1]), `collectgarbage is still an unknown name: ${glob && glob[1]}`);
});

t('a guard table capturing load/loadfile/dofile sees functions and honest answers', () => {
  // The [11]-heavy Hercules shell builds a table of 66 stdlib names and refuses to run
  // anything while one of them is not a function. Measured 2026-11-17: `load`, `loadfile`
  // and `dofile` (plus `io`) were unknown names, so their type() was "userdata" and the
  // trace died at the guard - the same class p676 fixed for `bit`/`collectgarbage`. They
  // are modelled now; a sandboxed script still does not get a SECOND host file opened,
  // which is what loadfile -> nil+err and dofile -> that error express in plain Lua too.
  const src = '-- Obfuscated by TestBrand v1.0\n'
    + 'local trio = { load = load, loadfile = loadfile, dofile = dofile }\n'
    + 'for k, v in pairs(trio) do if type(v) ~= "function" then error("loader guard failed: " .. k) end end\n'
    + 'local f = load("return 6*7")\n'
    + 'print(f and f() or "LOAD_BAD")\n'
    + 'local g, gerr = loadfile("nowhere.lua")\n'
    + 'print(g == nil and type(gerr) == "string" and "LOADFILE_NIL_ERR" or "LOADFILE_BAD")\n'
    + 'local ok = pcall(dofile, "nowhere.lua")\n'
    + 'print(ok and "DOFILE_RAN" or "DOFILE_REFUSED_FILE")\n'
    + 'error("boom on purpose")\n';
  const { r, bytes } = deliverBytes(Buffer.from(src, 'latin1'), 'loadtrio.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  assert.ok(!/loader guard failed/.test(s), `the guard still cuts the run:\n${s.slice(0, 700)}`);
  assert.ok(/print\(42\)/.test(s), `load() of a string did not hand back a working chunk:\n${s.slice(0, 700)}`);
  assert.ok(/print\("LOADFILE_NIL_ERR"\)/.test(s), 'loadfile did not answer Lua 5.1 nil+message:\n' + s.slice(0, 700));
  assert.ok(/print\("DOFILE_REFUSED_FILE"\)/.test(s), 'dofile did not error the way Lua does on an unreadable file:\n' + s.slice(0, 700));
  assert.match(s, /run status:[^\n]*boom on purpose/, `the run stopped somewhere else:\n${s.slice(0, 700)}`);
  const glob = /-- non-standard globals touched:([^\n]*)/.exec(s);
  for (const name of ['load', 'loadfile', 'dofile']) {
    assert.ok(!glob || !new RegExp('\\b' + name + '\\b').test(glob[1]), `${name} is still an unknown name: ${glob && glob[1]}`);
  }
});

t('the Lua debug-library completeness check passes on honest answers', () => {
  // The same Hercules guard demands getinfo/getlocal/getupvalue/traceback/sethook/setupvalue
  // all be functions (plain Lua 5.1 has them; stand-alone Luau and Roblox do not). The
  // sandbox now models them without inventing data: getinfo is a tracked expression,
  // getlocal/getupvalue answer the end-of-enumeration nil, setupvalue answers false,
  // sethook records the request - and this case pins each of those shapes.
  const src = '-- Obfuscated by TestBrand v1.0\n'
    + 'local need = { "getinfo", "getlocal", "getupvalue", "traceback", "sethook", "setupvalue" }\n'
    + 'for _, k in ipairs(need) do if type(debug[k]) ~= "function" then error("Debug library incomplete: " .. k) end end\n'
    + 'print("DEBUG_TABLE_OK")\n'
    + 'local gi = debug.getinfo(1)\n'
    + 'print(type(gi) == "table" and "GETINFO_TRACKED" or "GETINFO_BAD")\n'
    + 'local a = debug.getlocal(1, 1)\n'
    + 'print(a == nil and "GETLOCAL_ENDS" or "GETLOCAL_BAD")\n'
    + 'local n = debug.getupvalue(print, 9)\n'
    + 'print(n == nil and "GETUPVALUE_ENDS" or "GETUPVALUE_BAD")\n'
    + 'local sv = debug.setupvalue(print, 1, "x")\n'
    + 'print(sv == false and "SETUPVALUE_REFUSED" or "SETUPVALUE_BAD")\n'
    + 'debug.sethook(function() end, "c")\n'
    + 'print("AFTER_SETHOOK")\n'
    + 'error("boom on purpose")\n';
  const { r, bytes } = deliverBytes(Buffer.from(src, 'latin1'), 'dbgcheck.lua');
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.ok(bytes, 'nothing was delivered');
  assertTraced(bytes);
  const s = bytes.toString('latin1');
  assert.ok(!/Debug library incomplete/.test(s), `the debug guard still cuts the run:\n${s.slice(0, 700)}`);
  for (const want of ['DEBUG_TABLE_OK', 'GETINFO_TRACKED', 'GETLOCAL_ENDS', 'GETUPVALUE_ENDS',
    'SETUPVALUE_REFUSED', 'AFTER_SETHOOK']) {
    assert.ok(new RegExp('print\\("' + want + '"\\)').test(s), `${want} never reached the trace:\n${s.slice(0, 900)}`);
  }
  assert.match(s, /run status:[^\n]*boom on purpose/, `the run stopped somewhere else:\n${s.slice(0, 700)}`);
});

console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

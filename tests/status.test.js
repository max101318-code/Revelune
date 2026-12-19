'use strict';
const assert = require('assert');
const s = require('../src/status');
const STRIP = /^(\s*--(?:[ \t]*(?:Deobfuscated by|Detected obfuscation|Local names are inferred|source:|NOTE: reconstructed|during the trace)[^\n]*\n?|\s*\n))+/;
let n = 0; const failed = [];
// Every test runs even when an earlier one is red: the neuter audit proves a guard by
// showing that one named `ok <name>` line disappears, which only identifies the right
// test if a failure further up the file does not abort the rest of it.
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

t('clean code is FULLY_RESOLVED', () => assert.strictEqual(s.classify('local a = 1\nprint(a)').status, s.FULLY));
t('a CR-terminated file is classified by its real lines, not as one comment', () => {
  // classify() decided `meaningful === 0` from `split('\n')`, and a script whose lines end at a
  // lone CR is ONE element to that: statements it can see became an empty file, so the delivered
  // header read UNRESOLVED for code that was restored. The LF twin is the control.
  const cr = 'local a = 1\rprint(a)\r';
  const got = s.classify(cr);
  assert.strictEqual(got.status, s.classify(cr.replace(/\r/g, '\n')).status, got.status);
  assert.strictEqual(got.report.lines, 3, JSON.stringify(got.report));
  // a CR file that is only a comment still says UNRESOLVED - the count went up, not the verdict
  assert.strictEqual(s.classify('-- only a comment\r').status, s.UNRESOLVED);
});
t('runtime stub -> PARTIAL', () => assert.strictEqual(s.classify('local function luraph_runtime1(...)\n\terror("Luraph runtime function, not devirtualized")\nend').status, s.PARTIAL));
t('unexplored successor counted', () => {
  const r = s.classify('error("devirt: unexplored successor 3:4")\nerror("devirt: unexplored successor 5:6")');
  assert.strictEqual(r.status, s.PARTIAL); assert.strictEqual(r.report.unexploredSuccessors, 2); assert.strictEqual(r.report.otherDevirtGuards, 0);
});
t('other devirt guard counted separately', () => assert.strictEqual(s.classify('error("devirt: storing a non-empty VM table into a register")').report.otherDevirtGuards, 1));
t('a captured proto the walk never entered caps the status (#295)', () => {
  // The v15 lift writes one of these per proto the trace captured and no lift call ever
  // reached. It demotes only because the wording belongs to the `devirt:` family counted
  // here, so the exact sentence is pinned on both sides - tests/test_auto_decompile.py reads
  // the regex below out of this file rather than carrying a second copy of it.
  const lost = 'local function proto_12_not_lifted(...)\n\terror("devirt: proto #12 was captured by the trace but never lifted")\nend\n';
  const r = s.classify('print(1)\n' + lost);
  assert.strictEqual(r.status, s.PARTIAL);
  assert.strictEqual(r.report.otherDevirtGuards, 1, JSON.stringify(r.report));
  assert.strictEqual(r.report.unexploredSuccessors, 0);
  assert.strictEqual(r.report.runtimeStubs, 0);
});
t('a loader VM whose protos were skipped caps the status (#313 follow-up, p691)', () => {
  // Measured 2026-11-07 over every readable delivery on the three trees
  // (scratch/p691_loader_vm_scan.json): 11 distinct files carry this exclusion note, and 5 of
  // them signed 完全還原 while naming 27 protos that were never lifted. The note is a claim the
  // lifter makes about ITS OWN accounting, so the verdict has to read it - and the wording is
  // pinned here because tests/test_auto_decompile.py reads the regex out of this file rather than
  // keeping a second copy of it.
  const note = '-- (Luraph loader VM 170950_36632274@2,165535, 27 protos: not part of the script, not lifted)\n';
  const r = s.classify(note + 'print("hello")\n');
  assert.strictEqual(r.report.excludedProtos, 27, JSON.stringify(r.report));
  assert.strictEqual(r.status, s.PARTIAL, r.status);
  // the same file without the note is untouched by this rule - the cap is not a blanket downgrade
  assert.strictEqual(s.classify('print("hello")\n').status, s.FULLY);
  // two loader VMs add up rather than overwrite each other
  assert.strictEqual(s.classify(note + note.replace(', 27 protos', ', 30 protos') + 'print(1)\n')
    .report.excludedProtos, 57);
  // a proto that was captured and never entered still reads through the devirt guard family
  assert.strictEqual(s.classify('print(1)\nerror("devirt: proto #4 was captured by the trace but never lifted")\n')
    .report.excludedProtos, 0);
});
t('the header names the excluded protos in the file the user keeps', () => {
  const note = '-- (Luraph loader VM 170950_36632274@2,165535, 27 protos: not part of the script, not lifted)\n';
  const h = s.header(s.classify(note + 'print("hello")\n'));
  assert.ok(/FULLY_RESOLVED/.test(h) === false, h);
  assert.ok(/PARTIALLY_RESOLVED/.test(h), h);
  assert.ok(/: 27\b/.test(h), h);
  assert.ok(/Luraph loader VM|Luraph 載入器自己的原型體/.test(h), h);
  // the reason travels with the number: a bare ": 27" would be read as another kind of leftover
  assert.ok(/not part of the script|不是腳本的一部分/.test(h), h);
  // the number is read as an error code by a person who drags a file onto a shortcut, and the
  // three zeros above it read as "nothing is missing" - so the sentence has to answer both
  assert.ok(/不是錯誤代碼|not an error code/.test(h), h);
  assert.ok(/原始檔|ORIGINAL file/.test(h), h);
});
t('v15 marker names are reported in the header', () => {
  const src = `-- LPH_ENCSTR marker
loadstring("[[ function LPH_ENCSTR(s, ...) return s end; NONE, OPAL = 0, 1; ]]")()
print(1)
`;
  const cls = s.classify(src);
  assert.deepStrictEqual(cls.report.markers, ['LPH_ENCSTR', 'OPAL', 'NONE']);
  const h = s.header(cls);
  assert.ok(/macro\/attribute names|屬性名稱/.test(h), h);
  assert.ok(/模板|template/.test(h), h);   // must not read as "protections enabled"
  assert.ok(h.includes('LPH_ENCSTR, OPAL, NONE'), h);
});
t('bare attribute words without an LPH_ macro are not claimed', () => {
  assert.deepStrictEqual(s.classify(`local VM = 1
if EXTRACT then end
`).report.markers, []);
});
t('the AST cleanup can hand the list over before the block is dropped', () => {
  const cls = s.classify(`print(1)
`, { markers: ['LPH_REWRITE', 'UNROLL'], macroBlockRemoved: true });
  const h = s.header(cls);
  assert.ok(h.includes('LPH_REWRITE, UNROLL'), h);
  assert.ok(/marker prelude dropped|已移除屬性標記預設區/.test(h), h);
});
t('a plain file gets no marker lines', () => {
  const h = s.header(s.classify(`local a = 1
`));
  assert.strictEqual(h.split('\n').filter((l) => l).length, 1, h);
});
t('comment-only is UNRESOLVED', () => assert.strictEqual(s.classify('-- nothing\n').status, s.UNRESOLVED));
t('status header survives the header-strip regex', () => {
  const h = s.header(s.classify('error("devirt: unexplored successor 1:1")')) + 'x()';
  assert.ok(!STRIP.test(h) || h.replace(STRIP, '').startsWith('-- Devirtualization status'));
});
t('trace-only fallback is labelled as a trace, not a clean lift', () => {
  const cls = s.classify('game:HttpGet("x")\nlocal a = 1\n');
  assert.strictEqual(cls.status, s.FULLY);            // no devirt guards to count
  const down = { status: s.TRACE_ONLY, report: cls.report, traceOnly: true };
  const h = s.header(down);
  assert.ok(h.startsWith('-- Devirtualization status: TRACE_ONLY'), h);
  assert.ok(/behaviour trace|行為追蹤/.test(h), h);
  // this is the wording for a lift that ran and gave up, so it has to keep saying so
  assert.ok(/did not finish|去虛擬化未完成/.test(h), h);
});
t('a trace that never lifted anything does not report a devirt that failed', () => {
  // A script whose only claim to protection is its own header comment goes to the generic
  // runner: no lifter was ever started on it. The old line read 「去虛擬化未完成」 for that
  // too, which reports a devirtualization this run never began.
  const cls = s.classify('print(3)\n');
  const h = s.header({ status: s.TRACE_ONLY, report: cls.report, traceOnly: true, noDevirt: true });
  assert.ok(/not devirtualized|沒有經過去虛擬化/.test(h), h);
  assert.ok(!/did not finish|去虛擬化未完成/.test(h), h);
  assert.ok(/behaviour trace|行為追蹤/.test(h), h);
});
t('a trace with no protection feature says where the user should read their code', () => {
  // Two measured facts, no guessing: the feature detector found no protection shape in the
  // code, and the generic runner is what produced this file. Then the trace is by
  // construction a smaller document than the script it ran, and the user has to be told.
  const cls = s.classify('print(3)\n');
  const h = s.header({ status: s.TRACE_ONLY, report: cls.report, traceOnly: true,
    noDevirt: true, noFeature: true });
  assert.ok(/no known protection feature|找不到任何已知的保護特徵/.test(h), h);
  assert.ok(/ORIGINAL file|原檔/.test(h), h);
  const kept = s.header({ status: s.TRACE_ONLY, report: cls.report, traceOnly: true, noDevirt: true });
  assert.ok(!/no known protection feature|找不到任何已知的保護特徵/.test(kept), kept);
});
t('a real lift keeps the plain header', () => {
  const h = s.header(s.classify('local a = 1\nprint(a)'));
  assert.ok(h.startsWith('-- Devirtualization status: FULLY_RESOLVED'), h);
  assert.ok(!/trace/.test(h), h);
});
t('a stopped run is named and is not a clean lift', () => {
  const cls = s.classify('game:HttpGet("x")\nlocal a = 1\n', { runStatus: 'stopped in an endless loop (truncated)' });
  assert.strictEqual(cls.status, s.PARTIAL);
  const h = s.header(cls);
  assert.ok(/^-- run status: stopped in an endless loop \(truncated\)$/m.test(h), h);
  assert.ok(/never executed|從未跑到/.test(h), h);
});
t('a run that reached the end adds no stop line', () => {
  const cls = s.classify('local a = 1\nprint(a)', { runStatus: 'finished' });
  assert.strictEqual(cls.status, s.FULLY);
  assert.ok(!/run status/.test(s.header(cls)), s.header(cls));
});
t('comparisons the run guessed at are counted and shown', () => {
  const cls = s.classify('local a = 1\n', { assumed: ['V[1] < 9 (assumed true)'] });
  assert.strictEqual(cls.status, s.PARTIAL);
  const h = s.header(cls);
  assert.ok(/assumed|假設/.test(h), h);
  assert.ok(h.includes('V[1] < 9 (assumed true)'), h);
});
t('the guessed-comparison examples are capped, the count is not', () => {
  const many = Array.from({ length: 20 }, (_, i) => `V[${i}] < 1 (assumed true)`);
  const h = s.header(s.classify('local a = 1\n', { assumed: many }));
  assert.ok(/: 20(\D|$)/m.test(h), h);
  assert.strictEqual((h.match(/\(assumed true\)/g) || []).length, 8, h);
  assert.ok(/12 more/.test(h), h);
});
// --- re-dropping this tool's own output must replace the report, never stack a second one ---
const own = require('../src/ownreport');
const i18n = require('../src/i18n');
const asLatin1 = (s2) => Buffer.from(s2, 'utf8').toString('latin1');   // how deob.js holds the bytes

t('one report block is stripped, the body is untouched', () => {
  const body = 'local a = 1\nprint(a)\n';
  const file = s.header(s.classify(body, { runStatus: 'stopped early' })) + body;
  const r = own.strip(asLatin1(file));
  assert.ok(r.dropped >= 2, `dropped ${r.dropped}`);
  assert.strictEqual(Buffer.from(r.text, 'latin1').toString('utf8'), body);
});
t('an external lift provenance boundary survives report replacement', () => {
  const provenance = '-- external lift report (upstream provenance follows):\n'
    + '-- engine: fixture static lift\n--   liftedBlocks=3\nlocal a = 1\n';
  const report = '-- Devirtualization status: PARTIALLY_RESOLVED (partially resolved)\n'
    + '-- lift source: external static lift (fixture) cannot prove completeness\n';
  const r = own.strip(asLatin1(report + provenance));
  assert.strictEqual(Buffer.from(r.text, 'latin1').toString('utf8'), provenance);
  assert.ok(r.dropped >= 2, `dropped ${r.dropped}`);
});
t('a file dropped twice loses both stacked blocks', () => {
  const body = 'print(1)\n';
  const once = s.header(s.classify(body));
  const file = once + once + body;
  const r = own.strip(asLatin1(file));
  assert.strictEqual(Buffer.from(r.text, 'latin1').toString('utf8'), body);
  assert.strictEqual((Buffer.from(r.text, 'latin1').toString('utf8').match(/Devirtualization status/g) || []).length, 0);
});
t('a header line that opens with its count is stripped too, not left to stop the walk', () => {
  // `-- 12 address(es) are written …` and `-- 12 個位址寫在…` begin with a number, so a prefix rule
  // cut at the count would be `-- ` - which every comment line in a user's script starts with. The
  // walk goes top-down and stops at the first line it does not recognise, so one such line left the
  // whole block under it behind on every re-drop. Built from the catalogue itself, at a two-digit
  // count, because the one-digit rendering is the case the old rule could not see.
  const body = 'print(1)\n';
  for (const lang of ['en', 'zh']) {
    const table = i18n.rawMessages(lang);
    const role = String(table.hdrRoleSent('a', 12)).split('\n')[0];
    const block = '-- Devirtualization status: PARTIALLY_RESOLVED\n'
      + `-- ${role}\n`
      + '-- run status: stopped at the sandbox limit\n';
    const r = own.strip(asLatin1(block + body));
    assert.strictEqual(r.dropped, 3, `${lang}: dropped ${r.dropped} of 3`);
    assert.strictEqual(Buffer.from(r.text, 'latin1').toString('utf8'), body, lang);
  }
});
t('a script that is not ours is returned byte-for-byte', () => {
  // the first two lines of the third case are shaped exactly like our own report labels; only
  // the status line as the *first* line says "this file came from this tool", and a file that
  // does not say it is handed back untouched.
  for (const text of ['print("hi")\n', '-- This file was protected using Luraph Obfuscator v15.0\nprint(1)\n',
                '-- note: my own comment\n--   an indented thought\nprint(2)\n',
                '-- 混淆器: not this tool writing\nprint(3)\n',
                '\n-- Devirtualization status: a blank first line is not a report\nprint(4)\n']) {
    const r = own.strip(asLatin1(text));
    assert.strictEqual(r.dropped, 0, text);
    assert.strictEqual(Buffer.from(r.text, 'latin1').toString('utf8'), text);
  }
});
t("a protector's banner under our block survives the strip", () => {
  const banner = '-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n';
  const body = banner + 'print(1)\n';
  const file = s.header(s.classify(body)) + body;
  const text = Buffer.from(own.strip(asLatin1(file)).text, 'latin1').toString('utf8');
  assert.ok(text.startsWith(banner), text);
});
// The four fold verdicts are deob.js' remoteFoldNote(), which returns one of them as a *phrase*
// inside hdrRemoteProven; none of them is ever written at the start of a line, so they contribute
// no report prefix and are excluded here on purpose. A future key that starts a line of its own must
// be added to the check, not to this list.
const INLINE_PHRASES = ['hdrFoldNew', 'hdrFoldDup', 'hdrFoldNoAddr', 'hdrFoldNone'];
// Counts are rendered at several widths: a rule derived from a one-digit count reads
// `-- 這個檔案有 1`, which does not match the `-- 這個檔案有 99 個位址` a real file gets, and one
// unrecognised line stops the top-down strip walk, so every report line under it survives a re-drop.
t('every header line either catalogue writes is recognised at any count width', () => {
  const missing = [];
  for (const lang of ['en', 'zh']) {
    const table = i18n.rawMessages(lang);
    for (const key of i18n.messageKeys(lang)) {
      if (!key.startsWith('hdr') || INLINE_PHRASES.includes(key)) continue;
      const v = table[key];
      for (const arg of ['1', '7', '42', '999', '12345']) {
        const line = `-- ${typeof v === 'function' ? v(arg, arg, arg, arg, arg) : v}`;
        if (!own.isReportLine(line)) missing.push(`${lang}.${key}[${arg}]`);
      }
    }
  }
  assert.deepStrictEqual(missing, [], `unrecognised header lines: ${missing.join(', ')}`);
});
t('the status line shape both languages render is the gate', () => {
  assert.ok(own.STATUS_LINE.test('-- Devirtualization status: FULLY_RESOLVED (完全還原)'));
  assert.ok(own.STATUS_LINE.test('-- devirtualization status: UNRESOLVED'));
  assert.ok(!own.STATUS_LINE.test('-- Devirtualization status:'));   // no verdict -> not ours
});

console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

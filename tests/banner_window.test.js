'use strict';
// p735: the banner window regression found in the 230 real v15 samples.
//
// 14 of them begin with a loader prelude (_G.SlugID, FEMLOADER_CLEANUP or an ASCII art
// header) and put `-- This file was protected ... v15.0` at byte 690..1184. The old
// 500-byte window called those files "unknown obfuscator". These fixtures are synthetic
// shapes, not copies of anybody's sample: the point is the byte offset, not the payload.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { detect } = require('../src/detect.js');
const SIG = require('../src/signatures.json');

let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const B15 = '-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n';
const B14 = '-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\n';
const prelude = (n) => `_G.SlugID = "${'a'.repeat(n)}"\n`;
const withPrelude = (banner, at) => {
  assert.ok(at >= prelude(1).length, 'fixture prelude must be long enough');
  const pad = 'x'.repeat(at - prelude(1).length - 1);
  return prelude(1) + pad + '\n' + banner + 'local x = 1\n';
};

t('the table owns the window and both readers use it', () => {
  assert.strictEqual(SIG.node_pipeline.luraph_header_window, 2048);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'detect.js'), 'utf8');
  assert.ok(src.includes('N.luraph_header_window'), 'detect.js stopped reading the table');
  assert.ok(!/source\.slice\(0,\s*500\)/.test(src), 'a literal 500 window came back');
  assert.ok(src.split('N.luraph_header_window').length - 1 >= 2,
    'both the v15 and the v14 path must read the shared window');
});

t('a banner at byte 0 is still detected', () => {
  const d = detect(B15 + 'local x = 1\n');
  assert.strictEqual(d.plugin.name, 'luraph_v15');
  assert.strictEqual(d.confidence, 1);
});

t('a v15 banner at byte 694 behind a loader prelude is detected', () => {
  // the smallest offset actually measured in the 230-sample corpus
  const src = withPrelude(B15, 694);
  assert.ok(src.indexOf('protected using') >= 500, 'fixture must fail the old window');
  const d = detect(src);
  assert.strictEqual(d.plugin.name, 'luraph_v15', JSON.stringify(d));
  assert.strictEqual(d.confidence, 1);
});

t('a v15 banner at byte 1170 behind an ASCII prelude is detected', () => {
  // the largest offset actually measured in the 230-sample corpus
  const src = withPrelude(B15, 1170);
  const d = detect(src);
  assert.strictEqual(d.plugin.name, 'luraph_v15', JSON.stringify(d));
  assert.strictEqual(d.confidence, 1);
});

t('the window must hold the whole banner text, not just its first byte', () => {
  const re = /This file was protected using Luraph Obfuscator v(\d+)(?:\.(\d+))?/;
  const m = re.exec(B15);
  // withPrelude() places B15's first byte at `at`; the regex starts `m.index` bytes into it.
  const last = 2048 - m[0].length - m.index;
  const startsAtWindowEnd = 2048 - m.index;
  assert.strictEqual(detect(withPrelude(B15, last)).confidence, 1);
  assert.strictEqual(detect(withPrelude(B15, startsAtWindowEnd)).confidence, 0);
});

t('the v14 path uses the same window', () => {
  const d = detect(withPrelude(B14, 1170));
  assert.strictEqual(d.plugin.name, 'luraph_v14', JSON.stringify(d));
  assert.strictEqual(d.confidence, 1); // v14.7+ is a full self-name, not a shape guess
});

t('a different protector naming itself is not turned into Luraph', () => {
  const src = prelude(1) + 'x'.repeat(600) + '\n' +
    '-- This file was protected using ZERO Obfuscator v2.21\nlocal x = 1\n';
  const d = detect(src);
  assert.notStrictEqual(d.plugin.name, 'luraph_v15', JSON.stringify(d));
  assert.notStrictEqual(d.plugin.name, 'luraph_v14', JSON.stringify(d));
});

t('a banner the window cannot see stays unknown (honest limit)', () => {
  const src = withPrelude(B15, 6000);
  const d = detect(src);
  assert.strictEqual(d.confidence, 0, JSON.stringify(d));
  assert.strictEqual(d.plugin.name, 'generic');
});

console.log(`1..${n}`);

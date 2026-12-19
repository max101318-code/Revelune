'use strict';
const assert = require('assert');
const { translate } = require('../src/zhfilter');
const { getPythonBin } = require('../src/pyenv');
const { execFileSync } = require('child_process');
const path = require('path');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
const samples = [
  ['[*] tracing in.lua (run 2)...', '[*] 追蹤中: in.lua（第 2 次執行）...'],
  ['[*] devirt round 3: 100 functions (90 walked), 45 unlifted blocks, 0 new constant requests (12.3s)', '[*] devirt 第 3 輪: 100 個函式（已走訪 90 個）、45 個未還原區塊、0 個新常數請求 (12.3s)'],
  ['[*]   100 functions, 45 unlifted blocks, 0 unstructured jumps, 0 new constant requests (5.0s)', '[*]   100 個函式、45 個未還原區塊、0 個非結構化跳轉、0 個新常數請求 (5.0s)'],
  ['[*] anti-tamper trap reached through function #7; disabling it and re-running', '[*] 經由函式 #7 觸發 anti-tamper 陷阱；停用後重新執行'],
  ['[!] the devirtualized output is broken (4 calls of nil); writing the behaviour trace instead', '[!] 反虛擬化輸出已損壞（有 4 處呼叫 nil）；改寫入行為追蹤'],
  ['[*] disabling function #5 made the script stop earlier: it is the script\'s own crash check; keeping run 2', '[*] 停用函式 #5 會讓腳本提早停止（它是腳本自己的崩潰檢查）；保留第 2 次執行'],
];
for (const [i, o] of samples) t(i.slice(0, 40), () => assert.strictEqual(translate(i), o));
t('unknown lines and Luau code pass through', () => {
  const s = 'error("devirt: unexplored successor 3:4")\n[string "Luraph"]:1: attempt to concatenate nil with nil';
  assert.strictEqual(translate(s), s);
});
t('python filter matches js filter', () => {
  for (const [i, o] of samples) {
    const out = execFileSync(getPythonBin(), ['-c', 'import sys;sys.path.insert(0,sys.argv[1]);import zhfilter;sys.stdout.reconfigure(encoding="utf-8");print(zhfilter.translate(sys.argv[2]))', path.join(__dirname, '..', 'src'), i]).toString('utf8').replace(/\r?\n$/, '');
    assert.strictEqual(out, o);
  }
});
// A line piped out of a Windows child ends with CRLF (measured: bin/luau.exe writes
// `...got <eof>\r\n` on a pipe). Every rule in zh_rules.json is `$`-anchored, and JS `.` will not
// match `\r`, so the JS copy left the whole line English while the Python copy - whose `.` does
// match `\r`, but only inside a `(.*)$` group - translated it or left it alone depending on the
// rule. The user got English for exactly the lines that explain a failure.
const crlf = [
  ['[*] tracing in.lua (run 2)...\r\n', '[*] 追蹤中: in.lua（第 2 次執行）...\r\n'],
  ['[!] collect failed: harness:2: Expected identifier\r\nstacktrace:\r\n',
    '[!] 收集失敗: harness:2: Expected identifier\r\nstacktrace:\r\n'],
  ['harness:2: Expected identifier when parsing expression, got <eof>\r\n',
    'harness:2: Expected identifier when parsing expression, got <eof>\r\n'],
];
t('a line that arrives with CRLF is still translated', () => {
  for (const [i, o] of crlf) assert.strictEqual(translate(i), o, JSON.stringify(i));
});
t('a CRLF line is translated the same way by the python copy', () => {
  for (const [i, o] of crlf) {
    const out = execFileSync(getPythonBin(), ['-c', 'import sys;sys.path.insert(0,sys.argv[1]);import zhfilter;sys.stdout.buffer.write(zhfilter.translate(sys.argv[2]).encode("utf-8"))', path.join(__dirname, '..', 'src'), i]).toString('utf8');
    assert.strictEqual(out, o, JSON.stringify(i));
  }
});
// t() falls back to English for a key the active catalogue lacks, so a message added
// to one language only reaches the user half-translated and nothing else would notice.
const i18n = require('../src/i18n');
const HAN = /[㐀-鿿]/;
t('en and zh carry the same messages', () => {
  const en = i18n.messageKeys('en'), zh = i18n.messageKeys('zh');
  assert.deepStrictEqual(zh.filter((k) => !en.includes(k)), []);
  assert.deepStrictEqual(en.filter((k) => !zh.includes(k)), []);
  assert.ok(en.length > 50, `only ${en.length} messages found`);
});
t('the zh catalogue is Chinese and the en one is not', () => {
  for (const [lang, want] of [['zh', true], ['en', false]]) {
    i18n.setLang(lang);
    const wrong = i18n.messageKeys(lang).filter((k) => {
      const v = i18n.t(k, 'x', 'y', 'z', 'w');
      return typeof v !== 'string' || v.trim() === '' || HAN.test(v) !== want;
    });
    assert.deepStrictEqual(wrong, [], `${lang} messages above are missing Chinese text`);
  }
  i18n.setLang('en');
  assert.ok(/fully/.test(i18n.t('statusLine', 1, 2, 3, 4)), 'setLang back to en');
  assert.ok(/trace-only/.test(i18n.t('statusLine', 1, 2, 3, 4)), 'the trace-only count is named');
  i18n.setLang('zh');
});
// The two cases above can only see words that ARE catalogue keys. #275 found the hole: the token a
// masked credential is replaced with was `const URL_MASK = '<已遮罩>'` in src/remotefold.js, so an
// English run wrote Chinese into the file it delivered and nothing here noticed. Any word printed into
// a header has to come from the catalogue, and this is the case that says so for a printed word that
// reaches the delivered file.
const rf = require('../src/remotefold');
t('a printed word that is not a catalogue key still follows the run language', () => {
  const keyed = 'https://h/p?key=SUPERSECRET';
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/aBcDeFgHiJkLmNoPqRsTuVw';
  i18n.setLang('en');
  const en = [rf.displayUrl(keyed), rf.displayUrl(webhook)];
  i18n.setLang('zh');
  const zh = [rf.displayUrl(keyed), rf.displayUrl(webhook)];
  for (const s of en) assert.ok(!HAN.test(s), `an English run printed ${s}`);
  for (const s of zh) assert.ok(HAN.test(s), `a Chinese run printed ${s}`);
  assert.deepStrictEqual(en.map((s) => /SUPERSECRET|aBcDeFg|123456789012345678/.test(s)), [false, false],
    `the credential survived masking: ${en.join(' | ')}`);
});
console.log(n + ' tests passed');

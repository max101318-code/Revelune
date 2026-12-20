'use strict';

// #223 is a promise to a person, not to a parser: the first double-click asks which language this
// menu should use, the answer is stored so the next start opens in it, and [12] switches it later.
// Two things can break that silently, and both are checked here.
//
// (1) The wording contract. The English menu is a Documentation\texts file, so it can drift out of
//     step with the Chinese echo block - an option that exists in one language only, or a number
//     that moves. Parity is compared line by line, and the notices have to keep saying what the
//     switch does NOT translate (the Python dispatcher's progress lines are still Chinese). Saying
//     otherwise would be a false claim about the feature.
// (2) The stdin trap, which is why this file runs cmd at all. A bare `chcp <cp> >nul` inherits a
//     redirected or piped stdin and throws it away (measured 2026-10-10 in scratch/p345_setp2.py and
//     p345_setp4.py: three `set /p` reads in a row came back empty, and `chcp <cp> <nul >nul` kept
//     the codepage set AND the input). Without `<nul` every prompt in the shipped menu reads EOF,
//     an empty choice loops forever, and no scripted run of the menu is possible. The same input
//     dies when anything else shares the `cmd /c` line (`a & START.bat < f` reads empty too,
//     scratch/p345_setp3.py), so every run below is the bare redirected form.
//
// The live cases answer the batch from a temp file with LOCALAPPDATA pointed at a temp folder, so
// the stored setting never lands in the real profile or in this folder. Nothing but `Q` is routed:
// no engine is started, no user file is opened. The three header cases at the end are the
// exception to the last two clauses - they run deobx.js on a fixture written into a temp folder,
// so the pipeline is exercised without touching anything that belongs to a person.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let n = 0;
const bad = [];
const skipped = [];
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { bad.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

const ROOT = path.join(__dirname, '..');
const BAT = fs.readFileSync(path.join(ROOT, 'START.bat'), 'utf8');
const TEXTS = path.join(ROOT, 'Documentation', 'texts');
const readText = (f) => fs.readFileSync(path.join(TEXTS, f), 'utf8');
const MENU_BLOCK = BAT.split('\r\n:menu\r\n')[1].split('\r\n:menuask')[0];

// English-only wording: the brand "Revelune" now appears in BOTH menus (both headers were
// rebranded in p727), so it can no longer tell the two languages apart. Use a phrase that
// exists only in the English menu header ("auto-restore", vs the Chinese "整合自動還原").
const EN_MARK = 'auto-restore';
const ZH_MARK = '一鍵還原';
const ASK_MARK = 'First run - which language';
const SWITCH_MARK = 'Switching the menu language';

// --- the wording contract -----------------------------------------------------
t('option 12 is wired: the menu advertises it, dispatch routes it, the route re-menus', () => {
  assert.ok(/^echo\s+\[12\]/m.test(MENU_BLOCK), 'the Chinese menu must list [12]: ' + MENU_BLOCK);
  assert.ok(/^if \/i "!CHOICE!"=="12" set "TARGET=language"$/m.test(BAT), BAT);
  assert.ok(/^:language$/m.test(BAT), 'label at line start');
  const body = BAT.split('\r\n:language\r\n')[1].split('\r\n:done\r\n')[0];
  assert.ok(/call :showtext lang-current/.test(body), body);
  assert.ok(/set \/p "LANGANS=/.test(body), 'the switch must ask, not silently toggle');
  assert.ok(/call :normlang/.test(body) && /call :writelang/.test(body), body);
  assert.ok(/goto menu/.test(body), 'back to the menu in the new language, not straight to done');
});
t('the setting is stored per user, survives a start, and is only ever en or zh', () => {
  assert.ok(/set "LANGFILE=%LOCALAPPDATA%\\MeituanHappyDog\\language\.txt"/.test(BAT), BAT);
  assert.ok(/if not defined LOCALAPPDATA set "LANGFILE=%ROOT%language\.txt"/.test(BAT),
    'a machine with no LOCALAPPDATA must still be able to store it');
  assert.ok(/^call :langinit$/m.test(BAT), 'asked before the menu is ever printed');
  const w = BAT.split('\r\n:writelang\r\n')[1].split('\r\n:asklang')[0];
  // the reason for the pre-write normalisation is in the file: `echo %LANGSET%` with an empty
  // variable stores the string "ECHO is on." and the next start reads that as a language
  assert.ok(/if not "%LANGSET%"=="en" if not "%LANGSET%"=="zh" set "LANGSET=zh"/.test(w), w);
  assert.ok(/^>"%LANGFILE%" echo %LANGSET%$/m.test(w), w);
  const init = BAT.split('\r\n:langinit\r\n')[1].split('\r\n:writelang')[0];
  assert.ok(/if \/i "%LANGSET%"=="en" set "DEOB_LANG=en"/.test(init), init);
  assert.ok(/call :asklang/.test(init), 'an unrecognised or missing file asks again');
});
t('an inherited DEOB_LANG picks the language without eating the menu choice', () => {
  const init = BAT.split('\r\n:langinit\r\n')[1].split('\r\n:writelang')[0];
  assert.ok(/set "LANGSET=%DEOB_LANG%"/.test(init), init);
  assert.ok(/if \/i "%LANGSET%"=="zh" goto :eof/.test(init),
    'a valid inherited value must skip the prompt entirely');
  // ...and it must not overwrite the stored file: a scripted run choosing a language is not the
  // user changing their mind. Measured: only :asklang and :language reach :writelang.
  assert.ok(!/call :writelang/.test(init.split('call :asklang')[0]),
    'langinit must not store an inherited value');
});
t('both languages get their own prompt text (no EN-only or zh-only branch)', () => {
  const pairs = [
    ['set /p "CHOICE=Menu number', 'set /p "CHOICE=請輸入選單編號'],
    ['set /p "LANGANS=New menu language', 'set /p "LANGANS=新的選單語言'],
    ['tools that need it are skipped', 'echo [!] 缺少：%NEED%'],
  ];
  for (const [en, zh] of pairs) {
    assert.ok(BAT.includes(en), 'missing English branch: ' + en);
    assert.ok(BAT.includes(zh), 'missing Chinese branch: ' + zh);
  }
  // every one of those English branches is gated on the same test, so a stray 'en ' can never
  // make a Chinese run print English (and the reverse)
  const gated = [...BAT.matchAll(/^if "%DEOB_LANG%"=="en" (.*)$/gm)].map((m) => m[1]);
  assert.ok(gated.length >= 3, 'expected the en-gated lines, got ' + gated.length);
  for (const line of gated) {
    if (!line.startsWith('set /p') && !line.startsWith('echo')) continue;
    assert.ok(/[^\x00-\x7f]/.test(line) === false, 'an English branch carries non-ASCII: ' + line);
  }
});
t('the English menu and the Chinese echo block list the same options in the same order', () => {
  const nums = (text, re) => {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(re);
      if (m) out.push(m[1].toUpperCase());
    }
    return out;
  };
  const zh = nums(MENU_BLOCK, /^echo\s+\[(\d+|Q)\]/);
  const en = nums(readText('menu-en.txt'), /^\s+\[(\d+|Q)\]/);
  assert.ok(zh.length >= 12, 'the Chinese menu should list 12 options plus Q, got ' + zh.join(','));
  assert.deepStrictEqual(en, zh, 'menu-en.txt option list must match the Chinese block exactly');
  assert.strictEqual(zh[zh.length - 1], 'Q', 'Q must stay the last entry in both');
});
t('menu-en.txt is ASCII: cmd only ever parses ASCII lines', () => {
  const raw = fs.readFileSync(path.join(TEXTS, 'menu-en.txt'));
  assert.ok(!raw.slice(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'no BOM');
  const nonAscii = [...raw].filter((b) => b > 0x7f);
  assert.deepStrictEqual(nonAscii, [], 'menu-en.txt carries ' + nonAscii.length + ' non-ASCII bytes');
});
t('the language files all travel CRLF, like every other shipped text', () => {
  for (const f of ['menu-en.txt', 'lang-ask.txt', 'lang-current.txt', 'bad-choice-en.txt']) {
    const raw = fs.readFileSync(path.join(TEXTS, f), 'utf8');
    assert.ok(raw.includes('\r\n'), f + ' must be CRLF (a bare LF staircases `type` output)');
    assert.strictEqual(raw.replace(/\r\n/g, '').includes('\n'), false, f + ' has a lone LF');
    assert.ok(!fs.readFileSync(path.join(TEXTS, f)).slice(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      f + ' must not carry a BOM');
  }
});
t('every :showtext target exists and the four language files are actually referenced', () => {
  const wanted = [...BAT.matchAll(/call :showtext ([a-z0-9-]+)/g)].map((m) => m[1]);
  assert.ok(new Set(wanted).size > 5, 'expected the menu paragraphs, got ' + wanted.join(','));
  for (const name of wanted) {
    assert.ok(fs.existsSync(path.join(TEXTS, name + '.txt')),
      'START.bat prints ' + name + ' but Documentation\\texts\\' + name + '.txt is not shipped');
  }
  for (const name of ['menu-en', 'lang-ask', 'lang-current', 'bad-choice-en']) {
    assert.ok(wanted.includes(name), name + '.txt exists but nothing prints it');
  }
});
t('the notices say what is NOT translated, so the feature is never over-claimed', () => {
  for (const f of ['menu-en.txt', 'lang-current.txt']) {
    const text = readText(f);
    assert.ok(/Chinese/i.test(text), f + ' must state that the dispatcher progress lines stay Chinese');
    assert.ok(/DEOB_LANG/.test(text), f + ' must name the switch the headers follow');
  }
  assert.ok(/nothing about the analysis changes/.test(readText('menu-en.txt')),
    'the menu must promise that the analysis itself is not reworded');
});

// --- the stdin trap -----------------------------------------------------------
t('the batch that prompts sets its codepage with <nul (redirected/piped input survives)', () => {
  for (const f of ['START.bat', 'auto-decompile.bat', 'luraph_deob.bat']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if (!/set \/p/.test(text)) continue;
    assert.ok(/^chcp 65001 <nul >nul$/m.test(text), f + ' must set the codepage with <nul');
    assert.ok(!/^chcp 65001 >nul$/m.test(text),
      f + ' still has the bare form, which discards a redirected stdin and empties every prompt');
  }
});

// --- live runs ----------------------------------------------------------------
const CMD = process.platform === 'win32' ? 'cmd.exe' : null;
// cmd.exe can keep in.txt open for a few milliseconds after spawnSync returns on
// Windows, so a single rmSync in the finally block races it and throws EBUSY.
// Retry the removal briefly instead of turning a clean run into eight false reds.
const removeTmp = (dir) => {
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; }
    catch (e) {
      if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
};
// The live cases point LOCALAPPDATA at a fresh temp dir so START.bat would provision a
// JRE from the network on *every* case. That download is not what this suite tests (it
// tests the language menu), and a cold/slow network turns an otherwise green run into
// eight ETIMEDOUTs. When a portable JRE is already cached under the real LOCALAPPDATA,
// hand it to the cmd child through PATH so START.bat's own `where java` succeeds and
// skips the fetch - that is the same "java already present, no download" branch the
// shipped menu takes on a machine with java installed. This is scoped to THIS suite's
// children only: nothing is injected into the parent process or any other suite.
const LOCAL_JAVA_BIN = (() => {
  if (process.platform !== 'win32') return null;
  const base = process.env.LOCALAPPDATA;
  if (!base) return null;
  const p = path.join(base, 'MeituanHappyDog', 'runtimes', 'java', 'bin');
  return fs.existsSync(path.join(p, 'java.exe')) ? p : null;
})();

const runMenu = (stored, answers, extraEnv) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lang-case-'));
  try {
    if (stored !== null) {
      fs.mkdirSync(path.join(tmp, 'MeituanHappyDog'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'MeituanHappyDog', 'language.txt'), stored + '\r\n');
    }
    const inf = path.join(tmp, 'in.txt');
    // CRLF, because `set /p` from a redirected file splits on CRLF: with LF-only input the first
    // read swallows the whole file and every later prompt sees EOF (scratch/p345_setp2.py)
    fs.writeFileSync(inf, answers.join('\r\n') + '\r\n');
    const env = { ...process.env, LOCALAPPDATA: tmp };
    if (LOCAL_JAVA_BIN) {
      env.PATH = LOCAL_JAVA_BIN + path.delimiter + (env.PATH || env.Path || '');
    }
    delete env.DEOB_LANG;
    Object.assign(env, extraEnv || {});
    // the redirect target goes through unquoted: adding quotes around it made cmd /c fail the
    // whole line (measured in scratch/p345_cases.py), and no temp path here has a space
    assert.ok(!/\s/.test(inf), 'the harness needs a space-free temp path: ' + inf);
    // A clean LOCALAPPDATA makes START.bat provision java on the first case:
    // downloading + verifying + extracting a JRE takes well over 30 s on a cold
    // cache. Keep the live cases honest (they really fetch) but allow enough time.
    const r = spawnSync(CMD, ['/c', 'START.bat < ' + inf],
      { cwd: ROOT, encoding: 'utf8', env, timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
    const out = (r.stdout || '') + (r.error ? String(r.error) : '');
    const file = path.join(tmp, 'MeituanHappyDog', 'language.txt');
    return {
      rc: r.status,
      out,
      stored: fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null,
      rootFile: fs.existsSync(path.join(ROOT, 'language.txt')),
    };
  } finally { removeTmp(tmp); }
};

const live = (name, fn) => {
  if (!CMD) { skipped.push(name); console.log('skipped (needs cmd.exe): ' + name); return; }
  t(name, fn);
};

live('first run asks, remembers, and opens the English menu', () => {
  const r = runMenu(null, ['en', 'Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(ASK_MARK), 'the first start must ask: ' + r.out.slice(0, 300));
  assert.strictEqual(r.stored, 'en', r.out.slice(-300));
  assert.ok(r.out.includes(EN_MARK) && !r.out.includes(ZH_MARK), r.out.slice(0, 400));
  assert.strictEqual(r.rootFile, false, 'the setting belongs in the profile, not in the tool folder');
});
live('a second start does not ask again', () => {
  const r = runMenu('en', ['Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(!r.out.includes(ASK_MARK), 'remembered language must skip the question');
  assert.ok(r.out.includes(EN_MARK), r.out.slice(0, 300));
  assert.strictEqual(r.stored, 'en');
});
live('the remembered choice can be Chinese', () => {
  const r = runMenu('zh', ['Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(ZH_MARK) && !r.out.includes(EN_MARK), r.out.slice(0, 400));
  assert.strictEqual(r.stored, 'zh');
});
live('[12] switches English to Chinese and stores it', () => {
  const r = runMenu('en', ['12', 'zh', 'Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(SWITCH_MARK), r.out.slice(0, 400));
  assert.strictEqual(r.stored, 'zh', r.out.slice(-300));
  assert.ok(r.out.includes(ZH_MARK), 'the menu must come back in the language just chosen');
});
live('[12] with Enter keeps the current language', () => {
  const r = runMenu('zh', ['12', '', 'Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(SWITCH_MARK), r.out.slice(0, 400));
  assert.strictEqual(r.stored, 'zh');
  assert.ok(r.out.includes(ZH_MARK) && !r.out.includes(EN_MARK), r.out.slice(-400));
});
live('a hand-edited junk setting asks again instead of running unknown', () => {
  const r = runMenu('fr', ['zh', 'Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(ASK_MARK), 'an unreadable file must fall back to asking');
  assert.strictEqual(r.stored, 'zh', r.out.slice(-300));
});
live('Enter at the first question keeps Chinese, the original language', () => {
  const r = runMenu(null, ['', 'Q']);
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(r.out.includes(ASK_MARK), r.out.slice(0, 300));
  assert.strictEqual(r.stored, 'zh', r.out.slice(-300));
  assert.ok(r.out.includes(ZH_MARK), r.out.slice(0, 400));
});
live('DEOB_LANG=en picks the menu without touching the stored file', () => {
  const r = runMenu('zh', ['Q'], { DEOB_LANG: 'en' });
  assert.strictEqual(r.rc, 0, r.out.slice(-400));
  assert.ok(!r.out.includes(ASK_MARK), 'an inherited choice must not trigger the interview');
  assert.ok(r.out.includes(EN_MARK) && !r.out.includes(ZH_MARK), r.out.slice(0, 400));
  assert.strictEqual(r.stored, 'zh', 'a scripted run choosing a language is not the user switching');
});
live('the language the menu picked reaches the report headers', () => {
  const deob = (lang) => {
    const env = { ...process.env, DEOB_LANG: lang };
    const r = spawnSync(process.execPath, [path.join(ROOT, 'deob.js')], { env, encoding: 'utf8' });
    assert.strictEqual(r.status, 2, 'no input must be refused before any work: ' + r.stderr);
    return r.stderr;
  };
  const en = deob('en'), zh = deob('zh');
  assert.ok(en.includes('Usage:') && !en.includes('用法'), en.slice(0, 200));
  assert.ok(zh.includes('用法:') && !zh.includes('Usage:'), zh.slice(0, 200));
});

// The header the person reads is the one written *into* the restored file, and on the shortcut's
// route (START.bat -> auto-decompile.py -> deobx.js) nobody forwards a language flag: the
// dispatcher hands deobx.js just the input, so deobx.js has to read the exported DEOB_LANG itself.
// It used to start from a hard-coded 'zh' and always pass `--lang` on, which meant an English menu
// delivered a Chinese header - the one part of the run the user keeps.
const runDeobx = (env, extraArgs) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lang-hdr-'));
  try {
    fs.writeFileSync(path.join(tmp, 'in.lua'),
      'local fn = loadstring(game:HttpGet("https://example.invalid/plain.lua"))\nreturn fn\n');
    const e = { ...process.env };
    delete e.DEOB_LANG;
    Object.assign(e, env || {});
    const r = spawnSync(process.execPath,
      [path.join(ROOT, 'deobx.js'), path.join(tmp, 'in.lua')].concat(extraArgs || []),
      { cwd: tmp, env: e, encoding: 'utf8', input: '', timeout: 120000 });
    const out = path.join(tmp, 'deob_output', 'in.out.lua');
    assert.ok(fs.existsSync(out), 'nothing was delivered: rc=' + r.status
      + ' ' + String(r.stderr || '').slice(-500));
    return fs.readFileSync(out, 'utf8');
  } finally { removeTmp(tmp); }
};
const EN_STATUS = 'PARTIALLY_RESOLVED (partially resolved)';
const ZH_STATUS = 'PARTIALLY_RESOLVED (部分還原)';
live('DEOB_LANG=en delivers an English header into the restored file', () => {
  const text = runDeobx({ DEOB_LANG: 'en' });
  assert.ok(text.includes(EN_STATUS), text.slice(0, 400));
  assert.ok(!text.includes(ZH_STATUS), 'the delivered header is still Chinese');
  assert.ok(text.includes('this file contains one provable chain'), text.slice(0, 1200));
});
live('an explicit --lang wins over the remembered language', () => {
  const text = runDeobx({ DEOB_LANG: 'en' }, ['--lang', 'zh']);
  assert.ok(text.includes(ZH_STATUS), text.slice(0, 400));
  assert.ok(!text.includes(EN_STATUS), '--lang zh did not override the environment');
});
live('with no remembered language the header stays Chinese', () => {
  const text = runDeobx({});
  assert.ok(text.includes(ZH_STATUS), text.slice(0, 400));
  assert.ok(!text.includes(EN_STATUS), 'the no-DEOB_LANG default changed away from zh');
});

console.log(`${n} tests passed`
  + (skipped.length ? `, ${skipped.length} skipped` : '')
  + (bad.length ? `, ${bad.length} FAILED: ${bad.join(', ')}` : ''));
// the fail-soft rule hygiene.test.js enforces: printing FAIL is only half of it, the process has
// to come back red or `npm test` would report a clean run over a broken guard.
if (bad.length) process.exitCode = 1;

#!/usr/bin/env node
'use strict';
// Friendly front end: drag files/folders onto the .bat (or pass them here).
// For every file: detect -> run deob.js (strict, logged) -> report status -> summary.
// All logic lives here (testable); the .bat only launches it.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
// This front end prints the last 30 lines of a run's log, and that log quotes the script
// under analysis, so the console-neutralising rule has to be installed here too - a child
// process being guarded does not guard the parent that echoes its file.
require('./src/i18n').installConsoleGuard();
const delivery = require('./src/delivery');

const HERE = __dirname;
const DEOB = path.join(HERE, 'deob.js');
const EXTS = ['.lua', '.luau', '.txt', '.luac', '.luauc', '.bin'];

const L = {
  zh: {
    title: 'Revelune (Luraph / Lua 去混淆)', ask: '請輸入或拖曳 Lua 檔案或資料夾: ', none: '沒有可處理的檔案（支援 .lua .luau .txt .luac .luauc .bin）',
    noNode: '需要 Node.js 18 以上，目前: ', noDeob: '找不到 deob.js，請把這個工具放在專案資料夾內', missing: '找不到: ',
    file: '檔案', detect: '偵測', fully: '完全還原', partial: '部分還原（有未還原的部分，詳見輸出檔開頭）', trace: '僅行為追蹤（VM 做過的事，不是還原結果，詳見輸出檔開頭）', unres: '未還原',
    failed: '失敗', out: '輸出', log: '記錄檔', tail: '── 記錄檔最後 30 行 ──', summary: '══ 總結 ══', time: '耗時',
    renamed: '這個資料夾裡已經有一個同名的結果（兩個檔案只差副檔名），為了不蓋掉前面那一份，這一份寫成',
    kept: '這個位置已經有一個「不是本工具寫出來的檔案」（它的第一行不是本工具的報告）：原檔保留不動，這一份寫成',
    noWrite: '這個輸出目錄寫不下去（受控資料夾存取／唯讀／已滿／它其實不是資料夾？）, 這一個檔案沒有交付:',
    hint: '遇到問題時，把記錄檔 (log.txt) 和輸出檔傳給協助你的人即可。', sec: '秒',
    allOk: '全部完全還原', someU: '有檔案仍未還原', someP: '有檔案只部分還原', someT: '有檔案只是行為追蹤（不是還原結果）', someF: '有檔案處理失敗', pause: '按 Enter 結束...',
  },
  en: {
    title: 'Revelune (Luraph / Lua)', ask: 'Enter or drag a Lua file or folder: ', none: 'No files to process (.lua .luau .txt .luac .luauc .bin)',
    noNode: 'Node.js 18+ required, found: ', noDeob: 'deob.js not found; keep this tool inside the project folder', missing: 'not found: ',
    file: 'file', detect: 'detected', fully: 'fully resolved', partial: 'partially resolved (see the header of the output)', trace: 'trace only (what the VM did, not a restore; see the header of the output)', unres: 'unresolved',
    failed: 'failed', out: 'output', log: 'log', tail: '-- last 30 log lines --', summary: '== summary ==', time: 'time',
    renamed: 'A result with this name already exists in the folder (two inputs differ only in the extension); this one is written as',
    kept: 'something this tool did not write already sits at that path (its first line is not our report); it is left exactly as it is and this one is written as',
    noWrite: 'this output folder refuses writes (controlled folder access / read-only / full?), this file is not delivered:',
    hint: 'When something goes wrong, send the log file and the output file.', sec: 's',
    allOk: 'all fully resolved', someU: 'some files remain unresolved', someP: 'some files only partially resolved', someT: 'some files are behaviour traces only (not restores)', someF: 'some files failed', pause: 'Press Enter to exit...',
  },
};

// Flags deobx.js does not need itself but must hand to deob.js. Anything else that
// looks like a flag used to be dropped without a word, so `--timeout 900` silently
// ran with the default.
const PASS_BOOL = ['--no-devirt', '--static-only', '--no-astclean', '--no-beautify', '--no-static', '--no-hooks', '--no-fold', '--strings'];
const PASS_VALUE = ['--config', '--timeout', '--budget', '--max-runs', '--jobs', '--devirt-rounds', '--devirt-timeout', '--static-budget', '--executor', '--input-text'];

function parse(argv) {
  // the language the menu remembered reaches this side as DEOB_LANG (START.bat exports it before
  // any engine starts), and the delivered header is the part an English user actually reads - so
  // the default has to come from there, not from a hard-coded 'zh'. An explicit --lang still wins
  // because it is parsed below.
  const o = {
    inputs: [], debug: false, help: false,
    lang: process.env.DEOB_LANG === 'en' ? 'en' : 'zh',
    engine: null, key: null, pause: false, passthrough: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--debug') o.debug = true;
    // `-h` used to fall through to the file-name branch, so it became 「找不到: -h」 and the
    // program then waited for input as if nothing had been typed
    else if (a === '--help' || a === '-h' || a === '/?') o.help = true;
    else if (a === '--lang') o.lang = argv[++i] === 'en' ? 'en' : 'zh';
    else if (a === '--engine') o.engine = argv[++i];
    else if (a === '--key') o.key = argv[++i];
    else if (a === '--pause') o.pause = true;
    // the explicit consent that overrides DEOB_STATIC_ONLY=1; deob.js reads it on its own
    // side, so it travels as passthrough (2026-11-17 public-release contract)
    else if (a === '--allow-execute') o.passthrough.push(a);
    else if (PASS_BOOL.includes(a)) o.passthrough.push(a);
    else if (PASS_VALUE.includes(a)) o.passthrough.push(a, argv[++i]);
    else if (a.startsWith('--')) console.error(`[!] 忽略不認識的參數: ${a}`);
    else o.inputs.push(a.replace(/^"+|"+$/g, ''));
  }
  return o;
}

// `--help` used to answer 「忽略不認識的參數: --help」 and then 「沒有可處理的檔案」, which told
// the user nothing about how to use the program. These two blocks are the whole flag surface:
// the first group is what deobx.js acts on, the second is forwarded to deob.js untouched.
function usageText(lang) {
  const zh = lang !== 'en';
  return (zh ? [
    'Revelune — 用法',
    '',
    `  node deobx.js [檔案或資料夾 ...] [選項]`,
    `  沒有給檔案時會直接問你（可以把檔案拖進這個視窗，或貼上完整路徑）。`,
    `  支援的副檔名: ${EXTS.join(' ')}；拖資料夾會處理裡面這幾種檔案。`,
    `  結果寫在檔案旁邊的 deob_output\\，並印出每一檔的還原狀態。`,
    '',
    '這個程式自己看的選項:',
    '  --debug            每一部的中繼結果留在輸入檔旁邊的 output\\（不寫 .out.lua）',
    '  --lang zh|en       訊息語言（預設跟著選單記住的 DEOB_LANG，沒有它時才是 zh）',
    '  --engine <名稱>    指定 engines.json 裡的外部引擎',
    '  --key <金鑰>       提供引擎需要的金鑰',
    '  --pause            跑完後按 Enter 才關閉視窗',
    '  --help / -h        顯示這份說明',
    '',
    '轉給核心 deob.js 的選項（開關）:',
    '  ' + PASS_BOOL.join('  '),
    '轉給核心 deob.js 的選項（後面要接一個值）:',
    '  ' + PASS_VALUE.map((f) => `${f} <值>`).join('  '),
    '',
    '範例:',
    '  node deobx.js "D:\\腳本\\game.lua"',
    '  node deobx.js "D:\\腳本資料夾" --static-only',
    '',
    '要一次處理很多檔、或要桌面捷徑那樣的完整流程，用 auto-decompile.py（它有自己的 --help）。',
  ] : [
    'Revelune - usage',
    '',
    '  node deobx.js [file or folder ...] [options]',
    '  With no file it asks for one: drag a file into this window, or paste its full path.',
    `  Extensions handled: ${EXTS.join(' ')}; a folder is handled file by file.`,
    `  Results are written to deob_output\\ next to the input, with a status line per file.`,
    '',
    'Options this program acts on:',
    '  --debug            keep the per-step intermediates in output\\ next to the input',
    '  --lang zh|en       message language (defaults to the remembered DEOB_LANG, zh',
    '                     when that variable is not set)',
    '  --engine <name>    force one external engine from engines.json',
    '  --key <key>        key some engines need',
    '  --pause            wait for Enter before the window closes',
    '  --help / -h        show this text',
    '',
    'Switches forwarded to the core (deob.js):',
    '  ' + PASS_BOOL.join('  '),
    'Value options forwarded to the core (each takes one argument):',
    '  ' + PASS_VALUE.map((f) => `${f} <value>`).join('  '),
    '',
    'Examples:',
    '  node deobx.js "D:\\scripts\\game.lua"',
    '  node deobx.js "D:\\scripts folder" --static-only',
    '',
    'For a whole Desktop-ready run (folder batch, watch folder, --out), use auto-decompile.py',
    'instead - it has its own --help.',
  ]).join('\n');
}

function collect(inputs, t) {
  const files = []; const seen = new Set();
  for (const raw of inputs) {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) { console.error('[!] ' + t.missing + raw); continue; }
    const list = fs.statSync(abs).isDirectory()
      ? fs.readdirSync(abs).map((n) => path.join(abs, n)).filter((f) => fs.statSync(f).isFile())
      : [abs];
    for (const f of list) {
      if (EXTS.includes(path.extname(f).toLowerCase()) && !seen.has(f)) { seen.add(f); files.push(f); }
    }
  }
  return files;
}

function detect(file) {
  const r = spawnSync(process.execPath, [DEOB, '--detect', file], { encoding: 'utf8' });
  const line = (r.stdout || '').trim().split('\n').pop() || '';
  const [, name, conf, label, fp] = line.split('\t');
  if (!name) return '?';
  return fp && fp !== 'unknown' && (name === 'unknown' || name === 'generic') ? `${fp}` : `${label || name} (${conf})`;
}

// Two inputs can share a stem (`x.lua` beside `x.txt`), and both used to write the same
// `deob_output/x.out.lua`: the later run overwrote the earlier one, so a two-file folder drop
// delivered ONE file while the summary named that path twice. The plain stem stays the normal
// name - only a real collision pulls in the extension, and then a counter.
const claimed = new Set();

function claimBase(dir, file, o, t) {
  const stem = path.basename(file).replace(/\.[^.]*$/, '');
  const free = (b) => !claimed.has(path.join(dir, b + '.out.lua'));
  let base = stem;
  if (!free(base)) base = stem + path.extname(file);
  for (let k = 2; !free(base); k++) base = `${stem} (${k})`;
  claimed.add(path.join(dir, base + '.out.lua'));
  // --debug writes to <folder>/output/<full name>, where the extension keeps the two apart,
  // so the rename only needs saying when this name is really the file being produced
  if (base !== stem && !o.debug) console.log(`[*] ${t.renamed} ${base}.out.lua`);
  return base;
}

function runOne(file, o, t) {
  return new Promise((resolve) => {
    const dir = path.join(path.dirname(file), 'deob_output');
    // Two writes happen before the engine is even started: the output folder and the empty log the
    // child's output is appended to. Measured 2026-10-12 (scratch/p504_probe265_batchdenied.log,
    // folder holds x.lua y.lua z.lua):
    //   * a folder that refuses new files (icacls deny (WD,AD) - what 受控資料夾存取, a read-only
    //     share or a full disk look like): 0 of 3 files were attempted, no summary, and the one
    //     line printed named x.log.txt, a sidecar nobody asked for.
    //   * a junction at deob_output whose target has been deleted: stat() says "nothing here", so
    //     #263's non-file guard never sees a directory, and the same death came out as
    //     `ENOENT: ... stat '...\deob_output'`.
    // Both sat outside any try: runOne's promise rejected, main() was awaiting it inside the file
    // loop, and the top-level catch printed one line and exited 1. One unusable folder therefore
    // cost every remaining file in the drop, with no count of what was lost. A delivery that the OS
    // refuses has to fail as ONE file - the way deob.js already answers `[!] failed on probe.lua:
    // EPERM ...` and keeps going - so the batch still prints its per-file lines and its summary.
    let base, out, log;
    try {
      fs.mkdirSync(dir, { recursive: true });
      base = claimBase(dir, file, o, t);
      out = path.join(dir, base + '.out.lua');
      // The name above only keeps the two halves of THIS run apart. A file already on disk from
      // some other program - or a hand-written reference answer - is not this run's to replace, so
      // the reservation happens here rather than in the core: the summary below reads `out`, and a
      // summary naming a path the core refused to write would point at someone else's bytes.
      out = delivery.reserve(out, (was, now) => console.log(`[!] ${t.kept} ${now} (${was})`));
      claimed.add(out);
      log = path.join(dir, base + '.log.txt');
      fs.writeFileSync(log, '');
    } catch (e) {
      let det = '';
      try { det = detect(file); } catch { /* the file is unreadable too; the line below says enough */ }
      console.log('\n' + t.file + ': ' + file + '\n' + t.detect + ': ' + det);
      console.log(`[!] ${t.noWrite} ${path.basename(file)} -> ${dir} (${e.code || e.message})`);
      return resolve({ file, det, code: 1, out: null, log: null, secs: 0, status: t.failed, unres: false });
    }
    const args = [DEOB, file, '--strict', '--lang', o.lang].concat(o.passthrough);
    if (o.debug) args.push('--debug'); else args.push('-o', out);
    if (o.engine) args.push('--engine', o.engine);
    if (o.key) args.push('--key', o.key);
    const started = Date.now();
    const det = detect(file);
    console.log(`\n${t.file}: ${file}\n${t.detect}: ${det}\n` + '-'.repeat(50));
    const child = spawn(process.execPath, args, { stdio: ['inherit', 'pipe', 'pipe'], env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }) });
    // The log is a copy of what the console has already printed, so losing it must never cost the
    // run: an append that throws inside a 'data' handler becomes an uncaught exception, which stops
    // the process with a stack trace after the engine had already written its result.
    const append = (data) => { try { fs.appendFileSync(log, data); } catch { /* the console has it */ } };
    const tee = (stream, sink) => stream.on('data', (d) => { sink.write(d); append(d); });
    tee(child.stdout, process.stdout); tee(child.stderr, process.stderr);
    child.on('error', (e) => { append(String(e)); resolve({ file, det, code: 1, out, log, secs: 0, status: t.failed }); });
    child.on('close', (code) => {
      const secs = Math.round((Date.now() - started) / 1000);
      // debug mode writes to <dir>/output/<name> instead of -o
      const real = fs.existsSync(out) ? out : path.join(path.dirname(file), 'output', path.basename(file));
      let status = t.failed; let unres = false; let trace = false;
      if (code === 0) status = t.fully; else if (code === 3) status = t.partial;
      if (fs.existsSync(real)) {
        const m = /^-- Devirtualization status: (\w+)/m.exec(fs.readFileSync(real, 'utf8').slice(0, 400));
        if (m && m[1] === 'UNRESOLVED') { status = t.unres; unres = true; }
        else if (m && m[1] === 'TRACE_ONLY') { status = t.trace; trace = true; }
      }
      resolve({ file, det, code, out: fs.existsSync(real) ? real : null, log, secs, status, unres, trace });
    });
  });
}

function tail(file, n) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).slice(-n).join('\n'); } catch { return ''; }
}

async function main() {
  const o = parse(process.argv.slice(2));
  const t = L[o.lang];
  // asked before the version and layout checks: someone reading the help is not yet running
  // anything, and a missing runtime has its own message further down
  if (o.help) { console.log(usageText(o.lang)); return 0; }
  const major = parseInt(process.versions.node.split('.')[0], 10);
  if (major < 18) { console.error('[!] ' + t.noNode + process.versions.node); return 2; }
  if (!fs.existsSync(DEOB)) { console.error('[!] ' + t.noDeob); return 2; }
  console.log('=== ' + t.title + ' ===');

  let inputs = o.inputs;
  if (!inputs.length) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = await new Promise((r) => rl.question(t.ask, r)); rl.close();
    inputs = ans.split(/"\s+"|\s{2,}/).map((x) => x.trim().replace(/^"+|"+$/g, '')).filter(Boolean);
  }
  const files = collect(inputs, t);
  if (!files.length) { console.error('[!] ' + t.none); return 2; }

  const results = [];
  for (const f of files) {
    const r = await runOne(f, o, t);
    results.push(r);
    if (r.code !== 0 && r.log) { console.log('\n' + t.tail + '\n' + tail(r.log, 30)); }
  }

  console.log('\n' + t.summary);
  for (const r of results) {
    console.log(`- ${path.basename(r.file)} | ${r.det} | ${r.status} | ${r.secs}${t.sec}`);
    if (r.out) console.log(`    ${t.out}: ${r.out}`);
    // a run that never got to write anything has no sidecar to send, and a summary line pointing at
    // `<file>.log.txt` in a folder that refused it would send the user looking for that file
    if (r.log) console.log(`    ${t.log}: ${r.log}`);
  }
  const failed = results.some((r) => r.code !== 0 && r.code !== 3);
  const unres = results.some((r) => r.unres);
  const partial = results.some((r) => r.code === 3 && !r.unres);
  const trace = results.some((r) => r.trace);
  console.log('\n' + (failed ? t.someF : unres ? t.someU : trace && !results.some((r) => r.code === 3 && !r.unres && !r.trace) ? t.someT : partial ? t.someP : t.allOk));
  // #266: a run whose files all failed before anything was written has no log and no result to
  // send, so the "send us both files" line would be sending the user to look for two paths that do
  // not exist. The per-file `[!]` line above already carries the reason and the folder.
  if ((failed || partial || unres) && results.some((r) => r.out || r.log)) console.log(t.hint);
  return failed ? 1 : (partial || unres) ? 3 : 0;
}

main().then(async (code) => {
  if (process.argv.includes('--pause')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await new Promise((r) => rl.question('\n' + L[parse(process.argv.slice(2)).lang].pause, r)); rl.close();
  }
  process.exit(code);
}).catch((e) => { console.error('[!]', e && e.message || e); process.exit(1); });

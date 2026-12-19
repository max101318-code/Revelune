'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
let n = 0; const bad = [];
// fail-soft: one red case must not hide the `ok <name>` lines after it (see verify.test.js)
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { bad.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_'));
// #256: `external/` is the one folder whose contents change what the detector says about a
// brand (an engine we may not ship, so it is only there if this user put it there). Pin it to
// an empty path so every case below measures the same machine, and so a developer who has
// followed the instruction and installed PSU-Deobfuscator does not turn four honest-sentence
// assertions red. The case that wants it installed sets it for itself.
process.env.DEOB_EXTERNAL = path.join(tmp, 'external_absent');
const X = path.join(__dirname, '..', 'deobx.js');
const D = path.join(__dirname, '..', 'deob.js');
const run = (args, env = {}) => spawnSync(process.execPath, [X, ...args], { encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, env) });
const runCore = (args, env = {}) => spawnSync(process.execPath, [D, ...args], { encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, env) });

// fake engines: "good" writes clean code, "part" writes code with an unresolved marker
fs.writeFileSync(path.join(tmp, 'good.js'), 'require("fs").writeFileSync(process.argv[3],"print(1)")');
fs.writeFileSync(path.join(tmp, 'part.js'), 'require("fs").writeFileSync(process.argv[3],"print(1)\\nerror(\\"devirt: unexplored successor 1:2\\")")');
const eng = path.join(tmp, 'engines.json');
fs.writeFileSync(eng, JSON.stringify({ engines: [
  { name: 'good', enabled: true, detect: ['GOODMARK'], cmd: ['node', path.join(tmp, 'good.js'), '{input}', '{output}'] },
  { name: 'part', enabled: true, detect: ['PARTMARK'], cmd: ['node', path.join(tmp, 'part.js'), '{input}', '{output}'] },
] }));
const env = { DEOB_ENGINES: eng };
fs.writeFileSync(path.join(tmp, 'a (1).lua'), '-- GOODMARK\nprint(1)');   // parentheses + space in the name on purpose
fs.writeFileSync(path.join(tmp, 'b.lua'), '-- PARTMARK\nprint(1)');

t('fully resolved: exit 0, output + log in deob_output', () => {
  const r = run([path.join(tmp, 'a (1).lua')], env);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(tmp, 'deob_output', 'a (1).out.lua')));
  assert.ok(/外部引擎|external engine/.test(fs.readFileSync(path.join(tmp, 'deob_output', 'a (1).log.txt'), 'utf8')));
  assert.ok(r.stdout.includes('完全還原'));
});
t('partially resolved: exit 3 and a clear message', () => {
  const r = run([path.join(tmp, 'b.lua')], env);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('部分還原'));
  assert.ok(fs.readFileSync(path.join(tmp, 'deob_output', 'b.out.lua'), 'utf8').startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'));
});
t('several files + folder: both processed, worst status wins', () => {
  const r = run([tmp], env);
  assert.strictEqual(r.status, 3, r.stdout.slice(-600));
  assert.ok(r.stdout.includes('a (1).lua') && r.stdout.includes('b.lua'));
});
t('two inputs that differ only in the extension keep two results', () => {
  // `y.lua` beside `y.txt` both used to be written to `deob_output/y.out.lua`: the second run
  // overwrote the first and its log too, so a folder drop of two files delivered one - while
  // the summary named that same path twice and never said a result had been lost.
  const d = path.join(tmp, 'same_stem');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'y.lua'), '-- GOODMARK\nprint(1)');
  fs.writeFileSync(path.join(d, 'y.txt'), '-- GOODMARK\nprint(2)');
  const r = run([d], env);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const od = path.join(d, 'deob_output');
  const outs = fs.readdirSync(od).filter((f) => f.endsWith('.out.lua')).sort();
  const logs = fs.readdirSync(od).filter((f) => f.endsWith('.log.txt')).sort();
  // the exact names, not just a count: `y.out.lua` + `y (2).out.lua` would keep both
  // results but name the second one after neither input
  assert.deepStrictEqual(outs, ['y.out.lua', 'y.txt.out.lua'],
    `one input lost its result: ${JSON.stringify(outs)}\n${r.stdout.slice(-700)}`);
  assert.deepStrictEqual(logs, ['y.log.txt', 'y.txt.log.txt'], `one input lost its log: ${JSON.stringify(logs)}`);
  const seen = logs.map((f) => fs.readFileSync(path.join(od, f), 'utf8')).join('\n');
  assert.ok(/y\.lua/.test(seen) && /y\.txt/.test(seen), `both runs logged the same file:\n${seen.slice(-700)}`);
  assert.ok(r.stdout.includes('同名'), `the rename happened silently:\n${r.stdout.slice(-700)}`);
});
t('english output with --lang en', () => {
  const r = run([path.join(tmp, 'a (1).lua'), '--lang', 'en'], env);
  assert.strictEqual(r.status, 0); assert.ok(r.stdout.includes('fully resolved'));
});
t('the collision notice has english text too', () => {
  // The rename message is looked up in the language table. A key missing from `en` printed
  // `[*] undefined y.txt.out.lua`, which is worse than saying nothing: it looks like a
  // result path to a user who cannot tell a broken line from a normal one.
  const d = path.join(tmp, 'same_stem_en');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'z.lua'), '-- GOODMARK\nprint(1)');
  fs.writeFileSync(path.join(d, 'z.txt'), '-- GOODMARK\nprint(2)');
  const r = run([d, '--lang', 'en'], env);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/already exists/i.test(r.stdout), `no rename notice:\n${r.stdout.slice(-700)}`);
  assert.ok(!r.stdout.includes('undefined'), `missing catalogue key:\n${r.stdout.slice(-700)}`);
  assert.deepStrictEqual(fs.readdirSync(path.join(d, 'deob_output')).filter((f) => f.endsWith('.out.lua')).sort(),
    ['z.out.lua', 'z.txt.out.lua'], r.stdout.slice(-700));
});
t('--help answers with usage, in both languages', () => {
  // `-h` used to fall into the file-name branch: 「找不到: -h」, then the program waited for
  // input. Help must exit 0 and must not read like a failed run.
  const zh = run(['--help'], env);
  assert.strictEqual(zh.status, 0, zh.stdout + zh.stderr);
  assert.ok(!zh.stdout.includes('忽略不認識的參數') && !zh.stderr.includes('忽略不認識的參數'), zh.stdout + zh.stderr);
  assert.ok(!zh.stdout.includes('沒有可處理的檔案'), 'help fell through to a run');
  assert.ok(zh.stdout.includes('--static-only') && zh.stdout.includes('--debug'), zh.stdout.slice(0, 900));
  const en = run(['-h', '--lang', 'en'], env);
  assert.strictEqual(en.status, 0, en.stdout + en.stderr);
  assert.ok(en.stdout.includes('Extensions handled') && en.stdout.includes('--engine <name>'), en.stdout.slice(0, 900));
});
t('missing file: exit 2, no crash', () => {
  const r = run([path.join(tmp, 'nope.lua')], env);
  assert.strictEqual(r.status, 2); assert.ok(r.stderr.includes('找不到'));
});
t('unsupported extension is skipped', () => {
  fs.writeFileSync(path.join(tmp, 'x.png'), 'x');
  assert.strictEqual(run([path.join(tmp, 'x.png')], env).status, 2);
});
t('empty output is reported as unresolved, not partial', () => {
  fs.writeFileSync(path.join(tmp, 'empty.js'), 'require("fs").writeFileSync(process.argv[3],"-- nothing\\n")');
  const e2 = path.join(tmp, 'e2.json');
  fs.writeFileSync(e2, JSON.stringify({ engines: [{ name: 'empty', enabled: true, detect: ['EMPTYMARK'], cmd: ['node', path.join(tmp, 'empty.js'), '{input}', '{output}'] }] }));
  fs.writeFileSync(path.join(tmp, 'c.lua'), '-- EMPTYMARK\nprint(1)');
  const r = run([path.join(tmp, 'c.lua')], { DEOB_ENGINES: e2 });
  assert.ok(r.stdout.includes('仍未還原'), r.stdout.slice(-500));
  assert.ok(!r.stdout.includes('有檔案只部分還原'));
});
t('static-only mode formats unknown input without launching an engine', () => {
  const f = path.join(tmp, 'static.lua');
  fs.writeFileSync(f, '-- GOODMARK\nlocal x=1+2');
  const r = run([f, '--static-only', '--lang', 'en'], env);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'static.out.lua'), 'utf8');
  assert.ok(out.startsWith('-- Devirtualization status: UNRESOLVED'));
  assert.ok(out.includes('local x = 1 + 2'));
  assert.ok(!r.stdout.includes('external engine'));
});
// Public-release contract (2026-11-17): PUBLIC_MODE.bat exports DEOB_STATIC_ONLY=1 for its
// window. The core must honour that env on its own (someone can call deob.js directly), and
// the ONLY override is the explicit per-run consent flag --allow-execute. The probe carries a
// brand banner so the default route really puts it in front of the tracing sandbox (an
// unbranded script passes through unread in BOTH modes and would prove nothing): the witness
// string EXECWITNESS_42 only exists if the input was executed - 6*7 is folded by the VM, never
// by the formatter. Static route: absent. Consent route: present.
const envProbe = (name) => {
  const d = path.join(tmp, name);
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'probe.lua');
  fs.writeFileSync(f, '-- Obfuscated by TestBrand v1.0\nlocal x = 6 * 7\nprint("EXECWITNESS_" .. tostring(x))\n');
  return { d, f };
};
t('DEOB_STATIC_ONLY=1 forces the static route in the core; without it the same probe is traced', () => {
  const a = envProbe('envstatic');
  // --strict mirrors what deobx passes: without it an unresolved file still exits 0
  const r = runCore([a.f, '--strict', '--lang', 'en', '-o', path.join(a.d, 's.lua')], { DEOB_STATIC_ONLY: '1' });
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  const out = fs.readFileSync(path.join(a.d, 's.lua'), 'utf8');
  assert.ok(out.startsWith('-- Devirtualization status: UNRESOLVED'), out.slice(0, 300));
  assert.ok(/static-only mode did not execute the input/.test(out), out.slice(0, 400));
  assert.ok(!out.includes('EXECWITNESS_42') && !r.stdout.includes('EXECWITNESS_42'), 'static route executed the input');
  // negative control: the SAME probe with no env goes through the sandbox, so the witness
  // appears - proving the env flipped execution off instead of both runs never executing
  const b = envProbe('envstatic_ctrl');
  const r2 = runCore([b.f, '--lang', 'en', '-o', path.join(b.d, 'd.lua')]);
  const out2 = fs.readFileSync(path.join(b.d, 'd.lua'), 'utf8');
  assert.ok(/tracing /.test(r2.stderr), 'the control run never reached the sandbox: ' + r2.stderr.slice(0, 400));
  assert.ok(out2.includes('EXECWITNESS_42'), 'negative control has no teeth: the default route did not execute the probe');
});
t('--allow-execute is the explicit consent that overrides DEOB_STATIC_ONLY in the core', () => {
  const a = envProbe('envallow');
  const r = runCore([a.f, '--allow-execute', '--lang', 'en', '-o', path.join(a.d, 'a.lua')], { DEOB_STATIC_ONLY: '1' });
  const out = fs.readFileSync(path.join(a.d, 'a.lua'), 'utf8');
  assert.ok(/tracing /.test(r.stderr), 'consent did not restore the trace route: ' + r.stderr.slice(0, 400));
  assert.ok(out.includes('EXECWITNESS_42'), 'consent run did not execute the probe');
});
t('deobx forwards --allow-execute through the env opt-out', () => {
  const a = envProbe('envx');
  const blocked = run([a.f, '--lang', 'en'], { DEOB_STATIC_ONLY: '1' });
  assert.strictEqual(blocked.status, 3, blocked.stdout + blocked.stderr);
  assert.ok(blocked.stdout.includes('unresolved'), blocked.stdout.slice(-500));
  const blockedOut = fs.readFileSync(path.join(a.d, 'deob_output', 'probe.out.lua'), 'utf8');
  assert.ok(!blockedOut.includes('EXECWITNESS_42'), 'the env opt-out executed the input through deobx');
  const b = envProbe('envx_allow');
  const allowed = run([b.f, '--allow-execute', '--lang', 'en'], { DEOB_STATIC_ONLY: '1' });
  assert.strictEqual(allowed.status, 3, allowed.stdout + allowed.stderr); // traced = TRACE_ONLY, not failed
  assert.ok(allowed.stdout.includes('trace only'), allowed.stdout.slice(-500));
  const allowedOut = fs.readFileSync(path.join(b.d, 'deob_output', 'probe.out.lua'), 'utf8');
  assert.ok(allowedOut.includes('EXECWITNESS_42'), '--allow-execute did not reach the core through deobx');
});
t('invalid numeric limits fail before processing', () => {
  const r = runCore([path.join(tmp, 'a (1).lua'), '--max-runs', '0', '--lang', 'en']);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('--max-runs must be an integer from 1 to 1000'));
});

// --- bytecode front end + AST cleanup integration ---
const lua51 = Buffer.concat([Buffer.from([0x1b, 0x4c, 0x75, 0x61, 0x51, 0x00, 0x12, 0x34]), Buffer.alloc(48, 9)]);
const bcFile = path.join(tmp, 'prog.luac');
fs.writeFileSync(bcFile, lua51);

t('bytecode input with no decompiler engine: loud UNRESOLVED, original bytes kept', () => {
  const out = path.join(tmp, 'bc_none.lua');
  const r = runCore([bcFile, '--lang', 'en', '-o', out], env);
  assert.ok(r.stderr.includes('Lua 5.1 bytecode'), r.stderr);
  assert.ok(r.stderr.includes('no decompiler engine'), r.stderr);
  assert.ok(fs.readFileSync(out).includes(lua51), 'original bytes must survive under the header');
  assert.ok(fs.readFileSync(out, 'utf8').startsWith('-- Devirtualization status: UNRESOLVED'));
});
t('bytecode input is routed to a matching engine by magic header', () => {
  fs.writeFileSync(path.join(tmp, 'dec.js'), 'require("fs").writeFileSync(process.argv[3], "-- decompiled from bytecode")');
  const e3 = path.join(tmp, 'bc.json');
  fs.writeFileSync(e3, JSON.stringify({ engines: [
    { name: 'bcdec', enabled: true, detect: ['\\u001bLua'], cmd: ['node', path.join(tmp, 'dec.js'), '{input}', '{output}'] },
  ] }));
  const out = path.join(tmp, 'bc_ok.lua');
  const r = runCore([bcFile, '--lang', 'en', '-o', out], { DEOB_ENGINES: e3 });
  assert.ok(fs.readFileSync(out, 'utf8').includes('-- decompiled from bytecode'), r.stdout + r.stderr);
});
t('deobx collects .luac files and reports unresolved via exit 3', () => {
  const dir = path.join(tmp, 'bconly');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'z.luac'), lua51);
  const r = run([dir], env);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('z.luac'), r.stdout);
});
t('AST cleanup runs on engine output (fold + dead code) and can be disabled', () => {
  fs.writeFileSync(path.join(tmp, 'junk.js'), 'require("fs").writeFileSync(process.argv[3], "if false then x=1 end\\nprint((2*3))")');
  const e4 = path.join(tmp, 'junk.json');
  fs.writeFileSync(e4, JSON.stringify({ engines: [
    { name: 'junk', enabled: true, detect: ['JUNKMARK'], cmd: ['node', path.join(tmp, 'junk.js'), '{input}', '{output}'] },
  ] }));
  const inp2 = path.join(tmp, 'j.lua');
  fs.writeFileSync(inp2, '-- JUNKMARK\nx=1');
  const out = path.join(tmp, 'j_out.lua');
  const r = runCore([inp2, '--lang', 'en', '-o', out], { DEOB_ENGINES: e4 });
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(text.includes('print(6)'), text);
  assert.ok(!text.includes('if false'), text);
  assert.ok(r.stderr.includes('AST cleanup'), r.stderr);
  const out2 = path.join(tmp, 'j_out2.lua');
  runCore([inp2, '--lang', 'en', '--no-astclean', '--no-beautify', '-o', out2], { DEOB_ENGINES: e4 });
  const text2 = fs.readFileSync(out2, 'utf8');
  assert.ok(text2.includes('if false then x=1 end'), text2);
});
t('layout pass re-indents engine output and --no-beautify turns it off', () => {
  fs.writeFileSync(path.join(tmp, 'raw.js'), 'require("fs").writeFileSync(process.argv[3], "if x then y=1\\nelse y=2 end local t={1,2}")');
  const e5 = path.join(tmp, 'raw.json');
  fs.writeFileSync(e5, JSON.stringify({ engines: [
    { name: 'raw', enabled: true, detect: ['RAWMARK'], cmd: ['node', path.join(tmp, 'raw.js'), '{input}', '{output}'] },
  ] }));
  const inp3 = path.join(tmp, 'r.lua');
  fs.writeFileSync(inp3, '-- RAWMARK\nx=1');
  const pretty = path.join(tmp, 'r_pretty.lua');
  runCore([inp3, '--lang', 'en', '--no-astclean', '--no-beautify', '-o', pretty], { DEOB_ENGINES: e5 });
  const plain = fs.readFileSync(pretty, 'utf8');
  const out3 = path.join(tmp, 'r_beau.lua');
  const r3 = runCore([inp3, '--lang', 'en', '--no-astclean', '-o', out3], { DEOB_ENGINES: e5 });
  const beau = fs.readFileSync(out3, 'utf8');
  // whitespace only: same tokens, but the body is indented under the if
  assert.notStrictEqual(beau, plain, beau);
  assert.ok(/^  y = 1$/m.test(beau), beau);
  assert.ok(r3.stderr.includes('layout'), r3.stderr);
  const sig = (s) => s.replace(/\s+/g, ' ').trim();
  assert.strictEqual(sig(beau).replace(/\s+/g, ''), sig(plain).replace(/\s+/g, ''), beau + '\n---\n' + plain);
});

// The user's bug: --static-only logged "re-indented, N tokens verified identical" while the
// file on disk was the untouched one-liner, because the parse gate answered "no verifier"
// with the last candidate instead of the first. Runs without bin/luau-ast on purpose.
t('--static-only without a verifier delivers the laid-out text and says the gate did not run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_nover_'));
  const f = path.join(dir, 'tight.lua');
  fs.writeFileSync(f, 'local t={} for i=1,10 do t[i]=i end print(t)\n');
  const out = path.join(dir, 'nv.lua');
  const r = runCore([f, '--static-only', '--lang', 'en', '-o', out], { DEOB_LUAU_AST_EXE: path.join(dir, 'absent_luau_ast.exe') });
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(/^local t = \{\}/m.test(text), text);
  assert.ok(/^  t\[i\] = i$/m.test(text), text);
  assert.ok(!text.includes('local t={}'), text);
  assert.ok(/no Luau verifier/.test(r.stderr), r.stderr);
  assert.ok(/gate that proves the text still parses/.test(text), text.slice(0, 1200));
  // with the verifier present the same run must stay quiet about it
  const out2 = path.join(dir, 'wv.lua');
  const r2 = runCore([f, '--static-only', '--lang', 'en', '-o', out2], {});
  assert.ok(!/no Luau verifier/.test(r2.stderr), r2.stderr);
  assert.ok(/^local t = \{\}/m.test(fs.readFileSync(out2, 'utf8')), r2.stdout + r2.stderr);
});
// Same family of bug as the one above, different trigger: the gate and the file writer used
// different encodings. A script whose strings are not ASCII (every Chinese Roblox script
// here) either got blamed for being unparseable - because the gate re-encoded its UTF-8 text
// as latin1 and then read back junk - or, in --static-only, shipped with every non-ASCII
// byte double-encoded, i.e. with its own text corrupted by us.
t('--static-only keeps the script bytes: no double-encoded strings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_cjk_'));
  const literal = Buffer.from('玩家名稱 \u{1F436} (Username)', 'utf8');
  const f = path.join(dir, 'cjk.lua');
  fs.writeFileSync(f, Buffer.concat([Buffer.from('local name = "', 'utf8'), literal,
    Buffer.from('"\nlocal t={} for i=1,3 do t[i]=name end print(t)\n', 'utf8')]));
  const out = path.join(dir, 'cjk_out.lua');
  const r = runCore([f, '--static-only', '--lang', 'en', '-o', out], {});
  const bytes = fs.readFileSync(out);
  assert.ok(bytes.includes(literal), bytes.slice(0, 400).toString('utf8'));
  // what the old writer produced: the same bytes seen as latin1 and then encoded as UTF-8
  const doubled = Buffer.from(literal.toString('latin1'), 'utf8');
  assert.ok(!bytes.includes(doubled), 'non-ASCII bytes were double-encoded: ' + bytes.slice(0, 400).toString('utf8'));
  assert.ok(/^local t = \{\}/m.test(bytes.toString('utf8')), bytes.toString('utf8'));
  assert.ok(!/cannot parse|Parse errors/.test(r.stderr), r.stderr);
});
t('the parse gate checks the bytes it ships: UTF-8 engine output is not called unparseable', () => {
  const astExe = require('../src/harness').luauAst();
  if (!fs.existsSync(astExe)) return console.log('skip utf8 gate: no bin/luau-ast here');
  fs.writeFileSync(path.join(tmp, 'cjkeng.js'),
    'require("fs").writeFileSync(process.argv[3],"local s = \\"\\u73a9\\u5bb6\\u540d\\u7a31\\"\\nif s then print(s)\\nelse print(1) end")');
  const e6 = path.join(tmp, 'eng_cjk.json');
  fs.writeFileSync(e6, JSON.stringify({ engines: [
    { name: 'cjkeng', enabled: true, detect: ['CJKMARK'], cmd: ['node', path.join(tmp, 'cjkeng.js'), '{input}', '{output}'] },
  ] }));
  const inp = path.join(tmp, 'cjk_engine.lua');
  fs.writeFileSync(inp, '-- CJKMARK\nprint(1)');
  const out = path.join(tmp, 'cjk_engine.out.lua');
  const r = runCore([inp, '--lang', 'en', '--no-astclean', '-o', out], { DEOB_ENGINES: e6 });
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(!/cannot parse even the uncleaned text/.test(text), text.slice(0, 900));
  assert.ok(text.includes('玩家名稱'), text.slice(0, 900));
  assert.ok(/^  print\(s\)$/m.test(text), 'the layout must survive the gate: ' + text.slice(0, 900));
  assert.ok(!/cannot parse|no Luau verifier/.test(r.stderr), r.stderr);
});
// Editors on Windows (Notepad's "UTF-8 with BOM") put three invisible bytes in front of a
// script. Luau does not treat them as whitespace: the parser sees U+FEFF and the *whole*
// file fails to compile, so every engine was handed a script it could not read and the run
// came back 未還原 with nothing lifted. What has to be proven is the byte a tool actually
// receives - the pipeline holds text in memory, but engines and the sandbox get a path.
t('a UTF-8 BOM is stripped before an engine or the sandbox reads the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_bom_'));
  const peek = path.join(dir, 'peek.js');
  fs.writeFileSync(peek, 'const fs=require("fs");const b=fs.readFileSync(process.argv[2]);' +
    'fs.writeFileSync(process.argv[3],(b[0]===0xEF&&b[1]===0xBB&&b[2]===0xBF?"-- SAW BOM\\n":"-- no bom\\n")+"print(1)\\n")');
  const eb = path.join(dir, 'eng_bom.json');
  fs.writeFileSync(eb, JSON.stringify({ engines: [
    { name: 'peek', enabled: true, detect: ['BOMMARK'], cmd: [process.execPath, peek, '{input}', '{output}'] },
  ] }));
  const f = path.join(dir, 'bom.lua');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('-- BOMMARK\nprint(1)\n', 'utf8')]));
  const out = path.join(dir, 'bom.out.lua');
  const r = runCore([f, '--lang', 'en', '--no-devirt', '--no-beautify', '-o', out], { DEOB_ENGINES: eb });
  const all = r.stdout + r.stderr;
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(!/-- SAW BOM/.test(text), `a tool was handed the raw BOM:\n${text.slice(0, 400)}`);
  assert.ok(/-- no bom/.test(text), `${text.slice(0, 400)}\n${all.slice(-400)}`);
  assert.ok(/byte-order mark/.test(all), all.slice(-600));
  assert.ok(!text.includes('\uFEFF'), 'the delivered file still carries the mark');
  assert.ok(!/compile error/.test(all), all.slice(-600));
});

// Notepad's other two saves are "Unicode" (UTF-16 LE) and "Unicode big endian": every ASCII
// letter becomes two bytes with a NUL beside it. Read as the latin1 byte view the rest of the
// pipeline works in, such a file is unreadable noise - no signature matches, no engine sees
// its token, and the delivered file was that noise with a "Luau cannot parse" note on it.
// The byte-order mark says which way round the pairs are, so the text is transcoded once,
// where bytes become text, exactly like the BOM case above.
t('a UTF-16 script is transcoded before an engine reads the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_u16_'));
  const peek = path.join(dir, 'peek16.js');
  fs.writeFileSync(peek, 'const fs=require("fs");const b=fs.readFileSync(process.argv[2]);'
    + 'const player=Buffer.from("\\u73a9\\u5bb6","utf8");'
    + 'fs.writeFileSync(process.argv[3],"-- NUL="+(b.indexOf(0)>=0)+" HASPLAYER="+(b.indexOf(player)>=0)+'
    + '"\\nprint(\\"\\u73a9\\u5bb6\\")\\n")');
  const e16 = path.join(dir, 'eng_16.json');
  fs.writeFileSync(e16, JSON.stringify({ engines: [
    { name: 'peek16', enabled: true, detect: ['U16MARK'], cmd: [process.execPath, peek, '{input}', '{output}'] },
  ] }));
  const src = '-- U16MARK\nlocal s = "\u73a9\u5bb6\u540d\u7a31"\nprint(s)\n';
  const f = path.join(dir, 'u16.lua');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(src, 'utf16le')]));
  const out = path.join(dir, 'u16.out.lua');
  const r = runCore([f, '--lang', 'en', '--no-devirt', '--no-beautify', '-o', out], { DEOB_ENGINES: e16 });
  const all = r.stdout + r.stderr;
  assert.ok(/UTF-16/.test(all), `the run never said it converted the file:\n${all.slice(-600)}`);
  const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  assert.ok(/-- NUL=false/.test(text), `an engine was handed UTF-16 bytes:\n${text.slice(0, 400)}\n${all.slice(-400)}`);
  assert.ok(/HASPLAYER=true/.test(text), `the engine could not see the script's own text:\n${text.slice(0, 400)}`);
  assert.ok(!/\u0000/.test(text), 'the delivered file is still NUL-interleaved');
});

// A little-endian file that needs no engine at all: the pass-through has to deliver the same
// characters the user saved, as UTF-8, and not the two-byte original.
t('a UTF-16 big-endian script is delivered as UTF-8 text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_u16be_'));
  const src = 'local s = "\u73a9\u5bb6\u540d\u7a31"\nprint(s)\nreturn s\n';
  const le = Buffer.from(src, 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
  const f = path.join(dir, 'be.lua');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
  const out = path.join(dir, 'be.out.lua');
  const r = runCore([f, '--lang', 'en', '-o', out]);
  const all = r.stdout + r.stderr;
  assert.strictEqual(r.status, 0, all.slice(-700));
  const bytes = fs.readFileSync(out);
  assert.ok(bytes.indexOf(0) < 0, `the delivered file is still UTF-16:\n${JSON.stringify(bytes.slice(0, 200).toString('latin1'))}`);
  const text = bytes.toString('utf8');
  assert.ok(text.includes('\u73a9\u5bb6\u540d\u7a31'), `the user's own characters are gone:\n${text.slice(0, 400)}`);
  assert.ok(/return s/.test(text), text.slice(0, 400));
  assert.ok(/no protection was detected/i.test(text), all.slice(-500));
});

// A mark that lies is worse than no mark at all: it invites the tool to guess at a byte
// order and ship the guess. Two code units a real text file never contains - U+0000 and the
// replacement character a lone surrogate decodes to - are what a truncated or binary file
// leaves behind, so those two are the proof the mark was not a byte order. The only honest
// answer is the file's own bytes plus whatever the parse gate says about them.
t("a byte-order mark that lies delivers the file's own bytes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_liemark_'));
  const cases = [
    ['nul.lua', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from([0x00, 0x00, 0x41, 0x00])])],
    ['surrogate.lua', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from([0xd8, 0x00, 0x00, 0x41])])],
    // half a code unit at the end: the only way to make this decode is to drop a byte
    ['short.lua', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('-- ok\n', 'utf16le'), Buffer.from([0x00])])],
  ];
  for (const [name, bytes] of cases) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, bytes);
    const out = path.join(dir, name + '.out.lua');
    const r = runCore([f, '--lang', 'en', '-o', out]);
    const all = r.stdout + r.stderr;
    assert.ok(!/UTF-16/.test(all), `${name}: a lying mark was believed:\n${all.slice(-500)}`);
    const delivered = fs.readFileSync(out);
    assert.ok(delivered.includes(bytes), `${name}: the file's own bytes were not shipped:\n${delivered.subarray(0, 120).toString('hex')}`);
    assert.ok(!/^-- Devirtualization status: FULLY_RESOLVED/m.test(delivered.toString('latin1')),
      `${name}: a file nobody read was stamped done:\n${delivered.toString('latin1').slice(0, 500)}`);
    assert.ok(fs.readFileSync(f).equals(bytes), `${name} was mutated`);
  }
  // A real astral character is a pair of surrogates and is legitimate text: exactly the
  // thing a loose "any surrogate means a lie" rule would refuse.
  const emoji = path.join(dir, 'emoji.lua');
  const src = 'local s = "\u{1F600} \u73a9\u5bb6"\nprint(s)\n';
  fs.writeFileSync(emoji, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(src, 'utf16le')]));
  const eout = path.join(dir, 'emoji.out.lua');
  const er = runCore([emoji, '--lang', 'en', '-o', eout]);
  assert.ok(/UTF-16/.test(er.stdout + er.stderr), (er.stdout + er.stderr).slice(-500));
  const etext = fs.readFileSync(eout, 'utf8');
  assert.ok(etext.includes('\u{1F600}'), `the emoji was not carried across:\n${etext.slice(0, 400)}`);
  assert.ok(etext.includes('\u73a9\u5bb6'), etext.slice(0, 400));
});

// The 偵測 entry answers "what is this file?" without running anything, so a user can be
// told one thing there and get another by dropping the same file on [1]. Both used to read
// the bytes their own way: the engine token is plain ASCII here and two bytes wide there, so
// detection said 沒有保護 for a script the pipeline then lifted.
t('--detect and a real run agree about a UTF-16 file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_det16_'));
  const f = path.join(dir, 'det16.lua');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('-- GOODMARK\nprint(1)\n', 'utf16le')]));
  const d = runCore([f, '--detect'], env);
  assert.ok(/\tgood(\t|$)/m.test(d.stdout), `--detect did not see the engine's own token:\n${d.stdout}`);
  assert.ok(!/no protection detected/.test(d.stdout), d.stdout);
  const out = path.join(dir, 'det16.out.lua');
  const r = runCore([f, '--lang', 'en', '-o', out], env);
  const all = r.stdout + r.stderr;
  assert.strictEqual(r.status, 0, all.slice(-700));
  assert.ok(/good/.test(all), `the run did not use the engine detection named:\n${all.slice(-700)}`);
  assert.ok(fs.readFileSync(out, 'utf8').includes('print(1)'), out);
});

// An empty file (or one that is only a byte-order mark) has no code to restore. It came back
// UNRESOLVED while the header quoted 0 stubs / 0 successors, then promised "the text below is
// the input itself" with nothing below it.
t('an empty file is said to be empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_empty_'));
  for (const [name, bytes] of [['blank.lua', Buffer.alloc(0)], ['bomonly.lua', Buffer.from([0xef, 0xbb, 0xbf])]]) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, bytes);
    const out = path.join(dir, name + '.out.lua');
    const r = runCore([f, '--lang', 'en', '-o', out]);
    const text = fs.readFileSync(out, 'utf8');
    assert.ok(/has no Lua code in it/.test(text), `${name}: ${JSON.stringify(text.slice(0, 400))}\n${(r.stdout + r.stderr).slice(-400)}`);
    assert.ok(!/the text below is the input itself/.test(text), `${name} promised a body that is not there:\n${text.slice(0, 400)}`);
    assert.strictEqual(fs.readFileSync(f).equals(bytes), true, `${name} was mutated`);
  }
});

// A script with no protection in it is the common case for a drag-and-drop user: it is
// already the answer. Running it in the sandbox instead re-emitted the *behaviour trace*,
// which records statements that produced values - so `local function add` never ran and
// the chunk's `return add` (a module's whole public API) was dropped, while the file was
// stamped FULLY_RESOLVED. luau-ast could not catch it: `print(3)` parses fine. The only
// proof that matters is that every line the user wrote is still in the delivered file,
// and that nothing was executed to get there.
t('a script with no detected protection is passed through, not traced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_clean_'));
  const src = 'local function add(a, b)\n  return a + b\nend\nprint(add(1, 2))\nreturn add\n';
  const f = path.join(dir, 'mod.lua');
  fs.writeFileSync(f, src);
  const out = path.join(dir, 'mod.out.lua');
  const r = runCore([f, '--lang', 'en', '-o', out]);
  const all = r.stdout + r.stderr;
  assert.strictEqual(r.status, 0, all.slice(-700));
  const text = fs.readFileSync(out, 'utf8');
  for (const line of src.split('\n')) {
    if (!line.trim()) continue;
    assert.ok(text.includes(line.trim()), `the user's own line is gone:\n${text.slice(0, 700)}`);
  }
  assert.ok(/no protection was detected/i.test(text), `the header must say why nothing was lifted:\n${text.slice(0, 700)}`);
  assert.ok(!/tracing |run status|statements recorded/.test(all), `the sandbox ran a script that needed no restoring:\n${all.slice(-700)}`);
  assert.ok(!/^print\(3\)$/m.test(text), text.slice(0, 700));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), src, 'the input file was mutated');
});

// sample/BloxFruit.lua is a 191 KB readable game script. Its only "protection features" were
// getfenv/debug and loadstring - ordinary Roblox API a protector also happens to use - and
// those counted as evidence that something was hidden, so the file was executed and 6,764
// readable lines came back as a 734-line behaviour trace. A rule that fires on normal code
// proves nothing, so it must not be what decides whether a script gets run.
t('ordinary API usage is not evidence of obfuscation, a VM shape still is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_soft_'));
  const api = path.join(dir, 'api.lua');
  const src = 'local env = getfenv()\nlocal function field(name)\n  return loadstring("return " .. name)()\nend\nprint(field("1"), env)\n';
  fs.writeFileSync(api, src);
  const disp = path.join(dir, 'vm.lua');
  fs.writeFileSync(disp, 'local function d(k)\n' +
    Array.from({ length: 45 }, (_, i) => (i ? '  elseif k == ' : '  if k == ') + i + ' then return ' + i).join('\n') +
    '\nend\nprint(d(2))\n');
  const r1 = runCore([api, '--lang', 'en', '-o', path.join(dir, 'api.out.lua')]);
  const t1 = fs.readFileSync(path.join(dir, 'api.out.lua'), 'utf8');
  assert.ok(/no protection was detected/i.test(t1), r1.stdout + r1.stderr);
  assert.ok(/return loadstring\("return " \.\. name\)\(\)/.test(t1), t1.slice(0, 700));
  assert.ok(!/tracing |run status/.test(r1.stdout + r1.stderr), 'the sandbox executed an ordinary script');
  // 45 numeric opcode comparisons is a VM shape, not a style choice: still a candidate
  const d1 = runCore([api, '--detect'], {});
  const d2 = runCore([disp, '--detect'], {});
  assert.ok(/\tno protection detected\t/.test(d1.stdout), d1.stdout);
  assert.ok(!/no protection detected/.test(d2.stdout), d2.stdout + ' <- a numeric dispatch table must not look clean');
});

t('hybrid cascade: a second obfuscator revealed in the first engine output is chained', () => {  fs.writeFileSync(path.join(tmp, 'hyA.js'), 'require("fs").writeFileSync(process.argv[3],"-- HYBB inner layer\\nprint(2)")');
  fs.writeFileSync(path.join(tmp, 'hyB.js'), 'require("fs").writeFileSync(process.argv[3],"-- fully clean\\nprint(3)")');
  const hy = path.join(tmp, 'hy.json');
  fs.writeFileSync(hy, JSON.stringify({ engines: [
    { name: 'hyA', enabled: true, detect: ['HYBA'], cmd: ['node', path.join(tmp, 'hyA.js'), '{input}', '{output}'] },
    { name: 'hyB', enabled: true, detect: ['HYBB'], cmd: ['node', path.join(tmp, 'hyB.js'), '{input}', '{output}'] },
  ] }));
  fs.writeFileSync(path.join(tmp, 'hy.lua'), '-- HYBA outer layer\nprint(1)');
  const r = run([path.join(tmp, 'hy.lua')], { DEOB_ENGINES: hy });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'hy.out.lua'), 'utf8');
  assert.ok(out.includes('print(3)') && !out.includes('HYBB'), out);
  assert.ok(/engine chain: hyA -> hyB/.test(r.stdout + r.stderr), r.stdout + r.stderr);
});
t('a --limit flag really reaches deob.js instead of being dropped', () => {
  const luau = path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'luau.exe' : 'luau');
  if (!fs.existsSync(luau)) return; // no offline sandbox: the trace step cannot run at all
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_limit_'));
  const f = path.join(dir, 'spin.lua');
  // the banner is what puts this file in front of the sandbox at all: a script no detector
  // claims is now passed through unread, so an unbranded `while true do end` never runs.
  fs.writeFileSync(f, '-- Obfuscated by TestBrand v1.0\nwhile true do end\n');
  const r = run([f, '--timeout', '1', '--lang', 'en'], env);
  const all = r.stdout + r.stderr;
  assert.ok(/timed out after 1s/.test(all), all.slice(-700));
  assert.strictEqual(r.status, 3, all.slice(-700));
  const out = fs.readFileSync(path.join(dir, 'deob_output', 'spin.out.lua'), 'utf8');
  assert.ok(/behaviour trace produced nothing/.test(out), out.slice(0, 500));
});

// The pass-through is also the sandbox's front door: a script nothing recognises used to be
// run for up to `--timeout` seconds before its trace was handed back. An endless loop is the
// worst case of that, so this proves the file is delivered as written and never executed.
t('a script nothing recognises is never executed, however long it would run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_norun_'));
  const f = path.join(dir, 'loop.lua');
  fs.writeFileSync(f, 'while true do end\nprint("never reached")\n');
  const started = Date.now();
  const r = runCore([f, '--lang', 'en', '-o', path.join(dir, 'loop.out.lua')]);
  const all = r.stdout + r.stderr;
  assert.ok(Date.now() - started < 30000, `the sandbox was given an endless loop: ${Date.now() - started}ms`);
  assert.strictEqual(r.status, 0, all.slice(-500));
  const out = fs.readFileSync(path.join(dir, 'loop.out.lua'), 'utf8');
  // the layout pass may split the loop over lines; every statement has to survive
  assert.ok(/while true do/.test(out) && /never reached/.test(out), out.slice(0, 500));
  assert.ok(!/timed out|tracing |run status/.test(all), all.slice(-600));
});

t('an engine that emits unparseable Luau is named as unparseable, not as a success', () => {
  const astExe = path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'luau-ast.exe' : 'luau-ast');
  if (!fs.existsSync(astExe)) return; // nothing can call a file unparseable without a parser
  fs.writeFileSync(path.join(tmp, 'broken.js'), 'require("fs").writeFileSync(process.argv[3],"if x then")');
  const e2 = path.join(tmp, 'eng_bad.json');
  fs.writeFileSync(e2, JSON.stringify({ engines: [
    { name: 'broken', enabled: true, detect: ['BADMARK'], cmd: ['node', path.join(tmp, 'broken.js'), '{input}', '{output}'] },
  ] }));
  fs.writeFileSync(path.join(tmp, 'bad.lua'), '-- BADMARK\nprint(1)');
  const r = run([path.join(tmp, 'bad.lua'), '--lang', 'en'], { DEOB_ENGINES: e2 });
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'bad.out.lua'), 'utf8');
  assert.ok(/cannot parse even the uncleaned text of this step/.test(out), out.slice(0, 600));
  assert.ok(/Parse errors/.test(out), out.slice(0, 600));
  assert.ok(out.includes('if x then'), out);
  // never reported as a clean lift
  assert.notStrictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/FULLY_RESOLVED/.test(out), out.slice(0, 400));
});
t('a Luraph layer hidden under an outer engine is handed to the built-in lifter', () => {
  fs.writeFileSync(path.join(tmp, 'outer.js'), 'require("fs").writeFileSync(process.argv[3],"-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\\\\nprint(1)")');
  const e3 = path.join(tmp, 'eng_nest.json');
  fs.writeFileSync(e3, JSON.stringify({ engines: [
    { name: 'outer', enabled: true, detect: ['OUTMARK'], cmd: ['node', path.join(tmp, 'outer.js'), '{input}', '{output}'] },
  ] }));
  fs.writeFileSync(path.join(tmp, 'nest.lua'), '-- OUTMARK\nprint(1)');
  const r = run([path.join(tmp, 'nest.lua'), '--lang', 'en'], { DEOB_ENGINES: e3 });
  assert.ok(/second layer found inside the engine output/.test(r.stdout + r.stderr), r.stdout + r.stderr);
  // the delivered file says which layers it went through, in order, and names the
  // built-in lifter as the last one - not the external engine alone
  const head = fs.readFileSync(path.join(tmp, 'deob_output', 'nest.out.lua'), 'utf8').slice(0, 900);
  assert.ok(/layers peeled in this run: outer -> luraph_v15/.test(head), head);
  const off = run([path.join(tmp, 'nest.lua'), '--lang', 'en', '--no-devirt'], { DEOB_ENGINES: e3 });
  assert.ok(!/second layer found/.test(off.stdout + off.stderr), off.stdout + off.stderr);
  const offHead = fs.readFileSync(path.join(tmp, 'deob_output', 'nest.out.lua'), 'utf8').slice(0, 900);
  assert.ok(!/layers peeled/.test(offHead), offHead);
});

t('an engine that rewrites the path it is handed cannot touch the dropped file', () => {
  const eat = path.join(tmp, 'eat.js');
  fs.writeFileSync(eat, 'const fs=require("fs");fs.writeFileSync(process.argv[2],"-- EATEN BY THE TOOL\\n");' +
    'fs.writeFileSync(process.argv[3],"print(1)")');
  const e7 = path.join(tmp, 'eng_eat.json');
  fs.writeFileSync(e7, JSON.stringify({ engines: [
    { name: 'eat', enabled: true, detect: ['EATMARK'],
      cmd: [process.execPath, eat, '{input}', '{output}'] },
  ] }));
  const orig = path.join(tmp, '我的檔案.lua');
  const before = '-- EATMARK\nprint("玩家名稱")\n';
  fs.writeFileSync(orig, before, 'utf8');
  const r = run([orig, '--lang', 'en'], { DEOB_ENGINES: e7 });
  assert.strictEqual(fs.readFileSync(orig, 'utf8'), before,
    `the engine was handed the file the user dropped in\n${r.stdout}\n${r.stderr}`);
  const stray = fs.readdirSync(tmp).concat(fs.readdirSync(path.join(tmp, 'deob_output')))
    .filter((f) => f.endsWith('.engine.lua'));
  assert.deepStrictEqual(stray, [], `the staged copies must be cleaned up: ${stray}`);
});

t('a stripped outer layer survives when the engine after it cannot read it', () => {
  const strip = path.join(tmp, 'strip.js');
  fs.writeFileSync(strip, 'require("fs").writeFileSync(process.argv[3],"STRIPPED-BYTECODE")');
  const e8 = path.join(tmp, 'eng_keep.json');
  fs.writeFileSync(e8, JSON.stringify({ engines: [
    { name: 'strip', enabled: true, detect: ['KEEPMARK'], bytecode: true, then: 'deadend',
      cmd: [process.execPath, strip, '{input}', '{output}'] },
    { name: 'deadend', enabled: true, detect: [], cmd: [process.execPath, '-e', 'process.exit(4)'] },
  ] }));
  const inp = path.join(tmp, 'keep.lua');
  fs.writeFileSync(inp, '-- KEEPMARK\nprint(1)');
  const r = run([inp, '--lang', 'en', '--no-devirt'], { DEOB_ENGINES: e8 });
  assert.ok(/stripped bytecode was kept/.test(r.stdout + r.stderr), `${r.stdout}\n${r.stderr}`);
  const kept = path.join(tmp, 'deob_output', 'keep.out.strip.luac');
  assert.ok(fs.existsSync(kept), `expected the stripped layer at ${kept}`);
  assert.strictEqual(fs.readFileSync(kept, 'utf8'), 'STRIPPED-BYTECODE');
});

t('a script whose only protection claim is its header is traced, not called a failed lift', () => {
  // The banner alone routes the file; the feature detector then finds nothing in the code,
  // so the generic runner is what produced this output. The header used to read
  // 「去虛擬化未完成」 for that - a claim about a devirtualization that never started - and
  // said nothing about the trace being a smaller document than the script it ran.
  const inp = path.join(tmp, 'banner_only.lua');
  const body = '-- protected using Luraph Obfuscator v15.0.0\nlocal t = {}\nfor i = 1, 3 do t[i] = i end\nprint(#t)\n';
  fs.writeFileSync(inp, body);
  const before = fs.readFileSync(inp);
  const r = run([inp]);
  assert.strictEqual(r.status, 3, `${r.stdout}\n${r.stderr}`);   // a trace is not a full restore
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'banner_only.out.lua'), 'utf8');
  assert.ok(/沒有經過去虛擬化|not devirtualized/.test(out), out.slice(0, 1000));
  assert.ok(!/去虛擬化未完成|devirtualization did not finish/.test(out), out.slice(0, 1000));
  assert.ok(/找不到任何已知的保護特徵|no known protection feature/.test(out), out.slice(0, 1000));
  assert.ok(/print\(3\)/.test(out), out.slice(0, 1000));        // delivery itself unchanged
  assert.ok(Buffer.compare(fs.readFileSync(inp), before) === 0, 'the user file was rewritten');
});

t('re-dropping this tool\'s own output replaces its report instead of stacking one', () => {
  // The file a drag-and-drop user hands back is usually the one the tool just delivered.
  // Every writer prepends a report block, so before the strip a second run left two
  // `-- Devirtualization status:` lines in the file the desktop copy and the dispatcher
  // both read only the first of - and ten runs left ten.
  const first = path.join(tmp, 'deob_output', 'goodpass.lua');
  fs.writeFileSync(path.join(tmp, 'goodpass.lua'), '-- GOODMARK\nlocal x = 1\nprint(x)\n');
  assert.strictEqual(run([path.join(tmp, 'goodpass.lua')], env).status, 0);
  const delivered = path.join(tmp, 'deob_output', 'goodpass.out.lua');
  const round1 = fs.readFileSync(delivered, 'utf8');
  assert.strictEqual((round1.match(/-- Devirtualization status:/g) || []).length, 1, round1.slice(0, 400));

  const again = path.join(tmp, 'second.lua');
  fs.copyFileSync(delivered, again);
  const r2 = run([again], env);
  const round2 = fs.readFileSync(path.join(tmp, 'deob_output', 'second.out.lua'), 'utf8');
  assert.strictEqual((round2.match(/-- Devirtualization status:/g) || []).length, 1,
    `pile-up after the second pass:\n${round2.slice(0, 900)}`);
  assert.ok(/報告區塊|report block/.test(r2.stdout + r2.stderr), 'the user is never told the old report was replaced');
  assert.ok(/print\(/.test(round2), round2.slice(0, 900));   // the body itself survived the strip
});

t('shebang.place and shebang.order put a header under the shebang, not above it', () => {
  // the unit behind the case below: the pipeline writes its header two ways - as text merged
  // into a string (src/driver.js) and as UTF-8 bytes concatenated in front of a latin1 body
  // buffer (deob.js). Both routes had the same bug, so both are pinned here.
  const sb = require('../src/shebang');
  const body = '#!/usr/bin/env lua\nprint(1)\n';
  assert.deepStrictEqual(sb.split(body), { line: '#!/usr/bin/env lua\n', rest: 'print(1)\n' });
  assert.strictEqual(sb.place('-- hdr\n', body), '#!/usr/bin/env lua\n-- hdr\nprint(1)\n');
  // no shebang: nothing moves, the header simply goes in front
  assert.strictEqual(sb.place('-- hdr\n', 'print(1)\n'), '-- hdr\nprint(1)\n');
  assert.deepStrictEqual(sb.split('print(1)\n'), { line: '', rest: 'print(1)\n' });
  // a shebang with no second line stays where it is - there is no line to keep in front of
  assert.deepStrictEqual(sb.split('#!/usr/bin/env lua'), { line: '', rest: '#!/usr/bin/env lua' });
  // the buffer route, which is the one that writes the delivered file
  const both = sb.order(Buffer.from('-- hdr\n', 'utf8'), Buffer.from(body, 'latin1'));
  assert.strictEqual(both.toString('utf8'), '#!/usr/bin/env lua\n-- hdr\nprint(1)\n');
  assert.strictEqual(sb.order(Buffer.from('h\n', 'utf8'), Buffer.from('b\n', 'utf8')).toString(), 'h\nb\n');
  // a body whose bytes are a shebang but which has no second line cannot be split
  assert.strictEqual(sb.order(Buffer.from('h\n'), Buffer.from('#!/x')).toString(), 'h\n#!/x');
  // a `#!` further down is text and must not be moved
  assert.strictEqual(sb.order(Buffer.from('h\n'), Buffer.from('# x\ny\n')).toString(), 'h\n# x\ny\n');
  // the script's own bytes are never re-encoded on the way through: 0xE9 stays 0xE9
  const latin = Buffer.from([0x23, 0x21, 0x2f, 0x78, 0x0a, 0x70, 0xe9, 0x0a]);
  const mixed = sb.order(Buffer.from('h\n', 'utf8'), latin);
  assert.deepStrictEqual(Array.from(mixed), [0x23, 0x21, 0x2f, 0x78, 0x0a, 0x68, 0x0a, 0x70, 0xe9, 0x0a]);
});

t('a shebang that ends in CR is split at its own break, not at the next LF', () => {
  // Lua and Luau end a physical line at a lone CR, so a CR-terminated script has a real second
  // line here. Splitting only at LF made that line part of the shebang: the header landed BELOW
  // `a=1`, the delivered file started `#!/x\ra=1\r-- hdr`, and the shebang - which the loaders
  // skip on line 1 only - became a `#` operator in the body. The LF and CRLF twins above are the
  // control; the bytes of the script's own break must come through unchanged.
  const sb = require('../src/shebang');
  const cr = '#!/usr/bin/env lua\rprint(1)\r';
  assert.deepStrictEqual(sb.split(cr), { line: '#!/usr/bin/env lua\r', rest: 'print(1)\r' });
  assert.strictEqual(sb.place('-- hdr\n', cr), '#!/usr/bin/env lua\r-- hdr\nprint(1)\r');
  const both = sb.order(Buffer.from('-- hdr\n', 'utf8'), Buffer.from(cr, 'latin1'));
  assert.strictEqual(both.toString('latin1'), '#!/usr/bin/env lua\r-- hdr\nprint(1)\r');
  // CRLF: the break is the pair, so the CR stays inside the shebang line it always belonged to
  const crlf = '#!/x\r\na=1\r\n';
  assert.deepStrictEqual(sb.split(crlf), { line: '#!/x\r\n', rest: 'a=1\r\n' });
  assert.strictEqual(sb.order(Buffer.from('h\n'), Buffer.from(crlf, 'latin1')).toString('latin1'),
    '#!/x\r\nh\na=1\r\n');
  // a CR that ends the file is still a line break, so the header goes on line 2 and the skipped
  // shebang stays alone on line 1 - which is what place() must produce for it to parse
  assert.deepStrictEqual(sb.split('#!/x\r'), { line: '#!/x\r', rest: '' });
  assert.strictEqual(sb.place('h\n', '#!/x\r'), '#!/x\rh\n');
  // and a lone CR in the buffer route must not be read as a byte to skip over
  assert.strictEqual(sb.order(Buffer.from('h\n'), Buffer.from('#!/x\ra=1\r')).toString('latin1'),
    '#!/x\rh\na=1\r');
});

t('no delivery writes a header beside a body without src/shebang.js', () => {
  // src/shebang.js is proven by the two cases around this one, but it only helps a delivered
  // file if every site that puts a header in front of a body actually calls it. The unit test
  // cannot see a site that went back to a plain concat, so the wiring is counted here: six
  // byte-route writes in deob.js (the engine route joined them in #185, so nothing in this file
  // composes a header as text any more), three text-route compositions in src/driver.js. A new
  // header route has to be added to this list on purpose, which is exactly the moment someone
  // should look at it.
  const files = [
    ['deob.js', { 'shebang.order(': 6, 'shebang.place(': 0 }],
    ['src/driver.js', { 'shebang.place(': 3 }],
  ];
  for (const [rel, want] of files) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    for (const [needle, count] of Object.entries(want)) {
      const got = src.split(needle).length - 1;
      assert.strictEqual(got, count, `${rel} has ${got} ${needle} calls, expected ${count}`);
    }
    // and none of them may be bypassed by a raw concat in the same file
    assert.strictEqual(src.includes('writeFileSync(final, Buffer.concat'), false,
      `${rel} writes a delivered file with a header concatenated by hand`);
  }
  // every trace header is composed through the module, never as a bare `header + body`
  const driver = fs.readFileSync(path.join(__dirname, '..', 'src/driver.js'), 'utf8');
  for (const line of driver.split('\n')) {
    if (!line.includes('trace.header(')) continue;
    assert.ok(line.includes('shebang.place('), `unrouted header: ${line.trim()}`);
  }
});

t('the --static-only route delivers a shebang input with its shebang still first', () => {
  // a second, independent delivery route: `--static-only` never runs the input and writes its
  // own UNRESOLVED header, so it reaches the file through a different line of code than the
  // route the case below exercises. One of the two going back to a plain concat has to show.
  const p = path.join(tmp, 'shebangstatic.lua');
  fs.writeFileSync(p, '#!/usr/bin/env lua\nlocal a = (1 + 2) print(a)\n');
  const r = run([p, '--static-only'], env);
  const delivered = path.join(tmp, 'deob_output', 'shebangstatic.out.lua');
  const out = fs.readFileSync(delivered, 'utf8');
  assert.ok(out.startsWith('#!/usr/bin/env lua\n'), JSON.stringify(out.slice(0, 80)));
  assert.ok(/-- Devirtualization status:/.test(out.split('\n')[1]), JSON.stringify(out.split('\n').slice(0, 3)));
  assert.ok(r.status === 0 || r.status === 2 || r.status === 3, r.stdout + r.stderr);
  const gate = path.join(__dirname, '..', 'bin', 'luau-ast.exe');
  if (fs.existsSync(gate)) {
    const g = spawnSync(gate, [delivered], { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(g.status, 0, 'the delivered file must still parse: ' + (g.stdout || '') + (g.stderr || ''));
  }
});

t('a file that ends inside a literal is delivered with that literal intact', () => {
  // a half-copied obfuscated script ends in the middle of a `[[` literal. The layout pass
  // appends a newline to everything it writes, and that newline landed INSIDE the open literal:
  // the token came back longer on the next read, the layout was not idempotent, and one more
  // byte was added to the user's file every single run.
  const p = path.join(tmp, 'truncated.lua');
  const body = 'local s = [[unclosed print(s)';
  fs.writeFileSync(p, body);
  const r = run([p, '--static-only'], env);
  assert.ok(r.status === 0 || r.status === 2 || r.status === 3, r.stdout + r.stderr);
  const delivered = path.join(tmp, 'deob_output', 'truncated.out.lua');
  const out = fs.readFileSync(delivered, 'latin1');
  assert.ok(out.endsWith(body), JSON.stringify(out.slice(-40)));
  assert.strictEqual(out[out.length - 1], ')', 'the last byte must still be the source\'s last byte');
  // running the result back through the tool must not add anything either
  const again = path.join(tmp, 'truncated2.lua');
  fs.writeFileSync(again, out);
  const r2 = run([again, '--static-only'], env);
  assert.ok(r2.status === 0 || r2.status === 2 || r2.status === 3, r2.stdout + r2.stderr);
  const out2 = fs.readFileSync(path.join(tmp, 'deob_output', 'truncated2.out.lua'), 'latin1');
  assert.strictEqual(out2[out2.length - 1], ')', JSON.stringify(out2.slice(-40)));
});

t('an engine that hands the file back keeps a shebang on line 1', () => {
  // the third delivery route: lifted text comes back from another program and goes out through
  // src/shebang.js's text route rather than the byte route. Real engines do pass a file through
  // nearly unchanged, so this is the case where the input's own first line is still the body.
  const echo = path.join(tmp, 'echo.js');
  fs.writeFileSync(echo, 'const fs=require("fs");fs.writeFileSync(process.argv[3],fs.readFileSync(process.argv[2],"utf8"))');
  const eng2 = path.join(tmp, 'engines_echo.json');
  fs.writeFileSync(eng2, JSON.stringify({ engines: [
    { name: 'echo', enabled: true, detect: ['ECHOMARK'],
      cmd: ['node', echo, '{input}', '{output}'] },
  ] }));
  const p = path.join(tmp, 'shebangecho.lua');
  fs.writeFileSync(p, '#!/usr/bin/env lua\n-- ECHOMARK\nlocal a = (1 + 2) print(a)\n');
  const r = run([p], { DEOB_ENGINES: eng2 });
  assert.ok(r.status === 0 || r.status === 3, r.stdout + r.stderr);
  const delivered = path.join(tmp, 'deob_output', 'shebangecho.out.lua');
  const out = fs.readFileSync(delivered, 'utf8');
  assert.ok(out.startsWith('#!/usr/bin/env lua\n'), JSON.stringify(out.slice(0, 80)));
  assert.ok(/-- Devirtualization status:/.test(out.split('\n')[1]), JSON.stringify(out.split('\n').slice(0, 3)));
  assert.ok(/-- ECHOMARK/.test(out), 'the body itself went missing');
  const gate = path.join(__dirname, '..', 'bin', 'luau-ast.exe');
  if (fs.existsSync(gate)) {
    const g = spawnSync(gate, [delivered], { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(g.status, 0, 'the delivered file must still parse: ' + (g.stdout || '') + (g.stderr || ''));
  }
});

t('a shebang input keeps its shebang as the delivered first line', () => {
  // `#!/usr/bin/env lua` is only skipped while it is line 1. With the tool's own header written
  // above it, those bytes become a `#` operator followed by an illegal `!`, so the file that
  // reaches the Desktop no longer parses - and an input that parsed looks like the tool broke it.
  const p2 = path.join(tmp, 'shebangcase.lua');
  fs.writeFileSync(p2, '#!/usr/bin/env lua\nlocal a = (1 + 2) print(a)\n');
  const r = run([p2], env);
  assert.ok(r.status === 0 || r.status === 3, r.stdout + r.stderr);
  const delivered = path.join(tmp, 'deob_output', 'shebangcase.out.lua');
  const out = fs.readFileSync(delivered, 'utf8');
  assert.ok(out.startsWith('#!/usr/bin/env lua\n'), JSON.stringify(out.slice(0, 60)));
  assert.ok(/^-- Devirtualization status:/.test(out.split('\n')[1]), JSON.stringify(out.split('\n').slice(0, 3)));
  // the dropped file keeps its own bytes: the pipeline never writes back over an input
  assert.ok(fs.readFileSync(p2, 'utf8').startsWith('#!/usr/bin/env lua\n'));
  const gate = path.join(__dirname, '..', 'bin', 'luau-ast.exe');
  if (fs.existsSync(gate)) {
    const g = spawnSync(gate, [delivered], { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(g.status, 0, 'the delivered file must still parse: ' + (g.stdout || '') + (g.stderr || ''));
  }
});

t('the layout line only claims what the delivered bytes show', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_layclaim_'));
  // (1) the layout engaged and won: the claim is allowed, and the count is the number of
  // lines the rewrite actually changed rather than the length of the output
  const tight = path.join(dir, 'tight.lua');
  fs.writeFileSync(tight, 'local a=1 local b=2 print(a + b)\n');
  const o1 = path.join(dir, 'laid.lua');
  const r1 = runCore([tight, '--static-only', '--lang', 'en', '-o', o1], {});
  const text1 = fs.readFileSync(o1, 'utf8');
  assert.ok(/^local a = 1$/m.test(text1) && /^print\(a \+ b\)$/m.test(text1), text1);
  assert.ok(/layout: rewrote \d+ line/.test(r1.stderr), r1.stderr);
  assert.ok(!/NOT delivered/.test(r1.stderr), r1.stderr);
  // the number has to be the count of lines the rewrite CHANGED, not the length of the
  // output: the old message said "re-indented 4 lines" about a 3-line file it left alone
  const said = +(/layout: rewrote (\d+) line/.exec(r1.stderr) || [])[1];
  const src = fs.readFileSync(tight, 'utf8');
  const laid = require('../src/luafmt').format(src);
  assert.ok(text1.endsWith(laid), 'the claim is only allowed when these bytes ARE the layout: ' + text1.slice(-80));
  const srcLines = src.split('\n');
  assert.strictEqual(said, laid.split('\n').filter((l, i) => l !== srcLines[i]).length, r1.stderr);
  // (2) the layout lost: a file ending inside a literal is not parseable, so the gate hands
  // back the unformatted text. The old code had already printed "re-indented" by then and
  // the log described bytes the user never got.
  const trunc = path.join(dir, 'trunc.lua');
  fs.writeFileSync(trunc, 'local a=1 local s = [[unclosed');
  const o2 = path.join(dir, 'notlaid.lua');
  const r2 = runCore([trunc, '--static-only', '--lang', 'en', '-o', o2], {});
  const text2 = fs.readFileSync(o2, 'utf8');
  assert.ok(text2.includes('local a=1 local s = [[unclosed'), 'the unformatted body must be what ships: ' + text2.slice(-80));
  assert.ok(!/^local a = 1$/m.test(text2), 'the refused layout must NOT be in the file');
  assert.ok(/layout NOT delivered/.test(r2.stderr), r2.stderr);
  assert.ok(!/layout: rewrote/.test(r2.stderr), r2.stderr);
  // (3) and the same truncated file on a machine WITHOUT bin/luau-ast, where the gate cannot
  // refuse anything: here the layout is really delivered, so the byte that used to be appended
  // inside the open literal would reach the user. This is the route that proves src/luafmt.js
  // suppresses that newline rather than being backstopped by the parse gate.
  const o3 = path.join(dir, 'nover.lua');
  const r3 = runCore([trunc, '--static-only', '--lang', 'en', '-o', o3],
                     { DEOB_LUAU_AST_EXE: path.join(dir, 'absent_luau_ast.exe') });
  const text3 = fs.readFileSync(o3, 'utf8');
  assert.ok(/layout: rewrote/.test(r3.stderr) && /no Luau verifier/.test(r3.stderr), r3.stderr);
  assert.ok(/^local a = 1$/m.test(text3), 'this route does deliver the layout: ' + text3.slice(-80));
  assert.ok(text3.endsWith('local s = [[unclosed'), 'nothing may be appended inside the open literal: ' + JSON.stringify(text3.slice(-40)));
  // (4) one claim per layout pass, not one claim per gate: two files in the same process,
  // the first laid out and the second already laid out. A claim the previous file did not
  // consume would be announced again by this file's gate, crediting a reformat that never
  // happened to a file nobody touched.
  const already = path.join(dir, 'already.lua');
  fs.writeFileSync(already, 'local a = 1\nlocal b = 2\nprint(a + b)\n');
  const r4 = runCore([tight, already, '--static-only', '--lang', 'en'], {});
  const claims = (r4.stderr.match(/layout: rewrote/g) || []).length;
  assert.strictEqual(claims, 1, 'exactly one layout claim for two files: ' + r4.stderr);
});

t('the layout count is the script\'s own line count, not one per output line', () => {
  // deob.js counted the lines it claimed to have rewritten by comparing `text.split('\n')` with
  // `out.split('\n')`. A script whose lines end at a lone CR is ONE element to that split, so
  // every line of the output differed from `undefined` and the log reported the whole file as
  // rewritten when one line of code had changed. The LF twin of the same three lines is the
  // control: both must say the same thing, because the same thing happened in both files.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_crcount_'));
  const cr = path.join(dir, 'cr.lua');
  fs.writeFileSync(cr, 'local a = 1\rlocal b = 2\rprint(a+b)\r');
  const o1 = path.join(dir, 'c1.lua');
  const r1 = runCore([cr, '--static-only', '--lang', 'en', '-o', o1], {});
  const m1 = /layout: rewrote (\d+) line/.exec(r1.stderr);
  assert.ok(m1, r1.stderr);
  assert.strictEqual(Number(m1[1]), 1, 'only print(a+b) changed content: ' + r1.stderr);
  const lf = path.join(dir, 'lf.lua');
  fs.writeFileSync(lf, 'local a = 1\nlocal b = 2\nprint(a+b)\n');
  const o2 = path.join(dir, 'c2.lua');
  const r2 = runCore([lf, '--static-only', '--lang', 'en', '-o', o2], {});
  const m2 = /layout: rewrote (\d+) line/.exec(r2.stderr);
  assert.ok(m2, r2.stderr);
  assert.strictEqual(Number(m2[1]), 1, r2.stderr);
});

t('--static-only says what the cleanup pass changed, and says nothing when it changed nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_cleanclaim_'));
  // (1) edits that reach the user must be named, in the log AND in the delivered header:
  // this route used to fold constants and delete dead branches in total silence, so a
  // forwarded log could not explain why the file differs from the script it was given
  const f1 = path.join(dir, 'fold.lua');
  fs.writeFileSync(f1, 'local x = 5 - (2 + 3) if true then print(x) end\n');
  const o1 = path.join(dir, 'f1.lua');
  const r1 = runCore([f1, '--static-only', '--lang', 'en', '-o', o1], {});
  assert.ok(/AST cleanup: [1-9][0-9]* constants folded/.test(r1.stderr), r1.stderr);
  const t1 = fs.readFileSync(o1, 'utf8');
  assert.ok(!/2 \+ 3/.test(t1) && !/if true then/.test(t1), t1);
  assert.ok(/astclean/.test(t1), 'the header must name the pass that edited the file: ' + t1.slice(0, 600));
  // (2) a file with nothing to fold may not be credited a cleanup anywhere
  const f2 = path.join(dir, 'plain.lua');
  fs.writeFileSync(f2, 'local a = b + c print(a)\n');
  const o2 = path.join(dir, 'f2.lua');
  const r2 = runCore([f2, '--static-only', '--lang', 'en', '-o', o2], {});
  assert.ok(!/AST cleanup:/.test(r2.stderr), r2.stderr);
  assert.ok(!/astclean/.test(fs.readFileSync(o2, 'utf8')), 'a pass that did nothing must not be claimed');
  // (3) edits the parse gate hands back never reach the user, so they must not be claimed
  // either - the same rule as (2), reached from the other side
  const f3 = path.join(dir, 'broken.lua');
  fs.writeFileSync(f3, 'local x = 5 - (2 + 3) local s = "abc');
  const o3 = path.join(dir, 'f3.lua');
  const r3 = runCore([f3, '--static-only', '--lang', 'en', '-o', o3], {});
  const t3 = fs.readFileSync(o3, 'utf8');
  assert.ok(t3.includes('local x = 5 - (2 + 3) local s = "abc'), 'the gate hands back the input: ' + t3.slice(-80));
  assert.ok(!/AST cleanup:/.test(r3.stderr), r3.stderr);
  assert.ok(!/astclean/.test(t3), t3.slice(0, 700));
});

// The leg above reaches "the gate refused it" by handing Luau text the parser rejects. This
// reaches it from the other side: a verifier that refuses *everything*, so the static route's
// own cleanup is definitely not what ships. Without `v.cleanupDelivered` the header credited
// `astclean` from the pass's own counters, while the file the user receives still says
// `5 - (2 + 3)` - a comment describing an edit that is not in it.
t('a cleanup every candidate was refused over is not credited in the header', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_refclaim_'));
  const f = path.join(dir, 'fold.lua');
  fs.writeFileSync(f, 'local x = 5 - (2 + 3)\nprint(x)\n');
  const o = path.join(dir, 'out.lua');
  // node itself as the parse gate: every candidate is a JavaScript syntax error, so the
  // gate runs, says no to all of them, and hands back the untouched input.
  const r = runCore([f, '--static-only', '--lang', 'en', '-o', o], { DEOB_LUAU_AST_EXE: process.execPath });
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(text.includes('local x = 5 - (2 + 3)'), 'the refused cleanup must not be in the file: ' + text.slice(-200));
  assert.ok(!/AST cleanup:/.test(r.stderr), r.stderr);
  assert.ok(!/astclean/.test(text), 'the header may not credit a pass whose bytes were refused: ' + text.slice(0, 700));
});

// One claim per cleanup pass, not one per gate: the batch runs files in the same process, and
// the parked record has to be consumed even when the file that parked it already announced.
// The second file below is the first file's own cleaned output, byte for byte, so it has
// nothing to fold and parks nothing - if the previous record survived, this file's gate would
// match it and announce the *other* file's counts.
t('a cleanup claim belongs to the file that made it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_claimown_'));
  const foldable = path.join(dir, 'one.lua');
  fs.writeFileSync(foldable, 'local x = 5 - (2 + 3)\nprint(x)\n');
  const already = path.join(dir, 'two.lua');
  fs.writeFileSync(already, 'local x = 5 - 5\nprint(x)\n');
  const r = runCore([foldable, already, '--static-only', '--lang', 'en'], {});
  const claims = (r.stderr.match(/AST cleanup:/g) || []).length;
  assert.strictEqual(claims, 1, 'exactly one cleanup claim for two files: ' + r.stderr);
});

// The engine branch printed 「AST 清理: N ...」 the moment the cleanup pass ran, and the parse
// gate chose the bytes afterwards. When Luau refuses the cleaned text (an engine that hands
// back Lua 5.2 `goto`, which Luau never took) the gate keeps the engine's own text, so the
// log credited edits the delivered file does not contain. Same pairing as the layout line: the
// claim is parked and only settle() says it out loud, against the candidate that won.
t('a cleanup the parse gate took back is not claimed', () => {
  const astExe = path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'luau-ast.exe' : 'luau-ast');
  if (!fs.existsSync(astExe)) return; // only a parser can refuse a candidate
  const mk = (name, emitted) => {
    const w = path.join(tmp, 'claim_' + name + '.js');
    fs.writeFileSync(w, 'require("fs").writeFileSync(process.argv[3],' + JSON.stringify(emitted) + ')');
    const e = path.join(tmp, 'claim_' + name + '.json');
    fs.writeFileSync(e, JSON.stringify({ engines: [
      { name, enabled: true, detect: [name.toUpperCase() + 'MARK'], cmd: ['node', w, '{input}', '{output}'] },
    ] }));
    const inp = path.join(tmp, 'claim_' + name + '.lua');
    fs.writeFileSync(inp, '-- ' + name.toUpperCase() + 'MARK\nprint(1)');
    return { e, inp };
  };
  // (1) refused: astclean folds the arithmetic, Luau rejects the `goto`, the gate ships the
  // engine's own text - so neither the fold nor the count may be announced
  const rej = mk('rejected', 'local x = 5 - (2+3) goto l ::l:: print(x)');
  const r1 = run([rej.inp, '--lang', 'en'], { DEOB_ENGINES: rej.e });
  const text1 = fs.readFileSync(path.join(tmp, 'deob_output', 'claim_rejected.out.lua'), 'utf8');
  assert.ok(/cannot parse even the uncleaned text/.test(text1), text1.slice(0, 700));
  assert.ok(text1.includes('local x = 5 - (2+3)'), 'the uncleaned engine text is what ships: ' + text1.slice(-200));
  assert.ok(!/5 - 5/.test(text1), 'a fold the gate refused must not be in the file either');
  assert.ok(!/AST cleanup:/.test(r1.stdout + r1.stderr), r1.stdout + r1.stderr);
  // (2) delivered: the identical fold on text Luau accepts is both claimed and really in the
  // file, so (1) cannot be satisfied by a rule that simply never claims
  const good = mk('accepted', 'local x = 5 - (2+3) print(x)');
  const r2 = run([good.inp, '--lang', 'en'], { DEOB_ENGINES: good.e });
  const text2 = fs.readFileSync(path.join(tmp, 'deob_output', 'claim_accepted.out.lua'), 'utf8');
  assert.ok(/AST cleanup: 1 constants folded/.test(r2.stdout + r2.stderr), r2.stdout + r2.stderr);
  assert.ok(/5 - 5/.test(text2) && !/\(2\+3\)/.test(text2), text2.slice(-200));
});

// ---- the two header notes have to reach the file the user opens ------------------------------
// alias.test.js proves what src/alias.js *reports*; none of it goes through an entry point, so a
// `ladderNote(text)` line missing from a header array - or one of the four routes never calling
// it - left this suite green while the delivered file said nothing. These cases drop a carrier
// mirror through the real routes and read the delivered bytes.
const LADDER_SRC = 'local b, f b=string.char b={[0b10]=0b11,[0b11]=b}b[1]=b '
  + 'f=bit32.band f={[0b10]=0b11,[0b11]=f}f[1]=f print(b(65), f(3))\n';

t('a delivered file names the MoonVeil binding sites it read', () => {
  const w = path.join(tmp, 'ladder_engine.js');
  fs.writeFileSync(w, 'require("fs").writeFileSync(process.argv[3],require("fs").readFileSync(process.argv[2],"utf8"))');
  const e = path.join(tmp, 'ladder_engines.json');
  fs.writeFileSync(e, JSON.stringify({ engines: [
    { name: 'ladder', enabled: true, detect: ['LADDERMARK'], cmd: ['node', w, '{input}', '{output}'] },
  ] }));
  const inp = path.join(tmp, 'ladder_input.lua');
  fs.writeFileSync(inp, '-- LADDERMARK\n' + LADDER_SRC);
  const r = run([inp, '--lang', 'en'], { DEOB_ENGINES: e });
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'ladder_input.out.lua'), 'utf8');
  assert.ok(/MoonVeil binding sites: 2 of the 2/.test(out), 'header: ' + out.slice(0, 600));
  assert.ok(/\[\*\] MoonVeil binding sites read: 2 of 2/.test(r.stdout + r.stderr), r.stdout + r.stderr);
  // and the claims are the libraries, not a bare count - the reader has to see what was recovered
  assert.ok(/bit32\.band/.test(out) && /string\.char/.test(out), out.slice(0, 600));
});

t('--static-only reads the same binding sites from the input itself', () => {
  const f = path.join(tmp, 'ladder_static.lua');
  fs.writeFileSync(f, LADDER_SRC);
  const out = path.join(tmp, 'ladder_static.out.lua');
  const r = runCore([f, '--static-only', '--lang', 'en', '-o', out], {});
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(/MoonVeil binding sites: 2 of the 2/.test(text),
    r.stdout + '|' + text.slice(0, 600));
});

t('every header route that offers the alias note offers the binding-site note', () => {
  // the two notes answer the same question about the same bytes on four different routes, so they
  // are wired in pairs. This pins the pairing where the two end-to-end cases above cannot reach
  // (the static-decoder and trace-failed headers); those two routes are only proven present here,
  // not proven to engage - the honest split is recorded in Documentation.
  const src = fs.readFileSync(path.join(__dirname, '..', 'deob.js'), 'utf8');
  const calls = (name) => (src.match(new RegExp(name + '\\(', 'g')) || []).length;
  assert.ok(calls('aliasNote') >= 5, 'aliasNote is called at all: ' + calls('aliasNote'));
  assert.strictEqual(calls('ladderNote'), calls('aliasNote'),
    `aliasNote ${calls('aliasNote')} vs ladderNote ${calls('ladderNote')}`);
});

t('the pass-through header claims only the layout the delivered bytes show', () => {
  // This route has two outcomes and used to print one sentence for both. When the parse gate
  // refuses the re-indented text the file the user receives IS their input, byte for byte, and
  // the header still said "the layout was tidied" - the line directly above it in the console
  // said the opposite in the same run. The two messages are picked by what the bytes are.
  const msgs = require('../src/i18n').rawMessages('en');
  for (const k of ['hdrAlreadyClean', 'hdrAlreadyCleanAsIs', 'hdrEmptyFile']) {
    assert.ok(typeof msgs[k] === 'string' && msgs[k].length > 40, `en message ${k} is missing: ${msgs[k]}`);
  }
  assert.ok(msgs.hdrAlreadyClean !== msgs.hdrAlreadyCleanAsIs, 'the two claims must say different things');
  // the property the two sentences exist for, phrased about the file rather than about the words:
  // a claim about bytes that were never touched may not mention tidying at all.
  const claim = (t) => (t.split('\n').filter((l) => /^-- no protection/.test(l))[0] || '(no claim)');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_asiclaim_'));
  const gate = path.join(__dirname, '..', 'bin', 'luau-ast.exe');
  const mk = (name, text) => { const p = path.join(d, name); fs.writeFileSync(p, text, 'latin1'); return p; };
  if (fs.existsSync(gate)) {
    // ends inside an open literal: the layout cannot be delivered, so the as-is sentence is
    // the only true one.
    const bad = mk('refused.lua', 'local a=1 local s = [[unclosed');
    const o = path.join(d, 'refused.out.lua');
    const r = runCore([bad, '--lang', 'en', '-o', o], {});
    const text = fs.readFileSync(o, 'latin1');
    assert.ok(/^local a=1 local s = \[\[unclosed/m.test(text), 'the unformatted body must be what ships: ' + text.slice(-80));
    assert.ok(!/^local a = 1$/m.test(text), 'the refused layout must NOT be in the file: ' + text.slice(-80));
    assert.ok(/layout NOT delivered/.test(r.stderr), r.stderr);
    assert.ok(text.includes(msgs.hdrAlreadyCleanAsIs), 'the header must say nothing changed: ' + claim(text));
    assert.ok(!text.includes(msgs.hdrAlreadyClean), 'the tidied-layout sentence may not survive a refused layout');
    assert.ok(!/tidied/.test(claim(text)), 'a refused layout may not be described as tidied: ' + claim(text));
  } else console.log('skip the refused-layout half (no bin/luau-ast to refuse with)');
  // the other half, on a machine with no verifier: the gate cannot refuse, the layout really is
  // delivered, and now the tidied sentence is the true one and the as-is sentence is the lie.
  const good = mk('laid.lua', 'local a=1 local b=2 print(a + b)\n');
  const o2 = path.join(d, 'laid.out.lua');
  const r2 = runCore([good, '--lang', 'en', '-o', o2], { DEOB_LUAU_AST_EXE: path.join(d, 'absent_luau_ast.exe') });
  const text2 = fs.readFileSync(o2, 'latin1');
  assert.ok(/^local a = 1$/m.test(text2) && /layout: rewrote/.test(r2.stderr), text2 + '|' + r2.stderr);
  assert.ok(text2.includes(msgs.hdrAlreadyClean), 'the layout that shipped may be claimed: ' + claim(text2));
  assert.ok(!text2.includes(msgs.hdrAlreadyCleanAsIs), 'nothing changed is false here');
  assert.ok(/tidied/.test(claim(text2)), 'a layout that reached the file has to be named: ' + claim(text2));
  // and the third outcome: the layout ran, found nothing to change, and the bytes are the input
  // again. `the layout was tidied` would describe an edit this file never got.
  const still = mk('still.lua', 'local a = 1\nlocal b = 2\nprint(a + b)\n');
  const o3 = path.join(d, 'still.out.lua');
  const r3 = runCore([still, '--lang', 'en', '-o', o3], { DEOB_LUAU_AST_EXE: path.join(d, 'absent_luau_ast.exe') });
  const text3 = fs.readFileSync(o3, 'latin1');
  assert.ok(!/layout: rewrote/.test(r3.stderr), 'no edit, so no edit may be announced: ' + r3.stderr);
  assert.ok(text3.endsWith('local a = 1\nlocal b = 2\nprint(a + b)\n'), 'the body must be the input: ' + JSON.stringify(text3.slice(-60)));
  assert.ok(text3.includes(msgs.hdrAlreadyCleanAsIs), 'an untouched file is an untouched file: ' + claim(text3));
  assert.ok(!text3.includes(msgs.hdrAlreadyClean), 'no tidying happened, so no tidying may be claimed');
  assert.ok(!/tidied/.test(claim(text3)), 'the same for a file the layout left alone: ' + claim(text3));
});

t('every log line the pass-through route prints is a line of its own', () => {
  // `write(a ? b : c + '\n')` binds the newline to the false branch, so on this route the first
  // line a drag-and-drop user reads ran straight into the second one:
  // `...nothing is run[*] pass-through route: ...`
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_asinl_'));
  const f = path.join(d, 'plain.lua');
  fs.writeFileSync(f, 'local a=1 local b=2 print(a + b)\n');
  const r = runCore([f, '--lang', 'en', '-o', path.join(d, 'plain.out.lua')], {});
  const lines = String(r.stderr).split(/\r?\n/);
  const glued = lines.filter((l) => /\]\[\*\]|\]\[\+\]|\]\[!\]/.test(l));
  assert.deepStrictEqual(glued, [], r.stderr);
  assert.ok(lines.some((l) => /^\[\*\] no protection detected/.test(l)), r.stderr);
  assert.ok(lines.some((l) => /^\[\*\] pass-through route/.test(l)), r.stderr);
});

// Bug 198, measured 2026-10-09: an artifact this folder's own [11] menu had just produced came
// back from the pass-through route under `-- Devirtualization status: FULLY_RESOLVED` and
// 「沒有偵測到任何保護」, while the third line of the file itself read
// `-- Obscura [6808c64474781681]` and the Python dispatcher two directories away named the same
// brand off the same signatures.json. The route may not state the absence of something the
// shared table can name - and, to keep that from becoming a rule that fires on ordinary code,
// the naming claim is restricted to what a protector writes about itself: a `banner` row inside
// the opening comment block.
t('a shell named in the opening comment is never delivered as an unprotected file', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_brand_'));
  const mk = (name, text) => { const p = path.join(d, name); fs.writeFileSync(p, text); return p; };
  const shell = mk('shell.lua',
    '--!nocheck\n--!nolint\n-- Obscura [6808c64474781681]\nlocal a = 1\nprint(a)\n');
  const o = path.join(d, 'shell.out.lua');
  const r = runCore([shell, '--lang', 'en', '-o', o], {});
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/^-- Devirtualization status: UNRESOLVED/m.test(text),
    `a named shell has not been restored:\n${text.slice(0, 500)}`);
  assert.ok(!/FULLY_RESOLVED/.test(text), text.slice(0, 500));
  assert.ok(!/no protection was detected/.test(text), 'the route may not deny what it just named');
  assert.ok(/named by the 'obscura' row/.test(text), text.split('\n').slice(0, 8).join('\n'));
  // the bytes are still untouched - naming a brand is no reason to run a stranger's script
  assert.ok(/\n-- Obscura \[6808c64474781681\]\n/.test(text), text.slice(0, 500));
  assert.ok(/local a = 1/.test(text) && !/error\(/.test(text), text.slice(-300));
  assert.ok(/names this file as 'obscura'/.test(r.stderr), r.stderr);
  // the route line has to carry the reason too: the console line above it says the same words, so
  // without this anchor a run that printed the brand once and still took the plain route passes.
  assert.ok(/^\[\*\] pass-through route:.*obscura/m.test(r.stderr), r.stderr);
  assert.ok(!/\[\*\] no protection detected/.test(r.stderr), r.stderr);
  const det = runCore([shell, '--detect'], {});
  assert.ok(/\tobscura\t/.test(det.stdout), det.stdout);
});

t('a brand row on a code line, in the body, or in our own header is not a claim', () => {
  // The false-positive classes the narrowing exists for. Three are measured in this folder's own
  // corpus: sample/BloxFruit.lua (a readable 191 KB game script whose only mark is a
  // `LPH_CRASH()` call on line 39), a vendored test fixture whose seventh line is
  // `print(greet("77fuscator"))`, and a restored file that carries our own
  // `-- engine: luaobfuscator_ferib` report line. Three more pin the ways the claim could still
  // overshoot: a `token`-class row (a body *shape* says what a script resembles, not who packed it,
  // so it may not name a file even from inside a comment), one of our report lines that survives
  // the read-time strip because the author's own comment broke the block first (src/ownreport.js
  // only removes a block that starts with the status line and stops at the first line it does not
  // recognise), a banner line below the window the routing scanners read (`src/signatures.json`
  // scan.banner_bytes), and a script whose line breaks are lone CRs - there the opening comment
  // runs to the first line of code, and without a CR-aware splitter the whole file reads as that
  // comment (the #189 bug class).
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_brandneg_'));
  const bannerBytes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'signatures.json'), 'utf8')).scan.banner_bytes;
  const farHeader = '-- filler header line, nothing a protector wrote here\n'.repeat(90);
  const far = farHeader + '-- protected with 77fuscator past the banner window\nlocal x = 1\nprint(x)\n';
  assert.ok(far.indexOf('77fuscator') > bannerBytes,
    `the fixture has to put its banner line outside the ${bannerBytes}-byte window`);
  const cases = {
    residue: '-- a readable script\nlocal f = {}\n\n\n\n\n\nf.LPH_CRASH = 1\nprint(f)\n',
    string: 'local message = "hello"\nprint(message .. "77fuscator")\nprint("LuaObfuscator.com")\n',
    own: '-- Devirtualization status: FULLY_RESOLVED\n-- engine: luaobfuscator_ferib\nprint(1)\n',
    ownMid: '-- Devirtualization status: FULLY_RESOLVED\n-- a comment only the author wrote\n'
      + '-- engine: luaobfuscator_ferib\nprint(1)\n',
    token: '-- the LPH_CRASH macro is never called in this script\nlocal x = 1\nprint(x)\n',
    far,
    cr: '-- a readable script\rprint("77fuscator")\r',
  };
  for (const [name, src] of Object.entries(cases)) {
    const f = path.join(d, name + '.lua');
    fs.writeFileSync(f, src);
    const o = path.join(d, name + '.out.lua');
    const r = runCore([f, '--lang', 'en', '-o', o], {});
    const text = fs.readFileSync(o, 'utf8');
    assert.ok(/no protection was detected/.test(text), `${name}: ${text.slice(0, 400)}\n${r.stderr}`);
    assert.ok(!/named by the/.test(text), `${name} must not be credited a protector`);
    assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(text), name + ': ' + text.slice(0, 300));
    const det = runCore([f, '--detect'], {});
    assert.ok(/\tno protection detected\t/.test(det.stdout), name + ': ' + det.stdout);
  }
});

t('a brand the detector names but has no engine here: its trace is not reported as restored (#249)', () => {
  // Measured on the user's own wallyv3 log: the detector read the banner, printed
  // `PSU Obfuscator v… (no engine for this one, behaviour trace only)` and confidence 0.00, so
  // neither of the two existing trace guards could fire - one needs confidence > 0, the other a
  // known feature fingerprint - and the behaviour trace was delivered as FULLY_RESOLVED. The
  // gate now reads the detector's own capability sentence, so the console line and the header
  // cannot drift apart.
  const d = path.join(tmp, 'noeng249');
  fs.mkdirSync(d, { recursive: true });
  const e = path.join(d, 'engines.json');
  fs.writeFileSync(e, JSON.stringify({ engines: [] }));
  const inp = path.join(d, 'brand.lua');
  // The shape measured in the user's own wallyv3.lua: the banner is a STRING on line 1 and its
  // brand name is followed by ` | <url>`. Written that way the detector's banner rule named it
  // while the fingerprint's bare-name rule (it wants a newline, `[`, `(` or end of text) called
  // the file unknown, so the run had confidence 0.00, no known feature fingerprint and neither of
  // the two older trace guards able to fire - and the behaviour trace went out as
  // FULLY_RESOLVED. #250 closed that split reading of one line; the guard itself reads the
  // detector's own capability sentence, so it holds whichever of the two readers names the brand.
  // The 201 junk-arithmetic fragments are the file's non-soft protection feature (a script with
  // none takes the pass-through route and is never traced), exactly as in that file.
  const junk = Array.from({ length: 201 }, (_, i) => `local v${i} = (${i} + ${i + 519})`).join('\n');
  fs.writeFileSync(inp, 'local U = "This file was obfuscated using PSU Obfuscator 4.0.A | https://obfuscator.invalid/"\n'
    + junk + '\nprint(U)\n');
  const o = path.join(d, 'brand.out.lua');
  const r = runCore([inp, '--lang', 'en', '-o', o], { DEOB_ENGINES: e });
  const text = fs.readFileSync(o, 'utf8');
  // Either capability sentence proves the same thing: the detector's own label (before #250 made
  // the two readers agree, this shape could only ever print that one) or the plan line that says
  // the brand is recognised while no engine or static decoder for it exists here.
  assert.ok(/no engine for this one|no engine or static decoder for it/.test(r.stderr),
    'the console has to name the gap: ' + r.stderr.slice(0, 600));
  assert.ok(/^-- Devirtualization status: TRACE_ONLY/m.test(text), text.slice(0, 700) + '\n' + r.stderr.slice(-600));
  assert.ok(!/FULLY_RESOLVED/.test(text), text.slice(0, 300));
  assert.ok(/never devirtualized - no lifter ran on it/.test(text), text.split('\n').slice(0, 10).join('\n'));
  assert.ok(/\bprint\b/.test(text), 'the trace body is still delivered: ' + text.slice(-300));
});

t('a file whose only protection shape is its size and line count: its trace is not restored either (#283)', () => {
  // Measured 2026-10-13 in the big-file stress run: an 8 MB script on two lines, written by
  // hand and protected by nothing, went out as 72 bytes reading `print(191351)` under
  // `-- Devirtualization status: FULLY_RESOLVED`. The two older demotions could not fire on it
  // - the detector prints confidence 0.00 for a file it has no name for, and `fp.known` is
  // false - while `minified` (>100000 bytes on <=5 lines) is a non-soft feature, so the file is
  // not a pass-through and the generic runner executes it. The runner only ever executes: the
  // claim now comes from the runner itself, so it cannot depend on which of the caller's four
  // reasons happens to be true.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_min283_'));
  const stmts = [];
  for (let i = 0; i < 4000; i++) stmts.push(`t[${i}] = string.char(97 + (${i} % 26));`);
  const src = `do local t = {} ${stmts.join(' ')} print(#t) end\n`;
  assert.ok(src.length > 100000, `fixture has to clear the minified threshold: ${src.length}`);
  const inp = path.join(d, 'mini.lua');
  fs.writeFileSync(inp, src, 'utf8');
  const o = path.join(d, 'mini.out.lua');
  const r = runCore([inp, '--lang', 'en', '-o', o], {});
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/\[\*\] tracing /.test(r.stderr),
    'this has to be the generic trace route: ' + r.stderr.slice(0, 600));
  assert.ok(/^-- Devirtualization status: TRACE_ONLY/m.test(text),
    text.slice(0, 700) + '\n' + r.stderr.slice(-600));
  assert.ok(!/FULLY_RESOLVED/.test(text), text.slice(0, 300));
  assert.ok(/never devirtualized - no lifter ran on it/.test(text),
    text.split('\n').slice(0, 10).join('\n'));
  // the trace is still delivered - only the claim changed - and the input is untouched
  assert.ok(/print\(/.test(text), text.slice(-300));
  assert.ok(fs.readFileSync(inp, 'utf8') === src, 'the user file must not be rewritten');
});

t('the brand sentence reports what this machine really has (#256)', () => {
  // `no engine for this one` was the whole announcement while the engine was unbuilt. Once a
  // row can be present or absent on the user's own disk it has to be re-derived from the disk
  // every time, or the same build tells two people opposite things about the same file - and
  // the trace demotion in deob.js keys off this exact sentence.
  const { brandCapability, NO_ENGINE_HERE } = require('../src/detect');
  const keep = process.env.DEOB_EXTERNAL;
  const ext = path.join(tmp, 'capability_ext');
  process.env.DEOB_EXTERNAL = ext;
  assert.strictEqual(brandCapability('PSU Obfuscator 4.0.A'), NO_ENGINE_HERE,
    'nothing is installed under a path that does not exist');
  const cli = path.join(ext, 'PSU-Deobfuscator', 'src', 'cli.js');
  const dep = path.join(ext, 'PSU-Deobfuscator', 'node_modules', 'luaparse', 'package.json');
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, '// the user put it here');
  fs.mkdirSync(path.dirname(dep), { recursive: true }); fs.writeFileSync(dep, '{}');
  assert.strictEqual(brandCapability('PSU Obfuscator 4.0.A'),
                     'engine for this one installed: --engine psu_deobf');
  // a folder that was copied but never npm-installed is the failure mode this engine has;
  // half-present has to read as absent, or the sentence promises a run that dies at import
  fs.unlinkSync(dep);
  assert.strictEqual(brandCapability('PSU Obfuscator 4.0.A'), NO_ENGINE_HERE);
  if (keep === undefined) delete process.env.DEOB_EXTERNAL; else process.env.DEOB_EXTERNAL = keep;
});

t('--detect answers with that same sentence, on the line the user reads (#256)', () => {
  // The unit above proves the function; this proves the wiring. `--detect` is how a person
  // checks what a build can do to their file before running it, and the demotion in deob.js
  // reads the label this line prints - so the two must be the same string, not two copies.
  const d = path.join(tmp, 'caps256');
  fs.mkdirSync(d, { recursive: true });
  const inp = path.join(d, 'brand.lua');
  fs.writeFileSync(inp, 'local U = "This file was obfuscated using PSU Obfuscator 4.0.A | https://obfuscator.invalid/"\nprint(U)\n');
  const ext = path.join(d, 'external');
  const cli = path.join(ext, 'PSU-Deobfuscator', 'src', 'cli.js');
  const dep = path.join(ext, 'PSU-Deobfuscator', 'node_modules', 'luaparse', 'package.json');
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, '// placed');
  fs.mkdirSync(path.dirname(dep), { recursive: true }); fs.writeFileSync(dep, '{}');
  const absent = runCore([inp, '--lang', 'en', '--detect'], { DEOB_ENGINES: '' });
  const here = runCore([inp, '--lang', 'en', '--detect'], { DEOB_ENGINES: '', DEOB_EXTERNAL: ext });
  assert.ok(/no engine for this one/.test(absent.stdout), absent.stdout);
  assert.ok(!/no engine for this one/.test(here.stdout), here.stdout);
  assert.ok(/engine for this one installed: --engine psu_deobf/.test(here.stdout), here.stdout);
  fs.unlinkSync(dep);
  const half = runCore([inp, '--lang', 'en', '--detect'], { DEOB_ENGINES: '', DEOB_EXTERNAL: ext });
  assert.ok(/no engine for this one/.test(half.stdout), half.stdout);
});

t('an engine this machine has, that then fails, still delivers an honest trace (#256)', () => {
  // The other half of the sentence above: when the announcement says the engine IS installed,
  // nothing else in the run can say the file was left alone. This input carries no protector
  // banner at all - only the shape that keeps it off the pass-through route - so the detector
  // names no brand, the feature fingerprint knows no family, and the one term that can demote
  // the behaviour trace is this run's own failed lift. The external program is a stand-in that
  // refuses the file (the real one answers rc=1 for an input with no PSU payload).
  const d = path.join(tmp, 'extfail256');
  const ext = path.join(d, 'external');
  const cli = path.join(ext, 'PSU-Deobfuscator', 'src', 'cli.js');
  const dep = path.join(ext, 'PSU-Deobfuscator', 'node_modules', 'luaparse', 'package.json');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, 'process.exit(1)');
  fs.mkdirSync(path.dirname(dep), { recursive: true }); fs.writeFileSync(dep, '{}');
  const inp = path.join(d, 'no-brand.lua');
  const junk = Array.from({ length: 201 }, (_, i) => `local v${i} = (${i} + ${i + 519})`).join('\n');
  fs.writeFileSync(inp, junk + '\nprint(1)\n');
  const o = path.join(d, 'no-brand.out.lua');
  const r = runCore([inp, '--lang', 'en', '-o', o, '--engine', 'psu_deobf'],
                    { DEOB_EXTERNAL: ext, DEOB_ENGINES: '' });
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/^-- Devirtualization status: TRACE_ONLY/m.test(text), text.slice(0, 700) + '\n' + r.stderr.slice(-600));
  assert.ok(/never devirtualized - no lifter ran on it/.test(text), text.split('\n').slice(0, 12).join('\n'));
  assert.ok(!/-- engine: psu_deobf/.test(text), 'a failed engine is not credited: ' + text.slice(0, 500));
});

t('an engine that was picked but failed is not credited on the built-in file (#249)', () => {
  // `-- engine: <name> (external; …)` is a claim about who wrote the bytes. Picking an engine is
  // not delivering one: when it fails, the built-in path produces the file, and the line
  // credited another program's work on output it never wrote (measured in the shipped wallyv3
  // log, where the external run failed and the fallback delivered the trace). The second half is
  // the positive anchor, so this cannot be satisfied by a rule that never credits.
  const d = path.join(tmp, 'cred249');
  fs.mkdirSync(d, { recursive: true });
  const die = path.join(d, 'die.js');
  fs.writeFileSync(die, 'process.stderr.write("no output for you\\n"); process.exit(1)');
  const e = path.join(d, 'engines.json');
  fs.writeFileSync(e, JSON.stringify({ engines: [
    { name: 'cred249_fail', enabled: true, detect: ['CRED249BAD'], cmd: ['node', die, '{input}', '{output}'] },
    { name: 'cred249_good', enabled: true, detect: ['CRED249OK'], cmd: ['node', path.join(tmp, 'good.js'), '{input}', '{output}'] },
  ] }));
  const ev = { DEOB_ENGINES: e };

  const bad = path.join(d, 'bad.lua');
  fs.writeFileSync(bad, '-- CRED249BAD\nlocal x = 2\nprint(x)\n');
  const o1 = path.join(d, 'bad.out.lua');
  const r1 = runCore([bad, '--lang', 'en', '-o', o1], ev);
  const t1 = fs.readFileSync(o1, 'utf8');
  assert.ok(/falling back to the built-in path/.test(r1.stderr), r1.stderr.slice(-600));
  assert.ok(!/-- engine:/.test(t1), 'a failed engine may not be credited:\n' + t1.split('\n').slice(0, 12).join('\n'));
  assert.ok(/print\(2\)|\b2\b/.test(t1), 'the built-in fallback still has to deliver: ' + t1.slice(-300));

  const good = path.join(d, 'good.lua');
  fs.writeFileSync(good, '-- CRED249OK\nlocal x = 3\nprint(x)\n');
  const o2 = path.join(d, 'good.out.lua');
  runCore([good, '--lang', 'en', '-o', o2], ev);
  const t2 = fs.readFileSync(o2, 'utf8');
  assert.ok(/^-- engine: cred249_good \(external/m.test(t2),
    'an engine that really delivered keeps its credit line:\n' + t2.split('\n').slice(0, 12).join('\n'));
});

t('the shared banner table is the one brand both readers report (#250)', () => {
  // `fingerprint()` had its own looser copy of the banner rule, so the same line could be a brand
  // for src/detect.js and `unknown` for the feature fingerprint in one run (measured on the
  // user's wallyv3.lua, whose protector wrote `PSU Obfuscator 4.0.A | https://…` inside a string).
  // Both now read one function over the shared table. The property is one-directional on purpose:
  // a provable table-named brand MUST be reported by both, while the fingerprint may still name
  // more (its bare-name rule is what names a `Luraph Obfuscator` banner the table refuses to
  // route, so a re-run of a lifted file is not suddenly told it carries no protector).
  const { fingerprint } = require('../src/fingerprint');
  const { provableBannerBrand, detect } = require('../src/detect');
  const junk = Array.from({ length: 201 }, (_, i) => `local v${i} = (${i} + ${i + 519})`).join('\n');
  const shapes = [
    `local U = "This file was obfuscated using PSU Obfuscator 4.0.A | https://obfuscator.invalid/"\n${junk}\nprint(U)\n`,
    `-- This file was obfuscated using PSU Obfuscator 4.0.A [https://obfuscator.invalid/]\n${junk}\nprint(1)\n`,
    `-- protected by WallyShield v2.1\n${junk}\nprint(1)\n`,
  ];
  for (const src of shapes) {
    const b = provableBannerBrand(src);
    assert.ok(b, 'the table has to name this shape: ' + src.slice(0, 80));
    const fp = fingerprint(src);
    assert.strictEqual(fp.known, true, `brand ${b.label} named by the table, unknown to the fingerprint`);
    assert.strictEqual(fp.label, b.label, 'both readers must print the same name and version');
    assert.ok(detect(src).plugin.label.startsWith(b.label),
      `detector drifted from the table: ${detect(src).plugin.label}`);
  }
  // The evidence rule the table documents is what both readers share, so the sentences that used
  // to slip past one reader slip past both: an English `protector wrote here`, and a Luraph banner
  // that a second reading of the same line turned into the brand `v15.0`.
  const plain = [
    '-- created by Alice\nprint(1)\n',
    'local m = "handles are protected by mutexes"\nprint(m)\n',
    '-- filler header line, nothing a protector wrote here\nlocal x = 1\nprint(x)\n',
    '-- This file was protected using Luraph Obfuscator v15.0 [https:// luraph.vc]\nlocal x = 1\nprint(x)\n',
    // and this project's own report lines: the name #250 writes into the delivered header is not
    // evidence about the user's file, so it names nothing on a re-run (see without_own_header)
    '-- Devirtualization status: PARTIALLY_RESOLVED (partially resolved)\n-- obfuscator: PSU Obfuscator v4.0.A\nlocal x = 1\nprint(x)\n',
    '-- 混淆器: PSU Obfuscator v4.0.A\nlocal x = 1\nprint(x)\n',
  ];
  for (const src of plain) {
    assert.strictEqual(provableBannerBrand(src), null, `names a protector it cannot prove: ${src.slice(0, 60)}`);
    assert.ok(!/no engine for this one/.test(detect(src).plugin.label), src.slice(0, 60));
  }
});

t('one brand, both banner shapes: same console lines, and the name travels into the delivered header (#250)', () => {
  // The user keeps the file, not the terminal window. Before #250 the in-string banner was printed
  // as `PSU Obfuscator v4.0.A (no engine …)` by the detector while the fingerprint answered
  // 「方案 2 - 未知混淆器」, and the trace that went out carried no name at all. Now the two shapes
  // of one banner line announce themselves identically, in both languages, and the name the console
  // printed is on the file.
  const d = path.join(tmp, 'brand250');
  fs.mkdirSync(d, { recursive: true });
  const e = path.join(d, 'engines.json');
  fs.writeFileSync(e, JSON.stringify({ engines: [] }));
  const junk = Array.from({ length: 201 }, (_, i) => `local v${i} = (${i} + ${i + 519})`).join('\n');
  const cases = {
    str: `local U = "This file was obfuscated using PSU Obfuscator 4.0.A | https://obfuscator.invalid/"\n${junk}\nprint(U)\n`,
    cmt: `-- This file was obfuscated using PSU Obfuscator 4.0.A [https://obfuscator.invalid/]\n${junk}\nprint(1)\n`,
    none: `local U = "nothing to see here"\n${junk}\nprint(U)\n`,
  };
  const got = {};
  for (const [k, src] of Object.entries(cases)) {
    const inp = path.join(d, `${k}.lua`);
    fs.writeFileSync(inp, src);
    const o = path.join(d, `${k}.out.lua`);
    const r = runCore([inp, '--lang', 'en', '-o', o], { DEOB_ENGINES: e });
    got[k] = { stderr: r.stderr, text: fs.readFileSync(o, 'utf8') };
  }
  const name = (s) => (s.match(/^\[\*\] obfuscator: (.*)$/m) || [])[1];
  const plan = (s) => (s.match(/^\[\*\] PLAN 2 - .*$/m) || [])[1];
  assert.ok(name(got.str.stderr), 'the string-shaped banner has to be named: ' + got.str.stderr.slice(0, 500));
  assert.strictEqual(name(got.str.stderr), name(got.cmt.stderr),
    `two shapes of one banner, two different names:\n  ${name(got.str.stderr)}\n  ${name(got.cmt.stderr)}`);
  assert.strictEqual(plan(got.str.stderr), plan(got.cmt.stderr),
    'the plan line must not call one of them an unknown obfuscator');
  for (const k of ['str', 'cmt']) {
    assert.ok(/^-- obfuscator: PSU Obfuscator v4\.0\.A$/m.test(got[k].text),
      `${k}: ${got[k].text.split('\n').slice(0, 8).join('\n')}`);
    assert.ok(/^-- Devirtualization status: TRACE_ONLY/m.test(got[k].text), k);
    assert.ok(/never devirtualized - no lifter ran on it/.test(got[k].text),
      `${k}: naming the brand is not claiming it was lifted`);
  }
  // The anchor on the other side: the name line is a finding, not a fixed string. A file that
  // names no protector must not arrive with one, and the header follows the active language.
  assert.ok(!/^-- obfuscator:/m.test(got.none.text), got.none.text.split('\n').slice(0, 6).join('\n'));
  const zh = runCore([path.join(d, 'str.lua'), '--lang', 'zh', '-o', path.join(d, 'str.zh.out.lua')],
    { DEOB_ENGINES: e });
  assert.ok(/方案 2 - 品牌已辨識（PSU Obfuscator v4\.0\.A）/.test(zh.stderr), zh.stderr.slice(0, 600));
  const zhText = fs.readFileSync(path.join(d, 'str.zh.out.lua'), 'utf8');
  assert.ok(/^-- 混淆器: PSU Obfuscator v4\.0\.A$/m.test(zhText),
    zhText.split('\n').slice(0, 8).join('\n'));
});

t('the brand line this tool writes is never read back as the file\'s protector (#250)', () => {
  // #250 puts the name in the delivered header, so a re-run of one of our own outputs opens with
  // `-- obfuscator: PSU Obfuscator v4.0.A` - a report WE wrote, about a script that may by then be
  // plain readable code. The shared banner reader blanks this project's own header lines first,
  // exactly like auto-decompile.py's without_own_header() and the dispatcher's [分析] line already
  // did. Without that scrub the two readers agreed on the wrong evidence: measured on this build,
  // a readable 3-line script carrying only our own line was named `PSU Obfuscator v4.0.A`, stopped
  // being `clean`, and was executed and delivered as a behaviour trace - a second-order effect no
  // announcement-only change is allowed to have.
  const d = path.join(tmp, 'ownhdr250');
  fs.mkdirSync(d, { recursive: true });
  const e = path.join(d, 'engines.json');
  fs.writeFileSync(e, JSON.stringify({ engines: [] }));
  const inp = path.join(d, 'own.lua');
  fs.writeFileSync(inp, '-- Devirtualization status: PARTIALLY_RESOLVED (partially resolved)\n'
    + '-- obfuscator: PSU Obfuscator v4.0.A\nlocal x = 1 + 2\nprint(x)\n');
  const r = runCore([inp, '--lang', 'en', '-o', path.join(d, 'own.out.lua')], { DEOB_ENGINES: e });
  assert.ok(/no protection detected/.test(r.stderr), 'own header must not name a protector:\n' + r.stderr.slice(0, 600));
  assert.ok(/pass-through route: nothing is run/.test(r.stderr), r.stderr.slice(0, 600));
  assert.ok(!/no engine for this one|brand recognised/.test(r.stderr), r.stderr.slice(0, 600));
  const zh = runCore([inp, '--lang', 'zh', '-o', path.join(d, 'own.zh.out.lua')], { DEOB_ENGINES: e });
  assert.ok(!/方案 2 - 品牌已辨識/.test(zh.stderr), zh.stderr.slice(0, 600));
  // and the same bytes with the protector's own banner still present are named as before: the
  // scrub removes our lines, it does not remove the evidence
  const real = path.join(d, 'real.lua');
  fs.writeFileSync(real, fs.readFileSync(inp, 'utf8')
    .replace('-- obfuscator: PSU Obfuscator v4.0.A\n', '')
    + '-- This file was obfuscated using PSU Obfuscator 4.0.A [https://obfuscator.invalid/]\n');
  const rr = runCore([real, '--lang', 'en', '-o', path.join(d, 'real.out.lua')], { DEOB_ENGINES: e });
  assert.ok(/\[\*\] obfuscator: PSU Obfuscator v4\.0\.A/.test(rr.stderr), rr.stderr.slice(0, 600));
});

t('the pass-through route never edits one byte of a non-ASCII name', () => {
  // The pipeline text is a latin1 view of the file, so one Chinese character is 2-3 separate
  // code units. The layout held each high byte as its own token and inserted a SPACE inside the
  // character (標 = e6 a8 99 came out e6 20 a8 20 99), and a line whose only content was such a
  // byte was dropped as whitespace. Neither the parse gate (no verifier on this machine, and a
  // mangled byte inside a STRING still parses) nor equivcheck (it re-tokenizes with the very
  // lexer that made the mistake) can see it, so this measures the delivered file.
  const utf8View = (s) => Buffer.from(s, 'utf8').toString('latin1');
  const WSC = [0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c];
  const hiRuns = (s) => {
    const runs = []; let cur = '';
    for (const b of Buffer.from(s, 'latin1')) {
      if (b >= 0x80) cur += b.toString(16).padStart(2, '0');
      else if (cur) { runs.push(cur); cur = ''; }
    }
    return runs.join(',');
  };
  const noWs = (s) => [...Buffer.from(s, 'latin1')].filter((b) => WSC.indexOf(b) < 0).join(',');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_asibytes_'));
  const env = { DEOB_LUAU_AST_EXE: path.join(d, 'absent_luau_ast.exe') };
  const srcs = [
    utf8View('local 標籤 = "玩家名稱"\nlocal t = {}\nprint(標籤, t)\nreturn { v = 標籤 }\n'),
    utf8View('local 本 = 1 local 腳 = 2\nprint(本 + 腳)\n'),
    utf8View('local a=1 -- 註' + String.fromCharCode(0x00a0) + '釋\nprint(a)\n'),
  ];
  srcs.forEach((src, i) => {
    const f = path.join(d, 'cjk' + i + '.lua');
    fs.writeFileSync(f, Buffer.from(src, 'latin1'));
    const o = path.join(d, 'cjk' + i + '.out.lua');
    const r = runCore([f, '--lang', 'en', '-o', o], env);
    assert.ok(/layout: rewrote/.test(r.stderr), 'the layout must really run on this fixture: ' + r.stderr);
    const all = fs.readFileSync(o, 'latin1').split('\n');
    const body = all.slice(all.findIndex((l) => !/^--/.test(l))).join('\n');
    assert.strictEqual(hiRuns(body), hiRuns(src), `every non-ASCII run must survive:
${src}
->
${body}`);
    assert.strictEqual(noWs(body), noWs(src), `the file may only gain or lose whitespace:
${body}`);
  });
});

// ---- #185: the engine route delivers the engine's BYTES ------------------------------------
// Four of the five delivery routes read the script as a latin1 view of its bytes and write
// `header as UTF-8 + body as those bytes`. The engine route was the fifth one reading with a
// DECODER ('utf8'), so a script whose bytes are not valid UTF-8 - a Big5/GBK source, which is
// still ordinary for a Chinese Roblox script from a Taiwanese forum, or a half-decompiled
// bytecode blob - went through Node's replacement decoder: every illegal sequence became
// U+FFFD, the delivered file got LONGER than the engine's, and the user's text was gone. src/
// engines.js damaged a `stdout` engine one stage earlier, by decoding its output and
// re-encoding it on the way to the file deob.js then opens.
//
// What is measured is the delivered file's bytes. Counting a U+FFFD *character* in a latin1
// view cannot ever find one, so the decoder's signature is counted as the three bytes it wrote.
const B185 = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_engine_bytes_'));
const GBK_BYTES = Buffer.from([0xc5, 0xea, 0xa8, 0xdf]);          // 玩家 in Big5
const GBK_BODY = Buffer.concat([Buffer.from('local s = "', 'latin1'), GBK_BYTES,
  Buffer.from('"\nprint(s)\n', 'latin1')]);
const UTF8_BODY = Buffer.from('local s = "玩家"\nif s then\nprint(s)\nend\n', 'utf8');
// spelled in hex: the engine is a separate process, and a latin1 string pasted into its source
// would be re-encoded by whoever writes that file, so the fixture would test its own encoder.
const bytesOf = (b) => `Buffer.from("${b.toString('hex')}","hex")`;
fs.writeFileSync(path.join(B185, 'f_gbk.js'), `require("fs").writeFileSync(process.argv[3], ${bytesOf(GBK_BODY)})`);
fs.writeFileSync(path.join(B185, 'f_utf8.js'), `require("fs").writeFileSync(process.argv[3], ${bytesOf(UTF8_BODY)})`);
fs.writeFileSync(path.join(B185, 'o_gbk.js'), `process.stdout.write(${bytesOf(GBK_BODY)})`);
const eng185 = path.join(B185, 'engines.json');
fs.writeFileSync(eng185, JSON.stringify({ engines: [
  { name: 'f_gbk', enabled: true, detect: ['GBKMARK'], cmd: ['node', path.join(B185, 'f_gbk.js'), '{input}', '{output}'] },
  { name: 'f_utf8', enabled: true, detect: ['UTFMARK'], cmd: ['node', path.join(B185, 'f_utf8.js'), '{input}', '{output}'] },
  { name: 'o_gbk', enabled: true, detect: ['OUTMARK'], stdout: true, cmd: ['node', path.join(B185, 'o_gbk.js'), '{input}'] },
] }));
const env185 = { DEOB_ENGINES: eng185 };
const deliver185 = (label, mark, extra = [], lang = 'en') => {
  const inp = path.join(B185, label + '.lua');
  fs.writeFileSync(inp, '-- ' + mark + '\nprint(1)\n');
  const out = path.join(B185, label + '.out.lua');
  const r = runCore([inp, '--lang', lang, '--no-astclean', ...extra, '-o', out], env185);
  assert.ok(fs.existsSync(out), 'nothing was delivered: ' + String(r.stderr).slice(0, 500));
  return { bytes: fs.readFileSync(out), err: String(r.stderr) };
};
const fffds = (b) => b.toString('latin1').split('\xef\xbf\xbd').length - 1;

t('an engine that hands back non-UTF-8 bytes delivers those bytes', () => {
  const { bytes } = deliver185('gbk', 'GBKMARK');
  assert.ok(bytes.slice(-GBK_BODY.length).equals(GBK_BODY),
    'the engine\'s own bytes are not what ships: ' + bytes.toString('hex').slice(-120));
  assert.strictEqual(fffds(bytes), 0, 'illegal sequences were replaced with U+FFFD');
  assert.ok(bytes.includes(GBK_BYTES), 'the Big5 bytes were thrown away');
});

t('a stdout engine is captured as bytes, not decoded on the way to its file', () => {
  const { bytes } = deliver185('out', 'OUTMARK');
  assert.ok(bytes.slice(-GBK_BODY.length).equals(GBK_BODY),
    'the engine\'s stdout bytes were re-encoded: ' + bytes.toString('hex').slice(-120));
  assert.strictEqual(fffds(bytes), 0, 'U+FFFD was written where the user\'s bytes had been');
});

t('a UTF-8 engine output keeps its bytes and its layout claim', () => {
  // the control: a script whose bytes ARE valid UTF-8 already round-tripped, so the case is
  // here to prove the byte view does not break what was already right - Chinese text on one
  // side of the header, the UTF-8 header on the other.
  const { bytes } = deliver185('utf8', 'UTFMARK', ['--no-beautify']);
  assert.ok(bytes.slice(-UTF8_BODY.length).equals(UTF8_BODY),
    'the engine bytes were rewritten: ' + bytes.toString('utf8').slice(0, 400));
  assert.ok(bytes.includes(Buffer.from('玩家', 'utf8')), 'the Chinese string is gone');
  assert.strictEqual(fffds(bytes), 0);
  // and with the layout on, what ships is still the engine's own text, only respaced
  const laid = deliver185('utf8b', 'UTFMARK');
  assert.strictEqual(fffds(laid.bytes), 0);
  assert.ok(laid.bytes.includes(Buffer.from('玩家', 'utf8')), laid.bytes.toString('utf8').slice(0, 400));
  const WSC = [0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c];
  const noWs = (b) => Buffer.from([...b].filter((x) => WSC.indexOf(x) < 0));
  assert.ok(noWs(laid.bytes).includes(noWs(UTF8_BODY)),
    'the layout changed more than whitespace: ' + laid.bytes.toString('utf8').slice(0, 400));
});

t('the engine route writes a UTF-8 header over the script\'s own bytes', () => {
  // The two halves of one delivered file are in two different encodings on purpose: the header
  // is ours (Chinese, UTF-8) and the body is the engine's (Big5 here). Sending both through one
  // string and one encoding loses one of them whichever way it is spelled - 'utf8' destroys the
  // body's illegal sequences, 'latin1' truncates each Chinese character to its low byte - so
  // this case is what holds the two Buffer.from() calls apart.
  const { bytes } = deliver185('zh', 'GBKMARK', [], 'zh');
  assert.ok(bytes.includes(Buffer.from('完全還原', 'utf8')),
    'the Chinese header was not written as UTF-8: ' + bytes.toString('latin1').slice(0, 220));
  assert.ok(bytes.includes(GBK_BYTES), 'the engine\'s Big5 bytes were not kept: ' + bytes.toString('hex').slice(-120));
  assert.strictEqual(fffds(bytes), 0);
});

// Bug 199, measured 2026-10-09 on the folder's own Ironveil sample: the dispatcher ran
// `ironveil -> main_launcher`, and the file main_launcher was handed is that engine's output
// (16,768 bytes) while the user's script is 123,142 bytes. The pass-through found nothing to
// lift in the intermediate - of course, the shell was already gone - and delivered it under
// 「下面這份就是原始輸入本身」/ "the text below is the input itself". Both halves of that
// sentence were false about the user's file, and the copy that lands on the Desktop next to
// `*_原始混淆.lua` invites the reader to compare them. DEOB_LIFTED_BY is the dispatcher telling
// this step whose bytes it is holding; only a short, plain engine key is trusted, because a
// delivered header line is a claim, not a log.
t('a chained pass-through names the step that lifted, instead of the user\'s file', () => {
  const msgs = require('../src/i18n').rawMessages('en');
  for (const k of ['hdrAlreadyCleanLifted', 'hdrAlreadyClean', 'hdrAlreadyCleanAsIs']) {
    const v = typeof msgs[k] === 'function' ? msgs[k]('ironveil', true) : msgs[k];
    assert.ok(v && v.length > 40, `en message ${k} is missing: ${v}`);
  }
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_lifted_'));
  const mk = (name, text) => { const p = path.join(d, name); fs.writeFileSync(p, text); return p; };
  const claim = (t) => (t.split('\n').filter((l) => l.startsWith('-- ') && !/^-- Devirtual/.test(l))[0] || '(no claim)');

  const mid = mk('mid.lua', 'local a = 1\nlocal b = 2\nprint(a + b)\n');
  const o = path.join(d, 'mid.out.lua');
  const r = runCore([mid, '--lang', 'en', '-o', o], { DEOB_LIFTED_BY: 'ironveil' });
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/earlier step of the same run \(ironveil\)/.test(text), claim(text));
  assert.ok(/did not receive your original file/.test(text), text.slice(0, 500));
  // the two sentences this route used to print, both of which are about the user's file
  assert.ok(!/no protection was detected/.test(text), 'the route may not describe the input it never saw');
  assert.ok(!/the input itself/.test(text) && !/your input byte for byte/.test(text), claim(text));
  assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(text),
    'the earlier step\'s result stays what it was: ' + text.slice(0, 300));
  assert.ok(/^\[\*\] pass-through route:.*earlier step \(ironveil\)/m.test(r.stderr), r.stderr);
  // the body is still the bytes this step received, untouched apart from layout
  assert.ok(/local a = 1/.test(text) && /print\(a \+ b\)/.test(text), text.slice(-300));

  // no provenance from the caller: the plain claims are still the true ones, unchanged.
  const own = mk('own.lua', 'local a = 1\nlocal b = 2\nprint(a + b)\n');
  const o2 = path.join(d, 'own.out.lua');
  runCore([own, '--lang', 'en', '-o', o2], {});
  const text2 = fs.readFileSync(o2, 'utf8');
  assert.ok(/no protection was detected/.test(text2), claim(text2));
  assert.ok(!/earlier step/.test(text2), 'a first step must not be told a chain it is not in');

  // A value that is not an engine key is not printed into a delivered file: the dispatcher is
  // not the only thing that can set an environment, and one newline in that string would be a
  // second header line this pipeline never wrote.
  for (const junk of ['x'.repeat(60), 'ironveil); print(1', 'a b', '', '.', '..\\..', 'ironveil\n-- injected claim']) {
    const f = path.join(d, `junk${junk.length}.lua`);
    fs.writeFileSync(f, 'print(1)\n');
    const out = f + '.out.lua';
    runCore([f, '--lang', 'en', '-o', out], { DEOB_LIFTED_BY: junk });
    const body = fs.readFileSync(out, 'utf8');
    if (/^[A-Za-z0-9_.-]{1,32}$/.test(junk)) {
      assert.ok(/earlier step/.test(body), `a key-shaped value should be trusted: ${JSON.stringify(junk)}`);
      continue;
    }
    assert.ok(!/earlier step/.test(body),
      `junk provenance ${JSON.stringify(junk)} reached the header: ${claim(body)}`);
    assert.ok(!body.includes('injected claim'),
      `junk provenance wrote a second header line: ${body.slice(0, 400)}`);
    assert.ok(/no protection was detected/.test(body) || /named by the/.test(body),
      `a rejected value must fall back to the plain claim: ${claim(body)}`);
  }

  // A brand the shared table can name outranks the chain: 「this file is packed by obscura and
  // no engine here lifts that」 is the more load-bearing fact, and its status is UNRESOLVED.
  const both = mk('both.lua', '-- Obscura [6808c64474781681]\nlocal a = 1\nprint(a)\n');
  const o3 = path.join(d, 'both.out.lua');
  const r3 = runCore([both, '--lang', 'en', '-o', o3], { DEOB_LIFTED_BY: 'ironveil' });
  const text3 = fs.readFileSync(o3, 'utf8');
  assert.ok(/named by the 'obscura' row/.test(text3), claim(text3));
  assert.ok(/^-- Devirtualization status: UNRESOLVED/m.test(text3), text3.slice(0, 300));
  assert.ok(!/earlier step/.test(text3), text3.slice(0, 400));
  assert.ok(/^\[\*\] pass-through route:.*obscura/m.test(r3.stderr), r3.stderr);

  // the Chinese catalogue carries the same two messages, or a zh user gets English bytes
  const zh = require('../src/i18n').rawMessages('zh');
  assert.ok(typeof zh.hdrAlreadyCleanLifted === 'function', 'zh header message missing');
  assert.ok(zh.hdrAlreadyCleanLifted('ironveil', true).includes('ironveil'), zh.hdrAlreadyCleanLifted('ironveil', true));
  assert.notStrictEqual(zh.alreadyCleanLifted('ironveil'), zh.alreadyClean, 'the console line must differ too');
});

t('a lifted pass-through removes only provable local self-assignments', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_selfassign_'));
  const mid = path.join(d, 'mid.lua');
  fs.writeFileSync(mid, 'local a=1\na=a\nx=x\nlocal t={}\nt.a=a\n');
  const o = path.join(d, 'mid.out.lua');
  const r = runCore([mid, '--lang', 'en', '-o', o],
    { DEOB_LIFTED_BY: 'ironveil', DEOB_LIFT_UNPROVEN: 'ironveil' });
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(text), text.slice(0, 400));
  assert.ok(/removed 1 local self-assignment/.test(text), text.slice(0, 900));
  assert.ok(!/local a=1\s*a=a/.test(text), text.slice(-300));
  assert.ok(/x\s*=\s*x/.test(text) && /t\.a\s*=\s*a/.test(text), text.slice(-300));
  assert.ok(/AST cleanup: 0 constants folded, 1 expressions simplified/.test(r.stderr), r.stderr);
  const raw = path.join(d, 'raw.out.lua');
  runCore([mid, '--lang', 'en', '--no-astclean', '-o', raw],
    { DEOB_LIFTED_BY: 'ironveil', DEOB_LIFT_UNPROVEN: 'ironveil' });
  assert.ok(/local a\s*=\s*1\s*a\s*=\s*a/.test(fs.readFileSync(raw, 'utf8')));
});

// Bug 313, measured 2026-11-06 on the defect p689 §7.1 wrote down and left open. The Java reader
// is registered `if jar and shutil.which("java")`, so on a machine without Java the whole engine
// is simply absent from the plan and NOTHING downstream can tell that from a reader that ran and
// found nothing. Same file, two machines (scratch/p689_jar_ab.log, re-run today as
// scratch/p690_cap_ab.log): with `unluac` in the row the delivery is 2,081,849 B and says
// 部分還原; without it the delivery is 1,753,537 B - 328,312 B less - and said
// `Devirtualization status: FULLY_RESOLVED`. The dispatcher now hands the absent keys over as
// DEOB_ENGINES_MISSING; this step caps its own verdict and says which readers never started.
// Unlike #285 (whose word is about a lift someone else performed) this is about steps that did
// not exist here at all, so it has its own sentence and is asserted separately.
t('a reader the plan names but this machine never registered caps the claim (#313)', () => {
  const en = require('../src/i18n').rawMessages('en');
  const zh = require('../src/i18n').rawMessages('zh');
  for (const [lang, m] of [['en', en], ['zh', zh]]) {
    assert.strictEqual(typeof m.hdrEnginesMissing, 'function', `${lang} hdrEnginesMissing missing`);
    const s = m.hdrEnginesMissing('unluac');
    assert.ok(s.length > 40 && s.includes('unluac'), `${lang}: ${s}`);
    assert.ok(!/提升來源|lift source/.test(s), `${lang}: the #285 sentence leaked into this one`);
  }
  const own = require('../src/ownreport');
  // Ours to write, ours to recognise: an unrecognised header line stops ownreport's scan and
  // every line under it survives the next re-drop (#93's bug class). Both languages.
  assert.ok(own.isReportLine('-- missing readers: this file\'s own plan names unluac, and …'));
  assert.ok(own.isReportLine('-- 缺少讀者: 這一檔自己的棒次表點名了 unluac，但這台電腦沒有註冊它'));

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_missing_'));
  const mk = (name, text) => { const p = path.join(d, name); fs.writeFileSync(p, text); return p; };
  const CLEAN_SRC = 'local a = 1\nlocal b = 2\nprint(a + b)\n';

  // ---- the cap itself ----------------------------------------------------------------------
  const p1 = mk('m1.lua', CLEAN_SRC);
  const o1 = path.join(d, 'm1.out.lua');
  const r1 = runCore([p1, '--lang', 'en', '-o', o1], { DEOB_ENGINES_MISSING: 'unluac' });
  const t1 = fs.readFileSync(o1, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(t1), t1.slice(0, 400));
  assert.ok(!/^-- Devirtualization status: FULLY_RESOLVED/m.test(t1), t1.slice(0, 300));
  assert.ok(/-- missing readers: .*unluac.*capped at "partially resolved"/.test(t1),
    t1.split('\n').slice(0, 10).join('\n'));
  assert.ok(/status: 0 fully, 1 partially/.test(r1.stderr), r1.stderr);
  // a cap on the claim, not an edit of the file: the bytes it was handed are still the bytes
  assert.ok(/local a = 1/.test(t1) && /print\(a \+ b\)/.test(t1), t1.slice(-200));

  // Chinese user, same cap: an English label in a Chinese delivery is a bug on its own
  const p2 = mk('m2.lua', CLEAN_SRC);
  const o2 = path.join(d, 'm2.out.lua');
  runCore([p2, '--lang', 'zh', '-o', o2], { DEOB_ENGINES_MISSING: 'unluac,jte_dec' });
  const t2 = fs.readFileSync(o2, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED \(部分還原\)/m.test(t2), t2.slice(0, 300));
  assert.ok(/-- 缺少讀者: .*unluac, jte_dec.*封頂在「部分還原」/.test(t2),
    t2.split('\n').slice(0, 10).join('\n'));
  assert.ok(!/-- missing readers:/.test(t2), 'the English label leaked into a zh delivery');

  // nothing absent: this step's own verdict stands, byte for byte as before this fix existed
  const p3 = mk('m3.lua', CLEAN_SRC);
  const o3 = path.join(d, 'm3.out.lua');
  runCore([p3, '--lang', 'en', '-o', o3], { DEOB_ENGINES_MISSING: '' });
  const t3 = fs.readFileSync(o3, 'utf8');
  assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(t3), t3.slice(0, 300));
  assert.ok(!/missing readers|缺少讀者/.test(t3), 'the cap is opt-in; a complete plan must not carry it');

  // The environment is not ours alone and a header line is a claim, so only engine keys are
  // PRINTED - but the cap follows the fact, not the print (2026-11-06 第二輪審查 Q9 實測到的分裂:
  // 名字不合格式時舊規則讓交付照樣寫 FULLY_RESOLVED，而 console 兩行前已經告訴使用者有讀者沒跑)。
  // 所以這裡要的是：髒值一個字都不進檔頭，狀態卻仍然必須被封頂。
  for (const junk of ['x'.repeat(60), 'C:\\ProgramData\\java.exe', 'a b', '..\\..',
                      'unluac\n-- injected claim', 'unluac; rm -rf /']) {
    const f = mk(`junk_${junk.length}.lua`, CLEAN_SRC);
    const out = f + '.out.lua';
    runCore([f, '--lang', 'en', '-o', out], { DEOB_ENGINES_MISSING: junk });
    const body = fs.readFileSync(out, 'utf8');
    assert.ok(!body.includes(junk.replace(/\n.*/s, '')),
      `junk ${JSON.stringify(junk)} reached the header: ${body.split('\n')[0]}`);
    assert.ok(!/injected claim|rm -rf|ProgramData/.test(body), JSON.stringify(junk));
    assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(body),
      `absent-reader claim arrived as ${JSON.stringify(junk)} but the file still says FULLY`);
    assert.ok(/-- missing readers: /.test(body),
      `capped with no reason in the file: ${JSON.stringify(junk)}`);
  }
  // every well-shaped key survives to the sentence, but the list is bounded: a run cannot be
  // held hostage by an environment variable of any length
  const many = Array.from({ length: 20 }, (_, i) => `engine${i}`).join(',');
  const fM = mk('many.lua', CLEAN_SRC);
  const oM = fM + '.out.lua';
  runCore([fM, '--lang', 'en', '-o', oM], { DEOB_ENGINES_MISSING: many });
  const bM = fs.readFileSync(oM, 'utf8');
  const line = (bM.split('\n').find((l) => l.startsWith('-- missing readers:')) || '');
  assert.ok(/names engine0, engine1, engine2, engine3, engine4, engine5, engine6, engine7 \(\+12 more\)/.test(line), line);
  assert.ok(!/engine8/.test(line), `the bound leaked: ${line}`);
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(bM), bM.slice(0, 200));
});

// Bug 285, measured 2026-10-13 on the default plan for a generated Prometheus artifact:
// `leakd_prom` (a vendored static devirtualizer) delivered 243 bytes of a hand-written
// 10-statement program - its own report said `statements=5`, its warning list was empty and it
// exited 0 - and the next step in the plan, finding no shell in those bytes, stamped the result
// FULLY_RESOLVED while the plan's last step was skipped as unnecessary. Both facts are true and
// still incompatible: this step really does see no shell, and the statements an earlier step
// never wrote down are not in the file and never will be. The dispatcher now names such a lift
// through DEOB_LIFT_UNPROVEN; this step caps its own verdict at 部分還原 and says whose lift it
// cannot vouch for. #199 above caps WHICH FILE is being spoken about - this caps HOW MUCH of it
// came back - so the two are asserted separately and together below.
t('a lift that cannot prove itself caps the next step at partially resolved (#285)', () => {
  const en = require('../src/i18n').rawMessages('en');
  const zh = require('../src/i18n').rawMessages('zh');
  for (const [lang, m] of [['en', en], ['zh', zh]]) {
    assert.strictEqual(typeof m.hdrLiftUnproven, 'function', `${lang} hdrLiftUnproven missing`);
    const s = m.hdrLiftUnproven('leakd_prom');
    assert.ok(s.length > 40 && s.includes('leakd_prom'), `${lang}: ${s}`);
  }
  const own = require('../src/ownreport');
  // The sentence is a claim we write, so it must be a report line we recognise: an unrecognised
  // header line stops ownreport's scan and every line under it survives the next re-drop (#93,
  // #130's bug class). Both languages, because the delivered file is in the user's language.
  assert.ok(own.isReportLine('-- lift source: the step before this one (leakd_prom) is …'));
  assert.ok(own.isReportLine('-- 提升來源: 這一步之前那一步（leakd_prom）是靜態去虛擬化'));

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dx_unproven_'));
  const mk = (name, text) => { const p = path.join(d, name); fs.writeFileSync(p, text); return p; };
  const CLEAN_SRC = 'local a = 1\nlocal b = 2\nprint(a + b)\n';

  // ---- the pass-through route: the one the measured run took -------------------------------
  const mid = mk('lifted.lua', CLEAN_SRC);
  const o = path.join(d, 'lifted.out.lua');
  const r = runCore([mid, '--lang', 'en', '-o', o], { DEOB_LIFT_UNPROVEN: 'leakd_prom' });
  const text = fs.readFileSync(o, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(text), text.slice(0, 400));
  assert.ok(!/^-- Devirtualization status: FULLY_RESOLVED/m.test(text), text.slice(0, 300));
  assert.ok(/-- lift source: .*\(leakd_prom\).*capped at "partially resolved"/.test(text),
    text.split('\n').slice(0, 8).join('\n'));
  // the finding is not a re-measurement: this step still says what it measured about THIS file
  assert.ok(/no protection was detected in this file/.test(text), text.slice(0, 900));
  assert.ok(/status: 0 fully, 1 partially/.test(r.stderr), r.stderr);
  // and the body is still the bytes it was handed
  assert.ok(/local a = 1/.test(text) && /print\(a \+ b\)/.test(text), text.slice(-200));

  // The static-only route used to erase the earlier lift and sign the chain UNRESOLVED merely
  // because this step correctly refused to execute it. The earlier unproven work is still work,
  // and its cap still applies even when this step has no decoder of its own.
  const midStatic = mk('lifted_static.lua', CLEAN_SRC);
  const outStatic = path.join(d, 'lifted_static.out.lua');
  const rs = runCore([midStatic, '--static-only', '--lang', 'en', '-o', outStatic],
    { DEOB_LIFTED_BY: 'prometheus_fixed', DEOB_LIFT_UNPROVEN: 'prometheus_fixed' });
  const ts = fs.readFileSync(outStatic, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(ts), ts.slice(0, 500));
  assert.ok(/-- lift source: .*\(prometheus_fixed\)/.test(ts), ts.split('\n').slice(0, 8).join('\n'));
  assert.ok(/status: 0 fully, 1 partially/.test(rs.stderr), rs.stderr);

  // The cap is evidence of an earlier lift even if a caller did not also provide its display
  // provenance. Static-only must not erase that finding and sign the same bytes UNRESOLVED.
  const midCapOnly = mk('lifted_cap_only.lua', CLEAN_SRC);
  const outCapOnly = path.join(d, 'lifted_cap_only.out.lua');
  const rCapOnly = runCore([midCapOnly, '--static-only', '--lang', 'en', '-o', outCapOnly],
    { DEOB_LIFT_UNPROVEN: 'prometheus_fixed' });
  const tCapOnly = fs.readFileSync(outCapOnly, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(tCapOnly), tCapOnly.slice(0, 500));
  assert.ok(/-- lift source: .*\(prometheus_fixed\)/.test(tCapOnly), tCapOnly.split('\n').slice(0, 8).join('\n'));
  assert.ok(/status: 0 fully, 1 partially/.test(rCapOnly.stderr), rCapOnly.stderr);

  // the same run for a Chinese user: an English cap sentence in a Chinese file is a bug on its own
  const midZh = mk('lifted_zh.lua', CLEAN_SRC);
  const ozh = path.join(d, 'lifted_zh.out.lua');
  const rz = runCore([midZh, '--lang', 'zh', '-o', ozh], { DEOB_LIFT_UNPROVEN: 'leakd_prom' });
  const tzh = fs.readFileSync(ozh, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED \(部分還原\)/m.test(tzh), tzh.slice(0, 300));
  assert.ok(/-- 提升來源: .*（leakd_prom）.*封頂在「部分還原」/.test(tzh), tzh.split('\n').slice(0, 8).join('\n'));
  assert.ok(!/-- lift source:/.test(tzh), 'the English label leaked into a zh delivery');
  assert.ok(/狀態: 完全還原 0、部分還原 1/.test(rz.stderr), rz.stderr);

  // no word from the dispatcher: this step's own verdict stands, unchanged
  const plain = mk('plain.lua', CLEAN_SRC);
  const op = path.join(d, 'plain.out.lua');
  runCore([plain, '--lang', 'en', '-o', op], { DEOB_LIFT_UNPROVEN: '' });
  const tp = fs.readFileSync(op, 'utf8');
  assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(tp), tp.slice(0, 300));
  assert.ok(!/lift source|提升來源/.test(tp), 'the cap is opt-in; a first step must not carry it');
  const op2 = path.join(d, 'plain.second.out.lua');
  runCore([plain, '--lang', 'en', '-o', op2], { DEOB_LIFT_UNPROVEN: '' });
  assert.deepStrictEqual(fs.readFileSync(op2), fs.readFileSync(op), 'a plain clean delivery must be stable');
  assert.strictEqual((tp.match(/^-- Devirtualization status:/gm) || []).length, 1, tp.slice(0, 500));

  // #199 and #285 together: the file is someone else's bytes AND an unproven lift of them.
  const both = mk('both.lua', CLEAN_SRC);
  const ob = path.join(d, 'both.out.lua');
  runCore([both, '--lang', 'en', '-o', ob], { DEOB_LIFTED_BY: 'main_deobx', DEOB_LIFT_UNPROVEN: 'leakd_prom' });
  const tb = fs.readFileSync(ob, 'utf8');
  assert.ok(/earlier step of the same run \(main_deobx\)/.test(tb), tb.split('\n').slice(0, 8).join('\n'));
  assert.ok(/-- lift source: .*\(leakd_prom\)/.test(tb), tb.split('\n').slice(0, 8).join('\n'));
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(tb), tb.slice(0, 300));

  // A brand the shared table names outranks even this: UNRESOLVED is the stronger no-claim, and
  // the two must not cancel each other out.
  const branded = mk('branded.lua', '-- Obscura [6808c64474781681]\nlocal a = 1\nprint(a)\n');
  const obr = path.join(d, 'branded.out.lua');
  runCore([branded, '--lang', 'en', '-o', obr], { DEOB_LIFT_UNPROVEN: 'leakd_prom' });
  const tbr = fs.readFileSync(obr, 'utf8');
  assert.ok(/^-- Devirtualization status: UNRESOLVED/m.test(tbr), tbr.slice(0, 300));
  assert.ok(/-- lift source: .*\(leakd_prom\)/.test(tbr), tbr.split('\n').slice(0, 8).join('\n'));

  // An unexpected value is not printed into a delivered file - same rule as DEOB_LIFTED_BY:
  // the environment is not ours alone, and a header line is a claim.
  for (const junk of ['x'.repeat(60), 'leakd_prom); print(1', 'a b', '', '.', '..\\..',
    'leakd_prom\n-- injected claim']) {
    const f = path.join(d, `junk${junk.length}_${junk.indexOf(' ') < 0 ? 'k' : 's'}.lua`);
    fs.writeFileSync(f, CLEAN_SRC);
    const out = f + '.out.lua';
    runCore([f, '--lang', 'en', '-o', out], { DEOB_LIFT_UNPROVEN: junk });
    const body = fs.readFileSync(out, 'utf8');
    if (/^[A-Za-z0-9_.-]{1,32}$/.test(junk) && junk) {
      assert.ok(/-- lift source:/.test(body), `key-shaped value should cap: ${JSON.stringify(junk)}`);
      continue;
    }
    assert.ok(!/lift source/.test(body),
      `junk ${JSON.stringify(junk)} reached the header: ${body.split('\n')[0]}`);
    assert.ok(!body.includes('injected claim'), body.slice(0, 400));
    assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(body),
      `a rejected value must leave this step's own verdict alone: ${body.slice(0, 300)}`);
  }

  // ---- the engine route --------------------------------------------------------------------
  // The other half of the same claim: when this step DOES run an engine on bytes that came out
  // of an unproven lift, its own FULLY verdict is about the shell it just removed only. An
  // external engine is the cheap, real way to reach that route.
  fs.writeFileSync(path.join(d, 'lift.js'),
    'require("fs").writeFileSync(process.argv[3], "local y = 2 * 3\\nprint(y)\\n")');
  const reg = path.join(d, 'engines.json');
  fs.writeFileSync(reg, JSON.stringify({ engines: [
    { name: 'unprov', enabled: true, detect: ['UNPROVMARK'],
      cmd: ['node', path.join(d, 'lift.js'), '{input}', '{output}'] },
  ] }));
  const shell = mk('shell.lua', '-- UNPROVMARK\nx=1\n');
  const e1 = path.join(d, 'shell.full.lua');
  const r1 = runCore([shell, '--lang', 'en', '-o', e1], { DEOB_ENGINES: reg, DEOB_LIFT_UNPROVEN: '' });
  assert.ok(/^-- Devirtualization status: FULLY_RESOLVED/m.test(fs.readFileSync(e1, 'utf8')),
    'the fixture has to reach the engine route with a full verdict: ' + r1.stderr.slice(-400));
  assert.ok(!/lift source/.test(fs.readFileSync(e1, 'utf8')), r1.stderr.slice(-300));
  const e2 = path.join(d, 'shell.capped.lua');
  const r2 = runCore([shell, '--lang', 'en', '-o', e2], { DEOB_ENGINES: reg, DEOB_LIFT_UNPROVEN: 'leakd_prom' });
  const te2 = fs.readFileSync(e2, 'utf8');
  assert.ok(/^-- Devirtualization status: PARTIALLY_RESOLVED/m.test(te2), te2.slice(0, 400));
  assert.ok(/-- lift source: .*\(leakd_prom\)/.test(te2), te2.split('\n').slice(0, 10).join('\n'));
  // the engine it really ran is still named: the cap removes a claim, it does not rewrite history
  assert.ok(/-- engine: unprov \(external;/.test(te2), te2.split('\n').slice(0, 10).join('\n'));
  assert.ok(/status: 0 fully, 1 partially/.test(r2.stderr), r2.stderr);

  // ---- the cap must not become evidence -----------------------------------------------
  // A delivered header is re-dropped by users, and the dispatcher reads these files for leftover
  // shells. `-- lift source: … static devirtualizer …` says `devirtualizer`, so the shared table
  // must still answer "nothing here" for both languages' versions of the line.
  for (const produced of [o, ozh, e2]) {
    const det = runCore([produced, '--detect'], {});
    assert.ok(/\tno protection detected\t/.test(det.stdout),
      `${path.basename(produced)}: ${det.stdout}`);
  }
});

// Measured 2026-10-11: `--no-devirt` delivered the behaviour trace of a Luraph v15 file. A trace
// has no devirt guards in it by construction, so classify() read it as a clean lift and the file
// opened with 「完全還原」 for a script no lifter ever ran on. The driver now marks the trace it
// hands over; delete those two assignments and this test goes red (the same command then writes
// `FULLY_RESOLVED` with no NOTE line).
t('a Luraph file traced without the lifter is never called fully restored', () => {
  const src = path.join(__dirname, '..', 'sample', '5ae248d6527b5c01.lua');
  const out = path.join(tmp, 'nodevirt.out.lua');
  const r = runCore([src, '--lang', 'en', '--no-devirt', '--no-beautify', '-o', out]);
  assert.ok(fs.existsSync(out), r.stdout + r.stderr.slice(-400));
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(!/^-- Devirtualization status: FULLY_RESOLVED/m.test(text), text.slice(0, 300));
  assert.ok(/^-- Devirtualization status: TRACE_ONLY/m.test(text), text.slice(0, 300));
  assert.ok(/never devirtualized/.test(text), text.slice(0, 400));
});

// #243 - a delivery target that exists and is not ours belongs to somebody else.
const FOREIGN = '-- REFERENCE ANSWER written by a human, not by this tool\nlocal keep = 1\n';
const keepDir = (name, files) => {
  const dir = fs.mkdtempSync(path.join(tmp, name + '_'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return dir;
};

t('a delivery target this tool did not write is left exactly as it is', () => {
  const dir = keepDir('keep', { 'in.lua': 'print(1)\n', 'output/in.lua': FOREIGN });
  const r = runCore([path.join(dir, 'in.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr.slice(-500));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'output', 'in.lua'), 'utf8'), FOREIGN,
    'a file this tool never wrote was replaced by this run');
  const moved = path.join(dir, 'output', 'in (2).lua');
  assert.ok(fs.existsSync(moved), r.stderr.slice(-600));
  assert.ok(fs.readFileSync(moved, 'utf8').startsWith('-- Devirtualization status:'), 'the run still delivered its own result');
  assert.ok(/\[!\] .*output[^\n]*in\.lua already exists[^\n]*delivers to .*in \(2\)\.lua/.test(r.stderr), r.stderr.slice(-700));
});

t('re-running onto the answer this tool wrote replaces it in place, with no second copy', () => {
  const dir = keepDir('again', { 'in.lua': 'print(1)\n' });
  const delivered = path.join(dir, 'output', 'in.lua');
  const first = runCore([path.join(dir, 'in.lua'), '--lang', 'en']);
  assert.strictEqual(first.status, 0, first.stderr.slice(-500));
  assert.ok(/print\(1\)/.test(fs.readFileSync(delivered, 'utf8')));
  fs.writeFileSync(path.join(dir, 'in.lua'), 'print(22)\n');
  const again = runCore([path.join(dir, 'in.lua'), '--lang', 'en']);
  assert.strictEqual(again.status, 0, again.stderr.slice(-500));
  assert.ok(!/already exists/.test(again.stderr), again.stderr.slice(-600));
  assert.ok(!fs.existsSync(path.join(dir, 'output', 'in (2).lua')),
    'a second copy means the guard refused to replace its own previous answer');
  const text = fs.readFileSync(delivered, 'utf8');
  assert.ok(/print\(22\)/.test(text) && !/print\(1\)/.test(text), text.slice(0, 400));
  assert.strictEqual((text.match(/^-- Devirtualization status:/gm) || []).length, 1, text.slice(0, 300));
});

t('-o naming a file this tool did not write keeps that file and delivers beside it', () => {
  const dir = keepDir('dash', { 'in.lua': 'print(1)\n', 'mine.lua': FOREIGN });
  const r = runCore([path.join(dir, 'in.lua'), '-o', path.join(dir, 'mine.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr.slice(-500));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'mine.lua'), 'utf8'), FOREIGN);
  assert.ok(fs.existsSync(path.join(dir, 'mine (2).lua')), r.stderr.slice(-600));
});

t('a previous answer the user re-saved as UTF-16 stays the user file', () => {
  // isOurDelivery reads the first bytes as they are; a BOM or UTF-16 mark keeps our own status
  // line from matching, and declining to replace a file somebody opened and saved is the whole
  // point of the rule, so the mismatch has to fall on the keeping side.
  const dir = fs.mkdtempSync(path.join(tmp, 'u16_'));
  fs.writeFileSync(path.join(dir, 'in.lua'), 'print(1)\n');
  const target = path.join(dir, 'output', 'in.lua');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.from('\ufeff' + FOREIGN, 'utf16le'));
  const before = fs.readFileSync(target);
  const r = runCore([path.join(dir, 'in.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stderr.slice(-500));
  assert.ok(fs.readFileSync(target).equals(before), 'a hand-saved UTF-16 file was replaced');
  assert.ok(fs.existsSync(path.join(dir, 'output', 'in (2).lua')), r.stderr.slice(-600));
});

t('a folder drop keeps a result file it did not write and says where its own went', () => {
  // the route a dropped folder takes is deobx.js, not the core, and its summary is what both
  // the user and auto-decompile.py read: pointing that summary at the reserved-away file would
  // have named somebody else's bytes as this run's result.
  const dir = keepDir('drop', { 'x.lua': 'print(1)\n', 'deob_output/x.out.lua': FOREIGN });
  const r = run([path.join(dir, 'x.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout.slice(-800) + r.stderr.slice(-400));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'deob_output', 'x.out.lua'), 'utf8'), FOREIGN);
  const moved = path.join(dir, 'deob_output', 'x.out (2).lua');
  assert.ok(fs.existsSync(moved), r.stdout.slice(-900));
  assert.ok(r.stdout.includes('x.out (2).lua'), r.stdout.slice(-900));
  // the name alone would still leave the user hunting for their own bytes: this line is the
  // only place the run says *why* it did not write the plain name.
  assert.ok(/something this tool did not write/.test(r.stdout), r.stdout.slice(-900));
});

t('the folder-drop notice comes in the language the run was told to use', () => {
  // #159 was the same defect on the other side of the pipe: a key present in one table and
  // missing in the other prints `undefined` to a user who cannot read the reason anyway.
  const dir = keepDir('dropzh', { 'x.lua': 'print(1)\n', 'deob_output/x.out.lua': FOREIGN });
  const zh = run([path.join(dir, 'x.lua'), '--lang', 'zh']);
  assert.strictEqual(zh.status, 0, zh.stdout.slice(-800) + zh.stderr.slice(-400));
  assert.ok(!/undefined/.test(zh.stdout), zh.stdout.slice(-900));
  assert.ok(zh.stdout.includes('這個位置已經有一個「不是本工具寫出來的檔案」'), zh.stdout.slice(-900));
  assert.ok(zh.stdout.includes('x.out (2).lua'), zh.stdout.slice(-900));
});

t('an output folder the OS refuses fails one file, not the whole drop', () => {
  // #266 was measured with a real ACL deny (icacls `(WD,AD)`: creating a file is refused while
  // stat and read keep working - scratch/p504_probe265_batchdenied.log). The portable same-shape
  // state is `deob_output` already being a FILE: mkdirSync throws the same way, and before the fix
  // that throw escaped runOne, rejected the promise main() was awaiting inside the file loop, and
  // killed the batch - 0 of 3 inputs attempted, no summary, and the single line printed named
  // x.log.txt, a sidecar nobody had asked for.
  const dir = keepDir('nowrite', {
    'x.lua': 'print(1)\n', 'y.lua': 'print(2)\n', 'deob_output': 'this is a file, not a folder\n',
  });
  const r = run([dir, '--lang', 'en']);
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 1, out.slice(-800));
  assert.ok(/output folder refuses writes/.test(out), out.slice(-800));
  assert.ok(/x\.lua/.test(out) && /y\.lua/.test(out),
    'both inputs have to be answered, not just the first one: ' + out.slice(-800));
  assert.ok(/== summary ==/.test(out), 'the batch still has to count what it lost: ' + out.slice(-800));
  assert.ok(/some files failed/.test(out), out.slice(-800));
  // no delivery promise for a file that was never written, and no crash text either
  assert.ok(!/log: null|output: null/.test(out), out.slice(-800));
  // and it must not announce a section for the contents of that log either: the tail line prints
  // its own `-- last 30 log lines --` header before reading the file, so asking for the tail of a
  // sidecar that was never created is a header over an empty body (measured as the reason this
  // assertion is needed - without it the neuter of that `&& r.log` was invisible to this test).
  assert.ok(!/last 30 log lines|記錄檔最後/.test(out),
    'the run printed a log-tail section for a log it never wrote: ' + out.slice(-800));
  assert.ok(!/^\s+at /m.test(out), out.slice(-800));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'deob_output'), 'utf8'),
    'this is a file, not a folder\n', 'the run replaced the user file that blocked it');
  // and it must not end by telling the user to send us the two files it never wrote
  assert.ok(!/send the log file/.test(out), 'the hint points at a log and an output that do not exist');
});

t('a log the run cannot append to still cannot kill the batch', () => {
  // Why this test reads the source instead of spawning: the prep pass opens the log with
  // `writeFileSync(log, '')` and the tee writer opens the SAME path with `appendFileSync`, so the
  // only thing that can differ between them is time. Measured 2026-10-12
  // (scratch/p510_probe_adddeny.log): every ACE that refuses the append also refuses the create
  // (deny (AD) on the file kills both, because libuv maps 'w' to GENERIC_WRITE, which includes
  // FILE_APPEND_DATA; deny (WD) is the mirror image - it kills the create and lets the append
  // through). So no filesystem state on this machine makes one fail while the other succeeds, and
  // what is left - a disk that fills mid-run, a policy that flips mid-run - is not schedulable by a
  // test. The guarantee is therefore pinned structurally: the front end has exactly one append
  // writer and it cannot throw outward. Take the `try` away and this is red.
  const src = fs.readFileSync(X, 'utf8');
  const calls = src.split(/\r?\n/).filter((ln) => ln.includes('fs.appendFileSync('));
  assert.strictEqual(calls.length, 1,
    'every log write must go through the guarded helper, found: ' + JSON.stringify(calls));
  assert.ok(/try \{ fs\.appendFileSync\(log, data\); \} catch/.test(calls[0]),
    'the single append writer is no longer wrapped: ' + calls[0]);
});

t('the front end carries one message per language, in the same order', () => {
  const src = fs.readFileSync(X, 'utf8');
  const keys = (lang) => {
    const at = src.indexOf(`  ${lang}: {`);
    assert.ok(at > 0, `deobx.js has no ${lang} message table`);
    const body = src.slice(at + `  ${lang}: {`.length, src.indexOf('\n  }', at)).replace(/'(?:[^'\\]|\\.)*'/g, "''");
    return body.match(/\w+(?=:)/g);
  };
  const zh = keys('zh'), en = keys('en');
  assert.ok(zh && zh.length > 20, `zh table unreadable: ${zh}`);
  assert.deepStrictEqual(en, zh, 'one table has a key the other lacks');
  for (const k of ['kept', 'renamed']) assert.ok(zh.includes(k), `${k} is not in both tables`);
});

// #244 - the one place "we wrote it" is not enough to allow a replace. The corridor is named by
// the core's own default output folder (`sample/x.lua` -> `sample/output/x.lua`); the front end
// writes `deob_output/`, so it has no corridor case and prints the #243 sentence for everything
// it moves aside.
const CORRIDOR = path.join(__dirname, '..', 'sample', 'output');
const PROBE = 'zz_delivery_probe';
const OWN_REPORT = '-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n-- written by an earlier run, checked by hand afterwards\nlocal keep = 1\n';
const inCorridor = (name) => path.join(CORRIDOR, name);
// The fixture lives in the real corridor because that is what the rule names; it is created by
// this test, lives under a name no answer uses, and is removed again below, so a broken guard
// can only destroy the test's own bytes - never one of the ten shipped reference answers.
const withCorridorProbe = (fn) => {
  fs.mkdirSync(CORRIDOR, { recursive: true });
  for (const f of fs.readdirSync(CORRIDOR)) if (f.startsWith(PROBE)) fs.rmSync(inCorridor(f));
  fs.writeFileSync(inCorridor(`${PROBE}.lua`), OWN_REPORT);
  fs.writeFileSync(path.join(CORRIDOR, '..', `${PROBE}.lua`), 'print(1)\n');
  try { return fn(); } finally {
    fs.rmSync(path.join(CORRIDOR, '..', `${PROBE}.lua`), { force: true });
    for (const f of fs.readdirSync(CORRIDOR)) if (f.startsWith(PROBE)) fs.rmSync(inCorridor(f));
  }
};

t('a reference answer in sample/output is never replaced by a later run', () => {
  // the measured clobber: `node deob.js sample/x.lua` delivers into sample/output/, and the
  // answer that was already there carried our own status line, so the #243 rule alone called it
  // ours to overwrite. Inside this corridor a name that exists is not a name we may reuse.
  withCorridorProbe((before) => {
    const r = runCore([path.join(CORRIDOR, '..', `${PROBE}.lua`), '--lang', 'en']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr.slice(-500));
    assert.strictEqual(fs.readFileSync(inCorridor(`${PROBE}.lua`), 'utf8'), OWN_REPORT,
      'a hand-checked reference answer was replaced by this run');
    const moved = inCorridor(`${PROBE} (2).lua`);
    assert.ok(fs.existsSync(moved), r.stderr.slice(-700));
    assert.ok(fs.readFileSync(moved, 'utf8').startsWith('-- Devirtualization status:'), 'the run still delivered');
    assert.ok(/reference answer kept for comparison/.test(r.stderr), r.stderr.slice(-700));
    assert.ok(!/not this tool's report/.test(r.stderr), 'the notice blamed the answer on somebody else, and it is ours');
    assert.deepStrictEqual(fs.readdirSync(CORRIDOR).filter((f) => f.startsWith(PROBE)),
      [`${PROBE} (2).lua`, `${PROBE}.lua`].sort(), 'the probe left files behind in the shipped corpus');
  });
});

t('the sample/output notice comes in the language the run was told to use', () => {
  const r = withCorridorProbe(() => runCore([path.join(CORRIDOR, '..', `${PROBE}.lua`), '--lang', 'zh']));
  assert.strictEqual(r.status, 0, r.stdout + r.stderr.slice(-500));
  assert.ok(!/undefined/.test(r.stderr), r.stderr.slice(-700));
  assert.ok(r.stderr.includes('那一份是留下來比對的參考答案'), r.stderr.slice(-700));
});

t('a folder handed to -o is refused, not written beside', () => {
  // replaceable() lets a directory through untouched on purpose: reserve() has no way to know what
  // the caller wants a folder for, and the write is what has to notice. Without that line the walk
  // invents `a_folder (2)` and delivers a file nobody asked for, turning a refusal into a result.
  const dir = keepDir('isdir', { 'in.lua': 'print(1)\n' });
  const target = path.join(dir, 'a_folder');
  fs.mkdirSync(target);
  const r = runCore([path.join(dir, 'in.lua'), '-o', target, '--lang', 'en']);
  assert.notStrictEqual(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
  assert.ok(/EISDIR|directory/.test(r.stderr), r.stderr.slice(-600));
  assert.deepStrictEqual(fs.readdirSync(target).filter((f) => f.endsWith('.lua')), [], 'wrote into the folder');
  assert.ok(!fs.existsSync(`${target} (2)`), 'invented a result beside the folder instead of refusing');
});

t('a run walks past every name that is not its own and still gives each input its own result', () => {
  const dir = keepDir('twice', {
    'x.lua': 'print(1)\n', 'x.txt': 'print(2)\n',
    'deob_output/x.out.lua': FOREIGN, 'deob_output/x.out (2).lua': FOREIGN,
  });
  const r = run([path.join(dir, 'x.lua'), path.join(dir, 'x.txt'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout.slice(-800) + r.stderr.slice(-400));
  for (const name of ['x.out.lua', 'x.out (2).lua']) {
    assert.strictEqual(fs.readFileSync(path.join(dir, 'deob_output', name), 'utf8'), FOREIGN, name);
  }
  // the second input's own name was free all along: one input walking aside must not push the
  // other one off its plain result name
  assert.ok(fs.existsSync(path.join(dir, 'deob_output', 'x.txt.out.lua')), r.stdout.slice(-900));
  assert.ok(fs.existsSync(path.join(dir, 'deob_output', 'x.out (3).lua')), r.stdout.slice(-900));
  assert.ok(r.stdout.includes('x.out (3).lua') && r.stdout.includes('x.txt.out.lua'), r.stdout.slice(-900));
});

// #263 - the walk has to keep walking past a folder. Measured 2026-10-11 (scratch/p457_probe263.log):
// with a directory sitting at `X (2).lua`, reserve() answered "may write", announced its own delivery
// there, and the write then died with EISDIR - a [!] line pointing at a path that holds a folder, no
// result at all, exit 1. `-o <folder>` above is the same question asked by the user instead of the
// walk, and there the answer has to stay "refuse", which is why one boolean separates the two.
t('a folder in the numbered chain is a taken slot, not a delivery', () => {
  const dir = keepDir('walk', { 'in.lua': 'print(1)\n', 'mine.lua': FOREIGN });
  fs.mkdirSync(path.join(dir, 'mine (2).lua'));
  const r = runCore([path.join(dir, 'in.lua'), '-o', path.join(dir, 'mine.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
  assert.ok(!/failed on/.test(r.stdout + r.stderr), (r.stdout + r.stderr).slice(-700));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'mine.lua'), 'utf8'), FOREIGN, "the user's file was replaced");
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'mine (2).lua')), [], 'delivered into the folder');
  const got = path.join(dir, 'mine (3).lua');
  assert.ok(fs.existsSync(got), r.stderr.slice(-700));
  assert.ok(fs.readFileSync(got, 'utf8').startsWith('-- Devirtualization status:'), 'the run still delivered its report');
  assert.ok(/delivers to .*mine \(3\)\.lua/.test(r.stderr), r.stderr.slice(-700));
});

t('the dropped-folder route walks past a folder in its chain and its summary names the real file', () => {
  // the same hole one route over, where what the user reads is the summary line: it used to name
  // `x.out (2).lua`, which was a folder, next to a run that delivered nothing and exited 1.
  const dir = keepDir('walkdrop', { 'x.lua': 'print(1)\n', 'deob_output/x.out.lua': FOREIGN });
  fs.mkdirSync(path.join(dir, 'deob_output', 'x.out (2).lua'));
  const r = run([path.join(dir, 'x.lua'), '--lang', 'en']);
  assert.strictEqual(r.status, 0, r.stdout.slice(-900) + r.stderr.slice(-400));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'deob_output', 'x.out.lua'), 'utf8'), FOREIGN);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'deob_output', 'x.out (2).lua')), [], 'delivered into the folder');
  const got = path.join(dir, 'deob_output', 'x.out (3).lua');
  assert.ok(fs.existsSync(got), r.stdout.slice(-900));
  assert.ok(r.stdout.includes('x.out (3).lua'), r.stdout.slice(-900));
});

t('a directory answers "may write" to the name it was handed and "taken" to one the walk invented', () => {
  // the rule as the module itself states it, so the two branches cannot both be satisfied by
  // accident: the refusal at `-o <folder>` and the skip at `<name> (2)` are different questions.
  const delivery = require(path.join(__dirname, '..', 'src', 'delivery.js'));
  const dir = keepDir('both', { 'in.lua': 'print(1)\n', 'mine.lua': FOREIGN });
  const folder = path.join(dir, 'a_folder');
  fs.mkdirSync(folder);
  const slot = path.join(dir, 'mine (2).lua');
  fs.mkdirSync(slot);
  assert.strictEqual(delivery.blocked(folder), null, 'the caller-named folder must reach its own write');
  assert.strictEqual(delivery.blocked(folder, true), 'notfile', 'a folder the walk landed on is a taken slot');
  assert.strictEqual(delivery.reserve(folder), folder, 'the walk must not move a caller-named folder aside');
  assert.strictEqual(delivery.reserve(path.join(dir, 'mine.lua')), path.join(dir, 'mine (3).lua'));
});

t('a reader numbering its own locals is not reported as a protector (measured 2026-11-02)', () => {
  // Evidence: scratch/p687_renamed_probe.log - 0 of the 2,244 plain-text files in the shipped
  // tree trip `renamed_locals`, and the one file that does trip it is jte_dec's RESTORED source
  // of the vendored defense_witches/game.lua: 328 matches whose distinct names are only `_vN`
  // (303) and `_tN` (25); unluac-rs writes `_GN` in the same run (scratch/p687_renamed_shapes.log).
  // Reading a decompiler's slot numbering as a protector's renaming is what called that restored
  // script an "unknown obfuscator" and sent it to the sandbox - scratch/p687_renamed_ab.log holds
  // the `--detect` line before (`unknown obfuscator (behaviour trace only)`) and after
  // (`no protection detected`) for the very same 74,662 B file. The negative control is the
  // load-bearing half: names that are NOT one of these readers' shapes must still be reported,
  // or this "fix" would simply bury the feature it was written for.
  const { features } = require('../src/fingerprint');
  const ids = (s) => features(s).map((f) => f.id);
  const numbered = Array.from({ length: 328 }, (_, i) => `local _v${i % 60} = ${i}`).join('\n');
  const numberedT = Array.from({ length: 328 }, (_, i) => `local _t${i % 60} = ${i}`).join('\n');
  const numberedG = Array.from({ length: 328 }, (_, i) => `local _G${i % 60} = ${i}`).join('\n');
  const protector = Array.from({ length: 328 }, (_, i) => `local _q7z${i % 90} = ${i}`).join('\n');
  for (const shape of [numbered, numberedT, numberedG]) {
    assert.ok(!ids(shape).includes('renamed_locals'),
      `a reader's own numbering must not read as renaming: ${ids(shape).join(',')}`);
  }
  assert.ok(ids(protector).includes('renamed_locals'),
    'machine names that are not one of these shapes must still be reported');
});

console.log(n + ' tests passed');
if (bad.length) { console.log(`${bad.length} FAILED: ${bad.join(', ')}`); process.exitCode = 1; }

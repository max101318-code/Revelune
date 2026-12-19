'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const E = require('../src/engines');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eng_'));
const inp = path.join(tmp, 'in.lua'); fs.writeFileSync(inp, '-- MoonSec test\nprint(1)');
const fake = path.join(tmp, 'fake.js');
fs.writeFileSync(fake, 'const fs=require("fs");fs.writeFileSync(process.argv[3], "-- out of "+fs.readFileSync(process.argv[2],"utf8").length);');
const eng = [
  { name: 'a', enabled: true, detect: ['MoonSec'], cmd: ['node', fake, '{input}', '{output}'] },
  { name: 'off', enabled: false, detect: ['MoonSec'], cmd: ['node', fake, '{input}', '{output}'] },
  { name: 'bad', enabled: true, detect: [], cmd: ['node', '-e', 'process.exit(3)'] },
  { name: 'unset', enabled: true, detect: [], cmd: ['node', '$NOPE_DIR/x.js', '{input}', '{output}'] },
];
t('detect picks the enabled matching engine', () => assert.strictEqual(E.pick(eng, fs.readFileSync(inp, 'utf8')).name, 'a'));
t('disabled engines are never auto-picked', () => assert.strictEqual(E.pick(eng.slice(1,2), 'MoonSec'), null));
t('--engine forces even a disabled one', () => assert.strictEqual(E.pick(eng, 'x', 'off').name, 'off'));
t('unknown forced engine throws', () => assert.throws(() => E.pick(eng, 'x', 'zzz')));
t('detectAll returns every enabled match in config order (hybrid)', () => {
  const two = [
    { name: 'outer', enabled: true, detect: ['MoonSec'], cmd: [] },
    { name: 'inner', enabled: true, detect: ['IronBrew'], cmd: [] },
    { name: 'off2', enabled: false, detect: ['MoonSec'], cmd: [] },
  ];
  const src = '-- MoonSec outer\n-- IronBrew inner\nprint(1)';
  assert.deepStrictEqual(E.detectAll(two, src).map((e) => e.name), ['outer', 'inner']);
  assert.strictEqual(E.pick(two, src).name, 'outer'); // pick stays first-match
  assert.deepStrictEqual(E.detectAll(two, '-- only MoonSec\nprint(1)').map((e) => e.name), ['outer']);
});
t('detectAll full-source scan finds a signature past the 200KB head', () => {
  const one = [{ name: 'tail', enabled: true, detect: ['TAILMARK'], cmd: [] }];
  const src = '-- head\n' + 'x = 1\n'.repeat(40000) + '-- TAILMARK\n';
  assert.strictEqual(E.detectAll(one, src).length, 0); // head-only by default
  assert.strictEqual(E.detectAll(one, src, { full: true }).length, 1);
});
t('successful run returns the output file', () => {
  const r = E.run(eng[0], inp, path.join(tmp, 'o', 'out.lua')); assert.ok(r.ok); assert.ok(fs.readFileSync(r.path, 'utf8').startsWith('-- out of'));
});
t('non-zero exit is reported, not thrown', () => { const r = E.run(eng[2], inp, path.join(tmp, 'b.lua')); assert.ok(!r.ok && /exited 3/.test(r.log)); });
t('unset env path is reported, not run', () => { delete process.env.NOPE_DIR; const r = E.run(eng[3], inp, path.join(tmp, 'c.lua')); assert.ok(!r.ok); });
t('key passes through {key}', () => assert.strictEqual(E.expand('{key}', { key: 'K' }), 'K'));

// --- chaining, produces, cwd ---
const bc = path.join(tmp, 'bc.js');   // fake "bytecode" producer
fs.writeFileSync(bc, 'require("fs").writeFileSync(process.argv[3], "BYTECODE:" + require("fs").readFileSync(process.argv[2],"utf8"))');
const dec = path.join(tmp, 'dec.js'); // fake decompiler: only accepts BYTECODE input
fs.writeFileSync(dec, 'const fs=require("fs");const t=fs.readFileSync(process.argv[2],"utf8");if(!t.startsWith("BYTECODE:"))process.exit(5);fs.writeFileSync(process.argv[3],"-- decompiled "+t.slice(9))');
const own = path.join(tmp, 'own.js'); // tool that picks its own output path (<input>_deobf.lua)
fs.writeFileSync(own, 'const fs=require("fs");fs.writeFileSync(process.argv[2].slice(0,-4)+"_deobf.lua","-- own path")');
const all = [
  { name: 'bc', enabled: true, detect: ['MoonSec'], cmd: ['node', bc, '{input}', '{output}'], bytecode: true, then: 'dec' },
  { name: 'dec', enabled: true, detect: [], cmd: ['node', dec, '{input}', '{output}'] },
  { name: 'loop', enabled: true, detect: [], cmd: ['node', bc, '{input}', '{output}'], then: 'loop' },
  { name: 'own', enabled: true, detect: [], cmd: ['node', own, '{input}'], produces: '{inputbase}_deobf.lua' },
  { name: 'cwdtest', enabled: true, detect: [], cmd: ['node', '-e', 'require("fs").writeFileSync(process.argv[1], process.cwd())', '{output}'], cwd: tmp },
  { name: 'missing', enabled: true, detect: [], cmd: ['node', bc, '{input}', '{output}'], then: 'nope' },
];
t('chain: bytecode engine feeds the decompiler', () => {
  const r = E.runChain(all, all[0], inp, path.join(tmp, 'chain', 'o.lua'));
  assert.ok(r.ok, r.log); assert.deepStrictEqual(r.chain, ['bc', 'dec']);
  assert.ok(fs.readFileSync(r.path, 'utf8').startsWith('-- decompiled'));
  assert.ok(!fs.existsSync(path.join(tmp, 'chain', 'o.lua.bc.bin')), 'intermediate file is cleaned up');
});
t('chain: decompiler failure is reported', () => {
  const r = E.runChain(all, all[1], inp, path.join(tmp, 'd.lua'));   // decompiler on non-bytecode input
  assert.ok(!r.ok && /exited 5/.test(r.log));
});
t('chain: loops are cut off', () => assert.ok(!E.runChain(all, all[2], inp, path.join(tmp, 'l.lua')).ok));
t('chain: missing "then" engine is reported', () => assert.ok(/not found/.test(E.runChain(all, all[5], inp, path.join(tmp, 'm.lua')).log)));
t('produces: tool-chosen output path is copied to {output}', () => {
  const r = E.run(all[3], inp, path.join(tmp, 'own_out.lua')); assert.ok(r.ok, r.log); assert.strictEqual(fs.readFileSync(r.path, 'utf8'), '-- own path');
});
t('cwd is honoured', () => {
  const out = path.join(tmp, 'cwd.txt'); const r = E.run(all[4], inp, out); assert.ok(r.ok, r.log);
  assert.strictEqual(fs.realpathSync(fs.readFileSync(out, 'utf8')), fs.realpathSync(tmp));
});

// --- stdout:true engines (unluac/cLuaDecompiler print the result instead of writing a file) ---
const so = path.join(tmp, 'so.js'); // prints result, writes nothing
fs.writeFileSync(so, 'process.stdout.write("-- from stdout " + require("fs").readFileSync(process.argv[2], "utf8").length)');
const sow = path.join(tmp, 'sow.js'); // prints AND writes its own file: the file must win
fs.writeFileSync(sow, 'const fs=require("fs");fs.writeFileSync(process.argv[3],"-- file");process.stdout.write("-- stdout")');
const soe = path.join(tmp, 'soe.js'); // prints, then exits non-zero: no output may be captured
fs.writeFileSync(soe, 'process.stdout.write("-- partial");process.exit(4)');
const soEngines = [
  { name: 'so', enabled: true, detect: [], cmd: ['node', so, '{input}'], stdout: true },
  { name: 'sow', enabled: true, detect: [], cmd: ['node', sow, '{input}', '{output}'], stdout: true },
  { name: 'soe', enabled: true, detect: [], cmd: ['node', soe, '{input}'], stdout: true },
];
t('stdout engine: stdout is captured into {output}', () => {
  const r = E.run(soEngines[0], inp, path.join(tmp, 'so.lua')); assert.ok(r.ok, r.log);
  assert.ok(fs.readFileSync(r.path, 'utf8').startsWith('-- from stdout'));
});
t('stdout engine: a real output file is not overwritten', () => {
  const r = E.run(soEngines[1], inp, path.join(tmp, 'sow.lua')); assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(r.path, 'utf8'), '-- file');
});
t('stdout engine: non-zero exit captures nothing', () => {
  const out = path.join(tmp, 'soe.lua');
  const r = E.run(soEngines[2], inp, out);
  assert.ok(!r.ok && /exited 4/.test(r.log));
  assert.ok(!fs.existsSync(out), 'failed run must not leave captured stdout behind');
});
t('bytecode magic detect regexes from engines.json work on latin1 source', () => {
  const lua51 = Buffer.from([0x1b, 0x4c, 0x75, 0x61, 0x51, 0x00]).toString('latin1');
  // Luau bytecode opens with its bare BCVersion byte; engines.js re-reads the registry's
  // `\u0000luau` row through the shared table, so this checks what the matcher really does.
  const luau = Buffer.from([0x0e, 0x03, 0x00, 0x00, 0x01]).toString('latin1');
  const nulLuau = Buffer.from([0x00, 0x6c, 0x75, 0x61, 0x75, 0x05]).toString('latin1');
  const luauRe = E.detectPattern('\\u0000luau');
  assert.ok(luauRe.test(luau), 'a current Luau dump must reach the Luau engines');
  assert.ok(!luauRe.test(nulLuau), 'version 0 is the compilation-error container, not code');
  assert.ok(!luauRe.test('-- source\nprint(1)'));
  assert.ok(!luauRe.test(Buffer.from([0x09, 0x00, 0x6c, 0x6f, 0x63, 0x61]).toString('latin1')));
  assert.ok(new RegExp('\\u001bLua').test(lua51));
  const luajit = Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x01, 0x00]).toString('latin1');
  assert.ok(new RegExp('\\u001bLJ').test(luajit));
  assert.ok(!new RegExp('\\u001bLJ').test(lua51));
  assert.ok(!new RegExp('\\u001bLua').test('-- source\nprint(1)'));
});

// --- #76 the engine must never be handed the user's own file ---
const NODE = process.execPath;
t('an engine gets a staged .lua copy, never the file the user dropped in', () => {
  const user = path.join(tmp, 'user', '美團混淆.lua');
  fs.mkdirSync(path.dirname(user), { recursive: true });
  const original = '-- 原始\nprint("玩家名稱")\n';
  fs.writeFileSync(user, original, 'utf8');
  // a tool that destroys the path it is given (pol.py rewrites its input when the name has
  // no .lua ending) and reports back what that path was
  const eat = path.join(tmp, 'eat.js');
  fs.writeFileSync(eat, 'const fs=require("fs");fs.writeFileSync(process.argv[3],process.argv[2]);' +
    'fs.writeFileSync(process.argv[2],"OVERWRITTEN BY THE TOOL")');
  const e = { name: 'eat', enabled: true, detect: [], cmd: [NODE, eat, '{input}', '{output}'] };
  const out = path.join(tmp, 'stage', 'o.lua');
  const r = E.run(e, user, out);
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(user, 'utf8'), original, 'the engine modified the file the user handed in');
  const seen = fs.readFileSync(out, 'utf8');
  assert.ok(/\.engine\.lua$/.test(seen), `the tool should see a staged .lua copy, saw ${seen}`);
  assert.ok(!/[^\x20-\x7e]/.test(seen), `the staged name must stay ASCII, saw ${seen}`);
  assert.ok(!fs.existsSync(seen), 'the staged copy is cleaned up after the run');
});

t('a chained intermediate without a .lua ending is handed over as .lua', () => {
  const spy = path.join(tmp, 'spy.js');
  fs.writeFileSync(spy, 'const fs=require("fs");fs.writeFileSync(process.argv[3],process.argv[2])');
  const bcE = path.join(tmp, 'bce.js');
  fs.writeFileSync(bcE, 'require("fs").writeFileSync(process.argv[3],"BYTECODE")');
  const all = [
    { name: 'producer', enabled: true, detect: [], cmd: [NODE, bcE, '{input}', '{output}'], bytecode: true, then: 'reader' },
    { name: 'reader', enabled: true, detect: [], cmd: [NODE, spy, '{input}', '{output}'] },
  ];
  const out = path.join(tmp, 'chain2', 'o.lua');
  const r = E.runChain(all, all[0], inp, out);
  assert.ok(r.ok, r.log);
  const handed = fs.readFileSync(out, 'utf8');
  assert.ok(/\.engine\.lua$/.test(handed), `the second engine saw ${handed}, expected a staged .lua copy`);
  assert.ok(!/\.bin$/.test(handed), 'the .bin intermediate is not what the tool is pointed at');
});

t('a console-REPL engine is driven through the line it reads from stdin', () => {
  const repl = path.join(tmp, 'repl.js');
  fs.writeFileSync(repl, 'const fs=require("fs");let d="";process.stdin.on("data",c=>d+=c);' +
    'process.stdin.on("end",()=>{const a=d.trim().split(" ");' +
    'fs.writeFileSync(a[a.length-1],d.trim());});');
  const e = { name: 'repl', enabled: true, detect: [], cmd: [NODE, repl],
    stdin: 'deobf -t ib2 -f {input} -o {output}' };
  const out = path.join(tmp, 'repl', 'o.lua');
  const r = E.run(e, inp, out);
  assert.ok(r.ok, r.log);
  const got = fs.readFileSync(out, 'utf8').trim();
  const parts = got.split(' ');
  assert.strictEqual(parts[0], 'deobf', got);
  assert.strictEqual(parts[2], 'ib2', got);
  assert.ok(parts[4].endsWith('in.engine.lua'), `the line should carry the staged input, saw ${got}`);
  assert.strictEqual(parts[6], out, `the line should end with {output}=${out}, saw ${got}`);
});

t('a stdin engine is handed its command line as bytes of our own', () => {
  // spawnSync encodes a string `input` with the same `encoding` option it was given, and
  // 'buffer' is not a legal encoding there: the run died in Buffer.from before the engine
  // read a byte. The test above proves the line arrives; this one is the guard for the
  // conversion, and it goes red the moment `input` goes back to a bare string.
  const repl = path.join(tmp, 'repl2.js');
  fs.writeFileSync(repl, 'const fs=require("fs");let d=Buffer.alloc(0);' +
    'process.stdin.on("data",c=>d=Buffer.concat([d,c]));' +
    'process.stdin.on("end",()=>{fs.writeFileSync(d.toString("utf8").trim().split(" ").pop(),"STDIN_OK");});');
  const e = { name: 'repl2', enabled: true, detect: [], cmd: [NODE, repl],
    stdin: 'deobf -f {input} -o {output}' };
  const out = path.join(tmp, 'repl2', 'o.lua');
  let threw = null, r = null;
  try { r = E.run(e, inp, out); } catch (x) { threw = x; }
  assert.strictEqual(threw, null, `the engine call threw: ${threw && threw.message}`);
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'STDIN_OK');
});

t('a REPL engine is refused when its output path has a space or a non-ASCII character', () => {
  const e = { name: 'repl', enabled: true, detect: [], cmd: [NODE, '-e', '0'],
    stdin: 'deobf -t ib2 -f {input} -o {output}' };
  const bad = E.run(e, inp, path.join(tmp, 'repl space', 'o.lua'));
  assert.ok(!bad.ok, 'a spaced path must be refused, not attempted');
  assert.ok(/split on spaces/.test(bad.log), bad.log);
  const cjk = E.run(e, inp, path.join(tmp, 'repl', '輸出.lua'));
  assert.ok(!cjk.ok && /split on spaces/.test(cjk.log), cjk.log);
});

t('an engine that crashes after writing its file is only forgiven when it declares that', () => {
  const crash = path.join(tmp, 'crash.js');
  fs.writeFileSync(crash, 'require("fs").writeFileSync(process.argv[3],"-- complete file");process.exit(7)');
  const out = path.join(tmp, 'crash.lua'), out2 = path.join(tmp, 'crash2.lua');
  const strict = { name: 'strict', enabled: true, detect: [], cmd: [NODE, crash, '{input}', '{output}'] };
  assert.ok(!E.run(strict, inp, out).ok, 'a non-zero exit is a failure for an ordinary engine');
  const lenient = Object.assign({}, strict, { name: 'lenient', outputBeforeCrash: true });
  const r = E.run(lenient, inp, out2);
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(out2, 'utf8'), '-- complete file');
  assert.ok(/exited 7 after writing/.test(r.log), r.log);
});

t('a chain that strips its layer but fails the decompiler keeps the stripped output', () => {
  const producer = path.join(tmp, 'producer.js');
  fs.writeFileSync(producer, 'require("fs").writeFileSync(process.argv[3],"STRIPPED-BYTECODE")');
  const all = [
    { name: 'strip', enabled: true, detect: [], cmd: [NODE, producer, '{input}', '{output}'], bytecode: true, then: 'nodecompiler' },
    { name: 'nodecompiler', enabled: true, detect: [], cmd: [NODE, '-e', 'process.exit(4)'] },
  ];
  const out = path.join(tmp, 'keep', 'o.lua');
  const r = E.runChain(all, all[0], inp, out);
  assert.ok(!r.ok, 'the run did not produce source');
  assert.ok(r.keptBytecode && fs.existsSync(r.keptBytecode), 'the stripped layer must not be deleted with the work folder');
  assert.strictEqual(fs.readFileSync(r.keptBytecode, 'utf8'), 'STRIPPED-BYTECODE');
  assert.ok(/stripped output is kept/.test(r.log), r.log);
});

const promDetect = require('../decompiler-tools/2-deobfuscators/Prometheus-Deobfuscator-Fixed/src/detect/prometheus');
const promParse = require('../decompiler-tools/2-deobfuscators/Prometheus-Deobfuscator-Fixed/src/lua/parser').parse;
const promCli = path.join(__dirname, '..', 'decompiler-tools', '2-deobfuscators',
  'Prometheus-Deobfuscator-Fixed', 'bin', 'pdeobf.js');
t('Prometheus detector refuses ordinary Lua and Luau without creating output', () => {
  const samples = [
    'local a,b=1,2', 'local t={1;2}', 'local a,b,c,d=1,2,3,4',
    'local t={1;2;3} local u={4;5;6}', 'local t={1,2;3,4}',
    'local function f(...) return ... end return f(...)',
    'local t=setmetatable({}, {__add=function(a,b) return a end})',
    'for i=1,10 do print(i) end',
    'local x=0 while x<3 do x=x+1 if x<2 then print(x) end end',
    'local s="\\065\\066\\067" print(s)',
    'local n=0xAbCd print(n)',
    'local m=35184372088832 local p=257 local s="\\001" return m,p,s',
    'type X = {x: number}\nlocal function f(a: X): number return a.x end',
    'export type Props = {label: string?}\nreturn function(p: Props) return p.label end',
    'local t: {number} = {1, 2, 3}\nfor i, v in ipairs(t) do print(i, v) end',
  ];
  for (let i = 0; i < samples.length; i++) {
    const source = samples[i];
    let chunk = null;
    try { chunk = promParse(source); } catch (_) {}
    const report = promDetect.identify(source, chunk);
    assert.strictEqual(report.prometheus, false, `${i}: ${JSON.stringify(report.evidence)}`);
    const input = path.join(tmp, `prom-negative-${i}.lua`);
    const output = path.join(tmp, `prom-negative-${i}.out.lua`);
    fs.writeFileSync(input, source, 'utf8');
    const r = require('child_process').spawnSync(NODE, [promCli, input, '-o', output, '-q'],
      { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(r.status, 3, `${i}: rc=${r.status} ${r.stderr}`);
    assert.strictEqual(fs.existsSync(output), false, `${i}: wrong-brand output was written`);
    assert.ok(/not prometheus/.test(r.stderr), `${i}: ${r.stderr}`);
  }
});

t('Prometheus CLI never writes an empty forced lift', () => {
  const input = path.join(tmp, 'prom-empty.lua');
  const output = path.join(tmp, 'prom-empty.out.lua');
  fs.writeFileSync(input, '', 'utf8');
  const r = require('child_process').spawnSync(NODE, [promCli, input, '--force', '-o', output, '-q'],
    { encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 1, r.stderr);
  assert.ok(/no source statements/.test(r.stderr), r.stderr);
  assert.strictEqual(fs.existsSync(output), false);
});

t('DEOB_ROOT and DEOB_TOOLS resolve to the bundle without any setup', () => {
  assert.ok(process.env.DEOB_ROOT && fs.existsSync(path.join(process.env.DEOB_ROOT, 'engines.json')), process.env.DEOB_ROOT);
  const tools = E.expand('$DEOB_TOOLS');
  assert.ok(tools.indexOf('decompiler-tools') > 0, tools);
  assert.ok(fs.existsSync(tools.replace(/\//g, path.sep)), tools);
});
t('an engine that cannot start here is refused before anything is staged', () => {
  const child = path.join(tmp, 'winonly.js');
  fs.writeFileSync(child, "Object.defineProperty(process,'platform',{value:'linux'});" +
    'const E=require(process.argv[2]);' +
    'const r=E.run({name:"winonly",enabled:true,detect:[],' +
    'cmd:["Q:/nowhere/Unluau.CLI.exe","{input}","{output}"]},process.argv[3],process.argv[4]);' +
    'console.log(JSON.stringify([r.ok,r.log]));');
  const dir = path.join(tmp, 'refused');
  const r = require('child_process').spawnSync(NODE,
    [child, path.join(__dirname, '..', 'src', 'engines.js'), path.join(tmp, 'no-such-file.lua'),
     path.join(dir, 'o.lua')], { encoding: 'utf8' });
  const [ok, log] = JSON.parse(r.stdout.trim());
  assert.strictEqual(ok, false, r.stdout);
  assert.ok(/Windows 執行檔/.test(log), `the platform reason is missing: ${log}`);
  assert.ok(!/ENOENT/.test(log), `the real reason was hidden behind a file error: ${log}`);
  assert.ok(!fs.existsSync(dir), 'a refused engine must not stage a copy beside the output');
});
t('no engine path depends on TOOLS_DIR, which nothing ever sets', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'engines.json'), 'utf8');
  assert.ok(!/\$TOOLS_DIR/.test(raw), 'an engine still names $TOOLS_DIR, and expand() turns that into an empty string');
});
t('every bundled-tool path an engine names either exists or the label says it must be built', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'engines.json'), 'utf8'));
  for (const e of data.engines) {
    for (const token of (e.cmd || []).concat([e.cwd].filter(Boolean))) {
      if (!String(token).includes('$DEOB_TOOLS')) continue;
      const real = E.expand(String(token));
      if (fs.existsSync(path.resolve(real))) continue;
      assert.ok(/unbuilt|no compiled|build/i.test(e.label || ''),
        `${e.name} points at ${real}, which is not on disk, and its label promises no build step`);
    }
  }
});
t('a bytecode engine only chains into an engine this machine can actually start', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'engines.json'), 'utf8'));
  const byName = new Map(data.engines.map((e) => [e.name, e]));
  for (const e of data.engines) {
    if (!e.then) continue;
    const next = byName.get(e.then);
    assert.ok(next, `${e.name} chains into ${e.then}, which is not an engine`);
    const exe = E.expand(String((next.cmd || [])[0] || ''));
    if (!exe.includes(path.sep)) continue;
    assert.ok(fs.existsSync(path.resolve(exe)),
      `${e.name} hands its bytecode to ${next.name}, but ${exe} is not on disk`);
  }
});

// --- #256 an engine whose program lives outside this folder (`needs`) ---
const copier = path.join(tmp, 'copier.js');
fs.writeFileSync(copier, 'const fs=require("fs");fs.writeFileSync(process.argv[3],fs.readFileSync(process.argv[2],"utf8"))');
const needFile = path.join(tmp, 'installed', 'cli.js');
fs.mkdirSync(path.dirname(needFile), { recursive: true });
fs.writeFileSync(needFile, '// the user put this here');
t('an engine whose own program is missing is refused with its own instruction, and stages nothing', () => {
  const e = { name: 'nope', enabled: true, detect: [], cmd: [NODE, copier, '{input}', '{output}'],
              needs: ['$DEOB_EXTERNAL/Not-Here/src/cli.js'],
              needsNote: '把整個資料夾放成 external/Not-Here 就能用' };
  assert.strictEqual(E.available(e), false);
  const dir = path.join(tmp, 'needs_refused');
  const r = E.run(e, inp, path.join(dir, 'o.lua'));
  assert.ok(!r.ok, 'a missing engine must not report success');
  assert.ok(/not installed here/.test(r.log), r.log);
  assert.ok(/把它放進|external/.test(r.log), `the engine's own instruction is missing: ${r.log}`);
  assert.ok(/缺少 \/ missing:.*Not-Here/.test(r.log), r.log);
  assert.ok(!fs.existsSync(dir), 'a refused engine must not stage a copy beside the output');
});
t('the same engine runs once its declared file exists', () => {
  const e = { name: 'ok', enabled: true, detect: [], cmd: [NODE, copier, '{input}', '{output}'],
              needs: [needFile] };
  assert.strictEqual(E.available(e), true);
  const r = E.run(e, inp, path.join(tmp, 'needs', 'o.lua'));
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(r.path, 'utf8'), fs.readFileSync(inp, 'utf8'));
});
t('a brand is not announced by an engine that cannot start here', () => {
  const two = [
    { name: 'absent', enabled: true, detect: ['MoonSec'], cmd: [],
      needs: ['$DEOB_EXTERNAL/Not-Here/src/cli.js'] },
    { name: 'here', enabled: true, detect: ['PSU\\|'], cmd: [] },
  ];
  assert.deepStrictEqual(E.detectAll(two, '-- MoonSec\nprint(1)').map((e) => e.name), [],
    'an installed-nowhere engine must not claim the file');
  assert.deepStrictEqual(E.detectAll(two, '-- PSU| payload\nprint(1)').map((e) => e.name), ['here']);
  assert.strictEqual(E.pick(two, '-- MoonSec\nprint(1)'), null);
});
t('engineForBrand maps a banner name to the row that owns it', () => {
  assert.strictEqual(E.engineForBrand('PSU Obfuscator 4.0.A').name, 'psu_deobf');
  assert.strictEqual(E.engineForBrand('psu').name, 'psu_deobf', 'the brands regexes are case-insensitive');
  // A brand the Node plugins already own is not in this table (its row lives in detect.js,
  // and provableBannerBrand refuses to name Luraph at all), so the answer is "no row" - the
  // caller says "engine installed" from the plugins, not from here.
  assert.strictEqual(E.engineForBrand('Luraph Obfuscator v15'), null);
  assert.strictEqual(E.engineForBrand(''), null);
  assert.strictEqual(E.engineForBrand('Some Shell Nobody Ships'), null);
});
t('every engine pointed at external/ says so in needs, needsNote, and stays hand-disabled', () => {
  // external/ is the one folder we may not fill: a tool with no licence (PSU-Deobfuscator
  // has none - checked 2026-10-11) can only be the user's own copy. So a row that reads from
  // there must be able to explain its own absence, and must not be pre-enabled in the file
  // the launcher reads - the launcher is what turns it on when the folder really exists.
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'engines.json'), 'utf8'));
  const SIGT = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'signatures.json'), 'utf8'));
  const notes = SIGT.tool_order.absent_notes || {};
  let external = 0;
  for (const e of data.engines) {
    const named = JSON.stringify(e).includes('$DEOB_EXTERNAL');
    if (!named) continue;
    external++;
    assert.ok(Array.isArray(e.needs) && e.needs.length, `${e.name} reads external/ but declares no needs`);
    assert.ok(e.needs.some((p) => String(p).includes('$DEOB_EXTERNAL')),
      `${e.name} reads external/ but its needs do not cover it`);
    assert.ok(e.needsNote, `${e.name} has no instruction for the user whose external/ is empty`);
    assert.strictEqual(e.enabled, false, `${e.name} must stay disabled in engines.json`);
    assert.ok(notes[e.name], `${e.name} is absent-by-design but tool_order.absent_notes has no entry`);
  }
  assert.ok(external >= 1, 'the external/ mechanism is wired to nothing - the PSU row is gone');
});
t('an absent_notes entry names a real engine and a real routing row', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'engines.json'), 'utf8'));
  const names = new Set(data.engines.map((e) => e.name));
  const SIGT = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'signatures.json'), 'utf8'));
  const routed = new Set(Object.values(SIGT.tool_order.by_verdict).flat());
  for (const key of Object.keys(SIGT.tool_order.absent_notes || {})) {
    assert.ok(names.has(key), `absent_notes names ${key}, which is not an engine`);
    assert.ok(routed.has(key), `absent_notes names ${key}, which no verdict row ever calls for`);
  }
});
// --- #261 a scratch name is only ours if nothing was sitting on it ---
// Engines are handed a staged copy, and three more names are invented per run: the chain's
// `<output>.<engine>.bin`, a `produces` tool's `<staged>_deobf.lua`, and that same slot when
// the row spells it against `{dir}` or an absolute path. Each one used to be written blindly,
// so a file the user already had under that name was replaced and then deleted.
const ownWriter = path.join(tmp, 'own_writer.js');
fs.writeFileSync(ownWriter, 'const fs=require("fs");const i=process.argv[2];' +
  'fs.writeFileSync(i.slice(0,-4)+"_deobf.lua","-- lifted from "+fs.readFileSync(i,"utf8"));');
const ownEng = { name: 'ownw', enabled: true, detect: [], cmd: [NODE, ownWriter, '{input}'],
                 produces: '{inputbase}_deobf.lua', needs: [ownWriter] };

t('freePath leaves an untouched name alone and moves off one that is taken', () => {
  const dir = path.join(tmp, 'free'); fs.mkdirSync(dir, { recursive: true });
  const open = path.join(dir, 'open.lua'), held = path.join(dir, 'held.lua');
  assert.strictEqual(E.freePath(open), open);
  fs.writeFileSync(held, 'user');
  assert.strictEqual(E.freePath(held), path.join(dir, 'held.1.lua'));
  fs.writeFileSync(path.join(dir, 'held.1.lua'), 'user');
  assert.strictEqual(E.freePath(held), path.join(dir, 'held.2.lua'));
  fs.writeFileSync(path.join(dir, 'x.lua'), 'user');
  assert.strictEqual(E.freePath(path.join(dir, 'x.lua')), path.join(dir, 'x.1.lua'));
});
t('a user file already wearing the staged scratch name is left byte-for-byte alone', () => {
  const dir = path.join(tmp, 'claim_stage'); fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'mine.lua'); fs.writeFileSync(src, 'SRC-A\n');
  const victim = path.join(dir, 'mine.engine.lua'); fs.writeFileSync(victim, 'THE USER WROTE THIS\n');
  const r = E.run(ownEng, src, path.join(dir, 'mine.out.lua'));
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'THE USER WROTE THIS\n');
  assert.strictEqual(fs.readFileSync(r.path, 'utf8'), '-- lifted from SRC-A\n');
});
t('two inputs that fold to one staged name each lift their own bytes', () => {
  const dir = path.join(tmp, 'claim_fold'); fs.mkdirSync(dir, { recursive: true });
  const a = path.join(dir, 'a b.lua'); fs.writeFileSync(a, 'A\n');
  const b = path.join(dir, 'a_b.lua'); fs.writeFileSync(b, 'B\n');
  const ra = E.run(ownEng, a, path.join(dir, 'a.out.lua'));
  const rb = E.run(ownEng, b, path.join(dir, 'b.out.lua'));
  assert.ok(ra.ok && rb.ok, `${ra.log} / ${rb.log}`);
  assert.strictEqual(fs.readFileSync(ra.path, 'utf8'), '-- lifted from A\n');
  assert.strictEqual(fs.readFileSync(rb.path, 'utf8'), '-- lifted from B\n');
});
t('a user file in the engine\'s produces slot is neither destroyed nor copied out as the result', () => {
  const dir = path.join(tmp, 'claim_produces'); fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'p.lua'); fs.writeFileSync(src, 'PP\n');
  const victim = path.join(dir, 'p.engine_deobf.lua'); fs.writeFileSync(victim, 'NOT OURS\n');
  const r = E.run(ownEng, src, path.join(dir, 'p.out.lua'));
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'NOT OURS\n');
  assert.strictEqual(fs.readFileSync(r.path, 'utf8'), '-- lifted from PP\n');
});
t('a produces path that cannot move out of the way is left in place and the log says so', () => {
  const dir = path.join(tmp, 'claim_literal'); fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'z.lua'); fs.writeFileSync(src, 'ZZ\n');
  const slot = path.join(dir, 'fixed_slot.lua'); fs.writeFileSync(slot, 'PRE-EXISTING\n');
  const e = { name: 'lit', enabled: true, detect: [], cmd: [NODE, ownWriter, '{input}'],
              produces: slot, needs: [ownWriter] };
  const r = E.run(e, src, path.join(dir, 'z.out.lua'));
  assert.ok(r.ok, r.log);
  assert.strictEqual(fs.readFileSync(slot, 'utf8'), 'PRE-EXISTING\n');
  assert.ok(/already on disk before this engine ran/.test(r.log), r.log);
});
t('a chained intermediate the user owns survives and our bytecode lands on a free name', () => {
  const bcfake = path.join(tmp, 'bcfake.js');
  fs.writeFileSync(bcfake, 'require("fs").writeFileSync(process.argv[3],"BYTECODE2")');
  const step = { name: 'lift2', enabled: true, detect: [], cmd: [NODE, bcfake, '{input}', '{output}'],
                 bytecode: true, then: 'never2' };
  const next = { name: 'never2', enabled: true, detect: [], cmd: [NODE, '-e', 'process.exit(1)'] };
  const dir = path.join(tmp, 'claim_chain'); fs.mkdirSync(dir, { recursive: true });
  const held = path.join(dir, 'c.out.lua.lift2.bin'); fs.writeFileSync(held, 'USER BIN\n');
  const r = E.runChain([step, next], step, inp, path.join(dir, 'c.out.lua'));
  assert.ok(!r.ok, 'the decompiler step still fails, which is not a reason to eat the user file');
  assert.strictEqual(fs.readFileSync(held, 'utf8'), 'USER BIN\n');
  assert.ok(r.keptBytecode && r.keptBytecode !== held, `keptBytecode: ${r.keptBytecode}`);
  assert.strictEqual(fs.readFileSync(r.keptBytecode, 'utf8'), 'BYTECODE2');
});
t('a needs entry that is a directory counts as missing, not installed', () => {
  const d = path.join(tmp, 'a_directory_need'); fs.mkdirSync(d, { recursive: true });
  const e = { name: 'dirneed', enabled: true, detect: [], cmd: [NODE, d], needs: [d],
              needsNote: '把整個資料夾放成 external/X' };
  assert.strictEqual(E.available(e), false);
  const r = E.run(e, inp, path.join(tmp, 'dirneed.out.lua'));
  assert.ok(!r.ok, 'a directory is not a program');
  assert.ok(/缺少 \/ missing:.*a_directory_need/.test(r.log), r.log);
  assert.ok(!/Cannot find module|ERR_MODULE/.test(r.log), `the engine's own file error leaked: ${r.log}`);
});

// The move-out-of-the-way rule needs an end: freePath() used to hand back the name it was
// asked about once its 100 numbered tries were used up, so the guard itself became the file
// destroyer - stageInput() copied over the user's file and the finally unlinked it, and the
// run still reported success. Null means "no private name here", and both callers refuse.
function occupyAll(dir, base) {
  fs.mkdirSync(dir, { recursive: true });
  const names = [base];
  for (let i = 1; i <= 100; i += 1) names.push(base.replace(/\.([^.]+)$/, `.${i}.$1`));
  return names.map((n) => {
    const p = path.join(dir, n);
    fs.writeFileSync(p, `USER TEXT in ${n}\n`);
    return p;
  });
}
function allIntact(list) {
  return list.every((p) => fs.existsSync(p) &&
    fs.readFileSync(p, 'utf8') === `USER TEXT in ${path.basename(p)}\n`);
}
t('freePath returns null when every numbered spelling is taken, never the taken name', () => {
  const dir = path.join(tmp, 'exhaust_free');
  const held = occupyAll(dir, 'q.engine.lua');
  assert.strictEqual(E.freePath(held[0]), null, String(E.freePath(held[0])));
  assert.ok(allIntact(held));
});
t('an engine run with no free staged name refuses and leaves all 101 user files alone', () => {
  const dir = path.join(tmp, 'exhaust_stage');
  const held = occupyAll(dir, 'q.engine.lua');
  const src = path.join(dir, 'q.lua'); fs.writeFileSync(src, 'SRC-Q\n');
  const e = { name: 'cp2', enabled: true, detect: [], cmd: [NODE, copier, '{input}', '{output}'] };
  const r = E.run(e, src, path.join(dir, 'q.out.lua'));
  assert.ok(!r.ok, 'a run that had nowhere to stage must not report success');
  assert.ok(/no free name in/.test(r.log), r.log);
  assert.ok(allIntact(held), 'a refused run must not touch the files it refused to move off');
});
t('a chain with no free intermediate name refuses before anything runs', () => {
  const bcfake = path.join(tmp, 'bcfake2.js');
  fs.writeFileSync(bcfake, 'require("fs").writeFileSync(process.argv[3],"BYTECODE3")');
  const step = { name: 'lift3', enabled: true, detect: [], cmd: [NODE, bcfake, '{input}', '{output}'],
                 bytecode: true, then: 'never3' };
  const next = { name: 'never3', enabled: true, detect: [], cmd: [NODE, '-e', 'process.exit(1)'] };
  const dir = path.join(tmp, 'exhaust_chain');
  const held = occupyAll(dir, 'k.out.lua.lift3.bin');
  const r = E.runChain([step, next], step, inp, path.join(dir, 'k.out.lua'));
  assert.ok(!r.ok, 'no intermediate name means no step ran');
  assert.ok(/no free name beside/.test(r.log), r.log);
  assert.ok(allIntact(held), 'the chain must not write its bytecode onto a user file');
});

const PROMETHEUS_ROOT = path.join(__dirname, '..', 'decompiler-tools', '2-deobfuscators', 'Prometheus-Deobfuscator-Fixed');
const { Interpreter, LuaLimitError } = require(path.join(PROMETHEUS_ROOT, 'src', 'interp', 'interpreter'));
const { ResourceBudget } = require(path.join(PROMETHEUS_ROOT, 'src', 'interp', 'budget'));
const { parse } = require(path.join(PROMETHEUS_ROOT, 'src', 'lua', 'parser'));
const { deobfuscate } = require(path.join(PROMETHEUS_ROOT, 'src'));

function interpretPrometheus(source, options) {
  const rt = new Interpreter(options);
  const values = rt.runChunk(parse(source));
  return { values, rt };
}

function prometheusLimit(source, message, options) {
  assert.throws(() => interpretPrometheus(source, options), (error) => {
    assert.ok(error instanceof LuaLimitError, `${error.name}: ${error.message}`);
    assert.match(error.message, message);
    return true;
  });
}

t('prometheus fixed keeps small string and table fixtures working', () => {
  const result = interpretPrometheus(`
    return string.rep('x', 3), string.rep('ab', 3, ','),
      string.format('%4s,%04d,%.2f', 'x', 7, 1.25),
      unpack({1, 2, 3}, 2, 3), table.concat({'a', 'b', 'c'}, ',', 2, 3),
      string.gsub('abc123', '(%d+)', '[%1]'), string.find('abc123', '(%d+)')
  `);
  assert.deepStrictEqual(result.values, [
    'xxx', 'ab,ab,ab', '   x,0007,1.25', 2, 'b,c', 'abc[123]', 4, 6, '123',
  ]);
  assert.ok(result.rt.resourceBudget.allocationUsed > 0);
  assert.ok(result.rt.resourceBudget.iterationUsed > 0);
});

t('prometheus fixed resource accounting is deterministic across fresh runs', () => {
  const source = "return string.rep('ab', 4, ':'), table.concat({'x', 'y'}, ',')";
  const first = interpretPrometheus(source);
  const second = interpretPrometheus(source);
  assert.deepStrictEqual(first.values, second.values);
  assert.strictEqual(first.rt.resourceBudget.allocationUsed, second.rt.resourceBudget.allocationUsed);
  assert.strictEqual(first.rt.resourceBudget.iterationUsed, second.rt.resourceBudget.iterationUsed);
});

t('prometheus fixed blocks string.rep with one million copies', () => {
  prometheusLimit("return string.rep('x', 1000000)", /allocation budget exceeded .* string\.rep/);
});

t('prometheus fixed blocks string.format with a one-million width', () => {
  prometheusLimit("return string.format('%1000000s', 'x')", /allocation budget exceeded .* string\.format/);
});

t('prometheus fixed blocks huge unpack and table.concat ranges', () => {
  prometheusLimit('return unpack({1, 2}, 1, 1000000)', /allocation budget exceeded .* unpack/);
  prometheusLimit("return table.concat({'x'}, '', 1, 1000000)", /allocation budget exceeded .* table\.concat/);
});

t('prometheus fixed blocks other input-sized shifts, precision and varargs', () => {
  prometheusLimit('local t = {1}; table.insert(t, -1000000, 2)', /iteration budget exceeded .* table\.insert/);
  prometheusLimit("return string.format('%.1000000f', 1)", /allocation budget exceeded .* string\.format/);
  const rt = new Interpreter({ resourceBudget: new ResourceBudget({ allocationLimit: 1000, iterationLimit: 1000 }) });
  assert.throws(() => rt.runChunk(parse('return ...'), new Array(10000).fill('x')), (error) => {
    assert.ok(error instanceof LuaLimitError, `${error.name}: ${error.message}`);
    assert.match(error.message, /allocation budget exceeded .* function varargs/);
    return true;
  });
});

t('prometheus fixed limits cannot be disabled with non-finite values', () => {
  assert.throws(() => new Interpreter({ allocationLimit: Infinity }), /allocationLimit must be a positive safe integer/);
  assert.throws(() => new Interpreter({ iterationLimit: 0 }), /iterationLimit must be a positive safe integer/);
});

t('prometheus fixed shares one budget across a run but not across independent runs', () => {
  const shared = new ResourceBudget({ allocationLimit: 800, iterationLimit: 800 });
  const first = interpretPrometheus("return string.rep('x', 100)", { resourceBudget: shared });
  const second = interpretPrometheus("return string.rep('x', 100)", { resourceBudget: shared });
  assert.strictEqual(first.values[0], 'x'.repeat(100));
  assert.strictEqual(second.values[0], 'x'.repeat(100));
  assert.strictEqual(first.rt.resourceBudget, shared);
  assert.strictEqual(second.rt.resourceBudget, shared);
  assert.throws(() => second.rt.runChunk(parse("return string.rep('x', 100)")), /allocation budget exceeded .* string\.rep/);
  assert.strictEqual(interpretPrometheus("return string.rep('x', 100)").values[0], 'x'.repeat(100));
});

t('prometheus fixed protected calls cannot swallow resource exhaustion', () => {
  prometheusLimit("return pcall(function() return string.rep('x', 1000000) end)", /allocation budget exceeded/);
  prometheusLimit("return xpcall(function() return unpack({1}, 1, 1000000) end, function(e) return e end)", /allocation budget exceeded/);
});

t('prometheus fixed pipeline fails closed instead of returning partial source', () => {
  assert.throws(() => deobfuscate("local x=string.rep('x', 1000000) print(x)", { detect: false }), (error) => {
    assert.ok(error instanceof LuaLimitError, `${error.name}: ${error.message}`);
    assert.match(error.message, /allocation budget exceeded/);
    return true;
  });
  const small = deobfuscate("local x=string.rep('x', 3) print(x)", { detect: false });
  assert.match(small.code, /string\.rep/);
  assert.ok(small.context.resourceBudget.allocationUsed <= small.context.resourceBudget.allocationLimit);
});

t('prometheus fixed CLI writes no stdout or output file after budget failure', () => {
  const dir = path.join(tmp, 'prom_budget');
  fs.mkdirSync(dir, { recursive: true });
  const input = path.join(dir, 'hostile.lua');
  const output = path.join(dir, 'out.lua');
  fs.writeFileSync(input, "local x=string.rep('x',1000000) print(x)");
  fs.writeFileSync(output, 'USER SENTINEL');
  const cli = path.join(PROMETHEUS_ROOT, 'bin', 'pdeobf.js');
  const withOutput = require('child_process').spawnSync(NODE, [cli, input, '--force', '-o', output], { encoding: 'utf8' });
  assert.strictEqual(withOutput.status, 1, withOutput.stderr);
  assert.strictEqual(withOutput.stdout, '');
  assert.match(withOutput.stderr, /allocation budget exceeded/);
  assert.strictEqual(fs.readFileSync(output, 'utf8'), 'USER SENTINEL');
  const stdoutOnly = require('child_process').spawnSync(NODE, [cli, input, '--force'], { encoding: 'utf8' });
  assert.strictEqual(stdoutOnly.status, 1, stdoutOnly.stderr);
  assert.strictEqual(stdoutOnly.stdout, '');
  assert.match(stdoutOnly.stderr, /allocation budget exceeded/);
});

console.log(n + ' tests passed');

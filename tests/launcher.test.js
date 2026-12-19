'use strict';
// The auto launcher must light up only the tools that really exist on disk and
// must never touch the shipped engines.json.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'auto_tool_launcher.js');
const PF = require(path.join(__dirname, '..', 'src', 'platform.js'));
// the fixture is written the way the platform the test runs on publishes a tool,
// so the same file proves the Linux/macOS lookup as well as the Windows one
const RID = PF.ridDirs()[0], EXE = PF.exeSuffix();
const mode = { mode: 0o755 };
const ENG = path.join(__dirname, '..', 'engines.json');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lch_'));
const proj = path.join(tmp, 'proj');
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.copyFileSync(SRC, path.join(proj, 'auto_tool_launcher.js'));
fs.copyFileSync(ENG, path.join(proj, 'engines.json'));
fs.copyFileSync(path.join(__dirname, '..', 'src', 'provision.js'), path.join(proj, 'src', 'provision.js'));
fs.copyFileSync(path.join(__dirname, '..', 'src', 'platform.js'), path.join(proj, 'src', 'platform.js'));
// the launcher installs the console rule from here, so this fixture has to carry it too
fs.copyFileSync(path.join(__dirname, '..', 'src', 'i18n.js'), path.join(proj, 'src', 'i18n.js'));
fs.copyFileSync(path.join(__dirname, '..', 'src', 'signatures.json'), path.join(proj, 'src', 'signatures.json'));
fs.copyFileSync(path.join(__dirname, '..', 'provision.json'), path.join(proj, 'provision.json'));
fs.writeFileSync(path.join(proj, 'deob.js'), '');
fs.writeFileSync(path.join(proj, 'deobx.js'), '');

function emit() {
  const out = path.join(tmp, 'engines.emitted.json');
  const r = spawnSync(process.execPath, [path.join(proj, 'auto_tool_launcher.js'),
    '--emit-engines', out, '--tools'], { encoding: 'utf8', timeout: 120000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return { json: JSON.parse(fs.readFileSync(out, 'utf8')), text: r.stdout };
}

// A run whose DEOB_EXTERNAL is pointed somewhere else, which is the only way to test the
// one folder this bundle does not fill: the launcher reads external/ for the engine whose
// licence keeps it out of the zip, and the user is told they may set DEOB_EXTERNAL to put it
// elsewhere. Every other case in this file runs with it unset, i.e. against the fixture.
function emitEnv(extra) {
  const out = path.join(tmp, 'engines.env.json');
  const r = spawnSync(process.execPath, [path.join(proj, 'auto_tool_launcher.js'),
    '--emit-engines', out, '--tools'],
    { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, extra) });
  assert.strictEqual(r.status, 0, r.stderr);
  return { json: JSON.parse(fs.readFileSync(out, 'utf8')), text: r.stdout };
}

t('--help answers in words and runs nothing', () => {
  // `--help` used to fall through: the launcher printed its environment lines, ran the whole
  // provision step (which can download over the network), and only then handed the flag to
  // deobx.js. Asking how to use the tool is not asking to run it.
  for (const flag of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [path.join(proj, 'auto_tool_launcher.js'), flag],
      { encoding: 'utf8', timeout: 120000 });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(/--preflight/.test(r.stdout) && /auto-decompile\.py/.test(r.stdout), flag + ': ' + r.stdout.slice(0, 400));
    assert.ok(!/\[AUTO\] Project:/.test(r.stdout), flag + ': the launcher started its real run');
    assert.ok(!/Traceback|not recognized|忽略/.test(r.stdout + r.stderr), flag + ': ' + r.stdout.slice(-400));
  }
});

t('nothing is enabled when the bundle is absent', () => {
  const { json } = emit();
  for (const e of json.engines) assert.ok(!e.enabled, `${e.name} should stay off`);
});

t('shipped engines.json is never rewritten (non-destructive)', () => {
  emit();
  const still = JSON.parse(fs.readFileSync(path.join(proj, 'engines.json'), 'utf8'));
  assert.deepStrictEqual(still, JSON.parse(fs.readFileSync(ENG, 'utf8')));
});

t('bundled Unluau lights up the Luau bytecode engine', () => {
  const exe = path.join(proj, 'decompiler-tools', '1-bytecode-decompilers', 'unluau', RID, 'Unluau.CLI' + EXE);
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, 'MZ', mode);
  const { json, text } = emit();
  const u = json.engines.find((e) => e.name === 'unluau_cli');
  assert.ok(u.enabled, 'unluau_cli must be enabled');
  assert.deepStrictEqual(u.detect, ['\\u0000luau']);
  assert.ok(/Unluau/.test(text), '--tools must report it');
});

t('bundled MoonSec build is used directly through its exe', () => {
  const exe = path.join(PF.appHostDirs('moonsec', path.join(proj, 'decompiler-tools')).dirs[0],
    RID, 'MoonsecDeobfuscator' + EXE);
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, 'MZ', mode);
  const { json } = emit();
  const m = json.engines.find((e) => e.name === 'moonsec_v3');
  assert.ok(m.enabled, 'moonsec_v3 must be enabled');
  assert.strictEqual(m.cmd[0], exe);
  assert.ok(m.cmd.includes('-dev'));
  assert.strictEqual(m.cwd, path.dirname(exe));
});

t('the bundled Ferib script lights up LuaObfuscator, never the Luraph engine', () => {
  // `luraph-v14x-v15-deobfuscator` ships two programs. Until 2026-10-11 the launcher bound the
  // top-level `deobfuscate.py` - a LuaObfuscator.com (Ferib) VM deobfuscator - to the engine
  // named `luraph_v14x_fork`, whose own engines.json line points at `Deobfuscator/deobf/deob.py`.
  // That mis-pairing is what made step [2/2] of every Luraph run die with
  // `could not find the VM loader (not a LuaObfuscator VM script?)`; measured on all 11 Luraph
  // v15 samples in sample/ and on the repo's own bundled Luraph sample, 0.29s each.
  const shippedCmd = JSON.parse(fs.readFileSync(ENG, 'utf8'))
    .engines.find((e) => e.name === 'luraph_v14x_fork').cmd;
  const { json } = emit();
  const fork = json.engines.find((e) => e.name === 'luraph_v14x_fork');
  assert.ok(!fork.enabled, 'no bundled script on disk yet');
  const py = path.join(proj, 'decompiler-tools', '2-deobfuscators',
    'luraph-v14x-v15-deobfuscator', 'deobfuscate.py');
  fs.mkdirSync(path.dirname(py), { recursive: true });
  fs.writeFileSync(py, '# stub');
  const run = emit();
  const again = run.json.engines.find((e) => e.name === 'luraph_v14x_fork');
  const ferib = run.json.engines.find((e) => e.name === 'luaobfuscator_ferib');
  const autoLine = (run.text.match(/Auto-enabled tools.*$/m) || [''])[0];
  const pyRan = spawnSync('python', ['--version'], { encoding: 'utf8' });
  if (pyRan.status === 0) {
    assert.ok(ferib.enabled, 'deobfuscate.py is the LuaObfuscator/Ferib engine and must light that one up');
    assert.strictEqual(ferib.cmd[1], py);
    assert.ok(!again.enabled,
      'a script that cannot read Luraph must not be published under a Luraph engine name');
    assert.deepStrictEqual(again.cmd, shippedCmd,
      'and its command line must stay exactly what the user verified in engines.json');
    assert.ok(!/luraph/i.test(autoLine),
      `the Luraph engine must not be claimed ready: ${autoLine}`);
    assert.ok(/Manual-only tools[^\n]*luraph/i.test(run.text),
      'it must still say why that engine is not running');
  } else {
    assert.ok(!again.enabled && !ferib.enabled);
  }
});

t("the upstream Luraph deob.py is reported as present but deliberately unrun", () => {
  // Its own front end does lift Luraph - by running the script in a real Luau VM, which is the
  // line this dispatcher draws for every file-running vendored engine, and it is the upstream
  // our main pipeline came from, so a second step of it could only redo the first. It has to
  // show up in --tools as available to name, never as one of the auto-enabled ones.
  const deob = path.join(proj, 'decompiler-tools', '2-deobfuscators',
    'luraph-v14x-v15-deobfuscator', 'Deobfuscator', 'deobf', 'deob.py');
  fs.mkdirSync(path.dirname(deob), { recursive: true });
  fs.writeFileSync(deob, '# stub');
  const { json, text } = emit();
  const fork = json.engines.find((e) => e.name === 'luraph_v14x_fork');
  assert.ok(!fork.enabled, 'deob.py on disk is not a licence to auto-run the user\'s script');
  const line = (text.match(/Auto-enabled tools.*$/m) || [''])[0];
  assert.ok(!/Luraph v14/i.test(line), `it must not be advertised as ready: ${line}`);
  assert.ok(/deob\.py/.test(text) && /--engine luraph_v14x_fork/.test(text),
    '--tools must say where the engine is and how to ask for it');
  // the table row is the half a person scans, and READY there would promise a run that never
  // happens - the same class of claim as the old "Luraph v14.x/v15 fork" label
  const row = (text.match(/upstream deob\.py[^\n]*/) || [''])[0];
  assert.ok(/runs the input/.test(row), `--tools must say why it is not auto-run: ${row}`);
  // and it must be *explained*, not simply absent: this branch is the only place that names the
  // engine on the Manual-only line when deob.py is on disk. Omit it from both lines and a person
  // reading the console cannot tell "not installed" from "installed, deliberately not run".
  const off = (text.match(/Manual-only tools.*$/m) || [''])[0];
  assert.ok(/Luraph v14\.x\/v15 fork/.test(off) && /--engine luraph_v14x_fork/.test(off),
    `present-but-unrun has to be said out loud: ${off.slice(0, 140)}`);
});

t('the bundled Ironbrew build is driven through its own console line, not argv', () => {
  const dir = PF.appHostDirs('ironbrew', path.join(proj, 'decompiler-tools')).dirs[0];
  const exe = path.join(dir, 'IronbrewDeobfuscator' + EXE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(exe, 'MZ', mode);
  const { json, text } = emit();
  const ib = json.engines.find((e) => e.name === 'ironbrew2');
  assert.ok(ib.enabled, 'ironbrew2 must be enabled when its build is bundled');
  assert.strictEqual(ib.cmd[0], exe);
  assert.ok(!ib.cmd.some((a) => a.includes('{input}')), 'that CLI ignores argv; passing paths there does nothing');
  assert.strictEqual(ib.stdin, 'deobf -t ib2 -f {input} -o {output}');
  assert.strictEqual(ib.outputBeforeCrash, true, 'it stops on a key press only after writing the file');
  assert.ok(/Ironbrew/i.test(text), '--tools must report it');
});

t('a bundled Ironbrew build gets its console line even if engines.json forgot it', () => {
  // The shipped template declares stdin/outputBeforeCrash too. If the launcher only passed
  // those through, an entry the user edited by hand would silently go back to calling a
  // REPL with argv it ignores - so the launcher has to supply them itself.
  const shipped = fs.readFileSync(path.join(proj, 'engines.json'), 'utf8');
  try {
    const raw = JSON.parse(shipped);
    const ib = raw.engines.find((e) => e.name === 'ironbrew2');
    delete ib.stdin; delete ib.outputBeforeCrash;
    fs.writeFileSync(path.join(proj, 'engines.json'), JSON.stringify(raw, null, 2), 'utf8');
    const { json } = emit();
    const e = json.engines.find((x) => x.name === 'ironbrew2');
    assert.ok(e.enabled, 'the bundled build should still light it up');
    assert.strictEqual(e.stdin, 'deobf -t ib2 -f {input} -o {output}',
      'the launcher must drive that CLI through the line it reads, not rely on the template');
    assert.strictEqual(e.outputBeforeCrash, true,
      'and it must mark the file-complete-then-crash behaviour itself');
  } finally {
    fs.writeFileSync(path.join(proj, 'engines.json'), shipped, 'utf8');
  }
});

t('LuaPro is wired only when a real lua/luajit exists, and says why when it does not', () => {
  const root = path.join(proj, 'decompiler-tools', '2-deobfuscators', 'LuaPro');
  const cli = path.join(root, 'src', 'cli.lua');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, '-- stub');
  const { json, text } = emit();
  const lp = json.engines.find((e) => e.name === 'luapro_format');
  const sysLua = [spawnSync('lua', ['-v'], { encoding: 'utf8' }), spawnSync('luajit', ['-v'], { encoding: 'utf8' })]
    .some((r) => r.status === 0);
  if (sysLua) {
    assert.ok(lp.enabled, 'a system interpreter is enough to use it');
    assert.ok(['lua', 'luajit'].includes(lp.cmd[0]), lp.cmd[0]);
    assert.strictEqual(lp.cwd, root);
  } else {
    assert.ok(!lp.enabled, 'the bundled bin/luau cannot run it, so it stays off');
    assert.ok(/LuaPro[^\n]*(lua\/luajit|luau)/.test(text), `the reason must name the missing interpreter:\n${text}`);
  }
  assert.ok(/LuaPro/.test(text), '--tools must list the row either way');
});

t('bundled native decompilers light up only from their bin folder', () => {
  const bc = path.join(proj, 'decompiler-tools', '1-bytecode-decompilers');
  const rs = path.join(bc, 'unluac-rs', 'bin', 'unluac-cli' + EXE);
  const cl = path.join(bc, 'LuaDecompiler', 'bin', 'cLuaDecompiler' + EXE);
  const ld = path.join(bc, 'luau-decompiler', 'bin', 'luau-decompiler' + EXE);
  fs.mkdirSync(path.dirname(rs), { recursive: true });
  fs.mkdirSync(path.dirname(cl), { recursive: true });
  fs.mkdirSync(path.dirname(ld), { recursive: true });
  fs.writeFileSync(rs, 'MZ', mode); fs.writeFileSync(cl, 'MZ', mode); fs.writeFileSync(ld, 'MZ', mode);
  const on = emit();
  const ru = on.json.engines.find((e) => e.name === 'unluac_rs');
  const cu = on.json.engines.find((e) => e.name === 'clua_decompiler');
  const lu = on.json.engines.find((e) => e.name === 'luau_decompiler_rs');
  assert.ok(ru.enabled && cu.enabled && lu.enabled, 'all three bundled binaries must light up their engines');
  assert.ok(/unluac-rs.{1,12}bin.unluac-cli/.test(JSON.stringify(ru.cmd)), JSON.stringify(ru.cmd));
  assert.ok(/LuaDecompiler.{1,12}bin.cLuaDecompiler/.test(JSON.stringify(cu.cmd)), JSON.stringify(cu.cmd));
  assert.ok(/luau-decompiler.{1,12}bin.luau-decompiler/.test(JSON.stringify(lu.cmd)), JSON.stringify(lu.cmd));
  assert.ok(/unluac-rs/.test(on.text) && /cLuaDecompiler/.test(on.text) && /luau-decompiler/.test(on.text), '--tools must report all three');

  fs.rmSync(rs); fs.rmSync(cl); fs.rmSync(ld);
  const off = emit();
  for (const name of ['unluac_rs', 'clua_decompiler', 'luau_decompiler_rs']) {
    assert.strictEqual(off.json.engines.find((e) => e.name === name).enabled, false,
      `${name}: a missing binary must not be advertised as ready`);
  }
  assert.ok(/unluac-cli/.test(off.text), 'unluac-rs must say which binary is missing');
  assert.ok(/cLuaDecompiler/.test(off.text), 'cLuaDecompiler must say which binary is missing');
  assert.ok(/luau-decompiler/.test(off.text), 'luau-decompiler must say which binary is missing');
});

t('Prometheus v2 is never advertised when the obfuscator it requires is absent', () => {
  // cli.lua adds `dir .. '../../Prometheus/src/?.lua'` to package.path with dir = src/deob/,
  // so the Prometheus obfuscator it requires sits *inside* its own folder, and its pipeline
  // then requires prometheus.parser from there. A lua interpreter alone is not enough, and
  // enabling it on the folder alone used to hand the user a tool that fails every file.
  const v2 = path.join(proj, 'decompiler-tools', '2-deobfuscators', 'Prometheus-DeobfuscatorV2');
  fs.mkdirSync(path.join(v2, 'src', 'deob'), { recursive: true });
  fs.writeFileSync(path.join(v2, 'src', 'deob', 'cli.lua'), '');

  const off = emit();
  assert.strictEqual(off.json.engines.find((x) => x.name === 'prometheus_v2').enabled, false,
    'prometheus_v2 was enabled without the Prometheus obfuscator beside it');
  // The switch-off must carry the reason this check produced - naming the folder to unzip
  // into - and not just fall back to the generic engines.json label, which the user cannot act on.
  assert.match(off.text, /Prometheus v2 \(needs the wcrddn\/Prometheus obfuscator unpacked into .*Prometheus-DeobfuscatorV2[\\/]Prometheus/,
    'prometheus_v2 was switched off without saying which folder the obfuscator belongs in');
  assert.match(off.text, /Prometheus v2 \+ its Prometheus\/ folder +: MISSING \(unzip wcrddn\/Prometheus into /,
    '--tools does not report the missing obfuscator');

  // with the folder present the warning must stop - otherwise the check is decoration
  fs.mkdirSync(path.join(v2, 'Prometheus', 'src', 'prometheus'), { recursive: true });
  fs.writeFileSync(path.join(v2, 'Prometheus', 'src', 'prometheus', 'parser.lua'), '');
  const on = emit();
  assert.ok(!/its licence keeps it out of this bundle/.test(on.text),
    'the missing-obfuscator reason still fires once Prometheus/ is in place');
  assert.match(on.text, /Prometheus v2 \+ its Prometheus\/ folder +: .*Prometheus-DeobfuscatorV2[\\/]Prometheus/,
    '--tools does not show the obfuscator as found');
  // with the library present only the interpreter is left to check, same as the LuaPro row
  const sysLua = [spawnSync('lua', ['-v'], { encoding: 'utf8' }), spawnSync('luajit', ['-v'], { encoding: 'utf8' })]
    .some((r) => r.status === 0);
  const v2on = on.json.engines.find((x) => x.name === 'prometheus_v2');
  assert.strictEqual(v2on.enabled, sysLua,
    'prometheus_v2 must follow the interpreter, now that its library is in place');
  if (sysLua) assert.ok(['lua', 'luajit'].includes(v2on.cmd[0]), v2on.cmd[0]);
  fs.rmSync(v2, { recursive: true, force: true });
});

t('the PSU engine lights up only for a complete copy the user placed themselves', () => {
  // memcpython/PSU-Deobfuscator devirtualizes the user's `PSU Obfuscator 4.0.A` files
  // completely (measured 2026-10-11: 93,867 B shell -> 54,620 B standard Lua 5.1 bytecode,
  // handlers=256 unknown=0 -> 122,288 B readable source from our own unluac-rs), but it
  // publishes no licence of any kind, so the zip may not carry it and --provision may not
  // fetch it. It can only ever be the user's own copy, and the launcher is the thing that has
  // to notice it is there - which means getting three states apart: never placed, placed but
  // never installed (its own README needs luaparse, and `node src/cli.js` then dies at the
  // import), and really usable.
  const ext = path.join(tmp, 'ext_psu');
  const psu = path.join(ext, 'PSU-Deobfuscator');
  const cli = path.join(psu, 'src', 'cli.js');
  const dep = path.join(psu, 'node_modules', 'luaparse', 'package.json');
  const row = (j) => j.engines.find((e) => e.name === 'psu_deobf');

  const none = emitEnv({ DEOB_EXTERNAL: ext });
  assert.strictEqual(row(none.json).enabled, false,
    'an engine whose folder was never placed must stay off');
  // the absence has to say where the folder goes and the one command that finishes it, or
  // the person reading the console cannot act on it
  assert.match(none.text, /external[\\/]+PSU-Deobfuscator/, none.text.slice(-500));
  assert.match(none.text, /npm install/, none.text.slice(-500));
  assert.match(none.text, /PSU devirt .*: MISSING/, none.text.slice(-900));

  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, '// upstream entry point\n');
  const half = emitEnv({ DEOB_EXTERNAL: ext });
  assert.strictEqual(row(half.json).enabled, false,
    'a copied folder without npm install cannot read a single file, so it is not an engine');
  assert.match(half.text, /luaparse/, 'the missing dependency is not named');

  fs.mkdirSync(path.dirname(dep), { recursive: true });
  fs.writeFileSync(dep, '{"name": "luaparse"}\n');
  const full = emitEnv({ DEOB_EXTERNAL: ext });
  assert.strictEqual(row(full.json).enabled, true, 'the engine must light up once its files exist');
  assert.match(full.text, /PSU devirt .*: .*ext_psu[\\/]PSU-Deobfuscator/, full.text.slice(-900));
  // lighting up must not become a rewrite: the shipped row only gains `enabled`, and the
  // paths stay $DEOB_EXTERNAL so the child pipeline expands them against this machine
  const shipped = JSON.parse(fs.readFileSync(ENG, 'utf8')).engines.find((e) => e.name === 'psu_deobf');
  assert.strictEqual(row(full.json).cmd.join('\n'), shipped.cmd.join('\n'),
    JSON.stringify(row(full.json).cmd));
  assert.deepStrictEqual(row(full.json).needs, shipped.needs);
  assert.strictEqual(row(full.json).then, shipped.then);
  fs.rmSync(ext, { recursive: true, force: true });
});

console.log(n + ' tests passed');

#!/usr/bin/env node
'use strict';

// Non-destructive automatic launcher for the fused bundle.
// It NEVER edits engines.json or the existing BAT/JS/Python sources.
// It creates a temporary engines file under %%TEMP%%, sets local runtime paths,
// runs the existing compatibility scanner, and then delegates to deobx.js.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
// the launcher repeats what the scanner and the provisioner printed, and one of the fields it
// prints is the input file's own head bytes; same console rule as deob.js and deobx.js.
require('./src/i18n').installConsoleGuard();
const P = require('./src/provision');
const PF = require('./src/platform');

const ROOT = __dirname;
const DEOBX = path.join(ROOT, 'deobx.js');
const DEOB = path.join(ROOT, 'deob.js');
const COMPAT = path.join(ROOT, 'compatibility_check.py');
const ENGINES = path.join(ROOT, 'engines.json');
const TOOLS = path.join(ROOT, 'decompiler-tools');

function exists(p) { try { return fs.existsSync(p); } catch { return false; } }
function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function abs(...parts) { return path.resolve(ROOT, ...parts); }
function tool(...parts) { return path.join(TOOLS, ...parts); }

function probe(cmd, args = []) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (r.error) return null;
    const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
    return { ok: r.status === 0 || !!text, text: text.split(/\r?\n/).filter(Boolean)[0] || 'available' };
  } catch { return null; }
}

// 'missing' means the runtime is not there; 'slow' means we could not start it in time.
// A first JVM after boot, or one behind an antivirus scan, easily takes longer than the
// 5000 ms probe budget - and telling that user "Java is missing" is a claim we cannot make.
function probeRuntime(cmd, args, budgetMs, retryMs) {
  const once = (budget) => {
    try {
      const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: budget });
      if (r.error) return r.error.code === 'ENOENT' ? 'missing' : 'slow';
      const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
      return r.status === 0 || text ? 'present' : 'missing';
    } catch { return 'missing'; }
  };
  const first = once(budgetMs);
  return first === 'slow' ? once(retryMs) : first;
}

function javaProbeArgs() {
  const override = process.env.DEOB_JAVA_CMD;
  if (!override) return ['java', ['-version']];
  try {
    const parsed = JSON.parse(override);
    if (Array.isArray(parsed) && parsed.length) return [String(parsed[0]), parsed.slice(1)];
  } catch { /* a plain command line is allowed too */ }
  const parts = override.trim().split(/\s+/);
  return parts.length ? [parts[0], parts.slice(1)] : ['java', ['-version']];
}

function javaProbeBudgets() {
  const n = (name, dflt) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v > 0 ? v : dflt;
  };
  return [n('DEOB_JAVA_PROBE_MS', 5000), n('DEOB_JAVA_PROBE_RETRY_MS', 20000)];
}

function findPython() {
  const candidates = process.platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, args] of candidates) {
    const p = probe(cmd, [...args, '--version']);
    if (p) return { cmd, args, version: p.text };
  }
  return null;
}

// Everything the bundle ships with is looked up here once, so the enable pass
// below only has to ask "is this engine's tool on disk?".
// A compiled tool has a different filename per platform (win-x64/X.exe vs linux-x64/X),
// so the folder names and the suffix both come from signatures.json - the same table the
// Python dispatcher reads. `note` says why a tool that IS on disk could not be used here.
function bundledAppHost(key) {
  const { dirs, stem } = PF.appHostDirs(key, TOOLS);
  return stem ? PF.findAppHost(dirs, stem) : { cmd: null, bin: null, note: `未知工具 ${key}` };
}

function locateTools() {
  const forkRoot = tool('2-deobfuscators', 'luraph-v14x-v15-deobfuscator');
  const forkDir = path.join(forkRoot, 'Deobfuscator', 'deobf');
  // external/ is the one tool folder that is not ours to fill: it holds an engine the
  // licence keeps out of this bundle, which the user downloads and puts there themselves.
  // DEOB_EXTERNAL is spelled the same way here and in src/engines.js (which defaults it to
  // this folder), and it is exported below so the child pipeline expands the engine's `cmd`
  // and `needs` against the directory this launcher just looked at.
  const external = process.env.DEOB_EXTERNAL || abs('external');
  const psu = path.join(external, 'PSU-Deobfuscator');
  return {
    external,
    psuDir: psu,
    psuCli: path.join(psu, 'src', 'cli.js'),
    // the devirtualizer parses the wrapper with luaparse, so a copied folder without
    // `npm install` in it cannot read a single file - saying "install its dependencies"
    // beats letting node report the missing module as the engine's own crash.
    psuDep: path.join(psu, 'node_modules', 'luaparse', 'package.json'),
    forkRoot,
    forkDir,
    // The repo ships two unrelated programs: the top-level Ferib/LuaObfuscator.com one and
    // the Luraph front end inside Deobfuscator/. Both are named here so no caller has to
    // re-derive which file belongs to which engine.
    forkScript: path.join(forkRoot, 'deobfuscate.py'),
    forkDeobPy: path.join(forkDir, 'deob.py'),
    prometheusRoot: tool('2-deobfuscators', 'Prometheus-Deobfuscator'),
    prometheusV2: tool('2-deobfuscators', 'Prometheus-DeobfuscatorV2'),
    // cli.lua adds `dir .. '../../Prometheus/src/?.lua'` to package.path, and `dir` is
    // src/deob/, so the obfuscator it requires lands *inside* its own folder.
    prometheusV2Lib: tool('2-deobfuscators', 'Prometheus-DeobfuscatorV2', 'Prometheus'),
    prometheusV2Parser: tool('2-deobfuscators', 'Prometheus-DeobfuscatorV2', 'Prometheus',
                             'src', 'prometheus', 'parser.lua'),
    luaPro: tool('2-deobfuscators', 'LuaPro'),
    ironbrew: bundledAppHost('ironbrew'),
    unluacJar: tool('_downloaded', 'unluac', 'unluac.jar'),
    unluau: bundledAppHost('unluau'),
    moonsec: bundledAppHost('moonsec'),
    cluaExe: tool('1-bytecode-decompilers', 'LuaDecompiler', 'bin', 'cLuaDecompiler' + PF.exeSuffix()),
    unluacRs: tool('1-bytecode-decompilers', 'unluac-rs', 'bin', 'unluac-cli' + PF.exeSuffix()),
    luauDec: tool('1-bytecode-decompilers', 'luau-decompiler', 'bin', 'luau-decompiler' + PF.exeSuffix()),
    luauExe: abs('bin', 'luau' + PF.exeSuffix()),
    luauAstExe: abs('bin', 'luau-ast' + PF.exeSuffix()),
  };
}

// The two engines that are pure Lua 5.1 (Prometheus v2's deobfuscator, LuaPro) need a
// Lua 5.1 or LuaJIT interpreter. A command on PATH is still the first choice; failing
// that, an interpreter this bundle already carries is used by absolute path, so nothing
// about the user's PATH or installation has to change. bin/luau is deliberately not a
// candidate: Luau has no `require` and no `package.path`, so both tools die at start-up.
const LUA_51_WHERE = /Lua 5\.1|LuaJIT/i;

function luaRuntime() {
  const sys = probe('lua', ['-v']) || probe('luajit', ['-v']);
  const candidates = [process.env.DEOB_LUA,
    tool('3-obfuscators', 'Prometheus', 'bin', 'lua.exe'),
    tool('3-obfuscators', 'Prometheus', 'bin', 'lua')].filter(Boolean);
  for (const p of candidates) {
    if (!isFile(p)) continue;
    const r = probe(p, ['-v']);
    if (!r || !LUA_51_WHERE.test(r.text)) continue;
    if (sys && LUA_51_WHERE.test(sys.text)) break;   // a working PATH interpreter wins
    return { cmd: p, text: r.text, label: `bundled ${r.text}` };
  }
  if (sys) return { cmd: /luajit/i.test(sys.text) ? 'luajit' : 'lua', text: sys.text,
                    label: `system ${/luajit/i.test(sys.text) ? 'LuaJIT' : 'Lua'}` };
  return null;
}

function copyJsonWithLocalEngines(py, t = locateTools()) {
  const original = JSON.parse(fs.readFileSync(ENGINES, 'utf8'));
  const data = JSON.parse(JSON.stringify(original));
  const ready = [];
  const disabled = [];
  // A tool that is missing gets one specific reason, not that reason plus the generic
  // "still manual" line the closing sweep would otherwise add for the same engine.
  const explained = new Set();
  const noteDisabled = (name, why) => { explained.add(name); disabled.push(why); };

  // Always bind the already-bundled Luau runtime into the existing core.
  const luau = t.luauExe;
  const luauAst = t.luauAstExe;
  if (isFile(luau)) process.env.DEOB_LUAU_EXE = luau;
  if (isFile(luauAst)) process.env.DEOB_LUAU_AST_EXE = luauAst;
  if (py) process.env.PYTHON_BIN = py.cmd;

  const byName = Object.fromEntries(data.engines.map(e => [e.name, e]));

  // These engines have their source/runtime bundled in this ZIP, so they can
  // be auto-enabled without changing the user's original engines.json.
  //
  // The repo under `forkRoot` ships two different programs, and until 2026-10-11 this block
  // joined them up the wrong way: it published `deobfuscate.py` - a LuaObfuscator.com (Ferib)
  // VM deobfuscator, handled one row down as `luaobfuscator_ferib` - under the name
  // `luraph_v14x_fork`, whose own engines.json entry points at the Luraph front end
  // `Deobfuscator/deobf/deob.py`. That pairing is what made step [2/2] of every Luraph run die
  // with `could not find the VM loader (not a LuaObfuscator VM script?)`: measured on all 11
  // Luraph v15 files in sample/ and on the repo's own bundled Luraph v15 sample (0.29s).
  //
  // deob.py stays where the user's engines.json puts it - disabled - and that is not an
  // oversight: it runs the input in a real Luau VM outside this tool's Job Object, which is the
  // line the dispatcher draws for every file-running vendored engine, and its lifting work is
  // the upstream this project's own main pipeline was ported from, so as a second step it could
  // only re-run the first. The path variables are still exported so `--engine
  // luraph_v14x_fork`, which a person can name on purpose, resolves.
  if (isFile(t.forkDeobPy)) {
    process.env.LURAPH_FORK_DIR = t.forkDir;
    process.env.LURAPH_FORK_ROOT = t.forkRoot;
    noteDisabled('luraph_v14x_fork',
      'Luraph v14.x/v15 fork (上游自己的 deob.py：它會在我們的沙盒外執行用戶的腳本，'
      + '而且它正是主管線的來源，所以不自動跑；要比對上游原引擎請點名 --engine luraph_v14x_fork)');
  } else if (byName.luraph_v14x_fork) {
    noteDisabled('luraph_v14x_fork',
      'Luraph v14.x/v15 fork (找不到 Deobfuscator/deobf/deob.py，那個引擎不在這份 Bundle 裡)');
  }

  if (byName.luaobfuscator_ferib && py && isFile(t.forkScript)) {
    byName.luaobfuscator_ferib.enabled = true;
    byName.luaobfuscator_ferib.cmd = [py.cmd, path.join(t.forkRoot, 'deobfuscate.py'), '{input}', '-o', '{output}'];
    byName.luaobfuscator_ferib.cwd = t.forkRoot;
    ready.push('LuaObfuscator/Ferib compatible local fork');
  } else if (byName.luaobfuscator_ferib) disabled.push('LuaObfuscator/Ferib local fork');

  // Prometheus v1 is source-in/source-out and is safe to auto-route when the
  // bundled repo and Python are present. Its own imports determine runtime readiness.
  if (byName.prometheus_v1 && py && isFile(path.join(t.prometheusRoot, 'pol.py'))) {
    byName.prometheus_v1.enabled = true;
    byName.prometheus_v1.cmd = [py.cmd, path.join(t.prometheusRoot, 'pol.py'), '{input}'];
    byName.prometheus_v1.produces = '{inputbase}_deobf.lua';
    byName.prometheus_v1.cwd = t.prometheusRoot;
    ready.push('Prometheus v1 local source tool');
  } else if (byName.prometheus_v1) disabled.push('Prometheus v1');

  // Prometheus v2 needs two things: a Lua 5.1/LuaJIT interpreter, and the obfuscator
  // source its own cli.lua puts on package.path - cli.lua adds '../../Prometheus/src'
  // (relative to src/deob/, so inside its own folder) and its pipeline then requires
  // 'prometheus.parser' from there. Missing either one makes the tool fail on every
  // file, so neither is advertised as ready. Nothing is installed here: an interpreter
  // on PATH wins, otherwise the one already inside decompiler-tools/ is used by path.
  if (byName.prometheus_v2) {
    const lua = luaRuntime();
    if (isDir(t.prometheusV2) && !isFile(t.prometheusV2Parser)) {
      noteDisabled('prometheus_v2', `Prometheus v2 (needs the wcrddn/Prometheus obfuscator unpacked into ${t.prometheusV2Lib} - its licence keeps it out of this bundle)`);
    } else if (lua && isFile(t.prometheusV2Parser)) {
      byName.prometheus_v2.enabled = true;
      byName.prometheus_v2.cmd[0] = lua.cmd;
      ready.push(`Prometheus v2 (${lua.label})`);
    } else disabled.push('Prometheus v2');
  }

  // Compiled tools that ship ready to run inside decompiler-tools/: no build,
  // no download, just point the engine at the bundled binary.
  if (byName.unluau_cli && t.unluau.bin) {
    process.env.UNLUAU_EXE = t.unluau.bin;
    byName.unluau_cli.enabled = true;
    ready.push('Unluau (bundled Luau bytecode decompiler)');
  } else if (byName.unluau_cli) {
    noteDisabled('unluau_cli', 'Unluau' + (t.unluau.note || ' (no Unluau.CLI binary under decompiler-tools/1-bytecode-decompilers/unluau)'));
  }

  if (byName.moonsec_v3 && t.moonsec.cmd) {
    byName.moonsec_v3.enabled = true;
    byName.moonsec_v3.cmd = [...t.moonsec.cmd, '-dev', '-i', '{input}', '-o', '{output}'];
    byName.moonsec_v3.cwd = path.dirname(t.moonsec.bin);
    ready.push('MoonSec V3 (bundled .NET build)');
  } else if (byName.moonsec_v3) {
    noteDisabled('moonsec_v3', 'MoonSec V3' + (t.moonsec.note || ' (no MoonsecDeobfuscator build under decompiler-tools/)'));
  }

  // unluac-rs is the one engine that turns Ironbrew's Lua 5.1 dump back into source:
  // Java unluac parses that same file and stops at 'Register r1 is out of range', while
  // the bundled native binary decompiles it. Engines that produce bytecode chain into it.
  if (byName.unluac_rs && isFile(t.unluacRs)) {
    byName.unluac_rs.enabled = true;
    ready.push('unluac-rs (bundled native bytecode decompiler)');
  } else if (byName.unluac_rs) {
    noteDisabled('unluac_rs', 'unluac-rs (no unluac-cli binary under decompiler-tools/1-bytecode-decompilers/unluac-rs/bin; cargo build --release -p unluac-cli)');
  }

  // cLuaDecompiler is Free Pascal source; the engine needs the compiled native binary,
  // which this machine now has (lazbuild --build-mode=Release_win64). Reading Lua 5.1-5.5
  // bytecode is what makes it a second opinion next to unluac, and it needs no Java.
  if (byName.clua_decompiler && isFile(t.cluaExe)) {
    byName.clua_decompiler.enabled = true;
    ready.push('cLuaDecompiler (bundled native build, Lua 5.1-5.5 bytecode)');
  } else if (byName.clua_decompiler) {
    noteDisabled('clua_decompiler', 'cLuaDecompiler (no compiled cLuaDecompiler under decompiler-tools/1-bytecode-decompilers/LuaDecompiler; lazbuild --build-mode=Release_win64 cLuaDecompiler.lpi)');
  }

  // luau-decompiler reads Luau bytecode v3-v9, so it is a second opinion after Unluau.
  // It only engages on files whose magic header already says Luau.
  if (byName.luau_decompiler_rs && isFile(t.luauDec)) {
    byName.luau_decompiler_rs.enabled = true;
    ready.push('luau-decompiler (bundled native build, Luau bytecode v3-v9)');
  } else if (byName.luau_decompiler_rs) {
    noteDisabled('luau_decompiler_rs', 'luau-decompiler (no luau-decompiler binary under decompiler-tools/1-bytecode-decompilers/luau-decompiler/bin; cargo build --release -p luau-decompiler)');
  }

  // PSU is the one engine here we are not allowed to hand out. memcpython/PSU-Deobfuscator
  // publishes no licence anywhere (checked 2026-10-11: no LICENSE file in the repo at any
  // path, nothing in README or package.json), so it cannot ride in the zip and nothing here
  // downloads it. It is wired because the measured gain is not small: on the user's own
  // 93,867 B `PSU Obfuscator 4.0.A` file it classifies all 256 VM handlers statically and
  // rebuilds a standard Lua 5.1 chunk (54,620 B, unknownInstructions=0), which the bundled
  // unluac-rs then prints as 122,288 B of readable source - where the same file with no
  // engine delivers a 947 B behaviour trace. `--check` stops at the bytecode, so this step
  // needs neither Java nor unluac.jar.
  if (byName.psu_deobf) {
    process.env.DEOB_EXTERNAL = t.external;
    if (isFile(t.psuCli) && isFile(t.psuDep)) {
      byName.psu_deobf.enabled = true;
      ready.push('PSU devirt (使用者自己放在 external/PSU-Deobfuscator 的那份)');
    } else {
      noteDisabled('psu_deobf', byName.psu_deobf.needsNote
        || `PSU devirt (external/PSU-Deobfuscator 裡沒有 ${t.psuCli}${isFile(t.psuCli) ? ' 或它的 luaparse 依賴' : ''})`);
    }
  }

  // Ironbrew's upstream CLI cannot be started the way engines.json first described it:
  // its beta Main() ignores argv, reads one line from the console, and after writing the
  // output file calls Console.ReadKey(), which throws as soon as stdin is a pipe. So the
  // command line is typed in for it through `stdin`, and `outputBeforeCrash` tells
  // src/engines.js that this particular tool's non-zero exit follows a complete file.
  if (byName.ironbrew2 && t.ironbrew.cmd) {
    byName.ironbrew2.enabled = true;
    byName.ironbrew2.cmd = [...t.ironbrew.cmd];
    byName.ironbrew2.stdin = 'deobf -t ib2 -f {input} -o {output}';
    byName.ironbrew2.outputBeforeCrash = true;
    byName.ironbrew2.cwd = path.dirname(t.ironbrew.bin);
    ready.push('Ironbrew2 (bundled .NET build, driven through its own console line)');
  } else if (byName.ironbrew2) {
    noteDisabled('ironbrew2', 'Ironbrew2' + (t.ironbrew.note
      ? ` (${t.ironbrew.note})`
      : ' (no IronbrewDeobfuscator build under decompiler-tools/; dotnet build -c Release src/IronbrewDeobfuscator.csproj)'));
  }

  // LuaPro is pure Lua 5.1 and only runs on a real lua/luajit interpreter - the bundled
  // bin/luau cannot start it (Luau has no require and no package.path). Same rule as
  // Prometheus v2: PATH first, then the interpreter this bundle already carries.
  if (byName.luapro_format) {
    const rt = luaRuntime();
    const cli = path.join(t.luaPro, 'src', 'cli.lua');
    if (rt && isFile(cli)) {
      byName.luapro_format.enabled = true;
      byName.luapro_format.cmd = [rt.cmd, 'src/cli.lua', 'format', '{input}', '{output}'];
      byName.luapro_format.cwd = t.luaPro;
      ready.push(`LuaPro formatter (${rt.label})`);
    } else {
      noteDisabled('luapro_format', 'LuaPro formatter' + (isFile(cli)
        ? ' (needs a lua 5.1/luajit on PATH or in decompiler-tools/3-obfuscators/Prometheus/bin; the bundled bin/luau has no require/package.path)'
        : ' (LuaPro is not bundled under decompiler-tools/)'));
    }
  }

  // Tools that provision.json can fetch on demand. If they are already on disk
  // - because they were bundled or fetched by an earlier run - bind them here
  // exactly like the bundled ones, so this same run gets to use them.
  for (const e of (P.load(ROOT).entries || [])) {
    const eng = byName[e.engine];
    if (!eng || !P.satisfied(ROOT, e)) continue;

    if (e.kind === 'npm') {
      const dir = P.resolve(ROOT, e.dir);
      const tsnode = path.join(dir, 'node_modules', 'ts-node', 'dist', 'bin.js');
      const index = path.join(dir, 'src', 'index.ts');
      if (fs.existsSync(tsnode) && fs.existsSync(index)) {
        eng.enabled = true;
        eng.cmd = [process.execPath, tsnode, index, '{input}', '{output}'];
        eng.cwd = dir;
        ready.push(`Provisioned ${e.id}`);
      }
      continue;
    }
    if (e.kind === 'pip') { ready.push(`Provisioned ${e.id}`); continue; }

    if (!e.env) continue;
    if (e.engine === 'unluac_java') {
      const [jcmd, jargs] = javaProbeArgs();
      const [budget, retry] = javaProbeBudgets();
      const verdict = probeRuntime(jcmd, jargs, budget, retry);
      if (verdict !== 'present') {
        disabled.push(verdict === 'slow'
          ? `unluac (jar fetched but Java did not answer within ${budget + retry} ms - it is not missing, retry once the JVM is warm)`
          : 'unluac (jar fetched but Java is missing)');
        continue;
      }
    }
    process.env[e.env] = P.resolve(ROOT, e.dest);
    eng.enabled = true;
    ready.push(`Provisioned ${e.id}`);
  }

  // Tools that still need a build step or a system runtime stay manual-only;
  // they remain in the bundle and can be enabled through the original engines.json.
  for (const e of data.engines) if (!e.enabled && !explained.has(e.name)) disabled.push(e.label || e.name);

  const tempName = `deob_engines_auto_${process.pid}_${Date.now()}.json`;
  const tempPath = path.join(os.tmpdir(), tempName);
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  process.env.DEOB_ENGINES = tempPath;
  return { tempPath, ready, disabled };
}

function showTools() {
  const t = locateTools();
  const py = findPython();
  const lua = luaRuntime();
  const rows = [
    ['bundled tools folder', isDir(TOOLS) ? TOOLS : 'MISSING'],
    [`bin/luau${PF.exeSuffix()}`, isFile(t.luauExe) ? 'READY' : 'MISSING'],
    [`bin/luau-ast${PF.exeSuffix()}`, isFile(t.luauAstExe) ? 'READY' : 'MISSING'],
    ['python', py ? py.version : 'NOT FOUND'],
    ['LuaObfuscator/Ferib deobfuscate.py', isFile(t.forkScript) ? 'READY' : 'MISSING'],
    ['Luraph v14/v15 upstream deob.py', isFile(t.forkDeobPy)
      ? 'PRESENT (runs the input outside the sandbox, so --engine luraph_v14x_fork only)'
      : 'MISSING'],
    ['Prometheus v1', isFile(path.join(t.prometheusRoot, 'pol.py')) ? 'READY' : 'MISSING'],
    ['Prometheus v2 + its Prometheus/ folder', isFile(t.prometheusV2Parser) ? t.prometheusV2Lib
      : 'MISSING (unzip wcrddn/Prometheus into ' + t.prometheusV2Lib + ')'],
    ['Unluau.CLI', t.unluau.bin ? t.unluau.bin : (t.unluau.note || 'MISSING')],
    ['MoonsecDeobfuscator', t.moonsec.bin ? t.moonsec.bin : (t.moonsec.note || 'MISSING')],
    ['IronbrewDeobfuscator', t.ironbrew.bin ? t.ironbrew.bin : (t.ironbrew.note || 'MISSING')],
    ['LuaPro', isFile(path.join(t.luaPro, 'src', 'cli.lua')) ? t.luaPro : 'MISSING'],
    ['unluac-rs', isFile(t.unluacRs) ? t.unluacRs : 'MISSING'],
    ['cLuaDecompiler', isFile(t.cluaExe) ? t.cluaExe : 'MISSING'],
    ['luau-decompiler', isFile(t.luauDec) ? t.luauDec : 'MISSING'],
    ['PSU devirt (使用者自己放的 external/PSU-Deobfuscator)',
     isFile(t.psuCli) && isFile(t.psuDep) ? t.psuDir
       : `MISSING (把整個 repo 放進 ${t.psuDir}，在裡面跑 npm install；上游沒有授權宣告，所以它不能附在壓縮檔裡，我們也不替您抓)`],
    ['lua 5.1 for the lua-only tools', lua ? `${lua.cmd} (${lua.text})` : 'NOT FOUND'],
  ];
  for (const e of P.load(ROOT).entries || []) {
    const why = P.usable(ROOT, e);
    rows.push([`${e.id} (provisionable)`,
      P.satisfied(ROOT, e) ? 'READY'
        : why ? 'needs ' + why
        : e.auto ? 'will fetch' : 'manual --provision ' + e.id]);
  }
  const w = Math.max(...rows.map(r => String(r[0]).length));
  for (const [k, v] of rows) console.log(`  ${k.padEnd(w)} : ${v}`);
}

function runCompatibility(inputs, py) {
  if (!py || !isFile(COMPAT)) return 0;
  const firstFile = inputs.map(s => s.replace(/^"|"$/g, '')).find(s => isFile(path.resolve(s)));
  const args = [...py.args, COMPAT];
  if (firstFile) args.push(firstFile);
  console.log('[AUTO] Compatibility scanner:');
  const r = spawnSync(py.cmd, args, { stdio: 'inherit', windowsHide: false });
  return typeof r.status === 'number' ? r.status : 2;
}

function runDeobx(args) {
  if (!isFile(DEOBX) || !isFile(DEOB)) {
    console.error('[X] Core launcher files are missing: deobx.js / deob.js');
    return 2;
  }
  const finalArgs = [...args];
  // A double-clicked BAT should keep the window open; an automated caller
  // (python dispatcher, CI) must not be left waiting on a key press. stdin is
  // still a TTY when the dispatcher runs from a console window, so it needs a flag.
  if (process.stdin.isTTY && !process.env.DEOB_NOPAUSE && !finalArgs.includes('--pause')) finalArgs.push('--pause');
  const r = spawnSync(process.execPath, [DEOBX, ...finalArgs], {
    stdio: 'inherit',
    windowsHide: false,
    cwd: ROOT,
    env: process.env,
  });
  return typeof r.status === 'number' ? r.status : 1;
}

function provisionIds(argv) {
  const i = argv.indexOf('--provision');
  if (i < 0) return [];
  const ids = [];
  for (let j = i + 1; j < argv.length && !argv[j].startsWith('-'); j++) ids.push(argv[j]);
  return ids;
}

function provisionSource(e) {
  if (e.kind === 'file') return e.url;
  if (e.kind === 'github-archive') return `https://github.com/${e.repo} (${e.ref})`;
  if (e.kind === 'pip') return 'pip ' + e.requirements;
  if (e.kind === 'npm') return 'npm ' + e.dir;
  return e.kind;
}

// Fetch whichever auto-provision tools are missing, before anything reads the
// engines file, so this same run can use them. opt-out: --no-provision / DEOB_PROVISION=0.
async function provisionStep(argv) {
  if (process.env.DEOB_PROVISION === '0' || argv.includes('--no-provision')) {
    console.log('[AUTO] Provisioning        : disabled');
    return [];
  }
  if (argv.includes('--tools') && !argv.includes('--provision')) {
    console.log('[AUTO] Provisioning        : listing only, nothing fetched');
    return [];
  }
  const only = provisionIds(argv);
  const todo = P.plan(ROOT, { only });
  if (!todo.length) { console.log('[AUTO] Provisioning        : nothing missing'); return []; }
  console.log(`[AUTO] Provisioning        : ${todo.length} tool(s) missing, fetching into decompiler-tools/_downloaded/`);
  for (const e of todo) console.log(`        - ${e.id}: ${e.label}\n          source: ${provisionSource(e)}`);
  const out = [];
  for (const e of todo) {
    const r = await P.apply(ROOT, e, { log: (m) => console.log('        ' + m) });
    out.push({ id: e.id, ...r });
    console.log(r.ok ? `        [OK] ${e.id} -> ${r.msg}` : `        [!] ${e.id} skipped: ${r.msg}`);
  }
  return out;
}

// `--help` used to be treated like any other argument: the launcher first ran the provision
// step - which can download runtimes over the network and take minutes - and only then handed
// `--help` to deobx.js, which answered 「忽略不認識的參數」. Someone reading the help has not
// asked to run anything, so it is answered before a single child process starts.
function launcherUsage() {
  return [
    'Revelune — 主管線 auto_tool_launcher.js 的用法',
    '',
    '平時不用直接叫它：把檔案拖到桌面的「Revelune」捷徑，或叫 auto-decompile.py。',
    '  node auto_tool_launcher.js [檔案或資料夾 ...] [選項]',
    '',
    '這個 launcher 自己看的選項:',
    '  --preflight           只檢查環境與工具，不做反混淆',
    '  --provision [名稱]    只抓取缺的工具（不給名稱就抓全部缺的）',
    '  --tools               列出工具狀態（READY / 會抓 / 要自己裝）',
    '  --emit-engines <路徑>  把自動開啟工具後的 engines.json 複製到那個路徑',
    '  --help / -h           顯示這份說明',
    '',
    '其他選項一律轉給 deobx.js，它的說明（包含 --static-only、--engine、--lang 那些）:',
    '  node deobx.js --help',
    '完整流程（桌面交付、批次、收件匣、--out）是 Python 那一層:',
    '  python auto-decompile.py --help',
  ].join('\n');
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(launcherUsage());
    return 0;
  }
  const preflightOnly = argv.includes('--preflight');
  const provisionOnly = argv.includes('--provision');
  const emitAt = argv.indexOf('--emit-engines');
  const provIds = provisionIds(argv);
  const drop = new Set(['--preflight', '--tools', '--provision', ...provIds]);
  if (emitAt >= 0) { drop.add('--emit-engines'); if (argv[emitAt + 1]) drop.add(argv[emitAt + 1]); }
  const args = argv.filter((a, i) => !drop.has(a) && !(emitAt >= 0 && i === emitAt + 1));

  console.log(`[AUTO] Project: ${ROOT}`);
  console.log(`[AUTO] Node.js : ${process.version}`);

  const py = findPython();
  console.log(`[AUTO] Python  : ${py ? py.version : 'NOT FOUND'}`);
  if (py) process.env.PYTHON_BIN = py.cmd;

  // Fetch first, then bind: the engines file built below sees the tools that
  // this run just downloaded.
  const fetched = await provisionStep(argv);
  const failed = fetched.filter((r) => !r.ok && !r.skipped);

  const auto = copyJsonWithLocalEngines(py);
  if (emitAt >= 0 && argv[emitAt + 1]) {
    fs.copyFileSync(auto.tempPath, path.resolve(argv[emitAt + 1]));
    console.log(`[AUTO] Engines file written to ${argv[emitAt + 1]}`);
  }
  console.log(`[AUTO] Bundled Luau runtime : ${process.env.DEOB_LUAU_EXE && isFile(process.env.DEOB_LUAU_EXE) ? 'READY' : 'MISSING'}`);
  console.log(`[AUTO] Bundled Luau AST     : ${process.env.DEOB_LUAU_AST_EXE && isFile(process.env.DEOB_LUAU_AST_EXE) ? 'READY' : 'MISSING'}`);
  console.log(`[AUTO] Auto-enabled tools   : ${auto.ready.length ? auto.ready.join(', ') : 'none'}`);
  console.log(`[AUTO] Manual-only tools    : ${auto.disabled.length ? auto.disabled.join(', ') : 'none'}`);
  if (failed.length) console.log(`[AUTO] Provision failures   : ${failed.map((r) => `${r.id}: ${r.msg}`).join(' | ')}`);

  if (argv.includes('--tools')) { showTools(); try { fs.unlinkSync(auto.tempPath); } catch {} return 0; }
  const real = args;
  if (provisionOnly && real.length === 0) {
    try { fs.unlinkSync(auto.tempPath); } catch {}
    console.log('[AUTO] Provision step complete.');
    return 0;
  }

  if (!py) {
    console.error('[X] Python 3 is required by the main devirtualization bridge.');
    try { fs.unlinkSync(auto.tempPath); } catch {}
    return 2;
  }

  const compatRc = runCompatibility(real, py);
  if (compatRc !== 0) {
    console.error(`[X] Compatibility check returned ${compatRc}.`);
    try { fs.unlinkSync(auto.tempPath); } catch {}
    return compatRc;
  }
  if (preflightOnly && real.length === 0) {
    try { fs.unlinkSync(auto.tempPath); } catch {}
    console.log('[AUTO] Preflight complete.');
    return 0;
  }

  const rc = runDeobx(real);
  try { fs.unlinkSync(auto.tempPath); } catch {}
  return rc;
}

main(process.argv.slice(2)).then(
  (rc) => { process.exitCode = rc; },
  (e) => { console.error('[X] ' + (e && e.stack || e)); process.exitCode = 1; }
);

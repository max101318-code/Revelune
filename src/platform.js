'use strict';
// What a compiled tool is called on the system running us. The bundle carries the
// Windows spelling (`win-x64/Unluau.CLI.exe`); the same build published for Linux is
// `linux-x64/Unluau.CLI` with no suffix at all. Paths written with a hardcoded `.exe`
// were simply not found off Windows, so every lookup asks this module, which reads the
// same signatures.json the Python dispatcher reads - and the tests can query a foreign
// platform without pretending to boot one.
const fs = require('fs');
const path = require('path');
const SIG = require('./signatures.json');

const PLATFORM = SIG.platform;
const ALL_RIDS = [...new Set(Object.values(PLATFORM.rids).flat())];

function systemKey(platform = process.platform) {
  return String(platform).startsWith('win') ? 'win32' : (platform === 'darwin' ? 'darwin' : 'linux');
}

function isWin(platform = process.platform) { return systemKey(platform) === 'win32'; }

function exeSuffix(platform = process.platform) { return PLATFORM.exe_suffix[systemKey(platform)]; }

function ridDirs(platform = process.platform) { return PLATFORM.rids[systemKey(platform)]; }

function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }

// Which system a published filename belongs to: Windows needs the `.exe`, the others
// publish the bare stem. Nothing else in the tree counts as runnable here.
function builtFor(p, platform = process.platform) {
  return String(p).toLowerCase().endsWith('.exe') === isWin(platform);
}

// A foreign build, or a downloaded binary that never got its exec bit, is not a tool we
// can start - say so instead of failing inside the run.
// `access` is a parameter because Windows has no exec bit to test and this branch still
// has to be reachable from the suite.
function runnable(p, platform = process.platform, access) {
  if (!builtFor(p, platform)) return false;
  if (isWin(platform)) return true;
  const check = access || ((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
  return !!check(p);
}

function hasDotnet(platform = process.platform) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const name = isWin(platform) ? 'dotnet.exe' : 'dotnet';
  return dirs.some((d) => { try { return fs.statSync(path.join(d, name)).isFile(); } catch { return false; } });
}

// {cmd, bin} for a CLI published under one of `dirs`, or {cmd: null, note}.
// A .NET build without an apphost for this platform still runs as `dotnet <name>.dll`.
function findAppHost(dirs, stem, opts = {}) {
  const platform = opts.platform || process.platform;
  const rids = ridDirs(platform);
  const names = [...new Set([stem + exeSuffix(platform), stem, stem + '.exe'])];
  const notes = [];
  for (const dir of dirs) {
    for (const sub of rids.map((r) => path.join(dir, r)).concat([dir])) {
      for (const name of names) {
        const p = path.join(sub, name);
        if (!isFile(p) || !builtFor(p, platform)) continue;
        if (runnable(p, platform, opts.access)) return { cmd: [p], bin: p };
        notes.push(`${p} 沒有可執行權限（chmod +x 才會被使用）`);
      }
      const dll = path.join(sub, stem + '.dll');
      if (isFile(dll)) {
        const dotnet = opts.dotnet === undefined ? hasDotnet(platform) : opts.dotnet;
        if (dotnet) return { cmd: ['dotnet', dll], bin: dll };
        return { cmd: null, bin: null, note: `${stem}.dll 需要 dotnet 執行，本機沒有 dotnet` };
      }
    }
  }
  const foreign = [];
  for (const dir of dirs) {
    for (const sub of ALL_RIDS.filter((r) => !rids.includes(r)).map((r) => path.join(dir, r)).concat([dir])) {
      for (const name of [stem + '.exe', stem]) {
        const p = path.join(sub, name);
        // Nothing usable here, but say what was on disk: a build for another system is
        // the difference between "not bundled" and "bundled and useless to you".
        if (isFile(p)) foreign.push(p);
      }
    }
  }
  // the exec-bit note is the actionable one, so it wins over "there is only another
  // platform's build here" when both are true.
  if (notes.length) return { cmd: null, bin: null, note: notes.join('; ') };
  if (foreign.length) {
    return { cmd: null, bin: null, note: `${stem} 只有其他平台的版本（此系統跑不了）: ${foreign.slice(0, 2).join(', ')}` };
  }
  return { cmd: null, bin: null, note: '' };
}

// The table's own entry points, so a folder move is a signatures.json edit in one language.
function appHostDirs(toolKey, root) {
  const spec = PLATFORM.apphosts[toolKey];
  if (!spec) return { dirs: [], stem: '' };
  return { dirs: spec.dirs.map((d) => path.join(root, ...d.split('/'))), stem: spec.stem };
}

// engines.json stores the Windows apphost for some engines ($UNLUAU_EXE, and the paths
// the launcher writes). Off Windows that argv cannot start; look for the same tool with
// this platform's spelling before spawning, and report a real reason when there is none.
function resolveCommand(cmd, opts = {}) {
  const platform = opts.platform || process.platform;
  if (isWin(platform) || !cmd || !cmd[0]) return { cmd, note: '' };
  const head = String(cmd[0]);
  if (!head.toLowerCase().endsWith('.exe')) return { cmd, note: '' };
  const stem = head.slice(0, -4);
  if (isFile(stem) && runnable(stem, platform, opts.access)) return { cmd: [stem].concat(cmd.slice(1)), note: '' };
  const dll = stem + '.dll';
  const dotnet = opts.dotnet === undefined ? hasDotnet(platform) : opts.dotnet;
  if (isFile(dll) && dotnet) return { cmd: ['dotnet', dll].concat(cmd.slice(1)), note: '' };
  return { cmd: null, bin: null,
           note: `${path.basename(head)} 是 Windows 執行檔，目前不是 Windows，` +
                 `且找不到同名的 ${path.basename(stem)} 或 dotnet 元件` };
}

module.exports = { PLATFORM, ALL_RIDS, systemKey, isWin, exeSuffix, ridDirs, runnable,
                   builtFor, findAppHost, appHostDirs, resolveCommand, hasDotnet };

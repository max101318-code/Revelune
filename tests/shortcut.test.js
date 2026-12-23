'use strict';
// The shipped folder has to be able to rebuild its own Desktop shortcut on a machine
// that never saw this project, so the entry point is checked as text (menu wiring,
// nothing destructive in the copy) and then actually run in -DryRun against a temp
// folder to prove it reports success without writing anything.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let pass = 0;
let skipped = 0;
function t(name, fn) { fn(); pass++; console.log('ok ' + name); }
function tUnless(cond, name, fn) {
  // the two live checks below need PowerShell; the shipped tool is Windows-only, but
  // the text contract still has to be reviewable from another machine
  if (cond) { skipped++; console.log('skipped (no PowerShell here): ' + name); return; }
  t(name, fn);
}

const PWSH = (() => {
  if (process.platform === 'win32') return 'powershell';
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' });
    return 'pwsh';
  } catch {
    return null;
  }
})();
if (!PWSH) console.log('[note] 這個平台找不到 PowerShell, 只檢查腳本文字, 實際建立捷徑的兩項跳過');

const ROOT = path.join(__dirname, '..');
const PS1 = path.join(ROOT, 'tools', 'make-shortcut.ps1');
const BAT = fs.readFileSync(path.join(ROOT, 'START.bat'), 'utf8');

t('the shortcut script exists and is UTF-8 with a BOM (PowerShell 5.1 needs it)', () => {
  const raw = fs.readFileSync(PS1);
  assert.strictEqual(raw[0], 0xef);
  assert.strictEqual(raw[1], 0xbb);
  assert.strictEqual(raw[2], 0xbf);
  const text = raw.slice(3).toString('utf8');
  assert.ok(text.includes('Revelune.lnk'), 'shortcut name must be the product name');
  assert.ok(text.includes("GetFolderPath('Desktop')"), 'must follow the real (OneDrive) Desktop');
});
t('the copy only adds files: robocopy /E with the run artifacts excluded', () => {
  const text = fs.readFileSync(PS1, 'utf8');
  assert.ok(/robocopy \$Source \$dest \/E/.test(text), text);
  assert.ok(text.includes('/XD __pycache__ output deob_output input_downloads'));
  for (const flag of ['/MIR', '/PURGE', '/MOVE', '/DEL']) {
    assert.ok(!text.includes(flag), `refuses ${flag}: an install folder may hold self-fetched tools`);
  }
  assert.ok(text.includes('if ($LASTEXITCODE -ge 8)'), 'robocopy 0-7 is success, 8+ is not');
});
t('an existing working install is not silently overwritten or called current', () => {
  const text = fs.readFileSync(PS1, 'utf8');
  assert.ok(text.includes('-not $Refresh'), 'overwrite needs -Refresh');
  assert.ok(text.includes('現有安裝與這份 ZIP 不同'), 'a skipped update must say the install may differ');
  assert.ok(text.includes('舊版已備份'), '-Refresh must preserve the outgoing install');
});
t('START.bat option 9 asks before refreshing an existing install', () => {
  const body = BAT.split(':shortcut')[1].split(':done')[0];
  assert.ok(body.includes('要更新嗎'), body);
  assert.ok(body.includes('set "PSARGS=-Refresh"'), 'yes must reach the installer refresh switch');
  assert.ok(body.includes('[y/N]'), 'the safe default must be no update');
});
t('START.bat wires option 9 to it', () => {
  assert.ok(/\[9\] 桌面捷徑/.test(BAT), BAT);
  assert.ok(/if \/i "!CHOICE!"=="9" set "TARGET=shortcut"/.test(BAT));
  assert.ok(/^:shortcut$/m.test(BAT), 'label must exist at line start');
  const body = BAT.split(':shortcut')[1].split(':done')[0];
  assert.ok(body.includes('tools\\make-shortcut.ps1'), body);
  assert.ok(body.includes('goto done'), 'menu must come back instead of falling through');
});
tUnless(!PWSH, '-DryRun says it would work and writes nothing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-dry-'));
  const dest = path.join(tmp, 'LuaRestore');
  const desk = path.join(tmp, 'Desktop');
  const out = execFileSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', PS1, '-DryRun', '-DestRoot', dest, '-DesktopDir', desk], { encoding: 'utf8' });
  assert.ok(out.includes('[DryRun] robocopy'), out);
  assert.ok(out.includes('.lnk'), out);
  assert.ok(!fs.existsSync(dest) && !fs.existsSync(desk), 'a dry run must not create anything');
  fs.rmSync(tmp, { recursive: true, force: true });
});
tUnless(!PWSH, 'a folder without START.bat is refused', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-bad-'));
  const fake = path.join(tmp, 'tools');
  fs.mkdirSync(fake);
  fs.copyFileSync(PS1, path.join(fake, 'make-shortcut.ps1'));
  let failed = false;
  try {
    execFileSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(fake, 'make-shortcut.ps1'), '-DryRun'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    failed = true;
    assert.ok(String(e.stdout || '') .includes('START.bat') || String(e.stderr || '').includes('START.bat'),
      'should say why it refused');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.ok(failed, 'expected a non-zero exit');
});

tUnless(!PWSH, '-Refresh backs up the old install before replacing its files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-refresh-'));
  try {
    const source = path.join(tmp, 'source');
    const destRoot = path.join(tmp, 'LuaRestore');
    const dest = path.join(destRoot, 'Deobfuscator-Luraph-V15-master');
    const desk = path.join(tmp, 'Desktop');
    for (const root of [source, dest]) {
      fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(root, 'START.bat'), '@echo off\r\n');
      fs.copyFileSync(path.join(ROOT, 'assets', 'icon.ico'), path.join(root, 'assets', 'icon.ico'));
    }
    fs.copyFileSync(PS1, path.join(source, 'tools', 'make-shortcut.ps1'));
    fs.writeFileSync(path.join(source, 'src', 'astclean.js'), 'new build\n');
    fs.writeFileSync(path.join(dest, 'src', 'astclean.js'), 'old build\n');
    const out = execFileSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(source, 'tools', 'make-shortcut.ps1'), '-Refresh',
      '-DestRoot', destRoot, '-DesktopDir', desk], { encoding: 'utf8' });
    assert.ok(out.includes('舊版已備份'), out);
    assert.strictEqual(fs.readFileSync(path.join(dest, 'src', 'astclean.js'), 'utf8'), 'new build\n');
    const backups = fs.readdirSync(destRoot).filter((n) => n.startsWith('Deobfuscator-Luraph-V15-master-backup-'));
    assert.strictEqual(backups.length, 1, 'exactly one outgoing backup');
    assert.strictEqual(fs.readFileSync(path.join(destRoot, backups[0], 'src', 'astclean.js'), 'utf8'), 'old build\n');
    assert.ok(fs.existsSync(path.join(desk, 'Revelune.lnk')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

tUnless(!PWSH, '-Refresh overwrites equal-size files even when timestamps match', () => {
  // robocopy /E /IS /IT treats a same-size + same-timestamp pair as "Same" and skips it
  // at 2s FAT granularity, so a content-only change to an equal-length file was silently
  // dropped (p751 verify_zip: shortcut.test.js asserted "new build\n" but got "old build\n").
  // Pin both timestamps to the same value to make that failure deterministic, then prove
  // the installer now forces the source to win without deleting destination-only files.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-same-'));
  try {
    const source = path.join(tmp, 'source');
    const destRoot = path.join(tmp, 'LuaRestore');
    const dest = path.join(destRoot, 'Deobfuscator-Luraph-V15-master');
    const desk = path.join(tmp, 'Desktop');
    for (const root of [source, dest]) {
      fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(root, 'START.bat'), '@echo off\r\n');
      fs.copyFileSync(path.join(ROOT, 'assets', 'icon.ico'), path.join(root, 'assets', 'icon.ico'));
    }
    fs.copyFileSync(PS1, path.join(source, 'tools', 'make-shortcut.ps1'));
    const srcFile = path.join(source, 'src', 'astclean.js');
    const dstFile = path.join(dest, 'src', 'astclean.js');
    // identical length (10 bytes) AND identical timestamp
    fs.writeFileSync(srcFile, 'new build\n');
    fs.writeFileSync(dstFile, 'old build\n');
    const pinned = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(srcFile, pinned, pinned);
    fs.utimesSync(dstFile, pinned, pinned);
    // a destination-only file (self-fetched tool) must survive the refresh untouched
    fs.mkdirSync(path.join(dest, 'decompiler-tools', '_downloaded'), { recursive: true });
    const keep = path.join(dest, 'decompiler-tools', '_downloaded', 'keep.txt');
    fs.writeFileSync(keep, 'user fetched\n');
    execFileSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(source, 'tools', 'make-shortcut.ps1'), '-Refresh',
      '-DestRoot', destRoot, '-DesktopDir', desk], { encoding: 'utf8' });
    assert.strictEqual(fs.readFileSync(dstFile, 'utf8'), 'new build\n');
    assert.strictEqual(fs.readFileSync(keep, 'utf8'), 'user fetched\n');
    // backup must run before backdating, so the outgoing copy keeps its real timestamp
    const backups = fs.readdirSync(destRoot).filter((n) => n.startsWith('Deobfuscator-Luraph-V15-master-backup-'));
    assert.strictEqual(backups.length, 1, 'exactly one outgoing backup');
    assert.strictEqual(fs.readFileSync(path.join(destRoot, backups[0], 'src', 'astclean.js'), 'utf8'), 'old build\n');
    const sentinel = new Date('2000-01-01T00:00:00Z').getTime();
    assert.ok(fs.statSync(path.join(destRoot, backups[0], 'src', 'astclean.js')).mtimeMs > sentinel,
      'backup must keep the real timestamp, not the backdated sentinel');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

t('the Revelune icon travels inside the package, not from this workspace', () => {
  // the shortcut points at <install>\assets\icon.ico, so a recipient who only has the
  // zip gets the same picture only while that file ships with the zip.
  const ico = path.join(ROOT, 'assets', 'icon.ico');
  assert.ok(fs.existsSync(ico), 'assets/icon.ico must be inside the package');
  const head = fs.readFileSync(ico).subarray(0, 6);
  assert.strictEqual(head.readUInt16LE(0), 0, 'ICO reserved field');
  assert.strictEqual(head.readUInt16LE(2), 1, 'ICO type must be 1 (icon)');
  assert.ok(fs.readFileSync(PS1, 'utf8').includes("assets\\icon.ico"),
    'the script must reference the packaged icon');
});
tUnless(!PWSH, 'a real run writes that icon path into the .lnk (the desktop icon going blank was the bug)', () => {
  // WScript silently accepts an empty IconLocation, and the shipped shortcut was found
  // carrying ",0" - the picture disappears but every exit code still says success.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-icon-'));
  try {
    const dest = path.join(tmp, 'LuaRestore', 'Deobfuscator-Luraph-V15-master');
    const desk = path.join(tmp, 'Desktop');
    fs.mkdirSync(path.join(dest, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'START.bat'), '@echo off\r\n');
    fs.copyFileSync(path.join(ROOT, 'assets', 'icon.ico'), path.join(dest, 'assets', 'icon.ico'));
    execFileSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1,
      '-NoCopy', '-DestRoot', path.join(tmp, 'LuaRestore'), '-DesktopDir', desk], { encoding: 'utf8' });
    const lnk = path.join(desk, 'Revelune.lnk');
    assert.ok(fs.existsSync(lnk), 'shortcut must be created');
    const read = execFileSync(PWSH, ['-NoProfile', '-Command',
      '$ws = New-Object -ComObject WScript.Shell; ' +
      `$ws.CreateShortcut('${lnk.replace(/'/g, "''")}').IconLocation`], { encoding: 'utf8' }).trim();
    assert.ok(/,0$/.test(read), 'icon location needs an index: ' + read);
    const file = read.replace(/,0$/, '');
    assert.ok(file.length > 0, 'IconLocation came back empty - the desktop icon would be blank: ' + read);
    assert.strictEqual(path.normalize(file), path.normalize(path.join(dest, 'assets', 'icon.ico')),
      'the shortcut must use the icon that ships inside the install: ' + read);
    assert.ok(fs.existsSync(file), 'the icon the shortcut points at must exist: ' + file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`${pass} tests passed${skipped ? `, ${skipped} skipped (no PowerShell on this platform)` : ''}`);

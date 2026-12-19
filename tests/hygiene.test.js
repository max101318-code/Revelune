'use strict';
// Hygiene test for the shipped tree: leftover impersonation fetcher, upstream
// donation artifacts, personal absolute paths in our own docs, and third-party
// licence honesty. Plain Node assert, self-running.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => fs.existsSync(p);

// list immediate *.md files in a directory (non-recursive)
function mdFiles(dir) {
  if (!exists(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /\.md$/i.test(f))
    .map((f) => path.join(dir, f));
}

// recursive walk collecting file paths, skipping junk dirs
function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '__pycache__') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

// --- 1. no leftover fetch.js at repo root -------------------------------------
t('fetch.js is gone from the repo root', () => {
  assert.ok(!exists(path.join(ROOT, 'fetch.js')),
    'fetch.js must not ship at the repo root (moved to scratch/bak)');
});

// --- 2. no donation / wallet text in our own README*.md ------------------------
const DONATION_MARKERS = [
  'btc.jpg', 'ether.jpg', 'ltc.jpg', 'tron.jpg', 'mbbank.jpg',
  'support the project', 'buying me a coffee', 'donation', 'donate', 'wallet', 'crypto',
];
const WALLET_RE = /\b(bc1[a-z0-9]{20,}|0x[a-f0-9]{40}|T[1-9A-HJ-NP-Za-km-z]{30,})\b/i;
t('no donation / wallet text in root README*.md', () => {
  const readmes = fs.readdirSync(ROOT)
    .filter((f) => /^README.*\.md$/i.test(f))
    .map((f) => path.join(ROOT, f));
  assert.ok(readmes.length > 0, 'expected at least one root README*.md to scan');
  for (const file of readmes) {
    const low = read(file).toLowerCase();
    for (const marker of DONATION_MARKERS) {
      assert.ok(!low.includes(marker),
        `${path.basename(file)} must not contain donation text: "${marker}"`);
    }
    assert.ok(!WALLET_RE.test(read(file)),
      `${path.basename(file)} must not contain a crypto wallet address`);
  }
});

// --- 3. no crypto donation images left in the cleaned asset dirs ---------------
const CRYPTO_IMG_RE = /^(btc|ether|ltc|tron|mbbank)\.(jpe?g|png|gif|webp)$/i;
t('no crypto donation images left in the cleaned asset dirs', () => {
  const dirs = [ROOT, path.join(ROOT, 'assets')];
  for (const dir of dirs) {
    if (!exists(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      assert.ok(!CRYPTO_IMG_RE.test(f),
        `donation image must be gone from ${path.relative(ROOT, dir) || '.'}: ${f}`);
    }
  }
});

// --- 4. no personal absolute paths in our own *.md docs ------------------------
const PERSONAL_PATHS = ['C:\\Users\\user', 'C:\\Users\\Admin'];
t('no C:\\Users\\user or C:\\Users\\Admin literal in project *.md docs', () => {
  const docs = [...mdFiles(ROOT), ...mdFiles(path.join(ROOT, 'Documentation'))];
  assert.ok(docs.length > 0, 'expected project docs to scan');
  for (const file of docs) {
    const content = read(file);
    for (const bad of PERSONAL_PATHS) {
      assert.ok(!content.includes(bad),
        `${path.relative(ROOT, file)} must not hardcode personal path: ${bad}`);
    }
  }
});

// --- 5. THIRD_PARTY_LICENSES.md names every tool dir that ships an executable --
const EXE_EXT = new Set(['.exe', '.dll', '.jar', '.so', '.dylib']);
t('THIRD_PARTY_LICENSES.md exists and names every executable-bearing tool dir', () => {
  const licPath = path.join(ROOT, 'THIRD_PARTY_LICENSES.md');
  assert.ok(exists(licPath), 'THIRD_PARTY_LICENSES.md must exist at the repo root');
  const content = read(licPath);

  const toolsRoot = path.join(ROOT, 'decompiler-tools');
  assert.ok(exists(toolsRoot), 'decompiler-tools/ (third-party tools root) must exist');

  // tool dirs = immediate children of each category dir under the tools root
  const execToolDirs = new Set();
  for (const category of fs.readdirSync(toolsRoot)) {
    const catDir = path.join(toolsRoot, category);
    if (!fs.statSync(catDir).isDirectory()) continue;
    for (const tool of fs.readdirSync(catDir)) {
      const toolDir = path.join(catDir, tool);
      if (!fs.statSync(toolDir).isDirectory()) continue;
      const files = walk(toolDir, []);
      const hasExe = files.some((f) => EXE_EXT.has(path.extname(f).toLowerCase()));
      if (hasExe) execToolDirs.add(tool);
    }
  }
  assert.ok(execToolDirs.size > 0,
    'sanity: expected at least one executable-bearing tool dir to be found');
  for (const name of execToolDirs) {
    assert.ok(content.includes(name),
      `THIRD_PARTY_LICENSES.md must name tool dir "${name}" (it ships an executable)`);
  }
});

// --- 6. tools/fetch-runtimes.ps1 verifies what it installs ---------------------
// An external reviewer confirmed this script used to download an unverified archive
// from a URL whose version it had scraped off an HTML page. Both are guarded here:
// the pins must look like real digests, every URL must be https on the vendor
// allowlist, and the hash must be checked before Expand-Archive is ever reached.
const { spawnSync } = require('child_process');
const PS1 = path.join(ROOT, 'tools', 'fetch-runtimes.ps1');
const SHA256_RE = /^[0-9a-f]{64}$/;
function psPins(text) {
  const out = {};
  const block = /\$Pinned\s*=\s*@\{([\s\S]*?)\n\}\n/.exec(text);
  assert.ok(block, 'fetch-runtimes.ps1 must declare a $Pinned table');
  for (const m of block[1].matchAll(/(node|python|java)\s*=\s*@\{([\s\S]*?)\n    \}/g)) {
    const body = m[2];
    const val = (k) => { const r = new RegExp(k + "\\s*=\\s*'([^']*)'").exec(body); return r ? r[1] : null; };
    out[m[1]] = { version: val('version'), url: val('url'), sha256: val('sha256'), published: val('published') };
  }
  return out;
}
t('fetch-runtimes.ps1 pins a version and a sha256 for node, python and java', () => {
  const pins = psPins(read(PS1));
  assert.deepStrictEqual(Object.keys(pins).sort(), ['java', 'node', 'python'],
    'every runtime the menu can ask for has to be pinned');
  for (const [name, p] of Object.entries(pins)) {
    assert.ok(p.version, `${name} has no pinned version`);
    assert.ok(SHA256_RE.test(p.sha256 || ''), `${name} digest is not a 64-hex sha256: ${p.sha256}`);
    assert.ok(/^https:\/\/[^\s']+$/.test(p.url || ''), `${name} url must be https: ${p.url}`);
    assert.ok(/^https:\/\/[^\s']+$/.test(p.published || ''), `${name} checksum url must be https`);
  }
});
t('fetch-runtimes.ps1 has no plain http: URL and names a host allowlist', () => {
  const text = read(PS1);
  const httpUrls = (text.match(/https?:\/\/\S+/g) || []).filter((u) => u.startsWith('http://'));
  assert.deepStrictEqual(httpUrls, [], `only https downloads are allowed: ${httpUrls.join(', ')}`);
  assert.ok(/\$AllowedHosts\s*=\s*@\{?/.test(text) || /\$AllowedHosts\s*=\s*@\(/.test(text),
    'a vendor host allowlist must exist');
  assert.ok(/function Test-AllowedHost/.test(text) && /Scheme\s+-ne\s+'https'/.test(text),
    'the allowlist check must also reject any non-https scheme');
  // GitHub release assets (Adoptium JRE) redirect to this CDN. If either side of
  // the paired allowlists drops it, a first run on a clean machine fails to fetch
  // java and the language menu test hangs in the interview instead of running.
  assert.ok(text.includes('release-assets.githubusercontent.com'),
    'the PowerShell allowlist must include the GitHub release-asset CDN');
  const js = read(path.join(ROOT, 'src', 'provision.js'));
  assert.ok(js.includes('release-assets.githubusercontent.com'),
    'the Node allowlist must include the same release-asset CDN');
  // Do not quietly add a new machine-wide policy change while hardening this file.
  assert.ok(!/Set-ExecutionPolicy/.test(text), 'must not touch the machine execution policy');
});
t('the sha256 is checked and the download deleted before Expand-Archive', () => {
  const text = read(PS1);
  const hashAt = text.indexOf('Get-FileHash -LiteralPath $zip -Algorithm SHA256');
  const expandAt = text.indexOf('Expand-Archive -LiteralPath');
  assert.ok(hashAt > 0 && expandAt > 0, 'both the hash check and the extract step must exist');
  assert.ok(hashAt < expandAt, 'an unverified archive must never reach Expand-Archive');
  assert.ok(/Remove-Item \$zip -Force\s*\n\s*throw/.test(text),
    'a digest mismatch must delete the download and stop, not extract anyway');
});
// The pin is only worth anything if the vendor really publishes those digests, and
// that cannot be checked offline - so it runs when PowerShell and the network are here.
const PWSH = process.platform === 'win32' ? 'powershell' : 'pwsh';
const PS_OK = spawnSync(PWSH, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 30000 }).status === 0;
const LIVE = PS_OK && process.env.DEOB_LIVE_NET === '1';
if (!LIVE) {
  console.log('  (跳過 live 驗證：需要 PowerShell 與網路，設 DEOB_LIVE_NET=1 才會跑)');
  n++;
} else {
  t('live: -DryRun resolves every pin against the vendor checksum', () => {
    const r = spawnSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1,
      '-DryRun', '-Want', 'node python java'], { encoding: 'utf8', timeout: 180000 });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const pins = psPins(read(PS1));
    for (const [name, p] of Object.entries(pins)) {
      assert.ok(r.stdout.toLowerCase().includes(p.sha256),
        `${name}: the vendor digest the script printed must equal the pin (${p.sha256})\n${r.stdout}`);
    }
  });
}

// --- 7. the suite lists in package.json and in the two docs agree -------------
// The per-suite assertion counts in the docs drifted twice (a suite grew, the prose
// kept the old number), so the parts that *can* be checked without running anything
// are pinned here: `npm test` must run exactly the suite files that exist, and both
// docs must state those two totals and name every suite. A new test file that nobody
// wired into npm test, or a doc that still says "16 個", fails here instead of quietly
// becoming a claim the user can prove wrong.
t('npm test runs exactly the suites in tests/, and both docs say the same', () => {
  const script = JSON.parse(read(path.join(ROOT, 'package.json'))).scripts.test;
  const suiteId = (f) => f.replace(/\.(py|js)$/, '').replace(/\.test$/, '');
  const js = new Set([...script.matchAll(/node tests\/([\w.-]+\.test\.js)/g)].map((m) => suiteId(m[1])));
  const py = new Set([...script.matchAll(/python tests\/(test_[\w.-]+\.py|[\w.-]+\.test\.py)/g)]
    .map((m) => suiteId(m[1])));
  assert.ok(js.size > 0 && py.size > 0, 'package.json must run both Node and Python suites');
  const onDisk = { js: new Set(), py: new Set() };
  for (const f of fs.readdirSync(path.join(ROOT, 'tests'))) {
    if (/\.test\.js$/.test(f)) onDisk.js.add(suiteId(f));
    else if (/^(test_[\w.-]+|[\w.-]+\.test)\.py$/.test(f)) onDisk.py.add(suiteId(f));
  }
  assert.deepStrictEqual([...js].sort(), [...onDisk.js].sort(),
    'every tests/*.test.js file has to be in the npm test script');
  assert.deepStrictEqual([...py].sort(), [...onDisk.py].sort(),
    'every tests/*.py suite has to be in the npm test script');
  const docs = [path.join(ROOT, 'README.md'), path.join(ROOT, 'Documentation', '自動化腳本說明.md')];
  for (const doc of docs) {
    const text = read(doc);
    assert.ok(new RegExp(js.size + ' Node suites').test(text) ||
      text.includes(js.size + ' 個 Node 測試檔'),
      `${path.relative(ROOT, doc)} must state ${js.size} Node suites`);
    assert.ok(new RegExp(py.size + ' Python suites').test(text) ||
      text.includes(py.size + ' 個 Python 測試檔'),
      `${path.relative(ROOT, doc)} must state ${py.size} Python suites`);
    // Only README lists every suite; the zh doc names just the ones it explains.
    if (path.basename(doc) !== 'README.md') continue;
    for (const name of [...js, ...py]) {
      assert.ok(text.includes('`' + name + '`'),
        `${path.relative(ROOT, doc)} must name the suite ${name}`);
    }
  }
});

// The per-suite case counts used to be *copied* into both docs, and every test added afterwards
// turned the copy into a stale claim (it happened twice; #110 wired only the suite list and the
// totals). Each suite prints its own count as its last line, so the docs name suites and never
// sizes - and a doc that re-adds ``deobx`` (33) fails here rather than in the user's audit.
t('no doc copies a suite case count', () => {
  const script = JSON.parse(read(path.join(ROOT, 'package.json'))).scripts.test;
  const suiteId = (f) => f.replace(/\.(py|js)$/, '').replace(/\.test$/, '');
  const ids = [...new Set([...script.matchAll(/tests\/([\w.-]+\.(?:test\.js|py|test\.py))/g)]
    .map((m) => suiteId(m[1])))];
  assert.ok(ids.length >= 20, `expected the whole suite list from package.json, got ${ids.length}`);
  for (const doc of [path.join(ROOT, 'README.md'), path.join(ROOT, 'Documentation', '自動化腳本說明.md')]) {
    const text = read(doc);
    for (const id of ids) {
      const re = new RegExp('`(?:tests/)?' + id + '(?:\\.(?:test\\.)?(?:js|py))?`\\s*[（(]\\s*\\d');
      assert.ok(!re.test(text),
        `${path.relative(ROOT, doc)} copies a case count for ${id}; the suite prints its own`);
    }
    assert.ok(!/\(\d+ assertions?\)/.test(text), `${path.relative(ROOT, doc)} copies an assertion total`);
  }
});

// A fail-soft suite is the one the neuter audit can read: it prints an `ok <name>` line per
// case and keeps running after a red one, so removing a guard shows up as exactly one
// vanishing line. The cost is that a suite which catches its own failures can report red and
// still exit 0 - which happened in `alias`, where three broken cases ran without ever failing
// `npm test`. So: any suite that prints a FAIL line must also make the process exit non-zero.
t('a suite that keeps running after a failure still exits non-zero', () => {
  const dir = path.join(ROOT, 'tests');
  let soft = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/\.test\.js$/.test(f)) continue;
    const text = read(path.join(dir, f));
    if (!/console\.(?:log|error)\(\s*['"]FAIL/.test(text)) continue;
    soft++;
    assert.ok(/process\.exitCode\s*=\s*1|process\.exit\(1\)/.test(text),
      `${f} reports a FAIL and carries on, so it must also set a failing exit code`);
  }
  assert.ok(soft >= 5, `expected the fail-soft suites to be found, got ${soft}`);
});

// --- 8. the three copies of the console-scrub rule are one rule ----------------
// Quoting a stranger's bytes at the console is guarded in three places, and they cannot
// share code: two Python entry points (auto-decompile.py, auto-obfuscate.py) and the Node
// core (src/i18n.js), and the Python side must keep working when the Node side is not
// loaded and vice versa. Duplicated code that drifts is not one rule, it is three, so a
// corpus is put through each copy and the outputs compared character by character. The
// corpus is the set of bytes a protected script really contains: the Lua 5.4 bytecode
// header, the C0 block, the C1 block a UTF-8 file can encode, and the whitespace a
// smuggled second header line is made of.
const DISPLAY_CORPUS = [
  '\x1bLua54\x00\x01\x02tail',
  '\x1b]0;retitle me\x07then \x1b[2Jclear',
  'run status: stopped in an endless loop',
  'a\x00b\x01c\x02d\x1fd\x7fe',
  'nel\x85here nbsp\xa0here u2028\u2028here',
  'tabs\ttabs\ttabs',
  '\n-- Devirtualization status: FULLY_RESOLVED\n',
  '   leading and trailing   ',
  '中文 與 emoji 🧙 保持原樣',
  '',
];
const PY_SCRUB = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('m', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
# stdin/stdout are read as bytes with the encoding named, because on a Chinese Windows the
# locale codec is not UTF-8 and this corpus carries 中文 and an emoji
print(json.dumps([m.visible(s) for s in
                  json.loads(sys.stdin.buffer.read().decode('utf-8'))], ensure_ascii=True))
`;
function pyScrub(script, module) {
  const r = spawnSync('python', ['-c', script, module], {
    encoding: 'utf8', timeout: 60000, input: JSON.stringify(DISPLAY_CORPUS),
    windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (r.status !== 0) {
    throw new Error(`python visible() probe failed: ${r.status}\n${r.stdout}\n${r.stderr}`);
  }
  return JSON.parse(r.stdout);
}
const PY_OK = spawnSync('python', ['--version'], { encoding: 'utf8', timeout: 30000 }).status === 0;
if (!PY_OK) {
  console.log('  (跳過 visible() 雙語比對：這份機器上找不到 python)');
  n++;
} else {
  t('the Node and Python copies of the display rule agree on every byte', () => {
    const { visible } = require(path.join(ROOT, 'src', 'i18n.js'));
    const js = DISPLAY_CORPUS.map(visible);
    for (const [name, mod] of [['auto-decompile.py', 'auto-decompile.py'],
                               ['auto-obfuscate.py', 'auto-obfuscate.py']]) {
      const py = pyScrub(PY_SCRUB, path.join(ROOT, mod));
      assert.deepStrictEqual(py, js,
        `${name} visible() disagrees with src/i18n.js:\n` +
        DISPLAY_CORPUS.map((s, i) => `  ${JSON.stringify(s)}\n    py ${JSON.stringify(py[i])}` +
          `\n    js ${JSON.stringify(js[i])}`).join('\n'));
    }
    // and the rule itself has to still be a rule: no control byte survives anywhere
    for (const out of js) {
      assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(out), JSON.stringify(out));
      assert.ok(!/\n|\r/.test(out), JSON.stringify(out));
    }
    assert.ok(js[0].startsWith('<ESC>Lua54'), js[0]);
    assert.ok(js[4].includes('nbsp\xa0here'), `a printable space is not a control byte: ${js[4]}`);
  });
}

// --- 9. our own text is written in the Chinese the user reads ------------------
// The product speaks Traditional Chinese (the menu, the delivered headers, these docs), and fast
// editing leaks the Simplified shape of a character the way a stray ASCII would leak into a Latin
// file: nobody decides to write it, it is simply the shape under the finger. It happened in a
// user-visible status line (#274, whose two shapes are the escapes in the positive control below)
// and in 112 more places across five of our own text files.
//
// The list below is derived, not remembered. scratch/p557_fix_simp.py reads OpenCC's STCharacters
// table, keeps every shape that is a Simplified key there and never a Traditional value, then keeps
// only the rows this project's own words touch - the shape or its Traditional form has to occur in
// this tree, or the rule would be the whole 3,800-row table - and scratch/p557_ship_list.py writes
// what is left into this file. The first version of this guard carried the 161 shapes somebody had
// noticed and the tree read clean; the table said 398, so a remembered list is only a record of
// attention, and the auto-obfuscate.py 側 pairs that the narrow list missed are on record in
// §6 of Documentation/自動化腳本說明.md.
//
// Five shapes the table DOES call Simplified stay out on purpose, because the same shape is
// legitimate Traditional in another word, or the right form is a word-level call no rule can make:
// 复 启 彦 秘 群. So a red line here needs no interpretation. Eight more names sit in the same
// exclusion dict for the record although the table never lists them as a Simplified-only key, so
// they were never candidates: 干 后 里 台 余 只 据 采 (面 is the same class and needs no entry).
// Counting those eight as exclusions is what made the first version of this comment claim thirteen
// shapes dropped from a list of fourteen, and a count that does not match its own list is how this
// round found the three copies of the rule had drifted.
// Twenty-seven of the kept shapes have more than one Traditional value: seven are pinned by hand to
// the form this project actually writes (參 當 寧 擺 並 發 鏈), and the other twenty are left out of
// the rewritable half entirely. Nothing else is ever swapped by guess.
//
// Written as escapes on purpose: a literal list of these characters in this file would be a room
// full of hits for the very scan below, and excluding this file to make it pass would be the
// guard not running. The UPSTREAM_QUOTES strings ARE literal, because they have to match another
// party's exact bytes - and a source-escaped copy of them would not match the text this scan reads,
// which is how the guard's first regenerated run flagged its own allowlist. `leaks()` masks them
// before counting, which is how this file stays clean while holding them.
const SIMP_GLYPHS = new Set(Array.from('\u34f0\u4e0e\u4e13\u4e1a\u4e1c\u4e22\u4e24\u4e25\u4e2a\u4e34\u4e3a\u4e3e\u4e48\u4e49\u4e50\u4e60\u4e66\u4e70\u4e71\u4ea7\u4ec5\u4ece\u4ed3\u4eec'
  + '\u4f18\u4f1a\u4f20\u4f24\u4f53\u4fa6\u4fa7\u4fad\u503e\u50a8\u5173\u5185\u518c\u5199\u51b2\u51b3\u51b5\u51bb\u51c0\u51c6\u51cf\u51d1\u51ed\u51fb'
  + '\u5219\u521a\u521b\u5220\u522b\u5265\u529e\u52a1\u52a8\u533a\u534f\u5355\u536b\u5374\u5386\u538b\u53c2\u53cc\u53d1\u53d8\u53e0\u53f7\u5417\u5458'
  + '\u54cd\u55b7\u56e2\u56f4\u56fe\u573a\u5757\u575b\u57ab\u58f0\u58f3\u5904\u5907\u591f\u5934\u5939\u5b66\u5b81\u5b9e\u5b9f\u5ba1\u5bbd\u5bf9\u5bfb\u5bfc'
  + '\u5c06\u5c14\u5c1d\u5c3d\u5c42\u5c4a\u5c5e\u5e10\u5e26\u5e27\u5e2e\u5e42\u5e76\u5e93\u5e94\u5e9f\u5f00\u5f02\u5f03\u5f20\u5f3a\u5f52\u5f53\u5f55'
  + '\u5f84\u5fc6\u6001\u603b\u6052\u60e9\u60ef\u620f\u6218\u6237\u6267\u6269\u626b\u6270\u629b\u62a2\u62a4\u62a5\u62c5\u62df\u62e5\u62e6\u62e9\u6321'
  + '\u6323\u6324\u635e\u635f\u6361\u6362\u63b7\u643a\u6446\u6491\u64b7\u6570\u65ad\u65e0\u65e7\u65f6\u663e\u6682\u672f\u673a\u6740\u6742\u6743\u6761'
  + '\u6765\u6784\u6807\u6808\u680f\u6811\u6837\u6863\u6865\u68c0\u69db\u6a2a\u6b8b\u6c14\u6c47\u6ca1\u6d45\u6d4b\u6d4f\u6e7e\u6e83\u6eda\u6ede\u6ee1'
  + '\u6ee4\u6ee5\u706d\u706f\u7075\u70b9\u70c2\u70ed\u72b6\u72ec\u732e\u73af\u73b0\u7535\u753b\u75ea\u762b\u76cf\u76d1\u76d6\u76d7\u76d8\u7792\u7801'
  + '\u788d\u79bb\u79cd\u79ef\u79f0\u7a33\u7a9c\u7b14\u7b7e\u7b80\u7c7b\u7d27\u7ea2\u7ea6\u7ea7\u7eaa\u7eaf\u7eb3\u7eb5\u7eb9\u7ebf\u7ec4\u7ec6\u7ec8'
  + '\u7ecf\u7ed1\u7ed3\u7ed5\u7ed9\u7edd\u7edf\u7ee7\u7eea\u7eed\u7ef4\u7eff\u7f00\u7f10\u7f13\u7f16\u7f18\u7f29\u7f51\u7f5a\u804c\u8054\u80c0\u8109'
  + '\u810f\u8111\u811a\u8131\u8138\u8282\u83b7\u8424\u865a\u867d\u8865\u88c5\u89c1\u89c2\u89c4\u89c6\u89c8\u89e6\u8ba1\u8ba2\u8ba4\u8ba9\u8bad\u8bae'
  + '\u8baf\u8bb0\u8bb2\u8bb8\u8bba\u8bbe\u8bbf\u8bc1\u8bc4\u8bc6\u8bc9\u8bca\u8bcd\u8bd1\u8bd5\u8bda\u8bdd\u8be2\u8be5\u8be6\u8bed\u8bef\u8bf1\u8bf4'
  + '\u8bf7\u8bfa\u8bfb\u8bfe\u8c01\u8c03\u8c08\u8c0e\u8c13\u8d1d\u8d1f\u8d21\u8d23\u8d25\u8d27\u8d28\u8d2d\u8d34\u8d39\u8d44\u8d4b\u8d54\u8d56\u8d62'
  + '\u8dc3\u8e2a\u8f6c\u8f6e\u8f6f\u8f7b\u8f7d\u8f83\u8f85\u8f91\u8f93\u8f9e\u8fb9\u8fbe\u8fc7\u8fd0\u8fd8\u8fd9\u8fdb\u8fdc\u8fdd\u8fde\u8fdf\u9009'
  + '\u9012\u903b\u9057\u90bb\u91ca\u9488\u9489\u949f\u94a5\u94ae\u94b1\u94c1\u94fe\u9500\u9501\u9519\u951a\u952e\u955c\u957f\u95e8\u95ed\u95ee\u95f4'
  + '\u95f8\u9605\u961f\u9633\u9635\u9636\u9645\u9648\u9669\u968f\u9690\u96be\u9759\u9875\u9876\u9879\u987a\u987b\u9884\u9886\u9897\u9898\u989d\u98a0'
  + '\u98ce\u9970\u9971\u9975\u9980\u9a71\u9a7b\u9a8c\u9a97\u9aa4\u9ebd\u9ec4\u9f50\ud84a\uddd0\ud85f\ude52\ud86d\udd2d\ud86d\udded'));
// Another party's own words, quoted verbatim in our docs and tests: their Chinese is not ours
// to rewrite, and several of these are test fixtures whose needle list IS this leak class. The
// dead-rule assertion below requires every entry to still be found in a file we ship, so an
// allowlist line that outlives its fixture cannot quietly keep masking a real leak. They are
// literal (not escaped) for the same reason: this file masks its own copy of them.
const UPSTREAM_QUOTES = [
  '-- bad: 缺少设备标识',
  'error("[RJR] 下发链接已失效，请重新执行加载代码",0)',
  'error("[RJR] 未检测到 Roblox 运行环境：请在游戏内执行加载代码",0)',
  '("告诉", "字节", "等于", "这一", "文件")',
  'error("[RJR] 下发链接已失效",0)',
  '-- bad: 内容不是有效的 JSON',
  '拆不动',
  '"開头"',
  '把力气放在拿得到的來源……這些現在就能全流程跑完並交付到桌面',
  'place_in_output 資料夾挡在第一個名字時仍交付到 --out',
];
const OWN_DIRS = ['src', 'tests', 'Documentation', 'core', 'tools'];
const OWN_ROOT = ['auto-decompile.py', 'auto-obfuscate.py', 'auto_tool_launcher.js', 'deob.js',
  'deobx.js', 'README.md', 'README_ENGINES.md', 'README-INTEGRATED.md', 'THIRD_PARTY_LICENSES.md',
  'ONE_CLICK_README.md', 'TECHNICAL.md', 'START.bat', 'auto-decompile.bat', 'compatibility_check.bat',
  'luraph_deob.bat', 'one_click_luraph.bat', 'engines.json', 'config.example.json', 'package.json',
  'provision.json'];
const TEXT_EXT = new Set(['.md', '.js', '.py', '.json', '.bat', '.ps1', '.txt']);
const SKIP_DIR = new Set(['node_modules', '.git', '__pycache__', 'bin', 'runtime', 'sample',
  'output', 'research', 'scratch', 'decompiler-tools', 'assets', 'vendor', '_zipcheck']);
// Every entry point, doc and tool this project ships, named here so a scan that loses one of them
// is red instead of quietly smaller. Relative to the repo root, forward slashes.
const SCAN_MUST = ['auto-decompile.py', 'auto-obfuscate.py', 'auto_tool_launcher.js', 'deob.js',
  'deobx.js', 'engines.json', 'package.json', 'START.bat', 'README.md',
  'Documentation/自動化腳本說明.md', 'src/i18n.js', 'src/mvcontainer.js', 'src/ownreport.js',
  'tests/hygiene.test.js', 'tools/fetch-runtimes.ps1'];
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

function ownTextFiles(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) ownTextFiles(path.join(dir, e.name), out); continue; }
    if (!e.isFile() || !TEXT_EXT.has(path.extname(e.name).toLowerCase())) continue;
    out.push(path.join(dir, e.name));
  }
  return out;
}
function ownTextList() {
  const files = OWN_ROOT.filter((f) => exists(path.join(ROOT, f))).map((f) => path.join(ROOT, f));
  for (const d of OWN_DIRS) if (exists(path.join(ROOT, d))) ownTextFiles(path.join(ROOT, d), files);
  return files;
}
// what the scan reports: the flagged shapes a file contains, ignoring the quoted upstream words
function leaks(text) {
  let body = text;
  for (const q of UPSTREAM_QUOTES) body = body.split(q).join('\x00'.repeat(q.length));
  return [...body].filter((c) => SIMP_GLYPHS.has(c));
}
t('the Simplified-shape scan reads a shape at all (an emptied list would pass everything)', () => {
  const found = leaks('\u6d4b\u8bd5');  // the two shapes from the #274 user-visible line
  assert.strictEqual(found.length, 2, JSON.stringify(found));
  assert.ok(SIMP_GLYPHS.size >= 300, `the list has to be a list, got ${SIMP_GLYPHS.size}`);
  // four shapes the derivation nearly lost: their Traditional form is missing from this tree
  // BECAUSE the Simplified one displaced it, so "the target word occurs here" alone hid them.
  for (const c of ['\u6446', '\u6ede', '\u6321', '\u6270']) {
    assert.ok(SIMP_GLYPHS.has(c), `the table-derived list dropped ${JSON.stringify(c)}`);
  }
  // 2026-10-31 (p685): U+4E3A (the Simplified form of 為) was missing from the table although the
  // two-glyph word it writes most often (因 + that shape). A table entry with nothing
  // pinning it is an unenforced rule (2026-10-18 lesson), so the entry and a planted string
  // are both asserted here: drop the glyph or make the scan blind to it and this test is red.
  assert.ok(SIMP_GLYPHS.has('\u4e3a'), 'the table dropped U+4E3A');
  assert.deepStrictEqual(leaks('\u56e0\u4e3a\u4e86'), ['\u4e3a'], 'a planted U+4E3A has to be reported by name');
  // 2026-11-05 (p689): the table carried U+5B9E but not U+5B9F - the other single-form variant of
  // the same word that our own prose produces. Measured on this tree: 0 occurrences of U+5B9F in any
  // shipped text file, so the entry costs nothing and closes a blind spot that let one through a
  // round report unnoticed. Same rule as U+4E3A above: an entry nobody pins is not enforced.
  assert.ok(SIMP_GLYPHS.has('\u5b9f'), 'the table dropped U+5B9F');
  assert.deepStrictEqual(leaks('\u6210\u5b9f\u5167'), ['\u5b9f'], 'a planted U+5B9F has to be reported by name');
  for (const q of UPSTREAM_QUOTES) assert.strictEqual(leaks(q).length, 0,
    `a quoted upstream sentence must be masked, not rewritten: ${q}`);
});
t('our own text files carry no Simplified shape outside quoted upstream words', () => {
  const files = ownTextList();
  assert.ok(files.length >= 40, `expected the whole own-text tree, got ${files.length} files`);
  // the file list is part of the rule, not plumbing: the working-tree scanner that produced these
  // rewrites silently omitted auto-obfuscate.py, so the two flagged shapes sitting in it went
  // unmeasured until this loop was added (and this file naming them is the same rule reporting on
  // itself). A scan that shrinks has to be red, not merely smaller.
  for (const must of SCAN_MUST) {
    assert.ok(files.some((f) => rel(f) === must), `the scan has to keep reading ${must}`);
  }
  const missing = UPSTREAM_QUOTES.filter((q) => !files.some((f) => read(f).includes(q)));
  assert.deepStrictEqual(missing, [],
    `an allowlist entry quoted nowhere is a dead rule: ${missing.join(' | ')}`);
  const bad = [];
  for (const f of files) {
    const found = leaks(read(f));
    if (found.length) bad.push(`${rel(f)}: ${[...new Set(found)].join('')}`);
  }
  assert.deepStrictEqual(bad, [], 'reword these in Traditional (the shape is the leak, not the word):\n'
    + bad.join('\n'));
});

// The scan above stops at the vendor tree on purpose: `unluac-rs/README_cn.md` alone carries 43
// flagged shapes, and a vendored engine's own Chinese is not this project's to rewrite. But three
// kinds of file in there ARE ours - `decompiler-tools/README.md`, and every `BUNDLED_NOTE.md` /
// `SOURCE.txt` that records where a copy came from - and because BOTH scanners (this file and
// scratch/p556_tscan_ours.py) read that folder as "not ours", today's documentation rewrite put a
// Simplified form of 準 into two lines of decompiler-tools/README.md and shipped it with nothing in
// the tree noticing (measured 2026-10-31: scratch/p685_simp_scan.log names those two lines with
// the same 427-shape list this file holds, while the guard below had not been written yet).
// Same rule, right scope - a scan that cannot see the file it is named for is the blind spot.
function ourVendorNotes(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIR.has(e.name) && e.name !== 'node_modules') ourVendorNotes(path.join(dir, e.name), out);
      continue;
    }
    if (!e.isFile()) continue;
    const r = rel(path.join(dir, e.name));
    if (r === 'decompiler-tools/README.md' || /\/(BUNDLED_NOTE\.md|SOURCE\.txt)$/.test(r)) out.push(path.join(dir, e.name));
  }
  return out;
}
t('the notes we author inside the vendor tree carry no Simplified shape', () => {
  const files = ourVendorNotes(path.join(ROOT, 'decompiler-tools'), []);
  const names = files.map(rel);
  assert.ok(names.includes('decompiler-tools/README.md'),
    'the file that shipped today\'s leak has to stay in scope');
  // 16 of these existed on 2026-10-31; a scan that quietly loses one is red, not merely smaller
  assert.ok(files.length >= 16, `expected every vendor-tree note, got ${files.length}: ${names.join(' | ')}`);
  // positive control: the shape that actually got in today must be named by the same leaks() the
  // loop below uses, and its Traditional form must NOT be - otherwise the guard is either blind
  // or it rejects the fix.
  assert.deepStrictEqual(leaks('\u4e0d\u51c6'), ['\u51c6'],
    'the guard cannot see the shape it was added for');
  assert.deepStrictEqual(leaks('\u4e0d\u6e96'), [], 'the Traditional form was flagged as a leak');
  const bad = [];
  for (const f of files) {
    const found = leaks(read(f));
    if (found.length) bad.push(`${rel(f)}: ${[...new Set(found)].join('')}`);
  }
  assert.deepStrictEqual(bad, [], 'reword these in Traditional (these notes are ours, not the engine\'s):\n'
    + bad.join('\n'));
});

console.log(n + ' tests passed');

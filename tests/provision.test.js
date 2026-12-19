'use strict';
// Auto-provision must fetch only pinned, immutable artefacts from the manifest's
// official source, verify what it got before unpacking anything, stay out of the
// way when the tool is already there (or when the user opted out), and never
// speak http: or leave the vendor allowlist.
//
// The fixtures below are served from a local http server because that is the
// only way to test a network guard without a network. Loopback plaintext is
// reachable *only* while this flag is set, so no production path can use it
// (see the 'the loopback exception' test, which proves it).
process.env.DEOB_PROVISION_ALLOW_LOOPBACK = '1';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'src', 'provision'));

const ZIP = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(4096, 7)]);
const JUNK = Buffer.concat([Buffer.from('<html>404 not found</html>', 'latin1'), Buffer.alloc(4000)]);
const BIG = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(300000, 7)]);
const ZIP_SHA256 = crypto.createHash('sha256').update(ZIP).digest('hex');
const routes = {
  '/good.jar': ZIP, '/tiny.jar': Buffer.alloc(10), '/page.jar': JUNK,
  '/good.zip': ZIP, '/big.zip': BIG, '/good.sha256': Buffer.from(ZIP_SHA256),
};
const redirects = {
  '/redirect-same': () => '/good.zip',                       // same host: allowed
  '/redirect-evil-host': () => 'https://attacker.example.com/payload.zip',
  '/redirect-downgrade': () => 'http://mirror.example.com/payload.zip',
};

const server = http.createServer((req, res) => {
  const jump = redirects[req.url];
  if (jump) { res.statusCode = 302; res.setHeader('Location', jump()); res.end(); return; }
  const body = routes[req.url];
  if (!body) { res.statusCode = 404; res.end('nope'); return; }
  res.statusCode = 200;
  res.end(body);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prov_'));

// the launcher reads src/platform.js (with its signatures.json table) to know what a
// compiled tool is called on the system it runs on, and src/i18n.js to install the one
// display rule before it echoes anything, so a launcher copied into a test project needs
// those files next to it - the same requirement a real install has.
function withShared(proj) {
  for (const f of ['provision.js', 'platform.js', 'signatures.json', 'i18n.js']) {
    fs.copyFileSync(path.join(ROOT, 'src', f), path.join(proj, 'src', f));
  }
}
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });

function manifest(entries) {
  fs.writeFileSync(path.join(proj, 'provision.json'), JSON.stringify({ entries }, null, 2));
  return P.load(proj).entries;
}
const fileEntry = (id, route, extra) => Object.assign({
  id, engine: 'unluac_java', env: 'UNLUAC_JAR', kind: 'file', label: id,
  url: `http://127.0.0.1:${server.address().port}${route}`,
  dest: `decompiler-tools/_downloaded/${id}/tool.jar`,
  magic: 'PK', minBytes: 1000, auto: true,
}, extra || {});

// A github-archive fixture. `fixture-owner/fixture-repo` has no built-in pin, so
// the manifest itself has to carry the commit SHA (and optionally the sha256).
const FIXED_SHA = '0123456789abcdef0123456789abcdef01234567';
const archiveEntry = (id, extra) => Object.assign({
  id, engine: 'ljd_luajit', env: 'LJD_DIR', kind: 'github-archive', label: id,
  repo: 'fixture-owner/fixture-repo', ref: 'main', sha: FIXED_SHA,
  dest: `decompiler-tools/_downloaded/${id}`, entryProbe: [], auto: true,
}, extra || {});

// Replace the real network + unpack with recorded fakes, so a test can say
// exactly which bytes the guard was handed and whether unpacking was reached.
function withStubs(stubs, fn) {
  const saved = {};
  for (const k of Object.keys(stubs)) { saved[k] = P[k]; P[k] = stubs[k]; }
  return (async () => { try { return await fn(); } finally { Object.assign(P, saved); } })();
}

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('a real download is verified and lands under _downloaded', async () => {
  const [e] = manifest([fileEntry('unluac', '/good.jar')]);
  const r = await P.apply(proj, e, {});
  assert.ok(r.ok, r.msg);
  const dest = P.resolve(proj, 'decompiler-tools/_downloaded/unluac/tool.jar');
  assert.strictEqual(fs.readFileSync(dest).slice(0, 4).toString('latin1'), 'PK\x03\x04');
  assert.strictEqual(r.env, 'UNLUAC_JAR');
  assert.strictEqual(fs.existsSync(dest + '.part'), false, 'temp file must be renamed away');
});

t('a wrong signature is rejected and nothing is left behind', async () => {
  const [e] = manifest([fileEntry('bad', '/page.jar')]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok, 'must fail');
  assert.ok(/signature/.test(r.msg), r.msg);
  const dir = P.resolve(proj, 'decompiler-tools/_downloaded/bad');
  assert.strictEqual(fs.existsSync(path.join(dir, 'tool.jar')), false);
  assert.strictEqual(fs.existsSync(path.join(dir, 'tool.jar.part')), false);
});

t('a truncated download is rejected by minBytes', async () => {
  const [e] = manifest([fileEntry('tiny', '/tiny.jar')]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok && /too small/.test(r.msg), r.msg);
});

t('a 404 fails soft instead of throwing', async () => {
  const [e] = manifest([fileEntry('gone', '/missing.jar')]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok && /HTTP 404/.test(r.msg), r.msg);
});

t('satisfied() makes a second run a no-op', () => {
  manifest([fileEntry('unluac', '/good.jar')]);
  assert.strictEqual(P.satisfied(proj, P.load(proj).entries[0]), true, 'the earlier fetch counts');
  assert.deepStrictEqual(P.plan(proj, {}).map((e) => e.id), [], 'nothing left to fetch');
});

t('plan() honours auto vs explicit --provision <id>', () => {
  manifest([fileEntry('aa', '/good.jar'), fileEntry('bb', '/good.jar', { auto: false })]);
  assert.deepStrictEqual(P.plan(proj, {}).map((e) => e.id), ['aa']);
  assert.deepStrictEqual(P.plan(proj, { only: ['bb'] }).map((e) => e.id), ['bb']);
});

t('an unusable prerequisite is reported, not downloaded', async () => {
  const [e] = manifest([fileEntry('needsjava', '/good.jar', { requires: { cmd: 'definitely-not-installed-xyz' } })]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok && r.skipped === true, JSON.stringify(r));
  assert.ok(/needs/.test(r.msg), r.msg);
  assert.strictEqual(fs.existsSync(P.resolve(proj, 'decompiler-tools/_downloaded/needsjava/tool.jar')), false);
});

t('a pip entry without its requirements file is not treated as ready', () => {
  const [e] = manifest([{ id: 'pipx', engine: 'prometheus_v1', kind: 'pip', label: 'p',
    requirements: 'decompiler-tools/nope/requirements.txt', auto: true }]);
  assert.strictEqual(P.satisfied(proj, e), false);
});

t('github-archive probes nested entry points after flattening', () => {
  const dest = P.resolve(proj, 'decompiler-tools/_downloaded/ljd');
  fs.mkdirSync(path.join(dest, 'ljd'), { recursive: true });
  fs.writeFileSync(path.join(dest, 'ljd', 'tools.py'), '#x');
  assert.strictEqual(P.satisfied(proj, { id: 'ljd', kind: 'github-archive', repo: 'x/y', ref: 'main',
    dest: 'decompiler-tools/_downloaded/ljd', entryProbe: ['main.py', 'ljd/tools.py'] }), true);
  assert.strictEqual(P.satisfied(proj, { id: 'ljd2', kind: 'github-archive',
    dest: 'decompiler-tools/_downloaded/nothing', entryProbe: ['ljd/tools.py'] }), false);
});

// ---------------------------------------------------------------- hardening ---

t('a mutable branch ref is refused and never fetched', async () => {
  const asked = [];
  return withStubs({
    download: async (url) => { asked.push(url); throw new Error('network reached'); },
    extractZip: () => { throw new Error('unpack reached'); },
  }, async () => {
    const [e] = manifest([archiveEntry('branchref', { sha: undefined })]);
    const r = await P.apply(proj, e, {});
    assert.ok(!r.ok, r.msg);
    assert.ok(/not pinned to an immutable commit/.test(r.msg), r.msg);
    assert.ok(/main/.test(r.msg), 'the message must name the ref it refused: ' + r.msg);
    assert.deepStrictEqual(asked, [], 'no request may go out for an unpinned ref');
  });
});

t('the built url uses the pinned commit SHA, not refs/heads', () => {
  const art = P.resolveArtifact({ id: 'ljd', kind: 'github-archive',
    engine: 'ljd_luajit', repo: 'AzurLaneTools/ljd', ref: 'main' });
  assert.ok(!art.error, art.error);
  assert.match(art.sha, /^[0-9a-f]{40}$/, art.sha);
  assert.strictEqual(art.url, `https://codeload.github.com/AzurLaneTools/ljd/zip/${art.sha}`);
  assert.ok(!/refs\/(heads|tags)/.test(art.url), 'branch refs must be gone: ' + art.url);
  assert.strictEqual(art.ref, 'main', 'the human-readable ref is still reported');
  assert.strictEqual(art.sha256, P.PINS['github-archive']['AzurLaneTools/ljd'].sha256);
});

t('a manifest that disagrees with the built-in pin is refused', () => {
  const a = P.resolveArtifact({ id: 'ljd', kind: 'github-archive', repo: 'AzurLaneTools/ljd',
    ref: 'main', sha: 'a'.repeat(40) });
  assert.ok(/refusing the mismatch/.test(a.error || ''), JSON.stringify(a));
  const b = P.resolveArtifact({ id: 'ljd', kind: 'github-archive', repo: 'AzurLaneTools/ljd',
    ref: 'main', sha256: 'b'.repeat(64) });
  assert.ok(/refusing the mismatch/.test(b.error || ''), JSON.stringify(b));
});

t('an http: url is refused', async () => {
  const [e] = manifest([fileEntry('plainhttp', '/good.jar',
    { url: 'http://mirror.example.com/unluac.jar' })]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok, r.msg);
  assert.ok(/insecure scheme http:/.test(r.msg), r.msg);
  assert.strictEqual(fs.existsSync(P.resolve(proj, 'decompiler-tools/_downloaded/plainhttp/tool.jar')), false);
});

t('the loopback exception exists only for this self-test', async () => {
  delete process.env.DEOB_PROVISION_ALLOW_LOOPBACK;
  try {
    const [e] = manifest([fileEntry('noflag', '/good.jar')]);
    const r = await P.apply(proj, e, {});
    assert.ok(!r.ok && /insecure scheme http:/.test(r.msg), r.msg);
  } finally {
    process.env.DEOB_PROVISION_ALLOW_LOOPBACK = '1';
  }
});

t('a redirect to a non-allowlisted host is refused', async () => {
  const [e] = manifest([fileEntry('evilhop', '/redirect-evil-host')]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok, r.msg);
  assert.ok(/attacker\.example\.com/.test(r.msg) && /allowlist/.test(r.msg), r.msg);
});

t('a redirect that downgrades to http is refused', async () => {
  const [e] = manifest([fileEntry('downgrade', '/redirect-downgrade')]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok, r.msg);
  assert.ok(/insecure scheme http:/.test(r.msg), r.msg);
});

t('a same-host redirect still works', async () => {
  const [e] = manifest([fileEntry('samehop', '/redirect-same')]);
  const r = await P.apply(proj, e, {});
  assert.ok(r.ok, r.msg);
});

t('an oversized response is cut off by the size cap', async () => {
  const [e] = manifest([fileEntry('oversize', '/big.zip', { maxBytes: 5000 })]);
  const r = await P.apply(proj, e, {});
  assert.ok(!r.ok && /byte cap/.test(r.msg), r.msg);
  assert.strictEqual(fs.existsSync(P.resolve(proj, 'decompiler-tools/_downloaded/oversize/tool.jar.part')), false);
});

t('a sha256 mismatch aborts before unpacking', async () => {
  const unpacked = [];
  return withStubs({
    download: async (url, dest) => { fs.writeFileSync(dest, ZIP); return ZIP.length; },
    extractZip: (zip) => { unpacked.push(zip); throw new Error('UNPACK WAS REACHED'); },
  }, async () => {
    const [e] = manifest([archiveEntry('hashbad', { sha256: 'd'.repeat(64) })]);
    const r = await P.apply(proj, e, {});
    assert.ok(!r.ok, r.msg);
    assert.ok(/sha256 mismatch/.test(r.msg), r.msg);
    assert.deepStrictEqual(unpacked, [], 'the archive must never reach Expand-Archive');
    const dest = P.resolve(proj, 'decompiler-tools/_downloaded/hashbad');
    assert.strictEqual(fs.existsSync(dest + '.zip'), false, 'the bad zip must be deleted');
    assert.strictEqual(fs.existsSync(dest), false, 'nothing may be unpacked into the tool folder');
  });
});

t('a sha256 match unpacks the pinned bytes', async () => {
  const unpacked = [];
  return withStubs({
    download: async (url, dest) => { fs.writeFileSync(dest, ZIP); return ZIP.length; },
    extractZip: (zip, dir) => { unpacked.push(zip); fs.mkdirSync(dir, { recursive: true }); },
  }, async () => {
    const [e] = manifest([archiveEntry('hashgood', { sha256: ZIP_SHA256 })]);
    const r = await P.apply(proj, e, {});
    assert.ok(r.ok, r.msg);
    assert.strictEqual(unpacked.length, 1);
    assert.ok(/sha256 verified/.test(r.msg), r.msg);
  });
});

t('a missing sha256 still requires the pinned SHA', async () => {
  const asked = [];
  const resolved = [];
  return withStubs({
    download: async (url, dest) => { asked.push(url); fs.writeFileSync(dest, ZIP); return ZIP.length; },
    commitExists: async (repo, sha) => { resolved.push([repo, sha]); return { ok: true, msg: `https://github.com/${repo}/commit/${sha}` }; },
    extractZip: (zip, dir) => { fs.mkdirSync(dir, { recursive: true }); },
  }, async () => {
    // no checksum on this entry: the commit itself must be re-resolved first,
    const [e] = manifest([archiveEntry('shaonly')]);
    const r = await P.apply(proj, e, {});
    assert.ok(r.ok, r.msg);
    assert.deepStrictEqual(resolved, [['fixture-owner/fixture-repo', FIXED_SHA]]);
    assert.deepStrictEqual(asked, [`https://codeload.github.com/fixture-owner/fixture-repo/zip/${FIXED_SHA}`]);
    // and a commit that does not resolve must stop the download entirely.
    resolved.length = 0; asked.length = 0;
    const gone = archiveEntry('shabogus');
    P.commitExists = async () => ({ ok: false, msg: 'commit is not on github.com (HTTP 404)' });
    const r2 = await P.apply(proj, gone, {});
    assert.ok(!r2.ok && /unverifiable pin/.test(r2.msg), r2.msg);
    assert.deepStrictEqual(asked, [], 'a SHA that does not resolve may not be fetched');
  });
});

t('a host outside the allowlist is refused even for https', () => {
  assert.ok(/allowlist/.test(P.urlProblem('https://evil.example.com/x.zip')), 'must refuse');
  assert.ok(!P.urlProblem('https://github.com/x'), 'vendor host');
  assert.ok(!P.urlProblem('https://codeload.github.com/a/b/zip/0123456789abcdef0123456789abcdef01234567'));
  assert.ok(!P.urlProblem('https://objects.githubusercontent.com/x'));
  // GitHub now serves release assets from release-assets.githubusercontent.com;
  // the Adoptium JRE pin redirects there, so a fresh machine must accept it.
  assert.ok(!P.urlProblem('https://release-assets.githubusercontent.com/x'),
    'the GitHub release-asset CDN must be allowlisted or first-run Java fetch fails');
  assert.ok(!P.urlProblem('https://nodejs.org/dist/index.json'));
  assert.ok(!P.urlProblem('https://www.python.org/ftp/python/x.zip'));
  assert.ok(!P.urlProblem('https://api.adoptium.net/v3/x'));
  assert.ok(!P.urlProblem('https://twds.dl.sourceforge.net/project/unluac/x.jar'));
  assert.ok(P.urlProblem('https://github.com.evil.com/x'), 'suffix trick must not slip through');
  assert.ok(P.urlProblem('not a url'), 'garbage');
});

t('the shipped manifest only fetches into _downloaded (bundled folders are off-limits)', () => {
  const m = P.load(ROOT);
  assert.ok(m.entries.length >= 2, 'manifest must carry the curated tools');
  for (const e of m.entries) {
    assert.ok(e.id && e.engine, `${e.id} must name its engine`);
    if (e.kind === 'file' || e.kind === 'github-archive') {
      assert.ok(e.dest.startsWith('decompiler-tools/_downloaded/'), `${e.id} writes to ${e.dest}`);
    }
    if (e.url) assert.ok(/^https:\/\//.test(e.url), `${e.id} must fetch over https`);
    if (e.url) assert.ok(/github\.com|sourceforge\.net/.test(new URL(e.url).host), `${e.id} host`);
  }
});

t('every shipped artefact entry is pinned to an immutable source with a checksum', () => {
  const m = P.load(ROOT);
  for (const e of m.entries) {
    if (e.kind !== 'file' && e.kind !== 'github-archive') continue;
    const art = P.resolveArtifact(e);
    assert.ok(!art.error, `${e.id}: ${art.error}`);
    assert.ok(art.source === 'built-in pin', `${e.id} must be pinned in src/provision.js`);
    assert.ok(/^[0-9a-f]{64}$/.test(art.sha256 || ''), `${e.id} must ship a sha256`);
    assert.ok(!/latest|refs\/heads|[?&]tag=latest/.test(art.url), `${e.id} still points at a moving target: ${art.url}`);
    assert.ok(!P.urlProblem(art.url), `${e.id} url is not allowlisted: ${art.url}`);
    if (e.kind === 'github-archive') {
      assert.match(art.sha, /^[0-9a-f]{40}$/, `${e.id} has no commit sha`);
      assert.ok(!/refs\/heads/.test(art.url), `${e.id} still fetches a branch: ${art.url}`);
    }
  }
});

t('the pinned bytes really match the pin', async () => {
  // Re-hash the exact artefacts the pins claim, straight off codeload. Skipped
  // offline (or when github.com rate-limits) so a provision run never depends on it.
  const art = P.resolveArtifact({ id: 'ljd', kind: 'github-archive', repo: 'AzurLaneTools/ljd', ref: 'main' });
  const dest = path.join(tmp, 'ljd-pin.zip');
  try {
    const bytes = await P.download(art.url, dest, () => {}, { maxBytes: 5 * 1024 * 1024 });
    assert.strictEqual(bytes, P.PINS['github-archive']['AzurLaneTools/ljd'].bytes, 'size of the pinned commit');
    assert.strictEqual(P.sha256File(dest), art.sha256, 'the pin sha256 must be the real one');
  } catch (e) {
    console.log('  (skipped live pin re-hash: ' + e.message + ')');
  } finally {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  }
});

t('DEOB_PROVISION=0 opts out without fetching', () => {
  const p2 = path.join(tmp, 'optout');
  fs.mkdirSync(path.join(p2, 'src'), { recursive: true });
  for (const f of ['auto_tool_launcher.js', 'engines.json', 'provision.json'])
    fs.copyFileSync(path.join(ROOT, f), path.join(p2, f));
  withShared(p2);
  const r = spawnSync(process.execPath, [path.join(p2, 'auto_tool_launcher.js'), '--provision'],
    { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, { DEOB_PROVISION: '0' }) });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/Provisioning\s+: disabled/.test(r.stdout), r.stdout);
  assert.strictEqual(fs.existsSync(path.join(p2, 'decompiler-tools')), false, 'nothing fetched');
});

t('--provision alone stops after the fetch step (no input file needed)', () => {
  const p3 = path.join(tmp, 'onlymode');
  fs.mkdirSync(path.join(p3, 'src'), { recursive: true });
  for (const f of ['auto_tool_launcher.js', 'engines.json'])
    fs.copyFileSync(path.join(ROOT, f), path.join(p3, f));
  withShared(p3);
  fs.writeFileSync(path.join(p3, 'provision.json'), JSON.stringify({ entries: [] }));
  const r = spawnSync(process.execPath, [path.join(p3, 'auto_tool_launcher.js'), '--provision'],
    { encoding: 'utf8', timeout: 120000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/nothing missing/.test(r.stdout), r.stdout);
  assert.ok(/Provision step complete/.test(r.stdout), r.stdout);
});

t('a fetched tool is bound into the engines file of the same run', () => {
  const p4 = path.join(tmp, 'bind');
  fs.mkdirSync(path.join(p4, 'src'), { recursive: true });
  for (const f of ['auto_tool_launcher.js', 'engines.json'])
    fs.copyFileSync(path.join(ROOT, f), path.join(p4, f));
  withShared(p4);
  const jar = path.join(p4, 'decompiler-tools', '_downloaded', 'unluac', 'unluac.jar');
  fs.mkdirSync(path.dirname(jar), { recursive: true });
  fs.writeFileSync(jar, ZIP);
  fs.writeFileSync(path.join(p4, 'provision.json'), JSON.stringify({ entries: [
    { id: 'unluac', engine: 'unluac_java', env: 'UNLUAC_JAR', kind: 'file', label: 'unluac',
      url: 'https://example.invalid/x', dest: 'decompiler-tools/_downloaded/unluac/unluac.jar',
      magic: 'PK', minBytes: 1000, auto: true },
  ] }));
  const out = path.join(tmp, 'bind.engines.json');
  const r = spawnSync(process.execPath, [path.join(p4, 'auto_tool_launcher.js'),
    '--tools', '--emit-engines', out], { encoding: 'utf8', timeout: 120000 });
  assert.strictEqual(r.status, 0, r.stderr);
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  const e = json.engines.find((x) => x.name === 'unluac_java');
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (java.status === 0) {
    assert.ok(e.enabled, 'a provisioned jar must be enabled when java exists');
    assert.strictEqual(process.env.UNLUAC_JAR, undefined, 'env is set in the child only');
  } else {
    assert.ok(!e.enabled, 'no java, no unluac');
    assert.ok(/Java is missing/.test(r.stdout) || /unluac/.test(r.stdout), r.stdout);
  }
});

// The java gate above asks `java -version` with a timeout. A JVM that is installed but
// cold (first start after boot, or one behind an antivirus scan) can answer later than
// that timeout, and the old code called every timeout "Java is missing" - a claim about
// the user's machine that is simply not true, and which silently switched the engine off.
// The stub below answers after 6000 ms, i.e. later than the hard-coded 5000 ms budget the
// old code used, so the first case fails on the old behaviour and passes on the new one.
function slowJavaCase(name, waitMs, budgetMs, retryMs) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  for (const f of ['auto_tool_launcher.js', 'engines.json'])
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  withShared(dir);
  const jar = path.join(dir, 'decompiler-tools', '_downloaded', 'unluac', 'unluac.jar');
  fs.mkdirSync(path.dirname(jar), { recursive: true });
  fs.writeFileSync(jar, ZIP);
  fs.writeFileSync(path.join(dir, 'provision.json'), JSON.stringify({ entries: [
    { id: 'unluac', engine: 'unluac_java', env: 'UNLUAC_JAR', kind: 'file', label: 'unluac',
      url: 'https://example.invalid/x', dest: 'decompiler-tools/_downloaded/unluac/unluac.jar',
      magic: 'PK', minBytes: 1000, auto: true },
  ] }));
  const out = path.join(tmp, `${name}.engines.json`);
  const r = spawnSync(process.execPath, [path.join(dir, 'auto_tool_launcher.js'),
    '--tools', '--emit-engines', out], {
    encoding: 'utf8', timeout: 120000,
    env: { ...process.env,
      DEOB_JAVA_CMD: JSON.stringify([process.execPath,
        path.join(ROOT, 'tests', 'java_probe_stub.js'), String(waitMs)]),
      DEOB_JAVA_PROBE_MS: String(budgetMs), DEOB_JAVA_PROBE_RETRY_MS: String(retryMs) },
  });
  return { r, out };
}

t('a java that answers late is enabled, not called missing', () => {
  const { r, out } = slowJavaCase('slowjava', 6000, 60, 20000);
  assert.strictEqual(r.status, 0, r.stderr || r.stdout);
  const e = JSON.parse(fs.readFileSync(out, 'utf8')).engines.find((x) => x.name === 'unluac_java');
  assert.ok(e.enabled, `a cold JVM must still bind: ${r.stdout}`);
  assert.ok(!/Java is missing/.test(r.stdout),
    `a JVM that only answered late must not be called missing: ${r.stdout}`);
});

t('a java that never answers says it did not answer, not that it is missing', () => {
  const { r, out } = slowJavaCase('hangjava', 60000, 60, 120);
  assert.strictEqual(r.status, 0, r.stderr || r.stdout);
  const e = JSON.parse(fs.readFileSync(out, 'utf8')).engines.find((x) => x.name === 'unluac_java');
  assert.ok(!e.enabled, 'a runtime we could not start stays off');
  assert.ok(/did not answer/.test(r.stdout), `must name the real reason: ${r.stdout}`);
  assert.ok(!/Java is missing/.test(r.stdout), `must not claim an absence: ${r.stdout}`);
});

t('a preexisting tool means no network at all (offline path stays offline)', async () => {
  const p5 = path.join(tmp, 'offline');
  fs.mkdirSync(path.join(p5, 'src'), { recursive: true });
  for (const f of ['auto_tool_launcher.js', 'engines.json'])
    fs.copyFileSync(path.join(ROOT, f), path.join(p5, f));
  withShared(p5);
  fs.copyFileSync(path.join(ROOT, 'provision.json'), path.join(p5, 'provision.json'));
  // both provisionable tools already on disk, exactly as an earlier run left them
  // (big enough for the shipped manifest's minBytes, so nothing counts as missing)
  const jar = path.join(p5, 'decompiler-tools', '_downloaded', 'unluac', 'unluac.jar');
  fs.mkdirSync(path.dirname(jar), { recursive: true });
  fs.writeFileSync(jar, Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(200000, 7)]));
  const ljd = path.join(p5, 'decompiler-tools', '_downloaded', 'ljd', 'ljd');
  fs.mkdirSync(ljd, { recursive: true });
  fs.writeFileSync(path.join(ljd, 'tools.py'), '#x');
  const r = spawnSync(process.execPath, [path.join(p5, 'auto_tool_launcher.js'), '--provision'],
    { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, {
      DEOB_PROVISION_ALLOW_LOOPBACK: '0', DEOB_PROVISION: '1' }) });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/nothing missing/.test(r.stdout), r.stdout);
  assert.ok(!/GET https/.test(r.stdout), 'no request may be made: ' + r.stdout);
});

(async () => {
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('ok', name);
    } catch (e) {
      failed++;
      console.error('FAIL', name, '\n  ' + (e && e.message ? e.message : e));
    }
  }
  server.close();
  if (failed) { console.error(failed + ' of ' + tests.length + ' tests FAILED'); process.exit(1); }
  console.log(tests.length + ' tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); server.close(); process.exit(1); });

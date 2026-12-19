'use strict';

// Auto-provision: fetch the missing external tools from their own official
// source, into decompiler-tools/_downloaded/, so the rest of the pipeline can
// treat them like any bundled tool. Nothing here runs the fetched binary; it
// only downloads, verifies what arrived, and reports the env var to set.
//
// Supply-chain rules this file enforces (an external reviewer confirmed all of
// these were missing before):
//   * every archived repo is fetched by an immutable 40-char commit SHA, never
//     by a branch name;
//   * what arrives is hashed and compared before it is ever unpacked;
//   * only https, only to hosts on the allowlist below, on every redirect hop;
//   * a response larger than the size cap is cut off mid-stream.

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const MANIFEST = 'provision.json';

// Hard ceiling for one response body. The old code only had a floor (minBytes),
// so a hostile or misconfigured endpoint could stream unlimited data to disk.
const MAX_BYTES = 256 * 1024 * 1024;

// The only hosts a byte may ever be requested from - including every redirect
// target. A host is allowed when it equals one of these or is under it, so the
// vendor's own CDN/mirror names (objects.githubusercontent.com after a
// codeload redirect, <mirror>.dl.sourceforge.net after a SourceForge one) keep
// working while anything that is not the vendor's own domain is refused.
const ALLOWED_HOSTS = [
  'github.com',                    // also covers codeload./api./raw.github.com
  'codeload.github.com',
  'objects.githubusercontent.com', // where github.com/codeload actually serve the bytes
  'github-releases.githubusercontent.com',
  'release-assets.githubusercontent.com', // GitHub release-asset CDN (Adoptium JRE redirects here)
  'nodejs.org',
  'python.org',
  'www.python.org',
  'adoptium.net',                  // also covers api.adoptium.net
  'sourceforge.net',               // unluac's own project files + its mirror family
];

// Loopback is never a man-in-the-middle risk (the socket does not leave the box)
// and the self-test in tests/provision.test.js serves its fixtures from a local
// http server. It is therefore reachable only while the test process explicitly
// sets DEOB_PROVISION_ALLOW_LOOPBACK=1; production runs have no plaintext path.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
function loopbackAllowed() { return process.env.DEOB_PROVISION_ALLOW_LOOPBACK === '1'; }

function hostAllowed(host) {
  const h = String(host || '').toLowerCase();
  return ALLOWED_HOSTS.some((base) => h === base || h.endsWith('.' + base));
}

// Returns null when the URL is safe to request, otherwise the readable reason
// why it is not. Checked on the initial URL and on every redirect hop, so a
// downgrade to http: and a hop off the allowlist are both refused before the
// request goes out.
function urlProblem(raw, origin) {
  let u;
  try { u = new URL(raw); } catch { return 'not a valid URL: ' + raw; }
  const host = u.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host) && loopbackAllowed();
  if (u.protocol !== 'https:') {
    if (!isLoopback) return `insecure scheme ${u.protocol} on ${host}: only https downloads are accepted`;
  }
  if (!isLoopback && !hostAllowed(host)) {
    const from = origin ? ' (redirect from ' + new URL(origin).hostname + ')' : '';
    return `host ${host}${from} is not on the download allowlist`;
  }
  return null;
}

function resolve(baseDir, rel) { return path.join(baseDir, ...String(rel).split('/')); }

function load(baseDir) {
  const file = path.join(baseDir, MANIFEST);
  if (!fs.existsSync(file)) return { entries: [] };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function hasCmd(cmd) {
  if (!cmd) return true;
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(probe, [cmd], { encoding: 'utf8', timeout: 8000 });
  return r.status === 0;
}

function findPython() {
  for (const [cmd, args] of process.platform === 'win32'
    ? [['python', []], ['py', ['-3']]] : [['python3', []], ['python', []]]) {
    const r = spawnSync(cmd, [...args, '--version'], { encoding: 'utf8', timeout: 8000 });
    if (!r.error && r.status === 0) return { cmd, args };
  }
  return null;
}

// An entry is satisfied when its target already exists and still looks right,
// so a second run never re-downloads and a truncated file is re-fetched.
function satisfied(baseDir, entry) {
  if (entry.kind === 'file' || entry.kind === 'github-archive') {
    const target = entry.kind === 'file' ? resolve(baseDir, entry.dest) : resolve(baseDir, entry.dest);
    if (!fs.existsSync(target)) return false;
    if (entry.kind === 'file') {
      let fd;
      try {
        fd = fs.openSync(target, 'r');
        const buf = Buffer.alloc(Math.min(4, fs.fstatSync(fd).size));
        fs.readSync(fd, buf, 0, buf.length, 0);
        const size = fs.fstatSync(fd).size;
        if (size < (entry.minBytes || 1)) return false;
        if (entry.magic && buf.toString('latin1').slice(0, entry.magic.length) !== entry.magic) return false;
      } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
      return true;
    }
    const probes = entry.entryProbe || [];
    return !probes.length || probes.some((p) => fs.existsSync(path.join(target, ...p.split('/'))));
  }
  if (entry.kind === 'pip') return pipSatisfied(baseDir, entry);
  if (entry.kind === 'npm') return fs.existsSync(path.join(resolve(baseDir, entry.dir), 'node_modules'));
  return false;
}

function pipSatisfied(baseDir, entry) {
  const req = resolve(baseDir, entry.requirements);
  const py = findPython();
  if (!py || !fs.existsSync(req)) return false;
  const names = fs.readFileSync(req, 'utf8').split(/\r?\n/)
    .map((l) => l.split(/[#;]/)[0].trim().split(/[=<>\[]/)[0].trim())
    .filter(Boolean);
  if (!names.length) return true;
  const r = spawnSync(py.cmd, [...py.args, '-m', 'pip', 'list', '--format=freeze'],
    { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) return false;
  const have = new Set(String(r.stdout || '').split(/\r?\n/).map((l) => l.split('==')[0].toLowerCase()));
  return names.every((n) => have.has(n.toLowerCase()));
}

function missingRequirement(baseDir, entry) {
  const r = entry.requires || {};
  if (r.cmd && !hasCmd(r.cmd)) return r.cmd + ' is not installed';
  if (r.python && !findPython()) return 'python is not installed';
  if (r.file && !fs.existsSync(resolve(baseDir, r.file))) return 'missing ' + r.file;
  return null;
}

// ---------------------------------------------------------------------------
// Pinned artefacts
// ---------------------------------------------------------------------------
// WHY A BRANCH REF IS NOT ACCEPTABLE: `refs/heads/main` is a moving target. Two
// runs of the same tool can get different bytes, and if the upstream account or
// repo is ever hijacked every future user silently receives the attacker's code
// with nothing to compare it against - there is no version to look back at and
// no checksum that can ever be "right". A commit SHA is immutable, so the pin
// below can be audited, re-fetched and hashed forever. codeload accepts a bare
// commit SHA (`/zip/<sha>`); `/zip/refs/tags/<sha>` is not valid for commits, so
// the SHA path form is the one used here.
//
// These pins live in code, not in provision.json, on purpose: provision.json is
// a plain text file the user (or anything that can write into the tool folder)
// may edit, so a manifest can only ever *agree with* a pin, never weaken it.
// A manifest entry may carry `sha` / `sha256`; when it disagrees with the pin
// below the fetch is refused instead of silently trusting the newer value.
//
// HOW THESE WERE OBTAINED (2026-10-04, never invented - rerun to re-pin):
//   git ls-remote https://github.com/AzurLaneTools/ljd        -> refs/heads/main
//   curl -sL https://codeload.github.com/AzurLaneTools/ljd/zip/<sha> | sha256sum
//     (fetched three times, identical digest each time, 106212 bytes)
//   curl -IL https://sourceforge.net/projects/unluac/files/latest/download
//     -> the chain lands on .../Unstable/unluac_2025_12_23.jar (796256 bytes);
//        that versioned URL was fetched and hashed with sha256sum.
// An artefact whose bytes were too large to fetch here is deliberately left
// without a sha256 and falls back to pinned-by-commit-SHA (see sha256Problem).
const PINS = {
  'github-archive': {
    'AzurLaneTools/ljd': {
      ref: 'main',                                                  // human label only
      refSha: '5c6537d215638611fe66c94ec0d3f8091570b7b3',          // refs/heads/main today
      sha: '5c6537d215638611fe66c94ec0d3f8091570b7b3',             // what is fetched
      sha256: 'fcff223abe932d5138db2c2a85f40e67ca23d82e98ca9b6411fd8ec2156e1af8',
      bytes: 106212,
      pinnedOn: '2026-10-04',
    },
  },
  'file': {
    // `matches` keeps this pin attached to the manifest's mutable
    // .../files/latest/download entry and to nothing else.
    unluac: {
      matches: 'sourceforge.net/projects/unluac/files/latest/download',
      ref: 'unluac_2025_12_23 (SourceForge project file, was where latest/download redirected)',
      url: 'https://sourceforge.net/projects/unluac/files/Unstable/unluac_2025_12_23.jar/download',
      sha256: '98be0fa84ac73ca66dce2842a2e4512226f4c611b6500dc96415571fc5538fcc',
      bytes: 796256,
      pinnedOn: '2026-10-04',
    },
  },
};

function pinFor(entry) {
  if (entry.kind === 'github-archive') return PINS['github-archive'][entry.repo] || null;
  if (entry.kind === 'file') {
    const url = String(entry.url || '');
    return Object.values(PINS['file']).find((p) => url.includes(p.matches)) || null;
  }
  return null;
}

const SHA_RE = /^[0-9a-f]{40}$/;

// Turn a manifest entry into the exact thing that will be fetched. Never throws:
// a problem comes back as { error } so the caller can print it and move on.
function resolveArtifact(entry) {
  const pin = pinFor(entry);
  if (entry.kind === 'github-archive') {
    if (pin && entry.sha && entry.sha !== pin.sha) {
      return { error: `"${entry.id}" asks for commit ${entry.sha} but this build pins ${entry.repo} to ${pin.sha}; refusing the mismatch` };
    }
    if (pin && entry.sha256 && entry.sha256 !== pin.sha256) {
      return { error: `"${entry.id}" asks for sha256 ${entry.sha256} but the pinned archive of ${entry.repo}@${pin.sha.slice(0, 12)} is ${pin.sha256}; refusing the mismatch` };
    }
    const sha = (pin && pin.sha) || entry.sha || '';
    if (!SHA_RE.test(sha)) {
      return {
        error: `"${entry.id}" (${entry.repo}) is not pinned to an immutable commit: ref `
          + JSON.stringify(entry.ref || entry.sha || '') + ' is a moving target. Add a 40-char commit sha'
          + (pin ? '' : ' (this repo has no built-in pin)') + '.',
      };
    }
    return {
      kind: entry.kind,
      repo: entry.repo,
      sha,
      ref: entry.ref || (pin && pin.ref) || sha.slice(0, 12),
      url: `https://codeload.github.com/${entry.repo}/zip/${sha}`,
      sha256: (pin && pin.sha256) || entry.sha256 || null,
      bytes: (pin && pin.bytes) || null,
      source: pin ? 'built-in pin' : 'manifest',
    };
  }
  if (entry.kind === 'file') {
    const url = (pin && pin.url) || entry.url;
    if (!url) return { error: `"${entry.id}" has no url` };
    if (pin && entry.sha256 && entry.sha256 !== pin.sha256) {
      return { error: `"${entry.id}" asks for sha256 ${entry.sha256} but the pinned artefact is ${pin.sha256}; refusing the mismatch` };
    }
    return {
      kind: entry.kind,
      url,
      ref: (pin && pin.ref) || entry.ref || null,
      sha: entry.sha || null,
      sha256: (pin && pin.sha256) || entry.sha256 || null,
      bytes: (pin && pin.bytes) || null,
      source: pin ? 'built-in pin' : 'manifest',
    };
  }
  return { error: 'no artefact to pin for kind ' + entry.kind };
}

// ---------------------------------------------------------------------------
// Integrity
// ---------------------------------------------------------------------------
function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      h.update(buf.slice(0, n));
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// null = the bytes are exactly what was pinned; a string = the reason to stop.
function integrityProblem(file, expected) {
  const got = sha256File(file);
  if (got === String(expected).toLowerCase()) return null;
  return `sha256 mismatch - expected ${expected}, got ${got}`;
}

// A missing checksum is not a missing pin. When an artefact could not honestly
// be hashed here, it is still fetched by commit SHA, which is only meaningful if
// that SHA is a real commit and the bytes came from an allowlisted host, so both
// are re-checked before anything is unpacked.
function commitExists(repo, sha) {
  return new Promise((resolveP) => {
    const url = `https://github.com/${repo}/commit/${sha}`;
    const problem = urlProblem(url);
    if (problem) return resolveP({ ok: false, msg: problem });
    const req = https.request(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'luraph-deob-provision', Accept: '*/*' },
    }, (res) => {
      res.resume();
      resolveP(res.statusCode === 200
        ? { ok: true, msg: url }
        : { ok: false, msg: `commit ${sha} of ${repo} is not on github.com (HTTP ${res.statusCode})` });
    });
    req.setTimeout(30000, () => req.destroy(new Error('timeout checking commit ' + sha)));
    req.on('error', (e) => resolveP({ ok: false, msg: String(e.message || e) }));
    req.end();
  });
}

function download(url, dest, log, opts = {}) {
  return new Promise((resolveP, rejectP) => {
    const maxBytes = opts.maxBytes || MAX_BYTES;
    let redirects = 0;
    let settled = false;
    let seen = 0;
    const clean = () => { try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch { /* the reason matters more */ } };
    const fail = (e, cleanup) => {
      if (settled) return;
      settled = true;
      if (cleanup) clean();
      rejectP(e);
    };
    const get = (u, origin) => {
      const problem = urlProblem(u, origin);
      if (problem) { fail(new Error(problem), false); return; }
      const mod = u.startsWith('http:') ? http : https;
      const req = mod.get(u, { headers: { 'User-Agent': 'luraph-deob-provision', Accept: '*/*' } }, (res) => {
        const loc = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirects < 8) {
          redirects++;
          const next = new URL(loc, u).toString();
          res.resume();
          // Every hop goes through the same policy, so a redirect off the
          // allowlist or a downgrade to plain http: is refused before it is sent.
          const hop = urlProblem(next, u);
          if (hop) { fail(new Error('redirect refused: ' + hop), false); return; }
          get(next, u);
          return;
        }
        if (res.statusCode !== 200) { fail(new Error('HTTP ' + res.statusCode + ' for ' + u), false); return; }
        const out = fs.createWriteStream(dest);
        res.on('data', (chunk) => {
          if (settled) return;
          seen += chunk.length;
          if (seen > maxBytes) {
            const host = new URL(u).hostname;
            // The partial file still has an open write handle here. Unlinking it
            // before the stream closes fails intermittently on Windows (EBUSY),
            // leaving a .part behind after the cap was already refused. Settle
            // first so every other handler becomes a no-op, then delete only
            // after close() reports the handle is gone.
            settled = true;
            try { res.unpipe(out); } catch { /* already torn down */ }
            out.destroy();
            req.destroy();
            out.close(() => {
              clean();
              rejectP(new Error(`refused: the response passes the ${maxBytes} byte cap (${seen}+ bytes) from ${host}`));
            });
          }
        });
        out.on('finish', () => {
          if (settled) { clean(); return; }
          settled = true;
          out.close(() => resolveP(fs.statSync(dest).size));
        });
        out.on('error', (e) => fail(e, true));
        res.on('error', (e) => fail(e, true));
        res.pipe(out);
      });
      req.setTimeout(120000, () => req.destroy(new Error('timeout: ' + u)));
      req.on('error', (e) => fail(e, false));
    };
    log(`  GET ${url}`);
    get(url, null);
  });
}

function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(destDir)} -Force`],
      { stdio: 'pipe', timeout: 300000 });
  } else {
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', destDir], { stdio: 'pipe', timeout: 300000 });
  }
}

// GitHub repo zips wrap everything in one top folder; flatten it.
function flatten(destDir) {
  const items = fs.readdirSync(destDir);
  if (items.length !== 1) return;
  const top = path.join(destDir, items[0]);
  if (!fs.statSync(top).isDirectory()) return;
  for (const name of fs.readdirSync(top)) fs.renameSync(path.join(top, name), path.join(destDir, name));
  fs.rmdirSync(top);
}

function checkSignature(tmp, entry, minBytes) {
  const fd = fs.openSync(tmp, 'r');
  let buf = Buffer.alloc(4);
  try { fs.readSync(fd, buf, 0, Math.min(4, fs.fstatSync(fd).size), 0); } finally { fs.closeSync(fd); }
  // same order as before: a truncated file is reported as too small, not as a
  // bad signature, because that is the reason the user can act on.
  if (minBytes !== undefined && minBytes < (entry.minBytes || 1)) return 'too small (' + minBytes + ' bytes), rejected';
  const magic = entry.magic || (entry.kind === 'github-archive' ? 'PK' : null);
  if (!magic) return null;
  if (buf.toString('latin1').slice(0, magic.length) !== magic) {
    return 'unexpected file signature ' + JSON.stringify(buf.toString('latin1').slice(0, 2)) + ', rejected';
  }
  return null;
}

async function apply(baseDir, entry, opts = {}) {
  const log = opts.log || (() => {});
  const why = missingRequirement(baseDir, entry);
  if (why) return { ok: false, skipped: true, msg: 'needs ' + why };

  // NOTE: the network helpers are called through `api` (this module's exports)
  // so tests/provision.test.js can inject a corrupt artefact and prove that the
  // checksum stops the run *before* anything is unpacked.
  const api = module.exports;

  try {
    if (entry.kind === 'file') {
      const art = resolveArtifact(entry);
      if (art.error) return { ok: false, msg: art.error };
      const dest = resolve(baseDir, entry.dest);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.part';
      if (art.source === 'built-in pin' && art.url !== entry.url) {
        log(`  pinned to ${art.ref}`);
      }
      // A download that ends early (size cap, refused host, dropped connection) rejects
      // but can still leave the partial file behind. Clean it here rather than only on
      // the signature/sha paths, otherwise a failed fetch leaves a stray `.part` in the
      // tools folder that later runs cannot tell from a real artefact.
      let bytes;
      try {
        bytes = await api.download(art.url, tmp, log, { maxBytes: entry.maxBytes });
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      const bad = checkSignature(tmp, entry, bytes);
      if (bad) { fs.unlinkSync(tmp); return { ok: false, msg: bad }; }
      const problem = art.sha256 ? integrityProblem(tmp, art.sha256) : null;
      if (problem) { fs.unlinkSync(tmp); return { ok: false, msg: problem + ', nothing was unpacked or run' }; }
      if (!art.sha256) {
        // No checksum could be published for this entry: it is still https, still
        // allowlisted, still size-capped and still signature-checked, but say so.
        log('  NOTE: no published sha256 for this artefact - pinned by URL + signature only');
      }
      fs.renameSync(tmp, dest);
      return { ok: true, msg: dest + (art.sha256 ? ' (sha256 verified)' : ''), env: entry.env, envValue: dest };
    }

    if (entry.kind === 'github-archive') {
      const art = resolveArtifact(entry);
      if (art.error) return { ok: false, msg: art.error };
      if (!art.sha256) {
        // Pinned by commit SHA only: prove the SHA resolves to a real commit and
        // that the bytes came from an allowlisted host (download() already refused
        // any other host on any hop) before touching the archive.
        const exists = await api.commitExists(entry.repo, art.sha);
        if (!exists.ok) return { ok: false, msg: 'unverifiable pin: ' + exists.msg };
        let hopHost = 'github.com';
        try { hopHost = new URL(exists.msg).hostname; } catch { /* the reason is a message, not a url */ }
        log('  commit ' + art.sha.slice(0, 12) + ' resolves on ' + hopHost + ' (no published sha256 for this archive)');
      }
      const dest = resolve(baseDir, entry.dest);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const zip = dest + '.zip';
      await api.download(art.url, zip, log, {
        // A known pinned size gets a tight cap; otherwise the global ceiling.
        maxBytes: entry.maxBytes || (art.bytes ? art.bytes * 2 : undefined),
      });
      const bad = checkSignature(zip, entry);
      if (bad) { fs.unlinkSync(zip); return { ok: false, msg: bad }; }
      // Verify BEFORE unpacking: an archive that does not match the pin must never
      // reach Expand-Archive, let alone a Python entry point that could be executed.
      const problem = art.sha256 ? integrityProblem(zip, art.sha256) : null;
      if (problem) { fs.unlinkSync(zip); return { ok: false, msg: problem + ', nothing was unpacked' }; }
      api.extractZip(zip, dest);
      flatten(dest);
      fs.unlinkSync(zip);
      const probes = entry.entryProbe || [];
      const hit = probes.find((p) => fs.existsSync(path.join(dest, ...p.split('/'))));
      if (probes.length && !hit) return { ok: false, msg: dest + ' has none of ' + probes.join(', ') };
      return {
        ok: true,
        msg: dest + (hit ? ' (entry: ' + hit + ')' : '') + ` @${art.sha.slice(0, 12)}` + (art.sha256 ? ' sha256 verified' : ''),
        env: entry.env, envValue: dest,
      };
    }

    if (entry.kind === 'pip') {
      const py = findPython();
      const req = resolve(baseDir, entry.requirements);
      log(`  pip install -r ${entry.requirements}`);
      const r = spawnSync(py.cmd, [...py.args, '-m', 'pip', 'install', '-q', '-r', req],
        { stdio: 'inherit', timeout: 600000, env: process.env });
      return r.status === 0
        ? { ok: true, msg: 'installed ' + path.basename(req) }
        : { ok: false, msg: 'pip exited ' + r.status };
    }

    if (entry.kind === 'npm') {
      const dir = resolve(baseDir, entry.dir);
      log(`  npm install --omit=dev (${entry.dir})`);
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const r = spawnSync(npm, ['install', '--no-audit', '--no-fund', '--omit=dev'],
        { cwd: dir, stdio: 'inherit', timeout: 900000, env: process.env });
      return r.status === 0
        ? { ok: true, msg: 'node_modules in ' + dir }
        : { ok: false, msg: 'npm exited ' + r.status };
    }
  } catch (e) {
    return { ok: false, msg: String(e.message || e) };
  }
  return { ok: false, msg: 'unknown kind ' + entry.kind };
}

// Which entries are worth fetching for this run: auto ones whose tool is not
// satisfied yet. `only` (array of ids) overrides the auto flag.
function plan(baseDir, opts = {}) {
  const m = load(baseDir);
  return m.entries.filter((e) => (opts.only && opts.only.length ? opts.only.includes(e.id) : e.auto) && !satisfied(baseDir, e));
}

async function run(baseDir, opts = {}) {
  const log = opts.log || (() => {});
  const todo = plan(baseDir, opts);
  const results = [];
  for (const e of todo) {
    log(`[*] provision ${e.id}: ${e.label}`);
    const r = await apply(baseDir, e, { log });
    results.push({ id: e.id, engine: e.engine, ...r });
    log(r.ok ? `    [OK] ${r.msg}` : `    [!] ${r.msg}`);
  }
  return results;
}

module.exports = {
  load, plan, apply, run, satisfied, resolve, download, usable: missingRequirement,
  // hardening surface (used by the self-test and by --tools reporting)
  extractZip, commitExists, resolveArtifact, pinFor, sha256File, integrityProblem,
  urlProblem, hostAllowed, ALLOWED_HOSTS, PINS, MAX_BYTES, MANIFEST,
};

'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const baseArgs = () => ({ _explicit: new Set(), timeout: 90, budget: 30, jobs: 1,
  maxRuns: 12, devirtRounds: 200, devirtTimeout: 600 });

t('no config file: limits are filled but stay auto-tunable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobcfg-'));
  const info = config.load(path.join(dir, 'config.json'));
  assert.ok(info.error);
  assert.strictEqual(info.fileLimits.size, 0);
});

t('DEFAULTS alone never count as user intent', () => {
  const args = baseArgs();
  config.applyToArgs(args, config.DEFAULTS, new Set());
  assert.strictEqual(args.devirtTimeout, 600);
  assert.strictEqual(args._explicit.has('devirtTimeout'), false);
});

t('a written-down limit counts as user intent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobcfg-'));
  const p = path.join(dir, 'config.json');
  fs.writeFileSync(p, JSON.stringify({ limits: { devirtTimeout: 45, _comment: 'x' } }));
  const info = config.load(p);
  assert.strictEqual(info.path, p);
  assert.deepStrictEqual([...info.fileLimits], ['devirtTimeout']);
  const args = baseArgs();
  config.applyToArgs(args, info.cfg, info.fileLimits);
  assert.strictEqual(args.devirtTimeout, 45);
  assert.strictEqual(args._explicit.has('devirtTimeout'), true);
  assert.strictEqual(args._explicit.has('budget'), false);
});

t('CLI flag still beats the config file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobcfg-'));
  const p = path.join(dir, 'config.json');
  fs.writeFileSync(p, JSON.stringify({ limits: { devirtTimeout: 45 } }));
  const args = baseArgs();
  args.devirtTimeout = 120;
  args._explicit.add('devirtTimeout');
  const info = config.load(p);
  config.applyToArgs(args, info.cfg, info.fileLimits);
  assert.strictEqual(args.devirtTimeout, 120);
});

t('bad json reports an error instead of loading silently', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobcfg-'));
  const p = path.join(dir, 'config.json');
  fs.writeFileSync(p, '{ nope');
  const info = config.load(p);
  assert.ok(info.error && /could not parse/.test(info.error));
  assert.strictEqual(info.fileLimits.size, 0);
});

console.log(n + ' tests passed');

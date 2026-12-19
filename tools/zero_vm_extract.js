#!/usr/bin/env node
'use strict';
// p726 — extract the ZERO v2.21 protected-VM interpreter source into a sidecar.
//
//   node tools/zero_vm_extract.js <input.lua> [--out <path>] [--json <path>] [--print]
//
// Input is the ZERO v2.21 shell. The CLI first runs zero_obf.decode() (strings), then
// zero_vm.recover() on that decoded text. It NEVER overwrites the input and never
// executes it. With no --out it writes <input>.vm.lua next to the input. The sidecar
// is byte-inert with respect to the delivered .lua: it is a separate file for analysis.

const fs = require('fs');
const path = require('path');
const zero = require('../src/zero_obf');
const vm = require('../src/zero_vm');

function usage() {
  console.error('usage: node tools/zero_vm_extract.js <input.lua> [--out <path>] [--json <path>] [--print]');
  process.exit(2);
}

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '--help' || argv[0] === '-h') usage();
const input = argv[0];
let out = null, jsonPath = null, print = false;
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') out = argv[++i];
  else if (a.startsWith('--out=')) out = a.slice(6);
  else if (a === '--json') jsonPath = argv[++i];
  else if (a.startsWith('--json=')) jsonPath = a.slice(7);
  else if (a === '--print') print = true;
  else { console.error('unknown flag: ' + a); usage(); }
}
if (!fs.existsSync(input)) { console.error('input not found: ' + input); process.exit(3); }

// Read as latin1 so every source byte maps 1:1 to a JS char, matching zero_obf.
const shell = fs.readFileSync(input, 'latin1');
const dec = zero.decode(shell);
if (!dec.ok) {
  console.error('ZERO string decode failed: ' + (dec.reason || 'unknown'));
  process.exit(4);
}
const r = vm.recover(dec.text);
if (!r.ok) {
  console.error('VM recovery failed: ' + (r.reason || 'unknown'));
  process.exit(5);
}

const dest = out || (input.replace(/\.lua$/i, '') + '.vm.lua');
if (path.resolve(dest) === path.resolve(input)) {
  console.error('refusing to overwrite input');
  process.exit(6);
}
fs.writeFileSync(dest, r.source, 'latin1');

const report = {
  input: path.basename(input),
  ok: true,
  sidecar: path.basename(dest),
  stringStats: dec.stats,
  vmStats: r.stats,
};
if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
if (print) process.stdout.write(r.source);

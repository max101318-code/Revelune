'use strict';
// tools/cov_check.js - the dispatcher's constant-coverage gate (p693, Review A HIGH).
//
// deob.js runs the same check (src/bcconsts.js) when IT decompiles a bytecode input, but the
// dispatcher also hands bytecode to external readers (unluac, unluac_rs, unluau, xlua_dec)
// whose decompiled TEXT then enters the source pipeline with bc=false - the gate inside
// deob.js never sees the reference bytecode on that route, and FULLY_RESOLVED used to be
// stamped with coverage unknown (measured 2026-11-18 on the xLua chain: 完全還原 with no
// coverage line at all). This CLI is that missing check, run by auto-decompile.py on the
// winning delivery before it is signed:
//
//   node tools/cov_check.js <reference-bytecode> <delivery-text>
//
// One JSON line on stdout: {verdict: "pass"|"fail"|"unknown", checkedStrings, checkedNumbers,
// missingStrings, missingNumbers (display samples, capped at 3), missingStringCount,
// missingNumberCount (full totals), reason}. "unknown" means the reference format is not
// modelled (Luau v10+, Lua 5.2-5.4, LuaJIT, truncated) - the caller must read that as
// NOT verified, never as a pass. Same necessary-condition semantics as deob.js: referenced
// constants only, latin1 byte space, CRLF normalised, spaced unary minus paired. Nothing
// here executes either input. Exit 0 whenever a verdict was produced; exit 2 on usage/IO
// error (the caller treats a missing verdict as unknown, not as a pass).

const fs = require('fs');
const path = require('path');
const bcconsts = require(path.join(__dirname, '..', 'src', 'bcconsts.js'));

function die(msg) {
  process.stderr.write(msg + '\n');
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.length !== 2) die('usage: node tools/cov_check.js <reference-bytecode> <delivery-text>');

let ref, text;
try {
  ref = fs.readFileSync(argv[0]);
  text = fs.readFileSync(argv[1], 'latin1');
} catch (e) {
  die('cannot read inputs: ' + e.message);
}

const inv = bcconsts.inventory(ref);
if (!inv) {
  console.log(JSON.stringify({
    verdict: 'unknown', checkedStrings: 0, checkedNumbers: 0,
    missingStrings: [], missingNumbers: [], missingStringCount: 0, missingNumberCount: 0,
    reason: 'reference bytecode format not modelled (Luau v3-v9 and Lua 5.1 only) or truncated',
  }));
  process.exit(0);
}
const cov = bcconsts.coverage(inv, text);
console.log(JSON.stringify({
  verdict: cov.ok ? 'pass' : 'fail',
  checkedStrings: cov.checkedStrings, checkedNumbers: cov.checkedNumbers,
  missingStrings: cov.missingStrings.slice(0, 3),
  missingNumbers: cov.missingNumbers.slice(0, 3),
  // the lists above are display samples capped at 3; the counts are the FULL totals, so a
  // header saying "3s/3n" can never understate a delivery that lost 100 constants
  missingStringCount: cov.missingStrings.length,
  missingNumberCount: cov.missingNumbers.length,
}));
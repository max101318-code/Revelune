#!/usr/bin/env node
'use strict';

// Reports what the pipeline can actually prove about its own last step, over the real
// sample corpus, and labels the limit of that claim in the same breath.
//
// WHAT THIS CHECKS: every text a whitespace-only re-indent (src/luafmt.format) is asked to
// lay out, before and after, token for token - the same invariant deob.js enforces per file
// at delivery time. A moved, dropped or invented token means the layout pass changed the
// program, and that is reported as a failure with the tokens around the disagreement.
//
// WHAT IT DOES NOT CHECK, and no token count can: whether a deobfuscated script *behaves*
// like the protected one it came from. The two files share almost no tokens by design - a
// protector renames, encrypts its strings and rewrites the control flow, and a restore
// invents new names for locals it can only infer. Comparing an obfuscated input to its own
// restore would therefore prove nothing in either direction, so this tool does not pretend
// to. Equivalence of behaviour is a claim about the obfuscator, not about our text
// handling, and this project does not make it.

const fs = require('fs');
const path = require('path');
const { format } = require('../src/luafmt');
const eq = require('../src/equivcheck');

const ROOT = path.join(__dirname, '..');

function corpus() {
  const dirs = [path.join(ROOT, 'sample'), path.join(ROOT, 'sample', 'output'),
                path.join(ROOT, 'sample', 'v14', 'v14.9', 'output')];
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      const p = path.join(d, n);
      if (/\.(lua|luau)$/i.test(n) && fs.statSync(p).isFile()) out.push(p);
    }
  }
  return out;
}

function checkOne(file) {
  const text = fs.readFileSync(file, 'latin1');
  let laid;
  try { laid = format(text); } catch (e) {
    return { file, verdict: 'threw', detail: String(e.message || e).slice(0, 120) };
  }
  const r = eq.conserved(text, laid);
  if (!r.ok) return { file, verdict: 'CHANGED', detail: `${r.why}: ${eq.describe(r.diff)}` };
  const again = eq.conserved(laid, format(laid));
  if (!again.ok) return { file, verdict: 'not idempotent', detail: again.why };
  return { file, verdict: 'conserved', detail: `${r.tokens} tokens` };
}

function main() {
  const files = process.argv.length > 2 ? process.argv.slice(2).map((f) => path.resolve(f)) : corpus();
  if (!files.length) {
    console.error('equivalence: no sample files found under sample/ - give paths as arguments');
    return 2;
  }
  const bad = [];
  let tokens = 0;
  for (const f of files) {
    const r = checkOne(f);
    const n = r.verdict === 'conserved' ? Number(r.detail.split(' ')[0]) : 0;
    tokens += n;
    console.log(`${r.verdict === 'conserved' ? 'OK  ' : 'FAIL'} ${path.relative(ROOT, f).padEnd(46)} `
                + `${r.verdict === 'conserved' ? `${n.toLocaleString()} tokens preserved` : r.detail}`);
    if (r.verdict !== 'conserved') bad.push(r);
  }
  console.log(`\n${files.length} files, ${tokens.toLocaleString()} tokens: `
              + `${files.length - bad.length} survived the layout pass token for token`);
  console.log('This is a structural conservation check on our own formatting step.');
  console.log('It is NOT a semantic equivalence proof: nothing here shows a restored script');
  console.log('behaves like the protected file it came from, and that claim is not made.');
  return bad.length ? 1 : 0;
}

if (require.main === module) process.exit(main());
module.exports = { checkOne, corpus };

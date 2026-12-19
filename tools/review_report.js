'use strict';
// Standalone v2.1 sidecar generator (lua_luau_v2.md R-02/R-05/R-06/R-07/R-08/R-12).
// Reads the exact bytes of an input and its delivered .lua and writes a sibling
// `<name>.report.json`. It NEVER rewrites the delivered file: this is a review layer, not a
// transform. Usage:
//   node tools/review_report.js <input.lua> <delivered.lua> [--out <report.json>]
//     [--v1-status FULLY_RESOLVED|PARTIALLY_RESOLVED|TRACE_ONLY|UNRESOLVED]
//     [--brand <name>] [--trace] [--remote] [--base-text <file>]
// Exit 0 with a one-line summary; exit 2 on bad args, never a silent success.

const fs = require('fs');
const path = require('path');
const review = require('../src/review');

function parse(argv) {
  const a = { inputs: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--out') a.out = argv[++i];
    else if (x === '--v1-status') a.v1Status = argv[++i];
    else if (x === '--transform-status') a.transformStatus = argv[++i];
    else if (x === '--brand') a.brand = argv[++i];
    else if (x === '--trace') a.traceOnly = true;
    else if (x === '--remote') a.remoteLoader = true;
    else if (x === '--base-text') a.baseTextFile = argv[++i];
    else if (!x.startsWith('-')) a.inputs.push(x);
    else return { error: `unknown flag ${x}` };
  }
  if (a.inputs.length !== 2) return { error: 'expect <input.lua> <delivered.lua>' };
  if (a.v1Status && !['FULLY_RESOLVED', 'PARTIALLY_RESOLVED', 'TRACE_ONLY', 'UNRESOLVED'].includes(a.v1Status)) {
    return { error: `bad --v1-status ${a.v1Status}` };
  }
  return a;
}

function main() {
  const a = parse(process.argv.slice(2));
  if (a.error) { process.stderr.write('ERROR: ' + a.error + '\n'); process.exit(2); }
  const inputPath = path.resolve(a.inputs[0]);
  const deliveredPath = path.resolve(a.inputs[1]);
  for (const p of [inputPath, deliveredPath]) {
    if (!fs.existsSync(p)) { process.stderr.write(`ERROR: no such file ${p}\n`); process.exit(2); }
  }
  const input = fs.readFileSync(inputPath);
  const delivered = fs.readFileSync(deliveredPath, 'latin1');
  const opts = {
    v1Status: a.v1Status,
    transformStatus: a.transformStatus,
    traceOnly: !!a.traceOnly,
    remoteLoader: !!a.remoteLoader,
    brand: a.brand ? { name: a.brand, version: null, confidence: null } : null,
  };
  if (a.baseTextFile) opts.baseText = fs.readFileSync(path.resolve(a.baseTextFile), 'latin1');
  const report = review.build(input, delivered, opts);
  const out = a.out || delivered.replace(/\.(lua|luau)$/i, '') + '.report.json';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write(
    `${path.basename(out)}\t${report.transform_status}\t${report.threat_or_vm_status}` +
    `\tconf=${report.confidence}\tgaps=${report.gaps.length}\turls=${report.external_urls.length}\n`
  );
}

if (require.main === module) main();
module.exports = { parse, main };

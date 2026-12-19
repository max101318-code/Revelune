// p710: our thin, read-only reporter around the vendored obfuscator.io deobfuscator.
// It calls the upstream API once, writes only the restored code to the path we were
// given, and prints the upstream report (no source text) as one JSON line on stdout.
// The wrapper uses `totalChanges` to refuse a no-op pass that merely reformats a
// perfectly readable file.
'use strict';
const fs = require('fs');
const { deobfuscate } = require(process.argv[2]);
const input = process.argv[3];
const output = process.argv[4];
const source = fs.readFileSync(input, 'utf8');
const result = deobfuscate(source, { rename: true, format: true, maxIterations: 10 });
fs.writeFileSync(output, result.code, 'utf8');
process.stdout.write(JSON.stringify({
  totalChanges: result.report.totalChanges,
  warnings: result.report.warnings.length,
  parseError: !!result.report.parseError
}) + '\n');

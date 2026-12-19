'use strict';
// Regression harness: run src/astclean.js over real restored scripts and prove the
// cleanup never breaks parseability. For every input that luau-ast can parse, the
// cleaned output must also parse; cleanup must also be idempotent.
// Usage: node tools/astclean_regression.js [dir]   (default: sample/output)
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const astclean = require('../src/astclean');
const { format, tokenize } = require('../src/luafmt');

const BIN = path.join(__dirname, '..', 'bin');
const luauAstExe = process.platform === 'win32' ? path.join(BIN, 'luau-ast.exe') : path.join(BIN, 'luau-ast');
const dir = process.argv[2] || path.join(__dirname, '..', 'sample', 'output');
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'astreg_'));

function parses(file) {
  if (!fs.existsSync(luauAstExe)) return null; // no verifier available: skip compile check
  const r = spawnSync(luauAstExe, [file], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 << 20 });
  return r.status === 0;
}

const files = fs.readdirSync(dir).filter((f) => /\.(lua|luau)$/i.test(f)).sort();
if (!files.length) { console.error('no .lua/.luau inputs in ' + dir); process.exit(2); }

let fails = 0;
for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), 'latin1');
  const srcFile = path.join(tmp, f + '.orig.lua');
  fs.writeFileSync(srcFile, src, 'latin1');
  const before = parses(srcFile);

  let cleaned, stats;
  try {
    const r = astclean.clean(src);
    cleaned = r.text; stats = r.stats;
  } catch (e) {
    console.log(`FAIL ${f}: clean threw ${e.message}`); fails++; continue;
  }
  const outFile = path.join(tmp, f + '.clean.lua');
  fs.writeFileSync(outFile, cleaned, 'latin1');
  const after = parses(outFile);

  const again = astclean.clean(cleaned);
  const idem = again.text === cleaned;

  // the beautifier runs last before a file reaches the Desktop: same tokens, still
  // parseable, and a second pass must not change anything either
  const sig = (s) => tokenize(s).map((x) => `${x.kind}:${x.t}`).join('\n');
  let fmt;
  try {
    fmt = cleaned.trim() ? format(cleaned) : cleaned;
  } catch (e) {
    console.log(`FAIL ${f}: format threw ${e.message}`); fails++; continue;
  }
  const tokensKept = sig(fmt) === sig(cleaned);
  const fmtFile = path.join(tmp, f + '.fmt.lua');
  fs.writeFileSync(fmtFile, fmt, 'latin1');
  const fmtParses = parses(fmtFile);
  const fmtIdem = format(fmt) === fmt;

  // The layout step's whole promise is that only whitespace moves, so the bytes it does not
  // touch have to be the bytes it delivered. One Chinese character is 2-3 code units in this
  // byte view, and the formatter used to insert a space BETWEEN them and to drop a U+00A0 as
  // "whitespace" - both invisible to the token comparison above, because that comparison reads
  // whitespace away on both sides. Measured over the tree: 1,271 files carry non-ASCII bytes.
  const stripWs = (buf) => Buffer.from([...buf].filter((b) => [0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c].indexOf(b) < 0));
  const hiRuns = (buf) => {
    const out = [];
    let cur = '';
    for (const b of buf) {
      if (b >= 0x80) cur += b.toString(16).padStart(2, '0');
      else if (cur) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
    return out.join(' ');
  };
  const cleanedBuf = Buffer.from(cleaned, 'latin1'), fmtBuf = Buffer.from(fmt, 'latin1');
  const bytesKept = hiRuns(cleanedBuf) === hiRuns(fmtBuf) && stripWs(cleanedBuf).equals(stripWs(fmtBuf));

  const parseOk = before === null ? true : (before ? after === true : true); // cleaned must parse whenever original did
  const ok = parseOk && idem && tokensKept && fmtIdem && bytesKept && (before === null || !after || fmtParses === true);
  if (!ok) fails++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${f}  bytes=${src.length}  parse ${before}->${after}->${fmtParses}  ` +
    `idem=${idem}/${fmtIdem} tokens=${tokensKept ? 'kept' : 'CHANGED'} nonascii=${bytesKept ? 'kept' : 'CHANGED'}  ` +
    `fold=${stats.folded} simp=${stats.simplified} dead=${stats.deadRemoved} unwrap=${stats.unwrapped} iter=${stats.iterations}`
  );
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `${fails} file(s) FAILED` : `all ${files.length} file(s) passed`);
process.exit(fails ? 1 : 0);

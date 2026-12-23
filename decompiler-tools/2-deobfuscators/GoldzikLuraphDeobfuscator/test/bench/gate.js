'use strict';
/*
 * Regression gate: two samples of every set, one of a small set, must not get worse than the best known result. They are picked by size, so no
 * names are needed here.
 *
 *   node test/bench/gate.js [--short] [--record] [--limit 60] [--best <file.json>]
 *
 * Only samples with a best known result that is worth something are run: the others cannot get worse. Slow ones are left to the recording run.
 *
 *   --short    a quick sample of every third set, for a last look before a merge
 *   --record   run every sample and store results that are better than the best known ones
 *   --best     default: $DEOBF_DATA/gate-best.json
 *
 * Worse means: failed instead of recovered, a smaller share of completely recovered functions, or several times slower.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findSets, runSet, judge, RANK } = require('./suite');

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i < 0 ? fallback : argv[i + 1];
};
const data = process.env.DEOBF_DATA;
const MIN_BYTES = 20000; // smaller files are fragments or test snippets
const SLOTS = 3; // gates running at the same time on this machine
const SLOW = 6; // seconds; a gate that takes minutes would hold up everybody who wants to land something
const QUICK = 3; // the same for --short
const SMALL_SET = 5; // sets with fewer samples give only one

const ratio = row => (row.functions ? row.complete / row.functions : row.state === 'ok' || row.state === 'plain' ? 1 : 0);

function pickSamples(short, best) {
  const picked = [];
  const works = set => file => {
    const known = best[`${set}/${path.basename(file)}`];
    return known && known.state !== 'failed' && known.seconds <= (short ? QUICK : SLOW) && (known.state !== 'partial' || known.complete > 0);
  };
  for (const [i, [set, files]] of [...findSets(data)].entries()) {
    if (short && i % 3) continue;
    const sized = files.map(f => ({ f, size: fs.statSync(f).size })).filter(x => x.size >= MIN_BYTES).sort((a, b) => a.size - b.size || (a.f < b.f ? -1 : 1));
    if (!sized.length) continue;
    const at = share => sized[Math.floor((sized.length - 1) * share)].f;
    const chosen = short || files.length < SMALL_SET ? [at(0.15)] : [at(0.15), at(0.5)];
    const wanted = [...new Set(chosen)].filter(best ? works(set) : () => true);
    if (wanted.length) picked.push([set, wanted]);
  }
  return picked;
}

/** Limits the number of gates running at once; stale slots of killed processes expire. */
async function takeSlot() {
  const base = path.join(os.tmpdir(), 'deobf-gate-slot-');
  for (;;) {
    for (let i = 0; i < SLOTS; i++) {
      const slot = base + i;
      try {
        fs.mkdirSync(slot);
        return () => fs.rmSync(slot, { recursive: true, force: true });
      } catch {
        try {
          if (Date.now() - fs.statSync(slot).mtimeMs > 180000) fs.rmSync(slot, { recursive: true, force: true });
        } catch { /* released in between */ }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
}

async function measure(samples, limit) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-gate-'));
  const rows = [];
  const queue = [...samples];
  const lane = async () => {
    for (let item; (item = queue.shift());) {
      const [set, files] = item;
      for (const entry of await runSet(set, files, { out, jobs: files.length, limit, extra: [] })) rows.push(judge(set, entry));
    }
  };
  await Promise.all(Array.from({ length: 5 }, lane));
  fs.rmSync(out, { recursive: true, force: true });
  return rows;
}

function complaints(row, best) {
  const list = [];
  if (RANK[row.state] < RANK[best.state]) list.push(`${best.state} -> ${row.state}`);
  else if (ratio(row) < ratio(best) - 0.002) list.push(`complete functions ${best.complete}/${best.functions} -> ${row.complete}/${row.functions}`);
  if (row.state !== 'failed' && row.seconds > best.seconds * 3 + 3) list.push(`${best.seconds.toFixed(1)} s -> ${row.seconds.toFixed(1)} s`);
  return list;
}

async function main() {
  if (!data) {
    console.log('skipped: DEOBF_DATA is not set');
    return 0;
  }
  const bestFile = option('best', path.join(data, 'gate-best.json'));
  const readBest = () => (fs.existsSync(bestFile) ? JSON.parse(fs.readFileSync(bestFile, 'utf8')) : {});
  const record = argv.includes('--record');
  const samples = pickSamples(argv.includes('--short'), record ? null : readBest());
  if (!samples.length) {
    console.log('gate: no results to compare with yet');
    return 0;
  }
  const release = await takeSlot();
  let rows;
  try {
    rows = await measure(samples, Number(option('limit', 60)));
  } finally {
    release();
  }
  const best = readBest();
  let worse = 0;
  for (const row of rows) {
    const known = best[row.set + '/' + row.file];
    const found = known ? complaints(row, known) : [];
    if (!found.length) continue;
    worse++;
    console.log(`WORSE ${row.set}/${row.file}: ${found.join('; ')}${row.error ? '  ' + row.error.slice(0, 160) : ''}`);
  }
  if (record) {
    const now = readBest();
    for (const row of rows) {
      const key = row.set + '/' + row.file;
      const old = now[key];
      const better = !old || RANK[row.state] > RANK[old.state] || (RANK[row.state] === RANK[old.state] && (ratio(row) > ratio(old) || (ratio(row) === ratio(old) && row.seconds < old.seconds)));
      if (better) now[key] = { state: row.state, complete: row.complete, functions: row.functions, seconds: row.seconds };
    }
    fs.writeFileSync(bestFile, JSON.stringify(now, null, 1));
  }
  const count = state => rows.filter(r => r.state === state).length;
  console.log(`gate: ${rows.length} samples, ok ${count('ok')}, plain ${count('plain')}, partial ${count('partial')}, failed ${count('failed')}, worse than before ${worse}`);
  return worse ? 1 : 0;
}

main().then(code => { process.exitCode = code; });

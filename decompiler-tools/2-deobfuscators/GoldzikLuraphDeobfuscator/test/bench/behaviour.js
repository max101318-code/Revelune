'use strict';
/*
 * Do the recovered scripts do what their originals do? Runs both in the mock host of lib/verify and compares every action, for whole sample sets.
 *
 *   node test/bench/behaviour.js [--sets v15.0,v14,plainlua | all] [--only <text>] [--part i/n] [--jobs 2] [--limit 30] [--worlds 0,1]
 *                                [--from <dir>] [--out <dir>] [--partial] [--date <day>] [--save <file.json>] [--baseline <file.json>]
 *                                [-- <deob.js options>]
 *
 *   --from      results of an earlier run of suite.js or of this script (its --out directory) instead of running deob.js again
 *   --partial   compare incomplete results too; normally only scripts recovered completely are compared
 *   --date      day of the mock host's clock (YYYY-MM-DD), for deob.js and the comparison: the key of some scripts depends on it
 *   --worlds    variants of the answers the host can only guess, see lib/verify/trace.js; each one reaches other branches
 *   --jobs      comparisons at the same time, each in one process
 *   --limit     seconds of CPU time for one run of a script; what a run has done until then is compared
 *   --baseline  list the scripts whose behaviour changed since that run (made with --save)
 *
 * States: same; different; unknown (one of them could not be run, or neither does anything); skipped (not recovered completely).
 * Exit code 1 if a script got worse than in the baseline.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chosenSets, runSet, helpText } = require('./suite');
const { compareSources, verdict, hostOf } = require('../../lib/verify/compare');
const { parallel } = require('../../lib/verify/isolate');
const { noonOf } = require('../../lib/rt/clock');

const RANK = { different: 0, skipped: 1, unknown: 2, same: 3 };

function readOptions(argv) {
  const end = argv.indexOf('--');
  const own = end < 0 ? argv : argv.slice(0, end);
  const value = (name, fallback) => {
    const i = own.indexOf('--' + name);
    return i < 0 ? fallback : own[i + 1];
  };
  const [part, parts] = value('part', '1/1').split('/').map(Number), date = value('date', null);
  return {
    data: value('data', process.env.DEOBF_DATA),
    sets: value('sets', 'all').split(','),
    only: value('only', ''),
    part, parts,
    jobs: Number(value('jobs', 2)),
    limit: Number(value('limit', 30)),
    worlds: value('worlds', '0,1').split(',').map(Number),
    from: value('from', null),
    out: path.resolve(value('out', path.join(os.tmpdir(), 'deobf-behaviour'))),
    partial: own.includes('--partial'),
    save: value('save', null),
    baseline: value('baseline', null),
    date,
    clock: date && noonOf(date) ? { epoch: noonOf(date) } : {},
    extra: [...(date ? ['--date', date] : []), ...(end < 0 ? [] : argv.slice(end + 1))],
  };
}

/** Entries of the report of deob.js for the files of a set, from an earlier run or a new one. */
async function recovered(set, files, options) {
  if (!options.from) return runSet(set, files, options);
  const report = path.join(options.from, `${set.replace('/', '_')}.report.json`);
  const names = new Set(files.map(f => path.basename(f)));
  if (!fs.existsSync(report)) return [];
  return JSON.parse(fs.readFileSync(report, 'utf8')).filter(e => names.has(path.basename(e.input)));
}

async function check(set, entry, options) {
  const row = { set, file: path.basename(entry.input), profile: entry.profile, complete: entry.complete, functions: entry.functions };
  if (entry.error || !entry.output) return { ...row, state: 'skipped', text: `failed: ${(entry.error || 'no output').split('\n')[0]}` };
  if (entry.incomplete && !options.partial) return { ...row, state: 'skipped', text: `incomplete, ${entry.complete}/${entry.functions} functions` };
  const [original, output] = [entry.input, entry.output].map(f => fs.readFileSync(f, 'latin1'));
  const started = Date.now();
  const limits = { time: options.limit, seconds: options.limit * 6, steps: Math.max(1e9, options.limit * 2e7) };
  const result = await compareSources(original, output, { host: hostOf(entry.profile), worlds: options.worlds, processes: 1, ...limits, ...options.clock });
  const { kind, text } = verdict(result);
  return {
    ...row, state: kind, text, score: result.score, seconds: (Date.now() - started) / 1000,
    differences: result.results.flatMap(r => r.differences.slice(0, 5)).slice(0, 10),
    guessed: [...new Set(result.results.flatMap(r => Object.keys(r.original.missing)))].slice(0, 20),
  };
}

function printTable(rows) {
  const states = ['same', 'different', 'unknown', 'skipped'];
  console.log(['set'.padStart(10), 'files'.padStart(7), ...states.map(s => s.padStart(11))].join(''));
  const line = (name, group) => console.log([name.padStart(10), String(group.length).padStart(7), ...states.map(s => String(group.filter(r => r.state === s).length).padStart(11))].join(''));
  const names = [...new Set(rows.map(r => r.set))];
  for (const name of names) line(name, rows.filter(r => r.set === name));
  if (names.length > 1) line('total', rows);
}

/** Compares with an earlier run; returns the number of scripts that got worse. */
function printChanges(rows, baseline) {
  const before = new Map(baseline.map(r => [`${r.set}/${r.file}`, r]));
  let worse = 0;
  for (const row of rows) {
    const old = before.get(`${row.set}/${row.file}`);
    if (!old || old.state === row.state) continue;
    const change = RANK[row.state] - RANK[old.state];
    if (change < 0) worse++;
    console.log(`${change < 0 ? 'WORSE ' : 'better'} ${row.set}/${row.file}: ${old.state} -> ${row.state}  ${row.text.slice(0, 200)}`);
  }
  return worse;
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(helpText(__filename));
    return 0;
  }
  const options = readOptions(process.argv.slice(2));
  if (!options.data) {
    console.error('need --data <dir> or DEOBF_DATA');
    return 2;
  }
  if (options.date && !options.clock.epoch) {
    console.error(`--date needs a day like 2025-01-31, not ${options.date}`);
    return 2;
  }
  const rows = [];
  for (const [set, files] of chosenSets(options)) {
    const jobs = (await recovered(set, files, options)).map(entry => async () => {
      const row = await check(set, entry, options);
      console.log(`${row.state.padEnd(9)} ${set}/${row.file}  ${row.seconds ? row.seconds.toFixed(1) + ' s  ' : ''}${row.text.slice(0, 260)}`);
      return row;
    });
    rows.push(...await parallel(jobs, options.jobs));
  }
  printTable(rows);
  if (options.save) fs.writeFileSync(options.save, JSON.stringify(rows, null, 1));
  return options.baseline && printChanges(rows, JSON.parse(fs.readFileSync(options.baseline, 'utf8'))) ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; });

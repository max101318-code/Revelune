'use strict';
/*
 * Runs deob.js over whole sample sets and prints one table row per set; the yardstick for "does version X work".
 *
 *   node test/bench/suite.js [--data <dir>] [--sets v15.2,v14.7,plainlua | v14 | all] [--only <text>] [--part i/n]
 *                            [--jobs 6] [--limit 60] [--out <dir>] [--save <file.json>] [--baseline <file.json>] [--files] [-- <extra deob.js options>]
 *
 *   --data      directory with the samples, one subdirectory per set (or environment variable DEOBF_DATA), see findSets()
 *   --sets      comma separated; "v14" means all of v14.0, v14.1, ..., "old" all of old/v1, old/v2, ...
 *   --part      process only every n-th file, so that a long set can be split over several calls
 *   --baseline  list the files whose state changed since that run (made with --save)
 *   --files     one line per file as well
 *
 * States: ok (every function of the user's code recovered), plain (no VM behind the header), partial, failed.
 * Exit code 1 if a file got worse than in the baseline.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { score } = require('./score');

const RANK = { failed: 0, partial: 1, plain: 2, ok: 2 };

function readOptions(argv) {
  const end = argv.indexOf('--');
  const own = end < 0 ? argv : argv.slice(0, end);
  const value = (name, fallback) => {
    const i = own.indexOf('--' + name);
    return i < 0 ? fallback : own[i + 1];
  };
  const [part, parts] = value('part', '1/1').split('/').map(Number);
  return {
    data: value('data', process.env.DEOBF_DATA),
    sets: value('sets', 'all').split(','),
    only: value('only', ''),
    part, parts,
    jobs: Number(value('jobs', 6)),
    limit: Number(value('limit', 60)),
    out: path.resolve(value('out', path.join(os.tmpdir(), 'deobf-suite'))),
    save: value('save', null),
    baseline: value('baseline', null),
    files: own.includes('--files'),
    extra: end < 0 ? [] : argv.slice(end + 1),
  };
}

const isDirectory = place => fs.existsSync(place) && fs.statSync(place).isDirectory();
// a file with "original" in its name is the source of the sample beside it
const isSample = file => /\.(?:lua|luau)$/i.test(file) && !/original/i.test(file);

/**
 * The sample sets of a directory: name -> files. Every subdirectory with scripts is a set, and scripts that lie in the directory itself
 * are one, too. For another arrangement put a file sets.json there, { name: directory }; a `*` in both stands for every subdirectory:
 * { "*": "public/*", "v15.2": "mine/new" }
 */
function findSets(data) {
  const sets = new Map(), index = path.join(data, 'sets.json');
  const add = (name, directory) => {
    if (!isDirectory(directory)) return;
    const files = fs.readdirSync(directory).filter(isSample).sort();
    if (files.length) sets.set(name, files.map(f => path.join(directory, f)));
  };
  const places = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : { '*': '*', [path.basename(path.resolve(data))]: '.' };
  for (const [name, place] of Object.entries(places)) {
    if (path.basename(place) !== '*') {
      add(name, path.join(data, place));
      continue;
    }
    const parent = path.join(data, path.dirname(place));
    if (isDirectory(parent)) for (const d of fs.readdirSync(parent).sort()) add(name.replace('*', d), path.join(parent, d));
  }
  return sets;
}

/** [name, files] of what the options sets, only and part leave over. */
function chosenSets({ data, sets, only, part, parts }) {
  const wanted = name => sets.some(s => s === 'all' || name === s || name.startsWith(s + '.') || name.startsWith(s + '/'));
  return [...findSets(data)].filter(([name]) => wanted(name))
    .map(([name, files]) => [name, files.filter((f, i) => i % parts === part - 1 && path.basename(f).includes(only))])
    .filter(([, files]) => files.length);
}

/** Lists of files whose names fit into one command line: Windows allows 32767 characters. */
function portions(files, most = 24000) {
  const lists = [[]];
  let length = 0;
  for (const file of files) {
    length += file.length + 3;
    if (length > most && lists[lists.length - 1].length) {
      lists.push([]);
      length = file.length + 3;
    }
    lists[lists.length - 1].push(file);
  }
  return lists;
}

/** Runs the CLI on some files of a set; the report file carries everything we need. */
function runFiles(name, files, options) {
  const out = path.join(options.out, name);
  fs.mkdirSync(out, { recursive: true });
  const report = path.join(options.out, `${name.replace('/', '_')}.report.json`);
  fs.rmSync(report, { force: true });
  const args = [path.join(__dirname, '../../deob.js'), ...files, '-o', out + path.sep, '--jobs', String(options.jobs),
    '--timeout', String(options.limit), '--report', report, '--quiet', ...options.extra];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    child.on('exit', () => {
      if (!fs.existsSync(report)) return reject(new Error(`deob.js wrote no report for ${name}: ${errors.slice(-600)}`));
      return resolve(JSON.parse(fs.readFileSync(report, 'utf8')));
    });
  });
}

/** Runs the CLI on one set. The report of the whole set stays in the output directory, for behaviour.js. */
async function runSet(name, files, options) {
  const lists = portions(files), entries = [];
  for (const list of lists) entries.push(...await runFiles(name, list, options));
  if (lists.length > 1) fs.writeFileSync(path.join(options.out, `${name.replace('/', '_')}.report.json`), JSON.stringify(entries, null, 2) + '\n');
  return entries;
}

function judge(set, entry) {
  const row = {
    set, file: path.basename(entry.input), version: entry.version, error: entry.error,
    seconds: (entry.cpuMs || entry.wallMs) / 1000, functions: entry.functions || 0, complete: entry.complete || 0,
  };
  if (entry.error) return { ...row, state: 'failed' };
  const quality = score(fs.readFileSync(entry.output, 'latin1'));
  row.lines = quality.lines;
  row.genericPct = quality.genericPct;
  row.deepPct = quality.deepPct;
  row.unresolved = quality.unresolved;
  row.dispatchers = quality.dispatchers;
  row.probes = quality.probes;
  row.residue = quality.residue;
  row.gotos = quality.gotos;
  if (!quality.parses) return { ...row, state: 'failed', error: 'output does not parse: ' + quality.error };
  if (entry.virtualised === false) return { ...row, state: 'plain' };
  const whole = !entry.incomplete && !quality.unresolved && !quality.dispatchers;
  return { ...row, state: whole ? 'ok' : 'partial', failures: (entry.failures || []).slice(0, 5) };
}

const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : 0;
};

function printTable(rows) {
  const columns = [
    ['set', 10], ['files', 6], ['ok', 5], ['plain', 6], ['partial', 8], ['failed', 7], ['functions', 16], ['unres', 6], ['flat', 5], ['probes', 7],
    ['residue', 8], ['generic%', 9], ['deep%', 7], ['median s', 9], ['max s', 7],
  ];
  console.log(columns.map(([title, width]) => title.padStart(width)).join(''));
  const line = (name, group) => {
    const count = state => group.filter(r => r.state === state).length;
    const done = group.filter(r => r.lines);
    const weighted = key => (sum(done, 'lines') ? done.reduce((t, r) => t + r[key] * r.lines, 0) / sum(done, 'lines') : 0).toFixed(1);
    const cells = [name, group.length, count('ok'), count('plain'), count('partial'), count('failed'), `${sum(group, 'complete')}/${sum(group, 'functions')}`,
      sum(group, 'unresolved'), sum(group, 'dispatchers'), sum(group, 'probes'), sum(group, 'residue'), weighted('genericPct'), weighted('deepPct'),
      median(group.map(r => r.seconds)).toFixed(1), Math.max(...group.map(r => r.seconds)).toFixed(1)];
    console.log(cells.map((cell, i) => String(cell).padStart(columns[i][1])).join(''));
  };
  const names = [...new Set(rows.map(r => r.set))];
  for (const name of names) line(name, rows.filter(r => r.set === name));
  if (names.length > 1) line('total', rows);
}

/** Compares with an earlier run; returns the number of files that got worse. */
function printChanges(rows, baseline) {
  const before = new Map(baseline.map(r => [r.set + '/' + r.file, r]));
  let worse = 0;
  for (const row of rows) {
    const old = before.get(row.set + '/' + row.file);
    if (!old) continue;
    const change = RANK[row.state] - RANK[old.state] || (row.state === 'partial' ? Math.sign(row.complete - old.complete) : 0);
    if (!change) continue;
    if (change < 0) worse++;
    const what = r => (r.state === 'partial' ? `partial ${r.complete}/${r.functions}` : r.state);
    console.log(`${change < 0 ? 'WORSE ' : 'better'} ${row.set}/${row.file}: ${what(old)} -> ${what(row)}${row.error ? '  ' + row.error.slice(0, 120) : ''}`);
  }
  return worse;
}

/** The comment at the top of a tool is its help. */
const helpText = file => /\/\*([^]*?)\*\//.exec(fs.readFileSync(file, 'utf8'))[1].replace(/^ \* ?/gm, '').trim();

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
  const rows = [];
  for (const [name, files] of chosenSets(options)) {
    for (const entry of await runSet(name, files, options)) rows.push(judge(name, entry));
  }
  if (options.files) {
    for (const r of [...rows].sort((a, b) => (a.set + a.file).localeCompare(b.set + b.file))) {
      const note = r.error || (r.failures || []).map(f => `${f.fn}: ${f.msg}`).join(' | ');
      console.log(`${r.state.padEnd(8)} ${r.set}/${r.file}  ${r.complete}/${r.functions}  ${r.seconds.toFixed(1)} s  ${note.slice(0, 160)}`);
    }
  }
  printTable(rows);
  if (options.save) fs.writeFileSync(options.save, JSON.stringify(rows, null, 1));
  return options.baseline && printChanges(rows, JSON.parse(fs.readFileSync(options.baseline, 'utf8'))) ? 1 : 0;
}

module.exports = { findSets, chosenSets, runSet, judge, RANK, helpText };

if (require.main === module) main().then(code => { process.exitCode = code; });

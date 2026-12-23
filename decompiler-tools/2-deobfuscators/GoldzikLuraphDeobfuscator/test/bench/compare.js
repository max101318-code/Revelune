'use strict';
/*
 * Side by side with another tool, on the scripts for which it publishes its results.
 *
 *   node test/bench/compare.js --ref <directory with its results> [--data <dir>] [--only <text>] [--jobs 2] [--limit 120] [--out <dir>]
 *                              [--no-run] [--behaviour] [--markdown]
 *
 *   --ref        reference.json names its results relative to this directory
 *   --data       directory with the samples, see suite.js (or environment variable DEOBF_DATA); reference.json names them as <set>/<file>
 *   --no-run     use what an earlier run has left in --out
 *   --behaviour  run the original and both results in the mock host and compare what they do
 *   --markdown   print the table for a README
 *
 * Both results are measured with score.js. "covers" is the share of the distinct strings and member names of the other result that occur in
 * this one, too: a result can be short because it is concise or because something is missing.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { score } = require('./score');
const { findSets, helpText } = require('./suite');
const { parse } = require('../../lib/lang/parser');
const { compareSources, verdict } = require('../../lib/verify/compare');
const { parallel } = require('../../lib/verify/isolate');

const reference = JSON.parse(fs.readFileSync(path.join(__dirname, 'reference.json'), 'utf8'));

function readOptions(argv) {
  const value = (name, fallback) => {
    const i = argv.indexOf('--' + name);
    return i < 0 ? fallback : argv[i + 1];
  };
  return {
    ref: value('ref'),
    data: value('data', process.env.DEOBF_DATA),
    only: value('only', ''),
    jobs: Number(value('jobs', 2)),
    limit: Number(value('limit', 120)),
    out: path.resolve(value('out', path.join(os.tmpdir(), 'deobf-compare'))),
    run: !argv.includes('--no-run'),
    behaviour: argv.includes('--behaviour'),
    markdown: argv.includes('--markdown'),
  };
}

/** What a reader would search for: distinct strings of three characters or more, names of members and methods. */
function vocabulary(source) {
  const words = new Set(), seen = new Set(), stack = [];
  try {
    const ast = parse(source);
    stack.push(ast.main || ast);
  } catch { // score() says so
    return words;
  }
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node) || node instanceof Set || node instanceof Map) continue;
    seen.add(node);
    if (node.t === 'str' && node.v.length >= 3) words.add(node.v);
    if (node.t === 'method') words.add(node.name);
    for (const key in node) if (key !== 'free') stack.push(node[key]);
  }
  return words;
}

const share = (words, others) => (words.size ? Math.round(1000 * [...words].filter(w => others.has(w)).length / words.size) / 10 : 100);

/** Runs deob.js; returns the seconds it took. */
function recover(input, output, { limit }, extra) {
  return new Promise(resolve => {
    const started = process.hrtime.bigint();
    const child = spawn(process.execPath, [path.join(__dirname, '../../deob.js'), input, '-o', output, '--timeout', String(limit), '--quiet', ...extra], { stdio: 'ignore' });
    child.on('exit', () => resolve(Number(process.hrtime.bigint() - started) / 1e9));
  });
}

/** Both results meet the same host: the one that our own shows what the script asks for. */
async function behaviourOf(original, result, readable, { limit }) {
  const compared = await compareSources(original, result, { host: 'roblox', worlds: [0, 1], processes: 1, time: 30, seconds: limit, readable });
  const count = key => compared.results.reduce((n, r) => n + (r[key] || 0), 0);
  const matched = count('matched');
  return { ...verdict(compared), matched, actions: matched + count('missing') + count('extra') + count('changed') };
}

async function measure(pair, input, options) {
  const output = path.join(options.out, path.basename(pair.sample));
  let seconds = null;
  if (options.run) {
    fs.rmSync(output, { force: true });
    seconds = await recover(input, output, options, pair.options || []);
  }
  if (!fs.existsSync(output)) return { pair, failed: true };
  const [original, theirs, ours] = [input, path.join(options.ref, pair.output), output].map(f => fs.readFileSync(f, 'latin1'));
  const [theirWords, ourWords] = [theirs, ours].map(vocabulary);
  const row = {
    pair,
    theirs: { ...score(theirs), seconds: pair.seconds, covers: share(ourWords, theirWords) },
    ours: { ...score(ours), seconds, covers: share(theirWords, ourWords) },
  };
  if (options.behaviour) for (const [side, text] of [[row.theirs, theirs], [row.ours, ours]]) side.behaviour = await behaviourOf(original, text, ours, options);
  return row;
}

const time = side => (side.seconds === null ? '-' : side.seconds.toFixed(1));
const COLUMNS = [
  ['lines', side => side.lines],
  ['functions', side => side.functions],
  ['gaps', side => side.unresolved],
  ['state machines', side => side.dispatchers],
  ['leftovers of the protection', side => side.probes + side.residue],
  ['names that say nothing', side => side.genericPct + ' %'],
  ['covers', side => side.covers + ' %'],
  ['seconds', time],
];

function printText(rows) {
  for (const { pair, failed, theirs, ours } of rows) {
    console.log(`\n${pair.sample}`);
    if (failed) {
      console.log('  no result');
      continue;
    }
    for (const [name, side] of [['theirs', theirs], ['ours', ours]]) {
      console.log(`  ${name.padEnd(7)} ${COLUMNS.map(([title, cell]) => `${title} ${cell(side)}`).join(', ')}${side.parses ? '' : ', DOES NOT PARSE'}`);
      if (side.behaviour) console.log(`          ${side.behaviour.text.slice(0, 300)}`);
    }
  }
}

function printMarkdown(rows) {
  const actions = ({ behaviour: b }) => (b.kind === 'unknown' ? '?' : `${b.matched} of ${b.actions}`);
  const columns = rows.some(r => r.ours && r.ours.behaviour) ? [...COLUMNS, ['actions like the original', actions]] : COLUMNS;
  console.log(`| Script | ${columns.map(([title]) => title[0].toUpperCase() + title.slice(1)).join(' | ')} |\n|---|${columns.map(() => '---|').join('')}`);
  for (const { pair, failed, theirs, ours } of rows) {
    if (!failed) console.log(`| ${pair.sample.replace(/\.lua$/, '')} | ${columns.map(([, cell]) => `${cell(theirs)} / **${cell(ours)}**`).join(' | ')} |`);
  }
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(helpText(__filename));
    return 0;
  }
  const options = readOptions(process.argv.slice(2));
  if (!options.data || !options.ref) {
    console.error('need --ref <dir>, and --data <dir> or DEOBF_DATA');
    return 2;
  }
  fs.mkdirSync(options.out, { recursive: true });
  const sets = findSets(options.data);
  const placeOf = ({ sample }) => (sets.get(path.dirname(sample)) || []).find(file => path.basename(file) === path.basename(sample));
  const pairs = reference.pairs.filter(p => (p.sample + p.output).includes(options.only) && placeOf(p));
  const rows = await parallel(pairs.map(p => () => measure(p, placeOf(p), options)), options.jobs);
  (options.markdown ? printMarkdown : printText)(rows);
  return 0;
}

main().then(code => { process.exitCode = code; });

#!/usr/bin/env node
'use strict';
// Runs Lua files, protected or not, in a mock host and shows what they do.
//
//   node lib/verify/run.js <file.lua>                          trace of a file
//   node lib/verify/run.js --diff <original> <deobfuscated>    do both files do the same?
//   node lib/verify/run.js --survey <file or directory>...     one line per file: how far does it get?
//
//   --host NAME               roblox (default), fivem, luajit (= lua), lua51, lua53, lua54
//   --calls N                 how often callbacks and signal handlers are called (default 2; 0 = only the main script)
//   --steps N, --seconds N    limits of one run
//   --world N                 number of another variant of the guessed answers (default 0); with --diff also a list: 0,1,2
//   --date DAY                day the clock of the host starts at (YYYY-MM-DD, default 2025-01-01): the key of some scripts depends on it
//   --reads                   also shows (or compares) questions to the host that change nothing
//   --json                    machine readable output
//   --jobs N                  processes of --survey (default 4)
//
// Exit code: 0 = ran, or both files behave alike; 1 = differences; 2 = could not run.
const fs = require('fs');
const path = require('path');
const { parallel } = require('./isolate');
const { traceIsolated, format, QUIET } = require('./trace');
const { compareSources } = require('./compare');
const { report } = require('./diff');
const { KINDS } = require('./hosts');
const { noonOf } = require('../rt/clock');

const NUMBERS = new Set(['calls', 'steps', 'seconds', 'jobs']);
const FLAGS = new Set(['reads', 'json', 'diff', 'survey', 'help']);

function readArguments(argv) {
  const o = { files: [], world: '0' };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(\w+)$/.exec(argv[i]);
    if (!m) o.files.push(argv[i]);
    else if (FLAGS.has(m[1])) o[m[1]] = true;
    else if (NUMBERS.has(m[1])) o[m[1]] = Number(argv[++i]);
    else if (m[1] === 'host' || m[1] === 'world' || m[1] === 'date') o[m[1]] = argv[++i];
    else throw new Error(`unknown option ${argv[i]}`);
  }
  if (o.host && !KINDS.includes(o.host)) throw new Error(`unknown host '${o.host}' (${KINDS.join(', ')})`);
  if (o.date) o.epoch = noonOf(o.date);
  if (o.date && o.epoch === undefined) throw new Error(`--date needs a day like 2025-01-31, not ${o.date}`);
  return o;
}

/** Options of trace() from the command line. */
function traceOptions(o, world = o.world) {
  const r = { host: o.host || 'roblox', world: Number(world) };
  for (const k of ['calls', 'steps', 'epoch']) if (o[k] !== undefined) r[k] = o[k];
  r.time = o.seconds || 50; // CPU time: the host stops by itself and returns what it has; the limit of the process is a safety net
  r.seconds = 4 * r.time;
  return r;
}

const read = file => fs.readFileSync(file, 'latin1'); // Lua strings are bytes

function summary(t) {
  const visible = t.events.filter(e => !QUIET.has(e.kind)).length;
  const why = t.stopped ? ` (${t.stopped})` : '';
  return `${t.status}${why}, ${visible} actions, ${t.events.length - visible} reads, ${(t.steps / 1e6).toFixed(1)}M steps, ${t.seconds.toFixed(1)} s`;
}

async function show(file, o) {
  const t = await traceIsolated(read(file), traceOptions(o));
  if (o.json) {
    console.log(JSON.stringify(t));
  } else {
    for (const e of t.events) if (o.reads || e.kind !== 'read') console.log(format(e));
    const guessed = Object.keys(t.missing);
    if (guessed.length) console.error(`guessed: ${guessed.join(', ')}`);
    console.error(summary(t));
  }
  return t.status === 'failed' || t.status === 'unreadable' ? 2 : 0;
}

/** All .lua files of a list of files and directories. */
function luaFiles(list) {
  return list.flatMap(f => {
    if (!fs.statSync(f).isDirectory()) return [f];
    return fs.readdirSync(f).filter(n => n.endsWith('.lua')).sort().map(n => path.join(f, n));
  });
}

async function survey(o) {
  const jobs = luaFiles(o.files).map(file => async () => {
    const t = await traceIsolated(read(file), traceOptions(o));
    const errors = t.events.filter(e => e.kind === 'error');
    const last = t.events.filter(e => !QUIET.has(e.kind)).pop();
    if (o.json) console.log(JSON.stringify({ file, ...t, events: t.events.length, errors: errors.map(e => e.args[0]) }));
    else console.log(`${path.join(path.basename(path.dirname(file)), path.basename(file))}: ${summary(t)}\n    ${last ? format(last).slice(0, 180) : ''}`);
    return t;
  });
  await parallel(jobs, o.jobs || 4);
  return 0;
}

async function compare(o) {
  if (o.files.length !== 2) throw new Error('--diff needs two files');
  const worlds = String(o.world).split(',').map(Number);
  const [original, output] = o.files.map(read);
  const r = await compareSources(original, output, { ...traceOptions(o, 0), worlds, reads: o.reads });
  if (o.json) {
    const results = r.results.map(x => ({ ...x, original: x.original.status, output: x.output.status }));
    console.log(JSON.stringify({ same: r.same, score: r.score, results }));
  } else {
    for (const x of r.results) {
      if (worlds.length > 1) console.log(`== world ${x.world}`);
      console.log(`original: ${summary(x.original)}\noutput:   ${summary(x.output)}\n${report(x)}`);
    }
  }
  if (r.results.some(x => !x.ran)) return 2;
  return r.same ? 0 : 1;
}

async function main() {
  const o = readArguments(process.argv.slice(2));
  if (o.help || o.files.length === 0) {
    const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(2);
    const head = lines.slice(0, lines.findIndex(l => !l.startsWith('//')));
    console.log(head.map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return o.help ? 0 : 2;
  }
  if (o.survey) return survey(o);
  if (o.diff) return compare(o);
  return show(o.files[0], o);
}

main().then(code => { process.exitCode = code; }, e => {
  console.error(e.message);
  process.exitCode = 2;
});

'use strict';
/*
 * One program from start to finish: protect it, deobfuscate the result, compare what comes out with the program it was made from.
 *
 *   recover({ name, source, host, style, seed, features, base, random })
 *     name      a program of programs.js; or `source`, any text; or `random`, a seed for test/generator.js
 *     -> { problems: [text], alike, protectedText, result, profile, ms }
 *     problems  everything that went wrong: missing functions, other behaviour, text that does not parse
 *     alike     0 - 1, how much the statements resemble the ones of the source (names and layout do not count)
 *
 *   node test/vmgen/recover.js [--styles v14,v15] [--hosts luau,...] [--only closures,...] [--seeds 1-5] [--random 1-50] [--features '{"stage":true}']
 *                              [--base plain] [--jobs 2] [--keep <directory>] [--seconds 20] [--list]
 *     tries every combination and prints what does not come back; --keep stores source, protected script and result of the bad cases
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isMainThread, threadId } = require('worker_threads');
const { generate, plan, STYLES, HOSTS } = require('./index');
const { programs } = require('./programs');
const { execute, same, difference } = require('./execute');
const { Threads } = require('./threads');
const { similarity } = require('../bench/similarity');
const random = require('../generator');
const { deobfuscate } = require('../../lib/pipeline');

// The arguments of the script are not known to the deobfuscator, and error messages contain names and lines. Everything else must be the same.
const HOST_OF_PROFILE = { roblox: 'luau', lua51: 'lua51', luajit: 'luajit', lua54: 'lua54', lua53: 'lua54', fivem: 'fivem' };

const sourceOf = job => job.source || (job.random ? random.generate(job.random, 40, { luau: job.host === 'luau' }) : programs.find(p => p.name === job.name).source);

function recover(job) {
  const source = sourceOf(job), problems = [], started = Date.now();
  const protectedText = generate(source, job);
  const file = path.join(os.tmpdir(), `vmgen-${process.pid}-${threadId}.lua`);
  let result = null, report = null, alike = 0;
  fs.writeFileSync(file, protectedText, 'latin1');
  try {
    ({ source: result, report } = deobfuscate(file, { budgetMs: 15000 }));
  } catch (e) {
    problems.push(`failed: ${e.message}${e.name === 'Error' || e.name === 'LoadError' ? '' : ` ${(e.stack || '').split('\n')[1]}`}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
  if (report) {
    if (report.incomplete) problems.push(`incomplete (${report.complete} of ${report.functions}): ${[...new Set(report.failures.map(f => f.msg))].slice(0, 3).join('; ')}`);
    // the script may have been recognised as one for another host that understands it as well
    const host = HOST_OF_PROFILE[report.profile], expected = execute(source, host), actual = execute(result, host);
    if (!same(expected, actual)) problems.push(`other behaviour: ${difference(expected, actual)}`);
    try { alike = similarity(source, result).order / 100; } catch (e) { problems.push(`cannot be compared: ${e.message}`); }
  }
  return { problems, alike, protectedText, result, profile: report && report.profile, ms: Date.now() - started };
}

module.exports = recover;
module.exports.recover = recover;

// ---- command line ------------------------------------------------------------------------------------------------------------------------------

function readArgs(argv) {
  const args = { styles: Object.keys(STYLES), hosts: Object.keys(HOSTS), only: null, seeds: [1, 1], random: null, features: {}, base: 'random', jobs: 2, keep: null, seconds: 20, list: false };
  const range = text => { const [a, b = a] = text.split('-').map(Number); return [a, b]; };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    if (name === 'list') { args.list = true; continue; }
    const value = argv[++i];
    if (['styles', 'hosts', 'only'].includes(name)) args[name] = value.split(',');
    else if (['seeds', 'random'].includes(name)) args[name] = range(value);
    else if (name === 'features') args.features = JSON.parse(value);
    else if (['jobs', 'seconds'].includes(name)) args[name] = Number(value);
    else if (['base', 'keep'].includes(name)) args[name] = value;
    else throw new Error(`unknown option --${name}`);
  }
  return args;
}

function* jobsFor(args) {
  const common = { features: args.features, base: args.base };
  for (const style of args.styles) {
    for (const host of args.hosts) {
      for (let seed = args.seeds[0]; seed <= args.seeds[1]; seed++) {
        if (args.random) {
          for (let r = args.random[0]; r <= args.random[1]; r++) yield { random: r, name: `random ${r}`, host, style, seed: seed * 1000 + r, ...common };
          continue;
        }
        for (const p of programs) {
          const exists = p.hosts.includes(host) && (!p.styles || p.styles.includes(style));
          if (exists && (!args.only || args.only.includes(p.name))) yield { name: p.name, host, style, seed, ...common };
        }
      }
    }
  }
}

async function main() {
  const args = readArgs(process.argv.slice(2)), threads = new Threads(__filename, { width: args.jobs, seconds: args.seconds, stackSizeMb: 200 });
  const kinds = new Map();
  let bad = 0, all = 0, alike = 0;
  if (args.keep) fs.mkdirSync(args.keep, { recursive: true });
  await Promise.all([...jobsFor(args)].map(async job => {
    const answer = await threads.run(job), problems = answer.failed ? [`failed: ${answer.failed.split('\n').slice(0, 2).join(' ')}`] : answer.problems;
    const title = `${job.name} ${job.style} ${job.host} seed ${job.seed}`;
    all++;
    alike += answer.alike || 0;
    if (args.list) console.log(`${problems.length ? 'BAD' : 'ok '} ${title}  ${((answer.alike || 0) * 100).toFixed(0)} %  ${answer.ms} ms`);
    if (!problems.length) return;
    bad++;
    for (const p of problems) {
      const kind = p.replace(/"(?:[^"\\]|\\.)*"/g, '"..."').replace(/\d+/g, 'N').slice(0, 160);
      kinds.set(kind, [...(kinds.get(kind) || []), `${title}: ${p}`]);
    }
    if (args.keep) {
      const base = path.join(args.keep, title.replace(/\W+/g, '_'));
      fs.writeFileSync(`${base}.source.lua`, sourceOf(job), 'latin1');
      fs.writeFileSync(`${base}.protected.lua`, answer.protectedText || generate(sourceOf(job), { ...job, readable: true }), 'latin1');
      if (answer.result) fs.writeFileSync(`${base}.result.lua`, answer.result, 'latin1');
      fs.writeFileSync(`${base}.json`, JSON.stringify({ ...job, plan: plan(job).features, problems }, null, 1));
    }
  }));
  threads.close();
  for (const [, list] of [...kinds].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(list.length).padStart(4)} x  ${list.sort((a, b) => a.length - b.length)[0].slice(0, 400)}`);
  console.log(`${all - bad} of ${all} programs came back, statements alike ${(100 * alike / Math.max(1, all)).toFixed(1)} %`);
  return bad ? 1 : 0;
}

if (isMainThread && require.main === module) main().then(code => { process.exitCode = code; });

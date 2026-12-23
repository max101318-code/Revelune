#!/usr/bin/env node
'use strict';
// Command line: node deob.js <file|directory>... [options]; "node deob.js --help" and docs/command-line.md explain it.
const fs = require('fs');
const path = require('path');
const { parseArguments, usage, UsageError } = require('./lib/cli/arguments');
const { planFiles } = require('./lib/cli/plan');
const { Console, summary, wentWell } = require('./lib/cli/console');
const { compareBehaviour, warning } = require('./lib/cli/verify');
const { inParallel } = require('./lib/cli/schedule');
const { run } = require('./lib/cli/worker');

const stateOf = report => (report.incomplete ? 'incomplete' : report.virtualised ? 'ok' : 'plain');

/** Processes one script and returns its entry of the report. */
async function process1(job, args, progress) {
  const started = Date.now();
  const { source, report = {}, error } = await run({ input: job.input, options: args.options }, args.timeout, progress);
  const entry = { input: job.input, output: null, state: 'failed', error: null, ...report };
  if (error) {
    entry.error = error.message;
    if (error.stack) entry.stack = error.stack;
  } else {
    // Lua strings are bytes, and so is the text of a script
    const write = text => fs.writeFileSync(job.output, text, 'latin1');
    fs.mkdirSync(path.dirname(path.resolve(job.output)), { recursive: true });
    write(source);
    entry.output = job.output;
    entry.state = stateOf(report);
    if (args.verify && report.virtualised) {
      progress({ phase: 'verify' });
      entry.verify = await compareBehaviour(fs.readFileSync(job.input, 'latin1'), source, report.profile, args.options.date);
      if (entry.verify.kind === 'different') write(warning(entry.verify) + source);
    }
  }
  entry.wallMs = Date.now() - started;
  return entry;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help || args.version) {
    console.log(args.help ? usage() : require('./package.json').version);
    return 0;
  }
  const plan = planFiles(args.inputs, args.out), started = Date.now();
  if (!plan.length) throw new UsageError('no .lua, .luau or .txt files found');

  const width = Math.min(40, Math.max(...plan.map(job => path.basename(job.input).length)));
  const screen = new Console({ total: plan.length, width, quiet: args.quiet });
  const entries = new Array(plan.length);
  await inParallel(plan.map(job => job.input), args.jobs, async nr => {
    const job = plan[nr];
    screen.start(job.input);
    entries[nr] = await process1(job, args, p => screen.progress(job.input, p));
    screen.finish(job.input, entries[nr]);
  });
  screen.end(plan.length > 1 ? summary(entries, Date.now() - started) : '');

  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(args.report, JSON.stringify(entries, null, 2) + '\n');
  }
  return entries.every(wentWell) ? 0 : 1;
}

main().then(
  code => { process.exitCode = code; },
  error => {
    // a wrong path or a full disk is no bug of this tool, everything else is
    if (!(error instanceof UsageError) && !error.syscall) throw error;
    console.error(`deob: ${error.message}${error instanceof UsageError ? '\nTry "node deob.js --help".' : ''}`);
    process.exitCode = 2;
  },
);

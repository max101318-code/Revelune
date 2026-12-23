'use strict';
// Trace of a script: what it does to its host, in order, as plain data.
//
//   const { trace, traceIsolated } = require('./lib/verify/trace');
//   const t = trace(source, { host: 'roblox', calls: 2 });
//   const t = await traceIsolated(source, options);     in a process of its own, needed for protected scripts (see isolate.js)
//
// A trace is
//   { host, status, stopped, prologue, steps, seconds, missing, events }
//   status    'finished', 'error' (the main script died), 'waiting' (it is suspended, usually in an endless task.wait loop),
//             'stopped' (out of budget: the trace is a prefix of the real one), 'unreadable' (syntax error), 'failed' (nothing is known: the
//             process broke, or an original was cut off while its protection was still at work)
//   stopped   why the run was cut short anywhere, or ''
//   prologue  { events: number of events before the program began, which are not part of `events`, actions: those that change something };
//             null when nobody looked for its beginning (see `protected`) or it was not found
//   steps     function calls and loop iterations used
//   missing   { feature: count } of host features the script asked for that are only guessed
//   events    [{ kind, name, args: [text], where, result?, beyond? }]
//     kind    call, set, connect, print, warn, error, wait; return (values of the main script); read (asks the host something without
//             changing it); note (from the host itself)
//     where   '' for the main script, else the handler, callback or thread the event happened in
//     result  name the host gave the object that was created: "Frame#2"
//     beyond  true for what a thread does after it caught the error of LPH_CRASH(), where the VM of its original may spin (diff.js)
//
// First the main script runs to its end or first wait. Then `calls` rounds follow; each lets the sleeping threads go on and calls every
// signal handler and every function the script handed to a library. All of it happens in virtual time and is cut off by step counts, so a
// trace does not depend on the machine.
//
// `protected: true` says that the source is the original: the trace then begins with the first function of its program (start.js).
//
// `oneLine: true` is for a script that was recovered: it finds all its code in one line, as it did under the VM (Host.lineOf).
// `frameless: true` is for both sides of a comparison: names of functions and tracebacks are the same everywhere (Host.showsFrames).
//
// `world` changes the answers to questions the host can only guess (does this remote exist, is that value greater), to reach other branches:
// compare two scripts in the same world.
const { LuaSyntaxError } = require('../lang/parser');
const { createHost } = require('./hosts');
const { isolated } = require('./isolate');
const { LuaTable } = require('./exec');
const { StartMarker } = require('./start');

const DEFAULTS = { host: 'roblox', calls: 2, chunk: 'Script' };
const NOTHING = { status: 'failed', prologue: null, steps: 0, seconds: 0, missing: {}, events: [] };

function status(host) {
  const main = host.main;
  if (main.failed) return 'error';
  if (main.status === 'dead' && !main.cut) return 'finished';
  return main.cut ? 'stopped' : 'waiting';
}

/** Trace of a script that is run in this process. `prepare(host)` can look at the host before the run. */
function trace(source, options = {}, prepare) {
  const { host: kind, calls, chunk, protected: hidden, ...hostOptions } = { ...DEFAULTS, ...options };
  const started = Date.now();
  const host = createHost(kind, hostOptions);
  if (prepare) prepare(host);
  const marker = hidden ? new StartMarker(host) : null;
  if (marker) host.loading = true;
  else host.configure();
  let main;
  try {
    main = host.compile(source, chunk);
  } catch (e) {
    if (!(e instanceof LuaSyntaxError)) throw e;
    return { host: kind, status: 'unreadable', stopped: e.message, steps: 0, seconds: 0, missing: {}, events: [] };
  }
  host.run(main, [marker ? marker.argument : new LuaTable()]); // the same argument for both sides of a comparison
  if (calls > 0) host.drive(calls);
  if (marker && !host.prologue) {
    // no protection that is known: all of it is the program
    if (!host.stopped) return trace(source, { ...options, protected: false }, prepare);
    if (marker.hooked.length) return { ...NOTHING, host: kind, stopped: `${host.stopped} before its program began`, steps: host.used() };
  }
  return {
    host: kind,
    status: status(host),
    stopped: host.stopped || '',
    prologue: host.prologue,
    steps: host.used(),
    seconds: (Date.now() - started) / 1000,
    missing: Object.fromEntries(host.missing),
    events: host.events,
  };
}

/** trace() in a process of its own. `seconds` in the options limits the time. */
async function traceIsolated(source, options = {}) {
  const { seconds, memory, ...rest } = options;
  const limits = {};
  if (seconds) limits.seconds = seconds;
  if (memory) limits.memory = memory;
  const r = await isolated(__filename, 'trace', [source, rest], limits);
  return r.failed ? { ...NOTHING, host: options.host || DEFAULTS.host, stopped: r.failed } : r;
}

const QUIET = new Set(['read', 'note']);

/** One line of text per event. */
function format(e, { where = true } = {}) {
  const args = e.args.join(', ');
  const at = where && e.where ? `[${e.where}] ` : '';
  const result = e.result ? ` -> ${e.result}` : '';
  switch (e.kind) {
    case 'set': return `${at}${e.name} = ${args}`;
    case 'connect': return `${at}connect ${e.name}`;
    case 'print': case 'warn': case 'error': case 'return': return `${at}${e.kind}: ${args}`;
    case 'note': return `${at}-- ${e.name}`;
    case 'read': return `${at}(${e.name}(${args})${result})`;
    default: return `${at}${e.name}(${args})${result}`;
  }
}

module.exports = { trace, traceIsolated, format, QUIET };

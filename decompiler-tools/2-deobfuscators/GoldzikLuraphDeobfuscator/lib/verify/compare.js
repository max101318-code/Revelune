'use strict';
// Does a deobfuscated script behave like its original? Runs both in the same mock host and compares the traces.
//
//   const { compareSources } = require('./lib/verify/compare');
//   const { same, score, results } = await compareSources(original, output, { host: 'roblox', calls: 2, worlds: [0, 1] });
//
// `worlds`: variants of the guessed answers of the host (see trace.js). Every world is one comparison; the result is the worst of them.
// `processes`: 2 (default) runs both scripts at the same time, 1 one after the other.
// `readable`: text that shows what the script asks its host for (source.js), if `output` is not the best one for that.
const { parseSource } = require('../vm/source');
const { partsOf } = require('../vm/parts');
const { traceIsolated } = require('./trace');
const { diff } = require('./diff');
const { parallel } = require('./isolate');
const { KINDS } = require('./hosts');
const { readSource } = require('./source');
const { PROFILES } = require('../rt/profiles');

const DIALECT_OF_HOST = Object.fromEntries(Object.values(PROFILES).map(p => [p.name, p.dialect]));

/** The original as the loader reads it, for mistakes of the protector no host loads (vm/source.js), and the number of protected programs in it. */
function readOriginal(text) {
  try {
    const { source, ast } = parseSource(text);
    return { original: source, programs: partsOf({ source, ast, version: null }).filter(part => part.protected).length };
  } catch { // the run will tell
    return { original: text, programs: 1 };
  }
}

async function compareSources(file, output, options = {}) {
  const { worlds = [0], reads, processes = 2, readable = output, ...rest } = options;
  const results = [], { original, programs } = readOriginal(file);
  if (programs > 1) { // the trace of a protected script begins with its program, and here are several (start.js)
    const none = { status: 'failed', stopped: '', events: [], prologue: null, steps: 0, seconds: 0, missing: {} };
    const refused = { ...none, stopped: `it holds ${programs} protected programs, which can only be compared one by one` };
    const outcome = diff(refused, none);
    return { same: false, score: 0, results: worlds.map(world => ({ world, original: refused, output: none, ...outcome })) };
  }
  const { own, settings, hints, asksForFrames } = readSource(readable, DIALECT_OF_HOST[rest.host]);
  // only for scripts that need it: from v14.9 on the protection looks at names and tracebacks itself, also while the program runs
  const frameless = programs > 0 && Boolean(asksForFrames);
  for (const world of worlds) {
    const run = (source, hidden) => traceIsolated(source, { ...rest, own, settings, hints, world, protected: hidden, oneLine: !hidden && programs > 0, frameless });
    const [a, b] = await parallel([() => run(original, true), () => run(output, false)], processes);
    results.push({ world, original: a, output: b, ...diff(a, b, { reads }) });
  }
  return { same: results.every(r => r.same), score: Math.min(...results.map(r => r.score)), results };
}

/** Mock host for a host profile of the loader (vm/load.js). */
const hostOf = profile => (KINDS.includes(profile) ? profile : 'roblox');

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One line about the result of compareSources(): { kind: 'same' | 'different' | 'unknown', text } */
function verdict(result) {
  const failed = result.results.find(r => !r.ran);
  if (failed) return { kind: 'unknown', text: `not compared (${failed.notes.join('; ')})` };
  const actions = result.results.reduce((n, r) => n + r.matched, 0);
  const runs = result.results.length > 1 ? ` in ${result.results.length} runs` : '';
  const cut = result.results.some(r => r.original.stopped || r.output.stopped) ? ', as far as both ran' : '';
  if (result.same) {
    if (actions > 0) return { kind: 'same', text: `same (${plural(actions, 'action')}${runs}${cut})` };
    // an original whose program was seen to start and to end without doing anything is an empty script
    const empty = result.results.every(r => r.original.prologue && r.original.status === 'finished' && r.output.status === 'finished' && !cut);
    return empty ? { kind: 'same', text: 'same (the script does nothing)' } : { kind: 'unknown', text: `nothing to compare: neither of them does anything${cut}` };
  }
  const worst = result.results.find(r => !r.same);
  const { type, where, original, output } = worst.differences[0];
  const at = where ? `in ${where}: ` : '';
  const what = type === 'missing' ? `missing ${original}` : type === 'extra' ? `additional ${output}` : `${original} became ${output}`;
  const count = worst.missing + worst.extra + worst.changed;
  return { kind: 'different', text: `${plural(count, 'difference')} in ${plural(worst.matched + count, 'action')}, first: ${at}${what}` };
}

module.exports = { compareSources, verdict, hostOf };

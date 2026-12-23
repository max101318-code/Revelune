'use strict';
// --verify: the original and the result run in the same mock host, and what they do is compared.
const { compareSources, verdict, hostOf } = require('../verify/compare');
const { comment } = require('../lang/printer');

const WORLDS = [0, 1]; // two sets of answers for what the mock host has to guess; they reach different branches
const LIMITS = { time: 25, seconds: 150 }; // CPU seconds of the script, and until its process is stopped (other programs may be busy, too)
const SHOWN = 20; // differences in the report

/**
 * -> { kind: 'same' | 'different' | 'unknown', verdict, differences }; unknown: there was nothing to compare. date: that of the host in seconds
 * since 1970; an original whose key depends on it starts on no other day.
 */
async function compareBehaviour(original, output, profile, date) {
  const compared = await compareSources(original, output, { host: hostOf(profile), worlds: WORLDS, ...LIMITS, ...(date !== undefined && { epoch: date }) });
  const { kind, text } = verdict(compared);
  const differences = compared.results.flatMap(r => r.differences.map(d => ({ world: r.world, ...d })));
  return { kind, verdict: text.replace(/\s+/g, ' '), differences: differences.slice(0, SHOWN) };
}

/** Comment for the head of a result that does something else than its original. */
const warning = compared => `${comment(`WARNING: in a mock host this script does not do the same as the original: ${compared.verdict.slice(0, 300)}`)[0]}\n`;

module.exports = { compareBehaviour, warning };

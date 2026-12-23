'use strict';
/*
 * Runs a program and records what can be seen from outside: everything it prints and the error that ended it.
 *
 *   run(source, { profile, setup }) -> { out, error }      setup(rt): adds builtins to the runtime
 *   same(a, b), difference(a, b)
 */
const old = require('../../lib/rt/runtime');
const Runtime = old.Runtime || require('../../lib/rt/runtime').Runtime;

const STEPS = 3e6, MS = 3000;

function run(source, { profile = 'roblox', setup, ms = MS } = {}) {
  const rt = new Runtime(profile), out = [];
  rt.output = text => out.push(text);
  if (setup) setup(rt);
  rt.limit({ steps: STEPS, ms });
  let error = null;
  try {
    rt.load(source, '=script')();
  } catch (e) {
    error = describe(e, rt);
    if (error === null) throw e;
  }
  return { out: out.join(''), error };
}

// The text of a Lua error without its position, which the passes change; null for an error of the runtime itself.
function describe(e, rt) {
  if (e instanceof RangeError) return 'stack overflow';
  if (/Interrupt/.test(e.constructor.name) || /out of fuel|time limit/.test(e.message)) return 'endless';
  if (e.value === undefined && !('value' in e)) return null;
  return String(rt.R && rt.R.tostr ? rt.R.tostr(e.value) : e.value).replace(/^script:\d+: /, '');
}

// Names of variables occur in messages ("attempt to call local 'x'"), so only the kind of end is compared.
function same(a, b) {
  if (a.error === 'endless' || b.error === 'endless') return a.error === b.error;
  return a.out === b.out && (a.error === null) === (b.error === null);
}

function difference(a, b) {
  const x = a.out.split('\n'), y = b.out.split('\n');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return `line ${i + 1}: expected ${JSON.stringify(x[i])}, got ${JSON.stringify(y[i])} (errors: ${a.error} / ${b.error})`;
}

module.exports = { run, same, difference, Runtime };

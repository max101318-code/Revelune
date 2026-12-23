'use strict';
/*
 * Runs a Lua program in the runtime of the product and records what can be seen from outside.
 *
 *   execute(source, host, { steps, ms }) -> { out, error }    everything it prints and the text of the error that ended it, or null
 *   same(expected, actual), difference(expected, actual)
 *
 * Error texts are not compared: they contain positions and names of variables, which no protected script preserves.
 */
const rt = require('../../lib/rt/runtime');
const { Runtime, Interrupt } = rt.Runtime ? rt : require('../../lib/rt/runtime2');

const PROFILES = { luau: 'roblox', lua51: 'lua51', luajit: 'luajit', lua54: 'lua54', fivem: 'fivem' };

function execute(source, host, { steps = 5e6, ms = 60000 } = {}) {
  const runtime = new Runtime(PROFILES[host]), parts = [];
  runtime.output = text => { parts.push(text); };
  runtime.limit({ steps, ms });
  let error = null;
  try {
    runtime.load(source, '=script')();
  } catch (e) {
    if (Interrupt && e instanceof Interrupt) error = `interrupted: ${e.message}`;
    else if (e instanceof RangeError) error = 'stack overflow';
    else if ('value' in e) error = typeof e.value === 'string' ? e.value : 'an error value that is no string';
    else throw e;
  } finally {
    runtime.limit({});
  }
  return { out: parts.join(''), error };
}

const same = (a, b) => a.out === b.out && (a.error === null) === (b.error === null);

function difference(a, b) {
  const x = a.out.split('\n'), y = b.out.split('\n');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  const errors = [a, b].map(r => (r.error === null ? 'no error' : `error '${r.error}'`));
  if (i === x.length && i === y.length) return `same output, but ${errors[0]} was expected and there is ${errors[1]}`;
  const line = t => (t === undefined ? 'the end of the output' : JSON.stringify(t));
  return `line ${i + 1}: expected ${line(x[i])}, got ${line(y[i])}` + (errors[0] === errors[1] ? '' : ` (${errors[1]} instead of ${errors[0]})`);
}

module.exports = { execute, same, difference };

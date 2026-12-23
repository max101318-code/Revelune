'use strict';
// Runs Lua programs in lib/rt/runtime.js and records what they print. Shared by the tests of the IR and of the decompiler.
const { parse } = require('../lib/lang/parser');
const RT = require('../lib/rt/runtime');
const { Interrupt } = require('../lib/rt/value');
const interp = require('../lib/ir/interp');

const limits = { steps: 3e6 }; // loop iterations and calls of one run, the runtime counts them

function makeGlobals(out) {
  const g = RT.mkGlobals();
  const define = (name, f) => {
    f.lname = name;
    g[name] = f;
    if (g._ENVT) g._ENVT.set(name, f);
  };
  define('print', (...a) => { out.push(a.map(RT.tostr).join('\t')); return []; });
  return g;
}

// { out: printed text, error: text of an uncaught error or null }
function record(work) {
  const out = [], g = makeGlobals(out);
  let error = null;
  RT.R.fuel = limits.steps;
  try {
    work(g)();
  } catch (e) {
    if (e instanceof Interrupt) error = 'out of steps';
    else if (e instanceof RangeError) error = 'stack overflow';
    else if (e instanceof RT.LuaError) error = String(e.value);
    else throw e;
  } finally {
    RT.R.fuel = Infinity;
  }
  return { out: out.join('\n'), error };
}

const runAst = ast => record(g => RT.compile(ast, g));
const runSource = src => runAst(parse(src));
/** `start`: statements that run in front of the program */
function runProgram(program, start = '') {
  const ast = interp.toAst(program);
  ast.main.body.unshift(...parse(start).main.body);
  return runAst(ast);
}

const same = (a, b) => a.out === b.out && (a.error === null) === (b.error === null);

function firstDifference(a, b) {
  const x = a.out.split('\n'), y = b.out.split('\n');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return `line ${i + 1}: expected ${JSON.stringify(x[i])}, got ${JSON.stringify(y[i])}` + (a.error !== b.error ? ` (errors: ${a.error} / ${b.error})` : '');
}

/** Collects results of named checks and sets the exit code. */
class Suite {
  constructor(name) {
    this.name = name;
    this.passed = 0;
    this.failures = [];
    this.started = Date.now();
  }
  check(label, ok, detail = '') {
    if (ok) this.passed++;
    else this.failures.push(`${label}: ${detail}`);
    return ok;
  }
  // runs a function that throws on failure
  test(label, work) {
    try {
      work();
      this.passed++;
      return true;
    } catch (e) {
      this.failures.push(`${label}: ${(e.stack || String(e)).split('\n').slice(0, 5).join('\n    ')}`);
      return false;
    }
  }
  finish(show = 10) {
    for (const f of this.failures.slice(0, show)) console.log('FAIL ' + f);
    if (this.failures.length > show) console.log(`... and ${this.failures.length - show} more failures`);
    console.log(`${this.name}: ${this.passed} passed, ${this.failures.length} failed, ${((Date.now() - this.started) / 1000).toFixed(1)} s`);
    process.exitCode = this.failures.length ? 1 : 0;
  }
}

module.exports = { limits, runSource, runProgram, same, firstDifference, Suite };

'use strict';
// A bug in one step behind the evaluator costs that step and not the script (lib/dec/steps.js), and a bug that shows in one function costs that
// function. The bugs are made here: methods that throw.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { walk } = require('../lib/dec/scope');
const { inSteps, MAX_FUNCTIONS } = require('../lib/dec/steps');
const { improve, PASSES } = require('../lib/dec/idioms');
const { Protection } = require('../lib/dec/cleanup');
const { Assigner } = require('../lib/dec/names');
const { Namer } = require('../lib/dec/naming/infer');
const { Emitter } = require('../lib/dec/emit');
const { Explorer } = require('../lib/vm/pe/explore');
const { deobfuscate } = require('../lib/pipeline');
const { generate } = require('./vmgen');
const { Suite, runSource, same, firstDifference } = require('./harness');

const suite = new Suite('steps');
const fail = () => { throw new TypeError('made for the test'); };
const flat = ast => print(ast, { dialect: 'luau' }).replace(/\s+/g, ' ').trim();
const expect = (what, got, wanted) => { if (got !== wanted) throw new Error(`${what}: expected ${wanted}, got ${got}`); };

// ---- steps ---------------------------------------------------------------------------------------------------------------------------------

/** Empties every function in one step and marks the end of the script in another. Fails for the functions with these numbers when it is half done. */
function emptied(broken, { outside = false, onError } = {}) {
  const ast = parse('f(function() a() end) f(function() b() end) f(function() c() end) f(function() d() end) f(function() e() end)');
  const result = inSteps(ast.main, step => {
    const functions = [];
    walk(ast.main.body, { func: f => functions.push(f) });
    functions.forEach((f, i) => step('empty', () => {
      f.body.length = 0;
      if (broken.includes(i + 1)) fail();
    }, f));
    step('end', () => { ast.main.body.push(parse('done()').main.body[0]); });
    return outside ? fail() : 'finished';
  }, onError);
  return { text: flat(ast), result };
}

suite.test('a step that fails is left out for the function it failed on', () => {
  const errors = [], { text, result } = emptied([2, 4], { onError: e => errors.push(e.message) });
  expect('text', text, 'f(function() end) f(function() b() end) f(function() end) f(function() d() end) f(function() end) done()');
  expect('result', result, 'finished');
  expect('errors', errors.length, 2);
});
suite.test('a step that fails for many functions is left out for all', () => {
  const errors = [], { text } = emptied([1, 2, 3, 4, 5], { onError: e => errors.push(e) });
  expect('text', text, 'f(function() a() end) f(function() b() end) f(function() c() end) f(function() d() end) f(function() e() end) done()');
  expect('errors', errors.length, MAX_FUNCTIONS + 1);
});
suite.test('an error between the steps leaves the tree as it was', () => {
  const { text, result } = emptied([], { outside: true, onError: () => {} });
  expect('text', text, 'f(function() a() end) f(function() b() end) f(function() c() end) f(function() d() end) f(function() e() end)');
  expect('result', result, undefined);
});
suite.test('without onError nothing is hidden', () => {
  for (const work of [() => emptied([3]), () => broken(PASSES.Control, 'function', fail, () => improve(parse('print(1)'), { dialect: 'luau' }))]) {
    let error = null;
    try { work(); } catch (e) { error = e; }
    expect('error', error && error.message, 'made for the test');
  }
});

// ---- the whole way ---------------------------------------------------------------------------------------------------------------------------

/** Replaces a method while something runs. `replacement` gets the arguments, the method and its object. */
function broken({ prototype }, name, replacement, work) {
  const method = prototype[name];
  prototype[name] = function (...args) { return replacement(args, method, this); };
  try {
    return work();
  } finally {
    prototype[name] = method;
  }
}

const SOURCE = `
  local function add(first, second) return first + second end
  local function greet(name)
    if name == "x" then return "nobody" end
    return "hello " .. name
  end
  for i = 1, 3 do print(add(i, 2)) end
  print(greet("x")) print(greet("you"))`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-steps-')), file = path.join(folder, 'script.lua');
fs.writeFileSync(file, generate(SOURCE, { style: 'v14', seed: 3, host: 'luau' }), 'latin1');

/** The script has to do the same with the broken method, and the report has to tell what is missing. */
function survives(title, type, name, replacement, problem, isRight = () => true) {
  suite.test(title, () => {
    const { source, report } = broken(type, name, replacement, () => deobfuscate(file)), wanted = runSource(SOURCE), got = runSource(source);
    if (!same(wanted, got)) throw new Error(`${firstDifference(wanted, got)}\n${source}`);
    if (!problem.test(report.problem)) throw new Error(`problem: ${report.problem}`);
    expect('incomplete', report.incomplete, 1);
    expect('stack', /made for the test/.test(report.stack), true);
    expect('head of the text', source.includes(`-- There is a problem with this result: ${report.problem}\n`), true);
    expect('the other steps', isRight(source), true);
  });
}

try {
  suite.test('nothing is broken', () => {
    const { report } = deobfuscate(file);
    expect('problems', `${report.incomplete} ${report.problem} ${report.stack}`, '0 undefined undefined');
  });
  survives('names: one rule', Namer, 'variable', ([v], method, namer) => (v.role === 'num' ? fail() : method.call(namer, v)), /^a part of the choice of names was left out, internal error: made for the test \(test\/steps/,
    source => !/\bv\d/.test(source));
  survives('names: all of them', Assigner, 'choose', fail, /choice of names/, source => /\bv\d/.test(source));
  survives('idioms', PASSES.Control, 'function', ([f]) => { f.body.length = 0; fail(); }, /simplification/);
  survives('clean-up', Protection, 'exists', fail, /clean-up/);
  suite.test('a function that cannot be written is a gap', () => {
    const { source, report } = broken(Emitter, 'expr', ([e], method, emitter) => (e.t === 'str' && e.v === 'hello ' ? fail() : method.call(emitter, e)), () => deobfuscate(file));
    expect('functions', `${report.complete}/${report.functions}, ${report.incomplete} incomplete, ${report.failures.length} failure`, `${report.functions - 1}/${report.functions}, 1 incomplete, 1 failure`);
    const { out, error } = runSource(source);
    expect('output', out, '3\n4\n5');
    expect('gap', /devirtualizer: function \w+ could not be written/.test(error), true);
  });
  suite.test('a function that the evaluator cannot get through is a gap', () => {
    const { source, report } = broken(Explorer, 'drain', (args, method, explorer) => (explorer.fn.parent ? fail() : method.call(explorer)), () => deobfuscate(file));
    expect('functions', `${report.complete}/${report.functions}, ${report.incomplete} incomplete`, '1/3, 2 incomplete');
    expect('reasons', report.failures.filter(({ msg }) => /^internal error: made for the test \(test\/steps/.test(msg)).length, 2);
    expect('main function', /for \w+ = 1, 3 do\s+print\(/.test(source), true);
    expect('gap', /devirtualizer: not evaluated/.test(runSource(source).error), true);
  });
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
suite.finish();

'use strict';
/*
 * Interpreters of the family v1 - v12 (test/vmgen, style classic) through lib/vm/records: every program of the generator has to come back
 * complete and do the same as its source, for all ways to write the dispatch loop, the upvalues and the results.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { generate, plan } = require('./vmgen');
const { FEATURES } = require('./vmgen/classic');
const { programs } = require('./vmgen/programs');
const { load } = require('../lib/vm/load');
const { exportProgram } = require('../lib/vm/lift');
const records = require('../lib/vm/records');
const { deobfuscate } = require('../lib/pipeline');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

const suite = new Suite('classic interpreters'), file = path.join(os.tmpdir(), `classic-${process.pid}.lua`);
const HOST = 'luau';

function protect(source, seed, features = {}, host = HOST) {
  fs.writeFileSync(file, generate(source, { style: 'classic', host, seed, features }), 'latin1');
  return file;
}

function recovered(source, seed, features) {
  const loaded = load(protect(source, seed, features));
  if (!records.fits(loaded.main)) throw new Error('the interpreter is not recognised');
  const program = records.exportProgram(loaded);
  for (const f of Object.values(program.fns)) if (!f.complete) throw new Error(`${f.id}: ${f.failures[0].msg}`);
  return program;
}

function check(label, source, seed, features) {
  suite.test(label, () => {
    const wanted = runSource(source), got = runProgram(recovered(source, seed, features));
    if (!same(wanted, got)) throw new Error(firstDifference(wanted, got));
  });
}

// setfenv: functions of the bare program all start in the main chunk and take their environment from there, those of the written script do not
const NEEDS_TEXT = new Set(['environments']);

// a seed chooses the features of the interpreter; together these have every value of every feature, except those only OLDEST has
const SEEDS = [[1, 55], [14, 18]], OLDEST = [{ loop: 'inline', upvalues: 'proxy' }, { state: 'maker', registers: 'tracked' }];
suite.test('all features of the generator occur', () => {
  const plans = SEEDS.flat().map(seed => plan({ style: 'classic', host: HOST, seed }).features).concat(OLDEST);
  for (const [name, { values }] of Object.entries(FEATURES)) {
    for (const v of values) if (!plans.some(f => f[name] === v)) throw new Error(`no seed with ${name}: ${v}`);
  }
});

programs.forEach(({ name, source, hosts }, i) => {
  if (hosts && !hosts.includes(HOST)) return;
  for (const seed of SEEDS[i % 2]) {
    if (!NEEDS_TEXT.has(name)) check(`${name}, seed ${seed}`, source, seed);
    else {
      suite.test(`${name}, seed ${seed}`, () => {
        const { source: text, report } = deobfuscate(protect(source, seed)), wanted = runSource(source), got = runSource(text);
        if (report.incomplete) throw new Error(JSON.stringify(report.failures));
        if (!same(wanted, got)) throw new Error(firstDifference(wanted, got));
      });
    }
  }
});

// captured registers: the first inner function shares a variable with a loop, the second one an upvalue of its parent; both loops close
const CAPTURED = `
  local list, n = {}, 0
  for i = 1, 3 do
    local v = i * 10
    list[i] = function(d) v = v + d n = n + 1 return v, function() v = v - 1 n = n + 1 return v, n end end
  end
  local a, down = list[1](5)
  print(a, down()) print((list[1](1))) print((list[2](7))) print(down()) print(n)
  local function even(k) if k == 0 then return true end return (function() return not even(k - 1) end)() end
  print(even(4), even(3))`;
for (const dispatch of ['chain', 'binary', 'handlers']) {
  for (const upvalues of ['cells', 'proxy']) {
    for (const registers of ['plain', 'tracked']) check(`captured registers: ${dispatch}, ${upvalues}, ${registers}`, CAPTURED, 1, { dispatch, upvalues, registers });
  }
}

// v1 - v3: the dispatch loop stands in the VM function itself; v1: registers and position are variables of the maker
for (const name of ['closing', 'closures', 'functions', 'generic-for', 'main-varargs', 'queue-class', 'sieve']) {
  const { source } = programs.find(p => p.name === name);
  for (const features of OLDEST) check(`${name}, ${JSON.stringify(features)}`, source, 1, features);
}

suite.test('a script without a single jump is recognised', () => { recovered('print("hello")', 1, { dispatch: 'handlers' }); });

// 1.0 of Lua 5.4 has no form in the IR: that is one gap, wherever the interpreter has its handlers
for (const dispatch of ['chain', 'handlers']) {
  suite.test(`a gap stays in its function: ${dispatch}`, () => {
    const source = 'local function f() return 1.0 end local function g(x) return x + 1 end print(g(1)) print(f())';
    const { main, fns } = exportProgram(protect(source, 1, { dispatch }, 'lua54')), open = Object.values(fns).filter(f => !f.complete);
    if (Object.keys(fns).length !== 3 || open.length > 1 || open.some(f => f.id === main)) throw new Error(JSON.stringify(open.map(f => f.failures)));
  });
}

// the interpreters of v7 - v12 join the operands of one CONCAT from the left, the generator does it from the right
suite.test('a .. b .. c without parentheses', () => {
  const source = 'local a, b, c = f() print(a .. "-" .. b .. c, (a .. b) .. c)';
  const right = /local (\w+) = (\w+)\[(\w+)\]\s+for (\w+) = \3 - 1, (\w+), -1 do \1 = \2\[\4\] \.\. \1 end/, left = 'local $1 = $2[$5] for $4 = $5 + 1, $3 do $1 = $1 .. $2[$4] end';
  const text = generate(source, { style: 'classic', host: HOST, seed: 1, features: { minify: false } });
  if (!right.test(text)) throw new Error('the generator joins in another way now');
  for (const script of [text, text.replace(right, left)]) {
    fs.writeFileSync(file, script, 'latin1');
    const { source: got } = deobfuscate(file);
    if (!/\((\w+) \.\. "-" \.\. (\w+) \.\. (\w+), \(\1 \.\. \2\) \.\. \3\)/.test(got)) throw new Error(got);
  }
});

// a value that is being stored needs no temporary, only one that is still to be stored does
suite.test('no temporaries for simple assignments', () => {
  const text = JSON.stringify(exportProgram(protect('local a, b = f() a = a + b b = a * b a.x = b print(a, b)', 1)));
  if (/"t":"var"/.test(text)) throw new Error(text);
});

fs.rmSync(file, { force: true });
suite.finish();

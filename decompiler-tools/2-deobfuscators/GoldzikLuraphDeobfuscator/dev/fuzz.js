'use strict';
/*
 * node dev/fuzz.js <sample.lua | program.json>... [options]   looks for differences in made-up worlds, see lib/verify/fuzz.js
 *   (default)      every function: IR against decompiled text, i.e. errors of the decompiler and of the clean-up passes
 *   --script       the whole protected script against its IR, i.e. errors of the evaluator (--original <file> when a program.json is given)
 *   --fn F12,F13   only these functions
 *   --raw          the decompiler alone, without lib/dec/idioms.js and lib/dec/names.js
 *   --source       print the text of functions that differ
 *   --uncovered    list the branches no world has taken
 *   --show <n>     differences to describe per file (default 5)     --ms <n>  time per file (default 45000)     --seed <n>  first world
 *   --limit <s>    end after this time, whatever is being done (default 58)
 * A program.json comes from dev/dump.js --ir. Exit code 1 when something differs.
 */
const fs = require('fs');
const path = require('path');
const { fuzzFunctions, fuzzScript } = require('../lib/verify/fuzz');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const { renameLocals } = require('../lib/dec/names');
const { DIALECT_OF_HOST } = require('../lib/lang/dialects');
const { print } = require('../lib/lang/printer');
const IR = require('../lib/ir/ir');

const argv = process.argv.slice(2);
const flag = name => argv.includes('--' + name);
const option = (name, fallback) => (flag(name) ? argv[argv.indexOf('--' + name) + 1] : fallback);
const files = argv.filter((a, i) => !a.startsWith('--') && !['--fn', '--show', '--ms', '--seed', '--original', '--limit'].includes(argv[i - 1]));
require('./watchdog')(Number(option('limit', 58)));

function programOf(file) {
  if (file.endsWith('.json')) {
    const program = IR.deserialize(fs.readFileSync(file, 'utf8'));
    return { program, profile: DIALECT_OF_HOST[program.target] ? program.target : 'roblox' };
  }
  const loaded = require('../lib/vm/load').load(file);
  if (loaded.plain) return { program: null };
  return { program: require('../lib/vm/lift').exportProgram(loaded, { budgetMs: 40000 }), profile: loaded.profile || 'roblox' };
}

function toSource(program, profile) {
  const dialect = DIALECT_OF_HOST[profile] || 'luau', ast = decompile(program, { dialect });
  if (!flag('raw')) {
    improve(ast, { dialect, profile });
    renameLocals(ast, { target: profile });
  }
  return print(ast, { dialect });
}

const indent = (text, n) => text.split('\n').map(line => ' '.repeat(n) + line).join('\n');

function describe({ fn, mismatch: m }) {
  const short = text => (text.length > 400 ? text.slice(0, 400) + ' ...' : text);
  console.log(`  ${fn}, world ${m.seed}, event ${m.at}`);
  for (const event of m.before) console.log(`    before    ${short(event)}`);
  console.log(`    expected  ${short(m.expected)}\n    got       ${short(m.got)}`);
  if (flag('source') && m.source) console.log(indent(m.source.trimEnd(), 6));
}

/** Branches that were never entered although the block they belong to was. */
function uncovered(program, result) {
  const visit = (id, name, b) => {
    if (!result.entered.has(name) || b.term.t !== 'if') return;
    for (const arm of ['a', 'b']) {
      if (!result.entered.has(name + arm)) console.log(`    ${name}: never ${arm === 'a' ? 'true' : 'false'}: ${IR.show(b.term.c).slice(0, 160)}`);
      visit(id, name + arm, b.term[arm]);
    }
  };
  for (const [id, f] of Object.entries(program.fns)) {
    if (result.fn !== id && !flag('script')) continue;
    for (const [k, b] of Object.entries(f.blocks)) visit(id, `${id}/${k}`, b);
  }
}

let differences = 0;
for (const file of files) {
  const started = Date.now(), { program, profile } = programOf(file), name = path.basename(file);
  if (!program) { console.log(`${name}: no VM`); continue; }
  const options = { ms: Number(option('ms', 45000)), first: Number(option('seed', 1)) };
  if (flag('fn')) options.only = option('fn').split(',');
  const results = flag('script')
    ? [fuzzScript(program, fs.readFileSync(option('original', file), 'latin1'), options)]
    : fuzzFunctions(program, p => toSource(p, profile), options);
  const wrong = results.filter(r => r.mismatch);
  wrong.slice(0, Number(option('show', 5))).forEach(describe);
  if (flag('uncovered')) results.forEach(r => uncovered(program, r));
  const sum = key => results.reduce((n, r) => n + r[key], 0);
  const wanted = options.only || Object.keys(program.fns).filter(id => id !== String(program.main));
  console.log(`${name}: ${flag('script') ? 'whole script' : `${results.length} of ${wanted.length} functions`}, ${wrong.length} different, `
    + `${sum('covered')} of ${sum('blocks')} blocks entered in ${sum('seeds')} worlds, ${((Date.now() - started) / 1000).toFixed(1)} s`);
  differences += wrong.length;
}
process.exitCode = differences ? 1 : 0;

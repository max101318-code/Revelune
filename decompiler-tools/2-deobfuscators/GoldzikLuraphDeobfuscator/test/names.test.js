'use strict';
// Names of local variables: node test/names.test.js [part of a case name]
//   1. small scripts whose locals are renamed to v1, v2, ...: the pass has to find the names the author used
//   2. the same scripts with calls that lack arguments: "humanoid:ChangeState()" is a legal call, so no rule may count on what a call should have
//   3. random programs behave the same before and after renaming, and no name hides another one that is needed
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { renameLocals, separateNames, conflicts } = require('../lib/dec/names');
const { walk } = require('../lib/dec/scope');
const { blind } = require('./bench/names');
const { randomProgram } = require('./names/random');
const { run, same, difference } = require('./names/run');
const { problems } = require('./names/valid');
const CASES = require('./names/cases');

const PROGRAMS = 150;
let checks = 0;
const failures = [];

function check(ok, text) {
  checks++;
  if (!ok) failures.push(text);
}

const print = ast => printer.make({ name: b => b.name }).blk(ast.main.body);

/** Every local of the source must get its own name back, or one of the names listed for it in "other". */
function recovers({ name, source, target = 'roblox', other = {} }) {
  const ast = parse(source), original = blind(ast);
  renameLocals(ast, { target });
  check(!conflicts(ast.main).size, `${name}: a name hides another one`);
  const wrong = [];
  for (const [b, wanted] of original) {
    const accepted = other[wanted] || [wanted];
    if (![].concat(accepted).includes(b.name)) wrong.push(`${wanted} -> ${b.name}`);
  }
  check(!wrong.length, `${name}: ${wrong.join(', ')}\n${print(ast)}`);
}

/** Cuts the arguments of one call after the other. */
function acceptsMissingArguments({ name, source, target = 'roblox' }) {
  const callsIn = ast => {
    const found = [];
    walk(ast.main.body, { expr: e => { if (e.t === 'call' || e.t === 'method') found.push(e); } });
    return found;
  };
  callsIn(parse(source)).forEach(({ a }, i) => {
    for (let left = 0; left < Math.min(a.length, 3); left++) {
      const ast = parse(source);
      callsIn(ast)[i].a.length = left;
      blind(ast);
      let problem = '';
      try {
        renameLocals(ast, { target });
      } catch (error) {
        problem = error.stack.split('\n').slice(0, 5).join('\n');
      }
      check(!problem, `${name}: call ${i + 1} with ${left} of its arguments: ${problem}`);
    }
  });
}

function keepsBehaviour(seed) {
  const source = randomProgram(seed, { size: 40 }), ast = parse(source);
  blind(ast);
  renameLocals(ast, { target: seed % 2 ? 'roblox' : 'lua51' });
  check(!conflicts(ast.main).size, `program ${seed}: a name hides another one`);
  const [problem] = problems(ast.main);
  check(!problem, `program ${seed}: ${problem}`);
  const before = run(source), after = run(print(ast));
  check(same(before, after), `program ${seed}: ${difference(before, after)}`);
}

/** All variables get one of two names: each of them has to stay the same variable. */
function separates(seed) {
  const source = randomProgram(seed, { size: 40 }), ast = parse(source);
  let i = seed;
  for (const b of blind(ast).keys()) b.name = i++ % 2 ? 'a' : 'b';
  separateNames(ast);
  const before = run(source), after = run(print(ast));
  check(same(before, after), `program ${seed} with two names: ${difference(before, after)}`);
}

const [part] = process.argv.slice(2);
for (const c of CASES) {
  if (part && !c.name.includes(part)) continue;
  recovers(c);
  acceptsMissingArguments(c);
}
if (!part) {
  for (let seed = 1; seed <= PROGRAMS; seed++) keepsBehaviour(seed);
  for (let seed = 1; seed <= 40; seed++) separates(seed);
}
for (const text of failures) console.log('FAIL ' + text);
console.log(`names: ${checks - failures.length} of ${checks} checks passed`);
process.exitCode = failures.length ? 1 : 0;

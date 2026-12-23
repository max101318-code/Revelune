'use strict';
/*
 * Control flow of the decompiled source.
 *   1. SHAPES: these programs, compiled by test/minicompiler.js, have to come back statement by statement as they were written; only
 *      names and layout may differ. The result has to be the same when the control flow is flattened and when the VM tests the opposite.
 *   2. Random programs, compiled and obfuscated in many ways, print the same as before after decompiling and tidying up.
 */
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const { simplifyFn } = require('../lib/vm/simplify');
const { compile } = require('./minicompiler');
const { mess } = require('./mess');
const { generate } = require('./generator');
const { runSource, same, firstDifference, Suite } = require('./harness');
const SHAPES = require('./shapes');

const print = printer.print || (ast => printer.make({}).blk(ast.main.body));
const SEEDS = 60;
const FORMER_FAILURES = [34, 91, 143, 165, 189, 229, 545, 2568]; // seeds
const DIALECTS = ['luau', 'lua51', 'lua54', 'luajit', 'cfx'];
const FORMS = {
  plain: [], flattened: ['split', 'flatten', 'shuffle'], 'with opposite tests': ['complement', 'invert'], 'with decided tests left out': ['source', 'thread'],
  'with a copy of every test for every way to it': ['copyTests'], 'with ways around the tests they have answered': ['detour'],
};
const STYLE = { numfor: 'pre', genfor: 'gen', capture: 'ref', results: 'copy', bools: 'value', greater: 'swap' };

function toSource(program, dialect) {
  const ast = decompile(program, { dialect });
  improve(ast, { dialect });
  return print(ast, { dialect });
}

// The program with its locals called l1, l2, ... in the order of their declaration, printed always the same way.
function normalise(source) {
  const ast = parse(source), names = new Map();
  const visit = n => {
    if (Array.isArray(n)) { n.forEach(visit); return; }
    if (n === null || typeof n !== 'object') return;
    if (n.t === undefined && typeof n.name === 'string') {
      if (!names.has(n)) { names.set(n, n.name); n.name = `l${names.size}`; }
      return;
    }
    for (const key of Object.keys(n)) if (key !== 'free' && key !== 'parent') visit(n[key]);
  };
  visit(ast.main.body);
  return print(ast, { dialect: 'luau' }).replace(/\n\s*\n/g, '\n').trim();
}

const suite = new Suite('structure');

for (const [name, source] of Object.entries(SHAPES)) {
  suite.test(name, () => {
    const program = compile(source, { seed: 1, style: STYLE }), expected = normalise(source);
    for (const [how, passes] of Object.entries(FORMS)) {
      const got = normalise(toSource(mess(program, { seed: 1, passes }), 'luau'));
      if (got !== expected) throw new Error(`${how}: expected\n${expected}\n    got\n${got}`);
    }
  });
}

// The registers tell which assignments belong to one variable of the source, see lib/vm/registers.js.
suite.test('parameters that get another value', () => {
  const source = `
    local function find(list, first, text)
      first = first or 1
      text = string.lower(text)
      for i = first, #list do
        if list[i] == text then
          return i
        end
      end
    end
    print(find({ "a", "b" }, nil, "B"))
    print(find({ "a", "b" }, 2, "A"))`;
  const program = compile(source, { seed: 1, style: STYLE }), expected = normalise(source);
  for (const fn of Object.values(program.fns)) simplifyFn(fn, program, true);
  const got = normalise(toSource(program, 'luau'));
  if (got !== expected) throw new Error(`expected\n${expected}\n    got\n${got}`);
});

for (const seed of [...Array(SEEDS).keys(), ...FORMER_FAILURES]) {
  const source = generate(seed), expected = runSource(source), dialect = DIALECTS[seed % DIALECTS.length];
  const program = compile(source, { seed });
  const forms = [['plain', program], ['obfuscated', mess(program, { seed })], ['with a second copy', mess(program, { seed, passes: ['twice'] })],
    ['with copies of tests', mess(program, { seed, passes: ['copyTests', 'shuffle'] })],
    ['with ways around tests', mess(program, { seed, passes: ['detour', 'thread', 'shuffle'] })]];
  if (FORMER_FAILURES.includes(seed)) forms.push(['obfuscated without threads', mess(program, { seed, threads: false })]);
  for (const [how, p] of forms) {
    suite.test(`seed ${seed} ${how} ${dialect}`, () => {
      const got = runSource(toSource(p, dialect));
      if (!same(expected, got)) throw new Error(firstDifference(expected, got));
    });
  }
}

suite.finish();

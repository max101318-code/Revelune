'use strict';
// What a decompiled script must not show, and what must not get lost on the way: copies of constants, stores into literals, unused code.
const { E, S, T, block, fn, program } = require('../lib/ir/ir');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const printer = require('../lib/lang/printer');
const { compile } = require('./minicompiler');
const { runSource, same, firstDifference, Suite } = require('./harness');

const suite = new Suite('leftovers');
const print = printer.print || (ast => printer.make({}).blk(ast.main.body));

function decompiled(ir) {
  const ast = decompile(ir, { dialect: 'luau' });
  improve(ast, { dialect: 'luau' });
  return print(ast, { dialect: 'luau' });
}
const contains = (text, part) => { if (!text.includes(part)) throw new Error(`${JSON.stringify(part)} is missing in\n${text}`); };
const lacks = (text, part) => { if (text.includes(part)) throw new Error(`unexpected ${JSON.stringify(part)} in\n${text}`); };
const count = (text, part) => text.split(part).length - 1;

/** A Lua program goes through the test compiler and the decompiler: it has to behave the same, look(output) checks the text. */
function source(label, code, look) {
  suite.test(label, () => {
    const expected = runSource(code);
    for (let seed = 1; seed <= 6; seed++) {
      const out = decompiled(compile(code, { seed }));
      const got = runSource(out);
      if (!same(expected, got)) throw new Error(`seed ${seed}: ${firstDifference(expected, got)}\n${out}`);
      look(out);
    }
  });
}

/** A main function with one block of statements. */
function statements(label, stmts, look) {
  suite.test(label, () => look(decompiled(program('0', { 0: fn('0', { blocks: { 0: block(0, stmts, T.return([])) } }) }))));
}

// ---- tables and functions of the author stay, even when he never uses them ----
source('unused table with rows', `
  local rows = { { id = "a", name = "Root" }, { id = "b", name = "Fruit" } }
  print("done")`, out => {
  contains(out, '"Fruit"');
  lacks(out, '({})');
});
source('unused list', 'local list = {} list[1] = "one" list[2] = "two" print("done")', out => {
  contains(out, '"two"');
  lacks(out, '({})');
});
source('unused function', 'local function helper(x) return x * 2 end print("done")', out => contains(out, '* 2'));
source('empty table without a use', 'local t = {} print("done")', out => lacks(out, '{}'));

// ---- constants of the host ----
const vector = (...n) => E.call(E.global('Vector3.new'), n.map(E.num));
const field = (o, k) => E.index(o, E.str(k));
statements('copy of a constant in a register', [
  S.set(E.reg(0), E.global('workspace')),
  S.set(E.reg(1), vector(0, 1, 0)),
  S.setidx(E.reg(0), E.str('Gravity'), vector(0, 1, 0)),
], out => {
  if (count(out, 'Vector3.new') !== 1) throw new Error(`Vector3.new is not there once:\n${out}`);
});
statements('constant as argument of a method', [
  S.set(E.reg(0), field(E.global('game'), 'User')),
  S.set(E.reg(1), field(E.reg(0), 'Click')),
  S.set(E.reg(2), E.reg(0)),
  S.set(E.reg(3), vector()),
  S.mcall(1, E.call(E.reg(1), [E.reg(2), vector()])),
], out => contains(out, ':Click(Vector3.new())'));
statements('a real call stays', [
  S.mcall(1, E.call(E.global('Vector3.new'), [E.num(1)])),
  S.set(E.reg(0), E.res(1, 1)),
], out => contains(out, 'Vector3.new(1)'));

suite.finish();

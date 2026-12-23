'use strict';
// Table constructors come back from the stores a compiler makes of them, and only where nobody can notice the difference.
const printer = require('../lib/lang/printer');
const { decompile } = require('../lib/dec');
const { compile } = require('./minicompiler');
const { generate } = require('./generator');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

const print = printer.print || (ast => printer.make({}).blk(ast.main.body));

const suite = new Suite('constructors');
const STYLE = { lists: 'stores', results: 'copy', bools: 'value', capture: 'ref' };
const recover = (source, seed = 1, style = STYLE) => print(decompile(compile(source, { seed, style }), { dialect: 'luau' }), { dialect: 'luau' });
const squeeze = text => text.replace(/\s+/g, ' ').replace(/, \}/g, ' }').trim(); // however the printer breaks the lines

/** Checks the behaviour and that the text contains (or, with a leading '!', does not contain) every part. */
const check = (label, source, ...parts) => checkWith(STYLE, label, source, ...parts);

function checkWith(style, label, source, ...parts) {
  suite.test(label, () => {
    const text = recover(source, 1, style), expected = runSource(source), got = runSource(text);
    if (!same(expected, got)) throw new Error(`${firstDifference(expected, got)}\n${text}`);
    for (const part of parts) {
      const isWanted = part[0] !== '!';
      if (squeeze(text).includes(isWanted ? part : part.slice(1)) !== isWanted) throw new Error(`${isWanted ? 'missing' : 'unexpected'}: ${part}\n${text}`);
    }
  });
}

const SAY = 'local function say(x) print("say", x) return x end\n';

check('tables in a list', `
  local rows = { { x = 1, y = 2 }, { x = 3, y = 4 }, { x = 5, y = 6 } }
  for i, row in ipairs(rows) do print(i, row.x, row.y) end`,
'{ { x = 1, y = 2 }, { x = 3, y = 4 }, { x = 5, y = 6 } }');

check('fields between the items stay where they were', `${SAY}
  local t = { say(1), name = say("n"), say(2), size = 3, say(4) }
  print(#t, t[1], t[2], t[3], t.name, t.size)`,
'{ v1(1), name = v1("n"), v1(2), size = 3, v1(4) }');

check('a list of constants that was filled in another order', `
  local t = { 7 }
  t[4] = 1
  t[2] = "b"
  t[3] = true
  print(#t, t[1], t[2], t[3], t[4])`,
'{ 7, "b", true, 1 }');

check('places that are left out keep their numbers', `
  local t = { 7 }
  t[4] = 1
  t[2] = "b"
  print(t[1], t[2], t[3], t[4])`,
'[4] = 1');

check('a field that gets another value behind the constructor', `
  local t = { a = 1, b = {}, c = 2 }
  t.b = { 5, 6 }
  t.d = 3
  print(t.a, #t.b, t.c, t.d)`,
'{ a = 1, b = {}, c = 2 }', '.b = { 5, 6 }');

check('lists that are stored in several parts', `${SAY}
  local t = { say(1), say(2), 3, say(4), 5, say(6), "seven", say(8), say(9), 10, 11, say(12), last = true }
  print(#t, t[1], t[6], t[7], t[12], t.last)`,
'v1(4), 5, v1(6), "seven"', '!] =');

check('constants and variables between computed items', `${SAY}
  local a, b = say("a"), say("b")
  local t = { a, say(1), b, "c", say(2), a }
  print(#t, t[1], t[2], t[3], t[4], t[5], t[6], a, b)`,
'"c", ');

check('a variable that the next item changes is read before it', `
  local n = 0
  local function inc() n = n + 1 return n * 10 end
  local t = { n, inc(), n, inc(), n }
  print(t[1], t[2], t[3], t[4], t[5])`);

check('a call in the middle gives one value, at the end all', `
  local function two() return 1, 2 end
  local a, b, c = { two(), two() }, { two(), (two()) }, { x = 1, two(), y = 2, two() }
  print(#a, #b, #c, c.x, c.y)`);

check('nobody else may know the table', `
  local seen = {}
  local function look(x) print("look", #seen.t, seen.t[1], seen.t[2]) return x end
  local t = {}
  seen.t = t
  local a, b = look("a"), look("b")
  t[1] = a
  t[2] = b
  print(#t, t[1], t[2])`,
'[1] = ', '[2] = ');

check('a closure that knows the table', `
  local t = {}
  local function count() return #t end
  local a, b = count(), count()
  t[1] = a
  t[2] = b
  print(#t, t[1], t[2], count())`,
'[1] = ', '[2] = ');

check('a statement in between belongs to nobody', `${SAY}
  local t = {}
  local a = say(1)
  print("between")
  local b = say(2)
  t[1] = a
  t[2] = b
  print(#t)`);

suite.test('an open end that is stored by an instruction of its own', () => {
  const source = `${SAY}
    local function ends() return say(3), say(4) end
    local t = { say(1), say(2), ends() }
    print(#t, t[1], t[4], #{ "a", say(5), ... }, ends())`;
  const program = compile(source, { seed: 1, style: { ...STYLE, lists: 'apart' } });
  const text = print(decompile(program, { dialect: 'luau' }), { dialect: 'luau' }), expected = runSource(source), got = runSource(text);
  if (!same(expected, got)) throw new Error(`${firstDifference(expected, got)}\n${text}`);
  if (!/\{ v1\(1\), v1\(2\), v\d+\(\) \}/.test(text) || !/#\{ "a", v1\(5\), \.\.\. \}/.test(text)) throw new Error(`no constructor:\n${text}`);
});

// The items of a list are numbered from 1 and stored last, whatever keys the fields have (Lua 5.1 manual, 2.5.7; the compiler's order).
suite.test('keys that could be positions of the list', () => {
  const text = recover(`${SAY}
    local k = say(2)
    local t = { [1] = "one", say("first"), say("second") }
    local u = { [k] = "k", say("first"), say("second") }
    local v = { say("first"), [k] = "k", say("second") }
    print(t[1], t[2], u[1], u[2], v[1], v[2], #t, #u, #v)`);
  const got = runSource(text).out.split('\n').pop();
  if (got !== 'first\tsecond\tfirst\tsecond\tfirst\tsecond\t2\t2\t2') throw new Error(`${got}\n${text}`);
});

check('functions of a table with a name stay outside', `
  local M = {}
  function M.hello() return "hello" end
  function M.twice(x) return x * 2 end
  M[1] = "a"
  M[2] = "b"
  print(M.hello(), M.twice(4), M[1], M[2], #M)`,
'.hello = function()', '[1] = "a"');

check('functions in a list', `
  local steps = { function() return "a" end, function() return "b" end, name = "steps", function() return "c" end }
  for i, f in ipairs(steps) do print(i, f(), steps.name) end`,
'name = "steps"', '!] =');

check('lists in lists in calls', `${SAY}
  local function count(t) return #t end
  print(count({ { say(1), { say(2), { say(3), say(4) } } }, { a = { say(5), say(6) }, say(7) }, say(8) }))`,
'!] =');

// VMs for Luau make the table of a list with its size
const SIZED = { ...STYLE, tables: 'sized', lists: 'group' };
checkWith(SIZED, 'a table that is made with the size of its list', `${SAY}
  local function two() return say(1), say(2) end
  local t, u = { say("a"), "b", two() }, { say("c"), { say("d"), "e" } }
  print(#t, t[1], t[4], #u, u[2][1])`,
'{ v1("a"), "b", (function() return v1(1), v1(2) end)() }', '{ v1("c"), { v1("d"), "e" } }', '!table.');
checkWith(SIZED, 'table.create of the source stays', `${SAY}
  local squares = table.create(4)
  for i = 1, 4 do squares[i] = i * i end
  local names = table.create(2, "none")
  names[1] = say("first")
  print(#squares, squares[4], names[1], names[2])`,
'= table.create(4)', '= table.create(2, "none")');

// random programs in the style that the VM leaves behind
for (const tables of ['plain', 'sized']) suite.test(`random programs, ${tables} tables`, () => {
  for (let seed = 1; seed <= (tables === 'sized' ? 40 : 150); seed++) {
    const source = generate(seed, 40), program = compile(source, { seed, style: { lists: tables === 'sized' && seed % 2 ? 'group' : 'stores', tables } });
    const expected = runSource(source), before = runProgram(program);
    if (!same(expected, before)) throw new Error(`seed ${seed}: the test compiler is wrong: ${firstDifference(expected, before)}`);
    const text = print(decompile(program, { dialect: 'luau' }), { dialect: 'luau' }), got = runSource(text);
    if (!same(expected, got)) throw new Error(`seed ${seed}: ${firstDifference(expected, got)}`);
  }
});

suite.finish();

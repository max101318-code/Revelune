'use strict';
// Shapes of the evaluator's output that the test compiler does not make, written as Program IR by hand: the decompiled source has to
// behave like the IR and look the way a person would write it.
const { E, S, T } = require('../lib/ir/ir');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const printer = require('../lib/lang/printer');
const { runProgram, runSource, same, firstDifference, Suite } = require('./harness');

const r = i => E.reg(i), g = name => E.global(name), str = s => E.str(s), num = n => E.num(n);
const goto = to => ({ stmts: [], term: T.goto(to) });
const main = blocks => ({
  main: 'main', target: 'luau', notes: [],
  fns: { main: { id: 'main', parent: null, nparams: 0, vararg: true, nups: 0, entry: '0', complete: true, failures: [], kind: 'user',
    blocks: Object.fromEntries(blocks.map(([stmts, term], i) => [String(i), { id: String(i), pc: i, stmts, term }])) } },
});

const suite = new Suite('residue');
function expect(label, program, wanted) {
  suite.test(label, () => {
    const expected = runProgram(program);
    const ast = decompile(program, { dialect: 'luau' });
    improve(ast, { dialect: 'luau' });
    let next = 0;
    const names = new Map();
    const text = printer.make({ name: b => names.get(b) || (names.set(b, 'v' + ++next), names.get(b)) }).blk(ast.main.body);
    const result = runSource(text);
    if (!same(expected, result)) throw new Error(`${firstDifference(expected, result)}\n${text}`);
    if (wanted !== undefined && text.trim() !== wanted.trim()) throw new Error(`expected\n${wanted}\n    got\n${text}`);
  });
}

// the register holds the object first and what was found in it afterwards
expect('x = f(); if x then x = g(x) end', main([
  [[S.mcall('1', E.call(g('tostring'), [str('ab')])), S.set(r(5), E.res('1', 1))], T.if(r(5), goto('1'), goto('2'))],
  [[S.set(r(4), r(5)), S.mcall('2', E.call(g('string.rep'), [r(4), num(2)])), S.set(r(5), E.res('2', 1))], T.goto('2')],
  [[S.call(E.call(g('print'), [r(5)]))], T.return([])],
]), `
local v1 = tostring("ab")
print(v1 and string.rep(v1, 2))`);

// (a and b) or (c and d) or e: the result of `a and b` moves to the register of the outer `or`, where it is tested again, and to another one
const result = (id, text, register) => [S.mcall(id, E.call(g('tostring'), [text])), S.set(r(register), E.res(id, 1))];
expect('print(((a == "b" and f(..)) or (a == "a" and f(..)) or f(..)) == a)', main([
  [[...result('1', str('a'), 1), S.set(r(3), E.bin('==', r(1), str('b')))], T.if(r(3), goto('1'), goto('2'))],
  [result('2', str('b'), 3), T.if(r(3), goto('3'), goto('2'))],
  [[S.set(r(4), E.bin('==', r(1), str('a')))], T.if(r(4), goto('4'), goto('5'))],
  [[S.set(r(4), r(3))], T.goto('6')],
  [result('3', str('c'), 4), T.goto('6')],
  [result('4', str('d'), 2), T.goto('8')],
  [[], T.if(r(4), goto('7'), goto('5'))],
  [[S.set(r(2), r(4))], T.goto('8')],
  [[S.set(r(2), E.bin('==', r(2), r(1))), S.call(E.call(g('print'), [r(2)]))], T.return([])],
]), `
local v1 = tostring("a")
print(((v1 == "b" and tostring("b")) or (v1 == "a" and tostring("c")) or tostring("d")) == v1)`);

// v15 puts the result of `a and b` into the register of b when nothing needs b any more: it keeps its value or gets that of a
const kept = (yes, no) => main([
  [[S.mcall('1', E.call(g('string.len'), [str('ab')])), S.set(r(1), E.res('1', 1)), S.mcall('2', E.call(g('tostring'), [str('b')])), S.set(r(2), E.res('2', 1)),
    S.set(r(3), E.bin('~=', r(1), num(2)))], T.if(r(3), goto(yes), goto(no))],
  [[S.set(r(2), r(3))], T.goto('2')],
  [[], T.if(r(2), goto('4'), goto('3'))],
  [[S.set(r(2), str('none'))], T.goto('4')],
  [[S.call(E.call(g('print'), [r(2)]))], T.return([])],
]);
expect('print(a ~= 2 and b or "none") in the register of b', kept('2', '1'), `
local v1 = string.len("ab")
local v2 = tostring("b")
print(v1 ~= 2 and v2 or "none")`);
expect('print(a ~= 2 or b) in the register of b', kept('1', '2'), `
local v1 = string.len("ab")
local v2 = tostring("b")
print(v1 ~= 2 or v2 or "none")`);

// both registers hold the captured variable, and the branch reads it instead of one of them
{
  const program = main([[[
    S.mcall('1', E.call(g('string.len'), [str('ab')])), S.set(r(1), E.res('1', 1)),
    S.set(r(2), E.closure('F1', [{ kind: 'reg', r: 1 }])), S.call(E.call(r(2), [])), S.set(r(1), E.bool(false)), S.call(E.call(r(2), [])),
  ], T.return([])]]);
  const blocks = [
    [[S.set(r(3), E.up(1)), S.set(r(4), E.up(1))], T.if(r(3), goto('1'), goto('2'))],
    [[S.mcall('3', E.call(g('tostring'), [str('b')])), S.set(r(4), E.res('3', 1))], T.goto('2')],
    [[S.call(E.call(g('print'), [r(4)]))], T.return([])],
  ];
  program.fns.F1 = { ...main(blocks).fns.main, id: 'F1', parent: 'main', nups: 1, vararg: false };
  expect('x = up; if up then x = b end', program, `
local v1 = string.len("ab")

local function v2()
	print(v1 and tostring("b"))
end

v2()
v1 = false
v2()`);
}

// the VM reads the captured variable behind the value, which only matters if computing the value can change it
{
  const program = main([[[
    S.mcall('1', E.call(g('table.pack'), [])), S.set(r(1), E.res('1', 1)), S.set(r(2), E.closure('F1', [{ kind: 'reg', r: 1 }])),
    S.call(E.call(g('type'), [r(2)])), S.set(r(1), E.table([])), S.call(E.call(g('type'), [r(2)])),
  ], T.return([])]]);
  const field = (o, ...names) => names.reduce((e, name) => E.index(e, str(name)), o);
  program.fns.F1 = { ...main([[[
    S.set(r(1), field(g('Enum'), 'Material', 'Neon')), S.setidx(E.up(1), str('Material'), r(1)),
    S.set(r(1), field(g('settings'), 'Theme', 'Font')), S.setidx(E.up(1), str('Font'), r(1)),
  ], T.return([])]]).fns.main, id: 'F1', parent: 'main', nups: 1, vararg: false };
  expect('a constant of the engine goes into a field of a captured variable at once', program, `
local v1 = table.pack()

local function v2()
	v1.Material = Enum.Material.Neon
	local v3 = settings.Theme.Font
	v1.Font = v3
end

type(v2)
v1 = {}
type(v2)`);
}

// v15 sets constants of a loop again in front of every step, and other values between the start of the iterator and the loop
expect('for ... in with assignments around its start', main([
  [[S.mcall('1', E.call(g('table.pack'), [num(3), num(5)])), S.set(r(1), E.res('1', 1)), S.set(r(2), E.bool(true)), S.mcall('2', E.call(g('ipairs'), [r(1)])),
    S.set(r(3), num(0)), S.geninit('g0', [E.res('2', 1), E.res('2', 2), E.res('2', 3)])], T.goto('1')],
  [[S.set(r(2), E.bool(true)), S.gennext('g0', '3')], T.if(E.bin('~=', E.res('3', 1), E.nil()), { stmts: [S.set(r(4), E.res('3', 2))], term: T.goto('2') }, goto('4'))],
  [[S.set(r(3), E.bin('+', r(3), r(4)))], T.if(E.bin('<', num(4), r(4)), goto('3'), goto('1'))],
  [[S.set(r(2), E.bool(false))], T.goto('4')],
  [[S.call(E.call(g('print'), [r(2), r(3)]))], T.return([])],
]), `
local v1 = table.pack(3, 5)
local v2 = 0
local v3 = true

for v4, v5 in ipairs(v1) do
	v2 += v5
	if v5 > 4 then
		v3 = false
		break
	end
end

print(v3, v2)`);

// v15.1 has a copy of the step in front of the loop and one at its end, and sets the key of the body behind each of them
const copiedStep = (body, behind) => {
  const step = (id, key) => T.if(E.bin('~=', E.res(id, 1), E.nil()), { stmts: [...body(id), ...key], term: T.goto('1') }, goto('2'));
  return main([
    [[S.mcall('1', E.call(g('table.pack'), [num(3), num(5), num(8)])), S.set(r(1), E.res('1', 1)), S.set(r(2), num(1)), S.mcall('2', E.call(g('ipairs'), [r(1)])),
      S.geninit('g0', [E.res('2', 1), E.res('2', 2), E.res('2', 3)]), S.gennext('g0', '3')], step('3', [S.set(r(2), num(574431325))])],
    [[S.call(E.call(g('print'), [r(4), r(2)])), S.set(r(3), E.bin('+', r(2), num(7))), S.gennext('g0', '4')], step('4', [S.set(r(2), r(3))])],
    [[S.call(E.call(g('print'), [behind]))], T.return([])],
  ]);
};
expect('for ... in with another key behind each copy of its step', copiedStep(id => [S.set(r(4), E.res(id, 2))], str('end')), `
local v1 = table.pack(3, 5, 8)
local v2 = 574431325
for v3, v4 in ipairs(v1) do
	print(v4, v2)
	v2 += 7
end

print("end")`);
expect('for ... in with the start of its body behind each copy of its step', copiedStep(id => [S.set(r(4), E.bin('*', E.res(id, 2), num(2)))], str('end')), `
local v1 = table.pack(3, 5, 8)
local v2 = 574431325
for v3, v4 in ipairs(v1) do
	print(v4 * 2, v2)
	v2 += 7
end

print("end")`);
expect('the value behind a step is read behind the loop', copiedStep(id => [S.set(r(4), E.res(id, 2))], r(2)));

// the VM makes a list of the results of g() for f(a, g()), puts a in front of it and passes on the values
const packed = (id, moved) => ({ ...E.table([...(moved ? [{ k: null, v: E.nil() }] : []), { k: str('n'), v: moved ? E.bin('+', E.taillen(E.mres(id)), num(1)) : E.taillen(E.mres(id)) }, { k: null, v: E.mres(id) }]), packed: true });
expect('f(a, g()) with a list of the VM', main([
  [[
    S.mcall('1', E.call(g('string.byte'), [str('abc'), num(1), num(3)])),
    S.set(r(3), packed('1', false)),
    S.setidx(r(3), str('n'), E.bin('+', E.taillen(E.mres('1')), num(1))),
    S.set(r(3), packed('1', true)),
    S.setidx(r(3), num(1), str('x')),
    S.call(E.call(g('print'), [str('x'), E.mres('1')])),
  ], T.return([])],
]), 'print("x", string.byte("abc", 1, 3))');
expect('a list of the VM that the program reads', main([
  [[
    S.mcall('1', E.call(g('string.byte'), [str('abc'), num(1), num(3)])),
    S.set(r(3), packed('1', false)),
    S.set(r(4), r(3)),
    S.setidx(r(3), num(2), str('second')),
    S.call(E.call(g('print'), [E.index(r(4), str('n')), E.index(r(4), num(2)), E.index(r(4), num(3))])),
  ], T.return([])],
]));

expect('a constant of the host at the end of a list is one value', main([
  [[
    S.set(r(1), E.table([])), S.setidx(r(1), num(1), str('a')), S.setidx(r(1), num(2), E.call(g('string.rep'), [str('b'), num(2)])),
    S.call(E.call(g('print'), [E.un('#', r(1)), E.index(r(1), num(2))])),
  ], T.return([])],
]), `
local v1 = { "a", string.rep("b", 2) }
print(#v1, v1[2])`);

// the register for the function to call is filled before the loop, and again at the end of the body
expect('a function that every round of the loop reads again', main([
  [[S.set(r(1), num(0)), S.set(r(2), g('print'))], T.goto('1')],
  [[S.call(E.call(r(2), [r(1)])), S.set(r(1), E.bin('+', r(1), num(1)))], T.if(E.bin('<', r(1), num(3)), goto('2'), goto('3'))],
  [[S.set(r(2), g('print'))], T.goto('1')],
  [[S.call(E.call(g('print'), [str('end')]))], T.return([])],
]), `
local v1 = 0
repeat
	print(v1)
	v1 += 1
until not (v1 < 3)
print("end")`);

suite.finish();

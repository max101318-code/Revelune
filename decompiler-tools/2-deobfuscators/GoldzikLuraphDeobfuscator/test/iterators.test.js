'use strict';
// Generic loops that the VM runs with ordinary calls of the iterator are written as `for ... in` again.
const { E, S, T, block, fn, program } = require('../lib/ir/ir');
const { decompile } = require('../lib/dec');
const printer = require('../lib/lang/printer');
const { compile } = require('./minicompiler');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

const suite = new Suite('iterators');
const print = ast => printer.print(ast, { dialect: 'luajit' });
const squeeze = text => text.replace(/\s+/g, ' ');

/** The program behaves the same after the way through the test compiler, and its text has every part (none of those behind '!'). */
function check(label, source, ...parts) {
  suite.test(label, () => {
    const expected = runSource(source);
    for (let seed = 1; seed <= 12; seed++) {
      const text = print(decompile(compile(source, { seed, style: { genfor: 'calls' } }), { dialect: 'luajit' })), got = runSource(text);
      if (!same(expected, got)) throw new Error(`seed ${seed}: ${firstDifference(expected, got)}\n${text}`);
      for (const part of parts) {
        const isWanted = part[0] !== '!';
        if (squeeze(text).includes(isWanted ? part : part.slice(1)) !== isWanted) throw new Error(`seed ${seed}: ${isWanted ? 'missing' : 'unexpected'}: ${part}\n${text}`);
      }
    }
  });
}

check('pairs', `
  local n = 0
  for k, v in pairs({ a = 1, b = 2, c = 3 }) do n = n + v end
  print(n)`,
'in pairs({', '!while');

check('ipairs in a loop over pairs', `
  local rows = { { 1, 2 }, { 3 }, {} }
  for i, row in ipairs(rows) do
    for j, x in ipairs(row) do print(i, j, x) end
    print(#row)
  end`,
'!while');

check('a loop that is left with break and with return', `
  local function find(t, x)
    for i, v in ipairs(t) do
      if v == x then return i end
      if v == "stop" then print("stopped") break end
    end
    return "nothing"
  end
  print(find({ 5, 6, 7 }, 7), find({ 5, "stop", 7 }, 7), find({}, 1))`,
'in ipairs(', '!while');

check('the body does what it likes with its variables', `
  for i, v in ipairs({ 10, 20, 30 }) do
    i = i * 2
    v = v + i
    print(i, v)
  end`,
'in ipairs({', '!while');

check('closures keep the variables of their round', `
  local list = {}
  for i, v in ipairs({ "a", "b", "c" }) do list[#list + 1] = function() v = v .. i return v end end
  for _, f in ipairs(list) do print(f(), f()) end`,
'!while');

check('an iterator with its state', `
  local function step(max, i) if i < max then return i + 1 end end
  for i in step, 3, 0 do print(i) end`,
'!while');

// the variable for the next call is the first value of the round itself
const shared = (body, after) => `
  local f, s, k = ipairs({ 10, 20, 30 })
  while true do
    local v
    k, v = f(s, k)
    if not k then break end
    ${body}
  end
  ${after}`;
check('one variable for the call and for the body', shared('if v == 20 then print("twenty", k) end print(v)', 'print("end")'), 'in ipairs({', '!while');
check('one variable that is needed behind the loop', shared('if v == 20 then break end', 'print(k)'), '! in ');
check('one variable that the body changes', shared('print(k, v) k = k + 1', 'print("end")'), '! in ');
check('one variable that closures share', shared('_G[v] = function() return k end', 'print(_G[10](), _G[20]())'), '! in ');

// ---- loops the author wrote with the same calls stay as they are ----

const run = (label, blocks, look) => suite.test(label, () => look(squeeze(print(decompile(program('0', { 0: fn('0', { blocks }) }), { dialect: 'luajit' })))));

// i = 1; repeat i = f(t, i); if not i then break end; print(i) until false, where `false` ends the loop as well
run('a search that goes on where the last one stopped', {
  0: block(0, [S.set(E.reg(1), E.num(1)), S.set(E.reg(3), E.global('text'))], T.goto(1)),
  1: block(1, [S.mcall(1, E.call(E.global('find'), [E.reg(3), E.reg(1)]))], T.if(E.res(1, 1), { stmts: [], term: T.goto(2) }, { stmts: [], term: T.goto(3) })),
  2: block(2, [S.set(E.reg(1), E.res(1, 1)), S.call(E.call(E.global('print'), [E.res(1, 1)]))], T.goto(1)),
  3: block(3, [], T.return([])),
}, text => { if (/ in /.test(text)) throw new Error(text); });

// a round that keeps the control variable: no `for` does that
run('a step that is repeated with the old value', {
  0: block(0, [S.mcall(1, E.call(E.global('pairs'), [E.global('t')])), S.set(E.reg(1), E.res(1, 1)), S.set(E.reg(2), E.res(1, 2)), S.set(E.reg(3), E.res(1, 3))], T.goto(1)),
  1: block(1, [S.mcall(2, E.call(E.reg(1), [E.reg(2), E.reg(3)]))], T.if(E.res(2, 1), { stmts: [], term: T.goto(2) }, { stmts: [], term: T.goto(4) })),
  2: block(2, [], T.if(E.call(E.global('again'), [E.res(2, 1)]), { stmts: [], term: T.goto(1) }, { stmts: [], term: T.goto(3) })),
  3: block(3, [S.set(E.reg(3), E.res(2, 1))], T.goto(1)),
  4: block(4, [], T.return([])),
}, text => { if (/ in /.test(text)) throw new Error(text); });

// ---- a loop with two steps in every round is no `for`; Luau can loop over a table, which is no function to call ----

function twoSteps(label, dialect, header, part) {
  const show = x => S.call(E.call(E.global('print'), [x]));
  const test = (id, body) => T.if(E.bin('~=', E.res(id, 1), E.nil()), { stmts: [], term: T.goto(body) }, { stmts: [], term: T.goto(4) });
  const ir = program('0', {
    0: fn('0', {
      blocks: {
        0: block(0, [S.set(E.reg(1), E.table([10, 20, 30].map(x => ({ k: null, v: E.num(x) })))), ...header], T.goto(1)),
        1: block(1, [S.gennext(0, 'a')], test('a', 2)),
        2: block(2, [show(E.res('a', 2)), S.gennext(0, 'b')], test('b', 3)),
        3: block(3, [show(E.str('second')), show(E.res('b', 2))], T.goto(1)),
        4: block(4, [show(E.str('end'))], T.return([])),
      },
    }),
  });
  suite.test(label, () => {
    const text = printer.print(decompile(ir, { dialect }), { dialect }), expected = runProgram(ir), got = runSource(text);
    if (expected.error || !same(expected, got)) throw new Error(`${firstDifference(expected, got)}\n${text}`);
    if (!squeeze(text).includes(part)) throw new Error(`missing: ${part}\n${text}`);
  });
}
twoSteps('steps over a table', 'luau', [S.geninit(0, [E.reg(1), E.nil(), E.nil()])], '= iterate(');
const PAIRS = [S.mcall('p', E.call(E.global('pairs'), [E.reg(1)])), S.geninit(0, [1, 2, 3].map(i => E.res('p', i)))];
twoSteps('steps of pairs in Luau', 'luau', PAIRS, '{ pairs(');
twoSteps('steps of pairs in Lua 5.1', 'lua51', PAIRS, '{ pairs(');

// ---- TFORLOOP of Lua 5.1: what the loop keeps in registers are no variables of the source ----

const { simplifyFn } = require('../lib/vm/simplify');
const r = E.reg, name = (i, v) => S.set(r(i), E.global(v)), result = (i, id, n) => S.set(r(i), E.res(id, n));
const forLoop = (label, ...body) => {
  const f = fn('0', {
    blocks: {
      0: block(0, [name(0, 'pairs'), name(1, 'list'), S.mcall('a', E.call(r(0), [r(1)])), result(0, 'a', 1), result(1, 'a', 2), result(2, 'a', 3)], T.goto(1)),
      1: block(1, [S.mcall('b', E.call(r(0), [r(1), r(2)])), result(3, 'b', 1), result(4, 'b', 2)],
        T.if(E.bin('~=', r(3), E.nil()), { stmts: [S.set(r(2), r(3))], term: T.goto(2) }, { stmts: [], term: T.goto(3) })),
      2: block(2, body, T.goto(1)),
      3: block(3, [], T.return([])),
    },
  });
  simplifyFn(f);
  run(label, f.blocks, text => { if (!/^for \S+(, \S+)? in pairs\(list\) do print\(\S+\) end/.test(text)) throw new Error(text); });
};
forLoop('registers of a loop, second variable used once', name(5, 'print'), S.set(r(6), r(4)), S.call(E.call(r(5), [r(6)])));
forLoop('registers of a loop, second variable not used', name(5, 'print'), S.set(r(6), E.str('hi')), S.call(E.call(r(5), [r(6)])));


// Values that stay in registers of the source's variables are copied there in the header.
const named = s => ({ ...s, named: true });
const rounds = (start, ...header) => [
  block(0, [name(1, 'list'), named(S.set(r(2), E.nil())), ...start], T.goto(1)),
  block(1, [S.mcall('b', E.call(E.global('next'), [r(1), r(2)])), result(3, 'b', 1), ...header],
    T.if(E.bin('~=', r(3), E.nil()), { stmts: [named(S.set(r(2), r(3)))], term: T.goto(2) }, { stmts: [], term: T.goto(3) })),
];
run('a value with a variable of its own', {
  ...rounds([], named(result(4, 'b', 2))),
  2: block(2, [S.call(E.call(E.global('print'), [r(3), r(4)]))], T.goto(1)),
  3: block(3, [], T.return([])),
}, text => { if (!/^for (\w+), (\w+) in next, list(, nil)? do print\(\1, \2\) end/.test(text)) throw new Error(text); });

// The evaluator knows that there is no key before the first round, so it writes the first step apart from the others.
const apart = (after, look) => {
  const step = (id, control, stmts = []) => [...stmts, S.mcall(id, E.call(E.global('next'), [r(1), control]))];
  const test = id => T.if(E.res(id, 1), { stmts: [named(S.set(r(4), E.res(id, 2))), S.set(r(2), E.res(id, 1))], term: T.goto(2) }, { stmts: [], term: T.goto(3) });
  return [{
    0: block(0, step('a', E.nil(), [name(1, 'list')]), test('a')),
    2: block(2, step('b', r(2), [S.call(E.call(E.global('print'), [r(4)]))]), test('b')),
    3: block(3, [S.call(E.call(E.global('print'), [after]))], T.return([])),
  }, look];
};
run('a first step without a key', ...apart(E.str('end'), text => { if (!/^for (\w+), (\w+) in next, list(, nil)? do print\(\2\) end print\("end"\)/.test(text)) throw new Error(text); }));
run('a key that is needed behind the loop', ...apart(r(2), text => { if (/ in next/.test(text)) throw new Error(text); }));

run('the call gets its arguments in registers of their own', {
  0: block(0, [name(0, 'pairs'), name(1, 'list'), S.mcall('a', E.call(r(0), [r(1)])), ...[1, 2, 3].map(i => named(result(i - 1, 'a', i)))], T.goto(1)),
  1: block(1, [S.set(r(5), r(0)), S.set(r(6), r(1)), S.set(r(7), r(2)), S.mcall('b', E.call(r(5), [r(6), r(7)])), result(5, 'b', 1), named(result(3, 'b', 2)), named(S.set(r(2), r(5)))],
    T.if(E.bin('~=', r(2), E.nil()), { stmts: [], term: T.goto(2) }, { stmts: [], term: T.goto(3) })),
  2: block(2, [S.call(E.call(E.global('print'), [r(2), r(3)]))], T.goto(1)),
  3: block(3, [], T.return([])),
}, text => { if (!/^for (\w+), (\w+) in pairs\(list\) do print\(\1, \2\) end/.test(text)) throw new Error(text); });

// local v while true do local k k, v = next(list, c) ... functions[k] = function() return v end ... end: all functions return the last value
suite.test('closures that share one variable', () => {
  const blocks = {
    ...rounds([S.set(r(4), E.num(0))], result(4, 'b', 2)),
    2: block(2, [S.setidx(E.global('functions'), r(3), E.closure('1', [{ kind: 'reg', r: 4 }]))], T.goto(1)),
    3: block(3, [], T.return([])),
  };
  const ir = program('0', { 0: fn('0', { blocks }), 1: fn('1', { parent: '0', nups: 1, blocks: { 0: block(0, [], T.return([E.up(1)])) } }) });
  const text = squeeze(print(decompile(ir, { dialect: 'luajit' })));
  if (/ in next/.test(text)) throw new Error(text);
});

suite.finish();

'use strict';
// Functions the author kept out of the virtual machine (LPH_NO_VIRTUALIZE) are in the interpreter as ordinary source. They have to come back as
// they were written, with the variables of the program in place of the interpreter's upvalue lists and cells.
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const RT = require('../lib/rt/runtime');
const { exportProgram } = require('../lib/vm/lift');
const { validate, serialize, deserialize } = require('../lib/ir/ir');
const { decompile } = require('../lib/dec');
const { runSource, runProgram, Suite } = require('./harness');

// Instructions of the main function: { opcode, a, b }. Captured variables are { registers, index }, copied values stand in the list as they are.
const machine = (native, program) => `
  local NATIVES = { ${native} }
  local CODE = { ${program.map(i => `{ ${i.map(x => JSON.stringify(x)).join(', ')} }`).join(', ')} }
  local function maker(code)
    return function(...)
      local R, pc = {}, 1
      while true do
        local ins = code[pc]
        local op = ins[1]
        if op < 3 then
          if op == 1 then R[ins[2]] = ins[3] else R[ins[2]] = getfenv()[ins[3]] end
        elseif op == 3 then
          R[ins[2]] = NATIVES[1]({ [0] = R[1], { R, 2 }, R[3] })
        elseif op == 4 then
          R[ins[2]](R[ins[2] + 1], R[ins[2] + 2], R[ins[2] + 3])
        elseif op == 6 then
          R[ins[2]] = Vector2.new(0, -35)
        else
          return
        end
        pc = pc + 1
      end
    end
  end
  return maker(CODE)`;

const NATIVE = `function(ups)
  local show, count, factor = ups[0], ups[1], ups[2]
  return function(first, ...)
    local total = 0
    for i = 1, select("#", ...) do
      local v = (select(i, ...))
      if v and v > count[1][count[2]] or not v and first then total = total + (v or first) end
    end
    count[1][count[2]] = count[1][count[2]] + 1
    local function scaled() return total * factor end
    if factor == 1 then return end
    show(scaled(), count[1][count[2]], bit32.band(total, 7))
  end
end`;
const PROGRAM = [
  [2, 1, 'print'], [1, 2, 10], [1, 3, 2], [3, 4], // local count, factor = 10, 2; local f = function ...
  [1, 5, 5], [1, 6, 20], [1, 7, false], [4, 4], [4, 4],
  [2, 8, 'print'], [2, 9, 'type'], [1, 10, 'end'], [5],
];

const suite = new Suite('native');
const load = source => {
  const globals = RT.mkGlobals();
  return exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
};
const EXPECTED = '50\t11\t1\n50\t12\t1';

suite.test('the whole chain', () => {
  const program = load(machine(NATIVE, PROGRAM)), natives = Object.values(program.fns).filter(f => f.tree);
  if (natives.length !== 1) throw new Error(`${natives.length} functions kept their source`);
  const problems = validate(program);
  if (problems.length) throw new Error(problems.join('; '));
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body);
  for (const [label, r] of [['program', runProgram(program)], ['after JSON', runProgram(deserialize(serialize(program)))], ['source', runSource(text)]]) {
    if (r.error || r.out !== EXPECTED) throw new Error(`${label}: ${r.error || JSON.stringify(r.out)}\n${text}`);
  }
  // conditions keep the form the author gave them, and nothing of the interpreter is left
  if (!/if \(?v\d+ and v\d+ > v\d+\)? or \(?not v\d+ and a\d+\)? then/.test(text) || /\[1\]|\[2\]/.test(text)) throw new Error(text);
});

// Lua 5.2 and later have the environment in an upvalue: the interpreter keeps it in a cell of its own, { [1] = { environment }, [3] = 1 }.
// With a proxy in place of { environment } the table itself is empty.
const CELLS = {
  'globals behind a cell of the interpreter': '{ { getfenv() }, false, 1 }',
  'globals behind a cell with a proxy': '{ setmetatable({}, { __index = function() return getfenv() end }), false, 1 }',
};
for (const [title, cell] of Object.entries(CELLS)) suite.test(title, () => {
  const native = `function(ups)
    local count = ups[1]
    return function(first, second)
      CELL[1][CELL[3]].total = first + second
      CELL[1][CELL[3]].print(CELL[1][CELL[3]].total, count[1][count[2]])
    end
  end`;
  const program = load(`local CELL = ${cell}` + machine(native, PROGRAM.slice(0, 8).concat([[5]])));
  if (Object.values(program.fns).filter(f => f.tree).length !== 1) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(text);
  if (r.error || r.out !== '25\t10') throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
  if (!/^\s*total = \w+ \+ \w+$/m.test(text) || !/^\s*print\(total, \w+\)$/m.test(text)) throw new Error(text);
});

suite.test('a captured variable that holds a constant of the engine', () => {
  const native = `function(ups)
    local show, offset = ups[0], ups[2]
    return function(first) show(first + offset.Y) end
  end`;
  const program = load(machine(native, [[2, 1, 'print'], [1, 2, 10], [6, 3], [3, 4], [1, 5, 5], [4, 4], [5]]));
  if (Object.values(program.fns).filter(f => f.tree).length !== 1) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body);
  if (!/^\s*print\((\w+) \+ Vector2\.new\(0, -35\)\.Y\)$/m.test(text)) throw new Error(text);
});

// `local v = list[i] i = i + 1` at the start of an endless loop is how an interpreter loads its instructions, too.
const WALK = 'local i = 1 while true do local v = list[i] i = i + 1 if not v then break end show(v * 2) end';
const LISTS = {
  'of its own': `return function(first) local list = { first, 7, false } ${WALK} end`,
  'behind another declaration': `return function(first) local list = { first, 7, false } ${WALK.replace('local v', 'local twice = nil local v')} end`,
  'that it captures': `local list = ups[2] return function() ${WALK} end`,
  'that it is given': `return function(first, list) ${WALK} end`,
};
// compared with as many numbers as an interpreter has instructions
const LEXER = WALK.replace('show(', `${Array.from({ length: 20 }, (_, k) => `if v == ${k + 40} then show("${k}") end`).join(' ')} show(`);
for (const title of ['of its own', 'that it captures', 'that it is given']) LISTS[`${title}, as a lexer does,`] = LISTS[title].replace(WALK, LEXER);
for (const [title, body] of Object.entries(LISTS)) suite.test(`a walk through a list ${title} is no interpreter`, () => {
  const native = `function(ups) local show = ups[0] ${body} end`;
  const program = load(machine(native, [[2, 1, 'print'], [1, 2, 10], [2, 3, 'items'], [3, 4], [1, 5, 5], [2, 6, 'items'], [4, 4], [5]]));
  if (Object.values(program.fns).filter(f => f.tree).length !== 1) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(`items = { 5, 7, false } ${text}`);
  if (r.error || r.out !== '10\n14') throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
});

suite.test('a place of the interpreter that is still empty is not nil', () => {
  const native = `function(ups)
    return function(first) LATER.show(first) end
  end`;
  const program = load('local LATER = {}' + machine(native, [[2, 1, 'print'], [3, 4], [1, 5, 5], [4, 4], [5]]));
  if (Object.values(program.fns).some(f => f.tree)) throw new Error('the function was kept with a call of nil');
});

suite.test('a function that needs more of the interpreter is evaluated', () => {
  const helper = NATIVE.replace('local show', 'local list = {} local show').replace('local total = 0', 'local total = 0 list[1] = first');
  const program = load(machine(helper, PROGRAM.slice(0, 4).concat([[5]])));
  if (Object.values(program.fns).some(f => f.tree)) throw new Error('the list of the interpreter was lost');
});

// v13: the function has an interpreter with a single instruction around it, which calls it in place
const IN_PLACE = body => `function(ups)
  local CODE = { { 7 } }
  return function(...)
    local R, pc = {}, 1
    while true do
      local ins = CODE[pc]
      local op = ins[1]
      pc = pc + 1
      do return (function(regs, up, ...) ${body} end)(R, ups, ...) end
    end
  end
end`;
const BODY = `local first, second, third = ...
  local total = 0
  for _, v in pairs({ second, third }) do if v and v > up[1][1][up[1][2]] or not v and first then total = total + (v or first) end end
  up[1][1][up[1][2]] = up[1][1][up[1][2]] + 1
  up[0](total * up[2], up[1][1][up[1][2]], bit32.band(total, 7))`;

// A variable that is assigned after a function has captured it, as in `old = hookmetamethod(game, "__index", function(self, key) ... return
// old(self, key) end)`: the function has to see the value that is assigned later.
const SHARED = {
  'assigned once, after the function was made': [`
    local function hook(f) hooked = f return function(x) return "old " .. x end end
    local old = nil
    old = hook(function(x) if x > 5 then return old(x) end return "new " .. x end)
    show(hooked(1), hooked(7))`, 'new 1\told 7'],
  'assigned by the function': [`
    local count = first
    local function bump() count = count + 1 return count end
    bump()
    show(bump(), count)`, '7\t7'],
  'one for every round of a loop': [`
    local list = {}
    for i = 1, 3 do
      local last = nil
      list[i] = function(x) last = last + x return last end
      last = i * 10
    end
    show(list[1](1), list[2](1), list[1](1))`, '11\t21\t12'],
  'shared by two functions': [`
    local value = first
    local function get() return value end
    local function set(x) value = x end
    set(9)
    show(get(), value)`, '9\t9'],
};
const FORMS = {
  'in the interpreter': body => `function(ups) local show = ups[0] return function(first) ${body} end end`,
  // the protector wraps statements of the interpreter in blocks at random
  'called in place': body => IN_PLACE(`local first = ... ${body.replace(/\bshow\(/, 'up[0](')}`).replace('pc = pc + 1', 'do pc = pc + 1 end'),
};
for (const [form, native] of Object.entries(FORMS)) for (const [title, [body, expected]] of Object.entries(SHARED)) suite.test(`a variable ${title}, ${form}`, () => {
  const program = load(machine(native(body), PROGRAM.slice(0, 8).concat([[5]])));
  if (Object.values(program.fns).filter(f => f.tree).length !== 1) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(text);
  if (r.error || r.out !== expected) throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
});

suite.test('a function with an interpreter of its own', () => {
  const program = load(machine(IN_PLACE(BODY), PROGRAM)), [native, ...others] = Object.values(program.fns).filter(f => f.tree);
  if (!native || others.length) throw new Error('the function did not keep its source');
  if (native.tree.params.length !== 3 || native.tree.va) throw new Error('parameters');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(text);
  if (r.error || r.out !== EXPECTED) throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
});

suite.test('an instruction that uses the registers is evaluated', () => {
  const program = load(machine(IN_PLACE('regs[1] = ... return regs[1]'), PROGRAM));
  if (Object.values(program.fns).some(f => f.tree)) throw new Error('the registers of the interpreter were lost');
});

// v15 compiles such functions first: keys run through them, arguments and constructor items are collected by helpers of the interpreter
const HELPERS = `
  local T = {
    [8] = bit32.bxor, [60] = bit32.band, [71] = bit32.bor, [82] = table.unpack, [103] = table.pack, [23] = table.move,
    wrap = function(T, x) x %= 4294967296 if x ~= x then return 0 end return x - x % 1 end,
    times = function(T, a, b)
      local band = T[60]
      local low, high = band(b, 65535), (b - b % 65536) / 65536
      return band(band(a * low, 4294967295) + band(a * high, 65535) * 65536, 4294967295)
    end,
    all = function(T, list) return T[82](list, 1, list.n) end,
    fill = function(T, t, n, ...) local list = T[103](...) T[23](list, 1, list.n, n + 1, t) end,
  }`;
const COMPILED = `function(ups)
  local show, count = ups[0], ups[1]
  return function(first, ...)
    local key = T[8](135623784, 0)
    local copy, each, list = key, nil, nil
    key = T:wrap(T:times(69228956, copy) + T:times(4156509384, (T[71](copy, 493037554))))
    copy = first
    local names, unused = {}, T[8](key, 5)
    key = T:wrap(key - 214111027)
    T:fill(names, 0, "a", "b", copy, ...)
    each, list = ipairs, T[103](names)
    for i, v in each(T:all(list)) do
      local inner
      inner, unused = show, T[8](key, 77)
      key = T[8](key, 12345)
      if i == 2 then key = T[8](key, 12345) continue end
      local shown
      shown, list = i * 2, T[103](v)
      inner(shown, T:all(list))
      key = T:wrap(T[8](key, 12345))
    end
    count[1][count[2]] += #names
    show(count[1][count[2]])
  end
end`;
suite.test('keys and helpers of the interpreter', () => {
  const program = load(HELPERS + machine(COMPILED, PROGRAM.slice(0, 4).concat([[1, 5, 5], [1, 6, 20], [1, 7, 30], [4, 4], [4, 4], [5]])));
  const [f] = Object.values(program.fns).filter(x => x.tree);
  if (!f) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(text);
  const wanted = '2\ta\n6\t5\n8\t20\n10\t30\n15\n2\ta\n6\t5\n8\t20\n10\t30\n20';
  if (r.error || r.out !== wanted) throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
  if (/bit32|pack|\d{4}/.test(text)) throw new Error('code of the interpreter is left:\n' + text);
  if (!/\{ "a", "b", \w+, \.\.\. \}/.test(text) || !/in \w+\(\w+\) do/.test(text)) throw new Error(text);
});
suite.test('items of a list that call what the statement in front of them assigns', () => {
  const native = `function(ups)
    local show = ups[0]
    return function(first)
      local key = T[8](135623784, 0)
      local list, make = first, first
      list, make = {}, tostring
      T:fill(list, 0, make(first), make(7))
      show(list[1], list[2])
    end
  end`;
  const program = load(HELPERS + machine(native, PROGRAM.slice(0, 5).concat([[4, 4], [5]])));
  if (Object.values(program.fns).filter(f => f.tree).length !== 1) throw new Error('the function did not keep its source');
  const text = printer.make({}).blk(decompile(program, { dialect: 'luau' }).main.body), r = runSource(text);
  if (r.error || r.out !== '5\t7') throw new Error(`${r.error || JSON.stringify(r.out)}\n${text}`);
});
suite.finish();

'use strict';
// Small interpreters whose instructions are records, `CODE[pc] = { [3] = opcode, a = .., b = .., c = .. }`, as in v13 (see handlers.test.js for others).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('../lib/lang/parser');
const RT = require('../lib/rt/runtime');
const { load } = require('../lib/vm/load');
const { isInterpreter } = require('../lib/vm/pe/analyse');
const { World } = require('../lib/vm/pe/world');
const { exportProgram } = require('../lib/vm/lift');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const { print } = require('../lib/lang/printer');
const show = require('../lib/vm/show');
const { Suite } = require('./harness');

/**
 * Source of an interpreter with its program.
 *   handlers  name -> Lua code: R registers, ins the instruction with the operands ins.a, ins.b, ins.c, pc that of the next instruction,
 *             LISTS the upvalue lists of all closures, so that captured registers can be closed
 *   protos    list of programs, the last one is the main function; an instruction is [name of the handler, a, b, c]
 *   fetch     code that reads the instruction and its opcode into ins and op; NONE is a variable that never gets a value
 */
const FETCH = 'local ins = CODE[pc] local op = ins[3] pc = pc + 1';
function interpreter(handlers, protos, fetch = FETCH) {
  const names = Object.keys(handlers), value = x => (x === undefined ? 0 : typeof x === 'string' ? JSON.stringify(x) : String(x));
  const record = ([name, ...operands]) => `{ [3] = ${names.indexOf(name)}, ${operands.map((x, i) => `${'abc'[i]} = ${value(x)}`).join(', ')} }`;
  const cases = names.map((n, i) => `${i ? 'elseif' : 'if'} op == ${i} then ${handlers[n]}`).join('\n');
  return `
    local P, wrap, yield, insert = {}, coroutine.wrap, coroutine.yield, table.insert
    local maker, NONE
    maker = function(proto, ups)
      local CODE, LISTS = proto, setmetatable({}, { __mode = "v" })
      return function(...)
        local R, pc, top = {}, 1, 0
        while 868 do
          ${fetch}
          ${cases} end
        end
      end
    end
    ${protos.map((p, i) => `P[${i + 1}] = { ${p.map(record).join(', ')} }`).join('\n')}
    return maker(P[${protos.length}], {})`;
}

/** Statements of all functions, main first, in the order of the graph. */
function evaluate(source) {
  const globals = RT.mkGlobals();
  return statements({ main: RT.compile(parse(source), globals)()[0], globals });
}
function statements({ main, globals }) {
  const world = new World({ main, globals }, { totalMs: 5000, fnMs: 5000, lenient: false }).run();
  const lines = [];
  for (const f of world.fns) {
    if (!f.complete) throw new Error(`${f.id} is incomplete: ${f.error || [...f.graph.failed.values()].join(', ')}`);
    for (const n of f.graph.order) lines.push(...show.node(n).split('\n').slice(1).map(l => l.trim()).filter(l => !l.startsWith('->')));
  }
  return lines;
}

const suite = new Suite('records');
const HANDLERS = {
  global: 'R[ins.a] = getfenv()[ins.b]',
  setglobal: 'getfenv()[ins.b] = R[ins.a]',
  constant: 'R[ins.a] = ins.b',
  call: 'R[ins.a](R[ins.b])',
  give: 'do return R[ins.a] end',
  // an operand nobody uses tells that this is another instruction
  move: 'if ins.c == 182 then pc = pc - 1 CODE[pc] = { [3] = 2, a = ins.a - 79, b = ins.b - 79 } else R[ins.a] = R[ins.b] end',
  count: `local first, last, step = R[ins.a], R[ins.a + 1], R[ins.a + 2]
    R[ins.a] = wrap(function() for i = first, last, step do yield(true, i) end end) pc = ins.b`,
  counted: 'local more, i = R[ins.a]() if more then R[ins.a + 3] = i pc = ins.b end',
  each: `local driver = wrap(function(...) yield() for k, v in ... do yield(true, { k, v }) end end)
    driver(R[ins.a], R[ins.a + 1], R[ins.a + 2]) R[ins.a] = driver pc = ins.b`,
  next: 'local more, values = R[ins.a]() if more then for i = 1, ins.c do R[ins.a + i] = values[i] end pc = ins.b end',
  closure: 'local cells = { [0] = { R, ins.c } } insert(LISTS, cells) R[ins.a] = maker(P[ins.b], cells)',
  upvalue: 'local cell = ups[ins.b] R[ins.a] = cell[1][cell[2]]',
  close: `do local lists, regs, from, boxes = LISTS, R, ins.a, {}
    for _, cells in next, lists do for _, cell in next, cells do
      if cell[1] == regs and cell[2] >= from then
        local r = cell[2] if not boxes[r] then boxes[r] = { regs[r] } end cell[1] = boxes[r] cell[2] = 1
      end
    end end end`,
};
// v13.2.1 flattens the source of its interpreter: locals begin with a variable that is always nil, the opcode is read in the middle of a state machine,
// or even the instruction
const DEEP_FETCH = `local ins, op = NONE, NONE
  for s = 0, 2 do if s <= 0 then ins = CODE[pc] else if s ~= 1 then op = ins[3] else pc = pc + 1 end end end`;
const FLAT_FETCH = `local ins = CODE[pc] local op, state = NONE, 0
  while state <= 2 do
    if state <= 0 then pc = pc + 1 state = 2 elseif state <= 1 then state = 3 else op = ins[3] state = 1 end
  end`;
HANDLERS.closeFlat = HANDLERS.close.replace('= LISTS, R, ins.a, {}', '= NONE, NONE, NONE, {} for s = 0, 1 do if s <= 0 then regs = R from = ins.a else lists = LISTS end end');
HANDLERS.closeAny = `if #LISTS > 0 then ${HANDLERS.close} end`;
HANDLERS.nothing = 'R[ins.a] = NONE';
// v13.6 hides constants behind metamethods, and calls with an open list go through a helper that splits lists that are too long for unpack
HANDLERS.callAll = `do local n = select("#", ...) + setmetatable({}, { __pow = function(x, y) return y end }) ^ 1
  if n > 7997 then return R[ins.a](1, 2, 3) end return R[ins.a](...) end`;
const check = (label, wanted, protos, fetch) => suite.test(label, () => {
  const got = evaluate(interpreter(HANDLERS, protos, fetch)).join('; ');
  if (got !== wanted) throw new Error(`expected ${wanted}\n    got      ${got}`);
});
const expect = (label, wanted, ...protos) => check(label, wanted, protos);

expect('an instruction replaces itself by another one', 'r1 = 5; r2 = 5; return 5',
  [['move', 80, 84, 182], ['move', 2, 1], ['give', 2]]);

expect('a numeric loop in a coroutine',
  'r1 = 1; r2 = 10; r3 = 1; g0_i = 0; g0_i = (g0_i + 1); if (g0_i <= 10); r4 = g0_i; else; return 10; r5 = print; R8_0 = print(r4)',
  [['constant', 1, 1], ['constant', 2, 10], ['constant', 3, 1], ['count', 1, 7], ['global', 5, 'print'], ['call', 5, 4], ['counted', 1, 5], ['give', 2]]);

expect('range and direction of a numeric loop are only known when it runs', [
  'r1 = first; r2 = last; r3 = step; g0_l = r2; g0_n = r3; g0_i = (r1 - g0_n); t4_0 = r1',
  'if (g0_n > 0); g0_i = (g0_i + g0_n); if (g0_i <= g0_l); r4 = g0_i; else; else; g0_i = (g0_i + g0_n); if (g0_i >= g0_l); r4 = g0_i; else; return r2',
].join('; '),
[['global', 1, 'first'], ['global', 2, 'last'], ['global', 3, 'step'], ['count', 1, 5], ['counted', 1, 5], ['give', 2]]);

// the drivers wait in registers: the one of the inner loop must not get the name of the outer one
expect('generic loops in coroutines, one inside of the other', [
  'r1 = next; r2 = list; geng0 = iter(next, r2, nil)',
  'R4_0 = next geng0; if (R4_0.1 ~= nil); r2 = R4_0.1; r3 = R4_0.2; else; return r2',
  'r5 = next; r6 = r3; geng1 = iter(next, r6, nil)',
  'R9_0 = next geng1; if (R9_0.1 ~= nil); r6 = R9_0.1; else',
].join('; '),
[['global', 1, 'next'], ['global', 2, 'list'], ['each', 1, 8], ['global', 5, 'next'], ['move', 6, 3], ['each', 5, 7], ['next', 5, 7, 1], ['next', 1, 4, 2], ['give', 2]]);

expect('closing walks over the upvalue lists of all closures', 'r1 = config; r2 = F1[r1]; close r1; return r2; r1 = up1; return r1',
  [['upvalue', 1, 0], ['give', 1]],
  [['global', 1, 'config'], ['closure', 2, 1, 1], ['close', 1], ['give', 2]]);

expect('nothing is closed when the function has made no closure', 'r1 = config; return r1', [['global', 1, 'config'], ['closeAny', 1], ['give', 1]]);
expect('a guard in front of closing', 'r1 = config; r2 = F1[r1]; close r1; return r2; r1 = up1; return r1',
  [['upvalue', 1, 0], ['give', 1]],
  [['global', 1, 'config'], ['closure', 2, 1, 1], ['closeAny', 1], ['give', 2]]);

expect('a global whose key is no name', 'r1 = print; getfenv()[35998] = print; r2 = getfenv()[35998]; r3 = getfenv()["not a name"]; return r2',
  [['global', 1, 'print'], ['setglobal', 1, 35998], ['global', 2, 35998], ['global', 3, 'not a name'], ['give', 2]]);

HANDLERS.field = 'R[ins.a] = R[ins.b][ins.c]';
HANDLERS.callTwo = 'R[ins.a] = R[ins.a](R[ins.b], R[ins.c])';
const repeated = count => [['global', 1, 'string'], ['field', 1, 1, 'rep'], ['constant', 2, ' '], ['constant', 3, count], ['callTwo', 1, 2, 3], ['give', 1]];
expect('a short text is computed', 'r1 = string; r1 = string.rep; r2 = " "; r3 = 3; r1 = "   "; return "   "', repeated(3));
expect('a long text stays the call that makes it', 'r1 = string; r1 = string.rep; r2 = " "; r3 = 16777215; R5_0 = string.rep(" ", 16777215); r1 = R5_0.1; return r1', repeated(16777215));

expect('constants behind metamethods', 'r1 = print; R2_0 = print(...[1]); return R2_0...', [['global', 1, 'print'], ['callAll', 1]]);

expect('a call of nil ends the program', 'r1 = nil; r2 = 3; nil(3); return',
  [['constant', 1], ['constant', 2, 3], ['call', 1, 2], ['give', 2]]);

for (const [what, fetch] of [['opcode', FLAT_FETCH], ['instruction', DEEP_FETCH]]) {
  check(`flattened source: the ${what} is read inside of a state machine`, 'r1 = config; r2 = F1[r1]; close r1; return r2; r1 = up1; return r1', [
    [['upvalue', 1, 0], ['give', 1]],
    [['global', 1, 'config'], ['closure', 2, 1, 1], ['closeFlat', 1], ['give', 2]],
  ], fetch);
}
expect('a variable that is always nil is not the list that locals get later', 'r1 = nil; return nil', [['nothing', 1], ['give', 1]]);

// The loader around the interpreter can be flattened as well. It contains everything that makes up an interpreter, but in another function.
suite.test('a state machine around the interpreter is no interpreter', () => {
  const source = `local state, made = 0, nil while true do if state < 1 then made = (function() ${interpreter(HANDLERS, [[['give', 1]]], DEEP_FETCH)} end)() state = 2
    else if state < 3 then return made end end end`;
  const found = parse(source).funcs.filter(isInterpreter);
  if (found.length !== 1 || !found[0].va || !found[0].parent.parent) throw new Error(`found ${found.map(f => f.id).join(', ')}`);
});

// ---- the function that starts the script (unwrap.js) ----

Object.assign(HANDLERS, {
  create: 'R[ins.a] = maker(P[ins.b], {})',
  run: 'R[ins.a]()',
  clear: 'getfenv()[ins.b] = nil',
  start: 'do return R[ins.a](...) end',
  decrypt: 'P[ins.a][ins.b].b = ins.c',
  stop: 'do return end',
});
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-records-')), 'script.lua');
const loads = (label, wanted, ...protos) => suite.test(label, () => {
  fs.writeFileSync(file, `local data = "\\27LPH" ${interpreter(HANDLERS, protos)}(...)`, 'latin1');
  const got = statements(load(file, { profile: 'roblox' })).join('; ');
  if (got !== wanted) throw new Error(`expected ${wanted}\n    got      ${got}`);
});
const DECRYPT = [['decrypt', 2, 2, 'plain'], ['stop']], SCRIPT = [['global', 1, 'print'], ['constant', 2, 'encrypted'], ['call', 1, 2], ['stop']];
const WRAPPER = [['create', 1, 2], ['setglobal', 1, 35998], ['global', 1, 35998], ['clear', 0, 35998], ['start', 1]];

loads('the script behind a function that decrypts its constants', 'r1 = print; r2 = "plain"; R3_0 = print("plain"); return', DECRYPT, SCRIPT, [['create', 1, 1], ['run', 1], ...WRAPPER]);
loads('the script behind a function that only starts it', 'r1 = print; r2 = "encrypted"; R3_0 = print("encrypted"); return', DECRYPT, SCRIPT, WRAPPER);
loads('a program that only looks like that is not started', [
  'r1 = F1[]; R2_0 = r1(); r1 = F2[]; getfenv()[35998] = r1; r1 = getfenv()[35998]; getfenv()[35998] = nil; r2 = 1; R8_0 = r1(...[1]); return R8_0...',
  'return; r1 = print; r2 = "encrypted"; R3_0 = print("encrypted"); return'].join('; '),
DECRYPT, SCRIPT, [['create', 1, 1], ['run', 1], ...WRAPPER.slice(0, 4), ['constant', 2, 1], ['start', 1]]);

// ---- where the code behind `then` lies ----

Object.assign(HANDLERS, {
  skipIf: 'if R[ins.a] then pc = pc + 1 end', // v13.2 - v13.4: the next instruction is a jump, as in Lua 5.1
  jumpUnless: 'if not R[ins.a] then pc = ins.b end',
  jump: 'pc = ins.b',
});
const reads = (label, wanted, proto) => suite.test(label, () => {
  const globals = RT.mkGlobals(), main = RT.compile(parse(interpreter(HANDLERS, [proto])), globals)()[0];
  const ast = decompile(exportProgram({ main, globals, profile: 'roblox' }), { dialect: 'luau' });
  improve(ast, { dialect: 'luau', profile: 'roblox' });
  const got = print(ast).trim().replace(/\s+/g, ' ');
  if (got !== wanted) throw new Error(`expected ${wanted}\n    got      ${got}`);
});
reads('tests that skip a jump', 'while flag do step() end',
  [['global', 1, 'flag'], ['skipIf', 1], ['jump', 0, 7], ['global', 2, 'step'], ['run', 2], ['jump', 0, 1], ['stop']]);
reads('tests that jump themselves', 'while flag do if busy then break end step() end',
  [['global', 1, 'flag'], ['jumpUnless', 1, 9], ['global', 1, 'busy'], ['jumpUnless', 1, 6], ['jump', 0, 9], ['global', 2, 'step'], ['run', 2], ['jump', 0, 1], ['stop']]);

// v13.4.3: a numeric loop in registers. The interpreter checks the bounds as the statement does, which is no code of the program.
Object.assign(HANDLERS, {
  prepare: `for i = ins.a, ins.a + 2 do R[i] = assert(tonumber(R[i]), "'for' value must be a number") end
    R[ins.a] = R[ins.a] - R[ins.a + 2] pc = ins.b`,
  loop: `local step = R[ins.a + 2] local i = R[ins.a] + step R[ins.a] = i
    if step > 0 then if i <= R[ins.a + 1] then pc = ins.b R[ins.a + 3] = i end
    elseif i >= R[ins.a + 1] then pc = ins.b R[ins.a + 3] = i end`,
});
const LOOP = [['constant', 3, 1], ['prepare', 1, 7], ['global', 5, 'print'], ['call', 5, 4], ['loop', 1, 5], ['stop']];
reads('a loop with constant bounds', 'for v1 = 1, 10 do print(v1) end', [['constant', 1, 1], ['constant', 2, 10], ...LOOP]);
reads('a loop up to a value nobody knows', 'for v1 = 1, count do print(v1) end', [['constant', 1, 1], ['global', 2, 'count'], ...LOOP]);

suite.finish();

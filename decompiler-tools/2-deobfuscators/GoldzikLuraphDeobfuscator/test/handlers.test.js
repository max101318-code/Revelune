'use strict';
// Small interpreters, each with one habit of the protector. The partial evaluator has to reduce them to what their program does.
const { parse } = require('../lib/lang/parser');
const RT = require('../lib/rt/runtime');
const { World } = require('../lib/vm/pe/world');
const { exportProgram } = require('../lib/vm/lift');
const show = require('../lib/vm/show');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

/**
 * Source of an interpreter with its program.
 *   handlers  name -> Lua code: R registers, a/b/c operands of the instruction, T table of the VM, self the closure, open the captured registers
 *   protos    list of programs, the last one is the main function; an instruction is [name or number of the handler, a, b, c]
 */
function interpreter(handlers, ...protos) {
  const names = Object.keys(handlers);
  const search = (from, to) => {
    if (from === to) return handlers[names[from]];
    const middle = (from + to + 1) >> 1;
    return `if op < ${middle} then ${search(from, middle - 1)} else ${search(middle, to)} end`;
  };
  const value = x => (x === undefined ? 0 : typeof x === 'string' ? JSON.stringify(x) : String(x));
  const column = (program, i) => `{${program.map(ins => value(i || typeof ins[0] === 'number' ? ins[i] : names.indexOf(ins[0]))).join(', ')}}`;
  return `
    local T, P = { 7, function() end, {}, "x" }, {}
    local function maker(proto, ups)
      local OPS, A, B, C = proto[1], proto[2], proto[3], proto[4]
      local self
      self = function(...)
        local R, pc, top, open, count, args, stack, i, limit, step = {}, 1, 0
        while true do
          local op = OPS[pc]
          ${search(0, names.length - 1)}
          pc = pc + 1
        end
      end
      return self
    end
    ${protos.map((p, i) => `P[${i + 1}] = { ${[0, 1, 2, 3].map(c => column(p, c)).join(', ')} }`).join('\n')}
    return maker(P[${protos.length}], {})`;
}

/** Statements of all functions, main first, in the order of the graph. */
function evaluate(source, host) {
  const globals = RT.mkGlobals(host);
  const main = RT.compile(parse(source), globals)()[0];
  const world = new World({ main, globals }, { totalMs: 5000, fnMs: 5000, lenient: false }).run();
  const lines = [];
  for (const f of world.fns) {
    if (!f.complete) throw new Error(`${f.id} is incomplete: ${f.error || [...f.graph.failed.values()].join(', ')}`);
    for (const n of f.graph.order) lines.push(...show.node(n).split('\n').slice(1).map(l => l.trim()).filter(l => !l.startsWith('->')));
  }
  return lines;
}

const suite = new Suite('handlers');
const expect = (label, source, wanted, host) => suite.test(label, () => {
  const got = evaluate(source, host).join('; ').replace(/ #\d+>/g, '>'); // objects of the interpreter have running numbers
  if (got !== wanted) throw new Error(`expected ${wanted}\n    got      ${got}`);
});

const BASICS = {
  global: 'R[A[pc]] = getfenv()[B[pc]]',
  constant: 'R[A[pc]] = B[pc]',
  give: 'do return R[A[pc]] end',
};

expect('a value goes through an interpreter local into the register it was read from', interpreter({
  ...BASICS,
  index: 'local v = R[B[pc]][C[pc]] R[A[pc]] = v',
}, [['global', 1, 'config'], ['index', 1, 1, 'size'], ['index', 1, 1, 'x'], ['give', 1]]),
'r1 = config; r1 = r1.size; r1 = r1.x; return r1');

expect('the local is still needed after the register changed', interpreter({
  ...BASICS,
  both: 'local v = R[B[pc]].x R[A[pc]] = v R[A[pc]] = 5 R[C[pc]] = v',
}, [['global', 1, 'config'], ['both', 1, 1, 2], ['give', 2]]),
'r1 = config; r1 = r1.x; t2_0 = r1; r1 = 5; r2 = t2_0; return r2');

// pcall(function() return nil .. "nt" end): protection code looks at the message of an error it provokes
expect('an operation that certainly fails is the end of its path', interpreter({
  ...BASICS,
  concat: 'R[A[pc]] = R[B[pc]] .. C[pc]',
}, [['global', 1, 'config'], ['concat', 1, 2, 'nt'], ['give', 1]]),
'r1 = config; return (nil .. "nt")');
expect('a built-in function has no members', interpreter({
  ...BASICS,
  index: 'R[A[pc]] = R[B[pc]][C[pc]]',
}, [['global', 1, 'print'], ['index', 1, 1, 'size'], ['give', 1]]),
'r1 = print; return print.size');
expect('the call of a captured value that is nil', interpreter({
  ...BASICS,
  close: 'R[A[pc]] = maker(P[B[pc]], { R[C[pc]] })',
  call: 'R[A[pc]] = ups[B[pc]]()',
}, [['call', 1, 1], ['give', 1]], [['close', 1, 1, 5], ['give', 1]]),
'r1 = F1[]; return r1; nil(); return');

// LPH_CRASH() overwrites the code of the function it is called in. That says nothing about how code is decrypted.
expect('such an operation behind a crash in another branch', interpreter({
  ...BASICS,
  concat: 'R[A[pc]] = R[B[pc]] .. C[pc]',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  code: 'R[A[pc]] = OPS',
  store: 'R[A[pc]][R[B[pc]]] = R[C[pc]]',
}, [['global', 1, 'config'], ['branch', 1, 7], ['code', 2], ['constant', 3, 3], ['constant', 4, 99], ['store', 2, 3, 4], ['give', 1], ['concat', 1, 5, 'nt'], ['give', 1]]),
'r1 = config; if r1; else; r2 = <vm table>; r3 = 3; r4 = 99; return r1; return (nil .. "nt")');

// conditions that are never true guard statements that would ruin the tables of the VM
const VARARGS = {
  ...BASICS,
  arguments: `count, args = T.pack(...)
    if T[2] == count or T[3] == count or T[4] == count then T[1] = 0 A[pc] = nil end
    for i = 1, count do R[A[pc] + i - 1] = args[i] end
    top = A[pc] + count - 1`,
  giveAll: 'do return T.unpack(R, A[pc], top) end',
};
const withLists = source => source.replace('local T, P = {', 'local T, P = { pack = function(...) return select("#", ...), { ... } end, unpack = unpack or table.unpack,');
expect('the length of an open list equals nothing that is not a number', withLists(interpreter(VARARGS, [['arguments', 1], ['giveAll', 1]])),
'return ...[1]');

// The same inside of the loop that copies the list: the counter is not known there, only that it is a number.
expect('a position in an open list equals nothing that is not a number', withLists(interpreter({
  ...VARARGS,
  arguments: `count, args = T.pack(...) i = 0
    for k = A[pc], A[pc] + count - 1 do
      if T[3] ~= i then i = i + 1 end
      if k == T[2] or T[4] == i or i == nil or k == R then T[1] = 0 count = 74 break end
      R[k] = args[i]
    end
    top = A[pc] + count - 1`,
}, [['arguments', 1], ['giveAll', 1]])),
'return ...[1]');

// 3 == 3.0 also where integers and floats are different kinds of numbers.
expect('the length of an open list and the positions in it are compared with floats', withLists(interpreter({
  ...VARARGS,
  arguments: `count, args = T.pack(...) i = 0
    if count == 0.0 or 8000.0 < count then T[1] = 0 end
    for k = A[pc], A[pc] + count - 1 do
      i = i + 1
      if i == 0.0 or 0.5 > i then T[1] = 0 end
      R[k] = args[i]
    end
    top = A[pc] + count - 1`,
}, [['arguments', 1], ['giveAll', 1]])),
'return ...[1]', 'lua54');

// The values themselves can be anything, and the loop runs only once for all of them.
suite.test('a loop that treats some values of an open list in another way', () => {
  const source = withLists(interpreter({
    ...VARARGS,
    arguments: `count, args = T.pack(...)
      for i = 1, count do if args[i] == B[pc] then R[i] = C[pc] else R[i] = args[i] end end
      top = count`,
  }, [['arguments', 1, 5, 6], ['giveAll', 1]]));
  let text;
  try { text = evaluate(source).join('; '); } catch (e) { if (/is incomplete: test of the values/.test(e.message)) return; throw e; }
  throw new Error(`expected a gap, got ${text}`);
});

// `i` counts, `step` and `limit` only carry something from one statement of the loop to the next
expect('a loop over an open list uses locals of the interpreter as scratch space', withLists(interpreter({
  ...VARARGS,
  arguments: `count, args = T.pack(...) i, limit, step = 0, A[pc], 5
    for k = A[pc], A[pc] + count - 1 do
      step = R limit = k step[limit] = args[i + 1]
      step = i step = step + 1 i = step
    end
    top = A[pc] + i - 1`,
}, [['arguments', 1], ['giveAll', 1]])),
'return ...[1]');

// `local old = print; print = f; print = old`: a builtin is only a constant as long as nobody writes to its name.
expect('builtins the program replaces', interpreter({
  ...BASICS,
  replace: 'getfenv()[B[pc]] = R[A[pc]]',
  library: 'R[A[pc]] = getfenv().table[B[pc]]',
  extend: 'getfenv().table[B[pc]] = R[A[pc]]',
}, [['global', 1, 'print'], ['global', 2, 'type'], ['constant', 3, 5], ['replace', 3, 'print'], ['replace', 1, 'print'], ['replace', 2, 'kind'],
  ['library', 4, 'concat'], ['extend', 3, 'concat'], ['extend', 4, 'join'], ['library', 5, 'insert'], ['extend', 5, 'add'], ['give', 1]]),
'r1 = print; r2 = type; r3 = 5; print = 5; print = r1; kind = type; '
  + 'r4 = table.concat; table.concat = 5; table.join = r4; r5 = table.insert; table.add = table.insert; return r1');

// Builds for hosts with goto (LuaJIT, 5.2 and later) shuffle the statements of the helpers and jump from one to the next.
expect('jumps in a helper of the interpreter', interpreter({
  ...VARARGS,
  arguments: 'count, args = T.pack(...) R[A[pc]] = T.sum(A[pc], B[pc]) R[A[pc] + 1] = T.find(R[A[pc]])',
}, [['arguments', 1, 4], ['give', 2]])
  .replace('local T, P = {', `local T, P = {
    pack = function(...) return select("#", ...), { ... } end,
    sum = function(a, b)
      local s
      goto first
      ::add:: s = s + a a = a + 1
      goto test
      ::first:: do s = 0 goto test end
      ::test:: if a <= b then goto add end
      return s
    end,
    find = function(n)
      for i = 1, 100 do
        for j = 1, 100 do
          if j > i then goto continue end
          if i * j == n * 2 then n = i * 100 + j goto done end
        end
        ::continue::
      end
      ::done:: return n
    end,`),
'r1 = 10; r2 = 504; return 504');

expect('jumps in an instruction', interpreter({
  ...BASICS,
  pick: `do
      local v = R[B[pc]]
      i = 0
      goto test
      ::again:: i = i + 1
      ::test:: if i < C[pc] then goto again end
      R[A[pc]] = v + i
    end`,
  skip: 'if R[A[pc]] then goto skip end R[B[pc]] = 1 ::skip:: R[C[pc]] = 2',
}, [['global', 1, 'n'], ['pick', 2, 1, 3], ['skip', 1, 3, 4], ['give', 2]]),
'r1 = n; r2 = (r1 + 3); if r1; r4 = 2; else; r3 = 1; r4 = 2; return r2');

// Numeric and generic loops share the locals of the interpreter; the ones of an enclosing loop wait on a stack.
const LOOPS = {
  ...BASICS,
  count: 'i = i + step if i <= limit then R[A[pc]] = i pc = B[pc] end',
  each: 'stack = { i, step, limit, stack } i, limit, step = pairs(R[A[pc]]) pc = B[pc]',
  next: 'local k, v = i(limit, step) if k then R[A[pc]] = k R[A[pc] + 1] = v step = k pc = B[pc] end',
  finish: 'i = stack[1] limit = stack[3] step = stack[2] stack = stack[4]',
};
expect('a loop around another loop exists once', interpreter(LOOPS, [
  ['global', 1, 'list'], ['each', 1, 5],
  ['each', 3, 3], ['next', 4, 3], ['finish'],
  ['next', 2, 2], ['finish'], ['give', 1],
]), [
  'r1 = list; R2_0 = pairs(r1); v10 = R2_0.1; v11 = R2_0.2; v12 = R2_0.3',
  'R3_0 = v10(v11, v12); if R3_0.1; r2 = R3_0.1; r3 = R3_0.2; v12 = R3_0.1; else; return r1',
  'R4_0 = pairs(r3); v10_1 = R4_0.1; v11_1 = R4_0.2; v12_1 = R4_0.3',
  'R7_0 = v10_1(v11_1, v12_1); if R7_0.1; r4 = R7_0.1; r5 = R7_0.2; v12_1 = R7_0.1; else',
].join('; '));

// In the first round of a loop the variables of the program still have the values they were given in front of it. Where the program tests
// them, that is no reason for a second copy of the loop.
const ROUNDS = {
  ...BASICS,
  call: 'R[A[pc]] = R[A[pc]]()',
  branch: 'if R[A[pc]] then pc = B[pc] - 1 end',
  isEmpty: 'R[A[pc]] = R[B[pc]] == ""',
  append: 'R[A[pc]] = R[A[pc]] .. R[B[pc]]',
  jump: 'pc = A[pc] - 1',
};
expect('the first round of a loop is no copy of its own', interpreter(ROUNDS, [
  ['constant', 1, ''],
  ['global', 2, 'more'], ['call', 2], ['branch', 2, 7], ['isEmpty', 3, 1], ['give', 3],
  ['append', 1, 2], ['jump', 2],
]), 'r1 = ""; r2 = more; R3_0 = r2(); r2 = R3_0.1; if r2; else; r3 = (r1 == ""); return r3; r1 = (r1 .. r2)');

// f(a, g()) of v15: the results of g() become a list in a register, the call moves them and puts its first arguments in front of them
const PACKED = {
  ...BASICS,
  index: 'R[A[pc]] = R[B[pc]][C[pc]]',
  copy: 'R[A[pc]] = R[B[pc]]',
  add: 'R[A[pc]] = R[B[pc]] + C[pc]',
  pack: 'R[A[pc]] = T.pack(R[A[pc]](R[A[pc] + 1], R[A[pc] + 2]))',
  callPacked: `local at, n = A[pc], B[pc]
    local list = R[at + n]
    count = list.n
    list.n = n + count - 1
    T.move(list, 1, count, n, list)
    T.move(R, at + 1, at + n - 1, 1, list)
    R[at] = R[at](T.unpack(list, 1, list.n))`,
  repeatIf: 'R[A[pc]] = R[A[pc]]() if R[A[pc]] then pc = B[pc] end',
  read: 'R[A[pc]] = R[B[pc]].n',
};
const withPack = source => source.replace('local T, P = {', 'local T, P = { pack = function(...) return { n = select("#", ...), ... } end, move = table.move, unpack = unpack,');
expect('a list of results that is known in the first round of a loop and unknown in the next', withPack(interpreter(PACKED, [
  ['constant', 6, 1],
  ['global', 1, 'print'], ['constant', 2, 'x'], ['global', 3, 'string'], ['index', 3, 3, 'byte'], ['constant', 4, 'abc'], ['copy', 5, 6],
  ['pack', 3], ['callPacked', 1, 2], ['add', 6, 6, 1], ['global', 7, 'more'], ['repeatIf', 7, 1], ['give', 6],
])), [
  'r6 = 1', 'r1 = print; r2 = "x"; r3 = string; r3 = string.byte; r4 = "abc"; r5 = r6; R8_0 = string.byte("abc", r5)',
  'r3 = {["n"]=#(R8_0...), R8_0...}; r3.n = (#(R8_0...) + 1); r3 = {nil, ["n"]=(#(R8_0...) + 1), R8_0...}; r3[1] = "x"',
  'R9_0 = print("x", R8_0...); r1 = R9_0.1; r6 = (r6 + 1); r7 = more; R12_0 = r7(); r7 = R12_0.1; if r7; else; return r6',
].join('; '));
expect('the number of values in a list that the program looks at', withPack(interpreter(PACKED, [
  ['global', 1, 'f'], ['global', 2, 'a'], ['global', 3, 'b'], ['pack', 1], ['read', 2, 1], ['give', 2],
])), 'r1 = f; r2 = a; r3 = b; R4_0 = r1(r2, r3); r1 = {["n"]=#(R4_0...), R4_0...}; r2 = #(R4_0...); return r2');

// v15 runs the generic for of the program in a helper that gets the table of the VM first and yields a constant in front of the values
const HELPER_LOOP = {
  ...BASICS,
  call: 'R[A[pc]], R[A[pc] + 1], R[A[pc] + 2] = R[A[pc]](R[A[pc] + 1])',
  prepare: 'i = T.wrap(T.loop) i(T, R[A[pc]], R[A[pc] + 1], R[A[pc] + 2])',
  step: 'local more, k, v = i() if more then R[A[pc]] = k R[A[pc] + 1] = v else pc = B[pc] end',
  store: 'R[A[pc]][R[B[pc]]] = R[C[pc]]',
  jump: 'pc = A[pc]',
};
expect('a loop helper with the table of the VM in front of its arguments', interpreter(HELPER_LOOP, [
  ['global', 1, 'pairs'], ['global', 2, 'source'], ['call', 1], ['prepare', 1], ['global', 6, 'target'], ['step', 4, 8], ['store', 6, 4, 5], ['jump', 5], ['give', 6],
]).replace('local T, P = {', `local T, P = { mark = true, wrap = coroutine.wrap, yield = coroutine.yield,
  loop = function(vm, f, s, c) local yield = vm.yield yield() local more = vm.mark for k, v in f, s, c do yield(more, k, v) end end,`),
'r1 = pairs; r2 = source; R3_0 = pairs(r2); r1 = R3_0.1; r2 = R3_0.2; r3 = R3_0.3; geng0 = iter(r1, r2, r3); r6 = target; '
+ 'R6_0 = next geng0; if (R6_0.1 ~= nil); r4 = R6_0.1; r5 = R6_0.2; else; return r6; r6[r4] = r5');

// A variable that counts is no reason to write a loop out, not even when all of its values are known.
const COUNTING = {
  ...LOOPS,
  add: 'R[A[pc]] = R[B[pc]] + C[pc]',
  use: 'consume(R[A[pc]])',
  skipEqual: 'if R[A[pc]] == B[pc] then pc = C[pc] end',
};
expect('a loop whose counter stops early is not written out', interpreter(COUNTING, [
  ['constant', 2, 0], ['global', 1, 'list'], ['each', 1, 6],
  ['skipEqual', 2, 2, 6], ['use', 3], ['add', 2, 2, 1],
  ['next', 3, 3], ['finish'], ['give', 2],
]), [
  'r2 = 0; r1 = list; R3_0 = pairs(r1); v11 = R3_0.1; v12 = R3_0.2; v13 = R3_0.3',
  'R4_0 = v11(v12, v13); if R4_0.1; r3 = R4_0.1; r4 = R4_0.2; v13 = R4_0.1; else; return r2',
  'if (r2 == 2); else; R8_0 = consume(r3); r2 = (r2 + 1)',
].join('; '));
expect('neither is a loop around the one that counts', interpreter(COUNTING, [
  ['constant', 2, 0], ['global', 1, 'list'], ['each', 1, 9],
  ['each', 4, 7], ['skipEqual', 2, 0, 6], ['use', 6], ['add', 2, 2, 1], ['next', 5, 4], ['finish'],
  ['next', 3, 3], ['finish'], ['give', 2],
]), [
  'r2 = 0; r1 = list; R3_0 = pairs(r1); v11 = R3_0.1; v12 = R3_0.2; v13 = R3_0.3',
  'R4_0 = v11(v12, v13); if R4_0.1; r3 = R4_0.1; r4 = R4_0.2; v13 = R4_0.1; else; return r2',
  'R5_0 = pairs(r4); v11_1 = R5_0.1; v12_1 = R5_0.2; v13_1 = R5_0.3',
  'R8_0 = v11_1(v12_1, v13_1); if R8_0.1; r5 = R8_0.1; r6 = R8_0.2; v13_1 = R8_0.1; else',
  'if (r2 == 0); else; R12_0 = consume(r6); r2 = (r2 + 1)',
].join('; '));

// Loops one behind the other: a result is still 0 when its loop was not entered, and a built-in function with known arguments runs at once, so
// whoever counts its results asks for that 0. No loop and nothing behind it may exist twice for that reason, although the counter of the enclosing
// loop comes back from the stack in between and registers still hold lists that calls left behind.
const HASHES = {
  ...COUNTING,
  copy: 'R[A[pc]] = R[B[pc]]',
  enter: 'stack = { i, step, limit, stack } i, limit, step = 0, R[A[pc]], 1 pc = B[pc]',
  mix: 'R[A[pc]] = mix(R[A[pc]], R[B[pc]])',
  builtin: 'R[A[pc]] = bit32[B[pc]]',
  call: 'count, args = T.pack(R[A[pc]](R[A[pc] + 1], R[A[pc] + 2])) if count > 0 then R[A[pc]] = args[1] end',
  results: 'count, args = T.pack(R[A[pc]]()) top = A[pc] + count - 1 for k = 1, count do R[A[pc] + k - 1] = args[k] end',
  passOn: 'R[A[pc]] = R[A[pc]](T.unpack(R, A[pc] + 1, top))',
};
const consumeLow = (from, at) => [['builtin', at, 'band'], ['copy', at + 1, from], ['constant', at + 2, 255], ['call', at], ['use', at]];
expect('loops one behind the other in a loop', withLists(interpreter(HASHES, [
  ['global', 1, 'n'], ['enter', 1, 22], ['constant', 2, 0], ['constant', 3, 0],
  ['enter', 1, 6], ['mix', 2, 4], ['count', 4, 5], ['finish'],
  ['enter', 1, 10], ['mix', 3, 4], ['count', 4, 9], ['finish'],
  ...consumeLow(2, 6), ...consumeLow(3, 6), ['count', 5, 2], ['finish'], ['give', 1],
])), [
  'r1 = n; v12 = 0; v13 = r1; v12 = (v12 + 1); if (v12 <= v13); r5 = v12; else; return r1; r2 = 0; r3 = 0',
  'v12_1 = 0; v13_1 = r1; v12_1 = (v12_1 + 1); if (v12_1 <= v13_1); r4 = v12_1; else',
  'v12_1 = 0; v13_1 = r1; v12_1 = (v12_1 + 1); if (v12_1 <= v13_1); r4 = v12_1; else',
  'r6 = bit32.band; r7 = r2; r8 = 255; R19_0 = bit32.band(r7, 255); r6 = R19_0.1; R20_0 = consume(r6)',
  'r6 = bit32.band; r7 = r3; r8 = 255; R24_0 = bit32.band(r7, 255); r6 = R24_0.1; R25_0 = consume(r6)',
  'R14_0 = mix(r3, r4); r3 = R14_0.1; R10_0 = mix(r2, r4); r2 = R10_0.1',
].join('; '));
const leftBehind = last => withLists(interpreter(HASHES, [
  ['constant', 2, 0], ['constant', 3, 0], ['global', 1, 'n'],
  ['enter', 1, 9], ['global', 5, 'f'], ['global', 6, 'g'], ['results', 6], ['passOn', 5], ['copy', 2, 5], ['count', 4, 4], ['finish'],
  ['enter', 1, 14], ['global', 6, 'x'], ['mix', 3, 6], ['count', 4, 12], ['finish'],
  ...consumeLow(2, 8), ...consumeLow(3, 8), ['give', last],
]));
const loops = 'r2 = 0; r3 = 0; r1 = n; v12 = 0; v13 = r1; v12 = (v12 + 1); if (v12 <= v13); r4 = v12; else; v12 = 0; v13 = r1; v12 = (v12 + 1); if (v12 <= v13); r4 = v12; else';
const behind = 'r8 = bit32.band; r9 = r2; r10 = 255; R15_0 = bit32.band(r9, 255); r8 = R15_0.1; R16_0 = consume(r8); '
  + 'r8 = bit32.band; r9 = r3; r10 = 255; R20_0 = bit32.band(r9, 255); r8 = R20_0.1; R21_0 = consume(r8)';
const bodies = 'r6 = x; R23_0 = mix(r3, r6); r3 = R23_0.1; r5 = f; r6 = g; R25_0 = r6(); R26_0 = r5(R25_0...); r5 = R26_0.1; r2 = r5';
expect('results of a call that stay in a register nobody reads', leftBehind(1), `${loops}; ${behind}; return r1; ${bodies}`);
// here the program reads that register: behind the first loop it holds what g() returned
suite.test('results of a call that stay in a register the program reads', () => {
  const got = evaluate(leftBehind(6)).filter(line => line.startsWith('return')).join('; ');
  if (got !== 'return r6; return R25_0.1') throw new Error(got);
});

// Two ways lead to the same instruction, and only one of them knows something about r1 that the instruction decides with. r3 keeps them apart: it is
// 0 on the other way.
const WAYS = {
  ...HASHES,
  ask: 'R[A[pc]] = R[A[pc]]()',
  below: 'if R[A[pc]] < B[pc] then pc = C[pc] end',
  isTrue: 'if R[A[pc]] then pc = C[pc] end',
  jump: 'pc = A[pc]',
  isItself: 'if R[A[pc]] == R[A[pc]] then R[B[pc]] = 1 else R[B[pc]] = 2 end',
  closure: 'R[B[pc]] = maker(P[1], { R[A[pc]] })',
  choose: 'if ups[1] then R[A[pc]] = 1 else R[A[pc]] = 2 end',
};
const twoWays = (test, decide) => withLists(interpreter(WAYS, [['choose', 1], ['give', 1]], [
  ['global', 1, 'x'], [test, 1, 5, 4], ['constant', 3, 0], ['jump', 6], ['global', 3, 'f'], ['ask', 3], [decide, 1, 2], ...consumeLow(3, 6), ['give', 2],
]));
const rest = 'r6 = bit32.band; r7 = r3; r8 = 255; R10_0 = bit32.band(r7, 255); r6 = R10_0.1; R11_0 = consume(r6); return r2; r3 = f; R13_0 = r3(); r3 = R13_0.1';
expect('a value that is less than 5 equals itself, any other one may be NaN', twoWays('below', 'isItself'),
  `r1 = x; if (r1 < 5); else; r3 = 0; if (r1 == r1); r2 = 1; else; r2 = 2; ${rest}`);
expect('a closure is made for a value that is true, another one for the same value when it is false', twoWays('isTrue', 'closure'),
  `r1 = x; if r1; else; r3 = 0; r2 = F1[=r1]; ${rest}; r2 = F2[=r1]; r1 = 2; return 2; r1 = 1; return 1`);

// Some interpreters check the bounds of a loop with functions of the language. That is no statement of the program; `x + 0` in front of a loop is
// known to the decompiler as such a check (records.test.js has the whole loop).
expect('bounds of a loop the interpreter checks', interpreter({
  ...BASICS,
  count: 'R[A[pc]] = select("#", ...)',
  check: 'local v = assert(tonumber(R[A[pc]]), "for initial value must be a number") R[A[pc]] = v',
}, [['constant', 1, 5], ['check', 1], ['count', 2], ['check', 2], ['global', 3, 'limit'], ['check', 3], ['give', 3]]),
'r1 = 5; r1 = 5; r2 = #(...[1]); r3 = limit; r3 = (r3 + 0); return r3');

// Where the interpreter goes on seems to depend on the counter, but between 1 and 5 it does not.
expect('a jump that is computed from the counter of a loop', interpreter({
  ...COUNTING,
  enter: 'i, limit, step = 0, B[pc], 1 pc = C[pc]',
  hide: 'R[A[pc]] = (C[pc] + bit32.band(R[B[pc]] // 64, 16383)) % 99',
  jump: 'pc = R[A[pc]]',
}, [['enter', 0, 5, 4], ['hide', 2, 1, 3], ['jump', 2], ['use', 1], ['count', 1, 1], ['give', 3]]),
'v11 = 0; v11 = (v11 + 1); if (v11 <= 5); r1 = v11; else; return nil; r2 = 3; R5_0 = consume(r1)');

// NaN is not equal to itself, but a variable that holds it all the time does not change.
expect('a loop with NaN in a variable', interpreter({
  ...BASICS,
  nan: 'R[A[pc]] = 0 / 0',
  back: 'if R[A[pc]] then pc = B[pc] end',
}, [['nan', 1], ['global', 2, 'flag'], ['back', 2, 1], ['give', 1]]), 'r1 = NaN; r2 = flag; if r2; else; return NaN');

// Some builds make one instruction out of several. The function is not read from a register then, but the call is still the program's.
expect('an instruction that loads select and calls it with the results of another call', interpreter({
  ...BASICS,
  rest: 'R[A[pc]] = getfenv()["select"] R[A[pc]] = R[A[pc]](2, R[B[pc]]())',
}, [['global', 2, 'f'], ['rest', 1, 2], ['give', 1]]),
'r2 = f; r1 = select; R2_0 = r2(); R2_1 = select(2, R2_0...); r1 = R2_1.1; return r1');

// `mix` runs on the interpreter as well; the instruction decrypts an operand with it and then becomes a no-op
expect('a key mixer that is byte code itself is run for real', interpreter({
  nothing: '',
  ...BASICS,
  argument: 'R[A[pc]] = select(B[pc], ...)',
  add: 'R[A[pc]] = R[B[pc]] + R[C[pc]]',
  decrypt: 'B[B[pc]] = T.mix(B[B[pc]], 1000) OPS[pc] = 0',
}, [['argument', 1, 1], ['argument', 2, 2], ['add', 1, 1, 2], ['give', 1]], [['decrypt', 0, 2], ['constant', 1, 5], ['give', 1]])
  .replace('return maker(', 'T.mix = maker(P[1], {}) return maker('),
'r1 = 1005; return 1005');

// ---- every value is computed once, whatever the interpreter does with it ----

const once = (label, handlers, program, wanted) => expect(label, interpreter({ ...BASICS, ...handlers }, program), wanted);

once('a value that is used twice gets a variable', { both: 'local v = R[A[pc]] .. "x" R[B[pc]].name = v R[C[pc]].title = v' },
  [['global', 1, 'key'], ['global', 2, 'a'], ['global', 3, 'b'], ['both', 1, 2, 3], ['give', 1]],
  'r1 = key; r2 = a; r3 = b; t4_0 = (r1 .. "x"); r2.name = t4_0; r3.title = t4_0; return r1');

once('a local that nothing reads any more is not saved', { name: 'local v = R[A[pc]] .. "x" R[B[pc]].name = v R[A[pc]] = nil' },
  [['global', 1, 'key'], ['global', 2, 'a'], ['name', 1, 2], ['give', 2]],
  'r1 = key; r2 = a; r2.name = (r1 .. "x"); r1 = nil; return r2');

once('a comparison is true or false behind the branch', { less: 'local v = R[B[pc]] < R[C[pc]] if v then R[C[pc]] = v end R[A[pc]] = v' },
  [['global', 1, 'a'], ['global', 2, 'b'], ['less', 3, 1, 2], ['give', 3]],
  'r1 = a; r2 = b; if (r1 < r2); r2 = true; r3 = true; else; r3 = false; return r3');

once('the result of `or` is the value that was tested', { default: 'R[A[pc]] = R[B[pc]].size or C[pc]' },
  [['global', 1, 'config'], ['default', 1, 1, 5], ['give', 1]],
  'r1 = config; t2_0 = r1.size; if t2_0; r1 = t2_0; else; r1 = 5; return r1');

once('fields change places', { swap: 'local p, q = R[A[pc]], R[B[pc]] p.x, q.x = q.x, p.x' },
  [['global', 1, 'a'], ['global', 2, 'b'], ['swap', 1, 2], ['give', 1]],
  'r1 = a; r2 = b; t3_0 = r1.x; r1.x = r2.x; r2.x = t3_0; return r1');

once('a field is read before the call behind it in the list', { two: 'R[A[pc]], R[B[pc]] = R[C[pc]].x, R[B[pc]]()' },
  [['global', 1, 'a'], ['global', 2, 'f'], ['two', 3, 2, 1], ['give', 3]],
  'r1 = a; r2 = f; t3_0 = r1.x; R3_0 = r2(); r3 = t3_0; r2 = R3_0.1; return r3');

// The list of upvalues is one table for the whole function; what one path knows about it must not depend on what another path did with it.
expect('a copied upvalue stays an upvalue on every path', interpreter({
  ...BASICS,
  closure: 'R[A[pc]] = maker(P[C[pc]], { R[B[pc]] })',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  hold: 'stack = ups',
  held: 'R[A[pc]] = stack[B[pc]]',
  upvalue: 'R[A[pc]] = ups[B[pc]]',
}, [['global', 1, 'flag'], ['branch', 1, 4], ['hold'], ['held', 2, 1], ['upvalue', 3, 1], ['give', 3]],
[['global', 1, 'config'], ['closure', 2, 1, 1], ['give', 2]]),
'r1 = config; r2 = F1[=r1]; return r2; r1 = flag; if r1; else; r2 = up1; r3 = up1; return r3');

// With an unknown count a helper would branch for ever, its call stays. That is no reason to leave out the calls with a known count.
expect('a helper of the interpreter that counts', interpreter({
  ...BASICS,
  sum: 'R[A[pc]] = T.sum(R[B[pc]])',
}, [['global', 1, 'n'], ['sum', 2, 1], ['constant', 3, 4], ['sum', 3, 3], ['give', 3]])
  .replace('local T, P = {', 'local T, P = { sum = function(n) local s = 0 local i = 0 while i < n do i = i + 1 s = s + i end return s end,'),
'r1 = n; R2_0 = <vm function 1>(r1); r2 = R2_0.1; r3 = 4; r3 = 10; return 10');

// Functions of the interpreter in that list stay functions of the interpreter, also after an instruction kept the list in a local.
expect('a helper in the list of captured values', interpreter({
  ...BASICS,
  closure: 'R[A[pc]] = maker(P[C[pc]], { function(x) return x end })',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  hold: 'stack = ups',
  held: 'R[A[pc]] = stack[1](B[pc])',
  upvalue: 'R[A[pc]] = ups[1](B[pc])',
}, [['global', 1, 'flag'], ['branch', 1, 4], ['hold'], ['held', 2, 11], ['upvalue', 3, 12], ['give', 3]],
[['closure', 2, 0, 1], ['give', 2]]),
'r2 = F1[]; return r2; r1 = flag; if r1; else; r2 = 11; r3 = 12; return 12');

suite.test('a function that looks at its own registers is protection, unless it is the program itself', () => {
  const own = ['registers', 1], globals = RT.mkGlobals();
  const source = interpreter({ ...BASICS, registers: 'R[A[pc]] = R', closure: 'R[A[pc]] = maker(P[C[pc]], {})' },
    [own, ['constant', 1, 'inner'], ['give', 1]], [own, ['closure', 1, 0, 1], ['give', 1]]);
  const { main, fns } = exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
  const kinds = Object.values(fns).map(fn => `${fn.id === main ? 'main' : 'closure'} ${fn.kind}`).join(', ');
  if (kinds !== 'main unknown, closure protection') throw new Error(kinds);
});

// Variables with large numbers that closures test: the fake arm overwrites the variable and ends in something that is no code.
const KEYS = {
  ...BASICS,
  close: 'R[A[pc]] = maker(P[B[pc]], { { R, C[pc] } })',
  upvalue: 'R[A[pc]] = ups[1][1][ups[1][2]]',
  assign: 'ups[1][1][ups[1][2]] = B[pc]',
  above: 'if B[pc] < R[A[pc]] then pc = C[pc] end',
  broken: 'R[A[pc]] = T[4][B[pc]].x',
};
const owner = [['constant', 1, 899427181], ['close', 2, 1, 1], ['give', 2]];

expect('a key variable decides which arm is real', interpreter(KEYS,
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['constant', 1, 'real'], ['give', 1]], owner),
'r1 = 899427181; r2 = F1[r1]; return r2; r1 = 899427181; r1 = "real"; return "real"');

expect('assigning the key again changes nothing', interpreter(KEYS,
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['assign', 0, 899427181], ['constant', 1, 'real'], ['give', 1]], owner),
'r1 = 899427181; r2 = F1[r1]; return r2; r1 = 899427181; r1 = "real"; return "real"');

const TWO_KEYS = {
  ...KEYS,
  closeBoth: 'R[A[pc]] = maker(P[B[pc]], { { R, C[pc] }, { R, C[pc] + 1 } })',
  second: 'R[A[pc]] = ups[2][1][ups[2][2]]',
  same: 'if R[A[pc]] == R[B[pc]] then pc = C[pc] end',
};
expect('two key variables are compared with each other', interpreter(TWO_KEYS,
  [['upvalue', 1], ['second', 2], ['same', 1, 2, 5], ['constant', 1, 'real'], ['give', 1], ['assign', 0, 5], ['broken', 1, 1]],
  [['constant', 1, 899427181], ['constant', 2, 733499852], ['closeBoth', 3, 1, 1], ['give', 3]]),
'r1 = 899427181; r2 = 733499852; r3 = F1[r1,r2]; return r3; r1 = 899427181; r2 = 733499852; r1 = "real"; return "real"');

// a variable that is no key has no constant value, which is not the same as the constant nil
expect('nil for another captured variable stays an assignment', interpreter({ ...TWO_KEYS, forget: 'ups[2][1][ups[2][2]] = nil' },
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['forget'], ['constant', 1, 'real'], ['give', 1]],
  [['constant', 1, 899427181], ['global', 2, 'target'], ['closeBoth', 3, 1, 1], ['give', 3]]),
'r1 = 899427181; r2 = target; r3 = F1[r1,r2]; return r3; r1 = 899427181; up2 = nil; r1 = "real"; return "real"');

// The scope of the key ends, and its register goes to a variable that another closure assigns.
const REUSED = {
  ...KEYS,
  close: 'if not open then open = {} end open[C[pc]] = open[C[pc]] or { R, C[pc] } R[A[pc]] = maker(P[B[pc]], { open[C[pc]] })',
  closing: 'for r, cell in open do if r >= A[pc] then cell[1] = { R[r] } cell[2] = 1 open[r] = nil end end',
  change: 'ups[1][1][ups[1][2]] = R[B[pc]]',
};
expect('a register that holds a key first and another variable later', interpreter(REUSED,
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['constant', 1, 'real'], ['give', 1]],
  [['global', 1, 'value'], ['change', 0, 1], ['give', 1]],
  [['constant', 1, 899427181], ['close', 2, 1, 1], ['closing', 1], ['global', 1, 'other'], ['close', 3, 2, 1], ['give', 2]]),
'r1 = 899427181; r2 = F1[r1]; close r1; r1 = other; r3 = F2[r1]; return r2; r1 = 899427181; r1 = "real"; return "real"; '
  + 'r1 = value; up1 = r1; return r1');
expect('the same with a way around the key', interpreter({ ...REUSED, unless: 'if not R[A[pc]] then pc = C[pc] end' },
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['constant', 1, 'real'], ['give', 1]],
  [['global', 1, 'value'], ['change', 0, 1], ['give', 1]],
  [['global', 2, 'flag'], ['unless', 2, 0, 5], ['constant', 1, 899427181], ['close', 2, 1, 1], ['closing', 1], ['global', 1, 'other'], ['close', 3, 2, 1], ['give', 3]]),
'r2 = flag; if not r2; else; r1 = 899427181; r2 = F1[r1]; close r1; r1 = other; r3 = F2[r1]; return r3; r1 = 899427181; r1 = "real"; return "real"; '
  + 'r1 = value; up1 = r1; return r1');
expect('a register that keeps its variable when it is assigned something else', interpreter(REUSED,
  [['upvalue', 1], ['above', 1, 733499852, 4], ['constant', 1, 'small'], ['give', 1], ['constant', 1, 'large'], ['give', 1]],
  [['global', 1, 'value'], ['change', 0, 1], ['give', 1]],
  [['constant', 1, 899427181], ['close', 2, 1, 1], ['global', 1, 'other'], ['close', 3, 2, 1], ['give', 2]]),
'r1 = 899427181; r2 = F3[r1]; r1 = other; r3 = F4[r1]; return r2; r1 = 899427181; r1 = "large"; return "large"; r1 = value; up1 = r1; return r1; '
  + 'r1 = up1; if (733499852 < r1); else; r1 = "small"; return "small"; r1 = "large"; return "large"; r1 = value; up1 = r1; return r1');

// v15.2: the key gets its number when the closure exists already. As long as nobody can run the closure, nobody sees the first number. The attempt
// with that one comes first in the text.
const LATE = { ...KEYS, run: 'R[A[pc]]()', pass: 'R[A[pc]](R[B[pc]])', copy: 'R[A[pc]] = R[B[pc]]' };
const keyed = [['upvalue', 1], ['above', 1, 733499852, 4], ['constant', 1, 'fake'], ['give', 1], ['constant', 1, 'real'], ['give', 1]];
const carrier = [['upvalue', 1], ['run', 1], ['give', 1]];
const late = (...between) => [['constant', 1, 150619185], ['close', 2, 1, 1], ...between, ['constant', 1, 899427181], ['give', 2]];
const ATTEMPT = '; r1 = 150619185; r1 = "fake"; return "fake"', CARRIER = '; r1 = up1; R2_0 = r1(); return r1';
const DECIDED = '; r1 = 899427181; r1 = "real"; return "real"', OPEN = '; r1 = up1; if (733499852 < r1); else; r1 = "fake"; return "fake"; r1 = "real"; return "real"';
expect('a key that gets its number behind the closure', interpreter(LATE, keyed, late()),
  'r1 = 150619185; r2 = F2[r1]; r1 = 899427181; return r2' + ATTEMPT + DECIDED);
expect('other calls run before it gets the number', interpreter(LATE, keyed, late(['global', 3, 'print'], ['run', 3], ['copy', 4, 2])),
  'r1 = 150619185; r2 = F2[r1]; r3 = print; R4_0 = print(); r4 = r2; r1 = 899427181; return r2' + ATTEMPT + DECIDED);
expect('another closure takes it along and stays here as well', interpreter(LATE, keyed, carrier, late(['close', 3, 2, 2], ['global', 4, 'print'], ['run', 4])),
  'r1 = 150619185; r2 = F3[r1]; r3 = F2[r2]; r4 = print; R5_0 = print(); r1 = 899427181; return r2' + ATTEMPT + CARRIER + DECIDED);
expect('it runs before the key gets its number', interpreter(LATE, keyed, late(['run', 2])),
  'r1 = 150619185; r2 = F2[r1]; R3_0 = r2(); r1 = 899427181; return r2' + ATTEMPT + OPEN);
expect('it is passed on before the key gets its number', interpreter(LATE, keyed, late(['global', 3, 'spawn'], ['pass', 3, 2])),
  'r1 = 150619185; r2 = F2[r1]; r3 = spawn; R4_0 = spawn(r2); r1 = 899427181; return r2' + ATTEMPT + OPEN);
expect('the scope of the key ends, and the closure keeps the number it has then', interpreter({ ...LATE, close: REUSED.close, closing: REUSED.closing }, keyed,
  [['constant', 1, 150619185], ['close', 2, 1, 1], ['constant', 1, 899427181], ['closing', 1], ['give', 2]]),
'r1 = 150619185; r2 = F2[r1]; r1 = 899427181; close r1; return r2' + ATTEMPT + DECIDED);
expect('it is passed on inside of another closure', interpreter(LATE, keyed, carrier, late(['close', 3, 2, 2], ['global', 4, 'spawn'], ['pass', 4, 3])),
  'r1 = 150619185; r2 = F3[r1]; r3 = F2[r2]; r4 = spawn; R5_0 = spawn(r3); r1 = 899427181; return r2' + ATTEMPT + CARRIER + OPEN);

// A variable of the author with large numbers: object() has the closure and may have put it into a metatable. The number between is seen when an
// operator or a field asks for it, and also when the operator fails, because the function is left then.
const SEEN = { ...LATE, make: 'R[A[pc]] = R[B[pc]](R[C[pc]])', add: 'R[A[pc]] = R[B[pc]] + 1', length: 'R[A[pc]] = #R[B[pc]]', isX: 'if not R[A[pc]].x then pc = B[pc] - 1 end',
  less: 'if not (R[A[pc]] < R[B[pc]]) then pc = C[pc] - 1 end', isOne: 'if R[A[pc]] == 1 then pc = B[pc] - 1 end' };
const mode = [['upvalue', 1], ['above', 1, 2000000, 4], ['constant', 1, 'small'], ['give', 1], ['constant', 1, 'big'], ['give', 1]];
const changes = (...between) => interpreter(SEEN, mode, [['constant', 1, 3000001], ['close', 2, 1, 1], ['global', 3, 'object'], ['make', 4, 3, 2], ['constant', 1, 1000001],
  ...between, ['constant', 1, 3000001], ['give', 4]]);
const changing = between => `r1 = 3000001; r2 = F2[r1]; r3 = object; R4_0 = r3(r2); r4 = R4_0.1; r1 = 1000001; ${between}; r1 = 3000001; return r4; r1 = 3000001; r1 = "big"; return "big"; `
  + 'r1 = up1; if (2000000 < r1); else; r1 = "small"; return "small"; r1 = "big"; return "big"';
expect('an operator between two numbers of a captured variable', changes(['add', 5, 4]), changing('r5 = (r4 + 1)'));
expect('a length between two numbers of a captured variable', changes(['length', 5, 4]), changing('r5 = #r4'));
expect('a comparison between two numbers of a captured variable', changes(['less', 4, 4, 7]), changing('if not (r4 < r4); else'));
expect('a field in a condition between two numbers of a captured variable', changes(['isX', 4, 7]), changing('if not r4.x; else'));
expect('nobody looks between two numbers of a captured variable', changes(['isOne', 4, 7]),
  'r1 = 3000001; r2 = F1[r1]; r3 = object; R4_0 = r3(r2); r4 = R4_0.1; r1 = 1000001; if (r4 == 1); else; r1 = 3000001; return r4; r1 = 3000001; r1 = "big"; return "big"');

// LPH_CRASH() clears the registers and never ends: nobody sees the key variable after that, so it is a constant all the same
expect('a crash clears the key variable', interpreter({ ...KEYS, unless: 'if not R[A[pc]] then pc = C[pc] end', jump: 'pc = A[pc] - 1' },
  [['upvalue', 1], ['above', 1, 733499852, 4], ['assign', 0, 5], ['broken', 1, 1], ['constant', 1, 'real'], ['give', 1]],
  [['constant', 1, 899427181], ['close', 2, 1, 1], ['global', 3, 'watched'], ['unless', 3, 0, 6], ['constant', 1, 0], ['jump', 6], ['give', 2]]),
'r1 = 899427181; r2 = F1[r1]; r3 = watched; if not r3; else; r1 = 0; return r2; r1 = 899427181; r1 = "real"; return "real"');

// F1 is the attempt with the number as a constant. Its assignment proves that wrong, and main creates F2 instead.
expect('a large number that does change is no key', interpreter(KEYS,
  [['upvalue', 1], ['above', 1, 733499852, 4], ['constant', 1, 'small'], ['give', 1], ['assign', 0, 5], ['constant', 1, 'large'], ['give', 1]], owner),
'r1 = 899427181; r2 = F2[r1]; return r2; r1 = 899427181; up1 = 5; r1 = "large"; return "large"; '
  + 'r1 = up1; if (733499852 < r1); else; r1 = "small"; return "small"; up1 = 5; r1 = "large"; return "large"');

// The protection decrypts the code of a function when it runs for the first time. The key can come from another function.
const CIPHER = {
  ...BASICS,
  jump: 'pc = A[pc] - 1',
  dispatch: 'pc = R[A[pc]] - 1',
  mix: 'R[A[pc]] = (R[A[pc]] * 3 + 1) % 128',
  argument: 'local v = ... R[A[pc]] = v',
  upvalue: 'R[A[pc]] = ups[1][1][ups[1][2]]',
  close: 'R[A[pc]] = maker(P[B[pc]], { { R, C[pc] } })',
  call: 'R[A[pc]] = R[B[pc]](R[C[pc]])',
  decrypt: `local key = R[A[pc]] % 128
    OPS[pc + 1] = bit32.bxor(OPS[pc + 1], key) A[pc + 1] = bit32.bxor(A[pc + 1], key)
    OPS[pc] = 0 A[pc] = 9 B[pc] = "x"`,
};
const encrypted = (key, name, a) => [Object.keys(CIPHER).indexOf(name) ^ key, a ^ key];

expect('key in a variable that the function captures', interpreter(CIPHER,
  [['upvalue', 1], ['decrypt', 1], encrypted(77, 'give', 1)],
  [['constant', 1, 77], ['close', 2, 1, 1], ['give', 2]]),
'r1 = 77; r2 = F1[r1]; return r2; r1 = 77; return 77');

// The program itself calls bit32.bxor(key, 64), and the interpreter moves what it returns from a list to the registers.
expect('key that goes through a built-in function and a list', interpreter(
  { ...CIPHER, field: 'R[A[pc]] = R[B[pc]][C[pc]]', packed: 'local list = table.pack(R[B[pc]](R[C[pc]], 64)) table.move(list, 1, 1, A[pc], R)' },
  [['upvalue', 1], ['global', 2, 'bit32'], ['field', 2, 2, 'bxor'], ['packed', 3, 2, 1], ['decrypt', 3], encrypted(77 ^ 64, 'give', 1)],
  [['constant', 1, 77], ['close', 2, 1, 1], ['give', 2]]),
'r1 = 77; r2 = F1[r1]; return r2; r1 = 77; r2 = bit32; r2 = bit32.bxor; r3 = 13; return 77');

// Behind `settings.x` the table is no longer nil. The arm for nil has the wrong key, and what that decrypts is no code.
const FIELDS = { ...CIPHER, field: 'R[A[pc]] = R[B[pc]].x', unless: 'if not R[A[pc]] then pc = B[pc] - 1 end' };
expect('a value that was indexed is asked whether it is nil', interpreter(FIELDS, [
  ['constant', 1, 77], ['decrypt', 1], [...encrypted(77, 'global', 2), 'settings'], ['field', 3, 2],
  ['unless', 2, 8], ['decrypt', 1], encrypted(77, 'give', 3), ['constant', 1, 12], ['jump', 6],
]), 'r1 = 77; r2 = settings; r3 = r2.x; return r3');
// The first instruction is decrypted by nobody here: such a test is one of the author.
expect('without keys the test of a value that was indexed stays', interpreter(FIELDS, [
  ['global', 2, 'settings'], ['field', 3, 2], ['unless', 2, 5], ['give', 3], ['give', 2],
]), 'r2 = settings; r3 = r2.x; if not r2; else; return r3; return r2');
// Behind `count < limit` neither of them is NaN, and count == count needs no answer.
const ORDER = { ...CIPHER, below: 'if not (R[A[pc]] < R[B[pc]]) then pc = C[pc] - 1 end', isNaN: 'if not (R[A[pc]] == R[A[pc]]) then pc = B[pc] - 1 end' };
expect('a value that was less than another one is asked whether it is NaN', interpreter(ORDER, [
  ['constant', 1, 77], ['decrypt', 1], [...encrypted(77, 'global', 2), 'count'], ['global', 3, 'limit'], ['below', 2, 3, 11], ['isNaN', 2, 9], ['decrypt', 1],
  encrypted(77, 'give', 2), ['constant', 1, 12], ['jump', 7], ['give', 3],
]), 'r1 = 77; r2 = count; r3 = limit; if not (r2 < r3); else; return r2; return r3');
expect('without keys the author asked that', interpreter(ORDER, [
  ['global', 2, 'count'], ['global', 3, 'limit'], ['below', 2, 3, 5], ['isNaN', 2, 6], ['give', 3], ['give', 2],
]), 'r2 = count; r3 = limit; if not (r2 < r3); else; if not (r2 == r2); else; return r3; return r2');

// One variable for the keys of several functions: at the first call it holds another number than at the creation of the closure.
expect('key that the captured variable gets later', interpreter(CIPHER,
  [['upvalue', 1], ['decrypt', 1], encrypted(77, 'give', 1)],
  [['constant', 1, 12], ['close', 2, 1, 1], ['constant', 1, 77], ['give', 2]]),
'r1 = 12; r2 = F1[r1]; r1 = 77; return r2; r1 = 77; return 77');

expect('key in an argument', interpreter(CIPHER,
  [['argument', 1], ['decrypt', 1], encrypted(78, 'give', 1)],
  [['constant', 1, 78], ['close', 2, 1, 1], ['call', 3, 2, 1], ['give', 3]]),
'r1 = 78; r2 = F1[r1]; R3_0 = r2(78); r3 = R3_0.1; return r3; r1 = 78; return 78');

// A loop makes the closure again when more has become known about the value it captures (r3 is 5 in the first round only). That is another
// function for the evaluator, and it needs its key as well, although the instruction that assigns the key does not run a second time.
const AGAIN = {
  ...CIPHER,
  pair: 'R[A[pc]] = maker(P[B[pc]], { { R, C[pc] }, R[3] })',
  copied: 'R[A[pc]] = ups[2]',
  branch: 'if R[A[pc]] then pc = B[pc] - 1 end',
};
expect('key that the captured variable got before the closure was made again', interpreter(AGAIN,
  [['copied', 2], ['upvalue', 1], ['decrypt', 1], encrypted(77, 'give', 2)],
  [['constant', 1, 12], ['constant', 3, 5], ['pair', 2, 1, 1], ['constant', 1, 77], ['global', 3, 'next'], ['branch', 3, 3], ['give', 2]]),
'r1 = 12; r3 = 5; r2 = F2[r1,=r3]; r1 = 77; r3 = next; r2 = 5; r1 = 77; return 5; r2 = up2; r1 = 77; return r2');
expect('key in an argument of a closure that was made again, called behind a branch', interpreter(AGAIN,
  [['copied', 2], ['argument', 1], ['decrypt', 1], encrypted(78, 'give', 2)],
  [['constant', 1, 78], ['constant', 3, 5], ['pair', 2, 1, 1], ['global', 4, 'flag'], ['branch', 4, 7], ['constant', 5, 1], ['call', 6, 2, 1],
    ['global', 3, 'next'], ['branch', 3, 3], ['give', 6]]),
'r1 = 78; r3 = 5; r2 = F2[r1,=r3]; r4 = flag; if r4; else; r5 = 1; R6_0 = r2(78); r6 = R6_0.1; r3 = next; '
  + 'r2 = 5; r1 = 78; return 5; r2 = up2; r1 = 78; return r2');
// The variable had the number 12 as well when the closure is made again, but it holds 77, and nobody asks for it before the call brings the other key.
expect('two keys of a closure that was made again: the captured variable still holds its number', interpreter(AGAIN,
  [['copied', 2], ['argument', 1], ['decrypt', 1], encrypted(78, 'upvalue', 1), ['decrypt', 1], encrypted(77, 'give', 2)],
  [['give', 1]],
  [['constant', 3, 5], ['constant', 1, 1], ['close', 4, 2, 1], ['constant', 1, 77], ['pair', 2, 1, 1], ['constant', 5, 78], ['call', 6, 2, 5],
    ['constant', 1, 12], ['global', 3, 'next'], ['branch', 3, 4], ['give', 6]]),
'r3 = 5; r1 = 1; r4 = F1[r1]; r1 = 77; r2 = F3[r1,=r3]; r5 = 78; R7_0 = r2(78); r6 = R7_0.1; r1 = 12; r3 = next; return nil; '
  + 'r2 = 5; r1 = 78; r1 = 77; return 5; r2 = up2; r1 = 78; r1 = 77; return r2');
// One instruction makes one of two functions. The key that one of them returns is no answer to what the call returns.
for (const key of [10, 20]) suite.test(`key in the result of a call when two functions may be called: ${key}`, () => {
  const source = interpreter({ ...AGAIN, either: 'local n = 1 if R[C[pc]] then n = 2 end R[A[pc]] = maker(P[n], {})' },
    [['constant', 1, 10], ['give', 1]],
    [['constant', 1, 20], ['give', 1]],
    [['global', 3, 'flag'], ['either', 2, 0, 3], ['constant', 5, 1], ['call', 4, 2, 5], ['decrypt', 4], encrypted(key, 'give', 4)]);
  let lines;
  try { lines = evaluate(source); } catch (e) { if (/is incomplete: decrypted code/.test(e.message)) return; throw e; }
  throw new Error(`no gap: ${lines.join('; ')}`);
});

// mix(9) changes the variable `key` that it shares with its caller
// The caller gets its number, the function stays what it is: it is handed out here, and whoever calls it with 1 has to get 4.
expect('key that a call leaves in a shared variable', interpreter({ ...CIPHER, assign: 'ups[1][1][ups[1][2]] = R[A[pc]]' },
  [['argument', 1], ['mix', 1], ['assign', 1], ['give', 1]],
  [['constant', 1, 12], ['close', 2, 1, 1], ['constant', 3, 9], ['call', 4, 2, 3], ['decrypt', 1], encrypted((9 * 3 + 1) % 128, 'give', 2)]),
'r1 = 12; r2 = F1[r1]; r3 = 9; R4_0 = r2(9); r4 = R4_0.1; return r2; r1 = p1; r1 = (((r1 * 3) + 1) % 128); up1 = r1; return r1');

expect('key in the result of a call, computed from the argument', interpreter(CIPHER,
  [['argument', 1], ['mix', 1], ['give', 1]],
  [['constant', 1, 90], ['close', 2, 1, 1], ['call', 3, 2, 1], ['decrypt', 3], encrypted((90 * 3 + 1) % 128, 'give', 2)]),
'r1 = 90; r2 = F1[r1]; R3_0 = r2(90); r3 = 15; return r2; r1 = p1; r1 = (((r1 * 3) + 1) % 128); return r1');

// key = f(289601205) ... if key == 290964933 then <fake> end: the fake computes another key and goes back to the beginning, so nothing in it fails.
const TESTED = {
  ...CIPHER,
  flip: 'R[A[pc]] = bit32.bxor(R[A[pc]], 440021966)',
  same: 'if R[A[pc]] == B[pc] then pc = C[pc] - 1 end',
  plus: 'R[A[pc]] = R[A[pc]] + 1',
  below: 'if R[A[pc]] < R[B[pc]] then pc = C[pc] - 1 end',
  branch: 'if R[A[pc]] then pc = B[pc] - 1 end',
  hold: 'R[A[pc]] = maker(P[B[pc]], { R[C[pc]] })',
  held: 'R[A[pc]] = ups[1]',
  assign: 'ups[1][1][ups[1][2]] = B[pc]',
  field: 'R[A[pc]] = R[A[pc]].x',
  unless: 'if not R[A[pc]] then pc = B[pc] - 1 end',
  // decrypts itself and runs once more
  unlock: 'local key = R[A[pc]] % 128 OPS[pc] = bit32.bxor(B[pc], key) A[pc] = bit32.bxor(C[pc], key) pc = pc - 1',
};
const handler = name => Object.keys(TESTED).indexOf(name);
expect('key in the result of a call that the program only tests', interpreter(TESTED,
  [['argument', 1], ['flip', 1], ['give', 1]],
  [['constant', 1, 289601205], ['close', 2, 1, 1], ['call', 3, 2, 1], ['same', 3, 290964933, 7], ['constant', 1, 'real'], ['give', 1],
    ['mix', 1], ['jump', 3]]),
'r1 = 289601205; r2 = F1[r1]; R3_0 = r2(289601205); r3 = 192464251; r1 = "real"; return "real"; '
  + 'r1 = p1; R2_0 = bit32.bxor(r1, 440021966); r1 = R2_0.1; return r1');
// The caller asks the function for the number, and the function stays what it is: following the value would unroll the loop.
expect('result of a loop that is compared with a large number', interpreter(TESTED,
  [['constant', 1, 1], ['argument', 2], ['plus', 1], ['below', 1, 2, 3], ['give', 1]],
  [['global', 1, 'limit'], ['close', 2, 1, 1], ['call', 3, 2, 1], ['same', 3, 290964933, 6], ['give', 1], ['give', 3]]),
'r1 = limit; r2 = F1[r1]; R3_0 = r2(r1); r3 = R3_0.1; if (r3 == 290964933); else; return r1; return r3; '
  + 'r1 = 1; r2 = p1; r1 = (r1 + 1); if (r1 < r2); else; return r1');
// The first time the value that the closure holds is the constant 5, behind the jump back it is not known any more.
expect('key in an argument of a function that was specialised again', interpreter(TESTED,
  [['held', 2], ['argument', 1], ['decrypt', 1], [Object.keys(TESTED).indexOf('give') ^ 77, 2 ^ 77]],
  [['constant', 5, 5], ['hold', 2, 1, 5], ['constant', 1, 77], ['call', 3, 2, 1], ['global', 5, 'limit'], ['branch', 5, 2], ['give', 3]]),
'r5 = 5; r2 = F2[=r5]; r1 = 77; R4_0 = r2(77); r3 = R4_0.1; r5 = limit; if r5; else; return r3; '
  + 'r2 = 5; r1 = 77; return 5; r2 = up1; r1 = 77; return r2');

// With the number that the variable holds when the closure is created the instruction becomes one that indexes nil.
{
  const first = 12, later = first ^ handler('field') ^ handler('give');
  expect('key that makes garbage of the instruction that waited for it', interpreter(TESTED,
    [['upvalue', 1], ['unlock', 1, handler('give') ^ later, 1 ^ later]],
    [['constant', 1, first], ['close', 2, 1, 1], ['constant', 1, later], ['give', 2]]),
  `r1 = ${first}; r2 = F1[r1]; r1 = ${later}; return r2; r1 = ${later}; return ${later}`);
}
// The arm for nil has the wrong key. Nothing in this function says that r3 is a text, but the one that returns it does.
expect('a result that is never nil', interpreter(TESTED,
  [['constant', 1, 'text'], ['give', 1]],
  [['constant', 1, 77], ['decrypt', 1], [handler('close') ^ 77, 2 ^ 77, 1, 1], ['call', 3, 2, 1], ['unless', 3, 8], ['decrypt', 1],
    [handler('give') ^ 77, 3 ^ 77], ['constant', 1, 12], ['jump', 6]]),
'r1 = 77; r2 = F1[r1]; R4_0 = r2(77); r3 = R4_0.1; return r3; r1 = "text"; return "text"');
// The variable is no constant, another closure changes it. What it holds when the function is called decides which key is the right one.
expect('captured variable that chooses between two keys', interpreter(TESTED,
  [['upvalue', 2], ['same', 2, 290964933, 5], ['constant', 1, 12], ['jump', 6], ['constant', 1, 77], ['decrypt', 1], [handler('give') ^ 77, 1 ^ 77]],
  [['assign', 0, 192464251], ['give', 1]],
  [['constant', 1, 290964933], ['close', 2, 1, 1], ['close', 3, 2, 1], ['give', 2]]),
'r1 = 290964933; r2 = F3[r1]; r3 = F4[r1]; return r2; r2 = 290964933; r1 = 77; return 77; up1 = 192464251; return nil; '
  + 'r2 = 290964933; r1 = 77; return 77; up1 = 192464251; return nil');
// `y = not os.clock()` chooses between two keys as well: a clock always answers with a number. `tick() or 0` is what a program may say.
const CLOCK = { ...TESTED, negate: 'R[A[pc]] = not R[B[pc]]' }, coded = name => Object.keys(CLOCK).indexOf(name) ^ 77;
for (const clock of ['os.clock', 'os.time', 'tick', 'time']) {
  expect(`the time is never nil: ${clock}`, interpreter({ ...CLOCK, now: `R[A[pc]] = getfenv().${clock}()` },
    [['constant', 1, 77], ['now', 2], ['negate', 3, 2], ['branch', 3, 7], ['decrypt', 1], [coded('give'), 2 ^ 77], ['constant', 1, 12], ['jump', 5]]),
  `r1 = 77; R2_0 = ${clock}(); r2 = R2_0.1; r3 = false; return r2`);
}
expect('the program asks a clock whether it has an answer', interpreter({ ...CLOCK, now: 'R[A[pc]] = getfenv().tick()' },
  [['now', 1], ['unless', 1, 4], ['give', 1], ['constant', 1, 0], ['give', 1]]), 'R1_0 = tick(); r1 = R1_0.1; if not r1; else; return r1; r1 = 0; return 0');

// With the first number the same bytes are r10 = r3[5], a text that is asked for a member it does not have, and the next instruction calls that.
for (const member of [5, 'x']) {
  const ASKED = { ...CIPHER, member: 'R[A[pc]] = R[B[pc]][C[pc]]', apply: 'R[A[pc]] = R[A[pc]](R[B[pc]])' }, at = name => Object.keys(ASKED).indexOf(name);
  const wrong = 77 ^ at('give') ^ at('member');
  expect(`a wrong key asks a text for the member ${member}`, interpreter(ASKED,
    [['upvalue', 1], ['constant', 3, 'text'], ['decrypt', 1], [at('give') ^ 77, 3 ^ 77, 3, member], ['apply', 3 ^ 77 ^ wrong, 3], ['give', 3 ^ 77 ^ wrong]],
    [['constant', 1, wrong], ['close', 2, 1, 1], ['constant', 1, 77], ['give', 2]]),
  `r1 = ${wrong}; r2 = F1[r1]; r1 = 77; return r2; r1 = 77; r3 = "text"; return "text"`);
}

// `not not count` chooses between two keys. That count is always a number takes all functions that share the variable.
const COUNTED = {
  ...CIPHER, pick: 'if not not R[B[pc]] then R[A[pc]] = 77 else R[A[pc]] = C[pc] end', assign: 'ups[1][1][ups[1][2]] = B[pc]', missing: 'R[A[pc]] = T[3][B[pc]].x',
};
const counted = (value, ...later) => {
  const [assign, missing] = ['assign', 'missing'].map(name => Object.keys(COUNTED).indexOf(name));
  return interpreter(COUNTED,
    [['upvalue', 2], ['pick', 1, 2, 77 ^ assign ^ missing], ['decrypt', 1], [assign ^ 77, 3 ^ 77, value], ['constant', 3, 'done'], ['give', 3]],
    [['constant', 1, 5], ['close', 2, 1, 1], ...later, ['give', 2]]);
};
expect('captured variable that is a number all the time', counted(8),
  'r1 = 5; r2 = F1[r1]; return r2; r2 = up1; r1 = 77; up1 = 8; r3 = "done"; return "done"');
for (const [label, source] of [
  ['its owner assigns false later', counted(8, ['constant', 1, false])],
  ['the function itself assigns false in the code behind the key', counted(false)],
]) {
  suite.test(`captured variable that can be nil or false: ${label}`, () => {
    let text;
    try { text = evaluate(source).join('; '); } catch (e) { if (!e.message.includes('is incomplete')) throw e; }
    if (text) throw new Error(`no gap: ${text}`);
  });
}

// Unless the script itself adds the member to the library of texts.
expect('a script with keys that adds to the library of texts', interpreter(
  { ...CIPHER, extend: 'string.shout = R[A[pc]]', member: 'R[A[pc]] = R[B[pc]][C[pc]]' },
  [['constant', 1, 77], ['global', 2, 'print'], ['extend', 2], ['decrypt', 1], [...encrypted(77, 'constant', 3), 'text'], ['member', 3, 3, 'shout'], ['give', 3]],
), 'r1 = 77; r2 = print; string.shout = print; r3 = "text"; r3 = "text".shout; return r3');

// Nothing is decrypted here: the test is one of the author, and the gap in one of his arms is an honest one. It stays, although the number of the
// first call does not lead there, because the other callers bring another one.
const GAP = { ...KEYS, argument: 'R[A[pc]] = ...', pass: 'R[A[pc]](R[B[pc]])', missing: 'R[A[pc]] = T[3][B[pc]].x' };
const expectGap = (label, source) => suite.test(label, () => {
  let message = 'complete';
  try { evaluate(source); } catch (e) { ({ message } = e); }
  if (!message.endsWith('is incomplete: attempt to index nil with x')) throw new Error(`expected a gap, got ${message}`);
});
const gap = first => [first, ['above', 1, 2000000, 4], ['constant', 1, 'small'], ['give', 1], ['missing', 1, 1], ['give', 1]];
expectGap('a gap behind a test of a captured variable that changes', interpreter(GAP, gap(['upvalue', 1]),
  [['constant', 1, 1000001], ['close', 2, 1, 1], ['global', 3, 'spawn'], ['pass', 3, 2], ['constant', 1, 3000001], ['pass', 3, 2], ['give', 2]]));
expectGap('a gap behind a test of an argument', interpreter(GAP, gap(['argument', 1]),
  [['constant', 1, 1000001], ['close', 2, 1, 1], ['pass', 2, 1], ['constant', 3, 3000001], ['pass', 2, 3], ['give', 2]]));

// `local f; ... f()`: the author's mistake is no sign of a wrong key when every call of the function gets there.
expect('a call of nil in decrypted code that no branch leads to', interpreter(CIPHER,
  [['constant', 1, 77], ['decrypt', 1], encrypted(77, 'call', 2)]),
'r1 = 77; nil(nil); return');
{
  const gap = (label, ...protos) => suite.test(label, () => {
    let lines;
    try { lines = evaluate(interpreter({ ...CIPHER, branch: 'if R[A[pc]] then pc = B[pc] end' }, ...protos)); } catch (e) {
      if (/is incomplete: .*attempt to call a nil value/.test(e.message)) return;
      throw e;
    }
    throw new Error(`no gap: ${lines.join('; ')}`);
  });
  gap('a call of nil in decrypted code behind a branch',
    [['global', 3, 'flag'], ['branch', 3, 5], ['constant', 1, 77], ['decrypt', 1], encrypted(77, 'call', 2), ['give', 3]]);
}
// The key decides which arm is real, and that one ends with a call of nil. Is it the wrong key? Not when it decrypts another function.
{
  const handlers = { ...CIPHER, below: 'if R[A[pc]] < B[pc] then pc = C[pc] - 1 end', nothing: 'R[A[pc]] = T.nothing', both: 'do return R[A[pc]], R[B[pc]] end' };
  const program = key => interpreter(handlers,
    [['upvalue', 1], ['decrypt', 1], encrypted(77, 'give', 1)],
    [['upvalue', 1], ['below', 1, 100, 6], ['decrypt', 1], ['mix', 1], ['give', 1], ['nothing', 2], ['call', 2, 2, 1], ['give', 2]],
    [['constant', 1, 77], ['close', 2, 1, 1], ['constant', 3, key], ['close', 4, 2, 3], ['both', 2, 4]]);
  expect('a call of nil behind a key that decrypts another function', program(77),
    'r1 = 77; r2 = F1[r1]; r3 = 77; r4 = F2[r3]; return r2, r4; r1 = 77; return 77; r1 = 77; r2 = nil; nil(77); return');
  suite.test('a call of nil behind another key', () => {
    let message = 'complete';
    try { evaluate(program(78)); } catch (e) { ({ message } = e); }
    if (message !== 'F2 is incomplete: attempt to call a nil value') throw new Error(`expected a gap, got ${message}`);
  });
}

// A key register changes from block to block while all blocks go through the same dispatcher: that is no loop with a counter.
{
  const blocks = 9, start = block => 4 + 3 * block;
  const program = [['constant', 1, 5], ['constant', 2, start(0)], ['dispatch', 2]], wanted = ['r1 = 5', `r2 = ${start(0)}`];
  let key = 5;
  for (let i = 1; i <= blocks; i++) {
    program.push(['mix', 1], ['constant', 2, start(i)], ['jump', 3]);
    key = (key * 3 + 1) % 128;
    wanted.push(`r1 = ${key}`, `r2 = ${start(i)}`);
  }
  program.push(['decrypt', 1], encrypted(key, 'give', 1));
  expect('key that is computed on the way through flattened code', interpreter(CIPHER, program), [...wanted, `return ${key}`].join('; '));
}

// ---- closures ----

const CLOSURES = {
  ...BASICS,
  copy: 'R[A[pc]] = R[B[pc]]',
  // the closure is stored first, its list of upvalues is filled afterwards
  recursive: 'stack = {} R[A[pc]] = maker(P[C[pc]], stack) stack[1] = { R[B[pc]] }',
  upvalue: 'R[A[pc]] = ups[B[pc]][1]',
};
expect('a function that holds a copy of itself does not see what its register is used for later', interpreter(CLOSURES,
  [['upvalue', 1, 1], ['give', 1]],
  [['recursive', 1, 1, 1], ['copy', 2, 1], ['global', 1, 'other'], ['give', 2]]),
'r1 = F1[r1]; close r1; r2 = r1; r1 = other; return r2; r1 = up1; return r1');

// LPH_ENCNUM(3) is a function that computes the number, called where it is written. Everything else that is called with numbers stays a call.
const FORMULAS = {
  ...CLOSURES,
  close: 'R[A[pc]] = maker(P[B[pc]], {})',
  arguments: 'R[1], R[2] = ...',
  mix: 'R[A[pc]] = bit32.bxor(R[B[pc]], R[C[pc]])',
  call: 'R[A[pc]] = R[A[pc]](R[A[pc] + 1], R[A[pc] + 2])',
};
const formula = [['arguments'], ['mix', 1, 1, 2], ['give', 1]];
expect('a number that is hidden in a formula', interpreter(FORMULAS, formula,
  [['close', 1, 1], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 1]]),
'r1 = F1[]; r2 = 5; r3 = 6; r1 = 3; return 3; r1 = p1; r2 = p2; R2_0 = bit32.bxor(r1, r2); r1 = R2_0.1; return r1');
// v14.9: the function captures a key variable like all others, and tests it
expect('a formula that captures a key variable', interpreter({ ...FORMULAS, ...KEYS },
  [['arguments'], ['upvalue', 3], ['above', 3, 733499852, 5], ['assign', 0, 5], ['broken', 1, 1], ['mix', 1, 1, 2], ['give', 1]],
  [['constant', 5, 899427181], ['close', 1, 1, 5], ['constant', 2, 5], ['constant', 3, 6], ['call', 1, 1, 2], ['give', 1]]),
'r5 = 899427181; r1 = F1[r5]; r2 = 5; r3 = 6; r1 = 3; return 3; '
  + 'r1 = p1; r2 = p2; r3 = 899427181; R4_0 = bit32.bxor(r1, r2); r1 = R4_0.1; return r1');
// It can set a key variable on the way, which is not known when the function is created. The assignment is one of the caller then.
const SETTING = {
  ...FORMULAS, ...REUSED,
  pass: 'R[A[pc]] = maker(P[B[pc]], { ups[1] })',
  finish: 'local f = R[A[pc]] for r, cell in open do cell[1] = { R[r] } cell[2] = 1 open[r] = nil end do return f(R[A[pc] + 1], R[A[pc] + 2]) end',
};
const setting = [['arguments'], ['assign', 0, 185489417], ['mix', 1, 1, 2], ['give', 1]];
const set = 'r1 = p1; r2 = p2; up1 = 185489417; R3_0 = bit32.bxor(r1, r2); r1 = R3_0.1; return r1';
expect('a formula that sets a key variable', interpreter(SETTING, setting,
  [['global', 5, 'value'], ['close', 1, 1, 5], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 5]]),
`r5 = value; r1 = F1[r5]; r2 = 5; r3 = 6; r5 = 185489417; r1 = 3; return 185489417; ${set}`);
expect('a formula that sets a variable its caller has captured', interpreter(SETTING, setting,
  [['pass', 1, 1], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 1]],
  [['global', 5, 'value'], ['close', 1, 2, 5], ['give', 1]]),
`r5 = value; r1 = F1[r5]; return r1; r1 = F2[up1]; r2 = 5; r3 = 6; up1 = 185489417; r1 = 3; return 3; ${set}`);
expect('a formula that reads a variable nobody knows stays a call', interpreter(SETTING,
  [['arguments'], ['upvalue', 3], ['assign', 0, 185489417], ['mix', 1, 1, 3], ['give', 1]],
  [['global', 5, 'value'], ['close', 1, 1, 5], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 1]]),
'r5 = value; r1 = F1[r5]; r2 = 5; r3 = 6; R5_0 = r1(5, 6); r1 = R5_0.1; return r1; '
  + 'r1 = p1; r2 = p2; r3 = up1; up1 = 185489417; R4_0 = bit32.bxor(r1, r3); r1 = R4_0.1; return r1');
// the closure keeps the old variable: the one that is in the register now does not change
expect('a formula that sets a variable whose scope has ended', interpreter(SETTING, setting, [['upvalue', 1], ['give', 1]],
  [['global', 5, 'value'], ['close', 1, 1, 5], ['closing', 5], ['global', 5, 'other'], ['close', 6, 2, 5], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 5]]),
`r5 = value; r1 = F1[r5]; close r5; r5 = other; r6 = F2[r5]; r2 = 5; r3 = 6; R8_0 = r1(5, 6); r1 = R8_0.1; return r5; ${set}; r1 = up1; return r1`);
expect('the scope ends with the call', interpreter(SETTING, setting, [['upvalue', 1], ['give', 1]],
  [['global', 5, 'value'], ['close', 6, 2, 5], ['close', 1, 1, 5], ['constant', 2, 5], ['constant', 3, 6], ['finish', 1]]),
`r5 = value; r6 = F1[r5]; r1 = F2[r5]; r2 = 5; r3 = 6; close r5; R6_0 = r1(5, 6); return R6_0...; r1 = up1; return r1; ${set}`);
expect('a function of the script that is called with numbers', interpreter(FORMULAS, formula,
  [['close', 4, 1], ['copy', 1, 4], ['constant', 2, 5], ['constant', 3, 6], ['call', 1], ['give', 1]]),
'r4 = F1[]; r1 = r4; r2 = 5; r3 = 6; R5_0 = r1(5, 6); r1 = R5_0.1; return r1; r1 = p1; r2 = p2; R2_0 = bit32.bxor(r1, r2); r1 = R2_0.1; return r1');

// Blocks of the program are encrypted until they are entered. Every branch that leads to a block brings a decryptor for it, which turns into
// a no-op when it has run: what the code of the block looks like depends on the way that leads there. The arms leave different values in r3,
// so that the block behind them is evaluated again after both decryptors have run.
const ENCRYPTED = {
  ...BASICS,
  nop: '',
  decrypt: 'for i = B[pc], C[pc] do B[i] = bit32.bxor(B[i], A[pc]) end OPS[pc] = NOP',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  jump: 'pc = B[pc]',
  add: 'R[A[pc]] = R[A[pc]] + B[pc]',
};
const nop = code => code.replace(/NOP/g, String(Object.keys(ENCRYPTED).indexOf('nop')));
expect('both arms of a branch decrypt the block behind it', nop(interpreter(ENCRYPTED, [
  ['global', 1, 'flag'],
  ['branch', 1, 5],
  ['constant', 3, 1],
  ['decrypt', 77, 8, 8],
  ['jump', 0, 7],
  ['constant', 3, 2],
  ['decrypt', 77, 8, 8],
  ['add', 3, 42 ^ 77],
  ['give', 3],
])), 'r1 = flag; if r1; else; r3 = 1; r3 = (r3 + 42); return r3; r3 = 2');

// A helper reads the registers up to a limit that the interpreter keeps in a local. When paths disagree about the limit it would branch without end.
expect('a limit of the interpreter that looks like a counter', interpreter({
  ...BASICS,
  limit: 'top = B[pc]',
  further: 'top = top + B[pc]',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  spread: 'R[A[pc]](T.list(A[pc] + 1, top, R))',
  finish: 'do return end',
}, [
  ['global', 1, 'ready'], ['global', 2, 'print'], ['constant', 3, 'a'], ['constant', 4, 'b'],
  ['limit', 0, 3], ['branch', 1, 7], ['further', 0, 1], ['spread', 2], ['finish'],
]).replace('local function maker', 'T.list = function(i, j, R) if i <= j then return R[i], T.list(i + 1, j, R) end end local function maker'),
'r1 = ready; r2 = print; r3 = "a"; r4 = "b"; if r1; else; R7_0 = print("a", "b"); return; R7_0 = print("a")');
expect('a helper stays a call only where it would branch without end', interpreter({
  ...BASICS,
  count: 'R[A[pc]] = T.count(R[B[pc]])',
}, [['global', 1, 'n'], ['count', 2, 1], ['constant', 3, 2], ['count', 4, 3], ['give', 4]])
  .replace('local function maker', 'T.count = function(n) if n <= 0 then return 0 end return 1 + T.count(n - 1) end local function maker'),
'r1 = n; R2_0 = <vm function 2>(r1); r2 = R2_0.1; r3 = 2; r4 = 2; return 2');
// The counter of the first loop is moved to a variable. The way that leaves the program early joins two others, and one of them has no counter: the
// variable means nothing behind that place, but the dispatcher asks for it. Then the counter is followed through all of its rounds.
{
  const handlers = {
    ...BASICS,
    dispatch: 'if top == B[pc] then top = 0 end pc = R[A[pc]] - 1',
    jump: 'pc = A[pc] - 1',
    set: 'top = B[pc]',
    add: 'top = top + B[pc]',
    below: 'if top < C[pc] then R[A[pc]] = B[pc] else R[A[pc]] = B[pc] + 3 end',
    branch: 'if R[A[pc]] then pc = B[pc] - 1 end',
    use: 'if top == B[pc] then R[A[pc]] = C[pc] end',
    print: 'getfenv().print(R[A[pc]], C[pc])',
    finish: 'do return end',
  };
  const program = rounds => interpreter(handlers, [
    ['global', 1, 'flag'], ['branch', 1, 17], ['constant', 2, 7], ['set', 0, 0], ['jump', 6],
    ['dispatch', 2, 77],
    ['add', 0, 1], ['below', 2, 7, rounds], ['jump', 6],
    ['global', 1, 'other'], ['branch', 1, 17], ['constant', 2, 14], ['jump', 6],
    ['use', 1, rounds, 'all'], ['print', 1, 0, 'end'], ['finish'],
    ['constant', 2, 19], ['jump', 6],
    ['print', 1, 0, 'early'], ['finish'],
  ]);
  for (const rounds of [2, 5, 9]) suite.test(`a counter that is lost where a way without it joins, ${rounds} rounds`, () => {
    const source = program(rounds), globals = RT.mkGlobals(), recovered = exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
    const gaps = Object.values(recovered.fns).flatMap(f => f.failures.map(x => `${f.id}: ${x.msg}`));
    if (gaps.length) throw new Error(gaps.join('; '));
    for (const start of ['flag = 1', 'other = 2', 'local _']) {
      const wanted = runSource(`${start} ${source.replace('return maker(P[1], {})', 'maker(P[1], {})()')}`), got = runProgram(recovered, start);
      if (!wanted.out || !same(wanted, got)) throw new Error(`${start}: ${firstDifference(wanted, got)}`);
    }
  });
}

expect('an instruction rewrites itself and runs again', interpreter({
  ...BASICS,
  rewrite: 'OPS[pc] = B[pc] A[pc] = A[pc] + 1 B[pc] = C[pc] pc = pc - 1',
}, [['rewrite', 1, 1, 'hello'], ['give', 2]]), 'r2 = "hello"; return "hello"');

// Junk code assigns a local that holds a cell for a moment to the list of open upvalues; the conditions around it are never true.
expect('a local that only junk code mixes up with the list of open upvalues', interpreter({
  ...BASICS,
  closure: 'open = {} open[B[pc]] = { R, B[pc] } R[A[pc]] = maker(P[C[pc]], { open[B[pc]] })',
  closing: `if open then for r, cell in open do
      if r >= A[pc] then if T[1] == T[3] then open = stack end cell[1] = { R[r] } cell[2] = 1 open[r] = nil end
    end end if T[1] == T[3] then open = T[2] end`,
  upvalue: 'if T[1] ~= T[3] then stack = ups[B[pc]] end R[A[pc]] = stack[1][stack[2]]',
}, [['upvalue', 1, 1], ['give', 1]],
[['constant', 1, 5], ['closure', 2, 1, 1], ['closing', 1], ['give', 2]]),
'r1 = 5; r2 = F1[r1]; close r1; return r2; r1 = up1; return r1');

// Every new closure goes on a list of the interpreter, and this interpreter has no instruction that ever looks into it.
expect('the list of all upvalues where no register is closed', interpreter({
  ...BASICS,
  closure: 'local cells = {} cells[1] = { R, B[pc] } T.insert(LISTS, cells) R[A[pc]] = maker(P[C[pc]], cells)',
  upvalue: 'R[A[pc]] = ups[B[pc]][1][ups[B[pc]][2]]',
}, [['upvalue', 1, 1], ['give', 1]],
[['constant', 1, 5], ['closure', 2, 1, 1], ['give', 2]])
  .replace('local T, P = {', 'local LISTS = setmetatable({}, { __mode = "v" }) local T, P = { insert = table.insert,'),
'r1 = 5; r2 = F1[r1]; return r2; r1 = up1; return r1');

// An interpreter that was generated for one function has a single handler, and what the handler declares can stand in front of the instruction.
expect('declarations in front of the load of the instruction', interpreter({
  ...BASICS,
  closure: 'local cells = {} cells[1] = { R, B[pc] } T.insert(LISTS, cells) R[A[pc]] = maker(P[C[pc]], cells)',
  upvalue: 'R[A[pc]] = cell[1][cell[2]]',
}, [['upvalue', 1], ['give', 1]],
[['constant', 1, 5], ['closure', 2, 1, 1], ['constant', 1, 6], ['give', 2]])
  .replace('local T, P = {', 'local LISTS = setmetatable({}, { __mode = "v" }) local T, P = { insert = table.insert,')
  .replace('local op = OPS[pc]', 'local cell, unused = ups[1], 4 local op = OPS[pc]'),
'r1 = 5; r2 = F1[r1]; r1 = 6; return r2; r1 = up1; return r1');

// LPH_ENCFUNC: a virtualised helper turns key and data into a prototype, the next instruction makes a closure of it
const encfunc = (load, ...rest) => interpreter({ // `load`: instructions that put the key into register 2
  ...BASICS,
  decrypt: 'R[A[pc]] = T.decrypt',
  call: 'R[A[pc]] = R[A[pc]](R[A[pc] + 1], R[A[pc] + 2])',
  held: 'R[A[pc]] = stack',
  closure: `local p = R[B[pc]] stack = p[5] local n = #stack local ups = n > 0 and {} local f = maker(p, ups)
    R[A[pc]] = f if ups then for i = 1, n do ups[i] = R[p[5][i]] end end`,
  arguments: 'R[1], R[2] = ...',
  unlock: 'do return R[1] == "secret" and R[2] == "data" and P[1] or nil end',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  jump: 'pc = A[pc]',
}, [['constant', 1, 'hidden'], ['give', 1]], [['arguments'], ['unlock']],
[...load, ['decrypt', 1], ['constant', 3, 'data'], ['call', 1], ['closure', 1, 1], ...rest])
  .replace('return maker(', 'for _, p in ipairs(P) do p[5] = {} end T.decrypt = maker(P[2], {}) return maker(');

// main function of the exported program as text, and how many functions there are
function exported(source) {
  const globals = RT.mkGlobals(), program = exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
  const gaps = Object.values(program.fns).flatMap(f => f.failures.map(x => `${f.id}: ${x.msg}`));
  if (gaps.length) throw new Error(gaps.join('; '));
  return { text: Object.values(program.fns.main.blocks).map(b => show.block(b)).join('\n'), functions: Object.keys(program.fns).length };
}
suite.test('a function that is encrypted with a key from outside stays a call', () => {
  const { text, functions } = exported(encfunc([['global', 2, 'secret']], ['give', 1]));
  if (functions !== 1 || !/LPH_ENCFUNC\(\S+, "data"\)/.test(text) || text.includes('[5]')) throw new Error(`${functions} functions\n${text}`);
});
suite.test('encrypted data in a buffer is told by its size', () => {
  const source = encfunc([['global', 2, 'secret']], ['give', 1]).replace('R[A[pc] + 2])', 'R[A[pc] + 2], T.bytes)');
  const { text } = exported(source.replace('T.decrypt = maker(', 'T.bytes = buffer.create(24) T.decrypt = maker('));
  if (!/LPH_ENCFUNC\(\S+, "data", "<24 encrypted bytes>"\)/.test(text)) throw new Error(text);
});
suite.test('a function that is encrypted with a constant key is decrypted', () => {
  const { text, functions } = exported(encfunc([['constant', 2, 'secret']], ['give', 1]));
  if (functions !== 2 || /LPH_ENCFUNC/.test(text)) throw new Error(`${functions} functions\n${text}`);
});
suite.test('a wrong key is not an obstacle either', () => {
  const { text, functions } = exported(encfunc([['constant', 2, 'secret']], ['give', 1]).replace('R[1] == "secret"', 'R[1] == "other"'));
  if (functions !== 1 || !/LPH_ENCFUNC\(/.test(text)) throw new Error(`${functions} functions\n${text}`);
});
// Large programs decrypt their functions behind thousands of instructions: looking for the place where the key got lost means to evaluate all
// of them again for every place where paths meet, and the answer does not help.
suite.test('the search for a prototype that nobody can know does not start before everything else is done', () => {
  const globals = RT.mkGlobals(), source = encfunc([['global', 4, 'n'], ['branch', 4, 4], ['constant', 2, 'this'], ['jump', 5], ['constant', 2, 'that']], ['give', 1]);
  const world = new World({ main: RT.compile(parse(source), globals)()[0], globals }, { lenient: false }).run(), { graph, complete } = world.fns[0];
  if (!complete || graph.runs >= 2 * graph.order.length) throw new Error(`complete ${complete}, ${graph.runs} evaluations of ${graph.order.length} instructions`);
});
// A value that turns out to count the rounds of a loop is given up, with all that was evaluated for its first values. The function is only
// evaluated once more when they left something in the states of the instructions that stay.
suite.test('values that are given up do not cost another round', () => {
  const globals = RT.mkGlobals(), source = interpreter(COUNTING, [
    ['constant', 2, 0], ['global', 1, 'list'], ['each', 1, 6], ['skipEqual', 2, 2, 6], ['use', 3], ['add', 2, 2, 1], ['next', 3, 3], ['finish'], ['give', 2],
  ]);
  const world = new World({ main: RT.compile(parse(source), globals)()[0], globals }, { lenient: false }).run(), { graph, complete } = world.fns[0];
  if (!complete || !graph.kills || graph.passes > 1) throw new Error(`complete ${complete}, given up ${graph.kills}, rounds ${graph.passes}`);
});

// ---- what the tests of the program say about its values ----

const TESTS = {
  ...BASICS,
  type: 'R[A[pc]] = type(R[B[pc]])',
  abs: 'R[A[pc]] = math.abs(R[B[pc]])',
  length: 'R[A[pc]] = #R[B[pc]]',
  add: 'R[A[pc]] = R[A[pc]] + B[pc]',
  divide: 'R[A[pc]] = R[A[pc]] // B[pc]',
  unequal: 'if R[A[pc]] ~= B[pc] then pc = C[pc] end',
  below: 'if not (R[A[pc]] < B[pc]) then pc = C[pc] end',
  equal: 'R[A[pc]] = R[B[pc]] == C[pc]',
  branch: 'if R[A[pc]] then pc = B[pc] end',
  back: 'pc = A[pc]',
  jump: 'pc = R[A[pc]]',
  invalid: 'R[nil] = 1',
};
expect('a jump by a distance that can only be zero behind the test in front of it', interpreter(TESTS, [
  ['global', 1, 'n'], ['abs', 2, 1], ['below', 2, 2 ** 53, 7],
  ['divide', 2, 2 ** 56], ['add', 2, 7], ['jump', 2], ['invalid'],
  ['give', 1], ['invalid'],
]), 'r1 = n; R2_0 = math.abs(r1); r2 = R2_0.1; if not (r2 < 9007199254740992); else; r2 = 0; r2 = 7; return r1');

expect('a random number is between its limits', interpreter({
  ...TESTS,
  copy: 'R[A[pc]] = R[B[pc]]',
  random: 'R[A[pc]] = math.random(B[pc], C[pc])',
}, [
  ['random', 1, 3, 900], ['copy', 2, 1], ['divide', 2, 2 ** 40], ['add', 2, 6], ['jump', 2], ['invalid'], ['give', 1], ['invalid'],
]), 'R1_0 = math.random(3, 900); r1 = R1_0.1; r2 = r1; r2 = 0; r2 = 6; return r1');

expect('a question whose answer is known from the question before', interpreter(TESTS, [
  ['global', 1, 'value'], ['type', 2, 1], ['unequal', 2, 'table', 6],
  ['equal', 3, 2, '0'], ['branch', 3, 7], ['give', 1], ['give', 2], ['invalid'],
]), 'r1 = value; R2_0 = type(r1); r2 = R2_0.1; if (r2 ~= "table"); else; r3 = (r2 == "0"); return r1; return r2');

expect('the name of a type is a word', interpreter(TESTS, [
  ['global', 1, 'value'], ['type', 2, 1], ['equal', 3, 2, '0'], ['branch', 3, 8],
  ['equal', 3, 2, 'table'], ['branch', 3, 7], ['give', 1], ['give', 2], ['invalid'],
]), 'r1 = value; R2_0 = type(r1); r2 = R2_0.1; r3 = (r2 == "0"); r3 = (r2 == "table"); if r3; else; return r1; return r2');

expect('a length is never below zero', interpreter(TESTS, [
  ['global', 1, 'list'], ['length', 2, 1], ['below', 2, 0, 4], ['invalid'], ['give', 2],
]), 'r1 = list; r2 = #r1; return r2');

// The value changes on the way: the test behind the join is a real one.
expect('knowledge about a value ends where paths meet that disagree', interpreter(TESTS, [
  ['global', 1, 'kind'], ['unequal', 1, 'a', 3], ['global', 2, 'x'],
  ['equal', 3, 1, 'a'], ['branch', 3, 6], ['give', 1], ['give', 3],
]), 'r1 = kind; if (r1 ~= "a"); else; r2 = x; r3 = (r1 == "a"); if r3; else; return r1; return r3');
// t[3.0] is t[3]: builds for Lua 5.3 and later calculate positions with floats, and count through the steps of a handler with them
expect('program counter, opcode, register and loop bounds are floats', interpreter({
  constant: 'R[A[pc]] = B[pc]',
  give: 'do return R[A[pc]], R[A[pc] + 0.0] end',
  steps: 'local v for step = 10.0, 30.0, 10.0 do if step == 10.0 then v = B[pc] elseif step == 20.0 then R[A[pc] + 0.0] = v break end end',
  jump: 'pc = A[pc] + 0.0',
  patch: 'OPS[A[pc]] = B[pc] + 0.0',
}, [['patch', 3, 2], ['jump', 2], ['constant', 1, 5], ['give', 1]]), 'r1 = 5; return 5, 5', 'fivem');

// ---- the length of a list the program made ----

const LISTS = {
  ...TESTS,
  list: 'R[A[pc]] = { "x", "y" }',
  size: 'R[A[pc]] = #R[B[pc]]',
  put: 'R[A[pc]][R[B[pc]]] = C[pc]',
  get: 'R[A[pc]] = R[B[pc]][R[C[pc]]]',
  clear: 'for i = 1, R[B[pc]] do R[A[pc] + i] = false end',
};
expect('the program asks for the length of its list even if the answer is known', interpreter(LISTS, [
  ['list', 1], ['size', 2, 1], ['unequal', 2, 2, 7], ['put', 1, 2, 'z'], ['size', 3, 1], ['give', 3], ['invalid'],
]), 'r1 = {"x", "y"}; r2 = #r1; r1[r2] = "z"; r3 = #r1; return r3');

expect('the element behind a known length is known', interpreter(LISTS, [
  ['list', 1], ['size', 2, 1], ['add', 2, 1], ['put', 1, 2, 'z'], ['get', 3, 1, 2], ['unequal', 3, 'z', 8], ['give', 2], ['invalid'],
]), 'r1 = {"x", "y"}; r2 = #r1; r2 = (r2 + 1); r1[r2] = "z"; r3 = "z"; return r2');

expect('a loop of the interpreter runs as often as the length says', interpreter(LISTS, [
  ['list', 1], ['size', 2, 1], ['clear', 2, 2], ['give', 3],
]), 'r1 = {"x", "y"}; r2 = #r1; r3 = false; r4 = false; return false');

// a new table is the one in the register for everybody who holds it
expect('a table is filled through the local after it went into a register', interpreter({
  ...BASICS,
  make: 'local t = {} R[A[pc]] = t t[1] = B[pc]',
}, [['make', 1, 5], ['give', 1]]),
'r1 = {}; r1[1] = 5; return r1');

const ACROSS = {
  ...BASICS,
  make: 'args = {} R[A[pc]] = args',
  fill: 'args[1] = B[pc]',
  store: 'R[A[pc]][1] = B[pc]',
  get: 'R[A[pc]] = R[B[pc]][1]',
  peek: 'R[A[pc]] = args[1]',
};
expect('the same with a later instruction', interpreter(ACROSS, [['make', 1], ['fill', 0, 5], ['get', 2, 1], ['give', 2]]),
  'r1 = {}; v8 = r1; v8[1] = 5; r2 = 5; return 5');
expect('stored through the register, read through the local', interpreter(ACROSS, [['make', 1], ['store', 1, 5], ['peek', 2], ['give', 2]]),
  'r1 = {}; v8 = r1; r1[1] = 5; r2 = 5; return 5');

// an instruction of the compiler is spread over several of the interpreter: LOCAL = table.create | LOCAL = LOCAL(1) | R[1] = LOCAL | ...
expect('table.create in pieces is a constructor', interpreter({
  ...BASICS,
  prepare: 'args = T[4]',
  call: 'args = args(A[pc])',
  put: 'R[A[pc]] = args',
}, [['prepare'], ['call', 1], ['put', 1], ['give', 1]]).replace('"x" }, {}', 'table.create }, {}'),
'r1 = {}; v9 = r1; return r1');
// A constant is decoded from the operands of the instruction that reads it first, and the table keeps it. What stands there depends on the way.
const decoded = interpreter({
  ...BASICS,
  test: 'if R[A[pc]] then pc = B[pc] end',
  patch: 'B[A[pc]] = B[pc]',
  decoded: 'R[A[pc]] = K[pc]',
}, [['global', 1, 'flag'], ['test', 1, 3], ['patch', 4, 2], ['decoded', 2, 1], ['give', 2]]).replace('local function maker', `
    local WORDS, K = { "one", "two" }, nil
    K = setmetatable({}, { __index = function(t, i) local word = WORDS[P[1][3][i]] rawset(t, i, word) return word end })
    local function maker`);
expect('both ways to an instruction that is changed on one of them decode their own constant', decoded,
  'r1 = flag; if r1; else; r2 = "two"; return r2; r2 = "one"');

// The longest text of a script takes some million steps, and a decoder that is stopped on the way leaves what it works with half done.
const slow = steps => interpreter({ ...BASICS, decoded: 'R[A[pc]] = K[pc]' }, [['decoded', 1], ['give', 1]]).replace('local function maker', `
    local TEXTS, K = { "long" }, nil
    K = setmetatable({}, { __index = function(t, i) local text = table.remove(TEXTS) for _ = 1, ${steps} do end rawset(t, i, text) return text end })
    local function maker`);
expect('a constant that takes millions of steps to decode', slow(2e7), 'r1 = "long"; return "long"');
suite.test('a decoder that never ends is given up', () => {
  const started = Date.now();
  let message = 'complete';
  try { evaluate(slow('math.huge')); } catch (e) { message = e.message; }
  if (!/does not end/.test(message) || Date.now() - started > 10000) throw new Error(`${message}, ${Date.now() - started} ms`);
});

expect('a function the file defines in front of its program is a global of the script, not one of the interpreter',
  'request = function(url) print(url) end limit = 3 ' + interpreter({ ...BASICS, call: 'R[A[pc]](R[B[pc]], R[C[pc]])' },
    [['global', 1, 'request'], ['constant', 2, 'x'], ['global', 3, 'limit'], ['call', 1, 2, 3], ['give', 1]]),
  'r1 = request; r2 = "x"; r3 = limit; R4_0 = r1("x", r3); return r1');

suite.finish();

'use strict';
// Constants that had a variable in the source: lib/vm/constants.js on programs made by hand, and on what the evaluator makes of an interpreter.
const { E, S, T, Up, block, fn, program, printFn, functionsOf } = require('../lib/ir/ir');
const { nameConstants } = require('../lib/vm/constants');
const { Suite } = require('./harness');
const { parse } = require('../lib/lang/parser');
const { make } = require('../lib/lang/printer');
const { exportProgram } = require('../lib/vm/lift');
const { decompile } = require('../lib/dec');
const RT = require('../lib/rt/runtime');

const suite = new Suite('constants');
const expect = (label, functions, wanted) => suite.test(label, () => {
  const p = program('main', Object.fromEntries(functions.map(f => [f.id, f])));
  nameConstants(p);
  const lines = functionsOf(p).flatMap(f => printFn(f).split('\n').slice(1)).map(l => l.trim()).filter(l => l && !l.startsWith('['));
  if (lines.join('; ') !== wanted) throw new Error(`expected ${wanted}\n    got      ${lines.join('; ')}`);
});

const from = (e, origin) => Object.assign(e, origin); // a constant the interpreter read from there
const r = E.reg;
const isBelow = () => fn('F1', {
  parent: 'main', nparams: 1, nups: 1,
  blocks: { 0: block(0, [S.set(r(2), from(E.num(2300), { up: 1 }))], T.return([E.bin('<', E.param(1), from(E.num(2300), { r: 2 }))])) },
});
const main = (stmts, term = T.return([])) => fn('main', { blocks: { 0: block(0, stmts, term) } });
const capture = constant => S.set(r(3), E.closure('F1', [Up.val(constant)]));

expect('a captured constant is the variable it was captured from', [
  main([S.set(r(1), E.num(2300)), capture(from(E.num(2300), { r: 1 })), S.set(r(1), E.str('x')), S.set(r(4), from(E.str('x'), { r: 1 }))]),
  isBelow(),
], 'r1 = 2300; r3 = closure F1(=r1); r1 = "x"; r4 = "x"; return; r2 = u1; return p1 < r2');

expect('reads in the function around the closure are reads of the variable, too', [
  main([S.set(r(1), E.num(2300)), capture(from(E.num(2300), { r: 1 })), S.set(r(4), from(E.num(2300), { r: 1 }))], T.return([from(E.num(2300), { r: 4 })])),
  isBelow(),
], 'r1 = 2300; r3 = closure F1(=r1); r4 = r1; return r4; r2 = u1; return p1 < r2');

expect('a constant that nothing in the closure reads stays a constant', [
  main([S.set(r(1), E.num(5)), S.set(r(3), E.closure('F1', [Up.val(from(E.num(5), { r: 1 }))]))]),
  fn('F1', { parent: 'main', nups: 1, blocks: { 0: block(0, [], T.return([])) } }),
], 'r1 = 5; r3 = closure F1(=5); return; return');

expect('a register that holds the constant on one of two ways only is not the variable', [
  fn('main', { blocks: {
    0: block(0, [S.set(r(1), E.num(1))], T.if(E.global('x'), T.arm([S.set(r(1), E.num(2300))], T.goto(1)), T.arm([], T.goto(1)))),
    1: block(1, [capture(from(E.num(2300), { r: 1 }))], T.return([])),
  } }),
  isBelow(),
], 'r1 = 1; if x; r1 = 2300; -> 1; else; -> 1; r3 = closure F1(=2300); return; r2 = 2300; return p1 < 2300');

expect('a function inside of a function gets the variable passed on', [
  main([S.set(r(1), E.num(2300)), S.set(r(3), E.closure('F2', [Up.val(from(E.num(2300), { r: 1 }))]))]),
  fn('F2', { parent: 'main', nups: 1, blocks: { 0: block(0, [], T.return([E.closure('F1', [Up.val(from(E.num(2300), { up: 1 }))])])) } }),
  isBelow(),
], 'r1 = 2300; r3 = closure F2(=r1); return; return closure F1(=u1); r2 = u1; return p1 < r2');

const nil = origin => from(E.nil(), origin);
expect('a variable without a value that is called keeps its name', [
  main([S.set(r(1), E.nil()), S.set(r(2), nil({ r: 1 })), S.call(E.call(nil({ r: 2 }), [E.num(59)]))]),
], 'r1 = nil; r2 = r1; r2(59); return');

expect('so does one that is indexed', [
  main([S.set(r(1), E.nil()), S.setidx(nil({ r: 1 }), E.str('x'), E.num(1))], T.return([E.index(nil({ r: 1 }), E.str('y'))])),
], 'r1 = nil; r1.x = 1; return r1.y');

expect('nil in any other place is nil', [
  main([S.set(r(1), E.nil()), S.set(r(2), nil({ r: 1 })), S.call(E.call(E.global('print'), [nil({ r: 2 })]))], T.return([E.bin('==', nil({ r: 1 }), E.global('x'))])),
], 'r1 = nil; r2 = nil; print(nil); return nil == x');

expect('nil out of a register that is assigned on two ways', [
  fn('main', { blocks: {
    0: block(0, [], T.if(E.global('x'), T.arm([S.set(r(1), E.nil())], T.goto(1)), T.arm([S.set(r(1), E.nil())], T.goto(1)))),
    1: block(1, [S.call(E.call(nil({ r: 1 }), []))], T.return([])),
  } }),
], 'if x; r1 = nil; -> 1; else; r1 = nil; -> 1; nil(); return');

// while r4 < r1 do r4 = g() end: the evaluator knows what the first round compares, and gives it a copy of the test
const rounds = (first, { pc = 7, start = [S.set(r(4), E.num(1))] } = {}) => [fn('main', { blocks: {
  0: block(0, start, T.goto(1), 1),
  1: block(1, [], T.if(E.bin('<', first, r(1)), T.arm([], T.goto(2)), T.arm([], T.goto(4))), pc),
  2: block(2, [S.set(r(4), E.global('g'))], T.goto(3), 8),
  3: block(3, [], T.if(E.bin('<', r(4), r(1)), T.arm([], T.goto(2)), T.arm([], T.goto(4))), 7),
  4: block(4, [], T.return([]), 9),
} })];
const after = ' < r1; -> 2; else; -> 4; r4 = g; -> 3; if r4 < r1; -> 2; else; -> 4; return';
expect('the first round of a loop reads the variable, as the later ones do', rounds(from(E.num(1), { r: 4 })), 'r4 = 1; -> 1; if r4' + after);
expect('another instruction is no copy', rounds(from(E.num(1), { r: 4 }), { pc: 6 }), 'r4 = 1; -> 1; if 1' + after);
expect('a constant that comes from nowhere stays', rounds(E.num(1)), 'r4 = 1; -> 1; if 1' + after);
expect('so does one that the register may not hold', rounds(from(E.num(1), { r: 4 }), { start: [S.set(r(4), E.num(2))] }), 'r4 = 2; -> 1; if 1' + after);
expect('an instruction is no copy of itself', [
  fn('main', { blocks: { 0: block(0, [S.set(r(1), E.str('x')), S.call(E.call(E.global('f'), [from(E.str('x'), { r: 1 })])), S.set(r(1), E.global('g')), S.call(E.call(r(1), []))], T.return([]), 3) } }),
], 'r1 = "x"; f("x"); r1 = g; r1(); return');

const compared = copy => [
  fn('main', { blocks: {
    0: block(0, [S.set(r(1), E.num(1)), capture(from(E.num(1), { r: 1 })), copy(from(E.num(1), { r: 1 }))], T.goto(1)),
    1: block(1, [], T.if(E.bin('<=', E.num(3), E.var('v1')), T.arm([], T.goto(2)), T.arm([], T.goto(2)))),
    2: block(2, [], T.return([])),
  } }),
  fn('F1', { parent: 'main', nups: 1, blocks: { 0: block(0, [], T.return([from(E.num(1), { up: 1 })])) } }),
];
expect('a comparison of two constants is left for the decompiler to answer', compared(e => S.set(E.var('v1'), e)),
  'r1 = 1; r3 = closure F1(=r1); %v1 = 1; -> 1; if 3 <= %v1; -> 2; else; -> 2; return; return u1');

// The interpreter: a closure gets the list of the values it captures.
suite.test('the evaluator says where it read a constant', () => {
  const source = `
    local T = { { 1, 2, 3 }, { 4, 5, 6 } }
    local function maker(n, ups)
      local OPS = T[n]
      return function(...)
        local R, pc = {}, 1
        while true do
          local op = OPS[pc]
          if op < 4 then
            if op == 1 then R[2] = 2300 elseif op == 2 then R[3] = maker(2, { R[2] }) else return R[3] end
          elseif op == 4 then R[1] = ...
          elseif op == 5 then R[2] = ups[1]
          else return R[1] < R[2] end
          pc = pc + 1
        end
      end
    end
    return maker(1, {})`;
  const globals = RT.mkGlobals(), p = exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
  const text = decompile(p).main, got = make({}).blk(text.body).replace(/\s+/g, ' ').trim();
  const wanted = 'local v1 = 2300 return function(a2) return a2 < v1 end';
  if (got !== wanted) throw new Error(`expected ${wanted}\n    got      ${got}`);
});

// { opcode, a, b, c } for calls and members of values the evaluator knows
const operations = code => {
  const source = `
    local CODE = { ${code.map(i => `{ ${i.map(x => JSON.stringify(x)).join(', ')} }`).join(', ')} }
    local function made(ups) return function(x) return ups[1][1][ups[1][2]](x) end end
    return (function(code)
      return function(...)
        local R, pc = {}, 1
        while true do
          local ins = code[pc]
          local op = ins[1]
          if op == 1 then R[ins[2]] = ins[3]
          elseif op == 2 then R[ins[2]] = R[ins[3]]
          elseif op == 3 then R[ins[2]] = nil
          elseif op == 4 then R[ins[2]](R[ins[2] + 1])
          elseif op == 5 then R[ins[2]] = getfenv()[ins[3]]
          elseif op == 6 then R[ins[2]] = R[ins[3]][ins[4]]
          elseif op == 7 then R[ins[2]] = made({ { R, ins[3] } })
          else return end
          pc = pc + 1
        end
      end
    end)(CODE)`;
  const globals = RT.mkGlobals(), p = exportProgram({ main: RT.compile(parse(source), globals)()[0], globals });
  return make({}).blk(decompile(p).main.body).replace(/\s+/g, ' ').trim();
};
const reads = (title, code, wanted) => suite.test(title, () => {
  const got = operations(code);
  if (!wanted.test(got)) throw new Error(`expected ${wanted}\n    got      ${got}`);
});
const CRASH = [[2, 5, 1], [1, 6, 59], [4, 5], [8]]; // R[1](59)
reads('a call of a variable that is always empty', [[3, 1], ...CRASH], /^local (v\d+) \1\(59\)$/);
reads('the same variable in a function and outside', [[3, 1], [7, 3, 1], [5, 2, 'print'], [4, 2], ...CRASH], /^local (v\d+) .*return \1\(\w+\) end .*\b\1\(59\)$/);
// the script may have added the method to the library: the call stays, and so does what comes behind it
reads('a method that texts do not have', [[1, 1, 'text'], [6, 2, 1, 'Notify'], [2, 3, 1], [4, 2], [5, 2, 'print'], [1, 3, 1], [4, 2], [8]],
  /^\(?"text"\)?:Notify\(\) print\(1\)$/);
reads('a method that texts have', [[5, 2, 'print'], [1, 1, 'text'], [6, 3, 1, 'upper'], [4, 2], [8]], /^print\(string\.upper\)$/);

suite.finish();

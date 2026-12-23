'use strict';
// lib/dec/settled.js: constants the evaluator writes down although the variable has them already go, all others stay.
const { print } = require('../lib/lang/printer');
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const { E, S, T, block, fn, program } = require('../lib/ir/ir');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

const suite = new Suite('settled');
const r = E.reg, { num, str } = E, arm = to => T.arm([], T.goto(to)), test = (e, yes, no) => T.if(e, arm(yes), arm(no));
const set = (i, e) => S.set(r(i), e), less = (i, n) => E.bin('<', r(i), num(n));
let calls = 0;
/** r[to] = name(...) as two statements */
const ask = (to, name, ...args) => { calls++; return [S.mcall(`c${calls}`, E.call(E.global(name), args)), set(to, E.res(`c${calls}`, 1))]; };

/** A program that calls F1(n) for n = 0 ... 6 and prints what it returns. */
function programOf(blocks) {
  const own = {};
  for (const [id, [stmts, term]] of Object.entries(blocks)) own[id] = block(Number(id), stmts, term);
  return program('main', {
    main: fn('main', { blocks: {
      0: block(0, [set(1, E.closure('F1', [])), set(2, num(0))], T.goto(1)),
      1: block(1, [S.mcall('m1', E.call(r(1), [r(2)])), S.call(E.call(E.global('print'), [r(2), E.res('m1', 1)])), set(2, E.bin('+', r(2), num(1)))], test(less(2, 7), 1, 2)),
      2: block(2, [], T.return([])),
    } }),
    F1: fn('F1', { parent: 'main', nparams: 1, blocks: own }),
  });
}

function check(label, blocks, ...parts) {
  suite.test(label, () => {
    const ir = programOf(blocks), expected = runProgram(ir), ast = decompile(ir, { dialect: 'luau' });
    improve(ast, { dialect: 'luau', profile: 'roblox' });
    const text = print(ast, { dialect: 'luau' }), got = runSource(text);
    if (!same(expected, got)) throw new Error(`${firstDifference(expected, got)}\n${text}`);
    for (const part of parts) if (!part.test(text)) throw new Error(`missing ${part}:\n${text}`);
  });
}

// local i, found = 0, false; while i < 5 do if i == a then break end; i += 1; if i * i == a then found = true break end end; return found
const loop = mark => ({
  0: [[set(1, E.param(1)), set(2, num(0))], T.goto(1)],
  1: [[set(3, less(2, 5)), mark], test(r(3), 2, 6)],
  2: [[set(3, E.bin('==', r(2), r(1))), mark], test(r(3), 6, 3)],
  3: [[set(2, E.bin('+', r(2), num(1))), set(3, E.bin('*', r(2), r(2))), mark], test(E.bin('==', r(3), r(1)), 5, 1)],
  5: [[set(4, E.bool(true))], T.goto(6)],
  6: [[], T.return([r(4)])],
});
check('a value that is written down on every way out of a loop', loop(set(4, E.bool(false))), /local \w+ = false\s+while \w+ < 5/, /^(?![^]*= false[^]*= false)/);

check('another round of the loop begins with another value', {
  0: [[set(1, E.param(1)), set(2, num(0)), set(5, str(''))], T.goto(1)],
  1: [[set(4, str('a'))], test(less(2, 4), 2, 5)],
  2: [[set(5, E.bin('..', r(5), r(4)))], test(E.bin('==', r(2), r(1)), 3, 4)],
  3: [[set(4, str('b')), set(5, E.bin('..', r(5), r(4)))], T.goto(4)],
  4: [[set(2, E.bin('+', r(2), num(1))), set(5, E.bin('..', r(5), r(4)))], T.goto(1)],
  5: [[], T.return([E.bin('..', r(5), r(4))])],
});

check('a function that begins with a loop', {
  0: [[set(4, num(1)), ...ask(3, 'type', r(4)), set(2, E.bin('..', r(3), r(4)))], test(E.bin('==', E.param(1), num(3)), 1, 2)],
  1: [[set(4, num(2)), S.call(E.call(E.global('print'), [r(4)]))], T.return([r(2)])],
  2: [[S.call(E.call(E.global('print'), [r(2), r(4)]))], T.return([r(4)])],
});

check('nil is a new value in every round', {
  0: [[set(1, E.param(1)), set(2, num(0)), set(5, str(''))], T.goto(1)],
  1: [[set(4, E.nil())], test(E.bin('==', r(2), r(1)), 2, 3)],
  2: [[set(4, str('x'))], T.goto(3)],
  3: [[...ask(3, 'tostring', r(4)), set(5, E.bin('..', r(5), r(3))), set(2, E.bin('+', r(2), num(1)))], test(less(2, 4), 1, 4)],
  4: [[], T.return([r(5)])],
});

check('nil as one of two choices stays', {
  0: [[...ask(1, 'rawget', E.global('math'), E.param(1))], test(r(1), 1, 2)],
  1: [[set(4, r(1))], T.goto(3)],
  2: [[set(4, E.nil())], T.goto(3)],
  3: [[], T.return([r(4)])],
}, / or nil/);

suite.finish();

'use strict';
// Clean-up of exported functions (lib/vm/simplify.js) on small hand-written graphs.
const { simplifyFn } = require('../lib/vm/simplify');
const { isStack } = require('../lib/vm/registers');
const { Suite } = require('./harness');

const reg = i => ({ t: 'reg', i });
const set = (i, e) => ({ t: 'set', d: reg(i), e });
const global = v => ({ t: 'global', v });
const table = (...items) => ({ t: 'table', it: items.map(v => ({ k: null, v })) });
const vector = { t: 'call', f: global('Vector2.new'), a: [{ t: 'num', v: 1 }] };

/** Statements that are left of a function with one block. */
function simplified(stmts, result = []) {
  const fn = { id: 'main', entry: 1, blocks: { 1: { id: 1, stmts, term: { t: 'return', e: result } } } };
  simplifyFn(fn);
  return fn.blocks[fn.entry].stmts;
}

const suite = new Suite('simplify');
suite.test('a list of arguments that only the interpreter needed disappears', () => {
  const call = { t: 'mcall', id: '1', e: { t: 'call', f: global('print'), a: [vector] } };
  const left = simplified([set(8, table(vector)), call]);
  if (left.length !== 1 || left[0].t !== 'mcall') throw new Error(JSON.stringify(left));
});
suite.test('a value that is used stays', () => {
  const left = simplified([set(8, table(vector))], [reg(8)]);
  if (left.length !== 1 || left[0].t !== 'set') throw new Error(JSON.stringify(left));
});

const closure = (fn, ...registers) => ({ t: 'closure', fn, ups: registers.map(r => ({ kind: 'reg', r })) });
const call = (f, ...args) => ({ t: 'call', e: { t: 'call', f, a: args } });
/** F1 is a function of the author, F2 one that only hid a constant. */
const leaves = (label, stmts, wanted) => suite.test(label, () => {
  const fn = { id: 'main', entry: 1, blocks: { 1: { id: 1, stmts, term: { t: 'return', e: [] } } } };
  simplifyFn(fn, { fns: { F1: { kind: 'unknown' }, F2: { kind: 'protection' } } });
  const got = fn.blocks[fn.entry].stmts.map(s => s.t + (s.d ? s.d.i : '')).join(' ');
  if (got !== wanted) throw new Error(`expected ${wanted}, got ${got}`);
});
leaves('a function that the script never uses stays, one that hid a constant does not',
  [set(1, closure('F1')), set(2, closure('F2')), set(3, global('print')), call(reg(3))], 'set1 set3 call');
leaves('a captured register is an ordinary one as soon as it has a fresh cell',
  [set(1, reg(9)), set(2, closure('F1', 1)), call(reg(2)), { t: 'close', i: 1 }, set(1, table()), set(1, closure('F2')), set(1, reg(3))],
  'set1 set2 call close');

const local = n => ({ t: 'var', n });
const result = (id, i) => ({ t: 'res', id, i });
suite.test('the values of a loop that the interpreter runs with calls are its variables, no locals next to them', () => {
  // for k, v in pairs(r1) do print(v) end, with the state of the loop in locals of the interpreter
  const start = [{ t: 'mcall', id: '1', e: { t: 'call', f: global('pairs'), a: [reg(1)] } }];
  for (let i = 1; i <= 3; i++) start.push({ t: 'set', d: local(i), e: result('1', i) });
  const step = { t: 'mcall', id: '2', e: { t: 'call', f: local(1), a: [local(2), local(3)] } };
  const round = { stmts: [set(2, result('2', 1)), set(3, result('2', 2)), { t: 'set', d: local(3), e: result('2', 1) }], term: { t: 'goto', to: 3 } };
  const fn = {
    id: 'main', entry: 1, blocks: {
      1: { id: 1, stmts: start, term: { t: 'goto', to: 2 } },
      2: { id: 2, stmts: [step], term: { t: 'if', c: result('2', 1), a: round, b: { stmts: [], term: { t: 'goto', to: 4 } } } },
      3: { id: 3, stmts: [set(4, global('print')), set(5, reg(3)), call(reg(4), reg(5))], term: { t: 'goto', to: 2 } },
      4: { id: 4, stmts: [], term: { t: 'return', e: [] } },
    },
  };
  simplifyFn(fn);
  const text = JSON.stringify(fn.blocks);
  if (/"(named|unused)":true/.test(text)) throw new Error(text);
});
leaves('what a closure may notice stays', [set(2, closure('F1', 1)), set(1, reg(3)), call(reg(2))], 'set2 set1 call');

// Locals of the source are found by the registers they keep, which says nothing when the registers are no stack.
const block = (stmts, a = null, b = null) => ({ id: 1, stmts, term: a ? { t: 'if', c: reg(0), a, b } : { t: 'return', e: [] } });
const program = blocks => ({ fns: { main: { id: 'main', entry: 1, blocks } } });
suite.test('arguments behind the function: the registers are a stack', () => {
  if (!isStack(program({ 1: block([call(reg(4), reg(5), { t: 'num', v: 1 }, reg(7))], block([call(reg(2), reg(3))]), block([])) }))) throw new Error('not recognised');
});
suite.test('arguments anywhere: the registers are no stack', () => {
  if (isStack(program({ 1: block([call(reg(4), reg(5))], block([call(reg(9), reg(1), reg(4))]), block([call(global('print'), reg(3), reg(2))])) }))) throw new Error('taken for a stack');
});
// if (up1 ~= "a" or up2 == "b") and up3 == "c" then f() end: the operands keep their registers until the condition is decided
for (const [label, register, wanted] of [['operands of a condition with several parts are no locals', 1, ''], ['a local that is compared once is one', 2, '1']]) {
  suite.test(label, () => {
    const test = (r, op, text, a, b) => ({
      stmts: [set(r, { t: 'up', i: r, off: 0 })],
      term: { t: 'if', c: { t: 'bin', op, l: reg(r), r: { t: 'str', v: text } }, a: { stmts: [], term: { t: 'goto', to: a } }, b: { stmts: [], term: { t: 'goto', to: b } } },
    });
    const blocks = {
      1: test(1, '~=', 'a', 2, 3), 2: test(2, '==', 'b', 3, 5), 3: test(3, '==', 'c', 4, 5),
      4: { stmts: [set(register, { t: 'up', i: 4, off: 0 }), call(reg(register))], term: { t: 'goto', to: 5 } }, 5: { stmts: [], term: { t: 'return', e: [] } },
    };
    for (const id in blocks) blocks[id].id = +id;
    const fn = simplifyFn({ id: 'main', entry: 1, blocks });
    const got = [1, 2, 3].flatMap(id => fn.blocks[id].stmts.filter(s => s.named).map(s => s.d.i)).join(' ');
    if (got !== wanted) throw new Error(`named: '${got}' instead of '${wanted}'`);
  });
}
suite.test('without a stack only functions nobody uses count as locals', () => {
  const isUnused = inOrder => {
    const stmts = [set(1, closure('F1')), set(2, { t: 'res', id: '1', i: 1 }), set(3, global('print')), call(reg(3))];
    const fn = { id: 'main', entry: 1, blocks: { 1: { id: 1, stmts, term: { t: 'return', e: [] } } } };
    simplifyFn(fn, null, inOrder);
    return fn.blocks[1].stmts.filter(s => s.unused).map(s => s.d.i).join(' ');
  };
  if (isUnused(false) !== '1') throw new Error(`without: ${isUnused(false)}`);
  if (isUnused(true) !== '1 2') throw new Error(`with: ${isUnused(true)}`);
});

// ---- which values had a name in the source (registers.js) ----

const index = (o, k) => ({ t: 'index', o, k: { t: 'str', v: k } });
const compare = (op, l, r, a, b) => ({ t: 'if', c: { t: 'bin', op, l, r }, a: { stmts: [], term: { t: 'goto', to: a } }, b: { stmts: [], term: { t: 'goto', to: b } } });
const goto = to => ({ t: 'goto', to });
/** Numbers of the registers with a value that had a name; blocks: { id: [statements, terminator] }. */
const named = (label, blocks, wanted) => suite.test(label, () => {
  const fn = { id: 'main', entry: 1, blocks: {} };
  for (const id in blocks) fn.blocks[id] = { id: Number(id), stmts: blocks[id][0], term: blocks[id][1] };
  simplifyFn(fn);
  const got = Object.values(fn.blocks).flatMap(b => b.stmts).filter(s => s.named).map(s => s.d.i).join(' ');
  if (got !== wanted) throw new Error(`expected "${wanted}", got "${got}"`);
});
const END = { t: 'return', e: [] }, scratch = set(9, { t: 'nil' });
named('operands of "a.x == b or a.x == c" are no variables, whatever the VM does on its way between the tests', {
  1: [[set(1, global('input')), set(2, index(reg(1), 'Kind')), set(3, global('Mouse'))], compare('~=', reg(2), reg(3), 2, 3)],
  2: [[scratch], goto(4)],
  3: [[call(global('start'), reg(1))], goto(6)],
  4: [[set(4, index(reg(1), 'Kind')), set(5, global('Touch'))], compare('==', reg(4), reg(5), 5, 6)],
  5: [[scratch], goto(3)],
  6: [[], END],
}, '');
named('a value that is compared in one statement and keeps its register in the next one is a variable', {
  1: [[set(1, global('input')), set(2, index(reg(1), 'Kind')), set(3, global('Mouse'))], compare('~=', reg(2), reg(3), 2, 3)],
  2: [[scratch], goto(4)],
  3: [[call(global('start'), reg(1))], goto(4)],
  4: [[set(4, index(reg(1), 'Kind')), set(5, global('Touch'))], compare('==', reg(4), reg(5), 5, 6)],
  5: [[call(global('stop'), reg(1))], goto(6)],
  6: [[], END],
}, '2 3');
// if part.Parent and part.Name == "a" or part.Size then stop() end: the operand behind "or" lies above the others
const ifSet = (r, a, b) => ({ t: 'if', c: reg(r), a: { stmts: [], term: goto(a) }, b: { stmts: [], term: goto(b) } });
const grouped = second => ({
  1: [[set(2, index(global('part'), 'Parent'))], ifSet(2, 2, 3)],
  2: [[set(second, index(global('part'), 'Name'))], compare('==', reg(second), { t: 'str', v: 'a' }, 4, 3)],
  3: [[set(4, index(global('part'), 'Size'))], ifSet(4, 4, 5)],
  4: [[call(global('stop'))], goto(5)],
  5: [[], END],
});
named('an operand whose register the next one takes is no variable, wherever the operands behind "or" lie', grouped(2), '');
named('a variable keeps its register in the operands behind it', grouped(3), '2');
const distance = { t: 'un', op: '#', e: reg(2) }, YES = { t: 'true' };
const within = then => ({
  1: [[set(2, global('offset')), set(2, distance)], { t: 'if', c: { t: 'bin', op: '<=', l: reg(2), r: global('radius') }, a: { stmts: [], term: goto(2) }, b: { stmts: [], term: goto(3) } }],
  2: then,
  3: [[], END],
});
named('the constant that is returned lies behind the variable that was compared', within([[set(3, YES)], { t: 'return', e: [YES] }]), '2');
named('the constant that is returned lies in the register of the value that was compared', within([[set(2, YES)], { t: 'return', e: [YES] }]), '');
named('a constant that nobody needs proves nothing', within([[set(3, YES), call(global('stop'))], goto(3)]), '');
const owner = set(1, global('Client')), self = set(3, reg(1));
named('the function of a method call is no variable, even if its register is taken behind the call', {
  1: [[owner, self, set(2, index(reg(1), 'Notify')), call(reg(2), reg(3)), set(4, reg(1)), set(3, index(reg(1), 'Hide')), call(reg(3), reg(4))], END],
}, '');
named('a function that is copied for the call has a name', {
  1: [[owner, set(2, index(reg(1), 'Notify')), set(3, reg(2)), call(reg(3)), set(3, global('print')), call(reg(3), reg(1))], END],
}, '2');
// v14 keeps the registers of variables that only hold a constant (r3 here), but has no code for them
const behindCall = value => ({ 1: [[set(1, global('stop')), set(2, value), call(reg(2)), set(4, global('start')), call(reg(1), reg(4)), call(reg(4))], END] });
named('a function that is copied to be called once has no second name', behindCall(reg(1)), '');
named('a value that is called and keeps its register is a variable', behindCall(index(reg(1), 'now')), '2');
const behindMethod = halves => ({ 1: [[set(1, global('signal')), ...halves, call(reg(2), reg(3)), set(5, global('start')), call(reg(1), reg(5)), call(reg(5))], END] });
named('neither half of a method call is a variable', behindMethod([set(3, reg(1)), set(2, index(reg(1), 'Connect'))]), '');
named('neither half of a method call is a variable, method first', behindMethod([set(2, index(reg(1), 'Connect')), set(3, reg(1))]), '');
suite.finish();

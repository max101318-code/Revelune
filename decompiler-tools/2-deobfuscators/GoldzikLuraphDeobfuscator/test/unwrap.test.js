'use strict';
// The function of the obfuscator that starts the script (lib/vm/unwrap.js).
const { E } = require('../lib/ir/ir');
const { unwrapMain } = require('../lib/vm/unwrap');
const { Suite, runProgram } = require('./harness');

const { reg, num, global } = E;
const set = (i, e) => ({ t: 'set', d: reg(i), e });
const print = (...a) => ({ t: 'call', e: E.call(global('print'), a) });
const graph = blocks => Object.fromEntries(Object.entries(blocks).map(([id, [stmts, term]]) => [id, { id, stmts, term, pc: null }]));
const fn = (id, blocks, more = {}) => ({
  id, parent: null, nparams: 0, vararg: false, nups: 0, entry: 'entry', blocks: graph(blocks), complete: true, failures: [], kind: 'user', ...more,
});
const program = (...fns) => ({ main: fns[0].id, fns: Object.fromEntries(fns.map(f => [f.id, f])), target: 'lua51', notes: [] });
const copy = x => JSON.parse(JSON.stringify(x));

const suite = new Suite('unwrap');

const environment = global('getfenv()');
const place = key => E.index(environment, num(key)), store = (key, v) => ({ t: 'setidx', o: environment, k: num(key), v });
/** main keeps the script under a number and calls it; `more`: statements in front of the call. */
const wrapped = (body, { key = 1337, loaded = key, more = [], args = [], results = [E.mres('c')], script = {} } = {}) => program(
  fn('main', {
    entry: [[
      set(0, E.closure('script', [])),
      store(key, reg(0)),
      set(0, place(loaded)),
      ...more,
      { t: 'mcall', id: 'c', e: E.call(reg(0), args) },
    ], { t: 'return', e: results }],
  }, { vararg: true }),
  fn('script', { entry: [body, { t: 'return', e: [] }] }, { parent: 'main', ...script }),
);

function check(label, source, expected) {
  suite.test(label, () => {
    const changed = copy(source), done = unwrapMain(changed), left = Object.values(changed.fns);
    if (done !== expected) throw new Error(done ? 'was unwrapped' : 'was not recognised');
    if (left.length !== (expected ? 1 : 2) || left[0].id !== 'main' || left[0].parent !== null) throw new Error(`left: ${left.map(f => f.id)}`);
    const a = runProgram(source), b = runProgram(changed);
    if (!a.out || a.out !== b.out) throw new Error(`printed ${JSON.stringify(b)} instead of ${JSON.stringify(a)}`);
  });
}

const hello = [print(E.str('hello'))], clear = [store(1337, E.nil())], all = [E.va(1)];
check('script behind a number in the environment', wrapped(hello), true);
check('its results are dropped', wrapped(hello, { results: [] }), true);
check('the place is cleared, arguments are passed on', wrapped([print(E.str('!'), E.va(1))], { more: clear, args: all, script: { vararg: true } }), true);
check('a script that reads arguments it never gets', wrapped([print(E.str('!'), E.va(1))], { script: { vararg: true } }), false);
check('the script sees the place', wrapped([...hello, print(E.bin('==', place(1337), E.nil()))]), false);
check('the script sees that the place is empty', wrapped([...hello, print(E.bin('==', place(1337), E.nil()))], { more: clear }), true);
check('results that are not those of the script', wrapped(hello, { results: [num(1)] }), false);
check('another place is cleared', wrapped(hello, { more: [store(9, E.nil())] }), false);

suite.finish();

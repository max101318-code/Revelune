'use strict';
// lib/vm/pe/merge.js: which variants of an instruction can stand for another one is found out without comparing all pairs.
const { Suite } = require('./harness');
const { Index } = require('../lib/vm/pe/merge');
const { UNK } = require('../lib/vm/pe/values');

const suite = new Suite('variants');
const explorer = { value: (state, c) => state[c] };
/** A variant with a state (component -> value) that was kept apart from the others because of the components `asked`. */
const variant = (state, asked) => ({ state, place: { up: asked.reduceRight((up, comp) => ({ comp, up }), null) } });
const NEEDED = 100; // the code behind an instruction needs the components below
const needs = { hasContent: (n, c) => c < NEEDED };
const found = (list, state) => new Index(explorer, needs, list).candidates(variant(state, [])).map(y => list.indexOf(y)).join();

const list = [variant({ 1: UNK, 2: 7 }, [1]), variant({ 1: 20, 2: 7 }, [1, 2]), variant({ 1: 10, 2: 7 }, [1]), variant({ 1: 20, 2: 8 }, [1, 2]), variant({ 1: 'a' }, [1])];
suite.check('a number has to be the same one, everything else is left to covers()', found(list, { 1: 20, 2: 8 }) === '0,3,4', found(list, { 1: 20, 2: 8 }));
suite.check('a value that is not known is no number', found(list, { 1: UNK, 2: 7 }) === '0,4', found(list, { 1: UNK, 2: 7 }));
suite.check('0 and -0 are the same number', found([variant({ 1: 0 }, [1])], { 1: -0 }) === '0', '');
const idle = [variant({ [NEEDED]: 5 }, [NEEDED])];
suite.check('a number nobody needs does not count', found(idle, { [NEEDED]: 6 }) === '0', found(idle, { [NEEDED]: 6 }));

// the same as a look at every pair, in the order of the list
let seed = 7;
const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const value = () => [1, 2, 3, 'x', UNK, undefined][random(6)];
const many = Array.from({ length: 300 }, () => variant({ 1: value(), 2: value(), 3: value(), [NEEDED]: value() }, [[1], [1, 2], [3, 1], [NEEDED, 2], []][random(5)]));
const asked = y => { const all = []; for (let t = y.place.up; t; t = t.up) all.push(t.comp); return all; };
const possible = (y, state) => asked(y).every(c => c >= NEEDED || typeof y.state[c] !== 'number' || y.state[c] === state[c]);
for (let round = 0; round < 50; round++) {
  const state = { 1: value(), 2: value(), 3: value(), [NEEDED]: value() }, all = many.flatMap((y, i) => (possible(y, state) ? [i] : [])).join();
  if (found(many, state) !== all) { suite.check(`random states, round ${round}`, false, JSON.stringify(state)); break; }
}
suite.check('random states', true, '');
suite.finish();

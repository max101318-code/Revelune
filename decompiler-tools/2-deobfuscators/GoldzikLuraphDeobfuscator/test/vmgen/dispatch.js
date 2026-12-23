'use strict';
/*
 * The statement of an interpreter that finds the handler of an opcode.
 *
 *   dispatch(cases, { form, rng, op })    cases: [{ number, body }], op: name of the variable with the opcode
 *     form  'chain'   if op == 3 then ... elseif op == 7 then ...
 *           'binary'  nested comparisons that halve the range
 *           'mixed'   the same with every way to write a comparison and with empty branches, as Luraph v14 does it
 */
const { shuffle } = require('./text');

const branch = (condition, yes, no) => `if ${condition} then\n${yes}\nelse\n${no}\nend`;

function dispatch(cases, { form, rng, op = '$op' }) {
  if (form === 'chain') {
    return shuffle(cases, rng).map((c, i) => `${i ? 'elseif' : 'if'} ${op} == ${c.number} then\n${c.body}`).join('\n') + '\nend';
  }
  // low: handlers of the numbers below n, high: those from n on
  const split = (n, low, high) => {
    const forms = [() => branch(`${op} >= ${n}`, high, low), () => branch(`${op} < ${n}`, low, high)];
    if (form === 'mixed') {
      forms.push(() => branch(`not (${op} < ${n})`, high, low), () => branch(`not (${op} >= ${n})`, low, high));
      forms.push(() => branch(`${op} <= ${n - 1}`, low, high), () => branch(`not (${op} <= ${n - 1})`, high, low), () => branch(`${op} > ${n - 1}`, high, low));
    }
    return rng.pick(forms)();
  };
  const either = (n, own, other) => {
    const forms = [() => branch(`${op} == ${n}`, own, other), () => branch(`${op} ~= ${n}`, other, own)];
    if (form === 'mixed') forms.push(() => `if ${op} ~= ${n} then\n${other}\nelseif ${op} == ${n} then\n${own}\nend`);
    return rng.pick(forms)();
  };
  const search = list => {
    if (list.length === 1) return list[0].body;
    if (list.length === 2 && rng.chance(0.6)) {
      const first = rng.int(2);
      return either(list[first].number, list[first].body, list[1 - first].body);
    }
    const at = Math.max(1, Math.min(list.length - 1, Math.floor(list.length / 2) + rng.range(-1, 1)));
    return split(list[at].number, search(list.slice(0, at)), search(list.slice(at)));
  };
  return search(cases.slice().sort((x, y) => x.number - y.number));
}

module.exports = { dispatch };

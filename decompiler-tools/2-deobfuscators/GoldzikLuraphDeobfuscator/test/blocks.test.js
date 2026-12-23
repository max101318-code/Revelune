'use strict';
// Blocks for functions with more local variables than a host allows (lib/dec/idioms/blocks.js).
const { Suite } = require('./harness');
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { peakLocals } = require('../lib/dec/scope');
const { addBlocks, MAX_LOCALS } = require('../lib/dec/idioms/blocks');
const RT = require('../lib/rt/runtime');

const suite = new Suite('blocks');
const same = (label, got, wanted) => suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\n');

/** What a source does: everything it hands to note(), or its error. */
function run(source) {
  const globals = RT.mkGlobals('lua54'), rt = RT.runtimeOf(globals), notes = [];
  globals.note = (...values) => { notes.push(values.map(RT.tostr).join(' ')); return [values[0]]; };
  RT.R.fuel = 1e6;
  try {
    rt.load(source, '=test')();
  } catch (e) {
    notes.push(`error ${e.value === undefined ? e.message : RT.tostr(e.value)}`);
  } finally {
    RT.R.fuel = Infinity;
  }
  return notes.join('\n');
}

/** The source with blocks; checks that every function fits and that the program does the same. */
function withBlocks(label, source) {
  const ast = parse(source), blocks = ast.funcs.reduce((n, f) => n + addBlocks(f), 0), text = print(ast, { dialect: 'lua54' });
  const peak = Math.max(...parse(text).funcs.map(peakLocals));
  suite.check(`${label}: fits`, peak <= MAX_LOCALS, `${peak} variables`);
  same(`${label}: behaviour`, run(text), run(source));
  return { text, blocks };
}

suite.test('a function that fits stays as it is', () => {
  const source = lines(MAX_LOCALS, i => `local v${i} = ${i}`) + '\nnote(v0, v199)';
  const { text, blocks } = withBlocks('200 variables', source);
  same('no block', blocks, 0);
  same('text', text.replace(/\s+/g, ' ').trim(), source.replace(/\s+/g, ' '));
});
suite.test('short-lived variables', () => {
  const { text, blocks } = withBlocks('260 variables', lines(260, i => `local v${i} = ${i} note(v${i})`));
  same('one block', blocks, 1);
  same('as short as possible', text.split('\n').filter(l => /^\s+local/.test(l)).length, 62);
});
suite.test('a variable that is needed behind the block', () => {
  const source = `local key = note("k")\n${lines(100, i => `local v${i} = ${i} note(v${i})`)}\nlocal function twice(n) if n > 1 then return twice(n - 1) .. key end return key end
${lines(110, i => `local w${i} = twice(2) note(w${i}, key)`)}\n${lines(130, i => `local x${i} = ${i}`)}\nnote(twice(3)${lines(130, i => `, x${i}`)})`;
  withBlocks('function', source);
  const { text } = withBlocks('values', `${lines(90, i => `local a${i}, b${i} = ${i}, note(${i})`)}\n${lines(90, i => `local c${i} = b${i * 40 % 90} + 1 note(c${i})`)}`);
  suite.check('declared in front', /^local b\d+(?:, a\d+)*.*\ndo$/m.test(text) || /^do$/m.test(text), text.slice(0, 400));
});
suite.test('too many variables in a nested list, and a condition that sees them', () => {
  withBlocks('repeat', `local n = 0 ${lines(60, i => `local a${i} = ${i}`)} repeat n = n + 1\n${lines(170, i => `local v${i} = ${i} + n note(v${i})`)}\nuntil v169 > 170 note(a59, n)`);
  withBlocks('loops', `for i = 1, 2 do for k, x in pairs({ 5, 6 }) do ${lines(210, i => `local v${i} = x + ${i} if v${i} % 7 == 0 then note(i, k, v${i}) end`)} end end`);
});
suite.test('labels stay where they can be reached', () => {
  const part = (name, n) => lines(n, i => `local ${name}${i} = ${i} note(${name}${i})`);
  withBlocks('goto', `local again = true ${part('a', 90)}\n::back:: ${part('b', 40)}\nif again then again = false goto back end ${part('c', 90)}`);
});
suite.test('random programs', () => {
  let state = 12345;
  const random = n => (state = (state * 1103515245 + 12345) % 2147483648) % n;
  for (let program = 0; program < 12; program++) {
    const names = ['z'], out = ['local z = 1'];
    for (let i = 0; i < 330; i++) {
      const old = () => names[Math.max(0, names.length - 1 - random(random(8) ? 6 : names.length))], name = `v${i}`;
      const kind = random(12);
      if (kind === 0) out.push(`local function ${name}(n) ${old()} = n return n end`, `note(${name}(${i}))`);
      else if (kind === 1) out.push(`local ${name}`, `if note(${i}) > ${random(330)} then ${name} = ${i} end`);
      else if (kind === 2) out.push(`local ${name}, ${name}b = note(${i}), ${i} * 2`, `note(${name}b)`);
      else out.push(`local ${name} = { ${old()}, ${i} }`, `note(type(${old()}), ${name}[2])`);
      names.push(name);
    }
    withBlocks(`program ${program}`, out.join('\n'));
  }
});

suite.finish();

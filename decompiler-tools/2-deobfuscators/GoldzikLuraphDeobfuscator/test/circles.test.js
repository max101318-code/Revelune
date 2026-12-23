'use strict';
// Variables that are made from each other, like the registers of a virtual machine an author had put into the script: no pass that follows a
// variable to its values may run in a circle. Random programs without any sense go through all passes on the tree.
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { removeProtection } = require('../lib/dec/cleanup');
const { improve } = require('../lib/dec/idioms');
const { renameLocals } = require('../lib/dec/names');
const { random } = require('./minicompiler');
const { Suite } = require('./harness');

const PROGRAMS = 300;
const MAX_DEPTH = 5;
// V is a variable, M the name of a member, E an expression, S a statement
const MEMBERS = ['Parent', 'Name', 'new', 'char', 'Connect', 'Clone', 'x'];
const EXPRESSIONS = [
  'V', 'V', 'V', 'V[1]', 'V[2]', 'V.M', '{ E, E }', '{ V() }', '{ V(E) }', '{ M = E, E }', 'V()', 'V(E)', 'V:M(E)', 'function(V) S return E end',
  '(V .. E)', '(V and E)', '(V or E)', '(V + E)', '#V', 'not V', '1', 'nil', '"text"', '"https://example.com/main.lua"',
  'pcall(V, E)', 'select(2, E)', 'assert(V, "x")', 'setmetatable(V, E)', 'setmetatable(E, { __index = V })', 'setfenv(V, E)', 'coroutine.wrap(V)',
  'string.gsub(V, "a", E)', 'string.char(V)', 'table.unpack(V)', 'bit32.bxor(V, E)', 'loadstring(V)()',
  'Instance.new("Part", V)', 'game:GetService(E)', 'game:HttpGet(V)',
];
const STATEMENTS = [
  'V = E;', 'V = E;', 'V = E;', 'V, V = E, E;', 'V[1] = E;', 'V.M = E;', 'V(E);', 'V:M(E);', 'local V = E;', 'if E then S S else S end',
  'while E do S S end', 'repeat S until E;', 'for i = 1, E do S end', 'for k, w in E do V = w; S end',
];

function program(seed) {
  const rng = random(seed), variables = Array.from({ length: 2 + rng.int(5) }, (_, i) => `v${i}`);
  const fill = (text, depth) => text.replace(/\b[VMES]\b/g, what => {
    if (what === 'M') return rng.pick(MEMBERS);
    if (what === 'V' || depth === MAX_DEPTH) return what === 'S' ? '' : rng.pick(variables);
    return fill(rng.pick(what === 'E' ? EXPRESSIONS : STATEMENTS), depth + 1);
  });
  const lines = Array.from({ length: 10 + rng.int(20) }, () => fill('S', 0));
  return `local ${variables} = ${variables.map(() => fill('E', 2))}\n${lines.join('\n')}\nprint(${variables})`;
}

const suite = new Suite('circles');
suite.test(`${PROGRAMS} programs with variables that are made from each other`, () => {
  for (let seed = 1; seed <= PROGRAMS; seed++) {
    const source = program(seed), ast = parse(source);
    try {
      removeProtection(ast);
      improve(ast);
      renameLocals(ast);
      parse(print(ast));
    } catch (e) {
      throw new Error(`seed ${seed}: ${e.stack.split('\n').slice(0, 4).join('\n')}\n${source}`);
    }
  }
});
suite.finish();

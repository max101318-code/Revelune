'use strict';
// lib/lang/dialects.js: which dialects a program fits, and what makes it unfit for one
const { parse } = require('../lib/lang/parser');
const { DIALECTS, dialectsOf, foreign } = require('../lib/lang/dialects');
const { FEATURES } = require('../lib/dec/dialect');
const { syntaxOf } = require('../lib/lang/literals');
const { Suite } = require('./harness');

const suite = new Suite('dialects');
const check = (text, expected) => suite.check(text, dialectsOf(parse(text)).join(' ') === expected, dialectsOf(parse(text)).join(' '));

check('local a = 1', DIALECTS.join(' '));
check('while x do continue end', 'luau');
check('x += 1', 'luau cfx');
check('goto e ::e::', 'luajit lua52 lua53 lua54 cfx');
check('return a // b', 'luau lua53 lua54 cfx');
check('return a & b, a << 1', 'lua53 lua54 cfx');
check('return if a then b else c', 'luau');
check('return 10LL', 'luajit');
check('local function f() return function() x += 1 end end', 'luau cfx');

// Luau drops every underscore of a numeral before it looks at it, the others know none
for (const [text, value] of [['0_B1_0', 2], ['0__x_F_F', 255], ['1_000', 1000], ['0_XE-2', 12]]) {
  const { r: [e] } = parse(`return ${text}`).main.body[0], got = e.t === 'bin' ? e.l.v - e.r.v : e.v;
  suite.check(`numeral ${text}`, got === value, String(got));
}

// Lua 5.1 knows neither \\x nor \\z nor \\u: there the letter stands for itself, like every other one
const textIn = (source, dialect) => parse(source, { dialect }).main.body[0].r[0].v;
for (const [text, modern, old] of [
  ["'\\x41\\z  b'", 'Ab', 'x41z  b'], ["'\\u{48}i'", 'Hi', 'u{48}i'], ["'\\d\\_\\65\\n'", 'd_A\n', 'd_A\n'], ["'a\\\n\\zb'", 'a\nb', 'a\nzb'],
]) {
  for (const dialect of ['any', 'luau', 'luajit', 'cfx', 'lua51']) {
    const got = textIn(`return ${text}`, dialect), expected = dialect === 'lua51' ? old : modern;
    suite.check(`${JSON.stringify(text)} in ${dialect}`, got === expected, JSON.stringify(got));
  }
}
const old = parse("return '__\\105\\110\\d\\101\\x'", { dialect: 'lua51' });
suite.check('what was read as Lua 5.1 fits nothing else', dialectsOf(old).join(' ') === 'lua51', dialectsOf(old).join(' '));

const strange = (text, dialect) => foreign(parse(text), dialect).map(x => `${x.what} ${x.line}`).join(', ');
const text = 'local a = 1\nfor i = 1, 3 do\n  if a then continue end\n  a += i\n  a += 1\nend\nreturn a // 2';
for (const [dialect, expected] of [
  ['luau', ''],
  ['lua51', 'continue 3, a compound assignment 4, the operator // 7'],
  ['cfx', 'continue 3'],
]) suite.check(`foreign to ${dialect}`, strange(text, dialect) === expected, strange(text, dialect));

// the decompiler and the printer know the same dialects
for (const name of DIALECTS) suite.check(name, FEATURES[name] !== undefined && syntaxOf(name).dialect === name, 'unknown somewhere');
suite.finish();

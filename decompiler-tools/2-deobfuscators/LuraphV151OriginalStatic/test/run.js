'use strict';
// Unit tests for src/unwrap.js (loadstring-logger dump support). Run: npm test
const assert = require('assert');
const { unwrapLoadstringDump, decodeQuoted } = require('../src/unwrap');

const chunk = 'return setmetatable({[48]=type,y=[=[LPH#' + 'abcdefghij'.repeat(60) + ']=]},{}):m7(...);';
const esc = chunk.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

// escape decoding
assert.strictEqual(decodeQuoted('a\\n\\065\\x41\\\\\\"z'), 'a\nAA\\"z');
assert.strictEqual(decodeQuoted('\\z   \n  x'), 'x');

// quoted-literal dump
let r = unwrapLoadstringDump(`--[[ logger ]]\nlocal ok = pcall(function()\n local l = loadstring("${esc}")()\nend)`);
assert(r && r.source === chunk, 'quoted dump should decode to the chunk');

// long-bracket dump
r = unwrapLoadstringDump(`local l = loadstring([==[${chunk}]==])()`);
assert(r && r.source === chunk, 'long-bracket dump should decode to the chunk');

// ordinary scripts and big loaders must be left alone
assert.strictEqual(unwrapLoadstringDump('print(1)\n'.repeat(50) + 'loadstring("return 1")()'), null);
assert.strictEqual(unwrapLoadstringDump('return setmetatable({[48]=type},{})'), null);

console.log('unwrap tests passed');

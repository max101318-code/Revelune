'use strict';
const assert = require('assert');
const { classify, classifyBuffer, BYTECODE_EXTENSIONS } = require('../src/bytecode');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const lua51 = Buffer.concat([Buffer.from([0x1b, 0x4c, 0x75, 0x61, 0x51, 0x00]), Buffer.alloc(64, 7)]);
const lua54 = Buffer.concat([Buffer.from([0x1b, 0x4c, 0x75, 0x61, 0x54, 0x00]), Buffer.alloc(64, 7)]);
const luajit = Buffer.concat([Buffer.from([0x1b, 0x4c, 0x4a, 0x02]), Buffer.alloc(64, 7)]);
const luau = Buffer.concat([Buffer.from([0x0e, 0x03, 0x00, 0x00]), Buffer.alloc(64, 7)]);

t('Lua 5.1 header', () => {
  const r = classifyBuffer(lua51);
  assert.strictEqual(r.kind, 'lua'); assert.strictEqual(r.version, 0x51); assert.ok(r.label.includes('5.1'));
});
t('Lua 5.4 header', () => assert.ok(classifyBuffer(lua54).label.includes('5.4')));
t('LuaJIT header', () => {
  const r = classifyBuffer(luajit);
  assert.strictEqual(r.kind, 'luajit'); assert.strictEqual(r.version, 2);
  assert.strictEqual(classifyBuffer(Buffer.from([0x1b, 0x4c, 0x4a, 0x01])).version, 1);
  assert.strictEqual(classifyBuffer(Buffer.from([0x1b, 0x4c, 0x4a])), null);
  assert.strictEqual(classifyBuffer(Buffer.from([0x1b, 0x4c, 0x4a, 0x03])), null);
});
t('Luau header: the bare BCVersion byte, no magic string', () => {
  const r = classifyBuffer(luau);
  assert.strictEqual(r.kind, 'luau'); assert.strictEqual(r.version, 14);
  assert.ok(r.label.includes('BCVersion 14'), r.label);
  // v3 is the oldest version the format ever shipped, and the byte after it is the proto
  // count, not a letter; both sides of the text-free bound are pinned here.
  assert.strictEqual(classifyBuffer(Buffer.from([0x06, 0x03, 0, 0, 1, 2, 3, 4])).version, 6);
  assert.strictEqual(classifyBuffer(Buffer.from([0x09, 0x00, 0x6c, 0x6f, 0x63])), null);
  // version 0 is the compilation-error container and 15-16 is past every loader we ship
  assert.strictEqual(classifyBuffer(Buffer.from([0x00, 0x05, 0x6c, 0x75, 0x61, 0x75])), null);
  assert.strictEqual(classifyBuffer(Buffer.from([0x11, 0x03, 0x00, 0x00])), null);
});
t('plain source is not bytecode', () => {
  assert.strictEqual(classify('-- hi\nprint(1)'), null);
  assert.strictEqual(classifyBuffer(Buffer.from('print(1)')), null);
  assert.strictEqual(classify(''), null);
  assert.strictEqual(classify(null), null);
});
t('latin1 strings classify like buffers (deob.js reads inputs as latin1)', () => {
  const asLatin1 = lua51.toString('latin1');
  const r = classify(asLatin1);
  assert.ok(r && r.kind === 'lua' && r.version === 0x51);
  assert.ok(classify(luau.toString('latin1')).kind === 'luau');
});
t('truncated magic is handled', () => {
  assert.strictEqual(classifyBuffer(Buffer.from([0x1b, 0x4c])), null); // too short
  const r = classifyBuffer(Buffer.from([0x1b, 0x4c, 0x75, 0x61]));
  assert.ok(r && r.kind === 'lua' && r.version === null);
});
t('bytecode extensions are exposed for the CLI', () => {
  assert.deepStrictEqual(BYTECODE_EXTENSIONS, ['.luac', '.luauc', '.ljbc', '.bin']);
});
console.log(n + ' tests passed');

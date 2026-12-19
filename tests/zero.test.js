'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const zero = require('../src/zero_obf');
const vm = require('../src/exprvm');
const fmt = require('../src/luafmt');
const { fingerprint } = require('../src/fingerprint');
let n = 0; const failed = [];
// fail-soft: one red case must not hide the `ok <name>` lines after it (see verify.test.js)
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

// ---- build a small script in the same shape the real obfuscator emits ----
const KEY = [15, 182, 64, 134, 237, 153, 49, 21, 164, 159, 117, 243, 184, 173, 238, 54];
function build(strings, body, { header = true } = {}) {
  const seeds = strings.map((_, i) => (i * 37 + 11) % 256);
  const ciphers = strings.map((s, i) => [...zero.rc4(KEY, seeds[i], Buffer.from(s, 'latin1'))]);
  const lines = [];
  if (header) lines.push('-- This file was protected using ZERO Obfuscator v2.0');
  lines.push(
    'local _nc=string.char local _dbgd=false pcall(function() local c0=os.clock() local s=0 for i=1,20000 do s=s+i%7 end local c1=os.clock() if c1-c0>0.25 then _dbgd=true end end) ' +
    `local _K={${KEY.join(',')}} local _X=bit32 and bit32.bxor or function(a,b) return a end ` +
    'local _Z=function(s,c) local k={} for i=1,#_K do k[i]=(_K[i]+s)%256 end local s2={} for i=0,255 do s2[i]=i end local j=0 local l=#_K ' +
    'for i=0,255 do j=(j+s2[i]+k[i%l+1])%256 s2[i],s2[j]=s2[j],s2[i] end local o={} local a=0 local b=0 ' +
    'for p=1,#c do a=(a+1)%256 b=(b+s2[a])%256 s2[a],s2[b]=s2[b],s2[a] o[p]=_nc(_X(c[p],s2[(s2[a]+s2[b])%256])) end return table.concat(o) end ' +
    `local _M={} local _S={${seeds.join(',')}} local _C={${ciphers.map((c) => '{' + c.join(',') + '}').join(',')}} ` +
    'local _F=function(i) local v=_Z(_S[i],_C[i]) _M[i]=v return v end ' +
    'local _V=function(bc,env) local st={} local sp=0 local pc=1 local n=#bc;while pc<=n do local I=bc[pc] pc=pc+1 local op=I[1]; if op=="P" then sp=sp+1 st[sp]=I[2] end end return st[sp] end ');
  lines.push(body);
  return lines.join('\n');
}
// ---- v2.21 shape: the key schedule gains a second static table -------------
// Measured on a real v2.21 shell (strength corpus `zero_offline`): the loop body reads
//   k[i] = (KEY[i] + ROUND2[((i-1)%8)+1] + s) % 256
// and ROUND2 is filled by indexed assignments whose right-hand sides are pure bit32
// expressions over literals, i.e. it is statically decidable.  The fields are emitted
// exactly as the builder writes them so the regexes are exercised, not approximated.
const R2_RAW = [['band', 172, 210], ['bxor', 220, 67], ['lrotate', 34, 26], ['bor', 231, 140],
  ['lrotate', 164, 4], ['lrotate', 69, 3], ['bxor', 237, 32], ['bxor', 213, 32]];
const R2 = R2_RAW.map(([op, a, b]) =>
  ({ band: (a & b), bxor: (a ^ b), bor: (a | b), lrotate: ((a << b) | (a >>> (32 - b))) })[op] % 256);
// independent implementation of the v2.21 keystream, so the fixture is not encrypted
// with the very function under test
function rc4v221(key, round2, seed, data) {
  const k = key.map((x, i) => (x + round2[i % round2.length] + seed) % 256);
  const s = new Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0; const l = k.length;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + k[i % l]) % 256; [s[i], s[j]] = [s[j], s[i]]; }
  let a = 0, b = 0; const out = Buffer.alloc(data.length);
  for (let p = 0; p < data.length; p++) {
    a = (a + 1) % 256; b = (b + s[a]) % 256; [s[a], s[b]] = [s[b], s[a]];
    out[p] = data[p] ^ s[(s[a] + s[b]) % 256];
  }
  return out;
}
function build221(strings, body) {
  const seeds = strings.map((_, i) => (i * 53 + 7) % 256);
  const ciphers = strings.map((s, i) => [...rc4v221(KEY, R2, seeds[i], Buffer.from(s, 'latin1'))]);
  const r2lines = R2_RAW.map(([op, a, b], i) => `_R[${i + 1}]=(bit32.${op}(${a},${b}))%256`).join(' ');
  return [
    '-- This file was protected using ZERO Obfuscator v2.21',
    'local _nc=string.char local _X=bit32 and bit32.bxor or function(a,b) return a end ' +
    `local _R={} ${r2lines} ` +
    `local _K={${KEY.join(',')}} ` +
    'local _Z=function(s,c) local k={} for i=1,#_K do k[i]=(_K[i]+_R[((i-1)%8)+1]+s)%256 end ' +
    'local s2={} for i=0,255 do s2[i]=i end local j=0 local l=#_K ' +
    'for i=0,255 do j=(j+s2[i]+k[i%l+1])%256 s2[i],s2[j]=s2[j],s2[i] end local o={} local a=0 local b=0 ' +
    'for p=1,#c do a=(a+1)%256 b=(b+s2[a])%256 s2[a],s2[b]=s2[b],s2[a] o[p]=_nc(_X(c[p],s2[(s2[a]+s2[b])%256])) end return table.concat(o) end ' +
    `local _M={} local _S={${seeds.join(',')}} local _C={${ciphers.map((c) => '{' + c.join(',') + '}').join(',')}} ` +
    'local _F=function(i) local v=_Z(_S[i],_C[i]) _M[i]=v return v end ',
    body,
  ].join('\n');
}
const S = ['print', 'Hello world', 'GetService', 'Players'];
const ref = (i) => `(_M[${i}] or _F(${i}))`;
const body = `${ref(1)}(${ref('(2 + 0)')}) local p = game:${ref(3)}(${ref(4)})\n` +
  'if _V({{"L","a" },{"NOT" },{"ORJ",6 },{"L","b" },{"NOT" },{"ANDJ",14 },{"P",530 },{"P",530 },{"MUL" },{"P",911 },{"ADD" },{"P",911 },{"GE" } }, {a = a,b = b }) then return false end';

t('fingerprint reads the header brand and version', () => {
  const f = fingerprint(build(S, body)); assert.strictEqual(f.family, 'zero_obf'); assert.strictEqual(f.version, '2.0'); assert.ok(f.known);
});
t('fingerprint recognises the decoder shape even without a header (unknown brand)', () => {
  const f = fingerprint(build(S, body, { header: false }));
  assert.strictEqual(f.known, false); assert.strictEqual(f.staticDecoder, 'zero_obf');
  assert.ok(f.features.some((x) => x.id === 'rc4_strings') && f.features.some((x) => x.id === 'lazy_string_pool'));
});
t('strings are decrypted and call sites replaced', () => {
  const r = zero.decode(build(S, body)); assert.ok(r.ok, r.reason);
  // a decoded string that *is* the callee stays an expression: `"print"("x")` is not Lua
  assert.ok(r.text.includes('("print")("Hello world")'), r.text.slice(-400));
  // and in method position it has to be an identifier, which is what the source meant
  assert.ok(r.text.includes('game:GetService("Players")'));
  assert.strictEqual(r.stats.replaced, 4); assert.strictEqual(r.stats.notReplaced, 0);
});
// Both forms used to be emitted as bare quoted strings - `game:"GetService"("Players")` and
// `"print"("Hello world")` - which is not valid Lua in any dialect, so the parse gate refused
// every candidate for every real ZERO script and the file shipped unformatted and uncleaned.
t('what the decoder hands back is Lua Luau can read', () => {
  const v = require('../src/verify');
  for (const s of [build(S, body), build(S, body, { header: false })]) {
    const r = zero.decode(s);
    assert.ok(r.ok, r.reason);
    const c = v.check(r.text, 'latin1');
    if (c.ok === null) return; // no bin/luau-ast on this machine: nothing to ask
    assert.ok(c.ok, c.error + '\n' + r.text.slice(-400));
  }
});
// A pool string cannot always become a method name: `obj:("a b")` and `obj:a b` are both not
// Lua. The site stays as the obfuscator wrote it and shows up in notReplaced, which the header
// quotes, instead of being silently turned into a syntax error.
t('a method name that is not an identifier is left alone and counted', () => {
  const S2 = ['print', 'Hello world', 'a b', 'Players'];
  const r = zero.decode(build(S2, `local p = game: ${ref(3)}(${ref(4)})\n`));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('game: (_M[3] or _F(3))'), r.text.slice(-200));
  assert.ok(r.text.includes('("Players")'), 'the argument is still an ordinary string: ' + r.text.slice(-200));
  assert.strictEqual(r.stats.notReplaced, 1);
  assert.strictEqual(r.stats.replaced, 1);
});
// `end` reads as an identifier to the shape test above but Lua will not accept it as a method
// name, so the same site is left alone: `obj:end(x)` would make the file unparseable.
t('a method name that is a Lua keyword is left alone', () => {
  const S3 = ['print', 'Hello world', 'end', 'Players'];
  const r = zero.decode(build(S3, `local p = game:${ref(3)}(${ref(4)})\n`));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('game:(_M[3] or _F(3))'), r.text.slice(-200));
  assert.ok(!/game:end/.test(r.text), r.text.slice(-200));
  assert.strictEqual(r.stats.notReplaced, 1);
});
// `::label::` puts two colons in front of the next statement, and only the second one is
// adjacent. Reading that as a method call would drop the quotes off the string and produce
// `::l:: print("x")`, which is not a call on the pool value any more.
t('a label colon is not a method name', () => {
  const r = zero.decode(build(S, 'goto l ::l:: ' + ref(1) + '(' + ref(2) + ')\n'));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('("print")("Hello world")'), r.text.slice(-200));
  assert.ok(!/::l::\s*print\(/.test(r.text), r.text.slice(-200));
});
// Luau refuses `"print".field`, `"print":upper()` and `"print"[1]` - a string literal may only
// be a prefix when it is parenthesised - and the obfuscator does write references in those
// spots, because every expression it encrypts becomes one reference wherever it sat.
t('a reference that is the base of a field, method or index keeps its parentheses', () => {
  const r = zero.decode(build(S, `local t = ${ref(1)}.field local u = ${ref(2)}:upper() local v = ${ref(3)}[1]\n`));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('("print").field'), r.text.slice(-200));
  assert.ok(r.text.includes('("Hello world"):upper()'), r.text.slice(-200));
  assert.ok(r.text.includes('("GetService")[1]'), r.text.slice(-200));
  assert.strictEqual(r.stats.replaced, 3); assert.strictEqual(r.stats.notReplaced, 0);
  const v = require('../src/verify');
  const c = v.check(r.text, 'latin1');
  if (c.ok === null) return;
  assert.ok(c.ok, c.error + '\n' + r.text.slice(-400));
});
// The other half of the same rule: `..` continues the *value*, not a prefix, so wrapping there
// is noise the user has to read. Without the `(?!\.)` guard every concat in a real script came
// back as `("print") .. "x"`.
t('a reference that only concatenates is not parenthesised', () => {
  const r = zero.decode(build(S, `local s = ${ref(1)} .. "x"\n`));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('"print" .. "x"'), r.text.slice(-200));
  assert.ok(!/\("print"\) \.\./.test(r.text), r.text.slice(-200));
});
t('expression VM is inlined and the junk predicate disappears', () => {
  const r = zero.decode(build(S, body)); assert.ok(/if \(?not a or not b\)? then return false end/.test(r.text), r.text.slice(-300));

  assert.strictEqual(r.stats.vmInlined, 1); assert.strictEqual(r.stats.vmFailed, 0);
});
t('a tampered table size is reported, not guessed', () => {
  const s = build(S, body).replace(/local _S=\{(\d+),/, 'local _S={$1,99,');
  const r = zero.decode(s); assert.ok(!r.ok && /mismatch/.test(r.reason));
});
t('unrelated scripts are left alone', () => assert.ok(!zero.decode('print("hi")').ok));

// --- v2.21: second static key table in the RC4 schedule ---------------------
// body that actually references the pool: without references nothing needs replacing
// and the decode assertions would pass for the wrong reason
const body221 = '(_M[1] or _F(1))((_M[2] or _F(2))) local p = game:GetService((_M[4] or _F(4)))\n';
t('v2.21 shell decodes: the extra key table is read statically, not guessed', () => {
  // body must actually reference the pool, otherwise nothing needs replacing and the
  // assertion would pass for the wrong reason
  const r = zero.decode(build221(S, body221));
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.strings, S.length);
  assert.ok(r.stats.replaced > 0, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.notReplaced, 0);
  for (const s of ['print', 'Hello world', 'Players']) {
    assert.ok(r.text.includes(`"${s}"`), `${s} missing`);
  }
  // the decoder's own calls must be gone, and the shell's decoder tables may remain
  assert.strictEqual(r.stats.decoderCallsLeft, 0, JSON.stringify(r.stats));
});
t('v2.21 does not disturb the v2.0 path (both shapes in one file are told apart)', () => {
  const v20 = zero.decode(build(S, body));
  assert.ok(v20.ok, v20.reason);
  assert.ok(!/ROUND2|_R\[/.test(v20.text), 'v2.0 output must not gain a round table');
  // the v2.0 shell has no extra addend, so it must still decode with extra === null
  assert.ok(v20.text.includes('"Hello world"'));
});
t('a second key table that is NOT static constants is refused, not guessed', () => {
  // same shape, but ROUND2 is filled from a variable: the keystream would be unknown
  const src = build221(S, body221).replace(/local _R=\{\} [^\n]*?local _K=/,
    'local _R={} for i=1,8 do _R[i]=(os.time()+i)%256 end local _K=');
  const r = zero.decode(src);
  assert.ok(!r.ok, 'must refuse rather than emit garbage');
  assert.ok(/not recognised/.test(r.reason), r.reason);
});
t('one unknown constant among seven known ones is still a refusal', () => {
  // The dangerous case: the entry keeps the shape the capture regex accepts, so it IS
  // seen, but its right-hand side is not decidable at build time. Using the seven
  // known entries and skipping the eighth would decrypt into plausible-looking garbage,
  // so a single unresolvable entry has to kill the whole attempt.
  const src = build221(S, body221).replace('_R[5]=(bit32.lrotate(164,4))%256',
    '_R[5]=(bit32.lrotate(164,n))%256');
  const r = zero.decode(src);
  assert.ok(!r.ok, 'a half-decidable keystream must not be used');
  assert.ok(/not recognised/.test(r.reason), r.reason);
});
// p724: ROUND2 is emitted by the generator as compile-time bit32 calls. The first
// implementation only knew band/bor/bxor/lrotate, so a perfectly static table using
// arshift/rrotate/bnot made the whole shell undecodable. The expected values below are
// computed independently here, not with the helper under test.
function opValue([op, a, b]) {
  if (op === 'band') return (a & b) >>> 0;
  if (op === 'bor') return (a | b) >>> 0;
  if (op === 'bxor') return (a ^ b) >>> 0;
  if (op === 'lrotate') return (((a << b) | (a >>> (32 - b))) >>> 0);
  if (op === 'arshift') return (a >> b) >>> 0;
  if (op === 'rrotate') return (((a >>> b) | (a << (32 - b))) >>> 0);
  if (op === 'bnot') return (~a) >>> 0;
  throw new Error('fixture op');
}
const ROUND2_OPS = [
  ['band', 172, 210], ['bxor', 220, 67], ['lrotate', 34, 26], ['bor', 231, 140],
  ['arshift', 4026531840, 24], ['rrotate', 286331153, 5], ['bnot', 4278190080], ['bxor', 213, 32],
];
function builtWithRound2(ops) {
  const r2 = ops.map(opValue).map((v) => v % 256);
  const seeds = S.map((_, i) => (i * 53 + 7) % 256);
  const ciphers = S.map((s, i) => Array.from(rc4v221(KEY, r2, seeds[i], Buffer.from(s, 'latin1'))));
  const lines = ops.map(([op, a, b], i) => b === undefined
    ? `_R[${i + 1}]=(bit32.${op}(${a}))%256`
    : `_R[${i + 1}]=(bit32.${op}(${a},${b}))%256`).join(' ');
  return build221(S, body221)
    .replace(/local _R=\{\} [^\n]*?local _K=/, `local _R={} ${lines} local _K=`)
    .replace(/local _C=\{[^\n]*?\} local _F=/,
      `local _C={${ciphers.map((c) => '{' + c.join(',') + '}').join(',')}} local _F=`);
}
t('v2.21 folds arshift/rrotate/bnot in the static ROUND2 table', () => {
  const r = zero.decode(builtWithRound2(ROUND2_OPS));
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.strings, S.length);
  // body221 spells game:GetService directly, so only three of the four pool entries are fetched
  assert.strictEqual(r.stats.replaced, S.length - 1);
  assert.strictEqual(r.stats.notReplaced, 0);
  for (const s of ['print', 'Hello world', 'Players']) assert.ok(r.text.includes(`"${s}"`), `${s} missing`);
});
t('an unmodelled bit32 opcode is refused, never guessed', () => {
  const src = builtWithRound2(ROUND2_OPS).replace('_R[5]=(bit32.arshift(4026531840,24))%256',
    '_R[5]=(bit32.bswap(4026531840))%256');
  const r = zero.decode(src);
  assert.ok(!r.ok, 'an unknown compile-time opcode must not produce a keystream');
  assert.ok(/not recognised/.test(r.reason), r.reason);
});
t('an index assignment the shape check skips is a hole, not a silent gap', () => {
  // `_R[7]=(os.time()%256)` carries the %256 the capture pattern wants, but its inner
  // expression has no bit32 call, so the whole entry fails the shape test. Skipping it
  // would leave index 7 empty while later entries filled the end of the array, and a
  // plain "no undefined slots" test cannot notice. Refusing is the only safe answer.
  const src = build221(S, body221).replace('_R[7]=(bit32.bxor(237,32))%256',
    '_R[7]=(os.time()%256)');
  const r = zero.decode(src);
  assert.ok(!r.ok, 'a gapped key table must not be used');
});

// ---- expression VM semantics ----
const run = (bc, env = {}) => vm.text(vm.symRun(bc, Object.fromEntries(Object.entries(env).map(([k, v]) => [k, vm.C.expr(v, 11)])), 1, bc.length + 1));
t('arithmetic folds (3*4+5 >= 17 -> true)', () => assert.strictEqual(run([['P', 3], ['P', 4], ['MUL'], ['P', 5], ['ADD'], ['P', 17], ['GE']]), 'true'));
t('field/index chains', () => assert.strictEqual(run([['G', 'game'], ['F', 'Players'], ['P', 'x'], ['IDX']]), 'game.Players["x"]'));
t('and/or short-circuit jumps keep operand order', () => assert.strictEqual(run([['L', 'a'], ['ANDJ', 4], ['L', 'b']], { a: 'a', b: 'b' }), 'a and b'));
t('constant falsy left operand wins', () => assert.strictEqual(run([['PN'], ['ANDJ', 4], ['L', 'b']], { b: 'b' }), 'nil'));
t('non-boolean "x and true" is NOT collapsed outside a condition', () => assert.strictEqual(run([['L', 'a'], ['ANDJ', 4], ['P', true]], { a: 'a' }), 'a and true'));
t('division by zero is not folded', () => assert.ok(/\//.test(run([['P', 1], ['P', 0], ['DIV']]))));
t('malformed bytecode is left untouched', () => {
  const src = 'x = _V({{"ADD"}}, {})'; const r = vm.inlineCalls(src, '_V'); assert.strictEqual(r.text, src); assert.strictEqual(r.failed, 1);
});
t('condition context collapses "and true"', () => {
  const r = vm.inlineCalls('if _V({{"L","a"},{"ANDJ",4},{"P",true}}, {a = a}) then x() end', '_V'); assert.ok(/if \(?a\)? then/.test(r.text), r.text);
});
t('constant short-circuit does not evaluate unreachable bytecode', () => {
  assert.strictEqual(run([['PN'], ['ANDJ', 4], ['INVALID']]), 'nil');
  assert.strictEqual(run([['P', true], ['ORJ', 4], ['INVALID']]), 'true');
});
t('VM calls inside strings and comments are not rewritten', () => {
  const call = '_V({{"P",1}}, {})';
  const src = `local s = "${call}" -- ${call}\nlocal x = ${call}`;
  const r = vm.inlineCalls(src, '_V');
  assert.strictEqual(r.ok, 1);
  assert.strictEqual(r.failed, 0);
  assert.ok(r.text.includes(`"${call}"`) && r.text.includes(`-- ${call}`));
  assert.ok(r.text.endsWith('local x = 1'), r.text);
});

t('a CR-terminated script keeps its own comments hidden from the VM rewriter', () => {
  // src/exprvm.js masks comments before it looks for calls, and its comment scan used to stop
  // only at `\n`: on a CR-terminated file the first `--` hid the rest of the script, so the call
  // below it was never inlined and the pass reported nothing to do. The LF case above is the
  // control for the same fixture.
  const call = '_V({{"P",1}}, {})';
  const src = `local s = "${call}" -- ${call}\rlocal x = ${call}\r`;
  const r = vm.inlineCalls(src, '_V');
  assert.strictEqual(r.ok, 1, JSON.stringify(r.text));
  assert.strictEqual(r.failed, 0);
  assert.ok(r.text.includes(`-- ${call}`), r.text);
  assert.ok(r.text.endsWith(`local x = 1\r`), JSON.stringify(r.text));
});

t('VM calls allow whitespace before the argument list', () => {
  const r = vm.inlineCalls('x = _V  ({{"P",2}}, {})', '_V');
  assert.strictEqual(r.text, 'x = 2');
  assert.strictEqual(r.ok, 1);
});

// ---- formatter must never change the token stream ----
t('formatter keeps every token', () => {
  const src = 'local a=1 local function g(x,y) if x and y then return {a=1,b=2} else x=x+1 end for i=1,3 do print(i) end end;pcall(function() local t=game:GetService("Players") end) local s="a;b then" -- c\nreturn g(1,2)';
  const a = fmt.tokenize(src).map((x) => x.t).join('\u0001'), b = fmt.tokenize(fmt.format(src)).map((x) => x.t).join('\u0001');
  assert.strictEqual(a, b);
});
t('formatter does not glue tokens (no "1..2" or "a-b" creation)', () => {
  const o = fmt.format('x=1 .. 2 y=a- -b'); assert.ok(!/1\.\.2/.test(o) && !/--/.test(o.replace(/--.*/, '')), o);
});

// ---- the brand/feature half of src/fingerprint.js, on a second protector -------------
// This suite owns the plan 1 / plan 2 wording, so the MoonVeil rows live here too: the
// fixture is our own construction, written from the characters measured in the user's real
// `美團混淆.lua` (MoonVeil 2.0.23) rather than copied out of it.
const MV = '-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\n' +
  'return({K=function(a,b,c)local f=string local b=f.char ' +
  'b={[0b10]=0b11,[0b11]=b}b[1]=b ' +
  'local g=bit32.gband g={[0b10]=0b11,[0b11]=g}g[1]=g ' +
  'return a,b,g end}):M("payload")\n';
t('fingerprint names MoonVeil as its own brand, not a generic header guess', () => {
  const f = fingerprint(MV);
  assert.strictEqual(f.family, 'moonveil'); assert.strictEqual(f.version, '2.0.23');
  assert.ok(f.known); assert.strictEqual(f.staticDecoder, null);
});
t('the MoonVeil library-ladder shape is reported as a counted feature', () => {
  const feat = fingerprint(MV).features.find((x) => x.id === 'rebound_stdlib_ladder');
  assert.ok(feat, JSON.stringify(fingerprint(MV).features.map((x) => x.id)));
  assert.ok(/^2 /.test(feat.note), feat.note);
});
t('a brand line that ends in a lone CR still names its protector', () => {
  // The generic header rule could only end a brand at `[\[\n(]`, and the `\s*` in front of it ate
  // the `\r` first: such a file was reported as carrying NO protection, so no engine ran, nothing
  // was traced, and the user got their own bytes back with a note saying nothing was found.
  const cr = (s) => s.replace(/\n/g, '\r');
  for (const src of [MV, '-- Obfuscated by TestBrand v1.0\nlocal a = 1\n']) {
    const want = fingerprint(src);
    const got = fingerprint(cr(src));
    assert.strictEqual(got.family, want.family, JSON.stringify([want.family, got.family]));
    assert.strictEqual(got.version, want.version);
    assert.ok(got.known, 'the CR-terminated header lost the brand');
  }
});
t('a CR-terminated file is not reported as minified because its lines were miscounted', () => {
  // features() counted lines with `split('\n')`, so 228 KB of ordinary script written on CR
  // endings became "228000 bytes on 1 line(s)" - a feature the file does not have, and `minified`
  // is not a soft rule, so it is exactly the claim that tells the router something is hidden.
  const big = 'local a = 1\nprint(a)\n'.repeat(12000);
  assert.ok(!fingerprint(big).features.some((x) => x.id === 'minified'), 'the LF case is the control');
  const feat = fingerprint(big.replace(/\n/g, '\r')).features.find((x) => x.id === 'minified');
  assert.ok(!feat, feat && feat.note);
});
t('an ordinary decimal table does not look like the ladder', () => {
  // the feature has to describe the protector's idiom, not any table with two keys: the
  // same code written with decimal subscripts is what a normal script looks like
  const plain = 'local b = {[2] = 3, [3] = b} b[1] = b local c = {[2] = 3, [3] = c} c[1] = c return b, c\n';
  assert.strictEqual(fingerprint(plain).features.some((x) => x.id === 'rebound_stdlib_ladder'), false);
  assert.strictEqual(fingerprint(plain).family, 'unknown');
});

// ---- the one feature rule that has to stop reading somewhere -------------------------
// `rc4_strings` chains two bounded scans (`[^]{0,200}` then `[^]{0,300}`) after a `for i = 0,255
// do` prefix, so its cost is the number of prefixes in the window times the width of those scans.
// measured (scratch/p255_detect_timing.py, scratch/p256_wholefile_rules.py): on a file that packs
// the prefix every 20 bytes the read is ~90 ms per 400 KB and stays FLAT past the window
// (322.9 -> 325.1 -> 326.5 ms at 400/600/800 KB). With the cap removed the same three inputs cost
// 349.8 -> 690.8 ms, i.e. the wait grows with the file, and a 1.3 MB realistic near-miss goes
// from 94 ms to 283 ms. The window is therefore a cost bound, not a guess about where a
// prelude can start, and the honest price of it is that a prelude past 400 KB is not reported.
t('the RC4 prelude rule reads a bounded window, and pays for it by reporting less', () => {
  const RC4 = 'local K = {} for i = 0, 255 do local j = (i + K[i % 7]) % 256 K[i], K[j] = K[j], K[i] end\n';
  const has = (s) => fingerprint(s).features.some((x) => x.id === 'rc4_strings');
  assert.ok(has(RC4), 'the rule still fires');
  assert.ok(has('local K = {} for i = 0, 255 do ' + 'x'.repeat(150) +
    ' local j = i % 256 ' + 'y'.repeat(250) + ' K[i], K[j] = K[j], K[i] end\n'),
  'the two reads stay open at their documented widths');
  assert.strictEqual(has('x'.repeat(400000) + RC4), false,
    'a prelude past the file window must stay unreported - that is the cost bound being pinned');
  assert.strictEqual(has('local K = {} for i = 0, 255 do ' + 'x'.repeat(250) +
    ' local j = i % 256 K[i], K[j] = K[j], K[i] end\n'), false,
    'the % 256 read is 200 characters wide; widening it would make the rule scan the whole file');
  assert.strictEqual(has('local K = {} for i = 0, 255 do local j = i % 256 ' + 'x'.repeat(350) +
    ' K[i], K[j] = K[j], K[i] end\n'), false,
    'and the swap read is 300 characters wide for the same reason');
  // the rule names an idiom, so each literal in it is a claim: a 0..255 sweep that masks by 256
  // is the RC4 key schedule, and anything else that happens to sit near a swap is not
  assert.strictEqual(has('local K = {} for i = 1, 255 do local j = i % 256 K[i], K[j] = K[j], K[i] end\n'), false,
    'a sweep that starts at 1 is not the key schedule');
  assert.strictEqual(has('local K = {} for i = 0, 254 do local j = i % 256 K[i], K[j] = K[j], K[i] end\n'), false,
    'and a 254-entry table is not either');
  assert.strictEqual(has('local K = {} for i = 0, 255 do local j = i % 255 K[i], K[j] = K[j], K[i] end\n'), false,
    'masking by 255 rather than 256 is a different loop, so the feature note would be a guess');
});

// ---- the other bounded read: the anti-debugging timing loop ---------------------------
// `os.clock()` plus a 1..NNNN loop within 5000 characters is a claim about what the file DOES,
// so both halves have to be present and close together; the width is also the cost bound, and
// until now neither the anchor nor the window had a test at all.
// `assert` only, so both directions are pinned: the pair that qualifies must be reported, and
// each of the four ways it can fail to qualify must not be.
t('the anti-debugging timing feature needs both halves inside its window', () => {
  const has = (s) => fingerprint(s).features.some((x) => x.id === 'anti_debug_timing');
  assert.ok(has('local t = os.clock() for i = 1, 999999 do x = i end\n'), 'both halves, close by');
  // the two halves stay within each other's reach and only the FILE window refuses them, which is
  // what makes this assertion about the cap rather than about the 200-character read inside it
  assert.strictEqual(has('x'.repeat(6000) + 'local t = os.clock() for i = 1, 999999 do end\n'), false,
    'a pair 6000 bytes into the file is outside the window the rule is allowed to read');
  assert.strictEqual(has('local t = os.time() for i = 1, 999999 do x = i end\n'), false,
    'os.time() is ordinary clock reading, not the debug-timing check');
  assert.strictEqual(has('local t = os.clock()' + 'x'.repeat(250) + ' for i = 1, 999999 do end\n'), false,
    'a loop 250 characters after the clock read is a different statement; the rule claims the two ' +
    'are adjacent, which is also what keeps the read bounded');
  assert.strictEqual(has('local t = os.clock() for i = 5, 999999 do x = i end\n'), false,
    'the timing check counts from 1; a loop starting at 5 is any loop');
  assert.strictEqual(has('local t = os.clock() for i = 1, 10 do x = i end\n'), false,
    'a ten-iteration loop is not a timing check either - the rule asks for four digits or more');
});

// ---- the shape that routes a banner-less file, seen from the pipeline side ------------
// Prometheus writes a banner only when its Watermark step is on; without it the dispatcher
// still names the tool, because the ConstantArray shuffle loop is left in the file. This
// side has no engine for that verdict, so what it can honestly report is the same shape as
// a counted feature - which is what the 方案 2 list prints.
const PROM = 'return(function(...)local F={"a=9+;=";"aG;>dIo";"aq#5?Uo"}' +
  'for k,X in ipairs({{1,7},{1;6};{7,7}})do while X[1]<X[2]do ' +
  'F[X[1]],F[X[2]],X[1],X[2]=F[X[2]],F[X[1]],X[1]+1,X[2]-1 end end ' +
  'local function k(k)return F[k-6094]end return k end)\n';
t('the Prometheus ConstantArray shuffle is a counted feature, not a guessed brand', () => {
  const one = fingerprint(PROM).features.find((x) => x.id === 'shuffled_lookup_tables');
  assert.ok(one, JSON.stringify(fingerprint(PROM).features.map((x) => x.id)));
  assert.ok(/^1 table/.test(one.note), one.note);
  // two loops in one file are two shuffled arrays, which is the only claim the note makes
  assert.ok(fingerprint(PROM + PROM).features.find((x) => x.id === 'shuffled_lookup_tables')
    .note.startsWith('2 '), 'the count did not follow the second loop');
  // the shape names a *shape*: only a banner makes it a brand
  assert.strictEqual(fingerprint(PROM).family, 'unknown', 'the shape must not claim a brand');
});
t('an ordinary ipairs-over-pairs loop is not the shuffle shape', () => {
  // the rule needs the protector's own two-index comparison written the way its unparser
  // emits it; the same table walked by a normal loop must stay unremarked, minified or not
  const spaced = 'for _, r in ipairs({{1, 7}, {1, 6}}) do if r[1] < r[2] then print(r[1]) end end\n';
  const compact = 'for _,r in ipairs({{1,7},{1,6}}) do print(r[1]) end\n';
  for (const plain of [spaced, compact]) {
    assert.strictEqual(fingerprint(plain).features.some((x) => x.id === 'shuffled_lookup_tables'), false, plain);
  }
});

// ---- end to end through the CLI: plan 1 (branded) and plan 2 (unbranded) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zr_'));
const runCli = (file) => spawnSync(process.execPath, [path.join(__dirname, '..', 'deobx.js'), file, '--lang', 'en'], { encoding: 'utf8', timeout: 120000 });
t('CLI plan 1: branded script -> PARTIALLY_RESOLVED output with readable strings', () => {
  const f = path.join(tmp, 'a.lua'); fs.writeFileSync(f, build(S, body), 'latin1');
  const r = runCli(f); assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.ok(/PLAN 1/.test(r.stdout)); assert.ok(!/PLAN 2/.test(r.stdout));
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'a.out.lua'), 'utf8');
  assert.ok(out.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED')); assert.ok(out.includes('"Hello world"'));
  // end to end, on the file the user actually receives: before #157 the decoder's own
  // `game:"GetService"("Players")` was not Lua at all, Luau refused every candidate, and the
  // header had to admit the step could not be reverted to anything that parses
  assert.ok(!/cannot parse/.test(r.stdout + r.stderr), r.stdout + r.stderr);
  assert.ok(!/cannot parse even the uncleaned/.test(out), out.slice(0, 700));
  const c = require('../src/verify').check(fs.readFileSync(path.join(tmp, 'deob_output', 'a.out.lua'), 'latin1'), 'latin1');
  if (c.ok !== null) assert.ok(c.ok, c.error);
});
t('CLI plan 2: unbranded script announces PLAN 2 and lists features', () => {
  const f = path.join(tmp, 'b.lua'); fs.writeFileSync(f, build(S, body, { header: false }), 'latin1');
  const r = runCli(f); assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.ok(/PLAN 2/.test(r.stdout), r.stdout); assert.ok(/feature: rc4_strings/.test(r.stdout));
  assert.ok(fs.readFileSync(path.join(tmp, 'deob_output', 'b.out.lua'), 'utf8').includes('"Hello world"'));
});
t('CLI plan 2 on a KNOWN brand says the brand is known, not "unknown obfuscator"', () => {
  // measured on the user's own MoonVeil 2.0.23 file: the 混淆器 line printed the brand and
  // version, and the very next line still claimed the obfuscator was unknown
  const f = path.join(tmp, 'mv.lua'); fs.writeFileSync(f, MV, 'latin1');
  const r = spawnSync(process.execPath,
    [path.join(__dirname, '..', 'deobx.js'), f, '--lang', 'en', '--static-only'],
    { encoding: 'utf8', timeout: 120000 });
  assert.ok(/brand recognised \(MoonVeil v2\.0\.23\)/.test(r.stdout), r.stdout);
  assert.ok(!/unknown obfuscator/.test(r.stdout), r.stdout);
  assert.ok(/feature: rebound_stdlib_ladder/.test(r.stdout), r.stdout);
});
t('CLI plan 2 lists the Prometheus shuffle shape it can prove, without naming a brand', () => {
  const f = path.join(tmp, 'prom.lua'); fs.writeFileSync(f, PROM, 'latin1');
  const r = spawnSync(process.execPath,
    [path.join(__dirname, '..', 'deobx.js'), f, '--lang', 'en', '--static-only'],
    { encoding: 'utf8', timeout: 120000 });
  assert.ok(/PLAN 2/.test(r.stdout), r.stdout);
  assert.ok(/feature: shuffled_lookup_tables/.test(r.stdout), r.stdout);
  assert.ok(!/brand recognised/.test(r.stdout), r.stdout);
});
console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }


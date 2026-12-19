'use strict';

// Two claims live in src/remotefold.js, and both of them are the kind a user can be burned by:
// a file gets announced as 完全還原 when its program actually finishes at run time over the
// network, and an address gets printed as plaintext when the file only carries it scrambled. So
// every case here is one of three things: a round-trip (we encode with the constants, the module
// must read them back out of the file), a refusal (a shape that does not resolve claims nothing),
// or a display guard (nothing a stranger's bytes can use to rewrite a header line, and no
// credential in an address we print).
//
// The fixtures are generated here from strings this suite wrote. The user's own protected scripts
// are not redistributed into the zip, and a URL that only ever appears folded cannot leak anything.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const rf = require('../src/remotefold');
const verify = require('../src/verify');
const { luauAst } = require('../src/harness');

let n = 0;
const bad = [];
// fail-soft: the neuter audit identifies a guard by the one `ok <name>` line that vanishes, which
// needs the rest of the file to keep running after a red case. It still has to exit non-zero - see
// the last line of this file.
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { bad.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

// ---- the decoder, built the same way a protector builds it ------------------------------------
// s = (s*mult + inc) % mod ; byte ^ ((s - s%win)/win % 256), with every constant read back out of
// the file by the module under test. 2^45 / 149 / 8192 are the numbers measured in the user's
// loader, so this is the shape that has to work, not a toy size chosen to make a regex pass.
const K = { mult: 149n, inc: 4033097371307n, mod: 35184372088832n, win: 8192n };

function scramble(bytes, seed, k) {
  let s = ((seed % k.mod) + k.mod) % k.mod;
  const out = [];
  for (const b of bytes) {
    s = (s * k.mult + k.inc) % k.mod;
    out.push(b ^ Number(((s - s % k.win) / k.win) % 256n));
  }
  return out;
}

const OUR_URL = 'https://example.invalid/folded/module.lua';
const OUR_STRINGS = [
  OUR_URL,
  'a string this suite wrote itself',
  'the third folded value',
  'and a fourth one, long enough to keep the offsets honest',
];

// variant W: D(i) takes (offset,len) out of a pairs table, seeds with (SEED+offset)%MOD and
// feeds K[offset+1 .. offset+len] - the shape measured in the user's file.
// `char: true` builds the measured shape, where each byte goes through string.char before the
// concat. Without it the body only ever puts numbers in the table, and the fold refuses: nothing
// in that file proves the decoder returns bytes rather than the digits `table.concat` would give.
function windowedSource(strings, opt = {}) {
  const seed = BigInt(opt.seed === undefined ? 1240589714 : opt.seed);
  const dec = Object.assign({}, K, opt.dec || {});
  const enc = opt.enc || dec;
  const data = [];
  const pairs = [];
  for (const str of strings) {
    const raw = [...Buffer.from(str, 'utf8')];
    const off = data.length;
    data.push(...scramble(raw, seed + BigInt(off), enc));
    pairs.push(off, raw.length);
  }
  const byte = `bit32.bxor(K[o + i], (s - s % ${dec.win}) / ${dec.win} % 256)`;
  const lines = [
    `local POOL_SEED = ${opt.seedText === undefined ? seed : opt.seedText}`,
    `local K = {${data.join(',')}}`,
    `local P = {${pairs.join(',')}}`,
    'function D(n)',
    '  local o, l = P[n*2-1], P[n*2]',
    `  local s = (POOL_SEED + o) % ${dec.mod}`,
    '  local t = {}',
    '  for i = 1, l do',
    `    s = (s * ${dec.mult} + ${dec.inc}) % ${dec.mod}`,
    `    t[i] = ${opt.char ? `string.char(${byte})` : byte}`,
    '  end',
    '  return table.concat(t)',
    'end',
  ];
  strings.forEach((_, i) => lines.push(`local value_${i + 1} = D(${i + 1})`));
  lines.push('loadstring(game:HttpGet(D(1)))');
  return lines.join('\n') + '\n';
}

// variant S: E(X) walks the whole array in one call, seeded from a named literal.
function streamSource(text, opt = {}) {
  const seed = BigInt(opt.seed === undefined ? 71747042099946 : opt.seed);
  const k = Object.assign({}, K, opt.dec || {});
  const bytes = scramble([...Buffer.from(text, 'utf8')], seed, opt.enc || k);
  const byte = `bit32.bxor(A[i], (s - s % ${k.win}) / ${k.win} % 256)`;
  return [
    `local STREAM_SEED = ${opt.seedText === undefined ? seed : opt.seedText}`,
    `local A = {${bytes.join(',')}}`,
    'function E(x)',
    '  local s = STREAM_SEED',
    '  local t = {}',
    '  for i = 1, #A do',
    `    s = (s * ${k.mult} + ${k.inc}) % ${k.mod}`,
    `    t[i] = ${opt.char ? `string.char(${byte})` : byte}`,
    '  end',
    '  return table.concat(t)',
    'end',
    'local whole = E(A)',
    'loadstring(game:HttpGet(whole))',
  ].join('\n') + '\n';
}

// The measured loader carries its program in the file's own long string, so the fold has to read
// through that string. `carrier` wraps any source in that shape.
const carrier = (code) => 'do\nlocal src=[[' + code + ']]\nlocal fn=loadstring(src)\nsrc=nil\n'
  + 'if type(fn)=="function" then\npcall(fn)\nfn=nil\nend\nend\n';

const folded = (pools) => pools.flatMap((p) => p.strings.map((s) => s.value));

// ---- the claim ladder ------------------------------------------------------------------------
const NESTED = 'local fn = loadstring(game:HttpGet("https://example.invalid/plain.lua"))\nreturn fn\n';
const LOCAL_VAR = 'local body = game:HttpGet("https://example.invalid/lv.lua")\nlocal fn = loadstring(body)\nreturn fn\n';
const ALIAS = 'local fetch, exec = game.HttpGet, loadstring\n'
  + 'local ok, R = pcall(fetch, game, "https://example.invalid/alias.lua")\n'
  + 'if ok then pcall(exec, R)() else print(loadstring("return 1")()) end\n';
const NAMED = 'local u = "https://example.invalid/named.lua"\nprint(game:HttpGet(u))\nreturn loadstring("return 1")\n';

t('a fetch whose result is the argument of loadstring is proven, by nesting', () => {
  const a = rf.analyze(NESTED);
  assert.strictEqual(a.level, 'proven');
  assert.strictEqual(a.via, 'nested');
  assert.deepStrictEqual(a.urls, ['https://example.invalid/plain.lua']);
  assert.deepStrictEqual(a.literalUrls, a.urls, 'a plaintext address is not a folded one');
  assert.strictEqual(a.decodedUrls.length, 0);
});

t('a fetch handed to a local that loadstring then reads is proven, by the local', () => {
  const a = rf.analyze(LOCAL_VAR);
  assert.strictEqual(a.level, 'proven');
  assert.strictEqual(a.via, 'local-var');
});

t('a fetch and an executor both handed to aliases, then used through pcall, is proven', () => {
  // the RJr-style indirection: nothing is nested and no `local X = <fetch>` exists, yet all four
  // links of the chain are written in the one file, which is what makes the edge provable.
  const a = rf.analyze(ALIAS);
  assert.strictEqual(a.level, 'proven', JSON.stringify(a.via) + ' / ' + JSON.stringify(a.fetchApis));
  assert.strictEqual(a.via, 'alias');
});

t('the three ingredients without a provable edge are named, not proven', () => {
  // this is the half that keeps a normal script from being announced as a shell: it prints the
  // addresses and says plainly that it did not prove the fetched text is what runs.
  const a = rf.analyze(NAMED);
  assert.strictEqual(a.level, 'named');
  assert.strictEqual(a.via, null);
});

t('fetch without a string-executing call claims nothing', () => {
  assert.strictEqual(rf.analyze('print(game:HttpGet("https://example.invalid/x.lua"))').level, null);
});

t('a string-executing call without a fetch API claims nothing', () => {
  assert.strictEqual(rf.analyze('local u = "https://example.invalid/x.lua"\nreturn loadstring(u)\n').level, null);
});

t('an address alone claims nothing', () => {
  assert.strictEqual(rf.analyze('print("https://example.invalid/x.lua")').level, null);
});

t('a provable edge with no address to hand back claims nothing yet', () => {
  // the address is built at run time here, so the fold has nothing to recover and the file has no
  // link in it. The edge is real and the delivered note's closing sentence asks the user to paste
  // one of the addresses it lists - with none listed that sentence would be a lie, so the verdict
  // waits. This is the deliberate under-claim: a fetch this file cannot name is not reported.
  const a = rf.analyze('local body = game:HttpGet(target())\nlocal fn = loadstring(body)\nreturn fn\n');
  assert.strictEqual(a.via, 'local-var');
  assert.deepStrictEqual(a.urls, []);
  assert.strictEqual(a.level, null);
});

t('the bare word request is ordinary code and is not a fetch API', () => {
  // hundreds of scripts call a local `request()` that has nothing to do with the network; naming
  // those would make the claim fire on normal code, which is the one thing it may not do.
  const a = rf.analyze('local r = request("https://example.invalid/x.lua")\nreturn loadstring(r)\n');
  assert.deepStrictEqual(a.fetchApis, []);
  assert.strictEqual(a.level, null);
});

t('no host name is consulted: github raw and any other host answer identically', () => {
  // the user's constraint, verbatim: loadstring(game:HttpGet(...)) is not always a shell, some
  // pass a GitHub link, and the detector must not be GitHub-specific. Both halves are pinned here.
  const mk = (u) => `local fn = loadstring(game:HttpGet("${u}"))\nreturn fn\n`;
  const gh = rf.analyze(mk('https://raw.githubusercontent.com/some/one/main/module.lua'));
  const other = rf.analyze(mk('https://example.org/some/one/main/module.lua'));
  assert.strictEqual(gh.level, 'proven');
  assert.deepStrictEqual([gh.level, gh.via], [other.level, other.via]);
  assert.deepStrictEqual(gh.fetchApis, other.fetchApis);
  // and the module itself carries no host literal, comment included
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'remotefold.js'), 'utf8');
  assert.ok(!/[A-Za-z0-9-]+\.(?:com|net|org|top|dev|xyz|io|gg|cloud|site|ru|me)\b/.test(src),
    'a host name appeared in the detector - the claim must be shape-only');
});

// ---- the fold -------------------------------------------------------------------------------
t('the windowed pool folds back to the strings it was built from', () => {
  const pools = rf.foldPools(windowedSource(OUR_STRINGS));
  assert.strictEqual(pools.length, 1, JSON.stringify(pools.map((p) => p.variant)));
  assert.strictEqual(pools[0].variant, 'windowed');
  assert.deepStrictEqual(folded(pools), OUR_STRINGS);
});

t('one pool entry read from two places is claimed once', () => {
  // the header prints a string count, and the `D(1)` in the prelude beside the `D(1)` inside the
  // loadstring call are the same words. Counting call sites would inflate that number.
  const pools = rf.foldPools(windowedSource(OUR_STRINGS));
  assert.strictEqual(pools[0].strings.length, OUR_STRINGS.length);
  assert.strictEqual(new Set(folded(pools)).size, OUR_STRINGS.length, 'a duplicate survived');
});

t('the stream pool folds back to the string it was built from', () => {
  const pools = rf.foldPools(streamSource('https://example.invalid/hidden-from-the-pool.lua'));
  assert.strictEqual(pools.length, 1);
  assert.strictEqual(pools[0].variant, 'stream');
  assert.deepStrictEqual(folded(pools), ['https://example.invalid/hidden-from-the-pool.lua']);
});

t('every constant is read from the file, none is assumed', () => {
  // a decoder that declares different numbers decodes different text, so the fold has to use the
  // file's own. Both halves are pinned: a fixture built on other constants still folds (nothing is
  // hard-coded), and the same pool read through constants the file does not declare gives back
  // something else (the numbers are not decorative).
  for (const key of ['mult', 'inc', 'mod', 'win']) {
    const dec = { [key]: key === 'mod' ? 281474976710655n : K[key] + 1n };
    assert.deepStrictEqual(folded(rf.foldPools(windowedSource(OUR_STRINGS, { dec }))), OUR_STRINGS,
      `${key} was taken from the test, not the file`);
    const wrong = folded(rf.foldPools(windowedSource(OUR_STRINGS, { enc: K, dec })));
    assert.notDeepStrictEqual(wrong, OUR_STRINGS, `${key} was ignored while decoding`);
  }
});

t('a seed spelled as an integer expression is folded, then used', () => {
  const src = windowedSource(OUR_STRINGS, { seedText: '(1240590575-861)' });
  assert.strictEqual(Number(rf.analyze(src).pools[0].seed), 1240589714);
  assert.deepStrictEqual(folded(rf.foldPools(src)), OUR_STRINGS);
});

t('a seed this folder cannot resolve is refused rather than guessed', () => {
  for (const seedText of ['1240590575/4', 'getfenv(1)', '-5', '(1240590575-']) {
    assert.deepStrictEqual(rf.foldPools(windowedSource(OUR_STRINGS, { seedText })), [], seedText);
  }
});

t('a pool that is not a table of literals is refused', () => {
  // findTables only accepts digits, so a pool built at run time has nothing to fold.
  const src = windowedSource(OUR_STRINGS).replace(/local K = \{[^}]*\}/,
    'local K = build(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)');
  assert.deepStrictEqual(rf.foldPools(src), []);
});

t('a decoder without table.concat in its body is not a pool', () => {
  // the whole shape has to be in the window: half a body read as a decoder would print junk as the
  // author's words.
  const src = windowedSource(OUR_STRINGS).replace('return table.concat(t)', 'return t');
  assert.deepStrictEqual(rf.foldPools(src), []);
});

t('a pool whose bytes are not text claims nothing about them, and keeps the ones that are', () => {
  // printableBytes() is the gate: a shape match on a number table is not proof it held words.
  const mixed = [OUR_STRINGS[0], OUR_STRINGS[1], '\u0001\u0002 binary not a sentence', OUR_STRINGS[3]];
  const pools = rf.foldPools(windowedSource(mixed));
  assert.strictEqual(pools.length, 1);
  assert.deepStrictEqual(folded(pools), [OUR_STRINGS[0], OUR_STRINGS[1], OUR_STRINGS[3]]);
  assert.strictEqual(pools[0].skipped, 1);
});

t('a call index past the pairs table is skipped, not decoded from a made-up offset', () => {
  const src = windowedSource(OUR_STRINGS) + 'local extra = D(99)\nlocal zero = D(0)\n';
  const pools = rf.foldPools(src);
  assert.strictEqual(pools.length, 1);
  assert.deepStrictEqual(folded(pools), OUR_STRINGS);
  assert.strictEqual(pools[0].skipped, 2);
});

t('an address that is nowhere in the file in plaintext still reaches the verdict', () => {
  // the point of folding at all: the loader's own address only exists after the pool is folded.
  // Nothing in this text contains the letters `http` outside the folded value.
  const src = streamSource('https://example.invalid/hidden-only-here.lua');
  assert.ok(!src.includes('http'), 'the fixture has to hide its address');
  const a = rf.analyze(src);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.literalUrls, []);
  assert.deepStrictEqual(a.decodedUrls, ['https://example.invalid/hidden-only-here.lua']);
  assert.strictEqual(a.pools.length, 1);
});

t('an address the file also spells out in plaintext is not credited to the fold', () => {
  // the shape measured in the user's loader: the same URL is written once scrambled in the pool and
  // once in plaintext nearby. Folding then exposed nothing - claiming it did is the over-report this
  // case exists to keep out of a delivered header.
  const TWICE = 'https://example.invalid/twice-written.lua';
  const src = streamSource(TWICE) + `local plain = "${TWICE}"\nprint(plain)\n`;
  const a = rf.analyze(src);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.decodedUrls, [TWICE], 'the pool did contain it');
  assert.ok(a.literalUrls.includes(TWICE), 'so did the plaintext');
  assert.deepStrictEqual(a.newUrls, [], 'so folding exposed no additional address');
  assert.strictEqual(a.pools.length, 1, JSON.stringify(a.pools.map((p) => p.fn)));
});

t('a pool that folds to prose exposes no address at all', () => {
  const src = streamSource('nothing in here is a link')
    + 'local u = "https://example.invalid/plain-only.lua"\nprint(u)\n';
  const a = rf.analyze(src);
  assert.strictEqual(a.level, 'proven');
  assert.strictEqual(a.pools.length, 1);
  assert.ok(a.decodedStrings > 0, 'the pool still recovered strings');
  assert.deepStrictEqual(a.decodedUrls, []);
  assert.deepStrictEqual(a.newUrls, []);
  assert.deepStrictEqual(a.literalUrls, ['https://example.invalid/plain-only.lua']);
});

t('a genuinely hidden address is a new one', () => {
  const src = streamSource('https://example.invalid/only-in-the-pool.lua');
  const a = rf.analyze(src);
  assert.deepStrictEqual(a.newUrls, ['https://example.invalid/only-in-the-pool.lua']);
  assert.strictEqual(a.newUrls.length, a.decodedUrls.length);
});

t('no fetch in the file means no fold is attempted', () => {
  // the fold is a claim-supporting step, not a general string recovery tool; without a fetch API
  // the answer cannot change, so a 300 KB ordinary script must not pay for the walk.
  const src = windowedSource(OUR_STRINGS).replace('loadstring(game:HttpGet(D(1)))', 'print(D(1))');
  assert.strictEqual(rf.analyze(src).pools.length, 0);
});

t('two pools in one file are both folded', () => {
  const src = windowedSource(OUR_STRINGS) + streamSource('second pool says hello there').replace(
    'loadstring(game:HttpGet(whole))', '');
  const a = rf.analyze(src);
  assert.strictEqual(a.pools.length, 2, JSON.stringify(a.pools.map((p) => [p.fn, p.variant])));
  assert.ok(a.decodedStrings >= 5);
});

// ---- the integer folder ----------------------------------------------------------------------
t('constInt folds digits, +-*/() and nothing else', () => {
  assert.strictEqual(rf.constInt('42'), 42n);
  assert.strictEqual(rf.constInt(' 7 '), 7n);
  assert.strictEqual(rf.constInt('(1240590575-861)'), 1240589714n);
  assert.strictEqual(rf.constInt('2*3+4'), 10n);
  assert.strictEqual(rf.constInt('(2+3)*4'), 20n);
  assert.strictEqual(rf.constInt('71747042099946'), 71747042099946n);
});

t('constInt refuses division, calls, negatives, empties and anything oversized', () => {
  for (const s of ['12/3', 'f(1)', '-5', '', '2+', '(1', '1..2', '0x10', '1e9',
    String(35184372088832n * 200n + 1n)]) {
    assert.strictEqual(rf.constInt(s), null, JSON.stringify(s));
  }
  assert.strictEqual(rf.constInt(String(35184372088832n * 200n)), 35184372088832n * 200n);
});

// ---- output hygiene --------------------------------------------------------------------------
t('printableBytes accepts ASCII and well-formed UTF-8 only', () => {
  assert.strictEqual(rf.printableBytes(Buffer.from('plain ascii')), true);
  assert.strictEqual(rf.printableBytes(Buffer.from('中文', 'utf8')), true);
  for (const b of [[0x01], [0x0a], [0x0d], [0x09], [0x7f], [0xff], [0xc3], [0xe4, 0xb8], [0x80]]) {
    assert.strictEqual(rf.printableBytes(Buffer.from(b)), false, JSON.stringify(b));
  }
});

t('show() cannot let a folded byte end a comment line', () => {
  // a delivered header is a line of `-- …`; CR or LF in a stranger's string would end it and let
  // the rest of the pool text out of the comment.
  assert.strictEqual(rf.show('a\r\nb'), 'a\\n\\nb');
  assert.ok(!/[\r\n]/.test(rf.show('x\u0000y\u0007z')), 'control bytes survived');
  assert.strictEqual(rf.show('\u0007'), '\\x07');
  assert.strictEqual(rf.show('正常中文'), '正常中文', 'an ordinary UTF-8 message is not mangled');
  assert.ok(rf.show('\u{1f600}').startsWith('\\x'), 'over-long code point escaped');
});

t('show() caps what a pool may print', () => {
  const long = rf.show('z'.repeat(500));
  assert.strictEqual(long.length, 99);
  assert.ok(long.endsWith('...'));
  assert.ok(rf.show('z'.repeat(96)).length <= 96);
});

t('redactUrl masks secret-looking query parameters and userinfo', () => {
  assert.strictEqual(rf.redactUrl('https://h/p?key=SUPERSECRET&name=ok'),
    'https://h/p?key=<已遮罩>&name=ok');
  assert.strictEqual(rf.redactUrl('https://user:pw@example.com/a'), 'https://user:<已遮罩>@example.com/a');
  assert.strictEqual(rf.redactUrl('https://user@example.com/a'), 'https://user@example.com/a');
  assert.strictEqual(rf.redactUrl('https://h/p?signature=abc#frag'), 'https://h/p?signature=<已遮罩>#frag');
  for (const q of ['token', 'secret', 'password', 'pwd', 'auth', 'session', 'sid', 'bearer', 'cookie']) {
    assert.ok(rf.redactUrl(`https://h/p?${q}=x`).includes('<已遮罩>'), q);
  }
  // the limit that stays: a path is masked from the segment after one whose name reads like a
  // secret sink, so `keys` (which no rule here names) leaves its value written as it came
  assert.strictEqual(rf.redactUrl('https://h/keys/SUPERSECRET'), 'https://h/keys/SUPERSECRET');
  assert.strictEqual(rf.redactUrl('not a url'), 'not a url');
});

t('a webhook token that sits in the path is masked on this route too', () => {
  // #275: the MoonVeil carrier list masked this while the address list deob.js prints ran only the
  // query half - the path rule lived in src/mvcontainer.js - so the same credential printed masked
  // from one report route and in the clear from the other. It is one helper now.
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/aBcDeFgHiJkLmNoPqRsTuVw';
  const shown = rf.displayUrl(webhook);
  assert.ok(!shown.includes('aBcDeFgHiJkLmNoPqRsTuVw'), shown);
  assert.ok(!shown.includes('123456789012345678'), shown);
  assert.ok(shown.includes('discord.com') && shown.includes('/api/webhooks/'), shown);
  // and what the rule deliberately does not touch: a segment no sink name points at stays printable
  assert.strictEqual(rf.displayUrl('https://h.example/keys/aBcDeFgHiJkLmNoPq'),
    'https://h.example/keys/aBcDeFgHiJkLmNoPq');
});

t('masking is on the display path, not on what the analysis matched', () => {
  // the header has to be shareable, but urls[] is the fact the rest of the pipeline reads.
  const src = 'local fn = loadstring(game:HttpGet("https://h/p?key=SUPERSECRET"))\nreturn fn\n';
  const a = rf.analyze(src);
  assert.strictEqual(a.urls[0], 'https://h/p?key=SUPERSECRET');
  assert.strictEqual(rf.displayUrl(a.urls[0]), 'https://h/p?key=<已遮罩>');
});

t('an address is printed whole up to its own cap, not the pool string cap', () => {
  // the note ends with 「請把上面某個位址當成輸入再丟進來一次」, so a printed address has to be
  // pasteable. A 162-char link is ordinary for a raw file with a long path, and cutting it at the
  // 96-char pool cap would ask the user to paste a link that no longer exists.
  const mid = 'https://h/p?' + 'a'.repeat(150);
  assert.strictEqual(rf.displayUrl(mid), mid, String(rf.displayUrl(mid).length));
  assert.strictEqual(rf.show(mid).length, 99, 'the pool cap is still the pool cap');
});

t('displayUrl escapes and caps a long address without un-masking it', () => {
  const long = 'https://h/p?' + 'a'.repeat(300) + '&key=SUPERSECRET';
  const shown = rf.displayUrl(long);
  assert.strictEqual(shown.length, 203, String(shown.length));
  assert.ok(shown.endsWith('...'));
  assert.ok(!shown.includes('SUPERSECRET'), shown.slice(-60));
  assert.strictEqual(rf.displayUrl('https://h/a\r\nb'), 'https://h/a\\n\\nb');
});

// ---- the delivered file, through the real entry ----------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rfold_'));
const CORE = path.join(__dirname, '..', 'deob.js');
const run = (args, extraEnv = {}) => spawnSync(process.execPath, [CORE, ...args],
  { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, extraEnv) });
const deliver = (name, src, extra = [], extraEnv = {}) => {
  const inp = path.join(tmp, name + '.lua');
  const out = path.join(tmp, name + '.out.lua');
  fs.writeFileSync(inp, src);
  const r = run([inp, '-o', out, '--lang', 'zh', ...extra], extraEnv);
  return Object.assign(r, { out, text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' });
};

t('a proven loader stub is not delivered as 完全還原', () => {
  const r = deliver('proven', NESTED);
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'),
    r.text.slice(0, 400) + '\n' + r.stderr.slice(-500));
  assert.ok(r.text.includes('檔外的碼'), 'the verdict line is missing');
  assert.ok(r.text.includes('但狀態不是「完全還原」'), r.text.slice(0, 900));
  assert.ok(!r.text.includes('只整理了排版，token 序列已逐個比對回輸入'),
    'the plain nothing-to-lift sentence was still used');
  assert.ok(r.stderr.includes('[*] 檔外的碼（proven）'), r.stderr.slice(-600));
});

t('a named file keeps 完全還原, and still says what it can see', () => {
  const r = deliver('named', NAMED);
  assert.ok(r.text.startsWith('-- Devirtualization status: FULLY_RESOLVED'),
    r.text.slice(0, 400) + '\n' + r.stderr.slice(-500));
  assert.ok(r.text.includes('所以我們不宣稱被抓的就是被執行的那一份'), r.text.slice(0, 900));
  assert.ok(!r.text.includes('但狀態不是「完全還原」'));
});

t('an address that only exists folded is printed by the delivered header', () => {
  const src = streamSource('https://example.invalid/hidden-from-the-pool.lua');
  const r = deliver('folded', src);
  assert.ok(!src.includes('hidden-from-the-pool'), 'the fixture has to hide it');
  assert.ok(r.text.includes('hidden-from-the-pool.lua'), r.text.slice(0, 1200));
  assert.ok(r.text.includes('沒有執行、沒有抓取'), 'the fold must say how it got the string');
  assert.ok(r.text.includes('local A = {'), 'the body is still the input, only laid out');
  assert.ok(r.text.includes('請把上面某個位址當成輸入再丟進來一次'), r.text.slice(0, 1200));
});

t('a delivered header never says 折疊才看得到 when the address was already plaintext', () => {
  const TWICE = 'https://example.invalid/twice-in-the-file.lua';
  const src = streamSource(TWICE) + `local plain = "${TWICE}"\nprint(plain)\n`;
  const r = deliver('twice', src);
  assert.ok(r.text.includes('twice-in-the-file.lua'), r.text.slice(0, 1200));
  assert.ok(r.text.includes('並沒有多帶出任何位址'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('折疊出來才看得到'), 'the header still claims a discovery the fold did not make');
  assert.ok(!r.stderr.includes('折疊出來才看得到'), r.stderr.slice(-600));
  assert.ok(r.stderr.includes('但折疊沒有多帶出任何位址'), r.stderr.slice(-600));
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), r.text.slice(0, 300));
});

t('an English header says the same thing, in English', () => {
  const TWICE = 'https://example.invalid/twice-in-the-file.lua';
  const src = streamSource(TWICE) + `local plain = "${TWICE}"\nprint(plain)\n`;
  const r = deliver('twice_en', src, ['--lang', 'en']);
  assert.ok(r.text.includes('exposed NO additional address'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('only after this file'), 'the English header still claims a discovery');
  assert.ok(!/[\u4e00-\u9fff]/.test(r.text), 'Chinese text leaked into an --lang en run');
});

t('a pool that holds no address is not reported as a hidden one', () => {
  const src = streamSource('nothing in here is a link')
    + 'local u = "https://example.invalid/plain-only.lua"\nprint(u)\n';
  const r = deliver('prose', src);
  assert.ok(r.text.includes('沒有任何位址'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('折疊出來才看得到'), r.text.slice(0, 1600));
  assert.ok(r.text.includes('example.invalid/plain-only.lua'));
});

t('a proven file with no pool says its addresses are all plaintext', () => {
  const r = deliver('nopool', NESTED);
  assert.ok(r.text.includes('沒有折疊出任何編碼表'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('折疊出來才看得到'));
});

t('a pool the folder cannot read is not reported as a pool that does not exist', () => {
  // the sentence has to survive its own edge case: an unresolvable seed means pools.length is 0,
  // which does NOT mean the file carries no byte table. The clause says so instead of claiming it.
  const src = windowedSource(OUR_STRINGS, { seedText: 'read_my_seed()' })
    + 'local u = "https://example.invalid/plaintext-only.lua"\nprint(u)\n';
  assert.strictEqual(rf.analyze(src).pools.length, 0, 'the fixture has to refuse the fold');
  const r = deliver('unreadable', src);
  assert.ok(r.text.includes('有但本折疊器讀不出來'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('折疊出來才看得到'), r.text.slice(0, 1600));
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), r.text.slice(0, 300));
});

t('a clean ordinary script gets no out-of-file claim at all', () => {
  const r = deliver('clean', 'local function add(a, b) return a + b end\nprint(add(1, 2))\n');
  assert.ok(!r.text.includes('檔外的碼'), r.text.slice(0, 800));
  assert.ok(!r.stderr.includes('檔外的碼'));
  assert.ok(r.text.startsWith('-- Devirtualization status: FULLY_RESOLVED'));
});

t('the verdict is stated in English too, with the same ingredients', () => {
  const r = deliver('en', NESTED, ['--lang', 'en']);
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), r.text.slice(0, 300));
  assert.ok(r.text.includes('code from OUTSIDE this file'), r.text.slice(0, 900));
  assert.ok(r.text.includes('but the status is not "fully resolved"'), 'the plain nothing-to-lift sentence was still used');
  assert.ok(!r.text.includes('and its token stream was compared one by one against the input'));
  assert.ok(!/[\u4e00-\u9fff]/.test(r.text), 'Chinese text leaked into an --lang en run');
});

t('the windowed pool survives the layout pass and still folds', () => {
  // the beautifier rewrites every line of the fixture; the fold runs on the laid-out bytes, so a
  // newline in the middle of `local K = {…}` must not cost the address.
  const r = deliver('laid', windowedSource(OUR_STRINGS));
  assert.ok(r.text.includes('example.invalid/folded/module.lua'), r.text.slice(0, 1400));
  assert.ok(r.text.includes('a string this suite wrote itself'), 'the string list is missing');
});

// ---- the fold as a delivered edit (#235) ------------------------------------------------------
// Everything above this line asks what `analyze` *reports*; these cases ask what the user's file
// *becomes*. The fold rewrites the user's text, so it is the one pass in this folder that can put
// a wrong number into a script, and the announcement has the same burden as the cleanup claim
// (#154/#156): say it only for the bytes that shipped, in every route that can ship them.
const POOL_SRC = windowedSource(OUR_STRINGS, { char: true });

t('a readable pool is folded into the delivered file, not just listed in its header', () => {
  const r = deliver('folded', POOL_SRC);
  assert.ok(r.text.includes('local value_2 = "a string this suite wrote itself"'),
    'the call survived: ' + r.text.split('\n').filter((l) => /value_/.test(l)).join('\n'));
  assert.ok(r.text.includes('loadstring(game:HttpGet("https://example.invalid/folded/module.lua"))'),
    'the address at the fetch site was not rewritten');
  // the decoder's own `function D(n)` is the only call shape that must remain
  assert.strictEqual((r.text.match(/(?<![.\w])D\s*\(/g) || []).length, 1,
    (r.text.match(/(?<![.\w])D\s*\(/g) || []).length + ' decoder calls left in the file');
});

t('the pass-through route folds the pool with its own pass, not the cleanup', () => {
  // the same bytes as the test above, reached with astclean switched off. The cleanup folds this
  // pool shape too, so a literal delivered with both passes running says nothing about which one
  // put it there; this is the case that names the route's own stringFold call.
  const r = deliver('folded_noac', POOL_SRC, ['--no-astclean']);
  assert.ok(r.text.includes('local value_2 = "a string this suite wrote itself"'),
    'the route did not fold on its own: ' + r.text.split('\n').filter((l) => /value_/.test(l)).join('\n'));
  assert.ok(/^-- 靜態還原: pool fold$/m.test(r.text), r.text.slice(0, 900));
  assert.ok(!/astclean/.test(r.text), 'the cleanup is switched off but still named: ' + r.text.slice(0, 900));
});

t('the delivered header says which static pass edited the file, and what it did', () => {
  const r = deliver('foldhdr', POOL_SRC);
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), r.text.slice(0, 300));
  assert.ok(/^-- 靜態還原: pool fold$/m.test(r.text), r.text.slice(0, 900));
  assert.ok(/-- 字串折疊: 這個檔案有 5 處解碼呼叫/.test(r.text), r.text.slice(0, 900));
  assert.ok(r.stderr.includes('[*] 就地字串折疊: 讀通 1 個'), r.stderr);
  // the console also has to stop calling this a pass-through before the header does
  assert.ok(r.stderr.includes('[*] 這一步不是原樣交付'), r.stderr.slice(-900));
  // a fold is not a pass-through: the sentences that promise untouched bytes may not survive it
  assert.ok(!r.text.includes('逐字未改'), r.text.slice(0, 900));
  assert.ok(!r.text.includes('就是原始輸入本身'), r.text.slice(0, 900));
});

t('a fold and a cleanup in the same file name both passes, and only those', () => {
  // the pass line is the only place the user learns which of the two static rules touched their
  // text, so it has to carry both when both shipped and neither when neither did. The cleanup
  // shapes below are the measured ones: this pass unwraps `if true then` and the parenthesised
  // `5 - (2 + 3)`, and deliberately stops short of folding `5 - 5` or a chain of three adds.
  const r = deliver('foldboth', POOL_SRC + 'local x = 5 - (2 + 3) if true then print(x) end\n');
  assert.ok(/^-- 靜態還原: pool fold \+ astclean/m.test(r.text), r.text.slice(0, 900));
  assert.ok(/-- 字串折疊: 這個檔案有 5 處解碼呼叫/.test(r.text), r.text.slice(0, 900));
  assert.ok(r.text.includes('local x = 5 - 5'), 'the cleanup did not reach the file: ' + r.text.slice(0, 900));
  assert.ok(!/\bif true then\b/.test(r.text), 'the unwrapped block is still in the delivered file');
  // a cleanup that found nothing to edit may not take credit beside the fold
  const q = deliver('foldboth_noop', POOL_SRC + 'local yy = 1 + 2 + 3\n');
  assert.ok(/^-- 靜態還原: pool fold$/m.test(q.text), q.text.slice(0, 900));
  assert.ok(q.text.includes('local yy = 1 + 2 + 3'), q.text.slice(0, 900));
});

t('the fold announcement is stated in English too', () => {
  const r = deliver('folded_en', POOL_SRC, ['--lang', 'en']);
  assert.ok(/^-- static pass: pool fold$/m.test(r.text), r.text.slice(0, 900));
  assert.ok(/-- string fold: 5 decode call\(s\)/.test(r.text), r.text.slice(0, 900));
  assert.ok(/what this step did is the static pass named above/.test(r.text),
    'the header does not say which route the file left by');
  assert.ok(!/[\u4e00-\u9fff]/.test(r.text), 'Chinese leaked into an --lang en delivery');
});

t('--no-static leaves the decoder calls exactly where they were', () => {
  const r = deliver('foldoff', POOL_SRC, ['--no-static']);
  assert.ok(r.text.includes('local value_2 = D(2)'), 'the switch did not disable the pass');
  assert.ok(!/字串折疊/.test(r.text), r.text.slice(0, 900));
  assert.ok(!r.stderr.includes('就地字串折疊'), r.stderr);
});

t('a fold every candidate was refused over is not credited anywhere', () => {
  // node as the parse gate: nothing parses, so the gate hands back the input and the header must
  // fall back to saying that this step edited nothing.
  const r = deliver('foldrej', POOL_SRC, ['--lang', 'en'], { DEOB_LUAU_AST_EXE: process.execPath });
  assert.ok(r.text.includes('local value_2 = D(2)'), 'a refused fold must not be in the file');
  assert.ok(!/string fold:/m.test(r.text), r.text.slice(0, 900));
  assert.ok(!/^-- static pass: pool fold$/m.test(r.text), r.text.slice(0, 900));
  // and no pass is named at all: the gate shipped the input, so this step edited nothing
  assert.ok(!/^-- static pass:/m.test(r.text), r.text.slice(0, 900));
  assert.ok(r.stderr.includes('the string fold produced a file Luau would not read'), r.stderr);
});

t('a file with no pool is still delivered as the untouched input it is', () => {
  // the other side of the route: the fold must not turn a plain script's pass-through header into
  // a rewritten-file header just because it ran and found nothing.
  const r = deliver('foldnone', 'local function add(a, b) return a + b end\nprint(add(1, 2))\n');
  assert.ok(!/字串折疊/.test(r.text), r.text.slice(0, 700));
  assert.ok(!/^-- 靜態還原: pool fold$/m.test(r.text), r.text.slice(0, 700));
});

t('--static-only folds the pool too, in the file it writes', () => {
  // a third route to the same bytes: this one never runs the sandbox at all, and it builds its own
  // header, so the fold has to be wired there rather than inherited from the pass-through branch.
  // `--no-astclean` is what makes this the NEW pass: the cleanup folds this same pool shape on its
  // own, so with it enabled the literal in the file proves nothing about this module.
  const r = deliver('foldstatic', POOL_SRC, ['--static-only', '--no-astclean', '--lang', 'en']);
  assert.ok(r.text.includes('local value_2 = "a string this suite wrote itself"'),
    r.text.split('\n').filter((l) => /value_/.test(l)).join('\n'));
  assert.ok(/-- string fold: /.test(r.text), r.text.slice(0, 900));
  assert.ok(r.text.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), r.text.slice(0, 200));
});

t('--static-only keeps its fold claim to the bytes that shipped', () => {
  // the same contract as the two routes above it, measured on this route's own header: when the
  // parse gate takes the folded text back, this branch must not print the rewrite sentence or
  // promote the file to PARTIALLY_RESOLVED for a rewrite the user does not have.
  const r = deliver('foldstatic_rej', POOL_SRC, ['--static-only'], { DEOB_LUAU_AST_EXE: process.execPath });
  assert.ok(r.text.includes('local value_2 = D(2)'), 'a refused fold still reached the file');
  assert.ok(!/字串折疊:/.test(r.text), r.text.slice(0, 900));
  assert.ok(r.text.includes('-- Devirtualization status: UNRESOLVED'), r.text.slice(0, 300));
  assert.ok(r.stderr.includes('折疊後的文字 Luau 不認得'), r.stderr.slice(-900));
});

t('a file another step delivered is not rewritten by the fold', () => {
  // the deliberate limit: this route's header has to name where the bytes came from, and that
  // sentence and 「we rewrote them in place」 are two claims this pass may not choose between.
  const r = deliver('foldlifted', POOL_SRC, [], { DEOB_LIFTED_BY: 'ironveil' });
  assert.ok(r.text.includes('local value_2 = D(2)'), 'a lifted file got rewritten');
  assert.ok(!/字串折疊/.test(r.text), r.text.slice(0, 900));
  assert.ok(/這一步收到的不是你原本的檔案/.test(r.text), r.text.slice(0, 900));
});

t('a file the signature table names is not rewritten by the fold', () => {
  // the other half of that limit: naming a protector outranks the static pass, and the header that
  // does it promises the bytes were kept.
  const banner = '-- Obscura [6808c64474781681]\n';
  const r = deliver('foldbrand', banner + POOL_SRC, ['--lang', 'en']);
  assert.ok(r.text.includes('local value_2 = D(2)'), 'a named shell got rewritten in place');
  assert.ok(!/string fold:/.test(r.text), r.text.slice(0, 900));
  assert.ok(/named by the 'obscura' row/.test(r.text), r.text.slice(0, 900));
});

// ---- which address is the one that gets executed (#226/#227) ---------------------------------
// A verdict says the file runs fetched text; the user then asks the only useful question - *which*
// of the six links in that header? A role is a claim about a data flow, so every case here is
// either a shape that must resolve (a chain the file really does hand to loadstring) or a shape
// that must stay quiet (a beacon, a webhook, a chain written as program text).
const SPREAD = [
  'local fetch, run = game.HttpGet, loadstring',
  'local ok, R = pcall(fetch, game, "https://example.invalid/a.lua")',
  'local urlB = "https://example.invalid/b.lua"',
  'local ok2, body = pcall(function()',
  '  return game:HttpGet(urlB)',
  'end)',
  'if ok then pcall(run, R)() end',
  'if ok2 then loadstring(body)() end',
].join('\n') + '\n';
const ONELINE = [
  'local fetch, run = game.HttpGet, loadstring',
  'local ok, R = pcall(fetch, game, "https://example.invalid/a.lua")',
  'local urlB = "https://example.invalid/b.lua"',
  'local ok2, body = pcall(function() return game:HttpGet(urlB) end)',
  'if ok then pcall(run, R)() end',
  'if ok2 then loadstring(body)() end',
].join('\n') + '\n';

t('the address a method call fetches is the one named as executed', () => {
  // `game:HttpGet(` - the segment after the colon is the callee, and a role read off `game:HttpGet`
  // as one name is no role at all.
  const a = rf.analyze(NESTED);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.executed, ['https://example.invalid/plain.lua']);
});

t('a chain split over lines keeps the same role as the same chain on one line', () => {
  // This tool hands back reformatted files. If a role disappeared because a `return` moved to the
  // next line, the header would be describing the layout instead of the program.
  const spread = rf.analyze(SPREAD);
  assert.strictEqual(spread.level, 'proven');
  assert.deepStrictEqual(spread.executed,
    ['https://example.invalid/a.lua', 'https://example.invalid/b.lua'], JSON.stringify(spread.executed));
  assert.deepStrictEqual(rf.analyze(ONELINE).executed, spread.executed, 'reflowing changed the answer');
});

t('a beacon the file posts to is not given the executed role', () => {
  const a = rf.analyze(SPREAD + 'local b = "https://example.invalid/beacon"\nsyn.request({Url=b, Method="POST", Body="ping"})\n');
  assert.ok(a.urls.includes('https://example.invalid/beacon'), 'the address vanished');
  assert.ok(!a.executed.includes('https://example.invalid/beacon'), JSON.stringify(a.executed));
});

t('an address the file rewrites before the call is only a prefix', () => {
  const a = rf.analyze(SPREAD.replace('local urlB = "https://example.invalid/b.lua"',
    'local urlB = "https://example.invalid/b"\nurlB = urlB .. "?job=" .. tostring(1)'));
  assert.ok(a.executed.includes('https://example.invalid/b'), JSON.stringify(a.executed));
  assert.deepStrictEqual(a.executedMutated, ['https://example.invalid/b']);
});

t('an address that only exists folded still reaches the executed role', () => {
  const a = rf.analyze(streamSource(OUR_URL));
  assert.strictEqual(a.level, 'proven');
  assert.ok(a.executed.includes(OUR_URL), JSON.stringify(a.executed));
});

t('a chain longer than the trace gets a verdict but no role', () => {
  // the budget is three expansions and the boundary is measured, not assumed: the same chain one
  // link shorter does resolve. Four hops is outside the trace - the edge is still provable, the
  // address that walks it is not, and the honest line is "no address is given a role", not a
  // guessed one.
  const four = 'local c = "https://example.invalid/tail.lua"\nlocal d = c\nlocal e = d\nlocal f = e\nlocal fn = loadstring(game:HttpGet(f))\nreturn fn\n';
  const a = rf.analyze(four);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.executed, []);
  const three = 'local c = "https://example.invalid/tail.lua"\nlocal d = c\nlocal e = d\nlocal fn = loadstring(game:HttpGet(e))\nreturn fn\n';
  assert.deepStrictEqual(rf.analyze(three).executed, ['https://example.invalid/tail.lua'],
    'the trace stopped a hop earlier than its own budget');
});

t('a fetch chain written as program text or as a comment gets no verdict', () => {
  // the chain here is the *contents* of a string handed to another process, and the other is a
  // commented-out line: neither is a fact about this file's run time.
  const inside = rf.analyze('local prog = [[\nlocal fn = loadstring(game:HttpGet("https://example.invalid/dead.lua"))\nreturn fn\n]]\nqueue_on_teleport(prog)\nprint("x")\n');
  assert.strictEqual(inside.level, null, JSON.stringify(inside.level));
  assert.deepStrictEqual(inside.executed, []);
  assert.ok(inside.urls.includes('https://example.invalid/dead.lua'), 'the address itself vanished');
  const commented = rf.analyze('-- local fn = loadstring(game:HttpGet("https://example.invalid/dead2.lua"))\nlocal ok = true\n');
  assert.strictEqual(commented.level, null);
});

t('an executor request table is read as the fetch it is', () => {
  // `request({Url=…, Body=…})` is the executor HTTP API's own signature. The bare word `request` is
  // ordinary code in other scripts, so the table naming a Url is what makes it a fetch - and a file
  // whose only edge is that table still runs text it received.
  const a = rf.analyze('local H = game.HttpGet\nlocal fn = loadstring(request({Url="https://example.invalid/req.lua"}).body)\nreturn fn\n');
  assert.strictEqual(a.level, 'proven', JSON.stringify(a.via));
  assert.deepStrictEqual(a.executed, ['https://example.invalid/req.lua']);
});

t('a request the file defines for itself is not handed a role', () => {
  // the same refusal the level side already applies, one level down: a script with its own
  // `local function request(t)` may call it with anything, and the words `Url=` inside a table this
  // file built do not prove it went over the network. The edge is still provable, so the verdict
  // stays - it just names no address.
  const a = rf.analyze('local H = game.HttpGet\nlocal function request(t) return t.body end\nlocal fn = loadstring(request({Url="https://example.invalid/notmine.lua"}))\nreturn fn\n');
  assert.strictEqual(a.level, 'proven', JSON.stringify(a.via));
  assert.ok(a.urls.includes('https://example.invalid/notmine.lua'), 'the address vanished');
  assert.deepStrictEqual(a.executed, [], JSON.stringify(a.executed));
});

t('no role is claimed beside a named verdict', () => {
  const a = rf.analyze(NAMED);
  assert.strictEqual(a.level, 'named');
  assert.deepStrictEqual(a.executed, []);
  assert.deepStrictEqual(a.executedMutated, []);
});

t('a named verdict gets no role even where the name trace alone would resolve one', () => {
  // measured shape, and a real gap: `local ok, body = pcall(function() return game:HttpGet(u) end)`
  // plus `loadstring(body)` has a resolvable flow - the capture name reaches the exec call - but none
  // of the three `via` detectors sees an edge, so the level is `named`. At `named` we have not
  // claimed the fetched text is what runs, so naming the address that "runs" would outrank the
  // verdict above it. The trace is refused before it runs, not filtered afterwards.
  const a = rf.analyze('local u = "https://example.invalid/gap.lua"\nlocal ok, body = pcall(function() return game:HttpGet(u) end)\nif ok then loadstring(body)() end\n');
  assert.strictEqual(a.level, 'named', 'the fixture has to sit below the provable edge');
  assert.deepStrictEqual(a.executed, []);
});

t('the delivered header says which address runs and which one is unproven', () => {
  const r = deliver('roles', SPREAD + 'local b = "https://example.invalid/beacon"\nsyn.request({Url=b, Method="POST", Body="ping"})\n');
  assert.ok(r.text.includes('被抓回後交給執行呼叫 = 「https://example.invalid/a.lua」'), r.text.slice(0, 1600));
  assert.ok(r.text.includes('本檔內看不到它抓回的東西進了執行呼叫 = 「https://example.invalid/beacon」'), r.text.slice(0, 1600));
  // the disclaimer is the claim's boundary, not decoration: the second group must not read as
  // "these addresses go unused", because the trace only sees this one file.
  assert.ok(r.text.includes('這第二組並不是說那些位址沒被使用'), r.text.slice(0, 1600));
  assert.ok(r.text.includes('關於行為'), 'the behaviour line is missing');
  assert.ok(r.stderr.includes('[*] 其中 2/3 個位址可證明是被抓來交給執行呼叫的'), r.stderr.slice(-400));
});

t('the delivered header marks the executed address that is only a prefix', () => {
  // measured on the user's loader: the file appends its own run-time parameters to the address it
  // fetched-and-executes, so what the header lists is not the request that goes out. The line has
  // to say that, and say it about the right address.
  const r = deliver('prefix', SPREAD.replace('local urlB = "https://example.invalid/b.lua"',
    'local urlB = "https://example.invalid/b"\nurlB = urlB .. "?job=" .. tostring(1)'));
  assert.ok(r.text.includes('會被執行前的本檔自己改寫（「https://example.invalid/b」）'), r.text.slice(0, 1600));
  assert.ok(r.text.includes('實際送出去的網址可能更長'), r.text.slice(0, 1600));
  assert.ok(r.stderr.includes('個在呼叫前被本檔改寫過'), r.stderr.slice(-400));
});

t('a file whose every address runs says so without an empty second group', () => {
  const r = deliver('allroles', SPREAD);
  assert.ok(r.text.includes('上面列出的每一個位址被抓回後都交給了執行呼叫'), r.text.slice(0, 1600));
  assert.ok(!r.text.includes('這第二組並不是說那些位址沒被使用'), 'an empty second group was still described');
});

t('the delivered header refuses roles it cannot prove, in either language', () => {
  const zh = deliver('norole', 'local c = "https://example.invalid/tail.lua"\nlocal d = c\nlocal e = d\nlocal f = e\nlocal g = f\nlocal fn = loadstring(game:HttpGet(g))\nreturn fn\n');
  assert.ok(zh.text.includes('所以這裡不給任何位址標角色'), zh.text.slice(0, 1600));
  assert.ok(!zh.text.includes('關於行為'), 'a behaviour claim was made about no address');
  const en = deliver('norole-en', 'local c = "https://example.invalid/tail.lua"\nlocal d = c\nlocal e = d\nlocal f = e\nlocal g = f\nlocal fn = loadstring(game:HttpGet(g))\nreturn fn\n', ['--lang', 'en']);
  assert.ok(en.text.includes('no address is given a role here'), en.text.slice(0, 1600));
  assert.ok(!/[\u4e00-\u9fff]/.test(en.text), 'Chinese leaked into an en run');
});

t('a named file is delivered without a loader behaviour claim', () => {
  const r = deliver('named-roles', NAMED);
  assert.ok(r.text.includes('所以我們不宣稱被抓的就是被執行的那一份'), r.text.slice(0, 900));
  assert.ok(!r.text.includes('關於行為'), 'the behaviour claim fired at named');
  assert.ok(!r.text.includes('逐位址的角色'), 'roles fired at named');
  assert.ok(!r.text.includes('不給任何位址標角色'), 'a role refusal fired at named');
  assert.ok(!r.stderr.includes('[*] 其中'), 'a role count line was printed at named');
});

// ---- which side of the wire each address is on -----------------------------------------------
// The user's HoHo loader was delivered with nine addresses all listed as "the code that is not in
// this file", when only two of them are fetched and run. The other seven were a loopback beacon
// sitting in the Url field of a request table, an invite link, and a key endpoint whose tail the
// file concatenates at run time. So both buckets below are one-step shape facts about the file's own
// text, each counts its own list, and neither is claimed unless the file is already `proven` - a
// `named` file has not been told it executes anything, so sorting its addresses by purpose would be
// a stronger claim than its own verdict supports.
const SENT_LINE = 'syn.request({Url = "https://example.invalid/beacon", Method = "POST", Body = "ping"})\n';
const PREFIX_LINE = 'local link = "https://example.invalid/getkey?hwid=" .. tick()\nsetclipboard(link)\n';
const EXECUTED_PAIR = ['https://example.invalid/a.lua', 'https://example.invalid/b.lua'];

t('an address in the Url field of a request table is listed on the sending side', () => {
  const a = rf.analyze(SPREAD + SENT_LINE);
  assert.deepStrictEqual(a.sentUrls, ['https://example.invalid/beacon']);
  // the two lists stay separate: nothing is merged into one number and nothing is subtracted
  assert.deepStrictEqual(a.executed, EXECUTED_PAIR);
  assert.strictEqual(a.urls.length, 3);
});

t('a requester named as an argument rather than the callee still proves its Url field', () => {
  const a = rf.analyze(SPREAD + 'task.spawn(request, { Url = "https://example.invalid/beacon", Method = "POST" })\n');
  assert.deepStrictEqual(a.sentUrls, ['https://example.invalid/beacon']);
});

t('a request function the file writes for itself sends nothing', () => {
  const a = rf.analyze(SPREAD
    + 'local function request(t) return t.Url end\n'
    + 'task.spawn(request, { Url = "https://example.invalid/beacon" })\n'
    + 'request({ Url = "https://example.invalid/beacon2" })\n');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.strictEqual(a.urls.length, 4, 'the addresses are still in the file - only the claim is refused');
});

t('a Url field holding a variable gives nothing to list', () => {
  const a = rf.analyze(SPREAD + 'local b = "https://example.invalid/beacon"\nsyn.request({Url = b, Method = "POST"})\n');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.ok(a.urls.includes('https://example.invalid/beacon'), 'the address itself was lost');
});

t('a Url field holding a variable does not borrow the address on its line', () => {
  // the refusal has to be about the field, not about the rest of the text: reading the value as a
  // string when it is not one sweeps in whatever the same line happens to mention.
  const a = rf.analyze(SPREAD + 'local u = "https://example.invalid/beacon"\n'
    + 'syn.request({Url = u, Body = "https://example.invalid/other"})\n');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.ok(a.urls.includes('https://example.invalid/other'), 'the addresses themselves were lost');
});

t('the Url field is still the Url field through a bracket key or in lowercase', () => {
  const a = rf.analyze(SPREAD
    + "HttpService:PostAsync('https://example.invalid/x', '')\n"
    + 'syn.request({[\'Url\'] = "https://example.invalid/k1", Method=\'POST\'})\n'
    + 'request({url = "https://example.invalid/k2", Method=\'POST\'})\n');
  // k1 and k2 are quoted bracket/dotted keys, which the shape reading blanks: the field has to be
  // found in the value reading and then re-checked as code in the shape reading.
  assert.deepStrictEqual(a.sentUrls, ['https://example.invalid/k1', 'https://example.invalid/k2']);
});

t('a Url bracket key that is itself inside a longer string is not a field', () => {
  const a = rf.analyze(SPREAD + 'local doc = "x syn.request({\'Url\' = \'https://example.invalid/indoc\'})"\n');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.ok(a.urls.includes('https://example.invalid/indoc'), 'the address vanished from the file');
});

t('a request table written as program text or as a comment sends nothing', () => {
  const a = rf.analyze(SPREAD
    + 'local doc = [[\nsyn.request({Url = "https://example.invalid/instring"})\n]]\n'
    + '-- syn.request({Url = "https://example.invalid/incomment"})\n');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.strictEqual(a.urls.length, 4, 'the two addresses are still addresses the file holds');
});

t('a positional request argument is left off the sending list on purpose', () => {
  // for a positional GetAsync/PostAsync the first argument is, in the common case, the very text the
  // file fetches - listing it as a request would contradict the role line two sentences above it.
  const a = rf.analyze(SPREAD + "local x = HttpService:PostAsync('https://example.invalid/x', '')\n");
  assert.deepStrictEqual(a.sentUrls, []);
  assert.ok(!a.executed.includes('https://example.invalid/x'), 'a positional argument was also given the executed role');
});

t('one address can be on both lists and each sentence counts only its own', () => {
  const a = rf.analyze(SPREAD + 'syn.request({Url = "https://example.invalid/a.lua", Method = "POST"})\n');
  assert.strictEqual(a.urls.length, 2);
  assert.deepStrictEqual(a.executed, EXECUTED_PAIR);
  assert.deepStrictEqual(a.sentUrls, ['https://example.invalid/a.lua']);
});

t('an address the file concatenates onto is listed only as a beginning', () => {
  const a = rf.analyze(SPREAD + PREFIX_LINE);
  assert.deepStrictEqual(a.prefixedUrls, ['https://example.invalid/getkey?hwid=']);
  assert.deepStrictEqual(a.executed, EXECUTED_PAIR);
  assert.deepStrictEqual(a.sentUrls, []);
});

t('a literal on the left of .. is not a string still being built', () => {
  const a = rf.analyze(SPREAD + 'local tail = head .. "https://example.invalid/tail.lua"\n');
  assert.deepStrictEqual(a.prefixedUrls, []);
});

t('a concatenation inside a comment is not one the file does', () => {
  const a = rf.analyze(SPREAD + '-- local link = "https://example.invalid/getkey?hwid=" .. tick()\n');
  assert.deepStrictEqual(a.prefixedUrls, []);
});

t('a Url-shaped text inside a string value is not a field', () => {
  // `'https://example.invalid/fake'` is a real address in this file and `['Url'] =` is on the line,
  // but the field belongs to a document the file *quotes*, not to a table it hands anyone. The
  // value reading expands the quoted text and finds the shape there, so the refusal is the shape
  // reading re-checking that the brackets are still brackets at those offsets.
  const a = rf.analyze(SPREAD + `syn.request({note = "['Url'] = 'https://example.invalid/fake'", Url = u})\n`);
  assert.equal(a.level, 'proven', a.level);
  assert.ok(a.urls.includes('https://example.invalid/fake'), 'the address is in the file');
  assert.deepStrictEqual(a.sentUrls, [], 'quoted text is not a request table');
});

t('an address in the middle of a concatenation chain has no beginning to list', () => {
  // `"key=" .. "https://host/getkey?hwid=" .. tick()`: the literal is followed by `..`, so the
  // after-side shape is there, but the string this file builds starts before this literal. The
  // bucket's own sentence says the listed text is *the beginning*, so a mid-chain piece is refused -
  // not relabelled, and the address itself stays listed as one the file holds.
  const a = rf.analyze(SPREAD + 'local link = "key=" .. '
    + '"https://example.invalid/mid?hwid=" .. tick()\nsetclipboard(link)\n');
  assert.equal(a.level, 'proven', a.level);
  assert.deepStrictEqual(a.prefixedUrls, [], 'a mid-chain piece was listed as a beginning');
  assert.ok(a.urls.includes('https://example.invalid/mid?hwid='), 'the address vanished');
});

t('neither bucket is claimed beside a named verdict', () => {
  const a = rf.analyze(NAMED + SENT_LINE + PREFIX_LINE);
  assert.strictEqual(a.level, 'named');
  assert.deepStrictEqual(a.sentUrls, []);
  assert.deepStrictEqual(a.prefixedUrls, []);
  assert.strictEqual(a.urls.length, 3, 'the addresses themselves were hidden, which is a different claim');
});

// ---- which names the file actually uses as fetch evidence -------------------------------------
// A name is evidence only where the file calls it, calls a method of it, or hands the function
// itself over. The user's loader holds an HttpService handle purely to JSON-encode a table, and the
// old text search counted that as "carries an HTTP fetch API"; a `local request = ...` in a normal
// script is the same over-claim. Every case below is the measured set, so a guard that stops
// refusing shows up as a name appearing where it should not.
const JSON_HANDLE = 'local HttpService = game:GetService("HttpService")\n'
  + 'local u = "https://example.invalid/m.json"\n'
  + 'local ok, t = pcall(function() return HttpService:JSONDecode(readfile(u)) end)\n'
  + 'if ok then loadstring(t)() end\n';

t('a service handle that only JSON-decodes is not an HTTP fetch API', () => {
  const a = rf.analyze(JSON_HANDLE);
  assert.deepStrictEqual(a.fetchApis, []);
  assert.strictEqual(a.level, null, 'an over-claimed API demoted the file to named');
});

t('GetAsync on the service handle is still a fetch', () => {
  const a = rf.analyze('local HttpService = game:GetService("HttpService")\n'
    + 'local u = "https://example.invalid/m.lua"\n'
    + 'return loadstring(HttpService:GetAsync(u))\n');
  assert.deepStrictEqual(a.fetchApis, ['HttpService']);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.executed, ['https://example.invalid/m.lua']);
});

t('a method called GetAsync on something else is not the HTTP service', () => {
  // the receiver is what makes `:GetAsync(` a request: a datastore, a cache or the file's own table
  // can carry a method of that name. Missing a renamed service handle is the honest direction - a
  // wrong one would print "this file fetches over the network" about a file that does not.
  const a = rf.analyze('local svc = game:GetService("StorageService")\n'
    + 'local body = svc:GetAsync("https://example.invalid/m.lua")\n'
    + 'return loadstring(body)\n');
  assert.deepStrictEqual(a.fetchApis, []);
  assert.strictEqual(a.level, null, 'an over-claimed API demoted the file to a loader verdict');
});

t('a library fetch held under a local name is still evidence', () => {
  const a = rf.analyze('local get = game.HttpGet\nreturn loadstring(get("https://example.invalid/a.lua"))\n');
  assert.deepStrictEqual(a.fetchApis, ['HttpGet']);
});

t('a resolver that hands back the request function is evidence', () => {
  const a = rf.analyze('local function req()\n  return (syn and syn.request)\n    or request\n    or http_request\nend\n'
    + 'return loadstring(req()({Url = "https://example.invalid/a.lua"}).Body)\n');
  assert.ok(a.fetchApis.includes('syn.request'), JSON.stringify(a.fetchApis));
  assert.ok(a.fetchApis.includes('http_request'), JSON.stringify(a.fetchApis));
});

t('a syn the file builds for itself is not the executor path', () => {
  // the refusal is about `syn` being one of the file's own values; a local merely *named* `request`
  // must not suppress a real `syn.request`, which is why this checks the prefix, not the last segment.
  const a = rf.analyze('local syn = { request = function(t) return t.Body end }\nlocal req = syn.request\n'
    + 'return loadstring(req("https://example.invalid/a.lua"))\n');
  assert.deepStrictEqual(a.fetchApis, []);
  assert.strictEqual(a.level, null, 'a local table wearing the executor path made a loader claim');
});

t('a fetch API name that only appears inside a string is not evidence', () => {
  const a = rf.analyze('local u = "https://example.invalid/a.lua"\nprint("HttpGet is not called here")\nreturn loadstring(u)\n');
  assert.deepStrictEqual(a.fetchApis, []);
});

t('syn.HttpGet is named as the API it is, not as syn.request', () => {
  // a call-position scan that keys on the `syn.` prefix would report the executor's request table for
  // a file that never writes one, and the sent-bucket wording then describes a shape that is absent.
  const a = rf.analyze('return loadstring(syn.HttpGet("https://example.invalid/a.lua"))\n');
  assert.deepStrictEqual(a.fetchApis, ['HttpGet']);
  assert.strictEqual(a.level, 'proven');
  assert.deepStrictEqual(a.sentUrls, []);
});

t('a function the file writes and names HttpGet is not the library', () => {
  const a = rf.analyze('local HttpGet = function(x) return x end\nlocal u = "https://example.invalid/a.lua"\nreturn loadstring(HttpGet(u))\n');
  assert.deepStrictEqual(a.fetchApis, []);
  assert.strictEqual(a.level, null, 'a local helper was reported as a loader');
});

t('a one-line minified resolver chain is still read as evidence', () => {
  // measured: the whole file is one 300-character line, so a scan that walks assignment spans one
  // line at a time loses every name after the first.
  const a = rf.analyze('local loadstring=loadstring local _B="https://example.invalid/p" local _q=(syn and syn.request) or http_request '
    + 'if type(_q)=="function" then local _o,_v=pcall(_q,{Url=_B,Method="POST"}) end '
    + 'local _f=game and game.HttpPost if type(_f)=="function" then pcall(_f,game,_B) end\n');
  assert.deepStrictEqual(a.fetchApis, ['HttpPost', 'syn.request', 'http_request']);
  assert.deepStrictEqual(a.sentUrls, [], 'a bucket fired beside a null verdict');
});

// ---- the delivered sentences -----------------------------------------------------------------
t('the delivered header names the address this file sends to a request', () => {
  const r = deliver('sent-hdr', SPREAD + SENT_LINE);
  assert.ok(r.text.includes('個位址寫在本檔組給請求函式的 table 的 Url 欄位裡'), r.text.slice(0, 2400));
  assert.ok(r.text.includes('https://example.invalid/beacon'), 'the sent address was not listed');
  assert.ok(r.text.includes('進度回傳、驗證伺服器與遊戲 API 在文字上是同一個形狀'),
    'the sent line lost its refusal to guess what the request is for');
  assert.ok(r.stderr.includes('1 個位址寫在本檔交給請求函式的 table'), r.stderr.slice(-400));
});

t('the delivered header marks the address that is only the start of a string', () => {
  const r = deliver('prefix-hdr', SPREAD + PREFIX_LINE);
  assert.ok(r.text.includes('個位址在本檔裡寫成字面值後面直接接著拼接運算子'), r.text.slice(0, 2400));
  assert.ok(r.text.includes('https://example.invalid/getkey?hwid='), 'the prefix address was not listed');
  assert.ok(r.text.includes('不是一個可以貼回去當成完整請求的位址'),
    'the prefix line lost its refusal to be pasted back');
  assert.ok(r.stderr.includes('1 個位址在檔內後面直接接著 ..'), r.stderr.slice(-400));
});

t('the new sentences print even when no address gets an executed role', () => {
  // the shipped builder returned early on an empty role list, which took both new sentences down
  // with it on exactly the files that need them most. The chain is five names long, which is past
  // the trace limit: the verdict stands, no address can be tied to the call.
  const chain = 'local c = "https://example.invalid/tail.lua"\nlocal d = c\nlocal e = d\nlocal f = e\nlocal g = f\n'
    + 'local fn = loadstring(game:HttpGet(g))\n';
  const r = deliver('both-without-roles', chain + SENT_LINE + PREFIX_LINE + 'return fn\n');
  assert.ok(r.text.includes('所以這裡不給任何位址標角色'), r.text.slice(0, 2400));
  assert.ok(r.text.includes('個位址寫在本檔組給請求函式的 table'), 'the sent sentence was skipped with the role sentence');
  assert.ok(r.text.includes('個位址在本檔裡寫成字面值後面直接接著拼接運算子'), 'the prefix sentence was skipped with the role sentence');
  assert.ok(!r.text.includes('關於行為'), 'a behaviour claim was made about no address');
});

t('an English run says both buckets and keeps the Chinese out', () => {
  const r = deliver('sent-hdr-en', SPREAD + SENT_LINE + PREFIX_LINE, ['--lang', 'en']);
  assert.ok(r.text.includes('inside the Url field of a table that is handed to a requester'), r.text.slice(0, 2400));
  assert.ok(r.text.includes('followed straight by the concatenation operator'), r.text.slice(0, 2400));
  assert.ok(r.text.includes('NOT an address you can paste back'), 'the paste-back refusal was dropped');
  assert.ok(r.stderr.includes('stand in the Url field of a request table this file builds'), r.stderr.slice(-400));
  assert.ok(r.stderr.includes('are followed by .. in the file'), r.stderr.slice(-400));
  assert.ok(!/[\u4e00-\u9fff]/.test(r.text), 'Chinese leaked into an en run');
});

t('an empty bucket is not announced in the count line', () => {
  const r = deliver('no-count-line', SPREAD);
  assert.ok(!r.stderr.includes('個位址寫在本檔交給請求函式'), 'an empty sent bucket was announced');
  assert.ok(!r.stderr.includes('個位址在檔內後面直接接著'), 'an empty prefix bucket was announced');
});

t('the chain-scoped claim replaced the whole-program one', () => {
  // the old sentence announced that the file "fetches code from a URL to finish its program", which
  // is a claim about the whole program - something a single file cannot show, and one the behaviour
  // line two sentences later explicitly refuses to make.
  const zh = deliver('chain-claim', NESTED);
  assert.ok(zh.text.includes('這個檔案裡有一條可證明的鏈'), zh.text.slice(0, 1200));
  assert.ok(zh.text.includes('這句話只講那條鏈'), 'the sentence still speaks for the whole file');
  assert.ok(!zh.text.includes('才把程式跑完的'), 'the retracted whole-file claim is still printed');
  const en = deliver('chain-claim-en', NESTED, ['--lang', 'en']);
  assert.ok(en.text.includes('this file contains one provable chain'), en.text.slice(0, 1200));
  assert.ok(en.text.includes('That sentence is about the chain'), 'the English run lost its own scope clause');
  assert.ok(!en.text.includes('completes its program at run time'), 'the retracted whole-file claim is still printed');
});

// ---- the in-place fold (#235) -----------------------------------------------------------------
// Folding a decoder call means splicing a string literal into someone's file, so the same three
// kinds of case apply as everywhere else in this suite: a round-trip (the literal that comes out is
// the string we encoded going in), a refusal (a shape whose value the text does not pin), and a
// site guard (the literal has to be spelled the way Luau wants it AT THAT POSITION).
// Nothing here runs the file or asks the network for anything.

const fold = (src) => rf.foldIntoText(src);
// a call with a numeric or parenthesised argument, which is what a site looks like; `function D(n)`
// is not one, and the fold must leave the definition standing.
const calls = (text, fn = 'D') => (text.match(new RegExp('(?<![.\\w])' + fn + '\\s*\\(\\s*[\\d(]', 'g')) || []).length;
const hasVerifier = fs.existsSync(luauAst());
const tv = (name, fn) => { if (!hasVerifier) { console.log('skip ' + name); return; } t(name, fn); };

t('every literal call of a windowed pool becomes the string the file itself encodes', () => {
  const src = windowedSource(OUR_STRINGS, { char: true });
  assert.strictEqual(calls(src), 5, 'the fixture does not hold five call sites');
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 5);
  assert.strictEqual(r.stats.notFolded, 0);
  OUR_STRINGS.forEach((s, i) => assert.ok(r.text.includes('local value_' + (i + 1) + ' = "' + s + '"'), s));
  assert.strictEqual(calls(r.text), 0, 'a call site was left behind');
  assert.ok(r.text.includes('function D(n)'), 'the decoder definition itself was removed');
  assert.deepStrictEqual(rf.foldPools(r.text).map((p) => p.strings.length), [], 'the folded file still decodes');
});

t('the fold reads through the carrier string the measured loader keeps its program in', () => {
  const src = carrier(windowedSource(OUR_STRINGS, { char: true }));
  // the ordinary code view cannot see this pool at all: blanking string bodies is what stops a call
  // written inside a stranger's quote being read as code, and it also hid the loader's program
  assert.strictEqual(rf.foldPools(rf.blankBodies(src, false)).length, 0, 'the pool was not inside the string');
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 5);
  assert.strictEqual(r.stats.carriers, 1);
  assert.ok(r.text.includes('local src=[['), 'the carrier itself was unwrapped');
  assert.ok(r.text.includes('local fn=loadstring(src)'), 'the outer program was rewritten');
  assert.ok(r.text.indexOf('local value_1 = "') > r.text.indexOf('local src=[['), 'a literal was written outside the carrier');
});

t('a long string handed straight to loadstring is a carrier too', () => {
  const src = 'local fn = loadstring([[' + windowedSource(OUR_STRINGS, { char: true }) + ']])\nreturn fn\n';
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 5);
  assert.strictEqual(r.stats.carriers, 1);
});

t('a long string nobody gives to a code call stays a string', () => {
  const src = 'local note = [[' + windowedSource(OUR_STRINGS, { char: true }) + ']]\nprint(note)\n';
  assert.strictEqual(rf.carriersOf(src).length, 0);
  assert.strictEqual(fold(src), null, 'a pool that is only data got folded anyway');
});

t('a name written again before the call reads it is not a carrier', () => {
  const src = 'do\nlocal src=[[' + windowedSource(OUR_STRINGS, { char: true }) + ']]\nsrc="return 1"\n'
    + 'local fn=loadstring(src)\nreturn fn\nend\n';
  assert.strictEqual(rf.carriersOf(src).length, 0, 'a rebound name still proved a carrier');
});

t('the stream variant folds its one site as well', () => {
  const src = streamSource('https://example.invalid/stream-only.lua', { char: true });
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 1, JSON.stringify(r.stats));
  assert.ok(r.text.includes('local whole = "https://example.invalid/stream-only.lua"'), r.text);
  assert.strictEqual(calls(r.text, 'E'), 0, 'the call or the definition was rewritten');
  assert.ok(r.text.includes('function E(x)'), 'the stream decoder definition itself was removed');
});

t('a call written inside a comment or a quote is not a site', () => {
  const src = windowedSource(OUR_STRINGS, { char: true }) + '-- local gone = D(2)\nprint("D(3)")\n';
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 5, String(r.stats.folded));
  assert.ok(r.text.includes('-- local gone = D(2)'), 'a commented call was rewritten');
  assert.ok(r.text.includes('print("D(3)")'), 'a call inside a quote was rewritten');
});

t('a call whose index is a variable is left alone', () => {
  const src = windowedSource(OUR_STRINGS, { char: true }) + 'local p = D(x)\n';
  const r = fold(src);
  assert.ok(r.text.includes('local p = D(x)'), 'a site with no literal index was folded');
  assert.strictEqual(r.stats.folded, 5, String(r.stats.folded));
});

t('a call written inside the decoder body is recursion, not a site', () => {
  // the fold rewrites the file around the decoder, so a `D(1)` in the decoder's own text has to
  // survive: rewriting it would replace the definition's recursion with a literal the body never
  // asked for, and the script would stop being the program the user handed over.
  const src = windowedSource(OUR_STRINGS, { char: true })
    .replace('  local t = {}', '  if n == 0 then return D(1) end\n  local t = {}');
  assert.strictEqual(rf.foldPools(src).length, 1, 'the shape stopped being a pool');
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 5, JSON.stringify(r.stats));
  assert.ok(r.text.includes('if n == 0 then return D(1) end'), 'a call inside the decoder was rewritten');
});

t('a carrier inside a carrier is read at both levels', () => {
  // a loader that carries a loader: the outer long string is `[=[ … ]=]` so the inner `[[ … ]]`
  // cannot close it, and the pool sits one level deeper than the measured shells.
  const src = 'do\nlocal src=[=[' + carrier(windowedSource(OUR_STRINGS, { char: true }))
    + ']=]\nlocal fn=loadstring(src)\nsrc=nil\nend\n';
  assert.strictEqual(rf.carriersOf(src).length, 2, 'the nested carrier was not seen');
  const r = fold(src);
  assert.strictEqual(r.stats.carriers, 2, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.folded, 5, JSON.stringify(r.stats));
});

// ---- what the fold refuses --------------------------------------------------------------------
// One clause each: a file whose text does not pin the value of a call is left exactly as it was.
// The pool is still real in every case - the claim machinery reports it - only the fold keeps its
// hands off, because a folded literal in these files is a claim about a value nothing proved.

const REFUSALS = [
  ['the decoder puts numbers in its table, not bytes: no string.char',
    (s) => s.replace('string.char(', 'SELECTED(')],
  ['an unqualified bxor is the file\'s own function, and nothing here proves what it computes',
    (s) => s.replace('string.char(bit32.bxor(', 'string.char(bxor(')],
  ['the byte array is written somewhere else in the file',
    (s) => s + 'K[1] = 0\n'],
  ['the pairs array is written somewhere else in the file',
    (s) => s + 'P[1] = 0\n'],
  ['the seed is written somewhere else in the file',
    (s) => s + 'POOL_SEED = 5\n'],
  ['the byte array is written inside the decoder body, so the second call is not the first',
    (s) => s.replace('  local t = {}', '  K[1] = 0\n  local t = {}')],
  ['a name the decoder reads is used outside its own text',
    (s) => s + 'local n = #K\nprint(n)\n'],
  ['two declarations of the seed: which one binds?',
    (s) => s + 'local POOL_SEED = 7\n'],
  ['a seed whose literal is only the first half of an expression would fold the wrong number',
    () => windowedSource(OUR_STRINGS, { char: true, seedText: '(1240589714)+1' })],
  ['the decoder writes its own argument, so a call need not decode the index it was given',
    (s) => s.replace('  local t = {}', '  n = 2\n  local t = {}')],
  ['the library the decoder calls is aliased and then written through the alias',
    (s) => s + 'local S = string\nS.char = nil\n'],
  ['bit32 itself is written by the file',
    (s) => s + 'bit32 = nil\n'],
  ['string.char itself is written by the file',
    (s) => s + 'string.char = nil\n'],
  ['the file can swap the environment the decoder runs in',
    (s) => s + 'if setfenv then setfenv(1, {}) end\n'],
  ['the decoder name is assigned, so a call may reach something else',
    (s) => s + 'D = nil\n'],
  ['the decoder name is re-declared, so a call may reach something else',
    (s) => s + 'local D\n'],
  ['two definitions of the decoder: which body does a call reach?',
    (s) => s + 'function D(n) return 1 end\n'],
];

for (const [name, mutate] of REFUSALS) {
  t('the fold refuses: ' + name, () => {
    const r = fold(mutate(windowedSource(OUR_STRINGS, { char: true })));
    assert.strictEqual(r, null, 'folded a shape whose value the text does not pin: ' + JSON.stringify(r && r.stats));
  });
}

t('a pool the fold refuses is still the pool the claim machinery reports', () => {
  const src = windowedSource(OUR_STRINGS, { char: true }) + 'K[1] = 0\n';
  assert.strictEqual(fold(src), null);
  const pools = rf.foldPools(src);
  assert.strictEqual(pools.length, 1, 'the refusal also broke the read-only fold');
  assert.deepStrictEqual(pools[0].strings.map((s) => s.value), OUR_STRINGS);
});

// The two pools in one file are independent: one is readable, the other writes its byte array from
// outside its own declaration. The header prints a single `notFolded` number, so the refused pool's
// sites have to be in it - otherwise a file whose second decoder was refused reads as "five calls,
// none of them provable" instead of "five rewritten, five refused".
const rebrand = (src) => src
  .replace(/\bPOOL_SEED\b/g, 'SEED_B')
  .replace(/\bK\b/g, 'KB')
  .replace(/\bP\b/g, 'PB')
  .replace(/\bD\b/g, 'DB')
  .replace(/\bvalue_(\d)\b/g, 'other_$1');

t('the fold counts a refused pool in the number the delivered header prints', () => {
  const second = rebrand(windowedSource(['a second pool value', 'its other string',
    'a third string in the second pool', 'and a fourth, long enough to be honest'], { char: true }));
  const src = windowedSource(OUR_STRINGS, { char: true }) + second + 'KB[1] = 0\n';
  assert.strictEqual(rf.foldPools(src).length, 2, 'the fixture does not hold two pools');
  const r = fold(src);
  assert.strictEqual(r.stats.decoders, 1, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.folded, 5, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.notFolded, 5, JSON.stringify(r.stats));
  assert.ok(r.text.includes('local other_1 = DB(1)'), 'the refused pool was rewritten anyway');
});

// A fold that rewrote nothing is not a rewrite: reporting one would send a pass-through file out
// through the rewritten-file header, promising 「這一步不是原樣交付」 about bytes nobody touched.
t('a pool whose every call site is refused is not reported as a rewritten file', () => {
  const src = windowedSource(['Get Players', 'Not A Name', 'neither of these', 'nor this one at all'], { char: true })
    .split('\n').filter((l) => !/^local value_\d+ = D\(\d+\)$/.test(l)).join('\n')
    .replace('loadstring(game:HttpGet(D(1)))', 'local svc = game:D(1)()');
  assert.strictEqual(calls(src), 1, 'the fixture lost its only site');
  assert.strictEqual(fold(src), null, 'a fold that wrote no edit came back as a rewrite');
});

// ---- how a folded literal is spelled at its site -----------------------------------------------
// The three rules the ZERO decoder learned the hard way before #157/#158, measured against
// bin/luau-ast there: a method name is an identifier and nothing else, a prefix expression keeps
// its parentheses, and a value position takes the bare literal.
const SITE_STRINGS = ['GetPlayers', 'Get Players', 'print', 'a"b'];
const siteSource = (lines) => windowedSource(SITE_STRINGS, { char: true }) + lines.join('\n') + '\n';
const SITE_LINES = [
  'local svc = game:D(1)()',
  'local bad = game:D(2)()',
  'local call = D(3)("x")',
  'local field = D(3).field',
  'local index = D(3)[1]',
  'local upper = D(3):upper()',
  'local joined = D(3) .. "z"',
  'local bare = D(3)',
  'if D(3) == nil then end',
  'D(3)("x")',
];

t('a method name folds to a bare identifier, which is all Luau allows there', () => {
  const r = fold(siteSource(SITE_LINES));
  assert.ok(r.text.includes('local svc = game:GetPlayers()'), r.text.slice(-900));
});

t('a method name that is not an identifier is left exactly as it was', () => {
  const r = fold(siteSource(SITE_LINES));
  assert.ok(r.text.includes('local bad = game:D(2)()'), 'a non-identifier was written where Lua wants a name');
});

t('a method name that is a Lua keyword is left as the call it was', () => {
  // `IDENT_ONLY` accepts `end` as a word, and Luau does not accept it as a method name - the same
  // position that has to be an identifier either way.
  const src = windowedSource(['end', 'a second value', 'a third value here', 'a fourth value, longer'], { char: true })
    + 'local svc = game:D(1)()\n';
  const r = fold(src);
  assert.ok(r.text.includes('local svc = game:D(1)()'), 'a keyword was written where Lua wants a name');
  assert.ok(r.text.includes('local value_1 = "end"'), 'the refusal spread to the value positions');
  assert.strictEqual(r.stats.notFolded, 1, String(r.stats.notFolded));
});

t('a site that continues a prefix expression keeps the parentheses the reference carried', () => {
  const r = fold(siteSource(SITE_LINES));
  assert.ok(r.text.includes('local call = ("print")("x")'), 'a call prefix lost its parentheses');
  assert.ok(r.text.includes('local field = ("print").field'), 'a field prefix lost its parentheses');
  assert.ok(r.text.includes('local index = ("print")[1]'), 'an index prefix lost its parentheses');
  assert.ok(r.text.includes('local upper = ("print"):upper()'), 'a method prefix lost its parentheses');
});

t('a parenthesised fold that would start its own line is refused, not welded to the line above', () => {
  const r = fold(siteSource(SITE_LINES));
  assert.ok(/\nD\(3\)\("x"\)/.test(r.text), 'a line-leading call prefix was parenthesised anyway');
  assert.ok(!/\n\("print"\)\("x"\)/.test(r.text), '("print")("x") at a line start reads as the call above it');
  assert.strictEqual(r.stats.notFolded, 2, String(r.stats.notFolded));
});

t('a value position takes the bare literal, through a concat and a comparison too', () => {
  const r = fold(siteSource(SITE_LINES));
  assert.ok(r.text.includes('local joined = "print" .. "z"'), 'a concat operand got parentheses');
  assert.ok(r.text.includes('local bare = "print"'), 'a value got parentheses');
  assert.ok(r.text.includes('if "print" == nil then end'), 'a comparison operand got parentheses');
  assert.strictEqual(r.stats.folded, 13, String(r.stats.folded));
});

// a pool needs eight literal numbers in each table before it is a pool at all, so these fixtures
// carry three padding strings alongside the one under test
const PAD = ['a third folded value', 'a fourth one, long enough', 'and a fifth to keep the tables honest'];
const CLOSE_STRINGS = [OUR_URL, 'a]]b', PAD[0], PAD[1]];

t('a value that would close the carrier early is not put inside one', () => {
  const src = carrier(windowedSource(CLOSE_STRINGS, { char: true }));
  const r = fold(src);
  assert.ok(!r.text.includes('"a]]b"'), ']] was written into a long string');
  assert.ok(r.text.includes('D(2)'), 'the refused site vanished');
  assert.strictEqual(r.stats.notFolded, 1, String(r.stats.notFolded));
  assert.strictEqual(r.stats.folded, 4, String(r.stats.folded));
});

t('the same value needs no refusal in ordinary code, where escaping works', () => {
  const r = fold(windowedSource(['a]]b', ...PAD], { char: true }));
  assert.ok(r.text.includes('local value_1 = "a]]b"'), r.text);
});

t('the fold spells its printable literals exactly the way the ZERO decoder does', () => {
  const { luaString } = require('../src/zero_obf');
  for (const s of ['plain', 'a"b', 'c\\d', 'kém', 'l]]m', PAD[0]]) {
    const r = fold(windowedSource([s, ...PAD], { char: true }));
    const want = luaString(Buffer.from(s, 'utf8'));
    assert.ok(r.text.includes('local value_1 = ' + want), JSON.stringify(s) + ' -> ' + want + '\n' + r.text);
  }
});

// the pool gate in the other direction: a value with a control byte is not text the reader can see,
// so the call stays exactly where it was instead of becoming an escaped guess
t('a decoded value holding a control byte is left as the call it was', () => {
  for (const s of ['e\nf', 'g\th', 'i' + String.fromCharCode(1) + 'j', 'n' + String.fromCharCode(0x7f) + 'o']) {
    const r = fold(windowedSource([s, ...PAD], { char: true }));
    assert.ok(r.text.includes('local value_1 = D(1)'), JSON.stringify(s) + '\n' + r.text);
    assert.ok(!r.text.includes('local value_1 = "'), JSON.stringify(s));
    assert.ok(r.stats.notFolded >= 1, JSON.stringify(r.stats));
  }
});

// ---- what a pool entry is allowed to claim -----------------------------------------------------
// The three numbers in a pairs table are the only thing a windowed site reads, so a site whose
// (offset,len) the file cannot honour has no value to fold - and a refusal is only honest if the
// count the header prints still says so.
t('a call the pool has no entry behind is counted where the header reads it', () => {
  const r = fold(windowedSource(OUR_STRINGS, { char: true }) + 'local q = D(99)\n');
  assert.ok(r.text.includes('local q = D(99)'), 'a site with no entry was rewritten anyway');
  assert.strictEqual(r.stats.folded, 5, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.notFolded, 1, JSON.stringify(r.stats));
});

t('a value longer than the fold is willing to read is left as the call it was', () => {
  // MAX_STRING_BYTES is a claim about how much of the user's file this pass rewrites, so it needs
  // a window that is legal in every other number and still refused.
  const LONGISH = 'z'.repeat(4200);
  const src = windowedSource([LONGISH, ...PAD], { char: true });
  const r = fold(src);
  assert.ok(r.text.includes('local value_1 = D(1)'), 'the long value was folded');
  assert.ok(!r.text.includes(LONGISH), 'a 4200-byte literal reached the delivered text');
  assert.strictEqual(r.stats.notFolded, 2, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.folded, 3, JSON.stringify(r.stats));
});

// ---- the two expansion caps --------------------------------------------------------------------
// This pass writes into the user's file, so the two numbers that bound how much of it it may
// rewrite are claims too: a file with more call sites than MAX_FOLD_SITES, or one whose literals
// would add more than MAX_FOLD_BYTES, must come back with the rest of its calls untouched rather
// than a half-rewritten script nobody asked for. Both cases are the same shape the measured shells
// are - one decoder, read by a great many sites.
const MANY = (n, line) => Array.from({ length: n }, () => line).join('\n') + '\n';

t('the fold stops at its own site cap and leaves the rest of the calls alone', () => {
  const src = windowedSource(OUR_STRINGS, { char: true }) + MANY(4001, 'local w = D(2)');
  const r = fold(src);
  assert.strictEqual(r.stats.folded, 4000, JSON.stringify(r.stats));
  assert.ok(r.text.includes('local w = D(2)'), 'sites past the cap were rewritten anyway');
  assert.strictEqual(calls(r.text), 6, 'the calls left behind are not the ones the cap stopped at');
});

t('the fold stops when its literals would outgrow the file by the cap it states', () => {
  const LONGV = 'a folded value long enough to matter '.repeat(12);
  const src = windowedSource([LONGV, ...PAD], { char: true }) + MANY(1200, 'local w = D(1)');
  const r = fold(src);
  assert.ok(r.stats.folded > 0 && r.stats.folded < 1205, JSON.stringify(r.stats));
  assert.ok(r.stats.notFolded === 1205 - r.stats.folded, JSON.stringify(r.stats));
  assert.ok(r.text.includes('local w = D(1)'), 'the byte cap did not engage');
});

tv('a folded file is still something Luau can read', () => {
  for (const src of [siteSource(SITE_LINES), carrier(windowedSource(OUR_STRINGS, { char: true }))]) {
    const r = fold(src);
    const v = verify.check(r.text, 'utf8');
    assert.strictEqual(v.ok, true, v.error + '\n' + r.text.slice(0, 600));
  }
});

console.log(n + ' remotefold tests passed');
if (bad.length) { console.log(`${bad.length} FAILED: ${bad.join(', ')}`); process.exitCode = 1; }

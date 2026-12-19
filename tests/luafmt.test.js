'use strict';
// The beautifier is the last pass before a file reaches the Desktop, so its contract is
// narrow: whitespace may change, nothing else. These tests hold that line.
const assert = require('assert');
const { format, tokenize, merges } = require('../src/luafmt');

let pass = 0;
function t(name, fn) { fn(); pass++; console.log('ok ' + name); }
const sig = (s) => tokenize(s).map((x) => `${x.kind}:${x.t}`).join('\n');

t('a compound ..= stays one operator', () => {
  const src = 'local s = ""\ns ..= "x"\n';
  const out = format(src);
  assert.ok(/\.\.=/.test(out), out);
  assert.ok(!/\.\.\s+=/.test(out), out);
  assert.strictEqual(sig(out), sig(src));
});
t('every Luau compound assignment survives', () => {
  for (const op of ['+=', '-=', '*=', '/=', '%=', '^=', '..=']) {
    const src = `local a = 1\na ${op} 2\n`;
    const out = format(src);
    assert.ok(out.includes(`a ${op} 2`), op + ' -> ' + out);
    assert.strictEqual(sig(out), sig(src), op);
  }
});
t('integer division is not split into two slashes', () => {
  const src = 'local a = 7 // 2\nlocal b = 1 //= 2\n';
  const out = format(src);
  assert.ok(/7 \/\/ 2/.test(out) && /\/\/=/.test(out), out);
  assert.strictEqual(sig(out), sig(src));
});
t('formatting only ever moves whitespace', () => {
  const src = 'if a and not b or c==d then\nprint( "x" .. y )\nend\n';
  assert.strictEqual(sig(format(src)), sig(src));
});
t('strings and long brackets are never rewritten', () => {
  const src = 'local a = "if x then end"\nlocal b = [[\n  raw\n]]\n';
  assert.ok(format(src).includes('"if x then end"'));
  assert.strictEqual(sig(format(src)), sig(src));
});
t('two statements crammed onto one line are split apart', () => {
  const out = format('local chunk, v2 = loadstring(response) assert(chunk, v2)\n');
  assert.strictEqual(out, 'local chunk, v2 = loadstring(response)\nassert(chunk, v2)\n');
  assert.strictEqual(sig(out), sig('local chunk, v2 = loadstring(response) assert(chunk, v2)\n'));
  const chain = format('RunService = game:GetService("RunService") ReplicatedStorage = game:GetService("ReplicatedStorage")\n');
  assert.strictEqual(chain.split('\n').filter(Boolean).length, 2, chain);
  assert.strictEqual(format(chain), chain, 'must be idempotent');
});
t('a value followed by a call, field or concat is not a new statement', () => {
  for (const src of ['f(a)(b)\n', 'a:b(c):d()\n', 'x = y .. z\n', 't = {}\n',
    'print("a") -- trailing\n', 'local r = require("foo").bar\n', 't[1][2] = 3\n']) {
    assert.strictEqual(format(src), src, src);
  }
});
t('a table constructor gets one field per line, nested ones stay indented', () => {
  const src = 'local q = { ["a"] = 1, ["b"] = { 2, 3 } }\n';
  const out = format(src);
  assert.strictEqual(out, 'local q = {\n  ["a"] = 1,\n  ["b"] = {\n    2,\n    3\n  }\n}\n');
  assert.strictEqual(sig(out), sig(src));
  assert.strictEqual(format(out), out, 'must be idempotent');
  // commas inside a call or a table index are not field separators
  assert.strictEqual(format('f(a, b)\n'), 'f(a, b)\n');
  assert.strictEqual(format('local a = f({ x = 1 }, { y = 2 })\n'),
    'local a = f({\n  x = 1\n}, {\n  y = 2\n})\n');
});
t('joinable token pairs always keep their space', () => {
  for (const src of ['t = { [ [[x]] ] = 1 }\n', 'a = t[ [=[y]=] ]\n', 'x = a - -b\n', 'x = a // b\n']) {
    assert.strictEqual(sig(format(src)), sig(src), src);
  }
});
t('a Luau type annotation reads with its space, a method call without', () => {
  assert.strictEqual(format('local x:number=1\n'), 'local x: number = 1\n');
  assert.ok(format('game:GetService("Players")\n').startsWith('game:GetService('));
});
t('formatting is idempotent', () => {
  const src = 'for i=1,10 do\nlocal t = {}\nt[i] = i ^ 2\nend\n';
  const once = format(src);
  assert.strictEqual(format(once), once);
});
t('an input with no tokens collapses to a single newline', () => {
  assert.strictEqual(format(''), '\n');
  assert.strictEqual(format('\n \n'), '\n');
});
// A declaration with no value (`local tbl`) ends at its last name, so whatever follows it is
// a new statement. Before this rule the delivered BloxFruit file read `local tbl tbl = {`,
// which is a different program - and equivcheck/luau-ast both waved it through because the
// tokens were still there and `local tbl tbl` happens to be a legal *next* line.
t('a valueless local is never glued to the statement after it', () => {
  for (const [src, want] of [
    ['local tbl\n\ntbl = {\n  a = 1\n}\n', 'local tbl\ntbl = {\n  a = 1\n}\n'],
    ['local x\nreturn x\n', 'local x\nreturn x\n'],
    ['local x\nbreak\n', 'local x\nbreak\n'],
    ['local c\nprint(a, b, c)\n', 'local c\nprint(a, b, c)\n'],
    ['local A, B\nB = 1\n', 'local A, B\nB = 1\n'],
    ['return f\nf()\n', 'return f\nf()\n'],
    ['if x then\nend\nprint(1)\n', 'if x then\nend\nprint(1)\n'],
  ]) {
    const out = format(src);
    assert.strictEqual(out, want, src);
    assert.strictEqual(sig(out), sig(src), src);
    assert.strictEqual(format(out), out, 'must be idempotent: ' + src);
  }
});
t('the names that legitimately take a name keep their statement together', () => {
  for (const src of ['local function f(a)\n  return a\nend\n', 'for i, v in ipairs(t) do\nend\n',
    'while a do\nend\n', 'repeat\nuntil a\n', 'local q = { a = 1, b = 2 }\n',
    'game:GetService("Players")\n', 'a.b.c = 1\n', 'f"str"\n', 't = { a\n, b }\n']) {
    assert.strictEqual(format(src), format(format(src)), src);
  }
});
t('a Luau type alias keeps its declared name, and the next statement still splits', () => {
  const src = 'type Foo = number\nexport type Bar = string\n';
  assert.strictEqual(format(src), src);
  const crammed = format('type Foo = number export type Bar = string\n');
  assert.strictEqual(crammed, src);
  assert.strictEqual(sig(crammed), sig(src));
});
t('a Luau local attribute is not spread into a comparison', () => {
  for (const src of ['local x <const> = 1\n', 'local y <close> = f()\n']) {
    const out = format(src);
    assert.ok(out.includes('<const>') || out.includes('<close>'), src + ' -> ' + out);
    assert.strictEqual(out, src, src);
    assert.strictEqual(sig(out), sig(src), src);
  }
});
t('a goto label is a statement of its own', () => {
  const src = 'f(1)\n::lbl::\ngoto lbl\n';
  const out = format('f(1) ::lbl::\ngoto lbl\n');
  assert.strictEqual(out, src);
  assert.strictEqual(sig(out), sig(src));
  assert.strictEqual(format(src), src, 'must be idempotent');
  // an annotation is not a label
  assert.strictEqual(format('local x :: number = 1\n'), 'local x :: number = 1\n');
});

t('a binary integer literal is one token and stays on one line', () => {
  // MoonVeil writes `{[0b10] = 0b11}`; read as `0` + `b10` the beautifier put a break
  // between the two halves, which is the syntax error that used to throw away the whole
  // cleanup of the user's MoonVeil file.
  const src = 'local b = string.char\nb = {[0b10] = 0b11, [0b11] = b}\nb[1] = b\n';
  const out = format(src);
  assert.strictEqual((out.match(/0b[01]/g) || []).length, 3, out);
  assert.ok(!/\[\s*\n\s*b1/.test(out), out);
  assert.strictEqual(sig(out), sig(src), 'token stream must be untouched');
  assert.strictEqual(format(out), out, 'must be idempotent');
  // a plain `0` followed by a name is not a literal and still breaks as before
  assert.deepStrictEqual(tokenize('x = 0b').map((y) => y.t), ['x', '=', '0', 'b']);
});
t('a hexadecimal float is one number and stays on one line', () => {
  // Lua 5.4 writes `0x.8p2` / `0x1p-4`. Read as `0` + `x` + `.8` + `p2` the beautifier put a
  // line break inside the literal - and the token-conservation gate cannot catch that class,
  // because it scans both sides with this same tokenizer, so only the parse gate stood between
  // it and the user's file (and the parse gate silently hands over the un-beautified version).
  const src = 'print(0x.8p2, 0x1p-4, 0x1.8p3)\n';
  const out = format(src);
  assert.strictEqual(out, src, out);
  assert.deepStrictEqual(tokenize('x = 0x1p-4').filter((y) => y.kind === 'num').map((y) => y.t), ['0x1p-4']);
  assert.deepStrictEqual(tokenize('x = 0x1.8p3').filter((y) => y.kind === 'num').map((y) => y.t), ['0x1.8p3']);
  // the trailing-dot form is a number too, but a concat right after a hex integer is an operator
  assert.deepStrictEqual(tokenize('x = 0x1.').filter((y) => y.kind === 'num').map((y) => y.t), ['0x1.']);
  assert.deepStrictEqual(tokenize('x = 0xFF .. y').map((y) => y.t), ['x', '=', '0xFF', '..', 'y']);
  assert.deepStrictEqual(tokenize('x = 0x.8p2 .. "s"').map((y) => y.t), ['x', '=', '0x.8p2', '..', '"s"']);
  assert.strictEqual(sig(out), sig(src), 'token stream must be untouched');
  assert.strictEqual(format(out), out, 'must be idempotent');
});

t('a numeral cut short is still one numeral', () => {
  // `0x`, `0x1p`, `1e`, `1e+` - a file truncated in the middle of a constant, or an
  // obfuscator's own junk. src/astclean.js scans them as ONE number (that is what Lua's
  // read_numeral does: it keeps taking alphanumerics, `.` and a sign), and this lexer used to
  // read `0` + `x`, `1` + `e` + `+`. The layout pass then wrote `local v = 1\ne + print(v)` -
  // a statement the source never had - and the conservation gate, which scans both sides with
  // THIS tokenizer, reported every token identical.
  for (const v of ['0x', '0X', '0x1p', '0x1P', '0x1p+', '1e', '1E', '1e+', '1e-', '.5e', '0xFF_e']) {
    assert.deepStrictEqual(tokenize(`x = ${v}`).map((y) => y.t), ['x', '=', v], v);
    assert.deepStrictEqual(tokenize(`print(${v},${v})`).map((y) => y.t), ['print', '(', v, ',', v, ')'], v);
  }
  // a `0b` with no digit after it is genuinely a zero and a name - the same thing the other
  // lexer does, so the shape has to stay split here too
  assert.deepStrictEqual(tokenize('x = 0b').map((y) => y.t), ['x', '=', '0', 'b']);
  const src = 'local v = 1e+ print(v)\n';
  const out = format(src);
  assert.strictEqual(out, 'local v = 1e+\nprint(v)\n', out);   // break between statements, never inside the numeral
  assert.strictEqual(sig(out), sig(src), 'token stream must be untouched');
  assert.strictEqual(format(out), out, 'must be idempotent');
});

t('the Lua 5.3 shift operators are one token each', () => {
  // `<<` and `>>` are Lua 5.3, not Luau, so no gate on this machine will parse them. That is
  // exactly why the lexer has to read them as one operator: split into `<` + `<`, the layout
  // rules can break between the halves, and a rewrite that glues a lone `<` back together
  // would write an operator the source never contained.
  const src = 'local b = a << 2\nlocal c = b >> 1\nlocal d = e << f\n';
  const out = format(src);
  assert.strictEqual(out, src, out);
  assert.deepStrictEqual(tokenize('a << b >> c').map((y) => y.t), ['a', '<<', 'b', '>>', 'c']);
  assert.deepStrictEqual(tokenize('a <<= 2').map((y) => y.t), ['a', '<<', '=', '2']);
  // the pair rules are the last line of defence: two operator halves may never be glued.
  assert.strictEqual(merges('..', '='), true);
  assert.strictEqual(merges('<', '<'), true);
  assert.strictEqual(merges('>', '>'), true);
  assert.strictEqual(merges('.', '='), true);
  assert.strictEqual(merges('a', 'b'), false);
  assert.strictEqual(sig(out), sig(src));
});
t('a name or a constant longer than any fixed window is still one token', () => {
  // Both word and number scans used to run against a slice of a fixed length, so a 143-char
  // name or an 82-digit constant was cut in half and every layout rule downstream saw a pair
  // of tokens the source never had.
  const name = 'x'.repeat(143);
  const num = '9'.repeat(82);
  const src = `local ${name} = ${num}\n`;
  const toks = tokenize(src);
  assert.deepStrictEqual(toks.map((y) => y.t), ['local', name, '=', num]);
  const out = format(src);
  assert.strictEqual(out, src, out);
  assert.strictEqual(sig(out), sig(src));
  // a long decimal fraction and a long hex run through the same path
  assert.deepStrictEqual(tokenize('y = ' + '7'.repeat(200) + '.5').map((y) => y.t), ['y', '=', '7'.repeat(200) + '.5']);
  assert.deepStrictEqual(tokenize('y = 0x' + 'f'.repeat(60)).map((y) => y.t), ['y', '=', '0x' + 'f'.repeat(60)]);
});
t('an unterminated string ends at its line instead of eating the file', () => {
  // A quote with no closing partner is broken source, and the old scan ran to the end of the
  // file looking for it - so every statement after the broken line disappeared into one string
  // token and the beautifier rewrote the tail of the file as if it were literal text.
  const src = 'local s = "abc\nprint(1)\nprint(2)\n';
  const toks = tokenize(src);
  assert.strictEqual(toks[3].kind, 'str');
  assert.strictEqual(toks[3].t, '"abc');
  assert.ok(toks.some((y) => y.t === 'print'), JSON.stringify(toks.map((y) => y.t)));
  const out = format(src);
  assert.ok(/print\(2\)/.test(out), out);
  assert.strictEqual(format(out), out, 'must be idempotent');
  // the counter-case: a long-bracket string really does span lines, and must stay one token
  assert.deepStrictEqual(tokenize('local t = [[a\nb]]\nprint(1)\n').map((y) => y.t),
    ['local', 't', '=', '[[a\nb]]', 'print', '(', '1', ')']);
});
t('a Lua 5.4 \\z escape keeps a quoted string on one token across lines', () => {
  // `\z` swallows the following whitespace *including newlines*, so the raw newline inside it
  // is not the end of the string. Files that parse (Lua 5.3's own utf8.lua test uses it) would
  // otherwise be truncated at that line by the newline rule above.
  const src = 'local s = "a\\z\n   b"\nprint(1)\n';
  const toks = tokenize(src);
  assert.strictEqual(toks[3].t, '"a\\z\n   b"');
  assert.strictEqual(toks[3].kind, 'str');
  assert.deepStrictEqual(toks.slice(4).map((y) => y.t), ['print', '(', '1', ')']);
  const out = format(src);
  assert.strictEqual(sig(out), sig(src), out);
});

t('a leading shebang stays one token on the first line', () => {
  // Lua, Luau and `bin/luau-ast` all skip line 1 of a file that starts with `#!`. Read as
  // operators and names, the layout rules broke `#!/usr/bin/env lua` in the middle and moved
  // `lua` onto line 2 - where it is a statement, so the delivered file no longer parsed.
  const src = '#!/usr/bin/env lua\nlocal a = 1 print(a)\n';
  const toks = tokenize(src);
  assert.strictEqual(toks[0].kind, 'shebang');
  assert.strictEqual(toks[0].t, '#!/usr/bin/env lua');
  const out = format(src);
  assert.strictEqual(out.split('\n')[0], '#!/usr/bin/env lua', out);
  assert.strictEqual(sig(out), sig(src), 'token stream must be untouched');
  assert.strictEqual(format(out), out, 'must be idempotent');
  // a call has no keyword that forces a line break, so without the dedicated branch the first
  // statement is appended to the shebang: `#!/usr/bin/env lua print(1)`, which is a comment in
  // every Lua reader and so throws the whole script away.
  assert.strictEqual(format('#!/usr/bin/env lua\nprint(1)\n'), '#!/usr/bin/env lua\nprint(1)\n');
  // only a FIRST-LINE `#!` is special: a hash-bang sequence in the middle of a file is text
  assert.deepStrictEqual(tokenize('local a = 1\n#!x\n').map((y) => y.t).includes('#!x'), false);
  assert.deepStrictEqual(tokenize('#!/x').map((y) => y.t), ['#!/x']);
  // a file that is only a shebang gets that line and nothing appended to it
  assert.strictEqual(format('#!/usr/bin/env lua'), '#!/usr/bin/env lua\n');
});

t('a file that ends inside a literal keeps its last byte', () => {
  // A truncated script (the ordinary shape of a half-copied obfuscated file) ends inside a
  // long string, a long comment or a quote that never closed. This lexer reads that tail as ONE
  // token, and then appended its usual newline - which lands INSIDE the literal, so the next
  // pass read a longer token, the layout was not idempotent, and every run grew the file.
  const open = ['local s = [[unclosed', 'local x = 1 --[[unterminated', 'local s = "abc',
    'local s = "tail\\', 'local a = 1 --[[\nmore\n', 'print(1) --[[x',
    '#!/usr/bin/env lua\nlocal s = [[open'];
  for (const src of open) {
    const toks = tokenize(src);
    assert.strictEqual(toks[toks.length - 1].open, true, src);
    const out = format(src);
    assert.strictEqual(out, src, `${src} -> ${out}`);
    assert.strictEqual(format(out), out, `${src} must be idempotent`);
  }
  // a literal that DID close still gets the trailing newline, and the flag is only on the
  // token that ran past the last byte
  assert.strictEqual(format('local s = [[x]]'), 'local s = [[x]]\n');
  assert.strictEqual(tokenize('local s = [[x]]').filter((y) => y.open).length, 0);
  assert.strictEqual(tokenize('local a = 1 --[[c]] local b = 2').filter((y) => y.open).length, 0);
  const mixed = tokenize('local a = 1 --[[c]] local b = [[open');
  assert.strictEqual(mixed.filter((y) => y.kind === 'bcomment')[0].open, false, JSON.stringify(mixed));
  assert.strictEqual(mixed[mixed.length - 1].open, true, JSON.stringify(mixed));
});

t('a backslash-newline escape stays inside its string, CRLF included', () => {
  // Lua and Luau both accept `\<newline>` inside a short string, and on a Windows file that
  // break is a CRLF PAIR. The escape scan stepped over only the `\r`, so the `\n` was read as
  // the end of the literal: layout then broke the line inside a string and delivered text that
  // no longer parses, and it also moved the two whitespace bytes into the literal, changing
  // what the script prints. Measured on a CRLF corpus file: `[10]="\<CRLF>"` came out
  // `[10]="\<CR> "`.
  const B = '\\';
  for (const br of ['\r\n', '\n', '\r']) {
    const src = `local s = "a${B}${br}b"\nprint(s)\n`;
    const strs = tokenize(src).filter((y) => y.kind === 'str');
    assert.strictEqual(strs.length, 1, JSON.stringify(tokenize(src)));
    assert.strictEqual(strs[0].t, `"a${B}${br}b"`, JSON.stringify(strs[0]));
    assert.strictEqual(format(src), src, `${JSON.stringify(src)} -> ${JSON.stringify(format(src))}`);
    assert.strictEqual(sig(format(src)), sig(src));
  }
  // `\z` swallows whitespace AFTER it, so it must not be confused with the CRLF rule
  const z = 'local s = "a' + B + 'z\r\n   b"\n';
  assert.strictEqual(tokenize(z).filter((y) => y.kind === 'str')[0].t, z.slice(10).trimEnd(), z);
});

t('a Luau interpolated string is one token that layout never enters', () => {
  // `text {expr} text` is a string literal. Reading its body as tokens let the layout rules put
  // a line break and two spaces into `a {b}`, so the delivered file contained a DIFFERENT string
  // than the input did - and the parse gate cannot see that, because the mangled text still
  // parses. Scanning it as one atomic token is the only thing that keeps the bytes.
  const srcs = ['local s = `plain`\n', 'local s = `a {b} c`\n', 'print(`v {x}`)\n',
    'local s = `x {f("a}b")} y`\n', 'local s = `m {[["}}\n]]} e`\n', 'local t = {[`k {x}`] = 1}\n',
    'local s = `a {{b}} c`\n', 'local s = `a {1 -- } comment\n + 2} b`\n',
    'local s = `a {1 --[=[ } comment ]=]\n + 2} b`\n'];
  for (const src of srcs) {
    const strs = tokenize(src).filter((y) => y.kind === 'str');
    assert.strictEqual(strs.length, 1, `${src} -> ${JSON.stringify(tokenize(src).map((y) => y.kind + ':' + y.t))}`);
    const body = src.slice(src.indexOf('`'), src.lastIndexOf('`') + 1);
    assert.strictEqual(strs[0].t, body, src);
    const out = format(src);
    assert.ok(out.includes(body), `${src} -> ${out}`);
    assert.strictEqual(format(out), out, 'must be idempotent');
    assert.strictEqual(sig(out), sig(src));
  }
  // the closing backtick really ends the token: the statement after it is still a statement
  assert.deepStrictEqual(tokenize('local s = `a {b}` + 1\nprint(s)\n').slice(0, 6).map((y) => y.t),
    ['local', 's', '=', '`a {b}`', '+', '1']);
  // and a backtick with no closing partner stops at its line instead of eating the file
  const trunc = 'local s = `a\nprint(1)\nprint(2)\n';
  assert.strictEqual(tokenize(trunc).filter((y) => y.kind === 'str')[0].t, '`a');
  assert.ok(/print\(2\)/.test(format(trunc)), format(trunc));
  // an unterminated one at the last byte is the open-token case the layout already refuses to grow
  const trunc2 = 'local s = `a';
  assert.strictEqual(tokenize(trunc2).filter((y) => y.open).length, 1, JSON.stringify(tokenize(trunc2)));
  assert.strictEqual(format(trunc2), trunc2);
});

// The formatter is handed a LATIN1 view of the file's bytes, so one Chinese character arrives as
// two or three separate code units here. Built from bytes rather than typed so this fixture is
// about the byte view and not about how this test file happens to be saved.
const utf8View = (s) => Buffer.from(s, 'utf8').toString('latin1');
const WSC = [0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c];
const noWs = (s) => Buffer.from([...Buffer.from(s, 'latin1')].filter((b) => WSC.indexOf(b) < 0));
// every maximal run of bytes >= 0x80, in order: one inserted space splits a run, one dropped byte
// shortens it, so this list is the byte-preservation fingerprint of the whole file
const hiRuns = (s) => {
  const out = [];
  let cur = '';
  for (const b of Buffer.from(s, 'latin1')) {
    if (b >= 0x80) cur += b.toString(16).padStart(2, '0');
    else if (cur) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
};

t('the bytes of one UTF-8 character are never laid out apart', () => {
  // Lua 5.4 reads every byte with the high bit set as a name character and Luau rejects such an
  // identifier outright - but neither one ever splits it in half. This lexer used to make each
  // byte its own operator token, so the layout rules were free to put a SPACE between the bytes of
  // a single character: 本 (e6 9c ac) came back as e6 20 9c 20 ac, and the whitespace skip used
  // /\s/, which matches U+00A0, so a 0xA0 byte was dropped outright. Both rewrite bytes the source
  // held outside any literal, and src/equivcheck.js cannot see it because it re-tokenizes with
  // THIS lexer and the lexer ignores whitespace on both sides - which is how the beautifier cost a
  // Chinese script its layout and then quoted the parse gate an error about bytes it had made.
  const srcs = [utf8View('local 本 = 1\nprint(本)\n'),
    utf8View('local 本=1 local 丠=2\nprint("玩家") -- 中文\n'),
    utf8View('local s = "') + utf8View('丠') + '"\n'];
  for (const src of srcs) {
    const out = format(src);
    assert.deepStrictEqual(hiRuns(out), hiRuns(src), JSON.stringify(src));
    assert.ok(noWs(out).equals(noWs(src)), 'only whitespace may differ: ' + JSON.stringify(src));
    assert.strictEqual(sig(out), sig(src), JSON.stringify(src));
    assert.strictEqual(format(out), out, 'must be idempotent: ' + JSON.stringify(src));
  }
  // the exact bytes, not just the fingerprint: one character, one token, no space inside it
  const named = utf8View('local 本 = 1\nprint(本)\n');
  assert.deepStrictEqual(tokenize(named).map((y) => y.kind), ['word', 'word', 'op', 'num', 'word', 'op', 'word', 'op']);
  assert.strictEqual(Buffer.from(format(named), 'latin1').toString('hex'),
    Buffer.from(named, 'latin1').toString('hex'), 'this file needs no layout at all');
});

t('a line whose only content is a non-ASCII byte is not discarded', () => {
  // flush() asked `line.trim()` whether the line held anything, and JS trim counts U+00A0 - a
  // plain byte of many UTF-8 sequences in this view - as whitespace, so such a line was dropped
  // whole and the formatter deleted a byte the source had (measured on a Luau bytecode blob handed
  // to it by mistake: 23 of them in, 22 out). The emptiness test is now "a token landed here".
  const NB = String.fromCharCode(0x00a0);
  for (const src of ['x = 1\n' + NB + 'y = 2\n', NB + ' = 1\n', 'x = 1\n' + utf8View('丠') + '\ny = 2\n']) {
    const out = format(src);
    assert.strictEqual(hiRuns(out).length, hiRuns(src).length, JSON.stringify(src) + ' -> ' + JSON.stringify(out));
    assert.ok(noWs(out).equals(noWs(src)), 'a byte was lost: ' + JSON.stringify(src) + ' -> ' + JSON.stringify(out));
    assert.strictEqual(format(out), out, 'must be idempotent: ' + JSON.stringify(src));
  }
});

t('a line comment ends at a lone CR, so the script after it is still a script', () => {
  // Lua and Luau both end a line at `\r` (measured with bin/luau.exe: a CR-terminated file runs,
  // and it rejects a raw `\r` inside "..." exactly as it rejects a raw `\n`). Keying only off `\n`
  // read the whole file as this one comment token, so a protected script looked unprotected, no
  // static rule saw any code, and the conservation gate compared one comment with one comment.
  const LF = '-- Obfuscated by TestBrand v1.0\nlocal a = 1\nprint(a)\n';
  const CR = LF.replace(/\n/g, '\r');
  const cr = tokenize(CR);
  assert.strictEqual(cr[0].t, '-- Obfuscated by TestBrand v1.0', JSON.stringify(cr[0]));
  assert.deepStrictEqual(cr.map((x) => x.kind), tokenize(LF).map((x) => x.kind));
  const out = format(CR);
  assert.ok(out.split('\n').length >= 4, out);
  assert.strictEqual(sig(out), sig(CR));
});

t('every line ending analyses one script the same way', () => {
  // Line breaks are separators, not content, so a token's text is compared with its own break
  // bytes removed: `-- head\r` (a CRLF comment keeps its CR, as it always did) is the same token
  // as `-- head\n`.
  const shape = (s) => tokenize(s).map((x) => `${x.kind}:${x.t.replace(/[\r\n]/g, '')}`).join('|');
  const base = '-- head\nlocal a = 1\nprint("x")\n-- tail\n';
  const want = shape(base);
  for (const [tag, src] of [['CR', base.replace(/\n/g, '\r')], ['CRLF', base.replace(/\n/g, '\r\n')]]) {
    assert.strictEqual(shape(src), want, tag + ' token stream differs from LF');
  }
});

t('a CRLF file keeps the bytes this lexer always gave it', () => {
  // The fix is for a LONE `\r`; `\r\n` is one break and its `\r` stays inside the comment token,
  // which is what preserves a Windows file's own line endings through the layout pass.
  const toks = tokenize('-- a\r\nprint(1)\r\n');
  assert.strictEqual(toks[0].kind, 'lcomment');
  assert.strictEqual(toks[0].t, '-- a\r');
  assert.ok(format('-- a\r\nprint(1)\r\n').includes('-- a\r'));
});

t('a raw CR ends a short string, as Luau refuses it', () => {
  // bin/luau.exe: `print("a<CR>b")` is `Malformed string`, the same error a raw `\n` gives, so an
  // unterminated quote must not swallow the rest of the line.
  const shape = (s) => tokenize(s).map((x) => `${x.kind}:${x.t.replace(/[\r\n]/g, '')}`).join('|');
  const cr = tokenize('print("a\rb")\n');
  assert.strictEqual(shape('print("a\rb")\n'), shape('print("a\nb")\n'));
  assert.ok(cr.some((x) => x.kind === 'word' && x.t === 'b'), cr.map((x) => x.t).join(' '));
});

t('an unterminated Luau backtick ends at a CR, as it ends at a LF', () => {
  // The fallback for a backtick whose partner never comes keeps the rest of the LINE as one
  // token, so a `\n`-only line scan kept the rest of the FILE - `x = \`a\rb = 2\r` became a single
  // unterminated string and every statement after it disappeared from the layout.
  const shape = (s) => tokenize(s).map((x) => `${x.kind}:${x.t.replace(/[\r\n]/g, '')}`).join('|');
  assert.strictEqual(shape('x = `a\rb = 2\r'), shape('x = `a\nb = 2\n'));
  const cr = tokenize('x = `a\rb = 2\r');
  assert.strictEqual(cr.find((x) => x.kind === 'str').t, '`a', cr.map((x) => x.t).join(' '));
  assert.ok(cr.some((x) => x.kind === 'word' && x.t === 'b'), cr.map((x) => x.t).join(' '));
});

t('a shebang line ending in CR is one token and not the file', () => {
  const toks = tokenize('#!/usr/bin/env lua\rlocal a = 1\r');
  assert.strictEqual(toks[0].kind, 'shebang');
  assert.strictEqual(toks[0].t, '#!/usr/bin/env lua');
  assert.ok(toks.some((x) => x.kind === 'word' && x.t === 'local'));
});

console.log(`${pass} tests passed`);

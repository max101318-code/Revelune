'use strict';

// The alias note has to earn its place by firing on the files the user actually brings,
// not just on a tidy snippet. These tests pin both halves: the parser resolves which
// declaration a name refers to (so a shadowed short name is still reported), and every way
// a binding could mean something other than the library is refused.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const alias = require('../src/alias');
const astclean = require('../src/astclean');

let n = 0;
const failed = [];
// fail-soft: the neuter audit identifies a guard by the one `ok <name>` line that vanishes,
// which needs the rest of the file to keep running after a red test.
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};
const decls = (src) => (alias.proof(src) || []).map((g) => g.decl);
// the same note from the rule that runs when there is no parser to ask: the token scan in
// astclean. It is held to the refusals above, because a fallback that guesses is worse than a
// fallback that says nothing.
const txt = (src) => astclean.aliasMap(src).map((x) => `local ${x.alias} = ${x.lib}`);

// alias.proof() resolves scopes with the same parser the delivery gate uses; without a
// bin/luau-ast it answers null by design, so these cases have nothing to measure. They skip
// with a stated reason instead of passing vacuously or failing the run on another platform.
const astExe = require('../src/harness').luauAst();
const hasParser = fs.existsSync(astExe);
if (!hasParser) console.log(`note: ${astExe} is not present, the parser-backed cases will report skip`);
function tParser(name, fn) {
  if (!hasParser) { console.log(`skip ${name}`); return; }
  t(name, fn);
}

tParser('a library alias used only as a member is reported', () => {
  assert.deepStrictEqual(decls('local P = math print(P.floor(1.5))'), ['local P = math']);
});

tParser('a shadowed library alias is still reported, which the text rule cannot prove', () => {
  const src = 'local P = math local function rd(s, k) local P = s:byte(k) return P + 1 end '
    + 'print(P.floor(rd("ab", 1)))';
  assert.deepStrictEqual(decls(src), ['local P = math']);
  // the same file through the token rule: nothing, because it cannot tell the two P's apart
  assert.deepStrictEqual(astclean.aliasMap(src), []);
});

tParser('a rebound alias is refused', () => {
  assert.deepStrictEqual(decls('local P = math P = 1 print(P.floor(1))'), []);
});

tParser('an alias the file never reads is not reported', () => {
  // the note is a claim about how the rest of the file reads, so a bind nothing ever uses is
  // not a claim: a VM prologue binds names it then reaches through its own table, and printing
  // `local P = math` for a `P` that appears once would tell the reader something they cannot check.
  assert.deepStrictEqual(decls('local P = math print(1)'), []);
  assert.deepStrictEqual(decls('local P, G = math, table print(P.floor(1.5))'), ['local P = math']);
});

tParser('an alias passed on or returned is refused', () => {
  for (const src of ['local P = math local f = P print(P.floor(1))',
    'local P = math return P',
    'local P = math print(P.floor(1)) f(P)']) {
    assert.deepStrictEqual(decls(src), [], src);
  }
  // a member reached through a computed key is still the library, so it stays allowed
  assert.deepStrictEqual(decls('local P = math print(P["floor"](1))'), ['local P = math']);
});

tParser('a callable global is only an alias while it is called directly', () => {
  assert.deepStrictEqual(decls('local L = tonumber print(L("2") + L("3"))'), ['local L = tonumber']);
  assert.deepStrictEqual(decls('local L = tonumber local x = L print(L("2"))'), []);
  assert.deepStrictEqual(decls('local F = print F("a")'), ['local F = print']);
});

tParser('one declaration reporting several names keeps only the provable ones', () => {
  assert.deepStrictEqual(decls('local P, G, X = math, table, 5 print(P.floor(1.5) .. G.concat({}))'),
    ['local P, G = math, table']);
  assert.deepStrictEqual(decls('local P, G = math, table print(P.floor(1.5)) f(G)'), ['local P = math']);
});

tParser('two declarations that claim the same name drop both: the reader cannot tell them apart', () => {
  assert.deepStrictEqual(decls('local v = pairs for k in v({}) do end local v = ipairs for k in v({}) do end'), []);
});

tParser('a global that is not a known library is never claimed', () => {
  assert.deepStrictEqual(decls('local P = frobnicate print(P.foo(1))'), []);
});

tParser('a bind whose local already spells the library renames nothing', () => {
  // #170. `local type = type` is ordinary Lua, not a name the obfuscator threw away, and the
  // note's whole job is to recover a thrown-away name.
  assert.deepStrictEqual(decls('local type = type print(type("x"))'), []);
  assert.deepStrictEqual(decls('local print = print print("x")'), []);
  assert.deepStrictEqual(decls('local math = math print(math.floor(1))'), []);
  // the same file with one real rename still reports that rename
  assert.deepStrictEqual(decls('local type = type local T = tostring print(type("x"), T("y"))'),
    ['local T = tostring']);
});

tParser('a library the file writes itself gets no claim, and the other libraries keep theirs', () => {
  // #164. The bind is only the library while nothing has changed what the global reads back.
  for (const src of ['local P = math math.floor = nil print(P.floor(1))',
    'local P = math math = {} print(P.floor(1))',
    'local P = math math["floor"] = 1 print(P.floor(1))',
    'local B = bit32 function bit32.bxor() end print(B.bxor(1, 2))',
    'local char = string.char string.char = 1 print(char(65))',
    // a write deeper inside the library's own table tree is still a write to that library
    'local P = math math.floor.x = 1 print(P.floor(1))',
    'local P = math math["floor"].x = 1 print(P.floor(1))']) {
    assert.deepStrictEqual(decls(src), [], src);
  }
  // writing a *different* library does not touch this claim, and writing a field of something
  // that is not a library global (`t = {math}; t.floor = 1`) is not a write to `math`
  assert.deepStrictEqual(decls('local P = math table.insert = 1 print(P.floor(1.5))'), ['local P = math']);
  assert.deepStrictEqual(decls('local t = { math } t.floor = 1 local P = math print(P.floor(1))'),
    ['local P = math']);
  assert.deepStrictEqual(decls('local P = math local t = { floor = math } t.floor.x = 1 '
    + 'print(P.floor(1))'), ['local P = math']);
  // a shadowing local needs no rule: the parser stops calling the value a global at all
  assert.deepStrictEqual(decls('local math = 5 local P = math print(P.floor(1))'), []);
});

tParser('a library write spelled through the alias gets no claim either', () => {
  // #168. The same statement the file already refuses through the global, only reached by the
  // short name it introduced: `P.floor = nil` changes what `math.floor` reads back just the
  // same as `math.floor = nil` does.
  for (const src of ['local P = math P.floor = nil print(P.floor(1))',
    'local P = math P["floor"] = 1 print(P.ceil(1))',
    'local B = bit32 function B.bxor() end print(B.bxor(1, 2))',
    'local char = string.char char = 1 print(string.char(65))',
    'local P = math P.floor.x = 1 print(P.floor(1))']) {
    assert.deepStrictEqual(decls(src), [], src);
  }
  // only the library that was written loses its claim: the other one in the same file keeps it
  assert.deepStrictEqual(decls('local P = math local G = table P.floor = nil '
    + 'print(P.ceil(1) .. G.concat({}))'), ['local G = table']);
  // a field of some *other* local table is not the library, and a library member the file only
  // ever reads through its own name keeps the claim
  assert.deepStrictEqual(decls('local P = math local t = {} t.floor = 1 print(P.floor(1))'),
    ['local P = math']);
  assert.deepStrictEqual(decls('local P = math local t = {} t.floor = 1 print(P.ceil(1))'),
    ['local P = math']);
});

tParser('a library write through the environment table gets no claim', () => {
  // #168. `_G.math = {}` is `math = {}` written the other way round, and `rawset(string,
  // "char", f)` is `string.char = f` the same. A computed key cannot be resolved here, so it
  // is not treated as a write - it can only ever leave a claim standing, never invent one.
  for (const src of ['local P = math _G.math = {} print(P.floor(1))',
    'local P = math _G["math"] = {} print(P.floor(1))',
    'local P = math rawset(_G, "math", {}) print(P.floor(1))',
    'local char = string.char rawset(string, "char", 1) print(char(65))']) {
    assert.deepStrictEqual(decls(src), [], src);
  }
  // the environment's *other* names, and a local table that happens to be called `_G`, are not
  // this library
  assert.deepStrictEqual(decls('local P = math _G.MyGlobal = 1 print(P.floor(1.5))'), ['local P = math']);
  assert.deepStrictEqual(decls('local P = math _G.P = 1 print(P.floor(1.5))'), ['local P = math']);
  assert.deepStrictEqual(decls('local _G = {} _G.math = 1 local P = math print(P.floor(1))'),
    ['local P = math']);
  // rawset reached through its own alias still writes the library it names
  assert.deepStrictEqual(decls('local P = math local rs = rawset rs(_G, "math", {}) print(P.floor(1))'),
    ['local rs = rawset']);
});

tParser('a library member bound to a local is reported under its full name', () => {
  // #165. Measured on sample/9eccab05cff67267.lua: six of these, every one of them called and
  // never written, and the global-only rule named none of them.
  assert.deepStrictEqual(decls('local char = string.char print(char(65))'), ['local char = string.char']);
  assert.deepStrictEqual(decls('local A, w, D = string.byte, string.sub, string.char '
    + 'print(A("x", 1), w("xy"), D(65))'), ['local A, w, D = string.byte, string.sub, string.char']);
  // the same refusals as for a whole library: passed on, reassigned, or read as a value
  for (const src of ['local char = string.char f(char) print(char(65))',
    'local char = string.char char = 1 print(char(65))',
    'local char = string.char local y = char print(y(65))',
    'local char = string.char return char']) {
    assert.deepStrictEqual(decls(src), [], src);
  }
  // a member of something that is not a library is not a library member
  assert.deepStrictEqual(decls('local f = frobnicate.char print(f(1))'), []);
  assert.deepStrictEqual(decls('local m = {} local f = m.char print(f(1))'), []);
});

t('the text rule holds the same refusals without a parser', () => {
  // #169. deob.js falls back to astclean.aliasMap whenever bin/luau-ast is absent, and that
  // path was printing claims the parser path had started refusing.
  for (const src of ['local P = math math = {} print(P.floor(1))',
    'local P = math math.floor = nil print(P.floor(1))',
    'local P = math math["floor"] = 1 print(P.floor(1))',
    'local P = math P.floor = nil print(P.floor(1))',
    'local P = math P["floor"] = 1 print(P.floor(1))',
    'local B = bit32 function B.bxor() end print(B.bxor(1))',
    'local B = bit32 function bit32.bxor() end print(B.bxor(1))',
    'local L = tonumber function L() end print(L("2"))',
    'local P = math _G.math = {} print(P.floor(1))',
    'local P = math _G["math"] = {} print(P.floor(1))',
    'local P = math rawset(_G, "math", {}) print(P.floor(1))',
    'local s = string rawset(string, "char", 1) print(s.upper("a"))',
    'local math = 5 local P = math print(P.floor(1))']) {
    assert.deepStrictEqual(txt(src), [], src);
  }
  assert.deepStrictEqual(txt('local P = math print(P.floor(1))'), ['local P = math']);
  assert.deepStrictEqual(txt('local P = math local t = {} t.floor = 1 print(P.floor(1))'),
    ['local P = math']);
  assert.deepStrictEqual(txt('local P = math if math == nil then print(P.floor(1)) end'),
    ['local P = math']);
  assert.deepStrictEqual(txt('local P = math table.insert = 1 print(P.floor(1.5))'), ['local P = math']);
});

t('the text rule also refuses a value that keeps going, a name nothing reads and a rename of nothing', () => {
  // #170. deob.js falls back to astclean.aliasMap whenever bin/luau-ast is absent, and that path
  // was measured over 8739 of the user's own files printing claims the parser path refused: a
  // bind whose value is an expression, a library redefined in statement form, a name the file
  // never reads, and `local type = type`, which renames nothing.
  for (const src of ['local debug = require "debug" print(debug.getregistry())',
    'local U = unpack or table.unpack print(U({1, 2}))',
    'local n = tonumber(2) print(n)',
    'local O = os function os.time() end print(O.time())',
    'local T = tostring function tostring(v) return "x" end print(T(1))',
    'local P = math local q = 1',
    'print(P.floor(1)) local P = math',
    // the same two refusals with a statement on the far side of the bind, so the value ends
    // legally and only the read position can be what says no
    'print(P.floor(1)) local P = math print(1)',
    'print(T.concat({})) local T = table print(1)',
    'local type = type print(type("x"))',
    // the multi-name form never reaches the write guard (a comma, not an `=`, follows all but the
    // last name), so the name comparison is the only thing that refuses it
    'local assert, module, package = assert, module, package print(assert(1))']) {
    assert.deepStrictEqual(txt(src), [], src);
  }
  // and the shapes this rule exists for still report, including every way a local's value ends
  assert.deepStrictEqual(txt('local f, g = print, type f("a") g("b")'), ['local f = print', 'local g = type']);
  assert.deepStrictEqual(txt('local L = tonumber;print(L("3"))'), ['local L = tonumber']);
  assert.deepStrictEqual(txt('local P = math function q() end print(P.floor(1))'), ['local P = math']);
  assert.deepStrictEqual(txt('if x then local S = string return S.upper("a") end'), ['local S = string']);
  assert.deepStrictEqual(txt('print(P.floor(1)) local P = math print(P.ceil(2))'), ['local P = math']);
  assert.deepStrictEqual(txt('local P = math local T = table print(P.floor(1), T.concat({}))'),
    ['local P = math', 'local T = table']);
  assert.deepStrictEqual(txt('local type = type local T = tostring print(type("x"), T("y"))'),
    ['local T = tostring']);
});

t('the text rule stops at the end of the block that declared the name', () => {
  // #171. Both rules used to disagree on a legal file: the parser knows `local P` died with its
  // block, the token scan only knew the letters still appeared. bin/luau-ast is what normally
  // settles this, and the fallback is the version that runs when it is absent.
  for (const src of ['function f() local P = math end print(P.floor(1))',
    'do local P = math end print(P.floor(1))',
    'if x then local P = math end print(P.floor(1))',
    'while x do local P = math end print(P.floor(1))',
    'if x then local P = math else print(P.floor(1)) end',
    'for i = 1, 2 do local P = math end print(P.floor(i))',
    // ... and the same refusals where the bound value ends legally (a `return`, or the next
    // statement), so nothing but the block boundary can be what refuses the bind
    'function f() local P = math return end print(P.floor(1))',
    'do local P = math print(1) end print(P.floor(1))',
    'while x do local P = math print(1) end print(P.floor(1))',
    'for i = 1, 2 do local P = math print(1) end print(P.floor(1))',
    'repeat local P = math print(1) until x print(P.floor(1))',
    'if x then local P = math print(1) else print(P.floor(1)) end',
    'if x then local P = math print(1) elseif y then print(P.floor(1)) end']) {
    assert.deepStrictEqual(txt(src), [], src);
    assert.deepStrictEqual((alias.proof(src) || []).flatMap((g) => g.items), [], src);
  }
  for (const src of ['function g() local P = math print(P.floor(1)) end',
    'do local P = math print(P.floor(1)) end',
    'local P = math for i = 1, 2 do print(1) end print(P.floor(1))',
    'local P = math local g = function() return P.floor(1) end print(g())',
    'local P = math do end print(P.floor(1))',
    'local P = math if x then print(P.floor(1)) end',
    'local P = math while x do print(P.floor(1)) end',
    'local P = math repeat print(P.floor(1)) until x',
    'if a then if b then local P = math print(P.floor(1)) else print(2) end print(P.abs(-1)) end',
    // a spelling past the block is ignored rather than counted against the bind, which is the
    // other half of the boundary: this file earns its note from the in-scope read alone
    'function f() local P = math print(P.floor(1)) end print(P.floor(2))']) {
    assert.deepStrictEqual(txt(src), ['local P = math'], src);
    assert.deepStrictEqual((alias.proof(src) || []).flatMap((g) => g.items.map((i) => `local ${i.alias} = ${i.lib}`)),
      ['local P = math'], src);
  }
});

t('a library name that a parameter or loop variable shadows is refused by both rules', () => {
  // #172. Inside `function f(math) … end` the word `math` is that parameter, so a bind to it in
  // the same block says nothing about the library. The parser reads the scope; the token rule has
  // to rebuild it, and the shadow ends where the block that carries it does.
  for (const src of ['function f(math) local P = math print(P.floor(1)) end',
    'local function f(table) local T = table print(T.concat({})) end',
    'function t:m(string) local S = string print(S.upper("a")) end',
    'local g = function(os) local O = os print(O.time()) end',
    'function f(x: number, math: string) local P = math print(P.floor(1)) end',
    'for math in f() do local P = math print(P.floor(1)) end',
    'for i, table in pairs(t) do local T = table print(T.concat({})) end',
    'for math = 1, 10 do local P = math print(P.floor(math)) end',
    'local function g(a, math) print(math.floor(1)) local P = math print(P.ceil(1)) end',
    'function f(math, table) local P = math local T = table print(P.floor(1), T.concat({})) end',
    'function f(math) function g(math) local P = math print(P.floor(1)) end end']) {
    assert.deepStrictEqual(txt(src), [], src);
    assert.deepStrictEqual((alias.proof(src) || []).flatMap((g) => g.items), [], src);
  }
  const claim = (src) => (alias.proof(src) || []).flatMap((g) => g.items.map((i) => `local ${i.alias} = ${i.lib}`));
  for (const [src, want] of [['function f(math) end local P = math print(P.floor(1))', 'local P = math'],
    ['function f(math) print(1) end local P = math print(P.floor(1))', 'local P = math'],
    ['for math in f() do print(1) end local P = math print(P.floor(1))', 'local P = math'],
    ['for i, table in pairs(t) do print(i) end local T = table print(T.concat({}))', 'local T = table'],
    ['local P = math function f(math) print(P.floor(1)) end print(P.ceil(2))', 'local P = math'],
    ['function f(x, ...) local P = math print(P.floor(1)) end', 'local P = math'],
    ['function f(a, b) local P = math print(P.floor(1)) end', 'local P = math'],
    ['for k, v in pairs(t) do local P = math print(P.floor(1)) end', 'local P = math'],
    ['while math do local P = math print(P.floor(1)) end', 'local P = math'],
    // the two expressions a `for` header carries only read the library, so they shadow nothing -
    // which is what the scan's `=` and `in` stops exist for
    ['for i = 1, math do local P = math print(P.floor(1)) end', 'local P = math'],
    ['for i, v in pairs(t, string) do local S = string print(S.upper("a")) end', 'local S = string'],
    // a dotted or method header carries names the plain `function f(` does not, and the scan has to
    // walk past all of them to reach the parameter list - stop short and the header reads as torn,
    // which costs the bind that comes after the block closes
    ['function m.f(math) print(1) end local P = math print(P.floor(1))', 'local P = math'],
    ['function m:t(string) print(1) end local S = string print(S.upper("a"))', 'local S = string'],
    ['function m.f.n(x) local P = math print(P.floor(1)) end', 'local P = math']]) {
    assert.deepStrictEqual(txt(src), [want], src);
    assert.deepStrictEqual(claim(src), [want], src);
  }
});

tParser('a Luau generic header and a numeric loop variable are read the same way by both rules', () => {
  // #173: `function f<T>(math) … end` puts a type-parameter list between the name and the `(`, and
  // the word after it is still that parameter. The parser always knew; the token scan had to learn
  // to step over `<…>` before it could see the list at all.
  for (const [src, want] of [['function f<T>(math) local P = math print(P.floor(1)) end', []],
    ['function f<T, U>(math, string) local P = math local S = string '
    + 'print(P.floor(1), S.upper("a")) end', []],
    ['function f<T>(x: T, math) local P = math print(P.floor(1)) end', []],
    ['local function g<T>(table) local T = table print(T.concat({})) end', []],
    // the same header on the other side of the question: once the `end` closes it, the word is the
    // library again, and a generic header - alone or dotted - must not cost that claim. These are
    // the shapes that tell a refused shadow from a header the scan could not read at all.
    ['function f<T>(math) print(1) end local P = math print(P.floor(1))', ['local P = math']],
    ['function f<T>(string) print(1) end local S = string print(S.upper("a"))', ['local S = string']],
    ['function f<T, U>(x) local N = tonumber print(N("1")) end', ['local N = tonumber']],
    ['function m.f<T>(x) local P = math print(P.floor(1)) end', ['local P = math']],
    // a type annotation that spells a library names a parameter, and the scan must not read the
    // annotation position as a second control variable of some kind
    ['function f(x: string) local S = string print(S.upper("a")) end', ['local S = string']],
    ['function f(a, b: table) local T = table print(T.concat({})) end', ['local T = table']],
    // #174: `for math = 1, 2 do` is a fresh local, not a write to the library - and the loop's own
    // `=` is not a second header either, so the bind after it stands
    ['for math = 1, 2 do end local P = math print(P.floor(1))', ['local P = math']],
    ['for math = 1, 10, 2 do print(math) end local P = math print(P.floor(1))', ['local P = math']],
    // a second loop whose `in` is the only one in the file: the control-variable scan stops at the
    // first header's `=`, so nothing from the next loop leaks into this one's shadow
    ['for i = 1, table do local T = table print(T.concat({})) end '
    + 'for k, v in pairs(t) do print(k) end', ['local T = table']],
    // the shadow still refuses the bind inside the block now that the write scan no longer answers
    // the question first, and a real write of the library still refuses everything
    ['for string = 1, 3 do local S = string print(S) end', []],
    ['math = 1 for i = 1, 2 do end local P = math print(P.floor(1))', []],
    // a bind made *before* the loop keeps its meaning: the loop's `math` is a different local, and
    // `P` still holds the library inside that block
    ['local P = math for math = 1, 3 do print(P.floor(1)) end', ['local P = math']]]) {
    assert.deepStrictEqual(txt(src), want, src);
    assert.deepStrictEqual(decls(src), want, src);
  }
});

tParser('a type annotation that carries parentheses of its own does not end the parameter list', () => {
  // #175. Luau writes a parameter's type as an expression, so a header can contain a `)` that
  // belongs to the annotation and not to the list: `function f(x: (number) -> string, math)`. The
  // scan used to stop at that inner `)`, never see `math`, and so declare `local P = math` for the
  // word that is the parameter - the parser resolves the scope and refuses it, which is the whole
  // difference. The keeps below are the other half: a header that ends early is also a header whose
  // bind after the `end` still means the library.
  for (const [src, want] of [['function f(x: (number) -> string, math) local P = math print(P.floor(1)) end', []],
    ['function f(x: { f: number, g: (string) -> boolean }, math) local P = math print(P.floor(1)) end', []],
    ['function f(x: (a: number, b: string) -> (boolean, number), math) local P = math print(P.floor(1)) end', []],
    ['function f(x: typeof(y), math) local P = math print(P.floor(1)) end', []],
    ['local function g<T>(x: (T) -> T, math) local P = math print(P.floor(1)) end', []],
    ['function f(x: ((number) -> string)?, table) local T = table print(T.concat({})) end', []],
    ['function f(x: (number) -> string) local P = math print(P.floor(1)) end', ['local P = math']],
    ['function f(x: { a: number, b: (string) -> boolean }) local S = string print(S.upper("a")) end',
      ['local S = string']],
    ['function f(...: number) local P = math print(P.floor(1)) end', ['local P = math']],
    ['function f(x: number, ...: string) local P = math print(P.floor(1)) end', ['local P = math']],
    ['function f(x: (number) -> string, math) end local P = math print(P.floor(1))', ['local P = math']],
    ['function f(x: (number) -> string) local P = math print(P.floor(1)) end '
    + 'local Q = math print(Q.ceil(1))', ['local P = math', 'local Q = math']]]) {
    assert.deepStrictEqual(txt(src), want, src);
    assert.deepStrictEqual(decls(src), want, src);
  }
});

tParser('a loop header whose bound expression holds its own block is read to the loop\'s own do', () => {
  // The expressions a `for` carries only read their names, and one of them can wrap a nested
  // function with a `while … do` of its own. Taking that inner `do` as the start of the loop body
  // puts the body inside the expression, where the control variable is not visible, and the bind
  // after it is read as the library again. Depth is what tells the loop's `do` from that one.
  for (const [src, want] of [['for math = 1, (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end', []],
  ['for math in (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end', []],
  ['for i = 1, (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end', ['local P = math']],
  ['for k, v in pairs(t) do local P = math print(P.floor(1)) end', ['local P = math']]]) {
    assert.deepStrictEqual(txt(src), want, src);
    assert.deepStrictEqual(decls(src), want, src);
  }
});

t('a header that never closes leaves the text rule with nothing to say', () => {
  // The fallback runs on bytes no interpreter accepts, and there a `local P = math` cannot be told
  // from a bind inside the half-written header that follows it. shadowRanges answers null for that,
  // which aliasMap reads as "no claim in this file" rather than "no shadows found" - the second
  // would let the bind through, and a note that guesses is the one thing this rule may not do.
  for (const src of ['local P = math; print(P.floor(1)) function f(math',
    'local P = math; print(P.floor(1)) for math = 1, 2',
    'local P = math; print(P.floor(1)) function f: a b )',
    'local P = math; print(P.floor(1)) function f<T>(math',
    'local T = table; print(T.concat({})) function f(a, b',
    // #175's own half of the same question: a header whose brackets never come back to its level
    // has not closed either, and the scan used to read a `)` or a `do` from inside the annotation
    // as its end, which placed the block where no bind had ever been made.
    'function f(math end local P = math print(P.floor(1))',
    'function f(x: (number) -> string, math local P = math print(P.floor(1))',
    'for math = 1, (function() while true do break end end)() local P = math print(P.floor(1))']) {
    assert.deepStrictEqual(txt(src), [], src);
  }
  // closed headers, same shapes: the refusal was the missing closer and nothing else
  assert.deepStrictEqual(txt('local P = math; print(P.floor(1)) function f(math) end'),
    ['local P = math']);
  assert.deepStrictEqual(txt('local P = math; print(P.floor(1)) for math = 1, 2 do end'),
    ['local P = math']);
  assert.deepStrictEqual(txt('local P = math; print(P.floor(1)) function f<T>(math) end'),
    ['local P = math']);
  assert.deepStrictEqual(txt('function f(x: (number) -> string, math) end local P = math print(P.floor(1))'),
    ['local P = math']);
  assert.deepStrictEqual(txt('for i = 1, (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end'), ['local P = math']);
  assert.deepStrictEqual(txt('local T = table; print(T.concat({})) function f(a, b) end'),
    ['local T = table']);
});

t('no parser means no claim at all', () => {
  const saved = process.env.DEOB_LUAU_AST_EXE;
  process.env.DEOB_LUAU_AST_EXE = path.join(os.tmpdir(), 'no_such_luau_ast_' + process.pid);
  try {
    assert.strictEqual(alias.proof('local P = math print(P.floor(1))'), null);
  } finally {
    if (saved === undefined) delete process.env.DEOB_LUAU_AST_EXE; else process.env.DEOB_LUAU_AST_EXE = saved;
  }
});

t('the restored fixtures this suite measures are on disk', () => {
  const dir = path.join(__dirname, '..', 'sample', 'output');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.lua'));
  assert.ok(files.length >= 8, 'the fixtures are missing: ' + files.length);
});

tParser('the note fires on the real restored files, not only on snippets', () => {
  const dir = path.join(__dirname, '..', 'sample', 'output');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.lua'));
  let hits = 0, sample = null;
  for (const f of files) {
    const g = alias.proof(fs.readFileSync(path.join(dir, f), 'latin1')) || [];
    if (g.length) { hits++; if (!sample) sample = f + ' -> ' + g[0].decl; }
  }
  assert.ok(hits >= 6, 'the alias proof reported on only ' + hits + '/' + files.length + ' real files');
  console.log('   engaged on', hits + '/' + files.length, '-', sample);
});

// ---- MoonVeil's binding sites, read one at a time --------------------------------------------
// The alias rule above reports nothing on a MoonVeil carrier, correctly: every short name in it is
// rebound every few lines. What each individual binding site swallowed IS provable, because the
// library read that feeds it (`f=string` then `_,b=f.gsub,f.char`) is the binding in force at that
// one statement. These cases run on a mirror of the carrier's opening rather than the 126 KB file
// the user brought, because the zip must not carry their script.
const MIRROR = 'return({k=function(c)local h,a,b,f,_ f=string _,b=f.gsub,f.char '
  + 'b={[0b10]=0b11,[0b11]=b}b[1]=b h=bit32 f,a=h.rshift,h.band '
  + 'f={[0b10]=0b11,[0b11]=f}f[1]=f return c end}):M("x")\n';
// a site spelled the way only the parser can see it: `local b` then the wrap of the name itself
const SITE = (bind, tail) => `local b ${bind}b={[0b10]=0b11,[0b11]=b}b[1]=b${tail || ''}\n`;
const libs = (src) => (((x) => (x ? x.named : []))(alias.ladders(src)) || []).map((x) => `${x.lib}x${x.count}`);

tParser('each MoonVeil binding site names the library function it wrapped', () => {
  const r = alias.ladders(MIRROR);
  assert.strictEqual(r.total, 2, 'both sites reached');
  assert.deepStrictEqual(r.named.map((x) => x.lib), ['bit32.rshift', 'string.char']);
  assert.strictEqual(r.unresolved, 0);
});

tParser('the claim is per site, not per name: the same letter is a different library two lines on', () => {
  // `b` reads string.char and `f` reads bit32.rshift, although `f` was holding `string` a statement
  // earlier and stops holding it right after - a file-wide alias would have to refuse both
  const r = alias.ladders(SITE('b=string.char '));
  assert.deepStrictEqual(r.named.map((x) => x.lib), ['string.char']);
  // the same declaration name, the same shape, two different libraries: each site is judged on its
  // own binding, which is the whole reason this rule reports what the alias rule must refuse
  const twice = alias.ladders('local b b=string.char b={[0b10]=0b11,[0b11]=b}b[1]=b'
    + ' b=bit32.band b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(twice.total, 2);
  assert.deepStrictEqual(twice.named.map((x) => x.lib), ['bit32.band', 'string.char']);
});

tParser('a two-key table is only a binding site when the very next statement stores it back', () => {
  assert.strictEqual(alias.ladders('local b b=string b={[0b10]=0b11,[0b11]=b}\n').total, 0, 'no read-back at all');
  assert.strictEqual(alias.ladders('local b b=string b={[0b10]=0b11,[0b11]=b} q=1 b[1]=b\n').total, 0,
    'the read-back is not the next statement');
});

tParser('the ladder table does not care how its constants are spelled', () => {
  // the parser folds 0b10 to the number 2, so a generator that writes decimals is the same shape
  assert.deepStrictEqual(libs('local b b=string.char b={[2]=3,[3]=b}b[1]=b\n'), ['string.charx1']);
});

tParser('a site whose value this walk cannot read is counted as unresolved, never guessed', () => {
  const r = alias.ladders(SITE('b=decode(1) '));
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.unresolved, 1);
  assert.strictEqual(r.named.length, 0);
});

tParser('a binding made inside a branch is not trusted where the branch may not have run', () => {
  const r = alias.ladders('local b if c then b=string end b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.named.length, 0, 'the site is still a site, but its value is unknown');
  // and the harder half: the name held a library BEFORE the branch, and the branch writes something
  // else over it. The outer map is a copy, so the branch cannot put a new binding there - what makes
  // the claim go away is the caller noticing that its own entry did not survive the branch.
  const hard = alias.ladders('local b b=string.char if c then b=string.byte end '
    + 'b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(hard.total, 1, 'still a site');
  assert.deepStrictEqual(hard.named, [], 'but the branch may have run, so nothing is claimed');
});

tParser('a binding made inside a closure does not reach the site outside it', () => {
  assert.strictEqual(libs('local b local g = function() b = string end b={[0b10]=0b11,[0b11]=b}b[1]=b\n').length, 0);
  // the closure can run at any later time, so a name the outer scope already claimed has to lose
  // that claim once the closure body writes it - this is the same deletion the branch case above
  // asks for, one level up
  assert.deepStrictEqual(libs('local b b=string.char local g = function() b = table end '
    + 'b={[0b10]=0b11,[0b11]=b}b[1]=b\n'), []);
});

tParser('sites inside a branch body or a loop body are walked like any other statement', () => {
  // the parser spells these bodies `thenbody`/`elsebody`/`body`; reading only one spelling walks an
  // empty program and reports nothing at all, which is the difference between silence and a rule
  assert.deepStrictEqual(libs('local b if c then b=string.char b={[0b10]=0b11,[0b11]=b}b[1]=b end\n'), ['string.charx1']);
  assert.deepStrictEqual(libs('local b while c do b=string.char b={[0b10]=0b11,[0b11]=b}b[1]=b end\n'), ['string.charx1']);
});

tParser('a library the file rewrites takes all of that library\'s sites out', () => {
  assert.deepStrictEqual(libs(SITE('b=string.char ')), ['string.charx1']);
  assert.deepStrictEqual(libs(SITE('b=string.char ', ' string.char = f')), [], 'the member itself');
  assert.deepStrictEqual(libs(SITE('b=string.char ', ' string["char"] = f')), [], 'the same member, indexed');
  assert.deepStrictEqual(libs(SITE('b=string.char ', ' rawset(string, "char", f)')), [], 'through rawset');
  // and another library is untouched by that write
  assert.deepStrictEqual(libs(SITE('b=string.char ', ' bit32.bxor = f math.floor = 1')), ['string.charx1']);
});

tParser('a local changing hands is not a write into the library it once held', () => {
  // the walk judges each site by the binding in force there, so a later rebinding cannot make the
  // earlier claim wrong; treating it as a library write would refuse every site in the carrier
  assert.deepStrictEqual(libs('local m m=math m={[0b10]=0b11,[0b11]=m}m[1]=m m=table\n'), ['mathx1']);
});

tParser('the ladder storing a table into itself is not a write into the library', () => {
  // `math[1]=math` adds a numeric field; it cannot replace `math.floor`, which is what the claim is
  // about - and the generator emits exactly this shape for its own tables
  assert.deepStrictEqual(libs('local m m=math m={[0b10]=0b11,[0b11]=m}m[1]=m math[1]=math\n'), ['mathx1']);
  // a *named* field is a different statement: `math.char = math` replaces the member the claim
  // needs, so the self-store excuse stops at numeric keys
  assert.deepStrictEqual(libs('local m m=math m={[0b10]=0b11,[0b11]=m}m[1]=m math.char = math\n'), []);
  // and so it stops there through the computed spelling too: `math["char"] = math` is the same
  // write with a string key, which is exactly what the numeric-key test in `isSelfStore` refuses
  assert.deepStrictEqual(libs('local m m=math m={[0b10]=0b11,[0b11]=m}m[1]=m math["char"] = math\n'), []);
  // and storing into a *second* name that also holds the library is a write into it as well
  assert.deepStrictEqual(libs('local m, n m=math n=math m[1]=n '
    + 'm={[0b10]=0b11,[0b11]=m}m[1]=m\n'), []);
});

tParser('a closure whose branch rebinds a name takes the outer site out', () => {
  // #178. The write lands on the closure's copy of the bindings, so the caller only learns about it
  // by comparing that copy with what it entered with. Reading the copy's *remaining* entries missed
  // the entry the branch deleted, and the site kept claiming the library the name used to hold -
  // the one direction a claim must never be wrong.
  const r = alias.ladders('local b b=string.char local g = function() if x then b = table end end '
    + 'b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(r.total, 1, 'the site is still there');
  assert.deepStrictEqual(r.named, [], 'and nothing is claimed about it');
  // two levels deep, same answer
  assert.deepStrictEqual(alias.ladders('local b b=string.char local g = function() '
    + 'local h = function() if x then b = table end end h() end '
    + 'b={[0b10]=0b11,[0b11]=b}b[1]=b\n').named, []);
  // writing the SAME library deeper down is not a change worth hiding: however that closure runs,
  // `b` still holds `string.char` afterwards, so the outer site keeps the claim it already had
  assert.deepStrictEqual(libs('local b b=string.char local g = function() b = string.char end '
    + 'b={[0b10]=0b11,[0b11]=b}b[1]=b\n'), ['string.charx1']);
  // and a name that never went near that closure is untouched by it
  assert.deepStrictEqual(libs('local b b=string.char if x then local g=function() b=table end g() end\n'
    + 'local q q=math q={[0b10]=0b11,[0b11]=q}q[1]=q\n'), ['mathx1']);
});

tParser('the ladder shape is its two constants, not just its two entries', () => {
  // any two-entry table would do otherwise, and then an ordinary `{3, b}` or `{[2]=9,[3]=b}` gets
  // announced as a library binding the generator never wrote
  assert.strictEqual(alias.ladders('local b b=string.char b={[2]=9,[3]=b}b[1]=b\n').total, 0, 'value 3 is the claim');
  assert.strictEqual(alias.ladders('local b b=string.char b={[9]=3,[3]=b}b[1]=b\n').total, 0, 'key 2 is the claim');
  assert.strictEqual(alias.ladders('local b b=string.char b={[2]=3,[3]=b,[4]=5}b[1]=b\n').total, 0, 'exactly two entries');
  assert.strictEqual(alias.ladders('local b b=string.char b={3,b}b[1]=b\n').total, 0, 'a positional table is not a ladder');
});

tParser('the table has to wrap the very name the statement assigns', () => {
  // `b = {[2]=3,[3]=f}` hands `f` over, so the claim is about `f` - and the walk reads the binding
  // of `b`, which is a different library. Judging one name and reporting another is a wrong claim.
  const r = alias.ladders('local b, f b=string.char f=bit32.band b={[0b10]=0b11,[0b11]=f}b[1]=b\n');
  assert.strictEqual(r.total, 0);
});

tParser('the read-back that makes it a ladder is X[1] = X, both names the same', () => {
  assert.strictEqual(alias.ladders('local b b=string.char b={[0b10]=0b11,[0b11]=b}b[2]=b\n').total, 0, 'the key is 1');
  assert.strictEqual(alias.ladders('local b, q b=string.char b={[0b10]=0b11,[0b11]=b}b[1]=q\n').total, 0, 'and the same table');
  assert.strictEqual(alias.ladders('local b, q b=string.char q=b q={[0b10]=0b11,[0b11]=q}b[1]=q\n').total, 0,
    'the read-back has to store into the name the ladder was assigned to');
});

tParser('a name bound to something outside the standard libraries names nothing', () => {
  const r = alias.ladders('local b b=decode b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.named, [], 'a global this walk does not know is not a library');
});

tParser('a member of a member is not a library member', () => {
  const r = alias.ladders('local b b=string.char.foo b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.named, [], 'the claim stops at one field');
});

tParser('a name that stops holding the library is not claimed afterwards', () => {
  const r = alias.ladders('local b b=string b=1 b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.named, [], 'the walk drops the binding when it cannot read the new value');
});

tParser('a write spelled through a name counts against every library it ever held', () => {
  // `m[1]=1` writes into whichever library `m` is holding at that moment, and the file holds two in
  // turn. A map of the *last* binding per name would check `table` and let the `math` site through.
  const r = alias.ladders('local m m=math m[1]=1 m={[0b10]=0b11,[0b11]=m}m[1]=m m=table\n');
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.named, [], 'math was written, so its site goes');
});

t('the two header notes share one parser run, and only identical bytes share it', () => {
  // one spawn is ~170 ms and the alias note and the binding-site note ask about the same text back
  // to back, so src/alias.js keeps one parse between them. The counter has to be installed on the
  // child_process module *before* alias is loaded again, because alias destructures spawnSync at
  // require time.
  const cp = require('child_process');
  const real = cp.spawnSync;
  let calls = 0;
  cp.spawnSync = (...args) => { calls++; return real(...args); };
  delete require.cache[require.resolve('../src/alias')];
  const fresh = require('../src/alias');
  try {
    const src = MIRROR + '-- shared parse\n';
    fresh.proof(src);
    fresh.ladders(src);
    assert.strictEqual(calls, 1, 'two notes on one text spawned the parser ' + calls + ' times');
    const other = fresh.ladders('local b b=math b={[0b10]=0b11,[0b11]=b}b[1]=b\n');
    assert.strictEqual(calls, 2, 'a different text must ask again, not reuse the remembered root');
    assert.deepStrictEqual(other.named.map((x) => `${x.lib}x${x.count}`), ['mathx1'],
      'the second text is what got read');
  } finally {
    cp.spawnSync = real;
    delete require.cache[require.resolve('../src/alias')];
  }
});

t('a parser that fails once is asked again before the claim is dropped', () => {
  // The binding-site note has no text fallback: when `bin/luau-ast` cannot answer, `ladders()` is
  // null, the line leaves the header, and the alias note survives on the token scan - so a spawn lost
  // to a busy console used to cost a proven claim without printing anything about it. `astOf` now
  // tries twice, and the three failure shapes below are the three ways a first answer can be unusable.
  const cp = require('child_process');
  const real = cp.spawnSync;
  let firstFail = null, allFail = false, calls = 0;
  cp.spawnSync = (...args) => {
    calls++;
    if (allFail) return { error: new Error('spawn EBUSY'), status: null, stdout: '' };
    const f = firstFail; firstFail = null;
    if (f) return f();
    return real(...args);
  };
  delete require.cache[require.resolve('../src/alias')];
  const fresh = require('../src/alias');
  try {
    // a spawn that never got the process started reports a status that is not 0
    firstFail = () => ({ error: new Error('spawn EBUSY'), status: null, stdout: '' });
    let r = fresh.ladders(MIRROR + '-- the spawn was lost\n');
    assert.ok(r, 'the second attempt answered');
    assert.strictEqual(calls, 2, 'asked ' + calls + ' times: the failure plus one retry');
    assert.deepStrictEqual(r.named.map((x) => x.lib), ['bit32.rshift', 'string.char']);
    // output cut off mid-write parses as nothing, which is the other way the first answer is unusable
    calls = 0;
    firstFail = () => ({ error: null, status: 0, stdout: '{"root":{"type":"AstStatBlock","body":[' });
    r = fresh.ladders(MIRROR + '-- the answer was cut off\n');
    assert.ok(r, 'the truncated first answer did not end the question');
    assert.strictEqual(calls, 2, 'asked ' + calls + ' times: the bad JSON plus one retry');
    // and when nothing answers, the note goes away after exactly two tries - not on the first, not
    // forever
    calls = 0;
    allFail = true;
    assert.strictEqual(fresh.ladders(MIRROR + '-- nothing ever answers\n'), null);
    assert.strictEqual(calls, 2, 'a parser that never answers is asked twice, not three times');
  } finally {
    cp.spawnSync = real;
    delete require.cache[require.resolve('../src/alias')];
  }
});

t('the ladder walk claims nothing when there is no parser to ask', () => {
  const saved = process.env.DEOB_LUAU_AST_EXE;
  process.env.DEOB_LUAU_AST_EXE = path.join(os.tmpdir(), 'no_such_luau_ast_' + process.pid);
  try {
    // a fresh text: the module hands one parse to both notes, and a cache hit would hide the missing
    // parser from this case
    assert.strictEqual(alias.ladders(MIRROR + '-- asked without a parser\n'), null);
  } finally {
    if (saved === undefined) delete process.env.DEOB_LUAU_AST_EXE; else process.env.DEOB_LUAU_AST_EXE = saved;
  }
});

console.log(n + ' alias tests passed');
// fail-soft keeps every `ok <name>` line visible after the first red case, which is what the
// neuter audit reads - but it must not also make the run look green.
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

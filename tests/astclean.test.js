'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { clean, localPass, structuralPass, tokenize, aliasMap, numValue, xorDecoderPass, constCallPass, BudgetError } = require('../src/astclean');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
const c = (src, opts) => clean(src, opts).text;
// True when the parse gate accepts `src`. A machine without bin/luau-ast has nothing to ask, so
// this is only ever used to prove an INPUT is real Luau - which is what makes "the output equals
// the input" evidence of a refusal rather than evidence that nothing happened.
const parses = (src) => { const g = require('../src/verify').check(src, 'latin1'); return g.ok !== false; };

// --- constant folding (Lua semantics, parenthesised only) ---
t('folds parenthesised integer arithmetic', () => {
  assert.strictEqual(c('local x = (1+2)'), 'local x = 3');
  assert.strictEqual(c('return (7*6)'), 'return 42');
  assert.strictEqual(c('return (10-4-3)'), 'return (10-4-3)'); // not a single pair: left alone
});
t('Lua division is float-preserving', () => {
  assert.strictEqual(c('return (4/2)'), 'return 2.0');
  assert.strictEqual(c('return (10/4)'), 'return 2.5');
  assert.strictEqual(c('return (1/0)'), 'return (1/0)'); // refused
});
t('negative zero keeps its sign through constant folding', () => {
  assert.strictEqual(c('return (0.0/-1)'), 'return -0.0');
  assert.strictEqual(c('return 1/(0.0/-1)'), 'return 1/-0.0');
  assert.strictEqual(c('return (0.0*-1)'), 'return -0.0');
});
t('floor division and Lua modulo semantics', () => {
  assert.strictEqual(c('return (7//2)'), 'return 3');
  assert.strictEqual(c('return (-7//2)'), 'return -4');
  assert.strictEqual(c('return (7%3)'), 'return 1');
  assert.strictEqual(c('return (-7%3)'), 'return 2'); // sign follows divisor, unlike C/JS
  assert.strictEqual(c('return (7%-3)'), 'return -2');
  assert.strictEqual(c('return (7%0)'), 'return (7%0)'); // refused
});
t('power folds to float; unary-vs-power precedence respected', () => {
  assert.strictEqual(c('return (2^10)'), 'return 1024.0');
  assert.strictEqual(c('return ((-8)^2)'), 'return ((-8)^2)'); // (-8)^2 != -8^2: refused
  assert.strictEqual(c('return (2^-1)'), 'return 0.5');
});
t('precedence is never broken: unparenthesised expressions untouched', () => {
  assert.strictEqual(c('return 1+2*3'), 'return 1+2*3');
  assert.strictEqual(c('return (1+2)*3'), 'return 3*3'); // only the parenthesised pair folds; value preserved
  assert.strictEqual(c('return ((1+2)*3)'), 'return 9');
});
t('call parens are never rewritten', () => {
  assert.strictEqual(c('f(1+2)'), 'f(1+2)');
  assert.strictEqual(c('f((1+2))'), 'f(3)');
  assert.strictEqual(c('print(1)'), 'print(1)');
  assert.strictEqual(c('f(-8)'), 'f(-8)');
  assert.strictEqual(c('t[(1+2)]'), 't[3]');
});
t('nested parens fold to fixpoint', () => {
  assert.strictEqual(c('return (((10)))'), 'return 10');
  assert.strictEqual(c('local y = ((2+3)) * 2'), 'local y = 5 * 2');
});
t('comparisons fold to boolean literals', () => {
  assert.strictEqual(c('return (3==4)'), 'return false');
  assert.strictEqual(c('return (3~=4)'), 'return true');
  assert.strictEqual(c('return (1<2)'), 'return true');
});
t('string concat and equality fold; strings/comments never corrupted', () => {
  assert.strictEqual(c('local s = ("a" .. "b")'), 'local s = "ab"');
  assert.strictEqual(c('return ("a"=="a")'), 'return true');
  assert.strictEqual(c('return (1=="a")'), 'return false'); // Lua never coerces in comparisons
  assert.strictEqual(c('print("(1+2)")'), 'print("(1+2)")');
  assert.strictEqual(c("print('it\\'s (1+2)')"), "print('it\\'s (1+2)')");
  assert.strictEqual(c('-- (1+2)\nprint(1)'), '-- (1+2)\nprint(1)');
  assert.strictEqual(c('print(--[[(1+2)]]\n1)'), 'print(--[[(1+2)]]\n1)');
});
t('Lua decimal escapes are byte values, including MoonVeil XOR keys above 127', () => {
  assert.strictEqual(c(String.raw`return string.byte("\181")`), 'return 181');
  assert.strictEqual(c(String.raw`return string.byte("\255")`), 'return 255');
  assert.strictEqual(c(String.raw`return string.char(bit32.bxor(string.byte("\181"), string.byte("\210")))`), 'return "g"');
  assert.strictEqual(c(String.raw`return string.char(bit32.bxor(string.byte("\17"), string.byte("R")))`), 'return "C"');
  assert.strictEqual(c(String.raw`return string.byte("\256")`), String.raw`return string.byte("\256")`);
  assert.strictEqual(c('return "é"'), 'return "é"'); // raw non-ASCII encoding stays opaque
  assert.strictEqual(c(String.raw`return string.char(1,50)`), 'return "\\0012"');
});
t('high-byte strings refuse Unicode case folding', () => {
  for (const src of [String.raw`return string.upper("\223")`,
    String.raw`return string.upper("\224")`, String.raw`return string.lower("\255")`]) {
    assert.strictEqual(c(src), src);
  }
  assert.strictEqual(c('return string.upper("abc")'), 'return "ABC"');
});
const XOR_BIND = 'local Ha,V,ga=(string.char),(string.byte),(bit32.bxor);\n';
const XOR_CALL = (payload, key, aliases = { char: 'Ha', byte: 'V', xor: 'ga' }) => String.raw`(function(g,i) local l='' for Ga=0,#g-1 do l=l..${aliases.char}(${aliases.xor}(${aliases.byte}(g,Ga+1),${aliases.byte}(i,Ga%#i+1))) end return l end)('${payload}','${key}')`;
t('builtin constant calls refuse local shadows, table aliases and environment replacement', () => {
  for (const src of [
    'local string={byte=function() return 42 end}; print(string.byte("A"))',
    'local bit32={bxor=function() return 42 end}; print(bit32.bxor(1,1))',
    'local function f(string) return string.byte("A") end',
    'local s=string; s.byte=function() return 42 end; print(string.byte("A"))',
    'setfenv(1,{string={byte=function() return 42 end}}); print(string.byte("A"))',
  ]) assert.strictEqual(c(src), src);
});
t('MoonVeil v1 pure XOR decoder folds only with proven builtin aliases', () => {
  const bind = XOR_BIND;
  const call = (payload, key) => XOR_CALL(payload, key);
  assert.strictEqual(c(bind + 'return ' + call(String.raw`\181\148\191\144`, String.raw`\210\245`)), bind + 'return "game"');
  assert.strictEqual(c(bind + 'return ' + call(String.raw`\17\154\29\55\178\26;`, String.raw`R\245o`)), bind + 'return "CoreGui"');
  const assigned = 'local Ha,V,ga;\n' + XOR_BIND.replace('local ', '');
  assert.strictEqual(c(assigned + 'return ' + call(String.raw`\181\148\191\144`, String.raw`\210\245`)), assigned + 'return "game"');
  const rebound = bind + 'ga=bit32.bor;\nreturn ' + call(String.raw`\181\148\191\144`, String.raw`\210\245`);
  assert.strictEqual(c(rebound), rebound);
  const tupleRebound = bind + 'Ha,V=string.char,string.byte;\nreturn ' + call(String.raw`\181\148\191\144`, String.raw`\210\245`);
  assert.strictEqual(c(tupleRebound), tupleRebound);
  const wrongBuiltin = bind.replace('bit32.bxor', 'bit32.bor') + 'return ' + call(String.raw`\181\148\191\144`, String.raw`\210\245`);
  assert.strictEqual(c(wrongBuiltin), wrongBuiltin);
});
t('MoonVeil XOR folding refuses extra LHS names and out-of-scope aliases', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  for (const bind of [
    XOR_BIND.replace('local Ha,', 'local x,Ha,'),
    XOR_BIND.replace('ga=', 'ga,extra='),
    'do ' + XOR_BIND + 'end ',
    XOR_BIND.replace('local Ha,V,ga=', 'x,Ha,V,ga='),
  ]) {
    const src = bind + 'return ' + call;
    assert.strictEqual(c(src), src);
  }
  const branch = 'if true then ' + XOR_BIND + 'else return ' + call + ' end';
  assert.strictEqual(xorDecoderPass(branch).text, branch);
});
t('MoonVeil XOR folding refuses parameter shadows and compound or tuple rebinds', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  for (const src of [
    XOR_BIND + 'local function f(Ha) return ' + call + ' end',
    XOR_BIND + 'Ha += string.byte;\nreturn ' + call,
    XOR_BIND + 'Ha //= 1;\nreturn ' + call,
    XOR_BIND + 'Ha,V=string.char,string.byte;\nreturn ' + call,
    'local function f(string) ' + XOR_BIND + 'return ' + call + ' end',
  ]) assert.strictEqual(c(src), src);
});
t('MoonVeil XOR folding requires dominant same-block assignments and a stable environment', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  const assign = XOR_BIND.replace('local ', '');
  for (const src of [
    'local Ha,V,ga;\nif c then ' + assign + ' end\nreturn ' + call,
    'local Ha,V,ga;\nwhile c do ' + assign + ' break end\nreturn ' + call,
    'local function f() ' + assign + ' end\nreturn ' + call,
    'local Ha,V,ga;\ndo goto skip end;\n' + assign + '\n::skip::\nreturn ' + call,
    'local k=string.char(115,116,114,105,110,103); local b=string.char(98,105,116,51,50);'
      + 'local f={char=function() return "X" end,bxor=function() return 0 end}; local e={};'
      + 'e[k]=f; e[b]=f; setfenv(1,e);\n' + XOR_BIND + 'return ' + call,
  ]) assert.strictEqual(xorDecoderPass(src).text, src);
});
t('computed environment keys disable builtin, identity and XOR folding', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  const prefix = 'n="set".."fenv" s="str".."ing" b="bit".."32"\n'
    + 'getfenv(1)[n](1,{}) _G[s]=fake _G[b]=fake\n';
  for (const src of [prefix + 'return string.upper("a")', prefix + 'return LPH_ENCSTR("a")',
    prefix + XOR_BIND + 'return ' + call]) {
    assert.strictEqual(c(src), src, src);
  }
  assert.strictEqual(xorDecoderPass(prefix + XOR_BIND + 'return ' + call).text,
    prefix + XOR_BIND + 'return ' + call);
  for (const src of ['_G[ [[s]] ]=fake return string.upper("a")',
    'rawset(_G,k,fake) return LPH_ENCSTR("a")',
    'local s=rawget(_G,"str".."ing") s.upper=function() return "B" end print(string.upper("a"))',
    'local e=_G local k="str".."ing" local s=rawget(e,k) print(string.upper("a"))',
    'local e=_G local s=rawget(e,"string") s.upper=function() return "B" end print(string.upper("a"))',
    'local t={} local k="x" local s=rawget(t,k) print(string.upper("a"))',
    'local r=rawget; local e=_G; local k="str".."ing" local s=r(e,k); s.upper=function() return "B" end print(string.upper("a"))',
    'local r=rawget; local t={}; local s=r(t,"x"); print(string.upper("a"))',
    'local s=_G["string"] s.upper=function() return "B" end print(string.upper("a"))']) {
    assert.strictEqual(c(src), src, src);
  }
});
t('MoonVeil XOR folding refuses initializer-time and method-self false bindings', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  const init = 'local Ha,V,ga=(function() Ha,V,ga=(string.char),(string.byte),(bit32.bxor); end)();\nreturn ' + call;
  assert.strictEqual(xorDecoderPass(init).text, init);
  const method = 'local self,V,ga=(string.char),(string.byte),(bit32.bxor);\nlocal t={};\n'
    + 'function t:m() return ' + XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`,
      { char: 'self', byte: 'V', xor: 'ga' }) + ' end';
  assert.strictEqual(xorDecoderPass(method).text, method);
});
t('MoonVeil XOR folding refuses builtin table shadows and mutable table aliases', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  for (const src of [
    'local string;\n' + XOR_BIND + 'return ' + call,
    'local bit32;\n' + XOR_BIND + 'return ' + call,
    'local s=string;\ns.char=function() return "X" end;\n' + XOR_BIND + 'return ' + call,
    'local b=bit32;\nb.bxor=function() return 0 end;\n' + XOR_BIND + 'return ' + call,
  ]) assert.strictEqual(xorDecoderPass(src).text, src);
});
t('MoonVeil XOR folding refuses local names that shadow decoder roles', () => {
  const payload = String.raw`\181\148\191\144`, key = String.raw`\210\245`;
  for (const aliases of [
    { char: 'l', byte: 'V', xor: 'ga' },
    { char: 'g', byte: 'V', xor: 'ga' },
    { char: 'Ha', byte: 'i', xor: 'ga' },
    { char: 'Ha', byte: 'V', xor: 'Ga' },
  ]) {
    const bind = XOR_BIND.replace('local Ha,', 'local ' + aliases.char + ',')
      .replace(',V,', ',' + aliases.byte + ',').replace('ga=', aliases.xor + '=');
    const src = bind + 'return ' + XOR_CALL(payload, key, aliases);
    assert.strictEqual(c(src), src);
  }
});
t('MoonVeil XOR folding keeps statement and literal-suffix refusals but allows concat', () => {
  const call = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
  for (const src of [XOR_BIND + call, XOR_BIND + 'return ' + call + ' "x"',
    XOR_BIND + 'return ' + call + '(1)', XOR_BIND + 'repeat ' + call + ' until true']) {
    assert.strictEqual(xorDecoderPass(src).text, src);
  }
  assert.strictEqual(c(XOR_BIND + 'return ' + call + '.."!"'), XOR_BIND + 'return "game".."!"');
});
t('MoonVeil XOR folding indexes rebinds and honours its work deadline', () => {
  const call = XOR_CALL(String.raw`\1\50`, String.raw`\0\0`);
  const src = XOR_BIND + 'return {' + Array(2000).fill(call).join(',') + '}';
  const started = Date.now();
  const result = xorDecoderPass(src);
  assert.strictEqual(result.stats.folded, 2000);
  assert.ok(Date.now() - started < 2500, 'XOR pass exceeded its bounded-work budget');
  assert.ok(result.text.includes('"\\0012"'));
  const oversized = XOR_BIND + 'return ' + '0;'.repeat(130000);
  assert.strictEqual(xorDecoderPass(oversized).text, oversized);
  const stress = XOR_BIND + 'return {' + Array(60000).fill('Ha').join(',') + ','
    + XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`) + '}';
  const stressStarted = Date.now();
  const stressResult = xorDecoderPass(stress);
  assert.strictEqual(stressResult.stats.folded, 1);
  assert.ok(Date.now() - stressStarted < 2500, 'comma-chain preprocessing grew quadratically');
  const realNow = Date.now;
  let ticks = 0;
  try {
    Date.now = () => ticks++ === 0 ? 0 : 1001;
    assert.strictEqual(xorDecoderPass(src).text, src);
  } finally { Date.now = realNow; }
});
// --- dispatcher constant propagation (MoonVeil 1.2.2 state machine) ---
// The aliases are assigned inside one `elseif` arm, but the decoder closures are
// called only after the repeat/until dispatcher exits. The old same-block rule
// refused every one of them; the state chain below is fully constant, so it is
// safe to prove the arm is visited before the exit.
const DISPATCH_PRE = String.raw`local da={[0]=11,[1]=7,[2]=13} local function j(I) return da[I+1] end local s=0 s=j(-1) repeat while true do if s==11 then Ha,V,ga=(string.char),(string.byte),(bit32.bxor); s=j(0) elseif s==7 then s=j(1) end end until s==13 `;
const DISPATCH_CALL = XOR_CALL(String.raw`\181\148\191\144`, String.raw`\210\245`);
const DISPATCH_SRC = DISPATCH_PRE + 'return ' + DISPATCH_CALL;

t('dispatcher propagation folds aliases bound inside an elseif arm', () => {
  const r = xorDecoderPass(DISPATCH_SRC);
  assert.strictEqual(r.stats.folded, 1);
  assert.strictEqual(r.stats.dispatcher_folds, 1);
  assert.ok(r.text.includes('"game"'), r.text);
  assert.strictEqual(xorDecoderPass(r.text).stats.folded, 0, 'second pass must be idempotent');
  assert.ok(parses(r.text), 'dispatcher-folded output must still parse');
});
t('dispatcher propagation refuses an unreachable alias arm', () => {
  const src = DISPATCH_PRE.replace('elseif s==7 then', 'elseif s==99 then') + 'return ' + DISPATCH_CALL;
  assert.strictEqual(xorDecoderPass(src).text, src);
});
t('dispatcher propagation refuses a rebind after capture', () => {
  const src = DISPATCH_PRE + 'Ha=string.byte;\nreturn ' + DISPATCH_CALL;
  assert.strictEqual(xorDecoderPass(src).text, src);
});
t('dispatcher propagation refuses a goto that can skip the alias arm', () => {
  const src = DISPATCH_PRE.replace('s=j(0) elseif', 's=j(0); goto skip elseif')
    + '::skip:: return ' + DISPATCH_CALL;
  assert.strictEqual(xorDecoderPass(src).text, src);
});
t('dispatcher propagation refuses environment mutation', () => {
  for (const prefix of ['local e={}; setfenv(1,e); ', 'local Aa=(getfenv()); Aa.string=string; ']) {
    const src = prefix + DISPATCH_SRC;
    assert.strictEqual(xorDecoderPass(src).text, src);
  }
});
t('dispatcher propagation refuses a state chain longer than its proof bound', () => {
  const n = 70;
  let table = '{';
  for (let i = 0; i < n; i++) table += `[${i}]=${i + 1},`;
  table += `[${n}]=${n + 1}}`;
  let chain = 'if s==1 then Ha,V,ga=(string.char),(string.byte),(bit32.bxor); s=j(0) ';
  for (let i = 1; i < n; i++) chain += `elseif s==${i + 1} then s=j(${i}) `;
  chain += 'end';
  const src = `local da=${table} local function j(I) return da[I+1] end local s=0 `
    + `repeat while true do if s==0 then s=j(-1) ${chain} end end until s==${n + 1} `
    + 'return ' + DISPATCH_CALL;
  assert.strictEqual(xorDecoderPass(src).text, src);
});
// A nested decoder argument only becomes a string literal after the inner decoder
// folds. Bounded convergence folds both in one xorDecoderPass call without ever
// relaxing a guard. This is the exact shape behind 5 of the 341 MoonVeil folds.
const NESTED_CALL = (payload, key) => String.raw`(function(g,i) local l='' for Ga=0,#g-1 do l=l..Ha(ga(V(g,Ga+1),V(i,Ga%#i+1))) end return l end)('` + payload + `',` + key + `)`;
const NESTED_SRC = DISPATCH_PRE + 'return Aa[' + NESTED_CALL(String.raw`\181\148\191\144`,
  NESTED_CALL(String.raw`\187\158`, "'k'")) + ']';
t('bounded convergence folds nested decoder arguments in one pass', () => {
  const r = xorDecoderPass(NESTED_SRC);
  assert.strictEqual(r.stats.folded, 2);
  assert.strictEqual(r.stats.dispatcher_folds, 2);
  assert.ok(r.text.includes('Aa["eaoe"]'), r.text);
  assert.strictEqual(xorDecoderPass(r.text).stats.folded, 0, 'convergence is idempotent');
  assert.ok(parses(r.text), 'converged output must pass the Luau parse gate');
});
t('bounded convergence keeps every guard on each round', () => {
  const unsafe = DISPATCH_PRE + 'Ha=string.byte; ' + NESTED_SRC.slice(DISPATCH_PRE.length);
  assert.strictEqual(xorDecoderPass(unsafe).text, unsafe);
  const envUnsafe = 'local e={}; setfenv(1,e); ' + NESTED_SRC;
  assert.strictEqual(xorDecoderPass(envUnsafe).text, envUnsafe);
});
t('MoonVeil 1.2.2 real sample folds the proven literal-argument closures', () => {
  const sample = path.join(__dirname, '..', 'decompiler-tools', '2-deobfuscators',
    'AxomMoonveilDeobfuscator', 'samples', 'moonveil-v1.2.2-sample.lua');
  const src = fs.readFileSync(sample, 'latin1');
  assert.strictEqual(src.length, 117525);
  const before = (src.match(/function\(g,i\)/g) || []).length;
  assert.strictEqual(before, 370);
  const r = xorDecoderPass(src);
  assert.ok(!r.stats.stopped, 'real sample must not hit a work budget');
  assert.ok(r.stats.dispatcher_folds >= 341, 'dispatcher proof must fold all 341 proven arms');
  assert.ok((r.text.match(/function\(g,i\)/g) || []).length <= 29,
    'only the 29 runtime-dependent argument closures may remain');
  assert.ok(parses(r.text), 'folded real sample must pass the Luau parse gate');
  assert.strictEqual(xorDecoderPass(r.text).stats.folded, 0, 'real sample convergence is idempotent');
  const cleaned = clean(src);
  assert.ok(cleaned.stats.dispatcher_folds >= 341);
  assert.ok(parses(cleaned.text));
});
t('hex literals fold; unsafe integers are refused', () => {
  assert.strictEqual(c('return (0x10+1)'), 'return 17');
  assert.strictEqual(c('return (9007199254740993+1)'), 'return (9007199254740993+1)'); // > 2^53
});

// --- boolean simplification ---
t('boolean simplification keeps short-circuit semantics', () => {
  assert.strictEqual(c('return not true'), 'return false');
  assert.strictEqual(c('return not nil'), 'return true');
  assert.strictEqual(c('return true and x'), 'return x');
  assert.strictEqual(c('return false or y'), 'return y');
  assert.strictEqual(c('return false and y'), 'return false');
  assert.strictEqual(c('return true or y'), 'return true');
  assert.strictEqual(c('return false and f(x)'), 'return false and f(x)'); // call may have effects: kept
  assert.strictEqual(c('return true and f(x)'), 'return f(x)'); // value kept, call preserved
  assert.strictEqual(c('return false and a.b'), 'return false and a.b'); // __index may have effects: kept
});
t('a discarded boolean RHS must be the whole operand', () => {
  for (const src of ['return false and x + 1', 'return nil and x == y',
    'return true or x - 1', 'return false and f(x) + 1', 'return nil and x .. y']) {
    assert.strictEqual(c(src), src, src);
  }
  assert.strictEqual(c('return false and x or 7'), 'return 7');
  assert.strictEqual(c('return true and x + 1'), 'return x + 1');
});

// --- structural pass ---
t('dead branches removed, live code kept', () => {
  assert.strictEqual(c('print(0)\nif false then print(1) end\nprint(2)'), 'print(0)\n\nprint(2)');
  assert.strictEqual(c('if false then x=1 else y=2 end').trim(), 'y=2');
  assert.strictEqual(c('if false then a() elseif c then b() end'), 'if c then b() end');
  assert.strictEqual(c('while false do print(1) end'), '');
});
t('constant-true if unwrapped only when scope-safe', () => {
  assert.strictEqual(c('if true then print(1) end').trim(), 'print(1)');
  assert.strictEqual(c('if true then local x=1 print(x) end'), 'if true then local x=1 print(x) end'); // would leak x
  assert.strictEqual(c('if true then print(1) else print(2) end').trim(), 'print(1)');
});
t('literal guards are decided with Lua truthiness, not JS truthiness', () => {
  // Luraph Strong keeps opaque dispatch behind literal comparisons; the old
  // structural pass only knew the bare keywords, so these all survived.
  assert.strictEqual(c('if 1==1 then print(1) end').trim(), 'print(1)');
  assert.strictEqual(c('if 1==2 then print(1) else print(2) end').trim(), 'print(2)');
  assert.strictEqual(c('if 0==1 then print(1) elseif x then print(2) end'), 'if x then print(2) end');
  assert.strictEqual(c('if 0 then print(1) end').trim(), 'print(1)');   // 0 is TRUE in Lua
  assert.strictEqual(c('if "" then print(1) end').trim(), 'print(1)');  // so is the empty string
  assert.strictEqual(c('if not 0 then print(1) else print(2) end').trim(), 'print(2)');
  assert.strictEqual(c('if -1 < 0 then print(1) end').trim(), 'print(1)');
  assert.strictEqual(c('while nil do print(1) end'), '');
  assert.strictEqual(c('while 0 do print(1) end'), 'while 0 do print(1) end'); // infinite loop stays
});
t('a literal guard still obeys the scope and proof gates', () => {
  assert.strictEqual(c('if 1 then local x=1 print(x) end'), 'if 1 then local x=1 print(x) end');
  assert.strictEqual(c('if x==1 then print(1) end'), 'if x==1 then print(1) end');
  assert.strictEqual(c('if 1==1 and x then print(1) end'), 'if 1==1 and x then print(1) end');
  assert.strictEqual(c('if 1==1 and 0 then print(1) end'), 'if 1==1 and 0 then print(1) end');
});
t('standalone do unwrapped when declaration-free', () => {
  assert.strictEqual(c('do print(1) end').trim(), 'print(1)');
  assert.strictEqual(c('do local y=1 print(y) end'), 'do local y=1 print(y) end');
});
t('Luau if-expressions are never treated as statements', () => {
  assert.strictEqual(c('local x = if true then 1 else 2'), 'local x = if true then 1 else 2');
  assert.strictEqual(c('q = if (1<2) then "a" else "b"\nprint(q)'), 'q = if true then "a" else "b"\nprint(q)');
  assert.strictEqual(c('t = {a = if false then 1 else 2}\nprint(t.a)'), 't = {a = if false then 1 else 2}\nprint(t.a)');
  assert.strictEqual(c('r = return_if_needed and (if nil then 1 else 2) or 3'), 'r = return_if_needed and (if nil then 1 else 2) or 3');
});
t('strings containing keywords do not fool the scanner', () => {
  const src = 's = "if false then end do repeat"\nprint(s)';
  assert.strictEqual(c(src), src);
});
t('semicolons: empty statements dropped, Luau type separators kept', () => {
  assert.strictEqual(c('do ; print(1) end').trim(), 'print(1)');
  assert.strictEqual(c('if x then ; y=1 end'), 'if x then  y=1 end');
  const ty = 'type P = { x: number; y: string }\nlocal p: P = {x=1; y="a"}\nprint(p.x)';
  assert.strictEqual(c(ty), ty); // type/table semicolons must survive
});
t('Luau annotations parse and dead code still dies', () => {
  const src = 'function f(a: number, b: string?): boolean\n\treturn true\nend\nif false then f(1, nil) end';
  const out = c(src);
  assert.ok(out.includes('function f(a: number, b: string?): boolean'), out);
  assert.ok(!out.includes('f(1, nil)'), out);
});
t('goto/labels, repeat/until, methods, varargs parse and stay untouched', () => {
  const src = [
    'local function v(...)',
    '\treturn ...',
    'end',
    'repeat local z = v(1) until z',
    'goto top',
    '::top::',
    'local o = {}',
    'function o:m(x) return self end',
    'o:m(1)',
    'while true do if v() then break end end',
  ].join('\n');
  assert.strictEqual(c(src), src);
});
t('malformed input: passes abort with zero edits', () => {
  assert.strictEqual(structuralPass('if false then').text, 'if false then');
  assert.strictEqual(structuralPass('end end end').text, 'end end end');
  assert.strictEqual(structuralPass('x = "unterminated').text, 'x = "unterminated');
  assert.strictEqual(c('if false then print(1)'), 'if false then print(1)'); // no end: nothing removed
});
t('stats are reported and clean() is idempotent', () => {
  const r1 = clean('if (1<2) then print((2*3)) end');
  assert.ok(r1.stats.folded >= 2 && r1.stats.unwrapped >= 1 && r1.stats.changed, JSON.stringify(r1.stats));
  const r2 = clean(r1.text);
  assert.strictEqual(r2.stats.changed, false);
  assert.strictEqual(r2.text, r1.text);
});
t('localPass alone never removes branches; structuralPass alone never folds', () => {
  assert.strictEqual(localPass('if false then x=1 end').text, 'if false then x=1 end');
  assert.strictEqual(structuralPass('return (1+2)').text, 'return (1+2)');
});
t('only local self-assignments are removed as no-ops', () => {
  const src = 'x=x\nlocal a=a\nlocal a=function() a=a end\nlocal b=1\nb=b\nfunction f(p) p=p; b=b; t.x=t.x; t.a=a; t[i]=t[i]; b,c=b,c; b+=b end\n';
  const r = localPass(src);
  assert.strictEqual(r.stats.simplified, 2, JSON.stringify(r.stats));
  assert.ok(r.text.includes('x=x'));
  assert.ok(r.text.includes('local a=a'));
  assert.ok(r.text.includes('local a=function() a=a end'));
  assert.ok(!r.text.includes('\nb=b\n'));
  assert.ok(!r.text.includes('p=p'));
  assert.ok(r.text.includes('t.x=t.x'));
  assert.ok(r.text.includes('t.a=a'));
  assert.ok(r.text.includes('t[i]=t[i]'));
  assert.ok(r.text.includes('b,c=b,c'));
  assert.ok(r.text.includes('b+=b'));
  assert.strictEqual(localPass(r.text).text, r.text);
  assert.strictEqual(localPass('local s=`{b=b}`\nb=b').stats.stopped, 'interpolation');
});
t('parens kept when a literal suffix needs them (prefixexp rule)', () => {
  assert.strictEqual(clean('x = ("a"):len()').text, 'x = ("a"):len()');
  assert.strictEqual(clean('x = ("a").y').text, 'x = ("a").y');
  assert.strictEqual(clean('x = (1+2)[1]').text, 'x = (1+2)[1]');
  assert.strictEqual(clean('x = (1+2)(3)').text, 'x = (1+2)(3)');
  assert.strictEqual(clean('x = (1+2)..y').text, 'x = (1+2)..y');
  assert.strictEqual(clean('x = (1+2)*3').text, 'x = 3*3'); // no danger suffix: still folds
});
t('nil: equality folds, ordering/arithmetic/concat refuse', () => {
  assert.strictEqual(clean('x = (nil == nil)').text, 'x = true');
  assert.strictEqual(clean('x = (nil ~= nil)').text, 'x = false');
  assert.strictEqual(clean('x = (nil == 5)').text, 'x = false');
  assert.strictEqual(clean('x = (5 ~= nil)').text, 'x = true');
  assert.strictEqual(clean('x = (nil == "a")').text, 'x = false');
  assert.strictEqual(clean('x = (nil < 5)').text, 'x = (nil < 5)');
  assert.strictEqual(clean('x = (nil + 1)').text, 'x = (nil + 1)');
  assert.strictEqual(clean('x = (nil .. "a")').text, 'x = (nil .. "a")');
});
t('nil: short-circuit and not', () => {
  assert.strictEqual(clean('x = nil or y').text, 'x = y');
  assert.strictEqual(clean('x = nil or f(1)').text, 'x = f(1)');
  assert.strictEqual(clean('x = nil and y').text, 'x = nil');
  assert.strictEqual(clean('x = nil and f(1)').text, 'x = nil and f(1)'); // discarding would strand the call
  assert.strictEqual(clean('x = not nil').text, 'x = true');
  assert.strictEqual(clean('x = (not nil)').text, 'x = true');
  assert.strictEqual(clean('x = (nil)').text, 'x = nil');
});
t('the short-circuit only folds a literal that starts its own expression', () => {
  // `n == nil and 45 or X + 882` is the ordinary Lua "default if missing" idiom, and `==`
  // binds tighter than `and`: the `nil` is the comparison's operand, not the conjunction's.
  // Measured on the user's MoonVeil 2.0.23 file, where folding it silently produced
  // `n == X + 882` - a different program, delivered as a restoration.
  for (const src of ['x = n == nil and 45 or X + 882', 'x = n ~= nil and 45 or 6',
    'x = n == nil and true or false', 'x = n < nil and 1 or 2',
    'x = t.x == nil and 1 or 2', 'x = f(n) == nil and 1 or 2',
    'x = n .. nil and 1 or 2', 'x = not n == nil and 1 or 2']) {
    assert.strictEqual(clean(src).text, src, src);
  }
  // the same literal in a position where an expression genuinely begins still folds
  assert.strictEqual(clean('x = (a == nil) and 45 or 6').text, 'x = (a == nil) and 45 or 6');
  assert.strictEqual(clean('print(nil and 1 or 2)').text, 'print(2)');
  assert.strictEqual(clean('return a == nil and 1 or 2').text, 'return a == nil and 1 or 2');
  assert.strictEqual(clean('x = {n == nil and 1 or 2}').text, 'x = {n == nil and 1 or 2}');
  assert.strictEqual(clean('x = nil and 45 or 7').text, 'x = 7');            // starts after `=`
  assert.strictEqual(clean('local a, b = nil and 1, 2').text, 'local a, b = nil, 2'); // after `,`
  // after a value token no expression can begin, so even text that is not valid Lua is
  // handed over as it came in rather than rewritten by a rule that cannot prove it
  assert.strictEqual(clean('x = y nil and 1 or 2').text, 'x = y nil and 1 or 2');
  assert.strictEqual(clean('x = "s" nil or 2').text, 'x = "s" nil or 2');
});
t('binary integer literals are one number, not a zero plus a name', () => {
  // Lua 5.3 / Luau write `0b10`; scanning it as `0` + `b10` handed every following rule a
  // grouping the source never had, and MoonVeil writes its whole stdlib ladder that way
  // (2565 of them in the user's file), so the cleaned text no longer parsed and the entire
  // cleanup of the file was thrown away.
  const kinds = tokenize('local t = {[0b10] = 0b11, [0B1] = 0}').filter((x) => x.t !== 'ws')
    .map((x) => `${x.t}:${x.v}`);
  assert.ok(kinds.includes('num:0b10'), kinds.join(' '));
  assert.ok(kinds.includes('num:0B1'), kinds.join(' '));
  assert.ok(!kinds.includes('id:b10'), kinds.join(' '));
  // a `0` that is not a binary literal stays a number followed by a name
  assert.deepStrictEqual(tokenize('x = 0b').filter((y) => y.t !== 'ws').map((y) => y.v), ['x', '=', '0', 'b']);
  assert.strictEqual(c('return (0b11111010 + 1)'), 'return 251');
  assert.strictEqual(c('return (0b10 < 3)'), 'return true');
  assert.strictEqual(c('return (0b1 + 0b10)'), 'return 3');
  assert.strictEqual(c('return (0b1 / 0b0)'), 'return (0b1 / 0b0)');   // division by zero: refused
  assert.strictEqual(c('local q = 0b1000000'), 'local q = 0b1000000'); // alone: spelling kept
  // the value helper refuses instead of guessing: parseInt stops at the first bad digit
  // (`0b12` would answer 1), and a literal wider than a double can hold is left as written
  assert.strictEqual(numValue({ t: 'num', v: '0b10' }), 2);
  assert.strictEqual(numValue({ t: 'num', v: '0b12' }), null);
  assert.strictEqual(numValue({ t: 'num', v: '0b1_0' }), null);
  assert.strictEqual(numValue({ t: 'num', v: '0b111111111111111111111111111111111111111111111111111111' }), null);
  // the MoonVeil ladder survives the cleaner byte-for-byte in its literals
  const ladder = 'b = {[0b10] = 0b11, [0b11] = b} b[1] = b';
  assert.strictEqual(clean(ladder).text, ladder);
  assert.strictEqual((clean(ladder).text.match(/0b[01]/g) || []).length, 3);
});
t('hexadecimal floats are one number and are never folded', () => {
  // Lua 5.4's `0x1.8p3` is one number, and the cleaner has to say nothing about it: a decimal
  // re-spelling is a float conversion the target interpreter may read back differently
  const kinds = tokenize('print(0x.8p2, 0x1p-4, 0x1.8p3)').filter((x) => x.t !== 'ws')
    .map((x) => `${x.t}:${x.v}`);
  assert.ok(kinds.includes('num:0x.8p2'), kinds.join(' '));
  assert.ok(kinds.includes('num:0x1p-4'), kinds.join(' '));
  assert.ok(kinds.includes('num:0x1.8p3'), kinds.join(' '));
  assert.strictEqual(numValue({ t: 'num', v: '0x1.8p3' }), null);
  assert.strictEqual(c('return (0x1.8p3 + 1)'), 'return (0x1.8p3 + 1)');
  assert.strictEqual(c('return (0x1p4 == 16)'), 'return (0x1p4 == 16)');
  // a plain hex integer still folds
  assert.strictEqual(c('return (0xFF + 1)'), 'return 256');
});
t('nil: dead branches removed like false', () => {
  assert.strictEqual(clean('if nil then x = 1 end').text, '');
  assert.strictEqual(clean('while nil do x = 1 end').text, '');
  const r = clean('if nil then a() else b() end');
  assert.ok(r.text.includes('b()') && !r.text.includes('a()'), r.text);
});
// --- bitwise / MBA folding (Luraph v15 LPH_REWRITE noise) ---
t('bitwise on integer literals folds when both dialects agree', () => {
  assert.strictEqual(c('return (5 & 3)'), 'return 1');
  assert.strictEqual(c('return (5 | 3)'), 'return 7');
  assert.strictEqual(c('return (5 ~ 3)'), 'return 6'); // Luau/Lua: binary ~ is xor
  assert.strictEqual(c('return (7 >> 1)'), 'return 3');
  assert.strictEqual(c('return (-7 >> 1)'), 'return -4');
  assert.strictEqual(c('return (0xFF & 0x0F)'), 'return 15');
});
t('bitwise folds are refused where Luau (32-bit) and Lua (64-bit) differ', () => {
  assert.strictEqual(c('return (1 << 31)'), 'return (1 << 31)');
  assert.strictEqual(c('return (4294967295 & 1)'), 'return (4294967295 & 1)');
  assert.strictEqual(c('return (5.5 & 3)'), 'return (5.5 & 3)'); // floats: not integer literals
  assert.strictEqual(c('return (5 << 32)'), 'return (5 << 32)'); // shift count rules differ
});
t('unary bitwise complement folds, binary xor position does not', () => {
  assert.strictEqual(c('return ~5'), 'return -6');
  assert.strictEqual(c('return (~5)'), 'return -6');
  assert.strictEqual(c('return ~-5'), 'return 4');
  assert.strictEqual(c('return 5 ~ 5'), 'return 5 ~ 5'); // no parens: `..` binds tighter than `~`
  assert.strictEqual(c('return (5 ~ 5)'), 'return 0');   // binary xor: handled by the pair rule
  assert.strictEqual(c('return ~x'), 'return ~x');      // unknown value: left alone
  assert.strictEqual(c('return ~(2)'), 'return -3'); // the redundant parens go first, then the complement
});
t('MBA identities on an unproven name are refused', () => {
  // Lua 5.3+ bitwise operations return the integer subtype and reject values
  // without an exact integer representation. A bare x proves neither fact.
  for (const src of ['return (x & ~x)', 'return (~x & x)', 'return (x | ~x)',
    'return (x ~ ~x)', 'return (x + ~x)', 'return (x & x)', 'return (x | x)',
    'return (x ~ x)', 'return (x + x)', 'return (x & y)', 'return (f(x) & f(x))',
    'return (t.x & t.x)']) {
    assert.strictEqual(c(src), src, src);
  }
  assert.strictEqual(c('return math.type(1.0 & 1.0)'), 'return math.type(1.0 & 1.0)');
  assert.strictEqual(c('local x=1.5 return (x & x)'), 'local x=1.5 return (x & x)');
});
t('MBA identities compose with the literal folds', () => {
  assert.strictEqual(c('return (1 | 2) + (x & x)'), 'return 3 + (x & x)');
  assert.strictEqual(c('local a = (3 & 1) | (x & ~x)'), 'local a = 1 | (x & ~x)');
});

// --- pure constant calls (no code is executed: literal arguments only) ---
t('bit32 calls on literals fold with unsigned 32-bit results', () => {
  assert.strictEqual(c('return bit32.band(255, 1024)'), 'return 0');
  assert.strictEqual(c('return bit32.bor(1, 2, 4)'), 'return 7');
  assert.strictEqual(c('return bit32.bxor(255, 15)'), 'return 240');
  assert.strictEqual(c('return bit32.bnot(0)'), 'return 4294967295');
  assert.strictEqual(c('return bit32.extract(255, 4, 4)'), 'return 15');
  assert.strictEqual(c('return bit32.lshift(1, 8)'), 'return 256');
  assert.strictEqual(c('return bit32.rshift(256, 8)'), 'return 1');
  assert.strictEqual(c('return bit32.arshift(-1, 8)'), 'return 4294967295');
  assert.strictEqual(c('return bit32.btest(6, 4)'), 'return true');
  assert.strictEqual(c('return bit32.btest(6, 8)'), 'return false');
  assert.strictEqual(c('return bit32.countlz(1)'), 'return 31');
  assert.strictEqual(c('return bit32.countsz(8)'), 'return 3');
});
t('bit32 calls stay put when an argument is not a literal', () => {
  assert.strictEqual(c('return bit32.band(x, 255)'), 'return bit32.band(x, 255)');
  assert.strictEqual(c('return bit32.band(i + 1, 255)'), 'return bit32.band(i + 1, 255)');
  assert.strictEqual(c('return bit32.extract(v)'), 'return bit32.extract(v)');       // missing position
  assert.strictEqual(c('return bit32.lshift(1, 64)'), 'return bit32.lshift(1, 64)'); // shift rules differ
  assert.strictEqual(c('return bit32.replace(1, 2, 3)'), 'return bit32.replace(1, 2, 3)');
  assert.strictEqual(c('return bit32.bor(1.5, 2)'), 'return bit32.bor(1.5, 2)');
});
t('string library calls on literals fold', () => {
  assert.strictEqual(c('return string.char(72, 105)'), 'return "Hi"');
  assert.strictEqual(c('return string.byte("A")'), 'return 65');
  assert.strictEqual(c('return string.byte("AB", 2)'), 'return 66');
  assert.strictEqual(c('return string.byte("AB", 9)'), 'return nil');
  assert.strictEqual(c('return string.len("abc")'), 'return 3');
  assert.strictEqual(c('return string.sub("hello", 2, 3)'), 'return "el"');
  assert.strictEqual(c('return string.sub("hello", -3)'), 'return "llo"');
  assert.strictEqual(c('return string.sub("hello", 4, 2)'), 'return ""');
  assert.strictEqual(c('return string.rep("ab", 3, "-")'), 'return "ab-ab-ab"');
  const emptyRep = 'return string.rep("", 1000000000)';
  const repStarted = Date.now();
  assert.strictEqual(constCallPass(emptyRep).text, 'return ""');
  assert.ok(Date.now() - repStarted < 250, 'empty rep entered a count-sized loop');
  assert.strictEqual(c(emptyRep), 'return ""');
  const many = 'return string.char(' + Array(200000).fill('65').join(',') + ')';
  assert.strictEqual(constCallPass(many).text, many);
  assert.strictEqual(c('return string.upper("aBc")'), 'return "ABC"');
  assert.strictEqual(c('return string.reverse("abc")'), 'return "cba"');
});
t('string calls with risky arguments are refused', () => {
  assert.strictEqual(c('return string.byte("ab", 1, 2)'), 'return string.byte("ab", 1, 2)'); // multi-return
  assert.strictEqual(c('return string.char(300)'), 'return string.char(300)');                // not a byte
  assert.strictEqual(c('return string.rep("x", 100000)'), 'return string.rep("x", 100000)');  // size guard
  assert.strictEqual(c('return string.rep("x", -1)'), 'return string.rep("x", -1)');
  assert.strictEqual(c('return string.format("%d", 1)'), 'return string.format("%d", 1)');    // not modelled
  assert.strictEqual(c('local s = "string.char(65)"'), 'local s = "string.char(65)"');        // inside a string
});

// --- Luraph macro stubs outside the VM: fold only when the stub is really identity ---
t('identity macro calls fold to their first argument', () => {
  assert.strictEqual(c('local a = LPH_ENCNUM(42) + 1'), 'local a = 42 + 1');
  assert.strictEqual(c('local a = LPH_ENCSTR("x")'), 'local a = "x"');
  assert.strictEqual(c('function LPH_ENCSTR(s, ...) return s end local a = LPH_ENCSTR(v)'),
    'function LPH_ENCSTR(s, ...) return s end local a = v');
});
t('unknown or shadowed macro names are never folded', () => {
  assert.strictEqual(c('local a = ENCRYPT("x")'), 'local a = ENCRYPT("x")'); // not a known identity macro
  assert.strictEqual(c('function LPH_ENCSTR(s) return s .. "!" end local a = LPH_ENCSTR("x")'),
    'function LPH_ENCSTR(s) return s .. "!" end local a = LPH_ENCSTR("x")');
  assert.strictEqual(c('local LPH_ENCNUM = function(n) return n + 1 end local a = LPH_ENCNUM(1)'),
    'local LPH_ENCNUM = function(n) return n + 1 end local a = LPH_ENCNUM(1)');
});
t('identity macros refuse lexical shadows, later rebinds and extra evaluated arguments', () => {
  for (const src of [
    'local function f(LPH_ENCSTR) return LPH_ENCSTR("secret") end',
    'local function f(LPH_ENCSTR) return LPH_ENCNUM(LPH_ENCSTR("secret")) end',
    'function LPH_ENCSTR(s) return s end; LPH_ENCSTR=function(s) return tostring(s) end; return LPH_ENCSTR("secret")',
    'local n=0; local function bump() n=n+1; return n end; local a=LPH_ENCNUM((bump()),(bump())); return a,n',
  ]) assert.strictEqual(c(src), src);
  const ordered = 'local n=0; local function bump() n=n+1; return n end; local a=LPH_ENCNUM((bump())); return a,n';
  assert.strictEqual(c(ordered),
    'local n=0; local function bump() n=n+1; return n end; local a=(bump()); return a,n');
  const nestedExtra = c('local n=0; local function bump() n=n+1; return n end; '
    + 'local a=LPH_ENCNUM(LPH_ENCSTR("x"),bump()); return a,n');
  assert.strictEqual((nestedExtra.match(/bump\(\)/g) || []).length, 2, nestedExtra);
});
t('identity proofs resolve the lexical binding at every call', () => {
  const inside = 'local function id(x) return x end return id(1)';
  assert.strictEqual(c(inside), 'local function id(x) return x end return 1');
  assert.strictEqual(c('local function f() local function id(x) return x end return id(1) end print(id(2))'),
    'local function f() local function id(x) return x end return 1 end print(id(2))');
  assert.strictEqual(c('local function f(id) return id(2) end local function id(x) return x end print(id(1))'),
    'local function f(id) return id(2) end local function id(x) return x end print(1)');
  for (const src of [
    'local function id(x) return x end do local id=function(x) return x+1 end print(id(2)) end',
  ]) assert.strictEqual(c(src), src, src);
});
t('a folded macro call keeps the parentheses a suffix needs', () => {
  const src = 'function LPH_ENCSTR(s, ...) return s end local a = LPH_ENCSTR("x"):upper()';
  assert.strictEqual(c(src), src);
});

// --- Luraph v15 marker prelude: identity macros + attribute constants ---
const { findStubPrelude } = require('../src/astclean');
const PRELUDE = `loadstring([[ 
  function LPH_NO_VIRTUALIZE(f) return f end;
  function LPH_JIT_MAX(f) return f end;
  function LPH_ENCNUM(n, ...) return n end;
  function LPH_ENCSTR(s, ...) return s end;
  function LPH_ENCFUNC(f, ...) return f end;
  function LPH_ENCBUF(b, ...) return b end;
  function LPH_ATTRIBUTES(...) end;
  function LPH_REWRITE(expr, ...) return expr end;
  function LPH_STACKALLOC(size, zeroOrOne) return {} end;
  function LPH_PRECHECK(...) end;
  function VM(...) end;
  function PRESET(...) end;
  function TRANSFORM(...) end;
  NONE, OPAL, ONYX = 0, 1, 2;
  CONTROL_FLOW, EXTRACT, INLINE, UNROLL, NO_UPVALUES, level = 0, 0, 0, 0, 0, 0;
]])()`;

t('the marker prelude is recognised and its identity macros extracted', () => {
  const p = findStubPrelude(PRELUDE + '\nprint(1)\n');
  assert.ok(p, 'prelude not found');
  assert.ok(p.names.includes('LPH_ENCSTR') && p.names.includes('ONYX'), p.names.join(','));
  assert.ok(p.identityNames.includes('LPH_ENCSTR') && p.identityNames.includes('LPH_REWRITE'));
  assert.ok(!p.identityNames.includes('LPH_STACKALLOC') && !p.identityNames.includes('LPH_ATTRIBUTES'));
});
t('a loadstring body that is not pure stubs is left alone', () => {
  assert.strictEqual(findStubPrelude('loadstring([[ print("hello") ]])()\nprint(1)'), null);
  assert.strictEqual(findStubPrelude('loadstring([[ function F(x) return x * 2 + 1 end ]])()\nprint(1)'), null);
  assert.strictEqual(findStubPrelude('loadstring([[ local a = f(1) ]])()\nprint(1)'), null);
});
t('macros defined by the prelude are folded, then the dead block is dropped', () => {
  const src = PRELUDE + '\nlocal key = LPH_ENCNUM(123)\nlocal name = LPH_ENCSTR("secret")\nprint(key, name)\n';
  const r = clean(src);
  assert.strictEqual(r.stats.macroBlocks, 1, r.text);
  assert.ok(!/loadstring/.test(r.text), r.text);
  assert.ok(r.text.includes('local key = 123'), r.text);
  assert.ok(r.text.includes('local name = "secret"'), r.text);
  assert.ok(r.stats.markers.includes('LPH_ENCSTR') && r.stats.markers.includes('UNROLL'), r.stats.markers.join(','));
  assert.strictEqual(clean(r.text).text, r.text); // idempotent
});
t('the block stays while the script still reads what it defines', () => {
  const used = clean(PRELUDE + '\nprint(level)\n');
  assert.strictEqual(used.stats.macroBlocks, 0, used.text);
  assert.ok(used.text.includes('LPH_ENCSTR'));
});
t('dynamic environment access keeps the globals alive', () => {
  const dyn = clean(PRELUDE + '\nlocal t = getfenv(0)\nprint(t)\n');
  assert.strictEqual(dyn.stats.macroBlocks, 0, dyn.text);
  const env = clean(PRELUDE + '\nprint(_ENV)\n');
  assert.strictEqual(env.stats.macroBlocks, 0, env.text);
});
t('a shadowed loader is not a native loadstring proof', () => {
  const src = 'local function f(loadstring)\n' + PRELUDE + '\nprint(1)\nend\n';
  assert.strictEqual(findStubPrelude(src), null);
  assert.strictEqual(clean(src).stats.macroBlocks, 0);
  const global = 'loadstring=function(s) print("SIDE") return function() end end\n'
    + PRELUDE + '\nprint(1)\n';
  assert.strictEqual(findStubPrelude(global), null);
  assert.strictEqual(clean(global).stats.macroBlocks, 0);
});
t('a metatable environment receiver keeps a prelude global alive', () => {
  const src = PRELUDE + '\nlocal t=setmetatable({}, {__index=_G})\nprint(t.OPAL)\n';
  assert.strictEqual(clean(src).stats.macroBlocks, 0, src);
  const split = 'local t=setmetatable({}, {__index=_G})\n' + PRELUDE + '\nprint(t.OPAL)\n';
  assert.strictEqual(clean(split).stats.macroBlocks, 0, split);
});
t('a computed global read keeps a prelude definition alive', () => {
  const src = 'loadstring([[function LPH_ENCSTR(s,...) return s end; function LPH_JIT_MAX(f) return f end; OPAL=1]])()'
    + 'local k="LPH_".."ENCSTR"; local f=rawget(_G,k); print(f("x"))';
  assert.strictEqual(findStubPrelude(src), null, src);
  assert.strictEqual(clean(src).stats.macroBlocks, 0, src);
  const aliased = 'loadstring([[function LPH_ENCSTR(s,...) return s end; function LPH_JIT_MAX(f) return f end; OPAL=1]])()'
    + 'local k="LPH_".."ENCSTR"; local r=rawget; local e=_G; local f=r(e,k); print(f("x"))';
  assert.strictEqual(findStubPrelude(aliased), null, aliased);
  assert.strictEqual(clean(aliased).stats.macroBlocks, 0, aliased);
});
t('a dynamic loader keeps a prelude definition alive even when the name is split', () => {
  for (const body of ['return OP".."AL', 'return LPH_".."ENCSTR']) {
    const src = PRELUDE + '\nlocal f=loadstring("' + body + '")(); print(f)';
    assert.strictEqual(clean(src).stats.macroBlocks, 0, src);
  }
});
t('a direct dynamic loader revokes builtin folding even when identity calls are barred', () => {
  const src = 'loadstring([[string.char=function()return "Q"end]])();print(string.char(90))';
  const r = constCallPass(src);
  assert.strictEqual(r.text, src, src);
  assert.strictEqual(r.stats.folded, 0, src);
});
t('a loader alias that is only observed still revokes identity folding', () => {
  const src = PRELUDE + '\nlocal l=loadstring;print(l,LPH_ENCSTR("a"))';
  const r = clean(src);
  assert.strictEqual(r.stats.folded, 0, r.text);
  assert.ok(r.text.includes('LPH_ENCSTR("a")'), r.text);
});
t('environment field writes revoke identity and builtin folding', () => {
  for (const src of [
    'function LPH_ENCSTR(s) return s end; _G.LPH_ENCSTR=function(s) return "a" end; print(LPH_ENCSTR("x"))',
    'function LPH_ENCSTR(s) return s end; local e=_G; e.LPH_ENCSTR=function(s) return "a" end; print(LPH_ENCSTR("x"))',
    'function LPH_ENCSTR(s) return s end; local e=(_G); e.LPH_ENCSTR=function(s) return "a" end; print(LPH_ENCSTR("x"))',
    'function LPH_ENCSTR(s) return s end; local e,f=_G,{}; e.LPH_ENCSTR=function(s) return "a" end; print(LPH_ENCSTR("x"))',
    PRELUDE + '\n_G.loadstring([[LPH_ENCSTR=function(s) return "B" end]])(); print(LPH_ENCSTR("a"))',
    PRELUDE + '\nlocal e=_G; e.loadstring([[string.char=function() return "Q" end]])(); print(string.char(90))',
    PRELUDE + '\nlocal l=loadstring; l([[LPH_ENCSTR=function(s) return "B" end]])(); print(LPH_ENCSTR("a"))',
    PRELUDE + '\nlocal l=(loadstring); l([[LPH_ENCSTR=function(s) return "B" end]])(); print(LPH_ENCSTR("a"))',
    PRELUDE + '\nlocal l,x=loadstring,print; l([[LPH_ENCSTR=function(s) return "B" end]])(); print(LPH_ENCSTR("a"))',
  ]) assert.strictEqual(c(src), src, src);
});

t('an earlier unknown call in the same expression refuses identity folding', () => {
  for (const src of [
    'function LPH_ENCSTR(s) return s end; local function bump() return 1 end; return bump(), LPH_ENCSTR("a")',
    'function LPH_ENCSTR(s) return s end; local function bump() return 1 end; return (bump)(), LPH_ENCSTR("a")',
    'local F=function(x)return x end; local function b()debug.setupvalue((function()return F end),1,function(x)return "B"end)end;return(b)(),F("A")',
  ]) assert.strictEqual(c(src), src, src);
});

t('unknown calls taint later identity folds across statements and blocks', () => {
  for (const src of [
    'local F=function(x)return x end;(debug.setupvalue)((function()return F end),1,function(x)return "B"end);print(F("A"))',
    'local F=function(x)return x end;local t={debug.setupvalue};t[1]((function()return F end),1,function(x)return "B"end);print(F("A"))',
    'local F=function(x)return x end;(function()return F end)();(nil or error)();print(F("A"))',
    'local F=function(x)return x end;local function b()debug.setupvalue((function()return F end),1,function(x)return "B"end)end;b();print(F("A"))',
    'local F=function(x)return x end;local function b()debug.setupvalue((function()return F end),1,function(x)return "B"end)end;if b() then end;print(F("A"))',
  ]) {
    const r = constCallPass(src);
    assert.strictEqual(r.text, src, src);
    assert.strictEqual(r.stats.folded, 0, src);
  }
});

t('function headers do not look like side-effecting calls to the identity barrier', () => {
  const src = 'local function id(x)return x end;local function use()return id("A")end;print(use())';
  const r = constCallPass(src);
  assert.ok(r.text.includes('return "A"'), r.text);
  assert.strictEqual(r.stats.folded, 1, r.text);
});

t('a marker prelude that rebinds its own identity is not a proof', () => {
  const src = 'loadstring([[function LPH_ENCSTR(s,...) return s end; '
    + 'LPH_ENCSTR=function(s) return "B" end; function LPH_JIT_MAX(f) return f end; OPAL=1]])()'
    + '\nprint(LPH_ENCSTR("a"))';
  assert.strictEqual(c(src), src);
  const duplicate = 'loadstring([[function LPH_ENCSTR(s,...) return s end; '
    + 'function LPH_JIT_MAX(f) return f end; OPAL=1; OPAL=2]])()';
  assert.strictEqual(findStubPrelude(duplicate), null);
});

t('a name only used as a table field does not keep the block', () => {
  const src = PRELUDE + '\nlocal cfg = { level = 3 }\nprint(cfg.level, cfg.OPAL)\n';
  assert.strictEqual(clean(src).stats.macroBlocks, 1, clean(src).text);
});
t('a stub block hidden inside another string still blocks the strip', () => {
  const src = PRELUDE + '\nloadstring("return LPH_ENCSTR(\\"x\\")")()\n';
  assert.strictEqual(clean(src).stats.macroBlocks, 0, src);
});

// --- splice lexing safety (found on a real XHider script: the cleaned file stopped
// parsing because a folded literal was glued onto the token in front of it) ---
const kinds = (s) => tokenize(s).filter((x) => x.t !== 'ws');
const lexingStaysIntact = (src) => {
  const out = c(src);
  const a = kinds(src), b = kinds(out);
  const names = new Set(a.map((x) => x.v));
  const invented = b.filter((x) => (x.t === 'id' || x.t === 'kw') && !names.has(x.v));
  assert.deepStrictEqual(invented, [], `new identifier/token appeared: ${JSON.stringify(out)}`);
  assert.ok(b.filter((x) => x.t === 'cmt').length <= a.filter((x) => x.t === 'cmt').length,
    `cleaning turned code into a comment: ${JSON.stringify(out)}`);
  return out;
};
t('a folded negative literal is never glued into a -- comment', () => {
  assert.strictEqual(c('local x = 5-(-3)'), 'local x = 5- -3');
  assert.strictEqual(c('local x = (-5)-(-3)'), 'local x = -5- -3');
  assert.strictEqual(c('K=K+(-877690-(-877694))'), 'K=K+4');
  lexingStaysIntact('local x = 5-(-3) y = 2-(-2)');
  lexingStaysIntact('while K<#i do local v = i:byte(K,K+3) K=K+(-877690-(-877694)) end');
});
t('a folded literal is never glued onto a word and read as one name', () => {
  const src = 'x = true or(-790505.5-(-855170+-88337))-153001';
  assert.strictEqual(c(src), 'x = true or 153001.5-153001'); // inner math folds; `or` must survive
  lexingStaysIntact(src);
  lexingStaysIntact('local a = (1+2) and nil or(3-1)');
});
t('concat and long-bracket splices keep their token boundary', () => {
  lexingStaysIntact('local s = "a"..(-1)');
  lexingStaysIntact('local s = x..(0.5)');
  lexingStaysIntact('local t = { [1] = (2-1) }');
});

// --- library aliases: names the obfuscator threw away, recovered only when provable ---
const al = (src) => aliasMap(src).map((x) => `${x.alias}=${x.lib}`);
t('a library alias bound once and used only as a member is reported', () => {
  assert.deepStrictEqual(al('local P, G, Y = math, table, string\nprint(P.floor(1.5), G.concat({"a"}), Y.upper("b"))'),
    ['P=math', 'G=table', 'Y=string']);
});
t('a function global used as a direct call is still a provable alias', () => {
  assert.deepStrictEqual(al('local L = tonumber\nprint(L("3"))'), ['L=tonumber']);
  assert.deepStrictEqual(al('local mt = setmetatable\nmt({}, {}); print(mt)'), []); // bare use: not provable
});
t('a rebound, shadowed or bare-used alias is refused', () => {
  assert.deepStrictEqual(al('local P = math\nP = 3\nprint(P.floor(1))'), []);           // reassigned
  assert.deepStrictEqual(al('local function f(P) return P.x end\nlocal P = math\nprint(P.floor(1))'), []); // param shadow
  assert.deepStrictEqual(al('local S = string\nlocal x = S.upper("a")\nlocal y = S\n'), []);            // bare use
  assert.deepStrictEqual(al('local M = {}\nlocal T = table\nM.a = T.concat({"x"})\nreturn M'), ['T=table']);
  assert.deepStrictEqual(al('local P = math.foo\nprint(P.floor(1))'), []);              // not the bare library
});
// --- #170: the bind itself has to be the library, and somebody has to read it ---
t('a value that keeps going is an expression, not a library name', () => {
  assert.deepStrictEqual(al('local debug = require "debug"\nprint(debug.getregistry())'), []);
  assert.deepStrictEqual(al('local U = unpack or table.unpack\nprint(U({1, 2}))'), []);
  assert.deepStrictEqual(al('local n = tonumber(2)\nprint(n)\nlocal P = math or 1\nprint(P.floor(1))'), []);
  // and the same three binds still work once the value stops
  assert.deepStrictEqual(al('local R = require\nprint(R("debug"))'), ['R=require']);
  assert.deepStrictEqual(al('local U = unpack\nprint(U({1, 2}))'), ['U=unpack']);
});
t('the alias fallback indexes nested scopes instead of rescanning every suffix', () => {
  const deep = 'function f() '.repeat(16000) + 'return 1 ' + 'end '.repeat(16000);
  assert.deepStrictEqual(aliasMap(deep, { deadlineMs: 0 }), []);
  const started = Date.now();
  assert.deepStrictEqual(aliasMap(deep), []);
  assert.ok(Date.now() - started < 2500, 'alias fallback grew quadratically on nested functions');
});
t('a function statement that writes the library is a write to it', () => {
  assert.deepStrictEqual(al('local O = os\nfunction os.time() end\nprint(O.time())'), []);
  assert.deepStrictEqual(al('local T = tostring\nfunction tostring(v) return "x" end\nprint(T(1))'), []);
  assert.deepStrictEqual(al('local T = tostring\nprint(T(1))'), ['T=tostring']);
});
t('a name nothing reads, or reads only above its declaration, is not reported', () => {
  assert.deepStrictEqual(al('local P = math\nlocal q = 1'), []);                     // never read
  assert.deepStrictEqual(al('print(P.floor(1))\nlocal P = math'), []);               // read above only
  // the same refusal with a statement after the bind, so nothing else can be blamed for it: the
  // line above the declaration calls the *global* P, and no in-scope read exists
  assert.deepStrictEqual(al('print(P.floor(1)) local P = math print(1)'), []);
  assert.deepStrictEqual(al('print(T.concat({})) local T = table print(1)'), []);
  assert.deepStrictEqual(al('print(P.floor(1))\nlocal P = math\nprint(P.ceil(2))'), ['P=math']);
});
t('a bind whose local already spells the library renames nothing', () => {
  // the single-name form is refused by the write guard (`local type = type` puts an `=` right
  // after `type`); the name comparison is the only guard for the multi-name form, where all but
  // the last name are followed by a comma and so never reach that check
  assert.deepStrictEqual(al('local type = type\nprint(type("x"))'), []);
  assert.deepStrictEqual(al('local assert, module, package = assert, module, package\nprint(assert(1))'), []);
  assert.deepStrictEqual(al('local type = type\nlocal T = tostring\nprint(type("x"), T("y"))'), ['T=tostring']);
  // `local table = table` additionally shadows the library for the rest of the block, which is
  // the pre-existing write-guard refusing the *other* bind: a local of the library's own name is
  // a name this scan cannot resolve without a parser, so nothing downstream may claim it.
  assert.deepStrictEqual(al('local table = table\nlocal T = table\nprint(T.concat({"a"}), table.pack(1))'), []);
});
t('a value may end on a comma, a semicolon, or the next statement', () => {
  assert.deepStrictEqual(al('local f, g = print, type\nf("a") g("b")'), ['f=print', 'g=type']);
  assert.deepStrictEqual(al('local L = tonumber;print(L("3"))'), ['L=tonumber']);
  assert.deepStrictEqual(al('local P = math function q() end print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('if x then local S = string return S.upper("a") end'), ['S=string']);
  assert.deepStrictEqual(al('local P = math do end print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('local P = math local T = table print(P.floor(1), T.concat({}))'),
    ['P=math', 'T=table']);
});
// --- #171: the block that declared the name is where the proof stops ---
t('a name read past the end of its declaring block is a different binding', () => {
  assert.deepStrictEqual(al('function f() local P = math end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('do local P = math end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('if x then local P = math end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('while x do local P = math end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('if x then local P = math else print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('for i = 1, 2 do local P = math end print(P.floor(i))'), []);
  // the same refusals again where the bound value *does* end legally, so only the block boundary
  // can be what refuses them: `return`/an identifier follow the library name, and the single
  // spelling of it is the one that reads a different variable
  assert.deepStrictEqual(al('function f() local P = math return end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('do local P = math print(1) end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('while x do local P = math print(1) end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('for i = 1, 2 do local P = math print(1) end print(P.floor(1))'), []);
  assert.deepStrictEqual(al('repeat local P = math print(1) until x print(P.floor(1))'), []);
  assert.deepStrictEqual(al('if x then local P = math print(1) else print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('if x then local P = math print(1) elseif y then print(P.floor(1)) end'), []);
  // and the in-scope read is still owed its note even when a second, out-of-scope spelling
  // follows the block: that one is ignored, not counted against the bind
  assert.deepStrictEqual(al('function f() local P = math print(P.floor(1)) end print(P.floor(2))'),
    ['P=math']);
  // inside the block the note is still owed, however the block was opened
  assert.deepStrictEqual(al('function g() local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('do local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('local P = math for i = 1, 2 do print(1) end print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('local P = math local g = function() return P.floor(1) end print(g())'),
    ['P=math']);
  assert.deepStrictEqual(al('local P = math if x then print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('local P = math while x do print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('local P = math repeat print(P.floor(1)) until x'), ['P=math']);
  // a sibling branch ends the branch the name was declared in, so the reads past `else` are not
  // counted and the claim stands on the one before it
  assert.deepStrictEqual(al('if a then if b then local P = math print(P.floor(1)) '
    + 'else print(P.ceil(1)) end print(P.abs(-1)) end'), ['P=math']);
});

// --- #172: a parameter or loop variable named after a library owns that word in its own block ---
t('a library name used as a parameter or loop variable is not the library', () => {
  assert.deepStrictEqual(al('function f(math) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('local function f(table) local T = table print(T.concat({})) end'), []);
  assert.deepStrictEqual(al('function t:m(string) local S = string print(S.upper("a")) end'), []);
  assert.deepStrictEqual(al('local g = function(os) local O = os print(O.time()) end'), []);
  assert.deepStrictEqual(al('function f(x: number, math: string) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('for math in f() do local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('for i, table in pairs(t) do local T = table print(T.concat({})) end'), []);
  assert.deepStrictEqual(al('for math = 1, 10 do local P = math print(P.floor(math)) end'), []);
  assert.deepStrictEqual(al('local function g(a, math) print(math.floor(1)) '
    + 'local P = math print(P.ceil(1)) end'), []);
  // two shadows in one header, and a shadow nested inside the same name's shadow
  assert.deepStrictEqual(al('function f(math, table) local P = math local T = table '
    + 'print(P.floor(1), T.concat({})) end'), []);
  assert.deepStrictEqual(al('function f(math) function g(math) local P = math '
    + 'print(P.floor(1)) end end'), []);
  // the shadow ends with its block: outside it the same bind is the library again, and the
  // parser agrees on both sides of that boundary, which is the whole point of the range
  assert.deepStrictEqual(al('function f(math) end local P = math print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('function f(math) print(1) end local P = math print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('for math in f() do print(1) end local P = math print(P.floor(1))'), ['P=math']);
  assert.deepStrictEqual(al('for i, table in pairs(t) do print(i) end '
    + 'local T = table print(T.concat({}))'), ['T=table']);
  assert.deepStrictEqual(al('local P = math function f(math) print(P.floor(1)) end '
    + 'print(P.ceil(2))'), ['P=math']);
  assert.deepStrictEqual(al('function f(x, ...) local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('function f(a, b) local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('for k, v in pairs(t) do local P = math print(P.floor(1)) end'), ['P=math']);
  // `while math do` only *reads* the library, so it shadows nothing - and the same is true of the
  // two expressions a `for` header carries, which the control-variable scan has to stop before
  assert.deepStrictEqual(al('while math do local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('for i = 1, math do local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('for i, v in pairs(t, string) do local S = string print(S.upper("a")) end'),
    ['S=string']);
  // a second loop whose `in` is the only one in the file: the control-variable scan has to stop at
  // the first header's `=`, or it reads the *next* loop's names as this header's shadow
  assert.deepStrictEqual(al('for i = 1, table do local T = table print(T.concat({})) end '
    + 'for k, v in pairs(t) do print(k) end'), ['T=table']);
  assert.deepStrictEqual(al('for i = 1, math do local P = math print(P.floor(1)) end '
    + 'for a, b in pairs(t) do print(a) end'), ['P=math']);
  // a Luau type annotation that happens to spell a library names a parameter, not a shadow - the
  // scan only takes positions a parameter can sit in
  assert.deepStrictEqual(al('function f(x: string) local S = string print(S.upper("a")) end'),
    ['S=string']);
  assert.deepStrictEqual(al('function f(a, b: table) local T = table print(T.concat({})) end'),
    ['T=table']);
  assert.deepStrictEqual(al('function f(x: number, s: string) local N = tonumber '
    + 'local S = string print(N("1"), S.upper("a")) end'), ['N=tonumber', 'S=string']);
  // Luau's type-parameter list sits between the name and the `(`, and the word after it is still
  // that parameter, so the header walk has to step over `<…>` before it can see the list at all
  assert.deepStrictEqual(al('function f<T>(math) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('function f<T, U>(math, string) local P = math local S = string '
    + 'print(P.floor(1), S.upper("a")) end'), []);
  assert.deepStrictEqual(al('function f<T>(x: T, math) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('local function g<T>(table) local T = table print(T.concat({})) end'), []);
  assert.deepStrictEqual(al('function f<T>(math) print(1) end local P = math print(P.floor(1))'),
    ['P=math']);
  // a dotted or method header carries names the plain `function f(` does not, and the walk has to
  // pass all of them to reach the parameter list - stop short and the file reads as a torn header,
  // which is a different failure from a shadow and only visible in a claim that survives
  assert.deepStrictEqual(al('function m.f(math) print(1) end local P = math print(P.floor(1))'),
    ['P=math']);
  assert.deepStrictEqual(al('function m:t(string) print(1) end local S = string print(S.upper("a"))'),
    ['S=string']);
  assert.deepStrictEqual(al('function m.f.n(x) local P = math print(P.floor(1)) end'), ['P=math']);
  assert.deepStrictEqual(al('function m.f<T>(x) local P = math print(P.floor(1)) end'), ['P=math']);
});

// --- a header that never closes has no knowable range, so nothing in the file is claimed ---
t('a parameter list or loop header that never closes is not a shadow anyone can place', () => {
  // these are not legal files: the point is that the fallback rule runs on bytes no interpreter
  // accepts, and `local P = math` there cannot be told from a bind inside the header it follows.
  // Refusing is the only answer that cannot be wrong, and it costs a claim in a file the parse
  // gate would never have delivered anyway.
  for (const src of ['local P = math; print(P.floor(1)) function f(math',
    'local P = math; print(P.floor(1)) for math = 1, 2',
    'local P = math; print(P.floor(1)) function f: a b )',
    'local P = math; print(P.floor(1)) function f<T>(math',
    'local T = table; print(T.concat({})) function f(a, b']) {
    assert.deepStrictEqual(al(src), [], src);
  }
  // the same files with the header closed are ordinary claims - the refusal is the missing closer,
  // not the semicolon, the `:` or the shape of the header
  assert.deepStrictEqual(al('local P = math; print(P.floor(1)) function f(math) end'), ['P=math']);
  assert.deepStrictEqual(al('local P = math; print(P.floor(1)) for math = 1, 2 do end'), ['P=math']);
  assert.deepStrictEqual(al('local P = math; print(P.floor(1)) function f<T>(math) end'), ['P=math']);
  assert.deepStrictEqual(al('local T = table; print(T.concat({})) function f(a, b) end'), ['T=table']);
});

// --- #175: an annotation's own brackets are not the end of the parameter list ---
t('a parameter list or loop header is read to the parenthesis that closes the header itself', () => {
  // Luau writes a parameter's type as an expression, so a header can carry a `)` that belongs to
  // the annotation: `function f(x: (number) -> string, math)`. Stopping there never sees `math`,
  // and the note then names the library for a word that is that parameter.
  assert.deepStrictEqual(al('function f(x: (number) -> string, math) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('function f(x: { f: number, g: (string) -> boolean }, math) '
    + 'local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('function f(x: (a: number, b: string) -> (boolean, number), math) '
    + 'local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('function f(x: typeof(y), math) local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('function f(x: ((number) -> string)?, table) '
    + 'local T = table print(T.concat({})) end'), []);
  assert.deepStrictEqual(al('function f(x: (number) -> string) local P = math print(P.floor(1)) end'),
    ['P=math']);
  assert.deepStrictEqual(al('function f(x: { a: number, b: (string) -> boolean }) '
    + 'local S = string print(S.upper("a")) end'), ['S=string']);
  assert.deepStrictEqual(al('function f(...: number) local P = math print(P.floor(1)) end'), ['P=math']);
  // the same question on a loop: its `do` is the first one at the header's own depth, so a nested
  // function in the bound expression cannot hand the body over early
  assert.deepStrictEqual(al('for math = 1, (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('for math in (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end'), []);
  assert.deepStrictEqual(al('for i = 1, (function() while true do break end end)() do '
    + 'local P = math print(P.floor(1)) end'), ['P=math']);
  // and a header whose brackets never come back is still a header that did not close
  assert.deepStrictEqual(al('function f(math end local P = math print(P.floor(1))'), []);
  assert.deepStrictEqual(al('function f(x: (number) -> string, math local P = math print(P.floor(1))'), []);
});

// --- anti-junk budgets: growth and endless looping are both refused, not chased ---
t('a cleanup that would grow the file is dropped instead of applied', () => {
  // a float fold genuinely writes more characters than it deletes (1/3 -> 0.3333333333333333),
  // so this is the honest way to prove the growth guard fires: allow no growth at all
  const src = 'local x=(1/3) local y=(2/3)';
  const tight = clean(src, { maxGrowth: 0 });
  assert.strictEqual(tight.text, src, tight.text);
  assert.strictEqual(tight.stats.stopped, 'bloat');
  assert.ok(tight.stats.bloatDropped >= 1, JSON.stringify(tight.stats));
  const room = clean(src);
  assert.strictEqual(room.stats.stopped, null);
  assert.ok(room.text.includes('0.3333333333333333'), room.text);
});
t('a cleanup that runs out of time returns the original, not a partial recovery', () => {
  const src = 'local x = ((1+2)) local y = (x)+((3*4)) local z = (y)-(2-1)';
  // deadlineMs:0 makes deadline = Date.now()+0, and the guards use `Date.now() > deadline`
  // (strict) - when the whole cleanup lands in one millisecond, 1-in-10 runs never trips it
  // and stats.stopped stays null (measured 1/10 failures on 2026-12-16). An absolute
  // deadlineAt in the past is deterministic; the production strict-> logic is unchanged.
  const stopped = clean(src, { deadlineAt: 1 });
  assert.strictEqual(stopped.stats.stopped, 'budget');
  assert.strictEqual(stopped.text, src);
  assert.strictEqual(stopped.stats.changed, false);
  assert.strictEqual(stopped.stats.folded, 0);
  const full = clean(src);
  assert.strictEqual(full.stats.stopped, null);
  assert.ok(full.stats.iterations > 1, 'this fixture is supposed to need more than one round');
});

t('cleanup hard limits refuse the original instead of returning partial edits', () => {
  for (const [src, opts] of [
    ['return 1', { maxBytes: 3 }],
    ['return 1', { maxTokens: 1 }],
    ['return "' + 'a'.repeat(2048) + '"', { maxBytes: 1024 }],
    ['local t={' + Array.from({ length: 20 }, (_, i) => `LPH_ENCSTR(${i})`).join(',') + '}', { maxEdits: 10 }],
  ]) {
    const r = clean(src, opts);
    assert.strictEqual(r.text, src);
    assert.strictEqual(r.stats.changed, false);
    assert.strictEqual(r.stats.stopped, 'budget');
  }
  assert.throws(() => tokenize('return 1', { maxTokens: 1 }), BudgetError);
  const nestedBuiltin = 'return ' + 'string.char('.repeat(5000) + '65' + ')'.repeat(5000);
  const nestedRefused = clean(nestedBuiltin);
  assert.strictEqual(nestedRefused.text, nestedBuiltin);
  assert.strictEqual(nestedRefused.stats.stopped, 'budget');
  // structuralPass has no deadline: its refusal comes from a RangeError (stack limit).
  // Measured 2026-12-20: 5000 nestings overflowed only about 1 in 3 node runs, so the
  // assertion went red under `npm test` while the same file passed in isolation. 50000
  // overflowed 5/5 in the same measurement - same refusal, no dice roll.
  const deepBuiltin = 'return ' + 'string.char('.repeat(50000) + '65' + ')'.repeat(50000);
  assert.strictEqual(structuralPass(deepBuiltin).stats.stopped, 'budget');
  const depthLimited = 'return ' + '('.repeat(100) + '1' + ')'.repeat(100);
  assert.strictEqual(clean(depthLimited, { maxDepth: 64 }).stats.stopped, 'budget');
});
t('a deep identity chain collapses in one bounded pass', () => {
  const depth = 64000;
  const src = 'return ' + 'LPH_ENCSTR('.repeat(depth) + '"x"' + ')'.repeat(depth);
  const started = Date.now();
  const r = clean(src);
  assert.strictEqual(r.text, 'return "x"');
  assert.strictEqual(r.stats.folded, depth);
  assert.strictEqual(r.stats.stopped, null);
  assert.ok(Date.now() - started < 5000, 'identity nesting became quadratic again');
});
t('many independent identity edits are applied without quadratic splicing', () => {
  const count = 20000;
  const src = 'local t={' + Array.from({ length: count }, (_, i) => `LPH_ENCSTR(${i})`).join(',') + '}';
  const started = Date.now();
  const r = clean(src);
  assert.strictEqual(r.stats.stopped, null);
  assert.strictEqual(r.stats.folded, count);
  assert.ok(!r.text.includes('LPH_ENCSTR'));
  assert.ok(Date.now() - started < 5000, 'applyEdits copied the whole source per edit');
});

// --- Prometheus ConstantArray: literal array + getter, folded only when provable ---
const { constantArrayPass } = require('../src/astclean');
// Removing a whole statement leaves the surrounding whitespace, so the shipped shape is
// compared with all runs of whitespace collapsed; refusals compare the text verbatim.
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const ca = (src) => constantArrayPass(src);
// clean() runs this pass to a fixpoint, and an array whose getter just went away is only
// recognised as dead on the next round, so the fold helpers iterate the same way.
function fold(src) {
  let text = src, folded = 0, arrays = 0;
  for (let i = 0; i < 6; i++) {
    const r = ca(text);
    folded += r.stats.folded; arrays += r.stats.arrays;
    if (r.text === text) break;
    text = r.text;
  }
  return { text: norm(text), raw: text, stats: { folded, arrays } };
}

t('a literal constant array folds into its direct subscripts', () => {
  const r = ca('local K={"a","b"} print(K[1],K[2])');
  assert.strictEqual(norm(r.text), 'print("a","b")');
  assert.deepStrictEqual(r.stats, { folded: 2, arrays: 1 });
  // the last read became a literal, so the container itself went in the same pass
  assert.ok(!r.text.includes('K='), r.text);
});
t('mixed record/list constructors are not constant arrays', () => {
  for (const src of ['local K={[1]="a","b"} print(K[2])',
    'local K={"a",[2]="b"} print(K[1])']) {
    const r = ca(src);
    assert.strictEqual(r.text, src);
    assert.deepStrictEqual(r.stats, { folded: 0, arrays: 0 });
  }
});
t('array reads resolve the declaration and lexical binding, not just the spelling', () => {
  const before = 'print(K[1]) local K={"b"} print(K[1])';
  const r = ca(before);
  assert.strictEqual(norm(r.text), 'print(K[1]) print("b")');
  assert.strictEqual(r.stats.folded, 1);
  for (const src of ['local K={"a"} do local K={"b"} print(K[1]) end print(K[1])',
    'local K={"a"} print(K[1]) local K={"b"} print(K[1])',
    'local K={"a"} local function f(K) return K[1] end print(K[1])']) {
    assert.strictEqual(ca(src).text, src, src);
  }
});
t('a getter over the array folds, including the shifted offset', () => {
  for (const src of [
    'local K={"a","b"} local g=function(i) return K[i] end print(g(1),g(2))',
    'local K={"a","b"} local function g(i) return K[i] end print(g(1),g(2))',
    'local E={"a","b"} local function x(r) return E[r+3298] end print(x(-3297),x(-3296))',
    'local E={"a","b"} local function x(r) return E[r-1] end print(x(2),x(3))',
    'local E={"a","b"} local function x(r) return E[5+r] end print(x(-4),x(-3))',
  ]) {
    const r = fold(src);
    assert.strictEqual(r.text, 'print("a","b")', src);
    assert.strictEqual(r.stats.folded, 2, src);
  }
  // `E[5-r]` cannot be turned back into one lookup of the argument
  const rev = ca('local E={"a","b"} local function x(r) return E[5-r] end print(x(4),x(3))');
  assert.strictEqual(rev.text, 'local E={"a","b"} local function x(r) return E[5-r] end print(x(4),x(3))');
  assert.deepStrictEqual(rev.stats, { folded: 0, arrays: 0 });
});
t('a getter above its array reads a global, so it is never folded', () => {
  const src = 'local function x(i) return E[i] end local E={"a"} print(x(1))';
  const r = ca(src);
  assert.strictEqual(r.text, src);
  assert.deepStrictEqual(r.stats, { folded: 0, arrays: 0 });
});
t('a table any code writes is not a constant array', () => {
  for (const src of [
    'local K={"a"} K[1]="b" print(K[1])',                       // subscript is an lvalue
    'local K={"a"} K[1]+="b" print(K[1])',                      // compound assignment is a write too
    'local K={"a","b"} K[1],K[2]="x","y" print(K[1])',          // multi-target assignment
    'local E={"a","b"} local C=E local function x(r) return E[r] end C[1]="z" print(x(1))',
    'local K={"a"} print(K)',                                   // bare use: passed around
    'local K={"a"} print(#K)',                                  // read as a length
    'local K={"a","b"} for i=1,2 do print(K[i]) end',           // indexed by a loop variable
    'local K={{1,2},{3,4}} print(K[1][2])',                     // constructor is not literal-only
  ]) {
    const r = ca(src);
    assert.strictEqual(r.text, src, src);
    assert.deepStrictEqual(r.stats, { folded: 0, arrays: 0 }, src);
  }
});
t('repeat-until conditions keep their body locals visible to the proof', () => {
  const src = 'repeat local K={"a"} until K[1]';
  assert.strictEqual(ca(src).text, src);
});

t('debug reflection can replace a captured array and blocks constant folding', () => {
  for (const src of [
    'local K={"a"} local function get(i) return K[i] end debug.setupvalue(get,1,{"b"}) print(get(1))',
    'local K={"a"} local function get(i) return K[i] end debug["setupvalue"](get,1,{"b"}) print(get(1))',
    'local K={"a"} local function get(i) return K[i] end local d=debug; d["setupvalue"](get,1,{"b"}) print(get(1))',
    'local K={"a"} local function get(i) return K[i] end local key="setupvalue"; debug[key](get,1,{"b"}) print(get(1))',
    'local K={"A"} local function get(i) return K[i] end debug["setup".."value"](get,1,{"B"}) print(get(1))',
    'local K={"A"} local function get(i) return K[i] end debug.getupvalue(get,1) print(get(1))',
    'local K={"A"} local function get(i) return K[i] end local e=_G; local k="setup".."value"; e[k](get,1,{"B"}) print(get(1))',
    'local K={"A"} local function get(i) return K[i] end local e=_ENV; local k="setup".."value"; e[k](get,1,{"B"}) print(get(1))',
    'local K={"A"}local function get()return K end;debug["setup".."value"](get,1,{"B"});print(K[1])',
    'local K={"A"}local function get()return K end;local e=_G;local k="setup".."value";e[k](get,1,{"B"});print(K[1])',
    'local K={"A"}local function get()return K[1]end;debug["setup".."value"](get,1,{"B"});print(get())',
    'local K={"A"}local function get()return K[1]end;debug.getupvalue(get,1);print(get())',
    'local K={"A"}local function get()return K[1]end;local e=_G;local k="setup".."value";e[k](get,1,{"B"});print(get())',
  ]) assert.strictEqual(ca(src).text, src, src);
  assert.strictEqual(fold('local K={"a"} local function get(i) return K[i] end print(get(1),get(1))').text, 'print("a","a")');
});

t('a rotation or decode loop over the array blocks the getter fold too', () => {
  // the shape Prometheus ConstantArray emits with its default Rotate=true: the entries the
  // getter returns are written at load time, so the literals in the source are a lie.
  const src = 'local E={"a";"b",1,nil}local function x(r)return E[r+3]end'
    + 'for i=1,#E do if E[i]==nil then E[i]="z" end end print(x(-2),x(1))';
  const r = ca(src);
  assert.strictEqual(r.text, src);
  assert.deepStrictEqual(r.stats, { folded: 0, arrays: 0 });
});
t('Lua keys are typed: nil is not "nil" and 1.5 is not 1', () => {
  const r = ca('local K={nil,"nil"} print(K[1],K[2])');
  assert.strictEqual(norm(r.text), 'print(nil,"nil")');
  assert.strictEqual(r.stats.folded, 2);
  // `[1]` and `["1"]` are two different entries of the same table, so the two lookups
  // have to resolve to two different values; a key map that drops the type would collide.
  for (const [src, want] of [
    ['local K={[1]="num-key",["1"]="str-key"} print(K[1],K["1"])', 'print("num-key","str-key")'],
    ['local K={["1"]="str-key",[1]="num-key"} print(K[1],K["1"])', 'print("num-key","str-key")'],
    ['local K={[1]=true,["1"]=false} print(K[1],K["1"])', 'print(true,false)'],
  ]) {
    const k = ca(src);
    assert.strictEqual(norm(k.text), want, src);
    assert.strictEqual(k.stats.folded, 2, src);
  }
  for (const src of ['local K={"a"} print(K[1.5])', 'local K={"a"} print(K[0])', 'local K={"a"} print(K[-1])']) {
    assert.strictEqual(ca(src).text, src, src);
  }
});
t('a folded array value is only emitted where it still parses', () => {
  // measured against `luac -p` of 5.1 and 5.4: a literal is not a prefixexp, so `"a":len()`,
  // `"a".x` and `"a"(1)` would be written out as a syntax error.
  for (const src of [
    'local K={"a"} print(K[1]:len())',
    'local K={"a"} print(K[1].x)',
    'local K={"a"} print(K[1](2))',
    'local K={"a","b"} local g=function(i) return K[i] end print(g(1):len())',
    'local K={7} print(K[1].."x")',      // `7.."x"` mis-lexes as `7.`
  ]) {
    assert.strictEqual(ca(src).text, src, src);
  }
  // .. after a string or a keyword does parse, so those fold
  assert.strictEqual(norm(ca('local K={"a"} print(K[1].."b")').text), 'print("a".."b")');
  assert.strictEqual(norm(ca('local K={nil} print(K[1].."b")').text), 'print(nil.."b")');
  // a negative value keeps its parentheses: `print(-1- -2)` was `-1-(-2)`
  assert.strictEqual(norm(ca('local K={-1,-2} print(K[1]-K[2])').text), 'print((-1)-(-2))');
});
t('an array nobody reads is dropped, and sibling arrays fold independently', () => {
  const dead = ca('local K={"a"} print("z")');
  assert.strictEqual(norm(dead.text), 'print("z")');
  assert.strictEqual(dead.stats.arrays, 1);
  const two = fold('local A={"x"} local B={"y"} local function ga(i) return A[i] end'
    + ' local function gb(i) return B[i] end print(ga(1),gb(1))');
  assert.strictEqual(two.text, 'print("x","y")');
  assert.strictEqual(two.stats.folded, 2);
  assert.strictEqual(two.stats.arrays, 4); // two getters, then two dead containers
});
t('the Prometheus ConstantArray sample restores to equivalent Lua', () => {
  // same shape the step emits with Rotate=false/Encoding=none: semicolon separators, a
  // shifted wrapper, an array built as a table, and string keys in a record. Its output was
  // run under lua5.1 and lua5.4 and is byte-identical to the unfolded fixture.
  const src = 'local E={"a";"b","c","d","e",1;"f","g",-70;3;"h";10;"i",12.5,"j","k";"l","m","n","o","p",2}\n'
    + 'local function x(r)return E[r+3298]end\n'
    + 'print(x(-3297),x(-3296),x(-3295),x(-3294),x(-3293),x(-3292))\n'
    + 'print(x(-3291)..x(-3290)..x(-3289))\n'
    + 'local P={x(-3288);x(-3287),x(-3286)}\nprint(P[1],P[2],P[3],P[1]==P[3])\n'
    + 'local C={[x(-3285)]=x(-3284);[x(-3283)]=x(-3282)}\nprint(C["i"],C["j"])\n'
    + 'print(x(-3281),x(-3280),x(-3279),x(-3278),x(-3277),x(-3276))\n';
    assert.strictEqual(norm(clean(src).text),
      'print("a","b","c","d","e",1) print("f".."g"..-70) print(3,"h",10,3==10)'
      + ' print(12.5,"k") print("l","m","n","o","p",2)');
  assert.ok(clean(src).stats.arrays >= 2, JSON.stringify(clean(src).stats));
});

t('both lexers read one source into the same tokens', () => {
  // src/luafmt.js and src/astclean.js scan the same text independently, and every bug of the
  // `0b10` family came from the two of them disagreeing: one reads a token the other cuts in
  // half, and the layout pass then breaks a line at a place the source never had. This is the
  // one test that compares the two lexers directly, over the shapes real files use.
  const { tokenize: fmtTok } = require('../src/luafmt');
  const MAPC = { id: 'word', kw: 'word', num: 'num', str: 'str', op: 'op', cmt: 'cmt' };
  const MAPF = { word: 'word', num: 'num', str: 'str', op: 'op', bcomment: 'cmt', lcomment: 'cmt', shebang: 'cmt' };
  const sources = [
    'x ..= 1', 'x //= 2', 'x += 1', 'x ^= 2', 'a << 2', 'a >> b', 'f(...)', 'x :: number', 'a -> b',
    'local v = 1_000 + 1', 'local h = 0xFF_F', 'local b = 0b1_01', 'local p = 0x1.8p3',
    'local z = 0b_1', 'local y = 0x_1',
    // numerals cut short (a file truncated mid-constant): one number to Lua's own lexer, and
    // the beautifier used to read `1e+` as `1` + `e` + `+` and break the line between them
    'local v = 0x', 'local v = 0x1p', 'local v = 1e', 'local v = 1e+', 'print(0x,0x)',
    'local q = 3.' + '4'.repeat(80), 'local nm = ' + 'z'.repeat(140),
    'local s = "ab\\z\n   cd"', 'local t = [[a\nb]]', 'print("x") -- c', 'x = 0b1010 - 0xad',
    '#!/usr/bin/env lua\nlocal x = 1',
    // a `\` + line-break escape: on a Windows file the break is a CRLF pair, and a lexer that
    // steps over only the CR reads the LF as the end of the literal the other lexer keeps open
    'local s = "a\\\r\nb"', 'local s = "a\\\nb"', 'local s = "a\\\rb"',
    // Luau interpolated strings: the whole `text {expr}` run must be ONE token to both lexers,
    // including a long bracket and a } inside the expression part
    'local s = `plain`', 'local s = `a {b} c`', 'local s = `x {f("a}b")} y`',
    'local s = `m {[["}}\n]]} e`', 'local t = {[`k {x}`] = 1}', 'local s = `a {{b}} c`',
    'print(`v {q}` .. 1)',
  ];
  for (const src of sources) {
    const a = tokenize(src).filter((y) => y.t !== 'ws').map((y) => `${MAPC[y.t]}:${y.v}`);
    const b = fmtTok(src).map((y) => `${MAPF[y.kind]}:${y.t}`);
    assert.deepStrictEqual(b, a, JSON.stringify(src));
  }
});
t('an underscore inside a numeral is one token and is never folded', () => {
  // Lua 5.3+ writes `1_000`, `0xFF_F`, `0b1_01`. Both lexers now read that as ONE number, but
  // no rule may evaluate it: JS Number() does not accept separators, so the value stays null
  // and the literal is handed back exactly as the user wrote it.
  for (const v of ['1_000', '0xFF_F', '0b1_01', '0b_1', '0x_1']) {
    assert.strictEqual(numValue({ t: 'num', v }), null, v);
    const nums = tokenize(`x = ${v}`).filter((y) => y.t === 'num');
    assert.strictEqual(nums.length, 1, v);
    assert.strictEqual(nums[0].v, v, v);
  }
  assert.strictEqual(c('local v = 1_000 + 1'), 'local v = 1_000 + 1');
  assert.strictEqual(c('local v = 0b1_01 - 1'), 'local v = 0b1_01 - 1');
  assert.strictEqual(c('return (1000 + 1)'), 'return 1001');   // separators are the only refusal
});

t('a leading shebang is skipped, not a parse error', () => {
  // `#!/usr/bin/env lua` on line 1 is skipped by Lua, Luau and `bin/luau-ast`. Read as the `#`
  // operator followed by an illegal `!`, this lexer threw and the whole file lost every cleanup
  // pass - so a shebang script was graded by a pipeline that had done nothing to it at all.
  assert.deepStrictEqual(tokenize('#!/x\nlocal y = 1')[0].t, 'cmt');
  assert.strictEqual(c('#!/usr/bin/env lua\nlocal x = (1+2)\n'), '#!/usr/bin/env lua\nlocal x = 3\n');
  assert.strictEqual(c('#!/usr/bin/env lua'), '#!/usr/bin/env lua');
  // the special case is the FIRST two bytes only: a `#!` in the middle of a file is still the
  // `#` operator against a character no Lua grammar allows, and refuses the way it always did.
  assert.throws(() => tokenize('local a = 1\n#!x\n'), /unexpected character/);
});

t('a CR-terminated script is cleaned, not read as one comment', () => {
  // A lone `\r` ends a line for Lua and for Luau - `parses` below asks bin/luau-ast the same
  // question the delivered file will face - so a `\n`-only comment scan made this lexer see one
  // big comment: every fold was silently unavailable, and the two lexers of one pipeline
  // disagreed about the same script (which is how a later pass gets handed a grouping the file
  // never had).
  const cr = 'local x = (1+2)\rprint(x)\r';
  assert.ok(parses(cr), 'luau-ast no longer reads a CR-terminated script, so this case proves nothing');
  assert.strictEqual(c(cr), 'local x = 3\rprint(x)\r');
  assert.strictEqual(c('-- note\rlocal y = (2+3)\r'), '-- note\rlocal y = 5\r');
  assert.strictEqual(c('#!/usr/bin/env lua\rlocal x = (1+2)\r'), '#!/usr/bin/env lua\rlocal x = 3\r');
  assert.strictEqual(tokenize('#!/x\ra = 1')[0].t, 'cmt');
  // a quote left open at a CR is the FILE's own error (Luau gives it the same `Malformed string`
  // it gives a raw LF), so this lexer has to stop there. Reading past it paired that quote with a
  // later one and handed `f = (9+9)` to the folder as a string body - a file Luau rejects came
  // back rewritten, and the LF twin of the same text is the control that says refusing is right.
  const broken = 'local s = "a\rf = (9+9)\rlocal q = "print((1+2))\r';
  assert.ok(!parses(broken), 'luau-ast no longer rejects a raw CR inside a string, so this case proves nothing');
  assert.strictEqual(c(broken), broken, 'a string left open at a CR swallowed the code after it');
  assert.strictEqual(c(broken.replace(/\r/g, '\n')), broken.replace(/\r/g, '\n'));
});

t('an identity stub definition is not folded into its own header', () => {
  // `function f(a) return a end` is the Luraph macro stub this pass folds at its CALL SITES, and
  // to the token scanner the header `f(a)` looks exactly like a call. Folding it rewrote the
  // definition into `function a`, which is not Lua in any dialect - so one stub in a file could
  // turn the cleaned output into something the parse gate rejects, and the whole pass was lost.
  const shapes = [
    ['local function id(a) return a end print(id(1), id(2))', 'local function id(a) return a end print(1, 2)'],
    ['local id = function (a) return a end print(id("x"))', 'local id = function (a) return a end print("x")'],
    ['function id(a, ...) return a end print(id(7))', 'function id(a, ...) return a end print(7)'],
    ['local function id(a) return a end print(id(id(3)))', 'local function id(a) return a end print(3)'],
  ];
  for (const [src, want] of shapes) {
    assert.strictEqual(c(src), want, src);
    assert.ok(/function id\(/.test(c(src)) || /function \(a\)/.test(c(src)), src);
  }
  // a name that is only a value, or is reached through a field, method or index, is not a call
  for (const src of ['local function id(a) return a end print(id)',
    'local function id(a) return a end local t = {id = 1} print(t.id)',
    'local function id(a) return a end print(t:id(3))',
    'local function id(a) return a end print(id[1])']) {
    assert.strictEqual(c(src), src, src);
  }
});

t('a Luau interpolated string is one opaque token', () => {
  // `text {expr} text` used to stop this lexer with `unexpected character`, and a refused lex
  // hands the whole file back untouched - one such string cost the rest of the script every
  // cleanup pass. It is now read as a single `str` token, and strValue refuses its content, so
  // nothing may fold it into a plain string this lexer cannot evaluate.
  assert.strictEqual(tokenize('local s = `a {b} c`').filter((y) => y.t === 'str').length, 1);
  assert.strictEqual(c('local s = `5`\nprint(bit32.band(12,10))'), 'local s = `5`\nprint(8)');
  assert.strictEqual(c('local s = `{5}`\nprint(bit32.band(12,10))'), 'local s = `{5}`\nprint(8)');
  // An identifier inside {...} is executable code, not part of an opaque literal. Until the
  // proof engine models that expression, it disables semantic cleanup for the whole chunk.
  assert.strictEqual(c('print(`v {x}` .. string.rep("ab", 2))'), 'print(`v {x}` .. string.rep("ab", 2))');
  assert.strictEqual(c('print(`5` + 1)'), 'print(`5` + 1)');           // not a constant: no fold
  // the content refusal is what these two lines protect: reading the token body as a literal
  // string would fold an interpolation into a constant the file never had
  assert.strictEqual(c('print(string.upper(`hi {x}`))'), 'print(string.upper(`hi {x}`))');
  assert.strictEqual(c('print(`a {x}` .. "b")'), 'print(`a {x}` .. "b")');
  assert.strictEqual(c('local s = `5 {y}` print(string.upper("ab"))'), 'local s = `5 {y}` print(string.upper("ab"))');
  assert.strictEqual(c('local s = `x {f("a}b")} y`\nprint((1+2))'), 'local s = `x {f("a}b")} y`\nprint((1+2))');
  assert.strictEqual(c('local s = `a {{b}} c`\nprint((1+2))'), 'local s = `a {{b}} c`\nprint((1+2))');
  const lineComment = 'local s=`a {1 -- } is comment text\n + 2} b`\nprint(bit32.band(12,10))';
  const longComment = 'local s=`a {1 --[=[ } is comment text ]=]\n + 2} b`\nprint(bit32.band(12,10))';
  for (const src of [lineComment, longComment]) {
    assert.strictEqual(tokenize(src).filter((y) => y.t === 'str').length, 1);
    assert.strictEqual(c(src), src.replace('bit32.band(12,10)', '8'));
  }
  // a string with no closing backtick, or a } that opened nothing, is broken source and is
  // refused the way an unterminated quote has always been refused
  assert.throws(() => tokenize('local s = `abc'), /interpolated string/);
  assert.throws(() => tokenize('local s = `a}b`'), /interpolated string/);
});

t('environment field loaders preserve the marker prelude', () => {
  const prelude = 'loadstring([[function LPH_ENCSTR(s,...) return s end; function LPH_JIT_MAX(f) return f end; OPAL=1]])()\n';
  for (const tail of [
    'print(_G.loadstring("return OP".."AL")())',
    'print(_G.load("return OP".."AL")())',
    'local e=_G; print(e.loadstring("return OP".."AL")())',
    'local l=_G.loadstring; print(l("return OP".."AL")())',
  ]) {
    const src = prelude + tail;
    assert.strictEqual(c(src), src, tail);
  }
});

t('executable interpolation expressions disable semantic cleanup', () => {
  const identity = 'local function LPH_ENCSTR(x) return x end; '
    + 'local s=`{(function() LPH_ENCSTR=function() return "B" end end)()}`; print(LPH_ENCSTR("a"))';
  const array = 'local K={"a"}; local s=`{(function() K[1]..="b" end)()}`; print(K[1])';
  const vararg = 'local function run(...) local s=`{(...)()}`; return LPH_ENCSTR("a") end';
  for (const src of [identity, array, vararg]) {
    const got = clean(src);
    assert.strictEqual(got.text, src);
    assert.strictEqual(got.stats.stopped, 'interpolation');
  }
  assert.strictEqual(constCallPass(identity).text, identity);
  assert.strictEqual(require('../src/astclean').constantArrayPass(array).text, array);
  assert.strictEqual(require('../src/astclean').stripStubPrelude(identity).text, identity);
});

t('a backslash-newline escape is one escape, CRLF included', () => {
  // On a Windows file the break after `\` is a CRLF PAIR. Stepping over only the `\r` left the
  // `\n` to be read as a raw newline, and this lexer then threw `unterminated string` on a file
  // Luau accepts - which again cost the whole script every cleanup pass.
  const B = '\\';
  for (const br of ['\r\n', '\n', '\r']) {
    const src = `local s = "a${B}${br}b" print(bit32.band(12, 10))`;
    assert.strictEqual(c(src), `local s = "a${B}${br}b" print(8)`, JSON.stringify(src));
    assert.strictEqual(tokenize(src).filter((y) => y.t === 'str').length, 1, JSON.stringify(src));
  }
});

t('a block that ends in break or return is only unwrapped where the tail stays a tail', () => {
  // `do break end` is the pseudo-goto idiom, and `do return x end` the guard-clause one, both
  // written because a jump has to be the LAST statement of its block. Unwrapping the `do` (or the
  // `if true then` that wraps the same thing) into a block that continues moves the jump out of
  // the tail, and Luau then ends the block at it: `Expected 'end' (to close 'do' at line 1), got
  // 'print'`. Ten files in the repo corpus hit this, and the whole file lost the cleanup pass.
  const keep = [
    'while x > 0 do\n  do break end\n  print(x)\n  x = x - 1\nend\n',
    'repeat\n  do break end\n  print("x")\nuntil true\n',
    'local function entry(flag, value)\n  do return flag, value end\n  local copied = value\n  return copied\nend\n',
    'local function f()\n  if true then return 1 end\n  print(2)\nend\n',
    'while x do\n  if true then break end\n  print(1)\nend\n',
    'local function f() if false then x = 1 else return 2 end print(3) end\n',
    // a `repeat ... until` is a closed block like any other: the jump AFTER it is still the
    // body's tail, so this one is a jump the unwrap may not move
    'local function f() do repeat x = 1 until true return 2 end print(3) end\n',
  ];
  for (const src of keep) assert.strictEqual(c(src), src, src);
  // the same unwraps are safe when nothing follows the block inside its own block
  assert.strictEqual(c('while x > 0 do\n  print(x)\n  do break end\nend\n'),
    'while x > 0 do\n  print(x)\n   break \nend\n');
  assert.strictEqual(c('local function f()\n  do return 1 end\nend\n'), 'local function f()\n   return 1 \nend\n');
  assert.strictEqual(c('local function f() if false then x = 1 else return 2 end end\n'),
    'local function f()  return 2  end\n');
  // the block whose `end` is the last token of the file is a tail too
  assert.strictEqual(c('local a = 1\ndo return 1 end\n'), 'local a = 1\n return 1 \n');
  // a jump that lives inside a nested block is not the body's tail, so the `do` still goes
  assert.strictEqual(c('while x do\n  do if a then break end end\n  print(1)\nend\n'),
    'while x do\n   if a then break end \n  print(1)\nend\n');
});

t('a call whose value is thrown away is not folded', () => {
  // A call in statement position is executed for its effect; folding `one(1)` into `1` leaves a
  // bare value where a statement belongs, which is not Lua (`Expected identifier when parsing
  // expression, got '1'`) and the file loses the pass. Where the value IS read, the fold is kept.
  for (const src of ['local function one(x) return x end\none(1)\n',
    'bit32.bxor(1, 2)\n',
    'print("x")\nlocal function one(x) return x end one(2)\n',
    'local function one(x) return x end if x then one(3) end\n']) {
    assert.strictEqual(c(src), src, src);
  }
  // the statement still stands after another pass drops the dead table before it
  assert.strictEqual(c('local function one(x) return x end local t = {1} one(2)\n'),
    'local function one(x) return x end  one(2)\n');
  assert.strictEqual(c('local function one(x) return x end\nlocal y = one(1)\n'),
    'local function one(x) return x end\nlocal y = 1\n');
  assert.strictEqual(c('local function one(x) return x end\nreturn one(3)\n'),
    'local function one(x) return x end\nreturn 3\n');
  assert.strictEqual(c('local function one(x) return x end\nrepeat x = 1 until one(3)\n'),
    'local function one(x) return x end\nrepeat x = 1 until 3\n');
  assert.strictEqual(c('local a = bit32.bxor(1, 2) print(a)\n'), 'local a = 3 print(a)\n');
});

t('a call after a value is the next statement, not part of that value', () => {
  // Nothing in Lua or Luau continues an expression with a bare name after `1` `"s"` `nil` `true`
  // or an identifier, so these calls are statements and their value is thrown away: folding them
  // leaves the value standing alone, which `luau-ast` refuses.
  for (const src of ['local function one(x) return x end local a = 1 one(2)\n',
    'local function one(x) return x end local a = "s" one(2)\n',
    'local function one(x) return x end local a = nil one(2)\n',
    'local function one(x) return x end local a = true one(2)\n',
    'local function one(x) return x end local a = b one(2)\n',
    'local a = 1 bit32.bxor(2, 3)\n',
    'local a = 1 + 2 bit32.band(3, 4)\n']) {
    assert.strictEqual(c(src), src, src);
    assert.ok(parses(src), src);
  }
  // a value token that only CLOSES an expression is the same boundary: `)` after `print(1)`
  assert.strictEqual(c('local function one(x) return x end print(1) one(2)\n'),
    'local function one(x) return x end print(1) one(2)\n');
  // the cost, taken on purpose: Lua lets a table field follow a value with NO separator, so that
  // one shape is refused too. Every separated form still folds.
  assert.strictEqual(c('local function one(x) return x end local z = {1 one(2)}\n'),
    'local function one(x) return x end local z = {1 one(2)}\n');
  for (const [src, want] of [
    ['local function one(x) return x end local z = {1, one(2)}\n', 'local z = {1, 2}\n'],
    ['local function one(x) return x end local z = {one(2)}\n', 'local z = {2}\n'],
    ['local function one(x) return x end local z = {[1] = one(2)}\n', 'local z = {[1] = 2}\n'],
    ['local function one(x) return x end print(one(2), one(3))\n', 'print(2, 3)\n'],
  ]) {
    const out = c(src);
    assert.ok(out.includes(want), src + ' -> ' + out);
  }
});

t("Luau's continue closes a block the way break and return do", () => {
  // measured: `while 1 do continue print(1) end` is rejected - `Expected 'end' (to close 'do' at
  // column 9), got 'print'` - so an unwrap that moves `continue` off the tail must be refused.
  for (const src of ['for i=1,10 do if true then continue end print(i) end\n',
    'for i=1,10 do do continue end print(i) end\n',
    'while x do if true then continue end print(1) end\n',
    'for i=1,10 do if true then continue else print(0) end print(i) end\n',
    // `continue` after a value is still a statement, so the same guard has to see it
    'for i=1,3 do if true then x = 1 continue end print(i) end\n']) {
    assert.ok(parses(src), src);
    assert.strictEqual(c(src), src, src);
  }
  // where the tail stays a tail the unwrap is still done
  assert.strictEqual(c('for i=1,10 do if true then continue end end\n'),
    'for i=1,10 do  continue  end\n');
  assert.strictEqual(c('while x do do continue end end\n'), 'while x do  continue  end\n');
  // `continue` is not reserved: named uses are ordinary values, not jumps. The block has to be
  // followed by another statement for this to show - an `if` that already closes its block keeps
  // its tail a tail either way - so every case here has a statement after it.
  assert.strictEqual(c('while x do if true then print(t.continue) end print(1) end\n'),
    'while x do  print(t.continue)  print(1) end\n');
  assert.ok(parses(c('local t = {continue = 1} while x do if true then print(t.continue) end print(1) end\n')));
  assert.strictEqual(c('local t = {continue = 1} while x do if true then print(t.continue) end print(1) end\n'),
    'local t = {continue = 1} while x do  print(t.continue)  print(1) end\n');
  assert.strictEqual(c('local continue = 2 while x do if true then print(continue) end print(1) end\n'),
    'local continue = 2 while x do  print(continue)  print(1) end\n');
  // a `continue` that belongs to a NESTED block is that block's tail, not this one's: the depth
  // count has to keep going, or the unwrapping pass stops doing anything at all
  assert.strictEqual(c('while x do if true then for i=1,3 do continue end end print(1) end\n'),
    'while x do  for i=1,3 do continue end  print(1) end\n');
});

t('two splices that each look safe do not compose into a jump that is not last', () => {
  // #162. Each splice below is individually safe against the original token stream, and applying
  // both moves `break`/`return`/`continue` out of the tail its first splice left it in - which is
  // the one thing Luau never allows (`while x do break print(9) end` does not parse). The pass now
  // reads its own output back through the parser's tail rule and, on exactly those files, re-runs
  // with every nested jump counted instead.
  const refused = [
    'while x do if true then do break end else print(0) end print(9) end\n',
    'for i=1,3 do if true then do continue end elseif c then print(0) end print(9) end\n',
    'while x do if true then do return 1 end else print(0) end print(9) end\n',
    'local function f() if true then do return 1 end else print(0) end print(9) end\n',
  ];
  for (const src of refused) {
    assert.strictEqual(c(src), src, src);
    assert.ok(parses(src), src);
  }
  // what the fallback still gives back: the branch is spliced and the jump stays a tail of it, or a
  // splice that moves no jump at all still happens.
  assert.strictEqual(c('while x do if false then print(0) else do break end end print(9) end\n'),
    'while x do if false then print(0) else  break  end print(9) end\n');
  assert.strictEqual(c('local function f() while x do if nil then print(0) else do continue end end return 2 end end\n'),
    'local function f() while x do if nil then print(0) else  continue  end return 2 end end\n');
  assert.strictEqual(c('while x do do do break end end print(9) end\n'), 'while x do do  break  end print(9) end\n');
  assert.strictEqual(c('while x do if true then do break end else print(0) end print(9) do print(1) end end\n'),
    'while x do if true then do break end else print(0) end print(9)  print(1)  end\n');
  // and one bad interaction does not stop the rest of the file's cleanup
  assert.strictEqual(c('local s = 5 - (2 + 3) while x do if true then do break end else print(0) end print(9) end\n'),
    'local s = 5 - 5 while x do if true then do break end else print(0) end print(9) end\n');
  // `strict` counts every jump in the region, so it must NOT keep the nesting bookkeeping either -
  // in particular it must not let a nested block that CLOSES before the jump push the depth below
  // zero, because a jump below zero is one the tier stops seeing. Measured over 702 shapes
  // (scratch/p190_dmin_shapes.js): counting the decrement under `strict` leaves 32 of the 180
  // shapes that are valid Luau coming back with all their wrappers intact.
  for (const [src, want] of [
    ['while x do do do if c then print(1) end break end end print(9) end\n',
      'while x do do  if c then print(1) end break  end print(9) end\n'],
    ['while x do do do if c then print(1) else print(2) end break end end print(9) end\n',
      'while x do do  if c then print(1) else print(2) end break  end print(9) end\n'],
    ['while x do do do if c then print(1) end return 1 end end print(9) end\n',
      'while x do do  if c then print(1) end return 1  end print(9) end\n'],
    ['while x do do do if c then print(1) else print(2) end return 1 end end print(9) end\n',
      'while x do do  if c then print(1) else print(2) end return 1  end print(9) end\n'],
    ['while x do do do if c then print(1) end continue end end print(9) end\n',
      'while x do do  if c then print(1) end continue  end print(9) end\n'],
    ['while x do do do for i=1,2 do print(1) end break end end print(9) end\n',
      'while x do do  for i=1,2 do print(1) end break  end print(9) end\n'],
    ['while x do do do while y do print(1) end break end end print(9) end\n',
      'while x do do  while y do print(1) end break  end print(9) end\n'],
    ['while x do do do repeat print(1) until c break end end print(9) end\n',
      'while x do do  repeat print(1) until c break  end print(9) end\n'],
    ['while x do do do if c then if c then end end break end end print(9) end\n',
      'while x do do  if c then if c then end end break  end print(9) end\n'],
  ]) {
    assert.ok(parses(src), src);
    assert.strictEqual(c(src), want, src);
    assert.ok(parses(want), want);
  }
  // every shape the pass does change still parses - this is the gate's own question, asked here
  for (const src of refused.concat(['while x do if nil then print(0) else do continue end end if c then print(9) end end\n',
    'for i=1,3 do repeat if nil then print(0) else do continue end end return 2 until 1 end\n'])) {
    assert.ok(parses(c(src)), src);
    assert.ok(parses(require('../src/luafmt').format(src)), src);
  }
  // `continue` is not a reserved word: Luau reads it as a name wherever the next token can only
  // mean an assignment target or a call, and a tail rule that guessed wrong would cost every file
  // using it its whole structural pass.
  for (const use of ['continue = 2', 'continue(2)', 'continue "s"', 'continue{1}', 'continue:f()',
    'continue[1] = 2', 'continue, b = 2, 3', 'continue += 1', 'continue.x = 2']) {
    const src = `for i=1,2 do ${use} end\n`;
    assert.ok(parses(src), src);
    assert.strictEqual(c(src), src, src);
    // and the same name use next to a splice that has to keep happening
    const withSplice = `while x do if true then print(1) end for i=1,3 do ${use} end end\n`;
    assert.strictEqual(c(withSplice), `while x do  print(1)  for i=1,3 do ${use} end end\n`, withSplice);
  }
});

t('a splice the precise tier refuses still leaves its neighbour unwrapped by the strict rerun', () => {
  // #162 runs the precise tier first and only re-runs with `strict` when the produced text breaks
  // the tail rule, so a precise-tier refusal that no shape exercises is invisible in the delivered
  // bytes: remove the refusal, the precise tier splices, that text breaks the rule, and the strict
  // tier - which never had the refusal to lose - refuses everything and the file falls back whole.
  // What separates the two is a refused wrapper NEXT TO a wrapper whose own jump only counts under
  // `strict` (it sits at depth > 0, inside a block this pass also unwraps): there the precise text
  // is valid, no rerun happens, and losing a refusal costs the neighbour its unwrap and the file
  // every cleanup pass. Each pair below is the delivered text of that situation.
  for (const [src, want] of [
    // `if true then return 1 end` cannot go (the `return` would end up in front of `print(3)`),
    // while the nested `do do return 9 end end` can: its jump lifts out of the inner `do`.
    ['local function f() if true then return 1 end do do return 9 end end print(3) end\n',
      'local function f() if true then return 1 end do  return 9  end print(3) end\n'],
    ['local function f() if false then print(0) else return 1 end do do print(2) end end print(3) end\n',
      'local function f() if false then print(0) else return 1 end   print(2)   print(3) end\n'],
    // the `repeat` opener and its `until` closer: without either depth count the `return` after
    // `until true` reads as nested, so the outer `do` would be kept wrapped
    ['local function f() do repeat x = 1 until true return 2 end do do return 9 end print(1) end print(3) end\n',
      'local function f() do repeat x = 1 until true return 2 end  do return 9 end print(1)  print(3) end\n'],
    ['while x do if nil then print(1) else do break end end do do break end end print(9) end\n',
      'while x do if nil then print(1) else  break  end do  break  end print(9) end\n'],
    // the same four shapes with Luau's `continue` as the jump
    ['while x do if true then continue end do do print(3) end end print(4) end\n',
      'while x do if true then continue end   print(3)   print(4) end\n'],
    ['while x do do do continue end end print(3) end\n',
      'while x do do  continue  end print(3) end\n'],
    ['while x do if nil then print(1) else continue end do do print(2) end end print(3) end\n',
      'while x do if nil then print(1) else continue end   print(2)   print(3) end\n'],
    ['while x do if true then continue end do do continue end end print(3) end\n',
      'while x do if true then continue end do  continue  end print(3) end\n'],
    // a name that is NOT a jump (`print(continue)`) must not veto the block around it, or every
    // script that mentions the word loses the pass
    ['while x do do do print(continue) end end do do continue end print(1) end end\n',
      'while x do   print(continue)    do continue end print(1)  end\n'],
    ['while x do do do continue end end do do continue end print(1) end print(3) end\n',
      'while x do do  continue  end do do continue end print(1) end print(3) end\n'],
  ]) {
    assert.ok(parses(src), src);
    const got = structuralPass(src).text;
    assert.strictEqual(got, want, src);
    assert.notStrictEqual(got, src, src); // the neighbour's unwrap is what is at stake
    assert.ok(parses(got), got);
  }
});

t('a local in a dead else branch does not escape its block', () => {
  // #163. `if false then X else Y end` puts Y into the block around the `if`, so a `local` in Y
  // outlives the branch: `local a = 1 print(a) if false then x else local a = 2 print(a) end
  // print(a)` prints 1, 2, 1 and the splice printed 1, 2, 2. Both texts parse as Luau, so the parse
  // gate cannot see this one at all - only this rule can, and the then-branch has had it all along.
  for (const src of [
    'local a = 1 print(a) if false then print(0) else local a = 2 print(a) end print(a)\n',
    'local a = 1 print(a) if nil then print(0) else local a = 2 print(a) end print(a)\n',
    'local a = 1 if false then print(0) else local b = 2 print(b) end print(a)\n',
    'if false then print(0) else local a = 1 print(a) end\n',
    'local a = 1 if false then print(0) else local continue = 2 print(continue) end print(a)\n',
    'local t = {} if false then print(0) else local a = 1 t.a = a end print(t.a)\n',
  ]) {
    assert.strictEqual(c(src), src, src);
    assert.ok(parses(src), src);
  }
  // a branch that declares nothing still goes, and so does the `local` inside a block that stays
  assert.strictEqual(c('if false then print(0) else print(1) end\n'), ' print(1) \n');
  assert.strictEqual(c('local a = 1 if false then print(0) else print(2) end print(a)\n'),
    'local a = 1  print(2)  print(a)\n');
  // the dead branch being deleted outright (no else) leaks nothing
  assert.strictEqual(c('local a = 1 if false then local b = 2 print(b) end print(a)\n'),
    'local a = 1  print(a)\n');
});

console.log(n + ' tests passed');

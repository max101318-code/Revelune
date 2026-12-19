'use strict';
// src/luaxen.js - static recovery for the LuaXen AST shell (vendored obfuscator [11],
// decompiler-tools/3-obfuscators/LuaXen). The shell hides every constant behind a one-use
// metatable proxy: `setmetatable({},{["__mul"]=function(_,a) … end})*{A,B,C}`. Nothing runs here;
// the fold is arithmetic on numbers that are already in the file, and anything this pass cannot
// prove is left exactly as it was and counted in `refused`.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const lx = require('../src/luaxen');
const { fingerprint } = require('../src/fingerprint');

let n = 0; const failed = [];
// fail-soft: one red case must not hide the `ok <name>` lines after it (see verify.test.js)
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { failed.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

// ---- build a script in the shape the real generator emits ------------------------------
// A proxy for the value V: pick x and y, solve for z. Same arithmetic the file itself carries.
const numProxy = (V, op = '*', key = '__mul') => {
  const x = 30000 + ((V * 7) % 9000), y = 1000 + ((V * 13) % 9000);
  const z = V - (x * x - y * y);
  const quoted = [x, y, z].map((v) => (v < 0 ? `-${-v}` : `${v}`));
  return `setmetatable({},{["${key}"]=function(_,a)local x,y,z=a[1],a[2],a[3]return x*x-y*y+z end})${op}{${quoted.join(',')}}`;
};
const strProxy = (s, op = '..', key = '__concat') => {
  const rows = [...Buffer.from(s, 'latin1')].map((ch) => numProxy(ch, op, key).match(/\{(-?\d+),(-?\d+),(-?\d+)\}/));
  return `setmetatable({},{${key}=function(_,a)local str=""local i=1 while a[i]do local x,y,z=a[i][1],a[i][2],a[i][3]str=str..str.char(x*x-y*y+z)i=i+1 end return str end})${op}{${rows.map((m) => `{${m[1]},${m[2]},${m[3]}}`).join(',')}}`;
};
const SM = (a, b, ret) => `local state=${a} while 0.51234 do if state==${a} then state=${b} return ${ret} end end`;
const fixture = (body) => `local function add(a,b)${SM(3265764, 1009312, 'a+b')} end\n${body}\n`;
const TARGET = 12345;
const probe = fixture(`local s = ${numProxy(TARGET)}\nlocal t = {10, 20}\nfor i = 1, #t do s = s + add(t[i], i) end\nprint(${strProxy('sum=')} .. tostring(s))\n`);

t('a LuaXen artifact routes to the static pass, by the signature table alone', () => {
  const f = fingerprint(probe);
  assert.strictEqual(f.staticDecoder, 'luaxen', JSON.stringify({ family: f.family, sd: f.staticDecoder }));
  assert.ok(f.known, 'the table names this brand, so plan 2 must not call it an unknown obfuscator');
});
t('numeric proxy folds to the value the file computes', () => {
  const r = lx.decode(probe);
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes(`local s = ${TARGET}`), r.text.slice(0, 400));
  assert.strictEqual(r.stats.refused, 0);
});
t('string proxy folds to the literal, escapes included', () => {
  const r = lx.decode(fixture(`print(${strProxy('a"b\\c\td')})`));
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('print("a\\"b\\\\c\\td")'), JSON.stringify(r.text.split('\n')[1]));
});
// A bare number is not a *prefix expression*, and `0for` is not even a number: the fold keeps the
// parentheses where the proxy was the callee, and puts a space between a folded number and a word
// that ran straight into it. Both were measured as real regressions on the first draft.
t('a proxy that is the callee, a field base or an index keeps parentheses', () => {
  // A bare string literal is not a *prefix expression* in Lua: `"x"("a")`, `"x".field` and `"x"[1]`
  // are parse errors, while `("x").field` is what the file meant. So the parentheses the proxy site
  // did not already have have to be written back.
  const src = fixture([
    `local a = ${strProxy('hi')}("arg")`,
    `local b = ${strProxy('hi')}.field`,
    `local c = ${strProxy('hi')}[1]`,
    `local d = ${strProxy('hi')} .. " more"`,
  ].join('\n') + '\n');
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('("hi")("arg")'), r.text);
  assert.ok(r.text.includes('("hi").field'), r.text);
  assert.ok(r.text.includes('("hi")[1]'), r.text);
  assert.ok(r.text.includes('"hi" .. " more"'), 'concat keeps the value position, so no parentheses: ' + r.text);
  assert.strictEqual(r.stats.refused, 0);
});
t('a folded number is not glued to the keyword after it', () => {
  const r = lx.decode(`local s = ${numProxy(0)}for i=1,2 do end\n` + SM(1, 2, '1'));
  assert.ok(r.ok, r.reason);
  assert.ok(/local s = 0 for i=1,2 do end/.test(r.text), JSON.stringify(r.text));
});
// The refusal half of the contract: a body this pass cannot prove has to stay in the text and show
// up in `refused`, because rewriting it would change what the program computes.
// A loop whose last block falls through cannot be straightened (in the shell it loops forever), so
// these fixtures keep the state machine un-liftable and the proxy test measures only the proxy.
const SMFALL = (a, b, body) => `local state=${a} while 0.51234 do if state==${a} then state=${b} ${body} end end`;
const fixtureNoLift = (body) => `local function add(a,b)${SMFALL(3265764, 1009312, 'print(a)')} end\n${body}\n`;
t('a proxy whose operand is computed at run time is left alone', () => {
  const src = fixtureNoLift(`local s = setmetatable({},{["__mul"]=function(_,a)local x,y,z=a[1],a[2],a[3]return x*x-y*y+z end})*{A,B,C}\n`);
  const r = lx.decode(src);
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
  assert.ok(src.includes('*{A,B,C}'), 'the unproved proxy is still in the text the caller keeps');
});
t('a proxy body that is not one of the two shapes is left alone', () => {
  const src = fixtureNoLift(`local s = setmetatable({},{["__mul"]=function(_,a)local x=a[1]return x+getfenv().secret end})*{1,2,3}\n`);
  const r = lx.decode(src);
  assert.strictEqual(r.ok, false, 'nothing provable was folded');
  assert.ok(src.includes('getfenv().secret'), r.reason);
});
// The evaluator only ever sees numbers, `#` of a literal and the variables the proxy bound itself,
// so a file cannot hand this pass an expression to run. Lua 5.1 semantics are what the folded text
// has to match: `%` follows the divisor, `^` is float power.
t('the evaluator uses Lua arithmetic, not JavaScript arithmetic', () => {
  // A refusal is two-stage and both stages are pinned here: the lexer only accepts numbers, string
  // literals and operators (so a call or an index never even reaches the evaluator), and the
  // evaluator only accepts names the caller handed in.
  const ev = (expr, vars) => { const tk = lx.lex(expr); return tk === null ? null : lx.evalExpr(tk, vars); };
  assert.strictEqual(ev('-7%3', {}).v, 2, 'Lua floors the modulus');
  assert.strictEqual(ev('2^10', {}).v, 1024);
  assert.strictEqual(ev('x*x-y*y+z', { x: 30001, y: 1001, z: TARGET - (30001 * 30001 - 1001 * 1001) }).v, TARGET);
  assert.strictEqual(ev('#"abc"', {}).v, 3);
  assert.strictEqual(ev('math.floor(1.5)', {}), null, 'a call the file wrote is a refusal, not an evaluation');
  assert.strictEqual(ev('pool[1]', {}), null, 'an index is a refusal too');
  assert.strictEqual(ev('unknown', {}), null, 'and so is a name the proxy did not bind');
});
t('an ordinary script is not called LuaXen and folds nothing', () => {
  const plain = 'local state = 1 if state == 1 then print("hi") end\n';
  assert.strictEqual(lx.matches(plain), false);
  assert.strictEqual(fingerprint(plain).staticDecoder, null);
  assert.strictEqual(lx.decode(plain).ok, false);
});
t('what the pass hands back is Lua Luau can read', () => {
  const v = require('../src/verify');
  const c = v.check(lx.decode(probe).text, 'latin1');
  if (c.ok === null) return; // no bin/luau-ast on this machine: nothing to ask
  assert.ok(c.ok, c.error);
});

// ---- the arithmetic the shell writes in plain view -------------------------------------
// Not every number in a LuaXen file hides behind a proxy: the table items and the `for` bounds are
// written as `1715319154%59972`. The two values below are the generator's own (measured: this is the
// `10` and the `5` the source carried, and the restored script printed byte-identical output under
// the vendored Lua 5.1), so a fold that lands on anything else is a wrong answer, not a refusal.
t('a plain-view constant run is folded to the number the file computes', () => {
  const src = `local t={1715319154%59972,1766698580%28710}local out={}for i=111951361%2580,2229895477%44516 do out[i]=i end\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.ok(r.text.includes('local t={10,20}'), r.text);
  assert.ok(/for i=1,5 do/.test(r.text), r.text);
  assert.strictEqual(r.stats.consts, 4, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.refused, 0);
});
t('precedence and floor semantics survive the fold', () => {
  const r = lx.decode('local a=1+2*3 local b=100//8 local c=5-12%7 local d=1+#"abcd" local e=(4+1)*2\n');
  assert.ok(r.ok, r.reason);
  // `(4+1)` keeps its own parentheses: only the run inside them is folded, so 10 stays 10
  assert.ok(/local a=7 local b=12 local c=0 local d=5 local e=\(5\)\*2/.test(r.text), r.text);
});
// Every one of these is a case where rewriting would change what the program computes: `- 1+2` and
// `^` bind differently than the run alone, `/` makes a float out of integers in Lua 5.3+, a value
// past 2^53 is a *different integer* in the two dialects, and a name or a string is not arithmetic
// this pass can see at all. One file, nothing folded.
t('a constant run this pass cannot prove is left exactly as it was', () => {
  const src = [
    'local a = b - 1+2', 'local c = 2^1+2', 'local d = 7/2', 'local e = 1.5+1',
    'local f = 9007199254740993+1', 'local g = "x" .. 1+2', 'local h = n+1',
    'local s = "1+2"', '-- 1+2',
  ].join('\n') + '\n';
  const r = lx.decode(src);
  assert.strictEqual(r.ok, false, 'nothing here is provable: ' + JSON.stringify(r.stats));
});

// Each one pins a single boundary of the fold on its own file, so a guard that stops working shows
// up here instead of hiding behind another refusal in the same script.
t('a run cut off at the end of the file is refused, not a crash', () => {
  const r = lx.decode('local q = 1+\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
});
t('a run followed by an operator that binds tighter is refused', () => {
  // `1+2^3` is 9 in Lua. The run stops before `^`, and writing `3^3` would hand back 27.
  const r = lx.decode('local v = 1+2^3\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
});
t('a number run straight before `..` is refused', () => {
  // Lua's scanner reads `2..` as a malformed number, so `3 .. "x"` written back from `1+2 .. "x"`
  // is not even the same token stream.
  const r = lx.decode('local u = 1+2 .. "x"\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
});
t('an integer past 2^53 is not written back even when both evaluators agree', () => {
  // emitNumber prints a value this big as `9007199254740994.0`, a *float* in Lua 5.3+ where the
  // file computed an integer - a subtype change this pass has no right to make.
  const r = lx.decode('local m = 4503599627370497*2\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
});
t('a run whose two evaluators disagree is refused', () => {
  // doubles: 9007199254740993 lands on ...992, so the sum is 0; Lua 5.3 integers: 1. The exact path
  // is what keeps the wrong answer out of the file.
  const r = lx.decode('local z = 9007199254740993+1-9007199254740993\n');
  assert.strictEqual(r.ok, false, JSON.stringify(r.stats));
});

// The delivery line ends with `N left untouched`, so the count has to be real: a file where one
// thing folded and one thing did not must report exactly that, in both counters.
t('a refusal is still counted in a file where something else folded', () => {
  // the counted kind of refusal is the one where a run was read but its value could not be proved
  // (`4503599627370497*2` is past 2^53); a run touching `^` is never a candidate, so it is left
  // silently - see the discriminating tests above for that half.
  const r = lx.decode('local a = 1+2\nlocal m = 4503599627370497*2\n');
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.consts, 1, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.refused, 1, JSON.stringify(r.stats));
});
// A float is not integer arithmetic this pass reads at all, so it must not reach the candidate list
// and be counted there - `left untouched` is for the runs the pass actually looked at.
t('a float run is not a candidate, so it is not counted as a refusal', () => {
  const r = lx.decode('local a = 1+2\nlocal e = 1.5+1\n');
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.consts, 1, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.refused, 0, JSON.stringify(r.stats));
});
t('a refused loop is counted next to one that was unwrapped', () => {
  const src = `local function f(a)${SM(10, 20, '1')} end\nlocal function g(a)${SMFALL(30, 40, 'print(a)')} end\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.refused, 1, JSON.stringify(r.stats));
});

// ---- the flattened control flow --------------------------------------------------------
const SM2 = (a, b, c, body1, body2) => `local state=${a} while 0.51234 do if state==${a} then state=${b} ${body1} end if state==${b} then state=${c} ${body2} end end`;
t('a provably linear state chain becomes straight-line code', () => {
  const r = lx.decode(`local function add(a,b)${SM(3265764, 1009312, 'a+b')} end print(add(1,2))\n`);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  assert.ok(/local function add\(a,b\)\s*return a\+b end/.test(r.text), r.text);
  assert.ok(!/local state=/.test(r.text) && !/while 0\.51234/.test(r.text), r.text);
});
t('a three-block chain is unwrapped in order', () => {
  const src = `local function f(a)${SM2(10, 20, 30, 'local x = a + 1 print(x)', 'return 1')} end\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  assert.ok(/do local x = a \+ 1 print\(x\) end;\s*return 1/.test(r.text.replace(/\s+/g, ' ')), r.text);
});
// Every state block of the loop is an `if ... then` scope of its own, so the straight-line
// replacement gives every block a `do ... end` of its own. A `local` from one block must not be
// visible to the next block or to the code that followed the loop - joining the bodies bare would
// silently rebind those reads (the same class as #163, where a spliced dead branch let a local
// escape its block).
t('a local declared inside a state block stays inside it', () => {
  const src = `local function f(a)local x=5 local state=10 while 0.51234 do if state==10 then state=20 local x=99 end if state==20 then return x end end end print(f(1))\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  const flat = r.text.replace(/\s+/g, ' ');
  assert.ok(/do local x=99 end;\s*return x/.test(flat), flat);
  assert.ok(!/local x=99 return x/.test(flat), flat);
});
t('an if/else whose both arms return counts as an exit', () => {
  const src = `local function f(a)${SM(10, 20, 'if a==1 then return 1 else return 2 end')} end\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
});
// The generator does not write sibling blocks for a chain longer than one state - it nests the
// next link in the else arm, which is the shape every real artifact of this build carries. Read
// through the arm and the two forms compute the same thing, so both get unwrapped.
const SMELSE = (a, b, body1, body2) =>
  `local state=${a} while 0.51234 do if state==${a} then state=${b} ${body1} `
  + `else if state==${b} then ${body2} end end end`;
t('the else-chained chain the generator writes is unwrapped too', () => {
  const src = `local function fib(n)${SMELSE(2712916, 1527216, 'if n<2 then return n end', 'return fib(n-1)+fib(n-2)')} end\n`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  assert.strictEqual(r.stats.refused, 0, JSON.stringify(r.stats));
  assert.ok(!/local state=/.test(r.text) && !/while 0\.51234/.test(r.text), r.text);
  assert.ok(/if n<2 then return n end;\s*return fib\(n-1\)\+fib\(n-2\)/.test(r.text.replace(/\s+/g, ' ')), r.text);
  const v = require('../src/verify');
  const c = v.check(r.text, 'latin1');
  if (c.ok !== null) assert.ok(c.ok, c.error);
});
t('a chain nested two else arms deep is unwrapped in order', () => {
  const src = `local function g(a)local state=10 while 0.51234 do if state==10 then state=20 local x=a+1 print(x) `
    + `else if state==20 then state=30 local y=7 print(y) else if state==30 then return 1 end end end end end\nprint(g(1))`;
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.loops, 1, JSON.stringify(r.stats));
  assert.ok(/do local x=a\+1 print\(x\) end;\s*do local y=7 print\(y\) end;\s*return 1/
    .test(r.text.replace(/\s+/g, ' ')), r.text);
  const v = require('../src/verify');
  const c = v.check(r.text, 'latin1');
  if (c.ok !== null) assert.ok(c.ok, c.error);
});
// A chain whose last block ends in a bare `return` left the whole function from inside the loop, so
// whatever followed the loop was dead code. Inlined, that `return` does not stop the block: it takes
// the next statement as its own value (measured with bin/luau.exe - scratch/p343_lx_adversarial.log:
// the lifted file printed 5 where the original printed nothing) or the parser rejects the whole file
// (`Expected <eof>, got 'return'`). So the loop may only be unwrapped when it is the last statement
// of its own block. The three positive shapes below pin that the guard does not over-refuse.
t('a chain that returns is unwrapped only when nothing follows the loop', () => {
  const v = require('../src/verify');
  const head = `local p = ${numProxy(7)}\nlocal function f() local state=10 while 0.51234 do if state==10 then state=20 print(1) return end end`;
  const mk = (tail) => `${head}${tail} end\n`;
  const check = (r, label) => { const c = v.check(r.text, 'latin1'); if (c.ok !== null) assert.ok(c.ok, `${label}: ${c.error}`); };
  for (const [label, tail, wantLoops] of [
    ['a statement after it', ' print(99)', 0],
    // the chain that must not move is still refused even though the one after it is foldable
    ['a second chain after it', ' local state2=9 while 0.51234 do if state2==9 then return 2 end end', 1],
  ]) {
    const src = mk(tail);
    const pre = v.check(src, 'latin1');
    if (pre.ok !== null) assert.ok(pre.ok, `${label}: the fixture itself must parse: ${pre.error}`);
    const r = lx.decode(src);
    assert.ok(r.ok, `${label}: ${r.reason}`);
    assert.strictEqual(r.stats.loops, wantLoops, `${label}: ${JSON.stringify(r.stats)}`);
    assert.strictEqual(r.stats.refused, 1, `${label}: ${JSON.stringify(r.stats)}`);
    assert.ok(/local state=10 while 0\.51234 do/.test(r.text), `${label}: the returning chain must stay in the text`);
    assert.ok(!/return print\(99\)/.test(r.text), `${label}: a return must never swallow the next call`);
    assert.ok(!/return local state=10/.test(r.text), `${label}: a return must never be followed by a statement`);
    check(r, label);
  }
  for (const [label, tail] of [['nothing after it', '\n'], ['a comment after it', ' -- trailing\n'], ['a semicolon after it', ' ;']]) {
    const src = mk(tail);
    const pre = v.check(src, 'latin1');
    if (pre.ok !== null) assert.ok(pre.ok, `${label}: the fixture itself must parse: ${pre.error}`);
    const r = lx.decode(src);
    assert.ok(r.ok, `${label}: ${r.reason}`);
    assert.strictEqual(r.stats.loops, 1, `${label}: ${JSON.stringify(r.stats)}`);
    check(r, label);
  }
});
// The refusal half again: each of these shapes would make the straight-line version do something
// the loop does not (fall out of a loop that never ends, take a branch twice, read a counter that
// is still live outside the loop, or leave a loop the source jumped out of).
t('a state chain that is not provably linear keeps its loop', () => {
  const cases = [
    ['falls through', `local function f(a)${SMFALL(10, 20, 'print(a)')} end\n`],
    ['branches', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 return 1 end if state==10 then return 2 end end end\n`],
    ['reads the counter late', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(state) return 1 end end end\n`],
    ['counter live outside', `local function f(a)local state=10 while 0.51234 do if state==10 then return 1 end end print(state) end\n`],
    // the same hazard without a bare `return`, so it is refused by the live-counter rule and not by
    // #307: a chain that exits through `if ... then return else return end` may be followed by
    // statements. Dropping the loop would also drop its `local state=10` head, leaving the tail
    // reading a name that no longer exists (measured: `local function f(a)if a then return 1 else
    // return 2 end print(state) end`) - see scratch/p347_g16_diff.js.
    ['counter live outside an if/else-return chain', `local function f(a)local state=10 while 0.51234 do if state==10 then if a then return 1 else return 2 end end end print(state) end\n`],
    ['breaks out', `local function f(a)local state=10 while 0.51234 do if state==10 then break end end end\n`],
    // `break` in the middle of a chain that is otherwise liftable: the walk and the exit proof both
    // pass, so only the "no break/goto in the body" rule keeps the loop - and a `break` written into
    // straight-line code is not even Lua.
    ['breaks out mid-chain', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 if a then break end end if state==20 then return 1 end end end\n`],
    // the second block compares 30 but the first only ever sets 20: the loop never reaches it, while
    // straight-line code would run it once
    ['jumps to a state nobody set', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print("A") end if state==30 then return 1 end end end\n`],
    // plain statements after the terminal block run on every pass of the loop but would be dropped
    // whole by the rewrite
    ['statements after the terminal block', `local function f(a)local state=10 while 0.51234 do if state==10 then return 1 end print("side") end end\n`],
    ['revisits a state', `local function f()local state=10 while 1 do if state==10 then state=20 local a=1 end if state==20 then state=10 end if state==10 then return a end end end\n`],
    // the exit proof reads the *last* block: an `if` with no `else`, statements after the `end`, or an
    // `elseif` in the chain all let control come back to the bottom of the loop
    ['last block: if with no else', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) end if state==20 then if a==1 then return 2 end end end\n`],
    ['last block: statements after the if/else', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) end if state==20 then if a==1 then return 2 else return 3 end print(a) end end\n`],
    ['last block: elseif in the chain', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) end if state==20 then if a==1 then return 2 elseif a==2 then return 3 else return 4 end end end\n`],
    ['zero condition', `local function f(a)local state=10 while 0 do if state==10 then return 1 end end end\n`],
    ['elseif tail', `local function f(a)${SM(10, 20, 'if a==1 then return 1 elseif a==2 then return 2 end')} end\n`],
    // the else arm is only a chain link when it is nothing but the next block: an arm that runs
    // statements of its own, or a nested block with statements after it, would be dropped
    ['else arm is not the next block', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) else print("other") end end end\n`],
    ['statements after the nested block', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) else if state==20 then return 1 end print("side") end end end\n`],
    ['else chain that never left the first state', `local function f(a)local state=10 while 0.51234 do if state==10 then print(a) else if state==20 then return 1 end end end end\n`],
    // `elseif` is an arm too, and the walk may not read the counter comparison out of it
    ['elseif instead of else', `local function f(a)local state=10 while 0.51234 do if state==10 then state=20 print(a) elseif state==20 then return 1 end end end\n`],
  ];
  for (const [name, src] of cases) {
    const r = lx.decode(src);
    assert.strictEqual(r.ok, false, `${name}: nothing was provable, got ${JSON.stringify(r.stats)}`);
    assert.ok(/while/.test(src), name);
  }
});
t('the unwrapped text is still Lua Luau can read', () => {
  const v = require('../src/verify');
  const c = v.check(lx.decode(`local function add(a,b)${SM(3265764, 1009312, 'a+b')} end print(add(1,2))\n`).text, 'latin1');
  if (c.ok === null) return;
  assert.ok(c.ok, c.error);
});
// The whole point of the pass, measured on one artifact: the generator's proxies, its plain-view
// arithmetic and its flattened control flow all come off, and what is left is the script.
t('a full LuaXen artifact comes back as the script it was', () => {
  const src = fixture([
    `local t = {${numProxy(10)}, ${numProxy(20)}}`,
    `local s = 0`,
    `for i = 1, 2 do s = s + add(t[i], i) end`,
    `print(${strProxy('sum=')} .. tostring(s))`,
  ].join('\n') + '\n');
  const r = lx.decode(src);
  assert.ok(r.ok, r.reason);
  assert.strictEqual(r.stats.refused, 0, JSON.stringify(r.stats));
  assert.ok(!/setmetatable/.test(r.text), 'no proxy may survive a run with nothing refused');
  assert.ok(!/local state=/.test(r.text), 'no state machine may survive either');
  assert.ok(/local t = \{10, 20/.test(r.text), r.text);
});
// The delivery-side claim has to follow what the pass did: the old header asserted the state machine
// was still in the file even after every loop in it had been unwrapped.
t('the pass line and the header note follow the stats', () => {
  const { t: tr, setLang } = require('../src/i18n');
  const stats = { numbers: 1, strings: 1, consts: 2, loops: 3, refused: 0 };
  setLang('en');
  assert.ok(/3 flat state loop\(s\) unwrapped/.test(tr('luaxenPass', stats)), tr('luaxenPass', stats));
  assert.ok(!/still in every function/.test(tr('hdrNoteLuaxen', stats)), tr('hdrNoteLuaxen', stats));
  assert.ok(/still in every function/.test(tr('hdrNoteLuaxen', { ...stats, loops: 0 })));
  setLang('zh');
  assert.ok(/3 個壓平的狀態迴圈/.test(tr('luaxenPass', stats)), tr('luaxenPass', stats));
  assert.ok(!/壓平的控制流本身還在每個函式裡/.test(tr('hdrNoteLuaxen', stats)), tr('hdrNoteLuaxen', stats));
  assert.ok(/壓平的控制流本身還在每個函式裡/.test(tr('hdrNoteLuaxen', { ...stats, loops: 0 })));
  setLang('zh');
});

// ---- the wiring between the signature table and the pass registry ----------------------
// src/static.js's BY_BRAND is a list of pass ids for brands the table already names; it identifies
// nothing. Two failures are pinned here: a registered brand the table cannot name (the router would
// then credit a protector the file never wrote, which is exactly what #250 was about), and a lookup
// that walks the JavaScript object's own prototype instead of the table (a file whose brand string
// is `constructor` would otherwise get a function back and be treated as a pass id).
t('a brand only reaches the static route if the signature table entitles it', () => {
  const SIG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'signatures.json'), 'utf8'));
  const staticPass = require('../src/static');
  const named = new Set(Object.entries(SIG.signatures)
    .filter(([brand]) => !brand.startsWith('_'))
    .flatMap(([brand, rules]) => rules.filter((r) => r.name === true).map(() => brand)));
  assert.ok(named.has('luaxen'), 'luaxen writes no banner, so its shape row still carries `name: true`');
  for (const brand of Object.keys(SIG.signatures)) {
    const pass = staticPass.passForBrand(brand);
    if (pass === null) continue;
    assert.ok(named.has(brand), `${brand} has a static pass but no row entitled to name it`);
    assert.strictEqual(pass, brand);
  }
  assert.strictEqual(staticPass.passForBrand('luaxen'), 'luaxen');
  assert.strictEqual(staticPass.passForBrand('zero_obf'), null, 'ZERO is folded by the decoder the table names, not by a shape row');
  assert.strictEqual(staticPass.passForBrand('constructor'), null);
  assert.strictEqual(staticPass.passForBrand(undefined), null);
});

// ---- end to end through the CLI -------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lxr_'));
const runCli = (file, extra = []) => spawnSync(process.execPath,
  [path.join(__dirname, '..', 'deobx.js'), file, '--lang', 'en', ...extra],
  { encoding: 'utf8', timeout: 180000 });
t('CLI: a LuaXen artifact is delivered as PARTIALLY_RESOLVED with its literals in the text', () => {
  const f = path.join(tmp, 'lx.lua'); fs.writeFileSync(f, probe, 'latin1');
  const r = runCli(f);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.ok(/static recovery pass: luaxen/.test(r.stdout), r.stdout);
  assert.ok(/LuaXen shell lifted: 1 numeric proxy\(ies\) and 1 string proxy\(ies\).*1 flat state loop\(s\) unwrapped/.test(r.stdout.replace(/\n/g, ' ')), r.stdout);
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'lx.out.lua'), 'utf8');
  assert.ok(out.startsWith('-- Devirtualization status: PARTIALLY_RESOLVED'), out.slice(0, 200));
  assert.ok(out.includes(`local s = ${TARGET}`), out.slice(0, 600));
  assert.ok(out.includes('print("sum=" .. tostring(s))'), out);
  // the note has to follow the stats too: the loops were unwrapped, so the file must not still
  // claim the flat control flow is in every function
  assert.ok(/1 flat state loop\(s\) were provably linear/.test(out), out.slice(0, 900));
  assert.ok(!/still in every function/.test(out), out.slice(0, 900));
  assert.ok(!/setmetatable\(\{\},\{\[?"?__/.test(out), 'the folded file must not still carry the proxies');
});
// The no-execution promise, tested from the other side: when the pass refuses, this route must NOT
// fall through to the sandbox. A file the table names but the pass cannot fold is delivered as the
// input it was, which is what it was before the pass existed.
t('CLI: a LuaXen file the pass cannot fold is passed through, not executed', () => {
  const f = path.join(tmp, 'un.lua');
  fs.writeFileSync(f, fixtureNoLift(`local s = setmetatable({},{["__mul"]=function(_,a)local x,y,z=a[1],a[2],a[3]return x*x-y*y+z end})*{A,B,C}\n`), 'latin1');
  const r = runCli(f);
  assert.ok(/static pass did not apply/.test(r.stdout), r.stdout);
  assert.ok(/nothing else for that shell: the script is NOT run/.test(r.stdout), r.stdout);
  assert.ok(!/behaviour trace/.test(r.stdout), r.stdout);
  const out = fs.readFileSync(path.join(tmp, 'deob_output', 'un.out.lua'), 'utf8');
  // the layout step may re-wrap it, but the proxy itself has to survive untouched: a fold this pass
  // cannot prove must never be guessed at
  assert.ok(/\*\s*\{\s*A,\s*B,\s*C\s*\}/.test(out), out.slice(-400));
  assert.ok(out.includes('-- Devirtualization status: UNRESOLVED'), out.slice(0, 200));
});
console.log(n + ' tests passed');
if (failed.length) { console.log(`${failed.length} FAILED: ${failed.join(', ')}`); process.exitCode = 1; }

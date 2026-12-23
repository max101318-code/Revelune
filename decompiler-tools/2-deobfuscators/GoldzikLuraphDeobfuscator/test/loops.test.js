'use strict';
// Counting loops become `for i = a, b do` only where the counter is nothing else than that.
const { decompile } = require('../lib/dec');
const { improve } = require('../lib/dec/idioms');
const printer = require('../lib/lang/printer');
const { compile } = require('./minicompiler');
const { E, S, T } = require('../lib/ir/ir');
const { runSource, same, firstDifference, Suite } = require('./harness');

const suite = new Suite('loops');
const squeeze = text => text.replace(/\s+/g, ' ');

/** The program behaves the same after the way through the test compiler, and its text has every part (none of those behind '!'). */
const checkWith = style => (label, source, ...parts) => {
  suite.test(label, () => {
    const expected = runSource(source);
    for (let seed = 1; seed <= 8; seed++) {
      const text = printer.print(decompile(compile(source, { seed, style }), { dialect: 'luau' }), { dialect: 'luau' }), got = runSource(text);
      if (!same(expected, got)) throw new Error(`seed ${seed}: ${firstDifference(expected, got)}\n${text}`);
      for (const part of parts) {
        const isWanted = part[0] !== '!';
        if (squeeze(text).includes(isWanted ? part : part.slice(1)) !== isWanted) throw new Error(`seed ${seed}: ${isWanted ? 'missing' : 'unexpected'}: ${part}\n${text}`);
      }
    }
  });
};
const check = checkWith({});

check('a counter that a loop behind break goes on with', `
  local function scan(t, n)
    local i = 1
    while i <= n do
      if t[i] == "x" then
        local from = i
        while true do
          i = i + 1
          if i > n then return from, i end
          if t[i] == "y" then i = i + 2 from = i end
        end
      end
      i = i + 1
    end
    return "none", n
  end
  print(scan({ 1, 2, "x", 3, "y", 4, 5, 6 }, 8))
  print(scan({ 1, 2, 3 }, 3))
  print(scan({ "x" }, 1))`,
'!for ');

check('a counter that is only read behind break', `
  local function find(t, n)
    local i = 1
    while i <= n do
      if t[i] == "x" then
        print("at", i)
        return i * 2
      end
      i = i + 1
    end
    return 0
  end
  print(find({ 1, 2, "x", 3 }, 4), find({}, 0), find({ 1 }, 1))`);

check('a counter that is set again behind break', `
  local function count(t, n)
    local total = 0
    for i = 1, n do
      if t[i] == "x" then
        local j = i
        repeat j = j + 1 total = total + j until j > n or t[j] == "x"
        return total, j
      end
      total = total + 1
    end
    return total
  end
  print(count({ 1, "x", 2, 3 }, 4), count({}, 0), count({ 1, 2 }, 2))`);

// Lua 5.4 ends a loop behind the largest integer: the counter is compared with the value it had before the step as well
const WRAPPING = `
  local function list(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
    for i = #parts, 1, -2 do
      if parts[i] == "x" then break end
      parts[#parts + 1] = parts[i]
    end
    return table.concat(parts, ",")
  end
  print(list("a", "b", "c"), list(), list("x", 1, 2))`;
checkWith({ numfor: 'wrapping' })('a counter that must not wrap around', WRAPPING, ' = 1, v3 do');

suite.test('a test of the wrapped counter that leads somewhere else', () => {
  const program = compile(WRAPPING, { seed: 1, style: { numfor: 'wrapping' } }), found = [];
  const written = () => printer.print(decompile(program, { dialect: 'luau' }), { dialect: 'luau' });
  const loops = written();
  if (!loops.includes(', 1, -2 do') || /while |repeat|>=/.test(loops)) throw new Error(loops);
  for (const f of Object.values(program.fns)) {
    for (const { term } of Object.values(f.blocks)) if (term.t === 'if' && term.c.l.t === 'var' && /^old/.test(term.c.l.n)) found.push({ f, term });
  }
  for (const { f, term } of found) {
    const id = `wrapped${term.a.term.to}`;
    f.blocks[id] = { id, stmts: [S.set(E.global('wrapped'), E.bool(true))], term: term.a.term, pc: 0 };
    term.a = { stmts: [], term: T.goto(id) };
  }
  const text = written();
  if (found.length !== 2 || !text.includes('wrapped = true') || / for /.test(squeeze(text))) throw new Error(text);
});

// The evaluator knows the answer of the test in front of the loop. The comparison stays behind without a purpose, and each way to the body
// has its own copy of the counter.
suite.test('a counter whose first test has an answer', () => {
  const source = `
  local function run(show)
    for i = 1, 3 do
      show(i)
      if i == 2 then show("two") end
    end
  end
  run(print)`;
  for (let seed = 1; seed <= 8; seed++) {
    const program = compile(source, { seed, style: { numfor: 'rotated' } });
    let found = 0;
    for (const f of Object.values(program.fns)) {
      const tests = Object.values(f.blocks).filter(b => b.term.t === 'if' && b.term.c.t === 'bin' && b.term.c.op === '<=');
      if (tests.length !== 2) continue;
      const [first, again] = tests, body = f.blocks[again.term.a.term.to], copy = body.stmts.shift();
      first.stmts.push(copy, S.set(E.var('answer'), first.term.c));
      first.term = T.goto(body.id);
      again.term.a = { stmts: [copy], term: T.goto(body.id) };
      found++;
    }
    const text = printer.print(decompile(program, { dialect: 'luau' }), { dialect: 'luau' });
    if (found !== 1 || !/ = 1, (?:3|v\d+) do/.test(text) || /while |repeat/.test(text)) throw new Error(`seed ${seed}: ${text}`);
    if (!same(runSource(source), runSource(text))) throw new Error(`seed ${seed}: ${firstDifference(runSource(source), runSource(text))}\n${text}`);
  }
});

// ---- generic loops whose body never comes back to the step ----

const checkOnce = checkWith({ genfor: 'gen' });

checkOnce('the first element', `
  local function first(t)
    local name = "none"
    for k, v in pairs(t) do
      name = k .. "=" .. v
      break
    end
    return name
  end
  print(first({ a = 1 }), first({}))`,
'pairs(', 'break', '![1](', '!iterate(');

checkOnce('is there an element?', `
  local function isEmpty(t)
    for _ in pairs(t) do return false end
    return true
  end
  print(isEmpty({ 1 }), isEmpty({}))`,
'in pairs(', '![1](', '!iterate(');

checkOnce('every way through the body leaves an outer loop, too', `
  local lists = { {}, { 5 }, { 1, 2 }, { 7 } }
  local i = 0
  while true do
    i = i + 1
    local list = lists[i]
    if not list then break end
    for _, x in ipairs(list) do
      if x == 5 then print("five") break end
      print(i, x)
      return
    end
    print("next")
  end`,
'in ipairs(', '![1](', '!iterate(');

checkOnce('a loop without any effect but the call of its iterator', `
  local function step(name) print("asked", name) return 1 end
  for _ in step, "a" do break end
  print("end")`,
' in ', 'break', '![1](', '!iterate(');

checkOnce('a loop with nothing in it', `
  local asked = 0
  local function step(limit, k) asked = asked + 1 if k < limit then return k + 1 end end
  for _ in step, 3, 0 do end
  print(asked)`,
' in ', '![1](', '!iterate(');

// lib/dec/tails.js: the evaluator finds the end of a loop once for every way back, each with its own copy of the test
function checkTests(label, source, ...parts) {
  suite.test(label, () => {
    const expected = runSource(source);
    for (let seed = 1; seed <= 8; seed++) {
      const ast = decompile(compile(source, { seed }), { dialect: 'luau' });
      improve(ast, { dialect: 'luau' });
      const text = squeeze(printer.print(ast, { dialect: 'luau' })), got = runSource(text);
      if (!same(expected, got)) throw new Error(`seed ${seed}: ${firstDifference(expected, got)} ${text}`);
      for (const [part, count] of parts) {
        const found = text.split(part).length - 1;
        if (found !== count) throw new Error(`seed ${seed}: ${found} times instead of ${count}: ${part} in ${text}`);
      }
    }
  });
}

checkTests('the test of a repeat loop at the end of every branch', `
  local function sum(n)
    local count, total = 0, 0
    while true do
      count = count + 1
      if count % 3 == 0 then
        if count >= n then return total end
      elseif count % 5 == 0 then
        print("five", count)
        if count >= n then return total end
      else
        total = total + count
        if count >= n then return total end
      end
    end
  end
  print(sum(30), sum(1), sum(3))`,
['until ', 1], ['while ', 0]);

checkTests('the step of a counting loop at the end of every branch', `
  local function scan(t)
    local i, n = 0, #t + 0
    while true do
      i = i + 1
      if not (i <= n) then return "end" end
      while true do
        if t[i] > 5 then
          print("large", i)
          i = i + 1
          if not (i <= n) then return "end" end
        else
          print("small", i)
          break
        end
      end
    end
  end
  print(scan({ 1, 7, 8, 2, 9 }), scan({}), scan({ 6 }))`,
[' > v', 1]);

checkTests('the test of a while loop in front of it and at its end', `
  local on = 3
  local function run()
    if on > 0 then
      while true do
        print("round", on)
        on = on - 1
        if on > 0 then continue end
        break
      end
    end
    print("done")
  end
  run() on = 2 run() run()`,
['while ', 1], ['if ', 0], ['repeat ', 0]);

checkTests('tests of different values stay apart', `
  local function first(t, f, g)
    for _, x in ipairs(t) do
      if x > 2 then
        if f(x) then break end
      else
        if g(x) then break end
      end
      print(x)
    end
  end
  first({ 1, 2, 3, 4 }, function(x) return x == 4 end, function(x) return x == 0 end)
  first({ 1, 2, 3, 4 }, function(x) return x == 9 end, function(x) return x == 2 end)`,
['if a3(', 1], ['if a4(', 1]);

suite.finish();

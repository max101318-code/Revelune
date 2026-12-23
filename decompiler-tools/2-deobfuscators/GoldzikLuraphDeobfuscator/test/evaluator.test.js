'use strict';
// The evaluator against programs with known behaviour: test/vmgen protects a source, the evaluator recovers its Program IR, lib/ir/interp runs that
// without the decompiler. What the program prints must stay the same. Every snippet stands for a mistake that was made once.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generate } = require('./vmgen');
const { exportProgram } = require('../lib/vm/lift');
const { Explorer } = require('../lib/vm/pe/explore');
const { RES } = require('../lib/vm/pe/state');
const keys = require('../lib/vm/pe/keys');
const { runSource, runProgram, same, firstDifference, Suite } = require('./harness');

const SEEDS = [1, 2, 3, 4];
// The shape of v14.4 and later: one array per operand column. The reader without coroutines keeps the loader out of the test.
const FEATURES = { stage: false, instructions: 'arrays', reader: 'plain' };

// name -> source, or { source, hosts, features: { name: [value, ...] } } to run it on every combination
const SNIPPETS = {
  // the instruction that closes the loop learns while it runs that `steps` is not 0 every time
  'counter behind another loop': `
    local i = 0
    while true do i = i + 1 if i == 2 then i = 10 elseif i > 12 then break end end
    print(i)
    local n, steps = 27, 0
    while n ~= 1 do if n % 2 == 0 then n = n / 2 else n = 3 * n + 1 end steps = steps + 1 end
    print(steps)`,
  // samples of an unknown distance are far above 31, which says nothing about the result
  'shifts by a distance that is not known': `
    local function right(a, b) return bit32.rshift(a, b) end
    local function left(a, b) local r = bit32.lshift(a, b) return r + 1 end
    print(right(256, 4), left(3, 5), bit32.arshift(-16, left(0, 1)))
    local flags = 0xAB
    for i = 0, 7 do if bit32.band(flags, bit32.lshift(1, i)) ~= 0 then print(i, bit32.rshift(flags, i)) end end`,
  // one sample in a hundred is a distance below 32, which says as little: one function in fifty became `return 0`
  'many shifts by a distance that is not known': {
    hosts: ['luau'],
    source: `
      local list = {
        ${Array.from({ length: 150 }, () => 'function(a, b) return bit32.rshift(a, b), bit32.band(bit32.rshift(a, b % 32), 1) end').join(',\n        ')}
      }
      local n = 0
      for i, f in ipairs(list) do local x, y = f(4096 * i - 1, i % 9) n = n * 3 % 1000003 + x + y end
      print(n)`,
  },
  // countrz() is 0 for half of all numbers and seldom more than 3: among many such operations some give the same for all samples, but not for all numbers
  'operations that hardly tell numbers apart': {
    hosts: ['luau'],
    source: `
      local function f(a, b)
        local n = 0
        ${Array.from({ length: 100 }, (_, i) => `n = n * 3 % 1000003 + bit32.countrz(bit32.bxor(bit32.lrotate(a, ${i % 32}), b + ${i * 7919}))`).join('\n        ')}
        return n
      end
      for i = 1, 20 do print(f(i * 48271 % 65521, i * 40503)) end`,
  },
  // calls, tables and '...' with a number of values that nobody knows: the machine copies them with loops, and asks whether their counters are tables
  'open lists': { hosts: ['luau', 'lua51'], features: { flatCopies: [false, true], predicates: [false, true] }, source: `
    local function list(n) if n > 0 then return n, list(n - 1) end end
    local function count(...) return select('#', ...), ... end
    local function tail(a, ...) local t = { a, ... } return #t, a, ... end
    print(count(list(5)))
    print(tail('a', list(4)))
    print(tail('b', 'c', list(3)))
    local t = { 'x', 'y', list(3) }
    print(#t, t[1], t[3], t[5])
    print((count(list(2))), count())
    for n = 0, 3 do print(n, count(count(list(n)))) end` },
  // the length of a list steers the loop that fills it: a loop must stay a loop, whatever its number of rounds
  'list that grows until it is long enough': {
    source: `
      local list, i = {}, 0
      while #list < 300 do i = i + 1 if i % 3 ~= 0 then list[#list + 1] = i end end
      print(#list, list[1], list[300], i)
      local fixed = { "a", "b" }
      fixed[#fixed + 1] = "c"
      fixed[#fixed] = nil
      print(#fixed, fixed[#fixed])`,
    blocks: 250,
  },
  // tables are followed only while every reference to them is known (state.js, nameOf)
  'length of a list with two names': `
    local function fill(c)
      local list, other = {}, {}
      local target = c and list or other
      for i = 1, 3 do target[#target + 1] = i end
      print(#list, #other)
      list[#list + 1] = "x"
      print(#list, list[1])
    end
    fill(true) fill(false)`,
  'lists in a list': `
    local rows = {}
    for i = 1, 3 do
      local row = {}
      for j = 1, i do row[#row + 1] = j * i end
      rows[#rows + 1] = row
    end
    print(#rows, #rows[1], #rows[3], rows[3][3])
    rows[1][#rows[1] + 1] = "more"
    print(#rows[1], rows[1][2])`,
  'alias chosen by a branch': `
    local function pick(c)
      local t, u, x = {}, {}, nil
      if c then x = t else x = u end
      x.a = 1
      print(t.a, u.a)
    end
    pick(true) pick(false)`,
  'older tables of a loop': `
    local function chain(n)
      local prev, first
      for i = 1, n do
        local t = { id = i }
        if prev then prev.next = t prev.mark = "m" .. i end
        if not first then first = t end
        prev = t
        print(t.mark, t.id)
      end
      local text, k = "", first
      while k do text = text .. k.id .. tostring(k.mark) .. "," k = k.next end
      print(text)
    end
    chain(3)`,
  'linked list': `
    local list
    for i = 1, 4 do list = { next = list, value = i } end
    print(list.value, list.next.value, list.next.next.value)
    local n = 0
    while list do n = n + list.value list = list.next end
    print(n)`,
  'tables reached by ipairs': `
    local a = {}
    local list = { a, {} }
    for _, x in ipairs(list) do x.n = 1 end
    print(a.n)`,
  'tables reached by pairs': `
    local a = {}
    local box = { inner = a }
    for _, x in pairs(box) do x.n = (x.n or 0) + 1 end
    print(a.n)`,
  'tables reached through an unknown key': `
    local function reach(k)
      local a, b = {}, {}
      local list = { a, b }
      list[k].v = 5
      print(a.v, b.v)
    end
    reach(1) reach(2)`,
  'field that holds different tables': `
    local function fill(c)
      local inner, box = {}, {}
      if c then box.v = inner else box.v = {} end
      box.v.z = 7
      print(inner.z)
    end
    fill(true) fill(false)`,
  'method stored through a second name': `
    local ui = {}
    local window = ui
    function window.Create(self, n) return n * 2 end
    window.Color = "red"
    print(ui:Create(4), ui.Color)`,
  'swapped in a loop': `
    local function swap(n)
      local a, b = {}, {}
      for i = 1, n do
        a, b = { i }, a
        a.old = b[1]
        b.new = i
        print(a[1], a.old, a.new, b.new)
      end
    end
    swap(4)`,
  'loop with two live tables': `
    local a, b = { n = 0 }, { n = 100 }
    for i = 1, 5 do
      a.n = a.n + 1
      if i % 2 == 0 then a, b = b, a end
    end
    print(a.n, b.n)`,
  'nested tables of a loop': `
    local rows = {}
    for i = 1, 3 do
      local row = {}
      rows[i] = row
      for j = 1, 2 do row[j] = i * j end
      row.sum = row[1] + row[2]
    end
    print(rows[1].sum, rows[2].sum, rows[3].sum, rows[2][2])`,
  'table filled in a loop': `
    local t = {}
    for i = 1, 5 do t[#t + 1] = i * i end
    print(#t, t[1], t[5])
    local s = 0
    for i = 1, #t do s = s + t[i] end
    print(s)`,
  'table returned by a function': `
    local cache = {}
    local function get(k) local v = cache[k] if not v then v = { k = k } cache[k] = v end return v end
    get("a").n = 1
    get("a").n = get("a").n + 1
    print(get("a").n, get("b").n, cache.a.n)`,
  'table in its own field': `
    local t = {}
    t.self = t
    t.self.self.v = 3
    print(t.v, t.self.v)
    local u = { t }
    u[1].v = 4
    print(t.v)`,
  // the loop starts with the one and goes on with the other
  'zero and negative zero': { hosts: ['luau', 'luajit'], source: `
    local n = 7 - 7
    local kept = n
    n = -n
    for i = 1, 3 do n = math.floor(1 / 2) end
    print(n, 1 / n, kept)
    if #tostring(n) > 5 then kept = -kept end
    print(kept, 1 / kept)` },
  'argument handed back by select': `
    local function third(n) local t = {} local x = select(n, 1, 2, t) x.a = 1 print(t.a) end
    third(3)`,
  // the way on which it is false gets to the closure first: what is known there holds for the other way as well only if it is asked again
  'captured value that is false on one of the ways': { features: { copyCaptures: [false, true] }, source: `
    local function find(place, name)
      local found = place and place[name]
      local other = found and found.other or nil
      return function(text)
        if not text or not found then return "nothing" end
        if other then return text .. other end
        return text .. found.name
      end
    end
    local rooms = { a = { name = "A" }, b = { name = "B", other = "C" } }
    print(find(rooms, "a")("1"), find(rooms, "b")("2"), find(rooms, "c")("3"), find(nil, "a")("4"), find(rooms, "a")())` },
  // code that is not followed: closures, callbacks, metatables, coroutines
  'table changed by a closure': `
    local t = { x = 1 }
    local function set(v) t.x = v end
    set(2)
    print(t.x)
    t.x = t.x + 1
    set(t.x + 1)
    print(t.x)`,
  'table kept by a closed variable': `
    local fs, keep = {}, nil
    for i = 1, 2 do
      local t = { n = 0 }
      fs[i] = function() t.n = t.n + 1 end
      keep = t
    end
    fs[2]() fs[2]()
    print(keep.n)`,
  'function called by gsub': `
    local count, last = 0, { v = "none" }
    local s = ("a-b-c"):gsub("%a", function(x) count = count + 1 last.v = x return x .. x end)
    print(s, count, last.v)`,
  'property with a hook': `
    local ready = false
    local proxy = setmetatable({}, { __newindex = function() ready = true end })
    ready = false
    proxy.x = 1
    print(ready)`,
  'metatables': `
    local t = setmetatable({}, { __newindex = function(s, k, v) rawset(s, k, v * 2) end, __index = function(s, k) return k .. "?" end })
    t.x = 2
    print(t.x, t.y)
    local base = { y = 5 }
    local o = { x = 1 }
    setmetatable(o, { __index = base })
    base.y = base.y + 1
    print(o.x, o.y)`,
  'coroutine changes a table': `
    local t = { a = 0 }
    local co = coroutine.wrap(function() t.a = 1 coroutine.yield() t.a = 2 end)
    print(t.a) co() print(t.a) co() print(t.a)`,
  'value read before a call': `
    local n = 1
    local function step() n = n + 1 return 10 end
    local before = n
    local x = before + step()
    print(x, n)
    local y = { n, step(), n }
    print(y[1], y[2], y[3])`,
  // x ~= x asks for NaN
  'not a number': `
    local function kind(x) if x ~= x then return "nan" end return "other" end
    print(kind(0 / 0), kind(1), kind("a"), kind(nil))
    local n = tonumber("nan") or 0 / 0
    print(n == n, n ~= n)`,
};

/** Evaluates the file while every instruction asks for the results of all calls, as one does that is evaluated before enough is known. */
function exportCurious(file) {
  const { visit } = Explorer.prototype;
  Explorer.prototype.visit = function (n) {
    visit.call(this, n);
    for (const id of this.M.callees.keys()) this.wanted.add(RES + this.M.resultComp(id, 1));
    keys.answer(this);
  };
  try { return exportProgram(file, { simplify: false }); } finally { Explorer.prototype.visit = visit; }
}

function combinations(features) {
  return Object.entries(features).reduce((all, [name, values]) => all.flatMap(x => values.map(v => ({ ...x, [name]: v }))), [{}]);
}

const suite = new Suite('evaluator');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-evaluator-'));
try {
  for (const [name, snippet] of Object.entries(SNIPPETS)) {
    const { source = snippet, hosts = ['luau'], features = {}, blocks: limit = Infinity } = snippet, expected = runSource(source);
    for (const host of hosts) for (const extra of combinations(features)) for (const seed of SEEDS) {
      const label = [name, host, ...Object.entries(extra).map(([k, v]) => `${k}=${v}`), `seed ${seed}`].join(', ');
      const file = path.join(folder, 'script.lua');
      fs.writeFileSync(file, generate(source, { style: 'v14', host, seed, features: { ...FEATURES, ...extra } }), 'latin1');
      const program = exportProgram(file, { simplify: false });
      const gaps = Object.values(program.fns).flatMap(f => f.failures.map(x => `${f.id}: ${x.msg}`));
      if (gaps.length) { suite.check(label, false, gaps.slice(0, 3).join('; ')); continue; }
      const blocks = Math.max(...Object.values(program.fns).map(f => Object.keys(f.blocks).length));
      if (blocks > limit) { suite.check(label, false, `${blocks} blocks`); continue; }
      const result = runProgram(program);
      suite.check(label, same(expected, result), firstDifference(expected, result));
    }
  }
  // the limit for one function (here: no time at all) is none for the main function of a large script
  const file = path.join(folder, 'script.lua');
  fs.writeFileSync(file, generate('local function add(a, b) return a + b end print(add(1, 2))', { style: 'v14', host: 'luau', seed: 1, features: FEATURES }), 'latin1');
  suite.check('time of the main function', exportProgram(file, { fnMs: -1 }).fns.main.complete);
  // the first call passes 0, which must not become a part of the function
  const source = `
    local function step(state, v) return (state + v) % 1000 * 3 end
    local state = 0
    for i = 1, 3 do state = step(state, i) end
    print(state, step(0, 5), step(7, 5))`;
  for (const seed of SEEDS) {
    const expected = runSource(source);
    fs.writeFileSync(file, generate(source, { style: 'v14', host: 'luau', seed, features: FEATURES }), 'latin1');
    const result = runProgram(exportCurious(file));
    suite.check(`results somebody asks for, seed ${seed}`, same(expected, result), firstDifference(expected, result));
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
suite.finish();

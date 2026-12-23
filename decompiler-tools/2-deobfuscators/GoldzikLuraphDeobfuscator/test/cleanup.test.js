'use strict';
// What lib/dec/cleanup.js takes out of a script and what it has to leave in.
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { removeProtection } = require('../lib/dec/cleanup');
const { improve } = require('../lib/dec/idioms');
const { Suite } = require('./harness');

const suite = new Suite('cleanup');

const words = text => text.replace(/\s+/g, ' ').trim();
function cleaned(code) {
  const ast = parse(code), removed = removeProtection(ast, { dialect: 'luau', profile: 'roblox' });
  return { text: words(print(ast, { dialect: 'luau' })), removed };
}
/** The clean-up turns code into expected; without expected the code has to stay as it is. */
function check(label, code, expected = code) {
  suite.test(label, () => {
    const { text } = cleaned(code), wanted = words(print(parse(expected), { dialect: 'luau' }));
    if (text !== wanted) throw new Error(`expected\n  ${wanted}\ngot\n  ${text}`);
  });
}

// ---- LPH_CRASH(): a function that reaches nothing of the script and does not come back ----
const HANG = `(function()
    local function mix(a, b) return (a * 31 + b) % 65536 end
    local function step() return mix(32, 64) * 256 + mix(32, 16) end
    local function fill()
      while true do
        local rows = {}
        for i = 0, 255 do rows[mix(step(), i)] = { step() } end
      end
    end
    while fill() do fill() end
  end)()`;

check('crash function in front of the macro', `if bad then ${HANG} LPH_CRASH() return end print("go")`, 'if bad then LPH_CRASH() end print("go")');
check('register of the expansion', `local f = print if bad then ${HANG} f = nil LPH_CRASH() return end f("go")`,
  'local f = print if bad then LPH_CRASH() end f("go")');
check('crash function that scrambles the virtual machine', `if bad then
    state.bad = true
    (function(vm)
      local code, i = vm[4], 0
      while true do
        i = i + 1
        if i > 9 then break end
        code[i] = bit32.bxor(code[i], 77)
      end
    end)(__vm_table_2)
    while true do end
  end`, 'if bad then state.bad = true LPH_CRASH() end');
check('crash function that looks at a string of the script', `local text, byte = "abc", string.byte
  if bad then (function() while byte(text, 1) do end end)() LPH_CRASH() end`, 'local text, byte = "abc", string.byte if bad then LPH_CRASH() end');

// ---- the same shapes with code of the author ----
check('yield is seen by whoever resumes', `local seen
  local thread = coroutine.create(function() seen = true coroutine.yield("ready") return "done" end)
  print(coroutine.resume(thread))`);
check('function that calls something else', '(function() while true do step() end end)() LPH_CRASH()');
check('function that changes a table of the script', 'local t = {} (function() while true do t[1] = 1 end end)() LPH_CRASH() print(t)');
check('function that changes a variable of the script', 'local n = 0 (function() while true do n = n + 1 end end)() LPH_CRASH() print(n)');
check('function that passes a table of the script on', 'local t = {} (function() local u = t while true do u[1] = 1 end end)() LPH_CRASH() print(t)');
check('function with an effect in front of an endless loop', '(function() print("bye") end)() while true do end');
check('value of the crash function is used', 'local n = (function() local i = 0 while i < 5 do i = i + 1 end return i end)() LPH_CRASH() print(n)');
check('values behind the macro', 'local function f() LPH_CRASH() return 5 end print(f())');

// ---- variables that depend on each other ----
check('a function that comes out of its own results', 'local step = first while step do local list = { step() } step = list[2] end');
check('two functions that come out of the results of each other', `local go, stop = pcall, pcall
  while true do local a, b = { stop() }, { go() } go, stop = a[2], b[2] go() stop() end`);

// ---- macros ----
check('macros around functions', 'LPH_JIT = function(f) return f end local f = LPH_JIT(function() return 1 end) print(f())', 'local f = function() return 1 end print(f())');
check('function that was encrypted by hand', 'local f = LPH_ENCFUNC(function() return 1 end, "a", "a") print(f())', 'local f = function() return 1 end print(f())');
check('function that only the key can decrypt', 'local f = LPH_ENCFUNC(key, "<500 encrypted bytes>") f()');

// ---- calls whose result nobody takes ----
check('a coroutine that hands a value over and waits', `local thread = coroutine.create(function() coroutine.yield("first") return "second" end)
  print(coroutine.resume(thread))`);
check('the first random numbers are thrown away', 'math.randomseed(5) math.random() math.random() print(math.random())');
check('a library function that only computes', 'math.abs(5) print("go")', 'print("go")');
check('arithmetic of the protection without a reader', 'local n = #list bit32.countlz(bit32.bxor(n % 4294967296, 77) + 1); ({})[1] = 120 print(n)', 'local n = #list print(n)');
check('a function that is asked for its environment to get an error', 'local function f() end local ok = pcall(function() getfenv(f) end) if not ok then kick("JDX10B") end');
check('a library function that is asked for an error', 'print(pcall(function() buffer.create(8 + n) end), pcall(function() bit32.bxor(nil, 1) end))');
check('an object that notices when it becomes a text', 'local trap = setmetatable({}, { __tostring = notice }) tostring(trap)');
check('what stands in front of a gap', 'local now = os.clock() if now > last then pairs(list) error("devirtualizer: generic for in a handler") end');

// ---- keys that travel with calls and in captured variables ----
check('parameters, arguments and checks', `
  local function area(_, w, h, key)
    local n = key % 4294967296
    if bit32.bxor(n - n % 1, 0) ~= 39026952 then
      local m = key % 4294967296
      bit32.bxor(m, 77)
    end
    return w * h
  end
  print(area(462471124, 3, 4, 39026952), area(6462321, 5, 6, 39026952))`,
'local function area(w, h) return w * h end print(area(3, 4), area(5, 6))');
check('key in a captured variable', `
  local key = 516242381
  button.Clicked:Connect(function()
    local n = key % 4294967296
    if (bit32.bxor(n - n % 1, 0) + 157445851) % 4294967296 ~= 350257100 then
      key = bit32.bxor(key % 4294967296, 0xFAC146FB)
    end
    print("click")
  end)
  key = 192811249`,
'button.Clicked:Connect(function() print("click") end)');
check('key in the register of a variable that is not used any more', `
  local object = game
  local service = object:GetService("TweenService")
  local function play(goal) object = 97701498 service:Create(goal) end
  play(1)`,
'local object = game local service = object:GetService("TweenService") local function play(goal) service:Create(goal) end play(1)');
check('number that a loop brings back to the use', `
  local id = 1
  for _, name in ipairs(names) do print(id, name) run(function() id = 97701498 end) end`);
check('every round has a variable of its own', `
  for _, name in ipairs(names) do local id = name print(id) run(function() id = 97701498 print(name) end) end`,
'for _, name in ipairs(names) do local id = name print(id) run(function() print(name) end) end');
check('number that is read behind the function', 'local id = 1 print(id) local function f() id = 97701498 end f() print(id)');
check('number that another function reads', 'local id = 1 print(id) local function f() id = 97701498 end local function g() return id end print(f, g)');
check('number that the condition of a loop reads', 'local id = 1 repeat run(function() id = 97701498 end) until id > 5');
check('key that a call gives back', `
  local r, sum = (function(key, a, b)
    print(a)
    return bit32.bxor(key, 0x14C3EC1F), a + b
  end)(225884115, 1, 2)
  if r ~= 431315916 then return end
  print(sum)`,
'local sum = (function(a, b) print(a) return a + b end)(1, 2) print(sum)');
check('key that a call in the last field of a table gives back', `
  local function count(n, key)
    print(n)
    return n, bit32.bxor(key, 0x60EB386)
  end
  print({ first = count(1, 363540371), last = count(2, 363540371) })`,
'local function count(n) print(n) return n end print({ first = count(1), last = count(2) })');
check('key that decides between two arms', `
  local key = 425404849
  signal:Connect(function(x)
    local f = bit32.bxor(key, 0) == 229661838
    if not f then f = x.Position end
    print(f)
  end)`,
'signal:Connect(function(x) local f = false f = x.Position print(f) end)');
check('key that only changes behind a check that always holds and leaves', `
  local key = 47044123
  run(function(x)
    if key ~= 47044123 then error("devirtualizer: attempt to perform arithmetic (add) on nil and number") end
    print(x)
    if key == 47044123 then return x end
    key = bit32.bxor(key, 0xE29EA4CF)
    return x
  end)`,
'run(function(x) print(x) return x end)');
check('key that changes behind a check that does not always hold', `
  local key = 47044123
  run(function(x)
    if key == 47044123 then print(x) else print("other") end
    key = bit32.bxor(key, 0xE29EA4CF)
  end)`);
check('check that only decides which key comes next', `
  local key = 125614229
  local function read(n)
    place = place + n
    if bit32.bxor(key, 0x4DD7221) == 42449879 then return text:sub(place, place + n) end
    key = bit32.bxor(key, 0xC90B764F)
    return text:sub(place, place + n)
  end
  key = 106613238
  print(read(2), read(3))`,
'local function read(n) place = place + n return text:sub(place, place + n) end print(read(2), read(3))');
check('check that decides what comes back', `
  local key = 125614229
  local function read(n)
    if bit32.bxor(key, 0x4DD7221) == 42449879 then return text:sub(n, 9) end
    key = bit32.bxor(key, 0xC90B764F)
    return text:sub(n, 8)
  end
  key = 106613238
  print(read(2), read(3))`);
check('functions that hand functions out', `
  local add, get = (function(_, n, _)
    return function(_, _, k) n = n + k end, function(_, _) return n end
  end)(99091643, 10, 107068146)
  add(351303860, 345232789, 2)
  print(get(351303860, 55805549))`,
'local add, get = (function(n) return function(k) n = n + k end, function() return n end end)(10) add(2) print(get())');

check('jump behind a check that always returns', `
  local key = 205311313
  list.callback = function(x)
    if x then goto change end
    if key == 205311313 then return x end
    ::change::
    key = bit32.bxor(key, 0x14C3EC1F)
    if key == 205311313 then print("same") end
  end`);

// a key that is computed between a value and its use keeps the two apart: without it they are one expression again
const store = (key, param, arg) => `
  local list = {}
  local function find(${param}n) ${key} return names[n] end
  local function add(n)
    local index = #list + 1
    local found = find(${arg}n)
    list[index] = found
  end
  add(1) add(2)`;
function checkImproved(label, code, expected) {
  suite.test(label, () => {
    const ast = parse(code);
    removeProtection(ast, { dialect: 'luau', profile: 'roblox' });
    improve(ast, { dialect: 'luau' });
    const text = words(print(ast, { dialect: 'luau' })), wanted = words(print(parse(expected), { dialect: 'luau' }));
    if (text !== wanted) throw new Error(`expected\n  ${wanted}\ngot\n  ${text}`);
  });
}
checkImproved('values that a key kept apart', store('if key ~= 462471124 then key = bit32.bxor(key, 0x48BB7CC3) end', 'key, ', '462471124, '), `
  local list = {}
  local function find(n) return names[n] end
  local function add(n) list[#list + 1] = find(n) end
  add(1) add(2)`);
checkImproved('the same values in a script without keys', store('', '', ''), store('', '', ''));

check('key variable without a value at first', `
  local key
  if ready then key = 601288930 end
  if key == 601288930 then print("yes") end`);
check('function that does not always give the key back', `
  local r = (function(key) if ready then return bit32.bxor(key, 0x14C3EC1F) end end)(225884115)
  if r == 431315916 then print("yes") end`);
check('opaque constant that nobody uses', `
  local count = #list
  local n = count % 4294967296
  local a = n - n % 1
  local sum = bit32.band(1874 * bit32.band(a, 0xFFFF), 0xFFFFFFFF) % 4294967296 + 1479497972
  print(count)`, 'local count = #list print(count)');

// large numbers of the author
check('number that is shown', 'local id = 123456789 print(id)');
check('argument that is shown', 'local function open(id) print("rbxassetid://" .. id) end open(616138447)');
check('function that others can call', 'local function f(key, x) return x end list.callback = f print(f(462471124, 1))');
check('function in a table', 'local function f(key, x) return x end local t = { f } print(f(462471124, 1), t)');
check('check of a value nobody knows', 'local limit = 1000000 if score > limit then print("big") end');
check('small numbers', 'local function wait(seconds) print("go") end wait(5)');

suite.finish();

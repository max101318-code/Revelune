'use strict';
// Shapes of statements that lib/dec/idioms writes differently: chains of tests, and lists that only pass values on.
const { parse } = require('../lib/lang/parser');
const { print } = require('../lib/lang/printer');
const { improve } = require('../lib/dec/idioms');
const { Suite } = require('./harness');

const suite = new Suite('idioms');
const plain = text => text.replace(/\s+/g, ' ').trim();
/** The first text becomes the second one; without a second one it stays as it is. */
const becomes = (label, source, wanted = source) => suite.test(label, () => {
  const ast = parse(source);
  improve(ast, { dialect: 'luau' });
  const got = plain(print(ast, { dialect: 'luau' })), expected = plain(print(parse(wanted), { dialect: 'luau' }));
  if (got !== expected) throw new Error(`expected ${expected}\n    got      ${got}`);
});

// ---- chains of tests ----
becomes('the last test of a chain is no exception from it', `
  if kind == "a" then print(1)
  elseif kind ~= "b" then print(3) print(4)
  else print(2) end`, `
  if kind == "a" then print(1)
  elseif kind == "b" then print(2)
  else print(3) print(4) end`);
becomes('nor is it in the middle', `
  if kind == "a" then print(1)
  elseif kind ~= "b" then
    if kind ~= "c" then print(4) print(5) else print(3) end
  else print(2) end`, `
  if kind == "a" then print(1)
  elseif kind == "b" then print(2)
  elseif kind == "c" then print(3)
  else print(4) print(5) end`);
becomes('two values that are left out', `
  if char:match("%a") then letters = letters + 1
  elseif char ~= "!" and char ~= "#" then other = other + 1
  else marks = marks + 1 end`, `
  if char:match("%a") then letters += 1
  elseif char == "!" or char == "#" then marks += 1
  else other += 1 end`);
becomes('a chain without an else branch', 'if info then print(info) elseif name ~= nil then print(name) end');
becomes('tests behind each other that all return', `
  local function read(kind)
    if kind == "text" then return next(1) end
    if kind ~= "color" then
      if kind ~= "list" then return nil end
      print("list")
      return next(3)
    end
    print("color")
    return next(2)
  end
  print(read("text"), read("color"))`, `
  local function read(kind)
    if kind == "text" then return next(1) end
    if kind == "color" then
      print("color")
      return next(2)
    end
    if kind == "list" then
      print("list")
      return next(3)
    end
    return nil
  end
  print(read("text"), read("color"))`);
becomes('a test whose branch goes on behind it keeps its place', `
  local function read(kind)
    if kind == "text" then return next(1) end
    if kind ~= "color" then
      if kind ~= "list" then return nil end
      print("list")
    end
    print("color")
    return next(2)
  end
  print(read("text"), read("color"))`);
becomes('a guard in front of the work of a function', `
  local function handle(kind, x)
    if kind == "none" then return end
    if kind ~= "move" then return end
    print(1) print(2) print(3) print(4) print(5) print(6) print(7) print(8) print(9)
    return x
  end
  print(handle("move", 1), handle("none", 2))`);
becomes('a guard for another value', `
  local function handle(kind, x)
    if kind == "none" then return 1 end
    if x ~= "move" then return 2 end
    print(x)
    return 3
  end
  print(handle("move", 1), handle("none", 2))`);

// ---- checks around everything that follows ----
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(' ');
const deep = text => `${times(8, i => `for i${i} = 1, 2 do`)} ${text} ${times(8, () => 'end')}`;
{
  const levels = [1, 2, 3, 4, 5, 6, 7, 8, 9], work = `${times(30, i => `work(${i})`)} ${deep('work()')}`;
  // together they are more variables than a function may have if a guard counted those of its branch once more
  const variables = n => `${times(15, i => `local v${n}_${i} = read(${n}, ${i})`)} ${times(15, i => `use(v${n}_${i}, v${n}_${i})`)}`;
  const nested = levels.reduceRight((inner, n) => `if check(${n}) then ${variables(n)} ${inner} end ${n % 3 === 1 ? 'return 0' : ''}`, work);
  const guards = levels.map(n => `if not check(${n}) then return 0 end ${variables(n)}`).join(' ');
  becomes('checks around everything that follows, some without an exit of their own', nested, `${guards} ${work} return 0`);
}
becomes('a message and a pause in front of the crash', `
  local function start(key)
    ${deep(`
      if key == secret then ${times(20, i => `print(${i})`)} return true end
      warn("wrong key") task.wait(3) LPH_CRASH()`)}
  end
  start(read())`, `
  local function start(key)
    ${deep(`
      if key ~= secret then warn("wrong key") task.wait(3) LPH_CRASH() end
      ${times(20, i => `print(${i})`)} return true`)}
  end
  start(read())`);
becomes('a check that is not nested deeply keeps its shape', `
  local function start(key)
    if key == secret then ${times(30, i => `print(${i})`)} end
    return 0
  end
  start(read())`);

// ---- table.pack and table.unpack with nothing between them ----
becomes('a list that a function returns', 'local function f(text) local packed = table.pack(tonumber(text)) return table.unpack(packed, 1, packed.n) end print(f("1"), f("2"))',
  'local function f(text) return tonumber(text) end print(f("1"), f("2"))');
becomes('a list as argument', `
  local function f(read, decode)
    local packed = table.pack(read(2))
    local byte = decode(table.unpack(packed, 1, packed.n))
    return byte * byte
  end
  print(f(a, b), f(c, d))`, `
  local function f(read, decode)
    local byte = decode(read(2))
    return byte * byte
  end
  print(f(a, b), f(c, d))`);
becomes('a list that is needed twice', 'local packed = table.pack(read(2)) print(table.unpack(packed, 1, packed.n)) return table.unpack(packed, 1, packed.n)');
becomes('a call between the two', 'local packed = table.pack(read(2)) wait() return table.unpack(packed, 1, packed.n)');
becomes('a call in front of the list', 'local packed = table.pack(read(2)) return wait(), table.unpack(packed, 1, packed.n)');
becomes('a part of the list', 'local packed = table.pack(read(2)) return table.unpack(packed, 2, packed.n)');

// ---- the end of a loop ----
becomes('a loop that goes on with continue and ends with break', `
  local i = 0
  while true do
    i = i + next(i)
    if i < 20 then continue end
    break
  end
  print(i)`, `
  local i = 0
  repeat i += next(i) until not (i < 20)
  print(i)`);
becomes('work in front of the continue', `
  while true do
    local item = queue:Pop()
    if item then
      local result = item:Run()
      print(result, result)
      continue
    end
    break
  end`, `
  while true do
    local item = queue:Pop()
    if not item then break end
    local result = item:Run()
    print(result, result)
  end`);
becomes('a loop inside of a loop that runs only once', `
  local isOpen
  repeat
    print(1)
    repeat
      local n = read()
      if n == 0 then isOpen = false break end
      for i = 1, n do if check(i) then break end end
      if n == 1 then isOpen = check(n) break end
      isOpen = true
    until true
  until not isOpen`, `
  local isOpen
  repeat
    print(1)
    local n = read()
    if n == 0 then isOpen = false continue end
    for i = 1, n do if check(i) then break end end
    if n == 1 then isOpen = check(n) continue end
    isOpen = true
  until not isOpen`);
becomes('code behind it is not part of the next round', `
  while check() do
    repeat
      if read() then break end
      print(1)
    until true
    print(2)
  end`);

becomes('the condition of a loop reads a variable that is declared in front of every continue', `
  repeat
    print(1)
    local isDone
    if check() then print(2) continue end
    print(3)
    isDone = read()
    print(isDone)
  until isDone`);

// ---- tables that are filled over many statements ----
const filled = first => `${first}
  elements["1"].Name = "Keys"
  elements["2"] = Instance.new("Frame", elements["1"])
  elements["2"].Size = size
  elements["3"] = Instance.new("TextBox", elements["2"])
  return elements`;
becomes('one field of many in the constructor', filled('local elements = { ["1"] = Instance.new("ScreenGui") }'), filled('local elements = {} elements["1"] = Instance.new("ScreenGui")'));
becomes('fields right behind each other', `
  local parts = {} parts.head = find("Head") parts.torso = find("Torso")
  print(parts) parts.arm = find("Arm") parts.leg = find("Leg")`, `
  local parts = { head = find("Head"), torso = find("Torso") }
  print(parts) parts.arm = find("Arm") parts.leg = find("Leg")`);
becomes('a constant is a setting', 'local state = { count = 0 } start(state) state.isOpen = true print(state) state.isDone = true');

// ---- values nobody reads ----
becomes('two values of a variable nobody reads', `
  local x = pcall(function() return game:GetService("RunService") end) if x then local y = game:GetService("RunService") end
  local v = find(name, "delta") if not v then local w = find(name, "solara") end
  print(name)`, `
  local y = pcall(function() return game:GetService("RunService") end) and game:GetService("RunService")
  local w = find(name, "delta") or find(name, "solara")
  print(name)`);
becomes('the first value is needed again', `
  local x = check("RunService")
  if x then local y = game:GetService("RunService") end
  print(x)`);

suite.finish();

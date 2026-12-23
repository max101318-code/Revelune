'use strict';
// Programs for test/structure.test.js: what stands here has to come out of the decompiler in the same form.
module.exports = {
  'guards at the start of a function': `
    local function use(item, owner)
      if not item then
        return
      end
      if item.Locked or owner == nil then
        warn("locked")
        return false
      end
      item:Use(owner)
      return true
    end
    use(...)
    use(nil)`,

  'a check that stops the script': `
    local function use(item)
      if item.Owner == getOwner() then
        local count = item:Count()
        item:Use(count)
        print(count)
      else
        warn("no")
        while true do
        end
      end
    end
    local function run(key)
      if key.Text ~= "abc" then
        while true do
          wait()
        end
      end
      local name = key:Name()
      local size = key:Size()
      print(name, size)
      print(size, name)
      return name
    end
    use(...)
    use(nil)
    print(run(...))
    print(run(nil))`,

  'one condition with several comparisons': `
    local function isOutside(mouse, frame)
      local position = frame.AbsolutePosition
      local size = frame.AbsoluteSize
      if mouse.X < position.X or mouse.X > position.X + size.X or mouse.Y < position.Y or mouse.Y > position.Y + size.Y then
        return true
      end
      return false
    end
    print(isOutside(...))
    print(isOutside(...))`,

  'mixed conditions': `
    local a = A()
    local b = B()
    local c = C()
    if a and (b or c) then
      print(1)
    end
    if (a or b) and c then
      print(2)
    end
    if a and b or c then
      print(3)
    end
    if not a and not b then
      print(5)
    end`,

  'negated condition with else': `
    local list = List()
    local item = Item()
    if not table.find(list, item) then
      table.insert(list, item)
    else
      table.remove(list, table.find(list, item))
    end
    print(#list)`,

  'elseif chain': `
    local kind = Kind()
    local value = Value()
    if kind == "add" then
      print(value)
    elseif kind == "remove" then
      warn(value)
    elseif value and kind ~= "keep" then
      print(kind, value)
    else
      error("unknown")
    end
    print("done")`,

  'guards behind each other': `
    local function name(n)
      if n < 10 then
        return "small"
      end
      if n >= 1000 then
        return "huge"
      end
      return "big"
    end
    print(name(...))
    print(name(5))`,

  'while with a condition': `
    local t = Get()
    while t.Parent and t.Count > 0 do
      t.Count -= t.Step
      task.wait(1)
    end
    print(t.Count)`,

  'endless loop with break and continue': `
    local t = Get()
    while true do
      if t.Done then
        break
      end
      task.wait(1)
      if t.Paused then
        continue
      end
      t:Update()
      if t.Count > 3 then
        t:Reset()
      end
    end
    print(t)`,

  'repeat': `
    local t = Get()
    repeat
      local n = t:Next()
      print(n)
    until n == nil or n > 10
    print("end")`,

  'for loops with break and continue': `
    local list = List()
    local limit = Limit()
    for i = 1, #list do
      local v = list[i]
      if not v then
        continue
      end
      if v == limit then
        print("found", i)
        break
      end
      for k, w in pairs(v) do
        if w then
          print(k, w)
        end
      end
    end
    for i = 10, 1, -2 do
      print(i)
    end`,

  'search with a flag': `
    local list = List()
    local name = Name()
    local found = false
    for _, v in ipairs(list) do
      if v.Name == name then
        found = true
        break
      end
    end
    if not found then
      warn("missing")
    end
    print(found)`,

  'nested ifs stay nested': `
    local p = Player()
    if p.Character then
      local h = p.Character:FindFirstChild("Humanoid")
      if h then
        if h.Health > 0 then
          h.Health = 0
          print("done")
        end
        h:Destroy()
      end
    end
    print(p)`,

  'results picked from a list': `
    local name
    if identifyexecutor and ({ identifyexecutor() })[1] == "A" then
      name = 1
    elseif identifyexecutor and ({ identifyexecutor() })[1] == "B" then
      name = 2
    elseif identifyexecutor and ({ identifyexecutor() })[2] == "C" then
      name = 3
    end
    print(name)
    print(name)`,

  'values chosen by conditions': `
    local a = A()
    local b = B()
    local name = a and a.Name or "none"
    local isEmpty = b == nil or #b == 0
    local isBig = a.Size > 10
    print(name, isEmpty, isBig, not a.Hidden)
    print(name, isEmpty, isBig)`,

  'last statements of a branch and of the block around it': `
    local function check(headers, wanted, flag)
      for key, value in pairs(headers) do
        if key == "fingerprint" then
          if value ~= wanted then
            print("changed", value)
          end
          break
        end
      end
      if flag then
        if wanted then
          print(wanted)
        end
        return
      end
      print("no flag")
    end
    check(Headers(), "a", true)
    check(Headers(), "b", false)`,

  'a test some ways have answered before': `
    local function isAlive(player, root)
      local character = player
      if root == nil then
        character = player.Character
        if not character then
          return false
        end
        root = character:FindFirstChild("Root") or character.PrimaryPart
      end
      if character and root then
        local humanoid = character:FindFirstChild("Humanoid")
        if humanoid and humanoid.Health > 0 then
          return true
        end
      end
      return false
    end
    print(isAlive(...))
    print(isAlive(nil, 1))`,

  'a value of and / or in a condition of a loop': `
    local function closest(players, own, data)
      local best
      for _, player in pairs(players) do
        if player ~= own and (data.all == true and isEnemy(player) == false or data.all == false) then
          local character = player.Character
          if character and character.Health > 0 then
            best = character
          end
        end
      end
      return best
    end
    print(closest(...))
    print(closest({}, 1, {}))`,

  'return inside of loops': `
    local function find(list, test)
      for i, v in ipairs(list) do
        if test(v) then
          return i, v
        end
      end
      return nil
    end
    local function wait(t)
      while task.wait() do
        if t.Done then
          return t.Result
        end
      end
    end
    print(find(...))
    print(find({}, print))
    print(wait(...))
    print(wait({}))`,
};

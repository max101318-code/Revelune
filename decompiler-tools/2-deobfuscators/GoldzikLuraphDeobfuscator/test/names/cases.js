'use strict';
// Scripts for test/names.test.js, written with the names the pass has to find. "other" lists what is accepted instead of a name.

module.exports = [
  {
    name: 'instances: Name, Text and Parent without doubled nouns',
    source: `
local screenGui = Instance.new("ScreenGui")
screenGui.Parent = game:GetService("CoreGui")
local mainFrame = Instance.new("Frame")
mainFrame.Name = "MainFrame"
mainFrame.Size = UDim2.new(0, 300, 0, 200)
mainFrame.Parent = screenGui
local mainCorner = Instance.new("UICorner")
mainCorner.CornerRadius = UDim.new(0, 8)
mainCorner.Parent = mainFrame
local titleLabel = Instance.new("TextLabel")
titleLabel.Name = "Title"
titleLabel.Text = "Farm Hub"
titleLabel.Parent = mainFrame
local closeButton = Instance.new("TextButton")
closeButton.Name = "Close"
closeButton.Text = "X"
closeButton.Parent = mainFrame
local searchBox = Instance.new("TextBox")
searchBox.Name = "SearchBox"
searchBox.Parent = mainFrame
closeButton.MouseButton1Click:Connect(function()
  mainFrame.Visible = false
  print(searchBox.Text, titleLabel.Text)
end)`,
  },
  {
    name: 'dragging a window with mouse and touch',
    source: `
local UserInputService = game:GetService("UserInputService")
local function makeDraggable(titleBar, window)
  local dragging, dragInput, dragStart, startPosition = false
  titleBar.InputBegan:Connect(function(input)
    if input.UserInputType == Enum.UserInputType.MouseButton1 then
      dragging = true
      dragStart = input.Position
      startPosition = window.Position
      input.Changed:Connect(function()
        if input.UserInputState == Enum.UserInputState.End then dragging = false end
      end)
    end
  end)
  titleBar.InputChanged:Connect(function(input)
    if input.UserInputType == Enum.UserInputType.MouseMovement then dragInput = input end
  end)
  UserInputService.InputChanged:Connect(function(input)
    if input == dragInput and dragging then
      local delta = input.Position - dragStart
      window.Position = UDim2.new(startPosition.X.Scale, startPosition.X.Offset + delta.X, startPosition.Y.Scale, startPosition.Y.Offset + delta.Y)
    end
  end)
end
makeDraggable(script.Parent.TopBar, script.Parent)`,
    other: { titleBar: ['handle'], window: ['frame'], input: ['input', 'movedInput', 'input2', 'input3', 'otherInput'] },
  },
  {
    name: 'helpers everybody has: named by what they do, their parameters do not name what is handed to them',
    source: `
local config = { AutoFarm = false, Range = 50 }
local function deepCopy(original)
  local copy = {}
  for key, value in pairs(original) do
    if type(value) == "table" then value = deepCopy(value) end
    copy[key] = value
  end
  return copy
end
local function shuffle(list)
  for i = #list, 2, -1 do
    local index = math.random(i)
    list[i], list[index] = list[index], list[i]
  end
  return list
end
local function split(text, separator)
  local parts = {}
  for part in string.gmatch(text, "([^" .. separator .. "]+)") do table.insert(parts, part) end
  return parts
end
local function formatTime(seconds)
  return string.format("%02d:%02d", math.floor(seconds / 60), seconds % 60)
end
local function identity(value) return value end
local backup = deepCopy(config)
print(config.Range, shuffle(split("a,b", ","))[1], formatTime(90), identity(backup.Range))`,
    other: { config: ['config', 'settings', 'options'], backup: ['copy', 'configCopy'], index: ['randomNumber', 'randomIndex'], copy: ['copy', 'result'] },
  },
  {
    name: 'settings are called like the element that changes them',
    source: `
local Library = loadstring(game:HttpGet("https://sirius.menu/rayfield"))()
local Window = Library:CreateWindow({ Name = "Farm" })
local mainTab = Window:CreateTab("Main")
local autoFarmEnabled = false
local selectedFruit = "Apple"
local flySpeed = 50
local fruitOptions = { "Apple", "Kiwi" }
mainTab:CreateToggle({ Name = "Auto Farm", Callback = function(enabled) autoFarmEnabled = enabled end })
mainTab:CreateDropdown({ Name = "Select Fruit", Options = fruitOptions, Callback = function(selected) selectedFruit = selected end })
mainTab:CreateSlider({ Name = "Fly Speed", Callback = function(value) flySpeed = value end })
while autoFarmEnabled do print(selectedFruit, flySpeed) task.wait() end`,
    other: { Library: ['Rayfield', 'Library'], value: ['flySpeed2', 'speed', 'newFlySpeed', 'value'], fruitOptions: ['fruitOptions', 'fruits'] },
  },
  {
    name: 'features of Roblox scripts',
    source: `
local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")
local TeleportService = game:GetService("TeleportService")
local LocalPlayer = Players.LocalPlayer
local config = { Speed = 20, Enabled = false }
local noclipConnection = RunService.Stepped:Connect(function()
  for _, part in pairs(LocalPlayer.Character:GetDescendants()) do
    if part:IsA("BasePart") then part.CanCollide = false end
  end
end)
local antiAfkConnection = LocalPlayer.Idled:Connect(function() print("idle") end)
local function saveConfig() writefile("hub.json", HttpService:JSONEncode(config)) end
local function rejoin() TeleportService:TeleportToPlaceInstance(game.PlaceId, game.JobId, LocalPlayer) end
local function jump() LocalPlayer.Character.Humanoid:ChangeState(Enum.HumanoidStateType.Jumping) end
local function tweenTo(targetCFrame)
  local tween = TweenService:Create(LocalPlayer.Character.HumanoidRootPart, TweenInfo.new(1), { CFrame = targetCFrame })
  tween:Play()
  return tween
end
local function sendWebhook(url, description)
  request({ Url = url, Method = "POST", Body = HttpService:JSONEncode({ embeds = { { description = description } } }) })
end
saveConfig()
tweenTo(CFrame.new(0, 5, 0))
sendWebhook("https://example.com", "started")
if config.Enabled then rejoin() else jump() end
noclipConnection:Disconnect()
antiAfkConnection:Disconnect()`,
    other: { config: ['config', 'settings', 'options'], targetCFrame: ['targetCFrame', 'cframe', 'goalCFrame'], part: ['part', 'descendant'] },
  },
  {
    name: 'functions with one effect: cancel, reset, set, make a record; stored in a field; called through pcall',
    source: `
local tween, target, isBusy, selectedId
local steps, api = {}, {}
local function cancelTween() if tween then tween:Cancel() end end
local function reset() target = nil isBusy = false end
local function createWaitPosition(position, timeout) return { Type = "WaitPosition", Position = position, Timeout = timeout or 5 } end
local function getMaxSpeed() return workspace.Track.Limit.Value * 2 end
api.GetMaxSpeed = getMaxSpeed
table.insert(steps, createWaitPosition(Vector3.new(1, 2, 3), 10))
tween = game:GetService("TweenService"):Create(workspace.Door, TweenInfo.new(1), { Transparency = 1 })
target, isBusy = workspace.Door, true
cancelTween()
cancelTween()
reset()
reset()
print(target, isBusy, getMaxSpeed(), steps, api)`,
    other: { selectedId: ['_', 'value', 'text', 'data'], steps: ['list', 'entries', 'items', 'steps', 'positions', 'waitPositions'], api: ['helpers', 'data', 'list', 'module', 'Module', 'api'], isBusy: ['isBusy', 'isEnabled', 'debounce', 'isActive'], target: ['target', 'door'], timeout: ['timeout'] },
  },
  {
    name: 'classes, their objects and instances made by a helper',
    source: `
local Inventory = {}
Inventory.__index = Inventory
function Inventory.new(player)
  local self = setmetatable({}, Inventory)
  self.Player = player
  return self
end
function Inventory:Count() return #self.Items end
local inventory = Inventory.new(game:GetService("Players").LocalPlayer)
local function create(className, properties)
  local instance = Instance.new(className)
  for key, value in pairs(properties) do instance[key] = value end
  return instance
end
local mainFrame = create("Frame", { Name = "Main", Size = UDim2.new(1, 0, 1, 0) })
local titleLabel = create("TextLabel", { Name = "Title", Text = "Hub", Parent = mainFrame })
print(inventory:Count(), titleLabel)`,
    other: { key: ['key', 'property', 'propertyName'], value: ['value', 'property'], Inventory: ['Class'], inventory: ['object'] }, // nothing in the code says what it is
  },
  {
    name: 'patterns name what they pick out',
    source: `
local response = game:HttpGet("https://example.com/auth")
local sessionToken = response:match('"session_token":"([^"]+)"')
local success = string.match(response, '"success":(%a+)')
local titleText = script.Parent:FindFirstChild("Title").Text
print(sessionToken, success, titleText)`,
  },
  {
    name: 'settings that UI elements show and change, a function that supplies the options of a dropdown',
    source: `
local Library = loadstring(game:HttpGet("https://sirius.menu/rayfield"))()
local Window = Library:CreateWindow({ Name = "Hub" })
local combatTab = Window:CreateTab("Combat")
local settings = {}
settings.AutoFarm = false
settings.TargetBoss = "None"
local function getBossOptions()
  local names = {}
  for _, enemy in pairs(workspace.Enemies:GetChildren()) do table.insert(names, enemy.Name) end
  return names
end
local function setSetting(key, value)
  settings[key] = value
  print("saved", key)
end
combatTab:CreateToggle({ Name = "Auto Farm", CurrentValue = settings.AutoFarm, Callback = function(enabled) settings.AutoFarm = enabled end })
combatTab:CreateDropdown({ Name = "Select Boss", Options = getBossOptions(), Callback = function(selected) settings.TargetBoss = selected end })
setSetting("Speed", 5)
setSetting("Mode", "Fast")
print(settings.AutoFarm, settings.TargetBoss)`,
    other: { Library: ['Rayfield', 'Library'], names: ['names', 'enemyNames', 'bossOptions'], setSetting: ['setSetting', 'updateSetting', 'setSettings', 'log', 'updateSettings'], key: ['key', 'settingName'] },
  },
  {
    name: 'aiming: enemies, the center of the screen, health, differences of coordinates',
    source: `
local Players = game:GetService("Players")
local LocalPlayer = Players.LocalPlayer
local camera = workspace.CurrentCamera
local function isEnemy(player) return player.Team ~= LocalPlayer.Team end
local function getScreenCenter() return Vector2.new(camera.ViewportSize.X / 2, camera.ViewportSize.Y / 2) end
local function getHealthPercent(humanoid) return humanoid.Health / humanoid.MaxHealth end
local screenCenter = getScreenCenter()
for _, player in ipairs(Players:GetPlayers()) do
  if isEnemy(player) then
    local head, root = player.Character.Head, player.Character.HumanoidRootPart
    local deltaX = head.Position.X - root.Position.X
    print(screenCenter, deltaX, deltaX * 2, getHealthPercent(player.Character:FindFirstChildOfClass("Humanoid")))
  end
end`,
    other: { root: ['humanoidRootPart', 'rootPart', 'root'], getHealthPercent: ['getHealthPercent', 'calculateHealthPercent'] },
  },
  {
    name: 'limits: at least or at most depends on what happens when the comparison is true',
    source: `
local minLevel, maxAttempts, maxDistance = 10, 3, 60
local function attack(level, distance)
  if level < minLevel then return end
  if distance > maxDistance then return false end
  local attempts = 0
  while true do
    attempts = attempts + 1
    if attempts >= maxAttempts then break end
  end
  return attempts
end
print(attack(game.Players.LocalPlayer.leaderstats.Level.Value, (workspace.Door.Position - workspace.Key.Position).Magnitude))`,
    other: { attack: ['getAttempts', 'findAttempts', 'findCount', 'getCount', 'attack'], attempts: ['count', 'attempts'], maxAttempts: ['maxCount', 'maxAttempts'], maxDistance: ['maxDistance', 'range'] },
  },
  {
    name: 'functions that only stop the script, connect an event or add up the bytes of a text',
    source: `
local depth = 0
local function crash()
  depth = depth + 1
  return crash()
end
local function calculateChecksum(text)
  local total = 0
  for i = 1, #text do total = total + string.byte(text, i) end
  return total % 256
end
local function connectActivated() return script.Parent.Activated:Connect(function() print("used") end) end
if calculateChecksum(game.JobId) ~= 17 then crash() end
local activatedConnection = connectActivated()
print(activatedConnection.Connected)`,
    other: { depth: ['count', 'depth'] },
  },
  {
    name: 'the same name again: another function, or the older variable is done with',
    source: `
local Players = game:GetService("Players")
local LocalPlayer = Players.LocalPlayer
local character = LocalPlayer.Character or LocalPlayer.CharacterAdded:Wait()
local remotes = game:GetService("ReplicatedStorage").Remotes
local function getRoot(character) return character and character:FindFirstChild("HumanoidRootPart") end
local function buy(itemName)
  local args = { "Buy", itemName }
  remotes.Shop:FireServer(unpack(args))
  local args = { "Equip", itemName }
  remotes.Backpack:FireServer(unpack(args))
  local success, err = pcall(function() remotes.Save:InvokeServer() end)
  if not success then warn(err) end
  local success, err = pcall(function() remotes.Load:InvokeServer() end)
  if not success then warn(err) end
end
buy("Sword")
print(getRoot(character))`,
    other: { buy: ['buy', 'buyItem', 'equip', 'equipItem', 'handleBuy', 'handleShop', 'fireShop', 'shop'], itemName: ['itemName', 'item', 'text', 'name', 'arg1'], getRoot: ['getRoot', 'getHumanoidRootPart'], remotes: ['remotes', 'Remotes'] },
  },
  {
    name: 'two results that are both needed keep apart',
    source: `
local success, err = pcall(function() workspace.Door:Destroy() end)
local ok, message = pcall(function() workspace.Key:Destroy() end)
print(success, err, ok, message)`,
  },
  {
    name: 'results of tests, the present value of a variable, attributes, labels, matches',
    source: `
local mode = "Slow"
local folder = workspace.Eggs
local function isValidPosition(position) return position.Y > 0 and position.Y < 500 end
local function waitForMode()
  local currentMode = mode
  repeat task.wait() until mode ~= currentMode
end
local function findEgg(eggName)
  for _, tool in ipairs(game.Players.LocalPlayer.Backpack:GetChildren()) do
    if tool:IsA("Tool") and tool:GetAttribute("EggName") == eggName then return tool end
  end
end
local function setMode(newMode) mode = newMode end
script.Parent.Activated:Connect(function()
  local isValid = isValidPosition(folder:GetPivot().Position)
  if not isValid then return end
  local tool = findEgg("Common Egg")
  local toolName = tool.Name:match("^(.-) %[")
  local elapsedTimeText = "Elapsed Time: " .. os.date("%X")
  print(toolName, #toolName, elapsedTimeText, elapsedTimeText)
  if mode == "Fast" then waitForMode() end
  if mode == "Smart" then setMode("Slow") end
end)`,
    other: { folder: ['folder', 'Eggs', 'eggs', 'eggsFolder'], waitForMode: ['waitForMode', 'waitFor'], newMode: ['newMode', 'value', 'text', 'mode2', 'currentMode', 'mode'],
      findEgg: ['findEgg', 'findTool', 'getTool', 'findToolByEggName'], isValid: ['isValid', 'isValidPosition'], tool: ['tool', 'egg'] },
  },
  {
    name: 'tables by the sort of things in them, by their key and by what is looked for; fields of an embed',
    source: `
local LocalPlayer = game:GetService("Players").LocalPlayer
local remote = game:GetService("ReplicatedStorage").Remotes.Inventory
local swords, bloxFruits, enemyNames = {}, {}, {}
local dataByPlaceId = { [2753915549] = { Sea = 1 }, [4442272183] = { Sea = 2 } }
local function sortInventory()
  for _, inventoryEntry in pairs(remote:InvokeServer("getInventory")) do
    if inventoryEntry.Type == "Sword" then
      swords[inventoryEntry.Name] = inventoryEntry
    elseif inventoryEntry.Type == "Blox Fruit" then
      table.insert(bloxFruits, inventoryEntry)
    end
  end
end
local function holds(toolName) return LocalPlayer.Backpack:FindFirstChild(toolName) ~= nil end
sortInventory()
for _, enemy in ipairs(workspace.Enemies:GetChildren()) do
  if table.find(enemyNames, enemy.Name) then enemy:Destroy() end
end
local swordsField = { name = "Swords", value = tostring(#bloxFruits) }
local seaField = { name = "Sea", value = tostring(dataByPlaceId[game.PlaceId]) }
print(holds("Katana"), swordsField, seaField)`,
    other: { remote: ['remote', 'Inventory', 'inventoryRemote', 'inventory'], sortInventory: ['sortInventory', 'getInventory'], inventoryEntry: ['inventoryEntry', 'item', 'entry', 'inventoryItem', 'responseEntry'],
      holds: ['holds', 'hasTool', 'hasChild'] },
  },
  {
    name: 'flags: a loop that only waits does not run as long as its flag is set, two events say what it is',
    source: `
local GuiService = game:GetService("GuiService")
local tool = script.Parent
local isMenuOpen = false
local isEquipped = false
local isBusy = false
local function click(button)
  while isMenuOpen do
    task.wait()
  end
  while isBusy do
    task.wait(0.1)
  end
  isBusy = true
  if isEquipped then
    button:Activate()
  end
  isBusy = false
end
GuiService.MenuOpened:Connect(function()
  isMenuOpen = true
end)
GuiService.MenuClosed:Connect(function()
  isMenuOpen = false
end)
tool.Equipped:Connect(function()
  isEquipped = true
end)
tool.Unequipped:Connect(function()
  isEquipped = false
end)
click(tool.Button)
click(tool.OtherButton)`,
    other: { click: ['activateButton'] },
  },
  {
    name: 'switches: named by the texts that say what is on, one-way flags are none',
    source: `
local UserInputService = game:GetService("UserInputService")
local LocalPlayer = game:GetService("Players").LocalPlayer
local aimbotEnabled = false
local flyEnabled = false
local killAuraEnabled = false
local isReady = false
UserInputService.InputBegan:Connect(function(input)
  if input.KeyCode == Enum.KeyCode.F then
    aimbotEnabled = not aimbotEnabled
    print("Aimbot", aimbotEnabled and "enabled" or "disabled")
  elseif input.KeyCode == Enum.KeyCode.G then
    flyEnabled = not flyEnabled
    if flyEnabled then warn("Fly: ON") else warn("Fly: OFF") end
  elseif input.KeyCode == Enum.KeyCode.H then
    killAuraEnabled = not killAuraEnabled
    script.Parent.Status.Text = "Kill Aura " .. (killAuraEnabled and "ON" or "OFF")
  end
end)
local function load()
  local failed = false
  local success = pcall(function() workspace.Map:Destroy() end)
  if not success then failed = true end
  local ok = pcall(function() workspace.Sky:Destroy() end)
  if not ok then failed = true end
  if failed then LocalPlayer:Kick("Error") end
end
task.spawn(function()
  repeat task.wait() until isReady
  if aimbotEnabled or flyEnabled or killAuraEnabled then print("on") end
end)
load()
isReady = true`,
    other: { load: ['load', 'loadMap', 'kick', 'kickPlayer', 'removeMap', 'destroyMap'], success: ['success', 'ok'], ok: ['ok', 'success', 'succeeded'], },
  },
  {
    name: 'globals that a local keeps, answers to requests, services from a helper, numbers by what they are good for',
    source: `
local syn = syn
local fluxus = fluxus
local getService = function(serviceName) return cloneref(game:GetService(serviceName)) end
local TweenService = getService("TweenService")
local HttpService = getService("HttpService")
local sendRequest = syn and syn.request or fluxus and fluxus.request
local function fetchBody(url)
  local response = sendRequest({ Url = url, Method = "GET" })
  return response.Body
end
local function tweenTo(part, position)
  local speed = 250
  if part.Anchored then speed = 100 end
  local distance = (part.Position - position).Magnitude
  local duration = distance / speed
  TweenService:Create(part, TweenInfo.new(duration), { Position = position }):Play()
end
local function getHash(text)
  local hash = 7
  for i = 1, #text do hash = (hash * 31 + string.byte(text, i)) % 2147483647 end
  return hash
end
local function isBagFull(percent)
  local percent = percent or 90
  return workspace.Pollen.Value >= workspace.Capacity.Value * percent / 100
end
print(HttpService:UrlEncode("a b"), fetchBody("https://example.com"), getHash("a"), isBagFull(50), tweenTo(workspace:GetChildren()[1], workspace.Goal.Position))`,
    other: { getService: ['getService'], sendRequest: ['sendRequest', 'httpRequest', 'request'], fetchBody: ['fetchBody', 'getBody'], tweenTo: ['tweenTo', 'tweenPart', 'tweenToPosition', 'tween', 'moveTo', 'movePart'],
      getHash: ['getHash', 'hashText', 'findHash', 'calculateHash'], isBagFull: ['isBagFull', 'check', 'isFull', 'hasPollen', 'isPollenFull', 'fn1', 'canAfford'], position: ['position', 'targetPosition'], part: ['part', 'child', 'object'], serviceName: ['serviceName', 'name'] },
  },
  {
    name: 'bit operations and the helpers of a hash function in plain arithmetic',
    source: String.raw`
local constants = { 1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221, 3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580 }
local function bxor(a, b)
  local result, bitValue = 0, 1
  while a > 0 or b > 0 do
    if a % 2 ~= b % 2 then result = result + bitValue end
    a = math.floor(a / 2)
    b = math.floor(b / 2)
    bitValue = bitValue * 2
  end
  return result
end
local function band(a, b) return (a + b - bxor(a, b)) / 2 end
local function bnot(number) return 4294967295 - number end
local function lshift(number, shift) return number * 2 ^ shift % 4294967296 end
local function rshift(number, shift) return math.floor(number % 4294967296 / 2 ^ shift) end
local function rrotate(number, shift) return (rshift(number, shift) + lshift(number, 32 - shift)) % 4294967296 end
local function toHex(text)
  return (string.gsub(text, ".", function(char) return string.format("%02x", string.byte(char)) end))
end
local function numberToBytes(number, count)
  local bytes = ""
  for _ = 1, count do
    bytes = string.char(number % 256) .. bytes
    number = math.floor(number / 256)
  end
  return bytes
end
local function padMessage(text, length)
  return text .. "\128" .. string.rep("\0", 64 - (length + 9) % 64) .. numberToBytes(8 * length, 8)
end
local function mix(text)
  local message = padMessage(text, #text)
  local hash = 7
  for i = 1, #message do
    hash = bxor(rrotate(hash, 7), band(bnot(hash), constants[i % 16 + 1])) + string.byte(message, i)
  end
  return hash
end
print(toHex(numberToBytes(mix("abc"), 4)), rshift(12, 2))`,
    other: { constants: ['sha256Constants'], result: ['result', 'total'], mix: ['mix', 'getHash', 'hashText', 'calculateChecksum', 'findHash', 'calculateHash'], message: ['message', 'text', 'paddedText', 'paddedMessage'] },
  },
  {
    name: 'names that the use of the variable speaks against are not given',
    source: `
local reasons = {}
local function addSlider(options, callback)
  local max = tonumber(options.Max) or 100
  local value = tonumber(options.Default) or 0
  local label = Instance.new("TextLabel")
  if value < 5 then value = max / 2 end
  label.Text = max
  callback(value)
end
local function check(name)
  if not workspace:FindFirstChild(name) then
    reasons[#reasons + 1] = name .. " is missing"
  end
end
addSlider({ Max = "50", Default = "5", Rounding = 1 }, print)
check("Map")
check("Sky")
if #reasons > 0 then game.Players.LocalPlayer:Kick(reasons) end`,
    other: { reasons: ['reasons', 'list', 'messages', 'texts', 'items', 'missing', 'lines', 'errors'], max: ['max', 'maxNumber', 'number', 'maxValue', 'maximum'], value: ['value', 'default', 'number', 'defaultValue', 'defaultNumber', 'current'],
      addSlider: ['addSlider', 'createLabel', 'addLabel', 'createSlider', 'createTextLabel', 'setText'], options: ['options', 'data', 'config', 'settings', 'slider'], label: ['label', 'textLabel', 'maxLabel'], check: ['check', 'collectReasons', 'checkMap', 'checkChild', 'addReason', 'handleChildName'], name: ['name', 'childName'] },
  },
  {
    name: 'parameters with a default are called what they are kept as, decimals and numbers of string.format',
    source: `
local module = {}
function module.onClick(callback)
  local callback = callback or function() end
  callback(1)
end
function module.add(number)
  local number = number or 0
  print(number + 1)
end
function module.format(number, decimals)
  return tonumber(string.format("%." .. (decimals or 1) .. "f", number))
end
function module.shade(color)
  return color:ToHSV()
end
return module`,
    other: { module: ['module', 'Module', 'helpers'] },
  },
  {
    name: 'the lower and the upper limit of a value',
    source: `
local humanoid = script.Parent:WaitForChild("Humanoid")
function clampHealth(health, minHealth, maxHealth)
  if health < minHealth then return minHealth end
  if maxHealth < health then return maxHealth end
  return health
end
function limitHealth(health, minHealth, maxHealth)
  return health < minHealth and minHealth or health > maxHealth and maxHealth or health
end
function keepHealth(health, minHealth, maxHealth)
  if health < minHealth then health = minHealth elseif health > maxHealth then health = maxHealth end
  print(health)
end
clampHealth(humanoid.Health, 0, 100)
limitHealth(humanoid.Health, 0, 100)
keepHealth(humanoid.Health, 0, 100)`,
  },
  {
    name: 'the next piece of a text',
    source: `
local function decode(contents)
  local position = 0
  local function readText(length)
    length = length or 1
    position = position + length
    return contents:sub(position - length + 1, position)
  end
  local count = tonumber(readText(2))
  return readText(count), readText()
end
print(decode(readfile("settings.txt")))`,
    other: { position: ['position', 'endIndex', 'index', 'offset'], decode: ['decode', 'readText2', 'getText', 'parse', 'readContents', 'getContents', 'formatContents', 'formatText'], count: ['count', 'number', 'length2', 'result'] },
  },
  {
    name: 'code that is decoded again and again',
    source: `
local function run(code)
  while isEncoded(code) do code = decode(code) end
  local module = loadstring(code)()
  module.start()
end
run(readfile("main.lua"))`,
    other: { code: ['code', 'contents'], run: ['run', 'runCode'], module: ['module', 'loadedModule'] },
  },
];

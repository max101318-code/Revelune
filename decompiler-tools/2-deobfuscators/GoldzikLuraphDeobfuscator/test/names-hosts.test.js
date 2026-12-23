'use strict';
/*
 * Names in scripts for FiveM, Counter-Strike (LuaJIT) and plain Lua hosts.
 *   1. The snippets below are written with the names we want. The names are thrown away, lib/dec/names.js has to find them again.
 *   2. Renaming never changes what a program does: random programs are renamed and run.
 *   3. The hand-written scripts in test/names/originals: the share of names that the author would recognise must not drop.
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { renameLocals, conflicts } = require('../lib/dec/names');
const { blind, measure } = require('./bench/names');
const { randomProgram } = require('./names/random');
const { run, same, difference } = require('./names/run');
const { Suite } = require('./harness');

const suite = new Suite('names of other hosts');

// ---- snippets ---------------------------------------------------------------------------------------------------------
// Variables called any, any2, ... are not compared.

const SNIPPETS = {
  generic: ['lua51', `
    local ffi = require("ffi")
    local bit = require("bit")
    print(ffi.new("int[1]"), bit.band(1, 2))
    function clamp(any)
      return any
    end
    print(clamp(3))`],
  'lists that are filled by position': ['lua51', `
    local any = { "a", "b" }
    local entries = {}
    for i = 1, #any do
      entries[#entries + 1] = { text = any[i], position = i }
    end
    print(entries)`],
  'objects of a host class': ['lua51', `
    local creature = Creature.new(12)
    print(creature:getName(), creature:getName())`],
  'length of a vector': ['fivem', `
    local ped = PlayerPedId()
    local coords = GetEntityCoords(ped)
    local distance = #(coords - vector3(1.0, 2.0, 3.0))
    if distance < 10 then
      print(distance)
    end`],
  'formulas everybody writes with the same letters': ['lua51', `
    local function lerp(a, b, t)
      return a + (b - a) * t
    end
    local function clamp(value, min, max)
      return math.max(min, math.min(max, value))
    end
    local function getDistance(x1, y1, x2, y2)
      local deltaX, deltaY = x2 - x1, y2 - y1
      return math.sqrt(deltaX * deltaX + deltaY * deltaY)
    end
    local function calculateAngle(x1, y1, x2, y2)
      return math.deg(math.atan2(y2 - y1, x2 - x1))
    end
    local function rgbaToHex(r, g, b, a)
      return string.format("%02x%02x%02x%02x", r, g, b, a)
    end
    print(lerp(1, 2, 0.5), clamp(5, 1, 3), getDistance(1, 2, 3, 4), calculateAngle(1, 2, 3, 4), rgbaToHex(1, 2, 3, 4))`],
  'modules that a helper loads': ['lua51', `
    local function tryRequire(moduleName)
      local success, any = pcall(require, moduleName)
      if success then return any end
      return nil, any
    end
    local http = tryRequire("socket.http")
    local success, lfs = pcall(require, "lfs")
    if not http or not success then error("missing") end
    local body, statusCode = http.request("http://localhost/")
    print(body, statusCode, lfs.currentdir())`],
  'files, paths and the characters of a text': ['lua51', `
    local scriptsDirectory = Engine.getScriptsDirectory() .. "/"
    local path = scriptsDirectory .. "settings.txt"
    local function fileExists(path)
      local file = io.open(path, "r")
      if file then
        file:close()
        return true
      end
      return false
    end
    local function writeFile(path, text)
      local file = assert(io.open(path, "w"))
      file:write(text)
      file:close()
    end
    if not fileExists(path) then writeFile(path, "volume=3") end
    local count = 0
    for i = 1, #path do
      local char = path:sub(i, i)
      if char == "/" or char == "." then count = count + 1 end
    end
    print(count)`],
  'functions that swap the globals of the script': ['lua51', `
    local any = debugPrint
    local function disablePrint()
      function print() end
      function debugPrint() end
    end
    local function restorePrint()
      debugPrint = any
      print = print
    end
    local function runCode(code, message)
      local success, chunk = pcall(load, code)
      if success and chunk then
        chunk()
      else
        Client.showMessage(message)
      end
    end
    disablePrint()
    runCode("return 1", "The code could not be run")
    restorePrint()`],
  'what the lines of a settings file hold': ['lua51', `
    local function parseConfig(text)
      local any = {}
      for line in text:gmatch("[^\\r\\n]+") do
        local key, value = line:match("([^=]+)=(.+)")
        if key then any[key] = value end
      end
      return any
    end
    print(parseConfig("a=1"))`],
  'functions that change the state of the script': ['lua51', `
    local messages = { WELCOME = "Thank you for using this script", FAILED = "The file could not be loaded" }
    local function toggleAutoFarm()
      State.autoFarmEnabled = not State.autoFarmEnabled
      print(messages.WELCOME)
    end
    local function showMessage(message)
      print(message)
      Client.showMessage(message)
    end
    local function isSamePosition(any, any2)
      return any.x == any2.x and any.y == any2.y and any.z == any2.z
    end
    toggleAutoFarm()
    showMessage(messages.FAILED)
    print(isSamePosition({}, {}))`],
  'values of an SQL statement': ['fivem', `
    local function addStaffLog(action, staffName, reason)
      exports.oxmysql:execute("INSERT INTO staff_logs (action, staff_name, reason, created) VALUES (?, ?, ?, NOW())", { action, staffName, reason })
      print(#staffName)
    end
    local rows = exports.oxmysql:query_async("SELECT id, name FROM doors WHERE owner = ?", { 5 })
    local money = exports.oxmysql:scalar_async("SELECT money FROM users WHERE id = ?", { 5 })
    addStaffLog("open", "Joe", "none")
    print(rows, money)`],
  'waiting, seconds and events that are called like their value': ['fivem', `
    CreateThread(function()
      while true do
        local sleep = 1000
        if IsPedInAnyVehicle(PlayerPedId(), false) then sleep = 5 end
        Wait(sleep)
      end
    end)
    AddEventHandler("hud:Hunger", function(hunger) SendNUIMessage({ value = hunger }) end)
    AddEventHandler("hud:wanted", function(seconds) Wanted = GetGameTimer() + seconds * 1000 end)`],
  'colours in hexadecimal': ['fivem', `
    local function hexToRgb(hex)
      return tonumber(hex:sub(1, 2), 16), tonumber(hex:sub(3, 4), 16), tonumber(hex:sub(5, 6), 16)
    end
    local r, g, b = hexToRgb(Theme.main)
    local accentR, accentG, accentB = hexToRgb(Theme.accent)
    print(r, g, b, accentR, accentG, accentB)`],
  'places on the screen': ['luajit', `
    local function isMouseOver(x, y, width, height)
      local mouseX, mouseY = ui.mouse_position()
      return mouseX >= x and mouseX <= x + width and mouseY >= y and mouseY <= y + height
    end
    local function drawRoundedRectangle(x, y, width, height, r, g, b, a, radius)
      renderer.rectangle(x + radius, y, width - radius * 2, height, r, g, b, a)
      renderer.circle(x + radius, y + radius, r, g, b, a, radius, 180, 0.25)
      renderer.circle(x + width - radius, y + radius, r, g, b, a, radius, 90, 0.25)
    end
    print(isMouseOver(5, 5, 100, 20))
    drawRoundedRectangle(1, 2, 3, 4, 255, 255, 255, 255, 6)`],
  'flags of a player and one call for many things': ['luajit', `
    local mode = ui.new_checkbox("AA", "Other", "Mode")
    local function setVisible(isVisible)
      ui.set_visible(Refs.first, isVisible)
      ui.set_visible(Refs.second, isVisible)
      ui.set_visible(Refs.third, isVisible)
    end
    local isOnGround = bit.band(entity.get_prop(entity.get_local_player(), "m_fFlags"), 1) == 1
    local isInAir = bit.band(entity.get_prop(entity.get_local_player(), "m_fFlags"), 1) == 0
    setVisible(ui.get(mode) and isOnGround or isInAir)`],
  'texts and bytes': ['lua51', `
    local function encrypt(text, key)
      local output = ""
      for i = 1, #text do
        local any = (i - 1) % #key + 1
        output = output .. string.char((text:sub(i, i):byte() + key:sub(any, any):byte() - 130) % 26 + 65)
      end
      return output
    end
    local function split(text, separator)
      local parts, any, any2, any3 = {}, 1, text:find(separator, 1, true)
      while any2 do
        table.insert(parts, text:sub(any, any2 - 1))
        any = any3 + 1
        any2, any3 = text:find(separator, any, true)
      end
      table.insert(parts, text:sub(any))
      return parts
    end
    local function toBoolean(text)
      return text == "true"
    end
    local function contains(list, value)
      for i = 1, #list do
        if list[i] == value then return true end
      end
      return false
    end
    print(encrypt("a", "b"), split("a,b", ","), toBoolean("x"), contains({}, 5))`],
  'options, settings and tables by enum': ['lua51', `
    local function any(options)
      if options.ignoreNpcs == nil then options.ignoreNpcs = false end
      if options.ignorePlayers == nil then options.ignorePlayers = true end
      return Map.walk(options)
    end
    local vocations = { [Enums.Vocations.KNIGHT] = { text = "EK" }, [Enums.Vocations.DRUID] = { text = "ED" } }
    local function extendPath(patterns, path)
      for _, pattern in ipairs(patterns) do path = path .. ";" .. pattern end
      return path
    end
    package.path = extendPath({ "lua/?.lua", "lua/socket/?.lua" }, package.path)
    any({})
    print(vocations[Any])`],
  'helpers for tables, paths and versions': ['lua51', `
    local separator = package.config:sub(1, 1)
    local function joinPath(...)
      return table.concat({ ... }, separator)
    end
    local function deepCopy(original)
      if type(original) ~= "table" then return original end
      local copy = {}
      for key, value in pairs(original) do copy[deepCopy(key)] = deepCopy(value) end
      return setmetatable(copy, getmetatable(original))
    end
    local function applyDefaults(target, defaults)
      for key, default in pairs(defaults) do
        if type(default) == "table" and type(target[key]) == "table" then applyDefaults(target[key], default)
        elseif target[key] == nil then target[key] = default end
      end
      return target
    end
    local function compareVersions(version, otherVersion)
      local digits, digits2 = {}, {}
      for any in version:gmatch("%d+") do digits[#digits + 1] = tonumber(any) end
      for any2 in otherVersion:gmatch("%d+") do digits2[#digits2 + 1] = tonumber(any2) end
      for i = 1, math.max(#digits, #digits2) do
        if (digits[i] or 0) ~= (digits2[i] or 0) then return (digits[i] or 0) > (digits2[i] or 0) and 1 or -1 end
      end
      return 0
    end
    local function padNumber(number)
      return string.format("%02d", number)
    end
    print(joinPath("a", "b"), deepCopy({}), applyDefaults({}, {}), compareVersions("1.2", "1.10"), padNumber(5))`],
  'places and directions': ['lua51', `
    local directions = { { x = 0, y = -1 }, { x = 1, y = 0 }, { x = 0, y = 1 }, { x = -1, y = 0 } }
    local function positionToString(position)
      return position.x .. "," .. position.y .. "," .. position.z
    end
    local function isSamePosition(any, any2)
      if not any or not any2 then return false end
      return any.x == any2.x and any.y == any2.y and any.z == any2.z
    end
    local function getDirection(from, to)
      if from.x == to.x then
        if to.y < from.y then return 0 end
        return 2
      end
      if from.x < to.x then return 1 end
      return 3
    end
    local function getDistance(position, otherPosition)
      return math.max(math.abs(position.x - otherPosition.x), math.abs(position.y - otherPosition.y))
    end
    print(getDistance(Here, There))
    local function isInRange(any3, any4)
      if not any3 then return false end
      local deltaX, deltaY = math.abs(any3.x - any4.x), math.abs(any3.y - any4.y)
      return deltaX <= 7 and deltaY <= 5 and any3.z == any4.z
    end
    print(isInRange(Here, There))
    for _, direction in ipairs(directions) do print(direction.x, direction.y) end
    print(positionToString(Here), isSamePosition(Here, There), getDirection(Here, There))`],
  'what a function switches, sends and gives on': ['lua51', `
    local any = false
    local function start(any2)
      if any then return end
      any = true
      Client.showMessage(any2)
      Engine.enableCaveBot(false)
    end
    local function stop()
      if not any then return end
      any = false
      Sound.stop()
      Engine.enableCaveBot(true)
    end
    local function sendWebhook(any3)
      local command = 'curl -s -X POST -d "' .. any3 .. '" ' .. Config.WEBHOOK_URL
      os.execute(command)
    end
    local function contains(text, word)
      return text:find(word, 1, true) ~= nil
    end
    print(start("on"), stop(), sendWebhook("{}"), contains("a", "b"))`],
  'operators, words of a text and former values': ['lua51', `
    local function setValue(key, value)
      local oldValue = Values[key]
      Values[key] = value
      return oldValue ~= value
    end
    local any, operator, any2 = Input:match("(%d+)([-+*])(%d+)")
    local result
    if operator == "+" then result = any + any2
    elseif operator == "-" then result = any - any2
    else result = any * any2 end
    local function getByPath(root, path)
      local value = root
      for part in path:gmatch("[^%.]+") do value = value[part] end
      return value
    end
    print(result, setValue("a", 1), getByPath(Values, "a.b"))`],
  'natives that belong together': ['fivem', `
    local function loadModel(any)
      RequestModel(any)
      while not HasModelLoaded(any) do Wait(0) end
    end
    local function notify(any2)
      SetNotificationTextEntry("STRING")
      AddTextComponentString(any2)
      DrawNotification(false, true)
    end
    local function openGarageMenu()
      lib.showContext("garage_menu")
    end
    local function teleportToWaypoint()
      local blip = GetFirstBlipInfoId(8)
      local any3 = GetBlipInfoIdCoord(blip)
      SetEntityCoords(PlayerPedId(), any3.x, any3.y, any3.z)
    end
    loadModel("adder")
    notify("ready")
    openGarageMenu()
    teleportToWaypoint()`],
  'questions about the menu and the weapon': ['luajit', `
    local doubleTap, doubleTapKey = ui.reference("RAGE", "Aimbot", "Double tap")
    local function isDoubleTapActive()
      return ui.get(doubleTap) and ui.get(doubleTapKey)
    end
    local function canShoot(any)
      return globals.curtime() >= entity.get_prop(any, "m_flNextAttack")
    end
    print(isDoubleTapActive(), canShoot(entity.get_local_player()))`],
  'a default takes over the name of the parameter': ['lua51', `
    local function any(callback, duration)
      local duration = duration or 1000
      for _ = 1, 9 do wait(duration) end
      callback(duration)
    end
    any(print, 5)`],
  'results of one call are numbered together': ['luajit', `
    local any = ui.new_color_picker("AA", "Other", "First")
    client.set_event_callback("paint", function()
      local r, g, b, a = ui.get(any)
      renderer.text(1, 1, r, g, b, a, "", 0, "x")
      if a > 1 then
        local r2, g2, b2 = Colors.read()
        renderer.text(1, 1, r2, g2, b2, 255, "", 0, "x")
      end
    end)`],
  'a parameter may be called source': ['fivem', `
    RegisterCommand("heal", function(source, args, rawCommand)
      print(source, args[1], rawCommand)
    end)`],
  'but not in a function that needs the global': ['fivem', `
    RegisterCommand("heal", function(any, args)
      print(any, source, args[1])
    end)`],
};

for (const [title, [target, source]] of Object.entries(SNIPPETS)) {
  suite.test(title, () => {
    const ast = parse(source), wanted = blind(ast);
    renameLocals(ast, { target });
    const text = printer.make({ name: b => b.name }).blk(ast.main.body);
    for (const [b, name] of wanted) {
      if (/^any\d*$/.test(name)) continue;
      if (b.name !== name) throw new Error(`${name} became ${b.name} in\n${text}`);
    }
    if (conflicts(ast.main).size) throw new Error(`conflicting names in\n${text}`);
  });
}

suite.test('the global source stays visible', () => {
  const ast = parse(SNIPPETS['but not in a function that needs the global'][1]);
  blind(ast);
  renameLocals(ast, { target: 'fivem' });
  const text = printer.make({ name: b => b.name }).blk(ast.main.body);
  if (!/print\(\w+, source, \w+\[1\]\)/.test(text) || /function\(source/.test(text)) throw new Error(text);
});

suite.test('fields that are no names', () => {
  renameLocals(parse('local function f(t, v) t["?"] = v t["?"] = v end f({}, 1)'), { target: 'lua51' });
});

// ---- behaviour ----------------------------------------------------------------------------------------------------------

for (let seed = 1; seed <= 60; seed++) {
  const source = randomProgram(seed, { size: 30, luau: false });
  for (const target of ['lua51', 'luajit', 'fivem']) {
    suite.test(`random program ${seed} for ${target}`, () => {
      const ast = parse(source);
      blind(ast);
      renameLocals(ast, { target });
      const renamed = printer.make({ name: b => b.name }).blk(ast.main.body);
      const a = run(source, { profile: 'lua51' }), b = run(renamed, { profile: 'lua51' });
      if (!same(a, b)) throw new Error(`${difference(a, b)}\n${renamed}`);
    });
  }
}

// ---- hand-written scripts ---------------------------------------------------------------------------------------------------

// Share of names in percent that are the author's or have a word in common with them.
const RECOGNISED = { fivem: 62, luajit: 66, lua51: 52 };

for (const [target, share] of Object.entries(RECOGNISED)) {
  const directory = path.join(__dirname, 'names', 'originals', target);
  const rows = fs.readdirSync(directory).flatMap(file => measure(fs.readFileSync(path.join(directory, file), 'latin1'), target).rows);
  const good = rows.filter(r => r.kind === 'exact' || r.kind === 'same' || r.kind === 'part').length * 100 / rows.length;
  suite.check(`names in ${target} scripts`, good >= share, `${good.toFixed(1)} % recognisable, expected at least ${share} %`);
}

suite.finish();

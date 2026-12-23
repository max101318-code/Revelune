local JSON = require("JSON")

local VERSION = "1.4.2"
local BASE_PATH = os.getenv("APPDATA") or "."
local SEPARATOR = package.config:sub(1, 1)

local Store = {}
Store.__index = Store

local function fileExists(path)
	local file = io.open(path, "r")
	if file then
		file:close()
		return true
	end
	return false
end

local function readFile(path)
	local file, err = io.open(path, "rb")
	if not file then
		return nil, err
	end
	local content = file:read("*a")
	file:close()
	return content
end

local function writeFile(path, content)
	local file, err = io.open(path, "wb")
	if not file then
		return false, err
	end
	file:write(content)
	file:close()
	return true
end

local function joinPath(...)
	return table.concat({ ... }, SEPARATOR)
end

local function deepCopy(original)
	if type(original) ~= "table" then
		return original
	end
	local copy = {}
	for key, value in pairs(original) do
		copy[deepCopy(key)] = deepCopy(value)
	end
	return setmetatable(copy, getmetatable(original))
end

local function mergeTables(target, source)
	for key, value in pairs(source) do
		if type(value) == "table" and type(target[key]) == "table" then
			mergeTables(target[key], value)
		elseif target[key] == nil then
			target[key] = value
		end
	end
	return target
end

local function compareVersions(version1, version2)
	local parts1, parts2 = {}, {}
	for part in version1:gmatch("%d+") do
		parts1[#parts1 + 1] = tonumber(part)
	end
	for part in version2:gmatch("%d+") do
		parts2[#parts2 + 1] = tonumber(part)
	end
	for i = 1, math.max(#parts1, #parts2) do
		local a, b = parts1[i] or 0, parts2[i] or 0
		if a ~= b then
			return a > b and 1 or -1
		end
	end
	return 0
end

local function serialize(value, indent)
	indent = indent or 0
	local valueType = type(value)
	if valueType == "string" then
		return string.format("%q", value)
	elseif valueType == "table" then
		local lines = {}
		local padding = string.rep("  ", indent + 1)
		local keys = {}
		for key in pairs(value) do
			keys[#keys + 1] = key
		end
		table.sort(keys, function(a, b)
			return tostring(a) < tostring(b)
		end)
		for _, key in ipairs(keys) do
			lines[#lines + 1] = padding .. "[" .. serialize(key) .. "] = " .. serialize(value[key], indent + 1)
		end
		return "{\n" .. table.concat(lines, ",\n") .. "\n" .. string.rep("  ", indent) .. "}"
	end
	return tostring(value)
end

function Store.new(name, defaults)
	local self = setmetatable({}, Store)
	self.path = joinPath(BASE_PATH, name .. ".json")
	self.defaults = defaults
	self.data = deepCopy(defaults)
	self.listeners = {}
	self:load()
	return self
end

function Store:load()
	if not fileExists(self.path) then
		self:save()
		return
	end
	local content = readFile(self.path)
	local ok, decoded = pcall(JSON.decode, content)
	if not ok or type(decoded) ~= "table" then
		print("corrupted config: " .. tostring(decoded))
		writeFile(self.path .. ".bak", content)
		return
	end
	if decoded.version and compareVersions(decoded.version, VERSION) < 0 then
		decoded.version = VERSION
	end
	self.data = mergeTables(decoded, self.defaults)
end

function Store:save()
	return writeFile(self.path, JSON.encode(self.data))
end

function Store:get(path)
	local node = self.data
	for key in path:gmatch("[^%.]+") do
		if type(node) ~= "table" then
			return nil
		end
		node = node[key]
	end
	return node
end

function Store:set(key, value)
	local oldValue = self.data[key]
	self.data[key] = value
	if oldValue ~= value then
		for _, listener in ipairs(self.listeners) do
			local success, message = pcall(listener, key, value, oldValue)
			if not success then
				print("listener failed: " .. message)
			end
		end
	end
	self:save()
end

function Store:onChange(callback)
	table.insert(self.listeners, callback)
	return function()
		for index, listener in ipairs(self.listeners) do
			if listener == callback then
				table.remove(self.listeners, index)
				return
			end
		end
	end
end

local store = Store.new("settings", { volume = 50, language = "en", window = { width = 800, height = 600 } })
local disconnect = store:onChange(function(key, value, oldValue)
	print(key .. ": " .. tostring(oldValue) .. " -> " .. serialize(value))
end)
store:set("volume", 75)
disconnect()
print(serialize(store.data))
return Store

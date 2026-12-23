local scriptsPath = Engine.getScriptsDirectory()
local configPath = scriptsPath .. "/player-info.json"

local defaultConfig = {
	position = { x = 10, y = 40 },
	showIcons = true,
	spacing = 14,
	items = {
		{ id = 3155, name = "SD", warning = 100 },
		{ id = 23373, name = "UMP", warning = 50 },
		{ id = 237, name = "Mana", warning = 200 }
	}
}

local huds = {}
local startExperience = nil
local startTime = os.time()
local isVisible = true
local screenWidth, screenHeight = 0, 0

local function loadConfig()
	local file = io.open(configPath, "r")
	if not file then
		return defaultConfig
	end
	local content = file:read("*all")
	file:close()
	local success, result = pcall(JSON.decode, content)
	if success and result then
		return result
	end
	return defaultConfig
end

local function saveConfig(config)
	local file = io.open(configPath, "w")
	if file then
		file:write(JSON.encode(config))
		file:close()
	end
end

local config = loadConfig()

local function formatNumber(number)
	local formatted = tostring(math.floor(number))
	local count
	while true do
		formatted, count = formatted:gsub("^(-?%d+)(%d%d%d)", "%1.%2")
		if count == 0 then
			break
		end
	end
	return formatted
end

local function formatTime(seconds)
	local hours = math.floor(seconds / 3600)
	local minutes = math.floor(seconds % 3600 / 60)
	return string.format("%02d:%02d", hours, minutes)
end

local function getExperiencePerHour()
	local experience = Player.getExperience()
	if not startExperience then
		startExperience = experience
	end
	local elapsed = os.time() - startTime
	if elapsed < 60 then
		return 0
	end
	return (experience - startExperience) / elapsed * 3600
end

local function getExperienceForLevel(level)
	return 50 / 3 * (level ^ 3 - 6 * level ^ 2 + 17 * level - 12)
end

local function getVocationName(vocationId)
	if vocationId == Enums.Vocations.KNIGHT then
		return "Knight"
	elseif vocationId == Enums.Vocations.PALADIN then
		return "Paladin"
	elseif vocationId == Enums.Vocations.SORCERER then
		return "Sorcerer"
	end
	return "Druid"
end

local function createHud(id, x, y, content)
	local hud = HUD.new(x, y, content, true)
	hud:setHorizontalAlignment(Enums.HorizontalAlign.Left)
	hud:setFontSize(9)
	huds[id] = hud
	return hud
end

local function setHudsVisible(visible)
	for _, hud in pairs(huds) do
		if visible then
			hud:show()
		else
			hud:hide()
		end
	end
	isVisible = visible
end

local function createHuds()
	local y = config.position.y
	createHud("experience", config.position.x, y, "")
	y = y + config.spacing
	createHud("time", config.position.x, y, "")
	for index, item in ipairs(config.items) do
		y = y + config.spacing
		if config.showIcons then
			createHud("icon" .. index, config.position.x, y, item.id)
		end
		createHud("item" .. index, config.position.x + 30, y, item.name)
	end
end

local function updateItems()
	for index, item in ipairs(config.items) do
		local amount = Game.getItemCount(item.id)
		local hud = huds["item" .. index]
		hud:setText(item.name .. ": " .. formatNumber(amount))
		if amount < item.warning then
			hud:setColor(255, 80, 80)
		else
			hud:setColor(255, 255, 255)
		end
	end
end

local function updateExperience()
	local level = Player.getLevel()
	local experiencePerHour = getExperiencePerHour()
	local experienceLeft = getExperienceForLevel(level + 1) - Player.getExperience()
	local timeLeft = experiencePerHour > 0 and experienceLeft / experiencePerHour * 3600 or 0
	huds.experience:setText(string.format("Level %d %s: %s/h, next level in %s", level, getVocationName(Player.getVocation()), formatNumber(experiencePerHour), formatTime(timeLeft)))
	huds.time:setText("Session: " .. formatTime(os.time() - startTime))
end

local function checkWindowSize()
	local dimensions = Client.getGameWindowDimensions()
	if dimensions.width ~= screenWidth or dimensions.height ~= screenHeight then
		screenWidth = dimensions.width
		screenHeight = dimensions.height
		config.position.x = math.min(config.position.x, screenWidth - 100)
		saveConfig(config)
	end
end

createHuds()

Timer.new("update-huds", function()
	if not Client.isConnected() then
		setHudsVisible(false)
		return
	end
	if not isVisible then
		setHudsVisible(true)
	end
	checkWindowSize()
	updateItems()
	updateExperience()
end, 500)

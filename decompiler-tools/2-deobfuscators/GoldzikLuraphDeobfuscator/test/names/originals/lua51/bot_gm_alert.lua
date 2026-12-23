local JSON = require("JSON")

local settings = {
	WEBHOOK_URL = "https://example.com/webhook",
	ALARM_SOUND_PATH = Engine.getScriptsDirectory() .. "/verification.wav",
	STOP_KEY = "F12",
	MAX_ALERTS = 5,
	DISTANCE = 7
}

local suspiciousWords = { "bot", "macro", "are you there", "verification", "respond" }
local directions = {
	{ x = 0, y = -1 },
	{ x = 1, y = 0 },
	{ x = 0, y = 1 },
	{ x = -1, y = 0 }
}

local alertCount = 0
local isAlertActive = false
local knownCreatures = {}
local previousPosition = nil
local playerName = Player.getName()

local function split(text, separator)
	local parts = {}
	for part in string.gmatch(text, "([^" .. separator .. "]+)") do
		table.insert(parts, part)
	end
	return parts
end

local function trim(text)
	return (text:gsub("^%s*(.-)%s*$", "%1"))
end

local function sendWebhook(title, description)
	local payload = JSON.encode({
		username = "Alert",
		embeds = {
			{
				title = title,
				description = description,
				color = 15158332,
				timestamp = os.date("!%Y-%m-%dT%H:%M:%SZ")
			}
		}
	})
	local command = 'curl -s -X POST -H "Content-Type: application/json" -d "' .. payload:gsub('"', '\\"') .. '" ' .. settings.WEBHOOK_URL
	os.execute(command)
end

local function containsSuspiciousWord(message)
	local lowerMessage = message:lower()
	for _, word in ipairs(suspiciousWords) do
		if lowerMessage:find(word, 1, true) then
			return true, word
		end
	end
	return false
end

local function startAlert(reason)
	if isAlertActive or alertCount >= settings.MAX_ALERTS then
		return
	end
	isAlertActive = true
	alertCount = alertCount + 1
	Engine.enableCaveBot(false)
	Sound.play(settings.ALARM_SOUND_PATH, true)
	Client.showMessage("[Alert] " .. reason)
	sendWebhook("Alert " .. alertCount .. "/" .. settings.MAX_ALERTS, playerName .. ": " .. reason)
end

local function stopAlert()
	if not isAlertActive then
		return
	end
	isAlertActive = false
	Sound.stop()
	Engine.enableCaveBot(true)
end

local function solveMath(question)
	local firstNumber, operator, secondNumber = question:match("(%d+)%s*([%+%-%*/])%s*(%d+)")
	firstNumber = tonumber(firstNumber)
	secondNumber = tonumber(secondNumber)
	if not firstNumber or not secondNumber then
		return nil
	end
	local result
	if operator == "+" then
		result = firstNumber + secondNumber
	elseif operator == "-" then
		result = firstNumber - secondNumber
	elseif operator == "*" then
		result = firstNumber * secondNumber
	else
		result = math.floor(firstNumber / secondNumber)
	end
	return result
end

local function isTeleported(oldPosition, newPosition)
	if not oldPosition then
		return false
	end
	local distanceX = math.abs(oldPosition.x - newPosition.x)
	local distanceY = math.abs(oldPosition.y - newPosition.y)
	return distanceX > 5 or distanceY > 5 or math.abs(oldPosition.z - newPosition.z) > 1
end

local function moveAway()
	local position = Map.getCameraPosition()
	for _, direction in ipairs(directions) do
		local newX = position.x + direction.x
		local newY = position.y + direction.y
		if Map.canWalk(newX, newY, position.z) then
			Map.goTo(newX, newY, position.z)
			return true
		end
	end
	return false
end

Game.registerEvent(Game.Events.TALK, function(authorName, authorLevel, type, x, y, z, text)
	if authorName == playerName then
		return
	end
	local isSuspicious, word = containsSuspiciousWord(text)
	if isSuspicious then
		startAlert(authorName .. " [" .. authorLevel .. "] said '" .. word .. "'")
	end
	local answer = solveMath(text)
	if answer then
		wait(math.random(2000, 4000))
		Game.talk(tostring(answer), Enums.TalkTypes.TALKTYPE_SAY)
	end
end)

Game.registerEvent(Game.Events.MODAL_WINDOW, function(windowData)
	local buttons = windowData.buttons
	for i = 1, #buttons do
		local button = buttons[i]
		if trim(button.text):lower() == "ok" then
			Game.modalWindowAnswer(windowData.id, button.id, 0)
			return
		end
	end
end)

local parsed, stopModifier, stopKey = HotkeyManager.parseKeyCombination(settings.STOP_KEY)

Game.registerEvent(Game.Events.HOTKEY_SHORTCUT_PRESS, function(key, modifier)
	if parsed and key == stopKey and modifier == stopModifier then
		stopAlert()
	end
end)

Timer.new("check-creatures", function()
	local cameraPosition = Map.getCameraPosition()
	local creatureIds = Map.getCreatureIds(true, true) or {}
	for i = 1, #creatureIds do
		local creatureId = creatureIds[i]
		if not knownCreatures[creatureId] and creatureId ~= Player.getId() then
			local creature = Creature.new(creatureId)
			local name = creature:getName()
			local nameParts = split(name or "", " ")
			if nameParts[1] == "GM" or nameParts[1] == "CM" then
				startAlert("Gamemaster on screen: " .. name)
			end
			knownCreatures[creatureId] = true
		end
	end
	if isTeleported(previousPosition, cameraPosition) then
		startAlert("Teleported")
		moveAway()
	end
	previousPosition = cameraPosition
end, 250)

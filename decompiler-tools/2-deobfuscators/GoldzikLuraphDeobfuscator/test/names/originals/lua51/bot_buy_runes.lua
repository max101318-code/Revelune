local config = {
	runeId = 3155,
	minAmount = 200,
	buyAmount = 1000,
	npcName = "Asnarus",
	hudX = 60,
	hudY = 120,
	startStopKey = "CTRL+F9",
	soundPath = Engine.getScriptsDirectory() .. "/alert.wav"
}

local isRunning = false
local isBuying = false
local lastBuyTime = 0

local success, modifier, key = HotkeyManager.parseKeyCombination(config.startStopKey)
if not success then
	Client.showMessage("Invalid hotkey: " .. config.startStopKey)
	return
end

local function getStatusText()
	if isRunning then
		return "Auto buy: ON"
	end
	return "Auto buy: OFF"
end

local iconHud = HUD.new(config.hudX, config.hudY, config.runeId)
local statusHud = HUD.new(config.hudX, config.hudY + 15, getStatusText())
statusHud:setColor(255, 0, 0)
iconHud:setDraggable(true)

local function updateHud()
	statusHud:setText(getStatusText())
	if isRunning then
		statusHud:setColor(0, 255, 0)
	else
		statusHud:setColor(255, 0, 0)
	end
end

local function toggleScript()
	isRunning = not isRunning
	updateHud()
end

local function getDistance(pos1, pos2)
	if pos1.z ~= pos2.z then
		return 255
	end
	return math.max(math.abs(pos1.x - pos2.x), math.abs(pos1.y - pos2.y))
end

local function findNpc(name)
	local playerPosition = Map.getCameraPosition()
	local creatureIds = Map.getCreatureIds(true, false) or {}
	for _, creatureId in ipairs(creatureIds) do
		local creature = Creature.new(creatureId)
		local creatureName = creature:getName()
		if creatureName and creatureName:lower() == name:lower() then
			local position = creature:getPosition()
			if getDistance(playerPosition, position) <= 3 then
				return creature
			end
		end
	end
	return nil
end

local function buyRunes(amount)
	local remaining = amount
	while remaining > 0 do
		local count = math.min(remaining, 100)
		Npc.buy(config.runeId, count, false, true)
		remaining = remaining - count
		wait(300)
	end
end

iconHud:setCallback(function()
	toggleScript()
end)

Game.registerEvent(Game.Events.HOTKEY_SHORTCUT_PRESS, function(pressedKey, pressedModifier)
	if pressedKey == key and pressedModifier == modifier then
		toggleScript()
	end
end)

Game.registerEvent(Game.Events.TEXT_MESSAGE, function(messageData)
	local text = messageData.text:lower()
	if text:find("you do not have enough money") then
		isRunning = false
		updateHud()
		Sound.play(config.soundPath, false)
	end
end)

local buyTimer = Timer.new("buy-runes", function()
	if not isRunning or isBuying then
		return
	end
	local currentTime = os.time()
	if currentTime - lastBuyTime < 10 then
		return
	end
	local runeCount = Game.getItemCount(config.runeId)
	if runeCount >= config.minAmount then
		return
	end
	local npc = findNpc(config.npcName)
	if not npc then
		return
	end
	isBuying = true
	lastBuyTime = currentTime
	Game.talk("hi", Enums.TalkTypes.TALKTYPE_SAY)
	wait(500)
	Game.talk("trade", Enums.TalkTypes.TALKTYPE_PRIVATE_PN)
	wait(500)
	buyRunes(config.buyAmount - runeCount)
	isBuying = false
end, 1000, true)

Timer.new("hud-position", function()
	local position = iconHud:getPos()
	if position.x ~= config.hudX or position.y ~= config.hudY then
		config.hudX = position.x
		config.hudY = position.y
		statusHud:setPos(position.x, position.y + 15)
	end
end, 200, true)

local Tunnel = module("vrp", "lib/Tunnel")
local Proxy = module("vrp", "lib/Proxy")
vRP = Proxy.getInterface("vRP")
vRPclient = Tunnel.getInterface("vRP")

src = {}
Tunnel.bindInterface("inventory", src)
vCLIENT = Tunnel.getInterface("inventory")

local active = {}
local chestOpen = {}
local dropList = {}
local dropCount = 0

vRP.prepare("inventory/getVehicles", "SELECT * FROM vrp_user_vehicles WHERE user_id = @user_id AND vehicle = @vehicle")
vRP.prepare("inventory/updateFuel", "UPDATE vrp_user_vehicles SET fuel = @fuel WHERE user_id = @user_id AND vehicle = @vehicle")

local function sendWebhook(webhook, message)
	if webhook ~= nil and webhook ~= "" then
		PerformHttpRequest(webhook, function(err, text, headers) end, "POST", json.encode({ content = message }), { ["Content-Type"] = "application/json" })
	end
end

function src.getInventory()
	local source = source
	local user_id = vRP.getUserId(source)
	if user_id then
		local inventory = {}
		local data = vRP.getInventory(user_id)
		for slot, item in pairs(data) do
			item.amount = parseInt(item.amount)
			item.name = vRP.itemNameList(item.item)
			item.weight = vRP.getItemWeight(item.item)
			item.slot = slot
			inventory[slot] = item
		end
		return inventory, vRP.computeInvWeight(user_id), vRP.getInventoryMaxWeight(user_id)
	end
end

function src.sendItem(itemName, amount)
	local source = source
	local user_id = vRP.getUserId(source)
	if user_id and itemName then
		local nplayer = vRPclient.getNearestPlayer(source, 2)
		if nplayer then
			local nuser_id = vRP.getUserId(nplayer)
			local identity = vRP.getUserIdentity(user_id)
			local identitynu = vRP.getUserIdentity(nuser_id)
			amount = parseInt(amount)
			if vRP.getInventoryWeight(nuser_id) + vRP.getItemWeight(itemName) * amount <= vRP.getInventoryMaxWeight(nuser_id) then
				if vRP.tryGetInventoryItem(user_id, itemName, amount) then
					vRP.giveInventoryItem(nuser_id, itemName, amount)
					vRPclient._playAnim(source, true, { { "mp_common", "givetake1_a" } }, false)
					TriggerClientEvent("Notify", source, "sucesso", "Enviou <b>" .. vRP.format(amount) .. "x " .. itemName .. "</b>.", 8000)
					TriggerClientEvent("Notify", nplayer, "sucesso", "Recebeu <b>" .. vRP.format(amount) .. "x " .. itemName .. "</b>.", 8000)
					sendWebhook(Config.webhook, identity.name .. " " .. identity.firstname .. " -> " .. identitynu.name)
				end
			end
		end
	end
end

function src.dropItem(itemName, amount, x, y, z)
	local source = source
	local user_id = vRP.getUserId(source)
	if active[user_id] == nil and vRP.tryGetInventoryItem(user_id, itemName, parseInt(amount)) then
		dropCount = dropCount + 1
		dropList[dropCount] = { item = itemName, count = parseInt(amount), x = x, y = y, z = z, time = os.time() + 600 }
		TriggerClientEvent("itemdrop:players", -1, dropCount, dropList[dropCount])
	end
end

function src.useFuel(vehicle, plate)
	local source = source
	local user_id = vRP.getUserId(source)
	local owner_id = vRP.getUserByRegistration(plate)
	local rows = vRP.query("inventory/getVehicles", { user_id = owner_id, vehicle = vehicle })
	if rows[1] then
		local fuel = rows[1].fuel + 25
		if fuel > 100 then
			fuel = 100
		end
		vRP.execute("inventory/updateFuel", { user_id = owner_id, vehicle = vehicle, fuel = fuel })
		TriggerClientEvent("Notify", source, "aviso", "Combustivel: " .. fuel .. "%", 5000)
	end
end

function src.checkPermission(permission)
	local source = source
	local user_id = vRP.getUserId(source)
	return vRP.hasPermission(user_id, permission)
end

RegisterCommand("revistar", function(source, args, rawCommand)
	local user_id = vRP.getUserId(source)
	local nplayer = vRPclient.getNearestPlayer(source, 2)
	local nuser_id = vRP.getUserId(nplayer)
	if nuser_id and vRP.hasPermission(user_id, "policia.permissao") then
		local weapons = vRPclient.getWeapons(nplayer)
		local money = vRP.getMoney(nuser_id)
		local data = vRP.getUserDataTable(nuser_id)
		TriggerClientEvent("chatMessage", source, "", {}, "^4- - -  ^5M O C H I L A^4  - - -")
		if data and data.inventory then
			for k, v in pairs(data.inventory) do
				TriggerClientEvent("chatMessage", source, "", {}, "     " .. vRP.format(v.amount) .. "x " .. k)
			end
		end
		for weapon, ammo in pairs(weapons) do
			TriggerClientEvent("chatMessage", source, "", {}, "     1x " .. weapon .. " | " .. ammo.ammo)
		end
		TriggerClientEvent("chatMessage", source, "", {}, "     $" .. vRP.format(money))
	end
end)

RegisterCommand("chamar", function(source, args, rawCommand)
	local user_id = vRP.getUserId(source)
	local service = args[1]
	local description = vRP.prompt(source, "Descricao:", "")
	if description == "" then
		return
	end
	local x, y, z = vRPclient.getPosition(source)
	local players = vRP.getUsersByPermission(service .. ".permissao")
	local answered = false
	for _, id in pairs(players) do
		local player = vRP.getUserSource(parseInt(id))
		if player and player ~= source then
			async(function()
				local ok = vRP.request(player, "Aceitar o chamado de <b>" .. user_id .. "</b>?", 30)
				if ok then
					if not answered then
						answered = true
						vRPclient._setGPS(player, x, y)
					else
						TriggerClientEvent("Notify", player, "importante", "Chamado ja foi atendido.", 5000)
					end
				end
			end)
		end
	end
end)

AddEventHandler("vRP:playerLeave", function(user_id, source)
	active[user_id] = nil
	if chestOpen[user_id] then
		chestOpen[user_id] = nil
	end
end)

AddEventHandler("vRP:playerSpawn", function(user_id, source, first_spawn)
	if first_spawn then
		vCLIENT.updateDrops(source, dropList)
	end
end)

Citizen.CreateThread(function()
	while true do
		for k, v in pairs(active) do
			if active[k] > 0 then
				active[k] = v - 1
				if active[k] <= 0 then
					active[k] = nil
				end
			end
		end
		Citizen.Wait(1000)
	end
end)

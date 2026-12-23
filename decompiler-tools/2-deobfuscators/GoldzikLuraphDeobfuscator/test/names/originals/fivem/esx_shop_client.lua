local ESX = exports['es_extended']:getSharedObject()
local PlayerData = {}
local shopBlips = {}
local isMenuOpen = false
local hasAlreadyEnteredMarker = false
local lastZone = nil
local currentAction, currentActionMsg = nil, ''

RegisterNetEvent('esx:playerLoaded')
AddEventHandler('esx:playerLoaded', function(xPlayer)
	PlayerData = xPlayer
end)

RegisterNetEvent('esx:setJob')
AddEventHandler('esx:setJob', function(job)
	PlayerData.job = job
end)

local function drawText3D(coords, text)
	local onScreen, screenX, screenY = World3dToScreen2d(coords.x, coords.y, coords.z)
	local camCoords = GetGameplayCamCoords()
	local distance = #(camCoords - coords)
	local scale = (1 / distance) * 2
	local fov = (1 / GetGameplayCamFov()) * 100
	scale = scale * fov
	if onScreen then
		SetTextScale(0.0, 0.35 * scale)
		SetTextFont(4)
		SetTextProportional(1)
		SetTextColour(255, 255, 255, 215)
		SetTextEntry('STRING')
		SetTextCentre(true)
		AddTextComponentString(text)
		DrawText(screenX, screenY)
	end
end

local function createBlips()
	for shopName, shop in pairs(Config.Shops) do
		if shop.showBlip then
			local blip = AddBlipForCoord(shop.coords.x, shop.coords.y, shop.coords.z)
			SetBlipSprite(blip, 52)
			SetBlipColour(blip, 2)
			SetBlipScale(blip, 0.8)
			SetBlipAsShortRange(blip, true)
			BeginTextCommandSetBlipName('STRING')
			AddTextComponentSubstringPlayerName(shop.label)
			EndTextCommandSetBlipName(blip)
			shopBlips[shopName] = blip
		end
	end
end

local function openShopMenu(shopName)
	isMenuOpen = true
	local elements = {}
	local shop = Config.Shops[shopName]
	for i = 1, #shop.items do
		local item = shop.items[i]
		table.insert(elements, {
			label = item.label .. ' - <span style="color:green;">$' .. ESX.Math.GroupDigits(item.price) .. '</span>',
			itemLabel = item.label,
			item = item.name,
			price = item.price,
			value = 1,
			type = 'slider',
			min = 1,
			max = 100
		})
	end
	ESX.UI.Menu.CloseAll()
	ESX.UI.Menu.Open('default', GetCurrentResourceName(), 'shop', {
		title = 'Shop',
		align = 'bottom-right',
		elements = elements
	}, function(data, menu)
		local total = data.current.price * data.current.value
		ESX.TriggerServerCallback('esx_shop:canAfford', function(canAfford)
			if canAfford then
				TriggerServerEvent('esx_shop:buyItem', data.current.item, data.current.value, shopName)
			else
				ESX.ShowNotification('You need $' .. total)
			end
		end, total)
	end, function(data, menu)
		menu.close()
		isMenuOpen = false
		currentAction = 'shop_menu'
	end)
end

AddEventHandler('esx_shop:hasEnteredMarker', function(zone)
	currentAction = 'shop_menu'
	currentActionMsg = 'Press ~INPUT_CONTEXT~ to open the shop'
	lastZone = zone
end)

AddEventHandler('esx_shop:hasExitedMarker', function(zone)
	currentAction = nil
	if isMenuOpen then
		ESX.UI.Menu.CloseAll()
	end
end)

Citizen.CreateThread(function()
	createBlips()
	while true do
		local sleep = 1500
		local playerPed = PlayerPedId()
		local playerCoords = GetEntityCoords(playerPed)
		local isInMarker, currentZone = false, nil
		for shopName, shop in pairs(Config.Shops) do
			local distance = #(playerCoords - shop.coords)
			if distance < Config.DrawDistance then
				sleep = 0
				DrawMarker(1, shop.coords.x, shop.coords.y, shop.coords.z - 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.5, 1.5, 0.5, 50, 200, 50, 100, false, true, 2, false, nil, nil, false)
				drawText3D(shop.coords, shop.label)
				if distance < 1.5 then
					isInMarker = true
					currentZone = shopName
				end
			end
		end
		if isInMarker and not hasAlreadyEnteredMarker then
			hasAlreadyEnteredMarker = true
			TriggerEvent('esx_shop:hasEnteredMarker', currentZone)
		end
		if not isInMarker and hasAlreadyEnteredMarker then
			hasAlreadyEnteredMarker = false
			TriggerEvent('esx_shop:hasExitedMarker', lastZone)
		end
		Citizen.Wait(sleep)
	end
end)

Citizen.CreateThread(function()
	while true do
		Citizen.Wait(0)
		if currentAction then
			ESX.ShowHelpNotification(currentActionMsg)
			if IsControlJustReleased(0, 38) then
				if currentAction == 'shop_menu' then
					openShopMenu(lastZone)
				end
				currentAction = nil
			end
		else
			Citizen.Wait(500)
		end
	end
end)

AddEventHandler('onResourceStop', function(resourceName)
	if resourceName == GetCurrentResourceName() then
		for _, blip in pairs(shopBlips) do
			RemoveBlip(blip)
		end
	end
end)

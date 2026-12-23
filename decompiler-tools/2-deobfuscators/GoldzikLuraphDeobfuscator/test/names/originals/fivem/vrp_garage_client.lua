local Tunnel = module("vrp", "lib/Tunnel")
local Proxy = module("vrp", "lib/Proxy")
vRP = Proxy.getInterface("vRP")
vSERVER = Tunnel.getInterface("garages")
cRP = {}
Tunnel.bindInterface("garages", cRP)

local opened = false
local spawnSelected = {}
local pointSpawn = 1
local searchBlip = nil
local vehHotwired = false
local animDict = "anim@amb@clubhouse@tutorial@bkr_tut_ig3@"
local anim = "machinic_loop_mechandplayer"

local garageLocs = {
	["1"] = { x = 55.43, y = -876.19, z = 30.66 },
	["2"] = { x = 317.25, y = -623.24, z = 29.3 }
}

local function DrawText3D(x, y, z, text)
	local onScreen, _x, _y = World3dToScreen2d(x, y, z)
	if onScreen then
		SetTextFont(4)
		SetTextScale(0.35, 0.35)
		SetTextColour(255, 255, 255, 150)
		SetTextEntry("STRING")
		SetTextCentre(1)
		AddTextComponentString(text)
		DrawText(_x, _y)
		local factor = (string.len(text)) / 370
		DrawRect(_x, _y + 0.0125, 0.01 + factor, 0.03, 0, 0, 0, 80)
	end
end

function cRP.spawnVehicle(vehName, vehPlate, vehEngine, vehBody, vehFuel, custom)
	local mHash = GetHashKey(vehName)
	RequestModel(mHash)
	while not HasModelLoaded(mHash) do
		RequestModel(mHash)
		Citizen.Wait(1)
	end
	local spawn = spawnSelected
	local nveh = CreateVehicle(mHash, spawn.x, spawn.y, spawn.z, spawn.h, true, false)
	local netVeh = VehToNet(nveh)
	NetworkRegisterEntityAsNetworked(nveh)
	while not NetworkGetEntityIsNetworked(nveh) do
		NetworkRegisterEntityAsNetworked(nveh)
		Citizen.Wait(1)
	end
	SetNetworkIdCanMigrate(netVeh, true)
	SetVehicleOnGroundProperly(nveh)
	SetEntityAsMissionEntity(nveh, true, true)
	SetVehicleNumberPlateText(nveh, vehPlate)
	SetVehicleEngineHealth(nveh, vehEngine + 0.0)
	SetVehicleBodyHealth(nveh, vehBody + 0.0)
	SetVehicleFuelLevel(nveh, vehFuel + 0.0)
	if custom then
		SetVehicleModKit(nveh, 0)
		SetVehicleColours(nveh, custom.colors[1], custom.colors[2])
	end
	SetModelAsNoLongerNeeded(mHash)
	return true, netVeh, mHash
end

function cRP.deleteVehicle(vehicle)
	if IsEntityAVehicle(vehicle) then
		vSERVER.tryDelete(VehToNet(vehicle), GetVehicleEngineHealth(vehicle), GetVehicleBodyHealth(vehicle), GetVehicleFuelLevel(vehicle), GetVehicleNumberPlateText(vehicle))
	end
end

function cRP.vehicleLock(index, lock)
	if NetworkDoesNetworkIdExist(index) then
		local v = NetToEnt(index)
		if DoesEntityExist(v) then
			if lock == 1 then
				SetVehicleDoorsLocked(v, 2)
			else
				SetVehicleDoorsLocked(v, 1)
			end
			SetVehicleLights(v, 2)
			Wait(200)
			SetVehicleLights(v, 0)
		end
	end
end

function cRP.setHotwired(status)
	vehHotwired = status
end

function cRP.startAnimHotwired()
	while not HasAnimDictLoaded(animDict) do
		RequestAnimDict(animDict)
		Citizen.Wait(10)
	end
	TaskPlayAnim(PlayerPedId(), animDict, anim, 3.0, 3.0, -1, 49, 5.0, 0, 0, 0)
end

function cRP.blipVehicle(x, y, z)
	if DoesBlipExist(searchBlip) then
		RemoveBlip(searchBlip)
		searchBlip = nil
	end
	searchBlip = AddBlipForCoord(x, y, z)
	SetBlipSprite(searchBlip, 225)
	SetBlipColour(searchBlip, 2)
	SetBlipScale(searchBlip, 0.6)
end

RegisterNUICallback("spawnVehicle", function(data)
	vSERVER.spawnVehicles(data.name, pointSpawn)
end)

RegisterNUICallback("close", function(data, cb)
	opened = false
	SetNuiFocus(false, false)
	SendNUIMessage({ action = "hideMenu" })
	cb("ok")
end)

Citizen.CreateThread(function()
	while true do
		local timeDistance = 500
		local ped = PlayerPedId()
		if not IsPedInAnyVehicle(ped) then
			local coords = GetEntityCoords(ped)
			for k, v in pairs(garageLocs) do
				local distance = #(coords - vector3(v.x, v.y, v.z))
				if distance <= 15 then
					timeDistance = 4
					DrawText3D(v.x, v.y, v.z, "~g~E~w~  GARAGEM")
					if distance <= 1.5 and IsControlJustPressed(1, 38) and not opened then
						opened = true
						pointSpawn = k
						SetNuiFocus(true, true)
						SendNUIMessage({ action = "showMenu" })
					end
				end
			end
		end
		Citizen.Wait(timeDistance)
	end
end)

Citizen.CreateThread(function()
	while true do
		local timeDistance = 999
		local ped = PlayerPedId()
		if IsPedInAnyVehicle(ped) then
			local vehicle = GetVehiclePedIsUsing(ped)
			local plate = GetVehicleNumberPlateText(vehicle)
			if GetPedInVehicleSeat(vehicle, -1) == ped and not GlobalState.vehPlates[plate] then
				SetVehicleEngineOn(vehicle, false, true, true)
				DisablePlayerFiring(ped, true)
				timeDistance = 1
			end
			if vehHotwired and vehicle then
				DisableControlAction(1, 75, true)
				timeDistance = 1
			end
		end
		Citizen.Wait(timeDistance)
	end
end)

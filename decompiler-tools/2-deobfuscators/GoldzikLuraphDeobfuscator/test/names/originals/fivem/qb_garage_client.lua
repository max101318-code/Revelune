local QBCore = exports['qb-core']:GetCoreObject()
local PlayerData = QBCore.Functions.GetPlayerData()
local PlayerGang = {}
local PlayerJob = {}
local currentGarage = nil
local garageZones = {}
local parkedVehicles = {}
local isInsideZone = false

local function DrawText3Ds(x, y, z, text)
    SetTextScale(0.35, 0.35)
    SetTextFont(4)
    SetTextProportional(1)
    SetTextColour(255, 255, 255, 215)
    SetTextEntry('STRING')
    SetTextCentre(true)
    AddTextComponentString(text)
    SetDrawOrigin(x, y, z, 0)
    DrawText(0.0, 0.0)
    local factor = (string.len(text)) / 370
    DrawRect(0.0, 0.0125, 0.017 + factor, 0.03, 0, 0, 0, 75)
    ClearDrawOrigin()
end

local function round(num, numDecimalPlaces)
    local mult = 10 ^ (numDecimalPlaces or 0)
    return math.floor(num * mult + 0.5) / mult
end

local function getVehicleDamage(vehicle)
    local engineHealth = GetVehicleEngineHealth(vehicle)
    local bodyHealth = GetVehicleBodyHealth(vehicle)
    local tyres, windows, doors = {}, {}, {}
    for i = 0, 5 do
        if IsVehicleTyreBurst(vehicle, i, false) then
            tyres[#tyres + 1] = i
        end
    end
    for i = 0, 7 do
        if not IsVehicleWindowIntact(vehicle, i) then
            windows[#windows + 1] = i
        end
    end
    for i = 0, 5 do
        if IsVehicleDoorDamaged(vehicle, i) then
            doors[#doors + 1] = i
        end
    end
    return engineHealth, bodyHealth, { tyres = tyres, windows = windows, doors = doors }
end

local function doCarDamage(currentVehicle, veh)
    local engine = veh.engine + 0.0
    local body = veh.body + 0.0
    if engine < 200.0 then
        engine = 200.0
    end
    if body < 900.0 then
        SmashVehicleWindow(currentVehicle, 0)
        SmashVehicleWindow(currentVehicle, 1)
    end
    SetVehicleEngineHealth(currentVehicle, engine)
    SetVehicleBodyHealth(currentVehicle, body)
end

local function getFreeSpot(garage)
    for _, spot in ipairs(garage.spawnPoints) do
        local isOccupied = IsPositionOccupied(spot.x, spot.y, spot.z, 5.0, false, true, false, false, false, 0, false)
        if not isOccupied then
            return spot
        end
    end
    return nil
end

local function takeOutVehicle(data)
    local vehicle = data.vehicle
    local garage = Config.Garages[data.garage]
    local spawnPoint = getFreeSpot(garage)
    if not spawnPoint then
        QBCore.Functions.Notify('All parking spots are taken', 'error', 5000)
        return
    end
    QBCore.Functions.TriggerCallback('qb-garage:server:spawnvehicle', function(netId, properties)
        local veh = NetToVeh(netId)
        while not DoesEntityExist(veh) do
            Wait(10)
        end
        QBCore.Functions.SetVehicleProperties(veh, properties)
        exports['LegacyFuel']:SetFuel(veh, vehicle.fuel)
        doCarDamage(veh, vehicle)
        SetVehicleNumberPlateText(veh, vehicle.plate)
        SetEntityHeading(veh, spawnPoint.w)
        TaskWarpPedIntoVehicle(PlayerPedId(), veh, -1)
        TriggerEvent('vehiclekeys:client:SetOwner', QBCore.Functions.GetPlate(veh))
        SetVehicleEngineOn(veh, true, true)
    end, vehicle, spawnPoint, true)
end

local function openGarageMenu()
    QBCore.Functions.TriggerCallback('qb-garage:server:GetGarageVehicles', function(vehicles)
        if vehicles == nil then
            QBCore.Functions.Notify('There are no vehicles in this location', 'error', 5000)
            return
        end
        local menu = {
            {
                header = Config.Garages[currentGarage].label,
                isMenuHeader = true
            }
        }
        for _, vehicle in pairs(vehicles) do
            local enginePercent = round(vehicle.engine / 10, 0)
            local bodyPercent = round(vehicle.body / 10, 0)
            local vehicleName = QBCore.Shared.Vehicles[vehicle.vehicle].name
            local stateText = 'Out'
            if vehicle.state == 1 then
                stateText = 'Garaged'
            elseif vehicle.state == 2 then
                stateText = 'Impounded'
            end
            menu[#menu + 1] = {
                header = vehicleName .. ' - ' .. vehicle.plate,
                txt = 'State: ' .. stateText .. '<br>Engine: ' .. enginePercent .. '%<br>Body: ' .. bodyPercent .. '%',
                params = {
                    event = 'qb-garage:client:takeOutVehicle',
                    args = { vehicle = vehicle, garage = currentGarage }
                }
            }
        end
        exports['qb-menu']:openMenu(menu)
    end, currentGarage)
end

local function parkVehicle(veh)
    local plate = QBCore.Functions.GetPlate(veh)
    QBCore.Functions.TriggerCallback('qb-garage:server:checkVehicleOwner', function(owned)
        if not owned then
            QBCore.Functions.Notify('This vehicle is not yours', 'error', 3500)
            return
        end
        local engineHealth, bodyHealth, damage = getVehicleDamage(veh)
        local fuel = exports['LegacyFuel']:GetFuel(veh)
        TaskLeaveVehicle(PlayerPedId(), veh, 0)
        Wait(1500)
        QBCore.Functions.DeleteVehicle(veh)
        TriggerServerEvent('qb-garage:server:updateVehicle', 1, fuel, engineHealth, bodyHealth, plate, currentGarage, damage)
        parkedVehicles[plate] = true
    end, plate, currentGarage)
end

RegisterNetEvent('qb-garage:client:takeOutVehicle', takeOutVehicle)

RegisterNetEvent('QBCore:Client:OnPlayerLoaded', function()
    PlayerData = QBCore.Functions.GetPlayerData()
    PlayerGang = PlayerData.gang
    PlayerJob = PlayerData.job
end)

RegisterNetEvent('QBCore:Client:OnJobUpdate', function(job)
    PlayerJob = job
end)

RegisterNetEvent('QBCore:Client:OnGangUpdate', function(gang)
    PlayerGang = gang
end)

CreateThread(function()
    for garageName, garage in pairs(Config.Garages) do
        if garage.showBlip then
            local garageBlip = AddBlipForCoord(garage.blipcoords.x, garage.blipcoords.y, garage.blipcoords.z)
            SetBlipSprite(garageBlip, garage.blipNumber)
            SetBlipDisplay(garageBlip, 4)
            SetBlipScale(garageBlip, 0.60)
        end
        local zone = PolyZone:Create(garage.zones, { name = garageName, minZ = garage.minZ, maxZ = garage.maxZ })
        zone:onPlayerInOut(function(isPointInside)
            isInsideZone = isPointInside
            if isPointInside then
                currentGarage = garageName
                exports['qb-core']:DrawText('[E] Garage', 'left')
            else
                currentGarage = nil
                exports['qb-core']:HideText()
            end
        end)
        garageZones[garageName] = zone
    end
end)

RegisterCommand('garage', function()
    if not isInsideZone then return end
    local ped = PlayerPedId()
    local vehicle = GetVehiclePedIsIn(ped, false)
    if vehicle ~= 0 then
        parkVehicle(vehicle)
    else
        openGarageMenu()
    end
end, false)

local isNoclipActive = false
local noclipSpeed = 1.0
local noclipEntity = nil
local showCoords = false
local playerBlips = {}
local selectedPlayer = nil
local lastPosition = nil
local frozen = false

local function notify(msg)
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName(msg)
    EndTextCommandThefeedPostTicker(false, true)
end

local function loadModel(model)
    local hash = type(model) == 'string' and GetHashKey(model) or model
    if not IsModelInCdimage(hash) then
        return false
    end
    RequestModel(hash)
    local timeout = GetGameTimer() + 5000
    while not HasModelLoaded(hash) do
        if GetGameTimer() > timeout then
            return false
        end
        Wait(0)
    end
    return hash
end

local function loadAnimDict(dict)
    while not HasAnimDictLoaded(dict) do
        RequestAnimDict(dict)
        Wait(5)
    end
end

local function rotationToDirection(rotation)
    local z = math.rad(rotation.z)
    local x = math.rad(rotation.x)
    local num = math.abs(math.cos(x))
    return vector3(-math.sin(z) * num, math.cos(z) * num, math.sin(x))
end

local function rayCastGamePlayCamera(distance)
    local cameraRotation = GetGameplayCamRot()
    local cameraCoord = GetGameplayCamCoord()
    local direction = rotationToDirection(cameraRotation)
    local destination = cameraCoord + direction * distance
    local rayHandle = StartShapeTestRay(cameraCoord.x, cameraCoord.y, cameraCoord.z, destination.x, destination.y, destination.z, -1, PlayerPedId(), 0)
    local _, hit, endCoords, surfaceNormal, entityHit = GetShapeTestResult(rayHandle)
    return hit, endCoords, entityHit
end

local function getClosestVehicle(coords, maxDistance)
    local vehicles = GetGamePool('CVehicle')
    local closestVehicle = nil
    local closestDistance = maxDistance or 10.0
    for i = 1, #vehicles do
        local vehicle = vehicles[i]
        local vehicleCoords = GetEntityCoords(vehicle)
        local distance = #(vehicleCoords - coords)
        if distance < closestDistance then
            closestDistance = distance
            closestVehicle = vehicle
        end
    end
    return closestVehicle, closestDistance
end

local function getClosestPlayer()
    local players = GetActivePlayers()
    local ped = PlayerPedId()
    local coords = GetEntityCoords(ped)
    local closestPlayer, closestDistance = -1, -1
    for _, playerId in ipairs(players) do
        local targetPed = GetPlayerPed(playerId)
        if targetPed ~= ped then
            local targetCoords = GetEntityCoords(targetPed)
            local distance = #(targetCoords - coords)
            if closestDistance == -1 or closestDistance > distance then
                closestPlayer = playerId
                closestDistance = distance
            end
        end
    end
    return closestPlayer, closestDistance
end

local function toggleNoclip()
    isNoclipActive = not isNoclipActive
    local ped = PlayerPedId()
    if IsPedInAnyVehicle(ped, false) then
        noclipEntity = GetVehiclePedIsIn(ped, false)
    else
        noclipEntity = ped
    end
    SetEntityCollision(noclipEntity, not isNoclipActive, not isNoclipActive)
    FreezeEntityPosition(noclipEntity, isNoclipActive)
    SetEntityInvincible(noclipEntity, isNoclipActive)
    SetEntityVisible(noclipEntity, not isNoclipActive, false)
    notify(isNoclipActive and 'Noclip enabled' or 'Noclip disabled')
end

local function teleportToWaypoint()
    local blip = GetFirstBlipInfoId(8)
    if not DoesBlipExist(blip) then
        notify('No waypoint set')
        return
    end
    local waypointCoords = GetBlipInfoIdCoord(blip)
    local ped = PlayerPedId()
    lastPosition = GetEntityCoords(ped)
    for height = 1, 1000 do
        SetPedCoordsKeepVehicle(ped, waypointCoords.x, waypointCoords.y, height + 0.0)
        local foundGround, zPos = GetGroundZFor_3dCoord(waypointCoords.x, waypointCoords.y, height + 0.0)
        if foundGround then
            SetPedCoordsKeepVehicle(ped, waypointCoords.x, waypointCoords.y, zPos + 0.0)
            break
        end
        Wait(5)
    end
end

local function spawnVehicle(modelName)
    local hash = loadModel(modelName)
    if not hash then
        notify('Invalid model')
        return
    end
    local ped = PlayerPedId()
    local coords = GetEntityCoords(ped)
    local heading = GetEntityHeading(ped)
    local vehicle = CreateVehicle(hash, coords.x, coords.y, coords.z, heading, true, false)
    SetPedIntoVehicle(ped, vehicle, -1)
    SetVehicleNumberPlateText(vehicle, 'ADMIN')
    SetModelAsNoLongerNeeded(hash)
    return vehicle
end

RegisterNetEvent('admin:client:freeze', function(state)
    frozen = state
    FreezeEntityPosition(PlayerPedId(), frozen)
end)

RegisterNetEvent('admin:client:bring', function(coords)
    local ped = PlayerPedId()
    lastPosition = GetEntityCoords(ped)
    SetEntityCoords(ped, coords.x, coords.y, coords.z)
end)

RegisterNetEvent('admin:client:updateBlips', function(players)
    for _, blip in pairs(playerBlips) do
        RemoveBlip(blip)
    end
    playerBlips = {}
    for _, player in pairs(players) do
        if player.id ~= GetPlayerServerId(PlayerId()) then
            local blip = AddBlipForCoord(player.coords.x, player.coords.y, player.coords.z)
            SetBlipSprite(blip, 1)
            SetBlipScale(blip, 0.85)
            playerBlips[player.id] = blip
        end
    end
end)

RegisterCommand('noclip', function()
    toggleNoclip()
end, false)

RegisterCommand('car', function(source, args, rawCommand)
    spawnVehicle(args[1] or 'adder')
end, false)

RegisterCommand('coords', function()
    showCoords = not showCoords
end, false)

RegisterKeyMapping('noclip', 'Toggle noclip', 'keyboard', 'F2')

CreateThread(function()
    while true do
        local sleep = 500
        if isNoclipActive then
            sleep = 0
            local coords = GetEntityCoords(noclipEntity)
            local camRot = GetGameplayCamRot(2)
            local direction = rotationToDirection(camRot)
            if IsControlPressed(0, 32) then
                coords = coords + direction * noclipSpeed
            end
            if IsControlPressed(0, 33) then
                coords = coords - direction * noclipSpeed
            end
            if IsControlJustPressed(0, 21) then
                noclipSpeed = noclipSpeed + 0.5
                if noclipSpeed > 5.0 then
                    noclipSpeed = 0.5
                end
            end
            SetEntityCoordsNoOffset(noclipEntity, coords.x, coords.y, coords.z, true, true, true)
        end
        if showCoords then
            sleep = 0
            local coords = GetEntityCoords(PlayerPedId())
            local heading = GetEntityHeading(PlayerPedId())
            SetTextFont(4)
            SetTextScale(0.4, 0.4)
            SetTextEntry('STRING')
            AddTextComponentString(('X: %.2f Y: %.2f Z: %.2f H: %.2f'):format(coords.x, coords.y, coords.z, heading))
            DrawText(0.4, 0.95)
        end
        Wait(sleep)
    end
end)

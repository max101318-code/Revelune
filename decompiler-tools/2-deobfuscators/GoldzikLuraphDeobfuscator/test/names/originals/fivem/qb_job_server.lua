local QBCore = exports['qb-core']:GetCoreObject()
local activeDeliveries = {}
local webhookUrl = 'https://discord.com/api/webhooks/000/abc'

local function sendLog(src, action, details)
    local Player = QBCore.Functions.GetPlayer(src)
    local playerName = GetPlayerName(src)
    local citizenid = Player.PlayerData.citizenid
    local embedData = {
        {
            ['title'] = action,
            ['color'] = 3447003,
            ['description'] = '**Player:** ' .. playerName .. '\n**CitizenID:** ' .. citizenid .. '\n' .. details
        }
    }
    PerformHttpRequest(webhookUrl, function() end, 'POST', json.encode({ username = 'Deliveries', embeds = embedData }), { ['Content-Type'] = 'application/json' })
end

local function getRandomReward(level)
    local total = 0
    for _, reward in pairs(Config.Rewards[level]) do
        total = total + reward.chance
    end
    local roll = math.random(1, total)
    local cumulative = 0
    for _, reward in pairs(Config.Rewards[level]) do
        cumulative = cumulative + reward.chance
        if roll <= cumulative then
            return reward
        end
    end
end

RegisterNetEvent('qb-delivery:server:start', function(locationIndex)
    local src = source
    local Player = QBCore.Functions.GetPlayer(src)
    if not Player then return end
    local bail = Config.BailPrice
    if Player.Functions.RemoveMoney('cash', bail, 'delivery-bail') then
        activeDeliveries[src] = { startedAt = os.time(), location = locationIndex, packages = 0 }
        TriggerClientEvent('QBCore:Notify', src, 'You paid the deposit of $' .. bail, 'success')
        TriggerClientEvent('qb-delivery:client:spawnVehicle', src, locationIndex)
    else
        TriggerClientEvent('QBCore:Notify', src, 'Not enough cash', 'error')
    end
end)

RegisterNetEvent('qb-delivery:server:finish', function(drops)
    local src = source
    local Player = QBCore.Functions.GetPlayer(src)
    local delivery = activeDeliveries[src]
    if not Player or not delivery then return end
    local ped = GetPlayerPed(src)
    local pCoords = GetEntityCoords(ped)
    local dist = #(pCoords - Config.Depot)
    if dist > 25.0 then
        DropPlayer(src, 'Attempted to exploit')
        return
    end
    drops = tonumber(drops)
    local elapsedTime = os.time() - delivery.startedAt
    local payment = drops * math.random(Config.MinPay, Config.MaxPay)
    if drops >= 10 then
        local bonus = math.ceil(payment / 100 * 5)
        payment = payment + bonus
    end
    Player.Functions.AddMoney('bank', payment, 'delivery-salary')
    Player.Functions.AddJobReputation(drops)
    local reward = getRandomReward(1)
    if reward then
        Player.Functions.AddItem(reward.item, reward.amount)
        TriggerClientEvent('inventory:client:ItemBox', src, QBCore.Shared.Items[reward.item], 'add')
    end
    sendLog(src, 'Delivery finished', 'Packages: ' .. drops .. ' in ' .. elapsedTime .. 's')
    activeDeliveries[src] = nil
end)

QBCore.Functions.CreateCallback('qb-delivery:server:getVehicles', function(source, cb, garage)
    local src = source
    local pData = QBCore.Functions.GetPlayer(src)
    MySQL.query('SELECT * FROM player_vehicles WHERE garage = ? AND citizenid = ?', { garage, pData.PlayerData.citizenid }, function(result)
        if result[1] then
            cb(result)
        else
            cb(nil)
        end
    end)
end)

QBCore.Functions.CreateCallback('qb-delivery:server:isVehicleOwned', function(source, cb, plate)
    local result = MySQL.scalar.await('SELECT 1 FROM player_vehicles WHERE plate = ?', { plate })
    cb(result ~= nil)
end)

QBCore.Functions.CreateUseableItem('package', function(source, item)
    local Player = QBCore.Functions.GetPlayer(source)
    if Player.Functions.GetItemBySlot(item.slot) ~= nil then
        TriggerClientEvent('qb-delivery:client:usePackage', source, item)
    end
end)

QBCore.Commands.Add('setdelivery', 'Set the delivery level of a player', { { name = 'id', help = 'Player ID' }, { name = 'level', help = 'Level' } }, true, function(source, args)
    local targetId = tonumber(args[1])
    local level = tonumber(args[2])
    local Target = QBCore.Functions.GetPlayer(targetId)
    if Target then
        Target.Functions.SetMetaData('delivery', level)
        TriggerClientEvent('QBCore:Notify', targetId, 'Your delivery level is now ' .. level)
    else
        TriggerClientEvent('QBCore:Notify', source, 'Player not online', 'error')
    end
end, 'admin')

CreateThread(function()
    while true do
        for playerId, delivery in pairs(activeDeliveries) do
            local timePassed = os.time() - delivery.startedAt
            if timePassed > 3600 then
                activeDeliveries[playerId] = nil
                TriggerClientEvent('QBCore:Notify', playerId, 'Your delivery has expired', 'error')
            end
        end
        Wait(60000)
    end
end)

AddEventHandler('playerDropped', function(reason)
    local src = source
    if activeDeliveries[src] then
        activeDeliveries[src] = nil
    end
end)

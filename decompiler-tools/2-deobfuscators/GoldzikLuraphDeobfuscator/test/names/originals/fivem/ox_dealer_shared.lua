local points = {}
local peds = {}
local currentDealer = nil
local onDuty = false
local stock = GlobalState.dealerStock or {}

local function createPed(data)
    local model = lib.requestModel(data.model)
    local ped = CreatePed(0, model, data.coords.x, data.coords.y, data.coords.z, data.coords.w, false, true)
    SetEntityInvincible(ped, true)
    FreezeEntityPosition(ped, true)
    SetBlockingOfNonTemporaryEvents(ped, true)
    TaskStartScenarioInPlace(ped, data.scenario, 0, true)
    SetModelAsNoLongerNeeded(model)
    return ped
end

local function buyItem(itemName, price)
    local input = lib.inputDialog('Dealer', {
        { type = 'number', label = 'Amount', min = 1, max = 50, default = 1 }
    })
    if not input then return end
    local amount = input[1]
    local success, message = lib.callback.await('dealer:buy', false, currentDealer, itemName, amount)
    lib.notify({
        title = 'Dealer',
        description = message,
        type = success and 'success' or 'error'
    })
end

local function openShop(dealerId)
    currentDealer = dealerId
    local items = lib.callback.await('dealer:getItems', false, dealerId)
    if not items then return end
    local options = {}
    for i = 1, #items do
        local item = items[i]
        options[#options + 1] = {
            title = item.label,
            description = ('$%s'):format(item.price),
            icon = 'fa-solid fa-box',
            disabled = stock[item.name] == 0,
            onSelect = function()
                buyItem(item.name, item.price)
            end
        }
    end
    lib.registerContext({
        id = 'dealer_shop',
        title = 'Dealer',
        options = options
    })
    lib.showContext('dealer_shop')
end

local function setupDealer(id, dealer)
    local point = lib.points.new({
        coords = dealer.coords.xyz,
        distance = 50.0,
        dealerId = id
    })
    function point:onEnter()
        peds[self.dealerId] = createPed(dealer)
        exports.ox_target:addLocalEntity(peds[self.dealerId], {
            {
                name = 'dealer:open',
                icon = 'fa-solid fa-comments',
                label = 'Talk',
                distance = 2.0,
                canInteract = function(entity, distance, coords, name)
                    return not onDuty and distance < 2.0
                end,
                onSelect = function(data)
                    openShop(id)
                end
            }
        })
    end
    function point:onExit()
        if DoesEntityExist(peds[self.dealerId]) then
            DeleteEntity(peds[self.dealerId])
        end
        peds[self.dealerId] = nil
    end
    points[id] = point
end

AddStateBagChangeHandler('dealerStock', 'global', function(bagName, key, value)
    stock = value
end)

RegisterNetEvent('dealer:client:setDuty', function(state)
    onDuty = state
end)

lib.callback.register('dealer:getNearestPlate', function()
    local coords = GetEntityCoords(cache.ped)
    local vehicle = lib.getClosestVehicle(coords, 5.0, false)
    if vehicle then
        return GetVehicleNumberPlateText(vehicle)
    end
end)

CreateThread(function()
    for id, dealer in pairs(Config.Dealers) do
        setupDealer(id, dealer)
    end
end)

local bans = {}
local whitelist = {}

local function loadBans()
    local file = LoadResourceFile(GetCurrentResourceName(), 'bans.json')
    if file then
        bans = json.decode(file)
    end
end

local function saveBans()
    SaveResourceFile(GetCurrentResourceName(), 'bans.json', json.encode(bans), -1)
end

local function getIdentifier(playerId, idType)
    for _, identifier in ipairs(GetPlayerIdentifiers(playerId)) do
        if string.find(identifier, idType) then
            return identifier
        end
    end
    return nil
end

AddEventHandler('playerConnecting', function(playerName, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)
    local license = getIdentifier(src, 'license:')
    if not license then
        deferrals.done('No license found')
        return
    end
    for i = 1, #bans do
        local ban = bans[i]
        if ban.license == license then
            if ban.expires == 0 or ban.expires > os.time() then
                deferrals.done('You are banned: ' .. ban.reason)
                return
            end
            table.remove(bans, i)
            saveBans()
            break
        end
    end
    if #whitelist > 0 and not whitelist[license] then
        deferrals.done('Not whitelisted')
        return
    end
    deferrals.done()
end)

RegisterCommand('ban', function(source, args)
    local targetId = tonumber(args[1])
    local hours = tonumber(args[2])
    local reason = table.concat(args, ' ', 3)
    if not targetId or not GetPlayerName(targetId) then return end
    bans[#bans + 1] = {
        license = getIdentifier(targetId, 'license:'),
        reason = reason,
        expires = hours > 0 and os.time() + hours * 3600 or 0,
        bannedBy = GetPlayerName(source)
    }
    saveBans()
    DropPlayer(targetId, reason)
end, true)

loadBans()

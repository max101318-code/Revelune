local ESX = nil
local registeredSocieties = {}
local cooldowns = {}

TriggerEvent('esx:getSharedObject', function(obj) ESX = obj end)

local function getSociety(name)
	for i = 1, #registeredSocieties do
		if registeredSocieties[i].name == name then
			return registeredSocieties[i]
		end
	end
	return nil
end

local function sendToDiscord(title, message, color)
	local embed = {
		{
			title = title,
			description = message,
			color = color,
			footer = { text = os.date('%d/%m/%Y %H:%M') }
		}
	}
	PerformHttpRequest(Config.Webhook, function(statusCode, response, headers) end, 'POST', json.encode({ username = 'Society', embeds = embed }), { ['Content-Type'] = 'application/json' })
end

local function isPlayerBoss(playerId, job)
	local xPlayer = ESX.GetPlayerFromId(playerId)
	if xPlayer.job.name == job and xPlayer.job.grade_name == 'boss' then
		return true
	end
	print(('esx_society: %s attempted to use the boss menu'):format(xPlayer.identifier))
	return false
end

AddEventHandler('esx_society:registerSociety', function(name, label, account, datastore, inventory, data)
	local society = {
		name = name,
		label = label,
		account = account,
		datastore = datastore,
		inventory = inventory,
		data = data
	}
	registeredSocieties[#registeredSocieties + 1] = society
end)

RegisterServerEvent('esx_society:withdrawMoney')
AddEventHandler('esx_society:withdrawMoney', function(societyName, amount)
	local _source = source
	local xPlayer = ESX.GetPlayerFromId(_source)
	local society = getSociety(societyName)
	amount = ESX.Math.Round(tonumber(amount))
	if xPlayer.job.name ~= societyName then
		return
	end
	if cooldowns[_source] and os.time() - cooldowns[_source] < 5 then
		TriggerClientEvent('esx:showNotification', _source, 'Please wait')
		return
	end
	cooldowns[_source] = os.time()
	TriggerEvent('esx_addonaccount:getSharedAccount', society.account, function(account)
		if amount > 0 and account.money >= amount then
			account.removeMoney(amount)
			xPlayer.addMoney(amount)
			TriggerClientEvent('esx:showNotification', _source, 'You have withdrawn $' .. amount)
			sendToDiscord('Withdraw', xPlayer.getName() .. ' withdrew $' .. amount, 16711680)
		else
			TriggerClientEvent('esx:showNotification', _source, 'Invalid amount')
		end
	end)
end)

ESX.RegisterServerCallback('esx_society:getEmployees', function(source, cb, society)
	if not isPlayerBoss(source, society) then
		cb({})
		return
	end
	MySQL.Async.fetchAll('SELECT firstname, lastname, identifier, job, job_grade FROM users WHERE job = @job ORDER BY job_grade DESC', {
		['@job'] = society
	}, function(results)
		local employees = {}
		for i = 1, #results do
			local row = results[i]
			table.insert(employees, {
				name = row.firstname .. ' ' .. row.lastname,
				identifier = row.identifier,
				job = {
					name = row.job,
					grade = row.job_grade
				}
			})
		end
		cb(employees)
	end)
end)

ESX.RegisterServerCallback('esx_society:setJob', function(source, cb, identifier, job, grade, actionType)
	local xPlayer = ESX.GetPlayerFromId(source)
	local isBoss = xPlayer.job.grade_name == 'boss'
	if not isBoss then
		cb()
		return
	end
	local xTarget = ESX.GetPlayerFromIdentifier(identifier)
	if xTarget then
		xTarget.setJob(job, grade)
		if actionType == 'hire' then
			TriggerClientEvent('esx:showNotification', xTarget.source, 'You have been hired')
		elseif actionType == 'fire' then
			TriggerClientEvent('esx:showNotification', xTarget.source, 'You have been fired')
		end
		cb()
	else
		MySQL.Async.execute('UPDATE users SET job = @job, job_grade = @job_grade WHERE identifier = @identifier', {
			['@job'] = job,
			['@job_grade'] = grade,
			['@identifier'] = identifier
		}, function(rowsChanged)
			cb()
		end)
	end
end)

AddEventHandler('playerDropped', function(reason)
	local playerId = source
	cooldowns[playerId] = nil
end)

local function payTaxes(d, h, m)
	MySQL.Async.fetchAll('SELECT * FROM addon_account_data WHERE account_name LIKE "society_%"', {}, function(accounts)
		for i = 1, #accounts do
			local tax = math.floor(accounts[i].money * 0.05)
			TriggerEvent('esx_addonaccount:getSharedAccount', accounts[i].account_name, function(account)
				account.removeMoney(tax)
			end)
		end
	end)
end

TriggerEvent('cron:runAt', 12, 0, payTaxes)

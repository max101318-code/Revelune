local ffi = require("ffi")
local bit = require("bit")
local http = require("gamesense/http")
local clipboard = require("gamesense/clipboard")
local base64 = require("gamesense/base64")

ffi.cdef([[
	typedef struct { float x, y, z; } vec3_t;
	typedef struct { uint8_t r, g, b, a; } color_struct_t;
	typedef void*(__thiscall* get_client_entity_t)(void*, int);
	typedef void(__cdecl* console_color_print)(void*, const color_struct_t&, const char*, ...);
	int MessageBoxA(void *w, const char *txt, const char *cap, int type);
]])

local hitgroup_names = { "generic", "head", "chest", "stomach", "left arm", "right arm", "left leg", "right leg", "neck", "?", "gear" }

local entity_list_ptr = client.create_interface("client.dll", "VClientEntityList003") or error("VClientEntityList003 wasn't found", 2)
local entity_list = ffi.cast(ffi.typeof("void***"), entity_list_ptr)
local get_client_entity = ffi.cast("get_client_entity_t", entity_list[0][3])

local cvar_interface = client.create_interface("vstdlib.dll", "VEngineCvar007")
local engine_cvar = ffi.cast("void***", cvar_interface)
local console_print = ffi.cast("console_color_print", engine_cvar[0][25])

local enable_logs = ui.new_checkbox("VISUALS", "Effects", "Hit logs")
local log_color = ui.new_color_picker("VISUALS", "Effects", "Hit log color", 160, 200, 80, 255)
local webhook_url = database.read("hitlogs_webhook") or ""
local stats = database.read("hitlogs_stats") or { hits = 0, misses = 0 }

local shots = {}
local notifications = {}

local function color_print(r, g, b, text)
	local color = ffi.new("color_struct_t")
	color.r = r
	color.g = g
	color.b = b
	color.a = 255
	console_print(engine_cvar, color, text .. "\n")
end

local function get_animstate(player)
	local player_ptr = get_client_entity(entity_list, player)
	if player_ptr == nil or player_ptr == ffi.NULL then
		return nil
	end
	local address = ffi.cast("char*", player_ptr) + 0x9960
	return ffi.cast("float**", address)[0]
end

local function add_notification(text, duration)
	table.insert(notifications, 1, {
		text = text,
		time = globals.realtime(),
		duration = duration or 5,
		alpha = 0
	})
	if #notifications > 8 then
		table.remove(notifications)
	end
end

local function send_webhook(message)
	if webhook_url == "" then
		return
	end
	local body = json.stringify({ content = message, username = "hitlogs" })
	http.post(webhook_url, { body = body, headers = { ["Content-Type"] = "application/json" } }, function(success, response)
		if not success or response.status ~= 200 then
			client.error_log("webhook failed: " .. tostring(response.status_message))
		end
	end)
end

local function on_aim_fire(e)
	shots[e.id] = {
		tick = globals.tickcount(),
		target = e.target,
		hitchance = math.floor(e.hit_chance + 0.5),
		hitgroup = e.hitgroup,
		damage = e.damage,
		backtrack = globals.tickcount() - e.tick
	}
end

local function on_aim_hit(e)
	local shot = shots[e.id]
	if shot == nil or not ui.get(enable_logs) then
		return
	end
	local name = string.lower(entity.get_player_name(e.target))
	local group = hitgroup_names[e.hitgroup + 1] or "?"
	local health = entity.get_prop(e.target, "m_iHealth")
	local message = string.format("Hit %s in the %s for %d damage (%d health remaining) bt: %d", name, group, e.damage, health, shot.backtrack)
	local r, g, b = ui.get(log_color)
	color_print(r, g, b, message)
	add_notification(message, 4)
	stats.hits = stats.hits + 1
	shots[e.id] = nil
end

local function on_aim_miss(e)
	local shot = shots[e.id]
	if shot == nil or not ui.get(enable_logs) then
		return
	end
	local name = entity.get_player_name(e.target)
	local group = hitgroup_names[e.hitgroup + 1] or "?"
	local reason = e.reason
	if reason == "?" then
		reason = "resolver"
	end
	local message = ("Missed %s in the %s due to %s (hc: %d%%)"):format(name, group, reason, shot.hitchance)
	color_print(255, 80, 80, message)
	add_notification(message)
	send_webhook(message)
	stats.misses = stats.misses + 1
end

local function on_player_death(e)
	local victim = client.userid_to_entindex(e.userid)
	local attacker = client.userid_to_entindex(e.attacker)
	if attacker == entity.get_local_player() and victim ~= attacker then
		add_notification("Killed " .. entity.get_player_name(victim))
	end
end

local function on_paint()
	local screen_x, screen_y = client.screen_size()
	local realtime = globals.realtime()
	local y = screen_y / 2 + 200
	for i = #notifications, 1, -1 do
		local notification = notifications[i]
		local elapsed = realtime - notification.time
		if elapsed > notification.duration then
			table.remove(notifications, i)
		else
			local alpha = 255
			if elapsed < 0.3 then
				alpha = elapsed / 0.3 * 255
			elseif elapsed > notification.duration - 0.5 then
				alpha = (notification.duration - elapsed) / 0.5 * 255
			end
			local width = renderer.measure_text(nil, notification.text)
			renderer.rectangle(screen_x / 2 - width / 2 - 6, y - 4, width + 12, 20, 15, 15, 15, alpha * 0.6)
			renderer.text(screen_x / 2 - width / 2, y, 255, 255, 255, alpha, nil, 0, notification.text)
			y = y + 24
		end
	end
	local total = stats.hits + stats.misses
	if total > 0 then
		local accuracy = stats.hits / total * 100
		renderer.text(10, screen_y - 30, 200, 200, 200, 255, "", 0, string.format("Accuracy: %.1f%%", accuracy))
	end
end

local export_button = ui.new_button("VISUALS", "Effects", "Export stats", function()
	local encoded = base64.encode(json.stringify(stats))
	clipboard.set(encoded)
	client.color_log(150, 200, 60, "Exported to clipboard")
end)

local import_button = ui.new_button("VISUALS", "Effects", "Import stats", function()
	local success, decoded = pcall(function()
		return json.parse(base64.decode(clipboard.get()))
	end)
	if not success or decoded == nil then
		client.error_log("Invalid data")
		return
	end
	stats = decoded
end)

client.set_event_callback("aim_fire", on_aim_fire)
client.set_event_callback("aim_hit", on_aim_hit)
client.set_event_callback("aim_miss", on_aim_miss)
client.set_event_callback("player_death", on_player_death)
client.set_event_callback("paint", on_paint)
client.set_event_callback("round_start", function()
	shots = {}
end)
client.set_event_callback("shutdown", function()
	database.write("hitlogs_stats", stats)
	database.write("hitlogs_webhook", webhook_url)
end)

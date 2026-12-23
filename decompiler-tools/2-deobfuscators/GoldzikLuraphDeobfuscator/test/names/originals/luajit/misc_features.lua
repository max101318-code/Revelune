local tab, container = "LUA", "B"

local clantag_enabled = ui.new_checkbox(tab, container, "Clan tag")
local killsay_enabled = ui.new_checkbox(tab, container, "Trash talk")
local killsay_delay = ui.new_slider(tab, container, "Trash talk delay", 0, 50, 10, true, "s", 0.1)
local watermark_enabled = ui.new_checkbox(tab, container, "Watermark")
local watermark_color = ui.new_color_picker(tab, container, "Watermark color", 255, 255, 255, 255)
local thirdperson_distance = ui.new_slider(tab, container, "Third person distance", 30, 200, 120)
local aspect_ratio = ui.new_slider(tab, container, "Aspect ratio", 0, 200, 0)
local animation_breakers = ui.new_multiselect(tab, container, "Animation breakers", "Static legs in air", "Pitch 0 on land", "Moonwalk")
local fast_ladder = ui.new_checkbox(tab, container, "Fast ladder")
local clantag_ref = ui.reference("MISC", "Miscellaneous", "Clan tag spammer")
local thirdperson_ref, thirdperson_key = ui.reference("VISUALS", "Effects", "Force third person (alive)")

local clantag_frames = { "", "m", "mi", "mis", "misc", "misc ", "misc", "mis", "mi", "m" }
local phrases = {
	"1",
	"sit down",
	"nice anti-aim, did you get it for free?",
	"owned by misc"
}

local previous_tag = nil
local dragging = false
local drag_x, drag_y = 0, 0
local watermark_x, watermark_y = 20, 20
local on_ground_ticks = 0
local fps_samples = {}

local function get_clantag()
	local tickcount = globals.tickcount() + math.floor(client.latency() / globals.tickinterval())
	local frame = math.floor(tickcount / 24) % #clantag_frames + 1
	return clantag_frames[frame]
end

local function update_clantag()
	if not ui.get(clantag_enabled) then
		if previous_tag ~= nil then
			client.set_clan_tag("")
			previous_tag = nil
		end
		return
	end
	ui.set(clantag_ref, false)
	local tag = get_clantag()
	if tag ~= previous_tag then
		client.set_clan_tag(tag)
		previous_tag = tag
	end
end

local function get_average_fps()
	local frametime = globals.absoluteframetime()
	table.insert(fps_samples, 1, frametime)
	if #fps_samples > 64 then
		table.remove(fps_samples, #fps_samples)
	end
	local sum = 0
	for i = 1, #fps_samples do
		sum = sum + fps_samples[i]
	end
	return math.floor(1 / (sum / #fps_samples) + 0.5)
end

local function is_hovered(x, y, width, height)
	local mouse_x, mouse_y = ui.mouse_position()
	return mouse_x >= x and mouse_x <= x + width and mouse_y >= y and mouse_y <= y + height
end

local function handle_dragging(width, height)
	if not ui.is_menu_open() then
		dragging = false
		return
	end
	local mouse_x, mouse_y = ui.mouse_position()
	local is_pressed = client.key_state(0x01)
	if is_pressed then
		if not dragging and is_hovered(watermark_x, watermark_y, width, height) then
			dragging = true
			drag_x = mouse_x - watermark_x
			drag_y = mouse_y - watermark_y
		end
		if dragging then
			watermark_x = mouse_x - drag_x
			watermark_y = mouse_y - drag_y
		end
	else
		dragging = false
	end
end

local function draw_watermark()
	if not ui.get(watermark_enabled) then
		return
	end
	local r, g, b, a = ui.get(watermark_color)
	local hours, minutes, seconds = client.system_time()
	local ping = math.floor(client.latency() * 1000 + 0.5)
	local text = string.format("misc | %d fps | %d ms | %02d:%02d:%02d", get_average_fps(), ping, hours, minutes, seconds)
	local text_width = renderer.measure_text("", text)
	local width, height = text_width + 10, 20
	handle_dragging(width, height)
	renderer.rectangle(watermark_x, watermark_y, width, height, 20, 20, 20, 180)
	renderer.rectangle(watermark_x, watermark_y, width, 2, r, g, b, a)
	renderer.text(watermark_x + 5, watermark_y + 4, 255, 255, 255, 255, "", 0, text)
end

local function apply_camera()
	local ratio = ui.get(aspect_ratio)
	if ratio == 0 then
		cvar.r_aspectratio:set_float(0)
	else
		cvar.r_aspectratio:set_float(ratio / 100)
	end
	if ui.get(thirdperson_ref) and ui.get(thirdperson_key) then
		cvar.cam_idealdist:set_int(ui.get(thirdperson_distance))
	end
end

local function on_player_death(e)
	if not ui.get(killsay_enabled) then
		return
	end
	local victim_userid, attacker_userid = e.userid, e.attacker
	if victim_userid == nil or attacker_userid == nil then
		return
	end
	local victim_entindex = client.userid_to_entindex(victim_userid)
	local attacker_entindex = client.userid_to_entindex(attacker_userid)
	if attacker_entindex == entity.get_local_player() and entity.is_enemy(victim_entindex) then
		local phrase = phrases[math.random(1, #phrases)]
		local delay = ui.get(killsay_delay) * 0.1
		client.delay_call(delay, client.exec, "say ", phrase)
	end
end

local function on_pre_render()
	local local_player = entity.get_local_player()
	if local_player == nil or not entity.is_alive(local_player) then
		return
	end
	local selected = ui.get(animation_breakers)
	local flags = entity.get_prop(local_player, "m_fFlags")
	local on_ground = bit.band(flags, 1) == 1
	on_ground_ticks = on_ground and on_ground_ticks + 1 or 0
	for _, option in ipairs(selected) do
		if option == "Static legs in air" and not on_ground then
			entity.set_prop(local_player, "m_flPoseParameter", 1, 6)
		elseif option == "Pitch 0 on land" and on_ground_ticks > 8 and on_ground_ticks < 80 then
			entity.set_prop(local_player, "m_flPoseParameter", 0.5, 12)
		elseif option == "Moonwalk" then
			entity.set_prop(local_player, "m_flPoseParameter", 0, 7)
		end
	end
end

local function on_setup_command(cmd)
	if not ui.get(fast_ladder) then
		return
	end
	local local_player = entity.get_local_player()
	local move_type = entity.get_prop(local_player, "m_MoveType")
	if move_type ~= 9 then
		return
	end
	local pitch, yaw = client.camera_angles()
	cmd.yaw = math.floor(cmd.yaw + 0.5)
	cmd.roll = 0
	if cmd.forwardmove > 0 and pitch < 45 then
		cmd.pitch = 89
		cmd.in_moveright = 1
		cmd.in_moveleft = 0
		cmd.in_forward = 0
		cmd.in_back = 1
		if cmd.sidemove == 0 then
			cmd.yaw = cmd.yaw + 90
		end
	end
end

local function draw_enemy_info()
	local enemies = entity.get_players(true)
	for _, player in ipairs(enemies) do
		local x1, y1, x2, y2, alpha = entity.get_bounding_box(player)
		if x1 ~= nil and alpha > 0 then
			local origin_x, origin_y, origin_z = entity.get_prop(player, "m_vecOrigin")
			local eye_x, eye_y, eye_z = client.eye_position()
			local fraction, hit_entity = client.trace_line(entity.get_local_player(), eye_x, eye_y, eye_z, origin_x, origin_y, origin_z + 50)
			local center_x = x1 + (x2 - x1) / 2
			local is_visible = hit_entity == player or fraction > 0.97
			local screen_x, screen_y = renderer.world_to_screen(origin_x, origin_y, origin_z + 80)
			if screen_x ~= nil then
				renderer.text(center_x, y1 - 14, 255, is_visible and 255 or 80, 80, 255 * alpha, "c-", 0, entity.get_player_name(player))
				renderer.line(center_x, y2, screen_x, screen_y, 255, 255, 255, 100)
			end
		end
	end
end

client.set_event_callback("paint", function()
	draw_watermark()
	draw_enemy_info()
	apply_camera()
end)
client.set_event_callback("net_update_end", update_clantag)
client.set_event_callback("player_death", on_player_death)
client.set_event_callback("pre_render", on_pre_render)
client.set_event_callback("setup_command", on_setup_command)
client.register_esp_flag("LOW", 255, 60, 60, function(player)
	local health = entity.get_prop(player, "m_iHealth")
	return health ~= nil and health < 30
end)

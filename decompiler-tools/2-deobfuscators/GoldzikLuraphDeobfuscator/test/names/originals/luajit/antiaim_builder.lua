local pitch_ref = ui.reference("AA", "Anti-aimbot angles", "Pitch")
local yaw_base_ref = ui.reference("AA", "Anti-aimbot angles", "Yaw base")
local yaw_ref, yaw_offset_ref = ui.reference("AA", "Anti-aimbot angles", "Yaw")
local jitter_ref, jitter_offset_ref = ui.reference("AA", "Anti-aimbot angles", "Yaw jitter")
local body_yaw_ref, body_yaw_offset_ref = ui.reference("AA", "Anti-aimbot angles", "Body yaw")
local edge_yaw_ref = ui.reference("AA", "Anti-aimbot angles", "Edge yaw")
local slow_motion, slow_motion_key = ui.reference("AA", "Other", "Slow motion")
local leg_movement = ui.reference("AA", "Other", "Leg movement")
local fake_lag_limit = ui.reference("AA", "Fake lag", "Limit")

local states = { "Global", "Standing", "Moving", "Slow walk", "Crouching", "Air", "Air crouch" }
local state_to_index = {}
for index, state in ipairs(states) do
	state_to_index[state] = index
end

local master_switch = ui.new_checkbox("AA", "Anti-aimbot angles", "Enable builder")
local tab_selector = ui.new_combobox("AA", "Anti-aimbot angles", "Tab", { "Builder", "Misc" })
local state_selector = ui.new_combobox("AA", "Anti-aimbot angles", "State", states)
local manual_left = ui.new_hotkey("AA", "Anti-aimbot angles", "Manual left")
local manual_right = ui.new_hotkey("AA", "Anti-aimbot angles", "Manual right")
local freestanding = ui.new_hotkey("AA", "Anti-aimbot angles", "Freestanding")
local leg_breaker = ui.new_checkbox("AA", "Anti-aimbot angles", "Leg breaker")
local avoid_backstab = ui.new_checkbox("AA", "Anti-aimbot angles", "Avoid backstab")

local builder = {}
for i = 1, #states do
	local prefix = states[i] .. " - "
	builder[i] = {
		override = ui.new_checkbox("AA", "Anti-aimbot angles", prefix .. "Override"),
		yaw_left = ui.new_slider("AA", "Anti-aimbot angles", prefix .. "Yaw left", -180, 180, 0),
		yaw_right = ui.new_slider("AA", "Anti-aimbot angles", prefix .. "Yaw right", -180, 180, 0),
		jitter = ui.new_combobox("AA", "Anti-aimbot angles", prefix .. "Yaw jitter", { "Off", "Offset", "Center", "Random" }),
		jitter_amount = ui.new_slider("AA", "Anti-aimbot angles", prefix .. "Jitter amount", -180, 180, 0)
	}
end

local manual_direction = 0
local last_press = 0
local side = 1
local ground_ticks = 0

local function normalize_yaw(yaw)
	while yaw > 180 do
		yaw = yaw - 360
	end
	while yaw < -180 do
		yaw = yaw + 360
	end
	return yaw
end

local function calculate_angle(x1, y1, x2, y2)
	local delta_x = x2 - x1
	local delta_y = y2 - y1
	if delta_x == 0 and delta_y == 0 then
		return 0
	end
	return math.deg(math.atan2(delta_y, delta_x))
end

local function distance_3d(x1, y1, z1, x2, y2, z2)
	return math.sqrt((x2 - x1) ^ 2 + (y2 - y1) ^ 2 + (z2 - z1) ^ 2)
end

local function is_in_air(player)
	local flags = entity.get_prop(player, "m_fFlags")
	return bit.band(flags, 1) == 0
end

local function get_state(player)
	local vx, vy = entity.get_prop(player, "m_vecVelocity")
	local speed = math.sqrt(vx ^ 2 + vy ^ 2)
	local duck_amount = entity.get_prop(player, "m_flDuckAmount")
	if is_in_air(player) then
		return duck_amount > 0.5 and "Air crouch" or "Air"
	end
	if duck_amount > 0.5 then
		return "Crouching"
	end
	if ui.get(slow_motion) and ui.get(slow_motion_key) then
		return "Slow walk"
	end
	if speed > 5 then
		return "Moving"
	end
	return "Standing"
end

local function get_closest_enemy(local_player)
	local enemies = entity.get_players(true)
	local closest_distance = math.huge
	local closest_enemy = nil
	local my_x, my_y, my_z = entity.get_origin(local_player)
	for i = 1, #enemies do
		local enemy = enemies[i]
		local enemy_x, enemy_y, enemy_z = entity.get_origin(enemy)
		if enemy_x ~= nil then
			local distance = distance_3d(my_x, my_y, my_z, enemy_x, enemy_y, enemy_z)
			if distance < closest_distance then
				closest_distance = distance
				closest_enemy = enemy
			end
		end
	end
	return closest_enemy, closest_distance
end

local function handle_manual()
	ui.set(manual_left, "On hotkey")
	ui.set(manual_right, "On hotkey")
	local curtime = globals.curtime()
	if curtime - last_press < 0.2 then
		return
	end
	if ui.get(manual_left) then
		manual_direction = manual_direction == -90 and 0 or -90
		last_press = curtime
	elseif ui.get(manual_right) then
		manual_direction = manual_direction == 90 and 0 or 90
		last_press = curtime
	end
end

local function apply_settings(settings, yaw)
	ui.set(pitch_ref, "Down")
	ui.set(yaw_base_ref, "At targets")
	ui.set(yaw_ref, "180")
	ui.set(yaw_offset_ref, normalize_yaw(yaw))
	ui.set(jitter_ref, ui.get(settings.jitter))
	ui.set(jitter_offset_ref, ui.get(settings.jitter_amount))
	ui.set(body_yaw_ref, "Jitter")
	ui.set(body_yaw_offset_ref, 0)
	ui.set(edge_yaw_ref, false)
end

local function on_setup_command(cmd)
	if not ui.get(master_switch) then
		return
	end
	local local_player = entity.get_local_player()
	if not entity.is_alive(local_player) then
		return
	end
	handle_manual()
	local state = get_state(local_player)
	local settings = builder[state_to_index[state]]
	if not ui.get(settings.override) then
		settings = builder[1]
	end
	if cmd.chokedcommands == 0 then
		side = side * -1
	end
	local body_yaw = entity.get_prop(local_player, "m_flPoseParameter", 11) * 120 - 60
	local yaw = body_yaw > 0 and ui.get(settings.yaw_right) or ui.get(settings.yaw_left)
	if manual_direction ~= 0 then
		yaw = manual_direction
	end
	if ui.get(avoid_backstab) then
		local enemy, distance = get_closest_enemy(local_player)
		if enemy ~= nil and distance < 200 then
			local weapon = entity.get_player_weapon(enemy)
			if weapon ~= nil and entity.get_classname(weapon) == "CKnife" then
				yaw = 180
			end
		end
	end
	apply_settings(settings, yaw)
	if ui.get(leg_breaker) then
		ui.set(leg_movement, side == 1 and "Always slide" or "Never slide")
	end
	if is_in_air(local_player) then
		ground_ticks = 0
		cmd.force_defensive = true
	else
		ground_ticks = ground_ticks + 1
	end
end

local function update_menu()
	local enabled = ui.get(master_switch)
	local tab = ui.get(tab_selector)
	local selected_state = ui.get(state_selector)
	ui.set_visible(tab_selector, enabled)
	ui.set_visible(state_selector, enabled and tab == "Builder")
	ui.set_visible(manual_left, enabled and tab == "Misc")
	ui.set_visible(manual_right, enabled and tab == "Misc")
	ui.set_visible(leg_breaker, enabled and tab == "Misc")
	for i, settings in ipairs(builder) do
		local show = enabled and tab == "Builder" and states[i] == selected_state
		for name, element in pairs(settings) do
			ui.set_visible(element, show and (name == "override" or i == 1 or ui.get(settings.override)))
		end
	end
end

ui.set_callback(master_switch, update_menu)
ui.set_callback(tab_selector, update_menu)
ui.set_callback(state_selector, update_menu)
update_menu()

client.set_event_callback("setup_command", on_setup_command)
client.set_event_callback("shutdown", function()
	ui.set(leg_movement, "Off")
	ui.set(fake_lag_limit, 14)
end)

local ffi = require("ffi")
local vector = require("vector")

local menu = {
	enabled = ui.new_checkbox("LUA", "A", "Enable indicators"),
	color = ui.new_color_picker("LUA", "A", "Indicator color", 150, 200, 60, 255),
	style = ui.new_combobox("LUA", "A", "Indicator style", { "Classic", "Modern", "Minimal" }),
	elements = ui.new_multiselect("LUA", "A", "Elements", { "Double tap", "Hide shots", "Minimum damage", "Velocity" }),
	offset = ui.new_slider("LUA", "A", "Vertical offset", -200, 200, 30, true, "px")
}

local double_tap, double_tap_key = ui.reference("RAGE", "Aimbot", "Double tap")
local hide_shots, hide_shots_key = ui.reference("AA", "Other", "On shot anti-aim")
local min_damage = ui.reference("RAGE", "Aimbot", "Minimum damage")
local fake_duck = ui.reference("RAGE", "Other", "Duck peek assist")
local force_baim = ui.reference("RAGE", "Aimbot", "Force body aim")

local screen_width, screen_height = client.screen_size()
local animations = {}
local last_update = globals.realtime()

local function lerp(a, b, t)
	return a + (b - a) * t
end

local function clamp(value, min, max)
	return math.max(min, math.min(max, value))
end

local function contains(tbl, value)
	for i = 1, #tbl do
		if tbl[i] == value then
			return true
		end
	end
	return false
end

local function animate(name, target, speed)
	if animations[name] == nil then
		animations[name] = 0
	end
	animations[name] = lerp(animations[name], target, globals.frametime() * speed)
	return animations[name]
end

local function rgba_to_hex(r, g, b, a)
	return string.format("%02x%02x%02x%02x", r, g, b, a)
end

local function rounded_rectangle(x, y, w, h, r, g, b, a, radius)
	renderer.rectangle(x + radius, y, w - radius * 2, h, r, g, b, a)
	renderer.rectangle(x, y + radius, radius, h - radius * 2, r, g, b, a)
	renderer.rectangle(x + w - radius, y + radius, radius, h - radius * 2, r, g, b, a)
	renderer.circle(x + radius, y + radius, r, g, b, a, radius, 180, 0.25)
	renderer.circle(x + w - radius, y + radius, r, g, b, a, radius, 90, 0.25)
	renderer.circle(x + radius, y + h - radius, r, g, b, a, radius, 270, 0.25)
	renderer.circle(x + w - radius, y + h - radius, r, g, b, a, radius, 0, 0.25)
end

local function gradient_text(text, r, g, b, a, r2, g2, b2, a2)
	local output = ""
	local len = #text - 1
	local r_inc = (r2 - r) / len
	local g_inc = (g2 - g) / len
	local b_inc = (b2 - b) / len
	local a_inc = (a2 - a) / len
	for i = 1, len + 1 do
		output = output .. ("\a%02x%02x%02x%02x%s"):format(r, g, b, a, text:sub(i, i))
		r = r + r_inc
		g = g + g_inc
		b = b + b_inc
		a = a + a_inc
	end
	return output
end

local function get_velocity(player)
	local x, y, z = entity.get_prop(player, "m_vecVelocity")
	if x == nil then
		return 0
	end
	return math.sqrt(x * x + y * y)
end

local function is_double_tap_active()
	return ui.get(double_tap) and ui.get(double_tap_key) and not ui.get(fake_duck)
end

local function get_charge(player)
	local weapon = entity.get_player_weapon(player)
	if weapon == nil then
		return false
	end
	local tickbase = entity.get_prop(player, "m_nTickBase")
	local next_attack = entity.get_prop(player, "m_flNextAttack")
	local next_primary_attack = entity.get_prop(weapon, "m_flNextPrimaryAttack")
	local curtime = globals.tickinterval() * (tickbase - 16)
	return curtime >= next_attack and curtime >= next_primary_attack
end

local function draw_modern(x, y, r, g, b, a, local_player)
	local scoped = entity.get_prop(local_player, "m_bIsScoped") == 1
	local scope_offset = animate("scope", scoped and 30 or 0, 12)
	local title = "INDICATORS"
	local text_width, text_height = renderer.measure_text("-", title)
	renderer.text(x + scope_offset, y, 255, 255, 255, 255, "-c", 0, title)
	local selected = ui.get(menu.elements)
	local offset = text_height + 2
	if contains(selected, "Double tap") then
		local alpha = animate("dt", is_double_tap_active() and 255 or 0, 8)
		if alpha > 1 then
			local charged = get_charge(local_player)
			if charged then
				renderer.text(x + scope_offset, y + offset, r, g, b, alpha, "-c", 0, "DT")
			else
				renderer.text(x + scope_offset, y + offset, 255, 60, 60, alpha, "-c", 0, "DT")
			end
			renderer.circle_outline(x + scope_offset + text_width / 2 + 8, y + offset, r, g, b, alpha, 5, 0, charged and 1 or 0.5, 2)
			offset = offset + 10
		end
	end
	if contains(selected, "Minimum damage") then
		local damage = ui.get(min_damage)
		renderer.text(x + scope_offset, y + offset, 255, 255, 255, 200, "-c", 0, "DMG: " .. damage)
		offset = offset + 10
	end
	if contains(selected, "Velocity") then
		local velocity = get_velocity(local_player)
		local width = clamp(velocity / 250, 0, 1) * 60
		rounded_rectangle(x - 30 + scope_offset, y + offset, 60, 4, 20, 20, 20, 150, 2)
		renderer.gradient(x - 30 + scope_offset, y + offset, width, 4, r, g, b, a, r, g, b, 0, true)
	end
end

local function draw_classic(x, y, r, g, b, a)
	local pulse = math.abs(math.sin(globals.realtime() * 2)) * 255
	local header = gradient_text("classic", r, g, b, a, 255, 255, 255, pulse)
	renderer.text(x, y, 255, 255, 255, 255, "cb", 0, header)
	if ui.get(force_baim) then
		renderer.indicator(r, g, b, a, "BAIM")
	end
	if ui.get(hide_shots) and ui.get(hide_shots_key) then
		renderer.indicator(143, 194, 21, 255, "OSAA")
	end
end

local function on_paint()
	if not ui.get(menu.enabled) then
		return
	end
	local local_player = entity.get_local_player()
	if local_player == nil or not entity.is_alive(local_player) then
		return
	end
	local r, g, b, a = ui.get(menu.color)
	local x, y = screen_width / 2, screen_height / 2 + ui.get(menu.offset)
	local style = ui.get(menu.style)
	if style == "Modern" then
		draw_modern(x, y, r, g, b, a, local_player)
	elseif style == "Classic" then
		draw_classic(x, y, r, g, b, a)
	else
		renderer.text(x, y, r, g, b, a, "-c", 0, "#" .. rgba_to_hex(r, g, b, a))
	end
	last_update = globals.realtime()
end

local function update_visibility()
	local enabled = ui.get(menu.enabled)
	ui.set_visible(menu.color, enabled)
	ui.set_visible(menu.style, enabled)
	ui.set_visible(menu.elements, enabled and ui.get(menu.style) == "Modern")
	ui.set_visible(menu.offset, enabled)
end

local function on_checkbox_change(reference)
	update_visibility()
	local callback = ui.get(reference) and client.set_event_callback or client.unset_event_callback
	callback("paint", on_paint)
end

ui.set_callback(menu.enabled, on_checkbox_change)
ui.set_callback(menu.style, update_visibility)
update_visibility()

client.set_event_callback("paint_ui", function()
	screen_width, screen_height = client.screen_size()
end)

client.set_event_callback("shutdown", function()
	animations = {}
end)

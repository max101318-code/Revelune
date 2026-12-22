-- REVELUNE-SYNTHETIC-TRACE-FIXTURE: budget cap + many decoded bytes
-- No real obfuscated sample; authored by the project to test the event cap.
local out = ""
for i = 1, 40 do
	out = out .. string.char(97 + (i % 26))
end
local chunk = loadstring("return '" .. out .. "'")
GLOBAL_ACC = chunk()
__revelune_const(1, out)
print("done", #GLOBAL_ACC)

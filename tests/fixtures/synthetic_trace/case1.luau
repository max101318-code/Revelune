-- REVELUNE-SYNTHETIC-TRACE-FIXTURE: harmless arithmetic + string + env + loadstring
-- No real obfuscated sample; authored by the project for controlled hook testing.
local greeting = string.char(104, 105)
local n = 1 + 1
local fn = loadstring("return 40 + 2")
local answer = fn()
local slot = __revelune_const(3, "print")
SYNTH_SEEN = n + answer
local loaded = __revelune_load("return 'ok'")
print(greeting, slot, SYNTH_SEEN, loaded())

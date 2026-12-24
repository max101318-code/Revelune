-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE: held-out auth-whitelist + negative-trap + conditional constants
-- No real obfuscated sample; authored by the project for controlled pattern-mining cross-check.
-- Same environment-key structure as case_whitelist.luau, but different literals, branch names
-- and constant tags, so exact-value patterns must NOT transfer while key->unlock structure can.
local guard = table.create(-1, 0)
local placeId = game.PlaceId
if placeId == 99112233 or placeId == 55667788 then
    local secret = __revelune_const(11, "AltPlaceIdSecret")
    __revelune_concolic("branch", "alt_placeid_ok", secret)
else
    __revelune_concolic("branch", "alt_placeid_deny", "none")
end
if localPlayer.Name == "ZetaRunner" or localPlayer.Name == "OmegaTester" then
    local secret = __revelune_const(12, "AltNameSecret")
    __revelune_concolic("branch", "alt_name_ok", secret)
else
    __revelune_concolic("branch", "alt_name_deny", "none")
end
if localPlayer.UserId == 424242424 then
    local secret = __revelune_const(13, "AltUserIdSecret")
    __revelune_concolic("branch", "alt_userid_ok", secret)
end

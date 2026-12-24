-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE: harmless auth-whitelist + negative-trap + conditional constants
-- No real obfuscated sample; authored by the project for controlled concolic exploration.
local guard = table.create(-1, 0)
local placeId = game.PlaceId
if placeId == 2753915549 or placeId == 4442272183 then
    local secret = __revelune_const(1, "PlaceIdBranchUnlocked")
    __revelune_concolic("branch", "placeid_whitelist", secret)
else
    __revelune_concolic("branch", "placeid_default", "none")
end
if localPlayer.Name == "KXbMrzy" or localPlayer.Name == "fanoffgteev999" then
    local secret = __revelune_const(2, "NameBranchUnlocked")
    __revelune_concolic("branch", "name_whitelist", secret)
else
    __revelune_concolic("branch", "name_default", "none")
end
if localPlayer.UserId == 123456789 then
    local secret = __revelune_const(3, "UserIdBranchUnlocked")
    __revelune_concolic("branch", "userid_whitelist", secret)
end

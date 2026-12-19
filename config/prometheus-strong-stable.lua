-- config/prometheus-strong-stable.lua
--
-- The step list our [11] level 4 uses instead of Prometheus' own "Strong" preset.
-- It is upstream `src/presets.lua` ["Strong"] copied step-for-step with ONE setting
-- dropped: NumbersToExpressions' `NumberRepresentationMutation = true`.
--
-- Why (measured 2026-10-07, on this bundled Prometheus + its own bin/lua.exe):
--   Strong        -> artifact dies while loading: "attempt to perform arithmetic on
--                    local 't' (a boolean value)"
--   Strong - that one setting -> artifact prints exactly the original's stdout.
--   That setting alone on a plain file -> fine. It only breaks once Vmify has renamed
--   the registers, i.e. the mutated number literals and the VM's own locals collide.
--   Our [同價] gate already refused to call that equivalent (it printed
--   「檔在同一個執行器下跑不起來」), so nothing broken ever shipped - but a level 4
--   that cannot run is not a product either. 31,503 bytes here vs 33,701 bytes for the
--   upstream preset on the same sample, and every other step is untouched.
--
-- Want the upstream preset verbatim? `--preset Strong` still means Strong, and this
-- file is only what level 4 routes to.
return {
	LuaVersion = "Lua51",
	VarNamePrefix = "",
	NameGenerator = "MangledShuffled",
	PrettyPrint = false,
	Seed = 0,
	Steps = {
		{ Name = "Vmify", Settings = {} },
		{ Name = "EncryptStrings", Settings = {} },
		{ Name = "AntiTamper", Settings = { UseDebug = false } },
		{ Name = "Vmify", Settings = {} },
		{
			Name = "ConstantArray",
			Settings = {
				Threshold = 1,
				StringsOnly = true,
				Shuffle = true,
				Rotate = true,
				LocalWrapperThreshold = 0
			}
		},
		{ Name = "NumbersToExpressions", Settings = {} },
		{ Name = "WrapInFunction", Settings = {} },
	},
}

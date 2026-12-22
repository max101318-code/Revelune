--!nocheck
--[[
	envlog_trace_hook.luau - controlled synthetic trace hook shim (p749).

	This shim is prepended ONLY to harness-owned synthetic Luau fixtures by
	tools/envlog_trace_hook.py. It is NOT part of the production devirt runtime
	(runtime/envlog.luau is untouched) and is NEVER applied to an unknown sample.

	It wraps a handful of global operations on a fake, empty globals table and
	emits tab-separated trace frames on stdout:

	    \0SNAP <kind>\t<line>\t<column>\t<value>

	kind is one of the six in revelune.snapshot-hook/1:
	    load, loadstring, string_decoded, env_read, env_write, const_pool_read
	The Python driver assigns seq, binds origin.file = harness://<sha256>#<name>,
	validates the stream with envlog_replay.py, and hands it to dualtrack_crosscheck.py.
	This shim never opens a file, never uses io/os, never calls network, and caps
	emitted frames at __HOOK_MAX_EVENTS so a fixture cannot run away.
]]

local G = getfenv(0)
local REAL_PRINT = G.print
local REAL_LOADSTRING = G.loadstring
local REAL_LOAD = G.load
local REAL_CHAR = G.string.char
local REAL_TOSTIRNG = G.tostring
local REAL_GSUB = G.string.gsub
local REAL_TONUMBER = G.tonumber
local REAL_TYPE = G.type
local REAL_RAWGET = G.rawget
local REAL_SETFENV = G.setfenv
local REAL_DEBUG = G.debug

local MAX_EVENTS = __HOOK_MAX_EVENTS or 256
local seq = 0
local budget_hit = false

local function esc(v)
	local s = REAL_TOSTIRNG(v)
	s = REAL_GSUB(s, "\t", " ")
	s = REAL_GSUB(s, "\r", "")
	s = REAL_GSUB(s, "\n", "\\n")
	return s
end

local function emit(kind, value, line, column)
	if seq >= MAX_EVENTS then
		if not budget_hit then
			budget_hit = true
			REAL_PRINT("\0SNAPBUDGET " .. REAL_TOSTIRNG(MAX_EVENTS))
		end
		return
	end
	seq = seq + 1
	REAL_PRINT("\0SNAP " .. kind .. "\t" .. REAL_TOSTIRNG(line or 1) ..
		"\t" .. REAL_TOSTIRNG(column or 1) .. "\t" .. esc(value))
end

-- line of the call site that triggered the wrapped operation
local function caller_line()
	local info = REAL_DEBUG.info and REAL_DEBUG.info(3, "l")
	return REAL_TONUMBER(info) or 1
end

-- 1) string.char proxy -> string_decoded
local REAL_STRING = G.string
local string_proxy = setmetatable({}, { __index = function(_, k)
	if k == "char" then
		return function(...)
			local r = REAL_CHAR(...)
			emit("string_decoded", r, caller_line(), 1)
			return r
		end
	end
	return REAL_STRING[k]
end })
G.string = string_proxy

-- 2) loadstring / load wrappers -> loadstring / load
G.loadstring = function(src, chunkname)
	emit("loadstring", src, caller_line(), 1)
	return REAL_LOADSTRING(src, chunkname)
end
if REAL_LOAD then
	G.load = function(src, chunkname, mode, env)
		emit("load", src, caller_line(), 1)
		return REAL_LOAD(src, chunkname, mode, env)
	end
end

-- 3) const_pool_read + load helpers exposed to synthetic fixtures
G.__revelune_const = function(slot, value)
	emit("const_pool_read", REAL_TOSTIRNG(slot) .. "=" .. REAL_TOSTIRNG(value),
		caller_line(), 1)
	return value
end
G.__revelune_load = function(src)
	emit("load", src, caller_line(), 1)
	return REAL_LOADSTRING(src)
end

-- 4) globals read/write proxy via setfenv on the fixture's chunk (level 1)
local env_proxy = setmetatable({}, {
	__index = function(_, k)
		if k ~= "__revelune_const" then
			emit("env_read", REAL_TOSTIRNG(k), caller_line(), 1)
		end
		return G[k]
	end,
	__newindex = function(_, k, v)
		emit("env_write", REAL_TOSTIRNG(k), caller_line(), 1)
		G[k] = v
	end,
})
REAL_SETFENV(1, env_proxy)

REAL_PRINT("\0SNAPBEGIN")

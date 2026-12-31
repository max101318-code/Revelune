-- ib1_runtime_capture.lua — 在 Lua 5.4 沙盒中執行 IronBrew1 columnar VM 樣本並擷取 VM 狀態。
-- 由 tools/ib1_runtime_deob.py 呼叫：lua54.exe ib1_runtime_capture.lua <已插樁的樣本> <輸出目錄>
--
-- 沙盒：只給 string/table/math/coroutine 的複本 + 安全基底函式 + 擷取用的 print/__CAP；
--       沒有 io/os/package/debug/require/dofile/loadfile/load/loadstring。
--       宿主端另設指令數上限（debug.sethook），超過即中止，避免無窮迴圈或炸記憶體前的空轉。
-- 擷取：__CAP(name, value) 先把值收起來；'vm' 會在當下深拷貝指令欄位（co/cm/cl/cr/cn 會被
--       VM 自修改），其餘表（bw/br/cd/cf/ce）保留參考，等整個程式跑完再序列化（常數表是延遲填入的）。
-- 輸出：<輸出目錄>/<name>_<n>.dump（S 式文字，由 ib1_columnar.parse_capture_dump 解析）。

local sample_path, outdir = arg[1], arg[2]
if not sample_path or not outdir then
  io.stderr:write("usage: lua ib1_runtime_capture.lua <patched.lua> <outdir>\n")
  os.exit(2)
end
local f = assert(io.open(sample_path, "rb"))
local src = f:read("*a")
f:close()

local out = io.stdout
local env = {}
env._G = env
for _, name in ipairs({ "string", "table", "math", "coroutine" }) do
  local t = {}
  for k, v in pairs(_G[name]) do t[k] = v end
  if name == "string" then t.dump = nil end -- 不給 bytecode 傾印（沙盒最小化）
  env[name] = t
end
env.print = function(...)
  local n = select("#", ...)
  local parts = {}
  for i = 1, n do parts[i] = tostring(select(i, ...)) end
  out:write("PRINT: " .. table.concat(parts, "\t") .. "\n")
end
for _, k in ipairs({ "select", "tonumber", "tostring", "type", "pairs", "ipairs", "next",
  "rawget", "rawset", "rawequal", "setmetatable", "getmetatable", "pcall", "xpcall",
  "error", "assert", "collectgarbage" }) do
  env[k] = _G[k]
end

local caps = {}

local function qstr(s)
  local t = {}
  for i = 1, #s do
    local b = s:byte(i)
    if b >= 32 and b < 127 and b ~= 34 and b ~= 92 then
      t[#t + 1] = string.char(b)
    else
      t[#t + 1] = string.format("\\%03d", b)
    end
  end
  return '"' .. table.concat(t) .. '"'
end

local function ser(v, seen)
  local tv = type(v)
  if tv == "string" then
    return "S(" .. #v .. ")" .. qstr(v)
  elseif tv == "number" then
    if math.type(v) == "integer" then return string.format("N%d", v) end
    if v == math.floor(v) and math.abs(v) < 1e15 then return string.format("N%d", math.floor(v)) end
    return string.format("F%.17g", v)
  elseif tv == "boolean" then
    return v and "B1" or "B0"
  elseif tv == "nil" then
    return "Z"
  elseif tv == "function" then
    return "FN"
  elseif tv == "table" then
    if seen[v] then return "REF" end
    seen[v] = true
    local n, maxi, mini, allint = 0, -1, 0, true
    for k in pairs(v) do
      n = n + 1
      if type(k) == "number" and k == math.floor(k) then
        if k > maxi then maxi = k end
        if k < mini then mini = k end
      else
        allint = false
      end
    end
    if allint and n > 0 and maxi >= 0 and (maxi - mini + 1) == n then
      local parts = {}
      for i = mini, maxi do parts[#parts + 1] = ser(v[i], seen) end
      seen[v] = nil
      return "A" .. mini .. "+" .. n .. "{" .. table.concat(parts, ",") .. "}"
    end
    local keys = {}
    for k in pairs(v) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b)
      local ta, tb = type(a), type(b)
      if ta ~= tb then return ta < tb end
      if ta == "number" or ta == "string" then return a < b end
      return tostring(a) < tostring(b)
    end)
    local parts = {}
    for _, k in ipairs(keys) do
      parts[#parts + 1] = ser(k, seen) .. "=" .. ser(v[k], seen)
    end
    seen[v] = nil
    return "T" .. n .. "{" .. table.concat(parts, ",") .. "}"
  end
  return "OTH"
end

local function shallow_copy(t)
  local r = {}
  for k, v in pairs(t) do r[k] = v end
  return r
end

env.__CAP = function(name, v)
  if name == "vm" and type(v) == "table" then
    local snap = shallow_copy(v)
    if type(v.ci) == "table" then
      local nci = {}
      for i = 1, #v.ci do
        local col = v.ci[i]
        if type(col) == "table" then
          local c2 = {}
          for j = 1, #col do c2[j] = col[j] end
          nci[i] = c2
        else
          nci[i] = col
        end
      end
      snap.ci = nci
    end
    if type(v.ca) == "table" then
      local nca = {}
      for k, val in pairs(v.ca) do
        if type(val) == "table" then nca[k] = shallow_copy(val) else nca[k] = val end
      end
      snap.ca = nca
    end
    caps[#caps + 1] = { name, snap }
  else
    caps[#caps + 1] = { name, v }
  end
end

-- 指令數上限
local budget = tonumber(os.getenv("REVELUNE_IB1_LUA_BUDGET") or "") or 600000000
local steps = 0
local STEP = 1000000
local exceeded = false
debug.sethook(function()
  steps = steps + 1
  if steps * STEP > budget then
    exceeded = true
    error("instruction budget exceeded (" .. budget .. ")", 2)
  end
end, "", STEP)

local chunk, err = load(src, "@ib1sample", "t", env)
if not chunk then
  out:write("LOADERR: " .. tostring(err) .. "\n")
  os.exit(2)
end
local ok, e = xpcall(chunk, function(msg) return tostring(msg) end)
debug.sethook()
out:write(string.format("RESULT ok=%s err=%s instrs=%d budget_hit=%s\n", tostring(ok), tostring(e), steps * STEP, tostring(exceeded)))

for i, c in ipairs(caps) do
  local fn = outdir .. "/" .. c[1] .. "_" .. i .. ".dump"
  local w = assert(io.open(fn, "w"))
  w:write(ser(c[2], {}))
  w:close()
end
out:write("CAPS " .. #caps .. "\n")

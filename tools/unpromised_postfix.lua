-- Our-side post-pass for UnPromised output.  Keeps the vendored upstream engine
-- byte-identical; fixes two structural losses observed in the local APEX closed loop:
--   1. `return x:gsub(...)` leaked gsub's substitution count as a trailing vararg.
--   2. a trailing `while true do ... end` kept a function-exit `return` inside its
--      body, aborting the dispatcher after one step.
-- Run from the vendored engine root: lua tools/unpromised_postfix.lua <input> <output>
local A=require("src.frontend.ast")
local E=require("src.backend.emit")
local MS=require("src.passes.misc")

local function is_gsub(e)
  local u=A.unp(e)
  if u[1]=="MCall" and u[3]=="gsub" then return true end
  if u[1]=="Call" then
    local fn=A.unp(u[2])
    if fn[1]=="Field" and fn[3]=="gsub" then return true end
    if fn[1]=="Var" and fn[2]=="gsub" then return true end
    if fn[1]=="Idx" then
      local k=A.unp(fn[3])
      if k[1]=="Str" and k[2]=="gsub" then return true end
    end
  end
  return false
end

local fixed_gsub,fixed_while=0,0
local inf=assert(io.open(arg[1],"r"),"cannot open input")
local source=inf:read("*a")
inf:close()
local ast=MS.map_blk(A.parse(source),function(b)
  local sts=b[2]
  for _,s in ipairs(sts) do
    if s[1]=="Return" and #s[2]==1 and s[2][1][1]~="Paren" then
      local e=A.unp(s[2][1])
      if (e[1]=="Call" or e[1]=="MCall") and is_gsub(e) then
        s[2][1]={"Paren",s[2][1]}
        fixed_gsub=fixed_gsub+1
      end
    end
  end
  if #sts>0 then
    local last=sts[#sts]
    if last[1]=="While" then
      local wb=last[3] and last[3][2]
      if wb and #wb>0 and wb[#wb][1]=="Return" and #wb[#wb][2]==0 then
        table.remove(wb)
        local gi
        for i,s in ipairs(wb) do
          if s[1]=="If" and #s[2]==1 and not s[3] then
            local c=A.unp(s[2][1][1])
            if c[1]=="Var" then gi=i end
          end
        end
        if gi then
          local cv=A.unp(wb[gi][2][1][1])
          table.insert(wb,gi,{"If",{{{"Un","not",cv},{"Block",{{"Break"}}}}},false})
          local tail={}
          for i=#wb,gi+2,-1 do tail[#tail+1]=wb[i] table.remove(wb,i) end
          for i=1,math.floor(#tail/2) do tail[i],tail[#tail-i+1]=tail[#tail-i+1],tail[i] end
          for _,s in ipairs(tail) do sts[#sts+1]=s end
        else
          wb[#wb+1]={"Break"}
        end
        fixed_while=fixed_while+1
      end
    end
  end
  return {"Block",sts}
end)

local f=io.open(arg[2],"w")
assert(f,"cannot open output")
f:write(E.emit(ast))
f:close()
print(string.format("unpromised_postfix: gsub=%d while=%d",fixed_gsub,fixed_while))

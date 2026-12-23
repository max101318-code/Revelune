'use strict';
/*
 * Small programs that together use every feature of the language. They print what they compute, so that two versions can be compared.
 * Two rules keep the output comparable: messages are printed without their position ("name:12: "), which an interpreter cannot preserve,
 * and nothing depends on things Lua leaves open (order of assignments in one statement, order of pairs() over hash keys).
 *
 *   { name, source, hosts, styles }    hosts: where the program is valid, default everywhere
 *                                       styles: which virtual machines have instructions for it, default all
 */
const ALL = ['luau', 'lua51', 'luajit', 'lua54', 'fivem'];
const WITH_GOTO = ['luajit', 'lua54', 'fivem'];
const WITH_FENV = ['luau', 'lua51', 'luajit'];
const INTEGERS = ['lua54', 'fivem'];
const WITH_BIT_OPERATORS = ['v14', 'v15']; // the older ones run the byte code of Lua 5.1
const YIELD_ACROSS_PCALL = ['luau', 'luajit', 'lua54', 'fivem'];

const programs = [];
function add(name, source, hosts = ALL, styles = null) { programs.push({ name, source, hosts, styles }); }

add('hello', 'print("hello")');

add('arithmetic', String.raw`
local a, b, c = 7, 3, -2.5
print(a + b, a - b, a * b, a / b, a % b, a ^ b, -a, -c)
print(a % -b, -a % b, c % 2, 2 ^ 0.5 > 1.41, 2 ^ -1, -2 ^ 2)
print(1 + 2 * 3 - 4 / 2, (1 + 2) * 3, 2 ^ 3 ^ 2, 10 - 3 - 2, 100 / 10 / 5)
print(0.1 + 0.2 == 0.3, 0.1 + 0.2, 1e15, 1e100, 123456789, 0.5, 1 / 3)
print("10" + 5, "3" * "4", 10 .. 20, "0x10" + 0)
local x = 5
x = x + 1
x = x * x - x / 2
print(x, x > 32 and x < 34, math.floor(x))
print(1 / 0, -1 / 0, 0 / 0 ~= 0 / 0)
`);

add('numbers', String.raw`
print(0, 1, -1, 255, 256, 65535, 65536, 2147483647, 2147483648, 4294967295, 4294967296)
print(1e300 * 1e10 == math.huge, 5e-324 > 0, 2.2250738585072014e-308, 1.7976931348623157e308)
print(0.1, 0.25, 3.14159265358979, 1e-10, 123.456, -0.001)
print(9007199254740991, 9007199254740993 == 9007199254740992, 0xff, 0xFFFFFFFF, 1e3)
local t = {}
for i = 1, 5 do t[i] = i * 1.5 end
print(table.concat(t, " "))
print(tostring(1e15), tostring(12345678901234), 2^31, 2^53, -0 + 10, -0 * 3 == 0)
`);

add('comparisons', String.raw`
local nan = 0 / 0
local function row(a, b) print(a < b, a <= b, a > b, a >= b, a == b, a ~= b) end
row(1, 2) row(2, 1) row(2, 2) row(nan, 1) row(nan, nan) row("a", "b") row("Z", "a") row("", "a") row("a\0b", "a\0c")
print(1 == "1", nil == false, "x" == "x", {} == {}, print == print)
local a, b = 1, 2
if not (a > b) then print("not greater") end
if not (a > nan) then print("nan is not greater") end
if a < b and b < 3 and not (a == b) then print("chain") end
print(not (a < b), not not a, not nil, a < b == true, (a < b) == (b > a))
print(5 > a, 5 >= b, 1 == a, "k" ~= "k", 3 < 2, nil == nil)
`);

add('logic', String.raw`
local function show(...) print(select("#", ...), ...) end
local t, f, n = true, false, nil
show(t and 1, f and 1, n and 1, t or 2, f or 2, n or 2)
show(t and f or 3, f and t or 3, (t or f) and 4, (f or n) and 4, t and n)
show(n or f, f or n, n and f, f and n)
show(1 and 2 and 3, 1 and nil and 3, nil or false or 5, nil or false or nil)
local x = 5
local size = x > 10 and "big" or x > 3 and "middle" or "small"
print(size, x > 3 and x < 6, x > 3 or error("never"), x < 3 and error("never"))
x = x and x + 1 or 0
print(x)
local y = not x or x == 6 and "six"
print(y, not (x and y), not x == nil)
local function side(v) io_count = (io_count or 0) + 1 return v end
print(side(false) and side(1) or side(2), io_count)
if (x == 6 or side(true)) and not (x == 7 and side(true)) then print("ok", io_count) end
while x > 0 and (x ~= 3 or f) do x = x - 1 end
print(x)
local z = (x == 3 and y) and (f or "deep")
print(z)
`);

add('strings', String.raw`
print("tab\tquote\"back\\slash", 'single "quoted"', "\65\066\x43", "a\
b")
print([[long
string]], [==[with ]] inside]==], #"a\0b\0c")
local all = {}
for i = 0, 255 do all[#all + 1] = string.char(i) end
local s = table.concat(all)
print(#s, s:byte(1), s:byte(256), s:sub(66, 70), s:find("ABC", 1, true))
print("\0\1\2\127\128\255" == string.char(0, 1, 2, 127, 128, 255), ("\200\201"):byte(1, -1))
print("a" .. "b" .. "c" .. 1 .. 2.5 .. "d", 1 .. "", -1 .. "x")
print(("abc"):upper(), ("x"):rep(3), #"four", ("%d-%s"):format(5, "x"), ("abc"):len())
local str = "hello world"
print(str:sub(2, 4), str:sub(-3), str:find("wor"), str:gsub("o", "0"))
for word, pos in str:gmatch("(%a+)()") do print(word, pos) end
print(str:gsub("%w+", function(w) return w:reverse() end))
print(string.format("%5d|%-5s|%05.1f|%x|%q", 42, "ab", 3.14159, 255, "q\"q"))
print(tostring(nil), tostring(true), tonumber("0x1F"), tonumber("  12  "), tonumber("abc"), tonumber("z", 36), tonumber("1e2"))
`);

add('locals', String.raw`
local a, b, c = 1, 2
print(a, b, c)
local a = a + 1
do local a = "inner" print(a) local b = a .. b print(b) end
print(a, b)
a, b = b, a
print(a, b)
local i, t = 1, {}
i, t[i] = i + 1, 20
print(i, t[1], t[2])
local function three() return 1, 2, 3 end
local x, y, z, w = three()
print(x, y, z, w)
x, y, z = 0, three()
print(x, y, z)
x, y = three(), 10
print(x, y)
x, y, z = (three())
print(x, y, z)
local p, q, r, s = "p", three()
print(p, q, r, s)
local t1 = {}
t1.a, t1.b, t1[1], t1[2] = three()
print(t1.a, t1.b, t1[1], t1[2])
`);

add('globals', String.raw`
counter = 0
function increment(n) counter = counter + (n or 1) return counter end
increment() increment(5)
print(counter, undefined_name, type(increment))
name, value = "n", 10
name, value = value, name
print(name, value)
local G = getfenv and getfenv() or _G
G.dynamic = "through the environment"
print(dynamic, G["counter"], rawget(G, "value"))
print(math.max(1, 5, 3), string.len("abc"), type(table.concat))
function increment() return "replaced" end
print(increment())
`);

add('tables', String.raw`
local t = {10, 20, 30, x = 1, ["y z"] = 2, [100] = 3, [1.5] = "f", [true] = "b", nested = {a = {b = {c = "deep"}}}}
print(#t, t[1], t[3], t.x, t["y z"], t[100], t[1.5], t[true], t.nested.a.b.c, t[4], t.none)
t.nested.a.b.c = "changed"
t[#t + 1] = 40
t.x = nil
print(#t, t[4], t.x, t.nested.a.b.c)
local function pack2(...) return {n = select("#", ...), ...} end
local p = pack2(1, nil, 3, nil)
print(p.n, p[1], p[2], p[3])
local function two() return "a", "b" end
print(#{two()}, #{two(), two()}, #{(two())}, #{two(), x = 1}, #{1, 2, two()})
local big = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,
  51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91,92,93,94,95,96,97,98,99,100,two()}
print(#big, big[50], big[51], big[100], big[101], big[102])
local keys = {}
for k in pairs({a = 1, b = 2, c = 3}) do keys[#keys + 1] = k end
table.sort(keys)
print(table.concat(keys, ","))
local m = {{1, 2}, {3, 4}}
m[1][2], m[2][1] = m[2][1], m[1][2]
print(m[1][1], m[1][2], m[2][1], m[2][2])
table.insert(m, 1, "first") table.insert(m, "last")
print(#m, m[1], m[4], table.remove(m), table.remove(m, 1), #m)
print(next({}), next({5}), rawequal(t, t), rawget(t, 1))
local s = {} s[s] = s s.f = function() return s end
print(s[s] == s, s.f().f() == s)
print(({1, 2, 3})[2], ({x = 5}).x, #"abc" + #{1, 2})
`);

add('functions', String.raw`
local function none() end
local function id(...) return ... end
local function count(...) return select("#", ...) end
print(none(), count(none()), count((none())), count(id()), count(id(nil)), count(id(nil, nil)), count(none(), none()))
print(id(1, 2, 3), (id(1, 2, 3)))
print(id(1, 2), id(3, 4))
local function sum(first, ...)
  local s = first or 0
  for _, v in ipairs({...}) do s = s + v end
  return s, ...
end
print(sum(), sum(1), (sum(1, 2, 3)), sum(4, 5))
local function defaults(a, b, ...) local c, d = ... return a, b, c, d end
print(defaults(1)) print(defaults(1, 2, 3, 4, 5))
local fact
fact = function(n) if n <= 1 then return 1 end return n * fact(n - 1) end
local function fib(n) return n < 2 and n or fib(n - 1) + fib(n - 2) end
print(fact(10), fib(15))
local even, odd
function even(n) if n == 0 then return true end return odd(n - 1) end
function odd(n) if n == 0 then return false end return even(n - 1) end
print(even(10), odd(7), even(7))
local function loop(n, acc) if n == 0 then return acc end return loop(n - 1, acc + n) end
print(loop(150, 0))
print((function(...) return select(2, ...) end)("a", "b", "c"))
local obj = {n = 1}
function obj:add(k) self.n = self.n + (k or 1) return self end
function obj.static(x) return x * 2 end
print(obj:add():add(5).n, obj.static(4), obj.add(obj).n)
local mod = {sub = {}}
function mod.sub.f(...) return "f", ... end
function mod.sub:g(...) return self == mod.sub, ... end
print(mod.sub.f(1), mod.sub:g(2, 3))
print(select(-1, 1, 2, 3), select(2, "a", "b"))
print(type(print) == "function", pcall(id, 1, 2))
`);

add('closures', String.raw`
local function counter()
  local n = 0
  return function() n = n + 1 return n end, function() return n end, function(v) n = v end
end
local inc, get, set = counter()
inc() inc()
print(get()) set(10) print(inc(), get())
local inc2 = counter()
print(inc2(), inc())
local fs = {}
for i = 1, 3 do local j = i * 10 fs[i] = function(d) j = j + d return i, j end end
print(fs[1](1), fs[1](1), fs[2](5), fs[3](0))
local ws, k = {}, 0
while k < 3 do k = k + 1 local c = k ws[k] = function() c = c + 1 return c end end
print(ws[1](), ws[1](), ws[2](), ws[3]())
local rs, r = {}, 0
repeat r = r + 1 local c = r rs[r] = function() return c end until c >= 3
print(rs[1](), rs[2](), rs[3]())
for name, f in pairs({f = function() return "it" end}) do fs[name] = function() return name, f() end end
print(fs.f())
local function level1(a)
  return function(b)
    return function(c)
      a = a + 1 b = b + a
      return a, b, c, function() return a + b + c end
    end
  end
end
local l3 = level1(1)(10)
local x, y, z, l4 = l3(100)
print(x, y, z, l4()) l3(5) print(l4())
local a = 1
local function outer() local function inner() a = a + 1 return a end return inner end
print(outer()(), outer()(), a)
local shared = {}
do local v = 0 shared.up = function() v = v + 1 end shared.get = function() return v end end
shared.up() shared.up() print(shared.get())
local function params(p) local g = function() return p end p = p * 2 return g end
print(params(4)())
local recursive
do local depth = 0 recursive = function(n) depth = depth + 1 if n > 0 then return recursive(n - 1) end return depth end end
print(recursive(5), recursive(1))
`);

add('closing', String.raw`
local fs = {}
for i = 1, 5 do
  local v = i
  fs[#fs + 1] = function() v = v + 1 return v end
  if i == 3 then break end
end
print(#fs, fs[1](), fs[1](), fs[2](), fs[3]())
local function early(n)
  local list = {}
  for i = 1, 10 do
    local x = i * n
    list[i] = function() x = x + 1 return x end
    if i == 2 then return list[1], list[2] end
  end
end
local e1, e2 = early(10)
print(e1(), e1(), e2())
local out = {}
for i = 1, 3 do
  local a = i
  for j = 1, 2 do
    local b = a * 10 + j
    out[#out + 1] = function() a = a + 1 b = b + 1 return a, b end
  end
end
print(out[1]()) print(out[2]()) print(out[1]()) print(out[3]())
local saved
local ok = pcall(function() local z = 5 saved = function() z = z + 1 return z end error("x", 0) end)
print(ok, saved(), saved())
do
  local q = 1
  local g = function() return q end
  q = 2
  do local q = 3 local h = function() return q end print(g(), h()) end
end
`);

add('numeric-for', String.raw`
for i = 1, 3 do io_line = (io_line or "") .. i .. " " end print(io_line)
local out = {}
for i = 10, 1, -3 do out[#out + 1] = i end
for i = 1, 0 do out[#out + 1] = "never" end
for i = 1, 2, 0.5 do out[#out + 1] = i end
for i = 3, 3 do out[#out + 1] = i end
for i = -2, 2 do out[#out + 1] = i end
print(table.concat(out, " "))
for i = 1, 3 do local i = i * 2 io_line = i end print(io_line)
local n = 3
for i = 1, n do n = 1 io_line = i end print(io_line, n)
local s = 0
for i = 1, 4 do for j = i, 4 do if j == 3 then break end s = s + i * j end end
print(s)
for i = 1, 2 do for i = 5, 6 do s = s + i end s = s + i end print(s)
print(pcall(function() for i = "a", 2 do end end) == false)
for i = 1.5, 3 do s = i end print(s)
local limit = {5} for i = #limit, limit[1] do s = i end print(s)
`);

add('generic-for', String.raw`
local t = {"a", "b", "c", nil, "e"}
for i, v in ipairs(t) do print(i, v) end
for k, v in next, {7, 8} do print(k, v) end
local function range(n) return function(limit, i) if i < limit then return i + 1, i * i end end, n, 0 end
for i, sq in range(4) do print(i, sq) end
local function words(s) local pos = 1 return function() local a, b, w = s:find("(%a+)", pos) if a then pos = b + 1 return w, a, b end end end
for w, a, b in words("one two three") do print(w, a, b) end
for w in words("x y") do for v in words("p q") do print(w .. v) if v == "p" then break end end end
for a, b, c, d in function(s, c) if not c then return 1, 2, 3 end end do print(a, b, c, d) end
local callable = setmetatable({n = 0}, {__call = function(self) self.n = self.n + 1 if self.n < 3 then return self.n end end})
for v in callable do print("call", v) end
local sum = 0
for _, row in ipairs({{1, 2}, {3, 4}}) do for _, v in ipairs(row) do sum = sum + v end end
print(sum)
for k in pairs({}) do print("never", k) end
`);

add('while-repeat', String.raw`
local i = 0
while true do i = i + 1 if i == 2 then i = 10 elseif i > 12 then break end end
print(i)
repeat local done = i > 15 i = i + 1 until done
print(i)
repeat i = i - 1 if i < 5 then break end until false
print(i)
while i > 0 do i = i - 1 while i % 2 == 1 do i = i - 1 end end
print(i)
local n, steps = 27, 0
while n ~= 1 do if n % 2 == 0 then n = n / 2 else n = 3 * n + 1 end steps = steps + 1 end
print(steps)
while false do print("never") end
repeat local x = 1 repeat local y = x x = x + 1 until y > 2 until x > 3
do local x = 0 repeat x = x + 1 until x == 3 or x > 5 print(x) end
`);

add('conditions', String.raw`
local function grade(n)
  if n >= 90 then return "A" elseif n >= 80 then return "B" elseif n >= 70 then return "C" else return "F" end
end
print(grade(95), grade(85), grade(75), grade(5))
local function classify(v)
  if v == nil then return "nil" end
  if type(v) == "number" then
    if v < 0 then return "negative" end
    if v == 0 then return "zero" elseif v ~= v then return "nan" end
    return "positive"
  elseif type(v) == "string" and #v > 0 then
    return "text"
  end
  return "other"
end
print(classify(), classify(-1), classify(0), classify(0/0), classify(3), classify("x"), classify(""), classify({}))
local x = 5
if x then if x > 3 then if x < 4 then print(1) else print(2) end end else print(3) end
if not x then print("a") elseif x == 5 then print("b") end
if x == 1 then elseif x == 5 then x = 6 end
print(x)
if nil then print("never") elseif false then print("never") else print("else") end
`);

add('metatables', String.raw`
local V = {}
V.__index = V
local function vec(x, y) return setmetatable({x = x, y = y}, V) end
V.__add = function(a, b) return vec(a.x + b.x, a.y + b.y) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y) end
V.__mul = function(a, b) if type(a) == "number" then return vec(a * b.x, a * b.y) elseif type(b) == "number" then return vec(a.x * b, a.y * b) end return a.x * b.x + a.y * b.y end
V.__div = function(a, b) return vec(a.x / b, a.y / b) end
V.__mod = function(a, b) return vec(a.x % b, a.y % b) end
V.__pow = function(a, b) return vec(a.x ^ b, a.y ^ b) end
V.__unm = function(a) return vec(-a.x, -a.y) end
V.__eq = function(a, b) return a.x == b.x and a.y == b.y end
V.__lt = function(a, b) return a.x < b.x end
V.__le = function(a, b) return a.x <= b.x end
V.__concat = function(a, b) return tostring(a) .. "|" .. tostring(b) end
V.__tostring = function(a) return "(" .. a.x .. "," .. a.y .. ")" end
V.__call = function(self, k, ...) return self[k], ... end
function V:len2() return self.x * self.x + self.y * self.y end
local a, b = vec(1, 2), vec(3, 4)
print(tostring(a + b), tostring(b - a), a * b, tostring(a * 2), tostring(2 * a), tostring(b / 2), tostring(b % 2), tostring(a ^ 2), tostring(-a))
print(a == vec(1, 2), a ~= b, a < b, a <= b, a > b, a >= b, rawequal(a, vec(1, 2)))
print(a .. b, a .. "s", "s" .. b, 1 .. a)
print(a("x", 9), a:len2(), b:len2())
local log = {}
local proxy = setmetatable({}, {__index = function(_, k) log[#log + 1] = "get " .. tostring(k) return k end, __newindex = function(t, k, v) log[#log + 1] = "set " .. tostring(k) rawset(t, k, v) end})
proxy.a = 1 proxy.a = 2 proxy[1] = "one"
print(proxy.a, proxy.b, proxy[1], proxy[2], table.concat(log, ";"))
local Base = {} Base.__index = Base
function Base.new(n) local o = setmetatable({}, Base) o.name = n return o end
function Base:hello() return "I am " .. self.name end
local Derived = setmetatable({}, {__index = Base}) Derived.__index = Derived
function Derived.new(n) local o = Base.new(n) return setmetatable(o, Derived) end
function Derived:hello() return Base.hello(self) .. "!" end
print(Base.new("base"):hello(), Derived.new("derived"):hello(), getmetatable(Derived.new("x")) == Derived)
print(getmetatable("").__index == string or "locked", getmetatable(setmetatable({}, {__metatable = "mine"})))
`);

add('errors', String.raw`
local function plain(m) return type(m) == "string" and m:gsub("^.*:%d+: ", "") or m end
local function try(f, ...) local r = {pcall(f, ...)} if r[1] then return unpack and unpack(r) or table.unpack(r) end return false, (plain(r[2])) end
print(try(error, "message", 0))
print(try(function() error("in a function") end))
print(try(function() error() end))
local ok, e = pcall(error, {code = 42}) print(ok, e.code)
print(try(function(a, b) return a + b end, 1, 2))
print(try(function() local ok, m = pcall(error, "inner", 0) error("outer after " .. m, 0) end))
print(xpcall(function() error("handled", 0) end, function(m) return "handler: " .. m end))
print(xpcall(function(...) return "fine", ... end, print, 1, 2))
print(select("#", pcall(function() return nil, nil end)))
print(try(assert, false, "assertion text")) print(try(assert, nil)) print(assert(1, 2, 3))
local function deep(n) if n == 0 then error("bottom", 0) end deep(n - 1) return n end
print(try(deep, 20))
local cleanup = {}
for i = 1, 3 do local ok, m = pcall(function() if i == 2 then error("two", 0) end cleanup[#cleanup + 1] = i end) if not ok then cleanup[#cleanup + 1] = m end end
print(table.concat(cleanup, " "))
print(tostring(select(2, pcall(error, nil))), pcall(error))
`, ['luau', 'luajit', 'lua54', 'fivem']);

// Operations that fail whenever they run. A gap in the result would be the same, so nothing else is in here.
add('certain-errors', String.raw`
print((pcall(function() local t = nil return t.x end)), (pcall(function() local t = {} return t.x.y end)), (pcall(function() return nil + 1 end)))
print((pcall(function() return #5 end)), (pcall(function() return {} < {} end)), (pcall(function() return "a" < 1 end)), (pcall(function() undefinedfunction() end)))
print((pcall(function() return {} .. "x" end)), (pcall(function() local s = "x" s.y.z = 1 end)), (pcall(nil)))
print(pcall(function() for k in 5 do end end) == false)
`);

add('coroutines', String.raw`
local co = coroutine.create(function(a, b)
  print("start", a, b)
  local c = coroutine.yield(a + b)
  print("got", c)
  local d, e = coroutine.yield(c * 2)
  print("got", d, e)
  return "done", d + e
end)
print(coroutine.status(co), coroutine.resume(co, 1, 2))
print(coroutine.status(co), coroutine.resume(co, 10))
print(coroutine.resume(co, 3, 4))
print(coroutine.status(co), coroutine.resume(co))
local gen = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(i, i * i) end end)
for i, sq in gen do print(i, sq) end
local function permutations(list, n)
  n = n or #list
  if n <= 1 then coroutine.yield(list) else
    for i = 1, n do list[n], list[i] = list[i], list[n] permutations(list, n - 1) list[n], list[i] = list[i], list[n] end
  end
end
local all = {}
for p in coroutine.wrap(function() permutations({"a", "b", "c"}) end) do all[#all + 1] = table.concat(p) end
print(table.concat(all, " "))
local bad = coroutine.create(function() local x = coroutine.yield(1) error({v = x}) end)
print(coroutine.resume(bad)) local ok, err = coroutine.resume(bad, 7) print(ok, err.v, coroutine.status(bad))
local producer = coroutine.wrap(function() local t = {} while true do local v = coroutine.yield(#t) t[#t + 1] = v end end)
print(producer(), producer("x"), producer("y"), producer("z"))
print(coroutine.isyieldable and true or true, type(co))
local outer = coroutine.wrap(function() local inner = coroutine.wrap(function() coroutine.yield("inner 1") coroutine.yield("inner 2") end) coroutine.yield(inner()) coroutine.yield("outer") coroutine.yield(inner()) end)
print(outer(), outer(), outer())
`);

add('yield-in-pcall', String.raw`
local co = coroutine.wrap(function()
  local ok, v = pcall(function() local x = coroutine.yield("first") if x == "fail" then error("failed", 0) end return x end)
  coroutine.yield(ok, v)
  local ok2, v2 = pcall(function() for i = 1, 2 do coroutine.yield("loop", i) end error({n = 5}) end)
  return ok2, v2.n
end)
print(co()) print(co("fail")) print(co()) print(co()) print(co())
`, YIELD_ACROSS_PCALL);

add('libraries', String.raw`
local t = {5, 2, 8, 1, 9, 3}
table.sort(t) print(table.concat(t, " "))
table.sort(t, function(a, b) return a > b end) print(table.concat(t, " "))
local people = {{n = "bob", a = 30}, {n = "al", a = 25}, {n = "cy", a = 35}}
table.sort(people, function(x, y) return x.a < y.a end)
for i, p in ipairs(people) do print(i, p.n, p.a) end
print(math.floor(3.7), math.ceil(3.2), math.abs(-4), math.min(3, 1, 2), math.sqrt(16), math.huge, math.pi > 3.14)
print(string.rep("ab", 3, "-") == "ab-ab-ab" or "no separator", ("x,y,,z"):find(",", 1, true))
local parts = {} for p in ("a=1, b=2"):gmatch("%w+=%w+") do parts[#parts + 1] = p end print(#parts, parts[2])
print(("key = value"):match("^(%w+)%s*=%s*(%w+)$"))
print(("%s %s"):format("a", 1), ("abc"):byte(1, 3))
local upk = unpack or table.unpack
print(upk({1, 2, 3})) print(upk({1, 2, 3}, 2)) print(upk({1, nil, 3}, 1, 3)) print((upk({1, 2})))
print(os.time() > 0, type(os.clock()), tostring(12), tonumber("7") + 1)
print(("hello"):gsub("l", {l = "L"}), ("abc"):gsub("", "-"))
`);

add('many-constants', (() => {
  const lines = ['local t = {}'];
  for (let i = 0; i < 300; i++) lines.push(`t[${i + 1000}] = "s${i}" t.k${i} = ${i} + 0.5`);
  lines.push('local n = 0 for i = 1000, 1299 do n = n + #t[i] end print(n, t.k0, t.k150, t.k299, t[1255], t[1256], t[1299])');
  lines.push('if t.k299 == 299.5 and "s299" == t[1299] and t.k290 < 291.25 then print("late constants", -299.5 + t.k299, "s298" .. "s299") end');
  return lines.join('\n');
})());

add('many-locals', (() => {
  const names = Array.from({ length: 120 }, (_, i) => `v${i}`);
  return `${names.map((n, i) => `local ${n} = ${i}`).join('\n')}
local function get() return v0 + v60 + v119 end
v60 = v60 + 1
print(${names.slice(0, 10).join(' + ')}, v119, get(), v60 * v2)
v119, v0 = v0, v119
print(v119, v0, get())`;
})());

add('long-branches', (() => {
  const cases = Array.from({ length: 40 }, (_, i) => `${i ? 'elseif' : 'if'} n == ${i * 3} then return "case ${i}"`).join('\n');
  return `local function pick(n)\n${cases}\nelse return "none" end end\nprint(pick(0), pick(60), pick(117), pick(1), pick(-3))`;
})());

add('main-varargs', String.raw`
local a, b = ...
print(a, b, select("#", ...), ...)
local t = {...}
print(#t)
`);

add('sieve', String.raw`
local function primes(n)
  local composite, out = {}, {}
  for i = 2, n do
    if not composite[i] then
      out[#out + 1] = i
      for j = i * i, n, i do composite[j] = true end
    end
  end
  return out
end
print(table.concat(primes(100), " "))
local function gcd(a, b) while b ~= 0 do a, b = b, a % b end return a end
print(gcd(1071, 462), gcd(17, 5))
local function qsort(t, lo, hi)
  lo, hi = lo or 1, hi or #t
  if lo < hi then
    local p, i = t[hi], lo - 1
    for j = lo, hi - 1 do if t[j] <= p then i = i + 1 t[i], t[j] = t[j], t[i] end end
    t[i + 1], t[hi] = t[hi], t[i + 1]
    qsort(t, lo, i) qsort(t, i + 2, hi)
  end
  return t
end
print(table.concat(qsort({3, 6, 1, 8, 2, 9, 2}), ","))
local memo = setmetatable({}, {__mode = "k"})
local function hanoi(n, a, b, c) if n == 0 then return 0 end return hanoi(n - 1, a, c, b) + 1 + hanoi(n - 1, c, b, a) end
print(hanoi(6, "a", "b", "c"), next(memo))
`);

add('queue-class', String.raw`
local Queue = {} Queue.__index = Queue
function Queue.new() return setmetatable({first = 1, last = 0, items = {}}, Queue) end
function Queue:push(...) for i = 1, select("#", ...) do self.last = self.last + 1 self.items[self.last] = (select(i, ...)) end return self end
function Queue:pop() if self.first > self.last then return nil, "empty" end local v = self.items[self.first] self.items[self.first] = nil self.first = self.first + 1 return v end
function Queue:size() return self.last - self.first + 1 end
function Queue:each() local i = self.first - 1 return function() i = i + 1 if i <= self.last then return i - self.first + 1, self.items[i] end end end
local q = Queue.new():push("a", "b"):push("c")
for i, v in q:each() do print(i, v) end
print(q:pop(), q:pop(), q:size(), q:pop()) print(q:pop())
local handlers = {}
local function on(name, f) handlers[name] = handlers[name] or {} table.insert(handlers[name], f) end
local function fire(name, ...) for _, f in ipairs(handlers[name] or {}) do f(...) end end
local total = 0
on("add", function(n) total = total + n end) on("add", function(n) print("adding", n) end)
fire("add", 5) fire("add", 6) fire("none") print(total)
`);

add('goto', String.raw`
for i = 1, 5 do
  if i % 2 == 0 then goto continue end
  local x = i * 2
  if x == 10 then goto done end
  print(i, x)
  ::continue::
end
::done::
local n = 0
::again::
n = n + 1
if n < 3 then goto again end
print(n)
local fs = {}
do
  local k = 0
  ::top::
  local captured = k
  fs[#fs + 1] = function() captured = captured + 1 return captured end
  k = k + 1
  if k < 3 then goto top end
end
print(fs[1](), fs[1](), fs[2](), fs[3]())
for i = 1, 3 do for j = 1, 3 do if i * j == 4 then goto out end io_last = i .. j end end
::out:: print(io_last)
while true do do goto leave end end ::leave::
print("end")
`, WITH_GOTO);

add('continue', String.raw`
local out = {}
for i = 1, 6 do if i % 2 == 0 then continue end out[#out + 1] = i end
local i = 0
while i < 6 do i += 1 if i == 3 then continue end out[#out + 1] = -i end
repeat i -= 1 if i == 4 then continue end out[#out + 1] = i * 10 until i <= 2
for k, v in ipairs({"a", "b", "c"}) do if v == "b" then continue end out[#out + 1] = v end
print(table.concat(out, " "))
local fs = {}
for i = 1, 3 do local j = i * i fs[#fs + 1] = function() j += 1 return j end if i == 2 then continue end j += 100 end
print(fs[1](), fs[2](), fs[3](), fs[1]())
for i = 1, 3 do for j = 1, 3 do if j == 2 then continue end if i == 2 then break end out[#out + 1] = i .. j end end
print(#out, out[#out])
`, ['luau']);

add('luau-syntax', `
local x: number, s: string = 5, "text"
type Point = { x: number, y: number }
local function typed(a: number, b: string?): (number, string) return a, b or "none" end
print(typed(1), typed(2, "b"))
x += 5 x -= 2 x *= 3 x /= 4 x //= 1 x ^= 2 x %= 7
s ..= "!" .. x
print(x, s, 7 // 2, -7 // 2, 7.5 // 2)
local t = { n = 1, list = {} }
t.n += 1 t.list[#t.list + 1] = "a" t.list[1] ..= "b"
local calls = 0
local function key() calls += 1 return "n" end
t[key()] += 10
print(t.n, t.list[1], calls)
print(if x > 3 then "more" elseif x == 3 then "three" else "less", (if x then 1 else 2) + 1)
local name, n = "world", 3
print(\`hello {name}, {n} + 1 = {n + 1} \\{braces}\`, \`plain\`, \`{name}{name}\`, \`100% {n}\`)
for k, v in { 10, 20 } do print(k, v) end
for k, v in setmetatable({}, { __iter = function() return next, { "iterated" } end }) do print(k, v) end
local sum = 0 for _, v in { a = 1, b = 2, c = 3 } do sum += v end print(sum)
print(0b101, 0xFF, 1_000_000)
print(bit32.bxor(5, 3), bit32.band(12, 10), bit32.lshift(1, 4), bit32.bnot(0), bit32.rrotate(1, 1), bit32.extract(0xABCD, 4, 8))
print(string.split("a,b,c", ",")[2], table.find({ "x", "y" }, "y"), #table.create(3, 0), typeof(1), math.clamp(15, 0, 10), math.round(2.5), math.sign(-3))
local b = buffer.create(8) buffer.writeu32(b, 0, 0xDEADBEEF) print(buffer.readu8(b, 0), buffer.len(b), buffer.readu16(b, 2))
print(#table.pack(1, 2, 3), table.unpack({ 1, 2 }), utf8.char(228, 8364), utf8.len("äö"), next(table.clone({ 7 })))
local cast = (5 :: any) :: number print(cast)
`, ['luau']);

add('integers', String.raw`
print(1, 1.0, 3 // 2, 3.0 // 2, 7 / 2, 4 / 2, 2 ^ 2, 10 % 3, 10.0 % 3)
print(math.type(1), math.type(1.0), math.type("1"), 1 == 1.0, math.tointeger(3.0), 3 | 0)
print(math.maxinteger, math.mininteger, math.maxinteger + 1 == math.mininteger, 9223372036854775807, 0x7fffffffffffffff)
print(5 & 3, 5 | 3, 5 ~ 3, ~5, 1 << 4, 256 >> 4, -1 >> 60, 1 << 63, 1 << 64, 2.0 | 1)
for i = 1, 3 do io_x = i end print(io_x) for i = 1.0, 3 do io_x = i end print(io_x) for i = 1, 2, 0.5 do io_x = i end print(io_x)
local t = {} t[1.0] = "a" t[2] = "b" print(t[1], #t, next(t))
print("10" + 1, "10" * 1.0, "0x10" + 0, 10 .. "", 10.0 .. "", -0.0, 0.0, 100000000000000, 1e14)
print(string.format("%d %s %s", 3.0, 3.0, 3), tostring(2^53), 2^53 | 0, 7 // 0.0, -7 // 2, -7 % 3, 7 % -3)
print((pcall(function() return 1 // 0 end)), (pcall(function() return 1.5 | 1 end)), (pcall(function() return "a" | 1 end)))
local a, b = 6, 4 a = a // b b = a << b a = a | 0x100 print(a, b, a ~ b, a & ~b)
print(#"abc" // 2, select("#", 1, 2) / 1, math.floor(3.7), math.max(1, 2.5), string.rep("x", 3.0), utf8.char(72, 228), #utf8.char(8364))
local x <const> = 5 print(x + 1) print(table.unpack({1, 2, 3}, 2)) print(string.pack("<i4", 7):byte(1, -1))
`, INTEGERS, WITH_BIT_OPERATORS);

add('cfx-syntax', String.raw`
local x = 5
x += 2 x *= 3 x -= 1 x //= 2
print(x)
local t = {name = "n", pos = {x = 1}}
local none
print(t?.name, none?.name, t.pos?.x)
local name, pos in t
print(name, pos.x)
t.pos.x += 10 t["name"] ..= "!"
print(t.pos.x, t.name)
`, ['fivem'], WITH_BIT_OPERATORS);

add('environments', String.raw`
local env = setmetatable({}, {__index = getfenv()})
local function f() shared_value = 5 return shared_value, print ~= nil end
setfenv(f, env)
print(f()) print(env.shared_value, rawget(getfenv(), "shared_value"), getfenv(f) == env)
local function maker() return function() return where end end
setfenv(maker, {where = "inside"})
print(maker()())
local sandbox = {tostring = tostring}
local function run() return tostring(1), print end
print(setfenv(run, sandbox)())
`, WITH_FENV);

add('loadstring', String.raw`
local load = loadstring or load
print(load("return 1 + 1")(), load("local a = ... return a * 2")(21))
print(load("syntax error here") == nil, type(select(2, load("x ="))))
x_global = 5 load("x_global = x_global + 1")() print(x_global)
`);

add('bit-library', String.raw`
print(bit.bxor(5, 3), bit.band(12, 10), bit.bor(1, 6), bit.bnot(0), bit.lshift(1, 31), bit.rshift(-1, 28), bit.arshift(-8, 1), bit.tohex(255))
local h = 5381 for c in ("hash me"):gmatch(".") do h = bit.band(bit.bxor(h * 33, c:byte()), 0xffffffff) end print(h)
`, ['luajit']);

add('shared-upvalues', String.raw`
local total, log = 0, {}
local function note(...) log[#log + 1] = table.concat({...}, ":") end
local function account(owner, balance)
  local history = {}
  local function record(kind, amount) history[#history + 1] = kind .. amount total = total + 1 end
  local self = {}
  function self.deposit(n) balance = balance + n record("+", n) return self end
  function self.withdraw(n)
    if n > balance then record("!", n) return nil, owner .. " has only " .. balance end
    balance = balance - n
    record("-", n)
    return self
  end
  function self.rename(new) local old = owner owner = new return function() owner = old return owner end end
  function self.show() return owner, balance, table.concat(history, " ") end
  return self
end
local ann, bob = account("ann", 10), account("bob", 5)
ann.deposit(5).deposit(7)
print(bob.withdraw(6)) print(ann.withdraw(20).show())
local undo = ann.rename("anna") print(ann.show()) print(undo(), (ann.show()))
local steps = {}
for i = 1, 3 do
  local sum = 0
  for j = i, 3 do
    if j == 2 and i == 2 then break end
    sum = sum + j
    steps[#steps + 1] = function(d) sum = sum + (d or 0) return i, j, sum end
  end
  note(i, sum)
end
print(#steps, steps[1](10), steps[2](), steps[3](1)) print(steps[#steps](5)) print(steps[1]())
local fib
do
  local memo, hits = {}, 0
  fib = function(n) if n < 3 then return 1 end if memo[n] then hits = hits + 1 return memo[n] end memo[n] = fib(n - 1) + fib(n - 2) return memo[n], hits end
end
print(fib(30)) print(total, table.concat(log, " "))
local a, b = 1, 2
local function swap() a, b = b, a return a, b end
local function twice(f) f() return f() end
print(twice(swap)) print(swap()) a = 7 print(b, swap())
`);

add('varargs', String.raw`
local function count(...) return select("#", ...) end
local function tail(_, ...) return ... end
local function both(...) return (...), select(2, ...) end
local function middle(...) return "a", ..., "z" end
local function list(...) return {..., "end"}, {"start", ...}, {n = select("#", ...), ...} end
print(count(), count(nil), count(nil, nil), count(tail(1, 2, 3)), count(both(1)), count(middle(1, 2, 3)))
print(middle(1, 2, 3)) print(both(4, 5, 6)) print((tail(1, 2, 3)))
local x, y, z = list(7, 8, 9) print(#x, x[1], x[2], #y, y[4], z.n, z[3])
local function bind(f, ...) local first, n = {...}, select("#", ...) return function(...) return f(first[1], n, ...) end end
print(bind(print, "bound")(1, 2)) print(bind(count, nil, nil)(nil))
local function sum(...) local s = 0 for i = 1, select("#", ...) do s = s + (select(i, ...) or 0) end return s, ... end
print(sum(1, 2, nil, 4)) print((sum(5, 6)))
local function each(f, ...) for i, v in ipairs({...}) do f(i, v) end return ... end
print(each(function(i, v) io_last = i .. v end, "p", "q"), io_last)
local function forward(...) local ok, first = pcall(function(...) return tail(...) end, ...) return ok, first, ... end
print(forward("one", "two"))
local function max(a, ...) if select("#", ...) == 0 then return a end local b = max(...) return a > b and a or b end
print(max(3, 9, 2), max(1)) print(#{count(1, 2), count()}, #{tail(1, 2, 3), tail(1, 2, 3)})
print(string.format("%s-%s", tail(0, "l", "r")), ("x"):rep(count(1, 1, 1)), math.max(tail(9, 4, 6)))
`);

add('recursion', String.raw`
local function ack(m, n) if m == 0 then return n + 1 elseif n == 0 then return ack(m - 1, 1) end return ack(m - 1, ack(m, n - 1)) end
print(ack(2, 3))
local moves = {}
local function hanoi(n, from, to, via) if n == 0 then return 0 end local a = hanoi(n - 1, from, via, to) moves[#moves + 1] = from .. to return a + 1 + hanoi(n - 1, via, to, from) end
print(hanoi(4, "a", "b", "c"), table.concat(moves, " ", 1, 5))
local isodd
local function iseven(n) if n == 0 then return true end return isodd(n - 1) end
isodd = function(n) if n == 0 then return false end return iseven(n - 1) end
print(iseven(2000), isodd(7))
local function depth(n) if n == 0 then return 0 end return 1 + depth(n - 1) end
print(depth(150))
local function flatten(t, out) out = out or {} for _, v in ipairs(t) do if type(v) == "table" then flatten(v, out) else out[#out + 1] = v end end return out end
print(table.concat(flatten({1, {2, {3, {4}, 5}}, {{6}}}), ","))
local function permute(s, prefix, out) if #s == 0 then out[#out + 1] = prefix return out end for i = 1, #s do permute(s:sub(1, i - 1) .. s:sub(i + 1), prefix .. s:sub(i, i), out) end return out end
print(table.concat(permute("abc", "", {}), " "))
local function sort(t, lo, hi)
  lo, hi = lo or 1, hi or #t
  if lo >= hi then return t end
  local pivot, i = t[hi], lo
  for j = lo, hi - 1 do if t[j] < pivot then t[i], t[j] = t[j], t[i] i = i + 1 end end
  t[i], t[hi] = t[hi], t[i]
  sort(t, lo, i - 1)
  return sort(t, i + 1, hi)
end
print(table.concat(sort({5, 3, 9, 1, 7, 3, 8}), " "))
`);

add('json', String.raw`
local escapes = {['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\t"] = "\\t"}
local encode
local function isArray(t) local n = 0 for k in pairs(t) do if type(k) ~= "number" then return false end n = n + 1 end return n == #t end
function encode(v)
  local kind = type(v)
  if kind == "nil" then return "null"
  elseif kind == "string" then return '"' .. v:gsub('["\\\n\t]', escapes) .. '"'
  elseif kind ~= "table" then return tostring(v) end
  local parts = {}
  if isArray(v) then for i, x in ipairs(v) do parts[i] = encode(x) end return "[" .. table.concat(parts, ",") .. "]" end
  local keys = {} for k in pairs(v) do keys[#keys + 1] = k end table.sort(keys)
  for _, k in ipairs(keys) do parts[#parts + 1] = encode(k) .. ":" .. encode(v[k]) end
  return "{" .. table.concat(parts, ",") .. "}"
end
local function decode(s)
  local pos, value = 1
  local function skip() pos = s:find("%S", pos) or #s + 1 end
  local function fail(what) error({message = what .. " at " .. pos}, 0) end
  local function text()
    local out = {}
    pos = pos + 1
    while true do
      local c = s:sub(pos, pos)
      if c == "" then fail("open string") elseif c == '"' then pos = pos + 1 return table.concat(out)
      elseif c == "\\" then local n = s:sub(pos + 1, pos + 1) out[#out + 1] = n == "n" and "\n" or n == "t" and "\t" or n pos = pos + 2
      else out[#out + 1] = c pos = pos + 1 end
    end
  end
  local function items(close, item)
    pos = pos + 1 skip()
    if s:sub(pos, pos) == close then pos = pos + 1 return end
    repeat item() skip() local c = s:sub(pos, pos) pos = pos + 1 if c ~= "," and c ~= close then fail("'" .. close .. "' expected") end until c == close
  end
  function value()
    skip()
    local c = s:sub(pos, pos)
    if c == "{" then local t = {} items("}", function() skip() local k = text() skip() if s:sub(pos, pos) ~= ":" then fail("':' expected") end pos = pos + 1 t[k] = value() end) return t
    elseif c == "[" then local t, n = {}, 0 items("]", function() n = n + 1 t[n] = value() end) return t
    elseif c == '"' then return text() end
    for word, v in pairs({["true"] = true, ["false"] = false}) do if s:sub(pos, pos + #word - 1) == word then pos = pos + #word return v end end
    if s:sub(pos, pos + 3) == "null" then pos = pos + 4 return nil end
    local number = s:match("^-?%d+%.?%d*[eE]?[+-]?%d*", pos)
    if not number then fail("value expected") end
    pos = pos + #number
    return tonumber(number)
  end
  local ok, result = pcall(value)
  if not ok then return nil, type(result) == "table" and result.message or "?" end
  skip()
  if pos <= #s then return nil, "rest at " .. pos end
  return result
end
local text = encode({name = "a \"b\"\n", list = {1, 2.5, {deep = {true, false}}}, empty = {}, n = -3})
print(text) print(encode(decode(text)) == text)
print(encode(decode(' { "k" : [ 1 , "x\\ty" , null ] , "e" : { } } ')))
for _, bad in ipairs({"[1, 2", "{1}", '"open', "[1] 2", "nope"}) do print(decode(bad)) end
`);

add('inheritance', String.raw`
local function class(base)
  local c = {} c.__index = c
  if base then setmetatable(c, {__index = base, __call = function(k, ...) return k.new(...) end}) c.super = base else setmetatable(c, {__call = function(k, ...) return k.new(...) end}) end
  c.new = function(...) local o = setmetatable({}, c) if o.init then o:init(...) end return o end
  return c
end
local Animal = class() Animal.count = 0
function Animal:init(name, legs) self.name, self.legs = name, legs or 4 Animal.count = Animal.count + 1 end
function Animal:speak(times) local out = "" for i = 1, times or 1 do out = out .. (i > 1 and " " or "") .. self:sound() end return self.name .. ": " .. out end
function Animal:sound() return "..." end
local Dog = class(Animal)
function Dog:init(name, ...) Dog.super.init(self, name, ...) self.tricks = {} end
function Dog:sound() return "woof" end
function Dog:learn(t, ...) if t then self.tricks[#self.tricks + 1] = t return self:learn(...) end return self end
Dog.__tostring = function(d) return "Dog<" .. d.name .. "," .. #d.tricks .. ">" end
local Puppy = class(Dog) Puppy.__tostring = Dog.__tostring
function Puppy:sound() return Dog.sound(self):upper():sub(1, 2) end
local d, p, a = Dog("rex"), Puppy("bit", 3), Animal.new("cat")
print(d:speak(2), p:speak(), a:speak(3), Animal.count) print(tostring(d:learn("sit", "roll", "beg")), tostring(p), p.legs, d.legs)
print(getmetatable(p) == Puppy, rawget(p, "sound"), p.super == Dog, Dog.super == Animal, p.none)
local readonly = setmetatable({}, {__index = {limit = 5}, __newindex = function(_, k) error("no " .. k, 0) end, __metatable = "locked"})
print(readonly.limit, pcall(function() readonly.x = 1 end)) print(getmetatable(readonly))
local defaults = setmetatable({}, {__index = function(t, k) local v = k * 2 rawset(t, k, v) return v end})
print(defaults[4], rawget(defaults, 4), rawget(defaults, 5))
`);

add('events', String.raw`
local Signal = {} Signal.__index = Signal
function Signal.new() return setmetatable({handlers = {}, fired = 0}, Signal) end
function Signal:connect(f, once) local c = {connected = true} self.handlers[#self.handlers + 1] = {f = f, c = c, once = once}
  function c.disconnect() if not c.connected then return false end c.connected = false for i, h in ipairs(self.handlers) do if h.c == c then table.remove(self.handlers, i) break end end return true end
  return c end
function Signal:fire(...) self.fired = self.fired + 1 local copy = {} for i, h in ipairs(self.handlers) do copy[i] = h end
  for _, h in ipairs(copy) do if h.once then h.c.disconnect() end local ok, err = pcall(h.f, ...) if not ok then self.last = err end end return #self.handlers end
local s, seen = Signal.new(), {}
local first = s:connect(function(a, b) seen[#seen + 1] = "1" .. tostring(a) .. tostring(b) end)
s:connect(function(...) seen[#seen + 1] = "2" .. select("#", ...) end, true)
s:connect(function(a) if a == 3 then error({code = a}) end seen[#seen + 1] = "3" end)
print(s:fire(1, nil), s:fire(2), s:fire(3)) print(first.disconnect(), first.disconnect(), s:fire(4), s.last.code, s.fired)
print(table.concat(seen, " "))
local queue, running = {}, 0
local function spawn(f, ...) local args, n = {...}, select("#", ...) queue[#queue + 1] = {co = coroutine.create(f), args = args, n = n} end
local unpack = table.unpack or unpack
local function step() local job = table.remove(queue, 1) if not job then return false end running = running + 1
  local ok, wait = coroutine.resume(job.co, unpack(job.args, 1, job.n))
  if not ok then seen[#seen + 1] = "failed" elseif coroutine.status(job.co) ~= "dead" then job.args, job.n = {wait}, 1 queue[#queue + 1] = job end return true end
local function worker(name, n) for i = 1, n do seen[#seen + 1] = name .. i local got = coroutine.yield(i * 10) if got ~= i * 10 then error("lost") end end return "done" end
seen = {} spawn(worker, "a", 2) spawn(worker, "b", 1) spawn(function() coroutine.yield() error("x") end) spawn(function(...) seen[#seen + 1] = select("#", ...) end, nil, nil)
while step() do end
print(table.concat(seen, " "), running)
`);

add('nested-loops', String.raw`
local function find(grid, want) for y, row in ipairs(grid) do for x, v in ipairs(row) do if v == want then return x, y elseif v == "stop" then break end end end return nil, "none" end
local grid = {{1, 2, 3}, {4, "stop", 6}, {7, 8, 9}}
print(find(grid, 3)) print(find(grid, 6)) print(find(grid, 8))
local out = {}
for i = 1, 4 do
  local skip = i % 2 == 0
  if not skip then
    local j = 0
    while true do
      j = j + 1
      if j > 5 then break end
      if j ~= 2 then
        local k = 10
        repeat k = k - j if k == 6 then break end until k < i
        out[#out + 1] = i .. j .. k
      end
      if j == 3 and i == 1 then break end
    end
  elseif i == 4 then out[#out + 1] = "four" end
end
print(table.concat(out, " "))
local a, b, n = 48, 36, 0
while b ~= 0 do a, b = b, a % b n = n + 1 end print(a, n)
local primes, i = {}, 1
while #primes < 8 do i = i + 1 local prime = true for _, p in ipairs(primes) do if p * p > i then break end if i % p == 0 then prime = false break end end if prime then primes[#primes + 1] = i end end
print(table.concat(primes, " "))
local state, steps = "start", {}
while state ~= "end" do
  steps[#steps + 1] = state:sub(1, 1)
  if state == "start" then state = "middle" elseif state == "middle" then state = #steps < 5 and "back" or "end" elseif state == "back" then state = "middle" else error("state") end
end
print(table.concat(steps))
local t = {} for x = 1, 3 do for y = x, 3 do for z = 3, y, -1 do if x + y + z == 6 then t[#t + 1] = x * 100 + y * 10 + z end end end end print(table.concat(t, " "))
local r = 0 repeat local done = r >= 3 r = r + 1 if r == 2 then r = 2 end until done print(r)
for v = 10, 1, -4 do local w = v if w > 5 then w = w - 5 end io_out = (io_out or "") .. w .. "," end print(io_out)
`);

add('text', String.raw`
print(#[[
first newline goes]], [==[
]]still]=]inside]==], "\\n is no newline", 'mixed "quotes" and \'these\'', "ends with \\")
print("\u{48}\u{20AC}" == "H\226\130\172", #"\z
   skipped", "\x41\x7a\0end" == "Az" .. string.char(0) .. "end")
print("\a\b\f\v\r" == string.char(7, 8, 12, 11, 13), ("%s"):rep(3), "--[[ no comment ]]", "-- none")
`, ['luau', 'luajit', 'lua54', 'fivem']);

add('goto-continue', String.raw`
local out = {}
for i = 1, 6 do
  if i % 3 == 0 then goto continue end
  for j = 1, 3 do
    if j == 2 then goto next_j end
    if i == 5 then goto done end
    out[#out + 1] = i * 10 + j
    ::next_j::
  end
  ::continue::
end
::done::
print(table.concat(out, " "))
local n = 0
::again::
n = n + 1
if n < 4 then goto again end
print(n)
local fs = {}
do local i = 1 ::top:: local v = i * i fs[i] = function() v = v + 1 return v end i = i + 1 if i <= 3 then goto top end end
print(fs[1](), fs[1](), fs[2](), fs[3]())
while true do repeat if n > 6 then goto out end n = n + 1 until n % 2 == 0 n = n + 1 end
::out:: print(n)
`, WITH_GOTO);

add('integer-overflow', String.raw`
local max, min = math.maxinteger, math.mininteger
print(max + 1 == min, min - 1 == max, max * 2, min // -1, -min == min, min % -1, math.abs(min))
print(7 // 2, -7 // 2, 7 // -2, 7 % -2, -7 % 2, 7.5 // 2, -7.5 % 2, 7 / 7, 2^63 == max + 1.0, max + 0.0 == 2^63)
print(1 << 62, 1 << 63, 1 << 64, -1 >> 1, 5 >> -1, 0xffffffffffffffff, ~0, 0xF0 ~ 0xFF, 3 & 2.0)
local h = 5381 for _, c in ipairs({104, 101, 108, 108, 111}) do h = ((h << 5) + h + c) & 0xffffffff end print(h)
local x = 1 for i = 1, 25 do x = x * i end print(x) local y = 1.0 for i = 1, 25 do y = y * i end print(y)
local c = 0 for i = 1, 3.7 do c = c + i end for i = 3, 1, -1.0 do c = c + i end print(c)
print(math.ult(1, -1), math.tointeger(2^53), math.tointeger(2.5), math.type(2^31 | 0), 3 == 3.0, ({[3] = "i"})[3.0])
print(tostring(3) == "3", tostring(3.0), 3 | 0, 1e3, 10 // 3.0, 1e3 // 1 | 0, "7" + 0, "7" // 2, "0x10" * 1, 10 .. "")
print(string.format("%d %x %5.2f %i", -5, 255, 1 / 3, 2^31), #tostring(max), tonumber("9223372036854775808"), tonumber("0x7fffffffffffffff") == max)
`, INTEGERS, WITH_BIT_OPERATORS);

module.exports = { programs };

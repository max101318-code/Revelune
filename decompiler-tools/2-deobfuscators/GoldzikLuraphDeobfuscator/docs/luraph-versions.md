# Luraph versions

This document describes how scripts protected with Luraph are built, how that changed from v1 to v15.2, and what a deobfuscator has to cope with. It is meant for people who know Lua and compilers but have never looked at Luraph output.

Luraph compiles a Lua script to its own bytecode and delivers the bytecode together with an interpreter written in Lua. The result still runs on the usual host, which is the program that executes the script: Roblox, FiveM, a game with LuaJIT, or plain Lua. The source text is not in the file any more. To get the script back, a tool has to find the interpreter, work out what its instructions do and translate the bytecode back to Lua.

Everything here was found in our own experiments with public samples: one or two scripts per version for v1 to v12.2, more for most later versions. Other builds can differ. Names, opcode numbers, table keys, the order of fields and encryption keys change from build to build, so this text describes structure, and a tool should look for structure too. Assumptions are marked as such.

## 1. The common structure

The sketch shows the parts that nearly every version has. The names are invented. Real code has meaningless names and many more handlers.

```lua
-- This comment names the Luraph version.

-- Unpacking stage. Optional; it passes the text below to loadstring.
return loadstring(decompress(decode("LPH...")))(...)

-- The interpreter. Without a stage it is the file itself.
local function readPrototype() ... end           -- deserialiser: payload -> prototype

local function makeClosure(proto, upvalues)      -- closure maker
  local CODE, A, B, C, K, LINES = proto[3], proto[7], proto[1], proto[4], proto[9], proto[6]
  return function(...)                           -- a "VM function": one closure of the script
    local args, R, pc, top = { ... }, {}, 1, 0   -- R: registers, top: end of a list of unknown length
    for i = 1, proto[2] do R[i] = args[i] end    -- parameters
    local ok, tail, first, last = pcall(function()
      while true do                              -- dispatch loop
        local op = CODE[pc]                      -- fetch, then a search for the handler of op
        if op < 31 then R[A[pc]] = R[B[pc]][K[pc]]            -- handler: read a field
        elseif op < 60 then R[A[pc]] = R[B[pc]] + R[C[pc]]    -- handler: add
        else return false, A[pc], B[pc] end                   -- handler: return registers A to B
        pc = pc + 1
      end
    end)
    -- epilogue
    if not ok then error("Luraph Script:" .. LINES[pc] .. ": " .. tail, 0) end
    if tail then return R[first](unpack(R, first + 1, top)) end
    return unpack(R, first, last)
  end
end

return makeClosure(readPrototype(), {})(...)     -- the outermost function of the script
```

The parts, in the order in which they run:

- Header. A comment names the version. It is only text and can be wrong. We found Luraph headers above other obfuscators, above plain source code and above an interpreter of an older generation than the header says. The payload is the better sign, see below. A file can also contain a second protected script, or ordinary code in front of the protected one, such as a function of the host that gets replaced or a variable with a key.
- Unpacking stage. A small decoder unpacks a string and passes the result to `loadstring`. There can be several stages. From v13 on they also test whether `loadstring` is genuine. They pass values that every real host rejects with `nil` and a message: a bytecode header (`"\27LuaP"`), the text of a function value (`"function: 0x..."`), a number, a table.
- Payload. The serialised bytecode is a long string that starts with `LPH`. It is binary up to v9.2, hex with run lengths from v10.2 to v13.7, and base85 from v13.8 to v14.9. Most v15 payloads use all printable characters, so the coding is a different one there. From v13 on a character that differs per build follows the marker. This marker tells Luraph from other protectors: in about 5,000 samples every intact script had it, in the file itself or (v7.2.3 to v9.2) in the text that the file unpacks, and in 1,127 scripts of 14 other protectors no string began with it.
- Deserialiser. It reads numbers, strings and prototypes from the payload. The order of the parts, dummy fields, the offset added to every count and the type codes of constants differ per build. It is easier to run this code than to reimplement it.
- Prototype. The record of one function: code, constants, child prototypes and, depending on the version, the number of parameters, a vararg flag, descriptors of the upvalues and a line table.
- Closure maker. It takes a prototype and the upvalues and returns a Lua function, called VM function in this text. Every closure of the script is one. Closures share captured registers through small tables, called cells. A cell holds a table and an index. When the variable is closed, the cell becomes its own table. In v14 the keys are 1 and 3, so closing means `cell[1] = cell; cell[2] = value; cell[3] = 2`. v15 uses other keys, and a tool has to read them from the code.
- Dispatch loop. It reads the instruction at `pc` and runs the handler of its opcode. Handlers work on a table of registers. A list whose length is only known at run time, as in `f(g())`, stays in the registers up to `top`, as in the VM of Lua 5.1.
- Epilogue. From v4 on the loop usually runs inside `pcall`. Its results say whether to return registers or to make a tail call. Errors get the prefix `Luraph Script:` and a line number, or `(internal)` if the build has no line table (v9.2: nothing at all, `Luraph Script::`).

### Which VM function is the script?

Luraph also runs bytecode of its own in the same interpreter, so the first VM function that is called is not always the script.

| Version | First VM function that is called | First one that gets the arguments of the file |
|---|---|---|
| v1 to v12.2 | the script | none, the script is started without arguments |
| v13.2.1 to v13.5.9 | a short wrapper: it lets another function decrypt all constants, then it calls the script | the wrapper; the script is the second one |
| v13.6.6 to v14.8 | a *bootstrap*: it checks the host and returns the prototype of the script | the script (in v13.6 inside a small wrapper) |
| v14.9 to v15.2 | a *prologue*: it checks the host, decrypts the bytecode of the script and starts it | the prologue; the script is the second one |

This gives a rule for v13 and later that needs no opcode numbers. Run the file in a Lua runtime of your own, pass it a unique object as argument, and watch which VM functions receive that object. Everything that runs before the script has to be executed for real, because it produces or decrypts the bytecode. Texts that are passed to `loadstring` have to be watched in the same way, because they can contain another interpreter.

## 2. Version families

How the script and its instructions are stored:

| Family | Shape of the script | Instruction encoding | Dispatch | Constants |
|---|---|---|---|---|
| v1 to v5.1 | plain interpreter, payload as binary string | record with the Lua 5.1 fields: op, A, B, C, Bx, sBx | table with one function per opcode | encrypted in the payload, plain after loading |
| v6.3 to v12.2 | plain interpreter, or LZW compressed text for `loadstring` | same | same; binary search in v12.2 | same, with junk in front of strings that is cut off on access |
| v13.x | one function with dozens of parameters, called where it is written | record with random numeric keys, absolute jump targets | binary search | in the records; decrypted before the script starts (to v13.5.9) or on first read (from v13.6.6) |
| v14.0 to v14.3 | same; from v14.0.3 also behind a stage with base85 and LZMA | records; in v14.3 one array per field, indexed by `pc` | binary search | fields or arrays of their own |
| v14.4 to v14.5.2 | `return({...}):method()(...)`, often behind that stage | one array per field | binary search; junk conditions in the handlers | arrays; decoded on first read in v14.5 |
| v14.6 to v14.8 | same, but the bytecode is an argument of the unpacked text | same | same | arrays |
| v14.9 | same | same | same | arrays, decoded on first read |
| v15.0 to v15.2 | `return setmetatable({...}, {}):method()(...)` | arrays, encrypted block by block | several loops per function, each a binary search | decoded on first read; many are opaque (section 4.1) |

How the interpreter works and what each family added:

| Family | Upvalues | Generic `for` | New protections |
|---|---|---|---|
| v1 to v5.1 | cells `{table, index}`; pseudo instructions describe the captures | as in Lua 5.1 | renumbered opcodes, encrypted strings, junk instructions (from v4) |
| v6.3 to v12.2 | same | as in Lua 5.1 | decoy reads of globals (up to v10.2), opcode aliases, much dead code, shuffled blocks (from v11.6) |
| v13.x | same; from v13.5.3 descriptors in the child prototype | as in Lua 5.1; from v13.5.3 a coroutine | constants decrypted late, bootstrap with host checks (from v13.6.6), instructions that replace themselves, patches made by the bytecode (from v13.8) |
| v14.0 to v14.3 | descriptors; from v14.1 a table of open cells per call | coroutine on Roblox, direct calls on other hosts | instructions that decode themselves, thousands of code patches in large scripts |
| v14.4 to v14.5.2 | same; capture by cell or by value | same | computed constants in the loader, junk conditions, operations split over several instructions |
| v14.6 to v14.8 | same | same | checks that need the game engine; deserialiser and key helpers as bytecode (v14.8) |
| v14.9 | same; some captured numbers are keys | same | prologue that turns the host checks into the key of the script |
| v15.0 to v15.2 | cells; also ranges of registers in v15.2 | coroutine | encrypted blocks, flattened bytecode, opaque constants; from v15.1 keys passed through calls |

## 3. The families in detail

Each part ends with the signs by which the family can be recognised. If there is an unpacking stage, they apply to its result.

### v1 to v5.1

An ordinary Lua 5.1 program: readers, closure maker and a call that passes the payload. No unpacking stage, no `loadstring`.

- The bytecode is that of Lua 5.1 with renumbered opcodes. v1 to v3 store the fields of an instruction one by one. v4 and v5.1 pack them into a 32-bit word that is XORed with a key.
- Each opcode has a handler function, called as `stop, results = HANDLERS[op](instruction)`. From v2 on the file contains only the handlers that the script needs.
- The register table is a proxy that keeps track of `top`. Up to v7.2.3 all arguments are copied to registers, so the start of a function does not show how many parameters it has. Later versions copy only as many as the function has parameters.
- v1 keeps the registers, `pc` and the handlers in variables of the closure maker. A protected function that calls itself overwrites them and breaks.
- The list of upvalues is behind a proxy with `__index` and `__newindex`. v1 never closes a captured variable. v2 to v9.2 close by value: every cell that shows the same value as the register is detached, so two variables with equal values can lose each other. Later versions compare table and index.
- As in Lua 5.1, the instruction CLOSURE is followed by one pseudo instruction per upvalue.
- v4 adds the line table, `pcall` around the loop and jumps over junk. v5.1 reads an undefined global before every instruction.

How to recognise: a string that starts with `\027LPH`, a table of small handler functions, and instruction records that hold A, B, C, Bx and sBx at the same time.

### v6.3 to v12.2

The bytecode is still that of Lua 5.1, and each handler does what one Lua 5.1 opcode does. Nothing is flattened and no code changes itself. A comparison has a flag for the result that skips the next instruction, so `not (a < b)` and `a >= b` are different code; later VMs only have the opposite test, and the two look the same. The additions are around it.

- The interpreter is LZW compressed in our samples of v7.2.3 to v11.1 and v11.5, and plain text in the others. With one or two samples per version we cannot say whether that depends on the version or on a build option. The hex payloads from v10.2 on shorten repeated bytes: `5G00` is five zero bytes (`5H00` in v12.2).
- Up to v10.2 the loop reads a meaningless global before every instruction. Except for v7.2.3, these versions also read globals through a proxy that first walks the whole environment and looks up a shuffled list of decoy names.
- Opcode aliases (v9.2 to v11.8.1). A handler first tests an operand that its opcode does not use. A magic value there means that the instruction is really another one, usually with shifted operands: `if C == 195 then return H[6](...) end`.
- In most samples 28 to 41 % of the instructions are unreachable and have invalid operands. A tool should only decode what can be reached. From v11.6 on the blocks are also shuffled.
- The outermost function is a wrapper. It stores the real script in `_G[1337]`, reads it back and calls it.
- v12.2 has one loop with a binary search instead of the handler table. Two opcodes can share a leaf of the search tree.
- v6.3 can put a jump over junk between a closure instruction and its list of upvalues. The captured variables are missing then, and the function runs out of its own code.

How to recognise: long names made of `I`, `l`, `i` and `1` (already in v5.1), one record per instruction, and pseudo instructions after CLOSURE.

### v13.x

We looked at v13.2.1 to v13.8.1. The instruction set is Luraph's own now, but registers, `top` and cells work as before. The interpreter contains all handlers that the generator knows (83 to 150), used or not. Its source is cut into small state machines: a loop such as `for s = 0, 2 do ... end` or `repeat ... until false` with one branch per step. Their states are plain numbers, so they can be unrolled.

- Up to v13.6.7 the outermost function is still a wrapper. It stores the script in the environment under a random number, reads it back, clears the place and calls it. Up to v13.5.9 it first calls a function that decrypts the constants of the whole program (section 4.4).
- From v13.6.6 on the bootstrap runs before that. It makes 350 to 2,900 calls of VM functions.
- Some builds contain two protected scripts. The outer one checks the host, decrypts the inner one and passes it to `loadstring`, so all steps happen twice. We found such builds from v13.4.5 on; from v13.6.6 on their error messages call this setting "VM Encryption". v13.2.1 has a setting "VM compression", which adds an LZW stage, and one for the debug library: with it a script stops on every host that lacks the standard debug functions.
- Up to v13.4.5 loops use counter registers, and a comparison skips the jump behind it, both as in Lua 5.1. v13.4.3 checks the bounds of a loop with `assert(tonumber(x), message)`, which looks like code of the author when it is not recognised. From v13.5.3 on a comparison contains its jump target, and every `for` loop is a coroutine in a register, which another instruction calls once per round: `R[a] = coroutine.wrap(function() for i = from, to, step do yield(true, i) end end)`.
- A VM function keeps the upvalue lists of all closures it creates in a table with weak values. To close a variable, it searches these lists and points the matching cells to a new shared box.
- One build of v13.6.7 has 97 variants of the VM function in its closure maker, and a field of the prototype selects one. Each variant has only some of the handlers, among them long ones that do the work of many instructions at once. A variant without a handler that closes registers still puts new upvalue lists into the table, but never reads it. One build of v13.8.1 has a variant for almost every function, with a single handler that runs all of its instructions. Declarations of that handler can stand in front of the load of the instruction: `local cell = UPS[0]; local ins = CODE[pc]; pc = pc + 1`.

How to recognise: one function with dozens of short parameters around everything. The end of the file passes library functions and constants to it: `end)(string.sub, 255, "v", bit32, ...)`. From v13.5.6 to v14.3 a table with nine numbers is among them. Inside there are hex digits with runs such as `2H00` (base85 from v13.8), one record per instruction, and `{ __mode = "v" }` in the closure maker.

### v14.0 to v14.3

The outer shape is still that of v13. The differences are inside.

- From v14.0.3 on the file can be packed in a stage that decodes base85 and LZMA in Lua. This stage is the same up to v15.0. It contains the text `Luraph decompression error`.
- v14.0 to v14.2 still have records. v14.3 has parallel arrays indexed by `pc`: one for the opcodes, three for register operands and three for constants.
- The state of the innermost loop (iterator, limit, step) is in local variables of the interpreter. The outer loops wait on a stack, which is an array in v14.0 to v14.2 and a linked list in v14.3.
- Builds are made for a host. A generic `for` is a coroutine in Roblox builds. Builds for plain Lua, LuaJIT and FiveM call the iterator directly, and so did one Roblox build of v14.0.3. FiveM builds use `~ & | << >>` and 64-bit integers. Builds for LuaJIT and Lua 5.2 or later use `goto`, also inside the interpreter.
- From v14.2 on the upvalue list of a new closure is filled after the closure was stored, because a recursive function captures itself.
- The deserialiser uses `coroutine.wrap`, `setfenv` and rare number formats such as `0X1.f8P5` and `0B1__01`, which a parser has to accept.
- A VM function has one dispatch loop, with 400 to 700 comparisons in its binary search.
- About one script in ten brings small interpreters for single functions beside the large one, up to 174 of them. Each has only the handlers its function needs. We have seen this from v13.6.7 to v14.8.
- In some builds of v14.0.2 a local variable of the interpreter that nothing reads any more is used again. The one that held the arguments becomes the instruction, the position or the environment. The instruction then lives in a variable from before the dispatch loop; other builds declare it inside.
- Handlers pass the register table to helper functions of the interpreter: `T[26](i, R, top)` unpacks registers, `T[52](...)` packs a list and counts it. These calls are not calls of the script, so a tool has to look into the helpers. v15 does the same with constant arguments, `helper(T, 6)`.
- Builds for plain Lua and LuaJIT also probe the host with `pcall(require, "ffi")` and test 64-bit integers and complex numbers. They accept the answer that there is no such module.
- FiveM builds reach the globals through `_ENV`, which the interpreter keeps in a cell that is a plain table: `O[1][O[3]].print`. Functions outside of the VM read it the same way.
- In some of these builds `O[1]` is an empty table with a metatable, and only its `__index` leads to the globals. A raw read of the cell gives nil, which says nothing about the program.
- On hosts with an integer subtype (Lua 5.3 and later, FiveM) the subtype belongs to a value of the script: `SetTextScale(0.0, 1.0)`. The interpreter itself does not care. Its instruction positions, opcodes, register numbers, upvalue offsets and loop bounds are often floats, as in `for y = 132.0, 780.0, 389.0 do if y == 132.0 then ... break end end`, which are the steps of one handler. An instruction can also write a float as the opcode of a later one.
- A numeric `for` of a FiveM build also ends when the counter wraps around, like that of Lua 5.4: behind `i = i + step` the interpreter compares the counter with the limit and then with its value before the step (`old >= i`). Seen in v14.6.

How to recognise: as v13, but a function with many one-letter parameters that starts by creating a state table, and tables with iterator, limit and step that are pushed when a loop starts.

### v14.4 to v14.5.2

The interpreter is now a table of small shuffled functions. They share a second table with the state of the interpreter, called VM table below.

- The functions of the loader are state machines with computed constants (section 4.1). The results are only right with the arithmetic of the host: doubles and `bit32` on Roblox, 64-bit integers that wrap around on FiveM.
- Handlers contain junk conditions. They compare fields of the VM table with each other, with local variables of the interpreter (in v14.4.1 and v14.4.2 also with the counters of loops that copy lists of values) or with the running function. The arm that never runs would damage the VM table.
- One operation of the script is often spread over several instructions, which pass values on in local variables of the interpreter: `q = R`, then `i = B[pc]`, then `q = q[i]`. These variables belong to the state of the program. We have seen this from v14.0.2 to v14.8.
- v14.4 and v14.4.1 clear all registers above `top` after a call. v14.5.2 fetches with a junk variable: `local op, junk = CODE[pc], 2`.
- v14.5 makes the table of a constructor with `table.create(n)`. That call is not in the source.

How to recognise: the shape `return({...}):method()(...)`. The result of the unpacking stage contains both the interpreter and the payload.

### v14.6 to v14.8

The unpacked text contains only the interpreter. The bytecode is passed to it, as a string in v14.6 and as a buffer from v14.7 on. Some v14.7 builds leave the decompression to the Zstandard decoder of Roblox.

- The bootstrap grows: from a few hundred calls of VM functions in v14.4 to about 5,500 in v14.6, up to 39,000 in v14.7 and up to 1.9 million in v14.8. In v14.8 the deserialiser itself is bytecode, and so are helpers that compute decryption keys.
- The checks need the game engine. They look at error traces, the identity of functions, the computed position and size of GUI objects, and curves of `Path2D`. In v14.7 and v14.8 the prototype of the script does not exist before they are answered.

How to recognise: as v14.4, but the result of the unpacking stage does not contain the payload. In files without a stage, look at the arguments of the bootstrap. The first one is a function up to v14.5.2 and the table with the functions of the loader from v14.6 on.

### v14.9

There is no bootstrap any more. The first VM function gets the arguments of the script, but it is only the prologue. It builds a table `T` and ends with `return T[0](T)(...)`. The function in `T[0]` runs the checks, makes a key from the answers, decrypts the rest of the bytecode, calls the deserialiser again and returns the script (section 4.5). The prologue can be larger than the script. In one sample it had about 500 functions and the script had 32.

- In all samples the bytecode patches its own jumps while it runs.
- Functions capture a few big numbers and compare them with constants. `if 700000000 < k then` leads to the real code. The other arm overwrites the numbers and ends in garbage. We found this in every function of one script and assume that it is common in large v14.9 scripts.
- Such a variable can get its number from a function that hides another one (`LPH_ENCNUM`): the function captures up to three variables that have no number yet (their registers may still hold what they were used for before), assigns them, `up1 = 185489417`, and returns the hidden number. In one script that was so in a good half of the hidden numbers.

How to recognise: as v14.6 to v14.8, but no VM function runs before the one that receives the arguments.

### v15.0 to v15.2

The closure maker works in two steps. It takes the fields of a prototype and returns `function(upvalues, keys...)`, which returns the VM function. A VM function has several dispatch loops.

- Blocks of bytecode are encrypted until they run (section 4.3), and the bytecode is flattened (section 4.2).
- Registers are not used like a stack any more. Up to v14.9 the arguments of a call are in the registers behind the function, as in Lua 5.1. Now an instruction names every operand on its own, `r2 = r30(r1, "x")`, and values go wherever there is room. Between 15 and 97 % of the calls in a script have their operands out of order. Constants are loaded early and moved between registers.
- All three versions start with a prologue. v15.1 and v15.2 check about 80 built-in functions, engine values and debug information, and keep an integrity hash, which functions of the script extend too, with calls such as `append(value, 4)`. They also contain a function that crashes the script. On v15.2 the prologue takes several million steps.
- In v15.1 and v15.2 functions of the script need keys from their callers or from captured variables (section 4.6).
- A call such as `f(a, g())` goes through a packed argument list. In v15.2 a closure can capture a range of registers, `{registers, index, count}`.
- The compiler puts the code behind a condition anywhere, too. In 35 % of the `if c then ... end` the code behind the `end` comes first. Up to v14.9 that is 1 %.

How to recognise: `return setmetatable({` as the first statement, and several loops with a binary search in one function.

## 4. Protection mechanisms

### 4.1 Opaque constants and predicates

An opaque constant is an expression that always has the same value but does not look like it. An opaque predicate is a condition of that kind, so one of its arms never runs. They appear in the loader from v13 on, in handlers from v14 on and in the bytecode from v14.9 on.

- Mixed boolean arithmetic, such as `k*x + k*~x`. In 32-bit arithmetic this is `-k` for every `x`.
- Values of the host: Hangul strings after Unicode normalisation, lengths, positions and tangents of `Path2D` curves, fields of `Vector3`, `CFrame` and `UDim2` values.
- Numbers in fields of the VM table.
- Comparisons of parts of the VM table (from v14.4 on) or of captured numbers (from v14.9 on).
- Conditions on the range of a value, such as `math.abs(x) < 2^53` (v15.2). Behind that condition the interpreter goes on at `167 + x // 2^56`, which only looks as if it depended on `x`.
- The range can also come from a loop or from a random number (v15.2). In `for i = 1, 5` the target `(41 + bit32.band(i // 64, 16383)) % 119` is always 41, and `math.random(3, 900) // 2^40` is 0. The same expression can have another single value behind a condition of the script such as `i > 90`.
- Questions that were answered before (v15.2): inside `if kind == "table" then` the condition `kind == "0"` leads to code that does not exist.
- Questions that an operation has answered (v15.2): behind `settings.enabled` the value of `settings` is neither `nil` nor `false`, and `not not settings` chooses between two keys for the next block. Behind `count < limit` neither of them is NaN, and `count == count` chooses. Both arms decrypt the same block, one of them with a wrong key, and they meet in front of it. A tool that follows both and keeps the code of the first one it finds may see garbage where the real code is. The answer can come from another function: behind `text = clock(time())` the value of `text` is never `nil` because `clock` returns a text at every `return`.

For recovery: such expressions have to be computed exactly as the host does it, including single precision in engine types. A tool that cannot decide one of them follows the dead arm too. Dead arms overwrite the state of the interpreter or lead into garbage, so one open predicate can spoil the whole function.

### 4.2 Flattened control flow inside the bytecode

In v15 the blocks of a function do not jump to each other. A block writes a number to a state register and jumps to a dispatcher, which is bytecode too. The dispatcher searches for the number and jumps to the next block. A second state register can add another level.

For recovery: follow the state registers by value, so that each block gets its own way through the dispatcher. Then the original edges appear again. The hard part is to tell state registers from counters of the script. A counter that is followed by value unrolls its loop.

### 4.3 Code that changes itself

- v13.4.3 to v13.6.7: a handler tests an operand for a magic value. If it matches, the handler stores the real instruction at the same place and runs it: `if ins[1] == 61 then pc = pc - 1; CODE[pc] = {...}`.
- From v13.8 on: an instruction puts the code array into a register, and ordinary table writes of the bytecode overwrite code.
- v14.0.2 and v14.3: some instructions compute their real operands with long bit arithmetic when they run for the first time.
- v15: a block is XORed with keys that are in registers. A decryptor in front of the block decrypts it on entry and then turns itself into an instruction without effect. Every jump to the block has a decryptor of its own. Some instructions also rewrite themselves and run once more (`pc = pc - 1`). v14.8 has encrypted blocks too.

For recovery: the payload alone shows mostly encrypted code. The patches have to be applied during the analysis, and what the code looks like depends on the path that led to it. An impossible path decrypts with the wrong key and gives garbage, such as operands out of range or constants that differ between two visits of the same instruction. That is useful, because it proves that the path is wrong.

### 4.4 Constants that are decoded at run time

- v13.2.1 to v13.5.9: before the script starts, a function of the bytecode decrypts the constants of all other functions in place.
- From v13.6.6 on: records or constant arrays can have a metatable whose `__index` is a VM function. It decodes a constant when it is read for the first time and stores it. In v13.6.6 to v13.8.1 booleans are inverted, numbers negated and strings XORed with a running key that starts with their first byte. We found the same principle in v14.5, v14.9 and v15.
- The decoder takes what it needs from the instruction that is running (from v14.4 on the key of the constant is the address of the instruction). An instruction whose block was decrypted with another key therefore gets another constant, and the table keeps the first one. v14.3 to v14.9 also remove the operand they have used.

For recovery: a tool that skips the first kind gets a script that looks complete, but its strings are unreadable. A tool that reads the tables of the second kind directly gets `nil`, without any error. It is best to let the script's own functions decode the constants. They need the runtime in which the loader ran.

Some authors encrypt the strings of a script themselves before they protect it. That leaves an ordinary function that makes text of unreadable constants, `decode("\254\244\245", key)`. It belongs to the script and not to Luraph.

### 4.5 Keys derived from checks of the host

Bootstrap and prologue look for a changed environment. Are built-in functions still C functions with the right name? Are error messages and line numbers exact? Do `setfenv` and `debug.info` behave as in the real host? Does the engine compute the right layout? A failed check rarely gives a message. The script hangs in an endless loop or a very slow call, or it goes on with wrong numbers.

- From v13.8 on states and keys of the loader are computed from results of library functions. v14.1 and v14.2 also use what `debug.getinfo` tells about built-in functions.
- Some v14.3 builds for FiveM call `debug.getinfo(f, "flLnSu")` for built-in functions and compare every field with what Lua 5.4 says about a C function: source `=[C]`, `currentline` and `linedefined` -1, an empty `namewhat`, no `activelines`, `nparams` 0. A wrong field gives no error. The payload is decoded into garbage and the loader never ends.
- v14.9 hashes about 190 bytes of answers with 64-bit FNV-1a. The hash is the XOR key for the rest of the bytecode. One of the checks nests `pcall` 6,666 levels deep.
- v15.0 uses the answers as an RC4 key. 32 bytes of its key stream and 12 bytes of the file are the key of a second RC4, which decrypts the script. Some scripts add the date to the answers, `round(os.time() / 1e6)` behind the marker `0xAAAABBBB`, and only work for about 11 days. Others add a number that they download with `game:HttpGet`.

For recovery: the key is not in the file, so analysis alone cannot find it. The prologue has to run in a model of the host that answers every question exactly. If the date is part of the key, the clock has to show the day on which the script was protected. With a wrong key the deserialiser reads garbage, such as negative table sizes, or stops with an error (`buffer.create`: size out of range). The prologue itself is not part of the script and does not belong in the result.

### 4.6 Keys passed through calls

In v15.1 a function does not contain everything that is needed to decrypt it. The missing number is in a variable of the function around it, `local key = 123456789`, or every call passes it as an extra argument, `f(x, 123456789)`. The first call decrypts the code and it stays decrypted. In v15.2 such numbers go through all calls, and functions also return one in front of their real results. The caller compares it with a constant or uses it as the next key.

- A function whose callers are all known gets two more parameters, at shuffled places. One has another number in every call, the other one the same number in all of them.
- Callbacks have unknown callers. They read their keys from captured variables, which hold a wrong number until the closure exists. v14.9 does that as well. The right number comes directly behind the closure, or much later: the only thing that is certain is that nobody can run the closure before that. `local key = 162925053 local function open() ... end`, then a hundred lines of the script, then `key = 358398075`, then the first use of `open`.
- One variable can carry the keys of several functions, one after the other. A function can also leave the next key in a variable that it shares with its caller: `mix(369617777)` changes `key`.
- The numbers are only compared, `(bit32.bxor(n - n % 1, 0) + c) % 4294967296 == C`, or mixed, `k = bit32.bxor(k, c)`, and used to decrypt code. Nothing else needs them.
- In v15.1 the mixing can be an ordinary call in the bytecode, `bit32.bxor(key % 2^32, c)`. The interpreter packs the result into a list and moves it to the registers with `table.move`, so it no longer looks like something that was computed from the key.
- The arm of a comparison that never runs can lead into a loop of the real code (v15.2). The counters of that loop are `nil` on this way, so the interpreter itself fails at the next step of the loop. A tool that joins both ways loses what it knew about the counter, and with it the jumps that are computed from it.
- The arm that never runs can also lead back to the beginning of the program and compute other keys on the way (v15.2): `service, key = getService("Lighting", 289601205)`, and later `if key == 290964933 then`. Nothing in that arm fails. It looks like a loop that decrypts its code anew in every round and never ends. Only the function that returns the key can tell that it is another number.
- A key can seem to change although it never does: `if key == C then return x end key = bit32.bxor(key, c) return x`. The comparison always holds, so nothing behind it runs.

For recovery: a function cannot be analysed alone. The number has to be taken from the place where the closure is created or called. After that the extra arguments and results have no purpose. They can be removed if all calls of the function are known.

### 4.7 Macros

Luraph offers macros that authors can put into their source. Each of them leaves its own pattern.

| Macro | What is in the protected script | What it means for recovery |
|---|---|---|
| `LPH_NO_VIRTUALIZE` | an ordinary Lua function inside the interpreter that gets the cells: `function(ups) ... return function() ... end end` | the statements are intact, only names are lost and upvalues have to be put back; v15 needs more work, see below |
| `LPH_JIT`, `LPH_JIT_MAX` | a dispatch loop for this function alone, with handlers that execute whole sequences of instructions | every such loop has to be analysed separately |
| `LPH_NO_UPVALUES` | a wrapper that gives the function a private environment through `setfenv` | the wrapper can be replaced by the function |
| `LPH_ENCSTR` | a call that passes the encrypted bytes to a decryptor, which is bytecode itself (550 to 850 instructions) | the arguments are constant, so the call can be executed and only the string remains; the decryptor looks at its own registers, so it has to run unchanged |
| `LPH_ENCNUM` | v14.6 to v14.9: a function full of bit arithmetic, called with constants where it is written; in v14.9 it can set key variables as well | the call can be executed, only the number and those assignments remain |
| `LPH_ENCFUNC` | `decrypt(key, data, nonce)` returns a prototype, and the next instruction makes a closure of it | recoverable if the key is in the script; if not, see section 5 |
| `LPH_CRASH` | a function that is called at once and never comes back: nested endless loops that fill tables and use nothing of the script. Other forms overwrite the code array, sometimes behind a fake deserialiser. Then something ends the function around it: `return` up to v14.9, sometimes behind `x = nil` for a scratch register, `while true do end` in v15.0 | nothing behind it runs; it can be written as `LPH_CRASH()` again |

In v15 Luraph also compiles the functions that stay outside of the VM and then writes them out as source again. Keys run through them, `key = T[8](key, 279606389)`, with helpers of the interpreter for 32-bit arithmetic. Lists with an open end are collected with `table.pack`, a helper stores the items of a constructor, and several moves between registers become one assignment.

Variables that hold a constant and are never assigned again are replaced by their value in these functions; the declaration stays behind without a use. In v14.7 the value also stands in front of a method without the parentheses it needs there, `"01":find(x)` for `digits:find(x)`. No host can load such a script, although the program in it is complete.

An ordinary function in the interpreter does not prove that the author used `LPH_NO_VIRTUALIZE`. Some small callbacks stay outside of the VM without it. In a library whose source we know there are four.

Many scripts define functions with these names that do nothing, so that they also run unprotected. These definitions survive and can be removed. Further names are `LPH_JIT_ULTRA`, `LPH_ENCBUF`, `LPH_REWRITE`, `LPH_LINE`, `LPH_HOOK_FIX` and `LPH_OBFUSCATED`. We have not studied what they leave.

### 4.8 Calls that are there to fail

Many scripts carry a check library that calls `getfenv(f)`, `buffer.create(8 + n)` or `tostring(trap)` inside of `pcall`, only to see whether the call fails. Such a statement seems to have no effect. A tool that drops it changes what the script does.

## 5. What cannot be recovered

- Names of local variables, parameters and upvalues. No version stores them, so every local name in a recovered script is a guess. Names of globals, fields and methods and all strings survive, because the program needs them.
- Comments and layout.
- Most line numbers. The line table was made for error messages. It exists from v4 on, a build can leave it out, and up to v6.3 inserted junk shifts it. Where it exists, it tells the original order of shuffled blocks.
- Code whose key is not in the file. `LPH_ENCFUNC` accepts a key that is only known at run time, for example one that a server sends. Without it the function remains a string of encrypted bytes. The same can happen to a whole script: one v15.0 sample downloads a part of the key that its prologue computes.
- Which values had a variable of their own. Bytecode only knows registers. Up to v14.9 the order in which registers are used gives hints, but no certainty. In v15 the order says nothing. In v14 the compiler has already replaced local variables that only hold a constant, so `local MIN_LEVEL = 2300` is gone. v15 keeps such variables.
- What the interpreter does wrong. Up to v6.3 `return nil, x` returns nothing. From v5.1 to v7.2.3 `false` is returned as `nil`. One v4 script jumps back to the wrong instruction, right into the body of an inner loop. In a v14.2 script `setfenv` has no effect on the globals of a protected function, because the interpreter keeps the environment it was started with. Two v14.4.1 scripts were protected for Lua 5.1 and stop in Roblox at `for _, x in list do`, which their interpreter does not know. A recovered script does what the author wrote and can differ from the protected one there. Where a v6.3 function runs out of its own code (section 3), nobody knows what the author wrote.
- Damaged files. Some samples in circulation are cut off, or contain only the unpacked interpreter without a payload. One v15.0 file reads 340 globals that no host has and calls a method that its own table lacks, so it fails everywhere.

What does survive is the structure. Up to v14.9 one arm of a conditional jump continues right behind it, and this arm is the `then` part of the source, the body of a `while` or the next operand of `and` and `or`. Up to v13.4.5 the jump to the other arm stands between the comparison and this arm, as in Lua 5.1; later it is the next instruction. That also holds for shuffled and flattened code. In v15 it is chance which arm comes first.

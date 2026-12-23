# Luraph deobfuscator

[![test](https://github.com/goldzik1/luraph-deobfuscator/actions/workflows/test.yml/badge.svg)](https://github.com/goldzik1/luraph-deobfuscator/actions/workflows/test.yml)

Turns scripts protected with [Luraph](https://lura.ph) back into Lua source you can read and edit. It removes the virtual machine, the flattened control flow, the encrypted constants and the anti-tamper code, and prints what is left as a normal script.

- Luraph v14.0 to v15.2. Scripts of v1 to v13 work as well, see the [results](#results).
- Roblox (Luau), FiveM (CfxLua), LuaJIT, plain Lua 5.1 to 5.4.
- Nothing to configure. There are no opcode tables and no settings per build, because the tool reads the interpreter that comes with every protected script.
- Pure JavaScript without dependencies. It needs Node.js 20 or newer.

A protected script looks like this (7,500 characters, here are the first 200):

```lua
local tX,W,l,T,k,PT,twr7=string.byte,string.char,string.gsub,string.sub,math.floor,table.concat,loadstring local G=l(l("!-2XmF`M@JHN6AqD..O\"/nP*\"Df9YI7m22!1G^mH1-%'C!&?D_1H7?K1]TEn1H73B1b\\ng3&roX0K(ii/2K1B3&`ZQ!')
```

and like this afterwards:

```lua
local Players = game:GetService("Players")

local multiplier = 5
local factor = 2
local timestampByUserId = {}

local function getMinutes(elapsed)
	local minutes = math.floor(elapsed / 60) * multiplier
	local dateText = os.date("!%A")
	if dateText == "Saturday" or dateText == "Sunday" then
		minutes *= factor
	end
	return minutes
end

local function onPlayerAdded(player)
	timestampByUserId[player.UserId] = os.time()
	local leaderstats = Instance.new("Folder")
	leaderstats.Name = "leaderstats"

	local coinsIntValue = Instance.new("IntValue")
	coinsIntValue.Name = "Coins"
	coinsIntValue.Parent = leaderstats

	leaderstats.Parent = player
end

Players.PlayerAdded:Connect(onPlayerAdded)
while true do
	task.wait(60)

	for _, player in ipairs(Players:GetPlayers()) do
		local lastTime = timestampByUserId[player.UserId]
		if lastTime then
			player.leaderstats.Coins.Value = getMinutes(os.time() - lastTime)
		end
	end
end
```

This example was written for this page and protected with the generator the tests use (`test/vmgen`), which imitates v14. The author's names were `COINS_PER_MINUTE`, `WEEKEND_BONUS`, `joinedAt` and `coinsFor`: a protected script does not contain them, so the tool guesses names from the way values are used.

## Usage

```
node deob.js protected.lua -o readable.lua
node deob.js folder/ -o results/ --jobs 4 --report results.json
node deob.js protected.lua --verify
```

On Windows you can also drop files onto `deob.cmd`. Without `--out` the result is written beside the script as `<name>.deob.lua`.

Every script gets one line that says how it went: `ok`, `incomplete`, `no VM` (Luraph packed it without a virtual machine) or `FAILED` with the reason. Scripts of other protectors, such as IronBrew or MoonSec, are refused with a message, even if they have a header of Luraph. A function that could not be recovered completely stays in the output, and each gap is marked with `error("devirtualizer: ...")`, so a result labelled `ok` has no gaps. With `--verify` the original and the result also run in the same mock host, and the line says whether they did the same.

[docs/command-line.md](docs/command-line.md) explains all options, the exit codes, the JSON report and how to call the tool from your own code.

## Results

Measured on 23 December 2026 with version 0.1.0, on an i9-12900KF with 32 GB of memory. Up to 14 scripts ran at the same time, so a script on its own is faster than the times below. The 447 scripts are public samples: every v14.8 to v15.2 script and a selection of the older ones from the [collection of terrorlua](https://github.com/terrorlua/obfuscator-samples), and about 180 files from 35 other repositories on GitHub. No script got settings of its own.

| Version | Scripts | Recovered completely | Functions | Same behaviour | Median time | Longest |
|---|---|---|---|---|---|---|
| v15.2 | 28 | 25 | 1045 of 1048 | 25 of 25 | 2.3 s | 12.7 s |
| v15.1 | 18 | 16 | 1018 of 1020 | 16 of 16 | 4.5 s | 30.6 s |
| v15.0 | 38 | 31 | 6681 of 6681 | 31 of 31 | 3.4 s | 44.9 s |
| v14.9 | 13 | 13 | 4868 of 4868 | 13 of 13 | 5.9 s | 212.4 s |
| v14.8 | 12 | 12 | 4066 of 4066 | 11 of 11 | 7.7 s | 20.8 s |
| v14.7 | 22 | 22 | 3328 of 3328 | 22 of 22 | 2.9 s | 28.8 s |
| v14.6 | 19 | 19 | 2714 of 2714 | 19 of 19 | 3.1 s | 24.8 s |
| v14.5 | 29 | 29 | 5433 of 5433 | 29 of 29 | 4.2 s | 8.2 s |
| v14.4 | 67 | 67 | 3480 of 3480 | 66 of 67 | 0.7 s | 8.0 s |
| v14.3 | 40 | 39 | 2545 of 2545 | 38 of 39 | 0.7 s | 6.7 s |
| v14.2 | 28 | 28 | 1527 of 1527 | 27 of 27 | 1.0 s | 4.5 s |
| v14.1 | 21 | 21 | 872 of 872 | 21 of 21 | 1.0 s | 2.6 s |
| v14.0 | 43 | 43 | 1926 of 1926 | 43 of 43 | 1.2 s | 4.2 s |
| v13 | 51 | 50 | 5734 of 5734 | 48 of 49 | 0.7 s | 4.2 s |
| v7 to v12 | 11 | 11 | 158 of 158 | 11 of 11 | 0.3 s | 0.7 s |
| v1 to v6 | 7 | 7 | 19 of 19 | 5 of 7 | 0.2 s | 0.3 s |
| total | 447 | 433 | 45414 of 45419 | 425 of 430 | 1.4 s | 212.4 s |

"Recovered completely" means that every instruction of every function was recovered. Scripts that failed as a whole are not in the count of functions. "Same behaviour" means that the original and the result did the same calls, assignments and output in a mock host. A run only covers the code it reaches, so this is a strong test and not a proof.

The 14 scripts that are not complete:

- Eight have nothing to recover. Two contain the interpreter but no program, two are IronBrew 2 under a Luraph header, and four are damaged or protected by something else.
- Two decrypt their code with a key they ask a server for.
- Two are copies of one script that only decrypts itself on one day. With `--date 2026-08-17` the tool recovers 127 of its 129 functions.
- Two have gaps: 2 of 669 functions in one, 3 of 72 in the other.

The 5 scripts that behave differently: one uses functions that stay encrypted without the key of a server, one prints information about its own code, one needs debug functions of old Roblox executors that the mock host does not have, and two (v4 and v6) crash at the same place as the original with another message.

In 264 of the 425 runs with the same behaviour the script did more than ten things. The other runs are shorter and say less.

### Scripts the tool had never seen

169 more scripts, v13.8.1 to v14.7, were put aside during development and run once at the end. 157 of them were recovered completely (93 %). In the scripts that gave a result, 39,934 of 39,967 functions are complete. Of the 153 pairs that could be compared, 149 behaved the same. The median time was 3.0 s.

Expect about this for a script of these versions that nobody has tried yet. We have since fixed most of the 12 failures: 167 of the 169 are complete now. Do not take that second number as a forecast for new scripts, because the fixes were made with these scripts at hand. All samples of v14.8 and later that we could find were used during development, so there is no such figure for them.

### Compared with another tool

[Deobfuscator-Luraph-V15](https://github.com/caomod2077/Deobfuscator-Luraph-V15) publishes the results for its samples, so they can be compared without running it (commit d941f25). The first number is always its result, the bold one ours. Its times are the ones from its README, measured on another machine. The original and both results ran in our mock host.

| v15.0 script | Lines | Gaps | Names that say nothing | Seconds | Actions like the original |
|---|---|---|---|---|---|
| 5ae248d6 | 2 / **2** | 0 / **0** | 0 % / **0 %** | 3.7 / **2.7** | 2 of 2 / **2 of 2** |
| 917b1ddb | 5171 / **4981** | 0 / **0** | 69 % / **7 %** | 55 / **5.9** | 1170 of 1174 / **1170 of 1170** |
| 4945198c | 7218 / **7257** | 0 / **0** | 72 % / **8 %** | 98 / **8.1** | 1916 of 1920 / **1916 of 1916** |
| 58e9c396 | 6298 / **5178** | 0 / **0** | 81 % / **8 %** | 37 / **8.1** | 80 of 255 / **254 of 254** |
| 38f31a6f | 6765 / **7105** | 0 / **0** | 64 % / **5 %** | 62 / **7.3** | 834 of 834 / **834 of 834** |
| 413fc1f7 | 8004 / **9276** | 0 / **0** | 63 % / **7 %** | 145 / **9.6** | 879 of 879 / **879 of 879** |
| 2bc5f887 | 10451 / **12421** | 0 / **0** | 65 % / **8 %** | 111 / **12.7** | 20512 of 20512 / **20512 of 20512** |
| 69fd577e | 19408 / **19496** | 0 / **0** | 65 % / **7 %** | 419 / **22.0** | 5669 of 5669 / **5669 of 5669** |
| 289c2cb8 | 32436 / **30041** | 46 / **0** | 74 % / **12 %** | 741 / **36.5** | 188 of 4036 / **4034 of 4034** |
| 9eccab05 | 10770 / **2759** | 25 / **3** | 83 % / **18 %** | 242 / **9.8** | 0 of 46 / **0 of 176** |

A gap is a place that could not be translated. Names that say nothing are locals such as `v12` or `r3`. The last script is the one that needs `--date`; neither result of it is complete.

That project calls its support for v14.7 to v14.9 experimental. For the four v14.7 scripts that both have, the results contain:

| v14.7 script | Lines | Strings and member names of the other result | Actions like the original |
|---|---|---|---|
| 0e656c33 | 3 / **3** | 67 % / **100 %** | 4 of 4 / **4 of 4** |
| 5a2d27ae | 6 / **59** | 32 % / **92 %** | 8 of 8 / **8 of 8** |
| 8c8d13cb | 7 / **278** | 5 % / **100 %** | 1 of 68 / **67 of 67** |
| 9abd83b5 | 26 / **65** | 30 % / **65 %** | 0 of 14 / **8 of 8** |

`node test/bench/compare.js` repeats the comparison.

## How it works

A protected script contains an interpreter and a program for it. Nobody knows in advance what instruction 173 of a given build does, but the interpreter does. So the tool runs the interpreter with the program as a known value and everything else as unknown. Every step that depends only on known values is carried out, every other step is written down. What gets written down is the program without the interpreter. This is known as partial evaluation, or the first Futamura projection.

1. `lib/lang` parses the script. One parser covers Lua 5.1 to 5.4, LuaJIT, Luau and CfxLua.
2. `lib/rt` is a Lua runtime in JavaScript whose closures can be inspected. `lib/vm/load.js` uses it to unpack the loader stages up to the closure that starts the program.
3. From v14.6 on, the script does not exist before the protection has checked its host: the answers become the key that decrypts it. `lib/vm/bootstrap.js` therefore runs the original in the mock host of `lib/verify` until the real script is about to start.
4. `lib/vm/pe` evaluates the interpreter loop for every function. It follows self-modifying code, blocks that decrypt each other, and flattened control flow. The result is a control flow graph of ordinary operations.
5. `lib/dec` turns the graphs into structured source: loops, conditions, expressions, locals, method calls, table constructors. Then it removes the anti-tamper code and chooses names from the way values are used.
6. `lib/lang/printer.js` prints the source in the dialect of the host.

[DESIGN.md](DESIGN.md) describes the intermediate representation and the evaluator. [docs/luraph-versions.md](docs/luraph-versions.md) describes how the protection is built and how it changed from v1 to v15.2.

## Limits

- Names of local variables and comments are not stored in a protected script. The names in the output are guesses.
- Functions encrypted with a key that only exists at run time (`LPH_ENCFUNC` with a key from a server or from the user) stay encrypted. The output shows them as `LPH_ENCFUNC(key, "<N encrypted bytes>")`.
- Some scripts decrypt themselves with a key that depends on the date or on the answer of a server. For the date there is `--date`. A request is never sent: the head of the output shows which one the script would have made.
- Some authors check the line numbers of their own code, or that it is still protected. The recovered script contains these checks, and they stop it until you take them out.
- Large scripts need time and memory. The largest samples (v14.9, 2.4 MB) took up to 3.5 minutes and between 3 and 5 GB.
- The mock host is not a game. A script that waits for a server, a key or a certain player stops there, so `--verify` only compares what the script does up to that point.

## Tests

```
npm test
```

The tests generate their own protected scripts. `test/vmgen` compiles known sources for a randomised interpreter in the style of the protector, so the expected behaviour of every result is known. With `DEOBF_DATA` pointing to a directory with real samples, `node test/bench/suite.js` prints the numbers above and `node test/bench/gate.js` compares a selection of them with the best results so far.

## What this is for

Recovering your own scripts after the source was lost, checking what a protected script does before you run it on your server or in your game, and research. Protected scripts belong to their authors. Do not use this tool to republish other people's work.

## Credits

- [Deobfuscator-Luraph-V15](https://github.com/caomod2077/Deobfuscator-Luraph-V15) (MIT) published how Roblox computes `Path2D` curves in single precision, and the generator behind `Random`. Both are needed to follow the checks of the protection. `lib/vm/engine.js` is an independent implementation.
- The samples were collected by [terrorlua](https://github.com/terrorlua/obfuscator-samples).
- Written with the help of [Claude](https://claude.com/claude-code).

This project is not affiliated with Luraph.

## Licence

[MIT](LICENSE)

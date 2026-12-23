# Design

This document explains how the tool works and what its parts expect from each other. It is for people who want to change it. [docs/luraph-versions.md](docs/luraph-versions.md) describes the other side: how protected scripts are built.

- Input: one script protected with Luraph, for any host (Roblox, FiveM, LuaJIT, plain Lua).
- Output: readable source of the original script, without the VM, the encrypted constants and the anti-tamper code.
- Plain Node.js, no npm dependencies, no native code, no settings per build.

## The idea

Every protected script brings its own interpreter: other opcode numbers, other handlers, other operand layouts, other tables. A tool that knows opcodes has to be adapted to each of them. This one knows none. It takes the interpreter that comes with the script and evaluates it with the bytecode as a known value and everything else as unknown. Each step that depends only on known values is carried out. Each step that depends on something unknown is written down. The interpreter disappears that way, because all it does is look at the bytecode, and what was written down is the program. The technique is called partial evaluation, and applying it to an interpreter and a program is the first Futamura projection.

The result is a control flow graph with ordinary Lua operations on registers. From there on the work is that of a decompiler.

    file -> parts -> parser -> run the loader -> main closure of the program    lib/vm/source.js, parts.js, load.js, bootstrap.js, lib/lang, lib/rt
         -> partial evaluation -> Program IR                                    lib/vm/pe (v13 and later), lib/vm/records (v1 to v12), lib/vm/lift.js
         -> variables, loops, expressions, statements                           lib/dec
         -> without protection, readable, with names                            lib/dec/cleanup.js, idioms.js, names.js
         -> source text                                                         lib/lang/printer.js
         -> a last look: can the host load it, is it free of the interpreter?   lib/check.js
         -> optional: run the original and the result, compare                  lib/verify

`lib/pipeline.js` calls these steps in this order. `lib/cli` is the command line around it.

## Directories

| Path | Content |
|---|---|
| `lib/lang` | One parser for Lua 5.1 to 5.4, LuaJIT, Luau and CfxLua. The list of node types is in the header of `parser.js`. `dialects.js` knows which syntax a dialect does not have. `printer.js`, with `expressions.js`, `literals.js` and `paragraphs.js`, writes an AST in the dialect of the host, and everything it prints parses back to the same tree. |
| `lib/rt` | Lua runtime. An AST becomes JavaScript closures whose captured variables can be read from outside (`closure.node`, `closure.scope()`). `profiles.js` lists the hosts it can play. |
| `lib/vm` | From the file to the Program IR: loader, bootstrap, the two evaluators, functions that were never virtualised, model of the engine values. |
| `lib/ir` | Definition of the Program IR with a validator and JSON, and an interpreter for tests. |
| `lib/dec` | Decompiler, clean-up, readable shapes, names. |
| `lib/verify` | Mock hosts, recording of what a script does, comparison of two runs. |
| `lib/cli` | Arguments, a process per script (V8 ends the whole process when a heap is full), console output, report. [docs/command-line.md](docs/command-line.md) describes it for users. |
| `test` | Tests that need nothing from outside. `test/vmgen` generates protected scripts. |
| `test/bench` | Measurements on real samples, see "Checking the results". |
| `dev` | Tools to look into a single sample: `dump.js` (residual graphs, IR as JSON), `code.js` (working form of the decompiler), `fuzz.js` (IR against text). |

## Loading

`lib/vm/source.js` reads the file. If nothing can be done with it, the message says why in one sentence: cut off, compiled, made by another protector. A file that was only damaged on its way is repaired by `lib/vm/damage.js`: no host could load it, but nothing of the script is missing. The result says what was wrong. Luraph writes scripts for Lua 5.1 with a backslash in front of any letter, also in front of `x`, `u` and `z`, which begin an escape everywhere else; they are read as Lua 5.1 reads them.

`lib/vm/origin.js` decides whether a script is Luraph's at all. The header does not count. What counts is a string constant with the marker of the encrypted program, in the file or in a stage that it unpacks. Without it the script is refused, even if the evaluator could work with its interpreter, and as a rule before anything of it runs. The names of other protectors are only there for the message.

`lib/vm/parts.js` splits a file into its parts. Usually there is one. Some files contain several protected programs, or ordinary statements beside the program. Every part is loaded and evaluated on its own, and the result is one script again.

`lib/vm/load.js` runs the script in our own runtime the way its host would: unpacking stages, the deserialiser, checks of the host, the maker of closures. It recognises an interpreter by its dispatch loop, never by names. The run stops when the first closure of an interpreter is called with the arguments of the script. That closure is the program, a wrapper that starts it (`wrapper.js`), or a prologue in front of it. Nothing of the program itself is executed. Globals that the loader has set by then are kept, because a program can ask for them: `globalsSet()` writes the assignments down, and the result begins with those whose name occurs in the program.

The host is not known in advance. The loader tries those whose grammar fits. Later, `lib/vm/hosts.js` looks at the names the program reads and corrects the choice.

From v14.6 on the program may not exist before the script has checked its host, because the answers become the decryption key. No analysis can replace those answers. `lib/vm/bootstrap.js` therefore runs the original in the mock host of `lib/verify` until the program is about to start. Then it moves everything the program can reach over to the runtime of the loader. How it recognises the program: the script is started with an argument nobody else has, and the program is the function of the VM that receives it and whose code did not exist when the prologue began. If the program is not reached, the report says why, and whether the prologue read the date or asked the network. `--date` sets the clock.

A script without any interpreter gets formatted and nothing else.

## Partial evaluation

`lib/vm/pe` contains the evaluator. Its input is the closure of the interpreter that stands for a function, with the values it has captured. Its output is the residual graph of that function. `world.js` holds what the functions of a program know about each other.

`compile.js` turns the source of the interpreter into closures that work on abstract values (`values.js`). `machine.js` runs them. A value is known (a number, a string, a table of the VM), partly known, or unknown. An unknown value is an expression of the program, for example `R[3] + 1`. Operations on known values are carried out. Operations on unknown ones become statements of the graph.

`explore.js` builds the graph.

- A *node* is one instruction: the dispatch loop at a `pc`, together with the code that is there and what is known when it starts (`state.js`).
- When the interpreter branches on an unknown value, the node forks and both arms are followed.
- When paths meet at the same instruction, their states are joined. What they disagree on is forgotten.
- Sometimes a forgotten value turns out to steer the interpreter, for example the state register of flattened code. The value is then marked as *needed* at that instruction and on every way to it. From then on paths that differ in it stay apart. This is how the dispatchers of flattened bytecode disappear without a rule for them.
- The opposite danger are the counters of the program's own loops, which would unroll the loop. A number that is computed from its own earlier value is given up after one round, unless the interpreter cannot go on without it.
- Code that changes itself: the tables and buffers of the VM have *versions*, which form a tree. Each node remembers the version it runs in, so two paths can see different code at the same place. The same instruction number with different code gives different nodes.
- Where code is decrypted with keys, an impossible operation, such as arithmetic on nil, is the sign of a path that does not exist: a wrong key gives garbage. Everywhere else it is an error the script raises on purpose, so it stays in the program and nothing behind it runs.
- `merge.js`: when a function is explored, a variant of an instruction that only knows more than another one is replaced by that one. `text = ""` in front of a loop would otherwise give the loop a first round of its own. Only what the code behind the other one made use of counts: a constant that went into it, a register it reads, a decision that depends on what is known about a value. Whoever decides something that way sets `Machine.decided`.

Values:

- Opaque arithmetic, such as `k*x + k*~x`: every unknown number carries 32 random samples. An expression that has the same value for all of them is that constant, if the samples show what its operands can be: most of them differ, or each of a few values comes again and again. Otherwise the agreement says nothing: `countrz(x)` is 0 for half of all numbers and seldom more than 3, and what is computed from it is often the same by chance.
- Values of the script are calculated with the operators of its host, never with those of JavaScript, because Lua 5.3 and FiveM have integers. The interpreter itself often uses floats as positions: `plainKey` makes `t[3.0]` the same as `t[3]`, and `isNumber` says whether a number is known.
- `open.js`: lists of unknown length, as in `f(a, g())`. The interpreter copies them in loops, and the loop body is run once for all values.
- `places.js`: every value is computed once. If two places hold it, it gets a variable.
- `host.js`, `objects.js`, `hostvalues.js` and `../engine.js`: built-in functions, and the values of the game engine that opaque constants are made of, with the rounding of the engine.
- `facts.js`: what a condition says about an unknown value. Behind `if math.abs(x) < 2^53` some opaque conditions can be decided.
- `liveness.js`: which variables of the interpreter are read later. The others are no part of the state.

Some things need more than one function at a time:

- `keys.js`: code that is decrypted with a number from outside. The number is what a captured variable holds when the closure is made, what the first call passes, or what a called function returns. The function is evaluated again when the number is known. The same is done for numbers that the program only compares with a large constant, because such a test can choose between two keys. It has to show that it did: a gap that is gone counts only when the instructions there are others now. The author has such tests as well, and their other arm must not get lost.
- `constants.js`: captured variables that hold the same large number all the time. They only choose between the real code and a fake.
- `truths.js`: captured variables that are never nil or false. A function that has gaps without this answer is evaluated again with it, and everybody who shares such a variable has to keep the promise in the end.
- `concrete.js`: functions of the protection that only hide a constant (`LPH_ENCSTR`, `LPH_ENCNUM`) are run for real, and the result takes their place. Key variables they set on the way are set by the caller then.
- `sealed.js`: functions encrypted with a key that only exists at run time stay calls of `LPH_ENCFUNC`.
- `calls.js`: helper functions of the interpreter run in place, and function literals of the interpreter become closures of the program.

When the evaluator cannot go on, the block ends with `unknown` and the reason. Such a function counts as incomplete, and the output shows an `error("devirtualizer: ...")` at that place. Nothing is guessed and nothing is left out silently.

### Interpreters of v1 to v12

These versions run the bytecode of Lua 5.1 with other opcode numbers. There are no opaque constants, no flattening and no code that changes itself, so `lib/vm/records` needs only one state per instruction. That keeps the loops and constants of the author as they were.

- `shape.js` recognises them: instructions are records, and a jump adds to the position (`pc = pc + sBx`). Versions from v13 on can use records as well but jump to absolute positions (`pc = ins[7]`). The choice is made before anything runs, because running a script for the wrong evaluator would change it. If this evaluator leaves a gap, the general one tries the script too, and the result with more complete functions is taken.
- `function.js`: what a VM function does before its dispatch loop runs for real, twice, with 24 and with 27 marked arguments. Whatever differs between the two runs depends on the arguments. v1 to v3 have the loop in the VM function itself, so `separate.js` moves it into a function of its own before the script starts.
- `machine.js` executes the source of the interpreter on what is known. Closing a captured register works without knowing how a version does it: the interpreter's own loop runs on a model with one cell per captured register, and those whose cell was replaced are closed. Whether globals come through a proxy that also reads decoy names is found out by an experiment: a global that is set for a moment has to be visible through it.

### Functions outside of the VM

Functions the author kept out of the VM (`LPH_NO_VIRTUALIZE`) stand as ordinary Lua functions in the source of the interpreter. `native.js` keeps their syntax tree and replaces the accesses to the interpreter's cells by upvalues. One that walks through a list in an endless loop (`local v = list[i] i = i + 1`) begins like an interpreter; the table the loop reads tells them apart: the code of an interpreter is a table of its own, the list a variable of the program. In v15 Luraph's compiler has worked on them, too: `helpers.js` finds out what the helper functions they call do, by looking at their source and trying them, and `native-simplify.js` undoes that work.

### From the graph to the IR

`lift.js` exports the graph as Program IR and lets others work on it:

- `registers.js` uses the order in which registers are reused to find out which values had a variable in the source.
- `constants.js` brings back variables that only hold a constant, `local MIN_LEVEL = 2300`, when a closure captures them.
- `simplify.js` joins blocks and drops assignments nobody reads.
- `pe/macros.js` finds helpers of the VM that stand for a macro. A call of one that stays in the program gets the name of the macro.
- `unwrap.js` removes the function of the protector that only starts the script.

## Program IR

This is the contract between `lib/vm`, `lib/dec`, `lib/ir` and `lib/verify`. `lib/ir/ir.js` checks it.

    Program = { main: fnId, fns: { [fnId]: Fn }, target, notes: [string] }
    Fn    = { id, parent, nparams, vararg, nups, entry: blockId, blocks: { [id]: Block }, complete: bool, failures: [{ block, msg }], kind: 'user' | 'protection' | 'unknown', tree? }
    Block = { id, stmts: [Stmt], term: Term, pc }

Every id is a plain string or number. The whole program can be written as JSON; shared constants are written by value.

Expressions, by their field `t`:

| `t` | Meaning |
|---|---|
| `nil` `true` `false` `num{v, fl?, i64?}` `str{v}` | Constants. Strings are byte strings: one character is one byte. `fl` marks the float 1.0 of a host with integers, `i64` holds the digits of an integer beyond 2^53. |
| `reg{i}` | register of the VM; reads nil before it is assigned |
| `var{n}` | temporary of the evaluator |
| `up{i,off}` | upvalue `i` of this function; `off` is 0 except for ranges |
| `param{i}` | argument `i`, fixed or extra, counted from 1 |
| `va{from}` | all arguments from `from` on (multi value) |
| `res{id,i}` | result `i` of the call statement `id` |
| `mres{id}` | all its results (multi value, only at the end of a list) |
| `tailidx{tail,i}` `taillen{tail}` | value `i` and length of a multi value |
| `global{v}` | global name; may have dots (`bit32.band`) or be `getfenv()` |
| `index{o,k}` `bin{op,l,r}` `un{op,e}` | as in Lua |
| `call{f,a}` | inside `mcall` and `call`; anywhere else a constant of the host such as `Vector3.new(0, 1, 0)` |
| `table{it:[{k,v}], packed?}` | table constructor; `k` is null for list items. `packed`: a list of arguments or results that the VM made for itself, with their number in `n` |
| `closure{fn,ups}` | `ups` is a list of `{kind:'reg',r}` (captures the register's cell by reference), `{kind:'up',i}` (passes an upvalue on) and `{kind:'val',e}` (copies a value) |
| `ifexp{c,a,b}` | `c ? a : b` |

Statements:

| Statement | Meaning |
|---|---|
| `set{d,e}` | `d` is a `reg`, `var`, `up` or `global` |
| `mcall{id,e}` | evaluates the call `e`; its results are read with `res` and `mres` |
| `call{e}` | the same without results |
| `setidx{o,k,v}` | `o[k] = v` |
| `setlist{o,start,vals,tail}` | list items from `start` on; only table constructors store whole lists |
| `close{i}` | register `i` gets a fresh cell; closures made before keep the old one, so every round of a loop has its own variable |
| `closeall` | the same for all registers |
| `geninit{d,a}` `gennext{d,id}` | generic `for`: driver `d` starts with `a`; next round, results as `res{id,i}`, and the loop ends when the first one is nil |

A `set` can carry marks from `lib/vm/registers.js`:

- `named`: the source had a local variable for this value although it is used once.
- `unused`: the source had a local variable nobody reads.
- `owner`: assignments with the same number belong to one variable of the source.

Up to v14.9 registers are handed out like a stack, so their order says something. From v15.0 on it does not, and only unused functions are marked.

Terminators are `goto{to}`, `if{c,a,b}` whose arms are nested `{stmts,term}`, `return{e}` and `unknown{msg}`. An `if` can carry `near: 'a' | 'b'`: that arm goes on with the next instruction of the bytecode, the other one is jumped to. Compilers put the `then` part there, the body of a `while`, the next operand of `and` and `or`, or the code behind `until`, so it tells how the source was written. It survives shuffled and flattened code. From v15.0 on the code behind a condition is in no order, so these programs have no `near`. With `exact` the test itself is that of the source as well: `not (a < b)` was written like that and is not `a >= b`, which gives another result for NaN. Only v1 to v12 have it.

Statements run in order. An expression reads registers at the time when its statement runs.

A function that was kept out of the VM has `tree` instead of blocks, and `entry` is null: `{ params, va, body, vars, writes, compiled? }`, with nodes as in `lib/lang/parser.js` but without positions. A variable is an index into `vars`, `up{i}` is an upvalue, and `writes` lists the upvalues the function assigns. `compiled` means that Luraph's compiler has worked on it, so its variables are registers and not variables of the author.

## Decompiler

`lib/dec/index.js` handles one function after the other, from the outside in, because what a closure can assume about its upvalues depends on the function around it.

1. `lower.js` turns registers, temporaries and results into variables of a graph (`code.js`). Every pass keeps this graph executable, so passes can run in any order and more than once.
2. `optimise.js` lists the passes on the graph: merge blocks the evaluator visited several times (`copies.js`), separate the lifetimes of a register (`webs.js`), propagate copies (`propagate.js`), remove what is left of dispatchers (`thread.js`), find `for` loops (`loops.js`, `iterators.js`), put expressions back together (`rebuild.js`), turn branches into `and` and `or` (`logic.js`, `retest.js`).
3. `structure.js` turns the graph into statements along its dominator tree. `locals.js` places the declarations, and `polish.js` writes `while`, `repeat` and `elseif` where they fit.

A value is only moved to another place if nobody can notice. Code that may call something or raise an error never passes other such code. Variables that no scope of Lua can express, because the VM closes and reuses registers more freely, become tables with one field (`captures.js`).

Three steps on the AST follow:

- `cleanup.js` removes what the protection added: the anti-tamper code, macro definitions, keys that travel with calls (`cleanup/keys.js`), and code without effect. It writes `LPH_CRASH()` for the code that macro leaves (`cleanup/crash.js`), and runs decoders that the author wrote for his own strings (`cleanup/decoders.js`), also those that fill a table in which the program looks its strings up (`cleanup/lookups.js`). It recognises things by their structure, and removes something only if the script cannot notice.
- `idioms.js` turns correct code into code that a person would write: guards instead of deep nesting, `elseif`, method calls, table constructors, variables that are declared where they are needed.
- `names.js` chooses names from the way values are used. `lib/dec/naming` has rules for the Roblox API, FiveM, Counter-Strike and other hosts. A name never hides another variable, a global or a keyword that is needed, so a bad guess can mislead a reader but does not change the program.

A bug in one of these passes must not cost the user the whole script. A function the evaluator or the decompiler fails on becomes a gap. The three steps on the AST consist of smaller ones that keep the program as it is, so `steps.js` leaves out the one that failed, for the function it failed on, and starts again from the tree as it was. The report calls such a result incomplete and names the error. Only `lib/pipeline.js` asks for this, with `onError`; tests that call a pass themselves get the exception.

## Mock hosts

`lib/verify` runs scripts, protected or not, and records what they do. The bootstrap uses it to get past a prologue, `--verify` and the tests to compare two scripts.

- `exec.js` and `codegen.js` run Lua with the limits of the real Luau VM. A thread can suspend anywhere, and errors have line numbers. The checks of v15 look at all of that. `isolate.js` gives each run a process with a stack of its own.
- `host.js` is the part all hosts share: a scheduler in virtual time and the list of events. `hosts.js` makes one by name.
- `roblox/` models the Roblox engine: instances, types, the layout of GUI objects, and functions of script executors.
- `generic.js` is the host for FiveM, LuaJIT and plain Lua. Threads, waiting, events and modules are modelled. Everything else is made up from the way it is reached and recorded (`invented.js`, `unknown.js`), so two scripts that do the same see the same world.
- Several *worlds* give different answers to what a host can only guess, so that more branches run. `source.js` and `hints.js` take values from what the script compares things with.
- `start.js` finds the beginning of the program in the original, because loader and prologue are not part of its behaviour.
- Scripts look at their own form as well: the line a call is in, names of functions, tracebacks. Under the VM these are those of the interpreter. In a comparison the recovered script finds all its code in one line, and both sides get the same names and tracebacks if the script asks for them, because authors test the lines and make checksums of the rest. The protection of v14.9 and later looks at names and tracebacks itself while the program runs, so its other scripts see the real ones.
- `trace.js` runs a script and returns its events. `diff.js` compares two such lists, and `compare.js` does both.

The mock host has no access to files, processes or the network.

## Checking the results

- `deob.js --verify` and `lib/verify/run.js --diff` run the original and the result in the same mock host. They compare all calls, assignments, output and errors, and say where two runs differ first.
- `dev/fuzz.js` compares the IR of single functions with their final text in many invented worlds. This also reaches code that a normal run does not. With `--script` it compares the original with the IR.
- `test/vmgen` compiles known sources and protects them with a randomised interpreter in the style of v1 to v12, v14 or v15. `test/recover.test.js` recovers them and compares their behaviour with that of the source.

`npm test` runs all tests. They need no samples. For measurements on real scripts set `DEOBF_DATA` to a directory with one subdirectory per set, for example `samples/v14.7/*.lua` and `samples/fivem/*.lua`; scripts directly in it form the set `samples`:

    node test/bench/suite.js       one line per script and a table: complete, partial, failed, gaps, time
    node test/bench/gate.js        a selection, compared with the best results so far
    node test/bench/behaviour.js   original and result in the mock host, for many scripts
    node test/bench/names.js       unprotected scripts: how close do the guessed names come to those of the author?
    node test/bench/score.js       what is ugly in an output
    node test/bench/compare.js     side by side with the results of another tool

## Rules for changes

- Never test for the name of a sample, a version number or a constant of one build. If something is special, find out what is special about its structure.
- Protected scripts are untrusted. Only our runtime runs them, without access to files or to the network. Never open addresses found in them.
- When something cannot be recovered, say so in the output and in the report. A wrong statement is worse than an honest gap.
- Variables can be made from themselves, also in a circle: `code = decode(code)` in a loop, or `next = list[2]` and `list = { next() }`. Code that goes from a variable to its values has to notice where it has been before, and a question asked on the way there has to know about it as well.
- A fix for one script often breaks another one. Run the tests and, if you have samples, the gate.
- Do not commit samples or recovered scripts. They belong to their authors. Tests that need samples skip that part when `DEOBF_DATA` is not set; small scripts written for a test stand in the test itself.
- No dependencies. Plain CommonJS, normal line lengths, comments that say why.
- Facts and algorithms taken from other projects are credited where they are used.

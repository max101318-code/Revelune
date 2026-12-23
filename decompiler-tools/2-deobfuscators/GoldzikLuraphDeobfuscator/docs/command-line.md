# Command line

```
node deob.js <file|directory>... [options]
```

This page describes the options, where results go, what the messages mean, and the format of the report. `node deob.js --help` prints a short version.

## Options

| Option | Meaning |
|---|---|
| `-o`, `--out <path>` | where the result goes: a file for one script, otherwise a directory. Default: `<name>.deob.lua` beside the script |
| `-j`, `--jobs <n>` | scripts processed at the same time. Default: two thirds of the processor cores; fewer while the scripts need more memory than there is |
| `-t`, `--timeout <s>` | time limit per script in seconds. Default: 300 |
| `--dialect <name>` | syntax of the output: `auto`, `luau`, `lua51`, `lua52`, `lua53`, `lua54`, `luajit` or `cfx`. Default: `auto`, the one of the script's host |
| `--keep-protection` | leave Luraph's anti-tamper code in the output |
| `--no-rename` | keep `v1`, `v2`, ... instead of names guessed from the way values are used |
| `--verify` | run the script and the result in a mock host and compare what they do. Takes up to two minutes per script |
| `--date <day>` | the date the mock host gives a script whose key depends on it, such as the day it was protected (`YYYY-MM-DD`). Default: 2025-01-01 |
| `--report <file>` | write details about every script as JSON, see below |
| `-q`, `--quiet` | only print what went wrong |
| `-v`, `--version` | version of this tool |
| `-h`, `--help` | the short version of this table |

## Input and output

- A file is read whatever its name is. Directories are searched for `.lua`, `.luau` and `.txt` files, including subdirectories. `*` and `?` work in the last part of a path on every system.
- Without `--out` the result is written beside the script as `<name>.deob.lua`. Such files are skipped when a directory is searched.
- With one script, `--out` is the file to write. With an existing directory, a path that ends in `/`, several scripts or a directory as input, it is a directory; the tree of the input is kept below it.
- Two scripts never share a result: `a.lua` and `a.txt` become `a.lua` and `a-2.lua`. A script is never overwritten.
- Strings in Lua are bytes. The result contains the same bytes as the script did, so text in UTF-8 stays readable, and other encodings are not converted.

## Several scripts

Scripts are processed at the same time, as many as `--jobs` says, but never more than fit into the free memory: a script of 200 KB needs up to 0.8 GB, one of 1.5 MB up to 3.6 GB. The largest ones are done first, so the messages do not appear in the order of the input; the report keeps it. With `--jobs 1` everything happens in that order.

## Messages

One line per script is written to the standard output:

| Label | Meaning |
|---|---|
| `ok` | every function was recovered |
| `no VM` | the script was packed by Luraph, but its code was not virtualised; it was only unpacked and formatted |
| `incomplete` | some functions have gaps. The rest of the script is there; a gap is marked with `error("devirtualizer: ...")` at its place |
| `different` | only with `--verify`: every function was recovered, but the result does not do the same as the script |
| `FAILED` | there is no result, the line says why: the file is damaged, or it is not protected with Luraph. For about 15 other protectors the line also names the one that was used |

On a terminal, a status line shows what is being done with the scripts in work. It goes to the standard error output and does not appear in a file or pipe.

| Exit code | Meaning |
|---|---|
| 0 | everything was recovered completely, and with `--verify` nothing behaved differently |
| 1 | at least one script failed, has gaps or behaves differently |
| 2 | wrong usage, or a file could not be read or written |

`--verify` runs the script and the result in the same mock host and compares calls, assignments and printed text; what the loader and the protection of the script do is left out. Every script runs twice, with different answers for what the host can only guess, and up to 25 seconds each. Such a run only covers the code it reaches: `same` is no proof. The verdict is added to the line of the script; when the two differ, a comment at the head of the result says so as well.

`--date <day>` sets the date of the mock host's clock (default 2025-01-01). Some scripts mix the date into the key of their program, so that they
only work for a few days after their protection; when such a script stops before its program, `unreached` in the report says so and names the
date it was given. `--verify` compares on the same day. Others take part of their key from a web request, which is never made here: `unreached`
names the request.

## Report

`--report <file>` writes a JSON array with one object per script, in the order of the input.

| Field | Content |
|---|---|
| `input`, `output` | paths; `output` is `null` when nothing was written |
| `state` | `ok`, `plain` (no VM), `incomplete` or `failed` |
| `error` | the message, or `null` |
| `stack` | only for internal errors, also those that cost only a part of the result: where it happened. Please add it to a bug report |
| `attempts` | only when the script could not be started: what went wrong on each host that was tried |
| `version` | version in the header of the script, or `null` |
| `profile` | host the script was made for: `roblox`, `fivem`, `luajit`, `lua51`, `lua53`, `lua54` |
| `dialect` | syntax of the result |
| `virtualised` | `false` when there was no VM |
| `empty` | `true` when the protected script contains no code at all |
| `corrected` | only when no host can load the script because Luraph left out the parentheses of `("text"):find(...)`: in how many places. They are added before anything else is done, and a comment at the head of the result says so |
| `repaired` | only when the file was damaged on its way, so that no host can load it, and nothing of the script is missing: what was wrong. That can be a header without the line breaks behind it, something that follows the end of the script, or a script inside of a JSON text. The result is made from the script without the damage, and a comment at its head says so |
| `added` | number of statements that somebody put into the loader of the protected script, which load further code from elsewhere. They are in front of the program, behind a comment |
| `functions`, `complete`, `incomplete` | functions of the script, how many of them have no gaps, and how many have some |
| `protection` | functions that belong to the protection and are not counted above |
| `programs` | number of protected programs, when the file holds more than one; the counts above are sums then |
| `failures` | the gaps: `[{ fn, block, msg }]` |
| `unreached` | only when the script starts with a prologue that did not get to the program: why (the error it ended with, what its key may depend on). The result then holds only this reason, at its head; the prologue itself only with `--keep-protection` |
| `conversation` | with `unreached`, when there were any: the requests the prologue made (the mock host answers them, nothing is sent) and the messages it showed, in order; a text of more than 300 characters is cut and has its length behind it. They are at the head of the result as well |
| `problem` | only when something is wrong with the result as a whole: syntax the dialect chosen with `--dialect` does not have, or a step of the clean-up, the simplification or the choice of names that was left out because of an internal error |
| `removed` | what was cut out as anti-tamper code: `[{ what, count, names?, gaps? }]`; `gaps`: functions that had a gap only in an arm that never runs |
| `verify` | only with `--verify`: `{ kind, verdict, differences }`; `kind` is `same`, `different` or `unknown` (nothing could be compared), `differences` holds the first 20 |
| `lines` | lines of the result |
| `ms` | milliseconds per phase and in `total` |
| `cpuMs`, `wallMs` | processor time of the worker thread, and time from start to end |

## As a library

```js
const { deobfuscate } = require('./lib/pipeline');
const { source, report } = deobfuscate('protected.lua', { dialect: 'luau' });
fs.writeFileSync('readable.lua', source, 'latin1'); // one character per byte
```

Large scripts need a deep stack. `lib/cli/worker.js` runs every script in a process of its own, in a thread with a stack of 256 MB, so that a script for which the memory is not enough does not end the others; use its `run()` instead of calling the pipeline directly.

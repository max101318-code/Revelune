# Selective readable-fork integration

The base remains this repository's `luraph-v15-next`, including its runtime,
native tracing, execution context, HTTP transport and source-provenance gates.
The supplied `Luraph-v15.2-Deobfuscator-readable.zip` has SHA-256
`5a7162d3e110ed4d8748159df55d6f2221d680070ab3a8d30081347fc2137b0f`.
Upstream copyright is `Copyright (c) 2026 caomod2077`; the existing `LICENSE`
retains the complete MIT copyright and permission notice.

## Static extraction

`core/static_extract.py` adapts the archive's plaintext-closure extraction idea.
It follows a literal entry to a known three-level prototype and retains the
original call, arguments, closure scopes, preambles, helper functions and all
non-function initializers. Only unreachable function-valued members are removed.
Dynamic dispatch, escaping or reassigned self references, mutation, duplicate
keys, environment introspection, nested loaders and reachable VM dispatchers
reject the stage. The rendered AST must match the pruned AST on re-parsing.
It never selects a prototype by size or invents module-slot bindings.

The stage has a five-second budget and only extracts the actual top-level
source. A decoded module is never promoted to the script entry: that would
discard its loader's side effects and return-value handling. The stage is
disabled for live HTTP sessions. Unsupported inputs keep the original VM path.
Successful extraction preserves a behavior trace and records input/output
hashes with `equivalence_verified: false`. It is an unverified static candidate.
Use `--no-static` or `DEOB_NO_STATIC=1` to disable it.

## Bounded lift selection

The primary pipeline acquires constants once using a working copy of the dump;
the initial raw capture is preserved. Up to two concurrent offline
Python lifts then use different hash seeds against the same immutable dump.
That snapshot includes raw tables, prototype captures and constant overrides
acquired live by the full lift that produced the primary output. Symbolic
table or buffer mutations are not serialized as runtime observations.
These candidates do not create runtime harnesses, replay payloads, request
constants, receive the session configuration, or inherit unrelated secrets.
Live HTTP captures use an offline primary lift of the existing capture and
never start the replaying constant-acquisition pipeline. Fast mode retains
that one offline lift.
The stage shares the driver's remaining deadline. Windows Job Objects bound
the primary process tree to 1024 MiB and each alternative to 768 MiB; on POSIX
the corresponding address-space limits are inherited by child processes.

Candidates require a successful process exit, valid Luau syntax, matching
output/capture hashes, explicit root identities and prototype coverage.
A replacement must retain all baseline prototype identities and functions,
keep the same roots, and not increase unresolved diagnostics, blocks, constants
or structuring fallbacks. Ties retain the primary result. A failed or partial
process cannot win using a leftover output file. Selection evidence is written
to `.lift-selection.json`; debug jobs retain individual outputs and logs.
Syntax and coverage checks do not prove semantic equivalence.

Use `--fast` or `DEOB_FAST=1` for the primary lift alone.
`DEOB_PY_CANDIDATES=python:1,python:2` selects seeds (at most three alternatives).
Only the configured Python interpreter is used; supplied PyPy/Linux binaries
are not imported. The archive's heuristic root guessing, global regex renaming,
error deletion, nil-to-zero substitution and loop deletion are not enabled.
The existing captured `root_callee`/`DEVIRT_ROOT` root selection is preserved.

## Targeted core changes

A missing individual constant no longer disables a working fetcher. A genuine
transport exception still does. Invalid identifier names render as quoted
environment lookups, retaining the exact name rather than emitting invalid Lua.
The deep-recursion worker restores the default thread stack before starting
its work, so parser pipe-reader threads do not each reserve a 256 MiB stack.
Runtime files and the real Potassium transport are unchanged by this merge.

Run `npm run test:luraph-merge` from the repository root. These tests use small
synthetic Lua fixtures and the existing local Luau runtime/parser; they make no
external HTTP requests and do not run the protected payload or archive binaries.

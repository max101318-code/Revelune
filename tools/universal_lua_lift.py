#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored Universal Lua Decompiler (added 2026-12-06, p708).

Upstream (ollieegg/luadecompiler, MIT, pinned 4be076ce) is a Python 3 source-level
deobfuscator. Its Path A (core/decompiler_engine.decompile_file on a text input) is
fully offline: it decodes 16-byte rolling-XOR string tables, inlines string.char
cascades, folds unluac register spills, resolves _ENV identifiers and strips
anti-decompiler opaque predicates. It never executes the input and makes no network
calls. Its bytecode tiers call shipped bin/unluac_rs.exe + bin/unluac_patched.jar;
this wrapper deliberately uses only the source path, so no external runtime is needed.

What this wrapper adds, as for the other opt-in lifts in this tree:
  * the status line every later step reads (`-- Devirtualization status: <TOKEN>`);
  * a refusal for empty, unchanged or missing candidates, so rc=0 with no real
    change cannot be sold as a lift;
  * scrubbing of absolute paths upstream may print, so none land in the delivery.

usage: python universal_lua_lift.py <input> <output>

Exit codes:
  0  the engine wrote a changed candidate; <output> = our header + engine bytes
  2  the engine refused or errored (nonzero rc or no file) - <output> is NOT created
  3  the engine exited 0 but wrote nothing or an unchanged candidate - NOT created

Standard library only.
"""

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE_DIR = (HERE.parent / "decompiler-tools" / "2-deobfuscators"
              / "UniversalLuaDeobfuscator")
CLI = ENGINE_DIR / "decompile.py"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
TIMEOUT_S = 120

ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")


def as_text(raw) -> str:
    if isinstance(raw, bytes):
        return raw.decode("utf-8", errors="replace")
    return raw or ""


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: universal_lua_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    if not src.is_file() or not CLI.is_file():
        sys.stderr.write("input or engine not found\n")
        return 2

    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    with tempfile.TemporaryDirectory(prefix="universal-lua-") as tmp:
        target = Path(tmp) / "restored.lua"
        cmd = [sys.executable, str(CLI), str(src), "-o", str(target)]
        try:
            run = subprocess.run(cmd, cwd=str(ENGINE_DIR), env=env, capture_output=True,
                                 timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            sys.stderr.write("engine timed out\n")
            return 2
        if run.returncode != 0 or not target.is_file():
            tail = scrub(as_text(run.stderr) or as_text(run.stdout))[-600:]
            sys.stderr.write((tail.strip() or "engine refused the input") + "\n")
            return 2
        body = target.read_bytes()
        if not body.strip():
            sys.stderr.write("engine wrote an empty candidate\n")
            return 3
        try:
            original = src.read_bytes()
        except OSError:
            original = b""
        # Normalise line endings before comparing: upstream rewrites a plain file with
        # CRLF, which looks like a change but is not a lift. Only a real content change
        # (e.g. a decoded XOR string table) may be sold as success.
        norm = lambda b: b.strip().replace(b"\r\n", b"\n")
        if norm(body) == norm(original):
            sys.stderr.write("engine returned the input unchanged (line endings aside)\n")
            return 3
        out.write_bytes(STATUS_LINE.encode("utf-8") + b"\n" + body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

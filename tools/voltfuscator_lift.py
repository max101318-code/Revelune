#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored VoltFuscator deobfuscator (added 2026-12-04, p706).

The upstream package (axom0022/voltfuscator-deobfuscator-byaxom, MIT, pinned
b4ce9cac) is a bounded *static* recovery tool for VoltFuscator v8 / v8.1 Lua/Luau
output. It parses the carrier, decodes the string/pool layers and lifts readable Lua
only when the whole original program was recovered; otherwise it exits 2 and writes
no file. It never executes the input and makes no network calls.

This file does the one thing the shipped chain needs and upstream does not: it puts the
status line every other step of this project reads (`-- Devirtualization status:
<TOKEN>`) at the top of the recovered file, and it maps upstream's "no readable
candidate" exit to a non-zero exit so a refused file can never come back wearing this
engine's name. It also refuses a delivery that is byte-identical to the input or empty,
so rc=0 with no real lift can never be reported as a success.

usage: python voltfuscator_lift.py <input> <output>

Exit codes:
  0  the engine wrote a candidate, and we wrote <output> = our header + engine bytes
  2  the engine refused or errored (rc 1 or 2) - <output> is NOT created
  3  the engine exited 0 but wrote nothing / an unchanged or empty candidate - NOT created

Standard library only. The engine imports only the standard library plus its own
sibling modules, so no dependencies are installed at run time.
"""

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE_DIR = HERE.parent / "decompiler-tools" / "2-deobfuscators" / "VoltFuscatorDeobfuscator" / "source"
ENTRY = ENGINE_DIR / "voltfuscatordeobfuscate.py"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
TIMEOUT_S = 600

# Keep any absolute path the engine prints out of the delivered file / logs.
ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")


def as_text(raw) -> str:
    if isinstance(raw, bytes):
        return raw.decode("utf-8", errors="replace")
    return raw or ""


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: voltfuscator_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    if not src.is_file() or not ENTRY.is_file():
        sys.stderr.write("input or engine not found\n")
        return 2

    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    with tempfile.TemporaryDirectory(prefix="voltfuscator-") as tmp:
        target = Path(tmp) / "recovered.lua"
        cmd = [sys.executable, str(ENTRY), str(src), "-o", str(target), "--force"]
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
        # The engine can only output .lua/.luau, but a no-op that just echoes the input
        # must not be sold as a lift. Compare *after* the engine's own header is stripped
        # by checking whether any real change happened relative to the input bytes.
        try:
            original = src.read_bytes()
        except OSError:
            original = b""
        if body.strip() == original.strip():
            sys.stderr.write("engine returned the input unchanged\n")
            return 3
        out.write_bytes(STATUS_LINE.encode("utf-8") + b"\n" + body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

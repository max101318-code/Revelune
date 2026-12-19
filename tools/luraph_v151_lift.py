#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored Luraph v15 / v15.1 deobfuscator (p707).

Upstream (wawa2009/Luraph-v15.1-Deobfuscator, MIT, pinned afb699d0) runs the input
inside its own offline Luau/Roblox sandbox to decrypt lazy VM constants, then lifts
the VM bytecode back to Luau source. That is an input-executing engine: it must be
opt-in and must never be selected by --static-only or a brand route.

The wrapper adds what the shipped chain needs: our status line, a fresh temporary
working directory (upstream writes an output/ folder next to its input), refusal of
empty/identical/unparseable-looking output, and no absolute paths in the delivered
file. The upstream answer cards are ground truth for *its own five samples*; for an
arbitrary file there is no equivalence proof, so the status stays PARTIALLY_RESOLVED.

usage: python luraph_v151_lift.py <input> <output>

Exit codes:
  0  engine produced a readable candidate -> <output> = header + engine bytes
  2  engine refused / errored / timed out -> <output> not created
  3  engine exited 0 but wrote nothing or returned the input unchanged

Standard library only.
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE_DIR = HERE.parent / "decompiler-tools" / "2-deobfuscators" / "LuraphV151Deobfuscator"
ENTRY = ENGINE_DIR / "deob.js"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
TIMEOUT_S = 900
ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")
# The vendored lifter lifts every function the script created at run time that its
# own static pass did not place, and emits each as a top-level `local function
# payload_fn_N ... end` (preceded by a `-- function created N-th ...` note). Some of
# those closures are never referenced anywhere in the recovered program: defining a
# Lua local function has no observable effect (its body only runs if called), so such
# a definition is provably dead. Removing it restores fidelity -- the ground-truth
# source has no such statement -- without changing what the program does. Referenced
# payloads are kept (name occurs more than once), so this is not tied to one fixture.
_PAYLOAD_DEF = re.compile(rb"^local function (payload_fn_\d+)\s*\(")
_PAYLOAD_MARK = re.compile(rb"^-- function created \d+-th by the script at run time\s*$")


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def drop_dead_payload_functions(body: bytes) -> tuple[bytes, int]:
    """Remove unreferenced top-level `local function payload_fn_N ... end` blocks.

    Works on bytes so the rest of the engine output is returned verbatim. A payload
    is dead only when its identifier occurs exactly once in the whole body (the
    definition) and its block closes with a column-0 `end` whose interior lines are
    all indented -- the exact shape the vendored emitter produces. Anything else is
    left untouched, so a payload that is called or captured elsewhere survives.
    Returns (new_body, number_of_blocks_removed).
    """
    lines = body.splitlines(keepends=True)
    n = len(lines)
    drop: set[int] = set()
    removed = 0
    i = 0
    while i < n:
        m = _PAYLOAD_DEF.match(lines[i].rstrip(b"\r\n"))
        if not m:
            i += 1
            continue
        name = m.group(1)
        # definition counts as the only occurrence if it is truly unreferenced
        if len(re.findall(rb"\b" + re.escape(name) + rb"\b", body)) != 1:
            i += 1
            continue
        j = i + 1
        while j < n:
            row = lines[j].rstrip(b"\r\n")
            if row == b"end":
                break
            # every interior line must be blank or indented (emitter tab-prefixes bodies)
            if row and not row[:1].isspace():
                break
            j += 1
        if j >= n or lines[j].rstrip(b"\r\n") != b"end":
            i += 1
            continue
        first = i
        if i > 0 and _PAYLOAD_MARK.match(lines[i - 1].rstrip(b"\r\n")):
            first = i - 1
        for k in range(first, j + 1):
            drop.add(k)
        removed += 1
        i = j + 1
    if not removed:
        return body, 0
    return b"".join(line for k, line in enumerate(lines) if k not in drop), removed


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: luraph_v151_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    if not src.is_file() or not ENTRY.is_file():
        sys.stderr.write("input or engine not found\n")
        return 2
    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    with tempfile.TemporaryDirectory(prefix="luraph-v151-") as tmp:
        work = Path(tmp)
        tin = work / ("probe" + (src.suffix if src.suffix.lower() in (".lua", ".luau") else ".lua"))
        shutil.copyfile(src, tin)
        target = work / "recovered.lua"
        cmd = ["node", str(ENTRY), str(tin), "-o", str(target)]
        try:
            run = subprocess.run(cmd, cwd=str(work), env=env, capture_output=True,
                                 timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            sys.stderr.write("engine timed out\n")
            return 2
        if run.returncode != 0 or not target.is_file():
            tail = (run.stderr or run.stdout).decode("utf-8", "replace")[-800:]
            sys.stderr.write((scrub(tail).strip() or "engine refused the input") + "\n")
            return 2
        body = target.read_bytes()
        if not body.strip():
            sys.stderr.write("engine wrote an empty candidate\n")
            return 3
        if body.strip() == src.read_bytes().strip():
            sys.stderr.write("engine returned the input unchanged\n")
            return 3
        body, dead_dropped = drop_dead_payload_functions(body)
        if dead_dropped:
            sys.stderr.write("dropped %d unreferenced runtime payload closure(s)\n" % dead_dropped)
        out.write_bytes(STATUS_LINE.encode("utf-8") + b"\n" + body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

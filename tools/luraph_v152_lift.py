#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored Luraph v15 / v15.1 / v15.2 deobfuscator (p713).

Upstream (yooohubyooodev-serverscript/Luraph-v15.2-Deobfuscator, MIT, pinned
194880ce) runs the input inside its own offline Luau/Roblox sandbox to decrypt lazy
VM constants, captures the inner loadstring'd VM chunk, and lifts the VM bytecode
back to Luau source. That is an input-executing engine: it must be opt-in and must
never be selected by --static-only or a brand route.

The wrapper adds what the shipped chain needs: our status line, a fresh temporary
working directory (upstream writes output/ and .chunk/.protos side-cars next to its
input), refusal of empty/unchanged/non-source-looking output, and no absolute
paths in the delivered file. Upstream's own fixture is ground truth for that one
script; for an arbitrary file there is no equivalence proof, so the status stays
PARTIALLY_RESOLVED (unproven_lift).

usage: python luraph_v152_lift.py <input> <output>

Exit codes:
  0  engine produced a readable candidate -> <output> = header + engine bytes
  2  engine refused / errored / timed out (or input not detected as Luraph v15)
  3  engine exited 0 but wrote nothing / returned the input unchanged / not source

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
ENGINE_DIR = HERE.parent / "decompiler-tools" / "2-deobfuscators" / "LuraphV152Deobfuscator"
ENTRY = ENGINE_DIR / "deob.js"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
TIMEOUT_S = 600
ENGINE_TIMEOUT = 240
ENGINE_BUDGET = 120
ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")
SOURCE_HINT = re.compile(r"\b(local|function|return|repeat|end|task\.|game\.)\b")


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def looks_like_source(body: bytes) -> bool:
    head = body[:20000].decode("utf-8", "replace")
    # require a real density of Lua keywords, not just printable bytes (a JSON/vtrace
    # dump is printable too). Upstream's own refusal path writes a behaviour trace;
    # we only accept the lifted source it produced at the -o target.
    hits = len(SOURCE_HINT.findall(head))
    return hits >= 8 and body.count(b"\n") >= 8


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: luraph_v152_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    if not src.is_file() or not ENTRY.is_file():
        sys.stderr.write("input or engine not found\n")
        return 2
    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHON_BIN"] = sys.executable
    with tempfile.TemporaryDirectory(prefix="luraph-v152-") as tmp:
        work = Path(tmp)
        tin = work / ("probe" + (src.suffix if src.suffix.lower() in (".lua", ".luau") else ".lua"))
        shutil.copyfile(src, tin)
        target = work / "recovered.lua"
        cmd = ["node", str(ENTRY), str(tin), "-o", str(target),
               "--timeout", str(ENGINE_TIMEOUT), "--budget", str(ENGINE_BUDGET)]
        try:
            run = subprocess.run(cmd, cwd=str(work), env=env, capture_output=True,
                                 timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            sys.stderr.write("engine timed out\n")
            return 2
        if run.returncode != 0 or not target.is_file():
            tail = (run.stderr or run.stdout).decode("utf-8", "replace")[-1200:]
            sys.stderr.write((scrub(tail).strip() or "engine refused the input") + "\n")
            return 2
        body = target.read_bytes()
        if not body.strip():
            sys.stderr.write("engine wrote an empty candidate\n")
            return 3
        if body.strip() == src.read_bytes().strip():
            sys.stderr.write("engine returned the input unchanged\n")
            return 3
        if not looks_like_source(body):
            sys.stderr.write("engine output is not Lua-like source (refusing trace/dump)\n")
            return 3
        out.write_bytes(STATUS_LINE.encode("utf-8") + b"\n" + scrub(body.decode("utf-8", "replace")).encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

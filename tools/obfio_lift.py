#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored obfuscator.io deobfuscator (added 2026-12-08, p710).

Upstream (memcpython/lua-deobfuscators, obfuscator.io-debofuscator/, MIT, pinned
e4432c20) is a Node.js static deobfuscator for javascript-obfuscator / obfuscator.io
output. It reparses after each transformation pass, folds literals, reassembles
string arrays, recovers the Pro VM and beautifies the result. Its src/ tree was
audited: no eval, no new Function, no child_process and no network call. The engine
never executes its input.

What this wrapper adds, as for the other opt-in lifts in this tree:
  * the status line every later step reads (`-- Devirtualization status: <TOKEN>`);
  * a refusal for empty, unchanged or missing candidates, so rc=0 with no real
    change cannot be sold as a lift;
  * scrubbing of absolute paths upstream may print, so none land in the delivery.

usage: python obfio_lift.py <input> <output>

Exit codes:
  0  the engine wrote a changed candidate; <output> = our header + engine bytes
  2  the engine refused or errored (nonzero rc or no file) - <output> is NOT created
  3  the engine exited 0 but wrote nothing or an unchanged candidate - NOT created

Standard library only.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE_DIR = (HERE.parent / "decompiler-tools" / "2-deobfuscators"
              / "ObfioDeobfuscator")
CLI = HERE / "obfio_report.cjs"
ENGINE_API = ENGINE_DIR / "src" / "index.js"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
KIND_LINE = "-- 這一檔的內容是 JavaScript（obfio_deobf 靜態還原），不是 Lua 原始碼"
TIMEOUT_S = 300
# Upstream's own report on its bundled 68,590 B sample says 2022 transformations; a
# plain readable JS file says 3 (only formatting). Refusing below 10 is what keeps
# "rc=0 but nothing was deobfuscated" from being sold as a lift (leakd_prom lesson).
MIN_CHANGES = 10

ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")


def as_text(raw) -> str:
    if isinstance(raw, bytes):
        return raw.decode("utf-8", errors="replace")
    return raw or ""


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: obfio_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    node = shutil.which("node")
    if not src.is_file() or not CLI.is_file() or not ENGINE_API.is_file() or not node:
        sys.stderr.write("input, engine or node not found\n")
        return 2

    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    with tempfile.TemporaryDirectory(prefix="obfio-deob-") as tmp:
        target = Path(tmp) / "restored.js"
        cmd = [node, str(CLI), str(ENGINE_API), str(src), str(target)]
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
        try:
            report = json.loads(run.stdout.decode("utf-8", errors="replace").strip().splitlines()[-1])
        except (ValueError, IndexError):
            sys.stderr.write("engine gave no readable report\n")
            return 2
        changes = report.get("totalChanges", 0)
        if report.get("parseError") or not isinstance(changes, int) or changes < MIN_CHANGES:
            sys.stderr.write(f"engine made only {changes} changes - no real deobfuscation\n")
            return 3
        body = target.read_bytes()
        if not body.strip():
            sys.stderr.write("engine wrote an empty candidate\n")
            return 3
        try:
            original = src.read_bytes()
        except OSError:
            original = b""
        norm = lambda b: b.strip().replace(b"\r\n", b"\n")
        if norm(body) == norm(original):
            sys.stderr.write("engine returned the input unchanged (line endings aside)\n")
            return 3
        out.write_bytes(STATUS_LINE.encode("utf-8") + b"\n" + KIND_LINE.encode("utf-8")
                        + b"\n" + body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

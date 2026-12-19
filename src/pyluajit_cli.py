#!/usr/bin/env python3
"""Run the vendored python-luajit-decompiler over one LuaJIT bytecode file and
print the recovered source on stdout, so the dispatcher can capture it like the
other bytecode readers.

The upstream tool writes `<outdir>/<stem>.lua` with a UTF-8 BOM at byte 0. The
BOM is rejected by the bundled Lua 5.1 `luac -p` parse gate, so this launcher
strips it before printing. Nothing in the vendored upstream file is modified;
its verbatim bytes and license are in decompiler-tools/1-bytecode-decompilers/
PythonLuaJITDecompiler/.

`--fail-on-unsupported-statements` makes the upstream tool refuse a lift that
contains `-- unsupported statement` instead of shipping a plausible-but-wrong
source, which matches this project's conservative status policy.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
UPSTREAM = (BASE / "decompiler-tools" / "1-bytecode-decompilers"
            / "PythonLuaJITDecompiler" / "luajit-decompiler.py")


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: python src/pyluajit_cli.py <bytecode file>", file=sys.stderr)
        return 2
    src = Path(sys.argv[1]).resolve()
    if not src.is_file():
        print(f"[X] no such input: {src}", file=sys.stderr)
        return 2
    if not UPSTREAM.is_file():
        print(f"[X] vendored decompiler missing: {UPSTREAM}", file=sys.stderr)
        return 3

    with tempfile.TemporaryDirectory(prefix="pyluajit_") as td:
        out = Path(td) / "out"
        out.mkdir()
        cmd = [sys.executable, str(UPSTREAM), str(src), "-o", str(out), "-m",
               "--fail-on-unsupported-statements"]
        try:
            r = subprocess.run(cmd, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, timeout=120)
        except subprocess.TimeoutExpired:
            print("[X] python-luajit-decompiler timed out (>120s)", file=sys.stderr)
            return 4
        if r.returncode != 0:
            tail = r.stderr.decode("utf-8", "replace").strip().splitlines()[-3:]
            for line in tail:
                print(line, file=sys.stderr)
            return r.returncode or 1

        # upstream names the output <stem>.lua under -o; one input -> one output.
        produced = sorted(p for p in out.rglob("*.lua") if p.is_file())
        if len(produced) != 1:
            print(f"[X] expected one .lua output, got {len(produced)}", file=sys.stderr)
            return 5
        text = produced[0].read_bytes()
        if text.startswith(b"\xef\xbb\xbf"):
            text = text[3:]
        sys.stdout.buffer.write(text)
        return 0


if __name__ == "__main__":
    raise SystemExit(main())

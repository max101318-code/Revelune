#!/usr/bin/env python3
"""Run luajit-decompiler-v2 over one bytecode file and print the source.

The v2 CLI writes `<stem>.lua` into an output folder that must already exist,
instead of printing to stdout (unlike LJD). Engines capture stdout, so this
wrapper hands the tool a private folder and writes the one .lua it produces to
stdout. The executable itself is user-installed under external/ and is checked
by the engine's `needs` gate before this wrapper is ever started.
"""
from __future__ import annotations

import os
import pathlib
import subprocess
import sys
import tempfile


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: python src/luajit_v2_cli.py <exe> <bytecode file>", file=sys.stderr)
        return 2

    exe, src = sys.argv[1], sys.argv[2]
    if not os.path.isfile(exe):
        print(f"[X] luajit-decompiler-v2 not found: {exe} (set DEOB_EXTERNAL / install it)", file=sys.stderr)
        return 2
    if not os.path.isfile(src):
        print(f"[X] input not found: {src}", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory(prefix="luajit_v2_") as td:
        try:
            r = subprocess.run([exe, src, "-s", "-f", "-o", td],
                               capture_output=True, timeout=300)
        except Exception as e:  # a tool that cannot start is a normal outcome
            print(f"[X] cannot start luajit-decompiler-v2: {type(e).__name__}: {e}", file=sys.stderr)
            return 3
        made = sorted(pathlib.Path(td).glob("*.lua"))
        if not made:
            print(f"[X] luajit-decompiler-v2 wrote no .lua (rc={r.returncode})", file=sys.stderr)
            return 4
        # one input -> exactly one output; a tool that writes several is ambiguous, so refuse
        # rather than pick the largest (the same rule the benchmark's find_delivery uses).
        if len(made) > 1:
            print(f"[X] luajit-decompiler-v2 wrote {len(made)} files for one input; refusing to guess",
                  file=sys.stderr)
            return 5
        sys.stdout.buffer.write(made[0].read_bytes())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

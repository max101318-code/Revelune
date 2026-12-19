#!/usr/bin/env python3
"""Run the LJD LuaJIT decompiler over one bytecode file and print the source.

Set LJD_DIR to the unpacked LJD repo root (the folder that contains the ``ljd``
package, or a ``main.py`` for forks that still ship one). Engines capture
stdout, so this prints decompiled Lua and keeps LJD's own logs on stderr.
"""
from __future__ import annotations

import os
import runpy
import sys


def main() -> int:
    root = os.environ.get("LJD_DIR", "").strip()
    if not root:
        # Same folder --provision unpacks into, so the wrapper works standalone.
        root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                            "decompiler-tools", "_downloaded", "ljd")
    if not os.path.isdir(root):
        print(f"[X] LJD folder not found: {root} (set LJD_DIR or run --provision ljd)", file=sys.stderr)
        return 2
    if len(sys.argv) < 2:
        print("usage: python src/ljd_cli.py <bytecode file>", file=sys.stderr)
        return 2

    entry = os.path.join(root, "main.py")
    if os.path.isfile(entry):
        sys.argv = [entry, sys.argv[1]]
        runpy.run_path(entry, run_name="__main__")
        return 0

    sys.path.insert(0, root)
    try:
        from ljd.tools import process_bytes
    except Exception as e:  # pragma: no cover - depends on the fetched repo layout
        print(f"[X] cannot import ljd.tools from {root}: {e}", file=sys.stderr)
        return 3

    try:
        with open(sys.argv[1], "rb") as f:
            data = f.read()
        out = process_bytes(data)
    except Exception as e:  # a malformed/unsupported bytecode is a normal outcome
        print(f"[X] LJD could not decompile {sys.argv[1]}: {type(e).__name__}: {e}", file=sys.stderr)
        return 4
    if isinstance(out, bytes):
        out = out.decode("utf-8", "replace")
    sys.stdout.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())

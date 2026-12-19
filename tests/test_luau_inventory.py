#!/usr/bin/env python3
"""Self-running tests for tools/luau_inventory.py, the folder-level bytecode inventory.

The review point: this tool exists because a hand-written scan of the same tree got the answer
wrong for a year (it trusted a rule that demanded a literal `luau` after the version byte, a
shape the format never writes, and concluded "no Luau bytecode on this machine"). So the two
things worth pinning are that the tool asks the dispatcher instead of re-declaring the rule, and
that its report distinguishes the version the bundled decompiler declares support for from the
one the dispatcher caps.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "luau_inventory.py"


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=300)


def t_the_inventory_asks_the_dispatcher_and_not_its_own_memory():
    js = TOOL.read_text(encoding="utf-8")
    assert "auto-decompile.py" in js, "the inventory stopped going through the dispatcher"
    for private in ("version_byte_min", "version_byte_max", "text_free_version_max",
                    "version_byte_risky_min"):
        assert private not in js, f"the inventory re-declares the table key {private}"
    # a literal Luau header here would be a second rule, exactly the shape that drifted
    assert "\\x0e" not in js and "\\x06" not in js, "the inventory carries its own magic bytes"


def t_the_inventory_names_a_real_chunk_and_caps_the_one_above_the_declared_range():
    with tempfile.TemporaryDirectory() as d:
        folder = Path(d) / "drop"
        folder.mkdir()
        # a BCVersion 6 chunk and a BCVersion 14 chunk of the same shape, one ordinary source
        # file, and a UTF-16-ish file that opens with a tab (the class the second-byte test
        # exists to keep out of the bytecode bucket).
        (folder / "v6.luac").write_bytes(bytes.fromhex("0603000000") + b"\x00" * 40)
        (folder / "v14.luac").write_bytes(bytes.fromhex("0e03000000") + b"\x00" * 40)
        (folder / "plain.lua").write_text("local x = 1\n", encoding="utf-8")
        (folder / "tabutf.lua").write_bytes(b"\x09\x00l\x00o\x00c\x00")
        report = Path(d) / "inventory.json"
        r = run(str(folder), "--all", "--json", str(report))
        assert r.returncode == 0, r.stdout + r.stderr
        rows = json.loads(report.read_text(encoding="utf-8"))["rows"]
        by = {Path(x["path"]).name: x for x in rows}
        assert set(by) == {"v6.luac", "v14.luac"}, sorted(by)
        assert by["v6.luac"]["bcversion"] == 6 and by["v6.luac"]["supported"] is True
        assert by["v14.luac"]["bcversion"] == 14 and by["v14.luac"]["supported"] is False
        assert "封頂" in by["v14.luac"]["cap"], by["v14.luac"]["cap"]
        assert by["v6.luac"]["plan"][0] == "unluau", by["v6.luac"]["plan"]
        assert by["v14.luac"]["plan"][1] == "luau_dec", by["v14.luac"]["plan"]
        # the counts on the console come from the same rows, and the negatives stay out
        text = r.stdout
        assert "Luau            : 2 支" in text, text
        assert "tabutf.lua" not in text and "plain.lua" not in text, text


def t_a_folder_with_no_bytecode_says_so_instead_of_staying_silent():
    with tempfile.TemporaryDirectory() as d:
        folder = Path(d) / "onlysource"
        folder.mkdir()
        (folder / "a.lua").write_text("print(1)\n", encoding="utf-8")
        r = run(str(folder))
        assert r.returncode == 0, r.stdout + r.stderr
        assert "Luau            : 0 支" in r.stdout, r.stdout
        assert "這批路徑裡沒有 Luau 位元組碼" in r.stdout, r.stdout


def t_a_missing_path_is_reported_and_a_folder_that_cannot_be_read_is_refused():
    with tempfile.TemporaryDirectory() as d:
        missing = Path(d) / "nope"
        r = run(str(missing))
        assert r.returncode == 3, (r.returncode, r.stdout + r.stderr)
        assert "路徑不存在" in r.stdout, r.stdout
        empty = Path(d) / "empty"
        empty.mkdir()
        r2 = run(str(empty))
        assert r2.returncode == 3, (r2.returncode, r2.stdout + r2.stderr)
        assert "一支讀不到" in r2.stdout, r2.stdout


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    for fn in tests:
        try:
            fn()
            print(f"  PASS {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"{len(tests) - len(failed)} tests passed")
    if failed:
        print(f"{len(failed)} FAILED: {', '.join(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

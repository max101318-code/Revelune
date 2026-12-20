#!/usr/bin/env python3
"""Self-running tests for tools/luraph_banner_probe.py (p735 橫幅視窗量測).

量測 230 份 v15 的真實發現：14 份橫幅落在 byte 690..1184，舊的 500-byte 窗把它們
報成 unknown。測試用的是合成 shape（不是任何人樣本的內容）；重點是 byte offset。
另外鎖住 Python v15 plugin 與 Node detect.js 讀同一個視窗數字，不準兩層漂移。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import traceback
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "luraph_banner_probe", ROOT / "tools" / "luraph_banner_probe.py")
lbp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lbp)

B15 = b"-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n"
B14 = b"-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\n"


def _fixture(at: int, banner: bytes = B15) -> bytes:
    """把 regex 命中點（'This file was...'，在 '-- ' 之後 3 byte）放在 at。"""
    assert at >= 0
    if at >= 3:
        return b"x" * (at - 3) + banner + b"local x = 1\n"  # keep the '-- ' comment form
    return b"x" * at + banner[3:] + b"local x = 1\n"          # byte 0: no room for '-- '


def t_window_comes_from_the_one_table():
    table = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    assert lbp.header_window() == table["node_pipeline"]["luraph_header_window"] == 2048
    py = (ROOT / "core" / "obfuscators" / "luraph_v15" / "__init__.py").read_text(encoding="utf-8")
    assert "luraph_header_window" in py, "Python plugin stopped reading the shared table"
    assert "source[:500]" not in py, "the old 500-byte window came back"


def t_banner_at_zero_and_behind_a_prelude_are_both_counted():
    with tempfile.TemporaryDirectory() as d:
        p = Path(d)
        (p / "a.lua").write_bytes(_fixture(0))
        (p / "b.lua").write_bytes(_fixture(694))
        (p / "c.lua").write_bytes(_fixture(1170, B14))
        (p / "d.lua").write_bytes(b"local x = 1\n")  # no banner
        (p / "e.txt").write_bytes(B15)               # not a Lua file
        r = lbp.probe(p)
    assert r["total_files"] == 4, r
    assert r["banner_found"] == 3, r
    assert r["banner_at_byte_0"] == 1, r
    assert r["banner_offset_over_500"] == 2, r
    assert r["versions"] == {"14": 1, "15": 2}, r


def t_old_window_ab_reports_exactly_the_missed_files():
    with tempfile.TemporaryDirectory() as d:
        p = Path(d)
        (p / "a.lua").write_bytes(_fixture(0))
        (p / "b.lua").write_bytes(_fixture(694))
        (p / "c.lua").write_bytes(_fixture(1170))
        r = lbp.probe(p, old_window=500)
    assert r["beyond_old_window"] == 2, r
    assert [x["offset"] for x in r["missed_by_old"]] == [694, 1170], r
    assert all(x["version"] == "15" for x in r["missed_by_old"]), r


def t_zip_probe_reads_only_the_front_without_extracting():
    with tempfile.TemporaryDirectory() as d:
        zpath = Path(d) / "corpus.zip"
        with zipfile.ZipFile(zpath, "w") as zf:
            zf.writestr("v15.0/a.lua", _fixture(694))
            zf.writestr("v15.1/b.luau", _fixture(0))
            zf.writestr("README.txt", "not a lua file")
        r = lbp.probe(zpath, old_window=500)
        assert r["total_files"] == 2, r
        assert r["banner_found"] == 2, r
        assert list(zpath.parent.iterdir()) == [zpath], "probe extracted something"


def t_probe_does_not_execute_the_input():
    """掃描器若執行 Lua，這支 fixture 會在 tempdir 留下 EXECUTED。"""
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "EXECUTED"
        p = Path(d) / "evil.lua"
        p.write_bytes(
            b'local f = io.open("' + str(marker).replace("\\", "/").encode() +
            b'", "w") f:write("x") f:close()\n' + _fixture(700))
        lbp.probe(p.parent)
        assert not marker.exists(), "探針竟然執行了輸入"


def t_assert_window_gate_goes_red_when_window_shrinks():
    with tempfile.TemporaryDirectory() as d:
        p = Path(d)
        (p / "a.lua").write_bytes(_fixture(1170))
        tool = ROOT / "tools" / "luraph_banner_probe.py"
        green = subprocess.run([sys.executable, str(tool), "--dir", str(p), "--assert-window"],
                               cwd=str(ROOT), capture_output=True, text=True)
        red = subprocess.run([sys.executable, str(tool), "--dir", str(p),
                              "--window", "500", "--assert-window"],
                             cwd=str(ROOT), capture_output=True, text=True)
    assert green.returncode == 0, green.stderr
    assert red.returncode == 1, red.stderr


def t_python_v15_plugin_uses_the_same_window():
    sys.path.insert(0, str(ROOT / "core"))
    try:
        from obfuscators.luraph_v15 import LuraphV15, HEADER_WINDOW
    finally:
        sys.path.pop(0)
    assert HEADER_WINDOW == lbp.header_window()
    plugin = LuraphV15()
    assert plugin.detect(_fixture(694).decode("latin-1")) == 1.0
    assert plugin.detect(_fixture(1170).decode("latin-1")) == 1.0
    assert plugin.detect(_fixture(6000).decode("latin-1")) == 0.0  # honest limit


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_") and callable(v)]


def main() -> int:
    failed = 0
    for t in TESTS:
        try:
            t()
            print(f"ok {t.__name__}")
        except Exception:
            failed += 1
            print(f"not ok {t.__name__}")
            print(traceback.format_exc())
    print(f"# {len(TESTS) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

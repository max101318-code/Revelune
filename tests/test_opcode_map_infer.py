#!/usr/bin/env python3
"""Self-running tests for tools/opcode_map_infer.py (p736 靜態 opcode 區間推導).

測的是「從二分判定樹推出的區間真的是從這支檔自己的比較來的，且證據不夠就
交 unproven」。每條紅測都對應一個 fail-closed 條件；拆掉該條件，對應測試變紅。
同時鎖住 CLI 的拒收路徑（覆蓋原件／非 UTF-8），確保它只讀不寫、不執行輸入。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "opcode_map_infer", ROOT / "tools" / "opcode_map_infer.py")
omi = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(omi)

TREE = ("local function vm() while true do "
        "if e<=7 then if e<=3 then if e<=1 then if e<=0 then e=16 "
        "elseif e<=2 then e=14 else e=16 end "
        "elseif e<=5 then e=12 elseif e<=6 then e=15 else e=11 end "
        "elseif e<=11 then if e<=9 then if e<=8 then e=11 elseif e<=10 then e=5 else e=14 end "
        "elseif e<=13 then if e<=12 then e=6 else e=4 end elseif e<=14 then e=4 else e=16 end "
        "end end")


def t_binary_tree_is_proven():
    r = omi.infer(TREE)
    assert r["confidence"] == "proven", r
    assert r["dispatch"]["selector"] == "e", r
    assert r["dispatch"]["comparison"] == "<=", r


def t_thresholds_are_exact():
    r = omi.infer(TREE)
    # 夾具的閾值集合是 {0,1,2,3,5,6,7,8,9,10,11,12,13,14}（缺 4），
    # 所以 [4,5] 應合併成一個區間。推導必須照該檔自己的比較，不能補出 4。
    expected = {0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14}
    got = {t for iv in r["intervals"] for t in iv["thresholds"]}
    assert got == expected, (got, expected)
    assert r["dispatch"]["threshold_count"] == len(expected), r
    assert [iv["lo"] for iv in r["intervals"]] == [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], r
    assert [iv["hi"] for iv in r["intervals"]][4] == 5, r


def t_no_invented_threshold():
    # 夾具沒有 `e<=4`，推導器不準自己補一個 4 號 handler。
    r = omi.infer(TREE)
    assert all(4 not in iv["thresholds"] for iv in r["intervals"]), r
    assert not any(iv["lo"] == 4 and iv["thresholds"] == [4] for iv in r["intervals"]), r


def t_every_interval_has_evidence():
    r = omi.infer(TREE)
    for iv in r["intervals"]:
        if iv.get("role") == "default":
            continue
        assert iv["byte_offset"] is not None, iv
        assert iv["line"] >= 1, iv
        assert iv["snippet"], iv


def t_default_interval_is_last():
    r = omi.infer(TREE)
    assert r["intervals"][-1].get("role") == "default", r
    assert r["intervals"][-1]["hi"] is None, r


def t_no_loop_is_unproven():
    r = omi.infer("local x = 1\nprint(x + 2)\n")
    assert r["confidence"] == "unproven", r
    assert r["unproven_reason"] == "no dispatch loop", r
    assert r["intervals"] == [], r


def t_single_threshold_is_unproven():
    r = omi.infer("while true do if e<=3 then e=1 else e=2 end end")
    assert r["confidence"] == "unproven", r
    assert r["unproven_reason"] == "selector has fewer than two thresholds", r


def t_no_reassignment_is_unproven():
    r = omi.infer("while true do if x<=1 then print(1) elseif x<=2 then print(2) end end")
    assert r["confidence"] == "unproven", r
    assert r["unproven_reason"] == "selector is not reassigned inside dispatch", r


def t_mixed_directions_are_partial():
    r = omi.infer("while true do if e<=1 then e=1 elseif e<2 then e=2 elseif e<=3 then e=3 end end")
    assert r["confidence"] == "partial", r
    assert r["unproven_reason"] == "mixed comparison directions", r


def t_greater_than_is_not_candidate():
    r = omi.infer("while true do if e>=1 then e=1 elseif e>=2 then e=2 end end")
    assert r["confidence"] == "unproven", r
    assert r["unproven_reason"] == "no bounded comparison in dispatch window", r


def t_out_of_range_threshold_ignored():
    r = omi.infer("while true do if e<=99999999 then e=1 elseif e<=2 then e=2 end end")
    assert r["confidence"] == "unproven", r


def t_hex_and_binary_thresholds():
    r = omi.infer("while true do if e<=0x3 then e=1 elseif e<=0b100 then e=2 end end")
    assert r["confidence"] == "proven", r
    assert [c for c in omi.CMP_RE.findall("if e<=0x3 then")] == [("e", "<=", "0x3")]


def t_window_is_bounded():
    r = omi.infer("local x=1 " * 5000 + "while true do if e<=1 then e=1 elseif e<=2 then e=2 end end")
    assert r["confidence"] == "proven", r
    assert r["dispatch"]["byte_offset"] >= 5000 * 10, r


def t_honesty_cannot_be_dropped():
    r = omi.infer(TREE)
    assert "不辨識 opcode 語義" in r["honesty"], r
    assert "不執行輸入" in r["honesty"], r


def t_cli_refuses_overwrite_and_bad_utf8():
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "in.lua"
        src.write_bytes(b"\xff\xfe\x00")
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "opcode_map_infer.py"), str(src)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert p.returncode != 0, p
        good = Path(d) / "ok.lua"
        good.write_text(TREE, encoding="utf-8")
        p2 = subprocess.run([sys.executable, str(ROOT / "tools" / "opcode_map_infer.py"),
                             str(good), "--json", str(good)],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert p2.returncode != 0 and "拒絕覆蓋原件" in p2.stderr, p2


def t_never_executes_input():
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "EXECUTED"
        src = Path(d) / "in.lua"
        src.write_text(
            f'while true do if e<=1 then io.open("{marker.as_posix()}", "w"):write("x") '
            f'elseif e<=2 then e=2 end end\n', encoding="utf-8")
        omi.infer(src.read_text(encoding="utf-8"))
        assert not marker.exists(), "推導器竟然執行了輸入！"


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

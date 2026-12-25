#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""test_loadstring_dump_unwrap.py — clean-room loadstring dump 解包器正式回歸。

覆蓋：
  * 引號字面量／長括號字面量兩種合成夾具的正確解碼與封頂報告；
  * 轉義序列（\n \065 \x41 \z \u{...} 等）；
  * 真實腳本／非 dump 不替換（fail-closed）；
  * 拆衛：拿掉「payload 須佔檔案 ≥50%」檢查後，小 loadstring 呼叫會被誤替換，
    反證護欄非死代碼；
  * CLI fail-closed：空檔／同路徑／不存在／非 dump 不寫半份檔。
全純靜態，不執行 Lua、不上網、不碰真實樣本。
"""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "loadstring_dump_unwrap.py"
FIX = ROOT / "tests" / "fixtures" / "loadstring_dump_unwrap"
sys.path.insert(0, str(ROOT / "tools"))
import loadstring_dump_unwrap as D

CHUNK = "return setmetatable({[48]=type,y=[=[LPH#" + "abcdefghij" * 60 + "]=]},{}):m7(...);"


def run_tool(src, dst):
    return subprocess.run([sys.executable, "-X", "utf8", str(TOOL), str(src), str(dst)],
                          capture_output=True, text=True, errors="replace")


class TestLoadstringDumpUnwrap(unittest.TestCase):
    def test_fixture_quoted(self):
        with tempfile.TemporaryDirectory() as td:
            out = pathlib.Path(td) / "out.lua"
            r = run_tool(FIX / "case_quoted.lua", out)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(out.read_bytes(), CHUNK.encode("latin-1"))
            rep = json.loads((out.with_name(out.name + ".unwrap-report.json")).read_text(encoding="utf-8"))
            self.assertEqual(rep["status"], "PARTIALLY_RESOLVED")
            self.assertTrue(rep["unproven_lift"])
            self.assertEqual(rep["decoded_bytes"], len(CHUNK))

    def test_fixture_long_bracket(self):
        with tempfile.TemporaryDirectory() as td:
            out = pathlib.Path(td) / "out.lua"
            r = run_tool(FIX / "case_long.lua", out)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(out.read_bytes(), CHUNK.encode("latin-1"))

    def test_escape_decoding(self):
        self.assertEqual(D.decode_lua_quoted(r"a\n\065\x41\\\"z"), "a\nAA\\\"z")
        self.assertEqual(D.decode_lua_quoted(r"\z   " + "\n  x"), "x")
        self.assertEqual(D.decode_lua_quoted(r"\u{41}"), "A")
        with self.assertRaises(ValueError):
            D.decode_lua_quoted(r"\xZZ")
        with self.assertRaises(ValueError):
            D.decode_lua_quoted(r"\999")

    def test_ordinary_script_left_alone(self):
        self.assertIsNone(D.unwrap_dump("print(1)\n" * 50 + 'loadstring("return 1")()'))
        self.assertIsNone(D.unwrap_dump("return setmetatable({[48]=type},{})"))

    def test_guard_ratio_not_dead_code(self):
        """拆衛：拿掉 50% 比值檢查，小 loadstring 呼叫會被誤當 dump 接受。"""
        needle = "    if total < len(source) * MIN_VM_RATIO:\n        return None  # 真實腳本只是偶爾 loadstring 小字串，不替換\n"
        src = TOOL.read_text(encoding="utf-8")
        self.assertIn(needle, src, "拆衛錨點不在生產碼中")
        neutered = src.replace(needle, "")
        ns = {}
        exec(compile(neutered, "neutered", "exec"), ns)
        victim = "print(1)\n" * 200 + 'loadstring("' + CHUNK.replace('"', '\\"') + '")()'
        # 生產版拒絕（payload 不到一半）
        self.assertIsNone(D.unwrap_dump(victim))
        # 拆衛版接受
        r = ns["unwrap_dump"](victim)
        self.assertIsNotNone(r)
        self.assertEqual(r["_chunk"], CHUNK)

    def test_cli_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            empty = d / "empty.lua"
            empty.write_bytes(b"")
            out = d / "out.lua"
            self.assertNotEqual(run_tool(empty, out).returncode, 0)
            self.assertFalse(out.exists())
            self.assertNotEqual(run_tool(d / "nope.lua", out).returncode, 0)
            plain = d / "plain.lua"
            plain.write_text('print("hello")\n', encoding="utf-8")
            self.assertNotEqual(run_tool(plain, out).returncode, 0)
            self.assertFalse(out.exists())
            self.assertNotEqual(run_tool(FIX / "case_quoted.lua", FIX / "case_quoted.lua").returncode, 0)
            self.assertEqual(run_tool(FIX / "case_quoted.lua", out).returncode, 0)
            self.assertEqual(out.read_bytes(), CHUNK.encode("latin-1"))


if __name__ == "__main__":
    unittest.main()

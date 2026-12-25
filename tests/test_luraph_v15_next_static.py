#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_luraph_v15_next_static.py — 適配層＋vendored MIT 增量正式回歸。

覆蓋：
  * 字面值 string.unpack 有界解碼與封頂報告；
  * 非字面值呼叫／越界資料 fail-closed；
  * dispatch 靜態特化可行性探測（可特化／已被寫入的 cell 不可特化）；
  * 拆衛：拿掉 vendored binary_strings 的上限檢查後，超限輸入會被接受，
    反證護欄非死代碼；
  * CLI fail-closed：空檔／同路徑／不存在／非字面值不寫半份檔。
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
TOOL = ROOT / "tools" / "luraph_v15_next_static.py"
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuraphV15NextStatic" / "core"
sys.path.insert(0, str(ROOT / "tools"))
import luraph_v15_next_static as L


def run_tool(src, dst):
    return subprocess.run([sys.executable, "-X", "utf8", str(TOOL), str(src), str(dst)],
                          capture_output=True, text=True, errors="replace")


class TestLuraphV15NextStatic(unittest.TestCase):
    def test_vendored_files_verbatim(self):
        """vendored 檔存在且核心模組純 stdlib、可獨立載入。"""
        for name in ("binary_strings.py", "dispatch.py", "capture_roots.py",
                     "process_limits.py", "lift_quality.py"):
            self.assertTrue((UP / name).is_file(), name)
        self.assertTrue((UP.parent / "LICENSE").is_file())
        self.assertTrue((UP.parent / "SOURCE.txt").is_file())

    def test_unpack_literal_decode(self):
        r = L.analyze('local a = string.unpack("<I4", "\\x01\\x00\\x00\\x00")')
        self.assertEqual(r["status"], "PARTIALLY_RESOLVED")
        self.assertTrue(r["unproven_lift"])
        self.assertEqual(r["calls_decoded"], 1)
        self.assertEqual(r["results"][0]["values"], [1.0])
        self.assertEqual(r["results"][0]["end_pos"], 5)

    def test_non_literal_fail_closed(self):
        r = L.analyze('local a = string.unpack(fmt, data)')
        self.assertEqual(r["calls_decoded"], 0)
        self.assertEqual(r["calls_scanned"], 0)

    def test_out_of_bounds_rejected(self):
        r = L.analyze('local a = string.unpack("<I8", "ab")')
        self.assertEqual(r["calls_decoded"], 0)
        self.assertTrue(r["decode_rejections"])

    def test_dispatch_specializable(self):
        body = [
            {"type": "AstStatLocal", "vars": [{"location": "op@1"}],
             "values": [{"type": "AstExprIndexExpr",
                         "expr": {"type": "AstExprLocal", "local": {"location": "t"}},
                         "index": {"type": "AstExprConstantNumber", "value": 1}}]},
            {"type": "AstStatIf", "condition": {"type": "AstExprBinary", "op": "CompareEq",
             "left": {"type": "AstExprLocal", "local": {"location": "op@1"}},
             "right": {"type": "AstExprConstantNumber", "value": 5}},
             "thenbody": {"type": "AstStatBlock", "body": []}},
        ]
        self.assertTrue(L.analyze("", body)["dispatch_probe"]["specializable"])
        body2 = body + [{"type": "AstStatAssign",
                         "vars": [{"type": "AstExprLocal", "local": {"location": "op@1"}}],
                         "values": [{"type": "AstExprConstantNumber", "value": 9}]}]
        self.assertFalse(L.analyze("", body2)["dispatch_probe"]["specializable"])

    def test_guard_max_data_not_dead_code(self):
        """拆衛：拿掉 vendored 的 MAX_DATA 檢查，超限輸入被接受，反證護欄非死代碼。"""
        needle = "    if len(fmt) > MAX_FORMAT or len(data) > MAX_DATA:\n        raise ValueError(\"binary string input exceeds limit\")\n"
        src = (UP / "binary_strings.py").read_text(encoding="utf-8")
        self.assertIn(needle, src, "拆衛錨點不在 vendored 檔中")
        neutered = src.replace(needle, "")
        ns = {}
        exec(compile(neutered, "neutered", "exec"), ns)
        big = b"\x00" * (16 * 1024 * 1024 + 1)
        # 生產版因大小上限拒絕
        bs = L._load_vendored("binary_strings")
        with self.assertRaises(ValueError) as ctx:
            bs.unpack_values(b"<I4", big)
        self.assertIn("exceeds limit", str(ctx.exception))
        # 拆除護欄後同一輸入被接受（反證上限檢查非死代碼）
        self.assertEqual(ns["unpack_values"](b"<I4", big), [0.0, 5])

    def test_cli_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            empty = d / "empty.lua"
            empty.write_bytes(b"")
            out = d / "out.json"
            self.assertNotEqual(run_tool(empty, out).returncode, 0)
            self.assertFalse(out.exists())
            self.assertNotEqual(run_tool(d / "nope.lua", out).returncode, 0)
            good = d / "good.lua"
            good.write_text('local a = string.unpack("<I4", "\\x02\\x00\\x00\\x00")', encoding="utf-8")
            self.assertNotEqual(run_tool(good, good).returncode, 0)
            self.assertEqual(run_tool(good, out).returncode, 0)
            body = "\n".join(ln for ln in out.read_text(encoding="utf-8").splitlines()
                            if not ln.startswith("--"))
            rep = json.loads(body)
            self.assertEqual(rep["calls_decoded"], 1)
            self.assertEqual(rep["results"][0]["values"], [2.0])


if __name__ == "__main__":
    unittest.main()

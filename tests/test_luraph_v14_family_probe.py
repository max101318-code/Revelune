#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""test_luraph_v14_family_probe.py — clean-room Luraph v14 家族探測器正式回歸。

覆蓋：
  * 橫幅 v14.7／14.8／14.9 精確匹配與同 14.x 其它版本 0.15 置信度；
  * 無橫幅形狀分支（return({ + bit32 偏向 14.7；init wrapper 偏向 14.8/14.9）；
  * 14.8/14.9 無橫幅形狀不可靜態區分 → 如實並列、family 留 None；
  * 封頂 PARTIALLY_RESOLVED／unproven_lift 與 fail-closed（空／超限／同路徑／不存在）；
  * 拆衛：橫幅視窗單一來源改回字面 500 時，落在 500..2048 的橫幅會被漏掉，
    反證護欄非死代碼。
全純靜態，不執行 Lua、不上網、不碰真實樣本。
"""
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "luraph_v14_family_probe.py"
SIG = ROOT / "src" / "signatures.json"
sys.path.insert(0, str(ROOT / "tools"))
import luraph_v14_family_probe as P  # noqa: E402


def run_tool(src, dst):
    return subprocess.run([sys.executable, "-X", "utf8", str(TOOL), str(src), str(dst)],
                          capture_output=True, text=True, errors="replace")


class TestLuraphV14FamilyProbe(unittest.TestCase):
    def test_banner_exact(self):
        for fam in P.FAMILIES:
            src = f"-- This file was protected using Luraph Obfuscator v{fam}.2\nreturn({{}}"
            r = P.probe(src)
            self.assertEqual(r["family"], fam)
            self.assertEqual(r["method"], "banner")
            self.assertEqual(r["confidence"][fam], 1.0)
            self.assertEqual(r["status"], "PARTIALLY_RESOLVED")
            self.assertTrue(r["unproven_lift"])

    def test_banner_other_14_and_15(self):
        r = P.probe("-- This file was protected using Luraph Obfuscator v14.3\nreturn({}")
        self.assertEqual(r["confidence"], {"14.7": 0.15, "14.8": 0.15, "14.9": 0.15})
        self.assertIsNone(r["family"])
        r15 = P.probe("-- This file was protected using Luraph Obfuscator v15.0\nreturn({}")
        self.assertEqual(r15["confidence"], {"14.7": 0.0, "14.8": 0.0, "14.9": 0.0})
        self.assertIsNone(r15["family"])

    def test_shape_branches(self):
        r7 = P.probe("return({[1]=bit32.bxor})")
        self.assertEqual(r7["family"], "14.7")
        self.assertEqual(r7["method"], "shape")
        self.assertEqual(r7["confidence"]["14.7"], 0.80)
        self.assertEqual(r7["confidence"]["14.8"], 0.42)
        r89 = P.probe("local init = (function(...) return({}) end)()")
        self.assertIsNone(r89["family"])
        self.assertEqual(r89["tied_families"], ["14.8", "14.9"])
        self.assertEqual(r89["confidence"]["14.8"], 0.82)
        self.assertEqual(r89["confidence"]["14.7"], 0.38)

    def test_plain_script(self):
        r = P.probe("print('hello')\n")
        self.assertIsNone(r["family"])
        self.assertEqual(r["confidence"], {"14.7": 0.0, "14.8": 0.0, "14.9": 0.0})

    def test_window_single_source_not_dead_code(self):
        """拆衛：把視窗改回字面 500，落在 500..2048 的橫幅會被漏掉。"""
        win = P.header_window()
        self.assertEqual(win, json.loads(SIG.read_text(encoding="utf-8"))["node_pipeline"]["luraph_header_window"])
        self.assertGreater(win, 500)
        # 構造一個橫幅落在 500..win 之間的輸入（前導註解填滿）
        lead = "-- " + "x" * (win - 200) + "\n"
        src = lead + "-- This file was protected using Luraph Obfuscator v14.8\nreturn({}"
        pos = src.find("This file was protected")
        self.assertTrue(500 < pos < win, (pos, win))
        prod = P.probe(src)
        self.assertEqual(prod["family"], "14.8", "正式版應認出視窗內橫幅")
        # 拆衛版：把 header_window 固定成 500
        needle = "    val = data[\"node_pipeline\"][\"luraph_header_window\"]\n"
        code = TOOL.read_text(encoding="utf-8")
        self.assertIn(needle, code)
        neutered = code.replace(needle, "    val = 500  # 拆衛用字面 500\n")
        ns = {"__file__": str(TOOL), "__name__": "neutered"}
        exec(compile(neutered, "neutered", "exec"), ns)
        self.assertIsNone(ns["probe"](src)["family"], "字面 500 應漏掉該橫幅")

    def test_cli_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            empty = d / "empty.lua"
            empty.write_bytes(b"")
            out = d / "out.json"
            self.assertNotEqual(run_tool(empty, out).returncode, 0)
            self.assertFalse(out.exists())
            self.assertNotEqual(run_tool(d / "nope.lua", out).returncode, 0)
            src = d / "case.lua"
            src.write_text("-- This file was protected using Luraph Obfuscator v14.7\nreturn({}", encoding="utf-8")
            self.assertNotEqual(run_tool(src, src).returncode, 0)
            self.assertEqual(run_tool(src, out).returncode, 0)
            rep = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(rep["family"], "14.7")
            self.assertTrue(rep["unproven_lift"])


if __name__ == "__main__":
    unittest.main()

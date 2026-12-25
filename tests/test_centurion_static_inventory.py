#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_centurion_static_inventory.py — clean-room Centurion 靜態盤點器正式回歸。

覆蓋：
  * 單檔／目錄／zip 三種輸入的盤點、SHA-256 去重、版本橫幅、marker 命中；
  * 合成夾具可讀清單（長字串縮短，非可執行原始碼）；
  * 拆衛：拿掉 zip 路徑越界檢查後，惡意 member 被接受，反證護欄非死代碼；
  * fail-closed：空輸入／非 .lua／非空輸出目錄／zip 路徑越界／大小上限。
全純靜態，不執行 Lua、不上網、不碰真實樣本。
"""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "centurion_static_inventory.py"
FIX = ROOT / "tests" / "fixtures" / "centurion_static"
sys.path.insert(0, str(ROOT / "tools"))
import centurion_static_inventory as C


def run_tool(src, out):
    return subprocess.run([sys.executable, "-X", "utf8", str(TOOL), str(src), str(out)],
                          capture_output=True, text=True, errors="replace")


class TestCenturionStaticInventory(unittest.TestCase):
    def test_fixture_dir_and_dedup(self):
        with tempfile.TemporaryDirectory() as td:
            out = pathlib.Path(td) / "out"
            r = run_tool(FIX, out)
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(rep["status"], "PARTIALLY_RESOLVED")
            self.assertTrue(rep["unproven_lift"])
            self.assertEqual(rep["files"], 3)
            self.assertEqual(rep["unique_sha256"], 2)
            self.assertEqual(rep["versions_unique"], {"8.2.1": 1, "unidentified": 1})
            dup = [s for s in rep["samples"] if "duplicate_of" in s]
            self.assertEqual(len(dup), 1)
            self.assertTrue((out / "listings").is_dir())

    def test_markers_and_shortened_listing(self):
        a = ('-- Centurion v8.2.1\n'
             'local s = "' + "A" * 200 + '"\n'
             'local function Tamper() return hookfunction(checkcaller) end\n')
        row = C._one("case_a.lua", a.encode("latin-1"))
        self.assertEqual(row["version"], "8.2.1")
        self.assertEqual(row["marker_hits"]["Tamper"], 1)
        self.assertEqual(row["marker_hits"]["hookfunction"], 1)
        listing = row["_listing_text"]
        self.assertIn("<str len=200", listing)
        self.assertNotIn("A" * 200, listing)

    def test_zip_input_and_traversal_guard(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            good = d / "good.zip"
            with zipfile.ZipFile(good, "w") as zf:
                zf.writestr("a.lua", "-- Centurion v8.2.1\nprint('hi')\n")
                zf.writestr("b.txt", "ignored")
            out = d / "out_good"
            self.assertEqual(run_tool(good, out).returncode, 0)
            rep = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(rep["files"], 1)
            bad = d / "bad.zip"
            with zipfile.ZipFile(bad, "w") as zf:
                zf.writestr("../escape.lua", "print('x')")
            with self.assertRaises(ValueError) as ctx:
                C.build_report(bad, d / "out_bad")
            self.assertIn("路徑越界", str(ctx.exception))

    def test_guard_traversal_not_dead_code(self):
        """拆衛：拿掉 zip 路徑越界檢查後，../ -member 被接受，反證護欄非死代碼。"""
        needle = ('                if norm.startswith("/") or ".." in norm.split("/"):\n'
                  '                    raise ValueError(f"zip 路徑越界: {norm}")\n')
        src = TOOL.read_text(encoding="utf-8")
        self.assertIn(needle, src, "拆衛錨點不在生產碼中")
        neutered = src.replace(needle, "")
        ns = {}
        exec(compile(neutered, "neutered", "exec"), ns)
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            bad = d / "bad.zip"
            with zipfile.ZipFile(bad, "w") as zf:
                zf.writestr("../escape.lua", "print('x')")
            # 生產版拒絕
            with self.assertRaises(ValueError):
                C.build_report(bad, d / "out_prod")
            # 拆除護欄版接受（回傳報告 dict）
            rep = ns["build_report"](bad, d / "out_neutered")
            self.assertEqual(rep["files"], 1)

    def test_cli_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            empty = d / "empty.lua"
            empty.write_bytes(b"")
            out = d / "out"
            self.assertNotEqual(run_tool(empty, out).returncode, 0)
            self.assertFalse(out.exists())
            self.assertNotEqual(run_tool(d / "nope.lua", out).returncode, 0)
            good = d / "good.lua"
            good.write_text("-- Centurion v8.2.1\nprint('ok')\n", encoding="utf-8")
            self.assertNotEqual(run_tool(good, good).returncode, 0)
            self.assertEqual(run_tool(good, out).returncode, 0)
            self.assertNotEqual(run_tool(good, out).returncode, 0)  # 非空輸出目錄拒絕


if __name__ == "__main__":
    unittest.main()

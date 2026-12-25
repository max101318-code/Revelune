#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_vanta_static.py — vanta_static 純靜態解碼器正式回歸。

覆蓋：
  * 兩個合成夾具（全字面值／LZ77 反向參考）的正確解碼與封頂報告；
  * 三項拆衛（Neil：拿掉護欄後畸形輸入會被接受，反證護欄非死代碼）；
  * fail-closed：空檔／同路徑／不存在／非 Vanta 格式／重複段落缺段。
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
TOOL = ROOT / "tools" / "vanta_static.py"
FIX = ROOT / "tests" / "fixtures" / "vanta_static"
sys.path.insert(0, str(ROOT / "tools"))
import vanta_static as V


def run_tool(src: pathlib.Path, dst: pathlib.Path, env=None):
    e = None
    if env:
        import os
        e = dict(os.environ)
        e.update(env)
    return subprocess.run([sys.executable, "-X", "utf8", str(TOOL), str(src), str(dst)],
                          capture_output=True, text=True, errors="replace", env=e)


class TestVantaStatic(unittest.TestCase):
    def test_literal_fixture(self):
        with tempfile.TemporaryDirectory() as td:
            out = pathlib.Path(td) / "out.bin"
            r = run_tool(FIX / "case_literal.lua", out)
            self.assertEqual(r.returncode, 0, r.stderr)
            data = out.read_bytes()
            self.assertIn(b"local function add(a, b)", data)
            self.assertIn(b'print("sum=" .. tostring(total))', data)
            rep = json.loads((out.with_name(out.name + ".vanta-report.json")).read_text(encoding="utf-8"))
            self.assertEqual(rep["status"], "PARTIALLY_RESOLVED")
            self.assertTrue(rep["unproven_lift"])
            self.assertEqual(rep["decoded_bytes"], len(data))

    def test_lz_fixture(self):
        with tempfile.TemporaryDirectory() as td:
            out = pathlib.Path(td) / "out.bin"
            r = run_tool(FIX / "case_lz.lua", out)
            self.assertEqual(r.returncode, 0, r.stderr)
            data = out.read_bytes()
            self.assertEqual(data.count(b"local repeat_block"), 8)

    def test_guard_duplicate_chunk(self):
        """拆衛一：重複段落索引必須被拒，否則 24 段總數會被繞過。"""
        text = (FIX / "case_literal.lua").read_text(encoding="utf-8")
        first = [l for l in text.splitlines() if l.startswith("[0x1]")][0]
        with self.assertRaises(V.VantaStaticError):
            V.assemble_chunks(text + "\n" + first)

    def test_guard_missing_chunk(self):
        """拆衛二：缺一段即 fail-closed。"""
        text = (FIX / "case_literal.lua").read_text(encoding="utf-8")
        lines = [l for l in text.splitlines() if not l.startswith("[0x18]")]
        with self.assertRaises(V.VantaStaticError):
            V.assemble_chunks("\n".join(lines))

    def test_guard_bad_base85_char(self):
        """拆衛三：字母表外字元必須被拒。"""
        good = V.decode_va85("".join(V.VA85[:5]))
        self.assertEqual(len(good), 4)
        self.assertNotIn(" ", V.VA85)
        with self.assertRaises(V.VantaStaticError):
            V.decode_va85("    ")

    def test_guard_bad_backref(self):
        """反向參考超出已展開長度必須 fail-closed。"""
        with self.assertRaises(V.VantaStaticError):
            V.lz77_inflate([[5], [], [0], [0, 5]])  # distance=5 > len(out)=0

    def test_guard_huffman_code_length(self):
        """Huffman 碼長超出上限必須 fail-closed。"""
        lengths = [0] * 256
        lengths[65] = V.MAX_HUFFMAN_BITS + 1
        with self.assertRaises(V.VantaStaticError):
            V.build_canon_table(lengths)

    def test_guard_huffman_stream_early_end(self):
        """Huffman 位元流提前結束必須 fail-closed。"""
        lengths = [0] * 256
        lengths[65] = 1
        with self.assertRaises(V.VantaStaticError):
            V.decode_huffman(b"", 0, 10, lengths, 0)

    def test_fail_closed_cli(self):
        with tempfile.TemporaryDirectory() as td:
            td = pathlib.Path(td)
            # 空檔
            empty = td / "empty.lua"
            empty.write_text("", encoding="utf-8")
            self.assertNotEqual(run_tool(empty, td / "o1.bin").returncode, 0)
            # 同路徑
            self.assertNotEqual(run_tool(FIX / "case_literal.lua", FIX / "case_literal.lua").returncode, 0)
            # 不存在
            self.assertNotEqual(run_tool(td / "nope.lua", td / "o2.bin").returncode, 0)
            # 非 Vanta 格式
            junk = td / "junk.lua"
            junk.write_text("print('hello')\n", encoding="utf-8")
            self.assertNotEqual(run_tool(junk, td / "o3.bin").returncode, 0)
            # 不寫半份檔案
            self.assertFalse((td / "o3.bin").exists())

    def test_neuter_guard_is_not_dead_code(self):
        """拆衛：拿掉重複段落檢查後，重複段落不再被拒（對照生產版拒絕）。"""
        src = TOOL.read_text(encoding="utf-8")
        needle = "        if idx in parts:\n            raise VantaStaticError(f\"重複的段落索引: 0x{idx:x}\")\n"
        self.assertIn(needle, src, "拆衛錨點不在生產碼中")
        neutered = src.replace(needle, "")
        self.assertNotEqual(neutered, src)
        code = "\n".join([
            "import sys, types",
            "m = types.ModuleType('neutered_vanta')",
            "exec(compile(sys.argv[1], 'neutered', 'exec'), m.__dict__)",
            "src = open(sys.argv[2], encoding='utf-8').read()",
            "first = [l for l in src.splitlines() if l.startswith('[0x1]')][0]",
            "try:",
            "    m.assemble_chunks(src + '\\n' + first)",
            "    print('ACCEPTED')",
            "except m.VantaStaticError:",
            "    print('REJECTED')",
        ])
        r = subprocess.run([sys.executable, "-X", "utf8", "-c", code,
                            neutered, str(FIX / "case_literal.lua")],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("ACCEPTED", r.stdout)
        # 對照：生產版對同一輸入拒絕
        with self.assertRaises(V.VantaStaticError):
            text = (FIX / "case_literal.lua").read_text(encoding="utf-8")
            first = [l for l in text.splitlines() if l.startswith("[0x1]")][0]
            V.assemble_chunks(text + "\n" + first)


if __name__ == "__main__":
    unittest.main()

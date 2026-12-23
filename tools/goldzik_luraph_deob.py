#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GoldzikLuraphDeobfuscator 適配層（我們自己寫的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/GoldzikLuraphDeobfuscator/ 裡的
goldzik1/luraph-deobfuscator v0.1.0（MIT，commit 0aba9f72…，出處與逐位元組
宣告見該夾 SOURCE.txt）。它是**偏求值（partial evaluation）**去虛擬化器：
`lib/rt` 是以 JavaScript 實作的 Lua 執行環境，`lib/vm/bootstrap.js` 會在該
隔離 mock host 內**執行**受保護腳本的啟動階段以取得解密金鑰，再逐函式求值
還原成結構化 Lua 原始碼。

安全定位（借用 goofy 的先例，寫在這裡不是靠自律）：
  * 不是純靜態「把位元組當資料讀」的還原器 —— 它會在隔離的 JS mock host 裡
    跑輸入，所以不進 auto-decompile.py 自動工具清單、detect 留空、不進任何
    棒次列，只能由使用者手動點名 `--order goldzik_luraph_deob,...`，
    且請只用在自己有權執行的檔案上。
  * 本適配層**永遠不帶**上游的 `--verify`（不做原檔／結果的行為對照執行）。
  * 上游對任意檔沒有等價性證明；交付一律封頂 PARTIALLY_RESOLVED /
    unproven_lift，永不蓋 FULLY_RESOLVED，不碰三態。

不交檔的情形（都留非零結束碼、不寫半份檔案、不改使用者的原件）：
  * 找不到 node 或上游 deob.js（1）；
  * 輸入不存在／為空／與輸出同一路徑（1，never overwrite）；
  * 上游 rc!=0（格式不認、逾時外部終止等，3）；
  * 上游交回空白檔（3，避免「rc=0 卻沒還原」）；
  * 逾時 600 秒（2）。

用法：python tools/goldzik_luraph_deob.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
from __future__ import annotations

import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "GoldzikLuraphDeobfuscator"
CLI = UP / "deob.js"
TIMEOUT = 600

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: goldzik_luraph_deob (goldzik1/luraph-deobfuscator, 偏求值去虛擬化)\n"
HEADER_C += "-- 這一步以隔離 JS 模擬環境對 Luraph VM 做偏求值，沒有等價性證明：以下文字不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: goldzik_luraph_deob (goldzik1/luraph-deobfuscator, partial-evaluation devirtualizer)\n"
HEADER_E += "-- no equivalence proof: the text below is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[goldzik_luraph_deob] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        return fail("用法: python tools/goldzik_luraph_deob.py <輸入> <輸出>", 1)
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    node = shutil.which("node")
    if not node:
        return fail("找不到 node (>=20)", 1)
    if not CLI.is_file():
        return fail(f"找不到上游 CLI: {CLI}", 1)
    if not src.is_file():
        return fail(f"輸入不存在: {src}", 1)
    if src.stat().st_size == 0:
        return fail("輸入為空檔", 1)
    if src == dst:
        return fail("輸入與輸出是同一路徑，拒絕覆寫", 1)

    # 上游在 -o <dir> 模式下會保留原檔名並加 .lua，且不覆寫既有檔；
    # 用臨時目錄承接，避免上游的路徑策略干擾主管線保留的輸出檔。
    with tempfile.TemporaryDirectory(prefix="goldzik_luraph_") as td:
        tmp = pathlib.Path(td)
        # 上游 planFiles 把「不存在且無尾斜線」的 -o 當單檔目標，刻意補尾斜線強制目錄模式。
        cmd = [node, str(CLI), str(src), "-o", str(tmp) + os.sep, "-j", "1"]
        try:
            proc = subprocess.run(
                cmd, cwd=str(UP), capture_output=True, timeout=TIMEOUT,
                env={**os.environ, "NODE_OPTIONS": os.environ.get("NODE_OPTIONS", "")},
            )
        except subprocess.TimeoutExpired:
            return fail(f"上游逾時 {TIMEOUT}s", 2)
        if proc.returncode != 0:
            tail = (proc.stdout + proc.stderr).decode("utf-8", "replace").strip().splitlines()[-4:]
            return fail(f"上游 rc={proc.returncode}: {' | '.join(tail)}", 3)
        produced = sorted(tmp.glob("*.lua"))
        if not produced:
            return fail("上游 rc=0 但未交出任何 .lua", 3)
        body = produced[0].read_bytes()
        if not body.strip():
            return fail("上游交回空白檔", 3)
        # 上游以 latin1 寫 Lua 位元組；原樣保留，只在最前面加部分還原頭。
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(HEADER_E.encode("utf-8") + body)
        print(f"[goldzik_luraph_deob] 部分還原 {len(body)} B -> {dst.name}")
        print((proc.stdout or b"").decode("utf-8", "replace").strip())
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ironbrew_static_deob.py — 適配層（我們自己寫的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/IronBrewStaticDeobfuscator/ 裡的
Melodieshusband/IronBrew-Deobfuscator（Apache-2.0，commit b4e937ba…，
出處與逐位元組宣告見該夾 SOURCE.txt）。它的 ironbrew2/ 子模組是**純靜態**的
IronBrew 2 去虛擬化器：base-36 LZW 解壓 → XOR 金鑰與常數標籤分析 →
位元組碼反序列化 → superoperator 拆分與分類 → Lua 提升，全程把輸入當資料讀，
**從不執行受保護腳本**（上游 README 明言 runs the script: never、零外部相依）。

安全定位：
  * 靜態、不執行輸入，但上游對任意檔沒有等價性證明，且實測輸出仍帶
    Lua 5.2 goto/label 語法與未解析暫存器（r0/r2/r4…），過不了 Lua 5.1
    解析閘門；因此不進任何自動棒次列、detect 留空、不在 --static-only，
    只能由使用者手動點名 `--order ironbrew_static_deob,...`。
  * 交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * 本層不執行 Lua、不上網、不改使用者的原件。

不交檔的情形（都留非零結束碼、不寫半份檔案、不改使用者的原件）：
  * 找不到 python 或上游 CLI（1）；
  * 輸入不存在／為空／與輸出同一路徑（1，never overwrite）；
  * 上游 rc!=0（格式不認，3）；
  * 上游交回空白檔（3，避免「rc=0 卻沒還原」）；
  * 逾時 120 秒（2）。

用法：python tools/ironbrew_static_deob.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
from __future__ import annotations

import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronBrewStaticDeobfuscator"
CLI = UP / "ironbrew2" / "deobfuscator.py"
TIMEOUT = 120

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: ironbrew_static_deob (Melodieshusband/IronBrew-Deobfuscator, 靜態 IronBrew 2 去虛擬化)\n"
HEADER_C += "-- 這一步只做靜態位元組碼提升，沒有等價性證明：以下文字可能仍帶 goto 標籤與未解析暫存器，不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: ironbrew_static_deob (Melodieshusband/IronBrew-Deobfuscator, static IronBrew 2 devirtualizer)\n"
HEADER_E += "-- no equivalence proof: the text below may still contain goto labels and unresolved registers; it is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[ironbrew_static_deob] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        return fail("用法: python tools/ironbrew_static_deob.py <輸入> <輸出>", 1)
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    py = sys.executable
    if not CLI.is_file():
        return fail(f"找不到上游 CLI: {CLI}", 1)
    if not src.is_file():
        return fail(f"輸入不存在: {src}", 1)
    if src.stat().st_size == 0:
        return fail("輸入為空檔", 1)
    if src == dst:
        return fail("輸入與輸出是同一路徑，拒絕覆寫", 1)

    with tempfile.TemporaryDirectory(prefix="ironbrew_static_") as td:
        tmp_out = pathlib.Path(td) / "lifted.lua"
        cmd = [py, str(CLI), str(src), "-o", str(tmp_out)]
        try:
            proc = subprocess.run(
                cmd, cwd=str(CLI.parent), capture_output=True, timeout=TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            return fail(f"上游逾時 {TIMEOUT}s", 2)
        if proc.returncode != 0:
            tail = (proc.stdout + proc.stderr).decode("utf-8", "replace").strip().splitlines()[-4:]
            return fail(f"上游 rc={proc.returncode}: {' | '.join(tail)}", 3)
        if not tmp_out.is_file():
            return fail("上游 rc=0 但未交出任何檔案", 3)
        body = tmp_out.read_bytes()
        if not body.strip():
            return fail("上游交回空白檔", 3)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(HEADER_E.encode("utf-8") + body)
        print(f"[ironbrew_static_deob] 部分還原 {len(body)} B -> {dst.name}")
        print((proc.stdout or b"").decode("utf-8", "replace").strip())
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

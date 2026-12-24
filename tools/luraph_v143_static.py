#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""luraph_v143_static.py — 適配層（我們自己寫的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/LuraphV143Deobfuscator/ 裡的
Luraph V14.3 Deobfuscator（Apache-2.0，出處與逐位元組宣告見該夾 SOURCE.txt）。
它是**純靜態**的 Luraph v14.3 分析流水線：
  luraph_decoder.py   取出 LPH blob 常值並 base85 解成二進位
  batch_structure.py  反序列化常數池／protos、基本區塊、支配節點、
                      節點分裂，輸出 goto／nested 兩種結構化偽碼視圖
全程把輸入當資料讀，**從不執行受保護腳本**（亦不上網、不讀取被排除的真實樣本）。

安全定位：
  * 靜態、不執行輸入，但上游對任意檔沒有等價性證明，輸出是結構化偽碼
    （VM opcode、運算式、goto／nested 控制流），可能仍帶未解析常數運算元
    與不可規約跳躍，不是「您的整個程式已完整回來」的宣告；因此不進任何
    自動棒次列、detect 留空、不在 --static-only，只能由使用者手動點名
    `--order luraph_v143_static,...`。
  * 交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * 本層不執行 Lua、不上網、不改使用者的原件。

不交檔的情形（都留非零結束碼、不寫半份檔案、不改使用者的原件）：
  * 找不到 python 或上游 CLI（1）；
  * 輸入不存在／為空／與輸出同一路徑（1，never overwrite）；
  * 上游 rc!=0（格式不認，3）；
  * 上游交回空白檔（3，避免「rc=0 卻沒還原」）；
  * 逾時 120 秒（2）。

用法：python tools/luraph_v143_static.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
from __future__ import annotations

import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuraphV143Deobfuscator"
DECODER = UP / "luraph_decoder.py"
STRUCTURE = UP / "batch_structure.py"
TIMEOUT = 120

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: luraph_v143_static (Luraph V14.3 Deobfuscator, 靜態 v14.3 結構分析)\n"
HEADER_C += "-- 這一步只做靜態位元組碼與控制流提升，沒有等價性證明：以下為結構化偽碼，可能仍帶未解析常數與 goto，不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: luraph_v143_static (Luraph V14.3 Deobfuscator, static v14.3 structure analysis)\n"
HEADER_E += "-- no equivalence proof: the text below is structured pseudo-code that may still carry unresolved constants and goto; it is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[luraph_v143_static] {msg}")
    return code


def _run(py: str, script: pathlib.Path, args: list[str]) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(UP) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    return subprocess.run([py, str(script), *args], cwd=str(UP), env=env,
                          capture_output=True, timeout=TIMEOUT)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        return fail("用法: python tools/luraph_v143_static.py <輸入> <輸出>", 1)
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    py = sys.executable
    if not (DECODER.is_file() and STRUCTURE.is_file()):
        return fail(f"找不到上游 CLI: {UP}", 1)
    if not src.is_file():
        return fail(f"輸入不存在: {src}", 1)
    if src.stat().st_size == 0:
        return fail("輸入為空檔", 1)
    if src == dst:
        return fail("輸入與輸出是同一路徑，拒絕覆寫", 1)

    try:
        with tempfile.TemporaryDirectory(prefix="luraph_v143_") as td:
            tmp = pathlib.Path(td)
            decoded = tmp / "decoded.bin"
            outdir = tmp / "out"
            outdir.mkdir()
            r1 = _run(py, DECODER, [str(src), str(decoded)])
            if r1.returncode != 0 or not decoded.is_file() or decoded.stat().st_size == 0:
                return fail("上游 luraph_decoder 未解得 blob（rc="
                            f"{r1.returncode}）", 3)
            try:
                r2 = _run(py, STRUCTURE, [str(decoded), str(outdir)])
            except subprocess.TimeoutExpired:
                return fail("上游 batch_structure 逾時", 2)
            if r2.returncode != 0:
                return fail(f"上游 batch_structure 失敗（rc={r2.returncode}）", 3)
            parts = []
            for view in ("nested", "goto"):
                for f in sorted(outdir.glob(f"proto_*_{view}.txt")):
                    txt = f.read_text(encoding="utf-8", errors="replace")
                    parts.append(f"-- {f.name}\n{txt.rstrip()}\n")
            body = "\n".join(parts).strip()
            if not body:
                return fail("上游交回空白結構化輸出", 3)
    except subprocess.TimeoutExpired:
        return fail("上游逾時", 2)
    except OSError as exc:
        return fail(f"I/O 錯誤: {exc}", 1)

    dst.parent.mkdir(parents=True, exist_ok=True)
    header = HEADER_E if os.environ.get("DEOB_LANG", "").lower() == "en" else HEADER_C
    dst.write_text(header + body + "\n", encoding="utf-8")
    print(f"[luraph_v143_static] {len(body.encode('utf-8'))} B structured pseudo-code -> {dst.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

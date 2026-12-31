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
  * 2026-12-27：IronBrew2 CLI 失敗且輸入檔頭自稱 IronBrew1 時，改試同一 repo 的
    ironbrew1/ 子模組（實驗性）；成功交付時標頭註明來源，失敗回報 IB1 自己的原因。
  * 2026-12-27（runtime 後備）：IronBrew1 靜態路徑也失敗（例：columnar VM + VM 化解碼器）
    時，改叫 tools/ib1_runtime_deob.py：受控 Lua 5.4 沙盒（tools/lua54/ 內附，不給
    io/os/package/debug/load*/require、有指令數上限與逾時）跑樣本、插樁擷取 proto 指令與
    常數表，再產出反組譯報告（仍是 PARTIALLY_RESOLVED，不是原始碼級還原）。
    設 REVELUNE_IB1_RUNTIME=0 可關閉此後備。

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
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronBrewStaticDeobfuscator"
CLI = UP / "ironbrew2" / "deobfuscator.py"
CLI_IB1 = UP / "ironbrew1" / "deobfuscator.py"
TIMEOUT = 120
# IronBrew1 檔頭（2026-12-27 實測樣本：`-- this file was generated using ironbrew1`）。
IB1_SIGN = re.compile(rb"ironbrew\s*1|generated\s+using\s+ironbrew", re.I)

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

    def run_cli(cli: pathlib.Path, prefix: str):
        with tempfile.TemporaryDirectory(prefix=prefix) as td:
            out = pathlib.Path(td) / "lifted.lua"
            p = subprocess.run([py, str(cli), str(src), "-o", str(out)],
                               cwd=str(cli.parent), capture_output=True, timeout=TIMEOUT)
            return p, (out.read_bytes() if out.is_file() else b"")

    try:
        proc, body = run_cli(CLI, "ironbrew_static_")
    except subprocess.TimeoutExpired:
        return fail(f"上游逾時 {TIMEOUT}s", 2)
    ib1 = False
    ib1_tail = None
    runtime_used = False
    rt_msg = None
    if proc.returncode != 0 or not body.strip():
        # IronBrew2 CLI 吃不下 IronBrew1：同一上游 repo 另有 ironbrew1/ 子模組（實驗性、0 個可驗證樣本）。
        # 只有檔頭自稱 IronBrew1 時才試，成功就交（標頭註明 IronBrew1 實驗性引擎）；
        # 失敗則回報 IB1 自己更具體的原因（例：payload 由 VM 化 deserializer 解碼）。
        try:
            head = src.read_bytes()[:4096]
        except OSError:
            head = b""
        if CLI_IB1.is_file() and IB1_SIGN.search(head):
            try:
                p2, b2 = run_cli(CLI_IB1, "ironbrew1_")
            except subprocess.TimeoutExpired:
                p2, b2 = None, b""
            if p2 is not None and p2.returncode == 0 and b2.strip():
                proc, body, ib1 = p2, b2, True
            elif p2 is not None:
                ib1_tail = (p2.stdout + p2.stderr).decode("utf-8", "replace").strip().splitlines()[-3:]
            # 靜態 IB1 失敗 → 受控 Lua 5.4 沙盒執行期擷取 + 反組譯（可用 REVELUNE_IB1_RUNTIME=0 關閉）
            RT = HERE / "ib1_runtime_deob.py"
            if not ib1 and os.environ.get("REVELUNE_IB1_RUNTIME", "1") != "0" and RT.is_file():
                with tempfile.TemporaryDirectory(prefix="ironbrew1_rt_") as td:
                    out = pathlib.Path(td) / "rt.lua"
                    try:
                        p3 = subprocess.run([py, str(RT), str(src), str(out)],
                                            cwd=str(ROOT), capture_output=True, timeout=TIMEOUT)
                    except subprocess.TimeoutExpired:
                        p3, b3 = None, b""
                        rt_msg = f"執行期反組譯逾時 {TIMEOUT}s"
                    else:
                        b3 = out.read_bytes() if out.is_file() else b""
                    if p3 is not None and p3.returncode == 0 and b3.strip():
                        proc, body, ib1, runtime_used = p3, b3, True, True
                    elif p3 is not None:
                        tail3 = (p3.stdout + p3.stderr).decode("utf-8", "replace").strip().splitlines()[-2:]
                        rt_msg = " | ".join(tail3) or rt_msg
    if not ib1 and ib1_tail:
        extra = f"（執行期後備也失敗: {rt_msg}）" if rt_msg else ""
        return fail(f"IronBrew1 引擎失敗: {' | '.join(ib1_tail)}{extra}", 3)
    if not ib1 and proc.returncode != 0:
        tail = (proc.stdout + proc.stderr).decode("utf-8", "replace").strip().splitlines()[-4:]
        return fail(f"上游 rc={proc.returncode}: {' | '.join(tail)}", 3)
    if not body.strip():
        return fail("上游 rc=0 但未交出任何檔案或交回空白檔", 3)
    dst.parent.mkdir(parents=True, exist_ok=True)
    if runtime_used:
        body = (b"-- lift source: ironbrew_static_deob -> ib1_runtime_deob (Lua 5.4 sandbox, "
                b"runtime-assisted columnar-VM disassembly; not a source-level lift)\n") + body
    elif ib1:
        body = (b"-- lift source: ironbrew_static_deob -> ironbrew1/deobfuscator.py "
                b"(experimental IronBrew1 static path; no validated sample yet)\n") + body
    dst.write_bytes(HEADER_E.encode("utf-8") + body)
    print(f"[ironbrew_static_deob] 部分還原 {len(body)} B -> {dst.name}" + (" (IronBrew1 實驗性引擎)" if ib1 else "")
          + (" (IronBrew1 執行期反組譯)" if runtime_used else ""))
    print((proc.stdout or b"").decode("utf-8", "replace").strip())
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

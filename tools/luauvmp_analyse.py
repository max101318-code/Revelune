#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""luauvmp_analyse.py - 把 luau-vmp-deobf 的靜態容器分析接進交付檔。

這是我們自己寫的一層（純標準函式庫）：它不修改 decompiler-tools 裡那支工具，只是在暫存
目錄裡叫它自己的 CLI，把它自己量到的數字整理成 Lua 註解，**附加**在使用者檔案的尾部。

它的誠實底線：
  * 只附加註解，本體位元組逐字不動，也不動檔案開頭（品牌偵測只掃前 4096 bytes）。
  * 分析不出東西就 exit 非 0 且不寫檔：主管線照舊拿到原檔，這一步等於沒發生。
  * 它寫的是容器與 ISA 的形狀，不是還原出來的程式；報告裡不宣稱多還原了任何語句。
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
PKG = BASE / "decompiler-tools" / "2-deobfuscators" / "luau-vmp-deobf"

# 只在「這支工具自己回報」時才引用的節點名稱。不是我們的猜測。
INTERESTING_OPS = ("CALL", "RETURN", "DECSTR", "DECIMPORT")


def run_cli(args: list[str], cwd: Path, timeout: int) -> tuple[int, str]:
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": str(PKG)}
    try:
        r = subprocess.run([sys.executable, "-m", "luauvmp", *args],
                           cwd=str(cwd), timeout=timeout, env=env,
                           capture_output=True, text=True, errors="replace")
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as e:
        return 124, f"{type(e).__name__}: {e}"


def _num(text: str, label: str) -> str | None:
    m = re.search(rf"^\s*{re.escape(label)}\s*:\s*(.+?)\s*$", text, re.M)
    return m.group(1) if m else None


def analyse(src: Path) -> tuple[list[str], dict[str, str]]:
    """回傳 (註解行, 實測數字)。沒有任何可用結論時回傳 ([], {})。"""
    work = Path(tempfile.mkdtemp(prefix="luauvmp_"))
    facts: dict[str, str] = {}
    lines: list[str] = []
    try:
        rc, diag = run_cli(["luraph-diagnose", str(src)], work, 300)
        detected = (_num(diag, "detected") or "no").strip()
        layout = (_num(diag, "layout") or "-").strip()
        streams = _num(diag, "valid LPH streams") or "0"
        if detected == "yes":
            facts |= {"luraph_layout": layout, "luraph_streams": streams}
            lines.append(f"Luraph 載體：detected=yes layout={layout} "
                         f"有效 LPH 串流={streams}")
            rc2, out2 = run_cli(["luraph", str(src), "-o", "un"], work, 600)
            # -o is a basename prefix, not a directory: it wrote un.vm.lua and
            # un.bytecode.bin next to it (measured 2026-10-20).
            vm_src = work / "un.vm.lua"
            bc = work / "un.bytecode.bin"
            if rc2 == 0 and vm_src.is_file() and bc.is_file():
                facts |= {"vm_source_bytes": str(vm_src.stat().st_size),
                          "payload_bytes": str(bc.stat().st_size)}
                lines.append(f"靜態拆分結果：VM 直譯器原始碼 {vm_src.stat().st_size:,} B、"
                             f"承載位元組碼 {bc.stat().st_size:,} B（兩者都是殼的一部分，"
                             "不是您的程式本體）")
            else:
                lines.append(f"靜態拆分未成功（exit {rc2}），載體仍綁在同一檔裡")

        rc3, insp = run_cli(["inspect", str(src)], work, 600)
        loops = _num(insp, "dispatch loops")
        ops = _num(insp, "identified opcodes")
        helper = _num(insp, "string helper")
        if rc3 == 0 and loops and loops != "0":
            lines.append(f"VM 靜態分析：分派迴圈 {loops} 個、辨識出的作業碼 {ops}")
            if helper and not helper.startswith("None"):
                lines.append(f"字串解密副程式：{helper}")
            facts |= {"dispatch_loops": loops, "identified_opcodes": ops,
                      "string_helper": helper or "-"}
            spec = re.findall(r"^\s*(?:byte|word|varint) key\s*:\s*(\S+)", insp, re.M)
            if spec:
                lines.append("逐樣本導出的密鑰：" + "、".join(spec)
                             + "（同一支工具從這個檔案自己的直譯器推出來，不是內建表）")
            unhandled = re.findall(r"opcode for (\w+)", insp)
            if unhandled:
                miss = [u for u in unhandled if u in INTERESTING_OPS] or unhandled
                lines.append("尚未定位的作業碼角色：" + ", ".join(miss)
                             + "（缺這些角色時它交回的偽源碼不完整）")
                facts["unpinned_roles"] = ",".join(miss)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return lines, facts


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("用法: luauvmp_analyse.py <輸入> <輸出>", file=sys.stderr)
        return 2
    src, out = Path(argv[1]), Path(argv[2])
    if not PKG.is_dir() or not (PKG / "luauvmp").is_dir():
        print("[X] 找不到 luau-vmp-deobf 的套件目錄，這一步不執行", file=sys.stderr)
        return 3
    if not src.is_file():
        print(f"[X] 輸入不存在: {src}", file=sys.stderr)
        return 3
    try:
        body = src.read_bytes()
    except OSError as e:
        print(f"[X] 讀不到輸入（{e}）", file=sys.stderr)
        return 3
    lines, facts = analyse(src)
    if not lines:
        # 沒有可證明的結論就完全不碰這個檔案：交回非 0、不寫檔。
        print("[X] 這支檔案裡沒有靜態可拆的 Luraph 載體，也讀不出 VM 分派迴圈；"
              "這一步不交結果", file=sys.stderr)
        return 4
    head = ("-- [實測] luau-vmp-deobf 靜態容器分析（只量殼的形狀，沒有多還原任何語句）\n"
            + "".join(f"--   {ln}\n" for ln in lines))
    if facts:
        head += "--   [同價] 本體位元組逐字未改，這一段只是附加的註解\n"
    out.parent.mkdir(parents=True, exist_ok=True)
    sep = b"" if body.endswith(b"\n") or not body else b"\n"
    out.write_bytes(body + sep + head.encode("utf-8"))
    # 主管線只把子行程 stdout 的最後一行登上主控台（run_tool 的 visible(tail[-1][:160])），
    # 所以這一行要自己裝得下重點數字，而不是等別人去翻暫存目錄。
    print("[實測] 容器分析 " + "；".join(
        f"{k}={v}" for k, v in list(facts.items())[:4]) +
        f"（附加 {len(lines)} 行註解，本體 {len(body):,} B 逐字保留）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ironbrew1_fork_run.py — IronBrew1（現代 Luau VM）「原始碼級」還原適配層。

背景（2026-12-27）：
  * 樹內 `decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/`
    （luraph-v14x-v15-deobfuscator fork，見該夾 LURAPH.md / IRONBREW1.md）內建
    `obfuscators/ironbrew1/`：用 Luau AST 插樁抓 VM proto → 對 interpreter 的 handler 做
    **符號執行** → 把 VM 位元碼提升回帶真實控制流的 Luau 原始碼（變數名由使用推斷）。
    對 `samples/001_vm_like_dispatch-ib1.lua` 實測：704 B 原始碼級還原，內容與未混淆原程式
    等價（同一個 PUSH/ADD/SUB/MUL 堆疊機、同樣回傳 34）。
  * 這比 tools/ib1_runtime_deob.py 的「執行期擷取 + 反組譯報告（286 KB）」可讀得多；
    ib1_runtime_deob 仍是它抬不動時的後備（非標準 shape、插樁失敗等）。

本層做三件事（其餘交給上游 deob.py）：
  1. 先 `deob.py <input> --detect`，**只接受上游自己判定為 ironbrew1 的檔**（避免對
     IronBrew2 或其它保護誤跑成 generic 行為追蹤卻被當成還原）；
  2. `--obfuscator ironbrew1 --debug` 跑在暫存目錄，要求真的交出 `*.devirt.luau`
     （只有 devirtualization 成功才會有；失敗時上游只寫行為追蹤，這裡一律拒收、不寫半份）；
  3. 成功則在結果前加 PARTIALLY_RESOLVED 標頭（無等價性證明，封頂部分還原）再寫到指定輸出。

不連網（上游用離線假 Roblox 環境跑輸入，所以這是「執行期輔助」還原，不是純靜態）、
不改使用者原件、輸出只寫到指定路徑；可用 REVELUNE_IB1_FORK_TIMEOUT（預設 300s）調逾時。

用法：python tools/ironbrew1_fork_run.py <輸入.lua> <輸出.lua>
"""
from __future__ import annotations

import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
FORK = ROOT / "decompiler-tools" / "2-deobfuscators" / "luraph-v14x-v15-deobfuscator" / "Deobfuscator" / "deobf"
DEOB = FORK / "deob.py"
LUAU = FORK / "bin" / "luau.exe"
LUAU_AST = FORK / "bin" / "luau-ast.exe"
TIMEOUT = float(os.environ.get("REVELUNE_IB1_FORK_TIMEOUT", "300") or 300)
HEADER = (
    b"-- Devirtualization status: PARTIALLY_RESOLVED\n"
    b"-- lift source: ironbrew1_fork (luraph-v14x-v15-deobfuscator fork -> ironbrew1: Luau VM capture + symbolic execution of the VM handlers)\n"
    b"-- no equivalence proof: this is a source-level reconstruction (local names are inferred from use), not a claim that your whole program came back.\n"
)
_STATS_RE = re.compile(r"(\d+) functions, (\d+) unlifted blocks, (\d+) unstructured jumps")


def _log(msg: str) -> None:
    print(f"[ironbrew1_fork_run] {msg}")


def _tail(proc, n: int = 3) -> str:
    text = ((proc.stdout or b"") + b"\n" + (proc.stderr or b"")).decode("utf-8", "replace")
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip()]
    return " | ".join(lines[-n:])


def _detect(py: str, src: pathlib.Path):
    try:
        p = subprocess.run([py, str(DEOB), str(src), "--detect"], cwd=str(FORK),
                           capture_output=True, timeout=90)
    except subprocess.TimeoutExpired:
        return None, "detect 逾時"
    out = (p.stdout or b"").decode("utf-8", "replace").strip().splitlines()
    if p.returncode != 0 or not out:
        return None, "detect 失敗: " + _tail(p)
    cols = out[-1].split("\t")
    return (cols[0].strip() if cols else None), out[-1].strip()


def run_fork(src_path: pathlib.Path, dst_path: pathlib.Path):
    """回傳 (ok, message)。成功時把原始碼級還原（含 PARTIALLY 標頭）寫入 dst_path。"""
    for need, what in ((DEOB, "deob.py"), (LUAU, "bin/luau.exe"), (LUAU_AST, "bin/luau-ast.exe")):
        if not need.is_file():
            return False, f"找不到 {what}: {need}"
    py = sys.executable
    name, det = _detect(py, src_path)
    if name != "ironbrew1":
        return False, f"deob.py 判定不是 ironbrew1（{det or '無輸出'}），不套用 IB1 還原"

    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="ib1_fork_") as td:
        out = pathlib.Path(td) / "out.lua"
        cmd = [py, str(DEOB), str(src_path), "-o", str(out), "--obfuscator", "ironbrew1",
               "--no-pypy", "--debug", "--budget", "45", "--timeout", str(int(max(60, min(180, TIMEOUT - 60))))]
        try:
            proc = subprocess.run(cmd, cwd=str(FORK), capture_output=True, timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            return False, f"上游逾時 {TIMEOUT:.0f}s"
        dev = pathlib.Path(str(out) + ".devirt.luau")
        if proc.returncode != 0 or not dev.is_file() or dev.stat().st_size < 16:
            return False, f"上游 rc={proc.returncode} 未交出 devirt 結果: {_tail(proc)}"
        body = dev.read_bytes()
        err = (proc.stderr or b"").decode("utf-8", "replace")
        m = _STATS_RE.search(err)
        stats = f"{m.group(1)} functions, {m.group(2)} unlifted blocks, {m.group(3)} unstructured jumps" if m else ""
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_bytes(HEADER + body)
    _log(f"原始碼級還原 {len(body)} B（{stats or 'devirt 成功'}；{time.time() - t0:.1f}s）→ {dst_path.name}")
    return True, "ok"


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        _log("用法: python tools/ironbrew1_fork_run.py <輸入.lua> <輸出.lua>")
        return 1
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    if not src.is_file() or src.stat().st_size == 0:
        _log(f"輸入不存在或為空: {src}")
        return 1
    if src == dst:
        _log("輸入與輸出同一路徑，拒絕覆寫")
        return 1
    ok, msg = run_fork(src, dst)
    if not ok:
        _log(msg)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

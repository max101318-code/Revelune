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

日期鎖（`--date`）自動重試：
  * Luraph v15.0 有樣本把 `round(os.time()/1e6)`（約 11.57 天一格的桶）混進
    金鑰；mock host 預設時鐘 2025-01-01 解不開，上游會在輸出裡寫
    「it read the date (YYYY-MM-DD) … try --date <that day>」並只交回保護碼。
  * 遇到這種「日期提示 stub」時，本層自動重試：先查上游自帶的
    test/bench/reference.json（已知樣本 → 已知 --date），再試輸入檔的
    mtime（保護當天多半就是它），最後從今天往回每 11 天取一個桶、最多
    REVELUNE_GOLDZIK_DATE_SCAN 個（預設 20，0 = 關閉掃描；每次失敗約 6–7 s，
    成功約 11 s，總時間仍受上游 300 s 逾時約束）。
  * 只有 stub 明確提到日期時才掃，VM 模組／非 Luraph 檔不會白花時間。
  * 限制：若樣本同時檢查星期幾（上游 README 有 `os.date("!%A")` 的例子），
    桶掃描不保證命中；此時可用 REVELUNE_GOLDZIK_DATE=YYYY-MM-DD 指定。

不交檔的情形（都留非零結束碼、不寫半份檔案、不改使用者的原件）：
  * 找不到 node 或上游 deob.js（1）；
  * 輸入不存在／為空／與輸出同一路徑（1，never overwrite）；
  * 上游 rc 不在 {0,1}（用法錯誤、崩潰），或 rc∈{0,1} 但沒交出檔案（3）；
  * 只交出「保護碼 stub」（且非日期提示，或日期掃描全部失敗）（3）；
  * 上游交回空白檔（3，避免「rc=0 卻沒還原」）；
  * 逾時（2）。

上游結束碼語義（deob.js `entries.every(wentWell) ? 0 : 1`）：0 = 全部函式完整
還原；1 = 有函式有缺口（incomplete）或只到保護碼。rc=1 但輸出是真碼時要收
（2026-12-26 實測 sample/9eccab05cff67267.lua：`--date 2026-08-17` 下 10.8 s
交回 49,551 B、127/129 函式，rc=1；舊版把它當失敗丟掉 → UNRESOLVED）。

用法：python tools/goldzik_luraph_deob.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
from __future__ import annotations

import datetime
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "GoldzikLuraphDeobfuscator"
CLI = UP / "deob.js"
REFERENCE = UP / "test" / "bench" / "reference.json"
TIMEOUT = 600

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: goldzik_luraph_deob (goldzik1/luraph-deobfuscator, 偏求值去虛擬化)\n"
HEADER_C += "-- 這一步以隔離 JS 模擬環境對 Luraph VM 做偏求值，沒有等價性證明：以下文字不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: goldzik_luraph_deob (goldzik1/luraph-deobfuscator, partial-evaluation devirtualizer)\n"
HEADER_E += "-- no equivalence proof: the text below is a reconstruction, not a claim that your whole program came back.\n"

# 上游「只到保護碼」的 stub 第一行（見 lib/pipeline.js）；日期提示字串（見 lib/vm/bootstrap.js whyItEnded）。
STUB_HEAD = "Only the protection code was recovered"
DATE_HINT = re.compile(r"try --date|it read the date \(", re.I)


def fail(msg: str, code: int = 1) -> int:
    print(f"[goldzik_luraph_deob] {msg}")
    return code


def is_stub(body: bytes) -> bool:
    head = body[:600].decode("utf-8", "replace")
    return STUB_HEAD in head


def date_hint(proc: subprocess.CompletedProcess, body: bytes) -> bool:
    text = (proc.stdout or b"").decode("utf-8", "replace") + (proc.stderr or b"").decode("utf-8", "replace")
    if DATE_HINT.search(text):
        return True
    return is_stub(body) and bool(DATE_HINT.search(body[:1200].decode("utf-8", "replace")))


def reference_dates(src: pathlib.Path) -> list[str]:
    """上游 test/bench/reference.json 內對這個檔記載過的 --date（已知樣本）。

    比對兩條路：檔名相同；或同一個 basename 的樣本就在本樹 sample/ 下且位元組數相同
    —— 主管線會把輸入複製成暫存名（staged copy）再交給引擎，那時檔名已經不是原名，
    只剩大小可以對（2026-12-27 實測：9eccab 在 --hook 管線內因檔名被換掉，查不到
    2026-08-17，白掃了 16 個桶、多花約 110 s）。
    """
    out: list[str] = []
    try:
        data = json.loads(REFERENCE.read_text(encoding="utf-8"))
    except Exception:
        return out
    try:
        size = src.stat().st_size
    except OSError:
        size = -1
    for pair in data.get("pairs", []) if isinstance(data, dict) else []:
        base = os.path.basename(str(pair.get("sample", "")))
        same = base == src.name
        if not same and size > 0:
            local = ROOT / "sample" / base
            try:
                same = local.is_file() and local.stat().st_size == size
            except OSError:
                same = False
        if not same:
            continue
        opts = pair.get("options") or []
        for i, o in enumerate(opts):
            if o == "--date" and i + 1 < len(opts) and re.match(r"^\d{4}-\d{2}-\d{2}$", str(opts[i + 1])):
                d = str(opts[i + 1])
                if d not in out:
                    out.append(d)
    return out


def scan_dates(src: pathlib.Path) -> list[str]:
    """候選日期（去重保序）：reference → 環境指定 → mtime（含往前 3 個桶）→ 今天往回每 11 天。"""
    cand: list[str] = []

    def add(d: str) -> None:
        if re.match(r"^\d{4}-\d{2}-\d{2}$", d) and d not in cand:
            cand.append(d)

    for d in reference_dates(src):
        add(d)
    env_d = os.environ.get("REVELUNE_GOLDZIK_DATE", "").strip()
    if env_d:
        add(env_d)
    try:
        mt = datetime.datetime.fromtimestamp(src.stat().st_mtime, datetime.timezone.utc).date()
    except Exception:
        mt = datetime.datetime.now(datetime.timezone.utc).date()
    for k in range(4):
        add((mt - datetime.timedelta(days=11 * k)).isoformat())
    try:
        n = int(os.environ.get("REVELUNE_GOLDZIK_DATE_SCAN", "20"))
    except ValueError:
        n = 20
    today = datetime.datetime.now(datetime.timezone.utc).date()
    for k in range(max(0, n)):
        add((today - datetime.timedelta(days=11 * k)).isoformat())
    return cand


def run_upstream(node: str, src: pathlib.Path, extra: list[str], timeout: float) -> tuple[subprocess.CompletedProcess, bytes]:
    """跑一次上游；回傳 (proc, 交回的 .lua 位元組或 b'')。每次用全新臨時目錄。"""
    with tempfile.TemporaryDirectory(prefix="goldzik_luraph_") as td:
        tmp = pathlib.Path(td)
        # 上游 planFiles 把「不存在且無尾斜線」的 -o 當單檔目標，刻意補尾斜線強制目錄模式。
        cmd = [node, str(CLI), str(src), "-o", str(tmp) + os.sep, "-j", "1"] + extra
        proc = subprocess.run(
            cmd, cwd=str(UP), capture_output=True, timeout=timeout,
            env={**os.environ, "NODE_OPTIONS": os.environ.get("NODE_OPTIONS", "")},
        )
        produced = sorted(tmp.glob("*.lua"))
        body = produced[0].read_bytes() if produced else b""
        return proc, body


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

    started = datetime.datetime.now().timestamp()
    budget = TIMEOUT

    def remaining() -> float:
        return budget - (datetime.datetime.now().timestamp() - started)

    # 第一跑：上游預設時鐘（2025-01-01）。
    try:
        proc, body = run_upstream(node, src, [], remaining())
    except subprocess.TimeoutExpired:
        return fail(f"上游逾時 {TIMEOUT}s", 2)
    used_date = ""
    attempts = 1
    tail = (proc.stdout + proc.stderr).decode("utf-8", "replace").strip().splitlines()[-4:]

    # 日期鎖：只交回保護碼 stub 且明確提到日期 → 依候選日期重試（見檔頭說明）。
    if date_hint(proc, body) and is_stub(body):
        for d in scan_dates(src):
            if remaining() < 20:
                break
            attempts += 1
            try:
                p2, b2 = run_upstream(node, src, ["--date", d], remaining())
            except subprocess.TimeoutExpired:
                break
            if p2.returncode in (0, 1) and b2.strip() and not is_stub(b2):
                proc, body, used_date = p2, b2, d
                break
            if p2.returncode not in (0, 1):
                # 用法錯誤之類，換日期也沒用
                break
            proc, body = p2, b2
            tail = (p2.stdout + p2.stderr).decode("utf-8", "replace").strip().splitlines()[-4:]

    if proc.returncode not in (0, 1):
        return fail(f"上游 rc={proc.returncode}: {' | '.join(tail)}", 3)
    if not body.strip():
        return fail(f"上游 rc={proc.returncode} 但未交出任何 .lua: {' | '.join(tail)}", 3)
    if is_stub(body):
        if date_hint(proc, body):
            return fail(
                f"日期鎖樣本：試了 {attempts} 個日期仍未解開（可用 REVELUNE_GOLDZIK_DATE=YYYY-MM-DD 指定保護日、"
                f"或 REVELUNE_GOLDZIK_DATE_SCAN=N 加大掃描）: {' | '.join(tail)}", 3)
        return fail(f"上游只交回保護碼（非日期鎖）: {' | '.join(tail)}", 3)

    # 上游以 latin1 寫 Lua 位元組；原樣保留，只在最前面加部分還原頭。
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(HEADER_E.encode("utf-8") + body)
    note = f"（--date {used_date}，試 {attempts} 次）" if used_date else ""
    if proc.returncode == 1:
        note += "（上游 rc=1：部分函式有缺口）"
    print(f"[goldzik_luraph_deob] 部分還原 {len(body)} B -> {dst.name}{note}")
    print((proc.stdout or b"").decode("utf-8", "replace").strip())
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

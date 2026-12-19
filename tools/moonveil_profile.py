#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tools/moonveil_profile.py - 把 MoonveilProfileToolkit 的 2.0.26 引擎接進交付鏈。

我們自己寫的一層（純標準函式庫）：不改 decompiler-tools 裡那支工具，只在暫存目錄裡叫它
自己的 CLI、讀它自己印的 JSON 自報，然後把狀態行放在交回的檔案最前面——和 MoonVeilDeobfuscator
旁那支 moonveil_lift.py 同一種形狀（`-- Devirtualization status: <TOKEN>`）。

為什麼狀態封頂在部分還原：這個引擎自己寫著 `recovered_unverified`，README 也寫著它沒有
一般等價性證明器（`--require-verified` 在它手上永遠不交檔）。它漏掉一條語句和它還原一條語句，
對它自己沒有區別，所以這一層的結果由派工標成 unproven_lift，檔案自報部分還原。

exit code（選成「品牌不對的輸入絕不會披著這台引擎的名字交檔」）：
  0  引擎交回檔案，且它自己的 status=recovered_unverified → <output> = 我們的檔頭 + 引擎的位元組
  2  引擎拒絕或這一步拒絕（status 不是 recovered_unverified、非零結束、本機沒有 Node.js、輸入
     不存在、引擎副本不在樹上、輸入超過引擎自己的 2 MiB 上限、呼叫不出去或逾時、以及
     <output> 就是 <input> 本身——最後兩者也是「照實拒絕、不寫檔」）
  3  引擎結束 0 卻沒有檔案（防禦用：引擎自己印 recovered_unverified 卻沒落盤；本輪三筆實測
     沒有一筆走到這支，所以它是契約的一邊，不是觀察到的下場）

大小上限是引擎的，不是我們的：`moonveil/front.py` 寫死 MAX_INPUT = 2 MiB，超過就
`Unsupported("Input exceeds the 2 MiB limit")`，於是這一步回 2 且**不寫任何檔**。所以「拖一支
2.1 MB 的 MoonVeil 2.0.26」拿到的不是這台引擎的半成品，而是原檔照棒次交給下一個步驟。

這一步不執行輸入：引擎自己聲明 payload_executed=false（純靜態 AST 直譯）。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
PKG = BASE / "decompiler-tools" / "2-deobfuscators" / "MoonveilProfileToolkit"
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"

ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home)/)[^\r\n\"']*")

# 只有引擎自己印的這幾格可以進檔頭：數字，不是我們的推測。
REPORT_FIELDS = (
    ("profile", "profile"),
    ("constants_decoded", "解出的常數"),
    ("functions_structured", "結構化的函式"),
    ("states_accounted_for", "交代到的狀態"),
    ("decoder_exports_discovered", "找到的解碼器匯出"),
    ("pure_interpreter_steps", "純直譯步數"),
    ("input_bytes", "輸入位元組"),
    ("output_bytes", "自報源碼位元組"),
)


def as_text(raw) -> str:
    """子行程的輸出，不論它是 bytes、str 或根本沒說話。"""
    if isinstance(raw, bytes):
        return raw.decode("utf-8", errors="replace")
    return raw or ""


def parse_report(stdout: str) -> dict:
    """引擎把狀態印成一行 JSON。取最後一筆解析得動的，其他訊息不影響判定。"""
    for line in reversed(stdout.strip().splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict):
            return data
    return {}


def redact(text: str) -> str:
    """檔頭裡不出現任何本機絕對路徑（這一檔是要交給使用者的）。"""
    return ABSOLUTE_PATH.sub("<這一步用的暫存檔，已刪除>", text or "")


def build_header(report: dict, in_size: int, body_len: int) -> str:
    facts = []
    for key, label in REPORT_FIELDS:
        val = report.get(key)
        if val is None:
            continue
        val = f"{int(val):,}" if isinstance(val, int) else str(val)
        facts.append(f"{label}={val}")
    fixed = [
        STATUS_LINE,
        "-- 提升來源: MoonveilProfileToolkit 0.1.0（vendored 副本"
        " decompiler-tools/2-deobfuscators/MoonveilProfileToolkit，MIT；"
        "上游 commit f2fcc68b）",
        "-- 引擎自報: " + ("、".join(facts) if facts else "（這個引擎沒有留下自報行）"),
        "-- 狀態封頂的原因: 這一步交回的是引擎自己標為 `recovered_unverified` 的來源碼——"
        "它沒有等價性證明器，也沒有執行過原殼，所以它漏掉的語句不會出現在這裡、"
        "也不會被任何後續步驟補回來。它只認它分析過的那一個結構家族"
        f"（profile={redact(str(report.get('profile', '未回報')))}），"
        "不是所有掛 MoonVeil 2.0.26 名字的檔；混淆前就消失的原始變數名與註解找不回來。",
    ]
    # 這一行要同時寫「引擎在碟上留下多少」與「含我們檔頭後整個檔案多少」，而檔頭那一格自己也算在
    # 檔頭裡。先用上一輪的長度算、再把算出來的字串放回去，直到它不再變動：印出來的兩個數字都是量的，
    # 不是估的（上一版只印引擎那半，讀的人會以為交付的檔案比實際上的小 1,028 B）。
    # 引擎自報的 output_bytes 是它自己那段源碼的長度，不含它在檔案最前面寫的那行 -- Input SHA-256:
    # （實測差 83 B = 那 18 + 64 + 換行 三個數加起來的長度），所以這裡的數字一律以碟上為準。
    account = "-- 引擎在碟上寫出多少位元組，要交檔這一刻才算得準。"
    for _ in range(6):
        header = "\n".join(fixed[:3] + [account] + fixed[3:]) + "\n"
        head_bytes = len(header.encode("utf-8"))
        nxt = (f"-- 引擎在它自己那個檔案裡寫出 {body_len:,} B（它自報的 output_bytes 少了它那行 "
               f"-- Input SHA-256: 記號）；這一層另加 {head_bytes:,} B 的說明檔頭，"
               f"所以這一個檔案共 {body_len + head_bytes:,} B；輸入 {in_size:,} B。")
        if nxt == account:
            return header
        account = nxt
    return "\n".join(fixed[:3] + [account] + fixed[3:]) + "\n"


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: python tools/moonveil_profile.py <input> <output> [seconds]",
              file=sys.stderr)
        return 2
    src, dst = Path(argv[1]).resolve(), Path(argv[2]).resolve()
    seconds = 180
    if len(argv) > 3:
        try:
            seconds = max(1, min(300, int(argv[3])))
        except ValueError:
            pass
    if not src.is_file():
        print(f"error: no such input file: {src}", file=sys.stderr)
        return 2
    if src == dst or (dst.exists() and src.samefile(dst)):
        # 交檔這一筆寫的是「我們的檔頭 + 引擎的源碼」。如果那條路徑就是輸入本身，寫下去等於
        # 把使用者那支殼換成一份 unproven_lift 的還原稿——而這個引擎自己寫著沒有等價性證明器，
        # 所以它漏掉的語句永遠不會在交付裡出現。不可逆的覆寫只能在腳本裡硬拒，不能指望每個
        # caller 都記得傳對第二個參數。
        print(f"error: input and output are the same file ({redact(str(dst))}); refusing to "
              f"overwrite your original with an unverified lift", file=sys.stderr)
        return 2
    if not (PKG / "moonveil" / "__main__.py").is_file():
        print("error: 隨附的引擎副本不在樹上（decompiler-tools/2-deobfuscators/"
              "MoonveilProfileToolkit/moonveil），這一步不交檔。", file=sys.stderr)
        return 2
    if shutil.which("node") is None:
        # 引擎的 Lua parser 是隨附的 luaparse，跑在 Node 上；缺 Node 就照實拒絕，
        # 不準把「解一半」當成結果交出去。
        print("error: 本機找不到 Node.js；這個引擎的解析器需要它（README_ENGINES.md 有記）。",
              file=sys.stderr)
        return 2

    work = Path(tempfile.mkdtemp(prefix="moonveil-profile-"))
    out = work / "recovered.lua"
    cmd = [sys.executable, "-m", "moonveil", "deobfuscate", str(src),
           "-o", str(out), "--seconds", str(seconds), "--force"]
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": str(PKG)}
    try:
        r = subprocess.run(cmd, cwd=str(PKG), capture_output=True, timeout=seconds + 240,
                           env=env)
        report = parse_report(as_text(r.stdout))
        err = as_text(r.stderr)
        body = out.read_bytes() if out.is_file() else b""
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"error: the engine could not be run: {e}", file=sys.stderr)
        return 2
    finally:
        shutil.rmtree(work, ignore_errors=True)

    status = str(report.get("status", ""))
    if r.returncode != 0 or status != "recovered_unverified" or not body:
        # 引擎自己的拒絕理由進 stderr；不發明檔案，讓下一個步驟照舊拿到原檔。
        print(f"引擎沒有交回源碼（status={status or '無自報'} rc={r.returncode} "
              f"file={'有' if body else '無'}）", file=sys.stderr)
        if err.strip():
            sys.stderr.write(redact(err)[:2000])
        if r.returncode == 0 and status == "recovered_unverified" and not body:
            return 3
        return 2

    header = build_header(report, src.stat().st_size, len(body))
    dst.parent.mkdir(parents=True, exist_ok=True)
    with dst.open("wb") as fh:
        fh.write(header.encode("utf-8"))
        fh.write(body)
    print(redact(json.dumps(report, ensure_ascii=False))[:600])
    print(f"wrapped: {len(body):,} B lifted -> {dst.stat().st_size:,} B written "
          f"with a status header")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

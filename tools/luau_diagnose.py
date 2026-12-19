# -*- coding: utf-8 -*-
"""Luau 語意檢查器（我們這一側的外層，純標準函式庫；上游是 decompiler-tools 裡的 luau-decompiler.exe）。

它做的事只有一件：把一份 Luau 位元組碼交給上游的 `diagnose` 子命令 —— 上游自己把那條命令說明
寫成 "report every semantic finding (Wrong + Suspicious)"，並講明 **Wrong 是可證明的缺陷、
Suspicious 只是丟值／投機風險的候選、不計入語料缺陷率** —— 然後把判定寫成一份 JSON。
**它不去虛擬化、不把任何東西反編譯成原始碼、也不執行輸入**，所以它永遠不參與交付的排名，
使用者要它得用 `--order luau_diagnose,...` 自己點名（理由就在這一段）。

為什麼值得進樹：這棵樹原本的 Luau 閘門只問「交回的文字開不開得起來」（bin/luau-ast 只解析），
所以「看得懂卻是錯了」這一站沒有任何數字。2026-11-07 用這一層外層對本樹看得到的 29 支 Luau
chunk 逐支實測（scratch/p691_luau_diagnose_works.log，3.6 秒跑完 29 支）：**1 支**被上游點名
**1 條可證明缺陷**（`Unluau.Test/Binary/BinaryExpressionSimple.luau` 的
`[branch_local_discarded]`，第 3 行：分支把值寫進一個新的區域變數、`x` 自己從未拿到它），
另外 **28 支**兩類計數都是 0（它自己那行寫 `no provable defect and no suspicious candidate`）。
同一支連跑兩次報表逐位元組相同；餵一支真 Luraph 源碼它印 `Error: unsupported bytecode version 45`
而**結束碼仍然是 0**，所以這一層不看結束碼、看交回的形狀，讀不到計數句就不交檔並非零結束。

上游這一步的結束碼在「認不出這份檔案」時仍是 0（實測：餵一支 Luraph 源碼它印
`Error: unsupported bytecode version 45 (expected 3-9)` 然後 rc=0），所以這一步的成敗**不看結束碼、
看它交回的形狀**：第一行要能讀出 `N provable defect(s), M suspicious candidate(s)`。

不交檔的兩種情形（都留非零結束碼，不寫半份檔案）：
  * 上游印出 `Error:`（不是 Luau 位元組碼、或 BCVersion 超出它的支援）；
  * 交回的文字沒有一句計數，我們無法把它讀成判定清單。

用法：python tools/luau_diagnose.py <輸入檔案> <主管線替這一步保留的輸出檔路徑>
報告寫在同樣的位置、副檔名換成 .json。
"""
import hashlib
import json
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
DEC = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" / "bin" / (
    "luau-decompiler.exe" if sys.platform == "win32" else "luau-decompiler")

# `path/to.lua: 1 provable defect(s), 0 suspicious candidate(s)` - the sentence upstream's own
# batch report is built from. Anything without it is not a findings list we may quote.
COUNT_RE = re.compile(r":\s*(\d+)\s+provable defect\(s\),\s*(\d+)\s+suspicious candidate\(s\)")
# `  [branch_local_discarded] <where>  (-)` - one indented bullet per finding, under the
# `WRONG (provable defects):` / `SUSPICIOUS (...)` banner it belongs to.
ITEM_RE = re.compile(r"^\s{2,}\[([a-z0-9_]+)\]\s*(.*)$")
BANNER_RE = re.compile(r"^(WRONG|SUSPICIOUS)\b")


def fail(msg: str) -> int:
    print(f"[luau_diagnose] {msg}")
    return 1


def parse(text: str):
    """(counts line match, [(kind, rule, where), ...]) - the shape upstream writes, read here
    without re-implementing any of its checks."""
    counts = None
    kind = ""
    items = []
    for ln in text.splitlines():
        if counts is None:
            m = COUNT_RE.search(ln)
            if m:
                counts = (int(m.group(1)), int(m.group(2)))
                continue
        b = BANNER_RE.match(ln.strip())
        if b:
            kind = b.group(1).lower()
            continue
        it = ITEM_RE.match(ln)
        if it and kind:
            items.append((kind, it.group(1), it.group(2).strip()[:200]))
    return counts, items


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/luau_diagnose.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not DEC.is_file():
        return fail(f"這棵樹沒有 {DEC.name}（它在 decompiler-tools/1-bytecode-decompilers/"
                    f"luau-decompiler/bin/）")
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")

    try:
        p = subprocess.run([str(DEC), "diagnose", str(src)],
                           capture_output=True, timeout=300)
    except (OSError, subprocess.TimeoutExpired) as e:
        return fail(f"呼叫上游失敗：{e}")
    text = ((p.stdout or b"") + b"\n" + (p.stderr or b"")).decode("utf-8", "replace")
    lines = [ln.rstrip() for ln in text.splitlines()]
    if any(ln.startswith("Error:") for ln in lines):
        why = [ln for ln in lines if ln.startswith("Error:")][0]
        return fail(f"上游對這一份沒有判定（{why[len('Error:'):].strip()[:120]}）-> 不交檔")
    counts, items = parse(text)
    if counts is None:
        tail = [ln for ln in lines if ln][-1:] or ["無訊息"]
        return fail(f"交回的形狀讀不出計數句（最後一行：{tail[0][:120]}）-> 不交檔")

    # 為什麼每一支都要再問一次 `info`（這一層自己抓到的自己的坑，2026-11-07）：那 28 支的 0 不能一律
    # 讀成「檢查過、乾淨」。實測三支 BCVersion 12 的 fixture，`diagnose` 對每一支都回
    # `0 provable defect(s), 0 suspicious candidate(s)`，而同一支 exe 的 `info` 對同樣那三支自己寫著
    # `bytecode version 12 parses but the lifter models Roblox opcodes, which diverge from upstream
    # at opcode >= 84 ... decoding a feedback-carrying chunk would emit plausible-but-wrong code`。
    # 也就是 v10+ 那一側的 0 是「這一版沒有可比的東西」，不是「比過且乾淨」；把兩種 0 用同一句話交給
    # 使用者，就是這一層自己製造一個不實宣稱（#313 那一型）。
    try:
        q = subprocess.run([str(DEC), "info", str(src)], capture_output=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        return fail(f"呼叫上游 info 失敗：{e}")
    info_lines = [ln.rstrip() for ln in
                  ((q.stdout or b"") + b"\n" + (q.stderr or b"")).decode("utf-8", "replace").splitlines()
                  if ln.strip()]
    version_modelled = q.returncode == 0 and not any(ln.startswith("Error:") for ln in info_lines)
    declined = "" if version_modelled else (info_lines[-1:] or ["(上游沒有輸出)"])[0][:400]

    report = {
        "tool": "luau-decompiler diagnose",
        "input": {"name": src.name, "bytes": src.stat().st_size,
                  "sha256": hashlib.sha256(src.read_bytes()).hexdigest()},
        "upstream_returncode": p.returncode,
        "counts": {"provable_defects": counts[0], "suspicious_candidates": counts[1]},
        "findings": [{"kind": k, "rule": r, "where": w} for k, r, w in items],
        # 這一欄才是可以拿來說「檢查過」的那一欄：上游既認得這一版、兩個計數又都是 0。
        # 兩個計數為 0 但上游自己不建模這一版時它是 false，講出來就必須是下面那句拒絕原文。
        "verified_clean": bool(version_modelled and counts == (0, 0)),
        "upstream_models_this_version": version_modelled,
        "upstream_declines_this_version": declined,
        "upstream's own rule": "Wrong findings are provable defects; Suspicious findings are "
                               "dropped-value / gaming-risk candidates that never count toward "
                               "the corpus defect rate.",
        "executed_input": False,
        "this file is a FINDINGS report": "它不是反編譯出來的原始碼，也沒有執行輸入",
    }
    if (counts[0], counts[1]) != (sum(1 for k, _, _ in items if k == "wrong"),
                                  sum(1 for k, _, _ in items if k == "suspicious")):
        # upstream says one number and writes another number of bullets: quote both, never a
        # count we derived ourselves.
        report["count/line disagreement"] = {"counts": list(counts), "bullets": len(items)}
    dest = out.with_suffix(".json")
    dest.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"       [luau_diagnose] 可證明缺陷 {counts[0]} 條、可疑 {counts[1]} 條"
          f"{'（這一版它有可比的東西，0 就是 0）' if version_modelled else '（注意：上游對這一版自己不建模，那兩顆 0 不等於檢查過）'}"
          f"（報表：{dest.name}，{dest.stat().st_size:,} B；這一檔只講判定，"
          f"不交原始碼、也沒有執行輸入）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

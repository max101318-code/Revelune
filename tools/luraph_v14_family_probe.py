#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""luraph_v14_family_probe.py — Luraph v14.7/8/9 家族探測（clean-room 獨立重寫）。

吸收「橫幅版本→發行家族比對」與「無橫幅 VM 形狀啟發式」兩類方法思路，
但實作／命名／正規表達式／護欄／報告格式全自撰，不逐位元組複製任何無授權原始碼，
不執行輸入、不上網、不碰真實樣本。

方法：
  * 橫幅：在 src/signatures.json 的 node_pipeline.luraph_header_window 視窗內
    比對自報版本橫幅，映射到 14.7／14.8／14.9 三個發行家族；精確相符給 1.0，
    同為 14.x 但非這三族給 0.15，其它主版本給 0.0。視窗單一來源，不回到字面 500。
  * 無橫幅形狀：VM 物件表直接開頭（return({ ＋ bit32）偏向 14.7；
    init wrapper 開頭（local init = (function(... ＋ return({）偏向 14.8／14.9。

誠實限制：
  * 只做靜態啟發式家族歸屬，不是語義還原，也不是等價證明；
  * 14.8 與 14.9 的無橫幅形狀相同，兩者不可靜態區分時如實並列；
  * 全程封頂 PARTIALLY_RESOLVED／unproven_lift，opt-in 工具，不進自動鏈。

用法：
  python tools/luraph_v14_family_probe.py <輸入.lua> <輸出.json>
  python tools/luraph_v14_family_probe.py --self-test
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIG = ROOT / "src" / "signatures.json"

MAX_INPUT = 8 * 1024 * 1024
HEAD_WINDOW = 4000     # 無橫幅形狀：開頭形狀視窗
BIT32_WINDOW = 100000  # 無橫幅形狀：bit32 參照視窗
RETURN_WINDOW = 20000  # 無橫幅形狀：return({ 參照視窗
FAMILIES = ("14.7", "14.8", "14.9")

# 自撰橫幅正規式：與生產 detect.js／core plugin 共讀同一個視窗數字，不共寫判定邏輯
BANNER_RE = re.compile(
    r"This\s+file\s+was\s+protected\s+using\s+Luraph\s+Obfuscator\s+v?(\d+(?:\.\d+)+)(?![\w.])",
    re.I,
)
FAMILY_RE = re.compile(r"v?(14\.[789])(?:\.\d+)?", re.I)


def header_window() -> int:
    """單一來源：讀 src/signatures.json 的 node_pipeline.luraph_header_window。"""
    data = json.loads(SIG.read_text(encoding="utf-8"))
    val = data["node_pipeline"]["luraph_header_window"]
    if not isinstance(val, int) or val <= 0:
        raise ValueError("luraph_header_window 非正整數")
    return val


def release_for(version: str) -> str | None:
    """把自報版本映射到 14.7／14.8／14.9；其它回 None。"""
    m = FAMILY_RE.fullmatch(str(version or "").strip())
    return m.group(1) if m else None


def banner_confidence(source: str, family: str) -> float | None:
    """橫幅分支置信度；沒有可辨橫幅回 None，讓呼叫端走形狀分支。"""
    m = BANNER_RE.search(source[:header_window()])
    if m is None:
        return None
    found = m.group(1)
    if release_for(found) == family:
        return 1.0
    return 0.15 if found.startswith("14.") else 0.0


def shape_confidence(source: str, family: str) -> float:
    """無橫幅形狀分支置信度（純字首與字串命中，零執行）。"""
    lead = source.lstrip()[:HEAD_WINDOW]
    obj_table = lead.startswith("return({")
    init_wrap = lead.startswith("local init = (function(...")
    has_bit32 = "bit32" in source[:BIT32_WINDOW]
    has_return = "return({" in source[:RETURN_WINDOW]
    if family == "14.7":
        if obj_table and has_bit32:
            return 0.80
        if init_wrap and has_return:
            return 0.38
        return 0.0
    # 14.8 與 14.9 形狀相同
    if init_wrap and has_return:
        return 0.82
    if obj_table and has_bit32:
        return 0.42
    return 0.0


def probe(source: str) -> dict:
    """回傳三家族的置信度表與歸屬結論；封頂 PARTIALLY_RESOLVED／unproven_lift。"""
    if not isinstance(source, str) or not source:
        raise ValueError("空輸入")
    if len(source) > MAX_INPUT:
        raise ValueError("輸入超過大小上限")
    win = header_window()
    banner = BANNER_RE.search(source[:win])
    scores = {}
    for fam in FAMILIES:
        bc = banner_confidence(source, fam)
        scores[fam] = bc if bc is not None else shape_confidence(source, fam)
    best = max(scores, key=lambda k: scores[k])
    top = scores[best]
    tied = sorted(f for f, s in scores.items() if s == top and s > 0)
    tied_fams = tied if len(tied) > 1 else None
    return {
        "status": "PARTIALLY_RESOLVED",
        "unproven_lift": True,
        "source": "static:banner+shape-heuristic",
        "no_equivalence_proof": True,
        "header_window": win,
        "banner_version": banner.group(1) if banner else None,
        "confidence": scores,
        "family": (best if top > 0 and tied_fams is None else None),
        "tied_families": tied_fams,
        "method": "banner" if banner else "shape",
        "notes": "僅靜態家族歸屬，非語義還原或等價證明；14.8/14.9 無橫幅形狀不可靜態區分",
    }


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[1] == "--self-test":
        return self_test()
    if len(argv) != 3:
        print("用法: python tools/luraph_v14_family_probe.py <輸入.lua> <輸出.json>", file=sys.stderr)
        return 2
    src_p, dst_p = Path(argv[1]), Path(argv[2])
    if src_p.resolve() == dst_p.resolve():
        print("fail-closed: 輸入與輸出不可同路徑", file=sys.stderr)
        return 2
    try:
        if not src_p.is_file() or src_p.stat().st_size > MAX_INPUT:
            print("fail-closed: 輸入不存在或超限", file=sys.stderr)
            return 2
        raw = src_p.read_text(encoding="latin-1")
        rep = probe(raw)
    except (ValueError, OSError, KeyError, json.JSONDecodeError) as e:
        print(f"fail-closed: {e}", file=sys.stderr)
        return 2
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    dst_p.write_text(json.dumps(rep, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({"status": rep["status"], "family": rep["family"],
                      "confidence": rep["confidence"], "method": rep["method"]},
                     ensure_ascii=False))
    return 0


def self_test() -> int:
    cases = [
        ("-- This file was protected using Luraph Obfuscator v14.7.1\nreturn({", "14.7", "banner"),
        ("-- This file was protected using Luraph Obfuscator v14.8\nreturn({", "14.8", "banner"),
        ("-- This file was protected using Luraph Obfuscator v14.9.3\nreturn({", "14.9", "banner"),
        ("return({[1]=bit32.bxor})", "14.7", "shape"),
        ("local init = (function(...) return({}) end)()", None, "shape"),
        ("print('hello')", None, "shape"),
    ]
    for src, fam, method in cases:
        r = probe(src)
        assert r["method"] == method, (src[:40], r)
        assert r["family"] == fam, (src[:40], r)
        assert r["status"] == "PARTIALLY_RESOLVED" and r["unproven_lift"]
    # 14.8/14.9 無橫幅形狀應並列
    r = probe("local init = (function(...) return({}) end)()")
    assert r["confidence"]["14.8"] == r["confidence"]["14.9"] == 0.82
    assert r["confidence"]["14.7"] == 0.38
    # 視窗單一來源
    assert header_window() == json.loads(SIG.read_text(encoding="utf-8"))["node_pipeline"]["luraph_header_window"]
    print("SELF_TEST OK", len(cases), "cases")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

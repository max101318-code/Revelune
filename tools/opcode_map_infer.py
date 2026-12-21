# -*- coding: utf-8 -*-
"""tools/opcode_map_infer.py — 靜態 VM opcode 區間推導器（五階段路線階段二前置）。

現況：`tools/luauvmp_analyse.py` 只引用上游工具自報的 `identified opcodes`，
我們自己沒有從混淆檔推導 opcode 映射的能力。本工具補上那一層，而且是**純靜態**：
它讀文字、不 loadstring、不執行使用者的 Lua、不上網、不改寫輸入檔。

它證明的是什麼（範圍很窄，別擴大）：
  * 很多 VM 用一棵二分判定樹選 handler：`while true do if e<=7 then if e<=3 ...`。
    本工具把同一個 selector 的所有 `if/elseif e<=N then` 比較抓出來，排序後推出
    selector 把整數空間切成哪些區間。邊界全部來自**這個檔自己的比較**，不是內建表。
  * 它**不**辨識 opcode 語義（哪個 opcode 做什麼），**不**宣稱完整還原，
    **不**把區間當成已證明的指令映射。confidence=proven 只表示區間劃分可靜態證明。

fail-closed（證據不夠就交 unproven，不猜）：
  * 找不到 dispatch 迴圈、selector 不到兩個閾值、selector 在迴圈裡沒有反覆被指派、
    比較方向混用、或非數字比較 → unproven / partial，不輸出區間映射。

拒收／不交檔的情形（非零結束、不寫報告、不動使用者原件）：
  * 輸入不存在、不是 UTF-8 文字、報告路徑等於輸入檔、報告寫入失敗。

用法：
  python tools/opcode_map_infer.py <輸入.lua> [--json <報告.json>] [--text] [--window N]
  python tools/opcode_map_infer.py --self-test
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TOOL_VERSION = "1.0"

HONESTY = (
    "本工具只證明 selector 把整數空間切成哪些區間，邊界來自該檔自己的 if/elseif 比較，"
    "不是內建 opcode 表。它只處理 <= 與 < 兩種比較（>= / > 不進映射），"
    "不辨識 opcode 語義、不宣稱完整還原、不執行輸入；"
    "confidence=proven 僅指區間劃分可靜態證明，不代表指令映射已還原。"
)

# dispatch 迴圈起點；只取起點後一段有界視窗，避免把整支 1.6 MB 檔的普通 if 也算進來。
LOOP_RE = re.compile(r"\bwhile\s+true\s+do\b|\brepeat\b", re.I)
# 有界比較：`if|elseif <selector> <=|< <num> then`。所有量詞都有上界，避免 ReDoS。
CMP_RE = re.compile(
    r"\b(?:if|elseif)\s+([A-Za-z_]\w{0,63})\s*(<=|<)\s*"
    r"(0[xX][0-9a-fA-F]{1,8}|0[bB][01]{1,32}|\d{1,10})\s+then\b", re.I)
MAX_SELECTOR_ASSIGN = 4096


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _snippet(text: str, pos: int, end: int, width: int = 90) -> str:
    a = max(0, pos - width // 2)
    b = min(len(text), end + width // 2)
    return text[a:b].replace("\n", " ").replace("\r", " ")[:width]


def _number(lit: str) -> int | None:
    try:
        if lit.lower().startswith("0x"):
            return int(lit, 16)
        if lit.lower().startswith("0b"):
            return int(lit[2:], 2)
        return int(lit, 10)
    except ValueError:
        return None


def infer(text: str, window: int = 65536) -> dict:
    """純函式：靜態推導 dispatch 的 opcode 區間劃分（不執行、不寫檔、不改輸入）。"""
    window = max(1024, min(int(window), 1 << 20))
    out: dict = {
        "tool": "tools/opcode_map_infer.py", "version": TOOL_VERSION,
        "confidence": "unproven", "dispatch": None,
        "intervals": [], "unproven_reason": None, "honesty": HONESTY,
    }
    loop = LOOP_RE.search(text)
    if loop is None:
        out["unproven_reason"] = "no dispatch loop"
        return out

    lo = loop.start()
    hi = min(len(text), lo + window)
    body = text[lo:hi]

    by_selector: dict[str, list[tuple[str, int, int, int]]] = {}
    for m in CMP_RE.finditer(body):
        sel, op, lit = m.group(1), m.group(2), m.group(3)
        num = _number(lit)
        if num is None or not (0 <= num <= 0xFFFF):
            continue
        by_selector.setdefault(sel, []).append(
            (op, num, lo + m.start(), lo + m.end()))

    if not by_selector:
        out["unproven_reason"] = "no bounded comparison in dispatch window"
        return out

    # 選比較最多的 selector；真實 VM 的 selector 會反覆被指派（e=16 / e,t,a=...）。
    sel, cmps = max(by_selector.items(), key=lambda kv: len(kv[1]))
    assign_re = re.compile(r"\b" + re.escape(sel) + r"\s*(?:=|,\s*\w+\s*=)", re.I)
    assigns = len(assign_re.findall(body[:MAX_SELECTOR_ASSIGN]))
    if len(cmps) < 2:
        out["unproven_reason"] = "selector has fewer than two thresholds"
        return out
    if assigns < 2:
        out["unproven_reason"] = "selector is not reassigned inside dispatch"
        return out

    ops = {c[0] for c in cmps}
    if len(ops) != 1:
        out["confidence"] = "partial"
        out["unproven_reason"] = "mixed comparison directions"
        op = "<="  # 只取主導方向，其餘不進映射
        cmps = [c for c in cmps if c[0] == op]
        if len(cmps) < 2:
            out["intervals"] = []
            return out
    else:
        op = next(iter(ops))

    thresholds = sorted({c[1] for c in cmps})
    # 一方針作業碼空間：<= 用 [prev+1,T]，< 用 [prev,T-1]。尾段是 default，不算已證明的 handler。
    intervals: list[dict] = []
    prev = -1
    for t in thresholds:
        if op == "<=":
            iv = (prev + 1, t)
            next_prev = t
        else:
            iv = (prev, t - 1)
            next_prev = t - 1
        if iv[1] >= iv[0]:
            ev = next((c for c in cmps if c[1] == t), None)
            intervals.append({
                "lo": iv[0], "hi": iv[1], "thresholds": [t],
                "byte_offset": ev[2] if ev else None,
                "line": _line_of(text, ev[2]) if ev else None,
                "snippet": _snippet(text, ev[2], ev[3]) if ev else None,
            })
        prev = next_prev
    intervals.append({"lo": prev + 1, "hi": None, "thresholds": [],
                      "byte_offset": None, "line": None, "snippet": None,
                      "role": "default"})

    dominance = len(cmps) / max(1, sum(len(v) for v in by_selector.values()))
    confidence = "proven" if dominance >= 0.9 and len(ops) == 1 else "partial"
    out.update({
        "confidence": confidence,
        "dispatch": {
            "loop_kind": "while_true" if re.match(r"while\s+true\s+do", body, re.I) else "repeat",
            "byte_offset": loop.start(),
            "line": _line_of(text, loop.start()),
            "selector": sel, "comparison": op,
            "comparison_count": len(cmps),
            "threshold_count": len(thresholds),
            "selector_assignments": assigns,
            "selector_dominance": round(dominance, 3),
        },
        "intervals": intervals,
    })
    return out


def render_text(report: dict, name: str, size: int, lines: int) -> str:
    out = [f"Revelune VM opcode 區間推導 — {name}",
           f"大小 {size:,} B / {lines:,} 行",
           f"判定：{report['confidence']}"]
    d = report.get("dispatch")
    if d:
        out.append(f"dispatch：{d['loop_kind']} @ byte {d['byte_offset']} / L{d['line']}，"
                   f"selector `{d['selector']}`，比較 {d['comparison']} × {d['comparison_count']}，"
                   f"閾值 {d['threshold_count']} 個")
    else:
        out.append(f"未推出映射：{report.get('unproven_reason')}")
    for iv in report.get("intervals", []):
        hi = iv["hi"] if iv["hi"] is not None else "∞"
        role = f"  ({iv['role']})" if iv.get("role") else ""
        out.append(f"  [{iv['lo']}, {hi}]{role}"
                   + (f"  @ L{iv['line']}  {iv['snippet']}" if iv.get("line") else ""))
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in argv:
        return _self_test()
    src = None
    json_out = None
    as_text = False
    window = 65536
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--json" and i + 1 < len(argv):
            json_out = Path(argv[i + 1]); i += 2; continue
        if a == "--text":
            as_text = True; i += 1; continue
        if a == "--window" and i + 1 < len(argv):
            try:
                window = int(argv[i + 1])
            except ValueError:
                print("[opcode_map_infer] --window 必須是整數", file=sys.stderr)
                return 1
            i += 2; continue
        if a.startswith("-"):
            print(f"[opcode_map_infer] 未知參數 {a}", file=sys.stderr)
            return 1
        if src is None:
            src = Path(a)
        else:
            print("[opcode_map_infer] 只能給一個輸入檔", file=sys.stderr)
            return 1
        i += 1
    if src is None:
        print("用法: python tools/opcode_map_infer.py <輸入.lua> [--json 報告.json] [--text] [--window N]",
              file=sys.stderr)
        return 1
    src = src.resolve()
    if not src.is_file():
        print(f"[opcode_map_infer] 找不到輸入檔 {src}", file=sys.stderr)
        return 1
    try:
        text = src.read_text(encoding="utf-8")
    except UnicodeDecodeError as e:
        print(f"[opcode_map_infer] 輸入不是 UTF-8 文字：{e}", file=sys.stderr)
        return 1
    if json_out is not None:
        json_out = json_out.resolve()
        if json_out == src:
            print("[opcode_map_infer] 報告路徑不可等於輸入檔，拒絕覆蓋原件", file=sys.stderr)
            return 1

    def scrub(s: str) -> str:
        s = re.sub(r"[A-Za-z]:\\Users\\[^\s\"']+", "<absolute-path>", s)
        return re.sub(r"/(?:home|Users)/[^\s\"']+", "<absolute-path>", s)

    report = infer(text, window)
    for iv in report.get("intervals", []):
        if iv.get("snippet"):
            iv["snippet"] = scrub(iv["snippet"])
    report["source"] = {"name": src.name, "bytes": src.stat().st_size,
                        "lines": text.count("\n") + 1}
    rendered = render_text(report, src.name, report["source"]["bytes"], report["source"]["lines"])
    print(rendered if as_text else json.dumps(report, ensure_ascii=False, indent=2))
    if json_out is not None:
        try:
            json_out.parent.mkdir(parents=True, exist_ok=True)
            json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as e:
            print(f"[opcode_map_infer] 寫報告失敗：{e}", file=sys.stderr)
            return 1
        print(f"[opcode_map_infer] 報告已寫 {json_out}", file=sys.stderr)
    return 0


def _self_test() -> int:
    ok = 0
    def check(name: str, cond: bool):
        nonlocal ok
        if not cond:
            raise AssertionError(name)
        ok += 1

    tree = ("local function vm() while true do "
            "if e<=7 then if e<=3 then if e<=1 then if e<=0 then e=16 "
            "elseif e<=2 then e=14 else e=16 end "
            "elseif e<=5 then e=12 elseif e<=6 then e=15 else e=11 end "
            "elseif e<=11 then if e<=9 then if e<=8 then e=11 elseif e<=10 then e=5 else e=14 end "
            "elseif e<=13 then if e<=12 then e=6 else e=4 end elseif e<=14 then e=4 else e=16 end "
            "end end")
    r = infer(tree)
    check("confidence", r["confidence"] == "proven")
    check("selector", r["dispatch"]["selector"] == "e")
    check("thresholds", r["dispatch"]["threshold_count"] >= 8)
    check("intervals", len(r["intervals"]) >= 9)
    check("first interval", r["intervals"][0]["lo"] == 0 and r["intervals"][0]["hi"] == 0)
    check("has default", r["intervals"][-1].get("role") == "default")

    none = infer("local x = 1\nprint(x+2)\n")
    check("no loop unproven", none["confidence"] == "unproven")
    check("no loop reason", none["unproven_reason"] == "no dispatch loop")

    single = infer("while true do if e<=3 then e=1 else e=2 end end")
    check("single threshold unproven", single["confidence"] == "unproven")

    noreassign = infer("while true do if x<=1 then print(1) elseif x<=2 then print(2) end end")
    check("no reassignment unproven", noreassign["confidence"] == "unproven")

    mixed = infer("while true do if e<=1 then e=1 elseif e<2 then e=2 elseif e<=3 then e=3 end end")
    check("mixed partial", mixed["confidence"] == "partial")

    gt_ignored = infer("while true do if e>=1 then e=1 elseif e>=2 then e=2 end end")
    check(">= ignored", gt_ignored["confidence"] == "unproven")

    huge = infer("while true do if e<=99999999 then e=1 elseif e<=2 then e=2 end end")
    check("out of range ignored", huge["confidence"] == "unproven")

    check("honesty present", "不辨識 opcode 語義" in r["honesty"])
    print(f"[opcode_map_infer] self-test {ok} passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

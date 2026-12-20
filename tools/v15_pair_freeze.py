#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""凍結成對語料登錄器 + 卡點診斷（p731）。

動機（使用者 2026-12-20 方法論第 3 節）：拿到 Luraph v15.1/v15.2 的
source↔obf 成對樣本後，要用 benchmark_pairs.py 跑基線、看卡在「字面值
覆蓋率不足（常數解密或沙盒被防篡改擋）」還是卡在「結構化」，再把樣本
雜湊與結果鎖進凍結語料清單，日後修 v15.1/15.2 時才不會把已還原的打壞。

本工具就是那個「鎖」與「診斷」，兩件事：

  build  掃描成對樣本目錄，逐對算 obf/answer 的 sha256，並直接呼叫
         benchmark_pairs.compare()/status_of()（單一來源，不重造分級邏輯），
         把 tier/literal_coverage/ir_state/ir_diff/狀態 寫成凍結清單。
  check  重跑同一份凍結清單，若任一對的 hash 變了、或 tier 倒退、
         literal_coverage 下降、ir_equal 由真變假、卡點惡化，或
         benchmark_pairs.py 本身被改過（改指標達標的防堵），就逐條列出
         並以非 0 結束（回歸守衛）。語料／權重／門檻一律不改，只讀。

卡點 classification（互斥且有序，前面的條件優先）：
  NO_DELIVERY          連交付檔都沒有
  LITERAL_DECRYPTION   literal_coverage<1（常數沒全回來／沙盒被擋）；
                       即使 IR 相等、狀態 FULLY，只要字面值沒全回來仍判此值
  STRUCTURAL           literal_coverage=1 但 IR 不同（結構化沒做完）
  STATUS_CEILING       IR 相等但狀態非 FULLY_RESOLVED（內容逐 token 相等，
                       封頂在 unproven_lift：靜態還原證明不了語句沒漏）
  EVIDENCED            IR 相等且狀態 FULLY_RESOLVED

【命名與語意警告，使用前必讀】
  * LITERAL_DECRYPTION 的 L 是「字面值（literal）」，不是 benchmark_pairs
    的 T3_ir（該處 T3 指 IR 相等，是比較好的階）。兩者名字相近但方向相反，
    本工具刻意不叫它 T3，就是為了避免混淆。
  * STATUS_CEILING / EVIDENCED 是「卡點」，不是「已完成度」。STATUS_CEILING
    意思是「內容已逐 token 相等，但交付檔頭不敢蓋 FULLY_RESOLVED」，
    絕對不等於「已經完全還原」。EVIDENCED 才是唯一通過全部證據閘門的值。
  * literal_coverage 是「答案卡的字面值有多少出現在交付裡」，不是還原百分比。
    literal_coverage=1.0 加上 ir_equal=false 仍然是沒還原完（大檔就是這樣）。
  * discover_pairs 只認 `<name>_obfuscated.lua` ↔ `<name>_Deobfuscated.lua`
    （D 大寫）。命名不符的檔會被靜默跳過，n_pairs 會變少，請自行確認。

唯讀工具：不碰 auto-decompile 路由、不碰 tool_order/signatures/engines、
不碰任何 decompiler-tools 既有內容。Standard library only。

用法（--bench-report 對 build 與 check 都是必須的；沒有它就無從分級）：
  python tools/v15_pair_freeze.py build --pairs-dir <dir> --out <frozen.json> \
         --bench-report <benchmark_pairs 的 JSON> [--tool-version <tag>]
  python tools/v15_pair_freeze.py check --pairs-dir <dir> --lock <frozen.json> \
         --bench-report <JSON> [--report <json>]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import benchmark_pairs as bp  # noqa: E402  單一來源：tier/cov/IR 全部用它

TOOL_VERSION = "v15pairfreeze-2.0"
OBF_SUFFIX = "_obfuscated.lua"
ANS_SUFFIX = "_Deobfuscated.lua"

# 卡點語意（寫進凍結清單，避免「STATUS_CEILING 是不是完成了」的誤讀）
BOTTLENECK_MEANING = {
    "NO_DELIVERY": "沒有交付檔，無從判定",
    "LITERAL_DECRYPTION": "字面值沒全回來（常數解密或 anti-tamper 沙盒），不是還原完成",
    "STRUCTURAL": "字面值全到但 IR 不同，結構化尚未做完",
    "STATUS_CEILING": "內容逐 token 相等，但檔頭封頂 PARTIALLY（unproven_lift），不是完全還原",
    "EVIDENCED": "IR 相等且檔頭 FULLY_RESOLVED，唯一通過全部證據閘門的值",
}

# tier 好壞順序（數字越小越好），用於 check 的倒退判定。
_TIER_RANK = {"T1_exact": 0, "T2_tokens": 1, "T3_ir": 2,
              "T4_literals": 3, "NO_DELIVERY": 4}
_BOTTLENECK_RANK = {k: i for i, k in enumerate(
    ("EVIDENCED", "STATUS_CEILING", "STRUCTURAL", "LITERAL_DECRYPTION", "NO_DELIVERY"))}


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def benchmark_script_sha() -> str:
    """鎖住分級來源本身：benchmark_pairs.py 被改過，tier/cov 就不可比。"""
    return sha256_file(HERE / "benchmark_pairs.py")


def discover_pairs(pairs_dir: Path) -> list[dict]:
    """找 obf↔answer 成對。答案不存在的條目誠實跳過（與 benchmark_pairs 一致）。"""
    out = []
    for obf in sorted(pairs_dir.glob("*" + OBF_SUFFIX)):
        stem = obf.name[:-len(OBF_SUFFIX)]
        ans = pairs_dir / (stem + ANS_SUFFIX)
        if not ans.is_file():
            continue
        out.append({"name": stem, "obf": obf, "answer": ans})
    return out


def classify(cov: float, ir_equal: bool, status: str, tier: str) -> str:
    """卡點分類。規則有序、前面優先。純函式，拆衛審計針對它。"""
    if tier == "NO_DELIVERY":
        return "NO_DELIVERY"
    if cov < 1.0:                      # 即使 IR 相等也先判字面值沒回來
        return "LITERAL_DECRYPTION"
    if not ir_equal:
        return "STRUCTURAL"
    if status != "FULLY_RESOLVED":
        return "STATUS_CEILING"
    return "EVIDENCED"


def _bench_index(bench_report: Path) -> dict:
    """把 benchmark_pairs 報告轉成 {name: row}，按 artifact 檔名索引。"""
    data = json.loads(bench_report.read_text(encoding="utf-8"))
    idx = {}
    for row in data.get("pairs", []):
        name = Path(row.get("artifact", "")).name
        if name.endswith(OBF_SUFFIX):
            idx[name[:-len(OBF_SUFFIX)]] = row
    return idx


def measure_pair(pair: dict, bench: dict) -> dict:
    """量一對。分級資料一律從 benchmark_pairs 的報告取，沒有就 NO_DELIVERY。"""
    name = pair["name"]
    row = bench.get(name)
    obf_sha = sha256_file(pair["obf"])
    ans_sha = sha256_file(pair["answer"])
    base = {"name": name,
            "obf_file": pair["obf"].name, "answer_file": pair["answer"].name,
            "obf_bytes": pair["obf"].stat().st_size,
            "answer_bytes": pair["answer"].stat().st_size,
            "obf_sha256": obf_sha, "answer_sha256": ans_sha}
    if row is None:
        base.update({"tier": "NO_DELIVERY", "literal_coverage": 0.0, "ir_equal": False,
                     "ir_state": "unavailable", "status": "NO_DELIVERY",
                     "delivery_bytes": 0, "bottleneck": "NO_DELIVERY",
                     "bottleneck_meaning": BOTTLENECK_MEANING["NO_DELIVERY"]})
        return base
    cov = row.get("literal_coverage", 0.0)
    ir_equal = bool(row.get("ir_equal"))
    status = row.get("status", "NO_HEADER")
    tier = row.get("tier", "T4_literals")
    bottleneck = classify(cov, ir_equal, status, tier)
    base.update({"tier": tier, "literal_coverage": cov, "ir_equal": ir_equal,
                 "ir_state": row.get("ir_state", "unavailable"),
                 "status": status, "delivery_bytes": row.get("delivery_bytes", 0),
                 "answer_literals": row.get("answer_literals", 0),
                 "ir_diff": row.get("ir_diff", []),
                 "bottleneck": bottleneck,
                 "bottleneck_meaning": BOTTLENECK_MEANING[bottleneck]})
    return base


def cmd_build(args) -> int:
    pairs_dir = Path(args.pairs_dir).resolve()
    if not pairs_dir.is_dir():
        sys.stderr.write("--pairs-dir 不是資料夾\n")
        return 2
    pairs = discover_pairs(pairs_dir)
    if not pairs:
        sys.stderr.write("找不到任何 %s ↔ %s 成對\n" % (OBF_SUFFIX, ANS_SUFFIX))
        return 2
    bench = _bench_index(Path(args.bench_report).resolve())
    rows = [measure_pair(p, bench) for p in pairs]
    doc = {"tool": "tools/v15_pair_freeze.py", "version": args.tool_version or TOOL_VERSION,
           "generated": time.strftime("%Y-%m-%dT%H:%M:%S"),
           "pairs_dir_hint": pairs_dir.name, "n_pairs": len(rows),
           "benchmark_script_sha256": benchmark_script_sha(),
           "bench_report_hint": Path(args.bench_report).name,
           "bottleneck_meaning": BOTTLENECK_MEANING,
           "note": ("tier/literal_coverage/IR 由 benchmark_pairs.py 單一來源提供；"
                    "本工具只鎖 hash、判卡點與做回歸守衛。LITERAL_DECRYPTION 指"
                    "字面值沒全回來，與 benchmark_pairs 的 T3_ir（IR 相等）不同階。"),
           "pairs": rows}
    out = Path(args.out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"built": str(out), "n_pairs": len(rows),
                      "bottlenecks": {b: sum(1 for r in rows if r["bottleneck"] == b)
                                      for b in sorted({r["bottleneck"] for r in rows})}},
                     ensure_ascii=False))
    return 0


def cmd_check(args) -> int:
    lock_path = Path(args.lock).resolve()
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    pairs_dir = Path(args.pairs_dir).resolve()
    bench = _bench_index(Path(args.bench_report).resolve())
    by_name = {p["name"]: p for p in discover_pairs(pairs_dir)}
    problems = []
    # 防堵「改指標達標」：分級來源 benchmark_pairs.py 被改過就擋。
    old_bs = lock.get("benchmark_script_sha256")
    now_bs = benchmark_script_sha()
    if old_bs and now_bs != old_bs:
        problems.append({"name": "<benchmark_pairs.py>", "issue": "BENCHMARK_SCRIPT_CHANGED",
                         "old": old_bs, "new": now_bs})
    for old in lock.get("pairs", []):
        name = old["name"]
        cur_pair = by_name.get(name)
        if cur_pair is None:
            problems.append({"name": name, "issue": "PAIR_MISSING"})
            continue
        cur = measure_pair(cur_pair, bench)
        if cur["obf_sha256"] != old["obf_sha256"]:
            problems.append({"name": name, "issue": "OBF_SHA_CHANGED",
                             "old": old["obf_sha256"], "new": cur["obf_sha256"]})
        if cur["answer_sha256"] != old["answer_sha256"]:
            problems.append({"name": name, "issue": "ANSWER_SHA_CHANGED"})
        if _TIER_RANK.get(cur["tier"], 9) > _TIER_RANK.get(old["tier"], 9):
            problems.append({"name": name, "issue": "TIER_REGRESSED",
                             "old": old["tier"], "new": cur["tier"]})
        if cur["literal_coverage"] + 1e-9 < old["literal_coverage"]:
            problems.append({"name": name, "issue": "COVERAGE_DROPPED",
                             "old": old["literal_coverage"], "new": cur["literal_coverage"]})
        if old.get("ir_equal") and not cur["ir_equal"]:
            problems.append({"name": name, "issue": "IR_EQUAL_LOST"})
        if _BOTTLENECK_RANK.get(cur["bottleneck"], 9) > _BOTTLENECK_RANK.get(old["bottleneck"], 9):
            problems.append({"name": name, "issue": "BOTTLENECK_WORSENED",
                             "old": old["bottleneck"], "new": cur["bottleneck"]})
    report = {"checked": str(lock_path), "n_pairs": len(lock.get("pairs", [])),
              "problems": problems, "pass": not problems}
    if args.report:
        rp = Path(args.report).resolve()
        rp.parent.mkdir(parents=True, exist_ok=True)
        rp.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return 0 if not problems else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="凍結成對語料登錄器 + 卡點診斷")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--pairs-dir", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--bench-report", required=True, help="benchmark_pairs 的 JSON，必須")
    b.add_argument("--tool-version", default="")
    c = sub.add_parser("check")
    c.add_argument("--pairs-dir", required=True)
    c.add_argument("--lock", required=True)
    c.add_argument("--bench-report", required=True, help="benchmark_pairs 的 JSON，必須")
    c.add_argument("--report", default="")
    a = ap.parse_args()
    if a.cmd == "build":
        return cmd_build(a)
    return cmd_check(a)


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Self-running tests for tools/v15_pair_freeze.py (p731).

鎖住兩件事：(1) 卡點分類 classify() 的規則各自成立，拆掉任一條件必須讓
對應測試變紅；(2) check() 回歸守衛真的會攔 tier 倒退、literal_coverage
下降、IR 相等失落、卡點惡化、hash 污染與分級來源被改，而不是永遠報綠。
這是拆衛審計的靶。
"""
from __future__ import annotations

import importlib.util
import json
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("v15_pair_freeze", ROOT / "tools" / "v15_pair_freeze.py")
vp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(vp)


def _lock(rows, with_src=True):
    d = {"tool": "tools/v15_pair_freeze.py", "version": vp.TOOL_VERSION,
         "n_pairs": len(rows), "pairs": rows}
    if with_src:
        d["benchmark_script_sha256"] = vp.benchmark_script_sha()
    return d


def _row(**kw):
    base = {"name": "x", "obf_file": "x_obfuscated.lua", "answer_file": "x_Deobfuscated.lua",
            "obf_sha256": "a" * 64, "answer_sha256": "b" * 64,
            "obf_bytes": 100, "answer_bytes": 50, "tier": "T2_tokens",
            "literal_coverage": 1.0, "ir_equal": True, "ir_state": "equal",
            "status": "PARTIALLY_RESOLVED", "delivery_bytes": 200,
            "bottleneck": "STATUS_CEILING"}
    base.update(kw)
    return base


def _bench(d, **row):
    """寫一份 benchmark_pairs 格式的報告，回傳路徑。"""
    p = d / "bench.json"
    r = {"artifact": "x_obfuscated.lua", "tier": "T2_tokens",
         "literal_coverage": 1.0, "ir_equal": True, "ir_state": "equal",
         "status": "PARTIALLY_RESOLVED", "delivery_bytes": 200, "ir_diff": []}
    r.update(row)
    p.write_text(json.dumps({"pairs": [r]}, ensure_ascii=False), encoding="utf-8")
    return p


def _args(lock, d, bench, report=""):
    return type("A", (), {"lock": str(lock), "pairs_dir": str(d),
                          "bench_report": str(bench), "report": report})()


def _mkpair(d):
    obf = d / "x_obfuscated.lua"; obf.write_bytes(b"obf")
    ans = d / "x_Deobfuscated.lua"; ans.write_bytes(b"ans")
    return obf, ans


# ── classify 規則 ───────────────────────────────────────────────────────────────
def t_classify_cov_below_one_is_literal_decryption():
    # 即使 IR 相等、狀態 FULLY，字面值沒全回來仍舊優先判 LITERAL_DECRYPTION
    assert vp.classify(0.9, True, "FULLY_RESOLVED", "T2_tokens") == "LITERAL_DECRYPTION"

def t_classify_ir_different_is_structural():
    assert vp.classify(1.0, False, "PARTIALLY_RESOLVED", "T4_literals") == "STRUCTURAL"

def t_classify_ir_equal_nonfully_is_status_ceiling():
    assert vp.classify(1.0, True, "PARTIALLY_RESOLVED", "T2_tokens") == "STATUS_CEILING"
    assert vp.classify(1.0, True, "TRACE_ONLY", "T2_tokens") == "STATUS_CEILING"

def t_classify_ir_equal_fully_is_evidenced():
    assert vp.classify(1.0, True, "FULLY_RESOLVED", "T1_exact") == "EVIDENCED"

def t_classify_no_delivery_wins_over_all():
    assert vp.classify(0.0, False, "NO_DELIVERY", "NO_DELIVERY") == "NO_DELIVERY"

def t_classify_not_using_t3_name():
    """LITERAL_DECRYPTION 刻意不叫 T3，避免和 benchmark 的 T3_ir 混淆。"""
    for cov in (0.0, 0.5, 0.99, 1.0):
        for ir in (True, False):
            for st in ("FULLY_RESOLVED", "PARTIALLY_RESOLVED"):
                assert "T3" not in vp.classify(cov, ir, st, "T2_tokens")

# ── check 回歸守衛 ───────────────────────────────────────────────────────────────
def t_check_clean_lock_passes():
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); obf, ans = _mkpair(d)
        bench = _bench(d)
        frozen = _lock([vp.measure_pair({"name": "x", "obf": obf, "answer": ans},
                                        vp._bench_index(bench))])
        lock = d / "lock.json"; lock.write_text(json.dumps(frozen, ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 0

def t_check_detects_obf_sha_pollution():
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); _mkpair(d); bench = _bench(d)
        lock = d / "lock.json"; lock.write_text(json.dumps(_lock([_row()]), ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 1

def t_check_detects_tier_regression_and_bottleneck_worse():
    """基準記 EVIDENCED/T1、現況 T2/STATUS_CEILING 較差 -> 紅。"""
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); obf, ans = _mkpair(d); bench = _bench(d, tier="T2_tokens")
        row = _row(tier="T1_exact", bottleneck="EVIDENCED",
                   obf_sha256=vp.sha256_file(obf), answer_sha256=vp.sha256_file(ans))
        lock = d / "lock.json"; lock.write_text(json.dumps(_lock([row]), ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 1

def t_check_detects_coverage_drop():
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); obf, ans = _mkpair(d); bench = _bench(d, literal_coverage=0.5)
        row = _row(literal_coverage=1.0,
                   obf_sha256=vp.sha256_file(obf), answer_sha256=vp.sha256_file(ans))
        lock = d / "lock.json"; lock.write_text(json.dumps(_lock([row]), ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 1

def t_check_detects_ir_equal_lost():
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); obf, ans = _mkpair(d)
        bench = _bench(d, tier="T4_literals", ir_equal=False,
                       ir_state="different", literal_coverage=1.0, bottleneck=None)
        row = _row(ir_equal=True, bottleneck="STATUS_CEILING",
                   obf_sha256=vp.sha256_file(obf), answer_sha256=vp.sha256_file(ans))
        lock = d / "lock.json"; lock.write_text(json.dumps(_lock([row]), ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 1

def t_check_detects_benchmark_source_change():
    """改指標達標防堵：benchmark_pairs.py 被改過 -> 紅。"""
    with tempfile.TemporaryDirectory() as td:
        d = Path(td); obf, ans = _mkpair(d); bench = _bench(d)
        row = _row(obf_sha256=vp.sha256_file(obf), answer_sha256=vp.sha256_file(ans))
        lock_doc = _lock([row]); lock_doc["benchmark_script_sha256"] = "0" * 64
        lock = d / "lock.json"; lock.write_text(json.dumps(lock_doc, ensure_ascii=False))
        assert vp.cmd_check(_args(lock, d, bench)) == 1

def t_discover_skips_pairs_without_answer():
    with tempfile.TemporaryDirectory() as td:
        d = Path(td)
        (d / "a_obfuscated.lua").write_bytes(b"a")
        (d / "a_Deobfuscated.lua").write_bytes(b"ans")
        (d / "b_obfuscated.lua").write_bytes(b"b")  # 沒有答案
        assert [p["name"] for p in vp.discover_pairs(d)] == ["a"]


if __name__ == "__main__":
    fns = sorted((n, f) for n, f in globals().items() if n.startswith("t_") and callable(f))
    failed = 0
    for name, fn in fns:
        try:
            fn()
            print("ok   -", name)
        except Exception:
            failed += 1
            print("FAIL -", name)
            print(traceback.format_exc())
    print("%d passed, %d failed" % (len(fns) - failed, failed))
    raise SystemExit(1 if failed else 0)

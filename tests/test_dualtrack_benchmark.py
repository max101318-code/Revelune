# -*- coding: utf-8 -*-
"""Self-running tests for tools/dualtrack_benchmark.py（p743 階段二最後一刀）。

測的是：可重複基準流程能驅動橋接器、聚合一致比例與未解析區段數、
合成／預錄兩軌都能讀、fail-closed 拒絕坏 manifest，以及「判定只作信心附註、
不改三態判詞」。全程只用自己的合成夾具，不執行 Lua、不上網、不碰真實樣本。
"""
from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

_spec = importlib.util.spec_from_file_location(
    "dualtrack_benchmark", ROOT / "tools" / "dualtrack_benchmark.py")
dtb = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dtb)

_dtspec = importlib.util.spec_from_file_location(
    "dualtrack_crosscheck", ROOT / "tools" / "dualtrack_crosscheck.py")
dtcc = importlib.util.module_from_spec(_dtspec)
_dtspec.loader.exec_module(dtcc)


def t_self_test_all_pass():
    assert dtb._self_test() == 0


def t_builtin_eight_cases():
    r = dtb.run_manifest(dtb.BUILTIN_CASES)
    assert r["total"] == 8
    assert r["counts"] == {"AGREE": 1, "DISAGREE": 5, "INCONCLUSIVE": 2}


def t_ratios_and_segments():
    r = dtb.run_manifest(dtb.BUILTIN_CASES)
    assert r["agreement_ratio"] == 0.125
    assert r["conclusive_ratio"] == 0.75
    assert r["unresolved_segments"] == 5


def t_digest_stable_across_runs():
    a = dtb.run_manifest(dtb.BUILTIN_CASES)
    b = dtb.run_manifest(dtb.BUILTIN_CASES)
    assert a["cases_digest"] == b["cases_digest"]
    assert len(a["cases_digest"]) == 64


def t_digest_changes_with_case_order():
    a = dtb.run_manifest(dtb.BUILTIN_CASES)
    b = dtb.run_manifest(list(reversed(dtb.BUILTIN_CASES)))
    assert a["cases_digest"] != b["cases_digest"]


def t_empty_manifest_is_zero_not_error():
    r = dtb.run_manifest([])
    assert r["total"] == 0
    assert r["agreement_ratio"] == 0.0
    assert r["conclusive_ratio"] == 0.0
    assert r["unresolved_segments"] == 0


def t_unknown_scenario_rejected():
    try:
        dtb.run_manifest([{"name": "x", "scenario": "nope"}])
        raise AssertionError("未知情境應被拒")
    except ValueError:
        pass


def t_missing_name_rejected():
    try:
        dtb.run_manifest([{"scenario": "agree"}])
        raise AssertionError("缺 name 應被拒")
    except ValueError:
        pass


def t_unknown_kind_rejected():
    try:
        dtb.run_manifest([{"name": "x", "kind": "exec", "dir": "."}])
        raise AssertionError("未知 kind 應被拒")
    except ValueError:
        pass


def t_prerecorded_reads_bytes_and_matches():
    with tempfile.TemporaryDirectory(prefix="dtb_test_") as td:
        base = Path(td)
        rp, ep, _ = dtcc._make_fixture(base)
        consts = json.loads((base / "analysis" / "constants.json").read_text(encoding="utf-8"))
        (base / "static_report.json").write_bytes(rp.read_bytes())
        (base / "events.jsonl").write_bytes(ep.read_bytes())
        (base / "constants.json").write_text(json.dumps(consts, ensure_ascii=False), encoding="utf-8")
        r = dtb.run_manifest([{"name": "pre", "kind": "prerecorded", "dir": "."}], base)
        assert r["counts"]["AGREE"] == 1
        assert r["unresolved_segments"] == 1  # pool[0] 未命中常數池


def t_honesty_present_and_three_state_untouched():
    r = dtb.run_manifest(dtb.BUILTIN_CASES)
    assert "不是語意等價證明" in r["honesty"]
    assert "不改 FULL/PARTIAL/UNRESOLVED" in r["honesty"]


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    for fn in tests:
        try:
            fn()
            print(f"  ok {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"# {len(tests) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

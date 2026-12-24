#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""stage-3 窄域整數常數摺疊 Pass 的正式測試（靜態等效證明＋fail-closed）。

不執行 Lua、不上網、不改寫輸入、不碰 FULL/PARTIAL/UNRESOLVED 三態判詞。
"""
from __future__ import annotations

import copy
import json
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "core"))

import ir_passes as p  # noqa: E402
import ir_pipeline as ir  # noqa: E402
import luauast  # noqa: E402


def t_self_test_passes():
    assert p._self_test() == 0


def t_fold_nested_arithmetic_proven():
    r = p.verify_fold("local x = 1 + 2 * 3\nprint(x, 10 - 4)\n")
    assert r["verdict"] == ir.VERDICT_CONSERVED, r
    assert r["lift_ok"] and r["printer_roundtrip_ok"]
    assert r["proofs_ok"] and r["diff_sites_match"]
    assert r["fold_count"] == 3 and r["fold_sites"] == 2
    assert "local x = 7" in r["rendered"]


def t_proof_double_basis():
    # int64 不溢位：2^31-1 + 1 = 2^31 仍在安全域
    assert p.check_proof({"op": "Add", "left": p.SAFE_INT_BOUND - 1,
                          "right": 1, "result": p.SAFE_INT_BOUND})
    # -critical 結果越界即拒
    assert not p.check_proof({"op": "Add", "left": p.SAFE_INT_BOUND,
                              "right": 1, "result": p.SAFE_INT_BOUND + 1})
    assert p.check_proof({"op": "Sub", "left": -p.SAFE_INT_BOUND,
                          "right": 1, "result": -p.SAFE_INT_BOUND - 1}) is False


def t_proof_rejects_unsafe_shapes():
    bad = [
        {"op": "Div", "left": 10, "right": 2, "result": 5},
        {"op": "Add", "left": 1.5, "right": 2, "result": 3.5},
        {"op": "Add", "left": True, "right": 2, "result": 3},
        {"op": "Mul", "left": "2", "right": 3, "result": 6},
        {"op": "Add", "left": 1, "right": 2, "result": 99},
        {"op": "Add", "left": 1, "right": 2},
    ]
    for b in bad:
        assert not p.check_proof(b), b


def t_out_of_bound_not_folded():
    r = p.verify_fold("local x = 2000000000 + 2000000000\nprint(x)\n")
    assert r["fold_count"] == 0
    assert r["verdict"] == ir.VERDICT_CONSERVED
    assert "2000000000 + 2000000000" in r["rendered"]


def t_float_and_string_and_div_not_folded():
    for src in ("local x = 1.5 + 2\n", "local x = 'a' .. 'b'\n",
                "local x = 10 / 2\n", "local x = -3\n"):
        r = p.verify_fold(src)
        assert r["fold_count"] == 0, src
        assert r["verdict"] == ir.VERDICT_CONSERVED, (src, r)


def t_no_fold_keeps_program_identical():
    src = "local x = a + 2\nprint(x)\n"
    r = p.verify_fold(src)
    assert r["fold_count"] == 0
    assert r["rendered"].strip() == src.strip()


def t_pass_is_pure_and_uses_pipeline_protocol():
    src = "local x = 4 + 5\n"
    ir0 = ir.lift(luauast.parse(src))
    before = ir.canon(ir0)
    ir1, proofs = p.fold_numeric_constants(ir0)
    assert ir.canon(ir0) == before  # 輸入未被改寫
    assert len(proofs) == 1 and proofs[0]["result"] == 9
    applied = ir.apply_passes(ir0, [{
        "name": p.PASS_NAME,
        "fn": lambda d: p.fold_numeric_constants(d)[0],
        "equivalence": ir.EQUIV_PRESERVED,
    }])
    assert applied["verdict"] == ir.VERDICT_CONSERVED
    assert applied["trace"][0]["name"] == p.PASS_NAME


def t_unproven_declaration_downgrades():
    ir0 = ir.lift(luauast.parse("local x = 4 + 5\n"))
    applied = ir.apply_passes(ir0, [{
        "name": p.PASS_NAME,
        "fn": lambda d: p.fold_numeric_constants(d)[0],
        "equivalence": ir.EQUIV_UNPROVEN,
    }])
    assert applied["verdict"] == ir.VERDICT_UNPROVEN


def t_diff_sites_fail_closed_on_foreign_edit():
    ast0 = luauast.parse("local x = 1 + 2\n")
    ast1 = copy.deepcopy(ast0)
    ast1["body"][0]["vars"][0]["name"] = "y"  # 非摺疊點的改寫
    try:
        p._fold_sites(ast0, ast1)
    except p.PassError:
        return
    raise AssertionError("foreign edit must fail closed")


def t_honesty_and_no_three_state_upgrade():
    assert "不執行 Lua" in p.HONESTY
    assert "三態" in p.HONESTY
    assert "FULLY_RESOLVED" not in p.HONESTY
    r = p.verify_fold("local x = 1 + 2\n")
    for word in ("FULL", "PARTIAL", "UNRESOLVED", "FULLY_RESOLVED"):
        assert word not in json.dumps(r, ensure_ascii=False)


def t_report_json_serializable():
    r = p.verify_fold("local x = 2 * 3\n")
    json.dumps(r, ensure_ascii=False)
    assert r["verdict"] == ir.VERDICT_CONSERVED


def t_bxor_fold_proven_and_uint32():
    r = p.verify_fold("local x = bit32.bxor(23879, 23878)\nprint(x)\n")
    assert r["verdict"] == ir.VERDICT_CONSERVED, r
    assert r["lift_ok"] and r["printer_roundtrip_ok"]
    assert r["proofs_ok"] and r["diff_sites_match"]
    assert r["fold_count"] == 1 and r["fold_sites"] == 1, r
    assert "local x = 1" in r["rendered"] and "bit32.bxor" not in r["rendered"]
    r2 = p.verify_fold("local x = bit32.bxor(2147483648, 0)\nprint(x)\n")
    assert r2["verdict"] == ir.VERDICT_CONSERVED, r2
    assert "2147483648" in r2["rendered"] and r2["fold_count"] == 1


def t_bxor_proof_bounds_and_fail_closed():
    assert p.check_proof({"op": "Bxor", "left": 23879, "right": 23878, "result": 1})
    assert p.check_proof({"op": "Bxor", "left": -1, "right": 0, "result": 0xFFFFFFFF})
    for bad in (
        {"op": "Bxor", "left": 1, "right": 2, "result": 4},
        {"op": "Bxor", "left": 1, "right": 2, "result": -1},
        {"op": "Bxor", "left": 1, "right": 2, "result": 2**32},
        {"op": "Bxor", "left": 2**31 + 1, "right": 0, "result": 0},
        {"op": "Bxor", "left": 1.5, "right": 2, "result": 3},
        {"op": "Bxor", "left": True, "right": 2, "result": 3},
    ):
        assert not p.check_proof(bad), bad
    # 被遮蔽／非常量／引數個數不對／一元負號 一律不摺疊
    for src in (
        "local function f(bit32) return bit32.bxor(1, 2) end\n",
        "local x = bit32.bxor(a, 2)\n",
        "local x = bit32.bxor(1, 2, 3)\n",
        "local x = bit32.bxor(-1, 0)\n",
        "local x = bit32.bnot(1)\n",
    ):
        r = p.verify_fold(src)
        assert r["fold_count"] == 0, (src, r)
        assert r["verdict"] == ir.VERDICT_CONSERVED, (src, r)


def t_bxor_diff_site_fail_closed():
    # 把一個非 bit32.bxor 的呼叫偽造成常量，_fold_sites 必 fail-closed
    ast0 = luauast.parse("local x = print(1, 2)\n")
    ast1 = copy.deepcopy(ast0)
    ast1["body"][0]["values"][0] = {
        "type": "AstExprConstantNumber", "location": "0,10 - 0,20", "value": 0}
    try:
        p._fold_sites(ast0, ast1)
    except p.PassError:
        return
    raise AssertionError("foreign call folded into constant must fail closed")


def t_neuter_bxor_guard():
    """同時拿掉 Bxor 兩道護欄（結果上界＋uint32 mask）後越界證明會被接受；
    生產版則拒絕，反證這組護欄確實擋住越界 uint32 結果、非死代碼。"""
    import subprocess
    src = (ROOT / "tools" / "ir_passes.py").read_text(encoding="utf-8")
    guard = "            if not (0 <= r < BXOR_RESULT_BOUND):"
    mask = '    "Bxor": lambda a, b: (a & 0xFFFFFFFF) ^ (b & 0xFFFFFFFF),'
    assert guard in src and mask in src
    neutered = src.replace(guard, "            if False:", 1).replace(
        mask, '    "Bxor": lambda a, b: a ^ b,', 1)
    probe = "print('ACCEPT' if m.check_proof({'op':'Bxor','left':-1,'right':0,'result':-1}) else 'REJECT')"
    with __import__("tempfile").TemporaryDirectory(prefix="irp_neuter_") as td:
        np = Path(td) / "ir_passes.py"
        np.write_text(neutered, encoding="utf-8")
        code = "\n".join([
            "import importlib.util,sys",
            f"sys.path.insert(0,{str(ROOT / 'tools')!r})",
            f"sys.path.insert(0,{str(ROOT / 'core')!r})",
            "def load(p):",
            "    s=importlib.util.spec_from_file_location('m',p)",
            "    m=importlib.util.module_from_spec(s)",
            "    s.loader.exec_module(m)",
            "    return m",
            f"m=load(sys.argv[1]);{probe}",
            f"m=load(sys.argv[2]);{probe}",
        ])
        r = subprocess.run([sys.executable, "-c", code, str(np),
                            str(ROOT / "tools" / "ir_passes.py")],
                           capture_output=True, text=True, errors="replace", timeout=60)
        assert r.stdout.strip().splitlines() == ["ACCEPT", "REJECT"], r.stdout + r.stderr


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

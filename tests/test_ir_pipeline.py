# -*- coding: utf-8 -*-
"""Self-running tests for tools/ir_pipeline.py（p744 階段三第一刀）。

測的是：AST↔IR 無損往返、欄位/span/list/深巢守恆、identity pass、
unproven 降級、拋錯 pass 停鏈、指紋穩定、dump/load、額度上限、
以及「判定只是信心附註、不碰三態」。全程用自己的合成 AST，不執行 Lua、不上網。
"""
from __future__ import annotations

import copy
import importlib.util
import json
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

_spec = importlib.util.spec_from_file_location(
    "ir_pipeline", ROOT / "tools" / "ir_pipeline.py")
irp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(irp)


def t_self_test_all_pass():
    assert irp._self_test() == 0


def t_roundtrip_conserved():
    r = irp.roundtrip(irp.sample_ast())
    assert r["lift_ok"] and r["bytes_equal"]
    assert r["verdict"] == irp.VERDICT_CONSERVED


def t_roundtrip_lossless_bytes():
    ast = irp.sample_ast()
    ir = irp.lift(ast)
    assert irp.canon(irp.emit(ir)) == irp.canon(ast)


def t_schema_and_root_kind():
    ir = irp.lift(irp.sample_ast())
    assert ir["schema"] == irp.IR_SCHEMA
    assert ir["root"]["k"] == "AstStatBlock"


def t_node_count_conserved():
    ir = irp.lift(irp.sample_ast())
    assert ir["nodes"] == irp._count_nodes(ir["root"])


def t_scalar_attrs_preserved():
    ir = irp.lift(irp.sample_ast())
    call = ir["root"]["c"]["body"][1]["c"]["expr"]
    assert call["a"]["self"] is False
    assert call["c"]["func"]["a"]["global"] == "print"


def t_list_children_preserved():
    ir = irp.lift(irp.sample_ast())
    body = ir["root"]["c"]["body"]
    assert isinstance(body, list) and len(body) == 2
    assert body[0]["k"] == "AstStatLocal" and body[1]["k"] == "AstStatExpr"


def t_deep_binary_structure():
    ir = irp.lift(irp.sample_ast())
    expr = ir["root"]["c"]["body"][0]["c"]["values"][0]
    assert expr["k"] == "AstExprBinary" and expr["a"]["op"] == "Add"
    assert expr["c"]["left"]["a"]["value"] == 1
    assert expr["c"]["right"]["a"]["value"] == 2


def t_location_span_preserved():
    ir = irp.lift(irp.sample_ast())
    assert ir["root"]["s"] == "0,0 - 2,0"
    assert irp.emit(ir)["location"] == "0,0 - 2,0"


def t_identity_pass_conserves():
    ir = irp.lift(irp.sample_ast())
    out = irp.apply_passes(ir, [{"name": "id", "fn": irp.identity_pass,
                                 "equivalence": irp.EQUIV_PRESERVED}])
    assert out["verdict"] == irp.VERDICT_CONSERVED
    assert out["trace"][0]["applied"] and out["trace"][0]["reemit_ok"]


def t_unproven_pass_downgrades():
    ir = irp.lift(irp.sample_ast())
    def change(x):
        x["root"]["a"]["marker"] = "changed"
        return x
    out = irp.apply_passes(ir, [{"name": "change", "fn": change,
                                 "equivalence": irp.EQUIV_UNPROVEN}])
    assert out["verdict"] == irp.VERDICT_UNPROVEN
    assert out["trace"][0]["equivalence"] == irp.EQUIV_UNPROVEN


def t_throwing_pass_stops_chain():
    ir = irp.lift(irp.sample_ast())
    def boom(_):
        raise RuntimeError("boom")
    out = irp.apply_passes(ir, [{"name": "boom", "fn": boom,
                                 "equivalence": irp.EQUIV_PRESERVED}])
    assert out["verdict"] == irp.VERDICT_UNPROVEN
    assert out["trace"][0]["applied"] is False
    assert "boom" in out["trace"][0]["error"]


def t_fingerprint_stable():
    ast = irp.sample_ast()
    assert irp.fingerprint(irp.lift(ast)) == irp.fingerprint(irp.lift(copy.deepcopy(ast)))
    assert len(irp.fingerprint(irp.lift(ast))) == 64


def t_dump_load_canonical():
    ir = irp.lift(irp.sample_ast())
    text = irp.dump_ir(ir)
    assert irp.canon(irp.load_ir(text)) == irp.canon(ir)


def t_dump_file_roundtrip():
    ir = irp.lift(irp.sample_ast())
    with tempfile.TemporaryDirectory(prefix="irp_test_") as td:
        p = Path(td) / "ir.json"
        p.write_text(irp.dump_ir(ir), encoding="utf-8")
        assert irp.canon(irp.load_ir(p.read_text(encoding="utf-8"))) == irp.canon(ir)


def t_node_budget_enforced():
    try:
        irp.lift(irp.sample_ast(), max_nodes=3)
    except irp.IRBudgetError:
        return
    assert False, "node budget not enforced"


def t_depth_budget_enforced():
    try:
        irp.lift(irp.sample_ast(), max_depth=1)
    except irp.IRBudgetError:
        return
    assert False, "depth budget not enforced"


def t_pass_node_budget_enforced():
    ir = irp.lift(irp.sample_ast())
    def grow(ir2):
        ir2["root"]["c"]["body"].append(copy.deepcopy(ir2["root"]["c"]["body"][0]))
        return ir2
    try:
        irp.apply_passes(ir, [{"name": "grow", "fn": grow,
                               "equivalence": irp.EQUIV_PRESERVED}],
                         budget={"max_nodes": 3})
    except irp.IRBudgetError:
        return
    assert False, "pass node budget not enforced"


def t_bad_schema_rejected_load():
    try:
        irp.load_ir('{"schema":"wrong","root":{}}')
    except irp.IRError:
        return
    assert False, "bad schema accepted"


def t_bad_schema_rejected_emit():
    try:
        irp.emit({"schema": "wrong", "root": irp.lift(irp.sample_ast())["root"]})
    except irp.IRError:
        return
    assert False, "bad schema accepted by emit"


def t_no_three_state_verdict_leak():
    out = irp.roundtrip(irp.sample_ast())
    assert out["verdict"] not in ("FULL", "PARTIAL", "UNRESOLVED")
    passthrough = irp.apply_passes(irp.lift(irp.sample_ast()),
                                   [{"name": "id", "fn": irp.identity_pass,
                                     "equivalence": irp.EQUIV_PRESERVED}])
    assert passthrough["verdict"] not in ("FULL", "PARTIAL", "UNRESOLVED")


def t_honesty_present():
    assert "不是語意等價證明" in irp.HONESTY
    assert "不執行 Lua" in irp.HONESTY
    assert "不改 FULL/PARTIAL/UNRESOLVED" in irp.HONESTY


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

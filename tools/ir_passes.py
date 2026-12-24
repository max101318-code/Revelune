#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune stage-3 — 第一個有內容的 IR Pass：窄域整數常數摺疊＋靜態等效證明。

不同於 ir_pipeline 的 identity Pass，本模組真的改寫程式（把 `1 + 2 * 3` 收成 `7`、
把 `bit32.bxor(23879, 23878)` 收成 `1`），但只在一個可靜態證明的窄域內：
  - Add / Sub / Mul：左右皆為 AstExprConstantNumber 整數字面量，
    |a|, |b|, |result| <= 2^31（SAFE_INT_BOUND）。
  - Bxor：語法上**全域** `bit32.bxor(a, b)`，兩引數皆為安全整數字面量
    （|a|, |b| <= 2^31），結果 r = (a & 0xFFFFFFFF) ^ (b & 0xFFFFFFFF)
    落在 [0, 2^32)（BXOR_RESULT_BOUND；uint32 精確）。

證明理由（不執行 Lua）：
  1. Luau 整數字面量是 int64 子型別；|a|,|b| <= 2^31 時，a+b / a-b / a*b 的
     絕對值 <= 2^62 < 2^63-1，不會 int64 溢位回繞。
  2. 若解析器把字面量當 IEEE-754 double，|a|,|b| <= 2^31 <= 2^53 皆精確可表示，
     且結果 |r| <= 2^31 <= 2^53 也精確，故 double 運算結果與整數運算逐位相同。
  3. 兩個操作數都是字面量 number，不可能觸發 metatable、副作用、除零、NaN 或 Inf。
  4. 對 Bxor：bit32.bxor 是 Luau 標準 bit32 函式庫的純函式，把兩引數各截成
     uint32（低 32 位元）再按位元xor；|a|,|b| <= 2^31 時 int64 與 double 皆精確，
     r ∈ [0, 2^32) <= 2^53 亦精確。只比對語法上的全域 `bit32.bxor(字面量, 字面量)`：
     若 bit32 被區域變數遮蔽或引數非常量，形狀不匹配即不摺疊（fail-closed）。
  5. 因此把 AstExprBinary／該 AstExprCall 換成同值的 AstExprConstantNumber 是
     數語意守恆的重寫。

閉環檢查（verify_fold）：
  S0 --parse--> AST0 --lift--> IR0 --fold--> IR1 --emit--> AST1 --render--> S1
  --parse--> AST2，要求 (a) lift/emit 無損、(b) 剝 location 的 AST1==AST2、
  (c) 每一處摺疊通過 check_proof、(d) AST0→AST1 的結構差異全部落在已證明的摺疊點。
  四者全過才記 CONSERVED；任一不符即 UNPROVEN（fail-closed）。

CONSERVED/UNPROVEN 是信心附註，不改 FULL/PARTIAL/UNRESOLVED 三態判詞。
本工具不執行 Lua、不上網、不改寫輸入檔。
"""
from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "core"))

import ir_pipeline as ir  # noqa: E402
import luauast  # noqa: E402

TOOL_VERSION = "1.1"
PASS_NAME = "numeric_fold_safebound"
SAFE_INT_BOUND = 2 ** 31
BXOR_RESULT_BOUND = 2 ** 32
FOLD_OPS = {
    "Add": lambda a, b: a + b,
    "Sub": lambda a, b: a - b,
    "Mul": lambda a, b: a * b,
    "Bxor": lambda a, b: (a & 0xFFFFFFFF) ^ (b & 0xFFFFFFFF),
}

HONESTY = (
    "本 Pass 只摺疊窄域整數常數（Add/Sub/Mul：|a|,|b|,|result| <= 2^31；"
    "Bxor：語法上全域 bit32.bxor 兩安全整數字面量，結果 r ∈ [0, 2^32)），"
    "以 int64 不溢位與 double 精確表示的雙重論證提出靜態等效證明，並以結構差分閉環"
    "確認所有改寫都落在已證明的摺疊點。超出窄域（浮點、除法、字串、一元、跨型別、"
    "被遮蔽的 bit32、非常量引數）一律不摺疊，fail-closed 降 UNPROVEN。"
    "CONSERVED/UNPROVEN 是信心附註，不改 FULL/PARTIAL/UNRESOLVED 三態判詞。"
    "本工具不執行 Lua、不上網、不改寫輸入檔。"
)


class PassError(Exception):
    pass


def _safe_int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and abs(v) <= SAFE_INT_BOUND


def check_proof(proof: dict) -> bool:
    """獨立驗證單一摺疊點是否落在可靜態證明的窄域內。"""
    try:
        op = proof["op"]
        a, b, r = proof["left"], proof["right"], proof["result"]
        if op not in FOLD_OPS:
            return False
        if not (_safe_int(a) and _safe_int(b)):
            return False
        if op == "Bxor":
            # uint32 結果可達 2^32-1 > 2^31，但仍 <= 2^53，int64／double 皆精確
            if isinstance(r, bool) or not isinstance(r, int):
                return False
            if not (0 <= r < BXOR_RESULT_BOUND):
                return False
        elif not _safe_int(r):
            return False
        return FOLD_OPS[op](a, b) == r
    except (KeyError, TypeError, ValueError):
        return False


def _const_value(node: dict):
    """IR 節點若為安全整數常量，回傳其值，否則 None。"""
    if not ir.is_ir_node(node):
        return None
    if node["k"] != "AstExprConstantNumber":
        return None
    v = node.get("a", {}).get("value")
    return v if _safe_int(v) else None


def _bxor_call_operands(node: dict):
    """IR AstExprCall 若為語法上全域 bit32.bxor(安全整數, 安全整數)，回傳 (a, b)。

    bit32 必須是 AstExprGlobal（若被區域變數／upvalue 遮蔽則 IR 不會是全域節點，
    形狀不匹配即不摺疊）；自呼叫、方法呼叫、引數個數不對、非常量引數一律回 None。
    """
    if not ir.is_ir_node(node) or node["k"] != "AstExprCall":
        return None
    a = node.get("a", {})
    c = node.get("c", {})
    if a.get("self"):
        return None
    args = c.get("args")
    if not isinstance(args, list) or len(args) != 2:
        return None
    func = c.get("func")
    if not ir.is_ir_node(func) or func["k"] != "AstExprIndexName":
        return None
    fa, fc = func.get("a", {}), func.get("c", {})
    if fa.get("op") != "." or fa.get("index") != "bxor":
        return None
    base = fc.get("expr")
    if not ir.is_ir_node(base) or base["k"] != "AstExprGlobal":
        return None
    if base.get("a", {}).get("global") != "bit32":
        return None
    lv, rv = _const_value(args[0]), _const_value(args[1])
    return (lv, rv) if (lv is not None and rv is not None) else None


def fold_numeric_constants(ir_doc: dict, *, budget=None) -> tuple[dict, list[dict]]:
    """自底向上摺疊窄域整數二元的 IR Pass；回傳 (新 IR, 摺疊證明清單)。

    這是一個 {name, fn, equivalence} 協定下的純函式 ir -> ir（證明由第二回傳值附帶），
    不修改傳入的 ir_doc。
    """
    budget = budget or {}
    max_nodes = budget.get("max_nodes", ir.DEFAULT_MAX_NODES)
    proofs: list[dict] = []

    def walk(value, depth: int):
        if depth > ir.DEFAULT_MAX_DEPTH:
            raise ir.IRBudgetError(f"max_depth exceeded at depth {depth}")
        if ir.is_ir_node(value):
            k = value["k"]
            a = copy.deepcopy(value.get("a", {}))
            c = {key: walk(child, depth + 1) for key, child in value.get("c", {}).items()}
            node = {"k": k, "s": value.get("s"), "a": a, "c": c}
            if k == "AstExprBinary" and "left" in c and "right" in c:
                op = a.get("op")
                lv, rv = _const_value(c["left"]), _const_value(c["right"])
                if op in ("Add", "Sub", "Mul") and lv is not None and rv is not None:
                    r = FOLD_OPS[op](lv, rv)
                    if _safe_int(r):
                        proofs.append({"location": node["s"], "op": op,
                                       "left": lv, "right": rv, "result": r})
                        return {"k": "AstExprConstantNumber", "s": node["s"],
                                "a": {"value": r}, "c": {}}
            if k == "AstExprCall":
                bx = _bxor_call_operands(node)
                if bx is not None:
                    lv, rv = bx
                    r = FOLD_OPS["Bxor"](lv, rv)
                    if 0 <= r < BXOR_RESULT_BOUND:
                        proofs.append({"location": node["s"], "op": "Bxor",
                                       "left": lv, "right": rv, "result": r})
                        return {"k": "AstExprConstantNumber", "s": node["s"],
                                "a": {"value": r}, "c": {}}
            return node
        if isinstance(value, list):
            return [walk(item, depth + 1) for item in value]
        if isinstance(value, dict):
            return {key: walk(item, depth + 1) for key, item in value.items()}
        return value

    out = copy.deepcopy(ir_doc)
    out["root"] = walk(ir_doc["root"], 0)
    out["nodes"] = ir._count_nodes(out["root"])
    if out["nodes"] > max_nodes:
        raise ir.IRBudgetError(f"max_nodes exceeded after pass: {out['nodes']}")
    return out, proofs


def strip_loc(value):
    """剝除所有位置欄位（location / argLocation 等），保留其餘 AST 結構做等價比對。"""
    if isinstance(value, dict):
        return {k: strip_loc(v) for k, v in value.items()
                if not k.lower().endswith("location")}
    if isinstance(value, list):
        return [strip_loc(v) for v in value]
    return value


def _ast_bxor_call(node):
    """AST 節點若為語法上全域 bit32.bxor(安全整數, 安全整數)，回傳 (a, b)，否則 None。

    與 _bxor_call_operands 對稱，供 _fold_sites 獨立核對 Call→Constant 的差異點
    確實落在已證明的 bxor 摺疊形狀上（fail-closed）。
    """
    if not isinstance(node, dict) or node.get("type") != "AstExprCall":
        return None
    if node.get("self"):
        return None
    args = node.get("args")
    if not isinstance(args, list) or len(args) != 2:
        return None
    func = node.get("func")
    if not isinstance(func, dict) or func.get("type") != "AstExprIndexName":
        return None
    if func.get("op") != "." or func.get("index") != "bxor":
        return None
    base = func.get("expr")
    if not isinstance(base, dict) or base.get("type") != "AstExprGlobal":
        return None
    if base.get("global") != "bit32":
        return None
    vals = []
    for arg in args:
        if not isinstance(arg, dict) or arg.get("type") != "AstExprConstantNumber":
            return None
        v = arg.get("value")
        if not _safe_int(v):
            return None
        vals.append(v)
    return vals[0], vals[1]


def _fold_sites(ast0, ast1) -> list[dict]:
    """列出 AST0→AST1 之間『二元整數／全域 bit32.bxor 常量節點被常量節點取代』的差異點。

    回傳每個差異點的 location（由 ast0 原節點取得）與新常量值；任何非此類的
    結構／純量差異都視為越界改寫而 fail-closed。
    """
    sites: list[dict] = []

    def walk(a, b):
        if isinstance(a, dict) and isinstance(b, dict):
            if (a.get("type") == "AstExprBinary" and b.get("type") == "AstExprConstantNumber"):
                sites.append({"location": a.get("location"), "result": b.get("value")})
                return
            if (a.get("type") == "AstExprCall" and b.get("type") == "AstExprConstantNumber"):
                bx = _ast_bxor_call(a)
                if bx is None or FOLD_OPS["Bxor"](bx[0], bx[1]) != b.get("value"):
                    raise PassError("non-proven call folded into constant")
                sites.append({"location": a.get("location"), "result": b.get("value")})
                return
            if a.keys() != b.keys():
                raise PassError("unexpected structural key diff outside fold sites")
            for k in a:
                walk(a[k], b[k])
            return
        if isinstance(a, list) and isinstance(b, list):
            if len(a) != len(b):
                raise PassError("unexpected list length diff outside fold sites")
            for x, y in zip(a, b):
                walk(x, y)
            return
        # 位置欄位（location / argLocation）不算語意差異，其餘純量必須逐字相同
        if a != b:
            raise PassError("unexpected scalar diff outside fold sites")

    # 只比對剝除位置欄位後的樹，避免摺疊後 argLocation 縮短造成的假差異
    def strip_except_node_loc(v):
        if isinstance(v, dict):
            return {k: strip_except_node_loc(x) for k, x in v.items()
                    if k != "argLocation"}
        if isinstance(v, list):
            return [strip_except_node_loc(x) for x in v]
        return v

    walk(strip_except_node_loc(ast0), strip_except_node_loc(ast1))
    return sites


def verify_fold(source: str) -> dict:
    """對 Lua 原始碼跑完整靜態閉環；回傳 Naive/保守的 CONSERVED 或 UNPROVEN 報告。"""
    result = {
        "verdict": ir.VERDICT_UNPROVEN,
        "lift_ok": False,
        "printer_roundtrip_ok": False,
        "proofs_ok": False,
        "diff_sites_match": False,
        "fold_count": 0,
        "node_count": 0,
        "proofs": [],
        "error": None,
    }
    try:
        ast0 = luauast.parse(source)
        rt0 = ir.roundtrip(ast0)
        if not rt0["bytes_equal"]:
            result["error"] = "lift/emit baseline not lossless"
            return result
        result["lift_ok"] = True
        ir0 = ir.lift(ast0)
        ir1, proofs = fold_numeric_constants(ir0)
        result["proofs"] = proofs
        result["fold_count"] = len(proofs)
        result["node_count"] = ir1["nodes"]
        applied = ir.apply_passes(ir0, [{
            "name": PASS_NAME,
            "fn": lambda d: fold_numeric_constants(d)[0],
            "equivalence": ir.EQUIV_PRESERVED,
        }])
        ast1 = ir.emit(applied["ir"])
        s1 = luauast.render(ast1)
        ast2 = luauast.parse(s1)
        result["printer_roundtrip_ok"] = (ir.canon(strip_loc(ast1)) == ir.canon(strip_loc(ast2)))
        result["proofs_ok"] = all(check_proof(p) for p in proofs)
        sites = _fold_sites(ast0, ast1)
        proved = {(p["location"], p["result"]) for p in proofs if check_proof(p)}
        result["diff_sites_match"] = all((s["location"], s["result"]) in proved for s in sites)
        result["fold_sites"] = len(sites)
        if (result["printer_roundtrip_ok"] and result["proofs_ok"]
                and result["diff_sites_match"] and applied["verdict"] == ir.VERDICT_CONSERVED):
            result["verdict"] = ir.VERDICT_CONSERVED
            result["rendered"] = s1
    except (PassError, ir.IRError, ir.IRBudgetError, Exception) as exc:
        result["error"] = str(exc)
    return result


def sample_sources() -> dict[str, str]:
    return {
        "nested_arith": "local x = 1 + 2 * 3\nprint(x, 10 - 4)\n",
        "no_fold": "local x = a + 2\nprint(x)\n",
        "out_of_bound": "local x = 2000000000 + 2000000000\nprint(x)\n",
        "float_guard": "local x = 1.5 + 2\nprint(x)\n",
        "div_guard": "local x = 10 / 2\nprint(x)\n",
        "bxor_basic": "local x = bit32.bxor(23879, 23878)\nprint(x)\n",
        "bxor_uint32_result": "local x = bit32.bxor(2147483648, 0)\nprint(x)\n",
        "bxor_shadowed": "local function f(bit32) return bit32.bxor(1, 2) end\n",
        "bxor_nonconst": "local x = bit32.bxor(a, 2)\nprint(x)\n",
        "bxor_wrong_arity": "local x = bit32.bxor(1, 2, 3)\nprint(x)\n",
    }


def _self_test() -> int:
    cases = []

    def case(name, fn):
        try:
            fn()
            cases.append((name, True, None))
        except Exception as exc:
            cases.append((name, False, str(exc)))

    def t_proof_valid():
        assert check_proof({"op": "Add", "left": 1, "right": 2, "result": 3})
        assert check_proof({"op": "Mul", "left": 2, "right": 3, "result": 6})
        assert check_proof({"op": "Sub", "left": 10, "right": 4, "result": 6})

    def t_proof_rejects_bad():
        assert not check_proof({"op": "Add", "left": 1, "right": 2, "result": 4})
        assert not check_proof({"op": "Div", "left": 10, "right": 2, "result": 5})
        assert not check_proof({"op": "Add", "left": 2.5, "right": 1, "result": 3.5})
        assert not check_proof({"op": "Add", "left": True, "right": 1, "result": 2})
        assert not check_proof({"op": "Mul", "left": 2**31, "right": 2, "result": 0})
        # Bxor 護欄：結果必須落在 [0, 2^32) 且與 uint32 xor 一致
        assert check_proof({"op": "Bxor", "left": 23879, "right": 23878, "result": 1})
        assert check_proof({"op": "Bxor", "left": -1, "right": 0, "result": 0xFFFFFFFF})
        assert not check_proof({"op": "Bxor", "left": 1, "right": 2, "result": 4})
        assert not check_proof({"op": "Bxor", "left": 1, "right": 2, "result": -1})
        assert not check_proof({"op": "Bxor", "left": 1, "right": 2, "result": 2**32})
        assert not check_proof({"op": "Bxor", "left": 2**31 + 1, "right": 0, "result": 2**31 + 1})
        assert not check_proof({"op": "Bxor", "left": 1.5, "right": 2, "result": 3})
        assert not check_proof({"op": "Bxor", "left": True, "right": 2, "result": 3})

    def t_bxor_folds_and_uint32():
        r = verify_fold(sample_sources()["bxor_basic"])
        assert r["verdict"] == ir.VERDICT_CONSERVED, r
        assert r["fold_count"] == 1 and r["fold_sites"] == 1, r
        assert "bit32.bxor" not in r["rendered"] and "local x = 1" in r["rendered"], r
        r2 = verify_fold(sample_sources()["bxor_uint32_result"])
        assert r2["verdict"] == ir.VERDICT_CONSERVED, r2
        assert "2147483648" in r2["rendered"] and "bit32.bxor" not in r2["rendered"], r2

    def t_bxor_fail_closed_on_shadow_and_nonconst():
        for key in ("bxor_shadowed", "bxor_nonconst", "bxor_wrong_arity"):
            r = verify_fold(sample_sources()[key])
            assert r["fold_count"] == 0, (key, r)
            assert r["verdict"] == ir.VERDICT_CONSERVED, (key, r)

    def t_nested_arith_folds():
        r = verify_fold(sample_sources()["nested_arith"])
        assert r["verdict"] == ir.VERDICT_CONSERVED, r
        assert r["fold_count"] == 3, r  # 2*3, 1+6, 10-4
        assert "7" in r["rendered"] and "6" in r["rendered"]

    def t_no_fold_unchanged():
        r = verify_fold(sample_sources()["no_fold"])
        assert r["verdict"] == ir.VERDICT_CONSERVED, r
        assert r["fold_count"] == 0

    def t_out_of_bound_not_folded():
        r = verify_fold(sample_sources()["out_of_bound"])
        assert r["fold_count"] == 0, r
        assert r["verdict"] == ir.VERDICT_CONSERVED, r

    def t_float_not_folded():
        r = verify_fold(sample_sources()["float_guard"])
        assert r["fold_count"] == 0, r

    def t_div_not_folded():
        r = verify_fold(sample_sources()["div_guard"])
        assert r["fold_count"] == 0, r

    def t_no_verdict_words_in_honesty():
        assert "FULLY_RESOLVED" not in HONESTY

    case("proof valid", t_proof_valid)
    case("proof rejects bad", t_proof_rejects_bad)
    case("bxor folds and uint32", t_bxor_folds_and_uint32)
    case("bxor fail closed on shadow and nonconst", t_bxor_fail_closed_on_shadow_and_nonconst)
    case("nested arith folds", t_nested_arith_folds)
    case("no fold unchanged", t_no_fold_unchanged)
    case("out of bound not folded", t_out_of_bound_not_folded)
    case("float not folded", t_float_not_folded)
    case("div not folded", t_div_not_folded)
    case("no verdict upgrade words", t_no_verdict_words_in_honesty)
    bad = [(n, e) for n, ok, e in cases if not ok]
    for n, ok, e in cases:
        print(f"  {'ok' if ok else 'FAIL'} {n}" + (f": {e}" if e else ""))
    print(f"# {len(cases) - len(bad)} passed, {len(bad)} failed")
    return 1 if bad else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="stage-3 safe-bound numeric fold Pass")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--check-file", help="verify a Lua source file (no execution)")
    args = ap.parse_args(argv)
    if args.self_test:
        return _self_test()
    if args.check_file:
        text = Path(args.check_file).read_text(encoding="latin-1")
        report = verify_fold(text)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["verdict"] == ir.VERDICT_CONSERVED else 1
    ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

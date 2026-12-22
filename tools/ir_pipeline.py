#!/usr/bin/env python3
"""Revelune stage-3 IR core — faithful AST <-> IR round-trip plus a Pass skeleton.

The IR is a REPRESENTATION, not a deobfuscation. This module lifts a luau-ast AST
JSON dict into a canonical, serializable, fingerprintable IR, and proves the lift
is lossless by round-tripping: emit(lift(ast)) must equal the original ast in its
canonical (sort_keys) byte form. No Lua is executed, no network, no input writes.

Honesty: a lossless round-trip proves representation correctness, NOT semantic
equivalence. The only built-in Pass is the identity Pass. CONSERVED/UNPROVEN are
confidence notes; they never touch FULL/PARTIAL/UNRESOLVED verdicts.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

TOOL_VERSION = "1.0"
IR_SCHEMA = "revelune.ir/1"
VERDICT_CONSERVED = "CONSERVED"
VERDICT_UNPROVEN = "UNPROVEN"
EQUIV_PRESERVED = "preserved"
EQUIV_UNPROVEN = "unproven"

DEFAULT_MAX_NODES = 200000
DEFAULT_MAX_DEPTH = 512

HONESTY = (
    "本工具量的是 AST 與 IR 之間往返是否無損，這是表示層的正確性，不是語意等價證明。"
    "內建唯一的 Pass 是 identity，不改程式；任何轉換 Pass 若宣稱 preserved，"
    "必須另外提出靜態證明，否則只能標 unproven。CONSERVED/UNPROVEN 是信心附註，"
    "不改 FULL/PARTIAL/UNRESOLVED 三態判詞。本工具不執行 Lua、不上網、不改寫輸入檔。"
)


class IRBudgetError(Exception):
    pass


class IRError(Exception):
    pass


# ---------------------------------------------------------------- canonical form

def canon(obj) -> str:
    """Stable byte form used for lossless comparison and fingerprinting."""
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def fingerprint(ir: dict) -> str:
    """sha256 of the canonical IR bytes (schema included)."""
    return hashlib.sha256(canon(ir).encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- lift / emit

def lift(ast, *, max_nodes=DEFAULT_MAX_NODES, max_depth=DEFAULT_MAX_DEPTH) -> dict:
    """Lift a luau-ast AST (dict/list/scalar) into the canonical IR.

    IR node shape:
      {"k": <luau-ast node type>, "s": <location string>, "a": {scalar attrs},
       "c": {field -> child IR (list or node)}}
    Non-node values are returned as-is. Budget is checked on every node/depth.
    """
    state = {"nodes": 0, "max_nodes": max_nodes, "max_depth": max_depth}

    def walk(value, depth: int):
        if depth > max_depth:
            raise IRBudgetError(f"max_depth exceeded at depth {depth}")
        # A luau-ast node is a dict carrying a string "type" that starts with "Ast".
        if isinstance(value, dict) and isinstance(value.get("type"), str) \
                and value["type"].startswith("Ast"):
            state["nodes"] += 1
            if state["nodes"] > max_nodes:
                raise IRBudgetError(f"max_nodes exceeded: {state['nodes']}")
            node = {"k": value["type"], "s": value.get("location"), "a": {}, "c": {}}
            for key in sorted(value.keys()):
                if key == "type":
                    continue
                if key == "location":
                    continue
                child = value[key]
                if _is_node(child) or _is_node_list(child):
                    node["c"][key] = walk(child, depth + 1)
                else:
                    node["a"][key] = copy.deepcopy(child)
            return node
        if isinstance(value, list):
            return [walk(item, depth + 1) for item in value]
        if isinstance(value, dict):
            return {key: walk(item, depth + 1) for key, item in sorted(value.items())}
        return value  # scalar: str/int/float/bool/None

    ir = walk(ast, 0)
    return {"schema": IR_SCHEMA, "version": TOOL_VERSION, "nodes": state["nodes"], "root": ir}


def _is_node(value) -> bool:
    return isinstance(value, dict) and isinstance(value.get("type"), str) \
        and value["type"].startswith("Ast")


def _is_node_list(value) -> bool:
    return isinstance(value, list) and any(_is_node(item) for item in value)


def is_ir_node(value) -> bool:
    return isinstance(value, dict) and set(value.keys()) == {"k", "s", "a", "c"} \
        and isinstance(value.get("k"), str) and value["k"].startswith("Ast")


def emit(ir: dict):
    """Reverse of lift: rebuild the AST from the IR. Fails closed on bad IR."""
    if not isinstance(ir, dict) or ir.get("schema") != IR_SCHEMA:
        raise IRError("emit: schema mismatch")
    if "root" not in ir:
        raise IRError("emit: missing root")

    def build(value):
        if is_ir_node(value):
            out = {"type": value["k"]}
            if value["s"] is not None:
                out["location"] = value["s"]
            for key, val in value["a"].items():
                out[key] = copy.deepcopy(val)
            for key, val in value["c"].items():
                out[key] = build(val)
            return out
        if isinstance(value, list):
            return [build(item) for item in value]
        if isinstance(value, dict):
            return {key: build(item) for key, item in value.items()}
        return value

    return build(ir["root"])


def roundtrip(ast, *, max_nodes=DEFAULT_MAX_NODES, max_depth=DEFAULT_MAX_DEPTH) -> dict:
    """Lift then emit; CONSERVED only if canonical bytes are identical.

    This is the statically provable core of stage 3: it catches any field that
    lift dropped or altered, without executing Lua or depending on luau-ast.
    """
    result = {
        "verdict": VERDICT_UNPROVEN,
        "lift_ok": False,
        "bytes_equal": False,
        "node_count": 0,
        "error": None,
    }
    try:
        ir = lift(ast, max_nodes=max_nodes, max_depth=max_depth)
        result["node_count"] = ir["nodes"]
        rebuilt = emit(ir)
        result["lift_ok"] = True
        result["bytes_equal"] = canon(ast) == canon(rebuilt)
        result["verdict"] = VERDICT_CONSERVED if result["bytes_equal"] else VERDICT_UNPROVEN
    except (IRBudgetError, IRError) as exc:
        result["error"] = str(exc)
    return result


# ---------------------------------------------------------------- Pass skeleton

def identity_pass(ir: dict) -> dict:
    """The only built-in Pass: a faithful deep copy. Semantics-preserving by
    construction because it returns the same canonical structure."""
    return copy.deepcopy(ir)


def apply_passes(ir: dict, passes, *, budget=None) -> dict:
    """Apply an ordered list of {name, fn, equivalence} Pass declarations.

    A Pass is a pure function ir -> ir. It may only be marked `preserved` if
    the caller has a separate static proof; otherwise it must be `unproven`.
    Any unproven pass — or any pass that breaks re-emit — downgrades the whole
    result to UNPROVEN. Verdicts are confidence notes only.
    """
    budget = budget or {}
    max_nodes = budget.get("max_nodes", DEFAULT_MAX_NODES)
    trace = []
    current = copy.deepcopy(ir)
    all_conserved = True
    for declaration in passes:
        if not isinstance(declaration, dict) or "fn" not in declaration:
            raise IRError("apply_passes: each pass needs a fn")
        name = declaration.get("name", "unnamed")
        equivalence = declaration.get("equivalence", EQUIV_UNPROVEN)
        if equivalence not in (EQUIV_PRESERVED, EQUIV_UNPROVEN):
            raise IRError(f"apply_passes: bad equivalence {equivalence!r}")
        before = current["nodes"] if "nodes" in current else _count_nodes(current["root"])
        try:
            current = declaration["fn"](copy.deepcopy(current))
        except Exception as exc:  # a throwing pass is unproven and stops the chain
            trace.append({"name": name, "equivalence": EQUIV_UNPROVEN,
                          "applied": False, "error": str(exc)})
            all_conserved = False
            break
        after = _count_nodes(current.get("root"))
        if after > max_nodes:
            raise IRBudgetError(f"max_nodes exceeded after pass {name}: {after}")
        current["nodes"] = after
        # Re-emit must still work; any structural damage is unproven.
        try:
            emit(current)
            reemit_ok = True
        except IRError:
            reemit_ok = False
        pass_ok = (equivalence == EQUIV_PRESERVED) and reemit_ok
        if not pass_ok:
            all_conserved = False
        trace.append({"name": name, "equivalence": equivalence, "applied": True,
                      "nodes_before": before, "nodes_after": after,
                      "reemit_ok": reemit_ok})
    return {
        "ir": current,
        "trace": trace,
        "verdict": VERDICT_CONSERVED if all_conserved else VERDICT_UNPROVEN,
        "fingerprint": fingerprint(current),
    }


def _count_nodes(root) -> int:
    count = 0
    stack = [root]
    while stack:
        value = stack.pop()
        if is_ir_node(value):
            count += 1
            stack.extend(value["c"].values())
        elif isinstance(value, list):
            stack.extend(value)
        elif isinstance(value, dict):
            stack.extend(value.values())
    return count


# ---------------------------------------------------------------- serialize

def dump_ir(ir: dict) -> str:
    """Canonical JSON text, stable across runs (same tree => same bytes)."""
    return canon(ir) + "\n"


def load_ir(text: str) -> dict:
    try:
        ir = json.loads(text)
    except json.JSONDecodeError as exc:
        raise IRError(f"load_ir: invalid JSON: {exc}") from exc
    if not isinstance(ir, dict) or ir.get("schema") != IR_SCHEMA:
        raise IRError("load_ir: schema mismatch")
    if not is_ir_node(ir.get("root")):
        raise IRError("load_ir: root is not an IR node")
    return ir


# ---------------------------------------------------------------- fixtures

def sample_ast() -> dict:
    """A small luau-ast shaped AST fixture (not vendor output, not a real sample)."""
    return {
        "type": "AstStatBlock", "location": "0,0 - 2,0", "hasEnd": True,
        "body": [
            {"type": "AstStatLocal", "location": "0,0 - 0,15",
             "vars": [{"luauType": None, "name": "x", "isConst": False,
                       "type": "AstLocal", "location": "0,6 - 0,7"}],
             "values": [{"type": "AstExprBinary", "location": "0,10 - 0,15", "op": "Add",
                         "left": {"type": "AstExprConstantNumber", "location": "0,10 - 0,11", "value": 1},
                         "right": {"type": "AstExprConstantNumber", "location": "0,14 - 0,15", "value": 2}}]},
            {"type": "AstStatExpr", "location": "1,0 - 1,8",
             "expr": {"type": "AstExprCall", "location": "1,0 - 1,8", "self": False,
                      "func": {"type": "AstExprGlobal", "location": "1,0 - 1,5", "global": "print"},
                      "args": [{"type": "AstExprLocal", "location": "1,6 - 1,7",
                                "local": {"luauType": None, "name": "x", "isConst": False,
                                          "type": "AstLocal", "location": "0,6 - 0,7"}}]}},
        ],
    }


# ---------------------------------------------------------------- self-test

def _self_test() -> int:
    passed = 0
    failed = 0

    def check(name, fn):
        nonlocal passed, failed
        try:
            fn()
            passed += 1
            print(f"  ok   {name}")
        except Exception as exc:
            failed += 1
            print(f"  FAIL {name}: {exc}")

    ast = sample_ast()

    def t_roundtrip():
        r = roundtrip(ast)
        assert r["lift_ok"] and r["bytes_equal"] and r["verdict"] == VERDICT_CONSERVED, r
    check("lossless round-trip", t_roundtrip)

    def t_schema():
        ir = lift(ast)
        assert ir["schema"] == IR_SCHEMA and ir["root"]["k"] == "AstStatBlock"
    check("schema and root kind", t_schema)

    def t_node_count():
        ir = lift(ast)
        assert ir["nodes"] == _count_nodes(ir["root"]) and ir["nodes"] >= 10
    check("node count conserved", t_node_count)

    def t_scalar_attrs():
        ir = lift(ast)
        call = ir["root"]["c"]["body"][1]["c"]["expr"]
        assert call["a"]["self"] is False
        assert call["c"]["func"]["a"]["global"] == "print"
    check("scalar attributes preserved", t_scalar_attrs)

    def t_list_children():
        ir = lift(ast)
        body = ir["root"]["c"]["body"]
        assert isinstance(body, list) and len(body) == 2
        assert body[0]["k"] == "AstStatLocal"
    check("list-of-nodes children preserved", t_list_children)

    def t_deep_nested():
        ir = lift(ast)
        expr = ir["root"]["c"]["body"][0]["c"]["values"][0]
        assert expr["k"] == "AstExprBinary" and expr["a"]["op"] == "Add"
        assert expr["c"]["left"]["a"]["value"] == 1
    check("deep binary expression structure", t_deep_nested)

    def t_location():
        ir = lift(ast)
        assert ir["root"]["s"] == "0,0 - 2,0"
        assert emit(ir)["location"] == "0,0 - 2,0"
    check("source span preserved", t_location)

    def t_identity_pass():
        ir = lift(ast)
        out = apply_passes(ir, [{"name": "id", "fn": identity_pass,
                                 "equivalence": EQUIV_PRESERVED}])
        assert out["verdict"] == VERDICT_CONSERVED and out["trace"][0]["applied"]
    check("identity pass conserves", t_identity_pass)

    def t_unproven_pass():
        ir = lift(ast)
        def change(ir2):
            ir2["root"]["a"]["marker"] = "changed"
            return ir2
        out = apply_passes(ir, [{"name": "change", "fn": change,
                                 "equivalence": EQUIV_UNPROVEN}])
        assert out["verdict"] == VERDICT_UNPROVEN
    check("unproven pass downgrades", t_unproven_pass)

    def t_throwing_pass():
        ir = lift(ast)
        def boom(_):
            raise RuntimeError("boom")
        out = apply_passes(ir, [{"name": "boom", "fn": boom,
                                 "equivalence": EQUIV_PRESERVED}])
        assert out["verdict"] == VERDICT_UNPROVEN and out["trace"][0]["applied"] is False
    check("throwing pass stops chain", t_throwing_pass)

    def t_fingerprint_stable():
        assert fingerprint(lift(ast)) == fingerprint(lift(copy.deepcopy(ast)))
    check("fingerprint stable across runs", t_fingerprint_stable)

    def t_dump_load():
        ir = lift(ast)
        text = dump_ir(ir)
        loaded = load_ir(text)
        assert canon(loaded) == canon(ir)
    check("dump/load canonical", t_dump_load)

    def t_budget_nodes():
        try:
            lift(ast, max_nodes=3)
        except IRBudgetError:
            return
        assert False, "budget not enforced"
    check("node budget enforced", t_budget_nodes)

    def t_budget_depth():
        try:
            lift(ast, max_depth=1)
        except IRBudgetError:
            return
        assert False, "depth budget not enforced"
    check("depth budget enforced", t_budget_depth)

    def t_no_verdict_words():
        # The IR tool must not emit the three-state verdicts in its own result.
        out = roundtrip(ast)
        assert "FULL" not in out["verdict"] and "PARTIAL" not in out["verdict"] \
            and out["verdict"] not in ("UNRESOLVED",)
    check("no three-state verdict leakage", t_no_verdict_words)

    def t_bad_schema():
        try:
            load_ir('{"schema":"wrong","root":{}}')
        except IRError:
            return
        assert False, "bad schema accepted"
    check("bad schema rejected", t_bad_schema)

    print(f"[ir_pipeline] self-test {passed} passed, {failed} failed")
    return 0 if failed == 0 else 1


# ---------------------------------------------------------------- CLI

def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Revelune stage-3 IR core")
    parser.add_argument("ast", nargs="?", help="luau-ast AST JSON file (root object)")
    parser.add_argument("--dump", help="write canonical IR JSON to this path")
    parser.add_argument("--text", action="store_true", help="print canonical IR to stdout")
    parser.add_argument("--self-test", action="store_true", help="run built-in self-test")
    args = parser.parse_args(argv)

    if args.self_test:
        return _self_test()
    if not args.ast:
        parser.error("provide an AST JSON file or --self-test")
    try:
        ast = json.loads(Path(args.ast).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ir_pipeline: cannot read AST: {exc}", file=sys.stderr)
        return 2
    try:
        ir = lift(ast)
    except IRBudgetError as exc:
        print(f"ir_pipeline: {exc}", file=sys.stderr)
        return 3
    result = roundtrip(ast)
    if args.dump:
        Path(args.dump).write_text(dump_ir(ir), encoding="utf-8")
    if args.text or not args.dump:
        print(dump_ir(ir), end="")
    print(f"[ir_pipeline] roundtrip={result['verdict']} nodes={result['node_count']} "
          f"fingerprint={fingerprint(ir)}", file=sys.stderr)
    return 0 if result["verdict"] == VERDICT_CONSERVED else 4


if __name__ == "__main__":
    sys.exit(main())

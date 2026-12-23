#!/usr/bin/env python3
"""Revelune stage-3 IR->Lua printer with a statically provable token-conservation loop.

This is a REPRESENTATION round-trip, not a deobfuscation and not a semantic
equivalence proof. From a Lua source S0 we parse -> lift (IR) -> emit (AST) ->
render (S1) -> parse (AST1), and require ALL of the following to hold:

  1. ir_pipeline.roundtrip(AST0) is CONSERVED (lift/emit lossless, p744).
  2. strip_loc(AST0) == strip_loc(AST1) -- identical AST structure ignoring
     source locations (which necessarily shift when re-printed).
  3. equivcheck.tokens(S0, false) == equivcheck.tokens(S1, false) -- the
     significant-token signature of src/equivcheck.js is identical, token for
     token (kind:value), so the printer did not change the program text.

All three are checked statically: no Lua is executed, no network, no input
writes. Comments and source locations are NOT preserved by the AST/IR layer;
that is stated honestly rather than hidden. CONSERVED/UNPROVEN are confidence
notes only and never touch FULL/PARTIAL/UNRESOLVED verdicts.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))
if str(ROOT / "core") not in sys.path:
    sys.path.insert(0, str(ROOT / "core"))

import ir_pipeline as ir  # noqa: E402
import luauast  # noqa: E402

TOOL_VERSION = "1.0"
VERDICT_CONSERVED = ir.VERDICT_CONSERVED
VERDICT_UNPROVEN = ir.VERDICT_UNPROVEN
EQUIVCHECK = ROOT / "src" / "equivcheck.js"

HONESTY = (
    "本工具量的是 IR→Lua 列印的表示層與 token 層守恆，不是語意等價證明，也不是去混淆。"
    "只有在 lift/emit 無損、剝除 location 後的 AST 結構相同、且 src/equivcheck.js 的"
    "顯著 token 簽名逐一相同時才記 CONSERVED；任一不成立即 fail-closed 記 UNPROVEN。"
    "AST/IR 層不保留註解與原始位置，且會把字串字面量統一為雙引號；"
    "因此非規範引號風格的輸入會如實降為 UNPROVEN，不放寬檢查器。CONSERVED/UNPROVEN 是信心附註，"
    "不改 FULL/PARTIAL/UNRESOLVED 三態判詞。本工具只做靜態語法解析，不執行 Lua、不上網、不改寫輸入。"
)


class IRPrinterError(Exception):
    pass


# ---------------------------------------------------------------- strip locations

def strip_loc(value):
    """Remove `location` / `argLocation` fields for structural comparison.

    Re-printing necessarily shifts column/line offsets; those are metadata, not
    program structure. Every other field (including `hasEnd` and `luauType`) is
    kept so any real structural change is caught.
    """
    if isinstance(value, dict):
        return {k: strip_loc(v) for k, v in value.items()
                if k not in ("location", "argLocation")}
    if isinstance(value, list):
        return [strip_loc(v) for v in value]
    return value


# ---------------------------------------------------------------- token signature

def token_signature(text: str, *, with_comments: bool = False) -> list[str]:
    """Significant-token signature from src/equivcheck.js (`kind:value` per token).

    Reuses the exact tokenizer the delivery pipeline's last-mile gate uses, so
    the printer's conservation claim is measured with the same yardstick.
    """
    script = (
        "const e=require(process.argv[1]);"
        "let s='';process.stdin.setEncoding('utf8');"
        "process.stdin.on('data',d=>s+=d);"
        "process.stdin.on('end',()=>process.stdout.write("
        "JSON.stringify(e.signature(s, process.argv[2]==='1'))));"
    )
    proc = subprocess.run(
        ["node", "-e", script, str(EQUIVCHECK), "1" if with_comments else "0"],
        input=text, text=True, encoding="utf-8", capture_output=True, timeout=60,
    )
    if proc.returncode != 0:
        raise IRPrinterError(f"equivcheck signature failed: {proc.stderr.strip()[:200]}")
    return json.loads(proc.stdout)


# ---------------------------------------------------------------- render

def render_ir(ir_obj: dict, *, indent: str = "  ") -> str:
    """IR -> Lua source text. Pure and static; fails closed on bad IR or unknown node."""
    try:
        ast = ir.emit(ir_obj)
    except ir.IRError as exc:
        raise IRPrinterError(f"render_ir: {exc}") from exc
    try:
        return luauast.render(ast, indent)
    except (ValueError, KeyError, TypeError) as exc:
        raise IRPrinterError(f"render_ir: luauast.render rejected node: {exc}") from exc


# ---------------------------------------------------------------- closed loop

def check_roundtrip(source_text: str, *, max_nodes=ir.DEFAULT_MAX_NODES,
                    max_depth=ir.DEFAULT_MAX_DEPTH) -> dict:
    """Prove the IR->Lua loop conserves structure and significant tokens.

    Returns a dict with verdict CONSERVED only when all three checks pass.
    """
    result = {
        "verdict": VERDICT_UNPROVEN,
        "lift_ok": False,
        "ast_equal": False,
        "tokens_equal": False,
        "node_count": 0,
        "token_count": 0,
        "error": None,
    }
    try:
        ast0 = luauast.parse(source_text)
    except Exception as exc:  # luau-ast parse failure is fail-closed, never a pass
        result["error"] = f"parse failed: {exc}"
        return result
    rt = ir.roundtrip(ast0, max_nodes=max_nodes, max_depth=max_depth)
    result["lift_ok"] = (rt["verdict"] == VERDICT_CONSERVED)
    result["node_count"] = rt["node_count"]
    if not result["lift_ok"]:
        result["error"] = f"lift/emit not conserved: {rt['error'] or 'bytes differ'}"
        return result
    try:
        printed = render_ir(ir.lift(ast0, max_nodes=max_nodes, max_depth=max_depth))
        ast1 = luauast.parse(printed)
    except Exception as exc:
        result["error"] = f"render/reparse failed: {exc}"
        return result
    result["ast_equal"] = (ir.canon(strip_loc(ast0)) == ir.canon(strip_loc(ast1)))
    sig0 = token_signature(source_text)
    sig1 = token_signature(printed)
    result["token_count"] = len(sig0)
    result["tokens_equal"] = (sig0 == sig1)
    if result["ast_equal"] and result["tokens_equal"]:
        result["verdict"] = VERDICT_CONSERVED
    else:
        result["error"] = ("structure differs" if not result["ast_equal"]
                           else "token signature differs")
    return result


# ---------------------------------------------------------------- fixtures

def sample_sources() -> dict[str, str]:
    """Small authored Lua sources (not vendor output, not real samples)."""
    return {
        "arithmetic": "local x = 1 + 2\nprint(x)\n",
        "control_flow": (
            "local a = 0\n"
            "for i = 1, 3 do\n"
            "  if i == 2 then\n"
            "    a = a + i\n"
            "  else\n"
            "    a = a - 1\n"
            "  end\n"
            "end\n"
            "return a\n"
        ),
        "table_call": (
            "local t = { key = 7, [2] = \"b\", 9 }\n"
            "local function f(n)\n"
            "  return n + t.key\n"
            "end\n"
            "print(f(3), t[2])\n"
        ),
    }


# ---------------------------------------------------------------- self-test

def _self_test() -> int:
    passed = 0
    failed = 0

    def case(name, fn):
        nonlocal passed, failed
        try:
            fn()
            passed += 1
            print(f"  ok   {name}")
        except Exception as exc:
            failed += 1
            print(f"  FAIL {name}: {exc}")

    def t_honesty():
        assert "不是語意等價" in HONESTY and "不執行 Lua" in HONESTY
        assert "FULL/PARTIAL/UNRESOLVED" in HONESTY and "註解" in HONESTY
    case("honesty statement present", t_honesty)

    def t_strip_loc_keeps_other_fields():
        a = {"type": "AstStatBlock", "location": "0,0 - 1,0", "hasEnd": True,
             "body": [{"type": "AstLocal", "location": "0,0 - 0,1", "name": "x", "isConst": True}]}
        s = strip_loc(a)
        assert "location" not in s and s["hasEnd"] is True
        assert s["body"][0]["isConst"] is True and "location" not in s["body"][0]
    case("strip_loc removes only locations", t_strip_loc_keeps_other_fields)

    def t_render_ir_from_sample_ast():
        ir0 = ir.lift(ir.sample_ast())
        text = render_ir(ir0)
        assert "local x = 1 + 2" in text and "print(x)" in text
    case("render_ir on sample_ast", t_render_ir_from_sample_ast)

    def t_render_ir_bad_schema():
        try:
            render_ir({"schema": "wrong", "root": {}})
            raise AssertionError("expected IRPrinterError")
        except IRPrinterError:
            pass
    case("render_ir rejects bad schema", t_render_ir_bad_schema)

    def t_render_ir_unknown_node():
        bad = {"schema": ir.IR_SCHEMA, "version": ir.TOOL_VERSION, "nodes": 1,
               "root": {"k": "AstStatBlock", "s": None, "a": {},
                        "c": {"body": [{"k": "AstStatUnknownXYZ", "s": None, "a": {}, "c": {}}]}}}
        try:
            render_ir(bad)
            raise AssertionError("expected IRPrinterError")
        except IRPrinterError:
            pass
    case("render_ir fails closed on unknown node", t_render_ir_unknown_node)

    def t_token_signature():
        sig = token_signature("local x = 1 + 2\nprint(x)")
        assert "word:local" in sig and "num:1" in sig and "word:print" in sig
    case("token_signature via equivcheck", t_token_signature)

    def t_token_signature_distinguishes_number_and_string():
        assert token_signature("local x = 1") != token_signature("local x = '1'")
    case("token_signature distinguishes kind", t_token_signature_distinguishes_number_and_string)

    def t_check_roundtrip_all_fixtures():
        for name, src in sample_sources().items():
            r = check_roundtrip(src)
            assert r["verdict"] == VERDICT_CONSERVED, (name, r)
            assert r["lift_ok"] and r["ast_equal"] and r["tokens_equal"], (name, r)
            assert r["node_count"] > 0 and r["token_count"] > 0
    case("check_roundtrip conserves all fixtures", t_check_roundtrip_all_fixtures)

    def t_comments_not_preserved_honestly():
        # Comments are dropped by the AST layer; token signature with comments
        # therefore differs, which is disclosed rather than silently claimed.
        src = "-- a comment\nlocal x = 1\n"
        r = check_roundtrip(src)
        assert r["verdict"] == VERDICT_CONSERVED  # code tokens conserved
        assert token_signature(src, with_comments=True) != token_signature(
            render_ir(ir.lift(luauast.parse(src))), with_comments=True)
    case("comments dropped disclosed, code tokens conserved", t_comments_not_preserved_honestly)

    def t_noncanonical_quote_downgrades():
        # Single-quoted string is normalized to double quotes by the AST layer;
        # structure is conserved but the strict token signature differs, so the
        # loop honestly downgrades to UNPROVEN instead of relaxing the checker.
        r = check_roundtrip("local s = 'b'\n")
        assert r["verdict"] == VERDICT_UNPROVEN and r["ast_equal"] is True
        assert r["tokens_equal"] is False and "token" in (r["error"] or ""), r
    case("noncanonical quote honestly downgrades", t_noncanonical_quote_downgrades)

    def t_bad_source_fail_closed():
        r = check_roundtrip("local x = ((((\n")
        assert r["verdict"] == VERDICT_UNPROVEN and r["error"], r
    case("bad source fails closed", t_bad_source_fail_closed)

    def t_budget_fail_closed():
        r = check_roundtrip("local x = 1\n", max_nodes=1)
        assert r["verdict"] == VERDICT_UNPROVEN and r["lift_ok"] is False
    case("budget exceeded fails closed", t_budget_fail_closed)

    def t_no_three_state_leak():
        r = check_roundtrip(sample_sources()["arithmetic"])
        assert r["verdict"] in (VERDICT_CONSERVED, VERDICT_UNPROVEN)
        assert "FULL" not in r["verdict"] and "PARTIAL" not in r["verdict"]
    case("no three-state verdict leakage", t_no_three_state_leak)

    def t_json_serializable():
        json.dumps(check_roundtrip(sample_sources()["arithmetic"]), ensure_ascii=False)
        json.dumps({"honesty": HONESTY}, ensure_ascii=False)
    case("reports are JSON serializable", t_json_serializable)

    print(f"[ir_printer] self-test {passed} passed, {failed} failed")
    return 0 if failed == 0 else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Revelune stage-3 IR->Lua printer")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--print", dest="print_file", help="IR JSON file -> Lua source on stdout")
    ap.add_argument("--check", dest="check_file", help="Lua source -> static conservation report JSON")
    ap.add_argument("--token-sig", dest="sig_file", help="Lua source -> equivcheck token signature JSON")
    args = ap.parse_args(argv)

    if args.self_test:
        return _self_test()
    if args.print_file:
        ir_obj = ir.load_ir(Path(args.print_file).read_text(encoding="utf-8"))
        sys.stdout.write(render_ir(ir_obj) + "\n")
        return 0
    if args.check_file:
        text = Path(args.check_file).read_text(encoding="latin-1")
        report = check_roundtrip(text)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["verdict"] == VERDICT_CONSERVED else 1
    if args.sig_file:
        text = Path(args.sig_file).read_text(encoding="latin-1")
        print(json.dumps(token_signature(text), ensure_ascii=False, indent=2))
        return 0
    ap.error("provide --self-test, --print, --check, or --token-sig")


if __name__ == "__main__":
    sys.exit(main())

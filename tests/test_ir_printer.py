# -*- coding: utf-8 -*-
"""Self-running tests for tools/ir_printer.py（p750 階段三 IR→Lua printer）。

測的是：IR→Lua 列印的表示層與 token 層守恆閉環、接 equivcheck 的 token 簽名、
剝除 location 的 AST 結構對照、註解/引號正規化的如實降級、fail-closed
（壞 schema／未知節點／壞原始碼／額度超標）、以及「不碰三態」。
全程只靜態語法解析，用自己的合成 Lua，不執行 Lua、不上網。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


printer = _load("ir_printer", ROOT / "tools" / "ir_printer.py")
irp = _load("ir_pipeline", ROOT / "tools" / "ir_pipeline.py")


def _cli(*args):
    return subprocess.run(
        [sys.executable, "-X", "utf8", str(ROOT / "tools" / "ir_printer.py"), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
    )


def t_self_test_all_pass():
    assert printer._self_test() == 0


def t_honesty_present():
    assert "不是語意等價" in printer.HONESTY
    assert "不執行 Lua" in printer.HONESTY
    assert "不改 FULL/PARTIAL/UNRESOLVED" in printer.HONESTY
    assert "註解" in printer.HONESTY and "雙引號" in printer.HONESTY


def t_render_ir_from_sample_ast():
    text = printer.render_ir(irp.lift(irp.sample_ast()))
    assert "local x = 1 + 2" in text and "print(x)" in text


def t_render_ir_rejects_bad_schema():
    try:
        printer.render_ir({"schema": "wrong", "root": {}})
        raise AssertionError("expected IRPrinterError")
    except printer.IRPrinterError:
        pass


def t_render_ir_rejects_unknown_node():
    bad = {"schema": irp.IR_SCHEMA, "version": irp.TOOL_VERSION, "nodes": 1,
           "root": {"k": "AstStatBlock", "s": None, "a": {},
                    "c": {"body": [{"k": "AstStatBogusXYZ", "s": None, "a": {}, "c": {}}]}}}
    try:
        printer.render_ir(bad)
        raise AssertionError("expected IRPrinterError")
    except printer.IRPrinterError:
        pass


def t_strip_loc_removes_only_locations():
    a = {"type": "AstStatBlock", "location": "0,0 - 1,0", "hasEnd": True,
         "body": [{"type": "AstLocal", "location": "0,0 - 0,1", "name": "x", "isConst": True,
                   "argLocation": "0,2 - 0,3"}]}
    s = printer.strip_loc(a)
    assert "location" not in s and s["hasEnd"] is True
    assert s["body"][0]["isConst"] is True
    assert "location" not in s["body"][0] and "argLocation" not in s["body"][0]


def t_token_signature_uses_equivcheck():
    sig = printer.token_signature("local x = 1 + 2\nprint(x)")
    assert "word:local" in sig and "num:1" in sig and "word:print" in sig
    # same yardstick as src/equivcheck.js
    r = subprocess.run(
        ["node", "-e", "const e=require('./src/equivcheck');"
         "process.stdout.write(JSON.stringify(e.signature('local x = 1 + 2\\nprint(x)', false)));"],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert sig == json.loads(r.stdout)


def t_token_signature_distinguishes_kind():
    assert printer.token_signature("local x = 1") != printer.token_signature("local x = '1'")


def t_check_roundtrip_all_fixtures_conserved():
    for name, src in printer.sample_sources().items():
        r = printer.check_roundtrip(src)
        assert r["verdict"] == printer.VERDICT_CONSERVED, (name, r)
        assert r["lift_ok"] and r["ast_equal"] and r["tokens_equal"], (name, r)
        assert r["node_count"] > 0 and r["token_count"] > 0


def t_comments_dropped_disclosed():
    src = "-- a comment\nlocal x = 1\n"
    r = printer.check_roundtrip(src)
    assert r["verdict"] == printer.VERDICT_CONSERVED
    rendered = printer.render_ir(irp.lift(printer.__dict__["luauast"].parse(src)))
    assert printer.token_signature(src, with_comments=True) != printer.token_signature(
        rendered, with_comments=True)


def t_noncanonical_quote_honestly_downgrades():
    r = printer.check_roundtrip("local s = 'b'\n")
    assert r["verdict"] == printer.VERDICT_UNPROVEN
    assert r["ast_equal"] is True and r["tokens_equal"] is False


def t_bad_source_fail_closed():
    r = printer.check_roundtrip("local x = ((((\n")
    assert r["verdict"] == printer.VERDICT_UNPROVEN and r["error"]


def t_budget_fail_closed():
    r = printer.check_roundtrip("local x = 1\n", max_nodes=1)
    assert r["verdict"] == printer.VERDICT_UNPROVEN and r["lift_ok"] is False


def t_no_three_state_leak():
    r = printer.check_roundtrip(printer.sample_sources()["arithmetic"])
    assert r["verdict"] in (printer.VERDICT_CONSERVED, printer.VERDICT_UNPROVEN)
    assert "FULL" not in r["verdict"] and "PARTIAL" not in r["verdict"]


def t_cli_self_test():
    assert _cli("--self-test").returncode == 0


def t_cli_print_ir():
    with tempfile.TemporaryDirectory() as td:
        ir_file = Path(td) / "ir.json"
        ir_file.write_text(irp.dump_ir(irp.lift(irp.sample_ast())), encoding="utf-8")
        r = _cli("--print", str(ir_file))
        assert r.returncode == 0, r.stderr
        assert "local x = 1 + 2" in r.stdout and "print(x)" in r.stdout


def t_cli_check_good_and_bad():
    with tempfile.TemporaryDirectory() as td:
        good = Path(td) / "good.lua"
        bad = Path(td) / "bad.lua"
        good.write_text(printer.sample_sources()["arithmetic"], encoding="latin-1")
        bad.write_text("local x = ((((\n", encoding="latin-1")
        rg = _cli("--check", str(good))
        assert rg.returncode == 0, rg.stdout + rg.stderr
        assert json.loads(rg.stdout)["verdict"] == printer.VERDICT_CONSERVED
        rb = _cli("--check", str(bad))
        assert rb.returncode == 1
        assert json.loads(rb.stdout)["verdict"] == printer.VERDICT_UNPROVEN


def t_cli_token_sig():
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "s.lua"
        f.write_text("local x = 1\n", encoding="latin-1")
        r = _cli("--token-sig", str(f))
        assert r.returncode == 0, r.stderr
        assert "word:local" in json.loads(r.stdout)


def t_reports_json_serializable():
    json.dumps(printer.check_roundtrip(printer.sample_sources()["arithmetic"]), ensure_ascii=False)
    json.dumps({"honesty": printer.HONESTY}, ensure_ascii=False)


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

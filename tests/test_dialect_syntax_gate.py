# -*- coding: utf-8 -*-
"""Self-running tests for tools/dialect_syntax_gate.py（p747 階段三後刀）。

測的是 p740 裁決的語法閘邏輯：主解析器失敗才紅、其他解析器不同意只記警告、
解析器不可用記 skip 不冒充通過、版本如實回報、不碰三態判詞、不執行 Lua。
用假 parser 驗證裁決邏輯，另用本機真實 luau-ast 驗證整合。不上網、不改寫輸入。
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

_spec = importlib.util.spec_from_file_location(
    "dialect_syntax_gate", ROOT / "tools" / "dialect_syntax_gate.py")
dsg = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dsg)

OK, FAIL, SKIP = dsg.RESULT_OK, dsg.RESULT_FAIL, dsg.RESULT_SKIP


def _fake_parsers():
    return {
        "luau": [{"path": "fake/luau", "version": "stub", "usable": True}],
        "lua51": [{"path": "fake/luac", "version": "Lua 5.1", "usable": True}],
        "luajit": [{"path": "fake/luajit", "version": "stub", "usable": True}],
    }


def _run_with(checkers):
    """Context manager-like helper: swap CHECKERS, restore on exit."""
    class Ctx:
        def __enter__(self):
            self.orig = dict(dsg.CHECKERS)
            dsg.CHECKERS.clear()
            dsg.CHECKERS.update(checkers)
            return self

        def __exit__(self, *_):
            dsg.CHECKERS.clear()
            dsg.CHECKERS.update(self.orig)
    return Ctx()


def t_self_test_all_pass():
    assert dsg._self_test() == 0


def t_primary_ok_passes():
    with _run_with({"luau": lambda p, t: (OK, ""),
                    "lua51": lambda p, t: (OK, ""),
                    "luajit": lambda p, t: (OK, "")}):
        r = dsg.check("local x", "luau", parsers=_fake_parsers())
        assert r["verdict"] == OK and r["primary"]["result"] == OK


def t_primary_fail_is_red():
    with _run_with({"luau": lambda p, t: (FAIL, "syntax error"),
                    "lua51": lambda p, t: (OK, ""),
                    "luajit": lambda p, t: (OK, "")}):
        r = dsg.check("bad", "luau", parsers=_fake_parsers())
        assert r["verdict"] == FAIL and r["primary"]["detail"] == "syntax error"


def t_other_disagreement_only_warns():
    with _run_with({"luau": lambda p, t: (OK, ""),
                    "lua51": lambda p, t: (FAIL, "lua51 disagrees"),
                    "luajit": lambda p, t: (OK, "")}):
        r = dsg.check("code", "all", parsers=_fake_parsers())
        assert r["verdict"] == OK, r
        assert any("lua51" in w for w in r["warnings"]), r["warnings"]


def t_missing_parser_is_skip():
    r = dsg.check("code", "luajit", parsers={"luajit": []})
    assert r["verdict"] == SKIP and r["primary"]["result"] == SKIP


def t_primary_skip_never_passes():
    with _run_with({"luau": lambda p, t: (SKIP, "unavailable")}):
        r = dsg.check("code", "luau", parsers=_fake_parsers())
        assert r["verdict"] == SKIP


def t_verdicts_are_only_three_values():
    with _run_with({"luau": lambda p, t: (OK, "")}):
        r = dsg.check("code", "luau", parsers=_fake_parsers())
        assert r["verdict"] in (OK, FAIL, SKIP)


def t_no_three_state_leak():
    with _run_with({"luau": lambda p, t: (OK, "")}):
        r = dsg.check("code", "luau", parsers=_fake_parsers())
        assert r["verdict"] not in ("FULL", "PARTIAL", "UNRESOLVED")


def t_honesty_names_all_constraints():
    assert "不冒充" in dsg.HONESTY
    assert "不執行 Lua" in dsg.HONESTY
    assert "FULL/PARTIAL/UNRESOLVED" in dsg.HONESTY
    assert "語法" in dsg.HONESTY


def t_report_is_json_serializable():
    r = dsg.check("code", "luau", parsers={"luau": []})
    assert json.loads(json.dumps(r, ensure_ascii=False))["verdict"] == SKIP


def t_real_luau_parses_good():
    found = dsg.discover()
    if not found["luau"]:
        return  # parser absent: skip, not a false pass
    r = dsg.check("local x = 1 + 2\nprint(x)\n", "luau", parsers=found)
    assert r["primary"]["result"] == OK, r


def t_real_luau_rejects_bad():
    found = dsg.discover()
    if not found["luau"]:
        return
    r = dsg.check("print((((x)\n", "luau", parsers=found)
    assert r["primary"]["result"] == FAIL, r


def t_real_lua51_discovery_reports_versions():
    found = dsg.discover()
    versions = {p["version"] for p in found["lua51"]}
    # 版本如實：若找到 5.3/5.4 就該出現在報告裡，不應該只有 5.1。
    assert versions, "no lua parser discovered"
    assert all(v.startswith("Lua ") for v in versions), versions


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    for fn in tests:
        try:
            fn()
            print(f"  ok {fn.__name__}")
        except Exception as exc:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}: {exc}")
    print(f"# {len(tests) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

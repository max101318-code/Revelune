# -*- coding: utf-8 -*-
"""Self-running tests for tools/concolic_explore.py（p756 階段四受控 Concolic 探索）。

只用 tests/fixtures/synthetic_concolic/ 內帶合成標記的無害夾具；不執行不明樣本、
不碰三態、不開網路、不改 writing/envlog.luau。最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "concolic_explore.py"
FIXTURE = ROOT / "tests" / "fixtures" / "synthetic_concolic" / "case_whitelist.luau"

spec = importlib.util.spec_from_file_location("_concolic_explore", TOOL)
c = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
spec.loader.exec_module(c)  # type: ignore[union-attr]


def _cli(*args):
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, errors="replace", timeout=300, check=False)


def t_selftest_cli():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "13/13 passed" in r.stdout, r.stdout


def t_discover_cli():
    r = _cli("--discover")
    assert r.returncode == 0, r.stdout + r.stderr
    d = json.loads(r.stdout)
    assert d["tool"] == "tools/concolic_explore.py"
    assert d["marker"] == c.MARKER
    assert "caps:" in d["sandbox"]


def t_explore_proves_hidden_branches():
    r = c.explore(FIXTURE)
    assert r["rounds_total"] > 1 and r["rounds_ok"] == r["rounds_total"], r
    assert r["origin"] == f"concolic://{r['sha256']}#{FIXTURE.name}"
    assert any(f["key"] == "placeid_default" for f in r["baseline_frames"])
    assert any(f["key"] == "table_create_negative" for f in r["trap_recoveries"])
    unlocked = {(f["kind"], f["key"], f["value"]) for f in r["unlocked_by_injection"]}
    assert ("branch", "placeid_whitelist", "PlaceIdBranchUnlocked") in unlocked, unlocked
    assert ("branch", "name_whitelist", "NameBranchUnlocked") in unlocked, unlocked
    assert ("branch", "userid_whitelist", "UserIdBranchUnlocked") in unlocked, unlocked
    assert set(r["conditional_constants_decoded"]) == {
        "PlaceIdBranchUnlocked", "NameBranchUnlocked", "UserIdBranchUnlocked"}


def t_no_execution_side_effect():
    before = FIXTURE.read_bytes()
    r = c.explore(FIXTURE)
    assert r["rounds_ok"] > 0
    assert FIXTURE.read_bytes() == before


def t_refuse_unknown_and_unmarked():
    r = _cli("--run", str(ROOT / "sample" / "Blox Fruit.lua"))
    assert r.returncode == 2 and "拒絕" in r.stderr, r.stderr
    r = _cli("--run", str(ROOT / "README.md"))
    assert r.returncode == 2 and "拒絕" in r.stderr, r.stderr


def t_cli_run_json_and_text():
    with tempfile.TemporaryDirectory(prefix="concolic_test_") as td:
        out = Path(td) / "report.json"
        r = _cli("--run", str(FIXTURE), "--json", str(out), "--text")
        assert r.returncode == 0, r.stdout + r.stderr
        assert "注入後才解鎖" in r.stdout
        d = json.loads(out.read_text(encoding="utf-8"))
        assert d["origin"].startswith("concolic://")
        assert len(d["conditional_constants_decoded"]) == 3


def t_refuse_report_overwriting_input():
    r = _cli("--run", str(FIXTURE), "--json", str(FIXTURE))
    assert r.returncode == 2 and "不可等於輸入檔" in r.stderr, r.stderr


def t_honesty_and_bounds():
    src = TOOL.read_text(encoding="utf-8")
    assert "非語意等價" in c.HONESTY or "不是語意等價證明" in c.HONESTY
    assert "拒絕執行不明樣本" in c.HONESTY
    assert "不改 FULL/PARTIAL/UNRESOLVED 三態判詞" in c.HONESTY
    assert "runtime/envlog.luau" in c.HONESTY
    assert c.MAX_ROUNDS <= 24
    assert "FIXTURE_DIR = ROOT /" in src
    assert "C:\\Users" not in src and "OneDrive" not in src


def t_production_runtime_untouched():
    assert (ROOT / "runtime" / "envlog.luau").is_file()
    assert (ROOT / "runtime" / "envlog_trace_hook.luau").is_file()
    assert "concolic" not in (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8").lower()


def t_neuter_guards():
    """拿掉三道守衛各必紅：目錄 allowlist、合成標記、預算上限。"""
    src = TOOL.read_text(encoding="utf-8")
    cases = [
        ("allowlist", "except ValueError as exc:\n        raise ValueError", "if False:\n        raise ValueError"),
        ("marker", 'if not first_line.startswith(MARKER):', 'if False:'),
        ("round_cap", "if len(rounds) >= MAX_ROUNDS:", "if False:"),
    ]
    with tempfile.TemporaryDirectory(prefix="concolic_neuter_") as td:
        d = Path(td)
        for name, old, new in cases:
            assert old in src, name
            p = d / f"neuter_{name}.py"
            p.write_text(src.replace(old, new, 1), encoding="utf-8")
            r = subprocess.run([sys.executable, str(p), "--self-test"], cwd=str(ROOT),
                               capture_output=True, text=True, errors="replace", timeout=300)
            ok = (r.returncode != 0)
            if name == "marker":
                # 拿掉標記守衛後，refuse unmarked 那一案會變成「標記不合格也被接受」，self-test 必紅
                ok = ok or ("FAIL  refuse unmarked" in r.stdout)
            print(f"  {'ok' if ok else 'FAIL'}  neuter_{name}")
            assert ok, (name, r.stdout[-400:], r.stderr[-400:])


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("t_") and callable(v)]
    failed = 0
    for fn in fns:
        try:
            fn()
            print("  ok", fn.__name__)
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print("  FAIL", fn.__name__, repr(exc))
    print(f"# {len(fns) - failed} passed, {failed} failed")
    raise SystemExit(1 if failed else 0)

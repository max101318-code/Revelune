# -*- coding: utf-8 -*-
"""Self-running tests for tools/auto_pattern_mine.py（p757 階段四 Auto-Pattern Mining）。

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
TOOL = ROOT / "tools" / "auto_pattern_mine.py"
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "synthetic_concolic"

spec = importlib.util.spec_from_file_location("_auto_pattern_mine", TOOL)
m = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
spec.loader.exec_module(m)  # type: ignore[union-attr]


def _cli(*args):
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, errors="replace", timeout=300, check=False)


def t_selftest_cli():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "16/16 passed" in r.stdout, r.stdout


def t_discover_cli():
    r = _cli("--discover")
    assert r.returncode == 0, r.stdout + r.stderr
    names = r.stdout.strip().splitlines()
    assert "case_whitelist.luau" in names and "case_whitelist_b.luau" in names, names


def t_mine_confirmed_structural_patterns():
    rep = m.mine()
    assert rep["origin"] == f"pattern://{rep['corpus_sha256']}#auto_pattern_mine"
    assert all(o.startswith("concolic://") for o in rep["fixture_origins"])
    conf = [e for e in rep["confirmed_patterns"] if e["cross_fixture_confirmed"]]
    assert {e["env_key"] for e in conf} >= {"PlaceId", "Name", "UserId"}
    assert all(e["branch_const_shared_value"] for e in conf)
    assert all(set(e["support_fixtures"]) == {"case_whitelist.luau", "case_whitelist_b.luau"}
               for e in conf)


def t_crosscheck_exact_vs_structural():
    rep = m.mine()
    assert len(rep["crosschecks"]) >= 2
    for c in rep["crosschecks"]:
        assert c["exact_value_matched"] == 0 and c["exact_value_total"] >= 5, c
        assert c["structural_matched"] == c["structural_total"] and c["structural_total"] >= 3, c
        assert all(v == "MATCH" for v in c["structural_detail"].values())


def t_honesty_and_no_tristate():
    rep = m.mine()
    assert "不是語意等價證明" in rep["honesty"]
    assert "拒絕執行不明樣本" in rep["honesty"]
    assert "不改 FULL/PARTIAL/UNRESOLVED 三態判詞" in rep["honesty"]
    blob = json.dumps(rep, ensure_ascii=False)
    assert "FULLY_RESOLVED" not in blob and "PARTIALLY_RESOLVED" not in blob


def t_no_input_side_effect():
    before = {p.name: p.read_bytes() for p in FIXTURE_DIR.glob("*.luau")}
    rep = m.mine()
    assert rep["fixtures"]
    after = {p.name: p.read_bytes() for p in FIXTURE_DIR.glob("*.luau")}
    assert after == before


def t_refuse_unknown_and_unmarked():
    r = _cli("--run", str(ROOT / "sample" / "Blox Fruit.lua"))
    assert r.returncode == 2 and "拒絕" in r.stdout + r.stderr, r.stdout + r.stderr
    r = _cli("--run", str(ROOT / "README.md"))
    assert r.returncode == 2 and "拒絕" in r.stdout + r.stderr, r.stdout + r.stderr


def t_cli_run_json_and_text():
    with tempfile.TemporaryDirectory(prefix="mine_test_") as td:
        out = Path(td) / "report.json"
        r = _cli("--run", str(FIXTURE_DIR), "--json", str(out), "--text")
        assert r.returncode == 0, r.stdout + r.stderr
        assert "交叉證實的結構模式" in r.stdout
        d = json.loads(out.read_text(encoding="utf-8"))
        assert d["origin"].startswith("pattern://")
        assert len(d["crosschecks"]) >= 2


def t_refuse_report_overwriting_input():
    r = _cli("--run", str(FIXTURE_DIR), "--json", str(FIXTURE_DIR / "case_whitelist.luau"))
    assert r.returncode == 2 and "拒絕覆蓋輸入夾具" in r.stdout + r.stderr, r.stdout + r.stderr


def t_bounds_and_no_absolute_paths():
    src = TOOL.read_text(encoding="utf-8")
    assert m.MAX_FIXTURES <= 8
    assert "FIXTURE_DIR = ROOT /" in src
    assert "_validate_fixture" in src and "concolic_explore.py" in src
    assert "C:\\Users" not in src and "OneDrive" not in src


def t_production_runtime_untouched():
    assert (ROOT / "runtime" / "envlog.luau").is_file()
    assert (ROOT / "runtime" / "envlog_trace_hook.luau").is_file()
    assert "auto_pattern_mine" not in (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8")


def t_neuter_guards():
    """拿掉三道守衛各必紅：目錄 allowlist、合成標記、交叉對照證實。"""
    src = TOOL.read_text(encoding="utf-8")
    here_line = "HERE = Path(__file__).resolve().parent"
    assert here_line in src
    cases = [
        ("allowlist", "        _validate_fixture(p)\n        if not _check_marker(p):",
         "        if not _check_marker(p):"),
        ("marker", "    return first.startswith(MARKER)", "    return True"),
        ("crosscheck", "cross_fixture_confirmed=len(e[\"support_fixtures\"]) >= MIN_FIXTURES_FOR_CROSSCHECK",
         "cross_fixture_confirmed=False"),
    ]
    with tempfile.TemporaryDirectory(prefix="mine_neuter_") as td:
        d = Path(td)
        for name, old, new in cases:
            assert old in src, name
            body = src.replace(old, new, 1).replace(here_line, f"HERE = Path(r'{TOOL.parent}')", 1)
            p = d / f"neuter_{name}.py"
            p.write_text(body, encoding="utf-8")
            r = subprocess.run([sys.executable, str(p), "--self-test"], cwd=str(ROOT),
                               capture_output=True, text=True, errors="replace", timeout=300)
            ok = (r.returncode != 0) or ("FAIL" in r.stdout)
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

#!/usr/bin/env python3
"""Self-running tests for tools/envlog_trace_hook.py (p749 受控動態追蹤 hook).

測的是：只跑自帶無害合成夾具、fail-closed 拒絕不明樣本、六種事件 kind 都真的
從 luau.exe 觀測到、origin 綁 harness://<sha256>#<name>、事件流過 envlog_replay、
接地 dualtrack_crosscheck 只出信心附註不改三態、以及 --run/--discover/--self-test CLI。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "envlog_trace_hook", ROOT / "tools" / "envlog_trace_hook.py")
h = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(h)

_ev_spec = importlib.util.spec_from_file_location(
    "envlog_replay", ROOT / "tools" / "envlog_replay.py")
ev = importlib.util.module_from_spec(_ev_spec)
_ev_spec.loader.exec_module(ev)


def _cli(*args):
    return subprocess.run([sys.executable, str(ROOT / "tools" / "envlog_trace_hook.py"), *args],
                          cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=120)


def t_self_test_all_pass():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "self-test" in r.stdout and "FAIL" not in r.stdout, r.stdout


def t_synth_fixtures_present_and_marked():
    fixtures = sorted(h.FIXTURE_DIR.glob("*.luau"))
    assert len(fixtures) >= 2, fixtures
    for fx in fixtures:
        assert fx.read_text(encoding="utf-8").splitlines()[0].startswith(h.MARKER), fx


def t_trace_case1_emits_all_kinds():
    r = h.trace(h.FIXTURE_DIR / "case1.luau")
    assert r["rc"] == 0 and r["ok"], r
    counts = r["report"]["counts"]
    for kind in ("load", "loadstring", "string_decoded", "env_read", "env_write",
                 "const_pool_read"):
        assert counts[kind] >= 1, (kind, counts)


def t_origin_bound_to_input_sha256():
    fx = h.FIXTURE_DIR / "case1.luau"
    r = h.trace(fx)
    want = "harness://" + h._sha256(fx.read_bytes()) + "#" + fx.name
    assert r["origin"] == want, r
    assert r["report"]["origins"] == [want], r


def t_event_stream_passes_envlog_replay_validator():
    r = h.trace(h.FIXTURE_DIR / "case1.luau")
    assert ev.validate(r["events_jsonl"])["ok"] is True, r
    assert r["report"]["schema"] == "revelune.snapshot-hook/1", r


def t_refuse_outside_fixture_dir():
    for bad in (ROOT / "sample" / "Blox Fruit.lua", ROOT / "README.md", ROOT / "auto-decompile.py"):
        try:
            h._validate_fixture(bad)
            raise AssertionError(f"should refuse {bad}")
        except ValueError:
            pass


def t_refuse_unmarked_file_inside_dir(tmp_path=None):
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "unmarked.luau"
        p.write_text("print('no marker')\n", encoding="utf-8")
        try:
            h._validate_fixture(p)
            raise AssertionError("should refuse unmarked")
        except ValueError:
            pass


def t_refuse_traversal_out_of_dir():
    bad = h.FIXTURE_DIR / ".." / ".." / "README.md"
    try:
        h._validate_fixture(bad)
        raise AssertionError("should refuse traversal")
    except ValueError:
        pass


def t_shim_does_not_modify_production_runtime():
    # the production devirt runtime is untouched; this shim is a separate file
    assert (ROOT / "runtime" / "envlog.luau").is_file()
    assert (ROOT / "runtime" / "envlog_trace_hook.luau").is_file()
    assert "__revelune_const" not in (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8")


def t_crosscheck_agree_with_matching_static_pool():
    r = h.trace(h.FIXTURE_DIR / "case1.luau")
    pool = h._constants_pool(["print", "return 40 + 2", "return 'ok'"])
    v = h.crosscheck(r["events_jsonl"], h._static_report_for(r["origin"]), pool)
    assert v["verdict"] == "AGREE", v
    checks = {c["name"]: c for c in v["checks"]}
    assert checks["input_binding"]["status"] == "proven", checks
    assert checks["constant_pool_agreement"]["status"] == "proven", checks


def t_crosscheck_disagree_with_empty_pool():
    r = h.trace(h.FIXTURE_DIR / "case1.luau")
    v = h.crosscheck(r["events_jsonl"], h._static_report_for(r["origin"]), [])
    assert v["verdict"] == "DISAGREE", v


def t_honesty_does_not_mention_three_state_upgrade():
    assert "不對" in h.HONESTY or "只對" in h.HONESTY
    assert "FULL/PARTIAL/UNRESOLVED" in h.HONESTY
    assert "不明樣本" in h.HONESTY


def t_cli_discover_json():
    r = _cli("--discover")
    assert r.returncode == 0, r.stderr
    d = json.loads(r.stdout)
    assert d["tool"] == "tools/envlog_trace_hook.py"
    assert Path(d["luau"]).is_file()
    assert Path(d["shim"]).is_file()
    assert "HONESTY" in d or "honesty" in d


def t_cli_run_writes_events_replay_manifest():
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "out"
        r = _cli("--run", str(h.FIXTURE_DIR / "case1.luau"), "--out", str(out))
        assert r.returncode == 0, r.stdout + r.stderr
        assert (out / "events.jsonl").is_file()
        assert (out / "manifest.json").is_file()
        man = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
        assert man["ok"] is True and man["events"] > 0, man
        assert any((out / d).is_dir() for d in ("replay",) or True), list(out.iterdir())
        assert ev.validate((out / "events.jsonl").read_text(encoding="utf-8"))["ok"] is True


def t_cli_run_refuses_unknown_sample():
    r = _cli("--run", str(ROOT / "sample" / "Blox Fruit.lua"), "--out", "/tmp/should_not_exist")
    assert r.returncode == 2, r.stdout + r.stderr
    assert "拒絕" in r.stderr


def t_cli_run_case2_budget_still_valid():
    r = h.trace(h.FIXTURE_DIR / "case2_budget.luau", max_events=8)
    assert r["report"]["events"] <= 8 or r["budget_hit"], r
    assert ev.validate(r["events_jsonl"])["ok"] is True, r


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

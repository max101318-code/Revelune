#!/usr/bin/env python3
"""Self-running tests for tools/dualtrack_crosscheck.py（p742 階段二下一刀）。

測的是：兩軌輸入綁定、事件格式、遮蔽、常數池比對，以及「判定只作信心附註、
不改三態判詞」。全程只用自己的合成分析報告與合成事件，不執行 Lua、不碰真實樣本。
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
_spec = importlib.util.spec_from_file_location(
    "dualtrack_crosscheck", ROOT / "tools" / "dualtrack_crosscheck.py")
dt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dt)


def _fixture(tmp: Path):
    return dt._make_fixture(tmp)


def _inputs(tmp: Path):
    rp, ep, source = _fixture(tmp)
    return (json.loads(rp.read_text(encoding="utf-8")),
            ep.read_text(encoding="utf-8"),
            json.loads((tmp / "analysis" / "constants.json").read_text(encoding="utf-8")),
            rp, ep, source)


def t_self_consistent_pair_agrees():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        r = dt.check(static, events, consts)
        assert r["verdict"] == "AGREE", r
        assert r["confidence_note"]["agreement_ratio"] == 0.5, r
        assert all(c["ok"] for c in r["checks"]), r


def t_static_rejection_is_disagree():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        static["verdict"] = "REJECT"
        r = dt.check(static, events, consts)
        assert r["verdict"] == "DISAGREE", r
        assert r["checks"][0]["ok"] is False, r


def t_wrong_input_binding_is_disagree():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        r = dt.check(static, events.replace(static["source"]["sha256"], "0" * 64), consts)
        assert r["verdict"] == "DISAGREE", r
        assert r["checks"][2]["name"] == "input_binding", r


def t_non_harness_origin_is_rejected():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        events = events.replace("harness://", "synthetic://")
        r = dt.check(static, events, consts)
        assert r["verdict"] == "DISAGREE", r
        assert r["checks"][2]["evidence"]["bad_origin"] > 0, r


def t_invalid_event_log_is_disagree():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        r = dt.check(static, events.replace('"seq":2', '"seq":9'), consts)
        assert r["verdict"] == "DISAGREE", r
        assert r["checks"][1]["name"] == "event_log_valid", r


def t_redacted_log_is_inconclusive():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        ev = dt._load("envlog_replay.py")
        r = dt.check(static, ev.redact(events), consts)
        assert r["verdict"] == "INCONCLUSIVE", r
        assert r["checks"][3]["name"] == "literal_comparable", r


def t_no_dynamic_evidence_is_inconclusive():
    with tempfile.TemporaryDirectory() as td:
        static, _events, consts, *_ = _inputs(Path(td))
        ev = dt._load("envlog_replay.py")
        only_load = ev.render_events([
            ev.make_event(1, "load", "harness://" + static["source"]["sha256"] + "#x.lua",
                          1, 1, "x=1")])
        r = dt.check(static, only_load, consts)
        assert r["verdict"] == "INCONCLUSIVE", r
        assert r["checks"][3]["name"] == "dynamic_evidence", r


def t_unmatched_literal_is_disagree():
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        events = events.replace("RebirthState", "AAAAAAAAAAAA")
        r = dt.check(static, events, consts)
        assert r["verdict"] == "DISAGREE", r
        assert r["checks"][3]["name"] == "constant_pool_agreement", r
        assert r["checks"][3]["evidence"]["unmatched"] >= 1, r


def t_verdict_never_mutates_three_state():
    assert "AGREE" in dt.HONESTY and "三態判詞" in dt.HONESTY, dt.HONESTY
    with tempfile.TemporaryDirectory() as td:
        static, events, consts, *_ = _inputs(Path(td))
        r = dt.check(static, events, consts)
        assert r["verdict"] in ("AGREE", "DISAGREE", "INCONCLUSIVE"), r
        assert "FULL" not in r["verdict"] and "PARTIAL" not in r["verdict"], r


def t_cli_writes_report_and_refuses_overwrite():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        rp, ep, _source = _fixture(tmp)
        out = tmp / "report.json"
        r = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "dualtrack_crosscheck.py"),
             str(rp), str(ep), "--analysis", str(tmp / "analysis"), "--json", str(out)],
            capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr
        payload = json.loads(out.read_text(encoding="utf-8"))
        assert payload["verdict"] == "AGREE", payload
        bad = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "dualtrack_crosscheck.py"),
             str(rp), str(ep), "--analysis", str(tmp / "analysis"), "--json", str(rp)],
            capture_output=True, text=True, timeout=60)
        assert bad.returncode != 0 and "不可等於輸入檔" in bad.stderr, bad.stderr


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

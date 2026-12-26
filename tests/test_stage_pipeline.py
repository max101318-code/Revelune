# -*- coding: utf-8 -*-
"""Self-running tests for tools/stage_pipeline.py（p770 五階段統一管線）。

只跑專案自帶無害合成夾具與唯讀靜態分析；不執行不明樣本、不碰三態、不開網路、
不改寫輸入。最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "stage_pipeline.py"

spec = importlib.util.spec_from_file_location("_stage_pipeline", TOOL)
m = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
spec.loader.exec_module(m)  # type: ignore[union-attr]


def _cli(*args):
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, errors="replace", timeout=600, check=False)


def t_selftest_cli():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "11/11 passed" in r.stdout, r.stdout


def t_discover_cli():
    r = _cli("--discover")
    assert r.returncode == 0, r.stdout + r.stderr
    d = json.loads(r.stdout)
    assert d["schema"] == "revelune.stage-pipeline/1"
    assert [s["id"] for s in d["stages"]] == [1, 2, 3, 4, 5]
    assert "不執行不明樣本" in d["honesty"]


def t_run_all_done_and_origin():
    rep = m.run()
    assert rep["all_done"] is True
    assert rep["stages_done"] == rep["stages_total"] == 5
    assert rep["origin"].startswith("pipeline://")
    assert len(rep["origin"]) == len("pipeline://") + 64
    assert [s["id"] for s in rep["stages"]] == [1, 2, 3, 4, 5]


def t_stage_evidence_pinned():
    by_id = {s["id"]: s for s in m.run()["stages"]}
    e1 = by_id[1]["evidence"]
    assert e1["safe_ceiling"] == "341/370" and e1["residuals"] == 29
    e2 = by_id[2]["evidence"]
    assert len(e2["kinds_observed"]) == 6 and e2["crosscheck_verdict"] == "AGREE"
    assert all(f["ok"] for f in e2["fixtures"])
    e3 = by_id[3]["evidence"]
    assert e3["printer_roundtrip_conserved"] == "3/3"
    assert e3["fold_conserved"].endswith("/10")
    e4 = by_id[4]["evidence"]
    pm = e4["pattern_mining"]
    assert pm["confirmed_structural"] >= 3
    assert set(pm["env_keys"]) >= {"PlaceId", "Name", "UserId"}
    assert pm["exact_none_transfer"] == pm["crosschecks"] >= 2
    e5 = by_id[5]["evidence"]
    assert e5["tasks_total"] == 8 and e5["tasks_passed"] == e5["tasks_total"]


def t_honesty_and_no_tristate():
    rep = m.run()
    assert "不是語意等價證明" in rep["honesty"]
    assert "不執行不明樣本" in rep["honesty"]
    assert "不改 FULL/PARTIAL/UNRESOLVED 三態判詞" in rep["honesty"]
    blob = json.dumps(rep, ensure_ascii=False)
    assert "FULLY_RESOLVED" not in blob and "PARTIALLY_RESOLVED" not in blob


def t_cli_run_json_and_text():
    with tempfile.TemporaryDirectory(prefix="stage_pipe_test_") as td:
        out = Path(td) / "pipeline.json"
        r = _cli("--run", "--json", str(out), "--text")
        assert r.returncode == 0, r.stdout + r.stderr
        assert "5/5 DONE" in r.stdout and "origin: pipeline://" in r.stdout
        d = json.loads(out.read_text(encoding="utf-8"))
        assert d["all_done"] is True and d["origin"].startswith("pipeline://")


def t_bounds_and_no_absolute_paths():
    src = TOOL.read_text(encoding="utf-8")
    assert "importlib.util" in src
    assert "C:\\Users" not in src and "OneDrive" not in src
    assert "urllib" not in src and "http://" not in src and "https://" not in src


def t_run_fails_closed_when_a_stage_fails():
    """拆衛：把任一階段換成 FAIL 後 all_done 必為 False、stages_done 少一。"""
    saved = dict(m._STAGE_FNS)
    try:
        m._STAGE_FNS[1] = lambda: m._row(1, "FAIL", {"error": "synthetic failure"})
        rep = m.run()
        assert rep["all_done"] is False
        assert rep["stages_done"] == 4
        assert rep["stages"][0]["status"] == "FAIL"
    finally:
        m._STAGE_FNS.clear()
        m._STAGE_FNS.update(saved)


def t_neuter_guards():
    """拿掉 origin 綁定與階段 DONE 檢查各必紅。"""
    src = TOOL.read_text(encoding="utf-8")
    here_line = "HERE = Path(__file__).resolve().parent"
    assert here_line in src
    cases = [
        ("origin", '    body["origin"] = "pipeline://" + hashlib.sha256(canon.encode("utf-8")).hexdigest()',
         '    body["origin"] = "pipeline://fixed"'),
        ("stagefail", '_STAGE_FNS = {1: _stage1, 2: _stage2, 3: _stage3, 4: _stage4, 5: _stage5}',
         '_STAGE_FNS = {1: lambda: _row(1, "FAIL", {}), 2: _stage2, 3: _stage3, 4: _stage4, 5: _stage5}'),
    ]
    with tempfile.TemporaryDirectory(prefix="stage_pipe_neuter_") as td:
        d = Path(td)
        for name, old, new in cases:
            assert old in src, name
            body = src.replace(old, new, 1).replace(here_line, f"HERE = Path(r'{TOOL.parent}')", 1)
            p = d / f"neuter_{name}.py"
            p.write_text(body, encoding="utf-8")
            r = subprocess.run([sys.executable, str(p), "--self-test"], cwd=str(ROOT),
                               capture_output=True, text=True, errors="replace", timeout=600)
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

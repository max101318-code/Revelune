# -*- coding: utf-8 -*-
"""Self-running tests for tools/worker_pool.py（p758 階段五 Worker Pool）。

只調度白名單內已落地工具的唯讀 --self-test，經 core/sandbox.py::run 硬上限；
不執行不明樣本、不碰三態、不開網路、不改寫輸入。最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "worker_pool.py"

spec = importlib.util.spec_from_file_location("_worker_pool", TOOL)
m = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
spec.loader.exec_module(m)  # type: ignore[union-attr]


def _cli(*args):
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, errors="replace", timeout=300, check=False)


def t_selftest_cli():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "14/14 passed" in r.stdout, r.stdout


def t_discover_cli():
    r = _cli("--discover")
    assert r.returncode == 0, r.stdout + r.stderr
    d = json.loads(r.stdout)
    assert d["max_workers"] == m.MAX_WORKERS and d["timeout_sec"] == m.TIMEOUT_SEC
    assert len(d["tasks"]) == len(m.TASKS) >= 4
    assert all(a == ["--self-test"] for task in d["tasks"] for a in [task["args"]])


def t_whitelist_is_bounded():
    assert 0 < len(m.TASKS) <= 8
    assert 1 <= m.MAX_WORKERS <= 8
    assert 1 <= m.TIMEOUT_SEC <= 180
    assert all(a == ("--self-test",) for _, _, a in m.TASKS)
    for _, rel, _ in m.TASKS:
        assert (ROOT / rel).is_file(), rel


def t_run_pool_all_pass_and_bound_origin():
    rep = m.run_pool()
    assert rep["origin"] == f"workerpool://{rep['whitelist_sha256']}#auto"
    assert rep["tasks_passed"] == rep["tasks_total"] == len(m.TASKS)
    assert all(r["rc"] == 0 and r["pass"] and r["elapsed_s"] >= 0 for r in rep["results"])
    assert all(r["name"] in {t[0] for t in m.TASKS} for r in rep["results"])


def t_refuse_non_whitelist_name():
    for bad in ("evil_command", "anti_sandbox_probe.py", "../README.md", ""):
        try:
            m._allowed(bad)
            assert False, f"_allowed 不該接受 {bad!r}"
        except ValueError:
            pass
    r = _cli("--run", "--unknown")
    # --run 忽略未知旗標但只跑白名單，仍須成功且結果全在白名單內
    assert r.returncode == 0, r.stdout + r.stderr


def t_honesty_and_no_tristate():
    rep = m.run_pool()
    assert "不是語意等價證明" in rep["honesty"]
    assert "拒絕執行不明樣本" in rep["honesty"]
    assert "不改 FULL/PARTIAL/UNRESOLVED 三態判詞" in rep["honesty"]
    blob = json.dumps(rep, ensure_ascii=False)
    assert "FULLY_RESOLVED" not in blob and "PARTIALLY_RESOLVED" not in blob


def t_cli_run_json_and_text():
    with tempfile.TemporaryDirectory(prefix="pool_test_") as td:
        out = Path(td) / "report.json"
        r = _cli("--run", "--json", str(out), "--text")
        assert r.returncode == 0, r.stdout + r.stderr
        assert "passed" in r.stdout and "origin:" in r.stdout
        d = json.loads(out.read_text(encoding="utf-8"))
        assert d["origin"].startswith("workerpool://")
        assert d["tasks_passed"] == d["tasks_total"] == len(m.TASKS)


def t_render_text_reflects_results():
    rep = m.run_pool()
    txt = m.render_text(rep)
    assert f"{rep['tasks_passed']}/{rep['tasks_total']} passed" in txt
    for r in rep["results"]:
        assert r["name"] in txt


def t_bounds_and_no_absolute_paths():
    import ast
    src = TOOL.read_text(encoding="utf-8")
    assert "sandbox.py" in src
    assert "ThreadPoolExecutor" in src
    tree = ast.parse(src)
    st = next((n for n in tree.body
               if isinstance(n, ast.FunctionDef) and n.name == "self_test"), None)
    lo, hi = (st.lineno, st.end_lineno) if st else (0, 0)
    body = "\n".join(ln for i, ln in enumerate(src.splitlines(), 1) if not lo <= i <= hi)
    assert "C:\\Users" not in body and "OneDrive" not in body


def t_production_runtime_untouched():
    assert (ROOT / "runtime" / "envlog.luau").is_file()
    assert "worker_pool" not in (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8")


def t_neuter_guards():
    """拿掉白名單 fail-closed 與 origin 綁定各必紅。"""
    src = TOOL.read_text(encoding="utf-8")
    here_line = "HERE = Path(__file__).resolve().parent"
    assert here_line in src
    cases = [
        ("allowlist", '    raise ValueError(f"拒絕非白名單任務：{name!r}")',
         '    return TASKS[0]'),
        ("origin", '    origin = f"workerpool://{digest}#auto"',
         '    origin = "workerpool://fixed"'),
    ]
    with tempfile.TemporaryDirectory(prefix="pool_neuter_") as td:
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

# -*- coding: utf-8 -*-
"""Self-running tests for tools/local_dashboard.py（p758 階段五本地 Web UI）。

只綁 127.0.0.1 回環、只接受固定 GET 端點、不接受 POST、不讀任意路徑、
不執行命令、不碰三態。最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from urllib import request as urlreq
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "local_dashboard.py"

spec = importlib.util.spec_from_file_location("_local_dashboard", TOOL)
m = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
spec.loader.exec_module(m)  # type: ignore[union-attr]


def _cli(*args):
    return subprocess.run([sys.executable, str(TOOL), *args], cwd=str(ROOT),
                          capture_output=True, text=True, errors="replace", timeout=300, check=False)


def t_selftest_cli():
    r = _cli("--self-test")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "15/15 passed" in r.stdout, r.stdout


def t_loopback_only():
    assert m.HOST == "127.0.0.1"
    assert m.ALLOWED_GET == frozenset({"/", "/health", "/report", "/stages"})
    assert [s["id"] for s in m.STAGES] == [1, 2, 3, 4, 5]


def t_http_get_and_rejections():
    snap = m._load_report(None)
    srv = m.serve(snap, 0)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    base = f"http://{m.HOST}:{srv.server_address[1]}"
    try:
        for p, ctype in (("/", "text/html"), ("/health", "application/json"),
                         ("/report", "application/json"), ("/stages", "application/json")):
            with urlreq.urlopen(base + p, timeout=10) as r:
                assert r.status == 200 and ctype in r.headers["Content-Type"], p
        with urlreq.urlopen(base + "/report", timeout=10) as r:
            d = json.loads(r.read().decode("utf-8"))
            assert d["origin"].startswith("workerpool://")
        try:
            urlreq.urlopen(urlreq.Request(base + "/", data=b"x", method="POST"), timeout=10)
            assert False, "POST 應被拒"
        except HTTPError as ex:
            assert ex.code == 405
        for bad in ("/nope", "/../README.md", "/report/../../etc"):
            try:
                urlreq.urlopen(base + bad, timeout=10)
                assert False, f"應回 404：{bad}"
            except HTTPError as ex:
                assert ex.code == 404
    finally:
        srv.shutdown()
        srv.server_close()
        t.join(timeout=5)


def t_html_escape_and_honesty():
    snap = m._load_report(None)
    page = m._render_html({**snap, "results": [
        {**snap["results"][0], "summary": "<script>alert(1)</script>"}]})
    assert "&lt;script&gt;" in page and "<script>" not in page
    assert "不是語意等價證明" in m.HONESTY
    assert "FULLY_RESOLVED" not in m.HONESTY and "PARTIALLY_RESOLVED" not in m.HONESTY


def t_refuse_bad_report():
    with tempfile.TemporaryDirectory(prefix="dash_test_") as td:
        d = Path(td)
        bad = d / "bad.json"
        bad.write_text("{}", encoding="utf-8")
        try:
            m._load_report(bad)
            assert False, "空報告應被拒"
        except ValueError:
            pass
        r = _cli("--report", str(bad))
        assert r.returncode == 2 and "拒絕報告" in r.stdout + r.stderr, r.stdout + r.stderr


def t_load_valid_report_file():
    with tempfile.TemporaryDirectory(prefix="dash_test_") as td:
        out = Path(td) / "pool.json"
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "worker_pool.py"),
                            "--run", "--json", str(out)], cwd=str(ROOT),
                           capture_output=True, text=True, errors="replace", timeout=300)
        assert r.returncode == 0, r.stdout + r.stderr
        snap = m._load_report(out)
        assert snap["origin"].startswith("workerpool://")
        assert snap["tasks_passed"] == snap["tasks_total"]


def t_bounds_and_no_absolute_paths():
    import ast
    src = TOOL.read_text(encoding="utf-8")
    assert "MAX_REPORT_BYTES" in src
    tree = ast.parse(src)
    st = next((n for n in tree.body
               if isinstance(n, ast.FunctionDef) and n.name == "self_test"), None)
    lo, hi = (st.lineno, st.end_lineno) if st else (0, 0)
    doc_hi = tree.body[0].end_lineno if (tree.body and isinstance(tree.body[0], ast.Expr)
                                         and isinstance(tree.body[0].value, ast.Constant)
                                         and isinstance(tree.body[0].value.value, str)) else 0
    body = "\n".join(ln for i, ln in enumerate(src.splitlines(), 1)
                     if not lo <= i <= hi and not 1 <= i <= doc_hi)
    assert "C:\\Users" not in body and "OneDrive" not in body
    assert "0.0.0.0" not in body


def t_neuter_guards():
    """拿掉回環綁定、只 GET、端點 allowlist 各必紅。"""
    src = TOOL.read_text(encoding="utf-8")
    here_line = "HERE = Path(__file__).resolve().parent"
    assert here_line in src
    cases = [
        ("host", '    if HOST != "127.0.0.1":', '    if False:'),
        ("get", '            if path not in ALLOWED_GET:', '            if False:'),
        ("post", '        do_POST = _reject', '        do_POST = lambda self: None'),
    ]
    with tempfile.TemporaryDirectory(prefix="dash_neuter_") as td:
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

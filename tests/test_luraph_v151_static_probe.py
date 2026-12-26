#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""luraph_v151_static_probe 的隔離測試：只用合成夾具，不碰真實樣本、不執行 Lua。"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "tools" / "luraph_v151_static_probe.py"
spec = importlib.util.spec_from_file_location("luraph_v151_static_probe", str(TOOL))
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)

FIXTURE = """\
-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]
local rPy = {}
rPy[1] = (function(_, I, I, I, I, I, I, Y, c, E, E, E, E, E, E, g, g)
  local z, D = _[112], 0
  return function(q, q)
    return function(...)
      while true do
        local r = E[D]
        if r <= 3 then
          return z(g)
        end
      end
    end
  end
end);
rPy[2] = (buffer.readu32);
rPy[3] = (function(a, b) return a + b end);
rPy[4] = (42);
local ie6w = setmetatable(rPy, {})
return ie6w
"""

n = 0


def t(name, fn):
    fn()
    global n
    n += 1
    print("ok", name)


def make_fixture(td, text=FIXTURE, name="fixture.lua"):
    p = pathlib.Path(td) / name
    p.write_text(text, encoding="utf-8")
    return p


def test_verdict_is_annotation_not_three_state():
    with tempfile.TemporaryDirectory() as td:
        rep = M.probe(make_fixture(td))
    assert rep["verdict"] == M.VERDICT == "STATIC_ONLY_NO_LIFT"
    assert "不執行 Lua" in rep["honesty"]
    assert "FULLY_RESOLVED" not in json.dumps(rep, ensure_ascii=False)
    assert "PARTIALLY_RESOLVED" not in json.dumps(rep, ensure_ascii=False)


def test_counts_dispatchers_outer_maker_and_const_table():
    with tempfile.TemporaryDirectory() as td:
        rep = M.probe(make_fixture(td))
    assert rep["ast_ok"] and rep["brand_marker"]
    assert rep["const_table"] == {"table_name": "rPy", "entries": 4,
                                  "functions": 2, "literals": 1, "expressions": 1}
    assert len(rep["dispatchers"]) == 1
    d = rep["dispatchers"][0]
    assert d["op"] == "r" and d["arr"] == "E" and d["pc"] == "D"
    assert d["outer_maker_closure_gap"] == 2
    assert d["repeated_outer_args"] is True
    assert d["outer_maker_arg_counts"][0] == 17


def test_missing_state_vars_demands_trace():
    with tempfile.TemporaryDirectory() as td:
        rep = M.probe(make_fixture(td))
    assert rep["vm_models_classic"] == 0
    assert rep["vm_models_outer"] >= 1
    assert rep["state_vars_total"] == 0
    assert rep["trace_required"] is True


def test_origin_binds_report_sha256():
    with tempfile.TemporaryDirectory() as td:
        a = make_fixture(td, name="a.lua")
        b = make_fixture(td, FIXTURE.replace("rPy[4] = (42);", "rPy[4] = (43);"), "b.lua")
        ra, rb = M.probe(a), M.probe(b)
    assert ra["origin"].startswith("probe://") and len(ra["origin"]) == 8 + 64
    assert ra["origin"] != rb["origin"]


def test_broken_input_fails_closed():
    with tempfile.TemporaryDirectory() as td:
        rep = M.probe(make_fixture(td, "this is not lua ((((", "broken.lua"))
    assert rep["verdict"] == M.VERDICT
    assert rep["ast_ok"] is False
    assert rep["trace_required"] is True
    assert "ast_error" in rep


def test_cli_json_and_text():
    with tempfile.TemporaryDirectory() as td:
        src = make_fixture(td)
        out = pathlib.Path(td) / "report.json"
        with contextlib.redirect_stdout(io.StringIO()) as buf:
            rc = M.main([str(src), "--json", str(out), "--text"])
        assert rc == 0, rc
        data = json.loads(out.read_text(encoding="utf-8"))
        assert data["origin"] == M.probe(src)["origin"]
        assert "STATIC_ONLY_NO_LIFT" in buf.getvalue()


def test_self_test_cli_passes():
    r = subprocess.run([sys.executable, str(TOOL), "--self-test"],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "8/8 passed" in r.stdout


def test_cli_rejects_missing_input():
    with contextlib.redirect_stdout(io.StringIO()):
        rc = M.main([])
    assert rc == 2


for name, fn in [
    ("verdict is annotation not three state", test_verdict_is_annotation_not_three_state),
    ("counts dispatchers outer maker and const table", test_counts_dispatchers_outer_maker_and_const_table),
    ("missing state vars demands trace", test_missing_state_vars_demands_trace),
    ("origin binds report sha256", test_origin_binds_report_sha256),
    ("broken input fails closed", test_broken_input_fails_closed),
    ("cli json and text", test_cli_json_and_text),
    ("self test cli passes", test_self_test_cli_passes),
    ("cli rejects missing input", test_cli_rejects_missing_input),
]:
    t(name, fn)

print(n, "tests passed")

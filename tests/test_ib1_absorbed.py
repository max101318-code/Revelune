#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""p773 吸收的 IronBrew1 columnar／適配層升級隔離測試：全用合成夾具，
不碰真實樣本、不執行受保護 Lua、不連網。"""
from __future__ import annotations

import importlib.util
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
IB1 = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronBrewStaticDeobfuscator" / "ironbrew1"
sys.path.insert(0, str(IB1))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


col = load("ib1_columnar", IB1 / "ib1_columnar.py")
par = load("ib1_parser", IB1 / "ib1_parser.py")

DISPATCH = """\
local function vm()
  while true do cz=co[dh];
    if cz<=1 then
      if cz>=0 then
        bw[dh]=cm[dh]+cl[dh];
      else
        bw[dh]=cm[dh]-cl[dh];
      end;
    else
      bw[dh]=cr[dh];
    end;
    dh=dh+1;
  end;
end
"""

# 合成 S 式傾印：vm.ci[1]={1:0,2:1,3:2}, vm.ca[1]=1, vm.bw={1:0,2:"abc"}
CAPTURE = 'T1{S(2)"vm"=T3{S(2)"ci"=A1+1{A1+3{N0,N1,N2}},S(2)"ca"=A1+1{N1},S(1)"bw"=A1+2{N0,S(3)"abc"}}}'

n = 0


def t(name, fn):
    global n
    fn()
    n += 1
    print("ok", name)


def test_columnar_dispatch_synthetic():
    handlers, info = col.parse_columnar_dispatch(DISPATCH)
    assert isinstance(handlers, dict) and len(handlers) >= 1
    assert 0 in handlers and 1 in handlers and 2 in handlers, sorted(handlers)
    assert info and isinstance(info, dict)


def test_classify_columnar_handler_synthetic():
    handlers, _ = col.parse_columnar_dispatch(DISPATCH)
    cls = col.classify_columnar_handler(handlers[0])
    assert cls is not None


def test_parse_capture_dump_synthetic():
    v = col.parse_capture_dump(CAPTURE)
    assert isinstance(v, dict) and v, v


def test_build_report_synthetic():
    handlers, info = col.parse_columnar_dispatch(DISPATCH)
    v = col.parse_capture_dump(CAPTURE)
    rep = col.build_report(handlers, info, [("vm", v)])
    assert isinstance(rep, str) and "PARTIAL" in rep and "proto #1" in rep


def test_columnar_variant_diagnostic():
    # columnar 變體由 ib1_columnar 處理；既有上游 ib1_parser 位元組不修改，
    # 對這個形狀 fail-closed 回報找不到 dispatch loop。
    handlers, _ = col.parse_columnar_dispatch(DISPATCH)
    assert len(handlers) >= 3
    try:
        par.parse_wrapper(DISPATCH)
    except ValueError as e:
        assert "Could not locate IronBrew1 VM dispatch loop" in str(e), str(e)
    else:
        raise AssertionError("vanilla parser must fail-closed on columnar variant")


def test_engines_opt_in():
    data = json.loads((ROOT / "engines.json").read_text(encoding="utf-8"))
    by = {e["name"]: e for e in data["engines"]}
    for name in ("ironbrew1_fork", "ironbrew2_run"):
        e = by[name]
        assert e["enabled"] is False and e["detect"] == [] and e["brands"] == []
        assert "unproven_lift" in e["label"]


def test_engines_incremental_only():
    data = json.loads((ROOT / "engines.json").read_text(encoding="utf-8"))
    assert len(data["engines"]) == 53
    assert data["engines"][-2]["name"] == "ironbrew1_fork"
    assert data["engines"][-1]["name"] == "ironbrew2_run"


def test_lua54_mit_note():
    txt = (ROOT / "tools" / "lua54" / "README.txt").read_text(encoding="utf-8")
    assert "MIT" in txt and "io/os/package/debug" in txt
    assert (ROOT / "tools" / "lua54" / "lua54.exe").is_file()
    assert (ROOT / "tools" / "lua54" / "lua54.dll").is_file()


def test_goldzik_date_retry_and_rc1():
    txt = (ROOT / "tools" / "goldzik_luraph_deob.py").read_text(encoding="utf-8")
    assert "REVELUNE_GOLDZIK_DATE_SCAN" in txt
    assert "rc∈{0,1}" in txt and "reference.json" in txt


def test_ironbrew_fallback_wiring():
    a = (ROOT / "tools" / "ironbrew_static_deob.py").read_text(encoding="utf-8")
    b = (ROOT / "tools" / "ironbrew2_run.py").read_text(encoding="utf-8")
    assert "CLI_IB1" in a and "ib1_runtime_deob.py" in a and "REVELUNE_IB1_RUNTIME" in a
    assert "unluac-rs" in b and "cLuaDecompiler" in b
    assert "REVELUNE_IB2_BYTECODE_FALLBACK" in b


for name, fn in [
    ("columnar dispatch synthetic", test_columnar_dispatch_synthetic),
    ("classify columnar handler synthetic", test_classify_columnar_handler_synthetic),
    ("parse capture dump synthetic", test_parse_capture_dump_synthetic),
    ("build report synthetic", test_build_report_synthetic),
    ("columnar variant diagnostic", test_columnar_variant_diagnostic),
    ("engines opt-in", test_engines_opt_in),
    ("engines incremental only", test_engines_incremental_only),
    ("lua54 MIT note", test_lua54_mit_note),
    ("goldzik date retry and rc1", test_goldzik_date_retry_and_rc1),
    ("ironbrew fallback wiring", test_ironbrew_fallback_wiring),
]:
    t(name, fn)

print(n, "tests passed")

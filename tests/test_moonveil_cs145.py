#!/usr/bin/env python3
"""Self-running tests for tools/moonveil_cs145.py (p739 prostone4 C# 包裝器).

測的是：找不到 .NET/luau 時如實 unavailable、真實 1.4.5 樣本能還原且過
luau-ast、狀態頭/cap 不被拿掉、解析失敗 fail-closed、拒絕覆蓋輸入。
"""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "moonveil_cs145", ROOT / "tools" / "moonveil_cs145.py")
mcs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mcs)

REAL = ROOT / "decompiler-tools/2-deobfuscators/MoonVeilDeobfuscator/samples/raw-3.txt"


def t_find_dotnet_returns_path_or_none():
    d = mcs.find_dotnet()
    assert d is None or Path(d).is_file(), d


def t_unavailable_when_no_dotnet(monkeypatch=None):
    # 直接測 run 的 fail-closed：暫時把 find_dotnet 換成 None
    orig = mcs.find_dotnet
    mcs.find_dotnet = lambda: None
    try:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "in.lua"
            src.write_text("local x=1\n", encoding="utf8")
            r = mcs.run(src, Path(td) / "out.lua")
            assert r["status"] == "unavailable", r
            assert "reason" in r, r
    finally:
        mcs.find_dotnet = orig


def t_real_145_sample_lifts_and_ast_ok():
    if not REAL.is_file():
        print("  SKIP real MoonVeil 1.4.5 sample (not installed)")
        return
    if not mcs.find_dotnet() or not mcs.find_luau():
        print("  SKIP real lift (.NET or luau not installed on this machine)")
        return
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "out.lua"
        r = mcs.run(REAL, out)
        assert r["status"] == "PARTIALLY_RESOLVED", r
        assert r["unproven_lift"] is True, r
        assert r["ast_ok"] is True, r
        text = out.read_text(encoding="utf8")
        assert "PARTIALLY_RESOLVED" in text, text[:300]
        assert "unproven_lift" in text, text[:300]
        assert "已解密位元組" in text, text[:300]


def t_out_smaller_than_input():
    if not REAL.is_file() or not mcs.find_dotnet():
        print("  SKIP (sample or dotnet missing)")
        return
    with tempfile.TemporaryDirectory() as td:
        r = mcs.run(REAL, Path(td) / "out.lua")
        if r["status"] == "unavailable":
            print("  SKIP (unavailable)")
            return
        assert r["out_bytes"] < r["in_bytes"], r


def t_cli_refuse_overwrite_input():
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "in.lua"
        src.write_text("local x=1\n", encoding="utf8")
        rc = subprocess.run([sys.executable, str(ROOT / "tools/moonveil_cs145.py"),
                             str(src), str(src)],
                            capture_output=True, text=True).returncode
        assert rc != 0, rc


def t_self_test_cli():
    rc = subprocess.run([sys.executable, str(ROOT / "tools/moonveil_cs145.py"),
                         "--self-test"], capture_output=True, text=True)
    assert rc.returncode == 0, rc.stdout + rc.stderr


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_")]

if __name__ == "__main__":
    failed = 0
    for fn in TESTS:
        try:
            fn()
            print(f"ok   {fn.__name__}")
        except Exception as e:
            failed += 1
            print(f"FAIL {fn.__name__}: {e}")
            import traceback
            traceback.print_exc()
    print(f"# {len(TESTS) - failed} passed, {failed} failed")
    raise SystemExit(1 if failed else 0)

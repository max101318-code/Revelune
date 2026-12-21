#!/usr/bin/env python3
"""Self-running tests for tools/cipher_family_probe.py (p739 解碼家族指紋表).

測的是「真樣本解碼器形狀真的被抓到、家族表比對正確、沒見過的組合如實回
unrecognized、不執行輸入、覆蓋原件被拒」。每條規則都有紅測：拆掉該規則，
對應測試必須變紅。
"""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "cipher_family_probe", ROOT / "tools" / "cipher_family_probe.py")
cfp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cfp)


def t_clean_script_is_clean():
    r = cfp.scan("local x = 1\nlocal function add(a,b) return a+b end\nprint(add(1,2))\n")
    assert r["verdict"] == "CLEAN_NO_CIPHER", r
    assert all(v == 0 for v in r["fingerprint"].values()), r


def t_luraph_buffer_family_from_real_shape():
    src = "local a=bit32.band(x,255) local b=bit32.bxor(a,k) local c=buffer.readu8(buf,3)\n"
    r = cfp.scan(src)
    assert r["verdict"] == "FAMILY_MATCH", r
    assert r["primary_family"] == "luraph_v15_buffer_vm", r
    assert "buffer_read" in r["matches"][0]["matched_marks"], r


def t_moonveil_family_no_buffer():
    src = "local s=string.char(string.byte(x,1)) local y=bit32.bxor(s,k)\n"
    r = cfp.scan(src)
    assert r["primary_family"] == "moonveil_14x", r
    assert "buffer_read" not in r["matches"][0]["matched_marks"], r


def t_unknown_cipher_is_unrecognized():
    r = cfp.scan("local z = bit32.lshift(x,0) % 256\n")
    assert r["verdict"] == "UNRECOGNIZED_CIPHER", r
    assert r["primary_family"] is None, r
    assert "shl" in r["unmatched_marks"] or "mod256" in r["unmatched_marks"], r


def t_real_luraph_sample_matches_family():
    f = ROOT / "sample" / "5ae248d6527b5c01.lua"
    if not f.is_file():
        print("  SKIP real luraph sample (not installed)")
        return
    r = cfp.scan(f.read_text(encoding="utf8", errors="replace"))
    assert r["primary_family"] == "luraph_v15_buffer_vm", r
    assert r["fingerprint"]["buffer_read"] >= 8, r["fingerprint"]


def t_real_moonveil_sample_matches_family():
    f = ROOT / "decompiler-tools/2-deobfuscators/MoonVeilDeobfuscator/samples/raw-3.txt"
    if not f.is_file():
        print("  SKIP real moonveil sample (not installed)")
        return
    r = cfp.scan(f.read_text(encoding="utf8", errors="replace"))
    assert r["primary_family"] == "moonveil_14x", r
    assert r["fingerprint"]["buffer_read"] == 0, r["fingerprint"]


def t_ambiguous_when_two_families_match():
    # obscura_pool 與 ironbrew2_bytecode 的 absent 不互斥，可同時命中 →
    # 如實回 ambiguous，不擅自選一個。
    src = ("local k=bit32.bxor(x,1) local b=string.byte(x,1) "
           "local pool=base64 local c=string.char(k) local n=0xABCD\n")
    r = cfp.scan(src)
    assert r["verdict"] == "AMBIGUOUS_FAMILY", r
    assert len(r["matches"]) >= 2, r


def t_fingerprint_counts_only_text():
    # 同一印記出現兩次 → 計數 2；且完全不改輸入
    src = "bit32.bxor(x,1) bit32.bxor(y,2)\n"
    fp = cfp.fingerprint(src)
    assert fp["bxor"] == 2, fp
    assert src == "bit32.bxor(x,1) bit32.bxor(y,2)\n"


def t_no_execution_side_effect():
    # 惡意圖案含 io.open 寫入；掃描不得執行它
    marker = Path(tempfile.gettempdir()) / "cfp_should_not_exist.txt"
    if marker.exists():
        marker.unlink()
    evil = f'local _=io.open("{marker.as_posix()}", "w"):write("x") local a=bit32.bxor(x,1)\n'
    cfp.scan(evil)
    assert not marker.exists(), "掃描器執行了輸入"


def t_cli_json_and_refuse_overwrite():
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "in.lua"
        src.write_text("local a=bit32.band(x,255) local b=bit32.bxor(a,k) local c=buffer.readu8(b,3)\n",
                       encoding="utf8")
        out = Path(td) / "report.json"
        rc = subprocess.run([sys.executable, str(ROOT / "tools/cipher_family_probe.py"),
                             str(src), "--json", str(out)],
                            capture_output=True, text=True).returncode
        assert rc == 0, rc
        import json
        rep = json.loads(out.read_text(encoding="utf8"))
        assert rep["verdict"] == "FAMILY_MATCH", rep
        # 拒絕覆蓋輸入
        rc2 = subprocess.run([sys.executable, str(ROOT / "tools/cipher_family_probe.py"),
                              str(src), "--json", str(src)],
                             capture_output=True, text=True).returncode
        assert rc2 != 0, rc2


def t_self_test_cli():
    rc = subprocess.run([sys.executable, str(ROOT / "tools/cipher_family_probe.py"),
                         "--self-test"], capture_output=True, text=True)
    assert rc.returncode == 0, rc.stdout + rc.stderr
    assert "4/4 passed" in rc.stdout, rc.stdout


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

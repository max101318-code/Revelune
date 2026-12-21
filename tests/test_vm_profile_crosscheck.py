#!/usr/bin/env python3
"""Self-running tests for tools/vm_profile_crosscheck.py (p737 階段二交叉驗證器).

測的是「分析報告與原始檔的自洽性真的被查，且任一 mismatch 就 REJECT」。
每道檢查都有紅測：拆掉該檢查，對應測試必須變紅。另外鎖住基準語料 manifest
的 SHA-256 與 vendored 原件一致（防止語料被悄悄換掉），以及 CLI 拒收路徑。
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "vm_profile_crosscheck", ROOT / "tools" / "vm_profile_crosscheck.py")
vpc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(vpc)


def _fixture(tmp: Path, literal: str = "RebirthState"):
    return vpc._make_fixture(tmp, literal)


def _set_sha(d: Path, value: str):
    p = d / "report.json"
    r = json.loads(p.read_text(encoding="utf-8"))
    r["input_sha256"] = value
    p.write_text(json.dumps(r), encoding="utf-8")


def _set_var(d: Path, value: str):
    p = d / "cfg" / "A.json"
    g = json.loads(p.read_text(encoding="utf-8"))
    g["var"] = value
    p.write_text(json.dumps(g), encoding="utf-8")


def t_self_consistent_report_accepted():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        r = vpc.check(data, d)
        assert r["verdict"] == "ACCEPT", r
        assert all(c["ok"] for c in r["checks"]), r
        assert all(c["status"] == "proven" for c in r["checks"]), r


def t_sha256_binding_is_enforced():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        _set_sha(d, "0" * 64)
        r = vpc.check(data, d)
        assert r["verdict"] == "REJECT", r
        assert r["checks"][0]["ok"] is False, r
        assert r["checks"][0]["evidence"]["claimed"] == "0" * 64, r


def t_selector_must_match_static_inference():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        _set_var(d, "zzz")
        r = vpc.check(data, d)
        assert r["verdict"] == "REJECT", r
        assert r["checks"][1]["evidence"]["inferred"] == "i", r
        assert r["checks"][1]["evidence"]["cfg_vars"] == ["zzz"], r


def t_constant_offset_out_of_range_rejected():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        p = d / "constants.json"
        cs = json.loads(p.read_text(encoding="utf-8"))
        cs[0]["offset"] = 10 ** 9
        p.write_text(json.dumps(cs), encoding="utf-8")
        r = vpc.check(data, d)
        assert r["verdict"] == "REJECT", r
        assert r["checks"][2]["evidence"]["bad_offset"] == 1, r


def t_missing_report_is_unproven():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        (d / "report.json").unlink()
        r = vpc.check(data, d)
        assert r["verdict"] == "REJECT", r
        assert len(r["checks"]) == 1, r
        assert r["checks"][0]["status"] == "mismatch", r


def t_malformed_report_rejected():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        (d / "report.json").write_text("not json", encoding="utf-8")
        r = vpc.check(data, d)
        assert r["verdict"] == "REJECT", r


def t_unverified_status_is_not_upgraded():
    with tempfile.TemporaryDirectory() as td:
        d, data = _fixture(Path(td))
        r = vpc.check(data, d)
        # 交叉驗證 ACCEPT 不代表引擎還原被證明；誠實聲明必須在。
        assert "不證明引擎還原正確" in r["honesty"], r
        assert "unproven_lift / PARTIALLY_RESOLVED 不摘" in r["honesty"], r
        st = next(c for c in r["checks"] if c["name"] == "honest_status")
        assert st["evidence"]["status"] == "recovered_unverified", r


def t_real_moonveil_analysis_accepted():
    """真實 2.0.26 樣本 + 隨包出貨的精簡 analyze 輸出 → 四道檢查全 proven。"""
    fixtures = ROOT / "tests/fixtures/moonveil_variants"
    cand = fixtures / "rideafish_analysis"
    src = fixtures / "rideafish-2.0.26.lua"
    assert cand.is_dir() and src.is_file()
    r = vpc.check(src.read_bytes(), cand)
    assert r["verdict"] == "ACCEPT", r
    assert r["checks"][0]["evidence"]["actual"] == hashlib.sha256(src.read_bytes()).hexdigest(), r
    assert r["checks"][1]["evidence"]["inferred"] == "i", r
    assert r["checks"][2]["evidence"]["checked"] >= 900, r
    # 精簡夾具只帶交叉驗證需要的三檔，不帶任何 recovered 原始碼。
    names = {p.relative_to(cand).as_posix() for p in cand.rglob("*") if p.is_file()}
    assert names == {"report.json", "constants.json", "cfg/A.json"}, names


def t_manifests_match_vendored_originals():
    """基準語料的 SHA-256 必須與 vendored 原件逐位元組相同。"""
    for folder, keys in [
        ("moonveil_variants", [("rideafish-2.0.26.lua",
          "decompiler-tools/2-deobfuscators/MoonveilProfileToolkit/samples/rideafish-input.obfuscated.lua"),
          ("mv-1.2.2.lua",
          "decompiler-tools/2-deobfuscators/AxomMoonveilDeobfuscator/samples/moonveil-v1.2.2-sample.lua"),
          ("mv-1.4.5.lua",
          "decompiler-tools/2-deobfuscators/AxomMoonveilDeobfuscator/samples/moonveil-v1.4.5-sample.lua")]),
        ("ib2_variants", [("classic-test.lua",
          "decompiler-tools/2-deobfuscators/IronbrewDeobfuscator/src/Samples/Classic/test.lua"),
          ("nonmin-test.lua",
          "decompiler-tools/2-deobfuscators/IronbrewDeobfuscator/src/Samples/NonMinified/test.lua"),
          ("nonmin-cflow.lua",
          "decompiler-tools/2-deobfuscators/IronbrewDeobfuscator/src/Samples/NonMinified/cflow.lua")]),
    ]:
        d = ROOT / "tests/fixtures" / folder
        man = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
        by_name = {x["name"]: x for x in man["fixtures"]}
        for name, vendored in keys:
            assert name in by_name, (folder, name)
            assert hashlib.sha256((d / name).read_bytes()).hexdigest() == by_name[name]["sha256"]
            assert by_name[name]["sha256"] == hashlib.sha256((ROOT / vendored).read_bytes()).hexdigest()
        analysis = man.get("analysis")
        if analysis:
            base = d / analysis["name"]
            for item in analysis["files"]:
                p = base / item["path"]
                assert p.is_file(), p
                assert hashlib.sha256(p.read_bytes()).hexdigest() == item["sha256"], item
                assert p.stat().st_size == item["bytes"], item


def t_cli_refuses_overwrite_and_missing_input():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        d, data = _fixture(tmp)
        bad = subprocess.run([sys.executable, str(ROOT / "tools" / "vm_profile_crosscheck.py"),
                              str(tmp / "source.lua"), str(d),
                              "--json", str(tmp / "source.lua")],
                             capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert bad.returncode != 0 and "拒絕覆蓋原件" in bad.stderr, bad
        missing = subprocess.run([sys.executable, str(ROOT / "tools" / "vm_profile_crosscheck.py"),
                                  str(tmp / "nope.lua"), str(d)],
                                 capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert missing.returncode != 0, missing


def t_never_executes_input():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        marker = tmp / "EXECUTED"
        d, _ = _make = vpc._make_fixture(tmp)
        src = tmp / "source.lua"
        evil = src.read_bytes() + (
            f'\nio.open("{marker.as_posix()}", "w"):write("x")\n').encode("utf-8")
        src.write_bytes(evil)
        # SHA 不再綁定（原始檔被改），但重點是掃描過程不執行 Lua。
        vpc.check(evil, d)
        assert not marker.exists(), "交叉驗證器竟然執行了輸入！"


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_") and callable(v)]


def main() -> int:
    failed = 0
    for t in TESTS:
        try:
            t()
            print(f"ok {t.__name__}")
        except Exception:
            failed += 1
            print(f"not ok {t.__name__}")
            print(traceback.format_exc())
    print(f"# {len(TESTS) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

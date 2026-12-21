#!/usr/bin/env python3
"""Self-running tests for tools/anti_sandbox_probe.py (p736 靜態反沙盒探針).

測的是「環境讀取／白名單／陷阱真的被抓到，注入候選是從比較值來的，且誠實標記
不會被拿掉」。每條規則都有紅測：拆掉該規則，對應測試必須變紅。
同時鎖住 CLI 拒收路徑（覆蓋原件／非 UTF-8），確保它只讀不寫、不執行輸入。
"""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "anti_sandbox_probe", ROOT / "tools" / "anti_sandbox_probe.py")
asp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(asp)


def t_clean_script_is_clean():
    r = asp.scan("local x = 1\nlocal function add(a,b) return a+b end\nprint(add(1,2))\n")
    assert r["verdict"] == "NO_ENV_DEPENDENCY_FOUND", r
    assert all(v == 0 for v in r["counts"].values()), r
    assert r["findings"] == [], r


def t_placeid_single_value():
    r = asp.scan("local p = game.PlaceId\nif p == 2753915549 then\n")
    assert any(f["kind"] == "env.placeid" for f in r["findings"]), r
    assert any("2753915549" in f["compared_values"] for f in r["findings"]), r


def t_placeid_whitelist_from_real_sample():
    r = asp.scan('local placeId = game.PlaceId\nlocal t = { placeId == 2753915549 or '
                 'placeId == 4442272183 or placeId == 7449423635 }\n')
    assert r["counts"]["whitelists"] >= 1, r
    assert "2753915549" in r["whitelists"].get("PlaceId", []), r
    assert r["verdict"] == "CONCOLIC_WORTHY", r


def t_playername_whitelist_candidates():
    r = asp.scan('if localPlayer.Name == "KXbMrzy" or localPlayer.Name == "fanoffgteev999" then\n')
    assert r["counts"]["whitelists"] >= 1, r
    assert "KXbMrzy" in r["whitelists"].get("Name", []), r
    assert any(f["suggested_fake"] == "KXbMrzy" for f in r["findings"]), r


def t_userid_read_detected():
    r = asp.scan('local s = tostring(localPlayer.UserId):sub(2,4)\n')
    assert any(f["kind"] == "env.userid" for f in r["findings"]), r


def t_character_name_read_detected():
    r = asp.scan("local n = Character.Name\n")
    assert any(f["kind"] == "env.charname" for f in r["findings"]), r


def t_table_create_negative_is_high():
    r = asp.scan("local t = table.create(-1, 5)\n")
    assert any(f["kind"] == "trap.tablecreate_negative" for f in r["findings"]), r
    assert r["counts"]["high"] >= 1, r
    assert r["verdict"] == "CONCOLIC_WORTHY", r


def t_positive_table_create_not_trap():
    r = asp.scan("local t = table.create(10, 0)\n")
    assert not any(f["kind"] == "trap.tablecreate_negative" for f in r["findings"]), r


def t_debug_getinfo_trap():
    r = asp.scan("local info = debug.getinfo(1)\n")
    assert any(f["kind"] == "trap.debug_getinfo" for f in r["findings"]), r


def t_os_clock_is_low_and_env_dependent():
    r = asp.scan("local t = os.clock()\n")
    fs = [f for f in r["findings"] if f["kind"] == "trap.os_clock"]
    assert len(fs) == 1 and fs[0]["severity"] == "LOW", r
    assert r["verdict"] == "ENV_DEPENDENT", r


def t_hex_value_converted_to_decimal():
    r = asp.scan("local p = game.PlaceId\nif p == 0xA40F5 then\n")
    dec = str(int("A40F5", 16))
    assert any(dec in f["compared_values"] for f in r["findings"]), r


def t_getfenv_script_trap():
    r = asp.scan("local s = getfenv().script\n")
    assert any(f["kind"] == "trap.getfenv_script" for f in r["findings"]), r


def t_values_capped():
    vals = " or ".join(f'localPlayer.Name == "u{i}"' for i in range(30))
    r = asp.scan("if " + vals + " then\n")
    name = next(f for f in r["findings"] if f["kind"] == "env.playername")
    assert len(name["compared_values"]) <= asp.MAX_VALUES, r


def t_honesty_cannot_be_dropped():
    r = asp.scan("local x=1\n")
    assert "非等價證明" in r["honesty"], r
    assert "未經重跑驗證" in r["honesty"], r
    assert "沒有發現" in r["honesty"], r


def t_cli_refuses_overwrite_and_bad_utf8():
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "in.lua"
        src.write_bytes(b"\xff\xfe\x00")
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "anti_sandbox_probe.py"), str(src)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert p.returncode != 0, p
        good = Path(d) / "ok.lua"
        good.write_text("local x=1\n", encoding="utf-8")
        p2 = subprocess.run([sys.executable, str(ROOT / "tools" / "anti_sandbox_probe.py"),
                             str(good), "--json", str(good)],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert p2.returncode != 0 and "拒絕覆蓋原件" in p2.stderr, p2


def t_never_executes_input():
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "EXECUTED"
        src = Path(d) / "in.lua"
        src.write_text(
            f'local p = game.PlaceId\nif p == 2753915549 then '
            f'io.open("{marker.as_posix()}", "w"):write("x") end\n', encoding="utf-8")
        asp.scan(src.read_text(encoding="utf-8"))
        assert not marker.exists(), "探針竟然執行了輸入！"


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

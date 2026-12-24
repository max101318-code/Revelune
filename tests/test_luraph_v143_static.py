#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""luraph_v143_static 測試：自造合成 v14.3 殼的部分還原、fail-closed、拆衛。

只用本樹自己造的最小合法 v14.3 合成殼（tests/fixtures/v143_static/
shell_143.lua，81 B），不碰真實／不明樣本、不執行 Lua、不上網、不碰三態。
最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import hashlib
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuraphV143Deobfuscator"
ADAPTER = ROOT / "tools" / "luraph_v143_static.py"
FIXTURE = HERE / "fixtures" / "v143_static" / "shell_143.lua"
PASS = 0
FAIL = 0


def ok(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print("ok", name)
    else:
        FAIL += 1
        print("FAIL", name, detail)


def run_adapter(inp: pathlib.Path, out: pathlib.Path, script: pathlib.Path = ADAPTER):
    return subprocess.run([sys.executable, str(script), str(inp), str(out)],
                          cwd=str(ROOT), capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=200, check=False)


def t_vendor():
    ok("SOURCE.txt 存在", (UP / "SOURCE.txt").is_file())
    ok("LICENSE 存在", (UP / "LICENSE").is_file())
    ok("luraph_decoder 入口存在", (UP / "luraph_decoder.py").is_file())
    ok("batch_structure 入口存在", (UP / "batch_structure.py").is_file())
    ok("真實樣本未 vendor", not (UP / "sunjingwoo.lua").exists())
    lic = (UP / "LICENSE").read_bytes()
    ok("Apache-2.0 授權本文", b"Apache License" in lic and b"Version 2.0" in lic)
    ok("LICENSE md5 釘選", hashlib.md5(lic).hexdigest() == "f1ea32dbf34dd6dcfe9fe2003817eb23")
    src = (UP / "SOURCE.txt").read_text(encoding="utf-8")
    ok("記錄 Apache-2.0", "Apache-2.0" in src)
    ok("記錄排除真實樣本", "sunjingwoo.lua" in src)
    ok("記錄逐位元組 vendor", "byte-for-byte" in src)


def t_adapter_markers():
    src = ADAPTER.read_text(encoding="utf-8")
    ok("含 PARTIALLY_RESOLVED", "PARTIALLY_RESOLVED" in src)
    ok("含 unproven_lift", "unproven_lift" in src)
    ok("不執行 Lua", "subprocess.run" in src and "luau.exe" not in src)
    ok("無個人絕對路徑", "C:\\Users" not in src and "OneDrive" not in src)
    ok("Root 由 __file__ 推導", "HERE = pathlib.Path(__file__).resolve().parent" in src
       and "ROOT = HERE.parent" in src)


def t_positive():
    ok("合成殼存在", FIXTURE.is_file())
    ok("合成殼 md5 釘選", hashlib.md5(FIXTURE.read_bytes()).hexdigest()
       == "3df360533c2267913e987d3a2c44e326")
    with tempfile.TemporaryDirectory(prefix="v143_static_pos_") as td:
        out = pathlib.Path(td) / "lifted.lua"
        r = run_adapter(FIXTURE, out)
        ok("適配層 rc=0", r.returncode == 0, r.stdout + r.stderr)
        ok("產出檔案", out.is_file())
        body = out.read_bytes()
        ok("非空還原", len(body.strip()) > 100, str(len(body)))
        text = body.decode("utf-8", "replace")
        ok("部分還原頭", text.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"))
        ok("無等價性證明宣告", "沒有等價性證明" in text or "no equivalence proof" in text)
        for needle in ("proto_0_nested.txt", "proto_0_goto.txt", "while true do", "r0", "-- B0"):
            ok(f"還原出 {needle}", needle in text)


def t_fail_closed():
    with tempfile.TemporaryDirectory(prefix="v143_static_neg_") as td:
        d = pathlib.Path(td)
        same = d / "same.lua"
        same.write_bytes(FIXTURE.read_bytes())
        ok("同路徑拒寫", run_adapter(same, same).returncode == 1)
        empty = d / "empty.lua"
        empty.write_bytes(b"")
        ok("空檔拒寫", run_adapter(empty, d / "empty.out.lua").returncode == 1)
        ok("不存在輸入拒寫", run_adapter(d / "nope.lua", d / "nope.out.lua").returncode == 1)
        plain = d / "plain.lua"
        plain.write_text('print("hello plain lua")\n', encoding="utf-8")
        out = d / "plain.out.lua"
        r = run_adapter(plain, out)
        ok("非 v14.3 輸入非零", r.returncode != 0, str(r.returncode))
        ok("非 v14.3 不交檔", not out.exists())


def t_neuter():
    """拿掉三道守衛各必紅：部分還原頭、同路徑拒寫、空檔拒寫。"""
    src = ADAPTER.read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="v143_static_neuter_") as td:
        d = pathlib.Path(td)
        fixed_root = src.replace("ROOT = HERE.parent", f"ROOT = pathlib.Path({str(ROOT)!r})", 1)
        p = d / "neuter_header.py"
        p.write_text(fixed_root.replace('dst.write_text(header + body + "\\n", encoding="utf-8")',
                                        'dst.write_text(body + "\\n", encoding="utf-8")', 1), encoding="utf-8")
        out = d / "no_header.lua"
        r = run_adapter(FIXTURE, out, p)
        ok("拆衛 部分還原頭 必紅", r.returncode == 0
           and not out.read_text(encoding="utf-8", errors="replace").startswith(
               "-- Devirtualization status: PARTIALLY_RESOLVED"), r.stdout[:200])
        for name, old in (("同路徑拒寫", "if src == dst:"), ("空檔拒寫", "if src.stat().st_size == 0:")):
            q = d / f"neuter_{name}.py"
            q.write_text(fixed_root.replace(old, "if False:", 1), encoding="utf-8")
            if name == "同路徑拒寫":
                same = d / "same.lua"
                same.write_bytes(FIXTURE.read_bytes())
                r = run_adapter(same, same, q)
                ok(f"拆衛 {name} 必紅", "拒絕覆寫" not in r.stdout, r.stdout[:200])
            else:
                empty = d / "empty.lua"
                empty.write_bytes(b"")
                r = run_adapter(empty, d / "empty.out.lua", q)
                ok(f"拆衛 {name} 必紅", "輸入為空檔" not in r.stdout, r.stdout[:200])


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
for t in TESTS:
    t()
print(f"# {PASS} passed, {FAIL} failed")
sys.exit(0 if FAIL == 0 else 1)

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ironbrew_static_deob 測試：真 IronBrew 2.7.0 殼的部分還原、fail-closed、拆衛。

只用本樹自己混淆器從凍結探針現場生成的合成殼（tests/fixtures/ib2_static/
shell_270.lua），不碰真實／不明樣本、不執行 Lua、不上網、不碰三態。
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
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronBrewStaticDeobfuscator"
ADAPTER = ROOT / "tools" / "ironbrew_static_deob.py"
FIXTURE = HERE / "fixtures" / "ib2_static" / "shell_270.lua"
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
    ok("ironbrew2 入口存在", (UP / "ironbrew2" / "deobfuscator.py").is_file())
    lic = (UP / "LICENSE").read_bytes()
    ok("Apache-2.0 授權本文", b"Apache License" in lic and b"Version 2.0" in lic)
    ok("LICENSE md5 釘選", hashlib.md5(lic).hexdigest() == "f1ea32dbf34dd6dcfe9fe2003817eb23")
    src = (UP / "SOURCE.txt").read_text(encoding="utf-8")
    ok("記錄 Apache-2.0", "Apache-2.0" in src)
    ok("釘選 40 字元 commit", "b4e937baac7e31a24c7722e94fbba31dbf0bec02" in src)
    ok("記錄 codeload sha256", "3c5b7cc5cf19f3faffc3a502c79a93b4e6d04a551ad8541fbabc9badc27734e2" in src)
    ok("記錄逐位元組 vendor", "byte-for-byte" in src)


def t_adapter_markers():
    src = ADAPTER.read_text(encoding="utf-8")
    ok("含 PARTIALLY_RESOLVED", "PARTIALLY_RESOLVED" in src)
    ok("含 unproven_lift", "unproven_lift" in src)
    ok("不執行 Lua", "subprocess.run" in src and "luau.exe" not in src)
    ok("不帶 download_samples", "download_samples" not in src)
    ok("無個人絕對路徑", "C:\\Users" not in src and "OneDrive" not in src)
    ok("Root 由 __file__ 推導", "HERE = pathlib.Path(__file__).resolve().parent" in src
       and "ROOT = HERE.parent" in src)


def t_positive():
    ok("合成殼存在", FIXTURE.is_file())
    ok("合成殼 md5 釘選", hashlib.md5(FIXTURE.read_bytes()).hexdigest()
       == "8526e6ac9f1c0e29e2bd7ebd6b05542e")
    with tempfile.TemporaryDirectory(prefix="ib2_static_pos_") as td:
        out = pathlib.Path(td) / "lifted.lua"
        r = run_adapter(FIXTURE, out)
        ok("上游 rc=0", r.returncode == 0, r.stdout + r.stderr)
        ok("產出檔案", out.is_file())
        body = out.read_bytes()
        ok("非空還原", len(body.strip()) > 100, str(len(body)))
        text = body.decode("utf-8", "replace")
        ok("部分還原頭", text.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"))
        ok("無等價性證明宣告", "no equivalence proof" in text)
        for needle in ("setmetatable", "__index", "print(\"sum=\"", "tostring"):
            ok(f"還原出 {needle}", needle in text)
        # 如實：仍帶 Lua 5.2 goto 標籤與未解析暫存器，父系列的 Lua 5.1 解析閘過不了
        ok("如實保留 goto 標籤", "::L_" in text)
        ok("如實保留未解析暫存器", "r0" in text or "r2" in text or "r4" in text)


def t_fail_closed():
    with tempfile.TemporaryDirectory(prefix="ib2_static_neg_") as td:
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
        ok("非 IronBrew2 輸入非零", r.returncode != 0, str(r.returncode))
        ok("非 IronBrew2 不交檔", not out.exists())


def t_neuter():
    """拿掉三道守衛各必紅：部分還原頭、同路徑拒寫、空檔拒寫。"""
    src = ADAPTER.read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="ib2_static_neuter_") as td:
        d = pathlib.Path(td)
        # 拆衛副本搬到 temp 目錄，ROOT 要指回真 tree 才找得到上游 CLI。
        fixed_root = src.replace("ROOT = HERE.parent", f"ROOT = pathlib.Path({str(ROOT)!r})", 1)

        # 守衛 1：拿掉部分還原頭，正例輸出不再帶 PARTIALLY_RESOLVED 行 = 守衛確實在作用。
        p = d / "neuter_header.py"
        p.write_text(fixed_root.replace('dst.write_bytes(HEADER_E.encode("utf-8") + body)',
                                        'dst.write_bytes(body)', 1), encoding="utf-8")
        out = d / "no_header.lua"
        r = run_adapter(FIXTURE, out, p)
        ok("拆衛 部分還原頭 必紅", r.returncode == 0
           and not out.read_text(encoding="utf-8", errors="replace").startswith(
               "-- Devirtualization status: PARTIALLY_RESOLVED"), r.stdout[:200])
        # 守衛 2／3：拿掉同路徑／空檔拒寫，明確的破壞性輸入不再被擋 = 守衛確實在作用。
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

if __name__ == "__main__":
    for fn in TESTS:
        fn()
    print(f"# {PASS} passed, {FAIL} failed")
    raise SystemExit(1 if FAIL else 0)

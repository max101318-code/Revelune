#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""goldzik_luraph_deob 測試：合成 Luraph 夾具還原、fail-closed、不帶 --verify。

上游 test/vmgen 現場生成無害合成保護腳本（帶 REVELUNE-SYNTHETIC-DEOBF-FIXTURE
標記），不碰任何真實／不明樣本。每案以 `ok NAME` / `not ok NAME` 結尾，
最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import pathlib
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "GoldzikLuraphDeobfuscator"
ADAPTER = ROOT / "tools" / "goldzik_luraph_deob.py"
LUAU_AST = ROOT / "decompiler-tools" / "2-deobfuscators" / "luraph-v14x-v15-deobfuscator" / "Deobfuscator" / "deobf" / "bin" / "luau-ast.exe"

PASS = 0
FAIL = 0


def ok(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"ok {name}")
    else:
        FAIL += 1
        print(f"not ok {name} {detail}")


SOURCE = "\n".join([
    'local function add(a, b) return a + b end',
    'local function fib(n)',
    '  if n < 2 then return n end',
    '  return fib(n - 1) + fib(n - 2)',
    'end',
    'local t = { name = "p753-synthetic-fixture", version = 753 }',
    'for i = 1, 5 do',
    '  print("REVELUNE-SYNTHETIC-DEOBF-FIXTURE", add(i, 10), fib(i), t.name)',
    'end',
    'setmetatable(t, { __index = function(_, k) return k end })',
    'print(t.missing)',
]) + "\n"

GEN = r"""
const fs = require('fs');
const path = require('path');
const { generate } = require(path.join(process.argv[2], 'test', 'vmgen'));
const src = fs.readFileSync(process.argv[3], 'utf8');
fs.writeFileSync(process.argv[4], generate(src, { style: 'v15', host: 'luau', seed: 753 }), 'latin1');
"""


def run_adapter(src: pathlib.Path, dst: pathlib.Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(ADAPTER), str(src), str(dst)],
        capture_output=True, text=True,
    )


def t_vendor_present():
    ok("SOURCE.txt 存在", (UP / "SOURCE.txt").is_file())
    ok("LICENSE 存在", (UP / "LICENSE").is_file())
    ok("deob.js 存在", (UP / "deob.js").is_file())
    src = (UP / "SOURCE.txt").read_text(encoding="utf-8") if (UP / "SOURCE.txt").is_file() else ""
    ok("SOURCE 記 MIT", "MIT" in src)
    ok("SOURCE 記釘選 commit", "0aba9f728d4f8022806da78bbf2fd5378b7d5880" in src)


def t_adapter_never_passes_verify():
    code = ADAPTER.read_text(encoding="utf-8") if ADAPTER.is_file() else ""
    ok("適配層不含 --verify 傳參", '"--verify"' not in code and "'--verify'" not in code)
    ok("適配層標明 PARTIALLY_RESOLVED", "PARTIALLY_RESOLVED" in code)
    ok("適配層標明 unproven_lift", "unproven_lift" in code)


def t_synthetic_roundtrip():
    node = shutil.which("node")
    ok("找得到 node", bool(node))
    if not node:
        return
    with tempfile.TemporaryDirectory(prefix="goldzik_test_") as td:
        d = pathlib.Path(td)
        plain = d / "src.lua"
        plain.write_text(SOURCE, encoding="utf-8")
        gen = d / "gen.cjs"
        gen.write_text(GEN, encoding="utf-8")
        protected = d / "protected.lua"
        g = subprocess.run([node, str(gen), str(UP), str(plain), str(protected)], capture_output=True, text=True)
        ok("合成 Luraph v15 夾具生成", g.returncode == 0 and protected.stat().st_size > 0, g.stderr[-300:])
        if g.returncode != 0:
            return
        ok("夾具明文已加密", b"REVELUNE-SYNTHETIC-DEOBF-FIXTURE" not in protected.read_bytes())
        out = d / "out.lua"
        r = run_adapter(protected, out)
        ok("適配層 rc=0", r.returncode == 0, r.stdout + r.stderr)
        if r.returncode != 0 or not out.is_file():
            return
        text = out.read_text(encoding="utf-8", errors="replace")
        ok("部分還原頭", "PARTIALLY_RESOLVED" in text)
        ok("還原出字串常數", "p753-synthetic-fixture" in text)
        ok("還原出函式", "local function" in text)
        ok("還原出 setmetatable", "setmetatable" in text)
        if LUAU_AST.is_file():
            rc = subprocess.run([str(LUAU_AST), str(out)], capture_output=True, text=True).returncode
            ok("過 luau-ast 語法閘", rc == 0, str(rc))


def t_fail_closed():
    with tempfile.TemporaryDirectory(prefix="goldzik_neg_") as td:
        d = pathlib.Path(td)
        same = d / "self.lua"
        same.write_text("print(1)\n", encoding="utf-8")
        ok("同路徑拒寫", run_adapter(same, same).returncode == 1)
        empty = d / "empty.lua"
        empty.write_bytes(b"")
        ok("空檔拒寫", run_adapter(empty, d / "empty.out.lua").returncode == 1)
        ok("不存在輸入拒寫", run_adapter(d / "nope.lua", d / "nope.out.lua").returncode == 1)
        plain = d / "plain.lua"
        plain.write_text('print("hello plain lua")\n', encoding="utf-8")
        out = d / "plain.out.lua"
        r = run_adapter(plain, out)
        ok("非 Luraph 輸入非零", r.returncode != 0, str(r.returncode))
        ok("非 Luraph 不交檔", not out.exists())


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_")]

if __name__ == "__main__":
    for fn in TESTS:
        fn()
    print(f"# {PASS} passed, {FAIL} failed")
    raise SystemExit(1 if FAIL else 0)

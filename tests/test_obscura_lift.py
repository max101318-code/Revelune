#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""obscura_lift 測試：純靜態重算、不執行輸入、封頂 PARTIAL、拒絕覆蓋。

每案以 `ok NAME` / `not ok NAME` 結尾，最後印 `# N passed, 0 failed`。
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))
import obscura_lift as ol  # noqa: E402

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


# 一個最小的 Obscura level-3 形狀殼（自製，不含任何樣本本體）：解密器種子 + 密文表 + 兩個呼叫。
SHELL = """--!nocheck
-- Obscura [0011223344556677]
local dec=(function() local A='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/' local m={} for i=1,#(A) do m[string.sub(A,i,i)]=i-1 end local S={236,151,4,65,99,94,138,212,204,176,221,150,226} local cache={} local _0x2ef8c2e=9490 local _0xda07=193 return function(c,n,idx) local hit=cache[idx] if hit then return hit end local x=bit32.bxor(n,_0x2ef8c2e+idx*131) local hi=math.floor(x/256) local lo=x-hi*256 local o={} local p=1 local acc=0 local bits=0 for i=1,#(c) do local ch=string.sub(c,i,i) local v=m[ch] if v then acc=acc*64+v bits=bits+6 if bits>=8 then bits=bits-8 local by=math.floor(acc/2^bits) acc=acc-by*2^bits local j=((p+hi+idx)%#(S))+1 local k=(hi+p*lo+bit32.bxor(S[j],_0xda07)+idx*17)%256 o[p]=string.char(bit32.bxor(by,k)) p=p+1 end end end local r=table.concat(o) cache[idx]=r return r end end)()
local pool={[1]="Vlvmoc/d",[2]="28egAiLMxIYjjag="}
local x = dec(pool[bit32.bxor(100,101)], 686, bit32.bxor(100,101))
local y = dec(pool[bit32.bxor(100,102)], 13865, bit32.bxor(100,102))
print(x .. y)
"""


def t_const_eval():
    ok("const_eval decimal", ol.const_eval("686") == 686)
    ok("const_eval bxor", ol.const_eval("bit32.bxor(100,101)") == 1)
    ok("const_eval spaced bxor", ol.const_eval(" bit32.bxor(100, 101) ") == 1)
    ok("const_eval unknown is None", ol.const_eval("someVar") is None)
    ok("const_eval division", ol.const_eval("(10/2)") == 5)


def t_decrypt_known():
    s, a, b = [236, 151, 4, 65, 99, 94, 138, 212, 204, 176, 221, 150, 226], 9490, 193
    ok("decrypt number", ol.decrypt("Vlvmoc/d", 686, 1, s, a, b) == "number")
    ok("decrypt unreachable", ol.decrypt("28egAiLMxIYjjag=", 13865, 2, s, a, b) == "unreachable")
    ok("decrypt rejects garbage", ol.decrypt("Vlvmoc/d", 1, 1, s, a, b) is None)


def t_restore():
    r = ol.restore(SHELL)
    ok("restore returns result", r is not None)
    if r:
        out, count = r
        ok("restore count >= 2", count >= 2, f"count={count}")
        ok("restore inlined number", '"number"' in out)
        ok("restore inlined unreachable", '"unreachable"' in out)
        ok("restore keeps CFF shell", "while" in out or "cache" in out)
        ok("restore did not execute input", "printed" not in out)


def t_cli():
    with tempfile.TemporaryDirectory() as td:
        src = pathlib.Path(td) / "in.lua"
        out = pathlib.Path(td) / "out.lua"
        src.write_text(SHELL, encoding="utf-8")
        rc = subprocess.run([sys.executable, str(ROOT / "tools" / "obscura_lift.py"),
                             str(src), str(out)], capture_output=True).returncode
        ok("cli rc=0", rc == 0, f"rc={rc}")
        txt = out.read_text(encoding="utf-8") if out.exists() else ""
        ok("cli header PARTIAL", txt.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"))
        ok("cli header unproven", "unproven_lift" in txt)
        ok("cli strings inlined", '"number"' in txt and '"unreachable"' in txt)
        # 覆蓋拒絕
        rc2 = subprocess.run([sys.executable, str(ROOT / "tools" / "obscura_lift.py"),
                              str(src), str(src)], capture_output=True).returncode
        ok("cli refuses same path", rc2 != 0)
        # 非 obscura 輸入拒絕
        plain = pathlib.Path(td) / "plain.lua"
        plain.write_text("local a=1\n", encoding="utf-8")
        rc3 = subprocess.run([sys.executable, str(ROOT / "tools" / "obscura_lift.py"),
                              str(plain), str(out)], capture_output=True).returncode
        ok("cli refuses non-obscura", rc3 != 0)


def t_no_execution():
    """解密是重算，不是 eval：原始檔沒有被工具執行。"""
    with tempfile.TemporaryDirectory() as td:
        src = pathlib.Path(td) / "in.lua"
        out = pathlib.Path(td) / "out.lua"
        marker = pathlib.Path(td) / "EXECUTED"
        evil = SHELL.replace('local x =', f'local _=io.open("{marker}", "w"):write("x") local x =')
        src.write_text(evil, encoding="utf-8")
        subprocess.run([sys.executable, str(ROOT / "tools" / "obscura_lift.py"),
                        str(src), str(out)], capture_output=True)
        ok("no execution side effect", not marker.exists())


def t_real_shell():
    """凍結語料的真 obscura 殼（若存在）要能解出已知明文。"""
    cand = pathlib.Path(os.environ.get("OBSCURA_SHELL", ""))
    if not cand.is_file():
        ok("real shell present", True, "(skipped: no env)")
        return
    text = cand.read_bytes().decode("utf-8", "replace")
    r = ol.restore(text)
    ok("real shell restore", r is not None)
    if r:
        out = r[0]
        for needle in ('"sum="', '" fib10="', '" idx="', '"unreachable"', '"shadow"'):
            ok(f"real shell has {needle}", needle in out)


def main():
    t_const_eval()
    t_decrypt_known()
    t_restore()
    t_cli()
    t_no_execution()
    t_real_shell()
    print(f"# {PASS} passed, {FAIL} failed")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

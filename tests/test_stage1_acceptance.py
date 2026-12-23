#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""階段一驗收閘的正式測試：真樣本 341/370、巢狀收斂、拆衛、可攜性。

不執行不明 Lua、不上網、不改輸入樣本、不碰 FULL/PARTIAL/UNRESOLVED 三態判詞。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "stage1_acceptance.py"
PASS, FAIL = 0, 0


def ok(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("ok", name)
    else:
        FAIL += 1
        print("FAIL", name, detail)


def run_tool(script: Path):
    return subprocess.run([sys.executable, str(script)], cwd=str(ROOT),
                          capture_output=True, text=True, encoding="utf-8",
                          timeout=240, check=False)


def run_node(code: str):
    return subprocess.run(["node", "-e", code], cwd=str(ROOT),
                          capture_output=True, text=True, encoding="latin1",
                          timeout=120, check=False)


NESTED = (
    "const ac=require('./src/astclean');"
    "const PRE=String.raw`local da={[0]=11,[1]=7,[2]=13} local function j(I) "
    "return da[I+1] end local s=0 s=j(-1) repeat while true do if s==11 then "
    "Ha,V,ga=(string.char),(string.byte),(bit32.bxor); s=j(0) elseif s==7 then "
    "s=j(1) end end until s==13 `;"
    "const CALL=(p,k)=>String.raw`(function(g,i) local l='' for Ga=0,#g-1 do "
    "l=l..Ha(ga(V(g,Ga+1),V(i,Ga%#i+1))) end return l end)('`+p+`',`+k+`)`;"
    "const inner=CALL(String.raw`\\187\\158`, \"'k'\");"
    "const outer=CALL(String.raw`\\181\\148\\191\\144`, inner);"
    "const src=PRE+'return Aa['+outer+']';"
)


def t_acceptance_passes_on_real_sample():
    with tempfile.TemporaryDirectory(prefix="stage1_acc_") as td:
        out = Path(td) / "evidence.json"
        r = subprocess.run([sys.executable, str(TOOL), "--json", str(out)],
                           cwd=str(ROOT), capture_output=True, text=True,
                           encoding="utf-8", timeout=240, check=False)
        ok("真樣本驗收 rc=0", r.returncode == 0, r.stdout + r.stderr)
        ok("驗收判詞 PASS", "STAGE1_ACCEPTANCE PASS 341/370" in r.stdout, r.stdout)
        data = json.loads(out.read_text(encoding="utf-8"))
        ok("狀態 PARTIALLY_RESOLVED", data["status"] == "PARTIALLY_RESOLVED")
        ok("標記 unproven_lift", data["lift_marker"] == "unproven_lift")
        ok("非 FULLY_RESOLVED", "FULLY_RESOLVED" not in json.dumps(data))
        ev = data["evidence"]
        ok("29 處殘餘皆已分支證明不可折",
           len(ev["residuals"]) == 29 and all(x["non_foldable_proven"] for x in ev["residuals"]))
        ok("clean 輸出 md5 未變",
           ev["clean_text_md5"] == "9bdedebd44447453ba7ce27695b88647")


def t_nested_convergence_and_guards():
    r = run_node(NESTED + "const x=ac.xorDecoderPass(src);"
                 "console.log(JSON.stringify({f:x.stats.folded,"
                 "again:ac.xorDecoderPass(x.text).stats.folded,"
                 "hit:x.text.includes('Aa[\"eaoe\"]')}));")
    ok("巢狀收斂 node rc=0", r.returncode == 0, r.stderr)
    d = json.loads(r.stdout)
    ok("單次 xorDecoderPass 折 2 處", d["f"] == 2, d)
    ok("收斂冪等", d["again"] == 0, d)
    ok("巢狀還原出字面索引", d["hit"] is True, d)
    r2 = run_node(NESTED + "const bad=PRE+'Ha=string.byte; '+src.slice(PRE.length);"
                  "console.log(ac.xorDecoderPass(bad).stats.folded);")
    ok("重綁守衛攔住收斂", r2.returncode == 0 and r2.stdout.strip() == "0", r2.stdout + r2.stderr)


def t_neuter_audit():
    src = TOOL.read_text(encoding="utf-8")
    # Each guard is made to fail; a load-bearing guard turns the verdict red.
    cases = [
        ("分支証據守衛", "(arm >= 0) && ((acount === 0) || (bcount === 0))", "false"),
        ("clean md5 釘選", 'data["clean_text_md5"] == PINNED_CLEAN_MD5', "False"),
        ("341 收斂上限", 'data["converged_folds"] == EXPECTED_SAFE_FOLDS', "False"),
    ]
    # The tool resolves ROOT from __file__, so the neutered copy must live in tools/
    # to see the same sample; clean up in finally so the tree stays tidy.
    probes = []
    try:
        for name, old, new in cases:
            assert old in src, name
            p = ROOT / "tools" / f"_stage1_neuter_{PASS}.py"
            p.write_text(src.replace(old, new, 1), encoding="utf-8")
            probes.append(p)
            r = run_tool(p)
            ok(f"拆衛 {name} 必紅", r.returncode == 1 and "FAIL" in r.stdout,
               (r.stdout + r.stderr)[:240])
    finally:
        for p in probes:
            p.unlink(missing_ok=True)


def t_portable():
    src = TOOL.read_text(encoding="utf-8")
    ok("無個人絕對路徑", "C:\\Users" not in src and "OneDrive" not in src)
    ok("Root 由 __file__ 推導", "Path(__file__).resolve().parent.parent" in src)


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_")]

if __name__ == "__main__":
    for fn in TESTS:
        fn()
    print(f"# {PASS} passed, {FAIL} failed")
    raise SystemExit(1 if FAIL else 0)

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""tools/luraph_v151_static_probe.py — Luraph v15.1 純靜態結構探針（p772）。

只讀輸入文字、只呼叫專案自帶的 `bin/luau-ast.exe` 做剖析；**不執行 Lua、
不連網、不改輸入、不碰 sample/ 執行路徑**。用來回答一個具體問題：
「這支 v15.1 混淆殼，靜態上到底看得到什麼、還缺什麼才會被 devirt 抬起？」

它會量：
  * 派發迴圈數與 opcode／陣列／計數器變數名；
  * 外層 17 參數（含重名）maker 與派發迴圈之間的巢狀層數；
  * 既有 `vmmap.maker_info` 能認出的 VM 模型數（classic）；
  * 放寬到外層 maker 時 `devirt.VMModel` 能認出的模型數與 state_vars 數；
  * 常數表（`rPy[...]`）條目數、其中函式／字面值／一般運算式的數量。

誠實邊界（寫死在輸出裡）：
  * `verdict` 固定為 `STATIC_ONLY_NO_LIFT`，是信心附註，**不是** FULL／PARTIAL／
    UNRESOLVED 三態判詞，也不宣稱任何真實腳本已被還原；
  * 當 classic VM 模型為 0 或 state_vars 為 0 時，`trace_required=true`，
    明確指出仍須行為追蹤（或純靜態 VM 狀態變數還原）才可能 devirt；
  * 本工具不產出還原後的 Lua 檔，只產出結構報告。

用法：
  python tools/luraph_v151_static_probe.py <輸入.lua> [--json <報告.json>] [--text]
  python tools/luraph_v151_static_probe.py --self-test
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "core" / "obfuscators" / "luraph_v15"))

TOOL_VERSION = "1.0"
PROBE_SCHEMA = "revelune.luraph-v151-static-probe/1"
VERDICT = "STATIC_ONLY_NO_LIFT"
HONESTY = (
    "本探針只做唯讀靜態剖析（文字＋bin/luau-ast.exe），不執行 Lua、不連網、不改輸入。"
    "STATIC_ONLY_NO_LIFT 只是信心附註，不是 FULL/PARTIAL/UNRESOLVED 三態判詞，"
    "不宣稱任何真實腳本已被還原；缺少 VM 狀態變數時仍須行為追蹤或純靜態狀態還原。"
)
CONST_ASSIGN_RE = re.compile(r"\brPy\[([^\]]+)\]\s*=\s*\((.*?)\);", re.S)


def _for_each_node(n, fn):
    if isinstance(n, dict):
        fn(n)
        for v in list(n.values()):
            _for_each_node(v, fn)
    elif isinstance(n, list):
        for v in n:
            _for_each_node(v, fn)


def _const_table(text: str) -> dict:
    vals = CONST_ASSIGN_RE.findall(text)
    funcs = literals = exprs = 0
    for _key, value in vals:
        v = value.strip()
        if v.startswith("function"):
            funcs += 1
        elif v.startswith('"') or v.startswith("'") or re.match(r"^-?\d", v):
            literals += 1
        else:
            exprs += 1
    return {"table_name": "rPy", "entries": len(vals),
            "functions": funcs, "literals": literals, "expressions": exprs}


def _enclosing_dispatchers(root, dispatchers) -> list[dict]:
    """對每個派發迴圈，回報它外層的函式堆疊與 maker 間距（純 AST 走訪）。"""
    disp_ids = {id(d["node"]) for d in dispatchers}
    by_id = {id(d["node"]): d for d in dispatchers}
    found: list[dict] = []

    def walk(n, stack):
        if isinstance(n, dict):
            pushed = n.get("type") == "AstExprFunction"
            if pushed:
                stack.append(n)
            if n.get("type") == "AstStatWhile" and id(n) in disp_ids:
                d = by_id[id(n)]
                oi = max((i for i, f in enumerate(stack) if len(f.get("args", ())) >= 2), default=-1)
                outer = 0 if stack and len(stack[0].get("args", ())) >= 8 else -1
                names = []
                for f in stack:
                    names.append([a.get("name", "") for a in f.get("args", ())])
                found.append({
                    "at": vmmap_loc(n),
                    "op": d.get("op"), "arr": d.get("arr"), "pc": d.get("pc"),
                    "enclosing_functions": len(stack),
                    "nearest_maker_index": oi,
                    "outer_wide_maker_index": outer,
                    "outer_maker_closure_gap": (len(stack) - 1 - outer) if outer >= 0 else None,
                    "outer_maker_arg_counts": [len(stack[i].get("args", ())) for i in range(len(stack))],
                    "repeated_outer_args": bool(outer >= 0 and len(names[outer]) != len(set(names[outer]))),
                })
            for v in list(n.values()):
                walk(v, stack)
            if pushed:
                stack.pop()
        elif isinstance(n, list):
            for v in n:
                walk(v, stack)

    walk(root, [])
    return found


def vmmap_loc(node):
    try:
        return list(vmmap.loc(node))
    except Exception:
        return []


def probe(path: Path) -> dict:
    import vmmap
    import devirt
    path = Path(path)
    raw = path.read_bytes()
    body = {
        "schema": PROBE_SCHEMA,
        "tool": "tools/luraph_v151_static_probe.py",
        "version": TOOL_VERSION,
        "source_bytes": len(raw),
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "verdict": VERDICT,
        "honesty": HONESTY,
    }
    text = raw.decode("latin-1")
    body["source_lines"] = text.count("\n") + 1
    body["brand_marker"] = "Luraph Obfuscator v15.1" in text
    body["const_table"] = _const_table(text)
    try:
        root = vmmap.load_ast(str(path))
        body["ast_ok"] = True
    except Exception as exc:
        body["ast_ok"] = False
        body["ast_error"] = "%s: %s" % (type(exc).__name__, str(exc)[:160])
        body["trace_required"] = True
        body["reason"] = "AST 剖析失敗，靜態路徑如實停止"
        canon = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        body["origin"] = "probe://" + hashlib.sha256(canon.encode("utf-8")).hexdigest()
        return body

    try:
        dispatchers = vmmap.find_dispatchers(root)
        body["dispatchers"] = _enclosing_dispatchers(root, dispatchers)
    except Exception as exc:
        body["dispatchers"] = []
        body["dispatch_error"] = "%s: %s" % (type(exc).__name__, str(exc)[:160])
        dispatchers = []

    try:
        classic = vmmap.maker_info(root, dispatchers)
        body["vm_models_classic"] = len(classic)
    except Exception as exc:
        classic = []
        body["vm_models_classic"] = 0
        body["classic_error"] = "%s: %s" % (type(exc).__name__, str(exc)[:160])

    # 外層 maker 放寬辨識：只量「能不能建出模型、認出幾個 state_vars」，
    # 不保證可以 devirt；仍受 trace_required 閘約束。
    outer_models = 0
    state_vars_total = 0
    ctor = devirt.find_ctor_funcs(root)
    disp_ids = {id(d["node"]) for d in dispatchers}

    def outer_walk(n, stack):
        nonlocal outer_models, state_vars_total
        if isinstance(n, dict):
            pushed = n.get("type") == "AstExprFunction"
            if pushed:
                stack.append(n)
            if n.get("type") == "AstStatWhile" and id(n) in disp_ids and stack \
                    and len(stack[0].get("args", ())) >= 8:
                maker = stack[0]
                pi, ui = vmmap._maker_params(maker)
                info = {"at": vmmap_loc(n), "var": "?", "proto": maker["args"][pi]["name"],
                        "proto_index": pi, "upvals_index": ui,
                        "pf_key": maker["args"][pi]["name"],
                        "maker": maker, "vm": stack[-1], "stmt": None, "captures": []}
                try:
                    vm = devirt.VMModel(info, [n], ctor)
                    outer_models += 1
                    state_vars_total += len(getattr(vm, "state_vars", []))
                except Exception:
                    pass
            for v in list(n.values()):
                outer_walk(v, stack)
            if pushed:
                stack.pop()
        elif isinstance(n, list):
            for v in n:
                outer_walk(v, stack)

    outer_walk(root, [])
    body["vm_models_outer"] = outer_models
    body["state_vars_total"] = state_vars_total
    body["trace_required"] = (body["vm_models_classic"] == 0 or state_vars_total == 0)
    body["reason"] = ("classic maker 認不出 VM 模型，外層 17 參數 maker 亦無 state_vars："
                      "仍須行為追蹤或純靜態 VM 狀態變數還原" if body["trace_required"]
                      else "靜態模型可讀，但本探針僅回報結構，不產出還原腳本")
    canon = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    body["origin"] = "probe://" + hashlib.sha256(canon.encode("utf-8")).hexdigest()
    return body


def render_text(rep: dict) -> str:
    out = [
        "Revelune Luraph v15.1 靜態結構探針 — %s" % rep["verdict"],
        "origin: " + rep["origin"],
        "bytes=%s lines=%s ast_ok=%s brand_marker=%s" % (
            rep["source_bytes"], rep["source_lines"], rep["ast_ok"], rep["brand_marker"]),
        "const_table=%s" % json.dumps(rep.get("const_table", {}), ensure_ascii=False),
        "dispatchers=%d classic_vms=%d outer_vms=%d state_vars=%d trace_required=%s" % (
            len(rep.get("dispatchers", [])), rep.get("vm_models_classic", 0),
            rep.get("vm_models_outer", 0), rep.get("state_vars_total", 0),
            rep.get("trace_required")),
        "reason: " + rep.get("reason", ""),
        "注意：" + rep["honesty"],
    ]
    return "\n".join(out)


def self_test() -> int:
    fixture = """\
-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]
local rPy = {}
rPy[1] = (function(_, I, I, I, I, I, I, Y, c, E, E, E, E, E, E, g, g)
  local z, D = _[112], 0
  return function(q, q)
    return function(...)
      while true do
        local r = E[D]
        if r <= 3 then
          return z(g)
        end
      end
    end
  end
end);
rPy[2] = (buffer.readu32);
rPy[3] = (function(a, b) return a + b end);
rPy[4] = (42);
local ie6w = setmetatable(rPy, {})
return ie6w
"""
    cases: list[tuple[str, bool]] = []

    def check(name, cond):
        cases.append((name, bool(cond)))

    with tempfile.TemporaryDirectory() as td:
        ok_path = Path(td) / "fixture.lua"
        bad_path = Path(td) / "broken.lua"
        ok_path.write_text(fixture, encoding="utf-8")
        bad_path.write_text("this is not lua ((((", encoding="utf-8")
        rep = probe(ok_path)
        bad = probe(bad_path)
        check("verdict 固定為 STATIC_ONLY_NO_LIFT", rep["verdict"] == VERDICT)
        check("剖析合法合成夾具成功", rep["ast_ok"] and rep["brand_marker"])
        check("常數表計數正確", rep["const_table"]["entries"] == 4
              and rep["const_table"]["functions"] == 2
              and rep["const_table"]["literals"] == 1
              and rep["const_table"]["expressions"] == 1)
        check("認出派發迴圈與外層 17 參數 maker",
              len(rep["dispatchers"]) >= 1
              and rep["dispatchers"][0]["outer_maker_closure_gap"] is not None
              and rep["dispatchers"][0]["repeated_outer_args"])
        check("缺 state_vars 時如實要求追蹤", rep["trace_required"] is True)
        check("origin 綁定報告 sha256", rep["origin"].startswith("probe://")
              and len(rep["origin"]) == len("probe://") + 64)
        check("損壞輸入 fail-closed", not bad["ast_ok"] and bad["trace_required"])
        check("不碰三態判詞", not any(w in json.dumps(rep, ensure_ascii=False)
                                  for w in ("FULLY_RESOLVED", "PARTIALLY_RESOLVED")))
    ok = sum(1 for _, c in cases if c)
    for name, passed in cases:
        print(("ok  " if passed else "FAIL ") + name)
    print("# [luraph_v151_static_probe] self-test %d/%d %s" % (
        ok, len(cases), "passed" if ok == len(cases) else "FAILED"))
    return 0 if ok == len(cases) else 1


def main(argv=None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in args:
        return self_test()
    j = args.index("--json") if "--json" in args else -1
    skip = j + 1 if j >= 0 and j + 1 < len(args) else -1
    paths = [a for i, a in enumerate(args) if i != skip and not a.startswith("--")]
    if not paths:
        print("[luraph_v151_static_probe] 用法：python tools/luraph_v151_static_probe.py "
              "<輸入.lua> [--json <報告.json>] [--text] | --self-test")
        return 2
    rep = probe(Path(paths[0]))
    if skip >= 0:
        Path(args[skip]).write_text(
            json.dumps(rep, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8")
    if "--text" in args or j < 0:
        print(render_text(rep))
    return 0 if rep["ast_ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

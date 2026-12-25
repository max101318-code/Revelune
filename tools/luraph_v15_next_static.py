#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""luraph_v15_next_static.py — 適配層（我們自己寫的，純標準函式庫，零執行輸入）。

驅動 decompiler-tools/2-deobfuscators/LuraphV15NextStatic/core/ 裡逐位元組
vendored 的 caomod2077 MIT 靜態能力增量（出處與授權見該夾 SOURCE.txt）：
  binary_strings.unpack_values  Luau string.unpack 二進位格式的有界解碼
  dispatch.plan / incoming_live 純 opcode 測試特化與活變數分析（不評估 handler）

功能（全程把輸入當資料讀，從不執行 Lua/Luau、不上網、不改原件）：
  1. 掃描 Lua/Luau 原始碼中 fmt／data 皆為字面值的 string.unpack(...) 呼叫，
     用 vendored 的有界解碼器靜態解出常值，輸出 JSON 報告。
  2. 若輸入為 JSON 且帶 `"ast"` 欄位，另對該 AST 做 dispatch.plan() 靜態
     特化可行性探測（只回報可與否與候選數，不重寫、不執行任何 handler）。

安全定位：
  * 靜態、不執行輸入，且只解碼字面值常數，沒有等價性證明；不進任何自動棒次列、
    detect 留空、不在 --static-only，只能 --order luraph_v15_next_static,... 手動點名。
  * 交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * fail-closed：空檔／同路徑／不存在／超限／非字面值呼叫一律不寫半份檔、回非零。

用法：python tools/luraph_v15_next_static.py <輸入> <輸出>
      python tools/luraph_v15_next_static.py --self-test
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import pathlib
import re
import struct
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuraphV15NextStatic" / "core"

MAX_INPUT = 8 * 1024 * 1024
MAX_CALLS = 256

STATUS = "PARTIALLY_RESOLVED"
SOURCE = "luraph_v15_next_static (vendored MIT caomod2077 binary_strings/dispatch)"
NO_PROOF = ("只做字面值 string.unpack 的有界靜態解碼與 dispatch 特化可行性探測；"
            "沒有等價性證明，不是還原完成宣告。")

_UNPACK_OPEN = re.compile(r"\bstring\s*\.\s*unpack\s*\(")
_SIMPLE_ESCAPES = {
    "a": 7, "b": 8, "f": 12, "n": 10, "r": 13, "t": 9, "v": 11,
    "\\": 92, '"': 34, "'": 39, "\n": 10,
}


def _load_vendored(name: str):
    """直接由檔案載入 vendored 純 stdlib 模組，不污染 sys.path。"""
    path = UP / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"rvn_{name}", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"無法載入 vendored 模組: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _lua_string_literal(text: str, start: int):
    """解析從 start 開始的 Lua 字串字面值，回傳 (bytes, end_index) 或 None。

    start 指向開引號 ('' 或 "") 或長括號 ([=[ ... ]=])。用 latin-1 保位元組值。
    """
    if start >= len(text):
        return None
    ch = text[start]
    if ch in ("'", '"'):
        out = bytearray()
        i = start + 1
        while i < len(text):
            c = text[i]
            if c == ch:
                return bytes(out), i + 1
            if c == "\\":
                i += 1
                if i >= len(text):
                    return None
                e = text[i]
                if e in _SIMPLE_ESCAPES:
                    out.append(_SIMPLE_ESCAPES[e])
                    i += 1
                elif e == "x" and i + 2 < len(text):
                    hex2 = text[i + 1:i + 3]
                    if not all(x in "0123456789abcdefABCDEF" for x in hex2):
                        return None
                    out.append(int(hex2, 16))
                    i += 3
                elif e in "0123456789":
                    j = i
                    while j < len(text) and j < i + 3 and text[j] in "0123456789":
                        j += 1
                    val = int(text[i:j])
                    if val > 255:
                        return None
                    out.append(val)
                    i = j
                elif e == "z":
                    # \z 跳過後續空白
                    i += 1
                    while i < len(text) and text[i] in " \t\r\n":
                        i += 1
                else:
                    return None
            else:
                out.extend(c.encode("latin-1", errors="replace"))
                i += 1
        return None
    if ch == "[":
        m = re.match(r"\[(=*)\[", text[start:])
        if not m:
            return None
        eq = m.group(1)
        close = "]" + eq + "]"
        body_start = start + m.end()
        body_end = text.find(close, body_start)
        if body_end < 0:
            return None
        body = text[body_start:body_end]
        if body.startswith("\n"):
            body = body[1:]
        return body.encode("latin-1", errors="replace"), body_end + len(close)
    return None


def _split_args(inner: str):
    """以頂層逗號切開呼叫參數；引號／長括號／括號內不切。"""
    args, cur, i, depth = [], [], 0, 0
    n = len(inner)
    while i < n:
        c = inner[i]
        if c in ("'", '"'):
            lit = _lua_string_literal(inner, i)
            if lit is None:
                return None
            _, end = lit
            cur.append(inner[i:end])
            i = end
            continue
        if c == "[" and re.match(r"\[=*\[", inner[i:]):
            lit = _lua_string_literal(inner, i)
            if lit is None:
                return None
            _, end = lit
            cur.append(inner[i:end])
            i = end
            continue
        if c in "({[":
            depth += 1
        elif c in ")}]":
            depth -= 1
            if depth < 0:
                return None
        elif c == "," and depth == 0:
            args.append("".join(cur).strip())
            cur = []
            i += 1
            continue
        cur.append(c)
        i += 1
    if depth != 0:
        return None
    tail = "".join(cur).strip()
    if tail:
        args.append(tail)
    return args


def _literals(text: str, limit: int):
    """產生所有字面值 string.unpack(fmt, data[, pos]) 呼叫。"""
    text = text[:limit]
    for m in _UNPACK_OPEN.finditer(text):
        start = m.end()
        depth, i, n = 1, start, len(text)
        while i < n and depth > 0:
            c = text[i]
            if c in ("'", '"'):
                lit = _lua_string_literal(text, i)
                if lit is None:
                    break
                i = lit[1]
                continue
            if c == "[" and re.match(r"\[=*\[", text[i:]):
                lit = _lua_string_literal(text, i)
                if lit is None:
                    break
                i = lit[1]
                continue
            if c in "({[":
                depth += 1
            elif c in ")}]":
                depth -= 1
            i += 1
        if depth != 0:
            continue
        inner = text[start:i - 1]
        args = _split_args(inner)
        if not args or len(args) < 2 or len(args) > 3:
            continue
        fmt = _lua_string_literal(args[0].lstrip(), 0)
        data = _lua_string_literal(args[1].lstrip(), 0)
        if fmt is None or data is None:
            continue  # 非字面值 → 靜態不處理，fail-closed 跳過
        position = 1
        if len(args) == 3:
            pos_lit = args[2].strip()
            if not re.fullmatch(r"-?\d+", pos_lit):
                continue
            position = int(pos_lit)
        yield fmt[0], data[0], position, m.start()
        if m.start() > MAX_CALLS * 100000:
            break


def _jsonable(value):
    if isinstance(value, bytes):
        return {"hex": value.hex(), "bytes": len(value)}
    if isinstance(value, (int, float, bool, str)) or value is None:
        return value
    return repr(value)


def probe_dispatch(ast_body):
    """只用 vendored dispatch.plan 做靜態特化可行性探測，不重寫、不執行。"""
    dispatch = _load_vendored("dispatch")
    plan = dispatch.plan(ast_body)
    if plan is None:
        return {"specializable": False, "declaration": None, "tail_limit": dispatch.DispatchPlan.LIMIT}
    return {
        "specializable": True,
        "declaration": str(plan.declaration),
        "body_statements": len(plan.body),
        "tail_limit": plan.LIMIT,
    }


def analyze(text: str, ast_body=None):
    """回傳封頂報告 dict。ast_body 可選，提供時做 dispatch 探測。"""
    bs = _load_vendored("binary_strings")
    results, errors = [], []
    scanned = 0
    for fmt, data, position, offset in _literals(text, MAX_INPUT):
        scanned += 1
        if scanned > MAX_CALLS:
            errors.append("calls_exceeded")
            break
        try:
            vals = bs.unpack_values(fmt, data, position)
            results.append({
                "offset": offset,
                "fmt_hex": fmt.hex(),
                "position": position,
                "values": [_jsonable(v) for v in vals[:-1]],
                "end_pos": vals[-1],
            })
        except (ValueError, struct.error) as exc:
            errors.append(f"decode_rejected:{type(exc).__name__}")
    report = {
        "status": STATUS,
        "unproven_lift": True,
        "source": SOURCE,
        "no_equivalence_proof": NO_PROOF,
        "input_sha256": hashlib.sha256(text.encode("utf-8", "replace")).hexdigest(),
        "calls_scanned": scanned,
        "calls_decoded": len(results),
        "decode_rejections": errors,
        "results": results,
    }
    if ast_body is not None:
        report["dispatch_probe"] = probe_dispatch(ast_body)
    return report


def fail(msg: str, code: int = 1) -> int:
    print(f"[luraph_v15_next_static] {msg}", file=sys.stderr)
    return code


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[1] == "--self-test":
        return self_test()
    if len(argv) != 3:
        return fail("用法: python tools/luraph_v15_next_static.py <輸入> <輸出>", 1)
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    if not (UP / "binary_strings.py").is_file() or not (UP / "dispatch.py").is_file():
        return fail("找不到 vendored 靜態模組", 1)
    if not src.is_file():
        return fail(f"輸入不存在: {src}", 1)
    if src.stat().st_size == 0:
        return fail("輸入為空檔", 1)
    if src.stat().st_size > MAX_INPUT:
        return fail("輸入超過大小上限", 1)
    if src == dst:
        return fail("輸入與輸出是同一路徑，拒絕覆寫", 1)
    raw = src.read_bytes()
    text = raw.decode("latin-1")
    ast_body = None
    if src.suffix.lower() == ".json":
        try:
            obj = json.loads(raw.decode("utf-8"))
            if isinstance(obj, dict) and isinstance(obj.get("ast"), list):
                ast_body = obj["ast"]
        except (ValueError, UnicodeDecodeError):
            return fail("JSON 輸入解析失敗", 3)
    report = analyze(text, ast_body)
    header = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
              "-- lift source: luraph_v15_next_static (vendored MIT caomod2077 static modules)\n"
              "-- no equivalence proof: 只做字面值 string.unpack 有界解碼／dispatch 可行性探測，"
              "沒有等價性證明，不是還原完成宣告。\n")
    dst.write_text(header + json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": report["status"], "calls_decoded": report["calls_decoded"],
                      "dispatch_probe": report.get("dispatch_probe")}, ensure_ascii=False))
    return 0


def self_test() -> int:
    # 有界 fmt="<I4" data=7 位元組 → 解出 1 個 uint32 + end_pos
    r = analyze('local x = string.unpack("<I4", "\\x01\\x00\\x00\\x00")')
    assert r["status"] == "PARTIALLY_RESOLVED" and r["unproven_lift"] is True
    assert r["calls_decoded"] == 1
    assert r["results"][0]["values"] == [1.0]
    assert r["results"][0]["end_pos"] == 5
    # 非字面值呼叫 fail-closed 跳過
    r2 = analyze('local x = string.unpack(fmt, data)')
    assert r2["calls_decoded"] == 0 and r2["calls_scanned"] == 0
    # 越界資料被有界解碼器拒絕
    r3 = analyze('local x = string.unpack("<I8", "ab")')
    assert r3["calls_decoded"] == 0 and r3["decode_rejections"]
    # dispatch 靜態探測：可特化形狀
    body = [
        {"type": "AstStatLocal", "vars": [{"location": "op@1"}],
         "values": [{"type": "AstExprIndexExpr", "expr": {"type": "AstExprLocal", "local": {"location": "t"}},
                     "index": {"type": "AstExprConstantNumber", "value": 1}}]},
        {"type": "AstStatIf", "condition": {"type": "AstExprBinary", "op": "CompareEq",
         "left": {"type": "AstExprLocal", "local": {"location": "op@1"}},
         "right": {"type": "AstExprConstantNumber", "value": 5}},
         "thenbody": {"type": "AstStatBlock", "body": []}},
    ]
    r4 = analyze("", body)
    assert r4["dispatch_probe"]["specializable"] is True
    # 已被寫入的 cell 不可特化
    body2 = body + [{"type": "AstStatAssign", "vars": [
        {"type": "AstExprLocal", "local": {"location": "op@1"}}],
        "values": [{"type": "AstExprConstantNumber", "value": 9}]}]
    r5 = analyze("", body2)
    assert r5["dispatch_probe"]["specializable"] is False
    print("SELF-TEST 5/5 OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

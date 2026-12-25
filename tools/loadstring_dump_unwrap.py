#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""loadstring_dump_unwrap.py — clean-room 獨立重寫（純標準函式庫，零執行輸入）。

吸收 loadstring-logger dump 靜態解包的方法思路，但實作、命名、詞法解碼器、
護欄與報告格式全部自撰，不複製任何無授權／上游原始碼，不執行 Lua/Luau。

現代 Luraph 家族的除錯／記錄器執行會把交給 loadstring() 的 VM chunk 以
轉義 Lua 字串字面量寫回一個薄包殼，例如：

    --[[ some-logger 3000 ... ]]
    local ok = pcall(function()
        local l = loadstring("return setmetatable({...")()
    end)

本工具把殼當純文字讀，找出 loadstring(<字面量>) 呼叫，按 Lua 詞法精確解碼
字面量，選出最大的 VM chunk 展平輸出。**不還原 Lua 語意、不解 VM、不執行**。

安全定位：
  * 靜態、不執行輸入，且無等價性證明；不進任何自動棒次列、detect 留空、
    不在 --static-only，只能 --order loadstring_dump_unwrap,... 手動點名。
  * 交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * fail-closed：空檔／同路徑／不存在／超限／非 logger dump，一律回非零、
    不寫半份檔、不改使用者原件。

用法：python tools/loadstring_dump_unwrap.py <輸入> <輸出>
      python tools/loadstring_dump_unwrap.py --self-test
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import sys

MAX_INPUT = 8 * 1024 * 1024
MAX_DECODED = 16 * 1024 * 1024
MAX_CALLS = 4096
MIN_VM_RATIO = 0.5

_CALL_RE = re.compile(r"\bloadstring\s*\(\s*")
_VM_HEAD_RE = re.compile(r"return\s+setmetatable\s*\(\s*\{")
_LONG_OPEN_RE = re.compile(r"\[(=*)\[")
_ESC_SIMPLE = {
    "n": "\n", "t": "\t", "r": "\r", "a": "\x07", "b": "\b",
    "f": "\f", "v": "\v", "\\": "\\", '"': '"', "'": "'", "\n": "\n",
}

STATUS = "PARTIALLY_RESOLVED"
SOURCE = "loadstring_dump_unwrap (clean-room 靜態解包，零執行輸入)"
NO_PROOF = ("只做 loadstring 字面值的靜態詞法解碼與最長 VM chunk 挑選；"
            "沒有等價性證明，不是還原完成宣告。")


def decode_lua_quoted(body: str) -> str:
    """解碼引號字面量的主體（不含外層引號），以 latin-1 保有位元組值。"""
    out = []
    i, n = 0, len(body)
    while i < n:
        c = body[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        i += 1
        if i >= n:
            raise ValueError("字串跳脫未閉合")
        e = body[i]
        if e in _ESC_SIMPLE:
            out.append(_ESC_SIMPLE[e])
            i += 1
        elif e == "\r":
            out.append("\n")
            i += 1
            if i < n and body[i] == "\n":
                i += 1
        elif e == "x":
            h = body[i + 1:i + 3]
            if not re.fullmatch(r"[0-9a-fA-F]{2}", h):
                raise ValueError("不合法 \\x 跳脫")
            out.append(chr(int(h, 16)))
            i += 3
        elif e == "z":
            i += 1
            while i < n and body[i].isspace():
                i += 1
        elif e == "u":
            m = re.match(r"\{([0-9a-fA-F]+)\}", body[i + 1:])
            if not m:
                raise ValueError("不合法 \\u 跳脫")
            cp = int(m.group(1), 16)
            if cp > 0x10FFFF:
                raise ValueError("\\u 碼點越界")
            out.append(chr(cp).encode("utf-8").decode("latin-1"))
            i += 1 + m.end()
        elif e in "0123456789":
            j = i
            while j < n and j < i + 3 and body[j] in "0123456789":
                j += 1
            v = int(body[i:j], 10)
            if v > 255:
                raise ValueError("十進位跳脫超出位元組範圍")
            out.append(chr(v))
            i = j
        else:
            raise ValueError(f"不認得的跳脫 \\{e}")
    return "".join(out)


def read_lua_literal(src: str, pos: int):
    """從 pos 讀一個 Lua 字串字面量，回傳 (值, 結束索引) 或 None。"""
    if pos >= len(src):
        return None
    q = src[pos]
    if q in ('"', "'"):
        i = pos + 1
        while i < len(src):
            c = src[i]
            if c == "\\":
                i += 2
                continue
            if c == q:
                return decode_lua_quoted(src[pos + 1:i]), i + 1
            if c == "\n":
                return None  # 未跳脫換行不是合法字面量
            i += 1
        return None
    if q == "[":
        m = _LONG_OPEN_RE.match(src, pos, pos + 64)
        if not m:
            return None
        eq = m.group(1)
        close = "]" + eq + "]"
        body_start = m.end()  # re.match(src, pos) 的 span 已是絕對索引
        end = src.find(close, body_start)
        if end < 0:
            return None
        val = src[body_start:end]
        if val.startswith("\r"):
            val = val[2:] if val[1:2] == "\n" else val[1:]
        elif val.startswith("\n"):
            val = val[1:]
        return val, end + len(close)
    return None


def collect_loadstring_payloads(source: str) -> list[str]:
    """依出現順序收集所有 loadstring(<字面量>) 的靜態解碼結果。"""
    found = []
    for m in _CALL_RE.finditer(source):
        if len(found) >= MAX_CALLS:
            break
        try:
            lit = read_lua_literal(source, m.end())
        except ValueError:
            lit = None
        if lit is not None and lit[0]:
            found.append(lit[0])
    return found


def unwrap_dump(source: str) -> dict | None:
    """若 source 是 logger dump，回傳封頂結果 dict；否則 None（交 caller fail-closed）。"""
    if not _CALL_RE.search(source[:65536]):
        return None
    payloads = collect_loadstring_payloads(source)
    if not payloads:
        return None
    vm = [p for p in payloads if _VM_HEAD_RE.match(p[:4096])]
    if not vm:
        return None
    total = sum(len(p) for p in vm)
    if total < len(source) * MIN_VM_RATIO:
        return None  # 真實腳本只是偶爾 loadstring 小字串，不替換
    vm.sort(key=len, reverse=True)
    best = vm[0]
    if len(best) > MAX_DECODED:
        return None
    return {
        "status": STATUS,
        "unproven_lift": True,
        "source": SOURCE,
        "no_equivalence_proof": NO_PROOF,
        "input_sha256": hashlib.sha256(source.encode("latin-1", "replace")).hexdigest(),
        "payloads": len(payloads),
        "vm_chunks": len(vm),
        "decoded_bytes": len(best),
        "decoded_sha256": hashlib.sha256(best.encode("latin-1", "replace")).hexdigest(),
        "note": (f"loadstring dump: {len(payloads)} 個字面量、{len(vm)} 個 VM chunk；"
                 f"取最長 {len(best)} B" +
                 (f"，忽略 {len(vm) - 1} 個較短 chunk" if len(vm) > 1 else "")),
        "_chunk": best,
    }


def fail(msg: str, code: int = 1) -> int:
    print(f"[loadstring_dump_unwrap] {msg}", file=sys.stderr)
    return code


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", nargs="?")
    ap.add_argument("output", nargs="?")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()
    if not args.input or not args.output:
        return fail("用法: python tools/loadstring_dump_unwrap.py <輸入> <輸出>", 1)
    src = pathlib.Path(args.input).resolve()
    dst = pathlib.Path(args.output).resolve()
    if not src.is_file():
        return fail(f"輸入不存在: {src}", 1)
    if src.stat().st_size == 0:
        return fail("輸入為空檔", 1)
    if src.stat().st_size > MAX_INPUT:
        return fail("輸入超過大小上限", 1)
    if src == dst:
        return fail("輸入與輸出同一路徑，拒絕覆寫", 1)
    text = src.read_bytes().decode("latin-1")
    res = unwrap_dump(text)
    if res is None:
        return fail("非 loadstring logger dump 或無有效 VM chunk，不輸出", 3)
    chunk = res.pop("_chunk")
    report = dst.with_name(dst.name + ".unwrap-report.json")
    dst.write_bytes(chunk.encode("latin-1"))
    report.write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": res["status"], "decoded_bytes": res["decoded_bytes"],
                      "decoded_sha256": res["decoded_sha256"]}, ensure_ascii=False))
    return 0


def self_test() -> int:
    assert decode_lua_quoted(r"a\n\065\x41\\\"z") == "a\nAA\\\"z"
    assert decode_lua_quoted(r"\z   " + "\n  x") == "x"
    chunk = "return setmetatable({[48]=type,y=[=[LPH#" + "abcdefghij" * 60 + "]=]},{}):m7(...);"
    esc = chunk.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    quoted = '--[[ logger ]]\nlocal ok = pcall(function()\n local l = loadstring("' + esc + '")()\nend)'
    r1 = unwrap_dump(quoted)
    assert r1 is not None and r1["_chunk"] == chunk
    long_br = "local l = loadstring([==[" + chunk + "]==])()"
    r2 = unwrap_dump(long_br)
    assert r2 is not None and r2["_chunk"] == chunk
    assert unwrap_dump("print(1)\n" * 50 + 'loadstring("return 1")()') is None
    assert unwrap_dump("return setmetatable({[48]=type},{})") is None
    print("SELF-TEST 5/5 OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

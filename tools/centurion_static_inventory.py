#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""centurion_static_inventory.py — clean-room 獨立重寫（純標準函式庫，零執行輸入）。

吸收 Centurion 家族「靜態盤點 + 可讀清單」的方法思路，但實作、命名、詞法器、
護欄與報告格式全部自撰，不複製任何無授權原始碼、不引入 bot 包的 vendor lexer、
不搬動態執行引擎。

功能（全程把輸入當位元組／文字讀，從不載入、求值、執行 Lua/Luau，不上網）：
  * 安全遍歷 .lua 檔案、目錄或 .zip（防路徑穿越／zip bomb／大小與數量上限）
  * SHA-256 去重分組、Centurion 版本橫幅辨識、詞法 token 與字串字面值統計
  * 反篡改／除錯 marker 命中計數、可讀 token 清單（長字串縮短，非可執行原始碼）

安全定位：
  * 清單僅供檢視，不是還原出的原始碼；編碼／打包載荷、VM 分派、執行期反篡改
    行為皆未解析，沒有等價性證明。不進任何自動棒次列、detect 留空、不在
    --static-only，只能 --order centurion_static_inventory,... 手動點名。
  * 交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * fail-closed：空輸入／超限／同路徑／非空的輸出目錄不覆寫／zip 路徑越界，
    一律回非零、不寫半份報告、不改使用者原件。

用法：python tools/centurion_static_inventory.py <輸入> <輸出目錄>
      python tools/centurion_static_inventory.py --self-test
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import pathlib
import re
import sys
import zipfile

MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_TOTAL_BYTES = 32 * 1024 * 1024
MAX_FILES = 512
MAX_LISTING_CHARS = 20000
MAX_STR_KEEP = 120

BANNER_RE = re.compile(r"Centurion\s+v?(\d+(?:\.\d+){0,2})", re.IGNORECASE)
MARKERS = ("Tamper", "checksum", "GetDebugId", "debugger",
           "hookfunction", "checkcaller", "getgc")
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_NUM = re.compile(r"(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)")


def tokenize(text: str):
    """自撰 Lua/Luau 詞法器：回傳 [(kind, value), ...]；kind ∈ name/str/num/sym。

    只做靜態詞法切分，不建 AST、不執行。遇到無法解析的字串／註解拋 ValueError。
    """
    out = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in " \t\r\n\f\v":
            i += 1
            continue
        if c == "-" and i + 1 < n and text[i + 1] == "-":
            # 長註解 --[=[ ... ]=] 或單行註解
            m = re.match(r"--\[(=*)\[", text[i:])
            if m:
                close = "]" + m.group(1) + "]"
                end = text.find(close, i + m.end())
                if end < 0:
                    raise ValueError("未閉合的長註解")
                i = end + len(close)
            else:
                nl = text.find("\n", i)
                i = n if nl < 0 else nl + 1
            continue
        if c in ("'", '"'):
            j = i + 1
            while j < n:
                d = text[j]
                if d == "\\":
                    j += 2
                    if j > n:
                        raise ValueError("字串跳脫未閉合")
                    continue
                if d == c:
                    # 保留字面值原文（含跳脫序列），貼近位元組保存語義
                    out.append(("str", text[i + 1:j]))
                    i = j + 1
                    break
                j += 1
            else:
                raise ValueError("字串未閉合")
            continue
        if c == "[":
            m = re.match(r"\[(=*)\[", text[i:])
            if m:
                close = "]" + m.group(1) + "]"
                end = text.find(close, i + m.end())
                if end < 0:
                    raise ValueError("長字串未閉合")
                body = text[i + m.end():end]
                if body.startswith("\n"):
                    body = body[1:]
                out.append(("str", body))
                i = end + len(close)
                continue
        m = _IDENT.match(text, i)
        if m:
            out.append(("name", m.group(0)))
            i = m.end()
            continue
        m = _NUM.match(text, i)
        if m:
            out.append(("num", m.group(0)))
            i = m.end()
            continue
        out.append(("sym", c))
        i += 1
    return out


def _safe_leaf(name: str) -> str:
    leaf = name.replace("\\", "/").split("/")[-1]
    leaf = re.sub(r"[^A-Za-z0-9._() -]", "_", leaf).strip(" .")
    return leaf or "sample.lua"


def _iter_inputs(source: pathlib.Path):
    """安全產生 (邏輯名稱, bytes)；zip  member 路徑正規化且不落地解壓。"""
    if source.is_dir():
        for path in sorted(source.rglob("*.lua")):
            if path.is_file():
                yield path.relative_to(source).as_posix(), path.read_bytes()
        return
    if not source.is_file():
        raise FileNotFoundError(str(source))
    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as zf:
            for info in zf.infolist():
                if info.is_dir() or not info.filename.lower().endswith(".lua"):
                    continue
                norm = info.filename.replace("\\", "/")
                if norm.startswith("/") or ".." in norm.split("/"):
                    raise ValueError(f"zip 路徑越界: {norm}")
                if info.file_size > MAX_FILE_BYTES:
                    raise ValueError(f"zip 成員過大: {norm}")
                yield norm, zf.read(info)
        return
    if source.suffix.lower() == ".lua":
        yield source.name, source.read_bytes()
        return
    raise ValueError("輸入須為 .lua 檔、目錄或 .zip")


def _one(name: str, raw: bytes):
    digest = hashlib.sha256(raw).hexdigest()
    text = raw.decode("latin-1")
    m = BANNER_RE.search(text[:8192])
    banner = m.group(0)[:240] if m else None
    version = m.group(1) if m else None
    row = {
        "name": name,
        "size": len(raw),
        "sha256": digest,
        "banner": banner,
        "version": version,
        "tokens": None,
        "string_literals": None,
        "largest_strings": [],
        "marker_hits": {},
        "listing": None,
        "listing_error": None,
    }
    try:
        toks = tokenize(text)
        strs = [v for k, v in toks if k == "str"]
        row["tokens"] = len(toks)
        row["string_literals"] = len(strs)
        row["largest_strings"] = [
            {"chars": len(v), "sha256": hashlib.sha256(v.encode("latin-1", "replace")).hexdigest()}
            for v in sorted(strs, key=len, reverse=True)[:5]
        ]
        hits = collections.Counter(v.lower() for k, v in toks if k == "name")
        for mk in MARKERS:
            if hits[mk.lower()]:
                row["marker_hits"][mk] = hits[mk.lower()]
        pieces = []
        total = 0
        for kind, value in toks:
            if kind == "str" and len(value) > MAX_STR_KEEP:
                piece = f'"<str len={len(value)} sha256={hashlib.sha256(value.encode("latin-1", "replace")).hexdigest()[:16]}>"'
            elif kind == "str":
                piece = json.dumps(value, ensure_ascii=True)
            else:
                piece = value
            total += len(piece) + 1
            if total > MAX_LISTING_CHARS:
                pieces.append("...<listing truncated>")
                break
            pieces.append(piece)
        row["_listing_text"] = " ".join(pieces)
    except (ValueError, UnicodeError) as exc:
        row["listing_error"] = f"{type(exc).__name__}: {exc}"
    return row


def collect(source: pathlib.Path):
    """只收集與校驗，全程不寫檔；回傳 (report, listings)。"""
    rows, hashes, used, listings = [], {}, set(), {}
    total_bytes = 0
    for name, raw in _iter_inputs(source):
        if not raw:
            raise ValueError(f"輸入含空檔: {name}")
        total_bytes += len(raw)
        if len(rows) >= MAX_FILES or total_bytes > MAX_TOTAL_BYTES:
            raise ValueError("輸入超過檔案數或總位元組上限")
        row = _one(name, raw)
        digest = row["sha256"]
        if digest in hashes:
            row["duplicate_of"] = hashes[digest]
        else:
            hashes[digest] = name
            leaf = _safe_leaf(name) + ".txt"
            if leaf in used:
                leaf = f"{pathlib.Path(leaf).stem}-{digest[:10]}.txt"
            used.add(leaf)
            row["listing"] = f"listings/{leaf}"
            listing_text = row.pop("_listing_text", None)
            if listing_text is not None:
                listings[leaf] = listing_text
        row.pop("_listing_text", None)
        rows.append(row)
    if not rows:
        raise ValueError("輸入沒有 .lua 檔案")
    all_v = collections.Counter(r["version"] or "unidentified" for r in rows)
    uniq_v = collections.Counter(r["version"] or "unidentified" for r in rows
                                 if "duplicate_of" not in r)
    report = {
        "status": "PARTIALLY_RESOLVED",
        "unproven_lift": True,
        "source": "centurion_static_inventory (clean-room 靜態盤點，零執行輸入)",
        "no_equivalence_proof": "清單僅供檢視，長字串縮短，不是可執行原始碼；編碼載荷、VM 分派與反篡改的行為未解析，沒有等價性證明。",
        "mode": "static-only; no sample execution",
        "files": len(rows),
        "unique_sha256": len(hashes),
        "versions_all_files": dict(sorted(all_v.items())),
        "versions_unique": dict(sorted(uniq_v.items())),
        "samples": rows,
    }
    return report, listings


def build_report(source: pathlib.Path, out: pathlib.Path):
    """先收集校驗，成功後才建立輸出目錄並一次寫齊，fail-closed 不留半份檔。"""
    report, listings = collect(source)
    out.mkdir(parents=True, exist_ok=True)
    (out / "listings").mkdir(exist_ok=True)
    for leaf, text in listings.items():
        (out / "listings" / leaf).write_text(text + "\n", encoding="utf-8")
    (out / "manifest.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", nargs="?", type=pathlib.Path)
    ap.add_argument("out", nargs="?", type=pathlib.Path)
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()
    if args.input is None or args.out is None:
        print("用法: python tools/centurion_static_inventory.py <輸入> <輸出目錄>", file=sys.stderr)
        return 1
    src = args.input.resolve()
    out = args.out.resolve()
    if not src.exists():
        print(f"輸入不存在: {src}", file=sys.stderr)
        return 1
    if src == out or (out.exists() and out.is_file()):
        print("輸出路徑無效或與輸入相同", file=sys.stderr)
        return 1
    if out.exists() and any(out.iterdir()):
        print("拒絕覆寫非空輸出目錄", file=sys.stderr)
        return 1
    try:
        report = build_report(src, out)
    except (ValueError, FileNotFoundError, zipfile.BadZipFile, OSError) as exc:
        print(f"fail-closed: {exc}", file=sys.stderr)
        return 3
    print(json.dumps({"status": report["status"], "files": report["files"],
                      "unique_sha256": report["unique_sha256"],
                      "versions_unique": report["versions_unique"]}, ensure_ascii=False))
    return 0


def self_test() -> int:
    a = ('-- Centurion v8.2.1\n'
         'local s = "' + "A" * 200 + '"\n'
         'local function Tamper() return hookfunction(checkcaller) end\n'
         'print(GetDebugId, checksum, getgc, debugger)\n')
    r = _one("case_a.lua", a.encode("latin-1"))
    assert r["version"] == "8.2.1" and r["banner"] == "Centurion v8.2.1"
    assert r["tokens"] > 10 and r["string_literals"] == 1
    assert r["largest_strings"][0]["chars"] == 200
    for mk in ("Tamper", "hookfunction", "checkcaller", "GetDebugId", "checksum", "getgc", "debugger"):
        assert r["marker_hits"].get(mk) == 1, mk
    # 長字串與註解解析
    toks = tokenize('--[=[ long ]=] local x = [==[ hi ]==] return "a\\nb"')
    assert [v for k, v in toks if k == "str"] == [" hi ", "a\\nb"]
    # 未閉合字串 fail-closed
    try:
        tokenize('local x = "unterminated')
        raise AssertionError("should reject")
    except ValueError:
        pass
    # 版本缺失
    r2 = _one("plain.lua", b"print('hello')")
    assert r2["version"] is None and r2["marker_hits"] == {}
    print("SELF-TEST 5/5 OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""[新工具 2026-10-18] 一個資料夾裡到底有哪些位元組碼、以及我們能對它做什麼。

This exists because the question was asked by hand this round and got a wrong answer: for a
year the tree's own readers called every current Luau dump "source", so a scan that trusted
them reported "no Luau bytecode on this machine". A folder-level inventory that asks the
dispatcher - the same detect_kind the delivery uses - cannot drift the way a second opinion
written by hand does.

Read-only: nothing here opens a file for execution. Each Luau chunk is named with the plan
`auto-decompile.py` would actually run for it (discover_tools + pick), the BCVersion read from
its first byte, and whether that version is inside the range the bundled decompiler declares
in its own --help (v3-9) or above it, where the dispatcher caps the lift.

Usage:
    python tools/luau_inventory.py <檔案或資料夾> [...] [--show N] [--all] [--json 輸出.json]
Exit codes: 0 scanned, 2 bad usage, 3 nothing readable at the paths given.
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "node_modules", "__pycache__", "output", "deob_output", "input_downloads"}

_spec = importlib.util.spec_from_file_location("luau_inventory_dispatcher", ROOT / "auto-decompile.py")
D = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(D)


def walk(target: Path):
    if target.is_file():
        yield target
        return
    if not target.is_dir():
        return
    for p in sorted(target.rglob("*")):
        if not p.is_file() or any(part in SKIP_DIRS for part in p.parts):
            continue
        if p.suffix.lower() in D.SCRIPT_EXT:
            yield p


def describe(path: Path, rel: Path):
    kind = D.detect_kind(path)
    if kind not in ("luau_bytecode", "lua_bytecode", "luajit_bytecode"):
        return None
    head = path.read_bytes()[:2]
    info = {
        "path": str(rel),
        "bytes": path.stat().st_size,
        "kind": kind,
        "header": head.hex(),
    }
    if kind == "luau_bytecode":
        version = D.luau_version(path)
        info["bcversion"] = version
        info["supported"] = version <= D.LUAU_V_RISKY - 1
        tools = D.pick(D.discover_tools(), "luau_bytecode", [])
        info["plan"] = [t.key for t in tools[:3]]
        info["cap"] = (f"BCVersion {version} 在聲明範圍之外，提升會在上頭封頂成部分還原"
                       if not info["supported"] else "")
    return info


def main(argv: list[str]) -> int:
    paths, show, as_json, everything = [], 1, None, False
    it = iter(argv)
    for a in it:
        if a == "--show":
            show = int(next(it))
        elif a == "--all":
            everything = True
        elif a == "--json":
            as_json = next(it)
        elif a.startswith("-"):
            print(__doc__)
            return 2
        else:
            paths.append(Path(a))
    if not paths:
        print("用法: python tools/luau_inventory.py <檔案或資料夾> [...] [--show N] [--all] [--json 檔]")
        return 2

    rows, scanned, unreadable = [], 0, 0
    for target in paths:
        if not target.exists():
            print(f"[!] 路徑不存在，跳過: {target}")
            continue
        for p in walk(target):
            scanned += 1
            try:
                row = describe(p, p.relative_to(target) if target.is_dir() else p)
            except OSError:
                unreadable += 1
                continue
            if row:
                rows.append(row)
    if scanned == 0:
        print("[X] 這些路徑裡一支讀不到的檔案都沒有（不存在或全是被跳過的目錄）。")
        return 3

    luau = [r for r in rows if r["kind"] == "luau_bytecode"]
    in_range = [r for r in luau if r["supported"]]
    above = [r for r in luau if not r["supported"]]
    print(f"[Luau 位元組碼體檢] 掃 {scanned} 支，其中位元組碼 {len(rows)} 支"
          f"（讀不起來 {unreadable} 支）")
    print(f"    Luau            : {len(luau)} 支  "
          f"（{D.LUAU_V_MIN}-{D.LUAU_V_RISKY - 1} 在隨附解譯器自己聲明的支持範圍內 {len(in_range)} 支；"
          f"{D.LUAU_V_RISKY} 以上 {len(above)} 支，提升會被封頂成部分還原）")
    print(f"    標準 Lua        : {sum(1 for r in rows if r['kind'] == 'lua_bytecode')} 支")
    print(f"    LuaJIT          : {sum(1 for r in rows if r['kind'] == 'luajit_bytecode')} 支")
    if not luau:
        print("    這批路徑裡沒有 Luau 位元組碼；如果你剛把 .luauc 拖進來，它可能真的是源碼，"
              "也可能這台機器的規則又看錯了一次 - 上面那三個計數都來自派發器自己的 detect_kind，"
              "所以這一行的可信度和交付時那行 [分析] 是同一份。")
    for r in (luau if everything else luau[:show]):
        print(f"\n  {r['path']}  ({r['bytes']:,} B)")
        print(f"    檔頭     : {r['header']} / BCVersion {r['bcversion']}")
        print(f"    支持範圍 : {'在 v3-9 內' if r['supported'] else r['cap']}")
        print(f"    派工計畫 : {' -> '.join(r['plan']) if r['plan'] else '這台機器上沒有任何位元組碼引擎'}")
    if as_json:
        Path(as_json).write_text(json.dumps({"scanned": scanned, "rows": rows}, ensure_ascii=False,
                                            indent=1), encoding="utf-8")
        print(f"\n    清單已寫入 {as_json}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

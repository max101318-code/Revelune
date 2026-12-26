#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只讀盤點交付 zip 的中央目錄，作為發布前後共用的硬閘。

設計來源是 `zip-inventory.md` 那套「讀中央目錄、不解壓、不執行、不校驗 CRC」的方法。
差別在於這裡盤點的是 Revelune 自己的交付包，所以它不只報數字，還要把數字變成閘門：

  - 單一根目錄、無目錄條目、無加密條目、無重複名稱；
  - 無絕對路徑、磁碟機前綴、反斜線或 `..` 跳脫；
  - 無 `_zipcheck` / `__pycache__` / `obj` / `_build` 等暫存殘值；
  - 無外部 2234 樣本語料的痕跡（根層 v14.x/v15.x 資料夾、`more_sources/`、
    `broskie_` 前綴、`.lua.lua`、`MANIFEST.csv`、巢狀 `.zip`）；
  - 無私人 VIP 條目混入開源包（`VIP私人工具/`、檔名含 `(VIP)`、
    `src/hookmode.js`、`runtime/hook_plugin.luau`、`runtime/rb_plugin.luau`）；
  - 體積上限與單檔上限（外部語料 1.18 GB 未壓縮，正常交付遠低於此）；
  - 必要的入口、清冊、稽核器與測試、圖形 exe 必須都在包裡。

這個工具**刻意不讀任何成員內容**：`ZipFile.infolist()` 之後就關檔。
「文字裡有沒有個人路徑」由 `verify_zip.py` / `pkg_leak_scan.py` 那兩道已存在的閘負責；
這裡只對「包裡有哪些條目、這些條目長什麼樣」下結論，職責不重疊。

用法：
  python tools/release_zip_audit.py --zip <交付.zip> [--json <報告.json>]
  python tools/release_zip_audit.py --self-test
"""
from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import zipfile

ROOT_NAME = "Deobfuscator-Luraph-V15-master"
MAX_UNCOMPRESSED = 800_000_000
MAX_SINGLE_FILE = 100_000_000
MAX_ENTRIES = 20_000

REQUIRED = (
    "README.md",
    "START.bat",
    "PUBLIC_MODE.bat",
    "auto-decompile.py",
    "deob.js",
    "engines.json",
    "SBOM.json",
    "SHA256SUMS.txt",
    "tools/make_sbom.py",
    "tools/release_zip_audit.py",
    "tests/test_release_zip_audit.py",
)
GUI_RE = re.compile(r"^Revelune-GUI-v[0-9.]+\.exe$", re.I)
VERSION_ROOT_RE = re.compile(r"^v\d+\.\d+$", re.I)
DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
BANNED_SEGMENTS = {
    "_build", "_downloaded", "_working", "_zipcheck", "__pycache__",
    ".pytest_cache", "deob_output", "external", "inbox", "input_downloads",
    "obj", "processed", "scratch",
}
# 私人 VIP 路的自改條目：只允許存在桌面 VIP 包，絕不可混入開源交付 zip。
PRIVATE_VIP_FILES = frozenset({
    "src/hookmode.js",
    "runtime/hook_plugin.luau",
    "runtime/rb_plugin.luau",
})
PRIVATE_VIP_SEGMENT = "VIP私人工具"


def _rel_name(name: str, root: str):
    """回傳 (相對路徑, 分段)；根目錄不符時回傳 (None, None)。"""
    parts = name.split("/")
    if len(parts) < 2 or parts[0] != root:
        return None, None
    rel = "/".join(parts[1:])
    return rel, parts[1:]


def audit_infos(infos, root: str = ROOT_NAME) -> dict:
    """對一群 ZipInfo 樣物件下結論；不碰成員內容。

    `infos` 只要具備 filename / file_size / compress_size / flag_bits / is_dir()
    即可，因此測試可以用合成物件覆蓋加密與超大檔那些 zipfile 不易直接寫出的形狀。
    """
    findings = []
    ext = collections.Counter()
    tops = set()
    names = []
    uncompressed = compressed = 0
    largest = (0, "")
    directories = encrypted = 0
    duplicate = 0
    traversal = 0
    temp_hits = 0
    nested_zip = 0
    corpus_hits = 0
    private_vip = 0
    oversized = 0
    gui = ""

    for info in infos:
        name = info.filename
        rel, parts = _rel_name(name, root)
        tops.add(name.split("/")[0])
        names.append(name)

        if "\\" in name or name.startswith("/") or DRIVE_RE.match(name) or any(p == ".." for p in parts or []):
            traversal += 1
        if info.is_dir():
            directories += 1
        if getattr(info, "flag_bits", 0) & 1:
            encrypted += 1

        size = int(getattr(info, "file_size", 0) or 0)
        uncompressed += size
        compressed += int(getattr(info, "compress_size", 0) or 0)
        if size > largest[0]:
            largest = (size, rel or name)
        if size > MAX_SINGLE_FILE:
            oversized += 1

        if rel is None:
            continue
        leaf = parts[-1] if parts else ""
        ext[pathlib.PurePosixPath(rel).suffix.lower() or "(none)"] += 1

        if BANNED_SEGMENTS.intersection(parts):
            temp_hits += 1
        if leaf.lower().endswith(".zip"):
            nested_zip += 1
        if (VERSION_ROOT_RE.match(parts[0]) if parts else False) \
                or "more_sources" in parts \
                or leaf.lower().startswith("broskie_") \
                or leaf.lower().endswith(".lua.lua") \
                or leaf.lower() in ("manifest.csv", "luraph_2234_samples.zip"):
            corpus_hits += 1
        if rel is not None and (rel in PRIVATE_VIP_FILES
                                or PRIVATE_VIP_SEGMENT in parts
                                or any("(VIP)" in p for p in parts)):
            private_vip += 1
        if GUI_RE.match(leaf):
            gui = rel

    counts = collections.Counter(names)
    duplicate = sum(n - 1 for n in counts.values() if n > 1)

    if len(tops) != 1 or root not in tops:
        findings.append(f"root: 預期單一根目錄 {root}，量到 {sorted(tops)}")
    if directories:
        findings.append(f"directory_entries: 交付包不應有目錄條目，量到 {directories}")
    if encrypted:
        findings.append(f"encrypted: 加密條目 {encrypted}")
    if traversal:
        findings.append(f"path_traversal: 絕對路徑／反斜線／.. 共 {traversal}")
    if duplicate:
        findings.append(f"duplicate_names: 重複條目 {duplicate}")
    if temp_hits:
        findings.append(f"temp_segments: 暫存路徑 {temp_hits}")
    if nested_zip:
        findings.append(f"nested_zip: 包中包 {nested_zip}")
    if corpus_hits:
        findings.append(f"external_corpus: 外部樣本語料痕跡 {corpus_hits}")
    if private_vip:
        findings.append(f"private_vip_leak: 私人 VIP 條目混入開源包 {private_vip}")
    if oversized:
        findings.append(f"oversized_entry: 單檔超過 {MAX_SINGLE_FILE:,} B 共 {oversized}")
    if uncompressed > MAX_UNCOMPRESSED:
        findings.append(f"uncompressed_limit: {uncompressed:,} B 超過 {MAX_UNCOMPRESSED:,} B")
    if len(names) > MAX_ENTRIES:
        findings.append(f"entry_limit: {len(names)} 條超過 {MAX_ENTRIES}")

    present = set(names)
    missing = sorted(f"{root}/{rel}" for rel in REQUIRED if f"{root}/{rel}" not in present)
    if missing:
        findings.append("required_entries: 缺 " + ", ".join(missing))
    if not gui:
        findings.append(f"gui_exe: 缺少 {root}/Revelune-GUI-v*.exe")

    checks = {
        "single_root": len(tops) == 1 and root in tops,
        "no_directory_entries": directories == 0,
        "no_encrypted": encrypted == 0,
        "no_traversal": traversal == 0,
        "no_duplicates": duplicate == 0,
        "no_temp_segments": temp_hits == 0,
        "no_nested_zip": nested_zip == 0,
        "no_external_corpus": corpus_hits == 0,
        "no_private_vip": private_vip == 0,
        "size_limits": oversized == 0 and uncompressed <= MAX_UNCOMPRESSED and len(names) <= MAX_ENTRIES,
        "required_entries": not missing,
        "gui_exe": bool(gui),
    }
    stats = {
        "entries": len(names),
        "files": len(names) - directories,
        "directories": directories,
        "encrypted": encrypted,
        "duplicates": duplicate,
        "uncompressed_bytes": uncompressed,
        "compressed_bytes": compressed,
        "largest_file_bytes": largest[0],
        "largest_file": largest[1],
        "extensions": dict(sorted(ext.items(), key=lambda kv: (-kv[1], kv[0]))),
        "gui_exe": gui,
        "temp_segments": temp_hits,
        "external_corpus_hits": corpus_hits,
        "private_vip_hits": private_vip,
    }
    return {"ok": not findings, "checks": checks, "stats": stats, "findings": findings}


def audit_zip(path: pathlib.Path, root: str = ROOT_NAME) -> dict:
    """只讀中央目錄：不呼叫 read()，不 extract()，不 testzip()。"""
    with zipfile.ZipFile(path) as zf:
        report = audit_infos(zf.infolist(), root=root)
    report["zip"] = path.name
    return report


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Revelune 交付 zip 只讀盤點閘")
    ap.add_argument("--zip", required=True, help="要盤點的 zip 路徑")
    ap.add_argument("--json", dest="json_out", help="可選：把報告寫成 JSON")
    ap.add_argument("--root", default=ROOT_NAME, help="預期的單一根目錄")
    args = ap.parse_args(argv)

    zp = pathlib.Path(args.zip)
    if not zp.is_file():
        print(f"RELEASE_ZIP_AUDIT FATAL zip 不存在: {zp.name}")
        return 2
    try:
        report = audit_zip(zp, root=args.root)
    except (OSError, zipfile.BadZipFile) as exc:
        print(f"RELEASE_ZIP_AUDIT FATAL 讀不到中央目錄: {type(exc).__name__}")
        return 2

    if args.json_out:
        out = pathlib.Path(args.json_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    s = report["stats"]
    verdict = "PASS" if report["ok"] else "FAIL"
    print(f"RELEASE_ZIP_AUDIT {verdict} zip={report['zip']} entries={s['entries']} "
          f"uncompressed={s['uncompressed_bytes']:,} compressed={s['compressed_bytes']:,} "
          f"gui={s['gui_exe'] or '-'}")
    print(f"  checks: " + " ".join(f"{k}={'1' if v else '0'}" for k, v in report["checks"].items()))
    for f in report["findings"]:
        print("  FAIL " + f)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

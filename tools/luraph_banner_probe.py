# -*- coding: utf-8 -*-
"""Luraph 橫幅視窗探針：只讀靜態盤點一份 Lua 語料，找出「自報版本卻沒被認出來」的檔。

背景（2026-12-20，230 份 v15 樣本實測）：Luraph 會把自己的版本橫幅寫在檔案裡，
但橫幅不一定在第 1 行 —— 14 份 v15 被 loader 前導（_G.SlugID 設定、FEMLOADER_CLEANUP、
ASCII 藝術橫幅）推到 byte 690..1184。舊的 500 byte 掃描窗因此把它們報成
「unknown obfuscator」。視窗現在一律讀 src/signatures.json 的
node_pipeline.luraph_header_window，本工具負責量測與回歸，不負責改 Detection。

誠實限制：
  * 只認橫幅文字本身；橫幅被刪掉的檔本工具一定找不到，那是另一個問題（shape detection）。
  * 只讀每檔前端；zip 用 ZipFile.open().read(n)，不解壓整包、不執行任何 Lua、不上網。
  * 這是「橫幅在哪」的量測，不是語義還原，也不是等價證明。

用法：
  python tools/luraph_banner_probe.py --zip <語料.zip> [--json <報告.json>] [--old-window 500]
  python tools/luraph_banner_probe.py --dir <語料目錄> [--json <報告.json>] [--assert-window]

  --assert-window  另用一個更大的 oracle 視窗重掃，若有橫幅落在正式視窗外就回非零。
                   給 CI 當閘；不寫任何檔案。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from collections import Counter
from pathlib import Path

TOOL_VERSION = "1.0"
ROOT = Path(__file__).resolve().parent.parent
TABLE = ROOT / "src" / "signatures.json"
FALLBACK_WINDOW = 2048

# 與 src/signatures.json 的 node_pipeline.luraph_header 同一個寫法；這里只量測不據以判定。
HEADER = re.compile(rb"This file was protected using Luraph Obfuscator v(\d+)(?:\.(\d+))?")
SUFFIXES = (".lua", ".luau")


def header_window() -> int:
    """視窗是 Detection 與本工具共用的單一數字；讀不到表時才用 fallback。"""
    try:
        data = json.loads(TABLE.read_text(encoding="utf-8"))
        return int(data["node_pipeline"]["luraph_header_window"])
    except (OSError, ValueError, KeyError, TypeError):
        return FALLBACK_WINDOW


def _iter_zip(path: Path, read_n: int):
    with zipfile.ZipFile(path) as zf:
        for info in zf.infolist():
            if info.is_dir() or not info.filename.lower().endswith(SUFFIXES):
                continue
            # 只讀前端；read(n) 會展開該檔開頭，但絕不解壓整包、不執行內容。
            with zf.open(info) as fh:
                head = fh.read(read_n)
            yield info.filename.replace("\\", "/"), head


def _iter_dir(path: Path, read_n: int):
    for p in sorted(path.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in SUFFIXES:
            continue
        try:
            rel = p.relative_to(path).as_posix()
            with p.open("rb") as fh:
                head = fh.read(read_n)
        except OSError:
            continue
        yield rel, head


def probe(path: Path, window: int | None = None, old_window: int | None = None,
          oracle: bool = False) -> dict:
    """只讀掃描；回傳可序列化的統計。path 必須是既有 zip 或目錄。"""
    if not path.exists():
        raise FileNotFoundError(str(path))
    if window is None:
        window = header_window()
    if window <= 0:
        raise ValueError("window must be positive")
    if old_window is not None and old_window <= 0:
        raise ValueError("old_window must be positive")

    read_n = max(window, old_window or 0, max(window * 4, 65536) if oracle else 0)
    items = _iter_zip(path, read_n) if path.is_file() else _iter_dir(path, read_n)
    hits: list[tuple[str, int, str]] = []
    total = 0
    for name, head in items:
        total += 1
        m = HEADER.search(head)
        if m:
            hits.append((name, m.start(), m.group(1).decode("ascii")))

    offsets = [o for _, o, _ in hits]
    versions = Counter(v for _, _, v in hits)
    return {
        "tool": "luraph_banner_probe",
        "tool_version": TOOL_VERSION,
        "source": path.name,
        "window": window,
        "read_bytes": read_n,
        "old_window": old_window,
        "total_files": total,
        "banner_found": len(hits),
        "banner_missing_in_read": total - len(hits),
        "banner_at_byte_0": sum(1 for o in offsets if o == 0),
        "banner_offset_min": min(offsets) if offsets else None,
        "banner_offset_max": max(offsets) if offsets else None,
        "banner_offset_over_500": sum(1 for o in offsets if o > 500),
        "beyond_window": sum(1 for o in offsets if o >= window),
        "beyond_window_names": [{"name": n, "offset": o, "version": v}
                                for n, o, v in hits if o >= window][:50],
        "beyond_old_window": (sum(1 for o in offsets if o >= old_window)
                              if old_window is not None else None),
        "missed_by_old": ([{"name": n, "offset": o, "version": v}
                           for n, o, v in hits if o >= old_window]
                          if old_window is not None else []),
        "versions": dict(sorted(versions.items())),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--zip", type=Path, help="只讀掃描這個 zip")
    ap.add_argument("--dir", type=Path, help="只讀掃描這個目錄（遞迴）")
    ap.add_argument("--window", type=int, default=None, help="覆蓋視窗（預設讀 signatures.json）")
    ap.add_argument("--old-window", type=int, default=None, help="同時量測舊視窗會漏掉幾檔")
    ap.add_argument("--json", type=Path, help="把報告寫到這裡（不寫時印到 stdout）")
    ap.add_argument("--assert-window", action="store_true", help="用 oracle 視窗抓視窗外的橫幅，有就回非零")
    args = ap.parse_args(argv)
    if bool(args.zip) == bool(args.dir):
        print("請剛好給 --zip 或 --dir 其中一個", file=sys.stderr)
        return 2

    src = args.zip or args.dir
    try:
        report = probe(src, args.window, args.old_window, oracle=args.assert_window)
    except (OSError, ValueError, zipfile.BadZipFile) as e:
        print(f"無法掃描：{e}", file=sys.stderr)
        return 2

    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.json:
        try:
            args.json.write_text(text + "\n", encoding="utf-8")
        except OSError as e:
            print(f"報告寫入失敗：{e}", file=sys.stderr)
            return 2
    else:
        print(text)

    if args.assert_window:
        return 1 if report["beyond_window"] else 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

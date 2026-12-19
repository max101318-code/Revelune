#!/usr/bin/env python3
"""Shell-free argument dispatcher for PUBLIC_MODE.bat.

The BAT used to collect flags and files with SHIFT, then rebuild one cmd command
line. Quoted values containing command metacharacters could be reinterpreted on
that second parse. Python receives argv directly and launches the dispatcher
with an argument list, so no path or flag value is ever parsed by a shell.
"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

BASE = Path(__file__).resolve().parent
DISPATCHER = BASE / "auto-decompile.py"
ONE_VALUE_FLAGS = {"--out", "--order", "--desktop-dir", "--interval"}


def split_args(argv: list[str]) -> tuple[list[str], list[str]]:
    """Match the public entry's documented argparse flag/file separation."""
    flags: list[str] = []
    files: list[str] = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--provision":
            flags.append(arg)
            i += 1
            while i < len(argv) and not argv[i].startswith("-"):
                flags.append(argv[i])
                i += 1
            continue
        if arg in ONE_VALUE_FLAGS:
            flags.append(arg)
            if i + 1 < len(argv):
                flags.append(argv[i + 1])
                i += 2
            else:
                i += 1
            continue
        if arg == "--watch":
            flags.append(arg)
            if i + 1 < len(argv) and not argv[i + 1].startswith("-"):
                flags.append(argv[i + 1])
                i += 2
            else:
                i += 1
            continue
        if arg.startswith("-"):
            flags.append(arg)
        else:
            files.append(arg)
        i += 1
    return flags, files


def output_dir(flags: list[str]) -> Path:
    out = BASE / "output"
    for i, arg in enumerate(flags):
        if arg == "--out" and i + 1 < len(flags):
            out = Path(flags[i + 1])
        elif arg.startswith("--out="):
            out = Path(arg[len("--out="):])
    # The child dispatcher runs with cwd=BASE, so a relative --out is rooted
    # there. Opening the caller's cwd would point at a different directory.
    return out if out.is_absolute() else BASE / out


def open_output(folder: Path) -> None:
    if os.environ.get("DEOB_NO_OPEN_OUTPUT"):
        return
    try:
        if os.name == "nt" and folder.is_dir():
            os.startfile(str(folder))  # noqa: S606 - Windows shell association, fixed folder
        elif folder.is_dir():
            subprocess.Popen(["explorer", str(folder)], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
    except OSError:
        pass


def main(argv: list[str] | None = None) -> int:
    flags, files = split_args(list(sys.argv[1:] if argv is None else argv))
    runs = files if files else [[]]
    rc = 0
    for index, item in enumerate(runs, 1):
        command = [sys.executable, str(DISPATCHER)]
        if item:
            if len(runs) > 1:
                print(f"\n{'=' * 60}\n[{index}] {item}\n{'=' * 60}", flush=True)
            command.append(item)
        command.extend(flags)
        try:
            got = subprocess.run(command, cwd=str(BASE), env=os.environ.copy()).returncode
        except OSError as exc:
            print(f"[X] 無法啟動派工器：{exc}", file=sys.stderr)
            got = 2
        if got and not rc:
            rc = got
    print()
    if rc:
        print(f"[X] 處理結束（代碼 {rc}）；不代表完整還原。請查看上方錯誤與結果檔開頭的狀態。")
    else:
        print("[OK] 處理結束（代碼 0）不代表完整還原；請開啟結果檔，看最前面的狀態。")
    out = output_dir(flags)
    print(f"      本模式不複製到桌面。結果資料夾：{out}")
    open_output(out)
    if not os.environ.get("DEOB_NO_PAUSE") and sys.stdin.isatty():
        try:
            input("按 Enter 關閉...")
        except (EOFError, KeyboardInterrupt):
            pass
    return rc


if __name__ == "__main__":
    raise SystemExit(main())

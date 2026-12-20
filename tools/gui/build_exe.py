#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 Revelune GUI 打包成單一圖形介面 .exe（PyInstaller onefile）。

exe 內含：
  - pywebview + pythonnet（WebView2 圖形視窗）
  - node.exe（隨附，不依賴系統）
  - 可攜 Python（Windows embeddable，跑 devirt_bridge.py 深度還原）
  - Revelune 精簡核心（deob.js + src/ + core/ + bin/luau-ast + 設定與說明）
    含 bin/luau-ast.exe，讓解析閘門在離線也能跑，不需另外抓取工具。

引擎選擇（執行時）：
  - 偵測到桌面 Revelune-*.zip：首次解壓到 %LOCALAPPDATA%/ReveluneGUI/core_cache/，
    之後指向該完整包（含 301MB decompiler-tools），用內嵌 node + 可攜 Python 跑深度還原。
  - 找不到 zip：退回內嵌精簡核心，只做靜態清理。

打包前需先準備隔離 venv 並安裝依賴：
  python -m venv tools/gui/_venv
  tools/gui/_venv/Scripts/python.exe -m pip install pywebview pyinstaller

用法：
  tools/gui/_venv/Scripts/python.exe tools/gui/build_exe.py
  tools/gui/_venv/Scripts/python.exe tools/gui/build_exe.py --node <path-to-node.exe>
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent


def desktop_dir() -> Path:
    """使用者真正看到的桌面（可能是 OneDrive 重定向），不是 USERPROFILE\\Desktop。

    Windows shell 的 Desktop 資料夾在 OneDrive 啟用時會重定向；直接拼 USERPROFILE\\Desktop
    會把 exe 放到一個使用者看不到的目錄。用 SHGetFolderPath(CSIDL_DESKTOPDIRECTORY) 問 shell。
    """
    if os.name == "nt":
        try:
            import ctypes
            import ctypes.wintypes as wt

            buf = ctypes.create_unicode_buffer(wt.MAX_PATH)
            # CSIDL_DESKTOPDIRECTORY = 0x10；SHGetFolderPathW 回 0 (S_OK) 成功
            if ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, buf) == 0:
                p = Path(buf.value)
                if p.is_dir():
                    return p
        except Exception:
            pass
    return Path(os.environ.get("USERPROFILE", str(Path.home()))) / "Desktop"


OUT_DIR = desktop_dir()


def find_node(explicit: str | None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.exists():
            return p
        raise SystemExit(f"--node 不存在：{p}")
    # 商業即用：優先用目前執行的 node。
    from shutil import which

    w = which("node")
    if w:
        p = Path(w)
        if p.name.lower() == "node":
            # Windows 上 which 可能回 node（無副檔名），改找同目錄 node.exe
            exe = p.with_suffix(".exe")
            if exe.exists():
                return exe
        return p
    raise SystemExit("找不到 node.exe，請用 --node 指定")


def find_python(explicit: str | None) -> Path:
    """找可攜 Python（Windows embeddable）：深度還原要它跑 devirt_bridge.py。"""
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    env = os.environ.get("REVELUNE_PYTHON")
    if env:
        candidates.append(Path(env))
    scratch = REPO.parent.parent / "workspace" / "scratch"  # 開發環境的 W
    candidates.append(scratch / "_py_dl" / "py312" / "python.exe")
    home = Path(os.environ.get("USERPROFILE", str(Path.home())))
    candidates.append(home / "OneDrive" / "Desktop" / "2026-10-02" / "workspace" / "scratch" / "_py_dl" / "py312" / "python.exe")
    for p in candidates:
        if p.exists():
            return p
    raise SystemExit("找不到可攜 Python，請用 --python 指定 python.exe（Windows embeddable）")


def core_specs():
    """要放進 revelune_core/ 的 (來源, 目的子路徑) 清單。只含執行需要，排除
    tests / research / scratch / output / 大量 decompiler-tools 二進位。"""
    files = [
        "deob.js", "deobx.js", "auto_tool_launcher.js", "auto-decompile.py",
        "public_mode.py", "engines.json", "config.example.json", "provision.json",
        "package.json", "README.md", "README_ENGINES.md", "ONE_CLICK_README.md",
        "TECHNICAL.md", "THIRD_PARTY_LICENSES.md", "LICENSE",
    ]
    dirs = ["src", "core", "config", "assets", "Documentation", "bin"]
    items = []
    for f in files:
        src = REPO / f
        if src.exists():
            items.append((src, f))
    for d in dirs:
        src = REPO / d
        if src.exists():
            items.append((src, d))
    # v1.1 安全體檢：內嵌精簡核心也要能靜態掃描，獨帶這支純標準庫工具。
    audit = REPO / "tools" / "lua_threat_audit.py"
    if audit.exists():
        items.append((audit, "tools/lua_threat_audit.py"))
    return items


def stage_core(staging: Path, node: Path, python: Path):
    core = staging / "revelune_core"
    core.mkdir(parents=True, exist_ok=True)
    for src, rel in core_specs():
        dst = core / rel
        if src.is_dir():
            shutil.copytree(src, dst, dirs_exist_ok=True,
                            ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.log"))
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)  # rel 可能含 tools/ 子路徑
            shutil.copy2(src, dst)
    # node.exe 放到核心根，revelune_gui.find_node() 會先找這裡
    shutil.copy2(node, core / "node.exe")
    # 可攜 Python 整棵放到 core/python/，revelune_gui.find_python() 會先找
    # python/python.exe；設定PYTHON_BIN 指向它跑 devirt_bridge.py。
    pydst = core / "python"
    if pydst.exists():
        shutil.rmtree(pydst)
    shutil.copytree(python.parent, pydst)
    return core


def build(explicit_node: str | None, explicit_python: str | None, exe_name: str, onefile: bool):
    node = find_node(explicit_node)
    python = find_python(explicit_python)
    print(f"[build] node={node}  python={python}", flush=True)
    if sys.prefix == sys.base_prefix:
        raise SystemExit("請在隔離 venv 內執行（見檔頭說明），避免污染系統 Python")

    work = REPO / "tools" / "gui" / "_build"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    staging = work / "stage"
    staging.mkdir()

    revelune_gui = HERE / "revelune_gui.py"
    shutil.copy2(revelune_gui, staging / "revelune_gui.py")
    core = stage_core(staging, node, python)

    spec_args = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean",
        "--name", exe_name,
        "--icon", str(REPO / "assets" / "icon.ico"),
    ]
    if onefile:
        spec_args.append("--onefile")
    else:
        spec_args.append("--onedir")
    # 視窗程式：不要附帶 cmd console
    spec_args.append("--windowed")
    # 資料：整個 revelune_core 打進包，展開到 _MEIPASS/revelune_core
    sep = ";" if os.name == "nt" else ":"
    spec_args += ["--add-data", f"{core}{sep}revelune_core"]
    # pythonnet / clr 需要
    spec_args += ["--hidden-import", "clr", "--hidden-import", "pythonnet"]
    spec_args.append(str(staging / "revelune_gui.py"))

    print("[build] " + " ".join(spec_args), flush=True)
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    r = subprocess.run(spec_args, cwd=str(work), env=env)
    if r.returncode != 0:
        raise SystemExit(f"PyInstaller 失敗，rc={r.returncode}")

    built = work / "dist" / (exe_name + (".exe" if os.name == "nt" else ""))
    if not built.exists():
        raise SystemExit(f"找不到打包產物：{built}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    final = OUT_DIR / (exe_name + ".exe")
    shutil.copy2(built, final)
    print(f"[done] {final}  ({final.stat().st_size:,} bytes)")
    print("[note] 首次啟動會解壓核心到暫存資料夾，可能需要幾秒。")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--node", default=None, help="node.exe 路徑（預設用系統 node）")
    ap.add_argument("--python", default=None, help="可攜 Python 路徑（Windows embeddable python.exe）")
    ap.add_argument("--name", default="Revelune-GUI", help="exe 名稱（不含副檔名）")
    ap.add_argument("--onedir", action="store_true", help="用 onefolder 而非 onefile")
    args = ap.parse_args()
    build(args.node, args.python, args.name, onefile=not args.onedir)


if __name__ == "__main__":
    main()

#!/bin/sh
# POSIX (Linux/macOS) entry point for the same dispatcher auto-decompile.bat runs on
# Windows. The .bat cannot execute here, and the tool's own exit codes (0 done, 1 failed,
# 2 usage, 3 partially restored) are what a caller checks, so they pass straight through.
#
#   ./auto-decompile.sh protected.lua          one file
#   ./auto-decompile.sh folder/                whole folder, batch
#   DEOB_ORDER=ljd,unluac ./auto-decompile.sh x.lua    tool order of your own
set -u

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
py=""
for cand in python3 python; do
  # the candidate has to actually start: Windows ships `python3` as a store stub that
  # prints nothing and exits 49, which would look like our tool being broken.
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys' >/dev/null 2>&1; then
    py=$cand; break
  fi
done
if [ -z "$py" ]; then
  echo "[X] 找不到 python3（此工具的反虛擬化層是 Python 寫的，需要先裝 Python 3）" >&2
  exit 2
fi

if [ "$#" -eq 0 ]; then
  echo "用法: $0 <檔案|資料夾|https://連結> [--all] [--dry-run] [--list] [--watch] [--order a,b,c]"
  echo "      （Windows 用戶請用 auto-decompile.bat 或 START.bat）"
  exit 2
fi

# bin/luau and bin/luau-ast ship as Windows binaries: on Linux/macOS build them once with
# python3 decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/bin/build_luau.py
cd "$here" || exit 2
"$py" auto-decompile.py "$@"

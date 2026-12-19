#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Peel-Lua 的我們這一側外層（Python 純標準函式庫）。

上游在 decompiler-tools/2-deobfuscators/PeelLua，來源、SHA、授權與
「上游零改動」的宣告在該資料夾 SOURCE.txt，我們額外做的事在 PATCHES.md。

上游會在 Lua WebAssembly 沙盒裡**執行**輸入並攔截 load/loadstring 各層；
沙盒由 Node 的 --permission 子行程擋掉檔案寫入、網路、os.execute 與
io.popen。它不是靜態解析器，所以本樹把它設成 opt-in，不進任何預設棒次，
--static-only / PUBLIC_MODE 下也不會被自動叫到。

外層只做上游沒做的四件事：
  1. 啟動前清掉宿主注入的 NODE_OPTIONS（它會讓 --permission 子行程讀到
    允許範圍外的 shim 檔而 rc=1；實測數字在 SOURCE.txt）。
  2. 交回的檔加一段與本樹其他提升器同形狀的部分還原狀態頭。
  3. 拒絕合約：引擎非零、空白、與輸入逐位元組相同、或過不了解析閘門時
    不寫 <output> 並非零結束。
  4. 把本機絕對路徑換掉，避免個人路徑進交付。

用法: python tools/peel_lift.py <輸入檔案> <輸出檔案>
結束碼: 0 成功交付；2 用法錯誤或環境不足；3 引擎拒絕/無有效還原（不寫 output）。
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PEEL = ROOT / "decompiler-tools" / "2-deobfuscators" / "PeelLua"
CLI = PEEL / "bin" / "peel-lua.js"

STATUS = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
ABS_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home)/)[^\r\n\"']*")


def fail(msg: str, code: int = 3) -> int:
    print(f"[peel_lua] {msg}", file=sys.stderr)
    return code


def find_runtime() -> Path | None:
    for name in ("node", "node.exe"):
        p = shutil.which(name)
        if p:
            return Path(p)
    return None


def parse_gate(path: Path) -> tuple[bool, str]:
    """只編譯、不執行。優先樹內 Luau，其次隨附 Lua 5.1，最後 PATH 上的 lua。"""
    candidates = [ROOT / "bin" / ("luau-ast.exe" if os.name == "nt" else "luau-ast"),
                  ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" /
                  ("lua.exe" if os.name == "nt" else "lua")]
    exe = next((p for p in candidates if p.is_file()), None)
    if exe is None:
        found = shutil.which("lua")
        exe = Path(found) if found else None
    if exe is None:
        return True, "no parser available (gate skipped)"
    try:
        if exe.name.lower().startswith("luau"):
            # luau-ast 只解析、不執行；luau.exe 本身會執行程式，所以這裡絕不選它。
            args = [str(exe), str(path)]
        else:
            args = [str(exe), "-e", "assert(loadfile(arg[1]))", str(path)]
        r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as ex:
        return False, f"parser {exe.name}: {type(ex).__name__}"
    if r.returncode != 0:
        return False, (r.stderr or r.stdout).decode("utf-8", "replace").strip()[-240:]
    return True, f"{exe.name} rc=0"


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    src, out = Path(argv[1]), Path(argv[2])
    if not src.is_file():
        return fail(f"輸入檔不存在: {src}")
    if not CLI.is_file():
        return fail(f"上游 CLI 不存在: {CLI}")
    node = find_runtime()
    if node is None:
        return fail("找不到 Node.js（Peel-Lua 需要 Node 18 以上）")

    raw = src.read_bytes()
    env = dict(os.environ)
    # 只清這個行程的環境，不改系統、不改 PATH。
    env.pop("NODE_OPTIONS", None)
    with tempfile.TemporaryDirectory(prefix="peel_lua_") as td:
        staged = Path(td) / "peel_output.lua"
        argv_run = [str(node), str(CLI), str(src), "-o", str(staged), "--lang", "en"]
        try:
            r = subprocess.run(argv_run, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               cwd=str(PEEL), timeout=300, env=env)
        except subprocess.TimeoutExpired:
            return fail("引擎超過 300 秒，不交檔")
        if r.returncode != 0:
            err = (r.stderr or r.stdout).decode("utf-8", "replace").strip().splitlines()
            return fail("引擎非零結束 rc=" + str(r.returncode) +
                        ("：" + err[-1][:160] if err else ""))
        if not staged.is_file():
            return fail("引擎回報成功但沒有交檔，不交檔")
        body = staged.read_bytes()

    if not body.strip():
        return fail("引擎交回空白，不交檔")
    if body.rstrip(b"\r\n") == raw.rstrip(b"\r\n"):
        return fail("引擎交回與輸入相同，不算還原，不交檔")

    text = body.decode("utf-8", errors="replace")
    if ABS_PATH.search(text):
        text = ABS_PATH.sub("<去除本機絕對路徑>", text)

    # 解析閘門用原始交回檔，不用加完頭的檔（狀態頭是註解，兩者都該過）。
    with tempfile.TemporaryDirectory(prefix="peel_gate_") as td:
        probe = Path(td) / "gate.lua"
        probe.write_bytes(body)
        ok, why = parse_gate(probe)
    if not ok:
        return fail(f"引擎交回過不了解析閘門，不交檔（{why}）")

    header = "\n".join([
        STATUS,
        "-- 提升來源: Peel-Lua（vendored decompiler-tools/2-deobfuscators/PeelLua，"
        "MIT，commit 5f1b6403e4b8e181f22a333608d6dd06d7aab6b1）",
        "-- 它在隔離的 Lua WebAssembly 沙盒裡執行輸入、攔截 load/loadstring 各層，"
        "並阻止檔案寫入、網路與 os.execute/io.popen；不是靜態解析器。",
        f"-- 輸入 {len(raw):,} B → 引擎交回 {len(body):,} B；解析閘門 {why}。",
        "-- 狀態封頂的原因: 引擎的 verified 只證明每一步沒有改變可觀察行為，"
        "證明不了還原出來的語句等於原程式；所以這裡是部分還原。",
    ]) + "\n"

    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(out.suffix + ".peel.tmp")
        tmp.write_text(header + text, encoding="utf-8", newline="\n")
        os.replace(tmp, out)
    except OSError as ex:
        return fail(f"寫入 output 失敗: {ex}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""UnPromised 靜態 deobfuscator 的我們這一側外層（Python 純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/UnPromisedDeobfuscator（hutaoshusband/UnPromised，
MIT，釘選 commit 332b23be，逐位元組副本與出處在同資料夾 SOURCE.txt）。它把
WeAreDevs / Prometheus 混淆過的 Lua 5.1 / Luau 原始碼解析成 AST，跑一條不動點管線
（折疊、常數陣列、控制流、字串解密、VM 提升）還原可讀原始碼；**它不執行輸入**。

這個外層只做三件上游沒做的事：
  1. 用本樹隨附的 Lua 5.1 直譯器跑上游 cli.lua，並在起手把 os.execute / io.popen 設成 nil。
     上游 src/pipeline/deobf.lua 每一道 pass 都會 pcall(os.execute, ...) 讓機器「嗶」一聲，
     那是對主機的副作用、不是還原的一部分；關掉它輸出逐位元組不變（SOURCE.txt 有實測 md5）。
  2. 上游交回的檔不含狀態行，也證明不了它沒漏語句；外層在檔頭加一列與本樹其他靜態提升器
     同形狀的 `-- Devirtualization status: PARTIALLY_RESOLVED ...`，把這個封頂講清楚。
  3. 拒絕合約：引擎非零結束、交回空白、或交回與輸入逐位元組相同時，一律不寫 <output>、
     非零結束 —— 免得一個「什麼都沒做」的殼戴著這一步的名字回到管線裡。

它不上網、不執行輸入、不用 os.execute / io.popen（外層本身），PUBLIC_MODE／--static-only 下可用。

用法: python tools/unpromised_lift.py <輸入檔案> <輸出檔案>
結束碼: 0 成功交付；2 用法錯誤；3 引擎拒絕/無有效還原（不寫 output）。
"""
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "UnPromisedDeobfuscator"
CLI = UP / "src" / "cli.lua"
# 我們這一側的 AST 後處理：不碰上游紅線（decompiler-tools 內的位元組保持原樣）。
POSTFIX = HERE / "unpromised_postfix.lua"
LUA_BUNDLED = ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" / (
    "lua.exe" if os.name == "nt" else "lua")

STATUS = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
# 上游可能把它的 AdBlock / Discord 連結寫進註解；交付檔不得帶個人絕對路徑。
ABS_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home)/)[^\r\n\"']*")


def fail(msg: str, code: int = 3) -> int:
    print(f"[unpromised] {msg}", file=sys.stderr)
    return code


def find_lua() -> Path | None:
    if LUA_BUNDLED.is_file():
        return LUA_BUNDLED
    for name in ("lua", "lua5.1", "luajit"):
        import shutil
        p = shutil.which(name)
        if p:
            return Path(p)
    return None


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    src, out = Path(argv[1]), Path(argv[2])
    if not src.is_file():
        return fail(f"輸入檔不存在: {src}")
    if not CLI.is_file():
        return fail(f"上游 cli.lua 不存在: {CLI}")
    lua = find_lua()
    if lua is None:
        return fail("找不到 Lua 5.1 直譯器（隨附 lua.exe 與 PATH 上的 lua/luajit 都沒有）")

    raw = src.read_bytes()
    # 上游 CLI 的輸出走 stdout（不給第二個位置參數），我們自己決定 output 落在哪裡。
    # -e 前導把兩個會碰主機的全域關掉；這不改任何上游檔案。
    prelude = "os.execute=nil;io.popen=nil"
    argv_run = [str(lua), "-e", prelude, str(CLI), "-"]
    env = dict(os.environ)
    # 上游 README 的 beep 也認 LUAU；關掉相關環境變數，防止它改走別條捷徑。
    env.pop("BEEP", None)
    try:
        r = subprocess.run(argv_run, input=raw, stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, cwd=str(UP), timeout=300, env=env)
    except subprocess.TimeoutExpired:
        return fail("引擎超過 300 秒，不交檔")
    if r.returncode != 0:
        err = r.stderr.decode("utf-8", errors="replace").strip().splitlines()
        return fail("引擎非零結束 rc=" + str(r.returncode) +
                    ("：" + err[-1][:160] if err else ""))

    body = r.stdout
    if not body.strip():
        return fail("引擎交回空白，不交檔")

    # 我們這一側的 AST 後處理：上游 decompiler-tools 保持上游位元組，
    # 修正 gsub 尾回傳多值外洩與 while 尾端 function-exit return 吞掉迴圈。
    if not POSTFIX.is_file():
        return fail(f"後處理腳本不存在: {POSTFIX}")
    import tempfile
    with tempfile.TemporaryDirectory(prefix="unpromised-postfix-") as td:
        pin, pout = Path(td) / "in.lua", Path(td) / "out.lua"
        pin.write_bytes(body)
        try:
            pr = subprocess.run([str(lua), "-e", prelude, str(POSTFIX), str(pin), str(pout)],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                cwd=str(UP), timeout=120, env=env)
        except subprocess.TimeoutExpired:
            return fail("後處理超過 120 秒，不交檔")
        if pr.returncode != 0 or not pout.is_file() or not pout.read_bytes().strip():
            err = pr.stderr.decode("utf-8", errors="replace").strip().splitlines()
            return fail("後處理失敗 rc=" + str(pr.returncode) +
                        ("：" + err[-1][:160] if err else ""))
        body = pout.read_bytes()

    # 還原後和輸入逐位元組相同的話，這一步等於沒做，不讓它冒充提升。
    if body.rstrip(b"\r\n") == raw.rstrip(b"\r\n"):
        return fail("引擎交回與輸入相同，不算還原，不交檔")

    text = body.decode("utf-8", errors="replace")
    if ABS_PATH.search(text):
        text = ABS_PATH.sub("<去除本機絕對路徑>", text)

    header = "\n".join([
        STATUS,
        "-- 提升來源: UnPromised 靜態 deobfuscator（vendored decompiler-tools/2-deobfuscators/"
        "UnPromisedDeobfuscator，MIT，commit 332b23be；hutaoshusband/UnPromised）",
        "-- 對 WeAreDevs / Prometheus 混淆的 Lua 5.1 / Luau 做 AST 折疊、常數陣列、"
        "控制流與 VM 靜態提升；全程不執行輸入、不上網。",
        f"-- 輸入 {len(raw):,} B → 引擎交回 {len(body):,} B。",
        "-- 狀態封頂的原因: 這是靜態提升，引擎自己的 AST 證明不了它沒有漏掉語句"
        "（沒有等價性證明器）。所以這裡是部分還原，不是你的程式全部回來了；"
        "它漏掉的語句不會出現在這裡，也不會被後續步驟補回來。",
    ]) + "\n"

    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        # 原子替換：失敗時不留下半份檔，也不碰任何既有檔。
        tmp = out.with_suffix(out.suffix + ".unpromised.tmp")
        tmp.write_text(header + text, encoding="utf-8", newline="\n")
        os.replace(tmp, out)
    except OSError as ex:
        return fail(f"寫入 output 失敗: {ex}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

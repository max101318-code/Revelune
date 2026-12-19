# -*- coding: utf-8 -*-
"""RustyLuaDec Lua 5.4 位元組碼結構報表器（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/1-bytecode-decompilers/RustyLuaDec/_upstream/ 裡的
dondish/RustyLuaDec（Rust、MIT，HEAD cf47558d…，codeload sha256 84df6bea…，
逐位元組宣告見該夾 SOURCE.txt）。它是**純靜態**的 Lua 5.4 位元組碼解析器：
把位元組碼讀成檔頭＋遞迴 proto 樹（常數池、u32 指令流、上值、子原型、除錯資訊），
**不執行輸入、不上網**。上游自己的 main.rs 只會用 include_bytes! 印內建答案卡的
檔頭，不能處理任意檔，所以我們自己寫了 Rust CLI（wrapper/，上游零改動）來讀任意
輸入並把所有 proto 結構瀉出成可讀報表，release 二進位隨包出貨。

它交出的是**結構／反組譯報表**（檔頭、常數、解碼過的指令、proto 樹），不是可執行
的原始碼，也不是完整的反編譯器：它不重建語句、區域變數名或控制流。因此它一律
封頂 PARTIALLY_RESOLVED（unproven_lift），永不蓋 FULLY_RESOLVED，且是 opt-in
（要 --order rusty_lua_dec），不在任何預設棒次列。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者原件）：
  * 找不到二進位／不是 Windows（結尾碼 1）；
  * 輸入不是官方 Lua 5.4 位元組碼（magic 不符，結尾碼 3）；
  * 二進位拒收或逾時（結尾碼 3／2）；
  * 輸入與輸出是同一路徑（結尾碼 1，絕不覆蓋使用者原件）。

用法：python tools/rusty_lua_dec_report.py <輸入> <輸出>
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "RustyLuaDec"
EXE = UP / "bin" / ("rusty_lua_dec_cli" + (".exe" if os.name == "nt" else ""))

# 官方 Lua 5.4 位元組碼：1B 'Lua' 0x54 (版本位元組 = 5*16+4)。
LUA54_MAGIC = b"\x1bLuaT"

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: rusty_lua_dec (dondish/RustyLuaDec, 靜態 Lua 5.4 位元組碼結構讀者)\n"
HEADER_C += "-- 這是位元組碼結構／反組譯報表，不是可執行原始碼，也不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: rusty_lua_dec (dondish/RustyLuaDec, static Lua 5.4 bytecode structure reader)\n"
HEADER_E += "-- this is a structure/disassembly report, not executable source, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[rusty_lua_dec] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/rusty_lua_dec_report.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if not EXE.is_file():
        return fail(f"這棵樹沒有 rusty_lua_dec_cli 二進位（{EXE.name}）-> 不交檔")
    data = src.read_bytes()
    if not data.startswith(LUA54_MAGIC):
        return fail(f"輸入不是官方 Lua 5.4 位元組碼（magic {data[:4]!r}）-> 不交檔", 3)

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    with tempfile.TemporaryDirectory(prefix="rusty_lua_dec_") as td:
        raw = pathlib.Path(td) / "structure.lua"
        try:
            proc = subprocess.run([str(EXE), str(src), str(raw)],
                                  capture_output=True, timeout=120)
        except subprocess.TimeoutExpired:
            return fail("rusty_lua_dec 解析逾時（120s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 rusty_lua_dec_cli：{e}")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ")
            return fail(f"rusty_lua_dec 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not raw.is_file():
            return fail("rusty_lua_dec 沒有產出報表 -> 不交檔", 3)
        body = raw.read_text(encoding="utf-8", errors="replace")

    if "-- SUMMARY" not in body:
        return fail("rusty_lua_dec rc=0 但報表沒有 SUMMARY -> 不交檔", 2)
    # 拒絕把個人絕對路徑寫進交付（wrapper 已剝 basename，這裡再守一道）。
    # 注意 Rust 的 {:?} 會把反斜線倍增（C:\\Users），所以要同時擋單斜線與雙斜線，
    # 不能用單純字串比對（三方互審抓出的缺陷：只查 C:\Users 會漏掉轉義後的形式）。
    if re.search(r"[A-Za-z]:[\\/]{1,2}Users", body):
        return fail("報表含個人絕對路徑（Windows Users 路徑）-> 不交檔", 2)
    abs_home = str(HERE.parent).replace("\\", "/")
    if abs_home and abs_home.lower() in body.replace("\\", "/").lower():
        return fail("報表含個人絕對路徑（專案根）-> 不交檔", 2)

    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(header + "\n" + body, encoding="utf-8")
    os.replace(str(tmp), str(out))
    summary = next((ln for ln in body.splitlines() if "-- SUMMARY" in ln), "").strip()
    print(f"[rusty_lua_dec] [執行] rusty_lua_dec_cli: 輸入 {len(data)} B "
          f"(magic {data[:4]!r}), 交付 {out.stat().st_size} B; {summary}; "
          f"純靜態不執行輸入、不上網; 狀態封頂 PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

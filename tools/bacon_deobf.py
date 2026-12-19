# -*- coding: utf-8 -*-
"""Bacon Guard / FORGE 離線還原器（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/BaconGuardDeobfuscator/ 裡的
Mainery-foxxie/bacon-deobfuscation release v1 預編譯二進位（Apache-2.0，
commit 147d7094…，asset sha256 24773a43…，出處與逐位元組宣告見該夾
SOURCE.txt）。bgdeobf.exe 的**檔案模式**讀 Lua/Luau 原始碼、靜態還原
Bacon Guard / FORGE 保護，不執行輸入、不上網：原始碼稽核確認 fetch:: 只被
src/bot.rs 呼叫，cli.rs 的檔案路徑沒有任何 reqwest／網路呼叫。我們永不呼叫
`--bot`（Discord）或 `--sandbox`／`--executor` 那些會跑使用者輸入的開關。

它做的事：呼叫 `bgdeobf.exe <input> --no-clean -o <tmp>`，把交回的文字寫進
目的地檔，前面加一段誠實的狀態頭。上游自己的 verification 對 13 支隨附
答案卡多數是「byte-exact／僅排序差異」，但沒有任意檔的等價性證明（HEAD
commit 訊息與 README 自述 fidelity 有限），所以交付一律封頂
PARTIALLY_RESOLVED，與本樹其他 unproven lift 同一待遇，永不蓋 FULLY_RESOLVED。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者的原件）：
  * 找不到 bgdeobf.exe／不是 Windows（1）；
  * 輸入與輸出是同一路徑（1，never overwrite）；
  * 上游 rc!=0 或輸出空白（3，避免「rc=0 卻沒還原」）；
  * 逾時 300 秒（2）。

用法：python tools/bacon_deobf.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "BaconGuardDeobfuscator"
EXE = UP / "bin" / ("bgdeobf.exe" if os.name == "nt" else "bgdeobf")

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: bacon_deobf (Mainery-foxxie/bacon-deobfuscation, 離線檔案模式)\n"
HEADER_C += "-- 這一步靜態重組了 Bacon Guard / FORGE 保護，但沒有等價性證明：以下文字不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: bacon_deobf (Mainery-foxxie/bacon-deobfuscation, offline file mode)\n"
HEADER_E += "-- no equivalence proof: the text below is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[bacon_deobf] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/bacon_deobf.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if os.name != "nt" or not EXE.is_file():
        return fail(f"這棵樹沒有 bacon 二進位（{EXE.name}）或不是 Windows -> 不交檔")

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    # 上游在 exe 同級找 lua_bin/；cwd 設在它旁邊讓工具解析一致，且輸出落在暫存區。
    src_abs = pathlib.Path(os.path.abspath(str(src)))
    # 上游預設在 exe 同級的 lua_bin/ 找 luau 工具；我們把它們 vendored 在 bin/，
    # 用上游自己文件化的 BGDEOBF_LUAU_DIR 指向那裡（不修改任何上游檔案）。
    env = dict(os.environ)
    env["BGDEOBF_LUAU_DIR"] = str(EXE.parent)
    with tempfile.TemporaryDirectory(prefix="bacon_deobf_") as td:
        tmpout = pathlib.Path(td) / (src.stem + ".recovered.lua")
        argv_exe = [str(EXE), str(src_abs), "--no-clean", "-o", str(tmpout)]
        try:
            proc = subprocess.run(argv_exe, capture_output=True, timeout=300, cwd=str(EXE.parent), env=env)
        except subprocess.TimeoutExpired:
            return fail("bacon 還原逾時（300s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 bgdeobf：{e}")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ")
            return fail(f"bacon 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not tmpout.is_file() or tmpout.stat().st_size == 0:
            return fail("bacon 沒有產出內容 -> 不交檔（拒絕空交付）", 3)
        text = tmpout.read_text(encoding="utf-8", errors="replace")
        if not text.strip():
            return fail("bacon 交回空白檔 -> 不交檔", 3)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(header + text, encoding="utf-8")
    print(f"[bacon_deobf] 還原完成：{src.name} -> {out.name}（{out.stat().st_size} B，封頂部分還原）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

# -*- coding: utf-8 -*-
"""Fission Luau 位元組碼還原器（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/1-bytecode-decompilers/FissionDecompiler/ 裡的
SecondNewtonLaw/Fission 1.0.9-beta 預編譯 Windows x64 二進位（MIT，HEAD
518b9b24…，release asset sha256 6af7b5c8…，出處與逐位元組宣告見該夾 SOURCE.txt）。
Fission 是**純靜態** Luau 反編譯器：讀 BC 3-14 位元組碼，重建結構化 Luau（含型別／
名稱推論），**不執行輸入、不上網**。上游的 --worker／serve ,this tree 一律不呼叫。

它做的事：呼叫 `fission-batch.exe --kind bytecode` 反編譯輸入，從它交回的 JSONL
紀錄取出 `output` 欄位寫進目的地檔，前面加一段誠實的狀態頭。Fission 對任意檔案
不提供等價性證明（上游自己說 "not guaranteed"），所以交付一律封頂
PARTIALLY_RESOLVED，與本樹其他 unproven lift 同一待遇，永不蓋 FULLY_RESOLVED。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者的原件）：
  * 找不到 fission-batch.exe／不是 Windows（結尾碼 1）；
  * 輸入不是 Luau 位元組碼（fission rc!=0 或 JSONL status!=success，結尾碼 3）；
  * fission 交回空白 output（結尾碼 2，避免「rc=0 但什麼都沒還原」）；
  * 輸入與輸出是同一路徑（結尾碼 1， never overwrite 使用者原件）。

用法：python tools/fission_decompile.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "FissionDecompiler"
EXE = UP / "bin" / ("fission-batch" + (".exe" if os.name == "nt" else ""))

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: fission (SecondNewtonLaw/Fission, 靜態 Luau 位元組碼反編譯)\n"
HEADER_C += "-- 這一步重建了結構化 Luau，但它沒有等價性證明：以下文字不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: fission (SecondNewtonLaw/Fission, static Luau bytecode decompiler)\n"
HEADER_E += "-- no equivalence proof: the text below is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[fission_dec] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/fission_decompile.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if not EXE.is_file():
        return fail(f"這棵樹沒有 fission-batch 二進位（{EXE.name}）-> 不交檔")

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    with tempfile.TemporaryDirectory(prefix="fission_dec_") as td:
        jsonl = pathlib.Path(td) / "out.jsonl"
        argv_exe = [str(EXE), "--kind", "bytecode", "--out", str(jsonl)]
        try:
            proc = subprocess.run(argv_exe + [str(src)], capture_output=True, timeout=120)
        except subprocess.TimeoutExpired:
            return fail("fission 反編譯逾時（120s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 fission-batch：{e}")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ")
            return fail(f"fission 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not jsonl.is_file():
            return fail("fission 沒有產出 JSONL -> 不交檔", 3)
        text = ""
        try:
            for line in jsonl.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                if rec.get("status") != "success":
                    return fail(f"fission 回報 status={rec.get('status')} -> 不交檔", 3)
                body = rec.get("output") or ""
                if body:
                    text = body
                    break
        except (ValueError, OSError) as e:
            return fail(f"讀取 fission JSONL 失敗：{e} -> 不交檔", 3)
    if not text.strip():
        return fail("fission rc=0 但交回空白 output -> 不交檔", 2)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(header + "\n" + text, encoding="utf-8")
    print(f"[fission_dec] [執行] fission-batch --kind bytecode: 輸入 {src.stat().st_size} B, "
          f"交付 {out.stat().st_size} B ({len(text)} B 本體), 純靜態不執行輸入、不上網; "
          f"狀態封頂 PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

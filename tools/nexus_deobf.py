# -*- coding: utf-8 -*-
"""NexusServices 靜態 deobfuscator（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/NexusDeobfuscator/_upstream/ 裡的
biggesttard/nexus-deobfuscator（Python，MIT，HEAD f6729bfc…，codeload sha256
1c7c878e…；逐位元組宣告見該夾 SOURCE.txt）。它是**純靜態**的 NexusServices
(obfuscating.lol) stack-VM 混淆還原器：解析外殼、解碼 payload、回收 VM handler
表、重建位元組碼再反編譯回結構化 Lua/Luau。它的 `decompile` 子命令**不執行
輸入、不上網**。上游另有一個 `verify` 子命令會用 lupa 執行還原結果；我們**不
呼叫 verify**，只呼叫 decompile。

上游自帶三支真答案卡（samples/ → outputs/），2026-12-16 實測三支全部逐位元組
相同、rc=0（5,146 / 5,119 / 23,689 B）；純文字負例 rc=2、不交檔。那證明它對
它針對的家族真的能 work，不等於任意 NexusServices 檔都完整還原——上游自己是
beta、沒有等價證明器，所以本外層一律封頂 PARTIALLY_RESOLVED（unproven_lift），
且是 opt-in（要 --order nexus_deobf），不在任何預設棒次列。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者原件）：
  * 找不到上游套件／Python（結束碼 1）；
  * 輸入與輸出同一路徑（結束碼 1，絕不覆蓋使用者原件）；
  * 輸入不是 NexusServices 外殼（上游拒收，結束碼 3）；
  * 上游逾時／當掉／rc!=0／沒產出（結束碼 2/3）；
  * 交回內容含個人絕對路徑（結束碼 2）。

用法：python tools/nexus_deobf.py <輸入> <輸出>
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "NexusDeobfuscator" / "_upstream"

# NexusServices 產生器自己寫進檔頭的橫幅（產生器特徵，不是泛用單字）。
BANNER_RE = re.compile(rb"generated using NexusServices|obfuscating\.lol", re.I)

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: nexus_deobf (biggesttard/nexus-deobfuscator, 靜態 NexusServices VM 還原器)\n"
HEADER_C += "-- 這是靜態提升的結果，不是「您的整個程式已完整回來」的宣告；沒有等價證明。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: nexus_deobf (biggesttard/nexus-deobfuscator, static NexusServices VM deobfuscator)\n"
HEADER_E += "-- this is a static lift, not a claim that your whole program came back; no equivalence proof.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[nexus_deobf] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/nexus_deobf.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if out.exists():
        return fail(f"輸出檔已存在，拒絕靜默覆蓋：{out.name}（請先移走它）")
    if not (UP / "nexus_deobfuscator" / "cli.py").is_file():
        return fail("這棵樹沒有 nexus-deobfuscator 上游套件 -> 不交檔")

    data = src.read_bytes()
    if not BANNER_RE.search(data[:4096]):
        return fail("輸入前 4096 bytes 沒有 NexusServices 橫幅 -> 不交檔", 3)

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    env = dict(os.environ)
    env["PYTHONPATH"] = str(UP) + os.pathsep + env.get("PYTHONPATH", "")
    # 上游對「輸出已存在」會 rc=2 拒絕；先寫到全新的暫存目錄，再原子搬到目標。
    with tempfile.TemporaryDirectory(prefix="nexus_deobf_") as td:
        raw = pathlib.Path(td) / "recovered.luau"
        try:
            proc = subprocess.run(
                [sys.executable, "-m", "nexus_deobfuscator", "decompile",
                 str(src), "-o", str(raw), "--strict"],
                cwd=str(UP), env=env, capture_output=True, timeout=600,
            )
        except subprocess.TimeoutExpired:
            return fail("nexus_deobf 解碼逾時（600s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 nexus-deobfuscator：{e}")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ")
            return fail(f"nexus_deobf 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not raw.is_file() or raw.stat().st_size == 0:
            return fail("nexus_deobf rc=0 但沒有產出非空結果 -> 不交檔", 3)
        body = raw.read_text(encoding="utf-8", errors="replace")

    # 拒絕把個人絕對路徑寫進交付。
    if re.search(r"[A-Za-z]:[\\/]{1,2}Users", body, re.I):
        return fail("交回內容含個人絕對路徑（Windows Users 路徑）-> 不交檔", 2)
    abs_home = str(ROOT).replace("\\", "/")
    if abs_home and abs_home.lower() in body.replace("\\", "/").lower():
        return fail("交回內容含個人絕對路徑（專案根）-> 不交檔", 2)

    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(header + "\n" + body, encoding="utf-8")
    os.replace(str(tmp), str(out))
    nlines = len(body.splitlines())
    print(f"[nexus_deobf] [執行] nexus-deobfuscator decompile: 輸入 {len(data)} B "
          f"(NexusServices 橫幅), 交付 {out.stat().st_size} B / {nlines} 行; "
          f"靜態不執行輸入、不上網; 狀態封頂 PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

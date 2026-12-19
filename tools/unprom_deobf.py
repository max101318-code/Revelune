# -*- coding: utf-8 -*-
"""Prometheus 靜態 deobfuscator（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/PrometheusUnpromDeobf/_upstream/ 裡的
Raikou-glitch/luau-deobf（unprom，MIT，HEAD 709c0cce…，codeload sha256
5c89887c…；逐位元組宣告見該夾 SOURCE.txt）。它是純 Python 3 標準函式庫的
Prometheus Lua/Luau 靜態還原器：WrapInFunction 剝殼、NumbersToExpressions
常數摺疊、EncryptStrings 金鑰流重放、ConstantArray base64 還原、AntiTamper
移除、Vmify 結構化提升。全程不執行輸入、不上網。

上游自帶真答案卡：samples/hello.obfuscated.lua 交出逐位元組等於
hello.deobfuscated.lua（123 B），vm_hello/vm_ifelse/vm_while 三張 VM 答案卡
25/96/97 B 也是逐位元組相同（scratch/p723_unprom_cards.log，4/5 通過；
第五張 hello.original.lua 是混淆前的手寫來源，不是上游 deob 的期望輸出）。
另對凍結語料的 Prometheus 殼（22,686 B）交出 30,968 B，比既有鏈的
35,495 B 交付還少，所以它是 opt-in，不進任何 tool_order。

上游沒有等價證明器，本外層一律封頂 PARTIALLY_RESOLVED（unproven_lift），
且是 opt-in（要 --order unprom_deobf），不在任何預設棒次列。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者原件）：
  * 找不到上游套件／Python（結束碼 1）；
  * 輸入與輸出同一路徑（結束碼 1，絕不覆蓋使用者原件）；
  * 輸出已存在（結束碼 1，不靜默覆蓋）；
  * 前 4096 bytes 沒有 Prometheus 產生器特徵（結束碼 3）；
  * 上游拒收／rc!=0／沒產出（結束碼 3）；
  * 解碼逾時（結束碼 2）；
  * 交回內容含個人絕對路徑（Windows 磁碟機／UNC／POSIX home 或專案根，結束碼 2）。

用法：python tools/unprom_deobf.py <輸入> <輸出>
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "PrometheusUnpromDeobf" / "_upstream"

# 產生器自己寫進碼的形狀（不是泛用單字），只掃前 4096 bytes：
#  (1) WrapInFunction：return(function(... 或 return (function(...
#  (2a) EncryptStrings prelude：state_45 / get_next_pseudo_random_byte
#  (2b) Vmify container：C = function(pos, args, upvals, gc)
#  (2c) ConstantArray 表：local g={"*[>...（每一項都是混淆過的字串）
WRAP_RE = re.compile(rb"return\s*\(?\s*function\s*\(", re.I)
PRELUDE_RE = re.compile(rb"get_next_pseudo_random_byte|state_45|state_8", re.I)
VM_RE = re.compile(rb"=\s*function\s*\(\s*pos\s*,\s*args\s*,\s*upvals", re.I)
CONSTARRAY_RE = re.compile(rb"local\s+\w+\s*=\s*\{\s*\"\*", re.I)


def has_generator_shape(data: bytes) -> bool:
    head = data[:4096]
    return bool(WRAP_RE.search(head) and
                (PRELUDE_RE.search(head) or VM_RE.search(head) or CONSTARRAY_RE.search(head)))

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: unprom_deobf (Raikou-glitch/luau-deobf, Prometheus 靜態還原器)\n"
HEADER_C += "-- 這是靜態提升的結果，不是「您的整個程式已完整回來」的宣告；沒有等價證明。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: unprom_deobf (Raikou-glitch/luau-deobf, static Prometheus deobfuscator)\n"
HEADER_E += "-- this is a static lift, not a claim that your whole program came back; no equivalence proof.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[unprom_deobf] {msg}")
    return code


def contains_personal_path(body: str) -> bool:
    """擋 Windows 磁碟機路徑、UNC 路徑、POSIX home 路徑與本專案根（大小寫不敏感）。

    抽成純函式是為了讓行為型測試能真的餵字串驗證，而不是只檢查原始碼裡有沒有那行字。
    """
    if re.search(r"[A-Za-z]:[\\/]{1,2}Users", body, re.I):
        return True
    if re.search(r"\\\\[^\\\s]+\\[^\\\s]+\\Users", body, re.I):
        return True
    if re.search(r"/(?:Users|home)/[^/\s]+", body):
        return True
    abs_home = str(ROOT).replace("\\", "/")
    if abs_home and abs_home.lower() in body.replace("\\", "/").lower():
        return True
    return False


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/unprom_deobf.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if out.exists():
        return fail(f"輸出檔已存在，拒絕靜默覆蓋：{out.name}（請先移走它）")
    entry = UP / "unprom.py"
    if not entry.is_file() or not (UP / "unprom" / "pipeline.py").is_file():
        return fail("這棵樹沒有 unprom 上游套件 -> 不交檔")

    data = src.read_bytes()
    if not has_generator_shape(data):
        return fail("輸入前 4096 bytes 沒有 Prometheus 產生器特徵 -> 不交檔", 3)

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    with tempfile.TemporaryDirectory(prefix="unprom_deobf_") as td:
        raw = pathlib.Path(td) / "recovered.lua"
        try:
            proc = subprocess.run(
                [sys.executable, str(entry), str(src), "-o", str(raw)],
                cwd=str(UP), capture_output=True, timeout=300,
            )
        except subprocess.TimeoutExpired:
            return fail("unprom_deobf 解碼逾時（300s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 unprom：{type(e).__name__} -> 不交檔")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-200:].replace("\n", " ")
            tail = re.sub(r"[A-Za-z]:[\\/]{1,2}[^\s]+", "<path>", tail)
            return fail(f"unprom_deobf 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not raw.is_file() or raw.stat().st_size == 0:
            return fail("unprom_deobf rc=0 但沒有產出非空結果 -> 不交檔", 3)
        body = raw.read_text(encoding="utf-8", errors="replace")

    # 拒絕把個人絕對路徑寫進交付（行為見 contains_personal_path 與其行為型測試）。
    if contains_personal_path(body):
        return fail("交回內容含個人絕對路徑 -> 不交檔", 2)

    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(header + "\n" + body, encoding="utf-8")
    os.replace(str(tmp), str(out))
    nlines = len(body.splitlines())
    import hashlib
    md5 = hashlib.md5(out.read_bytes()).hexdigest()
    print(f"[unprom_deobf] [執行] unprom: 輸入 {len(data)} B (Prometheus 特徵), "
          f"交付 {out.stat().st_size} B / {nlines} 行 / md5 {md5}; "
          f"靜態不執行輸入、不上網; 狀態封頂 PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

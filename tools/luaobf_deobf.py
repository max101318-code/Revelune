# -*- coding: utf-8 -*-
"""LuaObfuscator 靜態 deobfuscator（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/LuaObfuscatorDeobf/_upstream/ 裡的
biggesttard/luaobfuscator-deobfuscator（Python，MIT，HEAD 201403aa…，codeload
sha256 47f2139c…；逐位元組宣告見該夾 SOURCE.txt）。它是**純靜態**、零相依的
LuaObfuscator（lura.ph / luaobfuscator.com，Chaotic Good / Chaotic Evil /
Obfuscate v1）六階段還原器：偵測→控制流扁平化還原→自訂位元組碼解碼→加密
字串表回收→inline VM 提升→重組。全程不執行輸入、不上網。

上游自帶真答案卡：tests/fixtures/sample_evil.lua (1,421 B) 還原後逐位元組等於
sample_evil.golden.json["lua"] (192 B, md5 3d02f24a143a5fff6b6811179a7895c8)；
較大的 sample/sample.lua (25,077 B) 交出 14,363 B 可讀 Lua。上游 29 個測試全過。
那證明它對它針對的家族真的能 work，不等於任意 LuaObfuscator 檔都完整還原——
上游沒有等價證明器，所以本外層一律封頂 PARTIALLY_RESOLVED（unproven_lift），
且是 opt-in（要 --order luaobf_deobf），不在任何預設棒次列。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者原件）：
  * 找不到上游套件／Python（結束碼 1）；
  * 輸入與輸出同一路徑（結束碼 1，絕不覆蓋使用者原件）；
  * 輸出已存在（結束碼 1，不靜默覆蓋）；
  * 前 4096 bytes 沒有 LuaObfuscator 產生器特徵（結束碼 3）；
  * 上游拒收／當掉／rc!=0／沒產出（結束碼 3）；
  * 交回內容含個人絕對路徑（結束碼 2）。

用法：python tools/luaobf_deobf.py <輸入> <輸出>
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuaObfuscatorDeobf" / "_upstream"

# 產生器自己寫進碼的形狀（特徵，不是泛用單字）：lura.ph / luaobfuscator.com 橫幅、
# LOL! bytecode marker，或 Chaotic Good/Evil 的 bootstrap（bit32.bxor + unpack or table.unpack）。
# 大樣本有橫幅；上游的 Chaotic-Evil 答案卡較短、只有 bootstrap，所以兩者都要認。
# 只掃前 4096 bytes。
BANNER_RE = re.compile(
    rb"luaobfuscator\.com|lura\.ph|LOL!\d|Chaotic\s*(Good|Evil)|Obfuscate\s*v1", re.I
)
BOOTSTRAP_RE = re.compile(rb"bit32\.bxor", re.I)
UNPACK_RE = re.compile(rb"unpack\s+or\s+table\.unpack", re.I)


def has_generator_shape(data: bytes) -> bool:
    head = data[:4096]
    return bool(BANNER_RE.search(head) or (BOOTSTRAP_RE.search(head) and UNPACK_RE.search(head)))

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: luaobf_deobf (biggesttard/luaobfuscator-deobfuscator, 靜態 LuaObfuscator 還原器)\n"
HEADER_C += "-- 這是靜態提升的結果，不是「您的整個程式已完整回來」的宣告；沒有等價證明。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: luaobf_deobf (biggesttard/luaobfuscator-deobfuscator, static LuaObfuscator deobfuscator)\n"
HEADER_E += "-- this is a static lift, not a claim that your whole program came back; no equivalence proof.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[luaobf_deobf] {msg}")
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/luaobf_deobf.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if out.exists():
        return fail(f"輸出檔已存在，拒絕靜默覆蓋：{out.name}（請先移走它）")
    if not (UP / "deobf" / "__main__.py").is_file() and not (UP / "deobf" / "cli.py").is_file():
        # 上游入口可能只有 __main__.py；用 -m deobf 呼叫，檢查套件目錄存在即可。
        if not (UP / "deobf").is_dir():
            return fail("這棵樹沒有 luaobfuscator-deobfuscator 上游套件 -> 不交檔")

    data = src.read_bytes()
    if not has_generator_shape(data):
        return fail("輸入前 4096 bytes 沒有 LuaObfuscator 產生器特徵 -> 不交檔", 3)

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    env = dict(os.environ)
    env["PYTHONPATH"] = str(UP) + os.pathsep + env.get("PYTHONPATH", "")
    with tempfile.TemporaryDirectory(prefix="luaobf_deobf_") as td:
        raw = pathlib.Path(td) / "recovered.lua"
        try:
            proc = subprocess.run(
                [sys.executable, "-m", "deobf", str(src), "--out", str(raw)],
                cwd=str(UP), env=env, capture_output=True, timeout=300,
            )
        except subprocess.TimeoutExpired:
            return fail("luaobf_deobf 解碼逾時（300s）-> 不交檔", 2)
        except OSError as e:
            return fail(f"無法執行 luaobfuscator-deobfuscator：{e}")
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ")
            return fail(f"luaobf_deobf 拒收這份輸入（rc={proc.returncode}）：{tail} -> 不交檔", 3)
        if not raw.is_file() or raw.stat().st_size == 0:
            return fail("luaobf_deobf rc=0 但沒有產出非空結果 -> 不交檔", 3)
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
    print(f"[luaobf_deobf] [執行] luaobfuscator-deobfuscator: 輸入 {len(data)} B "
          f"(LuaObfuscator 特徵), 交付 {out.stat().st_size} B / {nlines} 行; "
          f"靜態不執行輸入、不上網; 狀態封頂 PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

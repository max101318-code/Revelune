#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Obscura 字串層靜態還原器（我們自己寫的薄工具，純標準函式庫）。

做什麼：Obscura（vo3pal/obscura，MIT）的 level 1/2/3 產物把明文常數放進一個
base64 + xor 的字串池，執行的時候用一個**自包含的純函式**解密。這個函式只做
算術（base64 解碼、bit32.bxor、兩個常數種子），沒有任何環境依賴。本工具把這個
解密器**當資料讀**：從殼裡抽種子常數與密文表，用 Python 重算同一套算術，把
`decode(tbl[k], n, k)` 形式的呼叫替換成解出來的明文。

不做什麼（寫在這裡，不是靠自律）：
  * 不執行輸入 Lua —— 解密器是重算的，不是 eval 的；全程沒有 subprocess 跑 Lua。
  * 不解 level 4/paranoid 的 register VM —— 那一層是真正的 bytecode VM，字串池
    形狀不同；認不出就**不交檔**，不假裝還原。
  * 不碰控制流平坦化（CFF）、不透明謂詞、死碼、陣元間接取用 —— 這些還在檔裡。
  * 因此交付一律封頂 PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED。

驗證：每個替換都要滿足 (1) 密文表是 argv 抓到的字面量、(2) 呼叫點的 n 與 k
都是可靜態求值的常數算式、(3) 重算出來的明文全部可列印。任何一條不滿足就
跳過該呼叫；一個都沒解出來就不交檔（回非零），不寫「甚麼都沒做」的 PARTIAL。

用法：python tools/obscura_lift.py <輸入> <輸出>
"""
from __future__ import annotations

import os
import pathlib
import re
import shutil
import subprocess
import sys

ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
MAP = {c: i for i, c in enumerate(ALPHA)}
BANNER = re.compile(r"--\s*Obscura\s*\[([0-9a-fA-F]{16})\]")

# 解密器的種子常數：I1l111l111l={...}, _0x2ef8c2e=9490, _0xda07=193
SEED_TABLE = re.compile(r"\{([0-9]{1,3}(?:\s*,\s*[0-9]{1,3})*)\}")
SEED_A = re.compile(r"=\s*(\d{1,10})\s*local")
SEED_B = re.compile(r"_0xda07\s*=\s*(\d{1,10})")


def bxor(a: int, b: int) -> int:
    return a ^ b


def decrypt(cipher: str, n: int, idx: int, s_table: list[int], a: int, b: int) -> str | None:
    """重算殼裡那支解密函式；失敗回 None。"""
    x = bxor(n, (a + idx * 131) & 0xFFFFFFFF)
    hi = (x >> 8) & 0xFF
    lo = x & 0xFF
    out: list[int] = []
    acc = 0
    bits = 0
    pos = 1
    for ch in cipher:
        if ch not in MAP:
            continue
        acc = acc * 64 + MAP[ch]
        bits += 6
        if bits >= 8:
            bits -= 8
            byte = (acc >> bits) & 0xFF
            acc &= (1 << bits) - 1
            j = ((pos + hi + idx) % len(s_table)) + 1
            k = (hi + pos * lo + (s_table[j - 1] ^ b) + idx * 17) & 0xFF
            out.append(byte ^ k)
            pos += 1
    text = "".join(chr(c) for c in out)
    if not text:
        return None
    if not all(ch.isprintable() or ch in "\n\r\t" for ch in text):
        return None
    return text


def const_eval(expr: str) -> int | None:
    """只求值三種常數算式：十進位、bit32.bxor(a,b)、(a+b) 等含號算術。
    任何辨識不出的東西回 None —— 寧可不解，不猜。"""
    e = expr.strip()
    if not e:
        return None
    m = re.fullmatch(r"(\d+)", e)
    if m:
        return int(m.group(1))
    m = re.fullmatch(r"bit32\.bxor\(\s*(\d+)\s*,\s*(\d+)\s*\)", e)
    if m:
        return int(m.group(1)) ^ int(m.group(2))
    m = re.fullmatch(r"\(\s*(\d+)\s*([+\-*/%])\s*(\d+)\s*\)", e)
    if m:
        a, op, b = int(m.group(1)), m.group(2), int(m.group(3))
        if op == "+":
            return a + b
        if op == "-":
            return a - b
        if op == "*":
            return a * b
        if op == "/" and b:
            return a // b
        if op == "%" and b:
            return a % b
    m = re.fullmatch(r"math\.floor\(\s*(\d+)\s*/\s*(\d+)\s*\)", e)
    if m and int(m.group(2)):
        return int(m.group(1)) // int(m.group(2))
    return None


def find_seeds(text: str) -> tuple[list[int], int, int] | None:
    """從 decrypt 閉包抽三組種子。找不到回 None（不交檔）。"""
    # 解密器裡的 S 表是緊接 base64 字母表之後的第一個 {整數,...}
    alpha_pos = text.find("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")
    if alpha_pos < 0:
        return None
    window = text[alpha_pos:alpha_pos + 4000]
    mt = SEED_TABLE.search(window)
    if not mt:
        return None
    s_table = [int(x.strip()) for x in mt.group(1).split(",")]
    if not (4 <= len(s_table) <= 64):
        return None
    ma = re.search(r"_0x2ef8c2e\s*=\s*(\d{1,10})", window)
    mb = SEED_B.search(window)
    if not ma or not mb:
        return None
    return s_table, int(ma.group(1)), int(mb.group(1))


def find_pool(text: str) -> dict[int, str] | None:
    """抓密文表 local xxx = {[1]="...",[2]="...",...}。"""
    # 找所有 [整數]="base64" 形式的條目，覆蓋 1..N 且每個 idx 唯一
    entries = re.findall(r"\[(\d+)\]\s*=\s*\"([A-Za-z0-9+/=]+)\"", text)
    if not entries:
        return None
    pool: dict[int, str] = {}
    for k, v in entries:
        idx = int(k)
        if idx < 1 or idx > 64:
            continue
        if idx in pool:
            return None  # 重複 idx，語意不明 -> 不猜
        pool[idx] = v
    if len(pool) < 2:
        return None
    return pool


def restore(text: str) -> tuple[str, int] | None:
    """回 (還原後全文, 替換數)；一個都沒替換回 None。"""
    seeds = find_seeds(text)
    if seeds is None:
        return None
    s_table, a, b = seeds
    pool = find_pool(text)
    if pool is None:
        return None

    # 解密器呼叫：decodeFn(poolRef[idxExpr], nExpr, idxExpr2)
    # idxExpr 可能是 bit32.bxor(a,b)，含巢狀括號與逗號 -> 用平衡掃描而不是 regex。
    call_re = re.compile(r"([A-Za-z_]\w{0,63})\(\s*([A-Za-z_]\w{0,63})\s*\[")
    repl: list[tuple[int, int, str]] = []
    first_ref: str | None = None
    for m in call_re.finditer(text):
        fn, ref = m.group(1, 2)
        start = m.start()
        i = m.end()  # 已經在 '[' 之後
        # 找配對的 ']'（idxExpr 內可能有括號但不會有 '['）
        depth = 0
        j = i
        while j < len(text):
            if text[j] == "(":
                depth += 1
            elif text[j] == ")":
                depth -= 1
            elif text[j] == "]" and depth == 0:
                break
            j += 1
        if j >= len(text):
            continue
        idx_s = text[i:j].strip()
        # 從 ']' 後面找兩個逗號分隔的引數，直到配對的 ')'
        k = j + 1
        if k >= len(text) or text[k] != ",":
            continue
        args_start = k + 1
        # 掃到 decrypt 函式配對的 ')'：從呼叫的 '(' 開始算深度（idxExpr 裡也有括號）
        open_pos = start + len(fn)
        depth = 0
        e = open_pos
        while e < len(text):
            if text[e] == "(":
                depth += 1
            elif text[e] == ")":
                depth -= 1
                if depth == 0:
                    break
            e += 1
        if e >= len(text):
            continue
        inner = text[args_start:e]
        # inner = " nExpr , idxExpr2 "，用頂層逗號切（跳過括號內的逗號）
        parts: list[str] = []
        d = 0
        last = 0
        for q, ch in enumerate(inner):
            if ch == "(":
                d += 1
            elif ch == ")":
                d -= 1
            elif ch == "," and d == 0:
                parts.append(inner[last:q])
                last = q + 1
        parts.append(inner[last:])
        if len(parts) != 2:
            continue
        n_s, idx2_s = parts[0], parts[1]
        idx = const_eval(idx_s)
        idx2 = const_eval(idx2_s)
        n = const_eval(n_s)
        if idx is None or idx2 is None or n is None or idx != idx2:
            continue
        cipher = pool.get(idx)
        if not cipher:
            continue
        plain = decrypt(cipher, n, idx, s_table, a, b)
        if plain is None:
            continue
        # 只接受單一 pool ref：第一次成功呼叫記下 ref，之後不同 ref 就跳過。
        if first_ref is None:
            first_ref = ref
        if ref != first_ref:
            continue
        lit = json_quote(plain)
        repl.append((start, e + 1, lit))

    if not repl:
        return None
    # 從後往前替換，避免位移
    out = text
    for start, end, lit in sorted(repl, key=lambda x: x[0], reverse=True):
        out = out[:start] + lit + out[end:]
    return out, len(repl)


def json_quote(s: str) -> str:
    # 只用 Lua 可讀的雙引號字面量；控制字元跳過（decrypt 已擋不可列印）
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def beautify(text: str) -> str:
    """用本樹自己的 luafmt 排版，讓交付可讀（與 main_launcher 的排版同一套）。

    排版只改空白，不改 token；luafmt.format 本身是純函式。這裡另外用本樹的
    equivcheck.conserved 確認前後 token 等價——不等價就退回原文，不冒險。
    Node 不在就退回原文（仍是誠實的 PARTIAL，只是行數少一點）。
    """
    node = shutil.which("node")
    if not node:
        return text
    fmt = ROOT_DISCOVERY() / "src" / "luafmt.js"
    eq = ROOT_DISCOVERY() / "src" / "equivcheck.js"
    if not fmt.is_file() or not eq.is_file():
        return text
    script = (
        "const fs=require('fs');"
        "const {format}=require(process.argv[1]);"
        "const eq=require(process.argv[2]);"
        "const src=fs.readFileSync(0,'utf8');"
        "let out;try{out=format(src)}catch(e){process.stdout.write(src);process.exit(0)}"
        "const c=eq.conserved(src,out);"
        "process.stdout.write(c.ok?out:src);"
    )
    try:
        r = subprocess.run([node, "-e", script, str(fmt), str(eq)],
                           input=text.encode("utf-8"), capture_output=True, timeout=60)
        if r.returncode == 0 and r.stdout:
            return r.stdout.decode("utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        pass
    return text


def ROOT_DISCOVERY() -> pathlib.Path:
    return pathlib.Path(__file__).resolve().parent.parent


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("[obscura_lift] 用法：python tools/obscura_lift.py <輸入> <輸出>")
        return 1
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        print(f"[obscura_lift] 找不到輸入：{src.name}")
        return 1
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        print("[obscura_lift] 輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
        return 1
    raw = src.read_bytes()
    text = raw.decode("utf-8", errors="replace")
    if not BANNER.search(text[:512]):
        print("[obscura_lift] 開頭沒有 Obscura 橫幅 -> 不交檔")
        return 1
    result = restore(text)
    if result is None:
        print("[obscura_lift] 認不出解密器或沒有可靜態解出的常數呼叫 -> 不交檔")
        return 1
    restored, count = result
    restored = beautify(restored)
    eng = os.environ.get("DEOB_LANG", "zh").lower().startswith("en")
    if eng:
        header = ("-- Devirtualization status: PARTIALLY_RESOLVED\n"
                  "-- lift source: obscura_lift (static string-pool recompute, no input execution)\n"
                  "-- unproven_lift: only the string pool was restored; control-flow flattening, opaque\n"
                  "-- predicates, dead code and VM layers are still present. Not a full recovery.\n"
                  f"-- strings restored: {count}\n")
    else:
        header = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                  "-- 提升來源: obscura_lift (靜態重算字串池，沒有執行輸入)\n"
                  "-- unproven_lift: 只還原了字串池；控制流平坦化、不透明謂詞、死碼和其他層仍在檔裡。\n"
                  "-- 這不是「您的整個程式已完整回來」的宣告。\n"
                  f"-- 已解出字串常數: {count}\n")
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = __import__("tempfile").mkstemp(prefix=out.name + ".", suffix=".tmp", dir=str(out.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
            fh.write(header + restored)
        os.replace(tmp, out)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    print(f"[obscura_lift] 已靜態解出 {count} 個字串常數 -> PARTIALLY_RESOLVED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

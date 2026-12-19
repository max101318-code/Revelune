#!/usr/bin/env python3
"""fixture 標準答案 benchmark（2026-11-17 公開發行硬化）。

CODEX 評語的最後一句：「真正的『解得多強』還要用有原始碼答案的 benchmark corpus
做自動化比對，不能只看樣本輸出。」這支就是那個自動化比對：倉庫裡 vendored 工具
自帶的「混淆產物 ↔ 原始碼」成對 fixture，每一對跑一次完整派工鏈，拿交付跟標準答案
分三層比：

  T1 exact    去掉本工具檔頭後，位元組逐字相同（CRLF 歸一後）
  T2 tokens   註解與空白不計，token 流逐個相同
  T3 ir       局部變數依首次宣告順序重新編號後的 IR token 流逐個相同；
              控制流／呼叫／常數值／upvalue／vararg／副作用全部仍舊逐 token 比對，
              只有「區域變數改名」被正規化掉。解析有任何含糊就拒絕升級。
  T4 literals 答案裡的字串／數字字面值，有多少比例出現在交付裡（Counter 交集）

  benchmark_verdict 是量測結論，不是交付檔頭：只有 FULLY_RESOLVED 檔頭 + T3 以上
  + cov=1 + 無歧義交付才記 FULLY_EVIDENCED；其餘一律 PARTIAL_NOT_PROVEN。

每一對都印出到達的層級＋字面值覆蓋率＋檔頭狀態，總結只統計這三個數字，不發明
「還原率」這種沒有定義的詞。MoonVeil 那類只有單邊樣本（沒有原始碼答案）的語料
**不進**這份清單——沒有答案就沒有比對，放進去只會稀釋數字的意義。

跑法（work 目錄每次全新，避免讀到上一輪交付）：
  python tools/benchmark_pairs.py --work=<絕對路徑新目錄> --report=<絕對路徑.json>

路徑從 __file__ 推；輸入一律複製進 work 目錄再跑，vendored 樹唯讀。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DT = ROOT / "decompiler-tools"

# (群組, 輸入來源, 答案來源, 備註)
# 資料夾群組整包跑：opsleuth 的 opcode 表需要整包證據（實測單支只排對 27/38 欄）。
UNLUAU = DT / "1-bytecode-decompilers/unluau/Unluau.Test"
PROBE = DT / "1-bytecode-decompilers/luau-decompiler/crates/luau-core/probe"
OPS = DT / "1-bytecode-decompilers/opsleuth/tests/data"
F77 = DT / "2-deobfuscators/77fuscatorDeobfuscator/tests"
HERC = DT / "2-deobfuscators/HerculesDeobfuscator/hercules/deobfhercules_fixed/test_samples"
IRON = DT / "2-deobfuscators/IronveilDeobfuscatorV1/Samples"
# P3：唯一一組「Luraph v15 Strong 混淆檔 ↔ 原始碼答案」成對語料。原本 37 對全是別家引擎，
#     「Luraph 還原率到底提沒提升」根本沒有量測標的（2026-12-03 第七輪的結論）。
#     這支是 vendored deobfuscator 自帶、檔頭明寫 Luraph v15.0 的真實保護檔，答案只有 559 B；
#     加進來不是為了讓分數變好看，而是讓 P1/P2 的改動第一次能被「有答案」地量到。
LURAPH = DT / "2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/samples"
# P1：2026-12-14 找到先前 18 輪漏掉的 v15.1 上游成對語料（5 對，檔頭明寫 v15.1，
#     _Deobfuscated.lua 是上游 regression runner 的 byte-exact 期望結果，不是上游 deob 輸出）。
#     先前「唯一 ground-truth 已飽和」的說法因此失效；這 5 對讓 v15.1 Strong 第一次能量。
LURAPH151 = DT / "2-deobfuscators/luraph-v15.1-samples"


def build_pairs():
    """回 [{group, artifact, answer}]；答案不存在的條目不進清單（誠實跳過）。"""
    pairs = []

    def add(group, art, ans):
        if art.is_file() and ans.is_file():
            pairs.append({"group": group, "artifact": art, "answer": ans})

    add("ironveil", IRON / "obf.lua", IRON / "deobfuscated.lua")
    for b in sorted((UNLUAU / "Binary").glob("*.luau")):
        add("unluau", b, UNLUAU / "Expect" / (b.stem + ".lua"))
    for f in sorted((PROBE / "fixtures").glob("*.luac")):
        add("luau_probe", f, PROBE / "sources" / (f.stem + ".luau"))
    for f in sorted((OPS / "luac51").glob("*.luac")):
        add("opsleuth51", f, OPS / "src" / (f.stem + ".lua"))
    # opsleuth 的 luajit/*.ljbc 刻意不進清單（p692h run2 實測後移除，不是 silent drop）：
    # 那 7 支的檔頭全是 1b4c4a02＝LuaJIT 2.1，而隨附的 opsleuth_repair.py 外層對 2.1
    # 一律拒絕（2026-11-04 實測 62/85 欄、5 欄接錯、verify 仍假報 7/7——錯的表會交出
    # 通順卻不是原腳本的文字，比不交更糟，見 auto-decompile.py 的 opsleuth 註冊註解）。
    # 而且 .ljbc 不在派工器 SCRIPT_EXT 裡，預設路徑連收都不收。把「設計上保證拒絕」的
    # 輸入算進能力分數只會稀釋量測；它們的歸屬是那個拒絕 guard 的測試，不是這份 benchmark。
    add("77fuscator", F77 / "hello-obfuscated.lua", F77 / "hello.lua")
    add("77fuscator", F77 / "benchmark-obfuscated.lua", F77 / "benchmark.lua")
    add("77fuscator", F77 / "sample-2753.luac", F77 / "sample-2753-decompiled.lua")
    for name in ("sample_calculator_maximum", "sample_heavy_be",
                 "sample_maximum_printS", "sample_printS_maximum"):
        add("hercules", HERC / (name + ".lua"), HERC / "target_original.lua")
    # 答案仍用同資料夾的 source（不是上游 deobf 過的 output/001_...-obfuscated.lua），
    # 上游那份是別人的還原結果，拿它當答案等於拿別人的分數當自己的。
    add("luraph", LURAPH / "001_vm_like_dispatch-obfuscated.lua",
        LURAPH / "001_vm_like_dispatch.lua")
    # 答案用上游 regression 的 *_Deobfuscated.lua（原始碼期望值），不是它的 deob 交付。
    # 五支一起進 corpus：不移除既有 38 對，也不放寬任何門檻。
    for f in sorted(LURAPH151.glob("*_obfuscated.lua")):
        stem = f.name[:-len("_obfuscated.lua")]
        add("luraph151", f, LURAPH151 / (stem + "_Deobfuscated.lua"))
    return pairs


# ── 比對層 ──────────────────────────────────────────────────────────────────────

def strip_report_header(text: str) -> str:
    """只拆本工具自己的報告檔頭（契約：第一行是 Devirtualization status），
    不碰使用者腳本自帶的註解。檔頭後的 marker 行（-- devirt: / -- [）也拆。"""
    lines = text.split("\n")
    if not lines or not lines[0].startswith("-- Devirtualization status:"):
        return text
    i = 0
    while i < len(lines) and (lines[i].startswith("--") or lines[i].strip() == ""):
        i += 1
        if i < len(lines) and lines[i - 1].strip() == "":
            # 檔頭與本體之間有一個空行；空行之後只再拆 marker 形狀的註解
            while i < len(lines) and re.match(r"^-- (devirt:|\[)", lines[i]):
                i += 1
            break
    return "\n".join(lines[i:])


_COMMENT_LONG = re.compile(r"--\[(=*)\[.*?\]\1\]", re.S)
_COMMENT_LINE = re.compile(r"--[^\n]*")
_TOKEN = re.compile(
    r"\[(=*)\[.*?\]\1\]"                # long string
    r"|\"(?:\\.|[^\"\\])*\""            # double-quoted
    r"|'(?:\\.|[^'\\])*'"               # single-quoted
    r"|0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?"
    r"|[A-Za-z_]\w*"
    r"|\.\.\.|\.\.|==|~=|<=|>=|[+\-*/%^#<>=(){}\[\];:,.]",
    re.S)


def tokens(text: str) -> list:
    t = _COMMENT_LONG.sub(" ", text)
    t = _COMMENT_LINE.sub(" ", t)
    # finditer＋group(0)：_TOKEN 裡有 (=*) 捕獲組（長括號的反向引用要用），
    # findall 會回傳組內容而不是整個匹配——那會把每個 token 換成空字串。
    return [m.group(0) for m in _TOKEN.finditer(t)]


_ESC = {"a": "\a", "b": "\b", "f": "\f", "n": "\n", "r": "\r",
        "t": "\t", "v": "\v", "\\": "\\", '"': '"', "'": "'", "\n": "\n"}


def string_value(tok: str) -> str:
    """把字串 token 解成「值」再比：同一個值用不同寫法（"a\\r\\nb" vs [[a 換行 b]]）
    不該算覆蓋率缺口——p692h run3 實測 unluau String01/02 就是這樣被記成 cov=0，
    但兩邊根本是同一個字串。長括號依 Lua 語義：開括號後緊接的第一個換行不計，
    CRLF 歸一；引號字串解 \\n \\r \\t \\ddd \\xXX \\z \\u{...} 等escape。"""
    if tok.startswith("["):
        m = re.match(r"\[(=*)\[", tok)
        body = tok[m.end():-(len(m.group(1)) + 2)]
        if body.startswith("\r\n"):
            body = body[2:]
        elif body.startswith("\n"):
            body = body[1:]
        return body.replace("\r\n", "\n")
    body = tok[1:-1]
    out, i = [], 0
    while i < len(body):
        c = body[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        i += 1
        if i >= len(body):
            break
        e = body[i]
        if e in _ESC:
            out.append(_ESC[e])
            i += 1
        elif e == "z":
            i += 1
            while i < len(body) and body[i] in " \t\r\n\v\f":
                i += 1
        elif e == "x":
            out.append(chr(int(body[i + 1:i + 3], 16)))
            i += 3
        elif e == "u" and body[i + 1:i + 2] == "{":
            j = body.index("}", i + 2)
            out.append(chr(int(body[i + 2:j], 16)))
            i = j + 1
        elif e.isdigit():
            j = i
            while j < len(body) and j < i + 3 and body[j].isdigit():
                j += 1
            out.append(chr(int(body[i:j])))
            i = j
        else:
            out.append(e)
            i += 1
    return "".join(out).replace("\r\n", "\n")


def literals(text: str) -> Counter:
    out = Counter()
    for tok in tokens(text):
        # 長括號字串要真的長那樣才算：裸的 `[` 是索引運算子（punctuation），
        # 舊版 startswith("[") 把它也當字串計進庫存——兩邊都有 `[` 就會互相折抵，
        # 覆蓋率被稀釋；run4 直接在這裡 crash 才把這筆舊帳翻出來。
        if tok[0] in "\"'" or re.match(r"\[(=*)\[", tok):
            out[string_value(tok)] += 1
        elif re.match(r"^(0[xX][0-9a-fA-F]+|\d)", tok):
            try:
                out[str(float(tok))] += 1
            except ValueError:
                out[tok] += 1
    return out


def status_of(delivery: str) -> str:
    m = re.match(r"-- Devirtualization status: (\w+)", delivery)
    return m.group(1) if m else "NO_HEADER"


# ── P3：識別符改名不敏感的 IR 正規化 ────────────────────────────────────────────
# 保守的 scope-aware token IR，不是完整 Lua AST 證明：只把「區域變數」依首次宣告
# 順序換成 L#n，其餘（關鍵字／呼叫／常數值／upvalue／vararg／副作用運算子）逐 token
# 保留。詞法或區塊有任何含糊（不平衡的 end、未關閉字串、不認識的字元）就回 None，
# 風險一律倒向「不給較高層級」，不容許靠正規化把缺語句的交付升級成結構相等。

_IR_KEYWORDS = {
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
    "if", "in", "local", "nil", "not", "or", "repeat", "return", "then",
    "true", "until", "while", "continue", "goto", "type", "export", "typeof",
}
_IR_NAME = re.compile(r"[A-Za-z_]\w*")
_IR_NUM = re.compile(
    r"0[xX][0-9a-fA-F][0-9a-fA-F_]*|0[bB][01_]+|"
    r"(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?")
_IR_OPS = tuple(sorted((
    "...", "..=", "//=", "::", "==", "~=", "<=", ">=", "..", "//",
    "+=", "-=", "*=", "/=", "%=", "^=", "&", "|", "+", "-", "*", "/",
    "%", "^", "#", "<", ">", "=", "(", ")", "{", "}", "[", "]", ";", ":", ",", "."
), key=len, reverse=True))
_ASSIGN_OPS = {"=", "+=", "-=", "*=", "/=", "%=", "^=", "..=", "//="}


def _ir_lex(text: str):
    """回 [(kind, value)]；kind = kw/name/num/str/op。無法明確詞法化回 None。"""
    out, i, n = [], 0, len(text)
    while i < n:
        c = text[i]
        if c.isspace():
            i += 1
            continue
        if text.startswith("--", i):
            m = re.match(r"\[(=*)\[", text[i:])
            if m:
                close = "]" + m.group(1) + "]"
                j = text.find(close, i + m.end())
                if j < 0:
                    return None
                i = j + len(close)
            else:
                j = text.find("\n", i)
                i = n if j < 0 else j + 1
            continue
        if c == "[":  # 長括號字串；單獨的 [ 留給下面的 operator
            m = re.match(r"\[(=*)\[", text[i:])
            if m:
                close = "]" + m.group(1) + "]"
                j = text.find(close, i + m.end())
                if j < 0:
                    return None
                raw = text[i:j + len(close)]
                out.append(("str", string_value(raw)))
                i = j + len(close)
                continue
        if c in "\"'":
            j = i + 1
            while j < n:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == c:
                    j += 1
                    break
                j += 1
            else:
                return None
            out.append(("str", string_value(text[i:j])))
            i = j
            continue
        if c.isdigit() or (c == "." and i + 1 < n and text[i + 1].isdigit()):
            m = _IR_NUM.match(text, i)
            if not m:
                return None
            raw = m.group(0).replace("_", "")
            try:
                val = float(int(raw, 0)) if raw.lower().startswith(("0x", "0b")) else float(raw)
            except ValueError:
                return None
            out.append(("num", str(val)))
            i = m.end()
            continue
        m = _IR_NAME.match(text, i)
        if m:
            w = m.group(0)
            out.append(("kw", w) if w in _IR_KEYWORDS else ("name", w))
            i = m.end()
            continue
        for op in _IR_OPS:
            if text.startswith(op, i):
                out.append(("op", op))
                i += len(op)
                break
        else:
            return None
    return out


class _Frame:
    __slots__ = ("opener", "fn_depth", "parent", "vars")

    def __init__(self, opener, fn_depth, parent):
        self.opener, self.fn_depth, self.parent = opener, fn_depth, parent
        self.vars = {}


def ir_canonical(text: str):
    """回 {'stream', 'upvalues', 'count'} 或 None（拒絕比對）。stream 的每項是
    (kind, value)：loc/upv 的 value 是「首次宣告順序」的整數，glob/fld 保留原名。"""
    toks = _ir_lex(text)
    if toks is None:
        return None
    n = len(toks)
    frames = [_Frame("root", 0, None)]
    decl, frame_at, table_at = {}, [None] * n, [False] * n
    pending_for, pending_func, param_depth, pending_then = [], 0, 0, 0
    brace_depth, counter = 0, [0]

    def declare(idx, frame):
        name = toks[idx][1]
        if name in frame.vars:
            return
        counter[0] += 1
        frame.vars[name] = counter[0]
        decl[idx] = counter[0]

    i = 0
    while i < n:
        frame_at[i] = frames[-1]
        table_at[i] = brace_depth > 0
        k, v = toks[i]
        if k == "op" and v == "{":
            brace_depth += 1
        elif k == "op" and v == "}":
            brace_depth -= 1
            if brace_depth < 0:
                return None
        if k == "kw":
            if v == "local":
                j = i + 1
                if j < n and toks[j] == ("kw", "function"):
                    if j + 1 < n and toks[j + 1][0] == "name":
                        declare(j + 1, frames[-1])
                    i += 1
                    continue
                while j < n and toks[j][0] == "name":
                    declare(j, frames[-1])
                    j += 1
                    if j < n and toks[j] == ("op", ","):
                        j += 1
                        continue
                    if j < n and toks[j] == ("op", "<"):  # Luau <const> / <close>
                        while j < n and toks[j] != ("op", ">"):
                            j += 1
                        if j >= n:
                            return None
                        j += 1
                        if j < n and toks[j] == ("op", ","):
                            j += 1
                            continue
                    break
                i += 1
                continue
            if v == "for":
                j, names = i + 1, []
                while j < n and toks[j][0] == "name":
                    names.append(j)
                    j += 1
                    if j < n and toks[j] == ("op", ","):
                        j += 1
                        continue
                    break
                if not names:
                    return None
                pending_for.append(names)
                i += 1
                continue
            if v == "function":
                pending_func += 1
                i += 1
                continue
            if v == "if":
                pending_then = 1
                i += 1
                continue
            if v == "elseif":
                pending_then = 2  # 與 if 共用同一個 end，不能再推一層
                i += 1
                continue
            if v == "then":
                if pending_then == 1:
                    frames.append(_Frame("if", frames[-1].fn_depth, frames[-1]))
                pending_then = 0
                i += 1
                continue
            if v == "repeat":  # until 條件看得到本層區域，直到 until 之後才退層
                frames.append(_Frame("repeat", frames[-1].fn_depth, frames[-1]))
                i += 1
                continue
            if v == "until":
                if len(frames) == 1 or frames[-1].opener != "repeat":
                    return None
                frames.pop()
                i += 1
                continue
            if v == "do":
                if pending_for:
                    names = pending_for.pop()
                    frames.append(_Frame("for", frames[-1].fn_depth, frames[-1]))
                    for idx in names:
                        declare(idx, frames[-1])
                else:
                    frames.append(_Frame("do", frames[-1].fn_depth, frames[-1]))
                i += 1
                continue
            if v == "end":
                if len(frames) == 1:
                    return None
                frames.pop()
                i += 1
                continue
        if k == "op":
            if v == "(" and pending_func:  # 函式參數層；function 名仍在上一層解析
                pending_func -= 1
                frames.append(_Frame("function", frames[-1].fn_depth + 1, frames[-1]))
                param_depth += 1
                i += 1
                continue
            if v == ")" and param_depth:
                param_depth -= 1
                i += 1
                continue
        if k == "name" and param_depth:
            declare(i, frames[-1])
        i += 1

    if (len(frames) != 1 or brace_depth or pending_for or pending_func
            or param_depth or pending_then):
        return None

    stream, ups = [], []
    for i, (k, v) in enumerate(toks):
        if k != "name":
            stream.append((k, v))
            continue
        if i in decl:
            stream.append(("loc", decl[i]))
            continue
        prev = toks[i - 1] if i else None
        nxt = toks[i + 1] if i + 1 < n else None
        if prev in (("op", "."), ("op", ":")):  # t.field / t:method 的欄位名不是區域
            stream.append(("fld", v))
            continue
        if (nxt == ("op", "=") and table_at[i]
                and prev in (("op", "{"), ("op", ","))):
            stream.append(("fld", v))  # 表建構子的 key = value（不能把 sp=sp-1 當欄位）
            continue
        fr, cur = frame_at[i], frame_at[i]
        while fr is not None:
            if v in fr.vars:
                cid = fr.vars[v]
                if fr.fn_depth < cur.fn_depth:
                    ups.append(cid)
                    stream.append(("upv", cid))
                else:
                    stream.append(("loc", cid))
                break
            fr = fr.parent
        else:
            stream.append(("glob", v))  # 全域名不參與改名正規化
    return {"stream": tuple(stream), "upvalues": tuple(ups), "count": counter[0]}


def ir_diff(a, b):
    """只用於解釋缺口，不用來判定相等；判定一律看 stream/upvalues 全等。"""
    if a is None or b is None:
        return ["ir_unavailable"]
    dims = []

    def dim_of(tok):
        kind, val = tok
        dim = {"kw": "control", "num": "constants", "str": "constants",
               "glob": "calls", "fld": "calls", "loc": "bindings",
               "upv": "upvalues"}.get(kind)
        if dim is None:
            dim = ("vararg" if val == "..." else "effects" if val in _ASSIGN_OPS
                   else "calls" if val == "(" else "structure")
        return dim

    sa, sb = a["stream"], b["stream"]
    for x, y in zip(sa, sb):
        if x == y:
            continue
        for tok in (x, y):  # 新增的 ... / 常數也要能被點名，不只看答案那一側
            dim = dim_of(tok)
            if dim not in dims:
                dims.append(dim)
    for tok in sa[len(sb):] + sb[len(sa):]:  # zip 看不到的尾段
        dim = dim_of(tok)
        if dim not in dims:
            dims.append(dim)
    if len(sa) != len(sb) and "statements" not in dims:
        dims.append("statements")
    if a["upvalues"] != b["upvalues"] and "upvalues" not in dims:
        dims.append("upvalues")
    return dims


def compare(delivery: str, answer: str, ambiguous: bool = False) -> dict:
    body = strip_report_header(delivery)
    norm = lambda s: s.replace("\r\n", "\n")
    la, ld = literals(answer), literals(body)
    total = sum(la.values())
    cov = (sum((la & ld).values()) / total) if total else 1.0
    ia, id_ = ir_canonical(answer), ir_canonical(body)
    ir_equal = (ia is not None and id_ is not None
                and ia["stream"] == id_["stream"] and ia["upvalues"] == id_["upvalues"])
    ir_state = ("equal" if ir_equal else
                "unavailable" if ia is None or id_ is None else "different")
    diff = [] if ir_equal else ir_diff(ia, id_)
    if norm(body) == norm(answer):
        tier = "T1_exact"
    elif tokens(body) == tokens(answer):
        tier = "T2_tokens"
    elif ir_equal:
        tier = "T3_ir"
    else:
        tier = "T4_literals"
    status = status_of(delivery)
    reasons = []
    if status != "FULLY_RESOLVED":
        reasons.append("header=" + status)
    if tier not in ("T1_exact", "T2_tokens", "T3_ir"):
        reasons.append("no structure-level equality")
    if cov < 1.0:
        reasons.append("literal_coverage=%.4f" % cov)
    if ambiguous:
        reasons.append("ambiguous_delivery")
    verdict = "FULLY_EVIDENCED" if not reasons else "PARTIAL_NOT_PROVEN"
    return {"tier": tier, "literal_coverage": round(cov, 4),
            "answer_literals": total, "delivery_bytes": len(delivery.encode("utf-8", "replace")),
            "ir_equal": ir_equal, "ir_state": ir_state, "ir_diff": diff,
            "benchmark_verdict": verdict, "verdict_reasons": reasons}


# ── 執行 ────────────────────────────────────────────────────────────────────────

def find_delivery(gout: Path, stem: str):
    """交付選取規則：只認 .out.lua，絕不用 max(size)。最終交付在 --out 目錄頂層，
    名字是 <stem>.out.lua 或 <stem>_<引擎>.out.lua（引擎步驟會把名字加長——
    實測 obf.lua 經 ironveil 後交的是 obf_ironveil.out.lua）。嵌套的 deob_output/
    是中繼站，不選。多個候選時取排序第一個並記 ambiguous，不猜哪支比較大。"""
    exact = gout / (stem + ".out.lua")
    if exact.is_file():
        return exact, False
    cands = sorted(f for f in gout.glob("*.out.lua") if f.name.startswith(stem + "_"))
    if not cands:
        return None, False
    return cands[0], len(cands) > 1


def run(work: Path, report: Path, timeout: int, groups=None):
    pairs = build_pairs()
    if groups:
        pairs = [p for p in pairs if p["group"] in groups]
    if work.exists():
        raise SystemExit(f"--work 目錄已存在: {work}（每次要全新目錄，避免讀到上一輪交付）")
    work.mkdir(parents=True)
    by_group = {}
    for p in pairs:
        by_group.setdefault(p["group"], []).append(p)
    results = []
    for g, gps in by_group.items():
        gin = work / g / "input"
        gout = work / g / "out"
        gin.mkdir(parents=True)
        for p in gps:
            shutil.copy2(p["artifact"], gin / p["artifact"].name)
        started = time.time()
        cmd = [sys.executable, str(ROOT / "auto-decompile.py"), str(gin),
               "--no-desktop", "--no-provision", "--out", str(gout)]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=timeout, cwd=str(work / g))
            rc, log = r.returncode, r.stdout + r.stderr
        except subprocess.TimeoutExpired:
            rc, log = -1, f"TIMEOUT after {timeout}s"
        secs = round(time.time() - started, 1)
        (work / g / "run.log").write_text(log, encoding="utf-8")
        for p in gps:
            stem = p["artifact"].stem
            deliv, ambiguous = find_delivery(gout, stem)
            row = {"group": g, "artifact": str(p["artifact"].relative_to(ROOT)),
                   "answer": str(p["answer"].relative_to(ROOT)),
                   "group_rc": rc, "group_secs": secs}
            if ambiguous:
                row["ambiguous_delivery"] = True
            if deliv is not None and deliv.is_file():
                row["delivery_name"] = deliv.name
                dtext = deliv.read_text(encoding="utf-8", errors="replace")
                atext = p["answer"].read_text(encoding="utf-8", errors="replace")
                row.update(compare(dtext, atext, ambiguous))
                row["status"] = status_of(dtext)
            else:
                row.update({"tier": "NO_DELIVERY", "literal_coverage": 0.0,
                            "answer_literals": sum(literals(
                                p["answer"].read_text(encoding="utf-8", errors="replace")).values()),
                            "delivery_bytes": 0, "status": "NO_DELIVERY",
                            "ir_equal": False, "ir_state": "unavailable",
                            "ir_diff": ["no_delivery"],
                            "benchmark_verdict": "PARTIAL_NOT_PROVEN",
                            "verdict_reasons": ["no_delivery"]})
            results.append(row)
            print(f"{g:12s} {p['artifact'].name:36s} {row['tier']:12s} "
                  f"cov={row['literal_coverage']:.3f} {row['status']:18s} "
                  f"{row['benchmark_verdict']}", flush=True)
    tiers = Counter(r["tier"] for r in results)
    covs = [r["literal_coverage"] for r in results]
    summary = {"pairs": len(results), "tiers": dict(tiers),
               "avg_literal_coverage": round(sum(covs) / len(covs), 4) if covs else 0.0,
               "benchmark_verdicts": dict(Counter(r["benchmark_verdict"] for r in results)),
               "ir_equal_pairs": sum(1 for r in results if r.get("ir_equal")),
               "ir_unavailable_pairs": sum(1 for r in results
                                           if r.get("ir_state") == "unavailable"),
               "groups": {g: {"rc": rs[0]["group_rc"], "secs": rs[0]["group_secs"]}
                          for g, rs in ((g, [r for r in results if r["group"] == g])
                                        for g in by_group)}}
    out = {"generated": time.strftime("%Y-%m-%dT%H:%M:%S"), "tool": "tools/benchmark_pairs.py",
           "note": ("T1 逐位元組；T2 token 逐個；T3 為區域變數依首次宣告重新編號後的 IR 相等"
                    "（改名不敏感）；T4 只剩字面值覆蓋率。FULLY_EVIDENCED 需 FULLY_RESOLVED "
                    "檔頭 + T3 以上 + cov=1 + 無歧義交付，量測結論不代替交付檔頭"),
           "summary": summary, "pairs": results}
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    print(f"report -> {report}")
    return 0


def main():
    ap = argparse.ArgumentParser(description="fixture ground-truth benchmark")
    ap.add_argument("--work", required=True, help="全新工作目錄（絕對路徑）")
    ap.add_argument("--report", required=True, help="JSON 報告路徑（絕對路徑）")
    ap.add_argument("--timeout", type=int, default=900, help="每群組上限秒數")
    ap.add_argument("--groups", default="", help="逗號分隔，只跑這幾群")
    a = ap.parse_args()
    for v in (a.work, a.report):
        if not Path(v).is_absolute():
            raise SystemExit("--work/--report 要絕對路徑")
    return run(Path(a.work), Path(a.report), a.timeout,
               set(a.groups.split(",")) - {""} if a.groups else None)


if __name__ == "__main__":
    raise SystemExit(main())
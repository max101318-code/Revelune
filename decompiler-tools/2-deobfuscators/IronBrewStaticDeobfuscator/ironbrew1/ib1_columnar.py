"""IronBrew1「columnar VM」變體：dispatch 解析、handler 分類、執行期擷取傾印解析與反組譯。

這類變體（樣本 `001_vm_like_dispatch-ib1.lua`）的特徵：
  * VM 迴圈是 `while true do cz=co[dh]; if cz<=N then if cz>=M then ...` 的二元範圍樹；
  * 指令不是記錄表，而是多條平行欄位：opcode 在 `co[dh]`，運算元在 `cm/cl/cr/cn[dh]`；
  * payload 由內嵌的 CFF/VM 化 deserializer 解碼（非純 ASCII85），靜態管線吃不下；
  * 常數字串表 `bw` 會由另一段 VM 程式在執行期才填入，所以必須在執行結束後才快照。

因此本模組只做「靜態 + 執行期擷取」的**反組譯**（不保證原始碼級還原），
由 `tools/ib1_runtime_deob.py` 呼叫；執行受保護腳本的工作由 Lua 沙盒負責。
"""
from __future__ import annotations

import re

from ib1_parser import _find_matching_end, _tokenize

# ---------------------------------------------------------------------------
# 1. dispatch 樹解析：opcode -> handler 原始碼
# ---------------------------------------------------------------------------

_DISP_HEAD = re.compile(r"while\s+true\s+do\s+(\w+)\s*=\s*(\w+)\[(\w+)\]\s*;")
_CMP_COND = re.compile(r"^cz$")


def _find_top(tokens, a, b, words):
    depth = 0
    expect_do = 0
    for k in range(a, b):
        t = tokens[k]
        if t in ("for", "while"):
            depth += 1
            expect_do += 1
        elif t == "do":
            if expect_do > 0:
                expect_do -= 1
            else:
                depth += 1
        elif t in ("if", "function", "repeat"):
            depth += 1
        elif t in ("end", "until"):
            depth -= 1
        elif depth == 0 and t in words:
            return k
    return -1


def _is_dispatch_cond(tokens, a, b, op_var):
    """`<op_var> (<=|>=|<|>|==|~=) <number>` -> (op, n) 或 None"""
    cond = tokens[a:b]
    if len(cond) == 3 and cond[0] == op_var and cond[1] in ("<=", ">=", "<", ">", "==", "~=") and re.match(r"^\d+$", cond[2]):
        return cond[1], int(cond[2])
    return None


def parse_columnar_dispatch(src: str, root_max: int = 1200):
    """回傳 (handlers: dict[int, str], info: dict)。

    對 `while true do <op>=<arr>[<pc>]; if <op><=N then ...` 的二元範圍樹做遞迴走訪，
    把每個葉節點的 handler 原始碼對應到它所覆蓋的 opcode 範圍。
    """
    m = _DISP_HEAD.search(src)
    if not m:
        raise ValueError("IronBrew1 columnar dispatch: `while true do cz=co[dh]` not found")
    op_var, op_arr, pc_var = m.group(1), m.group(2), m.group(3)
    start = m.start()
    toks, spans = _tokenize(src[start:])
    end_tok = _find_matching_end(toks, 0)
    if end_tok == -1:
        raise ValueError("IronBrew1 columnar dispatch: loop end not found")
    body = src[start:start + spans[end_tok][0]]
    btoks, bspans = _tokenize(body)
    i = 0
    while i < len(btoks) and btoks[i] != ";":
        i += 1
    i += 1

    handlers: dict[int, str] = {}
    wide_leaves: list[tuple[int, int, str]] = []

    def leaf_code(a, b):
        if a >= b:
            return ""
        return body[bspans[a][0]:bspans[b - 1][1]].strip()

    def parse_range(a, b, lo, hi):
        if lo > hi or a >= b:
            return
        if btoks[a] == "if":
            then_k = _find_top(btoks, a + 1, b, ("then",))
            if then_k != -1:
                cmp = _is_dispatch_cond(btoks, a + 1, then_k, op_var)
                if cmp:
                    op, n = cmp
                    e_k = _find_matching_end(btoks, a)
                    else_k = _find_top(btoks, then_k + 1, e_k, ("else", "elseif"))
                    if else_k == -1:
                        branches = [((lo, hi), (then_k + 1, e_k))]
                    else:
                        branches = [((lo, hi), (then_k + 1, else_k)), ((lo, hi), (else_k + 1, e_k))]
                    # 先算每個分支的 opcode 範圍
                    if op == "<=":
                        r1, r2 = (lo, min(hi, n)), (max(lo, n + 1), hi)
                    elif op == ">=":
                        r1, r2 = (max(lo, n), hi), (lo, min(hi, n - 1))
                    elif op == "<":
                        r1, r2 = (lo, min(hi, n - 1)), (max(lo, n), hi)
                    elif op == ">":
                        r1, r2 = (max(lo, n + 1), hi), (lo, min(hi, n))
                    elif op == "==":
                        r1, r2 = (max(lo, n), min(hi, n)), (lo, hi)
                    else:  # ~=
                        r1, r2 = (lo, hi), (max(lo, n), min(hi, n))
                    if else_k == -1:
                        _handle_branch(then_k + 1, e_k, r1)
                    else:
                        _handle_branch(then_k + 1, else_k, r1)
                        _handle_branch(else_k + 1, e_k, r2)
                    return
        # 非 dispatch 的 if（或單一 handler）：整段就是 handler
        code = leaf_code(a, b)
        if hi - lo > 1:
            wide_leaves.append((lo, hi, code))
        for v in range(lo, hi + 1):
            handlers.setdefault(v, code)

    def _handle_branch(x, y, r):
        if r[0] > r[1] or x >= y:
            return
        if btoks[x] == "if":
            tk = _find_top(btoks, x + 1, y, ("then",))
            if tk != -1 and _is_dispatch_cond(btoks, x + 1, tk, op_var):
                parse_range(x, y, r[0], r[1])
                return
        code = leaf_code(x, y)
        if r[1] - r[0] > 1:
            wide_leaves.append((r[0], r[1], code))
        for v in range(r[0], r[1] + 1):
            handlers.setdefault(v, code)

    parse_range(i, len(btoks), 0, root_max)
    info = {
        "op_var": op_var,
        "op_arr": op_arr,
        "pc_var": pc_var,
        "handlers": len(handlers),
        "distinct_handlers": len(set(handlers.values())),
        "wide_leaves": len(wide_leaves),
    }
    return handlers, info


# ---------------------------------------------------------------------------
# 2. handler 語意分類（盡力而為；認不出就回 RAW）
# ---------------------------------------------------------------------------

_COL = r"(?:cm|cl|cr|cn)"
_REG = r"dc\[(?:cm|cl|cr|cn)\[dh\]\]"


def _norm(code: str) -> str:
    return re.sub(r"\s+", " ", code or "").strip().rstrip(";").strip()


def classify_columnar_handler(code: str) -> str:
    s = _norm(code)
    if not s:
        return "NOOP"
    # 自修改 opcode
    if s.startswith("co[dh]="):
        return "SELF_MOD"
    # 跳躍
    if re.match(rf"^dh={_COL}\[dh\]$", s):
        return "JMP"
    if s == "do return end":
        return "RETURN0"
    if re.match(r"^do return dc\[(?:cm|cl|cr|cn)\[dh\]\] end$", s):
        return "RETURN"
    if re.match(rf"^if dc\[{_COL}\[dh\]\] then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIF"
    if re.match(rf"^if not dc\[{_COL}\[dh\]\] then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIFNOT"
    if re.match(rf"^if dc\[{_COL}\[dh\]\]==nil or dc\[{_COL}\[dh\]\]==false then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIFNOT"
    if re.match(rf"^if dc\[{_COL}\[dh\]\]~=nil and dc\[{_COL}\[dh\]\]~=false then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIF"
    if re.match(rf"^if not\(dc\[{_COL}\[dh\]\]==nil or dc\[{_COL}\[dh\]\]==false\) then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIF"
    if re.match(rf"^if not\(dc\[{_COL}\[dh\]\]~=nil and dc\[{_COL}\[dh\]\]~=false\) then dh={_COL}\[dh\]\s*;?\s*end$", s):
        return "JMPIFNOT"
    if re.match(r"^local \w+=\w+\[dh\] local \w+=\w+\[dh\] local \w+=dc\[\w+\] if not \w+ then dh=\w+\s*;?\s*end$", s):
        return "JMPIFNOT"
    # 常數 / 名稱 / 全域
    if re.match(rf"^dc\[{_COL}\[dh\]\]=bw\[{_COL}\[dh\]\]$", s):
        return "LOADK"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=bw$", s):
        return "LOAD_CONST_TABLE"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=bn$", s):
        return "LOAD_BN"
    if re.match(rf"^local \w+={_COL}\[dh\] dc\[{_COL}\[dh\]\]=br\[\w+\]$", s):
        return "LOADK_CELL"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=br\[{_COL}\[dh\]\]$", s):
        return "LOADK_CELL"
    if re.match(rf"^local \w+={_COL}\[dh\] br\[\w+\]\[1\]=dc\[{_COL}\[dh\]\]$", s):
        return "STORE_CELL"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=bs\[bw\[{_COL}\[dh\]\]\]$", s):
        return "GETGLOBAL"
    if re.match(rf"^bs\[bw\[{_COL}\[dh\]\]\]=dc\[{_COL}\[dh\]\]$", s):
        return "SETGLOBAL"
    if re.match(rf"^dl=bs\[bw\[{_COL}\[dh\]\]\]$", s):
        return "GETGLOBAL_TMP"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=cp\[2\]$", s):
        return "LOADK_SPECIAL"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=bz$", s):
        return "LOADK_BZ"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=nil$", s):
        return "LOADNIL"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=(true|false)$", s):
        return "LOADBOOL"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=\d+$", s):
        return "LOADK_IMM"
    # 移動
    if re.match(rf"^dc\[{_COL}\[dh\]\]=dc\[{_COL}\[dh\]\]$", s):
        return "MOVE"
    # 表
    if re.match(rf"^dc\[{_COL}\[dh\]\]=\{{\}}$", s):
        return "NEWTABLE"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=dc\[{_COL}\[dh\]\]\[dc\[{_COL}\[dh\]\]\]$", s):
        return "GETTABLE"
    if re.match(rf"^dc\[{_COL}\[dh\]\]\[dc\[{_COL}\[dh\]\]\]=dc\[{_COL}\[dh\]\]$", s):
        return "SETTABLE"
    if re.match(rf"^dc\[{_COL}\[dh\]\]\[1\]=dc\[{_COL}\[dh\]\]$", s):
        return "SETIDX1"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=\{{\[dc\[{_COL}\[dh\]\]\]\}}$", s) or re.match(rf"^local \w+={_COL}\[dh\] dc\[\w+\]=\{{\[dc\[\w+\]\]\}}$", s):
        return "SETLIST1"
    if re.match(rf"^local \w+={_COL}\[dh\] dc\[{_COL}\[dh\]\]=\{{dc\[\w+\]\}}$", s):
        return "SETLIST1"
    # 算術
    for sym, name in (("+", "ADD"), ("-", "SUB"), ("*", "MUL"), ("/", "DIV"), ("%", "MOD"), ("^", "POW")):
        esc = re.escape(sym)
        if re.match(rf"^dc\[{_COL}\[dh\]\]=dc\[{_COL}\[dh\]\]{esc}dc\[{_COL}\[dh\]\]$", s):
            return name
        if re.match(rf"^dl=dl{esc}dc\[{_COL}\[dh\]\]$", s):
            return "TMP_" + name
    if re.match(rf"^dc\[{_COL}\[dh\]\]=-dc\[{_COL}\[dh\]\]$", s):
        return "UNM"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=not dc\[{_COL}\[dh\]\]$", s):
        return "NOT"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=#dc\[{_COL}\[dh\]\]$", s):
        return "LEN"
    if re.match(rf"^dc\[{_COL}\[dh\]\]=not\(dc\[{_COL}\[dh\]\]==dc\[{_COL}\[dh\]\]\)$", s):
        return "NEQ"
    for sym, name in (("==", "EQ"), ("~=", "NEQ"), ("<", "LT"), (">", "GT"), ("<=", "LE"), (">=", "GE")):
        esc = re.escape(sym)
        if re.match(rf"^dc\[{_COL}\[dh\]\]=dc\[{_COL}\[dh\]\]{esc}dc\[{_COL}\[dh\]\]$", s):
            return name
    if re.match(rf"^for \w+={_COL}\[dh\],{_COL}\[dh\] do dc\[\w+\]=nil\s*;?\s*end$", s):
        return "LOADNIL_RANGE"
    # FORLOOP
    if re.match(r"^local \w+=\w+\[dh\] local \w+=dc\[\w+\]\+dc\[\w+\+2\] dc\[\w+\]=\w+ if \w+<=dc\[\w+\+1\] then dc\[\w+\],dh=\w+,\w+ end$", s):
        return "FORLOOP"
    # 閉包
    if re.search(r"=bm\(\w+,nil,bs\)", s):
        return "CLOSURE"
    # 常數表填充呼叫（bn[marker](bw, cd[0])）
    if re.match(r"^local \w+=cd\[cm\[dh\]\] if not \w+\[cn\[dh\]\] then bn\[cl\[dh\]\]\(bw,\w+\) end$", s):
        return "BOOTSTRAP"
    # 堆疊
    if re.match(rf"^local \w+={_COL}\[dh\] local \w+=dc\[\w+\] cv=cv\+1 cu\[cv\]=\w+$", s):
        return "PUSH"
    if re.match(rf"^cv={_COL}\[dh\]$", s):
        return "SET_CV"
    if re.search(r"cv=cv-\d+ .*cu\[cv", s) or re.search(r"=cu\[cv\]", s):
        return "STACK_CALL"
    if re.search(r"for \w+=\w+,\w+ do cu\[\w+\]=dc\[\w+\]", s):
        return "PUSH_RANGE"
    # 暫存器搬移（指令切割用）
    if re.match(r"^(da|de|df|dg|dd|dl|cw|cx|bk)=\w+\[dh\]$", s):
        return "TMP_LOAD"
    if re.match(r"^(da|de|df|dg|dd|dl|cw|cx|bk)=dc\[\w+\]$", s):
        return "TMP_LOAD"
    if re.match(r"^(da|de|df|dg|dd|dl|cw|cx|bk)=1$", s):
        return "TMP_LOAD"
    if re.match(r"^dc\[(da|de|df|dg|dd|dl|cw|cx|bk)\]=bw\[(da|de|df|dg|dd|dl|cw|cx|bk)\]$", s):
        return "TMP_LOADK"
    if re.match(r"^dc\[(da|de|df|dg|dd|dl|cw|cx|bk)\]=br\[(da|de|df|dg|dd|dl|cw|cx|bk)\]$", s):
        return "TMP_LOAD_CELL"
    if re.match(r"^dh=(da|de|df|dg|dd|dl|cw|cx|bk)$", s):
        return "TMP_JMP"
    # ---- 2026-12-27 追加：以「暫存器運算式」泛化 ----------------------------------
    # 原本規則只認 cm[dh] 直寫、單一別名；實測（001_vm_like_dispatch-ib1.lua）有大量
    # dl=dc[cm[dh]] / dc[cn[dh]]=dl / cv=cv+1 cu[cv]=dl / 兩步搬運等別名寫法仍是 RAW。
    R = rf"(?:{_COL}\[dh(?:[+-]\d+)?\]|\w+)"
    D = rf"dc\[(?:{_COL}\[dh(?:[+-]\d+)?\]|\w+(?:[+-]\d+)?)\]"
    # 暫存器 dl / 呼叫堆疊
    if re.match(rf"^dl={D}$", s):
        return "TMP_LOAD"
    if re.match(r"^dl=#dl$", s):
        return "TMP_LEN"
    if re.match(r"^dl=not dl$", s):
        return "TMP_NOT"
    if re.match(r"^dl=-dl$", s):
        return "TMP_UNM"
    if re.match(r"^cv=cv\+1 cu\[cv\]=\w+$", s):
        return "PUSH"
    if re.match(r"^dd=dd\+1 dk\[dd\]=de de=cv$", s):
        return "PUSH_FRAME"
    if re.match(rf"^{D}=dl$", s):
        return "TMP_STORE"
    if re.match(rf"^{D}=cn\[dh\]$", s):
        return "LOADK_FIELD"
    if re.match(rf"^{D}=dh\+{R}$", s):
        return "LOAD_PC"
    if re.match(rf"^{D}=cp\[\d+\]$", s):
        return "LOADK_SPECIAL"
    if re.match(rf"^{D}=not\({D}~={D}\)$", s):
        return "NEQ"
    if re.match(rf"^{D}={D}=={D}$", s):
        return "TMP_EQ"
    if re.match(rf"^{D}=bw\[{R}\]$", s):
        return "LOADK"
    if re.match(rf"^{D}=br\[{R}\]$", s):
        return "LOADK_CELL"
    if re.match(rf"^{D}={D}\[1\]$", s):
        return "GETIDX1"
    if re.match(rf"^{D}=\{{{D}\}}$", s):
        return "SETLIST1"
    if re.match(rf"^{D}=\{{\}}$", s):
        return "NEWTABLE"
    if re.match(r"^if dc\[\w+\] then dh=\w+\s*;?\s*end$", s):
        return "TMP_JMPIF"
    if re.match(r"^\w+\[\w+\]=\w+$", s):
        return "TMP_STORE"
    if re.match(r"^\w+=\w+$", s):
        return "TMP_MOVE"
    # 兩步搬運 / 載入
    if re.match(rf"^local \w+,\w+={R},{R} local \w+={D} dc\[\w+\]=\w+\[1\]$", s):
        return "GETIDX1"
    if re.match(rf"^local \w+={R} dc\[\w+\]=\{{{D}\}}$", s):
        return "SETLIST1"
    if re.match(rf"^local \w+={R}\s*;?\s*local \w+=br\[\w+\]\s*;?\s*dc\[{R}\]=\w+\[1\]$", s):
        return "LOADK_CELL"
    if re.match(rf"^bk={R} local \w+=bo\(bp\) local \w+=bo\(bp\) local \w+=\w+ dc\[\w+\]=br\[\w+\]$", s):
        return "LOADK_CELL"
    if re.match(rf"^(?:cx|df)={R}\s*;?\s*dg={R}\s*;?\s*dc\[\w+\]=bw\[\w+\]$", s):
        return "LOADK_TMP"
    if re.match(rf"^df={R}\s*;?\s*dc\[\w+\]=bw\[{R}\]$", s):
        return "LOADK_TMP"
    # 常數表（含名稱表）延遲填充
    if re.match(rf"^local \w+,\w+={R},{R} local \w+=cd\[\w+\] local \w+=\{{\}} for \w+=1,#\w+ do \w+\[\w+\]=bw\[\w+\[\w+\]\] end dc\[\w+\]=\w+$", s):
        return "LOAD_CONST_TABLE"
    if re.match(rf"^local \w+,\w+={R},{R} local \w+=cd\[\w+\] local \w+=\{{\}} for \w+=1,#\w+,2 do \w+\[bw\[\w+\[\w+\]\]\]=bw\[\w+\[\w+\+1\]\] end dc\[\w+\]=\w+$", s):
        return "LOAD_CONST_MAP"
    if re.match(rf"^local \w+=#{R}\s*;?\s*for \w+=1,\w+ do dc\[{R}\[\w+\]\]=bw\[{R}\[\w+\]\]\s*;?\s*end$", s):
        return "LOADK_MULTI"
    # 算術 + 跳躍（superoperator 內聯）
    if re.match(rf"^local \w+={R}\s*;?\s*local \w+={D}\s*;?\s*local \w+={D}\s*;?\s*dc\[\w+\]=\w+- \w+\s*;?\s*dh={R}$", s):
        return "SUB_JMP"
    if re.match(rf"^local \w+={R}\s*;?\s*local \w+={D}\s*;?\s*local \w+={D}\s*;?\s*dc\[\w+\]=\w+\+ \w+\s*;?\s*dh={R}$", s):
        return "ADD_JMP"
    if re.match(rf"^local \w+={R}\s*;?\s*local \w+={D}\s*;?\s*local \w+={D}\s*;?\s*dc\[\w+\]=\w+-\w+\s*;?\s*dh={R}$", s):
        return "SUB_JMP"
    if re.match(rf"^local \w+={R}\s*;?\s*local \w+={D}\s*;?\s*local \w+={D}\s*;?\s*dc\[\w+\]=\w+\+\w+\s*;?\s*dh={R}$", s):
        return "ADD_JMP"
    # FORLOOP（泛化：計數器與跳躍欄位可以是任何暫存器別名）
    if re.match(rf"^local \w+={R} local \w+={D}\+{D} dc\[\w+\]=\w+ if \w+<={D} then dc\[{R}\],dh=\w+,{R} end$", s):
        return "FORLOOP"
    # 呼叫家族
    if re.match(rf"^local \w+={R}\s*;?\s*dc\[\w+\]=dc\[\w+\]\(dc\[\w+\+1\],dc\[\w+\+2\]\)$", s):
        return "CALL2"
    if re.match(rf"^local \w+={R}\s*;?\s*dc\[\w+\]\(dc\[\w+\+1\],dc\[\w+\+2\]\)$", s):
        return "CALL_STMT"
    if re.match(rf"^local \w+={R}\s*;?\s*dc\[\w+\]\(dc\[\w+\+1\],dc\[\w+\+2\],dc\[\w+\+3\]\)$", s):
        return "CALL_STMT3"
    if re.match(rf"^local \w+,\w+=dc\[\w+\],dc\[\w+\] \w+\(\w+\)$", s):
        return "CALL1"
    if re.match(rf"^local \w+={R}\s*;?\s*dc\[\w+\],dc\[\w+\+1\],dc\[\w+\+2\]=dc\[\w+\]\(dc\[\w+\+1\]\)$", s):
        return "CALL1_MULTI"
    if re.search(r"cv=\w+-5 dc\[\w+\],dc\[\w+\+1\],dc\[\w+\+2\]=\w+\(", s):
        return "CALL4_MULTI"
    if re.search(r"cv=\w+ local \w+=dk\[dd\] dd=dd-1 de=\w+ or 0$", s) and "bl(cu," in s:
        return "CALL_MULTI_RET"
    if re.search(r"if \w+==1 then \w+\(bl\(cu,", s):
        return "CALL_DISPATCH"
    if re.match(r"^for \w+=1,bx do dc\[\w+\]=o\(\w+,\.\.\.\)\s*;?\s*end$", s):
        return "VARARG"
    if re.match(r"^do for \w+=da,1,-1 do ", s):
        return "CLOSE_UPVALS"
    # 表 / 列表
    if re.match(rf"^dc\[\({R}-{R}\)\]\[{D}\]={D}$", s):
        return "SETTABLE"
    if re.match(rf"^local \w+,\w+={R},\(?{R}\*\d+\)? local \w+={D} for \w+=1,.+ do \w+\[\w+\+\w+\]=dc\[\w+\+\w+\] end$", s):
        return "SETLIST"
    if re.match(rf"^{D}={D}\[{D}\]\s*;?\s*{D}=bw\[{R}\]\s*;?\s*dh=dh\+1$", s):
        return "GETTABLE_LOADK"
    if re.match(rf"^{D}=bw\[{R}\]\s*;?\s*{D}={D}\[{D}\]\s*;?\s*dh=dh\+1$", s):
        return "LOADK_GETTABLE"
    # 閉包（捕獲 upvalue）
    if re.match(rf"^local \w+,\w+={R},{R} local \w+=cf\[\w+\] local \w+=\w+\[39022\]", s):
        return "CLOSURE"
    if "cf[" in s and "[39022]" in s and re.search(r"\bbj\(", s):
        return "CLOSURE"
    # 2026-12-27 追加（第二批）
    if re.match(rf"^{D}={R}$", s):
        return "LOADK_FIELD"
    if re.match(rf"^{D}\[{D}\]={D}$", s):
        return "SETTABLE"
    if re.match(rf"^dc\[{R}\]\[{D}\]=dc\[\({R}\+{R}\)\]$", s):
        return "SETTABLE"
    if re.match(rf"^de={R}\s*;?\s*dl={R}\s*;?\s*da=de\s*;?\s*dc\[\w+\]=br\[\w+\]$", s):
        return "LOADK_CELL"
    if re.match(r"^cw=\{\}\s*;?\s*for \w+=1,#de do cw\[\w+\]=bw\[de\[\w+\]\] end$", s):
        return "LOAD_CONST_TABLE"
    if re.match(r"^dl,cw=cx,dd\s*;?\s*de=cd\[cw\]$", s):
        return "TMP_LOAD"
    if re.search(r"cv=\w+-5 dc\[\w+\]=\w+\(", s):
        return "CALL4"
    if re.match(rf"^local \w+,\w+={D},{D} \w+\(\w+\)$", s):
        return "CALL1"
    # superoperator（一個 handler 內含多個子運算，依第三欄分派）
    if re.match(rf"^local \w+=dh if {R}==\d+ then .*if \w+\[\w+\+1\]==\d+", s):
        return "SUPER_OP"
    return "RAW"


# ---------------------------------------------------------------------------
# 3. 擷取傾印（S 式）解析
# ---------------------------------------------------------------------------

class _DumpParser:
    def __init__(self, s: str):
        self.s = s
        self.i = 0

    def parse(self):
        v = self.val()
        if self.i != len(self.s):
            raise ValueError(f"capture dump: trailing data at {self.i}")
        return v

    def val(self):
        s, i = self.s, self.i
        c = s[i]
        if c == "S":
            if s[i + 1] != "(":
                raise ValueError("bad S token")
            j = s.index(")", i + 2)
            n = int(s[i + 2:j])
            if s[j + 1] != '"':
                raise ValueError("bad S string")
            k = j + 2
            buf = bytearray()
            while True:
                ch = s[k]
                if ch == '"':
                    break
                if ch == "\\":
                    buf.append(int(s[k + 1:k + 4]))
                    k += 4
                else:
                    buf.append(ord(ch))
                    k += 1
            self.i = k + 1
            out = bytes(buf).decode("utf-8", "surrogateescape")
            if len(out) != n:
                # 非 UTF-8 位元組被 replace 成 U+FFFD 會改變長度，這裡不強制
                pass
            return out
        if c == "N":
            m = re.match(r"N(-?\d+)", s[i:])
            self.i += len(m.group(0))
            return int(m.group(1))
        if s.startswith("FN", i):
            self.i += 2
            return "<fn>"
        if s.startswith("REF", i):
            self.i += 3
            return "<ref>"
        if c == "F":
            m = re.match(r"F([^\s,}\]]+)", s[i:])
            self.i += len(m.group(0))
            t = m.group(1)
            try:
                return float(t)
            except ValueError:
                return t
        if c == "B":
            self.i += 2
            return s[i + 1] == "1"
        if c == "Z":
            self.i += 1
            return None
        if c == "A":
            j = s.index("{", i)
            head = s[i + 1:j]
            if "+" in head:
                mini, n = head.split("+")
                mini, n = int(mini), int(n)
            else:
                mini, n = 1, int(head)
            self.i = j + 1
            out = {}
            for k in range(n):
                if s[self.i] == ",":
                    self.i += 1
                out[mini + k] = self.val()
            if s[self.i] != "}":
                raise ValueError("bad A end")
            self.i += 1
            return out
        if c == "T":
            j = s.index("{", i)
            n = int(s[i + 1:j])
            self.i = j + 1
            out = {}
            for _ in range(n):
                if s[self.i] == ",":
                    self.i += 1
                k = self.val()
                if s[self.i] != "=":
                    raise ValueError("bad T kv")
                self.i += 1
                v = self.val()
                if isinstance(k, (dict, list)):
                    k = str(k)
                out[k] = v
            if s[self.i] != "}":
                raise ValueError("bad T end")
            self.i += 1
            return out
        raise ValueError(f"bad token {c!r} at {i}: {s[i:i + 40]!r}")


def parse_capture_dump(text: str):
    return _DumpParser(text).parse()


# ---------------------------------------------------------------------------
# 4. 反組譯
# ---------------------------------------------------------------------------

def _short(v, n=60):
    if isinstance(v, str):
        r = repr(v)
        return r if len(r) <= n else r[:n - 3] + "..."
    if isinstance(v, float):
        return f"{v:.6g}"
    if isinstance(v, dict):
        return "{...}"
    return str(v)


def _as_int(v):
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return int(v)
    return 0


def _subst_handler(code: str, cm, cl, cr, cn, bw, maxlen=110):
    """把 handler 原始碼中的 cm/cl/cr/cn[dh] 換成實際運算元，bw[N] 換成常數值。"""
    vals = {"cm": cm, "cl": cl, "cr": cr, "cn": cn}
    s = code
    for name, v in vals.items():
        s = s.replace(f"{name}[dh]", str(v))
    # 常數解析：bw[<int>]
    def rep_bw(m):
        idx = int(m.group(1))
        if isinstance(bw, dict) and idx in bw:
            return "bw[" + str(idx) + "=" + _short(bw[idx], 40) + "]"
        return m.group(0)
    s = re.sub(r"bw\[(\d+)\]", rep_bw, s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > maxlen:
        s = s[:maxlen - 3] + "..."
    return s


def _chunk_title(idx, v):
    ci = v.get("ci") or {}
    ca = v.get("ca") or {}
    bw = v.get("bw") or {}
    br = v.get("br") or {}
    cd = v.get("cd") or {}
    cf = v.get("cf") or {}
    bx = v.get("bx", 0)
    by = v.get("by")
    n = len(ci.get(_as_int(ca.get(1)), {}) or {}) if isinstance(ci, dict) else 0
    # 實際指令數以 opcode 欄位為準
    co = ci.get(_as_int(ca.get(1)), {}) if isinstance(ci, dict) else {}
    ninstr = len(co) if isinstance(co, dict) else 0
    return (f"-- proto #{idx}: {ninstr} instrs, params={bx}, vararg={bool(by)}, "
            f"consts={len(bw) if isinstance(bw, dict) else 0}, cells={len(br) if isinstance(br, dict) else 0}, "
            f"upvals={len(cd) if isinstance(cd, dict) else 0}, children={len(cf) if isinstance(cf, dict) else 0}")


def disassemble_vm_capture(v: dict, handlers: dict[int, str], idx: int = 0, max_instr: int = 0):
    lines = []
    ci = v.get("ci") or {}
    ca = v.get("ca") or {}
    bw = v.get("bw") if isinstance(v.get("bw"), dict) else {}
    # 欄位對應（1-based，依 bm 內 `local co=ci[ca[1]]` 的固定順序）
    # co=ca[1], cl=ca[2], cn=ca[3], cr=ca[4], cm=ca[5], ck=ca[6], cq=ca[7], cj=ca[8]
    co = ci.get(_as_int(ca.get(1)), {})
    cl = ci.get(_as_int(ca.get(2)), {})
    cn = ci.get(_as_int(ca.get(3)), {})
    cr = ci.get(_as_int(ca.get(4)), {})
    cm = ci.get(_as_int(ca.get(5)), {})
    if not isinstance(co, dict) or not co:
        return [f"-- proto #{idx}: (no instruction columns captured)"]
    pcs = sorted(k for k in co.keys() if isinstance(k, int))
    lines.append(_chunk_title(idx, v))
    for n, pc in enumerate(pcs):
        if max_instr and n >= max_instr:
            lines.append(f"  ... ({len(pcs) - max_instr} more instructions omitted)")
            break
        op = _as_int(co.get(pc))
        code = handlers.get(op, "")
        kind = classify_columnar_handler(code) if code else "INVALID"
        a, b, c, d = _as_int(cm.get(pc)), _as_int(cl.get(pc)), _as_int(cr.get(pc)), _as_int(cn.get(pc))
        txt = _subst_handler(code, a, b, c, d, bw)
        lines.append(f"  {pc:4d} | op={op:<4d} | {kind:<12s} | {txt}")
    return lines


def build_report(handlers, dispatch_info, captures, payload_len=None):
    """captures: [(name, value)]；回傳可寫入輸出檔的反組譯報告字串。"""
    vm_list = [(n, v) for (n, v) in captures if n == "vm"]
    used_ops = set()
    total = 0
    classified = 0
    for _n, v in vm_list:
        ci = v.get("ci") or {}
        ca = v.get("ca") or {}
        co = ci.get(_as_int(ca.get(1)), {}) if isinstance(ci, dict) else {}
        if not isinstance(co, dict):
            continue
        for op in co.values():
            op = _as_int(op)
            used_ops.add(op)
            total += 1
            if classify_columnar_handler(handlers.get(op, "")) not in ("RAW", "INVALID"):
                classified += 1
    out = []
    out.append("-- IronBrew1 columnar VM — runtime-assisted disassembly (PARTIAL)")
    out.append("-- 這是 VM 位元組碼的反組譯（每條指令 = 原始 handler 程式碼 + 語意標籤），不是原始碼級還原；")
    out.append("-- 變數名為 VM 內部名（dc=暫存器, bw=常數/名稱表, br=boxed cell, bs=全域環境, co/cm/cl/cr/cn=指令欄位）。")
    out.append(f"-- dispatch: opcode 欄位 {dispatch_info.get('op_arr')}, 解析到 {dispatch_info.get('distinct_handlers')} 種 handler；"
               f"本次執行用到 {len(used_ops)} 個 opcode 值、{total} 條指令，其中 {classified} 條已自動標上語意")
    if payload_len is not None:
        out.append(f"-- 已由沙盒執行解碼 payload: {payload_len} bytes")
    out.append("")
    for i, (_n, v) in enumerate(vm_list, 1):
        out.extend(disassemble_vm_capture(v, handlers, idx=i))
        out.append("")
    return "\n".join(out) + "\n"

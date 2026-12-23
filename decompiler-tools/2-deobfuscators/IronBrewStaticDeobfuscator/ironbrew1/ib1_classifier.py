import re


def _norm_handler(code, vars_info, inst_keys):
    s = re.sub(r"\s+", " ", code).strip()
    inst = vars_info["inst"]
    s = re.sub(rf"\b{re.escape(inst)}\[{inst_keys['a']}\]", "INST_A", s)
    s = re.sub(rf"\b{re.escape(inst)}\[{inst_keys['b']}\]", "INST_B", s)
    s = re.sub(rf"\b{re.escape(inst)}\[{inst_keys['c']}\]", "INST_C", s)
    if inst_keys.get("d") is not None:
        s = re.sub(rf"\b{re.escape(inst)}\[{inst_keys['d']}\]", "INST_D", s)
    if inst_keys.get("e") is not None:
        s = re.sub(rf"\b{re.escape(inst)}\[{inst_keys['e']}\]", "INST_E", s)
    return s


def classify_handlers(vm_info, inst_keys):
    vars_info = vm_info["vars"]
    pc = re.escape(vars_info["pc"])
    env = re.escape(vars_info["env"]) if vars_info.get("env") else None
    regs = re.escape(vars_info["regs"]) if vars_info.get("regs") else None
    consts = re.escape(vars_info["consts"]) if vars_info.get("consts") else None

    classified = {}
    for op_id, code in sorted(vm_info["handlers"].items()):
        s = _norm_handler(code, vars_info, inst_keys).rstrip(";").strip()
        kind = _classify_one(s, pc, env, regs, consts)
        classified[op_id] = (kind, code)
    return classified


def _classify_one(s, pc, env, regs, consts):
    r_pat = regs if regs else r"\w+"
    k_pat = consts if consts else r"\w+"

    if re.match(rf"^{pc}\s*=\s*INST_B$", s):
        return "JMP"
    if re.match(r"^do\s+return\s*end$", s):
        return "RETURN0"
    if re.match(rf"^do\s+return\s+{r_pat}\[INST_A\]\s*;?\s*end$", s):
        return "RETURN1"
    if re.search(r"do\s+return\s+.*end$", s):
        return "RETURN"
    if env and re.match(rf"^{r_pat}\[INST_A\]\s*=\s*{env}\[{k_pat}\[INST_B\]\]$", s):
        return "GETGLOBAL"
    if env and re.match(rf"^{env}\[{k_pat}\[INST_B\]\]\s*=\s*{r_pat}\[INST_A\]$", s):
        return "SETGLOBAL"
    if consts and re.match(rf"^{r_pat}\[INST_A\]\s*=\s*{consts}\[INST_B\]$", s):
        return "LOADK"
    if re.match(rf"^{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]$", s):
        return "MOVE"
    if re.match(rf"^{r_pat}\[INST_A\]\s*=\s*\d+$", s):
        return "LOADK_IMM"
    if re.match(rf"^{r_pat}\[INST_A\]\s*=\s*\{{\}}$", s):
        return "NEWTABLE"
    if re.match(rf"^{r_pat}\[INST_A\]\s*=\s*\(?INST_B\s*~=\s*0\)?$", s) or re.match(rf"^{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]\s*~=\s*{r_pat}\[INST_C\]$", s):
        if "~=" in s and "INST_C" in s:
            return "NEQ_VAL"
        return "LOADBOOL"
    if re.search(r"for\s+\w+\s*=\s*1\s*,\s*#INST_A\s+do\s+.*nil", s):
        return "LOADNIL_LIST"
    if re.search(r"for\s+\w+\s*=\s*1\s*,\s*#INST_A\s+do\s+.*\[INST_B\[\w+\]\]", s):
        return "MOVE_LIST"
    if re.search(r"for\s+\w+\s*=\s*1\s*,\s*#INST_A\s+do\s+.*\[INST_B", s):
        return "LOADK_LIST"
    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]\[{r_pat}\[INST_C\]\]$", s):
        return "GETTABLE_RR"
    if consts and re.search(rf"{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]\[{consts}\[INST_C\]\]$", s):
        return "GETTABLE_RK"
    if re.search(rf"{r_pat}\[INST_B\]\s*=\s*{r_pat}\[INST_A\]\[{r_pat}\[INST_C\]\]$", s):
        return "GETTABLE_SWAP_RR"
    if re.search(rf"{r_pat}\[INST_A\]\[{r_pat}\[INST_B\]\]\s*=\s*{r_pat}\[INST_C\]$", s):
        return "SETTABLE_RR"
    if consts and re.search(rf"{r_pat}\[INST_A\]\[{consts}\[INST_B\]\]\s*=\s*{r_pat}\[INST_C\]$", s):
        return "SETTABLE_KR"
    if re.search(rf"{r_pat}\[INST_A\]\[{r_pat}\[INST_B\]\]\s*=\s*INST_C$", s):
        return "SETTABLE_RI"
    if re.search(rf"{r_pat}\[INST_A\]\[INST_B\]\s*=\s*INST_C$", s):
        return "SETTABLE_II"

    for sym, name in (("+", "ADD"), ("-", "SUB"), ("*", "MUL"), ("/", "DIV"), ("%", "MOD"), ("^", "POW")):
        esc = re.escape(sym)
        if re.search(rf"{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]\s*{esc}\s*{r_pat}\[INST_C\]$", s):
            return f"{name}_RR"
        if consts and re.search(rf"{r_pat}\[INST_A\]\s*=\s*{r_pat}\[INST_B\]\s*{esc}\s*{consts}\[INST_C\]$", s):
            return f"{name}_RK"

    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*-\s*{r_pat}\[INST_B\]$", s):
        return "UNM"
    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*not\s+{r_pat}\[INST_B\]$", s):
        return "NOT"
    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*#\s*{r_pat}\[INST_B\]$", s):
        return "LEN"
    if ".." in s and "INST_C" in s:
        return "CONCAT"

    if re.search(rf"\[\w+\+1\]\s*=\s*\w+\s*[; ]?\s*\w+\[\w+\]\s*=\s*\w+", s) and "INST_C" in s:
        return "SELF"
    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*\w+\[INST_B\]$", s):
        return "GETUPVAL"

    if re.search(r"^\w+\[\w+\]\s*=\s*nil\s+\w+\s*=\s*\w+\-1\b", s) or ("=nil " in s and "-1" in s and re.search(r"\w+\(\s*(?:\w+\s*,\s*)*\w*\s*\)$", s)):
        pops = len(re.findall(r"=\s*\w+\[\w+\]\s*\w+\[\w+\]\s*=\s*nil", s))
        if pops >= 1:
            is_ret = bool(re.search(rf"{r_pat}\[\w+\]\s*=\s*\w+\(", s))
            return f"STACK_CALL_{pops - 1}_{1 if is_ret else 0}"
    if re.search(rf"{r_pat}\[INST_A\]\s*=\s*\w+\[\w+\]\s*;?\s*$", s) and "+1" in s:
        return "PUSH_REG"
    if re.search(r"\w+\s*=\s*\w+\+1\s+\w+\[\w+\]\s*=\s*\w+$", s):
        if consts and f"{consts}[" in s:
            return "PUSH_CONST"
        if "for " in s and "#a" in s.replace(" ", ""):
            return "PUSH_REG_LIST"
        return "PUSH_REG"
    if re.search(r"for\s+\w+\s*=\s*1\s*,\s*#\w+\s+do\s+.*\w+\s*=\s*\w+\+1\s+\w+\[\w+\]\s*=\s*\w+\s+end$", s):
        return "PUSH_REG_LIST"

    if re.search(rf"local\s+\w+\s*=\s*INST_A\s+local\s+\w+\s*=\s*INST_B\s+local\s+\w+\s*=\s*{r_pat}\[\w+\]\s+if\s+not\s+\w+\s+then\s+{pc}\s*=\s*\w+\s*;?\s*end$", s):
        return "TEST_NOT_JMP"
    if re.search(rf"local\s+\w+\s*=\s*INST_A\s+local\s+\w+\s*=\s*INST_B\s+local\s+\w+\s*=\s*{r_pat}\[\w+\]\s+if\s+\w+\s+then\s+{pc}\s*=\s*\w+\s*;?\s*end$", s):
        return "TEST_JMP"

    if re.search(rf"^{r_pat}\[INST_A\]\(\)$", s) or re.search(rf"local\s+\w+\s*=\s*INST_A\s*;?\s*{r_pat}\[\w+\]\(\)$", s):
        return "CALL_0_0"
    if re.search(rf"{r_pat}\[\w+\]\s*=\s*{r_pat}\[\w+\]\(\)$", s):
        return "CALL_0_1"
    if re.search(rf"{r_pat}\[\w+\]\s*=\s*{r_pat}\[\w+\]\({r_pat}\[\w+\+1\]\)$", s):
        return "CALL_1_1"
    if re.search(rf"{r_pat}\[\w+\]\({r_pat}\[\w+\+1\]\)$", s):
        return "CALL_1_0"
    if re.search(rf"{r_pat}\[\w+\]\s*=\s*{r_pat}\[\w+\]\(\w+\({r_pat}\s*,\s*\w+\+1\s*,\s*\w+\)\)$", s):
        return "CALL_TOP_1"
    if re.search(rf"{r_pat}\[\w+\]\(\w+\({r_pat}\s*,\s*\w+\+1\s*,\s*\w+\)\)$", s):
        return "CALL_TOP_0"
    if "INST_B-1" in s.replace(" ", "") and "for " in s:
        return "CALL_FIXED_MULTI"
    if re.search(rf"for\s+\w+\s*=\s*1\s*,\s*#\w+\s+do", s) and "INST_B" in s and "INST_C" not in s:
        return "CALL_FIXED_MULTI"
    if re.search(rf"\(\w+\({r_pat}\s*,\s*\w+\+1\s*,\s*INST_B\)\)", s):
        return "CALL_FIXED_0"

    if "INST_C*100" in s.replace(" ", "") or ("for " in s and "INST_B" in s and "INST_C" in s and "+r" in s.replace(" ", "")):
        return "SETLIST"
    if re.search(r"for\s+\w+\s*,\s*\w+\s+in\s+\w+\s*,\s*\w+\s+do", s):
        return "CLOSE"
    if "INST_B" in s and re.search(r"\[\w+-1\]\s*=", s):
        return "CLOSURE"
    if env and re.search(rf"{r_pat}\[INST_A\]\s*=\s*\w+\(\w+\[INST_B\]\s*,\s*nil\s*,\s*{env}\)", s):
        return "CLOSURE"

    if re.match(rf"^if\s+{r_pat}\[INST_A\]\s*then\s+{pc}\s*=\s*INST_B\s*;?\s*end$", s):
        return "TEST_JMP"
    if re.match(rf"^if\s+not\s+{r_pat}\[INST_A\]\s*then\s+{pc}\s*=\s*INST_B\s*;?\s*end$", s):
        return "TEST_NOT_JMP"
    if "a[3]>0" in s.replace(" ", "") or "a[1]<=a[2]" in s.replace(" ", "") or ("<=a[2]" in s.replace(" ", "") and f"{pc}=" in s.replace(" ", "")):
        return "FORLOOP"
    if re.search(rf"\[INST_A\]\s*,\s*{pc}\s*=\s*\{{", s):
        return "FORPREP"
    if re.search(r"\[1\]\[.*\[2\]\]", s):
        return "GETUPVAL"
    if re.search(r"\[1\]\[.*\[2\]\]\s*=", s):
        return "SETUPVAL"

    return "UNKNOWN"

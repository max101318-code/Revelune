import re


def _find_matching_end(tokens, start_idx, end_idx=None):
    if end_idx is None:
        end_idx = len(tokens)
    depth = 0
    expect_do = 0
    for idx in range(start_idx, end_idx):
        tok = tokens[idx]
        if tok in ("for", "while"):
            depth += 1
            expect_do += 1
        elif tok == "do":
            if expect_do > 0:
                expect_do -= 1
            else:
                depth += 1
        elif tok in ("if", "function", "repeat"):
            depth += 1
        elif tok in ("end", "until"):
            depth -= 1
            if depth == 0:
                return idx
    return -1


def _tokenize(code):
    pattern = re.compile(
        r"'(?:\\.|[^'])*'"
        r'|"(?:\\.|[^"])*"'
        r"|==|~=|"
        r"<=|>=|"
        r"[<>=\(\)\[\]\{\};,:\.\+\-\*/%^#]"
        r"|0[xX][0-9A-Fa-f]+"
        r"|0[bB][01]+"
        r"|[A-Za-z_][A-Za-z0-9_]*"
        r"|\d+"
    )
    tokens = []
    spans = []
    for m in pattern.finditer(code):
        tokens.append(m.group(0))
        spans.append((m.start(), m.end()))
    return tokens, spans


def extract_deserializer_info(src):
    m_deser = re.search(
        r"(\w+)\s*=\s*function\(\)\s*local\s+[\w,]+\s+(?:[\w,]+\s*=\s*[^;]+;\s*)?"
        r"while\b.*?\[\d+\]\s*=\s*\{\}.*?return\s+\w+\s*;?\s*end",
        src,
        re.DOTALL,
    )
    deser_body = m_deser.group(0) if m_deser else src

    m_keys = re.search(
        r"(\w+)\s*=\s*\{\s*\[(\d+)\]\s*=\s*\{\}\s*,\s*\[(\d+)\]\s*=\s*\{\}\s*,\s*\[(\d+)\]\s*=\s*\{\}\s*,\s*\[(\d+)\]\s*=\s*\{\}\s*,\s*\[(\d+)\]\s*=\s*\{\}\s*,\s*\[(\d+)\]\s*=\s*\{\}\s*,?\s*\}",
        deser_body,
    )
    if not m_keys:
        raise ValueError("Could not locate IronBrew1 proto field table")

    proto_tbl = m_keys.group(1)

    m_consts_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*\w+\s*;\s*\w+\s*=\s*\w+\(\)", deser_body)
    if not m_consts_key:
        m_consts_key = re.search(rf"for\s+\w+\s*=\s*0\s*,\s*\w+-1\s+do.*?{re.escape(proto_tbl)}\[(\d+)\]\s*=", deser_body, re.DOTALL)
    m_instrs_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*(\w+)\s*;\s*\w+\s*=\s*\w+\(\)\s*~=?\s*0", deser_body)
    if not m_instrs_key:
        m_instrs_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*(\w+)\s*;[^;]*~=0", deser_body)
    m_protos_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\[\w+-1\]\s*=\s*\w+\(\)", deser_body)
    m_params_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*==\s*1", deser_body)
    m_maxstack_key = re.search(rf"{re.escape(proto_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*for\s+\w+\s*=\s*1\s*,\s*\w+\(\)\s+do\s+{re.escape(proto_tbl)}\[(\d+)\]", deser_body)

    m_inst_op = re.search(r"local\s+(\w+)\s*=\s*\{\}\s*;\s*\1\[(\d+)\]\s*=\s*\w+\(\)\s*;", deser_body)
    if not m_inst_op:
        raise ValueError("Could not locate IronBrew1 instruction opcode key")
    inst_tbl = m_inst_op.group(1)
    inst_op_key = int(m_inst_op.group(2))

    m_else_fields = re.search(
        rf"else\s+{re.escape(inst_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*"
        rf"{re.escape(inst_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*"
        rf"{re.escape(inst_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*"
        rf"{re.escape(inst_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*"
        rf"{re.escape(inst_tbl)}\[(\d+)\]\s*=\s*\w+\(\)\s*;\s*end",
        deser_body,
    )
    if not m_else_fields:
        raise ValueError("Could not parse IronBrew1 instruction operand fields")

    return {
        "proto_keys": {
            "consts": int(m_consts_key.group(1)) if m_consts_key else None,
            "instrs": int(m_instrs_key.group(1)) if m_instrs_key else None,
            "protos": int(m_protos_key.group(1)) if m_protos_key else None,
            "params": int(m_params_key.group(1)) if m_params_key else None,
            "is_vararg": int(m_params_key.group(2)) if m_params_key else None,
            "maxstack": int(m_maxstack_key.group(1)) if m_maxstack_key else None,
        },
        "inst_keys": {
            "op": inst_op_key,
            "a": int(m_else_fields.group(1)),
            "b": int(m_else_fields.group(2)),
            "c": int(m_else_fields.group(3)),
            "d": int(m_else_fields.group(4)),
            "e": int(m_else_fields.group(5)),
        },
    }


def extract_vm_dispatch(src, inst_op_key):
    op_pat = re.escape(str(inst_op_key))
    vm_match = re.search(
        rf"while\s+true\s+do\s+(\w+)\s*=\s*(\w+)\[(\w+)\]\s*;\s*(\w+)\s*=\s*\1\[{op_pat}\]\s*;",
        src,
    )
    if not vm_match:
        raise ValueError("Could not locate IronBrew1 VM dispatch loop")

    inst_var = vm_match.group(1)
    instrs_var = vm_match.group(2)
    pc_var = vm_match.group(3)
    op_var = vm_match.group(4)

    tail_src = src[vm_match.start():]
    tail_tokens, tail_spans = _tokenize(tail_src)
    loop_end_tok = _find_matching_end(tail_tokens, 0)
    if loop_end_tok == -1:
        raise ValueError("Could not locate end of IronBrew1 VM loop")

    body_start = vm_match.end()
    loop_body_end_abs = vm_match.start() + tail_spans[loop_end_tok][0]
    raw_body = src[body_start:loop_body_end_abs].strip()
    raw_body = re.sub(rf";?\s*{re.escape(pc_var)}\s*=\s*{re.escape(pc_var)}\s*\+\s*1\s*;?\s*$", "", raw_body).strip()
    dispatch_src = raw_body
    tokens, spans = _tokenize(dispatch_src)

    vm_header = src[max(0, vm_match.start() - 600):vm_match.start()]
    m_fn_args = re.findall(r"function\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*\.\.\.\s*\)", vm_header)
    env_var = m_fn_args[-1][2] if m_fn_args else None

    m_regs = re.search(r"local\s+(\w+)\s*=\s*\w+\(\s*\w+\[\d+\]\s*\)", vm_header)
    regs_var = m_regs.group(1) if m_regs else None

    m_consts = re.search(r"local\s+(\w+)\s*=\s*\w+\[\d+\]\s*;\s*local\s+\w+\s*=\s*\w+\(\s*\{\s*\}", vm_header)
    consts_var = m_consts.group(1) if m_consts else None
    if not consts_var and env_var:
        m_c2 = re.search(rf"{re.escape(env_var)}\[(\w+)\[\w+\[\w+\]\]\]", dispatch_src)
        if m_c2:
            consts_var = m_c2.group(1)
    if not consts_var and regs_var:
        m_c3 = re.search(rf"{re.escape(regs_var)}\[\w+\[\w+\]\]\s*=\s*(\w+)\[\w+\[\w+\]\]", dispatch_src)
        if m_c3 and m_c3.group(1) != regs_var:
            consts_var = m_c3.group(1)

    handlers = {}

    def parse_range(start_t, end_t, lo, hi):
        while start_t < end_t and tokens[start_t] == ";":
            start_t += 1
        while end_t > start_t and tokens[end_t - 1] == ";":
            end_t -= 1
        if start_t >= end_t:
            return
        if tokens[start_t] != "if":
            code = dispatch_src[spans[start_t][0]:spans[end_t - 1][1]].strip()
            for op_id in range(lo, hi + 1):
                handlers[op_id] = code
            return

        if_end = _find_matching_end(tokens, start_t, end_t)
        if if_end == -1 or if_end < end_t - 1:
            code = dispatch_src[spans[start_t][0]:spans[end_t - 1][1]].strip()
            for op_id in range(lo, hi + 1):
                handlers[op_id] = code
            return

        i = start_t
        branches = []
        depth = 0
        expect_do = 0
        cur_kw = "if"
        cur_start = i
        j = i
        while j <= if_end:
            tok = tokens[j]
            if j > i and j < if_end:
                if tok in ("for", "while"):
                    depth += 1
                    expect_do += 1
                elif tok == "do":
                    if expect_do > 0:
                        expect_do -= 1
                    else:
                        depth += 1
                elif tok in ("if", "function", "repeat"):
                    depth += 1
                elif tok in ("end", "until"):
                    depth -= 1
                elif depth == 0 and tok in ("elseif", "else"):
                    branches.append((cur_kw, cur_start, j))
                    cur_kw = tok
                    cur_start = j
            j += 1
        branches.append((cur_kw, cur_start, if_end))

        parsed_branches = []
        is_op_dispatch = True
        for kw, b_start, b_end in branches:
            if kw in ("if", "elseif"):
                then_idx = -1
                for k in range(b_start + 1, b_end):
                    if tokens[k] == "then":
                        then_idx = k
                        break
                if then_idx == -1:
                    is_op_dispatch = False
                    break
                cond_toks = tokens[b_start + 1:then_idx]
                if len(cond_toks) == 3 and cond_toks[0] == op_var and cond_toks[1] in ("<=", "<", "==", "~=", ">", ">="):
                    try:
                        val = int(cond_toks[2], 0)
                    except ValueError:
                        is_op_dispatch = False
                        break
                    parsed_branches.append((kw, cond_toks[1], val, then_idx + 1, b_end))
                else:
                    is_op_dispatch = False
                    break
            else:
                parsed_branches.append((kw, None, None, b_start + 1, b_end))

        if not is_op_dispatch:
            code = dispatch_src[spans[start_t][0]:spans[end_t - 1][1]].strip()
            for op_id in range(lo, hi + 1):
                handlers[op_id] = code
            return

        rem_lo, rem_hi = lo, hi
        for kw, cmp_op, val, body_s, body_e in parsed_branches:
            if kw in ("if", "elseif"):
                if cmp_op == "<=":
                    b_lo, b_hi = rem_lo, min(rem_hi, val)
                    rem_lo = max(rem_lo, val + 1)
                elif cmp_op == "<":
                    b_lo, b_hi = rem_lo, min(rem_hi, val - 1)
                    rem_lo = max(rem_lo, val)
                elif cmp_op == "==":
                    b_lo, b_hi = val, val
                    if rem_lo == val:
                        rem_lo += 1
                    elif rem_hi == val:
                        rem_hi -= 1
                elif cmp_op == "~=":
                    continue
                elif cmp_op == ">":
                    b_lo, b_hi = max(rem_lo, val + 1), rem_hi
                    rem_hi = min(rem_hi, val)
                elif cmp_op == ">=":
                    b_lo, b_hi = max(rem_lo, val), rem_hi
                    rem_hi = min(rem_hi, val - 1)
                parse_range(body_s, body_e, b_lo, b_hi)
            else:
                parse_range(body_s, body_e, rem_lo, rem_hi)

    parse_range(0, len(tokens), 0, 127)
    max_op = max(
        (int(m.group(1)) for m in re.finditer(rf"\b{re.escape(op_var)}\s*(?:<=|>=|<|>|==|~=)\s*(\d+)", dispatch_src)),
        default=0,
    )
    upper = max_op + 1
    trimmed = {k: v for k, v in handlers.items() if 0 <= k <= upper}

    return {
        "vars": {
            "inst": inst_var,
            "instrs": instrs_var,
            "pc": pc_var,
            "op": op_var,
            "env": env_var,
            "regs": regs_var,
            "consts": consts_var,
        },
        "handlers": trimmed,
        "max_op": upper,
    }


def _infer_inst_keys_from_vm(vm_info, op_key):
    inst = re.escape(vm_info["vars"]["inst"])
    pc = re.escape(vm_info["vars"]["pc"])
    regs = re.escape(vm_info["vars"]["regs"]) if vm_info["vars"].get("regs") else r"\w+"
    a_key = b_key = c_key = None

    for code in vm_info["handlers"].values():
        s = re.sub(r"\s+", " ", code).strip()
        if b_key is None:
            m = re.match(rf"^{pc}\s*=\s*{inst}\[(\w+)\]\s*;?$", s)
            if m:
                k = m.group(1)
                b_key = int(k) if k.isdigit() else k
        if a_key is None:
            m = re.match(rf"^{regs}\[{inst}\[(\w+)\]\]\s*=\s*\{{\}}\s*;?$", s)
            if m:
                k = m.group(1)
                a_key = int(k) if k.isdigit() else k
        if a_key is not None and b_key is not None and c_key is None:
            ak = re.escape(str(a_key))
            bk = re.escape(str(b_key))
            m = re.search(rf"{regs}\[{inst}\[{ak}\]\]\s*=\s*{regs}\[{inst}\[{bk}\]\]\s*[\+\-\*/%\^]\s*{regs}\[{inst}\[(\w+)\]", s)
            if m:
                k = m.group(1)
                c_key = int(k) if k.isdigit() else k
        if a_key is not None and b_key is not None and c_key is not None:
            break

    if a_key is None or b_key is None or c_key is None:
        freq = {}
        for code in vm_info["handlers"].values():
            for m in re.finditer(rf"\b{inst}\[(\w+)\]", code):
                raw_k = m.group(1)
                k = int(raw_k) if raw_k.isdigit() else raw_k
                if k != op_key:
                    freq[k] = freq.get(k, 0) + 1
        top = [k for k, _ in sorted(freq.items(), key=lambda x: -x[1])]
        if a_key is None and len(top) >= 1:
            a_key = top[0]
        if b_key is None and len(top) >= 2:
            for k in top:
                if k != a_key:
                    b_key = k
                    break
        if c_key is None:
            for k in top:
                if k not in (a_key, b_key):
                    c_key = k
                    break

    return {"op": op_key, "a": a_key, "b": b_key, "c": c_key, "d": None, "e": None}


def parse_wrapper(src):
    vm_match = re.search(
        r"while\s+true\s+do\s+(\w+)\s*=\s*(\w+)\[(\w+)\]\s*;\s*(\w+)\s*=\s*\1\[(\w+)\]\s*;",
        src,
    )
    if not vm_match:
        raise ValueError("Could not locate IronBrew1 VM dispatch loop")
    raw_op = vm_match.group(5)
    op_key = int(raw_op) if raw_op.isdigit() else raw_op
    vm = extract_vm_dispatch(src, op_key)
    if isinstance(op_key, int):
        try:
            deser = extract_deserializer_info(src)
        except Exception:
            deser = {"proto_keys": {}, "inst_keys": _infer_inst_keys_from_vm(vm, op_key)}
    else:
        deser = {"proto_keys": {}, "inst_keys": _infer_inst_keys_from_vm(vm, op_key)}
    return {"deserializer": deser, "vm": vm, "is_v3": not isinstance(op_key, int)}

import re


def _tokenize_lua(code):
    pattern = re.compile(
        r"'(?:\\.|[^'])*'"
        r'|"(?:\\.|[^"])*"'
        r"|==|~=|"
        r"<=|>=|"
        r"[<>=\(\)\[\]\{\};,:\.\+\-\*/%^#]"
        r"|[A-Za-z_][A-Za-z0-9_]*"
        r"|\d+"
    )
    return [(m.group(0), m.start(), m.end()) for m in pattern.finditer(code)]


def _eval_expr(tokens, pos, env):
    def parse_or(p):
        left, p = parse_and(p)
        while p < len(tokens) and tokens[p][0] == "or":
            right, p = parse_and(p + 1)
            left = left or right
        return left, p

    def parse_and(p):
        left, p = parse_cmp(p)
        while p < len(tokens) and tokens[p][0] == "and":
            right, p = parse_cmp(p + 1)
            left = left and right
        return left, p

    def parse_cmp(p):
        left, p = parse_add(p)
        if p < len(tokens) and tokens[p][0] in ("==", "~=", "<", "<=", ">", ">="):
            op = tokens[p][0]
            right, p = parse_add(p + 1)
            if op == "==":
                return left == right, p
            if op == "~=":
                return left != right, p
            if op == "<":
                return left < right, p
            if op == "<=":
                return left <= right, p
            if op == ">":
                return left > right, p
            if op == ">=":
                return left >= right, p
        return left, p

    def parse_add(p):
        left, p = parse_mul(p)
        while p < len(tokens) and tokens[p][0] in ("+", "-"):
            op = tokens[p][0]
            right, p = parse_mul(p + 1)
            left = left + right if op == "+" else left - right
        return left, p

    def parse_mul(p):
        left, p = parse_unary(p)
        while p < len(tokens) and tokens[p][0] in ("*", "/", "%"):
            op = tokens[p][0]
            right, p = parse_unary(p + 1)
            if op == "*":
                left = left * right
            elif op == "/":
                left = left / right
            else:
                left = left % right
        return left, p

    def parse_unary(p):
        tok = tokens[p][0]
        if tok == "-":
            val, p = parse_unary(p + 1)
            return -val, p
        if tok == "not":
            val, p = parse_unary(p + 1)
            return not val, p
        return parse_primary(p)

    def parse_primary(p):
        tok = tokens[p][0]
        if tok == "(":
            val, p = parse_or(p + 1)
            if p < len(tokens) and tokens[p][0] == ")":
                p += 1
            return val, p
        if tok == "true":
            return True, p + 1
        if tok == "false":
            return False, p + 1
        if tok.isdigit():
            return int(tok), p + 1
        if tok in env:
            return env[tok], p + 1
        raise ValueError(f"Unexpected token in CFF expr: {tok}")

    return parse_or(pos)


def _exec_cff_block(tokens, start, end, env):
    p = start
    while p < end:
        tok = tokens[p][0]
        if tok in (";", "do", "end"):
            p += 1
            continue
        if tok == "break":
            return "break", p + 1
        if tok == "return":
            val, p = _eval_expr(tokens, p + 1, env)
            return ("return", val), p
        if tok == "local":
            p += 1
            name = tokens[p][0]
            p += 1
            if p < end and tokens[p][0] == "=":
                val, p = _eval_expr(tokens, p + 1, env)
                env[name] = val
            else:
                env[name] = None
            continue
        if tok == "if":
            cond, p = _eval_expr(tokens, p + 1, env)
            if tokens[p][0] != "then":
                raise ValueError("Expected then in CFF if")
            p += 1
            branches = []
            cur_cond = cond
            cur_body_start = p
            depth = 0
            expect_do = 0
            while p < end:
                t = tokens[p][0]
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
                elif t == "end":
                    if depth == 0:
                        branches.append((cur_cond, cur_body_start, p))
                        p += 1
                        break
                    depth -= 1
                elif depth == 0 and t == "elseif":
                    branches.append((cur_cond, cur_body_start, p))
                    next_cond, next_p = _eval_expr(tokens, p + 1, env)
                    if tokens[next_p][0] != "then":
                        raise ValueError("Expected then in CFF elseif")
                    cur_cond = next_cond
                    p = next_p + 1
                    cur_body_start = p
                    continue
                elif depth == 0 and t == "else":
                    branches.append((cur_cond, cur_body_start, p))
                    cur_cond = True
                    p += 1
                    cur_body_start = p
                    continue
                p += 1
            for b_cond, b_s, b_e in branches:
                if b_cond:
                    res, _ = _exec_cff_block(tokens, b_s, b_e, env)
                    if res is not None:
                        return res, p
                    break
            continue
        if tok == "while":
            cond_start = p + 1
            while p < end and tokens[p][0] != "do":
                p += 1
            body_start = p + 1
            depth = 1
            expect_do = 0
            p = body_start
            while p < end and depth > 0:
                t = tokens[p][0]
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
                elif t == "end":
                    depth -= 1
                    if depth == 0:
                        body_end = p
                        p += 1
                        break
                p += 1
            steps = 0
            while True:
                steps += 1
                if steps > 500:
                    raise ValueError("CFF loop exceeded step limit")
                cond_val, _ = _eval_expr(tokens, cond_start, env)
                if not cond_val:
                    break
                res, _ = _exec_cff_block(tokens, body_start, body_end, env)
                if res == "break":
                    break
                if isinstance(res, tuple) and res[0] == "return":
                    return res, p
            continue
        if tok == "repeat":
            body_start = p + 1
            depth = 1
            expect_do = 0
            p = body_start
            while p < end and depth > 0:
                t = tokens[p][0]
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
                elif t == "end":
                    depth -= 1
                elif t == "until":
                    depth -= 1
                    if depth == 0:
                        body_end = p
                        cond_start = p + 1
                        _, p = _eval_expr(tokens, cond_start, env)
                        break
                p += 1
            steps = 0
            while True:
                steps += 1
                if steps > 500:
                    raise ValueError("CFF repeat exceeded step limit")
                res, _ = _exec_cff_block(tokens, body_start, body_end, env)
                if res == "break":
                    break
                if isinstance(res, tuple) and res[0] == "return":
                    return res, p
                cond_val, _ = _eval_expr(tokens, cond_start, env)
                if cond_val:
                    break
            continue
        if p + 1 < end and tokens[p + 1][0] == "=":
            name = tok
            val, p = _eval_expr(tokens, p + 2, env)
            env[name] = val
            continue
        raise ValueError(f"Unsupported CFF statement token: {tok}")
    return None, p


def eval_cff_lambda(src_slice, arg_val):
    tokens = _tokenize_lua(src_slice)
    if len(tokens) < 10 or tokens[0][0] != "function" or tokens[1][0] != "(":
        raise ValueError("Not a CFF lambda")
    param = tokens[2][0]
    body_start = 4
    body_end = len(tokens) - 1
    env = {param: arg_val}
    res, _ = _exec_cff_block(tokens, body_start, body_end, env)
    if isinstance(res, tuple) and res[0] == "return":
        return res[1]
    raise ValueError("CFF lambda did not return")


CFF_CALL_RE = re.compile(r"\(\s*function\s*\(\s*(\w+)\s*\)\s*local\s+\w+\s*=\s*0\b")


def unflatten_cff_constants(src):
    out = []
    pos = 0
    n = len(src)
    while True:
        m = CFF_CALL_RE.search(src, pos)
        if not m:
            out.append(src[pos:])
            break
        start = m.start()
        out.append(src[pos:start])
        depth = 0
        end_paren = -1
        i = start
        in_str = None
        while i < n:
            ch = src[i]
            if in_str:
                if ch == "\\":
                    i += 2
                    continue
                if ch == in_str:
                    in_str = None
            else:
                if ch in ("'", '"'):
                    in_str = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        end_paren = i
                        break
            i += 1
        if end_paren == -1:
            out.append(src[start:])
            break
        m_arg = re.match(r"\s*\(\s*(-?\d+)\s*\)", src[end_paren + 1:])
        if not m_arg:
            out.append(src[start:end_paren + 1])
            pos = end_paren + 1
            continue
        arg_val = int(m_arg.group(1))
        fn_src = src[start + 1:end_paren]
        try:
            val = eval_cff_lambda(fn_src, arg_val)
            out.append(str(val))
            pos = end_paren + 1 + m_arg.end()
        except Exception:
            out.append(src[start:end_paren + 1 + m_arg.end()])
            pos = end_paren + 1 + m_arg.end()
    return "".join(out)

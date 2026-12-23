import keyword
import re


LUA_KEYWORDS = {
    "and", "break", "do", "else", "elseif", "end", "false", "for",
    "function", "goto", "if", "in", "local", "nil", "not", "or",
    "repeat", "return", "then", "true", "until", "while",
}

IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def is_valid_ident(val):
    return isinstance(val, str) and bool(IDENT_RE.match(val)) and val not in LUA_KEYWORDS


def format_literal(val):
    if val is None:
        return "nil"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        if isinstance(val, float):
            if val != val:
                return "(0/0)"
            if val == float("inf"):
                return "(1/0)"
            if val == float("-inf"):
                return "(-1/0)"
            if val.is_integer() and abs(val) < 1e15:
                return str(int(val))
        return repr(val)
    if isinstance(val, str):
        escaped = (
            val.replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
            .replace("\t", "\\t")
            .replace("\0", "\\0")
        )
        return f'"{escaped}"'
    return str(val)


def format_index(base, key):
    if is_valid_ident(key):
        return f"{base}.{key}"
    return f"{base}[{format_literal(key)}]"


def format_global(name):
    if is_valid_ident(name):
        return name
    return f"_G[{format_literal(name)}]"


def _safe_expr(expr, fallback="nil"):
    return expr if expr is not None else fallback


class Expr:
    def __init__(self, text, is_atom=False, is_call=False, is_self=False, self_obj=None, self_key=None):
        self.text = text
        self.is_atom = is_atom
        self.is_call = is_call
        self.is_self = is_self
        self.self_obj = self_obj
        self.self_key = self_key

    def paren_if_needed(self):
        if self.is_atom:
            return self.text
        return f"({self.text})"


class LuaLifter:
    def __init__(self, classified_handlers):
        self.handlers = classified_handlers
        self.var_counter = 0

    def _new_var(self, prefix="v"):
        self.var_counter += 1
        return f"{prefix}_{self.var_counter}"

    def lift_proto(self, proto, indent=0, name=None, is_root=False):
        pad = "    " * indent
        params = [f"arg{i}" for i in range(proto.num_params)]
        params_str = ", ".join(params)
        if proto.num_params == 0:
            params_str = "..."
        elif any(self._uses_vararg(ins) for ins in proto.instructions):
            params_str = ", ".join(params + ["..."])

        lines = []
        if not is_root:
            if name:
                lines.append(f"{pad}local function {name}({params_str})")
            else:
                lines.append(f"{pad}function({params_str})")
            body_indent = indent + 1
        else:
            body_indent = indent

        body_pad = "    " * body_indent
        regs = {}
        for i in range(proto.num_params):
            regs[i] = Expr(f"arg{i}", is_atom=True)

        expanded = self._expand_instructions(proto.instructions)
        jump_targets = self._collect_jump_targets(expanded)
        top_reg = -1
        pending_self = {}
        emitted_cond_skip = set()
        n = len(expanded)
        idx = 0

        while idx < n:
            pc, op_kind, a, b, c, flags, orig_op = expanded[idx]

            if pc in jump_targets:
                lines.append(f"{body_pad}::L_{pc}::")
                regs.clear()
                for i in range(proto.num_params):
                    regs[i] = Expr(f"arg{i}", is_atom=True)
                pending_self.clear()

            if idx in emitted_cond_skip:
                idx += 1
                continue

            if op_kind == "MOVE":
                val = self._get_reg(regs, b)
                if val.is_call or not val.is_atom:
                    vname = self._new_var("v")
                    lines.append(f"{body_pad}local {vname} = {val.text}")
                    regs[a] = Expr(vname, is_atom=True)
                else:
                    regs[a] = val

            elif op_kind == "LOADK":
                lit = format_literal(b)
                regs[a] = Expr(lit, is_atom=True)

            elif op_kind == "LOADBOOL":
                lit = "true" if (b != 0 and b is not False and b is not None) else "false"
                regs[a] = Expr(lit, is_atom=True)
                if c not in (None, 0):
                    idx += 1

            elif op_kind == "LOADNIL1":
                regs[a] = Expr("nil", is_atom=True)

            elif op_kind == "LOADNIL":
                start_r = a if isinstance(a, int) else 0
                end_r = b if isinstance(b, int) else start_r
                for r in range(start_r, end_r + 1):
                    regs[r] = Expr("nil", is_atom=True)

            elif op_kind == "GETGLOBAL":
                gname = format_global(b)
                regs[a] = Expr(gname, is_atom=True)

            elif op_kind == "SETGLOBAL":
                gname = format_global(b)
                val = self._get_reg(regs, a)
                lines.append(f"{body_pad}{gname} = {val.text}")

            elif op_kind == "GETUPVAL":
                regs[a] = Expr(f"upval_{b}", is_atom=True)

            elif op_kind == "SETUPVAL":
                val = self._get_reg(regs, a)
                lines.append(f"{body_pad}upval_{b} = {val.text}")

            elif op_kind == "NEWTABLE":
                vname = self._new_var("t")
                regs[a] = Expr(vname, is_atom=True)
                lines.append(f"{body_pad}local {vname} = {{}}")

            elif op_kind == "GETTABLE_RK":
                base = self._get_reg(regs, b)
                text = format_index(base.paren_if_needed() if not base.is_atom else base.text, c)
                regs[a] = Expr(text, is_atom=True)

            elif op_kind == "GETTABLE_RR":
                base = self._get_reg(regs, b)
                key = self._get_reg(regs, c)
                base_txt = base.paren_if_needed() if not base.is_atom else base.text
                regs[a] = Expr(f"{base_txt}[{key.text}]", is_atom=True)

            elif op_kind == "SETTABLE_KR":
                base = self._get_reg(regs, a)
                val = self._get_reg(regs, c)
                lhs = format_index(base.text, b)
                lines.append(f"{body_pad}{lhs} = {val.text}")

            elif op_kind == "SETTABLE_KK":
                base = self._get_reg(regs, a)
                lhs = format_index(base.text, b)
                lines.append(f"{body_pad}{lhs} = {format_literal(c)}")

            elif op_kind == "SETTABLE_RR":
                base = self._get_reg(regs, a)
                key = self._get_reg(regs, b)
                val = self._get_reg(regs, c)
                lines.append(f"{body_pad}{base.text}[{key.text}] = {val.text}")

            elif op_kind == "SETTABLE_RK":
                base = self._get_reg(regs, a)
                key = self._get_reg(regs, b)
                lines.append(f"{body_pad}{base.text}[{key.text}] = {format_literal(c)}")

            elif op_kind.startswith(("ADD_", "SUB_", "MUL_", "DIV_", "MOD_", "POW_")):
                op_map = {"ADD": "+", "SUB": "-", "MUL": "*", "DIV": "/", "MOD": "%", "POW": "^"}
                base_op, mode = op_kind.split("_", 1)
                sym = op_map[base_op]
                left = self._get_reg(regs, b) if mode[0] == "R" else Expr(format_literal(b), is_atom=True)
                right = self._get_reg(regs, c) if mode[1] == "R" else Expr(format_literal(c), is_atom=True)
                regs[a] = Expr(f"{left.paren_if_needed()} {sym} {right.paren_if_needed()}", is_atom=False)

            elif op_kind == "UNM":
                val = self._get_reg(regs, b)
                regs[a] = Expr(f"-{val.paren_if_needed()}", is_atom=False)

            elif op_kind == "NOT":
                val = self._get_reg(regs, b)
                regs[a] = Expr(f"not {val.paren_if_needed()}", is_atom=False)

            elif op_kind == "LEN":
                val = self._get_reg(regs, b)
                regs[a] = Expr(f"#{val.paren_if_needed()}", is_atom=False)

            elif op_kind == "CONCAT":
                if isinstance(b, int) and isinstance(c, int) and b <= c:
                    parts = [self._get_reg(regs, r).paren_if_needed() for r in range(b, c + 1)]
                    regs[a] = Expr(" .. ".join(parts), is_atom=False)
                else:
                    regs[a] = Expr(f"r{b} .. r{c}", is_atom=False)

            elif op_kind == "SELF_K":
                obj = self._get_reg(regs, b)
                if isinstance(a, int):
                    regs[a + 1] = obj
                    method_txt = f"{obj.text}:{c}" if is_valid_ident(c) else format_index(obj.text, c)
                    regs[a] = Expr(method_txt, is_atom=True, is_self=True, self_obj=obj, self_key=c)
                    pending_self[a] = is_valid_ident(c)

            elif op_kind == "SELF_R":
                obj = self._get_reg(regs, b)
                key = self._get_reg(regs, c)
                if isinstance(a, int):
                    regs[a + 1] = obj
                    regs[a] = Expr(f"{obj.text}[{key.text}]", is_atom=True, is_self=False)
                    pending_self[a] = False

            elif op_kind in (
                "CALL_0_0", "CALL_0_1", "CALL_0_MULTI",
                "CALL_1_0", "CALL_1_1", "CALL_1_MULTI",
                "CALL_FIXED_0", "CALL_FIXED_1", "CALL_FIXED_MULTI",
                "CALL_TOP_0", "CALL_TOP_1", "CALL_TOP_MULTI",
            ):
                fn_expr = self._get_reg(regs, a)
                is_method = pending_self.pop(a, False) or fn_expr.is_self
                if not isinstance(a, int) or isinstance(a, bool):
                    call_txt = f"{fn_expr.text}()"
                elif op_kind.startswith("CALL_0_"):
                    args_list = []
                    call_txt = f"{fn_expr.text}()"
                elif op_kind.startswith("CALL_1_"):
                    args_list = [] if is_method else [self._get_reg(regs, a + 1).text]
                    call_txt = f"{fn_expr.text}({', '.join(args_list)})"
                elif op_kind.startswith("CALL_FIXED_"):
                    start_arg = a + 2 if is_method else a + 1
                    end_arg = int(b) if isinstance(b, (int, float)) and not isinstance(b, bool) else start_arg - 1
                    args_list = [self._get_reg(regs, r).text for r in range(start_arg, end_arg + 1)]
                    call_txt = f"{fn_expr.text}({', '.join(args_list)})"
                else:
                    start_arg = a + 2 if is_method else a + 1
                    end_arg = top_reg if top_reg >= start_arg else start_arg - 1
                    args_list = [self._get_reg(regs, r).text for r in range(start_arg, end_arg + 1)]
                    call_txt = f"{fn_expr.text}({', '.join(args_list)})"
                if op_kind.endswith("_0"):
                    lines.append(f"{body_pad}{call_txt}")
                elif op_kind.endswith("_1"):
                    vname = self._new_var("v")
                    lines.append(f"{body_pad}local {vname} = {call_txt}")
                    regs[a] = Expr(vname, is_atom=True, is_call=True)
                    top_reg = a
                else:
                    vname = self._new_var("res")
                    lines.append(f"{body_pad}local {vname} = {call_txt}")
                    regs[a] = Expr(vname, is_atom=True, is_call=True)
                    top_reg = a

            elif op_kind == "TAILCALL":
                fn_expr = self._get_reg(regs, a)
                is_method = pending_self.pop(a, False) or fn_expr.is_self
                start_arg = a + 2 if is_method else a + 1
                end_arg = b if isinstance(b, int) and b >= start_arg else start_arg - 1
                args_list = [self._get_reg(regs, r).text for r in range(start_arg, end_arg + 1)]
                lines.append(f"{body_pad}return {fn_expr.text}({', '.join(args_list)})")

            elif op_kind == "RETURN0":
                lines.append(f"{body_pad}return")

            elif op_kind == "RETURN1":
                val = self._get_reg(regs, a)
                lines.append(f"{body_pad}return {val.text}")

            elif op_kind == "RETURN_FIXED":
                start_r = a if isinstance(a, int) else 0
                end_r = b if isinstance(b, int) else start_r
                vals = [self._get_reg(regs, r).text for r in range(start_r, end_r + 1)]
                lines.append(f"{body_pad}return {', '.join(vals)}")

            elif op_kind in ("RETURN_TOP", "RETURN"):
                if isinstance(a, int) and isinstance(b, int) and b >= a:
                    vals = [self._get_reg(regs, r).text for r in range(a, b + 1)]
                    lines.append(f"{body_pad}return {', '.join(vals)}")
                elif isinstance(a, int) and top_reg >= a:
                    vals = [self._get_reg(regs, r).text for r in range(a, top_reg + 1)]
                    lines.append(f"{body_pad}return {', '.join(vals)}")
                elif isinstance(a, int):
                    lines.append(f"{body_pad}return {self._get_reg(regs, a).text}")
                else:
                    lines.append(f"{body_pad}return")

            elif op_kind == "JMP":
                if isinstance(b, int):
                    lines.append(f"{body_pad}goto L_{b}")

            elif op_kind in ("EQ", "NEQ", "LT", "LE", "GT", "GE"):
                cmp_map = {"EQ": "==", "NEQ": "~=", "LT": "<", "LE": "<=", "GT": ">", "GE": ">="}
                sym = cmp_map[op_kind]
                left = self._get_reg(regs, a) if (flags & 1) == 0 else Expr(format_literal(a), is_atom=True)
                right = self._get_reg(regs, c) if (flags & 4) == 0 else Expr(format_literal(c), is_atom=True)
                lines.append(f"{body_pad}if {left.text} {sym} {right.text} then goto L_{b} end")

            elif op_kind == "TEST":
                cond = self._get_reg(regs, a)
                if idx + 1 < n and expanded[idx + 1][1] == "JMP":
                    tgt = expanded[idx + 1][3]
                    lines.append(f"{body_pad}if {cond.text} then goto L_{tgt} end")
                    emitted_cond_skip.add(idx + 1)
                else:
                    lines.append(f"{body_pad}if {cond.text} then")

            elif op_kind == "TEST_NOT":
                cond = self._get_reg(regs, a)
                if idx + 1 < n and expanded[idx + 1][1] == "JMP":
                    tgt = expanded[idx + 1][3]
                    lines.append(f"{body_pad}if not {cond.text} then goto L_{tgt} end")
                    emitted_cond_skip.add(idx + 1)
                else:
                    lines.append(f"{body_pad}if not {cond.text} then")

            elif op_kind == "TEST_JMP":
                cond = self._get_reg(regs, a)
                lines.append(f"{body_pad}if {cond.text} then goto L_{b} end")

            elif op_kind == "TEST_NOT_JMP":
                cond = self._get_reg(regs, a)
                lines.append(f"{body_pad}if not {cond.text} then goto L_{b} end")

            elif op_kind == "TESTSET":
                cond = self._get_reg(regs, c)
                lines.append(f"{body_pad}if {cond.text} then")
                lines.append(f"{body_pad}    local v_ts = {cond.text}")
                regs[a] = Expr("v_ts", is_atom=True)
                lines.append(f"{body_pad}    goto L_{b}")
                lines.append(f"{body_pad}end")

            elif op_kind == "TESTSET_NOT":
                cond = self._get_reg(regs, c)
                lines.append(f"{body_pad}if not {cond.text} then")
                lines.append(f"{body_pad}    local v_ts = {cond.text}")
                regs[a] = Expr("v_ts", is_atom=True)
                lines.append(f"{body_pad}    goto L_{b}")
                lines.append(f"{body_pad}end")

            elif op_kind == "FORPREP":
                init_v = self._get_reg(regs, a)
                limit_v = self._get_reg(regs, a + 1) if isinstance(a, int) else Expr("0", True)
                step_v = self._get_reg(regs, a + 2) if isinstance(a, int) else Expr("1", True)
                idx_var = f"i_{a}"
                if isinstance(a, int):
                    regs[a + 3] = Expr(idx_var, is_atom=True)
                lines.append(f"{body_pad}for {idx_var} = {init_v.text}, {limit_v.text}, {step_v.text} do")
                body_indent += 1
                body_pad = "    " * body_indent

            elif op_kind == "FORLOOP":
                if body_indent > (indent if is_root else indent + 1):
                    body_indent -= 1
                    body_pad = "    " * body_indent
                lines.append(f"{body_pad}end")

            elif op_kind == "SETLIST":
                if isinstance(a, int) and isinstance(b, int) and b >= 1:
                    tbl = self._get_reg(regs, a)
                    for offset in range(1, b + 1):
                        item = self._get_reg(regs, a + offset)
                        lines.append(f"{body_pad}{tbl.text}[{offset}] = {item.text}")

            elif op_kind == "VARARG":
                regs[a] = Expr("...", is_atom=True)
                top_reg = a if isinstance(a, int) else top_reg

            elif op_kind == "CLOSURE":
                if isinstance(b, int) and 0 <= b < len(proto.protos):
                    child_lines = self.lift_proto(proto.protos[b], indent=body_indent, is_root=False)
                    if child_lines:
                        first = child_lines[0].lstrip()
                        rest = child_lines[1:]
                        full_fn = "\n".join([first] + rest)
                        regs[a] = Expr(full_fn, is_atom=True)
                else:
                    regs[a] = Expr("function() end", is_atom=True)

            else:
                lines.append(f"{body_pad}_op_{orig_op}({format_literal(a)}, {format_literal(b)}, {format_literal(c)})")

            idx += 1

        while body_indent > (indent if is_root else indent + 1):
            body_indent -= 1
            body_pad = "    " * body_indent
            lines.append(f"{body_pad}end")

        if not is_root:
            lines.append(f"{pad}end")

        return lines

    def _get_reg(self, regs, idx):
        if idx in regs:
            return regs[idx]
        if isinstance(idx, int):
            return Expr(f"r{idx}", is_atom=True)
        return Expr(format_literal(idx), is_atom=True)

    def _uses_vararg(self, ins):
        op_id = ins[0]
        entry = self.handlers.get(op_id)
        if not entry:
            return False
        _, sub_ops, _ = entry
        return "VARARG" in sub_ops

    def _expand_instructions(self, instrs):
        expanded = []
        i = 0
        total = len(instrs)
        while i < total:
            pc = i + 1
            op_id, a, b, c, flags = instrs[i]
            entry = self.handlers.get(op_id)
            if not entry:
                expanded.append((pc, "UNKNOWN", a, b, c, flags, op_id))
                i += 1
                continue
            kind, sub_ops, _ = entry
            if kind == "SUPEROP":
                for step_idx, sub_op in enumerate(sub_ops):
                    if i + step_idx < total:
                        s_op_id, s_a, s_b, s_c, s_flags = instrs[i + step_idx]
                        expanded.append((i + step_idx + 1, sub_op, s_a, s_b, s_c, s_flags, s_op_id))
                i += max(1, len(sub_ops))
            else:
                expanded.append((pc, kind, a, b, c, flags, op_id))
                i += 1
        return expanded

    def _collect_jump_targets(self, expanded):
        targets = set()
        for pc, op_kind, a, b, c, flags, _ in expanded:
            if op_kind in (
                "JMP", "EQ", "NEQ", "LT", "LE", "GT", "GE",
                "TEST_JMP", "TEST_NOT_JMP", "TESTSET", "TESTSET_NOT",
            ) and isinstance(b, int):
                targets.add(b)
        return targets


def lift_bytecode_to_lua(proto, classified_handlers):
    lifter = LuaLifter(classified_handlers)
    lines = lifter.lift_proto(proto, indent=0, is_root=True)
    return "\n".join(lines) + "\n"

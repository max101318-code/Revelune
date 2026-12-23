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


class Expr:
    def __init__(self, text, is_atom=False, is_call=False, is_self=False):
        self.text = text
        self.is_atom = is_atom
        self.is_call = is_call
        self.is_self = is_self

    def paren_if_needed(self):
        if self.is_atom:
            return self.text
        return f"({self.text})"


class IB1Lifter:
    def __init__(self, classified_handlers):
        self.handlers = classified_handlers
        self.var_counter = 0

    def _new_var(self, prefix="v"):
        self.var_counter += 1
        return f"{prefix}_{self.var_counter}"

    def _const(self, proto, idx):
        if isinstance(idx, int) and 0 <= idx < len(proto.constants):
            return proto.constants[idx]
        return None

    def lift_proto(self, proto, indent=0, is_root=False):
        pad = "    " * indent
        params = [f"arg{i}" for i in range(proto.num_params)]
        if proto.is_vararg or proto.num_params == 0:
            params_str = ", ".join(params + ["..."]) if params else "..."
        else:
            params_str = ", ".join(params)

        lines = []
        if not is_root:
            lines.append(f"{pad}function({params_str})")
            body_indent = indent + 1
        else:
            body_indent = indent

        body_pad = "    " * body_indent
        regs = {}
        for i in range(proto.num_params):
            regs[i] = Expr(f"arg{i}", is_atom=True)

        jump_targets = set()
        for ins in proto.instructions:
            entry = self.handlers.get(ins["op"])
            if entry and entry[0] in ("JMP", "TEST_JMP", "TEST_NOT_JMP", "FORLOOP", "FORPREP"):
                tgt = ins["b"]
                if isinstance(tgt, int):
                    jump_targets.add(tgt)

        top_reg = -1
        pending_self = {}
        stack = []

        for idx, ins in enumerate(proto.instructions):
            pc = idx + 1
            if pc in jump_targets:
                lines.append(f"{body_pad}::L_{pc}::")
                regs.clear()
                for i in range(proto.num_params):
                    regs[i] = Expr(f"arg{i}", is_atom=True)
                pending_self.clear()

            op_id = ins["op"]
            a = ins["a"]
            b = ins["b"]
            c = ins["c"]
            entry = self.handlers.get(op_id)
            kind = entry[0] if entry else "UNKNOWN"

            if not isinstance(a, int) and kind not in ("MOVE_LIST", "LOADK_LIST", "LOADNIL_LIST", "JMP", "TEST_JMP", "TEST_NOT_JMP", "RETURN0", "CLOSE"):
                lines.append(f"{body_pad}_op_{op_id}({format_literal(a)}, {format_literal(b)}, {format_literal(c)})")
                continue

            if kind == "MOVE":
                val = self._get_reg(regs, b)
                if val.is_call or not val.is_atom:
                    vname = self._new_var("v")
                    lines.append(f"{body_pad}local {vname} = {val.text}")
                    regs[a] = Expr(vname, is_atom=True)
                else:
                    regs[a] = val

            elif kind == "MOVE_LIST" and isinstance(a, list) and isinstance(b, list):
                for ra, rb in zip(a, b):
                    regs[ra] = self._get_reg(regs, rb)

            elif kind == "LOADK":
                regs[a] = Expr(format_literal(self._const(proto, b)), is_atom=True)

            elif kind == "LOADK_LIST" and isinstance(a, list) and isinstance(b, list):
                for ra, kb in zip(a, b):
                    regs[ra] = Expr(format_literal(self._const(proto, kb)), is_atom=True)

            elif kind == "LOADK_IMM":
                regs[a] = Expr(format_literal(b), is_atom=True)

            elif kind == "LOADBOOL":
                regs[a] = Expr("true" if b != 0 else "false", is_atom=True)

            elif kind == "LOADNIL_LIST" and isinstance(a, list):
                for ra in a:
                    regs[ra] = Expr("nil", is_atom=True)

            elif kind == "GETGLOBAL":
                gname = format_global(self._const(proto, b))
                regs[a] = Expr(gname, is_atom=True)

            elif kind == "SETGLOBAL":
                gname = format_global(self._const(proto, b))
                val = self._get_reg(regs, a)
                lines.append(f"{body_pad}{gname} = {val.text}")

            elif kind == "GETUPVAL":
                regs[a] = Expr(f"upval_{b}", is_atom=True)

            elif kind == "SETUPVAL":
                val = self._get_reg(regs, a)
                lines.append(f"{body_pad}upval_{b} = {val.text}")

            elif kind == "NEWTABLE":
                vname = self._new_var("t")
                regs[a] = Expr(vname, is_atom=True)
                lines.append(f"{body_pad}local {vname} = {{}}")

            elif kind == "GETTABLE_RR":
                base = self._get_reg(regs, b)
                key = self._get_reg(regs, c)
                regs[a] = Expr(f"{base.text}[{key.text}]", is_atom=True)

            elif kind == "GETTABLE_RK":
                base = self._get_reg(regs, b)
                kval = self._const(proto, c)
                regs[a] = Expr(format_index(base.text, kval), is_atom=True)

            elif kind == "GETTABLE_SWAP_RR":
                base = self._get_reg(regs, a)
                key = self._get_reg(regs, c)
                regs[b] = Expr(f"{base.text}[{key.text}]", is_atom=True)

            elif kind == "SETTABLE_RR":
                base = self._get_reg(regs, a)
                key = self._get_reg(regs, b)
                val = self._get_reg(regs, c)
                lines.append(f"{body_pad}{base.text}[{key.text}] = {val.text}")

            elif kind == "SETTABLE_KR":
                base = self._get_reg(regs, a)
                kval = self._const(proto, b)
                val = self._get_reg(regs, c)
                lines.append(f"{body_pad}{format_index(base.text, kval)} = {val.text}")

            elif kind == "SETTABLE_RI":
                base = self._get_reg(regs, a)
                key = self._get_reg(regs, b)
                lines.append(f"{body_pad}{base.text}[{key.text}] = {format_literal(c)}")

            elif kind == "SETTABLE_II":
                base = self._get_reg(regs, a)
                lines.append(f"{body_pad}{base.text}[{format_literal(b)}] = {format_literal(c)}")

            elif kind.startswith(("ADD_", "SUB_", "MUL_", "DIV_", "MOD_", "POW_")):
                op_map = {"ADD": "+", "SUB": "-", "MUL": "*", "DIV": "/", "MOD": "%", "POW": "^"}
                base_op, mode = kind.split("_", 1)
                sym = op_map[base_op]
                left = self._get_reg(regs, b)
                right = self._get_reg(regs, c) if mode[1] == "R" else Expr(format_literal(self._const(proto, c)), is_atom=True)
                regs[a] = Expr(f"{left.paren_if_needed()} {sym} {right.paren_if_needed()}", is_atom=False)

            elif kind == "UNM":
                regs[a] = Expr(f"-{self._get_reg(regs, b).paren_if_needed()}", is_atom=False)

            elif kind == "NOT":
                regs[a] = Expr(f"not {self._get_reg(regs, b).paren_if_needed()}", is_atom=False)

            elif kind == "LEN":
                regs[a] = Expr(f"#{self._get_reg(regs, b).paren_if_needed()}", is_atom=False)

            elif kind == "CONCAT":
                left = self._get_reg(regs, b)
                right = self._get_reg(regs, c)
                regs[a] = Expr(f"{left.paren_if_needed()} .. {right.paren_if_needed()}", is_atom=False)

            elif kind == "NEQ_VAL":
                left = self._get_reg(regs, b)
                right = self._get_reg(regs, c)
                regs[a] = Expr(f"{left.paren_if_needed()} ~= {right.paren_if_needed()}", is_atom=False)

            elif kind == "SELF":
                obj = self._get_reg(regs, a)
                key = self._get_reg(regs, c)
                if isinstance(b, int):
                    regs[b + 1] = obj
                    regs[b] = Expr(f"{obj.text}[{key.text}]", is_atom=True, is_self=True)
                    pending_self[b] = True

            elif kind == "PUSH_REG":
                stack.append(self._get_reg(regs, a))

            elif kind == "PUSH_CONST":
                stack.append(Expr(format_literal(self._const(proto, b)), is_atom=True))

            elif kind == "PUSH_REG_LIST" and isinstance(a, list):
                for ra in a:
                    stack.append(self._get_reg(regs, ra))

            elif kind.startswith("STACK_CALL_"):
                parts = kind.split("_")
                nargs = int(parts[2])
                has_ret = parts[3] == "1"
                args = [stack.pop() if stack else Expr("nil", True) for _ in range(nargs)][::-1]
                fn_expr = stack.pop() if stack else Expr("fn", True)
                call_txt = f"{fn_expr.text}({', '.join(x.text for x in args)})"
                if has_ret:
                    vname = self._new_var("v")
                    lines.append(f"{body_pad}local {vname} = {call_txt}")
                    regs[a] = Expr(vname, is_atom=True, is_call=True)
                else:
                    lines.append(f"{body_pad}{call_txt}")

            elif kind in ("CALL_0_0", "CALL_0_1", "CALL_1_0", "CALL_1_1", "CALL_FIXED_0", "CALL_FIXED_MULTI", "CALL_TOP_0", "CALL_TOP_1"):
                fn_expr = self._get_reg(regs, a)
                is_method = pending_self.pop(a, False) or fn_expr.is_self
                if kind.startswith("CALL_0_"):
                    args_list = []
                elif kind.startswith("CALL_1_"):
                    args_list = [] if is_method else [self._get_reg(regs, a + 1).text]
                elif kind.startswith("CALL_FIXED_") and isinstance(a, int) and isinstance(b, int):
                    start_arg = a + 2 if is_method else a + 1
                    end_arg = a + b - 1
                    args_list = [self._get_reg(regs, r).text for r in range(start_arg, end_arg + 1)]
                else:
                    start_arg = a + 2 if is_method and isinstance(a, int) else (a + 1 if isinstance(a, int) else 0)
                    end_arg = top_reg if top_reg >= start_arg else start_arg - 1
                    args_list = [self._get_reg(regs, r).text for r in range(start_arg, end_arg + 1)]

                call_txt = f"{fn_expr.text}({', '.join(args_list)})"
                if kind.endswith("_0"):
                    lines.append(f"{body_pad}{call_txt}")
                else:
                    vname = self._new_var("v")
                    lines.append(f"{body_pad}local {vname} = {call_txt}")
                    if isinstance(a, int):
                        regs[a] = Expr(vname, is_atom=True, is_call=True)
                        top_reg = a

            elif kind == "SETLIST" and isinstance(a, int) and isinstance(b, int) and isinstance(c, int):
                tbl = self._get_reg(regs, a)
                offset = c * 100
                for i in range(1, b + 1):
                    lines.append(f"{body_pad}{tbl.text}[{offset + i}] = {self._get_reg(regs, a + i).text}")

            elif kind == "CLOSURE":
                if isinstance(b, int) and 0 <= b < len(proto.protos):
                    child_lines = self.lift_proto(proto.protos[b], indent=body_indent, is_root=False)
                    if child_lines:
                        first = child_lines[0].lstrip()
                        rest = child_lines[1:]
                        if isinstance(a, int):
                            regs[a] = Expr("\n".join([first] + rest), is_atom=True)
                else:
                    if isinstance(a, int):
                        regs[a] = Expr("function() end", is_atom=True)

            elif kind == "JMP":
                lines.append(f"{body_pad}goto L_{b}")

            elif kind == "TEST_JMP":
                lines.append(f"{body_pad}if {self._get_reg(regs, a).text} then goto L_{b} end")

            elif kind == "TEST_NOT_JMP":
                lines.append(f"{body_pad}if not {self._get_reg(regs, a).text} then goto L_{b} end")

            elif kind == "FORPREP":
                init_v = self._get_reg(regs, a)
                limit_v = self._get_reg(regs, a + 1) if isinstance(a, int) else Expr("0", True)
                step_v = self._get_reg(regs, a + 2) if isinstance(a, int) else Expr("1", True)
                lines.append(f"{body_pad}for i_{a} = {init_v.text}, {limit_v.text}, {step_v.text} do")
                if isinstance(a, int):
                    regs[a + 3] = Expr(f"i_{a}", is_atom=True)
                body_indent += 1
                body_pad = "    " * body_indent

            elif kind == "FORLOOP":
                if body_indent > (indent if is_root else indent + 1):
                    body_indent -= 1
                    body_pad = "    " * body_indent
                lines.append(f"{body_pad}end")

            elif kind == "RETURN0":
                lines.append(f"{body_pad}return")

            elif kind in ("RETURN1", "RETURN"):
                lines.append(f"{body_pad}return {self._get_reg(regs, a).text}")

            elif kind == "CLOSE":
                pass

            else:
                lines.append(f"{body_pad}_op_{op_id}({format_literal(a)}, {format_literal(b)}, {format_literal(c)})")

        while body_indent > (indent if is_root else indent + 1):
            body_indent -= 1
            body_pad = "    " * body_indent
            lines.append(f"{body_pad}end")

        if not is_root:
            lines.append(f"{pad}end")

        return lines

    def _get_reg(self, regs, idx):
        if isinstance(idx, int) and idx in regs:
            return regs[idx]
        if isinstance(idx, int):
            return Expr(f"r{idx}", is_atom=True)
        return Expr(format_literal(idx), is_atom=True)


def lift_bytecode_to_lua(proto, classified_handlers):
    lifter = IB1Lifter(classified_handlers)
    lines = lifter.lift_proto(proto, indent=0, is_root=True)
    return "\n".join(lines) + "\n"

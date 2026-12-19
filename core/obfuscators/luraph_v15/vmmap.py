import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
BIN_DIR = os.path.join(ROOT, "..", "bin") if os.path.exists(os.path.join(ROOT, "..", "bin")) else os.path.join(ROOT, "bin")

def load_ast(path):
    exe = os.path.join(BIN_DIR, "luau-ast.exe" if os.name == "nt" else "luau-ast")
    r = subprocess.run([exe, path], capture_output=True)
    errs = r.stderr.decode("latin-1").strip().splitlines()
    if r.returncode != 0 or (errs and errs[0].startswith("Parse errors")):
        raise SyntaxError("not valid Luau (%s)" % (errs[1].strip() if len(errs) > 1 else "luau-ast exit %#x"
                                                   % (r.returncode & 0xFFFFFFFF)))
    out = r.stdout
    return json.loads(out.decode("latin-1"))["root"]

def loc(node):
    a, b = node["location"].split(" - ")
    l1, c1 = map(int, a.split(","))
    l2, c2 = map(int, b.split(","))
    return l1, c1, l2, c2

def text_of(lines, node):
    l1, c1, l2, c2 = loc(node)
    if l1 == l2:
        return lines[l1][c1:c2]
    parts = [lines[l1][c1:]] + lines[l1 + 1:l2] + [lines[l2][:c2]]
    return "\n".join(parts)

def walk(node, fn):
    stack = [node]
    pop = stack.pop
    extend = stack.extend
    while stack:
        curr = pop()
        if isinstance(curr, dict):
            fn(curr)
            extend(curr.values())
        elif isinstance(curr, list):
            extend(curr)

def local_name(expr):
    if expr.get("type") == "AstExprLocal":
        return expr["local"]["name"]
    return None

class UnsupportedDispatch(Exception):
    """A dispatch loop the mapper recognises as the VM's but whose opcode fetch
    the lifter cannot read (see find_dispatchers)."""

WRAPPERS = ("AstExprGroup", "AstExprTypeAssertion")
BINTEXT = {"Add": " + ", "Sub": " - ", "Mul": " * ", "Div": " / ", "IDiv": " // ", "Mod": " % ",
           "Pow": " ^ ", "Concat": " .. ", "And": " and ", "Or": " or ", "Bxor": " ~ ",
           "Band": " & ", "Bor": " | ", "Bshl": " << ", "Bshr": " >> ", "CompareLt": " < ",
           "CompareLe": " <= ", "CompareGt": " > ", "CompareGe": " >= ", "CompareEq": " == ",
           "CompareNe": " ~= "}

def unwrap_fetch(e, ident):
    """A fetch value with the value-preserving wrappers taken off: parentheses
    (and Luau type assertions) and calls of a local function that only returns
    its argument (`ident` holds the proofs). Returns (node, stripped)."""
    stripped = False
    while isinstance(e, dict):
        t = e.get("type")
        if t in WRAPPERS:
            n = e.get("expr") or e.get("expression")
            if n is None:
                break
            e, stripped = n, True
            continue
        if t == "AstExprCall" and not e.get("self") and len(e["args"]) == 1 \
                and e["func"].get("type") == "AstExprLocal" \
                and e["func"]["local"]["location"] in ident:
            e, stripped = e["args"][0], True
            continue
        break
    return e, stripped

def _identity_fns(root):
    """Declaration locations of locals bound to `function(x) return x end`: one
    argument, one return of exactly that argument. A fetch wrapped in a call of
    one reads the same value as the bare argument, so it can be unwrapped."""
    out = set()

    def check(fn, loc):
        if not isinstance(fn, dict) or fn.get("type") != "AstExprFunction":
            return
        args = fn["args"]
        if len(args) != 1 or fn.get("vararg") or fn.get("generics"):
            return
        body = fn["body"]["body"]
        if len(body) != 1 or body[0]["type"] != "AstStatReturn" or len(body[0]["list"]) != 1:
            return
        v = body[0]["list"][0]
        if v["type"] == "AstExprLocal" and v["local"]["location"] == args[0]["location"]:
            out.add(loc)

    def visit(n):
        if isinstance(n, dict):
            t = n.get("type")
            if t == "AstStatLocalFunction":
                check(n.get("func"), n["name"]["location"])
            elif t == "AstStatLocal":
                for var, val in zip(n["vars"], n["values"]):
                    check(val, var["location"])
            for v in n.values():
                visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    visit(root)
    return out

def _subscripts(e, out):
    """Every `x[...]` subscript inside an expression (nested closures are not
    part of the fetch). A read through a global or a field is recorded too: it is
    a second array, and a fetch that touches two of them is not one opcode read
    through one counter, so it must not pass as one."""
    if not isinstance(e, dict):
        return out
    t = e.get("type")
    if t == "AstExprFunction":
        return out
    if t == "AstExprIndexExpr":
        out.append(e)
    for v in e.values():
        if isinstance(v, dict):
            _subscripts(v, out)
        elif isinstance(v, list):
            for x in v:
                _subscripts(x, out)
    return out

def _locals_read(e):
    """Names of the locals an expression reads (nested closures excluded)."""
    names = set()

    def visit(n):
        if isinstance(n, dict):
            t = n.get("type")
            if t == "AstExprLocal":
                names.add(n["local"]["name"])
            elif t != "AstExprFunction":
                for v in n.values():
                    visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    visit(e)
    return names

def _only_local_name(e):
    """The single distinct local read by an expression (a subscript's index:
    `pc + 1` still names pc), or None."""
    names = _locals_read(e)
    return names.pop() if len(names) == 1 else None

def _bare_index(sub):
    """The counter a subscript indexes by directly (parentheses and type
    assertions off), else None (`pc + 1` and the like are not direct)."""
    index, _ = unwrap_fetch(sub["index"], ())
    return index if isinstance(index, dict) and index.get("type") == "AstExprLocal" else None

def _sub_pc(sub):
    """(array, counter) of a subscript: the counter is the local it indexes by,
    or the only local that expression reads (`pc + 1`)."""
    b = _bare_index(sub)
    return local_name(sub["expr"]), local_name(b) if b is not None else _only_local_name(sub["index"])

def classify_fetch(value, ident=()):
    """One dispatch loop's opcode fetch -> ("plain", subscript, array, pc) when
    it is the bare `ARR[pc]` the lifter reads (parentheses, type assertions and
    identity calls aside), ("computed", subscript, array, pc) when the opcode is
    derived from that read (masked, offset, `ARR[pc] and ARR[pc] or 0`, an
    unverifiable wrapper call), and None when the value is not one array read
    through one counter."""
    subs = _subscripts(value, [])
    if not subs:
        return None
    pairs = {_sub_pc(s) for s in subs}
    if len(pairs) != 1:
        return None
    arr, pc = next(iter(pairs))
    if not arr or not pc:
        return None
    v, _ = unwrap_fetch(value, ident)
    if len(subs) == 1 and v is subs[0] and _bare_index(subs[0]) is not None:
        return "plain", subs[0], arr, pc
    return "computed", subs[0], arr, pc

def endless_loop(n):
    """`while true do` / `repeat ... until false`."""
    if n.get("type") not in ("AstStatWhile", "AstStatRepeat"):
        return False
    cond = n.get("condition")
    if not isinstance(cond, dict) or cond.get("type") != "AstExprConstantBool":
        return False
    return bool(cond.get("value")) != (n["type"] == "AstStatRepeat")

def to_while(n):
    """`repeat B until false` is `while true do B end`, and the lifter only
    walks while loops: rewrite the node (v14's mapper folds the same shape)."""
    cond = n["condition"]
    n["type"] = "AstStatWhile"
    n["condition"] = {"type": "AstExprConstantBool", "value": True, "location": cond["location"]}
    n["hasDo"] = True

def fetch_shape(e, depth=0):
    """Compact rendering of a fetch expression for a rejection reason."""
    if depth > 4:
        return "..."
    t = e.get("type")
    if t == "AstExprLocal":
        return e["local"]["name"]
    if t == "AstExprGlobal":
        return e["global"]
    if t == "AstExprConstantNumber":
        return "%g" % e["value"]
    if t == "AstExprConstantNil":
        return "nil"
    if t == "AstExprConstantBool":
        return "true" if e.get("value") else "false"
    if t == "AstExprIndexExpr":
        return "%s[%s]" % (fetch_shape(e["expr"], depth + 1), fetch_shape(e["index"], depth + 1))
    if t == "AstExprIndexName":
        return "%s.%s" % (fetch_shape(e["expr"], depth + 1), e["index"])
    if t == "AstExprBinary":
        return "%s%s%s" % (fetch_shape(e["left"], depth + 1), BINTEXT.get(e["op"], e["op"]),
                           fetch_shape(e["right"], depth + 1))
    if t == "AstExprCall":
        return "%s(%s)" % (fetch_shape(e["func"], depth + 1),
                           ", ".join(fetch_shape(a, depth + 1) for a in e["args"]))
    if t in WRAPPERS:
        return "(%s)" % fetch_shape(e.get("expr") or e.get("expression"), depth + 1)
    return t or "?"

def _steps_pc(st, pc):
    """A counter advance between the opcode read and the handler tree
    (`pc = pc + 1`, `pc += 1`): the lifter runs it as an ordinary statement of
    the loop body, so it counts as part of the fetch only while the statement
    moves the counter by a constant and touches nothing else."""
    if st["type"] == "AstStatCompoundAssign":
        v = st["var"]
        return v["type"] == "AstExprLocal" and v["local"]["name"] == pc \
            and st["op"] in ("Add", "Sub") and st["value"]["type"] == "AstExprConstantNumber"
    if st["type"] == "AstStatAssign" and len(st["vars"]) == 1 and len(st["values"]) == 1:
        v = st["vars"][0]
        if v["type"] != "AstExprLocal" or v["local"]["name"] != pc:
            return False
        e, _ = unwrap_fetch(st["values"][0], ())
        if e["type"] != "AstExprBinary" or e["op"] not in ("Add", "Sub"):
            return False
        return local_name(e["left"]) == pc and e["right"]["type"] == "AstExprConstantNumber"
    return False

def dispatch_loop(n, ident):
    """The dispatch loop of an endless loop -> {"kind", "stmt", "tree", "rest",
    "op", "arr", "pc", "sub"} or None: the statement that reads one opcode out
    of an array, the if-tree that dispatches on it and what the read is
    (`kind`, from classify_fetch)."""
    if not endless_loop(n):
        return None
    body = n["body"]["body"]
    if len(body) < 2 or body[0]["type"] not in ("AstStatLocal", "AstStatAssign") \
            or len(body[0]["values"]) != 1:
        return None
    st = body[0]
    opname = st["vars"][0]["name"] if st["type"] == "AstStatLocal" else local_name(st["vars"][0])
    if not opname:
        return None
    kind = classify_fetch(st["values"][0], ident)
    if kind is None:
        return None
    arr, pc = kind[2], kind[3]
    k = 1
    while k < len(body) - 1 and _steps_pc(body[k], pc):
        k += 1
    if body[k]["type"] != "AstStatIf":
        return None
    return {"kind": kind[0], "stmt": st, "tree": body[k], "rest": body[k + 1:], "op": opname,
            "arr": arr, "pc": pc, "sub": kind[1]}

def _compares(tree, var, want):
    """Does the if-tree test `var` against at least `want` numbers (a dispatcher
    splits its opcode set across a whole tree)?"""
    return len(op_constants(tree, var)) >= want

def find_dispatchers(root):
    """while true do local op = ARR[PC]; if-tree ... end

    Also the wrappers a re-polymorphed build of the same VM writes instead of
    that bare fetch: a parenthesised or type-asserted read, a read wrapped in a
    call of an identity function, an assignment to an existing opcode variable,
    a `pc = pc + 1` ahead of the handler tree and a `repeat ... until false`
    loop. Those are folded into the canonical shape here, in the tree the lifter
    walks, because they read exactly the same value.

    A fetch that *computes* the opcode (`ARR[pc] bxor K`, `ARR[pc] + 1`, ...) is
    not folded: the if-tree then compares masked values while the lifter takes
    the program counter out of a plain `ARR[pc]`, so lifting it would silently
    misdispatch; near misses inside a VM closure are reported by
    dispatch_reasons() instead."""
    found = []
    ident = _identity_fns(root)

    def visit(n):
        d = dispatch_loop(n, ident)
        if d is None or d["kind"] != "plain":
            return
        if d["stmt"]["values"][0] is not d["sub"]:
            d["stmt"]["values"][0] = d["sub"]  # drop the wrapper: the lifter reads the bare subscript
        if local_name(d["sub"]["index"]) is None:
            d["sub"]["index"] = _bare_index(d["sub"])
        if n["type"] == "AstStatRepeat":
            to_while(n)
        found.append({"node": n, "op": d["op"], "arr": d["arr"], "pc": d["pc"], "tree": d["tree"],
                      "rest": d["rest"]})

    walk(root, visit)
    if not found:
        # Nothing liftable: say which part of the VM is unreadable rather than
        # letting the walk fail later as a generic "no dispatch loops".
        reasons = dispatch_reasons(root, ident)
        if reasons:
            raise UnsupportedDispatch("; ".join(reasons))
    return found

def dispatch_reasons(root, ident=None):
    """Why a build's dispatch loops were not lifted: the endless loops that are
    shaped like a VM dispatcher (one array read through one counter, a compare
    tree on the read value) inside the VM closure pattern, but whose fetch the
    lifter cannot fold. One string per loop."""
    reasons = []
    ident = _identity_fns(root) if ident is None else ident

    def vm_closure(stack):
        """The VM inner (vararg, no parameters) inside its maker (>= 2
        parameters) -- what closure_entries() needs to bind a dispatcher."""
        inner = next((i for i in range(len(stack) - 1, -1, -1)
                      if stack[i]["vararg"] and not stack[i]["args"]), None)
        return inner is not None and any(len(f["args"]) >= 2 for f in stack[:inner])

    def visit(n, stack):
        if not vm_closure(stack):
            return
        d = dispatch_loop(n, ident)
        if d is None or d["kind"] == "plain":
            return
        if not _compares(d["tree"], d["op"], 2):
            return
        reasons.append("dispatch loop at %s reads op = %s, not a plain %s[%s]: the opcode is computed, "
                       "so the handler table does not match the plain fetch the lifter reads"
                       % (n["location"], fetch_shape(d["stmt"]["values"][0]), d["arr"], d["pc"]))

    def down(n, stack):
        if isinstance(n, dict):
            t = n.get("type")
            if t == "AstExprFunction":
                stack = stack + [n]
            if t in ("AstStatWhile", "AstStatRepeat"):
                visit(n, stack)
            for v in n.values():
                down(v, stack)
        elif isinstance(n, list):
            for v in n:
                down(v, stack)
    down(root, [])
    return reasons

OPS = {"CompareLt": lambda a, b: a < b, "CompareLe": lambda a, b: a <= b,
       "CompareGt": lambda a, b: a > b, "CompareGe": lambda a, b: a >= b,
       "CompareEq": lambda a, b: a == b, "CompareNe": lambda a, b: a != b}
FLIP = {"CompareLt": "CompareGt", "CompareLe": "CompareGe", "CompareGt": "CompareLt",
        "CompareGe": "CompareLe", "CompareEq": "CompareEq", "CompareNe": "CompareNe"}

def eval_cond(cond, var, value):
    """Evaluate `var <op> const` for a concrete opcode value; None if not such a test."""
    if cond["type"] != "AstExprBinary" or cond["op"] not in OPS:
        return None
    l, r = cond["left"], cond["right"]
    op = cond["op"]
    if local_name(l) == var and r["type"] == "AstExprConstantNumber":
        return OPS[op](value, r["value"])
    if local_name(r) == var and l["type"] == "AstExprConstantNumber":
        return OPS[FLIP[op]](value, l["value"])
    return None

def resolve(tree, var, value):
    """Follow the if-tree for one opcode value and return the handler block."""
    node = tree
    while True:
        if node["type"] == "AstStatBlock":
            if len(node["body"]) >= 1 and node["body"][0]["type"] == "AstStatIf" \
                    and eval_cond(node["body"][0]["condition"], var, value) is not None:
                node = node["body"][0]
                continue
            return node
        if node["type"] == "AstStatIf":
            r = eval_cond(node["condition"], var, value)
            if r is None:
                return node
            if r:
                node = node["thenbody"]
            else:
                e = node.get("elsebody")
                if e is None:
                    return None
                node = e
            continue
        return node

def op_constants(tree, var):
    """The numbers an if-tree compares `var` against."""
    consts = set()

    def visit(n):
        if isinstance(n, dict):
            if n.get("type") == "AstExprBinary" and n.get("op") in OPS:
                for a, b in ((n["left"], n["right"]), (n["right"], n["left"])):
                    if local_name(a) == var and b.get("type") == "AstExprConstantNumber":
                        consts.add(b["value"])
            for v in n.values():
                visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    visit(tree)
    return consts

def opcode_bound(disp, cap=4096):
    """Opcodes to scan for one dispatch loop: one past the largest number its
    if-tree tests (`op <= K` still dispatches K), so a build that widened its
    opcode set past 256 is no longer truncated. Floored at the historic 256 (a
    narrow tree must not hide handlers) and capped at `cap` (a nonsense test,
    e.g. `op < 1e300`, would otherwise scan forever)."""
    consts = op_constants(disp["tree"], disp["op"])
    hi = int(max(consts)) + 1 if consts else 0
    return max(256, min(max(hi, 0), cap))

def handler_map(disp, lines, max_op=None):
    handlers = {}
    if max_op is None:
        max_op = opcode_bound(disp)
    for op in range(max_op):
        blk = resolve(disp["tree"], disp["op"], op)
        if blk is None:
            continue
        key = blk["location"]
        handlers.setdefault(key, {"ops": [], "node": blk})["ops"].append(op)
    return handlers

def main():
    path = sys.argv[1]
    root = load_ast(path)
    with open(path, encoding="latin-1") as f:
        lines = f.read().split("\n")
    try:
        disps = find_dispatchers(root)
    except UnsupportedDispatch as e:
        print("no liftable dispatch loop: %s" % e)
        return
    if len(sys.argv) == 2:
        for i, d in enumerate(disps, 1):
            h = handler_map(d, lines)
            print("dispatch %d: op=%s arr=%s pc=%s handlers=%d at %s" % (i, d["op"], d["arr"], d["pc"], len(h),
                                                                        d["node"]["location"]))
        return
    d = disps[int(sys.argv[2]) - 1]
    want = set(int(x) for x in sys.argv[3:])
    for op in sorted(want):
        blk = resolve(d["tree"], d["op"], op)
        print("---- op %d" % op)
        print(text_of(lines, blk) if blk else "<none>")

if __name__ == "__main__":
    main()

def instrument(src, disp_index, probes, root=None, tmp_path=None):
    """Insert Lua code at the start of chosen opcode handlers of one dispatch loop.

    probes: {opcode: "lua code"}; returns modified source. Only single-line
    sources (like Luraph output) are supported.
    """
    lines = src.split("\n")
    if root is None:
        root = load_ast(tmp_path)
    d = find_dispatchers(root)[disp_index - 1]
    inserts = []
    for op, code in probes.items():
        blk = resolve(d["tree"], d["op"], op)
        if blk is None:
            continue
        l1, c1, _, _ = loc(blk)

        inserts.append((l1, c1, code))
    for l1, c1, code in sorted(inserts, reverse=True):
        s = lines[l1]
        lines[l1] = s[:c1] + " " + code + " " + s[c1:]
    return "\n".join(lines)

def instrument_post(src, disp_index, root, make_code, reg="Z", pc="W"):
    """Append logging after simple `REG[..]=...` handlers. make_code(op, dest_expr) -> lua."""
    import re as _re
    lines = src.split("\n")
    d = find_dispatchers(root)[disp_index - 1]
    h = handler_map(d, lines)
    inserts = []
    for key, v in h.items():
        blk = v["node"]
        text = text_of(lines, blk)
        if (pc + "=") in text.replace(pc + "==", "") or "return" in text or "break" in text \
                or (pc + "+=") in text or (pc + "-=") in text:
            continue
        m = _re.match(r"\s*(" + reg + r"\[[A-Za-z_]+\[" + pc + r"\]\])=", text)
        if not m:
            continue
        l1, c1, l2, c2 = loc(blk)
        inserts.append((l2, c2, make_code(v["ops"][0], m.group(1))))
    for l2, c2, code in sorted(inserts, reverse=True):
        s = lines[l2]
        lines[l2] = s[:c2] + " " + code + " " + s[c2:]
    return "\n".join(lines)

def loop_names(disp):
    """(register array, pc variable) used by a dispatch loop's handlers."""
    return ("Z", "W") if disp["pc"] == "W" else ("l", "O")

def post_inserts(src_lines, disp, make_code):
    import re as _re
    reg, pc = loop_names(disp)
    out = []
    for v in handler_map(disp, src_lines).values():
        text = text_of(src_lines, v["node"])
        if (pc + "=") in text.replace(pc + "==", "") or "return" in text or "break" in text \
                or (pc + "+=") in text or (pc + "-=") in text:
            continue
        m = _re.match(r"\s*(" + reg + r"\[[A-Za-z_]+\[" + pc + r"\]\])=", text)
        if not m:
            continue
        l1, c1, l2, c2 = loc(v["node"])
        out.append((l2, c2, make_code(v["ops"][0], m.group(1), pc)))
    return out

def instrument_everything(src, root, make_post, make_loop):
    """Post-log simple handlers in every loop and log each dispatched instruction."""
    import re as _re
    lines = src.split("\n")
    inserts = []
    for d in find_dispatchers(root):
        inserts += post_inserts(lines, d, make_post)
    for l2, c2, code in sorted(inserts, reverse=True):
        s = lines[l2]
        lines[l2] = s[:c2] + " " + code + " " + s[c2:]
    out = "\n".join(lines)
    k = [0]

    def rep(m):
        k[0] += 1
        return m.group(0) + make_loop(k[0], m.group(1), m.group(3))
    return _re.sub(r"while true do (?:local )?([A-Za-z_]+)(?:,[A-Za-z_]+)*=([A-Za-z_]+)\[([A-Za-z_]+)\];", rep, out)

def closure_entries(root):
    """For each VM interpreter closure: (line, col of its first statement, proto variable name)."""
    disp_nodes = [d["node"] for d in find_dispatchers(root)]
    seen = {}

    def walk(n, stack):
        if isinstance(n, dict):
            if n.get("type") == "AstExprFunction":
                stack = stack + [n]
            if n.get("type") == "AstStatWhile" and any(n is d for d in disp_nodes):
                inner = next(f for f in reversed(stack) if f.get("vararg") and not f["args"])
                outer = next(f for f in reversed(stack) if len(f["args"]) >= 2)
                l1, c1, _, _ = loc(inner["body"]["body"][0])

                seen[(l1, c1)] = outer["args"][_maker_params(outer)[0]]["name"]
            for v in n.values():
                walk(v, stack)
        elif isinstance(n, list):
            for v in n:
                walk(v, stack)
    walk(root, [])
    return [(l, c, name) for (l, c), name in seen.items()]

def closure_makers(root):
    """For each VM closure template: (line, col just after the statement that
    stores the new closure in a local, that local's name, proto variable name).
    Luraph builds every closure of a proto with `S, h = n, function(...) ... end`
    inside a maker function whose second parameter is the proto."""
    disp_nodes = [d["node"] for d in find_dispatchers(root)]
    seen = {}

    def walk(n, stack, stmts):
        if isinstance(n, dict):
            t = n.get("type")
            if t == "AstExprFunction":
                stack = stack + [n]
            if t and t.startswith("AstStat"):
                stmts = stmts + [(n, len(stack))]
            if t == "AstStatWhile" and any(n is d for d in disp_nodes):
                oi = max(i for i, f in enumerate(stack) if len(f["args"]) >= 2)
                if oi + 1 < len(stack):
                    clo = stack[oi + 1]
                    st = [s for s, d in stmts if d == oi + 1]
                    st = st[-1] if st else None
                    if st and st["type"] == "AstStatAssign":
                        for v, e in zip(st["vars"], st["values"]):
                            e = unwrap_group(e)
                            if e is clo and local_name(v):
                                _, _, l2, c2 = loc(st)
                                seen[(l2, c2)] = (local_name(v), stack[oi]["args"][1]["name"])
            for v in n.values():
                walk(v, stack, stmts)
        elif isinstance(n, list):
            for v in n:
                walk(v, stack, stmts)
    walk(root, [], [])
    return [(l, c, var, pv) for (l, c), (var, pv) in seen.items()]

def decl_key(local):
    """Identity of a local: its declaration location."""
    return local["location"]

def unwrap_group(e):
    """Luraph sometimes writes the VM closure as `(function(...) ... end)`.
    The AST keeps the parentheses as an AstExprGroup, so identity checks
    against the closure node must look through them."""
    while isinstance(e, dict) and e.get("type") == "AstExprGroup":
        e = e.get("expr")
    return e

def maker_info(root, disp=None):
    disp_nodes = {id(d["node"]) for d in (disp if disp is not None else find_dispatchers(root))}
    out = {}

    def walk_tree(n, stack, stmts):
        if isinstance(n, dict):
            t = n.get("type")
            pushed_stack = False
            pushed_stmt = False
            if t == "AstExprFunction":
                stack.append(n)
                pushed_stack = True
            elif t and t.startswith("AstStat"):
                stmts.append((n, len(stack)))
                pushed_stmt = True
            if t == "AstStatWhile" and id(n) in disp_nodes:
                oi = max((i for i, f in enumerate(stack) if len(f["args"]) >= 2), default=-1)
                if oi != -1 and oi + 1 < len(stack):
                    clo = stack[oi + 1]
                    st = [s for s, d in stmts if d == oi + 1]
                    st = st[-1] if st else None
                    if st and st["type"] == "AstStatAssign":
                        for v, e in zip(st["vars"], st["values"]):
                            e = unwrap_group(e)
                            if e is clo and local_name(v):
                                _, _, l2, c2 = loc(st)
                                if (l2, c2) not in out:
                                    pi, ui = _maker_params(stack[oi])
                                    out[(l2, c2)] = {"at": (l2, c2), "var": local_name(v),
                                                     "proto": stack[oi]["args"][pi]["name"],
                                                     "proto_index": pi, "upvals_index": ui,

                                                     "pf_key": stack[oi]["args"][pi]["name"],
                                                     "maker": stack[oi], "vm": clo, "stmt": st}
                    elif st and st["type"] == "AstStatLocalFunction" and st.get("func") is clo:
                        # v15.2 binds the VM closure with `local function c(...)`
                        # instead of the classic `o,E=0,function(...)...end` assign.
                        # Same maker/clo positions, so the rest of the model is identical.
                        nm = st.get("name", {}).get("name")
                        _, _, l2, c2 = loc(st)
                        if nm and (l2, c2) not in out:
                            pi, ui = _maker_params(stack[oi])
                            out[(l2, c2)] = {"at": (l2, c2), "var": nm,
                                             "proto": stack[oi]["args"][pi]["name"],
                                             "proto_index": pi, "upvals_index": ui,
                                             "pf_key": stack[oi]["args"][pi]["name"],
                                             "maker": stack[oi], "vm": clo, "stmt": st}
            for v in n.values():
                walk_tree(v, stack, stmts)
            if pushed_stack:
                stack.pop()
            if pushed_stmt:
                stmts.pop()
        elif isinstance(n, list):
            for v in n:
                walk_tree(v, stack, stmts)
    walk_tree(root, [], [])
    for info in out.values():
        info["captures"] = _captures(info)
    return list(out.values())

def _maker_params(maker):
    """(proto parameter index, upvalue-list parameter index) of a closure maker.
    Layouts differ: function(e, proto, upvals) or, with repeated names,
    function(g, d, d, d, d, j) where the proto is the last one. The proto is
    the parameter indexed through itself (P[P[k]]: its fields are keyed by
    its own entries); the upvalue list is the first other parameter the body
    uses (only the last of repeated names is visible)."""
    args = maker["args"]
    visible = {}
    for i, a in enumerate(args):
        visible[a["name"]] = i
    counts = {}
    kcounts = {}    
    used = set()

    def visit(n):
        if isinstance(n, dict):
            if n.get("type") == "AstExprLocal":
                used.add(n["local"]["location"])
            if n.get("type") == "AstExprIndexExpr" and n["expr"].get("type") == "AstExprLocal" \
                    and n["index"].get("type") == "AstExprIndexExpr" \
                    and n["index"]["expr"].get("type") == "AstExprLocal" \
                    and n["index"]["expr"]["local"]["location"] == n["expr"]["local"]["location"]:
                k = n["expr"]["local"]["location"]
                counts[k] = counts.get(k, 0) + 1
            if n.get("type") == "AstExprIndexExpr" and n["expr"].get("type") == "AstExprLocal" \
                    and n["index"].get("type") == "AstExprConstantNumber":
                k = n["expr"]["local"]["location"]
                kcounts[k] = kcounts.get(k, 0) + 1
            for v in n.values():
                visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    visit(maker["body"])
    cands = [i for i in visible.values() if i > 0]
    pi = max(cands, key=lambda i: (counts.get(args[i]["location"], 0), i == 1)) if cands else 1
    if not counts.get(args[pi]["location"]):
        pi = 1

        kc = [i for i in cands if kcounts.get(args[i]["location"])]
        if kc:
            pi = max(kc, key=lambda i: kcounts[args[i]["location"]])
        elif kcounts.get(args[0]["location"]) and \
                not any(kcounts.get(a["location"]) for a in args[1:]):
            pi = 0
    others = sorted(i for i in visible.values() if i not in (0, pi) and args[i]["location"] in used)
    ui = others[0] if others else pi + 1
    return pi, ui

def _decls_in(fn):
    cache = fn.get("_decls")
    if cache is not None:
        return cache
    keys = {}

    def visit(n):
        if isinstance(n, dict):
            t = n.get("type")
            if t == "AstExprFunction" and n is not fn:
                return
            if t == "AstStatLocal":
                for v in n["vars"]:
                    keys[decl_key(v)] = v["name"]
            elif t == "AstStatLocalFunction":
                keys[decl_key(n["name"])] = n["name"]["name"]
            elif t in ("AstStatFor",):
                keys[decl_key(n["var"])] = n["var"]["name"]
            elif t == "AstStatForIn":
                for v in n["vars"]:
                    keys[decl_key(v)] = v["name"]
            for v in n.values():
                visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    for a in fn["args"]:
        keys[decl_key(a)] = a["name"]
    visit(fn["body"])
    fn["_decls"] = keys
    return keys

def _captures(info):
    maker_decls = _decls_in(info["maker"])
    used = {}

    def visit(n):
        if isinstance(n, dict):
            if n.get("type") == "AstExprLocal":
                k = decl_key(n["local"])
                if k in maker_decls:
                    used[k] = maker_decls[k]
            for v in n.values():
                visit(v)
        elif isinstance(n, list):
            for v in n:
                visit(v)
    visit(info["vm"])
    names = {}
    for k, name in used.items():
        names.setdefault(name, []).append(k)

    dup = {nm for nm, ks in names.items() if len(ks) > 1}
    by_name = {}
    for k, nm in maker_decls.items():
        by_name.setdefault(nm, []).append(k)
    return sorted(nm for nm in names if nm not in dup and len(by_name[nm]) == 1)

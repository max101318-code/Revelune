"""Specialize pure opcode tests without evaluating handlers or their effects."""
import math


def _unwrap(node):
    while node.get("type") in ("AstExprGroup", "AstExprTypeAssertion"):
        node = node.get("expr", {})
    return node


def _local(node):
    node = _unwrap(node)
    if node.get("type") == "AstExprLocal":
        return node["local"]["location"]
    return None


def _test(node, declaration, value):
    node = _unwrap(node)
    kind, op = node.get("type"), node.get("op")
    if kind == "AstExprConstantBool":
        return node["value"]
    if kind == "AstExprUnary" and op == "Not":
        result = _test(node["expr"], declaration, value)
        return None if result is None else not result
    if kind != "AstExprBinary":
        return None
    if op in ("And", "Or"):
        left = _test(node["left"], declaration, value)
        if left is None:
            return None
        if op == "And" and not left or op == "Or" and left:
            return left
        return _test(node["right"], declaration, value)
    left, right = _unwrap(node["left"]), _unwrap(node["right"])
    if _local(left) == declaration and right.get("type") == "AstExprConstantNumber":
        a, b = value, right["value"]
    elif _local(right) == declaration and left.get("type") == "AstExprConstantNumber":
        a, b = left["value"], value
    else:
        return None
    if op == "CompareLt": return a < b
    if op == "CompareLe": return a <= b
    if op == "CompareGt": return a > b
    if op == "CompareGe": return a >= b
    if op == "CompareEq": return a == b
    if op == "CompareNe": return a != b
    return None


def _specialize(node, declaration, value, depth=0):
    if node is None or depth >= 128:
        return node
    kind = node.get("type")
    if kind == "AstStatIf":
        result = _test(node["condition"], declaration, value)
        if result is not None:
            branch = node["thenbody"] if result else node.get("elsebody")
            return _specialize(branch, declaration, value, depth + 1) or {
                "type": "AstStatBlock", "body": []}
        return {**node,
                "thenbody": _specialize(node["thenbody"], declaration, value, depth + 1),
                "elsebody": _specialize(node.get("elsebody"), declaration, value, depth + 1)}
    if kind == "AstStatBlock":
        return {**node, "body": [_specialize(st, declaration, value, depth + 1)
                                 for st in node["body"]]}
    return node


def incoming_live(body, candidates, captured=(), return_live=()):
    """Keep incoming cells unless every path overwrites them before a read.

    Untouched cells remain live across the instruction. Unknown control flow
    keeps all cells; closures keep their captured cells even through calls.
    """
    candidates = frozenset(candidates)
    budget = [32768]

    def reads(nodes):
        pending, result = list(nodes), set()
        while pending:
            budget[0] -= 1
            if budget[0] < 0:
                return set(candidates)
            node = pending.pop()
            if isinstance(node, dict):
                if node.get("type") == "AstExprLocal":
                    key = node["local"]["location"]
                    if key in candidates:
                        result.add(key)
                else:
                    pending.extend(node.values())
            elif isinstance(node, (list, tuple)):
                pending.extend(node)
        return result

    def block(statements, after, depth, on_break=None, on_continue=None):
        if depth >= 128:
            return set(candidates)
        live = set(after)
        for node in reversed(statements):
            budget[0] -= 1
            if budget[0] < 0:
                return set(candidates)
            kind = node.get("type")
            if kind == "AstStatBlock":
                live = block(node["body"], live, depth + 1, on_break, on_continue)
            elif kind == "AstStatIf":
                other = node.get("elsebody")
                alternative = (() if other is None else other["body"]
                               if other.get("type") == "AstStatBlock" else [other])
                live = (block(node["thenbody"]["body"], live, depth + 1, on_break, on_continue)
                        | block(alternative, live, depth + 1, on_break, on_continue)
                        | reads([node["condition"]]))
            elif kind in ("AstStatWhile", "AstStatRepeat"):
                condition = node["condition"]
                constant = _unwrap(condition)
                known = constant.get("type") in ("AstExprConstantBool", "AstExprConstantNil",
                                                  "AstExprConstantNumber", "AstExprConstantString")
                truth = constant.get("type") not in ("AstExprConstantNil", "AstExprConstantBool") \
                    or constant.get("value") is True
                if kind == "AstStatWhile" and known and not truth:
                    continue
                condition_reads = reads([condition])
                exit_live = set(live)
                head = set()
                for _ in range(len(candidates) + 2):
                    if kind == "AstStatWhile":
                        updated = condition_reads | block(node["body"]["body"], head, depth + 1,
                                                           exit_live, head)
                        if not known or not truth:
                            updated |= exit_live
                    else:
                        tail = condition_reads | exit_live
                        if not known or not truth:
                            tail |= head
                        updated = block(node["body"]["body"], tail, depth + 1, exit_live, tail)
                    if updated == head:
                        break
                    head = updated
                else:
                    head = set(candidates)
                live = head
            elif kind in ("AstStatAssign", "AstStatLocal"):
                targets = node.get("vars", ())
                for target in targets:
                    key = target.get("location") if kind == "AstStatLocal" else _local(target)
                    live.discard(key)
                live |= reads(node.get("values", ()))
                if kind == "AstStatAssign":
                    live |= reads([target for target in targets if _local(target) is None])
            elif kind == "AstStatCompoundAssign":
                live |= reads([node["var"], node["value"]])
            elif kind == "AstStatExpr":
                live |= reads([node["expr"]])
            elif kind == "AstStatReturn":
                live = reads(node.get("list", ())) | (set(return_live) & candidates)
            elif kind == "AstStatBreak":
                live = set(candidates if on_break is None else on_break)
            elif kind == "AstStatContinue":
                live = set(candidates if on_continue is None else on_continue)
            else:
                # A loop may continue/break before later assignments. Its
                # backedges and the dispatch continuation need a separate CFG.
                live = set(candidates)
        return live

    return frozenset(block(body, candidates, 0) | (set(captured) & candidates))


def captured_locals(nodes):
    """Cells visible to nested functions cannot be killed around opaque calls."""
    pending, captured, budget = [(nodes, False)], set(), 32768
    while pending:
        budget -= 1
        if budget < 0:
            return None
        node, nested = pending.pop()
        if isinstance(node, dict):
            nested = nested or node.get("type") == "AstExprFunction"
            if nested and node.get("type") == "AstExprLocal":
                captured.add(node["local"]["location"])
            pending.extend((value, nested) for value in node.values() if isinstance(value, (dict, list, tuple)))
        elif isinstance(node, (list, tuple)):
            pending.extend((value, nested) for value in node)
    return frozenset(captured)


def assigned_locals(nodes):
    """Find writes to existing cells, including writes in enclosing helpers."""
    pending, assigned, budget = [nodes], set(), 32768
    while pending:
        budget -= 1
        if budget < 0:
            return None
        node = pending.pop()
        if isinstance(node, dict):
            kind = node.get("type")
            targets = node.get("vars", ()) if kind == "AstStatAssign" else (
                [node["var"]] if kind == "AstStatCompoundAssign" else (
                    [node["name"]] if kind == "AstStatFunction" else ()))
            assigned.update(key for target in targets if (key := _local(target)) is not None)
            pending.extend(value for value in node.values() if isinstance(value, (dict, list, tuple)))
        elif isinstance(node, (list, tuple)):
            pending.extend(node)
    return frozenset(assigned)


class DispatchPlan:
    LIMIT = 1024

    def __init__(self, body, declaration):
        self.first, self.body, self.declaration = body[0], body[1:], declaration
        self.cache = {}

    def tail(self, value):
        if type(value) not in (int, float) or type(value) is float and not math.isfinite(value):
            return self.body
        key = (type(value), value)
        if key not in self.cache:
            if len(self.cache) >= self.LIMIT:
                return self.body
            self.cache[key] = [_specialize(st, self.declaration, value) for st in self.body]
        return self.cache[key]


def plan(body):
    if not body:
        return None
    first = body[0]
    if first.get("type") != "AstStatLocal" \
            or len(first.get("vars", ())) != 1 or len(first.get("values", ())) != 1:
        return None
    fetch = _unwrap(first["values"][0])
    if fetch.get("type") != "AstExprIndexExpr":
        return None
    # A fresh local cell cannot be changed by an already existing closure.
    # Assignments to an outer opcode cell need whole-scope escape analysis.
    declaration = first["vars"][0].get("location")
    if declaration is None:
        return None
    # Inspect nested closures too: even a write hidden in a callback prevents
    # treating this lexical cell as constant for the instruction.
    pending = list(body[1:])
    while pending:
        node = pending.pop()
        if isinstance(node, dict):
            kind = node.get("type")
            targets = node.get("vars", ()) if kind == "AstStatAssign" else (
                [node["var"]] if kind == "AstStatCompoundAssign" else ())
            if any(_local(target) == declaration for target in targets):
                return None
            if kind == "AstStatFunction" and _local(node.get("name", {})) == declaration:
                return None
            pending.extend(node.values())
        elif isinstance(node, list):
            pending.extend(node)
    return DispatchPlan(body, declaration)

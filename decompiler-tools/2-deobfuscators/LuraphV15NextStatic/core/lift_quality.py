"""Machine-readable evidence for comparing lifts of the same capture."""
import hashlib
import json
import os
import re

import harness
from lexer import tokenize

MAX_OUTPUT_BYTES = 16 * 1024 * 1024


def literal_truth(node):
    while node.get("type") == "AstExprGroup":
        node = node["expr"]
    kind = node.get("type")
    if kind == "AstExprConstantBool":
        return node["value"]
    if kind == "AstExprConstantNil":
        return False
    if kind in ("AstExprConstantNumber", "AstExprConstantString"):
        return True
    return None


def empty_block(node):
    pending = [node]
    while pending:
        current = pending.pop()
        if current.get("type") != "AstStatBlock":
            return False
        pending.extend(current["body"])
    return True


def digest(path):
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def write_metrics(path, output, capture, stats, requests):
    size = os.path.getsize(output)
    valid = False
    diagnostics = 0
    empty_spins = 0
    if 0 < size <= MAX_OUTPUT_BYTES:
        parsed = harness.run_luau_ast(output)
        valid = parsed.returncode == 0
        with open(output, encoding="utf-8") as handle:
            text = handle.read()
        if valid:
            diagnostics += sum(len(re.findall(r"recursive proto|unexplored successor|not lifted|unreconstructable spot|"
                                              r"Luraph runtime function, not devirtualized|Luraph's VM object", token))
                               for kind, token in tokenize(text) if kind == "comment")
            todo = [json.loads(parsed.stdout.decode("latin-1"))["root"]]
            while todo:
                node = todo.pop()
                if isinstance(node, list):
                    todo.extend(node)
                elif isinstance(node, dict):
                    kind = node.get("type")
                    if kind in ("AstStatWhile", "AstStatRepeat") and empty_block(node["body"]):
                        truth = literal_truth(node["condition"])
                        if (kind == "AstStatWhile" and truth is True) or (kind == "AstStatRepeat" and truth is False):
                            empty_spins += 1
                    if node.get("type") == "AstExprCall":
                        fn = node["func"]
                        while fn.get("type") == "AstExprGroup":
                            fn = fn["expr"]
                        args = node["args"]
                        if fn.get("type") == "AstExprConstantNil":
                            diagnostics += 1
                        if fn.get("global") == "error" and args and args[0].get("type") == "AstExprConstantString":
                            message = args[0]["value"]
                            if message.startswith("devirt:") or "not devirtualized" in message:
                                diagnostics += 1
                    if node.get("type") == "AstExprGlobal" and node.get("global") in ("__DEVIRT_CHILD__", "__unresolved_upvalue"):
                        diagnostics += 1
                    todo.extend(v for k, v in node.items() if k != "local")
    data = {"version": 1, "syntax_valid": valid, "output_bytes": size,
            "output_sha256": digest(output), "capture_sha256": digest(capture),
            "functions": stats.get("functions", 0), "errors": stats.get("errors", 0),
            "fallbacks": stats.get("fallbacks", 0), "missing_constants": len(requests),
            "coverage": stats.get("coverage", []), "roots": stats.get("roots", []),
            "diagnostics": diagnostics + empty_spins, "empty_infinite_loops": empty_spins}
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(data, handle, sort_keys=True)
        handle.write("\n")
    return data

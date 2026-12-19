#!/usr/bin/env python3
"""Self-contained portable Lua/Luau static restorer (no third-party deps).

Standalone fallback for environments without the full toolchain. Mirrors the
safety rules of the Node-side src/astclean.js: strings/comments are protected
before any rewrite, and constant folding only touches PARENTHESISED binary
expressions so operator precedence can never break (the original portable.py
folded `1+2*3` into `3*3` - this version refuses unparenthesised folds).

Folding uses Lua semantics, not Python's:
  /  -> float division           // -> floor division
  %  -> sign follows divisor     ^  -> float power
Division/modulo by zero and non-finite results are refused, not folded.
"""
from __future__ import annotations

import math
import re
from collections import Counter

_TOKEN = re.compile(
    r'''(--\[(=*)\[.*?\]\2\]|--[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[(=*)\[.*?\]\3\])''',
    re.S,
)
_NUM = r"(?:0[xX][0-9A-Fa-f]+|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)"


def _protect(src):
    saved = []

    def repl(m):
        saved.append(m.group(0))
        return f"\x00{len(saved) - 1}\x00"

    return _TOKEN.sub(repl, src), saved


def _restore(src, saved):
    return re.sub(r"\x00(\d+)\x00", lambda m: saved[int(m.group(1))], src)


def _number(s):
    try:
        if s.lower().startswith("0x"):
            v = int(s, 16)
            return float(v) if abs(v) > 2**53 else v
        return float(s) if any(c in s for c in ".eE") else int(s)
    except Exception:
        return None


def _fmt(a, b, v, op):
    ints = isinstance(a, int) and isinstance(b, int)
    if op in ("/", "^"):
        if v != v or v in (float("inf"), float("-inf")):
            return None
        r = repr(float(v))
        return r if ("." in r or "e" in r) else r + ".0"
    if ints:
        return str(v) if abs(v) <= 2**53 else None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    return str(v)


def fold_numeric(src):
    # Parenthesised pairs only - see module docstring. The trailing lookahead
    # refuses folds whose literal result would sit before . .. : ( [ , where Lua
    # requires the parens because a bare literal is not a prefixexp.
    pat = re.compile(rf"\(\s*(-?{_NUM})\s*([+\-*/%^]|//)\s*(-?{_NUM})\s*\)(?!\s*[:.([])")

    def repl(m):
        a, op, b = _number(m.group(1)), m.group(2), _number(m.group(3))
        if a is None or b is None:
            return m.group(0)
        try:
            if op == "+":
                v = a + b
            elif op == "-":
                v = a - b
            elif op == "*":
                v = a * b
            elif op == "/":
                if b == 0:
                    return m.group(0)
                v = a / b
            elif op == "//":
                if b == 0:
                    return m.group(0)
                v = math.floor(a / b)
            elif op == "%":
                if b == 0:
                    return m.group(0)
                v = a - math.floor(a / b) * b
            elif op == "^":
                v = a ** b
            else:
                return m.group(0)
        except Exception:
            return m.group(0)
        out = _fmt(a, b, v, op)
        return out if out is not None else m.group(0)

    prev = None
    while prev != src:  # nested parens: iterate to fixpoint
        prev = src
        src = pat.sub(repl, src)
    return src


_LIT = rf"(?:true|false|{_NUM})"


def simplify_booleans(src):
    for p, r in (
        (r"\bnot\s+true\b", "false"),
        (r"\bnot\s+false\b", "true"),
        (r"\bnot\s+nil\b", "true"),
        (r"\btrue\s+and\s+([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()", r"\1"),
        (r"\bfalse\s+or\s+([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()", r"\1"),
        # nil: equal only to nil; nil or X == X; nil and X == nil
        (r"\(\s*nil\s*==\s*nil\s*\)", "true"),
        (r"\(\s*nil\s*~=\s*nil\s*\)", "false"),
        (rf"\(\s*nil\s*==\s*{_LIT}\s*\)", "false"),
        (rf"\(\s*{_LIT}\s*==\s*nil\s*\)", "false"),
        (rf"\(\s*nil\s*~=\s*{_LIT}\s*\)", "true"),
        (rf"\(\s*{_LIT}\s*~=\s*nil\s*\)", "true"),
        (r"\bnil\s+or\s+([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()", r"\1"),
        (r"\bnil\s+and\s+([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()", "nil"),
    ):
        src = re.sub(p, r, src)
    return src


def remove_semicolons(src):
    return re.sub(r"\s*;\s*", "\n", src)


def normalize_whitespace(src):
    lines = [line.rstrip() for line in src.replace("\r\n", "\n").replace("\r", "\n").splitlines()]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines) + ("\n" if lines else "")


def format_lua(src):
    out, indent = [], 0
    dedent = {"end", "elseif", "else", "until"}
    for raw in src.replace("\r\n", "\n").replace("\r", "\n").splitlines():
        s = raw.strip()
        if not s:
            continue
        first = s.split(None, 1)[0]
        if first in dedent or s.startswith("end"):
            indent = max(0, indent - 1)
        out.append("    " * indent + s)
        if first in {"function", "if", "for", "while", "repeat", "do"} or s.endswith((" then", " do")):
            indent += 1
        elif first in {"else", "elseif"}:
            indent += 1
    return "\n".join(out) + "\n"


def analyze(src):
    checks = {
        "loadstring_or_load": r"\b(?:loadstring|load)\s*\(",
        "getfenv_setfenv": r"\b(?:getfenv|setfenv)\s*\(",
        "debug_library": r"\bdebug\.",
        "huge_numeric_literals": r"\b\d{12,}\b",
        "hex_literals": r"\b0[xX][0-9A-Fa-f]+\b",
        "string_byte": r"\bstring\.(?:byte|char)\s*\(",
        "table_concat": r"\btable\.concat\s*\(",
        "pcall_xpcall": r"\b(?:pcall|xpcall)\s*\(",
        "generated_names": r"\b(?:v\d+|l\d+|upvalue\d+|local_\d+)\b",
        "vm_dispatch_words": r"\b(?:dispatch|dispatcher|opcode|opcodes|bytecode)\b",
        "vm_program_counter": r"\bpc\s*=\s*",
        "vm_stack_indexing": r"\bstack\s*\[",
        "vm_infinite_loop": r"while\s+true\s+do",
    }
    stats = {k: len(re.findall(v, src, re.I)) for k, v in checks.items()}
    ids = re.findall(r"\b[A-Za-z_][A-Za-z0-9_]*\b", src)
    keywords = {"and", "break", "do", "else", "elseif", "end", "false", "for", "function",
                "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then",
                "true", "until", "while", "continue", "type", "export"}
    stats["top_identifiers"] = Counter(x for x in ids if x not in keywords).most_common(15)
    stats["lines"], stats["bytes"] = len(src.splitlines()), len(src.encode("utf-8"))
    return stats


def restore_text(src, do_format=False):
    protected, saved = _protect(src)
    x = simplify_booleans(fold_numeric(remove_semicolons(protected)))
    x = _restore(x, saved)
    return format_lua(x) if do_format else normalize_whitespace(x)


def make_report(stats):
    lines = ["LuaRestore portable static analysis report", "=" * 42]
    for k, v in stats.items():
        if k != "top_identifiers":
            lines.append(f"{k}: {v}")
    lines.append("\nTop identifiers:")
    lines.extend(f"  {x}: {n}" for x, n in stats.get("top_identifiers", []))
    return "\n".join(lines) + "\n"

"""Same translation as zhfilter.js (shared rules in zh_rules.json); active only when DEOB_LANG=zh."""
import json
import os
import re
import sys

_RULES = None


def _rules():
    global _RULES
    if _RULES is None:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "zh_rules.json"), encoding="utf-8") as f:
            _RULES = [(re.compile(p), re.sub(r"\$(\d)", r"\\\1", o)) for p, o in json.load(f)]
    return _RULES


def translate_line(line):
    for rx, out in _rules():
        if rx.search(line):
            return rx.sub(out, line, count=1)
    return line


def translate(text):
    # See zhfilter.js: a piped Windows child ends its lines with CRLF. Python's `.` matches `\r`
    # but `$` does not sit before one, so a rule ending in a literal (`...$`) went untranslated
    # here while a `(.*)$` rule swallowed the `\r` into its group. Deciding it once per line keeps
    # this copy and the JS copy saying the same thing about the same bytes.
    out = []
    for line in text.split("\n"):
        cr = "\r" if line.endswith("\r") else ""
        out.append(translate_line(line[:-1] if cr else line) + cr)
    return "\n".join(out)


class _Writer:
    def __init__(self, inner):
        self._inner = inner

    def write(self, s):
        return self._inner.write(translate(s))

    def __getattr__(self, name):
        return getattr(self._inner, name)


def install():
    if os.environ.get("DEOB_LANG") != "zh":
        return
    try:
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.stderr = _Writer(sys.stderr)

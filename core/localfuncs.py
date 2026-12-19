import json
import os
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BIN_DIR = os.path.join(HERE, "..", "bin") if os.path.exists(os.path.join(HERE, "..", "bin")) else os.path.join(HERE, "bin")

def _exe():
    return os.path.join(BIN_DIR, "luau-ast.exe" if os.name == "nt" else "luau-ast")

def _ast(text):
    """Parse with luau-ast, or raise a sentence that names the reason.

    `json.loads(out)["root"]` on an empty stdout is what the user used to see for every
    failure of this tool: "Expecting value: line 1 column 1 (char 0)" printed after
    "[!] naming pass failed:", which says nothing about a rejected line, a crashed parser
    or a missing binary (#251)."""
    exe = _exe()
    with tempfile.NamedTemporaryFile("w", suffix=".luau", delete=False, encoding="utf-8", newline="\n") as f:
        f.write(text)
        path = f.name
    try:
        try:
            r = subprocess.run([exe, path], capture_output=True)
        except OSError as ex:
            raise RuntimeError("%s 無法執行（%s）" % (exe, ex))
    finally:
        os.remove(path)
    err = [ln.strip() for ln in (r.stderr or b"").decode("latin-1").strip().splitlines()]
    # luau-ast's own first line is the banner "Parse errors were encountered:"; the position and
    # the reason sit under it, and a person can only act on the second half.
    why = next((ln for ln in err if ln.startswith("(")), err[0] if err else "")
    if r.returncode != 0 or not r.stdout.strip():
        raise RuntimeError("%s 沒有交出 AST（exit=%s%s）" % (
            exe, r.returncode, ("；" + why[:200]) if why else ""))
    try:
        return json.loads(r.stdout.decode("latin-1"))["root"]
    except ValueError as ex:
        raise RuntimeError("%s 的輸出不是 JSON（前 120 bytes: %r）" % (exe, r.stdout[:120])) from ex

def _walk(n, fn):
    if isinstance(n, dict):
        fn(n)
        for v in n.values():
            if isinstance(v, (dict, list)):
                _walk(v, fn)
    elif isinstance(n, list):
        for v in n:
            _walk(v, fn)

def rewrite(text):
    root = _ast(text)
    hits = []

    def visit(n):
        if n.get("type") != "AstStatLocal" or len(n.get("vars", [])) != 1 or len(n.get("values", [])) != 1:
            return
        fn = n["values"][0]
        if fn.get("type") != "AstExprFunction":
            return
        var = n["vars"][0]
        refs = []
        _walk(fn, lambda x: refs.append(x) if x.get("type") == "AstExprLocal"
              and x["local"]["location"] == var["location"] else None)
        if not refs:
            l, c = map(int, n["location"].split(" - ")[0].split(","))
            hits.append((l, c, var["name"]))

    _walk(root, visit)
    lines = text.split("\n")
    for l, c, name in hits:
        s = lines[l].encode("utf-8")        
        head = ("local %s = function(" % name).encode("utf-8")
        if s[c:c + len(head)] == head:
            lines[l] = (s[:c] + ("local function %s(" % name).encode("utf-8") + s[c + len(head):]).decode("utf-8")
    return "\n".join(lines)

if __name__ == "__main__":
    import sys
    p = sys.argv[1]
    with open(p, encoding="utf-8") as f:
        t = f.read()
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(rewrite(t))

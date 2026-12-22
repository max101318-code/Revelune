import os
import sys
import tempfile
from types import SimpleNamespace

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(ROOT, "core")
sys.path.insert(0, CORE)

from obfuscators.luraph_v15.driver import devirtualize
from obfuscators.luraph_v15 import vmmap


class FakeJob:
    def __init__(self):
        self.args = SimpleNamespace(devirt_rounds=2)
        self.source_path = "input.lua"
        self.writes = []

    def credit_header(self):
        return ""

    def write(self, path, text):
        self.writes.append((path, text))


class FailedRerunDevirt:
    class WalkCache:
        pass

    @staticmethod
    def run_big_stack(fn, *args):
        return fn(*args)

    @staticmethod
    def collect_requests(*args):
        return {"functions": 1, "walked": 1, "errors": 1}, {"1:2"}, "buf"

    @staticmethod
    def lift_program(*args):
        return "lifted with constants so far", {"functions": 1, "errors": 0, "fallbacks": 0}, set(), "buf"

    @staticmethod
    def same_patches(old, new):
        return False

    @staticmethod
    def finish_text(text):
        return text


with tempfile.TemporaryDirectory() as tmp:
    job = FakeJob()
    ppath = os.path.join(tmp, "protos.json")
    dpath = os.path.join(tmp, "output.lua")
    devirtualize(
        job,
        ppath,
        dpath,
        {},
        lambda cfg: (None, None),
        devirt=FailedRerunDevirt,
    )
    assert len(job.writes) == 1
    assert job.writes[0][0] == dpath
    assert job.writes[0][1] == "lifted with constants so far\n"
    assert not os.path.exists(dpath)

print("1 test passed")

# The v15 dispatch-loop mapper: which opcode reads a re-polymorphed build may
# write and still be the same VM, and which it has to refuse.

PRE = ("local A, P, o = {}, 0, 0 local function I(x) return x end "
       "local function J(x) return x + 1 end ")
TREE = "if o<2 then P=P+1 elseif o<4 then A[P]=1 else return end"

def loop(stmt, head="while true do ", tail=" end"):
    """A chunk with one endless loop that opens with `stmt`."""
    return PRE + head + stmt + " " + TREE + tail

def vm_loop(stmt, head="while true do ", tail=" end"):
    """The same loop inside the closure pattern dispatchers are bound to: a
    vararg VM function made by a function of two or more parameters."""
    return ("local function mk(v, proto, ups) return function(...) "
            + PRE.replace("{}", "proto") + head + stmt + " " + TREE + tail + " end end")

def read(box, name, src):
    """Parse a snippet with the project's own AST dumper."""
    path = os.path.join(box, name)
    with open(path, "w", encoding="latin-1") as f:
        f.write(src)
    return vmmap.load_ast(path)

def op_read(disp):
    """The fetch statement a mapper result leaves for the lifter: devirt's
    Stepper reads body[0].values[0].index.local out of exactly this tree."""
    v = disp["node"]["body"]["body"][0]["values"][0]
    assert v["type"] == "AstExprIndexExpr", v["type"]
    assert v["index"]["local"]["name"] == disp["pc"], v
    return v

def one(box, src, label):
    d = vmmap.find_dispatchers(read(box, "case.luau", src))
    assert len(d) == 1, (label, len(d))
    return d[0]

def test_fetch_wrappers(box):
    """Every value-preserving spelling of `op = A[P]` maps to that read."""
    for label, stmt in (("bare", "local o = A[P]"), ("parenthesised", "local o = (A[P])"),
                        ("doubled", "local o = ((A[P]))"), ("type asserted", "local o = A[P] :: number"),
                        ("identity call", "local o = I(A[P])"), ("wrapped identity", "local o = (I(A[P]))"),
                        ("parenthesised index", "local o = A[(P)]")):
        d = one(box, loop(stmt), label)
        assert (d["op"], d["arr"], d["pc"]) == ("o", "A", "P"), label
        assert op_read(d) is not None, label
    print("  ok opcode read wrappers")

def test_op_variable_and_repeat(box):
    """The opcode may already be a local, and the loop may be a repeat."""
    for label, stmt, head, tail in (
            ("assign", "o = A[P]", "while true do ", " end"),
            ("assign wrapped", "o = (A[P])", "while true do ", " end"),
            ("repeat", "local o = A[P]", "repeat ", " until false"),
            ("repeat assign", "o = A[P]", "repeat ", " until false"),
            ("repeat identity call", "local o = I(A[P])", "repeat ", " until false")):
        d = one(box, loop(stmt, head, tail), label)
        assert d["node"]["type"] == "AstStatWhile", label  # folded for the lifter
        assert op_read(d) is not None, label
    print("  ok opcode variable and repeat dispatchers")

def test_counter_step(box):
    """`pc = pc + 1` ahead of the handler tree is part of the read; a step of
    any other local is not a dispatcher."""
    for stmt in ("local o = A[P] P = P + 1", "local o = A[P] P += 1", "local o = A[P] P = P - 1"):
        d = one(box, loop(stmt), stmt)
        assert op_read(d) is not None, stmt
        assert d["tree"]["type"] == "AstStatIf", stmt
    # a step that reads anything else is not a counter step, so no tree follows
    for stmt in ("local o = A[P] Q = Q + 1", "local o = A[P] P = Q + 1", "local o = A[P] P = A[1]",
                 "local o = A[P] P = o"):
        assert vmmap.find_dispatchers(read(box, "step.luau", loop(stmt))) == [], stmt
    print("  ok counter step before the handler tree")

REFUSED = ("local o = A[P] - 7", "local o = bit32.bxor(A[P], 7)", "local o = A[P] + 1",
           "local o = A[P] % 256", "local o = A[P] and A[P] or 0", "local o = A[P + 1]",
           "local o = J(A[P])")

def test_refused_reads(box):
    """A computed opcode read is the same VM but the handler table is keyed by
    the masked value, so it is refused by name instead of lifted wrong."""
    for stmt in REFUSED:
        fetch = stmt[len("local o = "):]
        try:
            vmmap.find_dispatchers(read(box, "mask.luau", vm_loop(stmt)))
            raise AssertionError("lifted a computed read: " + stmt)
        except vmmap.UnsupportedDispatch as e:
            assert fetch in str(e), (stmt, str(e))
        # the same loop at the top of a chunk is just a loop: no dispatcher, no alarm
        assert vmmap.find_dispatchers(read(box, "plain.luau", loop(stmt))) == [], stmt
    # one array read through two different counters, or two different arrays, is
    # not an opcode read at all, so there is nothing to report either
    for stmt in ("local o = A[P] + A[Q]", "local o = A[P] + A[o]", "local o = A[P] * A[o] % 3",
                 "local o = A[P] + B[P]", "local o = A[P][B]"):
        assert vmmap.find_dispatchers(read(box, "pairs.luau", vm_loop(stmt))) == [], stmt
    # a computed read no if-tree dispatches on is not a dispatcher either
    loose = ("local function mk(v, proto, ups) return function(...) " + PRE.replace("{}", "proto")
             + "while true do local o = A[P] - 1 if P < 3 then return end end end end")
    assert vmmap.find_dispatchers(read(box, "noflags.luau", loose)) == []
    print("  ok computed opcode reads are refused with a reason")

def test_plain_loops(box):
    """Ordinary Lua stays out of the dispatch table."""
    for label, src in (
            ("numeric for", "local t, sum = {}, 0 for i = 1, 10 do sum = sum + t[i] end"),
            ("counting while", "local t, i, s = {}, 1, 0 while i <= 10 do local v = t[i] s = s + v i = i + 1 end"),
            ("endless, no read", "local s = 0 while true do s = s + 1 if s < 5 then break end end"),
            ("global array", "local i = 0 while true do local v = G[i] if v < 5 then i = i + 1 else break end end"),
            ("until a condition", "local t, i = {}, 1 repeat local v = t[i] if v < 5 then i = i + 1 else break end until i > 10"),
            ("two arrays", loop("local o = A[P] + B[P]")),
            ("array by a table", loop("local o = A[B[P]]")),
            ("no handler tree", PRE + "while true do local o = A[P] P = P + 1 end"),
    ):
        assert vmmap.find_dispatchers(read(box, "g.luau", src)) == [], label
    print("  ok plain loops are not dispatchers")

def test_handler_scan_bound(box):
    """handler_map follows the tree's own opcode range, capped and floored."""
    def ops(src):
        d = one(box, src, "bound")
        return d, sorted(op for v in vmmap.handler_map(d, []).values() for op in v["ops"])
    _, got = ops(PRE + "while true do local o = A[P] if o<300 then A[1]=1 elseif o<600 then A[2]=2 else return end end")
    assert got == list(range(601)), got[-3:]
    d, got = ops(PRE + "while true do local o = A[P] if o<50000 then A[1]=1 elseif o<50001 then A[2]=2 else return end end")
    assert vmmap.opcode_bound(d) == 4096 and got[-1] == 4095, got[-3:]
    d, got = ops(loop("local o = A[P]"))
    assert vmmap.opcode_bound(d) == 256 and got[-1] == 255, got[-3:]
    assert len(ops(loop("local o = A[P]", "repeat ", " until false"))[1]) == 256
    print("  ok handler_map opcode bound")

with tempfile.TemporaryDirectory() as box:
    for case in (test_fetch_wrappers, test_op_variable_and_repeat, test_counter_step,
                 test_refused_reads, test_plain_loops, test_handler_scan_bound):
        case(box)

print("6 dispatch mapper tests passed")

# The two whole-program text passes (`names.py`, `localfuncs.py`) both parse through
# bin/luau-ast, and both print whatever that parse raises. #251 was the message: reading an
# empty stdout as JSON reached the console as "Expecting value: line 1 column 1 (char 0)",
# which names neither the rejected line, the crashed parser, nor the missing binary.

import localfuncs
import names


def test_ast_rejected_source_names_the_exit(box):
    """A source luau-ast refuses reports the exit code and which line it rejected."""
    try:
        localfuncs._ast("local x = \n")
        raise AssertionError("a broken source parsed")
    except RuntimeError as ex:
        msg = str(ex)
        assert "luau-ast" in msg and "exit=" in msg, msg
        assert "(1, 0)" in msg and "Expected identifier" in msg, msg
        assert "Parse errors were encountered" not in msg, msg
        assert "Expecting value" not in msg, msg
    print("  ok a refused source names luau-ast and its exit code")


def test_ast_failed_exit_with_output_names_the_exit(box):
    """A parser that printed a half AST and still failed is not read as a parse."""
    restore = fake_run(box, returncode=1, stdout=b'{"root": {"type": "AstStatBlock"}}')
    try:
        try:
            localfuncs._ast("return 1\n")
            raise AssertionError("a failed parse returned an AST")
        except RuntimeError as ex:
            assert "exit=1" in str(ex), ex
    finally:
        restore()
    print("  ok a non-zero exit is reported even when output was printed")


def test_ast_missing_binary_names_the_file(box):
    """With no parser on disk the pass says so instead of decoding nothing."""
    keep = localfuncs.BIN_DIR
    localfuncs.BIN_DIR = box
    try:
        try:
            localfuncs._ast("return 1\n")
            raise AssertionError("a missing parser parsed")
        except RuntimeError as ex:
            assert "luau-ast" in str(ex) and "Expecting value" not in str(ex), ex
    finally:
        localfuncs.BIN_DIR = keep
    print("  ok a missing parser is reported as a missing parser")


class _Stub:
    """A luau-ast process that returned what the test asked it to return."""
    def __init__(self, cmd, returncode=0, stdout=b"{}", stderr=b""):
        assert "luau-ast" in os.path.basename(str(cmd[0])).lower(), cmd
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def fake_run(box, **keep):
    """Point the parser at a stub instead of the real binary, and hand back a restorer.

    The three failure messages are chosen by what the process returns, and this repo can only
    make luau-ast refuse a file - it cannot make it exit 0 with nothing on stdout, nor print a
    panic where JSON should be. Those two paths are reached here, with the real subprocess.run
    put back in the caller's `finally`."""
    keep["run"] = localfuncs.subprocess.run
    localfuncs.subprocess.run = lambda *a, **k: _Stub(a[0], **{k2: v for k2, v in keep.items() if k2 != "run"})
    def restore():
        localfuncs.subprocess.run = keep["run"]
    return restore


def test_ast_empty_output_names_the_parser(box):
    """exit 0 and no bytes is a parse that did not happen, not a JSON error (#251)."""
    restore = fake_run(box, stdout=b"")
    try:
        try:
            localfuncs._ast("return 1\n")
            raise AssertionError("empty output parsed")
        except RuntimeError as ex:
            assert "沒有交出 AST" in str(ex) and "exit=0" in str(ex), ex
            assert "Expecting value" not in str(ex), ex
    finally:
        restore()
    print("  ok an empty parse is reported as no parse")


def test_ast_non_json_output_names_the_bytes(box):
    """A parser that prints something that is not JSON says what it printed."""
    restore = fake_run(box, stdout=b"stack overflow in AST visitor")
    try:
        try:
            localfuncs._ast("return 1\n")
            raise AssertionError("non-JSON output parsed")
        except RuntimeError as ex:
            assert "不是 JSON" in str(ex) and "stack overflow" in str(ex), ex
            assert "Expecting value" not in str(ex), ex
    finally:
        restore()
    print("  ok a non-JSON parse reports the bytes it got")


def test_ast_cleans_up_its_temp_file(box):
    """The parse writes the source out, so a failed parse must still take the file back."""
    made = []
    real = localfuncs.tempfile.NamedTemporaryFile
    def spy(*a, **k):
        f = real(*a, **k)
        made.append(f.name)
        return f
    localfuncs.tempfile.NamedTemporaryFile = spy
    try:
        try:
            localfuncs._ast("local x = \n")
        except RuntimeError:
            pass
    finally:
        localfuncs.tempfile.NamedTemporaryFile = real
    assert made, "no temporary source was written at all"
    left = [p for p in made if os.path.exists(p)]
    assert not left, left
    print("  ok the temporary source is removed even when the parse failed")


def test_spacing_says_nothing_about_a_source_it_cannot_parse(box):
    """The layout pass has no message to give: it hands back the text exactly as it came."""
    import spacing
    assert spacing.space("local x = \n") == "local x = \n", "a broken source was edited anyway"
    print("  ok the layout pass changes nothing it cannot parse")


def test_namer_shares_the_message(box):
    """The naming pass asks the same helper, so it cannot drift back to a bare JSON error."""
    assert localfuncs._ast("local function a(b) return b end\n")["type"] == "AstStatBlock"
    assert names.Namer("local abc = 1\nreturn abc\n").root["type"] == "AstStatBlock"
    try:
        names.Namer("local x = \n")
        raise AssertionError("a broken source named")
    except RuntimeError as ex:
        assert "luau-ast" in str(ex) and "exit=" in str(ex), ex
    print("  ok names.Namer uses the same failure message")


def test_jit_maker_endless_repeat(box):
    """v15.1 Strong LPH_JIT makers may spell the dispatch state machine as
    `repeat ... until false`. Recognise it and fold it to the while loop the
    JIT lifter walks; a repeat with a real exit is not a dispatcher."""
    from obfuscators.luraph_v15 import devirt

    maker_src = ("local function mk(g, P) local W = P[P[1]] return function(a) "
                 "local s = 1 %s local o = W[s] if o < 2 then return end s = s + 1 %s end end")
    for label, head, tail, expected in (
            ("while", "while true do ", " end", True),
            ("repeat-until-false", "repeat ", " until false", True),
            ("repeat-until-condition", "repeat ", " until s > 3", False)):
        src = maker_src % (head, tail)
        root = read(box, "jit_%s.luau" % label, src)
        fn = next(n for n in devirt.iter_nodes(root) if n.get("type") == "AstExprFunction")
        parts = devirt.jit_maker_parts(fn)
        if not expected:
            assert parts is None, label
            continue
        assert parts is not None, label
        pi, inner = parts
        assert pi == 1, (label, pi)
        loops = [st for st in inner["body"]["body"] if st["type"] == "AstStatWhile"]
        assert len(loops) == 1, (label, [st["type"] for st in inner["body"]["body"]])
    print("  ok LPH_JIT dispatch recognises repeat-until-false")


def test_local_function_closure_maker(box):
    """v15.2 binds the VM closure with `local function c(...) return function(...)`
    rather than the classic `o,E=0,function(...)...end` assignment. Both put the
    same VM closure at the same stack slot, so maker_info must recognise the new
    spelling; without this the whole VM model is invisible and devirt lifts 0
    functions. The classic form is guarded by the vendored v15.0 fixture below."""
    tree = "if o<2 then P=P+1 elseif o<4 then A[P]=1 else return end"
    body = ("local A, P = proto, 0 local function I(x) return x end "
            "while true do local o = A[P] " + tree + " end")
    localfn = ("local function mk(v, proto, ups) local function c(...) "
               + body + " end return c end")
    root = read(box, "maker_localfn.luau", localfn)
    disp = vmmap.find_dispatchers(root)
    makers = vmmap.maker_info(root, disp)
    assert len(disp) == 1, len(disp)
    assert len(makers) == 1, len(makers)
    info = makers[0]
    assert info["var"] == "c", info["var"]
    assert info["proto_index"] == 1, info["proto_index"]
    assert info["upvals_index"] == 2, info["upvals_index"]
    assert "captures" in info, info

    # regression: the real v15.0 fixture still yields exactly two VM models
    from obfuscators.luraph_v15 import devirt
    fixture = os.path.join(ROOT, "decompiler-tools", "2-deobfuscators",
                           "luraph-v14x-v15-deobfuscator", "Deobfuscator",
                           "samples", "001_vm_like_dispatch-obfuscated.lua")
    if os.path.isfile(fixture):
        _, _, vms, _ = devirt.analyze_source(fixture)
        assert len(vms) == 2, len(vms)
    print("  ok local-function maker maps; classic v15.0 fixture still yields 2 VMs")


with tempfile.TemporaryDirectory() as box:
    for case in (test_ast_rejected_source_names_the_exit,
                 test_ast_failed_exit_with_output_names_the_exit,
                 test_ast_missing_binary_names_the_file,
                 test_ast_empty_output_names_the_parser, test_ast_non_json_output_names_the_bytes,
                 test_ast_cleans_up_its_temp_file,
                 test_spacing_says_nothing_about_a_source_it_cannot_parse,
                 test_namer_shares_the_message,
                 test_jit_maker_endless_repeat,
                 test_local_function_closure_maker):
        case(box)

print("10 luau-ast failure-message tests passed")

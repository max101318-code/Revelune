"""P1 2026-12-06: the Luraph v15 lifter must emit source-dialect (Lua 5.1) statements.

The vendored ground-truth fixture `001_vm_like_dispatch.lua` is plain Lua 5.1,
but the restored delivery used to contain `n += 1` / `n -= 1`, which Lua 5.1
refuses with `'=' expected near '+'`. A restoration that cannot run where its
source ran is not a restoration. Plain `x = x + y` is valid in Lua 5.1 AND in
Luau, so it is strictly more portable. These tests pin the emitter itself; the
full benchmark pins that the same change does not fake a T3_ir/FULLY result.
"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "core"))

import codegen as CG
from luasym import Bin, Const, Multi, Reg, Upval

passed = 0


def t(name, fn):
    global passed
    fn()
    passed += 1
    print("ok " + name)


def render(assign, names=None):
    return CG.Renderer(names or {}).stmt(assign, "")[0]


def t_reg_add_is_plain_assignment():
    # x = x + 1 (the exact shape Luraph emits for its stack-pointer update)
    st = CG.AssignS([Reg(0)], Multi([Bin("Add", Reg(0), Const(1))]))
    out = render(st, {0: "n"})
    assert out == "n = n + 1", out
    assert "+=" not in out, out


def t_reg_sub_is_plain_assignment():
    st = CG.AssignS([Reg(0)], Multi([Bin("Sub", Reg(0), Const(1))]))
    out = render(st, {0: "sp"})
    assert out == "sp = sp - 1", out
    assert "-=" not in out, out


def t_upval_compound_is_plain_assignment():
    # the same fold used to fire on upvalues (handler closures capture sp/stack)
    st = CG.AssignS([Upval(3)], Multi([Bin("Add", Upval(3), Const(1))]))
    out = render(st)
    assert "+=" not in out and out.endswith(" = upv3 + 1"), out


def t_other_binops_stay_plain():
    for op, sym in (("Mul", "*"), ("Div", "/"), ("Mod", "%"),
                    ("Pow", "^"), ("Concat", "..")):
        st = CG.AssignS([Reg(0)], Multi([Bin(op, Reg(0), Const(2))]))
        out = render(st, {0: "v"})
        assert out == "v = v %s 2" % sym, (op, out)


def t_two_target_assignment_untouched():
    st = CG.AssignS([Reg(0), Reg(1)], Multi([Reg(2), Reg(3)]))
    out = render(st, {0: "a", 1: "b", 2: "c", 3: "d"})
    assert out == "a, b = c, d", out


def t_lua51_parses_the_rendered_statement():
    """When a Lua 5.1 binary is available, the emitted statement must parse.

    This is the check that would have caught the original defect: `n += 1`
    fails here while `n = n + 1` passes. Skipped cleanly without the binary.
    """
    import glob
    import subprocess

    candidates = glob.glob(os.path.join(
        ROOT, "decompiler-tools", "2-deobfuscators",
        "Prometheus-DeobfuscatorV2", "Prometheus", "bin", "lua*.exe"))
    if not candidates:
        print("  (skip Lua 5.1 parse gate: no binary here)")
        return
    st = CG.AssignS([Reg(0)], Multi([Bin("Add", Reg(0), Const(1))]))
    line = render(st, {0: "n"})
    src = "local n = 0\n%s\nassert(n == 1)\n" % line
    r = subprocess.run([candidates[0], "-e", src], capture_output=True, text=True)
    assert r.returncode == 0, (line, r.stdout, r.stderr)


for case in (t_reg_add_is_plain_assignment,
             t_reg_sub_is_plain_assignment,
             t_upval_compound_is_plain_assignment,
             t_other_binops_stay_plain,
             t_two_target_assignment_untouched,
             t_lua51_parses_the_rendered_statement):
    t(case.__name__, case)

print("%d Luraph Lua 5.1 output tests passed" % passed)

"""Control-flow flattening: the state-machine fallback is only needed when the blocks
really do not run in code order. These tests pin both halves - a chain of blocks is written
as a plain sequence, and anything with a branch, a back edge or an open-ended last block
keeps the dispatcher, because guessing there costs correctness."""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "core"))

from structure import (Block, SBlock, SLoop, SReturn, SError, SCrash,
                       linear_chain, state_machine, static_condition)
from luasym import Const, Bin, Un
import codegen as CG

passed = 0


def t(name, fn):
    global passed
    fn()
    passed += 1
    print("ok " + name)


def blk(bid, kind="goto", succ=(), stmts=(), values=None, error=None, cond=None):
    b = Block(bid)
    b.kind = kind
    b.succ = list(succ)
    b.stmts = list(stmts)
    b.values = values
    b.error = error
    b.cond = cond
    return b


def graph(*blocks):
    return 1, {b.id: b for b in blocks}


def chain_graph():
    return graph(
        blk(1, stmts=["a"], succ=[2]),
        blk(2, stmts=["b"], succ=[3]),
        blk(3, kind="ret", values=["x"], stmts=["c"]),
    )


def branch_graph():
    return graph(
        blk(1, kind="cond", cond="c", succ=[2, 3]),
        blk(2, stmts=["t"], succ=[3]),
        blk(3, kind="ret", values=["x"]),
    )


def has_loop(out):
    return any(isinstance(s, SLoop) for s in out)


def is_sequence(out):
    assert isinstance(out, SBlock), "expected an SBlock, got %r" % (out,)
    assert not has_loop(out), "a dispatch loop survived into the sequence"
    assert [s for s in out[:3]] == ["a", "b", "c"], "block order lost: %r" % (out,)
    assert isinstance(out[3], SReturn) and out[3].values == ["x"], "return missing: %r" % (out,)
    assert len(out) == 4, "unexpected extra statements: %r" % (out,)


def ends_with(out, kind):
    assert out is not None, "a straight chain was refused"
    assert isinstance(out[-1], kind), "expected a trailing %s, got %r" % (kind.__name__, out[-1])
    assert not has_loop(out), "dispatch loop left in"


def refused(out):
    assert out is None, "a non-linear flow was flattened into a sequence anyway: %r" % (out,)


def keeps_dispatcher(out):
    assert has_loop(out), "a branching function lost its dispatcher: %r" % (out,)
    assert isinstance(out[1], SLoop), "expected `local state = 1` then the loop, got %r" % (out,)


t("a chain of fall-through blocks is written as a sequence, not a dispatcher",
  lambda: is_sequence(linear_chain(*chain_graph())))

t("state_machine drops the scaffolding for a chain (no while true, no state dispatch)",
  lambda: is_sequence(state_machine(*chain_graph(), "state")))

t("a chain that ends in an error or a crash keeps that ending", lambda: (
    ends_with(linear_chain(*graph(
        blk(1, stmts=["a"], succ=[2]),
        blk(2, kind="error", error="boom", stmts=["b"]))), SError),
    ends_with(linear_chain(*graph(
        blk(1, stmts=["a"], succ=[2]),
        blk(2, kind="crash", stmts=["b"]))), SCrash)))

t("a branching block is refused, and the dispatcher stays for it", lambda: (
    refused(linear_chain(*branch_graph())),
    keeps_dispatcher(state_machine(*branch_graph(), "state"))))

t("a back edge is refused", lambda: refused(linear_chain(*graph(
    blk(1, stmts=["a"], succ=[2]),
    blk(2, stmts=["b"], succ=[3]),
    blk(3, stmts=["c"], succ=[2])))))

t("a last block that still jumps somewhere is refused", lambda: refused(linear_chain(*graph(
    blk(1, stmts=["a"], succ=[2]),
    blk(2, stmts=["b"], succ=[2])))))

t("a block with two successors is refused even when marked goto", lambda: refused(linear_chain(*graph(
    blk(1, kind="goto", stmts=["a"], succ=[2, 3]),
    blk(2, stmts=["b"], succ=[3]),
    blk(3, kind="ret", values=["x"]))))
)

t("a single-block function is left to the normal structurer", lambda: refused(linear_chain(*graph(
    blk(1, kind="ret", values=["x"], stmts=["a"]))))
)

def opaque_graph(cond):
    return graph(
        blk(1, kind="cond", cond=cond, succ=[2, 3], stmts=["a"]),
        blk(2, stmts=["b"], succ=[4]),
        blk(3, stmts=["DEAD"], succ=[4]),
        blk(4, kind="ret", values=["x"], stmts=["c"]),
    )

t("literal-true opaque predicate is not a branch: the dead edge is dropped",
  lambda: is_sequence(linear_chain(*opaque_graph(Bin("CompareEq", Const(1), Const(1))))))

def takes_else(out):
    assert isinstance(out, SBlock) and [x for x in out[:3]] == ["a", "DEAD", "c"], out
    assert "b" not in out, out
    assert not has_loop(out)

t("literal-false opaque predicate takes the else edge",
  lambda: takes_else(linear_chain(*opaque_graph(Bin("CompareNe", Const(2), Const(2))))))

t("arithmetic literal predicate is decided through the existing folder",
  lambda: is_sequence(linear_chain(*opaque_graph(
      Bin("CompareLt", Bin("Add", Const(1), Const(2)), Const(4))))))

t("not-of-literal predicate is decided", lambda: is_sequence(linear_chain(*opaque_graph(
    Un("Not", Const(False))))))

t("a condition reading state is still a branch and keeps its dispatcher", lambda: (
    refused(linear_chain(*opaque_graph(Bin("CompareEq", CG.LocalName("x"), Const(1))))),
    keeps_dispatcher(state_machine(*opaque_graph(
        Bin("CompareEq", CG.LocalName("x"), Const(1))), "state"))))

t("state_machine deflates a literal-decided chain without a dispatcher",
  lambda: is_sequence(state_machine(*opaque_graph(
      Bin("CompareEq", Const(1), Const(1))), "state")))

# P2: compound and/or opaque predicates. Luraph builds these as `A and B` /
# `A or B`; a decided side short-circuits even when the other reads state, so
# the dead edge must be dropped instead of forcing a dispatcher. Semantics
# match src/astclean.js constCondTruth and Lua truthiness (0 is truthy).
_t = Bin("CompareEq", Const(1), Const(1))
_f = Bin("CompareNe", Const(2), Const(2))       # 2 ~= 2 -> false
_u = Bin("CompareEq", CG.LocalName("x"), Const(1))  # reads runtime state

t("and of two true literals is decided true",
  lambda: (static_condition(Bin("And", _t, _t)) is True,
           is_sequence(linear_chain(*opaque_graph(Bin("And", _t, _t)))))[1])
t("and with a false literal is decided false regardless of a state side",
  lambda: (static_condition(Bin("And", _u, _f)) is False,
           static_condition(Bin("And", _f, _u)) is False,
           takes_else(linear_chain(*opaque_graph(Bin("And", _u, _f))))))
t("or with a true literal is decided true regardless of a state side",
  lambda: (static_condition(Bin("Or", _u, _t)) is True,
           static_condition(Bin("Or", _t, _u)) is True,
           is_sequence(linear_chain(*opaque_graph(Bin("Or", _u, _t))))))
t("or of two false literals is decided false",
  lambda: (static_condition(Bin("Or", _f, _f)) is False,
           takes_else(linear_chain(*opaque_graph(Bin("Or", _f, _f))))))
t("and/or with no decided side stay unknown and keep the dispatcher",
  lambda: (static_condition(Bin("And", _u, _u)) is None,
           static_condition(Bin("Or", _u, _u)) is None,
           refused(linear_chain(*opaque_graph(Bin("And", _u, _u)))),
           keeps_dispatcher(state_machine(*opaque_graph(Bin("And", _u, _u)), "state"))))
t("numeric literal 0 is truthy in a compound and-predicate",
  lambda: static_condition(Bin("And", Const(0), _t)) is True)

print("%d tests passed" % passed)

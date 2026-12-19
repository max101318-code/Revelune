import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import portable  # noqa: E402


def rt(src):
    return portable.restore_text(src).strip()


def test_fold_only_parenthesised():
    assert rt("return 1+2*3") == "return 1+2*3"
    assert rt("return (1+2)*3") == "return 3*3"


def test_fold_lua_semantics():
    assert rt("return (7//2)") == "return 3"
    assert rt("return (-7%3)") == "return 2"
    assert rt("return (1/2)") == "return 0.5"


def test_literal_suffix_parens_kept():
    assert rt("x = (1+2)[1]") == "x = (1+2)[1]"
    assert rt("x = (1+2)..y") == "x = (1+2)..y"
    assert rt("x = (1+2).y") == "x = (1+2).y"


def test_strings_protected():
    assert rt('print("(1+2)")') == 'print("(1+2)")'


def test_nil_rules():
    assert rt("x = (nil == nil)") == "x = true"
    assert rt("x = (nil ~= nil)") == "x = false"
    assert rt("x = (nil == 5)") == "x = false"
    assert rt("x = (5 ~= nil)") == "x = true"
    assert rt("x = nil or y") == "x = y"
    assert rt("x = nil and y") == "x = nil"
    assert rt("x = not nil") == "x = true"
    assert rt("x = (nil < 5)") == "x = (nil < 5)"


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
            print("ok", name)
    print(f"{n} tests passed")

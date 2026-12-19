"""pytest entry point for the two self-running Python suites in this folder.

`devirt_driver.test.py` and `structure_deflatten.test.py` are run by `npm test` as plain
scripts (`python tests/<file>`), which is why they print their own PASS lines. Their
names do not match pytest's `test_*.py` / `*_test.py` collection patterns, so an editor
or CI running pytest silently collected neither one. This shim gives pytest something to
collect without moving the suites (and without breaking the npm chain that calls them).

It deliberately imports nothing from pytest: the functions below also run as a plain
script, which is how they are checked here on a machine with no pytest installed.
"""
import contextlib
import importlib.util
import io
import re
from pathlib import Path

SUITES = ("devirt_driver.test.py", "structure_deflatten.test.py",
          "luraph_lua51_output.test.py")


def _load(name):
    path = Path(__file__).resolve().parent / name
    spec = importlib.util.spec_from_file_location("suite_" + re.sub(r"\W+", "_", path.stem), path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run(name):
    """Both suites check themselves while they load - every case is an assert at module
    level - so loading without an exception is the pass. The captured output is what
    proves the cases really ran, rather than the file being imported as a no-op."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        _load(name)
    text = buf.getvalue()
    assert re.search(r"\d+(?: \w+)* tests passed", text), f"{name} produced no result line:\n{text}"
    return text


def test_devirt_driver_suite():
    _run(SUITES[0])


def test_structure_deflatten_suite():
    _run(SUITES[1])


def test_luraph_lua51_output_suite():
    _run(SUITES[2])


if __name__ == "__main__":
    for suite in SUITES:
        line = _run(suite).strip().splitlines()[-1]
        print(f"  PASS {suite} through the shim ({line})")
    print(f"{len(SUITES)} shim tests passed")

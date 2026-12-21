#!/usr/bin/env python3
"""Self-running tests for tools/envlog_replay.py (p740 snapshot hook 離線原型).

測的是：事件格式 fail-closed、seq 連續、六種 kind、遮蔽、可追溯重放產物、
不執行事件內容，以及 CLI 的三條路徑。全程只用無害合成樣本。
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location(
    "envlog_replay", ROOT / "tools" / "envlog_replay.py")
ev = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ev)


def log(*events):
    return ev.render_events(list(events))


def one(kind="load", value="return 1+1", seq=1):
    return ev.make_event(seq, kind, "synthetic://unit", 4, 9, value)


def t_header_and_schema_validation():
    r = ev.validate(log(one()))
    assert r["ok"] is True and r["events"] == 1, r
    assert r["schema"] == "revelune.snapshot-hook/1", r
    assert r["seq_range"] == [1, 1], r


def t_all_six_kinds_supported():
    kinds = ("load", "loadstring", "string_decoded", "env_read", "env_write", "const_pool_read")
    r = ev.validate(log(*[one(k, seq=i + 1) for i, k in enumerate(kinds)]))
    assert all(r["counts"][k] == 1 for k in kinds), r


def t_wrong_header_schema_rejected():
    bad = ev.render_events([one()]).replace(ev.SCHEMA, "other/9", 1)
    try:
        ev.validate(bad)
    except ev.FormatError:
        return
    raise AssertionError("wrong schema must be rejected")


def t_contiguous_seq_required():
    bad = log(one(seq=1), one(seq=3))
    try:
        ev.validate(bad)
    except ev.FormatError:
        return
    raise AssertionError("seq gap must be rejected")


def t_unknown_kind_rejected():
    e = one()
    e["kind"] = "exec"
    bad = log(e)
    try:
        ev.validate(bad)
    except ev.FormatError:
        return
    raise AssertionError("unknown kind must be rejected")


def t_missing_origin_field_rejected():
    e = one()
    del e["origin"]["column"]
    try:
        ev.validate(log(e))
    except ev.FormatError:
        return
    raise AssertionError("missing origin.column must be rejected")


def t_oversized_value_needs_truncated_flag():
    big = ev.make_event(1, "load", "synthetic://unit", 1, 1, "x" * 5000)
    assert big["truncated"] is True and big["bytes"] == 5000, big
    ev.validate(log(big))
    big["value"] = "x" * 5000
    big["truncated"] = False
    try:
        ev.validate(log(big))
    except ev.FormatError:
        return
    raise AssertionError("oversized value without flag must be rejected")


def t_redaction_keeps_structure_and_bytes():
    plain = log(one("string_decoded", "print"))
    red = ev.redact(plain)
    r = ev.validate(red)
    assert r["events"] == 1 and r["counts"]["string_decoded"] == 1, r
    assert "sha256:" in red and "print" not in red, red
    assert json.loads(red.splitlines()[1])["bytes"] == 5, red


def t_replay_writes_traceable_files():
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "replay"
        manifest = ev.replay(log(one(), one("env_write", "x", 2)), out)
        assert sorted(p.name for p in out.iterdir()) == [
            "events.canonical.jsonl", "manifest.json", "replay.txt"], manifest
        body = (out / "replay.txt").read_text(encoding="utf-8")
        assert body.startswith("1\tload\tsynthetic://unit:4:9\t"), body
        assert manifest["events"] == 2 and manifest["files"], manifest


def t_replay_refuses_existing_output():
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "replay"
        out.mkdir()
        try:
            ev.replay(log(one()), out)
        except ev.FormatError:
            return
        raise AssertionError("existing output must not be overwritten")


def t_no_execution_side_effect():
    marker = Path(tempfile.gettempdir()) / "envlog_replay_should_not_exist.txt"
    if marker.exists():
        marker.unlink()
    evil = f'local _=io.open("{marker.as_posix()}", "w"):write("x")'
    ev.validate(log(one("loadstring", evil)))
    assert not marker.exists(), "驗證器執行了事件內容"


def t_cli_validate_json_and_self_test():
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "events.jsonl"
        src.write_text(log(one()), encoding="utf-8", newline="\n")
        r = subprocess.run([sys.executable, str(ROOT / "tools/envlog_replay.py"),
                            "--validate", str(src)], capture_output=True, text=True)
        assert r.returncode == 0, r.stdout + r.stderr
        assert json.loads(r.stdout)["events"] == 1, r.stdout
    st = subprocess.run([sys.executable, str(ROOT / "tools/envlog_replay.py"),
                         "--self-test"], capture_output=True, text=True)
    assert st.returncode == 0 and "5/5 passed" in st.stdout, st.stdout + st.stderr


def t_cli_replay_refuses_overwrite_input():
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "events.jsonl"
        src.write_text(log(one()), encoding="utf-8", newline="\n")
        r = subprocess.run([sys.executable, str(ROOT / "tools/envlog_replay.py"),
                            "--replay", str(src), str(src)], capture_output=True, text=True)
        assert r.returncode != 0, r.stdout + r.stderr
        assert "拒絕覆蓋輸入檔" in r.stderr, r.stderr


TESTS = [v for k, v in sorted(globals().items()) if k.startswith("t_")]

if __name__ == "__main__":
    failed = 0
    for fn in TESTS:
        try:
            fn()
            print(f"ok   {fn.__name__}")
        except Exception as e:
            failed += 1
            print(f"FAIL {fn.__name__}: {e}")
            import traceback
            traceback.print_exc()
    print(f"# {len(TESTS) - failed} passed, {failed} failed")
    raise SystemExit(1 if failed else 0)

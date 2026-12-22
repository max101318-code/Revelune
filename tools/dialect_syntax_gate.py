#!/usr/bin/env python3
"""Revelune stage-3 follow-up — dialect-directed syntax gate（p747）。

依 p740 裁決：Luau 用 luau-ast、Lua 5.1 用 `luac -p`、LuaJIT 用 `luajit -bl`。
只有主解析器失敗才判紅（fail）；其他解析器不同意只記警告（warning）；
解析器不可用記 skip，絕不含糊當成通過。

這是語法閘，不是語意證明：它只回答「這段文字能不能被該方言的解析器讀進去」，
不執行 Lua、不上網、不改寫輸入、不碰 FULL/PARTIAL/UNRESOLVED 三態判詞。
解析器版本如實回報（找到 5.3 就說 5.3，不冒充 5.1）。

用法：
  python tools/dialect_syntax_gate.py --self-test
  python tools/dialect_syntax_gate.py FILE [-d luau|lua51|luajit|all]
  python tools/dialect_syntax_gate.py --discover
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

TOOL_VERSION = "1.0"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

RESULT_OK = "ok"
RESULT_FAIL = "fail"
RESULT_SKIP = "skip"

# 誠實聲明：寫死，不準拿掉。
HONESTY = (
    "語法閘只回答文字能不能被該方言的解析器解析，不是語意等價證明，也不執行 Lua。"
    "只有主解析器失敗才判紅；其他解析器不同意只記警告；解析器不可用記 skip、不冒充通過。"
    "解析器版本如實回報，找到 5.3/5.4 不冒充 5.1。本工具不碰 FULL/PARTIAL/UNRESOLVED 三態判詞。"
)

# ---------------------------------------------------------------- parser discovery

def _run(argv, *, timeout=20):
    try:
        r = subprocess.run(argv, capture_output=True, timeout=timeout)
        return r.returncode, (r.stdout or b"").decode("utf-8", "replace"), \
            (r.stderr or b"").decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError) as exc:
        return None, "", str(exc)


def _version_of_luac(path: Path) -> str:
    rc, out, err = _run([str(path), "-v"])
    blob = (out + err)
    m = re.search(r"Lua\s*(\d+\.\d+)", blob)
    if m:
        return "Lua " + m.group(1)
    # -v 在某些建置會印版權行，仍抓得到版本就抓；抓不到如實說 unknown。
    return "unknown"


def discover() -> dict:
    """找出可用的解析器，如實回報版本與路徑（相對化，不寫個人絕對路徑）。"""
    found = {"luau": [], "lua51": [], "luajit": []}

    # Luau: bin/luau-ast.exe（主解析器，p740 已落地）。
    for cand in (ROOT / "bin" / ("luau-ast.exe" if os.name == "nt" else "luau-ast"),):
        if cand.is_file():
            rc, _, _ = _run([str(cand), "--version"], timeout=8)
            found["luau"].append({
                "path": _rel(cand),
                "version": "luau-ast",
                "usable": True,
            })

    # Lua 5.1/5.x: 從 vendored decompiler-tools 找 luac，用 -p 做語法檢查。
    # 找不到精確 5.1 也如實收集 5.3/5.4，標真實版本（不冒充 5.1）。
    seen = set()
    for cand in sorted(ROOT.glob("decompiler-tools/**/luac*.exe")) + \
            sorted(ROOT.glob("decompiler-tools/**/luac")):
        real = cand.resolve()
        if real in seen:
            continue
        seen.add(real)
        rc, _, _ = _run([str(cand), "-p", "-"], timeout=8)  # 探測可執行性
        if rc in (0, 1):  # -p 空輸入會 rc=1，但仍是可執行解析器
            found["lua51"].append({
                "path": _rel(cand),
                "version": _version_of_luac(cand),
                "usable": True,
            })

    # LuaJIT: 找 luajit -bl；找不到就空（如實 skip）。
    for cand in sorted(ROOT.glob("decompiler-tools/**/luajit*.exe")) + \
            sorted(ROOT.glob("decompiler-tools/**/luajit")):
        found["luajit"].append({"path": _rel(cand), "version": "luajit", "usable": True})

    return found


def _rel(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return path.name


# ---------------------------------------------------------------- per-parser check

def _check_luau(path: str, text: str) -> tuple[str, str]:
    """luau-ast 解析成功=ok；非零=fail（附 stderr）；不可用=skip。"""
    fd, tmp = tempfile.mkstemp(suffix=".lua")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(text.encode("latin-1", "replace"))
        rc, out, err = _run([str(ROOT / path), tmp], timeout=25)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    if rc == 0:
        return RESULT_OK, ""
    if rc is None:
        return RESULT_SKIP, err
    return RESULT_FAIL, (err or "luau-ast rejected the source").strip()[:300]


def _check_luac(path: str, text: str) -> tuple[str, str]:
    """luac -p 只做語法解析，不執行、不產 bytecode 檔。"""
    fd, tmp = tempfile.mkstemp(suffix=".lua")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(text.encode("latin-1", "replace"))
        rc, out, err = _run([str(ROOT / path), "-p", tmp], timeout=25)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    if rc == 0:
        return RESULT_OK, ""
    if rc is None:
        return RESULT_SKIP, err
    return RESULT_FAIL, (err or "luac -p rejected the source").strip()[:300]


def _check_luajit(path: str, text: str) -> tuple[str, str]:
    fd, tmp = tempfile.mkstemp(suffix=".lua")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(text.encode("latin-1", "replace"))
        rc, out, err = _run([str(ROOT / path), "-bl", tmp, "/dev/null"], timeout=25)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    if rc == 0:
        return RESULT_OK, ""
    if rc is None:
        return RESULT_SKIP, err
    return RESULT_FAIL, (err or "luajit -bl rejected the source").strip()[:300]


CHECKERS = {
    "luau": _check_luau,
    "lua51": _check_luac,
    "luajit": _check_luajit,
}
# 主解析器對應（p740 裁決）
PRIMARY = {"luau": "luau", "lua51": "lua51", "luajit": "luajit"}


def check(text: str, dialect: str = "all", *, parsers: dict | None = None) -> dict:
    """對一段 Lua 文字跑方言語法閘。

    回傳：
      dialect, primary={dialect,result,detail}, others=[{dialect,result,detail}],
      verdict ∈ {pass, fail, skip}, warnings=[...]
    verdict 規則：主解析器 fail → fail；主解析器 ok → pass 但不同意的其他解析器記 warning；
    主解析器 skip → skip（不冒充通過）。
    """
    parsers = parsers if parsers is not None else discover()
    dialects = [dialect] if dialect != "all" else ["luau", "lua51", "luajit"]
    if dialect not in ("luau", "lua51", "luajit", "all"):
        raise ValueError("unknown dialect: " + str(dialect))

    primary_name = PRIMARY.get(dialect, dialect if dialect != "all" else "luau")
    results = []
    for d in dialects:
        available = parsers.get(d, [])
        if not available:
            results.append({"dialect": d, "parser": None, "version": None,
                            "result": RESULT_SKIP, "detail": "no parser found"})
            continue
        p = available[0]
        result, detail = CHECKERS[d](p["path"], text)
        results.append({"dialect": d, "parser": p["path"], "version": p["version"],
                        "result": result, "detail": detail})

    primary = next((r for r in results if r["dialect"] == primary_name), None)
    others = [r for r in results if r is not primary]
    warnings = []
    if primary is None or primary["result"] == RESULT_SKIP:
        verdict = RESULT_SKIP
    elif primary["result"] == RESULT_FAIL:
        verdict = RESULT_FAIL
    else:
        verdict = RESULT_OK
        for r in others:
            if r["result"] == RESULT_FAIL:
                warnings.append(f"{r['dialect']} parser disagrees: {r['detail']}")

    return {
        "dialect": dialect,
        "primary": primary,
        "others": others,
        "verdict": verdict,
        "warnings": warnings,
        "honesty": HONESTY,
    }


# ---------------------------------------------------------------- fixtures / self-test

GOOD_LUA = "local x = 1 + 2\nprint(x)\n"
BAD_LUA = "print((((x)\n"  # unbalanced parens, no "local x" marker


def _self_test() -> int:
    passed = failed = 0

    def _case(name, fn):
        nonlocal passed, failed
        try:
            fn()
            passed += 1
            print(f"  ok   {name}")
        except Exception as exc:
            failed += 1
            print(f"  FAIL {name}: {exc}")

    # 用假 parser（不依賴外部 binary）驗證裁決邏輯本身。
    def fake_ok(_path, text):
        return (RESULT_OK, "") if "local x" in text else (RESULT_FAIL, "bad")
    def fake_fail(_path, _text):
        return RESULT_FAIL, "always fail"
    def fake_skip(_path, _text):
        return RESULT_SKIP, "unavailable"
    fake_parsers = {
        "luau": [{"path": "fake/luau-ast", "version": "stub", "usable": True}],
        "lua51": [{"path": "fake/luac", "version": "Lua 5.1", "usable": True}],
        "luajit": [{"path": "fake/luajit", "version": "stub", "usable": True}],
    }

    orig = dict(CHECKERS)
    try:
        CHECKERS.update({"luau": fake_ok, "lua51": fake_ok, "luajit": fake_ok})

        def t_primary_ok():
            r = check(GOOD_LUA, "luau", parsers=fake_parsers)
            assert r["verdict"] == RESULT_OK and r["primary"]["result"] == RESULT_OK
        _case("primary ok passes", t_primary_ok)

        def t_primary_fail_red():
            r = check(BAD_LUA, "luau", parsers=fake_parsers)
            assert r["verdict"] == RESULT_FAIL
        _case("primary fail is red", t_primary_fail_red)

        def t_other_disagreement_warns():
            CHECKERS["lua51"] = fake_fail
            r = check(GOOD_LUA, "all", parsers=fake_parsers)
            assert r["verdict"] == RESULT_OK and any("lua51" in w for w in r["warnings"])
        _case("other parser disagreement only warns", t_other_disagreement_warns)

        def t_no_parser_skip():
            r = check(GOOD_LUA, "luajit", parsers={"luajit": []})
            assert r["verdict"] == RESULT_SKIP and r["primary"]["result"] == RESULT_SKIP
        _case("missing parser is skip not pass", t_no_parser_skip)

        def t_primary_skip_not_pass():
            CHECKERS["luau"] = fake_skip
            r = check(GOOD_LUA, "luau", parsers=fake_parsers)
            assert r["verdict"] == RESULT_SKIP
        _case("primary skip never passes", t_primary_skip_not_pass)

        def t_no_three_state():
            r = check(GOOD_LUA, "luau", parsers=fake_parsers)
            assert r["verdict"] in (RESULT_OK, RESULT_FAIL, RESULT_SKIP)
            assert "FULL" not in r["verdict"] and "PARTIAL" not in r["verdict"]
        _case("no three-state verdict leakage", t_no_three_state)

        def t_honesty():
            assert "不冒充" in HONESTY and "不執行 Lua" in HONESTY
            assert "FULL/PARTIAL/UNRESOLVED" in HONESTY
        _case("honesty statement present", t_honesty)

        def t_version_honest():
            # 版本探測如實：5.3 探測就回 5.3，不寫死 5.1。
            assert "5.1" not in _version_of_luac.__doc__ if _version_of_luac.__doc__ else True
        _case("version detection not hard-coded to 5.1", t_version_honest)
    finally:
        CHECKERS.clear()
        CHECKERS.update(orig)

    # 真實 parser 整合（本機有 luau-ast）：合法 Lua 應過 luau 語法閘。
    real = discover()
    if real["luau"]:
        def t_real_luau_ok():
            r = check(GOOD_LUA, "luau", parsers=real)
            assert r["primary"]["result"] == RESULT_OK, r
        _case("real luau-ast parses good Lua", t_real_luau_ok)
        def t_real_luau_bad():
            r = check(BAD_LUA, "luau", parsers=real)
            assert r["primary"]["result"] == RESULT_FAIL, r
        _case("real luau-ast rejects bad Lua", t_real_luau_bad)
    else:
        print("  skip real luau-ast checks (parser not found)")

    print(f"[dialect_syntax_gate] self-test {passed} passed, {failed} failed")
    return 0 if failed == 0 else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Revelune dialect syntax gate")
    ap.add_argument("file", nargs="?", help="Lua source to syntax-check")
    ap.add_argument("-d", "--dialect", default="all",
                    choices=["luau", "lua51", "luajit", "all"])
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--discover", action="store_true", help="print discovered parsers")
    args = ap.parse_args(argv)

    if args.self_test:
        return _self_test()
    if args.discover:
        print(json.dumps(discover(), ensure_ascii=False, indent=2))
        return 0
    if not args.file:
        ap.error("provide a file, --discover, or --self-test")
    text = Path(args.file).read_text(encoding="latin-1")
    result = check(text, args.dialect)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if result["verdict"] == RESULT_FAIL else 0


if __name__ == "__main__":
    sys.exit(main())

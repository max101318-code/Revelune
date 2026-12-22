# -*- coding: utf-8 -*-
"""p745：上游 MIT PR #10 的 v15.2 closure-maker 正規化閘。

用合成 Luau 原始碼驗證：兩層 maker 會被改寫成 v15.0 maker 形狀、
VM 本體逐字保留、工廠與 proto 的綁定寫進 __PFAC、改寫後仍能被 luau-ast
解析；單層 maker 不被誤改。全程不執行不明腳本、不上網。
"""
from __future__ import annotations

import importlib.util
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / "core"
if str(CORE) not in sys.path:
    sys.path.insert(0, str(CORE))

_spec = importlib.util.spec_from_file_location(
    "normalize152", CORE / "obfuscators" / "luraph_v15" / "normalize152.py")
n152 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(n152)
from obfuscators.luraph_v15 import vmmap  # noqa: E402

V152 = """\
local T = {
  [7] = function(F, a, v, P, k)
    local pre = F.base
    return function(a1, v1, P1, k1)
      local x = pre
      return function(...)
        local ARR = { ... }
        local pc = 1
        while true do
          local op = ARR[pc]
          if op == 1 then
            pc = pc + 1
          elseif op == 2 then
            break
          end
        end
        return x
      end
    end
  end
}
return T
"""

V150 = """\
local T = {
  [7] = function(F, P, up)
    local a, v, k = F.base, P[1], P[2]
    return function(...)
      local ARR = { ... }
      local pc = 1
      while true do
        local op = ARR[pc]
        if op == 1 then
          pc = pc + 1
        elseif op == 2 then
          break
        end
      end
      return a, v, k, up
    end
  end
}
return T
"""


def _parse(text):
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "case.lua"
        p.write_text(text, encoding="latin-1", newline="")
        return vmmap.load_ast(str(p))


def t_detects_two_level_maker():
    root = _parse(V152)
    disp_ids = {id(d["node"]) for d in vmmap.find_dispatchers(root)}
    assert len(n152.find_makers(root, disp_ids)) == 1


def t_normalizes_to_v150_shape():
    root = _parse(V152)
    out, n = n152.normalize(V152, root)
    assert n == 1
    assert "__MK0" in out and "__PFAC" in out and "__a1" in out
    assert "local __P={a,v,P,k}" in out
    assert "local __L;__L=function(...) " not in out  # 前綴仍保留，但本體已包進 __L
    assert "local __L;__L=function(...)" in out


def t_rewritten_source_still_parses():
    root = _parse(V152)
    out, n = n152.normalize(V152, root)
    assert n == 1
    assert _parse(out) is not None


def t_vm_body_is_copied_verbatim():
    root = _parse(V152)
    out, _ = n152.normalize(V152, root)
    for line in ("local ARR = { ... }", "local op = ARR[pc]", "elseif op == 2 then"):
        assert line in out


def t_single_level_maker_left_alone():
    root = _parse(V150)
    assert n152.normalize(V150, root) is None


def t_no_dispatch_means_no_rewrite():
    text = "local T = { [1] = function(F, a, v, P) return function(...) return 1 end end }\nreturn T\n"
    root = _parse(text)
    assert n152.find_makers(root, set()) == []


def t_cli_returns_three_when_nothing_matches():
    import subprocess
    with tempfile.TemporaryDirectory() as d:
        src, dst = Path(d) / "in.lua", Path(d) / "out.lua"
        src.write_text(V150, encoding="latin-1", newline="")
        r = subprocess.run([sys.executable, "-I", str(CORE / "obfuscators" / "luraph_v15" / "normalize152.py"),
                            str(src), str(dst)], capture_output=True, text=True)
        assert r.returncode == 3, r.stderr


def t_upstream_license_header_present():
    text = (CORE / "obfuscators" / "luraph_v15" / "normalize152.py").read_text(encoding="utf-8")
    assert "caomod2077/Deobfuscator-Luraph-V15" in text
    assert "MIT" in text and "TurGangS" in text


def t_envlog_has_factory_wiring():
    text = (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8")
    assert 'E.__PFAC = R.setmetatable({}, { __mode = "k" })' in text
    assert '"fac":1' in text
    assert "stop[ENV] = \"ENV\"" in text
    assert "local jpath = R.gsub(path" in text


def t_v150_maker_args_not_poisoned_by_none_factory_keys():
    """p746 regression: a v15.0 maker with extra arg names but no factory keys
    must not get [None, ...] injected into its closure args (9eccab 451,788 B
    degraded to 1,498 B TRACE_ONLY). The rewrite is guarded by a real-value
    check; assert that guard source-level so it cannot silently disappear.
    """
    text = (CORE / "obfuscators" / "luraph_v15" / "devirt.py").read_text(encoding="utf-8")
    assert "if any(x is not None for x in extra):" in text
    guard = text.index("if any(x is not None for x in extra):")
    inject = text.index("vals[ui + 1 + i] = x", guard)
    assert inject - guard < 400, "the injection must sit inside the guard"
    assert "p746 regression" in text


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    for fn in tests:
        try:
            fn()
            print(f"  ok {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"# {len(tests) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

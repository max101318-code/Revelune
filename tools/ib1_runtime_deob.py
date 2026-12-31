#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ib1_runtime_deob.py — IronBrew1「columnar VM」變體的執行期輔助反組譯（部分還原）。

背景（2026-12-27）：
  * `001_vm_like_dispatch-ib1.lua`（376 KB）的 payload 是自訂 ascii85 變體（含 U+0416 置換），
    由樣本內嵌的 CFF/VM 化 deserializer 解碼，純靜態管線（decode_ascii85 → huffman/BWT →
    decode_bytecode → parse_wrapper → classify/lift）全部吃不下。
  * 實測：樣本用 Lua 5.3/5.4 語意撰寫（會探測 string.unpack / bit32 / table.move / _ENV），
    在 Lua 5.4 沙盒中可正確執行並回傳原程式結果（34）；Lua 5.1.5 缺 string.unpack 會失敗。
  * 因此在靜態管線失敗時，改用「受控 Lua 5.4 沙盒 + 插樁擷取」取得：
      - 解碼後的 payload 位元組；
      - 每個被執行到的 VM proto 的指令欄位（co/cm/cl/cr/cn）與常數表（bw，延遲填入，故跑完才快照）；
    再以靜態解析出的 dispatch 樹（opcode → handler 原始碼）產出**反組譯報告**。

定位：這是 PARTIAL（反組譯，不是原始碼級還原）；沙盒不給 io/os/package/debug/load*/require，
      宿主端有指令數上限（REVELUNE_IB1_LUA_BUDGET，預設 6 億）與逾時（REVELUNE_IB1_RUNTIME_TIMEOUT，預設 90s）。
      不連網、不改使用者原件、輸出只寫到指定路徑。

用法：python tools/ib1_runtime_deob.py <輸入.lua> <輸出.lua>
      （通常由 tools/ironbrew_static_deob.py 在 IronBrew1 靜態路徑失敗時自動呼叫）
"""
from __future__ import annotations

import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
CAPTURE_LUA = HERE / "ib1_runtime_capture.lua"
BUNDLED_LUA = HERE / "lua54" / "lua54.exe"
IB1_DIR = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronBrewStaticDeobfuscator" / "ironbrew1"

TIMEOUT = float(os.environ.get("REVELUNE_IB1_RUNTIME_TIMEOUT", "90") or 90)
BUDGET = os.environ.get("REVELUNE_IB1_LUA_BUDGET", "600000000")


def _log(msg: str):
    print(f"[ib1_runtime_deob] {msg}")


def find_lua() -> str | None:
    cands = []
    env = os.environ.get("REVELUNE_LUA54")
    if env:
        cands.append(env)
    cands.append(str(BUNDLED_LUA))
    for name in ("lua54", "lua5.4", "lua53", "lua5.3"):
        w = shutil.which(name)
        if w:
            cands.append(w)
    for c in cands:
        if c and pathlib.Path(c).is_file():
            return c
    return None


# ---------------------------------------------------------------------------
# 插樁：在樣本原始碼中插入 __CAP 呼叫（純文字比對，找不到就跳過該點）
# ---------------------------------------------------------------------------

_PAYLOAD_RE = re.compile(r"([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\(\s*\[(=*)\[")
_BM_INIT_RE = re.compile(
    r"local\s+((?:[A-Za-z_]\w*,){13}[A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*;"
)


def patch_source(src: str):
    """回傳 (patched_src, info)。"""
    info = {"payload": False, "vm": 0}

    # 1) payload 解碼：X = f([=[ ... ]=]) 之後插入 __CAP('payload', X)
    m = _PAYLOAD_RE.search(src)
    if m:
        close = "]" + ("=" * len(m.group(3))) + "]"
        j = src.find(close, m.end())
        if j != -1:
            k = j + len(close)
            while k < len(src) and src[k] in " \t\r\n":
                k += 1
            if k < len(src) and src[k] == ")":
                ins = f' __CAP("payload",{m.group(1)})'
                src = src[:k + 1] + ins + src[k + 1:]
                info["payload"] = True

    # 2) VM proto 初始化：local bv,...,ci=bt(bq,bu); → 插入 __CAP('vm', {...})
    names14 = "bv bw bx by bz ca cb cc cd ce cf cg ch ci".split()
    out = []
    pos = 0
    for m in _BM_INIT_RE.finditer(src):
        # 只認 bm 這種「14 個回傳值 + 後面接 local cs,ct=... / return function(...) ... while true do」的形狀
        tail = src[m.end():m.end() + 400]
        if "while true do" not in tail and "return function(" not in tail:
            continue
        vars_ = [v.strip() for v in m.group(1).split(",")]
        if len(vars_) != 14:
            continue
        args = "".join(f"{n}={v}," for n, v in zip(names14, vars_))
        args += f"br={m.group(4)},"
        ins = f" __CAP('vm',{{{args}}})"
        out.append(src[pos:m.end()])
        out.append(ins)
        pos = m.end()
        info["vm"] += 1
    out.append(src[pos:])
    src = "".join(out)
    return src, info


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def run_runtime_deob(src_path: pathlib.Path, dst_path: pathlib.Path):
    """回傳 (ok, message)。成功時把反組譯報告寫入 dst_path。"""
    if not CAPTURE_LUA.is_file():
        return False, f"缺少沙盒腳本: {CAPTURE_LUA}"
    lua = find_lua()
    if not lua:
        return False, "找不到 Lua 5.4 執行檔（可用 REVELUNE_LUA54 指定，或放在 tools/lua54/lua54.exe）"

    src_text = src_path.read_text(encoding="utf-8", errors="replace")
    patched, pinfo = patch_source(src_text)
    if not pinfo["vm"]:
        return False, "插樁失敗：找不到 columnar VM 的 proto 初始化樣式（=f(a,b); 後接 while true do）"

    if str(IB1_DIR) not in sys.path:
        sys.path.insert(0, str(IB1_DIR))
    import ib1_columnar  # noqa: E402

    try:
        handlers, dinfo = ib1_columnar.parse_columnar_dispatch(src_text)
    except Exception as exc:  # noqa: BLE001
        return False, f"dispatch 解析失敗: {exc}"

    env = dict(os.environ)
    env["REVELUNE_IB1_LUA_BUDGET"] = str(BUDGET)
    with tempfile.TemporaryDirectory(prefix="ib1_rt_") as td:
        td_path = pathlib.Path(td)
        patched_path = td_path / "sample_patched.lua"
        patched_path.write_text(patched, encoding="utf-8")
        cap_dir = td_path / "cap"
        cap_dir.mkdir()
        try:
            proc = subprocess.run(
                [lua, str(CAPTURE_LUA), str(patched_path), str(cap_dir)],
                cwd=str(td_path), capture_output=True, timeout=TIMEOUT, env=env,
            )
        except subprocess.TimeoutExpired:
            return False, f"Lua 沙盒逾時 {TIMEOUT:.0f}s"
        stdout = (proc.stdout or b"").decode("utf-8", "replace")
        stderr = (proc.stderr or b"").decode("utf-8", "replace")
        if proc.returncode != 0 and "CAPS " not in stdout:
            tail = (stderr or stdout).strip().splitlines()[-3:]
            return False, f"Lua 沙盒 rc={proc.returncode}: {' | '.join(tail)}"

        captures = []
        payload_len = None
        def _cap_key(p):
            m = re.match(r"([a-z]+)_(\d+)\.dump$", p.name)
            return (m.group(1), int(m.group(2))) if m else (p.name, 0)

        for f in sorted(cap_dir.glob("*.dump"), key=_cap_key):
            try:
                val = ib1_columnar.parse_capture_dump(f.read_text(encoding="utf-8", errors="replace"))
            except Exception as exc:  # noqa: BLE001
                return False, f"擷取檔解析失敗 {f.name}: {exc}"
            name = f.name.split("_")[0]
            if name == "payload" and isinstance(val, str):
                payload_len = len(val.encode("utf-8", "surrogateescape"))
                continue
            captures.append((name, val))
        if not any(n == "vm" for n, _ in captures):
            return False, "沙盒執行完畢但沒有擷取到任何 VM proto（樣本可能沒進入 columnar VM）"

    report = ib1_columnar.build_report(handlers, dinfo, captures, payload_len=payload_len)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_text(report, encoding="utf-8")
    res_line = [ln for ln in stdout.splitlines() if ln.startswith("RESULT ")]
    n_vm = sum(1 for n, _ in captures if n == "vm")
    _log(f"執行期擷取 {n_vm} 個 proto、payload {payload_len} B → 反組譯報告 {len(report.encode('utf-8'))} B"
         + (f"（{res_line[0].strip()}）" if res_line else ""))
    return True, "ok"


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        _log("用法: python tools/ib1_runtime_deob.py <輸入.lua> <輸出.lua>")
        return 1
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    if not src.is_file() or src.stat().st_size == 0:
        _log(f"輸入不存在或為空: {src}")
        return 1
    if src == dst:
        _log("輸入與輸出同一路徑，拒絕覆寫")
        return 1
    ok, msg = run_runtime_deob(src, dst)
    if not ok:
        _log(msg)
        return 3
    _log(f"部分還原（反組譯）→ {dst.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

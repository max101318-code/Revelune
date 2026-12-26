# -*- coding: utf-8 -*-
r"""tools/worker_pool.py — 階段五：受控 Worker Pool 調度器（p758）。

把前面各階段已落地、純靜態／唯讀、不執行不明 Lua 的受控自檢任務放進一個**有界**
工作池並行調度：執行緒數上限 MAX_WORKERS、每任務經 `core/sandbox.py::run`
（記憶體／行程數／逾時硬上限）跑固定白名單指令，彙總 rc／耗時／輸出摘要成報告。
這是自動化五階段路線最後一階「Worker Pool＋本地 Web UI 儀表板」的調度層，
供 `tools/local_dashboard.py` 在 127.0.0.1 回環唯讀呈現。

安全邊界（寫死，fail-closed，不是靠自覺）：
  * 白名單任務表固定在 TASKS：每項是 (name, 相對工具路徑, 固定引數)，
    不接受外部傳入任意指令或路徑；任何不在表中的任務一律拒絕。
  * 所有子行程都經 `core/sandbox.py::run` 硬上限，逾時即殺；
    工作執行緒數 ≤ MAX_WORKERS、任務數 ≤ len(TASKS)、單輪逾時 ≤ TIMEOUT_SEC。
  * 只跑工具自帶的 --self-test（合成夾具／靜態檢查），不執行不明樣本、
    不碰 `sample/`、不開網路、不改寫輸入、不改 `runtime/envlog.luau`。
  * origin.file 固定 `workerpool://<白名單sha256>#<mode>`，把報告綁回同一批任務。
  * 輸出 `FULL/PARTIAL/UNRESOLVED` 三態判詞一個字都不碰；結果只是受控任務的
    實際通過與否，不是語意等價證明，也不宣稱任何真實腳本已被還原。

用法：
  python tools/worker_pool.py --self-test
  python tools/worker_pool.py --discover
  python tools/worker_pool.py --run [--json <report.json>] [--text]
"""
from __future__ import annotations

import ast
import hashlib
import importlib.util
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

TOOL_VERSION = "1.0"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
MAX_WORKERS = 4
TIMEOUT_SEC = 120
MAX_STDOUT_BYTES = 256 * 1024

# 白名單：(任務名, 相對 ROOT 的工具路徑, 固定引數)。全部純靜態／唯讀自檢，不執行不明 Lua。
# p770：由 4 項擴為 8 項，覆蓋五階段全部已落地工具的 --self-test。
TASKS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("anti_sandbox_probe", "tools/anti_sandbox_probe.py", ("--self-test",)),
    ("auto_pattern_mine", "tools/auto_pattern_mine.py", ("--self-test",)),
    ("concolic_explore", "tools/concolic_explore.py", ("--self-test",)),
    ("dialect_syntax_gate", "tools/dialect_syntax_gate.py", ("--self-test",)),
    ("envlog_trace_hook", "tools/envlog_trace_hook.py", ("--self-test",)),
    ("ir_passes", "tools/ir_passes.py", ("--self-test",)),
    ("ir_pipeline", "tools/ir_pipeline.py", ("--self-test",)),
    ("ir_printer", "tools/ir_printer.py", ("--self-test",)),
)

HONESTY = (
    "本工具只並行調度白名單內已落地工具的唯讀自檢，所有子行程經 core/sandbox.py::run "
    "硬上限、逾時即殺；拒絕執行不明樣本、不碰 sample/、不開網路、不改寫輸入、不改 "
    "runtime/envlog.luau。結果只是這些自檢在受控環境下的實際通過與否，不是語意等價證明、"
    "不宣稱任何真實腳本已被還原，也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。"
)


def _load(name: str) -> object:
    path = HERE / name
    spec = importlib.util.spec_from_file_location(path.stem, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _whitelist_digest() -> str:
    """對白名單任務表本身（名稱＋相對路徑＋固定引數＋工具位元組）取 sha256 綁 origin。"""
    h = hashlib.sha256()
    for name, rel, args in TASKS:
        h.update(name.encode("utf-8") + b"\0" + rel.encode("utf-8") + b"\0"
                 + " ".join(args).encode("utf-8") + b"\0")
        p = ROOT / rel
        if not p.is_file():
            raise ValueError(f"白名單工具不存在：{rel}")
        h.update(p.read_bytes())
    return h.hexdigest()


def _allowed(name: str) -> tuple[str, str, tuple[str, ...]]:
    """fail-closed：只接受白名單內的任務名。"""
    for task in TASKS:
        if task[0] == name:
            return task
    raise ValueError(f"拒絕非白名單任務：{name!r}")


def _summary_line(stdout: str) -> str:
    lines = [ln.strip() for ln in stdout.splitlines() if ln.strip()]
    for ln in reversed(lines):
        if re.search(r"passed|self-test|ok", ln):
            return ln[-160:]
    return (lines[-1][-160:] if lines else "")


def _run_task(task: tuple[str, str, tuple[str, ...]]) -> dict:
    name, rel, args = task
    sb = _load("core_sandbox.py") if (HERE / "core_sandbox.py").is_file() else None
    if sb is None:
        spec = importlib.util.spec_from_file_location(
            "_revelune_core_sandbox", ROOT / "core" / "sandbox.py")
        if spec is None or spec.loader is None:
            raise RuntimeError("cannot load core/sandbox.py")
        sb = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sb)
    cmd = [sys.executable, str(ROOT / rel), *args]
    t0 = time.monotonic()
    try:
        r = sb.run(cmd, timeout=TIMEOUT_SEC, capture_output=True, text=True,
                   errors="replace", cwd=str(ROOT), check=False)
        rc, out, err = r.returncode, r.stdout or "", r.stderr or ""
    except Exception as exc:  # noqa: BLE001 - 逾時／定位失敗如實記為失敗，不偽綠
        rc, out, err = -1, "", f"{type(exc).__name__}: {exc}"
    elapsed = round(time.monotonic() - t0, 3)
    return {
        "name": name, "tool": rel, "args": list(args),
        "rc": rc, "elapsed_s": elapsed,
        "summary": _summary_line(out),
        "stderr_tail": err.strip()[-160:],
        "pass": rc == 0,
    }


def run_pool(names: list[str] | None = None) -> dict:
    """並行調度白名單任務，回有界、可重複的報告。"""
    digest = _whitelist_digest()
    origin = f"workerpool://{digest}#auto"
    if names is None:
        chosen = list(TASKS)
    else:
        chosen = [_allowed(n) for n in names]  # 任何一個不在白名單就整體拒絕
    rows: list[dict] = []
    workers = min(MAX_WORKERS, max(1, len(chosen)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_run_task, t): t[0] for t in chosen}
        for fut in as_completed(futs):
            rows.append(fut.result())
    rows.sort(key=lambda r: r["name"])
    return {
        "tool": "tools/worker_pool.py",
        "version": TOOL_VERSION,
        "origin": origin,
        "whitelist_sha256": digest,
        "max_workers": MAX_WORKERS,
        "workers_used": workers,
        "timeout_sec": TIMEOUT_SEC,
        "tasks_total": len(rows),
        "tasks_passed": sum(1 for r in rows if r["pass"]),
        "results": rows,
        "honesty": HONESTY,
    }


def render_text(report: dict) -> str:
    out = [
        f"Revelune 受控 Worker Pool — {report['tasks_passed']}/{report['tasks_total']} passed",
        f"origin: {report['origin']}",
        f"workers: {report['workers_used']}/{report['max_workers']}  timeout: {report['timeout_sec']}s",
        "",
    ]
    for r in report["results"]:
        out.append(f"  [{'ok' if r['pass'] else 'FAIL'}] {r['name']} "
                   f"rc={r['rc']} {r['elapsed_s']}s  {r['summary']}")
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def self_test() -> int:
    cases: list[tuple[str, bool]] = []

    def check(name: str, cond: bool) -> None:
        cases.append((name, bool(cond)))

    check("白名單非空且有界", 0 < len(TASKS) <= 8)
    check("執行緒上限有界", 1 <= MAX_WORKERS <= 8)
    check("逾時上限有界", 1 <= TIMEOUT_SEC <= 180)
    check("全部任務只跑 --self-test", all(a == ("--self-test",) for _, _, a in TASKS))
    check("origin 綁定白名單 sha256",
          _whitelist_digest() == hashlib.sha256(
              b"".join(n.encode() + b"\0" + rel.encode() + b"\0"
                       + " ".join(a).encode() + b"\0"
                       + (ROOT / rel).read_bytes()
                       for n, rel, a in TASKS)).hexdigest())
    try:
        _allowed("evil_command")
        check("拒絕非白名單任務", False)
    except ValueError:
        check("拒絕非白名單任務", True)

    rep = run_pool()
    check("所有白名單任務通過", rep["tasks_passed"] == rep["tasks_total"] == len(TASKS))
    check("每筆結果都綁 origin", rep["origin"].startswith("workerpool://"))
    check("origin 含白名單 digest",
          rep["origin"] == f"workerpool://{_whitelist_digest()}#auto")
    check("每筆 rc=0 且有耗時", all(r["rc"] == 0 and r["elapsed_s"] >= 0 for r in rep["results"]))
    check("自帶誠實宣告", "不是語意等價證明" in rep["honesty"])
    check("不碰三態判詞", not any(w in json.dumps(rep, ensure_ascii=False)
                                for w in ("FULLY_RESOLVED", "PARTIALLY_RESOLVED")))
    # 靜態掃描程式碼本體（排除 docstring／HONESTY／self_test 自身斷言行），
    # 避免禁詞字面量自我命中；禁詞與網路模組表都只存在於本 self_test 內。
    src = (HERE / "worker_pool.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    skip_ids = set()
    st_range = (0, 0)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            body = getattr(node, "body", [])
            if (body and isinstance(body[0], ast.Expr)
                    and isinstance(body[0].value, ast.Constant)
                    and isinstance(body[0].value.value, str)):
                skip_ids.add(id(body[0].value))
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id == "HONESTY":
                    skip_ids.add(id(node.value))
        if isinstance(node, ast.FunctionDef) and node.name == "self_test":
            st_range = (node.lineno, node.end_lineno or node.lineno)

    def in_st(lineno: int) -> bool:
        return st_range[0] <= lineno <= st_range[1]

    net_mods = {"urllib", "http", "socket", "requests", "ftplib", "smtplib", "telnetlib"}
    bad_path = bad_net = False
    for node in ast.walk(tree):
        ln = getattr(node, "lineno", 0)
        if in_st(ln):
            continue
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in skip_ids:
            s = node.value
            if "C:\\Users" in s or "OneDrive" in s:
                bad_path = True
            if "http" in s.lower().replace("http.server", "") or "runtime/envlog.luau" in s:
                bad_net = True
        elif isinstance(node, ast.Import):
            if any(a.name.split(".")[0] in net_mods for a in node.names):
                bad_net = True
        elif isinstance(node, ast.ImportFrom) and node.module:
            if node.module.split(".")[0] in net_mods:
                bad_net = True
    check("不寫個人絕對路徑", not bad_path)
    check("不開網路、不改 runtime", not bad_net)

    for name, ok in cases:
        print(("ok  " if ok else "FAIL ") + name)
    print(f"# [worker_pool] self-test {sum(1 for _, ok in cases if ok)}/{len(cases)} "
          f"{'passed' if all(ok for _, ok in cases) else 'FAILED'}")
    return 0 if all(ok for _, ok in cases) else 1


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in args:
        return self_test()
    if "--discover" in args:
        print(json.dumps({"tool": "tools/worker_pool.py", "tasks": [
            {"name": n, "tool": rel, "args": list(a)} for n, rel, a in TASKS],
            "max_workers": MAX_WORKERS, "timeout_sec": TIMEOUT_SEC},
            ensure_ascii=False, indent=2))
        return 0
    if "--run" in args:
        try:
            rep = run_pool()
        except ValueError as exc:
            print(f"[worker_pool] 拒絕：{exc}")
            return 2
        j = args.index("--json") if "--json" in args else -1
        if j >= 0 and j + 1 < len(args):
            Path(args[j + 1]).write_text(
                json.dumps(rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if "--text" in args or j < 0:
            print(render_text(rep))
        return 0 if rep["tasks_passed"] == rep["tasks_total"] else 1
    print("[worker_pool] 用法：python tools/worker_pool.py --self-test | --discover | "
          "--run [--json <report.json>] [--text]")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

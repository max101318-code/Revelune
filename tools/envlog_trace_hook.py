# -*- coding: utf-8 -*-
r"""tools/envlog_trace_hook.py — 階段二受控動態追蹤 hook（p749）。

把動態追蹤這一支真正接通：只對**專案自帶的無害合成 Luau 夾具**套上
`runtime/envlog_trace_hook.luau` shim，經 `core/sandbox.py` 的硬上限在
`bin/luau.exe` 跑，把 shim 印出的 `\0SNAP` 幀轉成 `revelune.snapshot-hook/1`
事件流，再交給 `envlog_replay.py` 驗證／重放與 `dualtrack_crosscheck.py` 交叉比對。

安全邊界（寫死，fail-closed，不是靠自覺）：
  * 只接受 `tests/fixtures/synthetic_trace/` 內、且首行帶
    `-- REVELUNE-SYNTHETIC-TRACE-FIXTURE` 標記的夾具；其餘一律拒絕，
    決不執行不明樣本、不碰 `sample/`、不開網路、不改 `runtime/envlog.luau`。
  * 子進程走 sandbox.spawn（記憶體／行程數／逾時上限），逾時即殺。
  * origin.file 固定 `harness://<輸入sha256>#<檔名>`，把事件綁回同一份輸入。
  * 輸出 `FULL/PARTIAL/UNRESOLVED` 三態判詞一個字都不碰；事件只是信心附註。

用法：
  python tools/envlog_trace_hook.py --self-test
  python tools/envlog_trace_hook.py --discover
  python tools/envlog_trace_hook.py --run <fixture.luau> --out <dir>
      [--static <static_report.json>] [--analysis <dir>]
"""
from __future__ import annotations

import hashlib
import importlib.util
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
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "synthetic_trace"
SHIM = ROOT / "runtime" / "envlog_trace_hook.luau"
MARKER = "-- REVELUNE-SYNTHETIC-TRACE-FIXTURE"
SNAP_RE = re.compile(r"^\x00SNAP\s+([a-z_]+)\t(\d+)\t(\d+)\t(.*)$")
MAX_EVENTS_DEFAULT = 256
MAX_STDOUT_BYTES = 4 * 1024 * 1024
TIMEOUT_DEFAULT = 20

HONESTY = (
    "本工具只對專案自帶無害合成夾具跑受控動態追蹤，拒絕執行不明樣本；"
    "事件流只作雙軌交叉驗證的信心附註，不是語意等價證明，也不改 "
    "FULL/PARTIAL/UNRESOLVED 三態判詞。不開網路、不改寫輸入、不改 runtime/envlog.luau。"
)


def _load(name: str) -> object:
    path = HERE / name
    spec = importlib.util.spec_from_file_location("_" + name.replace(".", "_"), path)
    module = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _luau() -> Path:
    exe = "luau.exe" if os.name == "nt" else "luau"
    local = ROOT / "bin" / exe
    if local.is_file():
        return local
    for d in os.environ.get("PATH", "").split(os.pathsep):
        p = Path(d) / exe
        if p.is_file():
            return p
    raise RuntimeError("luau runtime not found (bin/ or PATH)")


def _load_core_sandbox():
    p = ROOT / "core" / "sandbox.py"
    spec = importlib.util.spec_from_file_location("_revelune_sandbox", p)
    module = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


def _validate_fixture(path: Path) -> bytes:
    """fail-closed：只接受 synthetic_trace/ 下、帶合成標記的夾具。"""
    resolved = path.resolve()
    root = FIXTURE_DIR.resolve()
    try:
        rel = resolved.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"refusing to run outside synthetic fixture dir: {path}") from exc
    if rel.parts and rel.parts[0] in ("..", "."):
        raise ValueError(f"refusing to run outside synthetic fixture dir: {path}")
    if not resolved.is_file() or resolved.suffix.lower() not in (".luau", ".lua"):
        raise ValueError(f"not a Luau fixture file: {path}")
    data = resolved.read_bytes()
    first_line = data.split(b"\n", 1)[0].decode("utf-8", "replace").strip()
    if not first_line.startswith(MARKER):
        raise ValueError(f"fixture missing synthetic marker {MARKER!r}: {path}")
    if len(data) > 256 * 1024:
        raise ValueError("synthetic fixture too large")
    return data


def _run_luau(harness_src: str, *, timeout: int = TIMEOUT_DEFAULT) -> tuple[int, str, str]:
    """在 sandbox 硬上限下跑一段受控 Luau 原始碼，回 (rc, stdout, stderr)。"""
    sb = _load_core_sandbox()
    with tempfile.TemporaryDirectory(prefix="revelune_trace_") as td:
        script = Path(td) / "controlled_harness.luau"
        script.write_text(harness_src, encoding="utf-8", newline="\n")
        cmd = [str(_luau()), str(script)]
        proc = sb.spawn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=td)
        try:
            out, err = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            sb.terminate(proc)
            out, err = proc.communicate(timeout=5)
            return -1, "", "timeout: sandbox killed the controlled run"
        finally:
            sb.finish(proc)
        stdout = (out or b"")[:MAX_STDOUT_BYTES].decode("utf-8", "replace")
        stderr = (err or b"")[:MAX_STDOUT_BYTES].decode("utf-8", "replace")
        return proc.returncode, stdout, stderr


def _parse_frames(stdout: str) -> tuple[list[dict], bool]:
    """把 \0SNAP 幀轉成 envlog_replay.make_event 事件；回 (events, budget_hit)。"""
    ev = _load("envlog_replay.py")
    events: list[dict] = []
    budget_hit = False
    seq = 0
    for line in stdout.splitlines():
        if line.startswith("\x00SNAPBUDGET"):
            budget_hit = True
            continue
        m = SNAP_RE.match(line)
        if not m:
            continue
        kind, line_no, col_no, value = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
        seq += 1
        events.append(ev.make_event(seq, kind, "harness://PENDING", line_no, col_no, value))
    return events, budget_hit


def trace(fixture: Path, *, timeout: int = TIMEOUT_DEFAULT,
          max_events: int = MAX_EVENTS_DEFAULT) -> dict:
    """跑一份受控合成夾具，回事件的 dict（含 jsonl、manifest、report）。"""
    ev = _load("envlog_replay.py")
    data = _validate_fixture(fixture)
    digest = _sha256(data)
    origin = f"harness://{digest}#{fixture.name}"
    shim = SHIM.read_text(encoding="utf-8").replace("--!nocheck", "", 1)
    shim = "__HOOK_MAX_EVENTS = " + str(int(max_events)) + "\n" + shim
    fixture_src = data.decode("utf-8")
    harness = shim + "\n" + fixture_src
    rc, stdout, stderr = _run_luau(harness, timeout=timeout)
    events, budget_hit = _parse_frames(stdout)
    for e in events:
        e["origin"]["file"] = origin
    text = ev.render_events(events)
    report = ev.validate(text)
    return {
        "ok": rc == 0 and len(events) > 0,
        "rc": rc,
        "fixture": fixture.name,
        "origin": origin,
        "sha256": digest,
        "budget_hit": budget_hit,
        "events_jsonl": text,
        "report": report,
        "stderr": stderr.strip(),
        "stdout_tail": "\n".join(l for l in stdout.splitlines() if not l.startswith("\x00"))[-500:],
    }


def _static_report_for(origin: str) -> dict:
    """合成靜態 ACCEPT 報告，餵給 dualtrack_crosscheck 示範雙軌接合。"""
    return {
        "verdict": "ACCEPT",
        "tool": "tools/vm_profile_crosscheck.py",
        "source": {"sha256": origin.split("harness://", 1)[1].split("#", 1)[0],
                   "file": origin},
    }


def _constants_pool(literals: list[str]) -> list[dict]:
    """dualtrack_crosscheck 的常數池格式：每列一個 literal 字串。"""
    return [{"literal": c} for c in literals]


def crosscheck(events_jsonl: str, static_report: dict, constants: list[dict]) -> dict:
    dt = _load("dualtrack_crosscheck.py")
    return dt.check(static_report, events_jsonl, constants)


def self_test() -> int:
    cases: list[tuple[str, bool]] = []
    fixtures = sorted(FIXTURE_DIR.glob("*.luau"))
    cases.append(("synthetic fixtures present", len(fixtures) >= 1))

    all_kinds = set()
    for fx in fixtures:
        r = trace(fx)
        cases.append((f"{fx.name}: rc==0", r["rc"] == 0))
        cases.append((f"{fx.name}: events emitted", r["report"]["events"] > 0))
        cases.append((f"{fx.name}: origin bound", r["report"]["origins"] == [r["origin"]]))
        cases.append((f"{fx.name}: schema valid", r["report"]["schema"] == "revelune.snapshot-hook/1"))
        for k, v in r["report"]["counts"].items():
            if v:
                all_kinds.add(k)
    for kind in ("load", "loadstring", "string_decoded", "env_read", "env_write", "const_pool_read"):
        cases.append((f"kind {kind} observed", kind in all_kinds))

    # fail-closed: refuse files outside the allowlist and unmarked files
    for label, bad in (
        ("refuse outside dir", ROOT / "sample" / "Blox Fruit.lua"),
        ("refuse unmarked", FIXTURE_DIR / ".." / ".." / "README.md"),
    ):
        try:
            _validate_fixture(bad)
            cases.append((label, False))
        except ValueError:
            cases.append((label, True))

    # crosscheck on the first fixture's decoded strings vs a synthetic static pool
    if fixtures:
        r = trace(fixtures[0])
        origin = r["origin"]
        pool = _constants_pool(["print", "return 40 + 2", "return 'ok'"])
        verdict = crosscheck(r["events_jsonl"], _static_report_for(origin), pool)
        cases.append(("crosscheck returns three-state annotation only",
                      verdict["verdict"] in ("AGREE", "DISAGREE", "INCONCLUSIVE")))
        cases.append(("crosscheck binds input and reaches AGREE", verdict["verdict"] == "AGREE"))

    ok = 0
    for name, passed in cases:
        print(f"  {'ok' if passed else 'FAIL'}  {name}")
        ok += int(passed)
    print(f"# [envlog_trace_hook] self-test {ok}/{len(cases)} passed")
    return 0 if ok == len(cases) else 1


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "--self-test":
        return self_test()
    if len(argv) >= 2 and argv[1] == "--discover":
        print(json.dumps({
            "tool": "tools/envlog_trace_hook.py",
            "version": TOOL_VERSION,
            "luau": str(_luau()),
            "shim": str(SHIM),
            "fixture_dir": str(FIXTURE_DIR),
            "sandbox": _load_core_sandbox().limits_text(),
            "honesty": HONESTY,
        }, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if len(argv) >= 4 and argv[1] == "--run":
        # 支援 --run <fixture> --out <dir> 與 --run <fixture> <dir>
        if argv[3] == "--out":
            if len(argv) < 5:
                print("[envlog_trace_hook] --out 需要目標目錄", file=sys.stderr)
                return 2
            out = Path(argv[4])
        else:
            out = Path(argv[3])
        fx = Path(argv[2])
        try:
            r = trace(fx)
        except (ValueError, RuntimeError) as exc:
            print(f"[envlog_trace_hook] 拒絕: {exc}", file=sys.stderr)
            return 2
        if not r["ok"]:
            print(f"[envlog_trace_hook] 受控執行失敗 rc={r['rc']} err={r['stderr']}", file=sys.stderr)
            return 2
        out.mkdir(parents=True, exist_ok=True)
        (out / "events.jsonl").write_text(r["events_jsonl"], encoding="utf-8", newline="\n")
        ev = _load("envlog_replay.py")
        replay_dir = out / "replay"
        if replay_dir.exists():
            replay_dir = out / ("replay_" + r["sha256"][:8])
        manifest = ev.replay(r["events_jsonl"], replay_dir)
        manifest.update({"fixture": r["fixture"], "origin": r["origin"],
                         "sha256": r["sha256"], "budget_hit": r["budget_hit"],
                         "tool_version": TOOL_VERSION, "honesty": HONESTY})
        (out / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8", newline="\n")
        print(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    print("[envlog_trace_hook] 用法：python tools/envlog_trace_hook.py "
          "--self-test | --discover | --run <fixture.luau> --out <dir>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

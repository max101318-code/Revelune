# -*- coding: utf-8 -*-
r"""tools/concolic_explore.py — 階段四受控 Concolic 路徑探索（p756，第一刀）。

把 `tools/anti_sandbox_probe.py` 靜態列出的環境依賴與比較值（PlaceId／Name／UserId
白名單、table.create 負數陷阱）接成真正的**多輪重跑**：為每個注入候選值偽造一份
環境回傳值，在 `core/sandbox.py` 的硬上限下於 `bin/luau.exe` 跑受控合成夾具，
記錄每一輪走到哪些分支、解出哪些條件常數，再彙總「基線沒走到、注入後才解鎖」的
隱藏邏輯。這正是階段四 Concolic Path Exploration 的可控落地。

安全邊界（寫死，fail-closed，不是靠自覺）：
  * 只接受 `tests/fixtures/synthetic_concolic/` 內、且首行帶
    `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE` 標記的夾具；其餘一律拒絕，
    決不執行不明樣本、不碰 `sample/`、不開網路、不改 `runtime/envlog.luau`。
  * 子進程走 sandbox.spawn（記憶體／行程數／逾時上限），逾時即殺；
    注入輪數與總輪數都有硬上限，避免組合爆炸。
  * origin.file 固定 `concolic://<輸入sha256>#<檔名>`，把事件綁回同一份輸入。
  * 輸出 `FULL/PARTIAL/UNRESOLVED` 三態判詞一個字都不碰；分支與常數清單
    只是信心附註，不是語意等價證明，也不宣稱任何真實腳本的反沙盒已被繞過。

用法：
  python tools/concolic_explore.py --self-test
  python tools/concolic_explore.py --discover
  python tools/concolic_explore.py --run <fixture.luau> [--json <report.json>] [--text]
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
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "synthetic_concolic"
MARKER = "-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE"
FRAME_RE = re.compile(r"^\x00CONCOLIC\t([a-z_]+)\t([^\t]*)\t(.*)$")
MAX_ROUNDS = 24
MAX_CANDIDATES_PER_KEY = 6
MAX_STDOUT_BYTES = 2 * 1024 * 1024
TIMEOUT_ROUND = 15

HONESTY = (
    "本工具只對專案自帶無害合成夾具做受控 Concolic 多輪重跑，拒絕執行不明樣本；"
    "注入值是 anti_sandbox_probe 的靜態候選，不是已驗證的真實環境；分支與條件常數"
    "清單只記錄合成夾具在受控環境下的實際行為，不是語意等價證明、不宣稱任何真實"
    "腳本的反沙盒已被繞過，也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。"
    "不開網路、不改寫輸入、不改 runtime/envlog.luau 或 runtime/envlog_trace_hook.luau。"
)

# 注入候選的 env_key -> (Luau 指派語句產生器)。值一律用 json.dumps 轉成 Luau 字面量，
# 不直接拼進程式碼，避免注入；只有白的四個鍵能進去。
ENV_ASSIGN = {
    "PlaceId":       lambda lit: f"game.PlaceId = {lit}",
    "UserId":        lambda lit: f"localPlayer.UserId = {lit}",
    "Name":          lambda lit: f"localPlayer.Name = {lit}",
    "CharacterName": lambda lit: "localPlayer.Character = localPlayer.Character or {}\n"
                                 f"localPlayer.Character.Name = {lit}",
}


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
    """fail-closed：只接受 synthetic_concolic/ 下、帶合成標記的夾具。"""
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
    if len(data) > 128 * 1024:
        raise ValueError("synthetic fixture too large")
    return data


def _luau_literal(value: str) -> str:
    """把注入候選轉成安全的 Luau 字面量；純數字注入 number，其餘注入 string。"""
    if re.fullmatch(r"-?\d{1,20}", value):
        return value
    return json.dumps(value, ensure_ascii=False)


def _prelude(injections: dict[str, str]) -> str:
    """受控前置：假環境、frame  emitted、table.create 負數陷阱錯誤恢復。"""
    lines = [
        "-- controlled concolic prelude (authored by Revelune, synthetic fixtures only)",
        "game = game or {}",
        "localPlayer = localPlayer or {}",
        "localPlayer.Character = localPlayer.Character or {}",
        "game.PlaceId = 0",
        "localPlayer.UserId = 0",
        'localPlayer.Name = ""',
        'localPlayer.Character.Name = ""',
        "local __revelune_budget = 64",
        "function __revelune_concolic(kind, key, value)",
        "  if __revelune_budget <= 0 then return end",
        "  __revelune_budget = __revelune_budget - 1",
        '  print("\\0CONCOLIC\\t" .. tostring(kind) .. "\\t" .. tostring(key) .. "\\t" .. tostring(value))',
        "end",
        "function __revelune_const(idx, name)",
        '  __revelune_concolic("const", tostring(idx), name)',
        "  return name",
        "end",
        "local __revelune_orig_create = table.create",
        "-- Luau's global `table` is readonly; shadow it with a proxy before patching create",
        "table = setmetatable({ create = nil }, { __index = table })",
        "table.create = function(n, v)",
        '  if type(n) ~= "number" or n < 0 then',
        '    __revelune_concolic("trap_recovered", "table_create_negative", tostring(n))',
        "    return __revelune_orig_create(0, v)",
        "  end",
        "  return __revelune_orig_create(n, v)",
        "end",
    ]
    for key, val in injections.items():
        if key in ENV_ASSIGN:
            lines.append(ENV_ASSIGN[key](_luau_literal(val)))
    return "\n".join(lines) + "\n"


def _run_one(harness_src: str, *, timeout: int = TIMEOUT_ROUND) -> tuple[int, list[dict], str]:
    sb = _load_core_sandbox()
    with tempfile.TemporaryDirectory(prefix="revelune_concolic_") as td:
        script = Path(td) / "controlled_harness.luau"
        script.write_text(harness_src, encoding="utf-8", newline="\n")
        cmd = [str(_luau()), str(script)]
        proc = sb.spawn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=td)
        try:
            out, err = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            sb.terminate(proc)
            out, err = proc.communicate(timeout=5)
            return -1, [], "timeout: sandbox killed the controlled run"
        finally:
            sb.finish(proc)
        stdout = (out or b"")[:MAX_STDOUT_BYTES].decode("utf-8", "replace")
        stderr = (err or b"")[:MAX_STDOUT_BYTES].decode("utf-8", "replace")
        frames: list[dict] = []
        for line in stdout.splitlines():
            m = FRAME_RE.match(line)
            if m:
                frames.append({"kind": m.group(1), "key": m.group(2), "value": m.group(3)})
        return proc.returncode, frames, stderr.strip()


def _plan_rounds(probe: dict) -> list[dict]:
    """由靜態候選排出基線＋逐值注入的多輪計畫，硬上限 MAX_ROUNDS。

    候選來自兩處：白名單（同鍵 ≥2 個比較值）與單一比較的 suggested_fake；
    否則像 `UserId == 123456789` 這種只有一個值的條件分支永遠不會被注入探索。
    """
    candidates: dict[str, list[str]] = {}
    for key, vals in probe.get("whitelists", {}).items():
        if key in ENV_ASSIGN:
            candidates.setdefault(key, [])
            for v in vals:
                if v not in candidates[key]:
                    candidates[key].append(v)
    for f in probe.get("findings", []):
        key, sugg = f.get("env_key"), f.get("suggested_fake")
        if key in ENV_ASSIGN and sugg and sugg not in candidates.get(key, []):
            candidates.setdefault(key, []).append(sugg)
    rounds = [{"label": "baseline", "injections": {}}]
    for key, vals in sorted(candidates.items()):
        for val in vals[:MAX_CANDIDATES_PER_KEY]:
            if len(rounds) >= MAX_ROUNDS:
                return rounds
            rounds.append({"label": f"{key}={val}", "injections": {key: val}})
    return rounds


def explore(fixture: Path) -> dict:
    """跑一份受控合成夾具，回多輪 Concolic 探索結果。"""
    probe_mod = _load("anti_sandbox_probe.py")
    data = _validate_fixture(fixture)
    digest = _sha256(data)
    origin = f"concolic://{digest}#{fixture.name}"
    text = data.decode("utf-8")
    probe = probe_mod.scan(text)
    fixture_src = text.replace("--!nocheck", "", 1)
    rounds = _plan_rounds(probe)

    round_results = []
    for r in rounds:
        harness = _prelude(r["injections"]) + "\n" + fixture_src
        rc, frames, stderr = _run_one(harness)
        round_results.append({
            "label": r["label"], "injections": r["injections"],
            "rc": rc, "frames": frames, "stderr": stderr,
        })

    def sig(frames: list[dict]) -> set[tuple[str, str, str]]:
        return {(f["kind"], f["key"], f["value"]) for f in frames}

    baseline = sig(round_results[0]["frames"])
    all_frames = set().union(*(sig(r["frames"]) for r in round_results))
    unlocked = sorted(all_frames - baseline)
    traps = sorted({(f["key"], f["value"]) for r in round_results
                    for f in r["frames"] if f["kind"] == "trap_recovered"})
    decoded = sorted({f["value"] for r in round_results
                      for f in r["frames"] if f["kind"] == "const"})
    branches = sorted({f["key"] for r in round_results
                       for f in r["frames"] if f["kind"] == "branch"})

    return {
        "tool": "tools/concolic_explore.py", "version": TOOL_VERSION,
        "fixture": fixture.name, "origin": origin, "sha256": digest,
        "probe_verdict": probe["verdict"],
        "probe_counts": probe["counts"],
        "probe_whitelists": probe["whitelists"],
        "rounds_total": len(round_results),
        "rounds_ok": sum(1 for r in round_results if r["rc"] == 0),
        "baseline_frames": [{"kind": k, "key": a, "value": v} for k, a, v in sorted(baseline)],
        "unlocked_by_injection": [{"kind": k, "key": a, "value": v} for k, a, v in unlocked],
        "trap_recoveries": [{"key": k, "value": v} for k, v in traps],
        "branches_observed": branches,
        "conditional_constants_decoded": decoded,
        "round_detail": round_results,
        "honesty": HONESTY,
    }


def render_text(report: dict) -> str:
    out = [f"Revelune 受控 Concolic 路徑探索 — {report['fixture']}",
           f"origin: {report['origin']}",
           f"靜態探針: {report['probe_verdict']}  {report['probe_counts']}",
           f"多輪重跑: {report['rounds_ok']}/{report['rounds_total']} 輪 rc=0", ""]
    out.append("基線分支：")
    for f in report["baseline_frames"]:
        out.append(f"  [{f['kind']}] {f['key']} = {f['value']}")
    out.append("")
    out.append("注入後才解鎖（新增 frame）：")
    for f in report["unlocked_by_injection"]:
        out.append(f"  [{f['kind']}] {f['key']} = {f['value']}")
    out.append("")
    out.append(f"陷阱恢復：{report['trap_recoveries']}")
    out.append(f"條件常數：{report['conditional_constants_decoded']}")
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def self_test() -> int:
    cases: list[tuple[str, bool]] = []
    fixtures = sorted(FIXTURE_DIR.glob("*.luau"))
    cases.append(("synthetic fixtures present", len(fixtures) >= 1))
    cases.append(("banner window constant intact", "2048" in
                  (ROOT / "src" / "signatures.json").read_text(encoding="utf-8")))

    # 每份合成夾具各自的具體期望（釘死字面值，不讓新增夾具鬆綁既有斷言）；
    # 未列入的夾具走同等強度的結構斷言（基線有 value=none 的默認分支＋≥3 個條件常數）。
    EXPECTED = {
        "case_whitelist.luau": {
            "baseline_default": "placeid_default",
            "constants": {"PlaceIdBranchUnlocked", "NameBranchUnlocked", "UserIdBranchUnlocked"},
        },
        "case_whitelist_b.luau": {
            "baseline_default": "alt_placeid_deny",
            "constants": {"AltPlaceIdSecret", "AltNameSecret", "AltUserIdSecret"},
        },
    }
    for fx in fixtures:
        r = explore(fx)
        exp = EXPECTED.get(fx.name)
        cases.append((f"{fx.name}: rounds ran", r["rounds_total"] > 1))
        cases.append((f"{fx.name}: all rounds rc==0", r["rounds_ok"] == r["rounds_total"]))
        cases.append((f"{fx.name}: origin bound", r["origin"] ==
                      f"concolic://{r['sha256']}#{fx.name}"))
        if exp:
            cases.append((f"{fx.name}: baseline default branch", any(
                f["key"] == exp["baseline_default"] for f in r["baseline_frames"])))
            cases.append((f"{fx.name}: conditional constants decoded",
                          set(r["conditional_constants_decoded"]) >= exp["constants"]))
        else:
            cases.append((f"{fx.name}: baseline has a default branch", any(
                f["kind"] == "branch" and f["value"] == "none" for f in r["baseline_frames"])))
            cases.append((f"{fx.name}: conditional constants decoded",
                          len(r["conditional_constants_decoded"]) >= 3))
        cases.append((f"{fx.name}: negative trap recovered",
                      any(t["key"] == "table_create_negative" for t in r["trap_recoveries"])))
        cases.append((f"{fx.name}: injection unlocks hidden branches",
                      len(r["unlocked_by_injection"]) >= 3))

    # fail-closed：拒絕 allowlist 外與未標記的檔
    for label, bad in (
        ("refuse outside dir", ROOT / "sample" / "Blox Fruit.lua"),
        ("refuse unmarked", ROOT / "README.md"),
    ):
        try:
            _validate_fixture(bad)
            cases.append((label, False))
        except ValueError:
            cases.append((label, True))

    # 注入值轉 Luau 字面量：純數字、字串跳脫
    cases.append(("numeric literal", _luau_literal("2753915549") == "2753915549"))
    cases.append(("string literal escaped", _luau_literal('a"b') == '"a\\"b"'))

    ok = 0
    for name, passed in cases:
        print(f"  {'ok' if passed else 'FAIL'}  {name}")
        ok += int(passed)
    print(f"# [concolic_explore] self-test {ok}/{len(cases)} passed")
    return 0 if ok == len(cases) else 1


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["--self-test"]:
        return self_test()
    if args[:1] == ["--discover"]:
        print(json.dumps({
            "tool": "tools/concolic_explore.py", "version": TOOL_VERSION,
            "luau": str(_luau()), "fixture_dir": str(FIXTURE_DIR),
            "marker": MARKER, "max_rounds": MAX_ROUNDS,
            "sandbox": _load_core_sandbox().limits_text(), "honesty": HONESTY,
        }, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if args[:1] == ["--run"]:
        if len(args) < 2:
            print("[concolic_explore] --run 需要夾具路徑", file=sys.stderr)
            return 2
        json_out = None
        as_text = False
        i = 2
        while i < len(args):
            if args[i] == "--json" and i + 1 < len(args):
                json_out = Path(args[i + 1]); i += 2; continue
            if args[i] == "--text":
                as_text = True; i += 1; continue
            print(f"[concolic_explore] 未知參數 {args[i]}", file=sys.stderr)
            return 2
        try:
            report = explore(Path(args[1]))
        except (ValueError, RuntimeError) as exc:
            print(f"[concolic_explore] 拒絕: {exc}", file=sys.stderr)
            return 2
        print(render_text(report) if as_text else json.dumps(report, ensure_ascii=False, indent=2))
        if json_out is not None:
            json_out = json_out.resolve()
            if json_out == Path(args[1]).resolve():
                print("[concolic_explore] 報告路徑不可等於輸入檔", file=sys.stderr)
                return 2
            json_out.parent.mkdir(parents=True, exist_ok=True)
            json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                                encoding="utf-8", newline="\n")
            print(f"[concolic_explore] 報告已寫 {json_out}", file=sys.stderr)
        return 0
    print("[concolic_explore] 用法：python tools/concolic_explore.py "
          "--self-test | --discover | --run <fixture.luau> [--json <report>] [--text]",
          file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

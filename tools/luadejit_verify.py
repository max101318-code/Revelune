from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENGINE = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luadejit"
EXE = ENGINE / "bin" / "win-x64" / "luadejit.exe"
FIXTURES = ENGINE / "crates" / "luadejit-core" / "tests" / "fixtures"
PINNED_SHA256 = "b6a60d1443711fce25ff7fc5cebcd0adfaae4f828dd84d4e1cb82e8abb78d05c"


def run(cmd: list[str], timeout: int = 30, env: dict[str, str] | None = None,
        cwd: Path | None = None) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(cmd, capture_output=True, timeout=timeout, env=env, cwd=cwd)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def source_card(fixture: Path) -> Path | None:
    same = fixture.with_suffix(".lua")
    if same.is_file():
        return same
    named = fixture.parent / "source.lua"
    return named if named.is_file() else None


def luajit_chunks() -> list[Path]:
    rows = []
    for path in (ROOT / "decompiler-tools").rglob("*"):
        if not path.is_file() or path.suffix.lower() not in {".ljbc", ".luac", ".bc", ".bin"}:
            continue
        rel = path.relative_to(ROOT)
        if rel.parts[0] == "_downloaded" or ENGINE in path.parents:
            continue
        if "target" in rel.parts or "obj" in rel.parts:
            continue
        with path.open("rb") as handle:
            head = handle.read(4)
        if head[:3] == b"\x1bLJ" and len(head) == 4 and head[3] in (1, 2):
            rows.append(path)
    return sorted(rows)


def measure(exe: Path, path: Path, lua: str | None, out: Path, label: str) -> dict:
    result = run([str(exe), str(path)])
    row = {
        "case": label,
        "input_bytes": path.stat().st_size,
        "input_sha256": digest(path.read_bytes()),
        "rc": result.returncode,
        "stdout_bytes": len(result.stdout),
        "stdout_sha256": digest(result.stdout),
        "stderr": result.stderr.decode("utf-8", "replace")[:300],
    }
    if result.returncode == 0 and result.stdout.strip():
        produced = out / (label.replace("/", "__") + ".lua")
        produced.parent.mkdir(parents=True, exist_ok=True)
        produced.write_bytes(result.stdout)
        row["output_bytes"] = produced.stat().st_size
        row["output_sha256"] = digest(result.stdout)
        card = source_card(path)
        if card and lua:
            left = run([lua, str(card)], timeout=10)
            right = run([lua, str(produced)], timeout=10)
            row.update({
                "card": card.relative_to(ROOT).as_posix(),
                "card_rc": left.returncode,
                "output_rc": right.returncode,
                "stdout_equal": left.stdout == right.stdout,
                "card_stdout_sha256": digest(left.stdout),
                "output_stdout_sha256": digest(right.stdout),
            })
    return row


def report_passes(report: dict, lua: str | None) -> bool:
    ok = report["fixtures"] == 88 and report["real_files"] == 9
    ok = ok and report["fixture_failed"] == 0 and report["behaviour_mismatch"] == 0
    if lua:
        ok = ok and report["behaviour_cards"] == 87 and report["behaviour_both_rc0"] >= 71
        ok = ok and report["behaviour_equal"] == 87 and report["both_error_equal_not_success"] >= 16
    ok = ok and all(row["rc"] != 0 and row["stdout_bytes"] == 0
                    for row in report["negative_controls"])
    ok = ok and report["fuzz_failed"] == 0 and all(row["rc"] == 0 for row in report["cargo"])
    return ok


def main() -> int:
    parser = argparse.ArgumentParser(description="Re-run the pinned luadejit fixture and real-chunk measurements.")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--lua", default=shutil.which("lua"))
    parser.add_argument("--ljd-dir", type=Path)
    parser.add_argument("--cargo", action="store_true")
    parser.add_argument("--fuzz", type=int, default=0)
    args = parser.parse_args()
    if not EXE.is_file():
        raise SystemExit(f"missing bundled binary: {EXE.relative_to(ROOT)}")
    binary_sha = digest(EXE.read_bytes())
    if binary_sha != PINNED_SHA256:
        raise SystemExit(f"binary SHA-256 differs from the pinned measurement: {binary_sha}")
    args.out.mkdir(parents=True, exist_ok=True)
    if not args.lua:
        print("SKIP Lua behaviour cards: no Lua 5.1 interpreter on PATH")

    fixtures = []
    for path in sorted(FIXTURES.rglob("*.bc")):
        fixtures.append(measure(EXE, path, args.lua, args.out / "fixtures",
                                "fixture/" + path.relative_to(FIXTURES).as_posix()))
    real = []
    for path in luajit_chunks():
        rel = path.relative_to(ROOT).as_posix()
        row = measure(EXE, path, args.lua, args.out / "real", "real/" + rel)
        row["path"] = rel
        real.append(row)

    negatives = []
    controls = {
        "plain": b'print("not bytecode")\n',
        "empty": b"",
        "truncated": b"\x1bLJ",
        "bad_version": b"\x1bLJ\x03\x00rest",
        "bad_counts": b"\x1bLJ\x02\x00\xff\xff\xff\x7f",
    }
    for name, data in controls.items():
        path = args.out / f"negative-{name}.bc"
        path.write_bytes(data)
        result = run([str(EXE), str(path)])
        negatives.append({"case": name, "rc": result.returncode, "stdout_bytes": len(result.stdout),
                          "stderr": result.stderr.decode("utf-8", "replace")[:300]})

    fuzz = []
    if args.fuzz:
        rng = random.Random(703)
        for index in range(args.fuzz):
            data = b"\x1bLJ" + bytes([rng.choice((1, 2)), rng.randrange(256)]) + rng.randbytes(rng.randrange(0, 96))
            path = args.out / f"fuzz-{index:03d}.bc"
            path.write_bytes(data)
            result = run([str(EXE), str(path)])
            fuzz.append({"case": index, "rc": result.returncode, "stdout_bytes": len(result.stdout)})

    ljd = []
    if args.ljd_dir:
        env = dict(os.environ, LJD_DIR=str(args.ljd_dir))
        for path in luajit_chunks():
            result = run([sys.executable, str(ROOT / "src" / "ljd_cli.py"), str(path)], timeout=60, env=env)
            ljd.append({"path": path.relative_to(ROOT).as_posix(), "rc": result.returncode,
                        "output_bytes": len(result.stdout), "output_sha256": digest(result.stdout),
                        "stderr": result.stderr.decode("utf-8", "replace")[:300]})
    else:
        print("SKIP LJD comparison: pass --ljd-dir with an unpacked LJD repository")

    cargo = []
    if args.cargo:
        for command in (["cargo", "test", "--workspace", "--target", "x86_64-pc-windows-msvc"],
                        ["cargo", "fmt", "--check"],
                        ["cargo", "clippy", "--all-targets", "--target", "x86_64-pc-windows-msvc", "--", "-D", "warnings"]):
            result = run(command, timeout=600, cwd=ENGINE,
                         env=dict(os.environ, CARGO_TARGET_DIR=str(args.out / "cargo-target")))
            cargo.append({"command": command, "rc": result.returncode,
                          "stdout_tail": result.stdout.decode("utf-8", "replace")[-2000:],
                          "stderr_tail": result.stderr.decode("utf-8", "replace")[-2000:]})

    cards = [row for row in fixtures + real if "stdout_equal" in row]
    report = {
        "engine": "luadejit",
        "commit": "76eceae57485d16b0e647c33ca70ad1a3cf0e3d0",
        "binary_sha256": binary_sha,
        "lua": Path(args.lua).name if args.lua else None,
        "fixtures": len(fixtures),
        "fixture_nonempty": sum(row["rc"] == 0 and row["stdout_bytes"] > 0 for row in fixtures),
        "fixture_valid_empty": sum(row["rc"] == 0 and row["stdout_bytes"] == 0 for row in fixtures),
        "fixture_failed": sum(row["rc"] != 0 for row in fixtures),
        "behaviour_cards": len(cards),
        "behaviour_both_rc0": sum(row.get("card_rc") == 0 and row.get("output_rc") == 0 for row in cards),
        "behaviour_equal": sum(row.get("stdout_equal") is True for row in cards),
        "behaviour_mismatch": sum(row.get("stdout_equal") is False for row in cards),
        "both_error_equal_not_success": sum(row.get("card_rc") not in (None, 0)
                                            and row.get("output_rc") not in (None, 0)
                                            and row.get("stdout_equal") is True for row in cards),
        "real_files": len(real),
        "real_nonempty": sum(row["rc"] == 0 and row["stdout_bytes"] > 0 for row in real),
        "real_output_bytes": sum(row["stdout_bytes"] for row in real),
        "ljd_files": len(ljd),
        "ljd_nonempty": sum(row["rc"] == 0 and row["output_bytes"] > 0 for row in ljd),
        "ljd_output_bytes": sum(row["output_bytes"] for row in ljd),
        "negative_controls": negatives,
        "fuzz_cases": len(fuzz),
        "fuzz_failed": sum(row["rc"] == 0 or row["stdout_bytes"] for row in fuzz),
        "cargo": cargo,
        "fixture_rows": fixtures,
        "real_rows": real,
        "ljd_rows": ljd,
        "fuzz_rows": fuzz,
    }
    target = args.report or args.out / "measurements.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items()
                      if not key.endswith("_rows") and key not in {"negative_controls", "cargo"}},
                     ensure_ascii=False, indent=2))
    return 0 if report_passes(report, args.lua) else 1


if __name__ == "__main__":
    raise SystemExit(main())

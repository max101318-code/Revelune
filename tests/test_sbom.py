#!/usr/bin/env python3
"""Self-running tests for tools/make_sbom.py (the shipping SBOM + SHA-256 manifest).

The review point (CODEX, 2026-11-17): the bundle carries 30 .exe / 52 .dll / 4 .jar and
had no per-binary inventory a recipient could check. A manifest that is merely *present*
proves nothing, so every test here has teeth: the round-trip must pass, and a tampered
binary, a tampered text file, an unlisted entry, a missing manifest and a lying binary
count must each make the verifier refuse. The fake roots keep the suite fast and stop it
from writing into the real working tree; the published-bytes verification happens in the
pre-publish audit ([4b]) on the actual zip.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import traceback
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("make_sbom", ROOT / "tools" / "make_sbom.py")
ms = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ms)


def fake_root(d: Path) -> Path:
    """A miniature shipping tree: one vendored tool with a SOURCE.txt and two binaries,
    one loose jar with no provenance, and ordinary text."""
    (d / "toolA" / "bin").mkdir(parents=True)
    (d / "toolA" / "SOURCE.txt").write_text("upstream: example/toolA (MIT)\n", encoding="utf-8")
    (d / "toolA" / "bin" / "x.exe").write_bytes(b"MZ fake exe bytes")
    (d / "toolA" / "bin" / "x.dll").write_bytes(b"MZ fake dll bytes")
    (d / "y.jar").write_bytes(b"PK fake jar bytes")
    (d / "hello.lua").write_text("print(1)\n", encoding="utf-8")
    return d


def zip_of(root: Path, zpath: Path, top: str = "pkg") -> Path:
    # snapshot the file list BEFORE the output zip exists: it is written inside the same
    # temp dir, and an rglob evaluated after opening it would pack the zip into itself
    files = [p for p in sorted(root.rglob("*")) if p.is_file()]
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for p in files:
            z.write(p, f"{top}/{p.relative_to(root).as_posix()}")
    return zpath


def t_manifest_counts_binaries_and_reads_provenance():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        sbom = ms.build_manifest(root)
        assert sbom["binaries"] == {".dll": 1, ".exe": 1, ".jar": 1}, sbom["binaries"]
        by = {f["path"]: f for f in sbom["files"]}
        assert by["toolA/bin/x.exe"]["provenance"] == "toolA/SOURCE.txt"
        assert by["toolA/bin/x.dll"]["provenance"] == "toolA/SOURCE.txt"
        assert by["y.jar"]["provenance"] is None, "a jar with no SOURCE.txt must say null, not invent one"
        assert by["hello.lua"]["binary"] is False
        assert sbom["file_count"] == len(sbom["files"]) == 5


def t_manifests_are_reproducible_and_mtime_stable():
    # p692h：發布閘門比的是「體檢過的 zip md5」vs「--install 重建的 zip md5」。
    # 清單裡任何隨時間變的欄位、或內容相同仍重寫（zip 條目帶 mtime），都會讓同一棵樹
    # 建出不同位元組。這一條釘住：無時間戳、第二次寫入不碰檔案。
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        sbom = ms.build_manifest(root)
        assert "generated_utc" not in sbom and "timestamp" not in sbom, sbom.keys()
        ms.write_manifests(root)
        sj, ss = root / "SBOM.json", root / "SHA256SUMS.txt"
        b1, b2 = sj.read_bytes(), ss.read_bytes()
        m1, m2 = sj.stat().st_mtime_ns, ss.stat().st_mtime_ns
        ms.write_manifests(root)
        assert sj.read_bytes() == b1 and ss.read_bytes() == b2
        assert sj.stat().st_mtime_ns == m1 and ss.stat().st_mtime_ns == m2, \
            "identical content must not be rewritten - the zip entry mtime would drift"
        # 樹真的變了就要重寫（舊放行記號該失效）
        (root / "hello.lua").write_text("print(2)\n", encoding="utf-8")
        ms.write_manifests(root)
        assert sj.read_bytes() != b1


def t_exclusions_match_the_shipping_rules():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        for rel in ("__pycache__/a.pyc", "deob_output/b.lua", "external/c.exe",
                    "scratch/d.txt", "decompiler-tools/t/target/e.obj",
                    "decompiler-tools/t/obj/f.json", "decompiler-tools/t/g.pdb",
                    "inbox/h.lua", "_downloaded/i.exe", "output/j.lua",
                    "LuaDecompiler/lib/k.o", "donate_button.png", "x.part"):
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"stray")
        sbom = ms.build_manifest(root)
        paths = {f["path"] for f in sbom["files"]}
        assert paths == {"toolA/SOURCE.txt", "toolA/bin/x.exe", "toolA/bin/x.dll",
                         "y.jar", "hello.lua"}, sorted(paths)


def t_verify_zip_roundtrip_passes():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        z = zip_of(root, Path(d) / "good.zip")
        bad, rows = ms.verify_zip(z)
        assert not bad, bad
        assert any("5 條" in r for r in rows), rows


def t_verify_zip_rejects_a_tampered_binary():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        z = zip_of(root, Path(d) / "good.zip")
        bad_z = Path(d) / "tampered.zip"
        with zipfile.ZipFile(z) as zin, zipfile.ZipFile(bad_z, "w") as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "pkg/toolA/bin/x.exe":
                    data = data + b" appended evil"
                zout.writestr(item, data)
        bad, _ = ms.verify_zip(bad_z)
        assert any("toolA/bin/x.exe" in b for b in bad), bad


def t_verify_zip_rejects_a_tampered_text_file():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        z = zip_of(root, Path(d) / "good.zip")
        bad_z = Path(d) / "tampered_text.zip"
        with zipfile.ZipFile(z) as zin, zipfile.ZipFile(bad_z, "w") as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "pkg/hello.lua":
                    data = b"print(2)\n"
                zout.writestr(item, data)
        bad, _ = ms.verify_zip(bad_z)
        assert any("hello.lua" in b for b in bad), bad


def t_verify_zip_rejects_an_unlisted_entry():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        z = zip_of(root, Path(d) / "good.zip")
        bad_z = Path(d) / "extra.zip"
        with zipfile.ZipFile(z) as zin, zipfile.ZipFile(bad_z, "w") as zout:
            for item in zin.infolist():
                zout.writestr(item, zin.read(item.filename))
            zout.writestr("pkg/sneaked.dll", b"MZ smuggled")
        bad, _ = ms.verify_zip(bad_z)
        assert any("sneaked.dll" in b and "不在 SBOM" in b for b in bad), bad


def t_verify_zip_rejects_a_missing_manifest():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))  # no write_manifests call
        z = zip_of(root, Path(d) / "nomanifest.zip")
        bad, _ = ms.verify_zip(z)
        assert any("缺少出貨清單" in b for b in bad), bad


def t_verify_zip_rejects_a_lying_binary_count():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        sj = root / "SBOM.json"
        sbom = json.loads(sj.read_text(encoding="utf-8"))
        sbom["binaries"][".exe"] = 99
        sj.write_text(json.dumps(sbom), encoding="utf-8")
        # refresh the sums line for SBOM.json so ONLY the count lie remains
        sums = (root / "SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
        sums = [ln for ln in sums if not ln.endswith("  SBOM.json")]
        sums.append(f"{hashlib.sha256(sj.read_bytes()).hexdigest()}  SBOM.json")
        (root / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
        z = zip_of(root, Path(d) / "lying.zip")
        bad, _ = ms.verify_zip(z)
        assert any("二進位數" in b for b in bad), bad


def t_cli_verify_pass_and_fail_and_relative_refusal():
    with tempfile.TemporaryDirectory() as d:
        root = fake_root(Path(d))
        ms.write_manifests(root)
        good = zip_of(root, Path(d) / "good.zip")
        tool = str(ROOT / "tools" / "make_sbom.py")
        r = subprocess.run([sys.executable, tool, f"--verify-zip={good}"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        assert "SBOM 驗證 PASS" in r.stdout
        r2 = subprocess.run([sys.executable, tool, "--verify-zip=relative.zip"],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r2.returncode == 2 and "絕對路徑" in r2.stdout, (r2.returncode, r2.stdout)
        nom = zip_of(fake_root(Path(d) / "sub"), Path(d) / "nom.zip")
        r3 = subprocess.run([sys.executable, tool, f"--verify-zip={nom}"],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r3.returncode == 1 and "FAIL" in r3.stdout, (r3.returncode, r3.stdout)


def main():
    tests = sorted((k, v) for k, v in globals().items()
                   if k.startswith("t_") and callable(v))
    failed = []
    for name, fn in tests:
        try:
            fn()
            print(f"PASS {name}")
        except Exception:
            failed.append(name)
            print(f"FAIL {name}")
            traceback.print_exc()
    print(f"{len(tests) - len(failed)} tests passed")
    if failed:
        print(f"{len(failed)} FAILED: {', '.join(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
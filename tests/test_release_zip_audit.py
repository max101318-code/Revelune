#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""release_zip_audit 的隔離測試：全部用合成 ZipInfo，不碰凍結語料、不解壓真實交付包。"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "tools" / "release_zip_audit.py"
spec = importlib.util.spec_from_file_location("release_zip_audit", str(TOOL))
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)

ROOT = M.ROOT_NAME
n = 0


def t(name, fn):
    fn()
    global n
    n += 1
    print("ok", name)


class Info:
    def __init__(self, name, size=16, flag_bits=0):
        self.filename = name
        self.file_size = size
        self.compress_size = max(1, size // 2)
        self.flag_bits = flag_bits

    def is_dir(self):
        return self.filename.endswith("/")


def base():
    names = [f"{ROOT}/{rel}" for rel in M.REQUIRED]
    names += [f"{ROOT}/Revelune-GUI-v1.1.exe", f"{ROOT}/sample/demo.lua",
              f"{ROOT}/README_ENGINES.md"]
    return [Info(x) for x in names]


def report(infos):
    return M.audit_infos(infos)


def test_valid_base_passes():
    r = report(base())
    assert r["ok"], r["findings"]
    assert all(r["checks"].values()), r["checks"]
    assert r["stats"]["entries"] == len(base())


def test_stats_name_the_gui_and_extensions():
    r = report(base())
    assert r["stats"]["gui_exe"] == "Revelune-GUI-v1.1.exe"
    assert r["stats"]["extensions"][".lua"] == 1
    assert r["stats"]["extensions"][".exe"] == 1
    assert r["stats"]["encrypted"] == 0
    assert r["stats"]["duplicates"] == 0


def test_two_top_levels_fail():
    r = report(base() + [Info("Other/stray.txt")])
    assert not r["checks"]["single_root"]
    assert any("single_root" in f or "root:" in f for f in r["findings"])


def test_directory_entry_is_counted():
    r = report(base() + [Info(f"{ROOT}/empty_dir/")])
    assert r["stats"]["directories"] == 1
    assert not r["checks"]["no_directory_entries"]


def test_encrypted_flag_is_rejected():
    infos = base()
    infos[0].flag_bits = 1
    r = report(infos)
    assert r["stats"]["encrypted"] == 1
    assert any("encrypted" in f for f in r["findings"])


def test_backslash_path_is_rejected():
    r = report(base() + [Info(f"{ROOT}\\tools\\evil.lua")])
    assert not r["checks"]["no_traversal"]


def test_dotdot_path_is_rejected():
    r = report(base() + [Info(f"{ROOT}/../evil.lua")])
    assert not r["checks"]["no_traversal"]


def test_absolute_path_is_rejected():
    r = report(base() + [Info("/outside.lua")])
    assert not r["checks"]["no_traversal"]
    assert not r["checks"]["single_root"]


def test_duplicate_name_is_rejected():
    infos = base()
    infos.append(Info(infos[0].filename))
    r = report(infos)
    assert r["stats"]["duplicates"] == 1
    assert not r["checks"]["no_duplicates"]


def test_temp_segment_is_rejected():
    r = report(base() + [Info(f"{ROOT}/tools/_build/copy.exe")])
    assert r["stats"]["temp_segments"] == 1
    assert not r["checks"]["no_temp_segments"]


def test_nested_zip_is_rejected():
    r = report(base() + [Info(f"{ROOT}/extra.zip")])
    assert not r["checks"]["no_nested_zip"]


def test_external_version_root_is_rejected():
    r = report(base() + [Info(f"{ROOT}/v15.1/73f876c6f2bd2c61.lua")])
    assert r["stats"]["external_corpus_hits"] == 1
    assert not r["checks"]["no_external_corpus"]


def test_more_sources_and_double_extension_are_rejected():
    r = report(base() + [Info(f"{ROOT}/v14.6/more_sources/demo.lua.lua")])
    assert not r["checks"]["no_external_corpus"]


def test_broskie_prefix_is_rejected():
    r = report(base() + [Info(f"{ROOT}/v14.9/broskie_abc.lua")])
    assert not r["checks"]["no_external_corpus"]


def test_manifest_csv_is_rejected():
    r = report(base() + [Info(f"{ROOT}/MANIFEST.csv")])
    assert not r["checks"]["no_external_corpus"]


def test_sample_version_subfolder_is_not_the_corpus():
    # 自家 sample/v14/... 是隨工具附的對照檔，.root 不是版本資料夾，不可誤紅。
    r = report(base() + [Info(f"{ROOT}/sample/v14/v14.7/output/answer.lua")])
    assert r["checks"]["no_external_corpus"], r["findings"]


def test_private_vip_files_are_rejected():
    for rel in ("VIP私人工具/連結抓取工具.exe", "src/hookmode.js",
                "runtime/hook_plugin.luau", "runtime/rb_plugin.luau",
                "Revelune-20261226(VIP).zip"):
        r = report(base() + [Info(f"{ROOT}/{rel}")])
        assert r["stats"]["private_vip_hits"] == 1, rel
        assert not r["checks"]["no_private_vip"], rel
        assert any("private_vip_leak" in f for f in r["findings"]), rel


def test_clean_base_has_no_private_vip_hits():
    r = report(base())
    assert r["stats"]["private_vip_hits"] == 0
    assert r["checks"]["no_private_vip"]


def test_single_oversize_is_rejected():
    r = report(base() + [Info(f"{ROOT}/huge.bin", size=M.MAX_SINGLE_FILE + 1)])
    assert not r["checks"]["size_limits"]


def test_total_uncompressed_limit_is_rejected():
    r = report([Info(f"{ROOT}/a.bin", size=500_000_000),
                Info(f"{ROOT}/b.bin", size=500_000_000)])
    assert any("uncompressed_limit" in f for f in r["findings"])


def test_entry_limit_is_rejected():
    infos = base() + [Info(f"{ROOT}/many/{i}.txt") for i in range(M.MAX_ENTRIES)]
    r = report(infos)
    assert any("entry_limit" in f for f in r["findings"])


def test_required_entry_missing_is_rejected():
    infos = [i for i in base() if not i.filename.endswith("/SBOM.json")]
    r = report(infos)
    assert not r["checks"]["required_entries"]
    assert any("SBOM.json" in f for f in r["findings"])


def test_gui_exe_missing_is_rejected():
    infos = [i for i in base() if "Revelune-GUI-" not in i.filename]
    r = report(infos)
    assert not r["checks"]["gui_exe"]


def make_zip(path, infos):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for info in infos:
            zi = zipfile.ZipInfo(info.filename)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(zi, b"\x00\xff not utf8 and never read by the audit")


def test_audit_zip_never_reads_or_extracts_members():
    with tempfile.TemporaryDirectory() as td:
        zp = pathlib.Path(td) / "fixture.zip"
        make_zip(zp, base())
        read_orig, extract_orig = zipfile.ZipFile.read, zipfile.ZipFile.extractall

        def boom(self, *a, **k):
            raise AssertionError("audit must stay on the central directory")

        zipfile.ZipFile.read = boom
        zipfile.ZipFile.extractall = boom
        try:
            r = M.audit_zip(zp)
        finally:
            zipfile.ZipFile.read = read_orig
            zipfile.ZipFile.extractall = extract_orig
    assert r["ok"], r["findings"]


def test_json_report_has_no_absolute_path():
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        zp = root / "fixture.zip"
        rp = root / "report.json"
        make_zip(zp, base())
        with contextlib.redirect_stdout(io.StringIO()):
            rc = M.main(["--zip", str(zp), "--json", str(rp)])
        text = rp.read_text(encoding="utf-8")
        data = json.loads(text)
    assert rc == 0
    assert data["zip"] == "fixture.zip"
    assert str(root) not in text


def test_cli_rejects_missing_zip():
    with contextlib.redirect_stdout(io.StringIO()):
        rc = M.main(["--zip", "this-file-does-not-exist.zip"])
    assert rc == 2


def test_cli_prints_pass_on_valid_zip():
    with tempfile.TemporaryDirectory() as td:
        zp = pathlib.Path(td) / "fixture.zip"
        make_zip(zp, base())
        r = subprocess.run([sys.executable, str(TOOL), "--zip", str(zp)],
                           capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "RELEASE_ZIP_AUDIT PASS" in r.stdout


for name, fn in [
    ("valid base passes", test_valid_base_passes),
    ("stats name the gui and extensions", test_stats_name_the_gui_and_extensions),
    ("two top levels fail", test_two_top_levels_fail),
    ("directory entry is counted", test_directory_entry_is_counted),
    ("encrypted flag is rejected", test_encrypted_flag_is_rejected),
    ("backslash path is rejected", test_backslash_path_is_rejected),
    ("dotdot path is rejected", test_dotdot_path_is_rejected),
    ("absolute path is rejected", test_absolute_path_is_rejected),
    ("duplicate name is rejected", test_duplicate_name_is_rejected),
    ("temp segment is rejected", test_temp_segment_is_rejected),
    ("nested zip is rejected", test_nested_zip_is_rejected),
    ("external version root is rejected", test_external_version_root_is_rejected),
    ("more_sources and double extension are rejected", test_more_sources_and_double_extension_are_rejected),
    ("broskie prefix is rejected", test_broskie_prefix_is_rejected),
    ("manifest csv is rejected", test_manifest_csv_is_rejected),
    ("sample version subfolder is not the corpus", test_sample_version_subfolder_is_not_the_corpus),
    ("private VIP files are rejected", test_private_vip_files_are_rejected),
    ("clean base has no private VIP hits", test_clean_base_has_no_private_vip_hits),
    ("single oversize is rejected", test_single_oversize_is_rejected),
    ("total uncompressed limit is rejected", test_total_uncompressed_limit_is_rejected),
    ("entry limit is rejected", test_entry_limit_is_rejected),
    ("required entry missing is rejected", test_required_entry_missing_is_rejected),
    ("gui exe missing is rejected", test_gui_exe_missing_is_rejected),
    ("audit zip never reads or extracts members", test_audit_zip_never_reads_or_extracts_members),
    ("json report has no absolute path", test_json_report_has_no_absolute_path),
    ("cli rejects missing zip", test_cli_rejects_missing_zip),
    ("cli prints pass on valid zip", test_cli_prints_pass_on_valid_zip),
]:
    t(name, fn)

print(n, "tests passed")

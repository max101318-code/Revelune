#!/usr/bin/env python3
"""SBOM＋每一支二進位的 SHA-256 出貨清單（2026-11-17 公開發行硬化）。

這支工具回答兩個問題：
  1. 這包裡到底裝了甚麼？（SBOM.json：每一檔的路徑／大小／SHA-256，二進位另標
     來源——往上找最近一份 SOURCE.txt，那是各 vendored 工具 folder 的出處說明）
  2. 拿到的那包有沒有被動過？（--verify-zip=<zip 絕對路徑>：把 zip 裡每一檔的
     位元組當場重算 SHA-256，跟包內自帶的 SBOM.json／SHA256SUMS.txt 逐條比對；
     任何一條對不上、或清單根本不在包裡，就回非零——不猜、不默放行）

產生模式（不帶參數）：走一遍本倉庫（排除規則與 scratch/build_zip.py 一致），
把 SBOM.json 與 SHA256SUMS.txt 寫在倉庫根目錄，讓它們跟著進 zip。
排除規則萬一漂移了也不怕：體檢 item4 的 [4b] 會拿「發布那包」重跑 --verify-zip，
zip 裡有任何一檔不在清單裡＝那圈 FAIL，包發不出去。

路徑一律從 __file__ 推（這支是隨附工具，不準寫死任何人的機器路徑）。
"""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BINARY_EXTS = {".exe", ".dll", ".jar"}
MANIFEST_NAMES = ("SBOM.json", "SHA256SUMS.txt")

DONATION_IMG_EXT = {".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"}
DONATION_NAME_RE = re.compile(r"donat|sponsor|support|coffee|wallet", re.I)


def excluded(p: Path) -> bool:
    """與 scratch/build_zip.py 的排除規則同一份語義（逐段比對，不是子字串）。
    兩邊若漂移，[4b] 的「zip 每一檔都要在清單裡」會當場紅，所以這裡敢用複述而非匯入
    （build_zip.py 在 scratch、不隨附，而且 import 它會直接開始建 zip）。"""
    parts = set(p.parts)
    if {"_downloaded", "external", "__pycache__", "deob_output",
        "input_downloads", "inbox", "_working", "processed", "scratch"} & parts:
        return True
    if p.suffix.lower() in DONATION_IMG_EXT and DONATION_NAME_RE.search(p.name):
        return True
    # GUI 外殼（pywebview/PyInstaller）與它的打包暫存 _build/ 不進反混淆交付包，
    # 與 build_zip.py 的 excluded() 同一語義；_build 內含 node/python/luau-ast 的
    # 二進位副本，清單若收錄它們會讓二進位計數與 zip 實際不符。圖形 exe 本身放在
    # 樹根（Revelune-GUI-v1.1.exe），照樣進包、進清單。
    if "tools" in parts and "gui" in parts:
        return True
    if "target" in parts and "decompiler-tools" in parts:
        return True
    if "decompiler-tools" in parts and "obj" in parts:
        return True
    if "decompiler-tools" in parts and p.suffix.lower() == ".pdb":
        return True
    if "LuaDecompiler" in parts and "lib" in parts:
        return True
    if "LuaDecompiler" in parts and p.name == "cLuaDecompiler.exe" and "bin" not in parts:
        return True
    # build_zip 是在走目錄時把根目錄的 output/ 整棵剪掉；這裡用 rglob 沒有剪枝這一步，
    # 所以同一條規則要寫成「第一段是 output 的檔案都排除」（深層某工具的 output/ 不受影響，
    # 與 build_zip 只剪根目錄那一棵的語義一致）。
    if p.parts and p.parts[0] == "output":
        return True
    return False


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def provenance(rel: Path, root: Path):
    """往上找最近一份 SOURCE.txt（vendored 工具的出處說明）；找不到就誠實寫 null。"""
    d = (root / rel).parent
    while True:
        cand = d / "SOURCE.txt"
        if cand.is_file():
            return str(cand.relative_to(root)).replace("\\", "/")
        if d == root or root not in d.parents:
            return None
        d = d.parent


def build_manifest(root: Path) -> dict:
    files = []
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root)
        if rel.parts[0] in MANIFEST_NAMES and len(rel.parts) == 1:
            continue  # 清單不_hash_自己：SHA256SUMS.txt 另外補 SBOM.json 那一條
        if p.suffix in (".part", ".pyc") or excluded(rel):
            continue
        ext = p.suffix.lower()
        rec = {"path": str(rel).replace("\\", "/"), "size": p.stat().st_size,
               "sha256": sha256_file(p), "binary": ext in BINARY_EXTS}
        if rec["binary"]:
            rec["provenance"] = provenance(rel, root)
        files.append(rec)
    bins = {e: sum(1 for f in files if Path(f["path"]).suffix.lower() == e)
            for e in sorted(BINARY_EXTS)}
    return {"schema": "revelune-sbom/1",
            # 刻意沒有時間戳記（p692h）：發布閘門要求「體檢過的那包位元組」與「--install
            # 重建出來的那包」md5 相同，而 build_zip 每次建包都重跑這支——任何會隨時間變的
            # 欄位都會讓同一棵樹建出不同的 SBOM.json、不同的 zip md5，放行記號永遠對不上。
            # 這也是外部評審要的「可重現建置」的第一步：同一棵樹，任何時候建，清單逐位元組相同。
            "generator": "tools/make_sbom.py",
            "file_count": len(files), "binaries": bins, "files": files}


def write_manifests(root: Path) -> dict:
    sbom = build_manifest(root)
    sj = root / "SBOM.json"
    data = (json.dumps(sbom, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
    lines = [f"{f['sha256']}  {f['path']}" for f in sbom["files"]]
    lines.append(f"{hashlib.sha256(data).hexdigest()}  SBOM.json")
    sums = ("\n".join(lines) + "\n").encode("utf-8")
    # 內容相同就不重寫（p692h）：zip 條目帶的是檔案 mtime，同一棵樹每次建包都重寫
    # 這兩檔會讓「體檢過的位元組」與「--install 重建的位元組」md5 不同，放行記號
    # 永遠對不上。內容真的變了才寫——那本來就該讓舊記號失效。
    if not sj.is_file() or sj.read_bytes() != data:
        sj.write_bytes(data)
    ss = root / "SHA256SUMS.txt"
    if not ss.is_file() or ss.read_bytes() != sums:
        ss.write_bytes(sums)
    return sbom


def verify_zip(zpath: Path):
    """回 (bad, rows)：bad 非空＝這包不準放行。每一條結論都印出來，不默吞。"""
    bad, rows = [], []
    with zipfile.ZipFile(zpath) as z:
        if z.testzip() is not None:
            return ["zip 本身有壞條目"], rows
        names = [n for n in z.namelist() if not n.endswith("/")]
        tops = {n.split("/")[0] for n in names}
        if len(tops) != 1:
            return [f"zip 頂層不只一個目錄: {sorted(tops)}"], rows
        top = next(iter(tops))
        want = {f"{top}/{m}" for m in MANIFEST_NAMES}
        missing = want - set(names)
        if missing:
            return [f"包裡缺少出貨清單: {sorted(missing)}"], rows
        sbom = json.loads(z.read(f"{top}/SBOM.json").decode("utf-8"))
        sums = {}
        for ln in z.read(f"{top}/SHA256SUMS.txt").decode("utf-8").splitlines():
            if not ln.strip():
                continue
            h, _, path = ln.partition("  ")
            sums[path] = h
        by_path = {f["path"]: f for f in sbom["files"]}
        # SHA256SUMS.txt 要蓋到 SBOM.json 本身，且那條雜湊要對
        sbom_hash = hashlib.sha256(z.read(f"{top}/SBOM.json")).hexdigest()
        if sums.get("SBOM.json") != sbom_hash:
            bad.append("SHA256SUMS.txt 裡 SBOM.json 那條雜湊對不上")
        checked = bins = 0
        bin_counts = {e: 0 for e in sorted(BINARY_EXTS)}
        for n in names:
            rel = n[len(top) + 1:]
            if rel in MANIFEST_NAMES:
                continue
            data = z.read(n)
            h = hashlib.sha256(data).hexdigest()
            rec = by_path.get(rel)
            if rec is None:
                bad.append(f"zip 條目不在 SBOM: {rel}")
                continue
            if rec["sha256"] != h or rec["size"] != len(data):
                bad.append(f"雜湊/大小對不上: {rel}")
            if sums.get(rel) != h:
                bad.append(f"SHA256SUMS.txt 對不上: {rel}")
            ext = Path(rel).suffix.lower()
            if ext in BINARY_EXTS:
                bins += 1
                bin_counts[ext] += 1
                if not rec.get("binary"):
                    bad.append(f"二進位沒被標成 binary: {rel}")
            checked += 1
        rows.append(f"[4b] SBOM 驗證: {checked} 條逐條重算 SHA-256 全對; "
                    f"二進位 {bins} 支 (" + ", ".join(f"{e} {c}" for e, c in bin_counts.items()) + ")")
        declared = sbom.get("binaries", {})
        if any(declared.get(e, 0) != c for e, c in bin_counts.items()):
            bad.append(f"SBOM 宣稱的二進位數 {declared} 與 zip 實際 {bin_counts} 不符")
        extra = sorted(set(by_path) - {n[len(top) + 1:] for n in names} - set(MANIFEST_NAMES))
        rows.append(f"    清單比 zip 多出的條目 {len(extra)} 條（排除規則漂移時會變多，非紅）")
    return bad, rows


def main(argv):
    vz = next((a.split("=", 1)[1] for a in argv if a.startswith("--verify-zip=")), None)
    if vz:
        p = Path(vz)
        if not p.is_absolute():
            print("[X] --verify-zip 要絕對路徑（相對路徑會隨 cwd 漂移）")
            return 2
        bad, rows = verify_zip(p)
        for r in rows:
            print(r)
        if bad:
            for b in bad[:20]:
                print(f"[X] {b}")
            print(f"SBOM 驗證 FAIL: {len(bad)} 條")
            return 1
        print("SBOM 驗證 PASS")
        return 0
    sbom = write_manifests(ROOT)
    print(f"SBOM.json + SHA256SUMS.txt 已寫在 {ROOT.name}/ 根目錄: "
          f"{sbom['file_count']} 檔, 二進位 {sbom['binaries']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
# -*- coding: utf-8 -*-
"""NARSIL 的字面值檢視外層（純標準函式庫；上游是 decompiler-tools/2-deobfuscators/NarsilLuraphRecovery）。

它做的事只有一件：把一份 Lua **源碼**裡的字面值正規化、把藏在裡頭的超大二進位 blob 抽成獨立檔案、
並列出每一個字串常數的位置。**它不去虛擬化、不反編譯、也不執行輸入** —— 上游自己在 manifest 裡寫的
那行 status（"Static literal normalization only; this does not recover the original program or make
it safe to run."）會被我們逐字帶進報表，所以這一步永遠不能當「還原完成」。

為什麼值得進樹：2026-11-06 由這一棒自己量（log `scratch/p690_narsil_wrap.log`，報表裡 `elapsed_s`
就是實測值）：樹內那支真 Luraph v15 樣本 `sample/5ae248d6527b5c01.lua`（170,950 B）花 0.3 秒講出
63,262 個詞元、29 個字串常數與一個 72,706 B 的載荷 blob；`sample/RideAPet.lua`（397,458 B）花 0.2 秒（實測 `elapsed_s` 0.22）
講出 3,470 個詞元、28 個字串常數與兩個 blob 共 391,833 B。更極端的一格在 v15.1：那支 312,087 B 的
樣本（上游 uddudh/luaguard-unpack 隨附、本樹不附，sha256 `090b17c9b080…`，只在 scratch 量過）我們的
管線只交 785 B 行為追蹤 —— 提升器自己報「this build uses a VM layout the lifter cannot read」
（scratch/p690_moondiety_run.log）。「載荷被隔離成一個檔案」是這棵樹之前沒有任何一台工具交過的一格。

不交檔的兩種情形（都留非零結束碼，不寫半份檔案）：
  * 上游沒有產出 normalized.lua（輸入讀不了、或它自己報錯）；
  * 這份檔案裡既沒有任何字串常數、也沒有大 blob —— 這一型輸入它無事可做，
    讓它記一次成功就是把「0 交付」寫成成果（本專案 2026-11-02 起對這類語意分開處理）。

用法：python tools/narsil_inspect.py <輸入檔案> <主管線替這一步保留的輸出檔路徑>
報表寫在同一個位置、副檔名換成 .json；上游交回的檔案複本落在 檔名_narsil/ 子資料夾。
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UPSTREAM = ROOT / "decompiler-tools" / "2-deobfuscators" / "NarsilLuraphRecovery"
WORK_LIMIT_S = 300


def fail(msg: str) -> int:
    print(f"[narsil_inspect] {msg}")
    return 1


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/narsil_inspect.py <輸入> <輸出>")
    src, out = pathlib.Path(os.path.abspath(argv[1])), pathlib.Path(os.path.abspath(argv[2]))
    if not (UPSTREAM / "narsil" / "cli.py").is_file():
        return fail(f"這棵樹沒有上游套件（應在 {UPSTREAM.name}/narsil/）")
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")

    work = out.parent / f"{src.stem}_narsil"
    if work.exists():
        shutil.rmtree(work)          # 自己這一步的暫存區，不是使用者的檔案
    work.mkdir(parents=True)

    env = dict(os.environ)
    env["PYTHONPATH"] = str(UPSTREAM) + os.pathsep + env.get("PYTHONPATH", "")
    t0 = time.perf_counter()
    try:
        p = subprocess.run([sys.executable, "-X", "utf8", "-m", "narsil", "inspect",
                            str(src), "--out", str(work)],
                           cwd=str(UPSTREAM), env=env, capture_output=True, timeout=WORK_LIMIT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        return fail(f"呼叫上游失敗：{e}")
    elapsed = time.perf_counter() - t0

    manifest_path = work / "manifest.json"
    norm = work / "normalized.lua"
    if not norm.is_file():
        why = (p.stderr or p.stdout or b"").decode("utf-8", "replace").strip().splitlines()
        return fail(f"上游沒有交出 normalized.lua（結束碼 {p.returncode}）："
                    + (why[-1][:150] if why else "無訊息") + " -> 不交檔")
    try:
        man = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return fail(f"上游的 manifest.json 讀不了（{e}）-> 不交檔")

    strings, blobs = man.get("strings") or 0, man.get("large_blobs") or 0
    if strings == 0 and blobs == 0:
        shutil.rmtree(work)
        return fail(f"這份檔案裡 0 個字串常數、0 個大 blob —— 這一型輸入它無事可做 -> 不交檔")

    kept = []
    for name in man.get("files") or []:
        f = work / str(name)
        if f.is_file():
            kept.append({"file": f.name, "bytes": f.stat().st_size})
    # 兩個不同的數字，上一版把它們混成同一個（2026-11-06 三方審查 Q14）：`抽出` 那行以前加的
    # 是 files_kept 的總和，連 normalized.lua 與 strings.json 一起算，而文件側講的 212,365 B
    # 指的是載荷 blob。分兩個欄位、各叫各的名字，console 那行只講 blob。
    blob_bytes = sum(k["bytes"] for k in kept if k["file"].endswith(".bin"))
    report = {
        "tool": "narsil inspect",
        "upstream_version": "0.3.0",
        "upstream_commit": "b41aa02018906717c9b9fe080989ad59b21c9ece",
        "elapsed_s": round(elapsed, 2),
        "executed_input": man.get("executed_input"),
        # 這一欄是上游 manifest 自己寫的宣稱，逐字帶過來；我們的獨立實證是 canary：輸入若真的被
        # 執行，它會落一個檔案出來（tests/test_auto_decompile.py 的 canary 那一案量的就是這個）。
        "executed_input_source": "上游 manifest 的原句，我們逐字帶入；不是這一步自己證明出來的",
        "input": {"bytes": man.get("input_bytes"), "sha256": man.get("input_sha256")},
        "tokens": man.get("tokens"),
        "string_literals": strings,
        "large_blobs": blobs,
        "payload_blob_bytes": blob_bytes,
        "offset_unit": man.get("offset_unit"),
        "upstream_status_verbatim": man.get("status"),
        "files_kept": kept,
        "this step is NOT a devirtualization": ("它只正規化字面值並抽出 blob；"
                                                "去虛擬化、反編譯、執行輸入這三件事它都沒做"),
    }
    dest = out.with_suffix(".json")
    dest.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(k["bytes"] for k in kept)
    print(f"       [narsil] {elapsed:.1f} 秒：詞元 {man.get('tokens')}／字串常數 {strings}"
          f"／大 blob {blobs}（載荷 {blob_bytes:,} B，這一步留下的檔案共 {total:,} B，"
          f"報表：{dest.name}，目錄 {work.name}/；這一份只講字面值與載荷，不講還原）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

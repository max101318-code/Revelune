# -*- coding: utf-8 -*-
"""opsleuth 作業碼重新編號修復器（我們這一側的外層，純標準函式庫；上游是 decompiler-tools 裡的 opsleuth）。

它讀的是 Lua 5.1 位元組碼的**作業碼被重新編號**的那一種檔案：保護器把指令集的編號洗掉重排，
一般的反編譯器就把每條指令都讀成別的指令，交回的是「看得懂卻是錯的」文字。這一隻把重排出來的
替換表** statically 推回去**（不執行輸入、不上網、不問任何遠端 oracle），再把它改寫成標準作業碼
與標準檔頭，交給這棵樹既有的讀者去反編譯。**它自己不產出任何語句、任何字串。**

為什麼它不在任何棒次列裡、要使用者用 `--order opsleuth,...` 自己點名（2026-11-04 實測，
scratch/p688_opsleuth_works.log 與 scratch/p688_ops_batch/，全部對照上游 `scramble --answer`
寫出的真值）：
  * 上游那 7 支同一張表的 Lua 5.1 專案**整批一起解**：替換表 38/38 逐欄精確，修好的 7 支與
    stock 原件逐位元組相同，`verify` 7/7 通過，我們既有的 unluac_rs 隨後交出的文字與「直接讀
    stock」的基準 7/7 逐字相同。
  * 同一批檔**逐縮小批次**：1 支 → 38 欄裡對 24-29 欄、2 支 → 29-34、3 支 → 31-36、4 支 → 36。
    也就是少於整個專案時，它會把一到十四個作業碼接錯，而錯的表修出來的檔案照樣通過
    `strict_parse`、照樣通過 `verify`、照樣被讀者解成通順的文字。那一種結果不能進交付。
  * LuaJIT 2.1 整條路拒絕：同一形狀的實測是 62/85 欄、18 個這批語料根本沒用到的作業碼永遠推不出、
    5 欄推出別種指令（MULVN/MULNV、ADDNV/SUBNV、UNM/NOT、DIVVN/MULVN、NOT/ISEQS），修好的 7 支
    只有 1 支與 stock 相同，而 `verify` 仍報 7/7 通過。

所以這一層把「這一次推了幾支、推出幾欄、其中幾欄只是評分猜的、上游自己標了幾個含糊」全部印出來，
讓使用者自己判斷批次夠不夠；並在上游沒給出一張**完整且可套用**的表時不交檔。

不交檔的五種情形（都留非零結束碼，不寫半份檔案）：
  * 這棵樹沒有 opsleuth，或它不是 Lua 5.1 的檔頭（LuaJIT 一律拒，理由見上）；
  * 上游 solve/apply/verify 任何一步非零（含「有作業碼推不出來」）；
  * 推出來的表**不滿**這個方言的作業碼總數 —— 逐尺寸實測（`scratch/p688_opsleuth_batch.log`）：
    1 支推 27 欄（24 欄對）、2 支 32（29 對）、3 到 6 支都停在 37（36 對）、7 支才 38/38 全對，
    而那些不滿的表修出來的檔案照樣過 verify、照樣被讀者解成通順的錯程式碼；
  * 修完的位元組碼與原檔逐位元組相同（代表本來就是標準表，不需要動，也不準動）；
  * 推出來的表不是雙射（兩個編號對應到同一個指令）。

用法：python tools/opsleuth_repair.py <輸入位元組碼> <主管線替這一步保留的輸出檔路徑>
同位置、副檔名 .json 的一份報告留給稽核用。
"""
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "opsleuth"
BATCH_FILES = 64            # 一起解的檔案上限（實測精度隨批次上升，但成本也是）
BATCH_BYTES = 32 * 1024 * 1024
STEP_TIMEOUT_S = 180


def note(msg: str) -> None:
    print(f"[opsleuth] {msg}")


def refuse(msg: str, code: int = 1) -> int:
    note(f"{msg} -> 不交檔")
    return code


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()[:12]


def upstream(args: list[str], cwd: pathlib.Path) -> tuple[int, str]:
    try:
        p = subprocess.run([sys.executable, "-X", "utf8", "-m", "opsleuth"] + args,
                           cwd=str(cwd), capture_output=True, text=True, errors="replace",
                           timeout=STEP_TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 124, f"呼叫上游失敗：{e}"
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def stock_opcode_count(cwd: pathlib.Path) -> int:
    """這個方言有幾個標準作業碼 —— 由上游自己的表回答，不寫在我們碼裡。

    「表推齊了沒有」是這隻工具唯一可用的完整性訊號：2026-11-04 逐尺寸實測同一份 5.1 語料
    （`scratch/p688_opsleuth_batch.log`），7 支一起推出 38 欄並逐欄精確；6、5、4、3 支都只有 37 欄
    （36 欄對）；2 支 32 欄（29 對）；1 支 27 欄（24 對）——而那些不滿的表都把檔案修成
    通順卻錯的程式碼。推不齊就不交檔。
    """
    probe = ("import sys;sys.path.insert(0,'.');from opsleuth.formats import FORMATS;"
             "print(len(FORMATS[sys.argv[1]].names))")
    try:
        p = subprocess.run([sys.executable, "-X", "utf8", "-c", probe, "5.1"],
                           cwd=str(cwd), capture_output=True, text=True, errors="replace",
                           timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return 0
    txt = (p.stdout or "").strip()
    return int(txt) if txt.isdigit() and p.returncode == 0 else 0


def batch_inputs(src: pathlib.Path) -> list[pathlib.Path]:
    """同一個資料夾裡要一起解的檔案（含 src 自己）。

    整張替換表要由「同一批用同一張表的檔案」推得出來，這是上面那段實測的唯一來源；單檔推出的
    表有 3 欄是錯的（8 號 MUL→UNM、22 號 DIV→SUB、53 號 UNM→NOT），另有 11 欄根本推不出，
    所以這裡主動把同目錄的位元組碼收進來，而不是只吃使用者點名那一只。
    """
    folder = src.parent
    picked, total = [src], src.stat().st_size
    for p in sorted(folder.iterdir()):
        if len(picked) >= BATCH_FILES or not p.is_file():
            continue
        if p.resolve() == src.resolve():
            continue
        try:
            size = p.stat().st_size
        except OSError:
            continue
        if not size or size > BATCH_BYTES or total + size > BATCH_BYTES:
            continue
        if p.suffix.lower() not in (".lua", ".luac", ".ljbc", ".lyb", ".bc", ".bytes"):
            continue
        picked.append(p)
        total += size
    return picked


def is_bijective(ops: list[dict]) -> bool:
    names = [o.get("op") for o in ops if o.get("op")]
    games = [o.get("game") for o in ops]
    return len(names) == len(set(names)) == len(games) == len(set(games)) and bool(names)


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return refuse("用法：python tools/opsleuth_repair.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not (UP / "opsleuth" / "cli.py").is_file():
        return refuse(f"這棵樹沒有 upstream opsleuth（期望在 {UP.relative_to(ROOT)}）")
    if not src.is_file():
        return refuse(f"找不到輸入：{src.name}")

    rc, detect = upstream(["detect", str(src)], UP)
    line = (detect.strip().splitlines() or [""])[0]
    if rc != 0 or not line:
        return refuse(f"上游讀不到這一份（結束碼 {rc}）：{line[-120:]}")
    shape = line.rsplit(": ", 1)[-1]          # 上游把路徑排在前面，這一段才是判定本身
    if not re.search(r"\bLua 5\.1\b", shape):
        return refuse(f"這一份的檔頭是「{shape.split(',')[0]}」；LuaJIT 那一側 2026-11-04 實測 "
                      f"62/85 欄、5 欄接錯、7 支只有 1 支修回與 stock 相同，所以刻意不修")
    note(f"detect：{shape}")

    total = stock_opcode_count(UP)
    batch = batch_inputs(src)
    work = pathlib.Path(tempfile.mkdtemp(prefix="opsleuth_"))
    report = {"input": src.name, "input_bytes": src.stat().st_size,
              "input_sha256_12": sha(src.read_bytes()), "batch_files": len(batch),
              "upstream": {"repo": "zzoraemon043/opsleuth",
                           "commit": "b37f39c0c576a1210a310a36a45fa20e5c06b6f5",
                           "licence": "MIT"}}
    try:
        mapp = work / "map.json"
        rc, solve = upstream(["solve"] + [str(p) for p in batch] + ["-o", str(mapp)], UP)
        head = (solve.strip().splitlines() or [""])[0]
        note(f"solve（{len(batch)} 支一起）：{head}")
        if rc != 0 or not mapp.is_file():
            return refuse(f"上游推不出一致的替換表（結束碼 {rc}）")
        data = json.loads(mapp.read_text(encoding="utf-8"))
        ops = data.get("ops") or []
        report["map"] = {"lua": data.get("lua"), "files": data.get("files"),
                         "columns": len(ops), "ambiguous": data.get("ambiguous"),
                         "by_score": sum(1 for o in ops if o.get("method") == "score"),
                         "by_constraint": sum(1 for o in ops if o.get("method") == "constraint"),
                         "given": sum(1 for o in ops if o.get("method") not in
                                      ("score", "constraint"))}
        if not is_bijective(ops):
            return refuse("推出來的表不是雙射（兩個編號對應同一個指令）")
        note("推導：%d 欄（%d 欄靠約束、%d 欄靠評分、%d 欄外部供給），上游自報含糊 %d 欄"
             % (len(ops), report["map"]["by_constraint"], report["map"]["by_score"],
                report["map"]["given"], len(data.get("ambiguous") or [])))
        if total and len(ops) < total:
            return refuse(f"這張表不完整（這批 {len(batch)} 支只推出 {len(ops)}/{total} 欄）："
                          f"實測同一批語料逐尺寸：1 支推 27 欄（24 對）、2 支 32（29 對）、"
                          f"3 到 6 支都停在 37（36 對、53 號被推成 NOT）、7 支才 38/38 全對；"
                          f"而錯的表修出來的檔案照樣過 verify、照樣被讀者解成通順的文字 —— "
                          f"請把同一張表用到的檔案放進同一個資料夾再交")

        fixed = work / "fixed"
        rc, apply_ = upstream(["apply"] + [str(p) for p in batch] + ["--map", str(mapp),
                                                                    "-o", str(fixed)], UP)
        if rc != 0:
            return refuse(f"套表時有作業碼推不出（結束碼 {rc}）："
                          + ((apply_.strip().splitlines() or [""])[-1])[:120])
        rep = fixed / src.name
        if not rep.is_file():
            return refuse(f"上游沒有交回 {src.name} 的修好版本")
        repaired = rep.read_bytes()
        if repaired == src.read_bytes():
            return refuse("修好後與原檔逐位元組相同：這一份本來就是標準作業碼表，不需要動它", 3)

        rc, verify = upstream(["verify", str(rep)], UP)
        vline = " / ".join(l.strip() for l in verify.strip().splitlines() if l.strip())
        note(f"verify：{vline[:160]}")
        if rc != 0:
            return refuse(f"修好的檔案未通過上游自己的結構檢查（結束碼 {rc}）")
        # 這一道要講清楚它證明了什麼、沒證明什麼（蘇格拉底審查者 Q8）：齊全＋雙射＋套得回去＋過
        # 上游的結構檢查，全都是「自洽」；這棵樹沒有任何獨立管道能證明這張表對得上原作者的編號。
        # 實測反例就在同一份報告裡：LuaJIT 那一側 62/85 欄、5 欄接到別的指令，verify 仍報 7/7 通過。
        report["not_proven"] = ("沒有獨立正確性比對：這層只證明表齊全、雙射、套得回去、過上游 verify；"
                                "靠評分推的那 %d 欄可能接到別的指令，而那種表照樣能過上面每一關。"
                                % report["map"]["by_score"])
        note(report["not_proven"])

        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(repaired)
        report["written"] = {"name": out.name, "bytes": len(repaired),
                             "sha256_12": sha(repaired),
                             "header": (verify.strip().splitlines() or [""])[0][:160]}
        note(f"已交回修好的標準位元組碼：{out.name} {len(repaired):,} B（sha {sha(repaired)}），"
             f"交給同一次的讀者反編譯；它自己沒有增加任何語句")
        return 0
    finally:
        try:
            side = out.with_suffix(".opsleuth.json")
            side.write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n",
                            encoding="utf-8")
        except OSError:
            pass
        subprocess.run([sys.executable, "-c",
                        "import shutil,sys; shutil.rmtree(sys.argv[1], ignore_errors=True)",
                        str(work)], timeout=60)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

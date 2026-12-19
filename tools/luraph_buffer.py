# -*- coding: utf-8 -*-
"""Luraph buffer-v1 / WeAreDevs 靜態還原器（我們這一側的薄外層，純標準函式庫）。

上游是 decompiler-tools/2-deobfuscators/LuraphBufferDeobfuscator/ 裡的
tonybolivar/luraph-deobfuscator-updated v0.2.0（MIT，commit 150772ed…，
出處與逐位元組宣告見該夾 SOURCE.txt）。它是**純靜態**工具：把 Luraph 指紋
buffer-v1 VM 的位元組當資料解，提回常數、函式與控制流；README 提到的
Discord webhook 是它分析的惡意程式在做的事，**工具本身不上網、不在 Lua
執行環境裡跑使用者的輸入**。唯一的 subprocess 是本機 `java -jar unluac.jar`
把提升出來的 Lua 5.1 位元組碼轉成原始碼。

它做的事：呼叫上游 CLI `--emit luau`，把交回的原始碼寫進目的地檔，前面加
一段誠實的狀態頭。上游只支援「一個指紋過的 buffer VM 與一個 WeAreDevs 家族」，
對任意檔沒有等價性證明（alpha release，原變數名／註解不可得），所以交付一律
封頂 PARTIALLY_RESOLVED，與本樹其他 unproven lift 同一待遇，永不蓋 FULLY_RESOLVED。

不交檔的情形（都留非零結束碼、不寫半份檔案、不動使用者的原件）：
  * 找不到上游 CLI／不是可支援的平台（1）；
  * 輸入與輸出是同一路徑（1，never overwrite）；
  * 上游 rc!=0（格式不認、需要 Java 卻沒有等，3）；
  * 上游交回空白檔（3，避免「rc=0 卻沒還原」）；
  * 逾時 600 秒（2）。

Java 解析順序：DEOB_JAVA_EXE 環境變數 → PATH 上的 java → scratch 的可攜 JRE
（由 deob_paths 推導，不寫死個人路徑）。找不到 Java 時不交檔，明確講原因。

用法：python tools/luraph_buffer.py <輸入> <主管線替這一步保留的輸出檔路徑>
"""
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuraphBufferDeobfuscator"
PKG = UP / "_upstream"
DEPS = UP / "_deps"
VENDOR = PKG / "luraph_deobfuscator" / "vendor" / "unluac.jar"
PY = sys.executable

HEADER_C = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
HEADER_C += "-- 提升來源: luraph_buffer (tonybolivar/luraph-deobfuscator-updated, 靜態 buffer-v1 VM)\n"
HEADER_C += "-- 這一步靜態提升了 Luraph / WeAreDevs 的位元組，但沒有等價性證明：以下文字不是「您的整個程式已完整回來」的宣告。\n"
HEADER_E = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
HEADER_E += "-- lift source: luraph_buffer (tonybolivar/luraph-deobfuscator-updated, static buffer-v1 VM)\n"
HEADER_E += "-- no equivalence proof: the text below is a reconstruction, not a claim that your whole program came back.\n"


def fail(msg: str, code: int = 1) -> int:
    print(f"[luraph_buffer] {msg}")
    return code


def find_java() -> str | None:
    """回傳 java 執行檔絕對路徑；刻意不碰系統 PATH。"""
    env_java = os.environ.get("DEOB_JAVA_EXE", "")
    if env_java and pathlib.Path(env_java).is_file():
        return str(pathlib.Path(env_java).resolve())
    from shutil import which
    j = which("java")
    if j:
        return str(pathlib.Path(j).resolve())
    # 由 deob_paths 找 scratch 底下的可攜 JRE，不寫死個人路徑。
    try:
        paths_file = os.environ.get("DEOB_PATHS_FILE", "")
        if not paths_file:
            for root in (pathlib.Path.home() / "OneDrive" / "Desktop", pathlib.Path.home() / "Desktop"):
                if root.is_dir():
                    for m in sorted(root.glob("*/workspace/deob_paths.py")):
                        paths_file = str(m)
                        break
                if paths_file:
                    break
        if paths_file and pathlib.Path(paths_file).is_file():
            import importlib.util
            spec = importlib.util.spec_from_file_location("dc_paths", paths_file)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            scratch = pathlib.Path(mod.scratch())
            for exe in sorted(scratch.glob("_portable_java/*/bin/java.exe")):
                if exe.is_file():
                    return str(exe.resolve())
    except Exception:
        pass
    return None


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/luraph_buffer.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if os.path.abspath(str(src)) == os.path.abspath(str(out)):
        return fail("輸入與輸出是同一路徑，拒絕覆蓋使用者原件")
    if not (PKG / "luraph_deobfuscator" / "__init__.py").is_file() or not VENDOR.is_file():
        return fail(f"這棵樹沒有上游套件（{UP.name}）-> 不交檔")

    java = find_java()
    if not java:
        return fail("找不到 Java（上游要把提升的 bytecode 轉成 source）-> 不交檔")

    eng = os.environ.get("DEOB_LANG", "zh").lower()
    header = HEADER_E if eng.startswith("en") else HEADER_C
    env = dict(os.environ)
    # 只把 vendored 上游與 _deps 放在這一次行程的 PYTHONPATH 前面，不裝任何東西。
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = os.pathsep.join([str(PKG), str(DEPS)] + ([existing] if existing else []))

    # 上游接受兩種輸入：完整的 Luraph 殼檔（有 ASCII85/lzma long-string，auto 偵測）
    # 與**裸的 buffer-v1 payload**（要 --raw-payload）。前 4096 B 有沒有 Lua long-string
    # 只是排序依據，不是判準：兩條路徑都試，第一條成功就不再跑第二條；兩條都失敗才不交檔。
    # （p718 三方互審 S4/S5：單一 heuristic 猜錯時沒有備援，且與上游的 `[=*\[LPH`
    #   判準不一致；長前導或內含 `[[` 的二進位都可能讓原本的單路版本誤判。）
    head = src.read_bytes()[:4096]
    is_wrapped = b"[[" in head or b"[=" in head
    with tempfile.TemporaryDirectory(prefix="luraph_buffer_") as td:
        tmpout = pathlib.Path(td) / (src.stem + ".recovered.luau")
        base = [PY, "-m", "luraph_deobfuscator", str(src.resolve()),
                "--emit", "luau", "--java", java, "-o", str(tmpout), "--force"]
        raw = base + ["--raw-payload", "--format", "luraph"]
        attempts = [base, raw] if is_wrapped else [raw, base]
        proc = None
        for cmd in attempts:
            try:
                proc = subprocess.run(cmd, capture_output=True, timeout=600, env=env, cwd=str(UP))
            except subprocess.TimeoutExpired:
                return fail("luraph_buffer 還原逾時（600s）-> 不交檔", 2)
            except OSError as e:
                return fail(f"無法執行上游 CLI：{e}")
            if proc.returncode == 0:
                break
        if proc is None or proc.returncode != 0:
            tail = (proc.stderr or proc.stdout).decode("utf-8", "replace")[-300:].replace("\n", " ") if proc else ""
            return fail(f"上游拒收這份輸入（rc={proc.returncode if proc else '?'}）：{tail} -> 不交檔", 3)
        if not tmpout.is_file() or tmpout.stat().st_size == 0:
            return fail("上游沒有產出內容 -> 不交檔（拒絕空交付）", 3)
        text = tmpout.read_text(encoding="utf-8", errors="replace")
        if not text.strip():
            return fail("上游交回空白檔 -> 不交檔", 3)

    # p718 三方互審 U8：先寫同目錄暫存檔再 os.replace，成功的交付要嘛完整、要嘛不存在；
    # 中斷不會留下半份，也不會把上一輪同名交付截斷。暫存檔不論成敗都收掉。
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=out.name + ".", suffix=".tmp", dir=str(out.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(header + text)
        os.replace(tmp_name, out)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    print(f"[luraph_buffer] 還原完成：{src.name} -> {out.name}（{out.stat().st_size} B，封頂部分還原）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

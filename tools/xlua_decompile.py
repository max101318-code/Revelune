# -*- coding: utf-8 -*-
"""xLua 框幀還原器（我們這一側的外層，純標準函式庫；上游是 decompiler-tools 裡的
GabHST/xlua-decompiler，釘選 commit dde4a9a6，MIT，出處與逐位元組宣告在該目錄 SOURCE.txt）。

它做的事只有一件、而且講得清楚：Tencent xLua 的熱更新位元組碼用自訂框幀（檔頭是
`?@<路徑>.lua` + \\x80\\x80\\x00，根原型體直接從 nupval+maxstacksize 開始），標準讀者一律
拒收。上游的 convert 把框幀改寫回標準 Lua 5.4，再由**本樹隨附的** unluac v1.2.3.569
（--typemap 用上游自附的 xlua_typemap.txt）反編譯成源碼。**它不執行輸入、不上網**，
convert 是純 Python、unluac 是靜態反編譯器，所以 --static-only／PUBLIC_MODE 下照樣可用。
交檔時另把改寫後的標準 5.4 位元組碼寫在 <輸出>.ref.luac，給主管線的常數覆蓋閘門當參照。

2026-11-18 實測（scratch/p693_xlua_works.log）：4 支自產真值（本機 Lua 5.4.6 luac 編譯
已知源碼、套用 xLua 框幀差異）走 convert+unluac 之後，lua5.4.exe 執行 stdout 與原源碼
4/4 逐位元組相同；負向對照 4/4：raw xLua 直接餵 unluac 一律 rc=1
「The input file does not have the signature of a valid Lua file」。
**真值是自產的**（上游隨附測試全是合成框幀＋mock，沒有真實 xLua 樣本），所以這證明的是
框幀往返，不是對每一個真實 xLua 變體的覆蓋。

一個量出來的上游文件缺陷（attempt1 log 留證）：上游 README 的「Standard Lua 5.4」常數
類型欄寫反了 —— 官方 lua-5.4.6 lobject.h:323-324 是 LUA_VNUMINT=0x03／LUA_VNUMFLT=0x13，
而上游自附 typemap（.type 3 integer／.type 19 float）其實就是官方標準映射。照 README
宣稱的方向去交換常數標籤，float 3.5 會被讀成整數 4615063718147915776（實測）。本外層
**不做任何常數標籤交換**，只動框幀；typemap 原樣使用。

不交檔的情形（都留非零結束碼，不寫半份檔案）：
  * 輸入不是 xLua 框幀（結尾碼 3，與 opsleuth 的「不是我的形狀」同義）；
  * convert 拒收（截斷／缺 marker／plain-text）；
  * 這棵樹沒有 unluac.jar 或 java（結尾碼 1，--tools 會說明缺什麼）；
  * unluac 非零結束或交回空白。

用法：python tools/xlua_decompile.py <輸入檔案> <主管線替這一步保留的輸出檔路徑>
"""
import os
import pathlib
import shutil
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
UP = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "xlua-decompiler"
JAR = ROOT / "decompiler-tools" / "_downloaded" / "unluac" / "unluac.jar"
TYPEMAP = UP / "xlua_typemap.txt"


def fail(msg: str) -> int:
    print(f"[xlua_dec] {msg}")
    return 1


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/xlua_decompile.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")
    if not (UP / "xlua_decompiler" / "converter.py").is_file():
        return fail(f"這棵樹沒有上游 xlua-decompiler（{UP}）")
    # 上游是隨附交付的原始碼目錄：在行程內 import 它預設會把 __pycache__ 寫進那個目錄，
    # 等於每次跑一次就在交付樹裡長出一批不是交付內容的 .pyc。關掉位元組碼快取再 import。
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(UP))
    from xlua_decompiler.converter import ConversionError, convert, is_xlua_bytecode
    from xlua_decompiler.decompiler import decompile_file

    data = src.read_bytes()
    if not is_xlua_bytecode(data):
        print("[xlua_dec] 這不是 xLua 框幀（檔頭不是 ?@…\\x80\\x80\\x00）-> 不交檔")
        return 3
    jar = pathlib.Path(os.environ.get("UNLUAC_JAR") or JAR)
    java = shutil.which("java")
    if not jar.is_file():
        return fail(f"沒有 unluac.jar（{jar}；--provision unluac 或設 UNLUAC_JAR）-> 不交檔")
    if not java:
        return fail("PATH 上沒有 java -> 不交檔")
    if not TYPEMAP.is_file():
        return fail(f"沒有上游 typemap（{TYPEMAP}）-> 不交檔")
    try:
        conv = convert(data)
    except ConversionError as e:
        return fail(f"上游 convert 拒收：{e} -> 不交檔")

    import tempfile
    with tempfile.TemporaryDirectory(prefix="xlua_dec_") as td:
        cf = pathlib.Path(td) / "converted.luac"
        cf.write_bytes(conv)
        tmp_out = pathlib.Path(td) / "decompiled.lua"
        res = decompile_file(cf, tmp_out, jar, typemap=TYPEMAP, java_bin=java, timeout=540)
        if not res.ok:
            return fail(f"unluac 反編譯失敗：{res.error} -> 不交檔")
        text = tmp_out.read_bytes()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(text)
    # 框幀改寫後的標準 Lua 5.4 位元組碼留在輸出旁（<輸出>.ref.luac）：這是這一步實際反編譯的
    # 那一份，主管線的常數覆蓋閘門拿它當參照。今天 5.4 還在建模範圍外，所以閘門會照實說
    # 「無法驗證」；留這份參照是為了日後 5.4 解析器進場時，同一個閘門直接量得到。
    pathlib.Path(str(out) + ".ref.luac").write_bytes(conv)
    print(f"[xlua_dec] xLua 框幀 -> 標準 Lua 5.4 -> unluac v1.2.3.569 反編譯: "
          f"輸入 {len(data)} B, 交付 {len(text)} B; 不執行輸入、全程離線")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
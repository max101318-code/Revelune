# -*- coding: utf-8 -*-
"""luad 結構檢視器（我們這一側的外層，純標準函式庫；上游是 decompiler-tools 裡的 luad.exe）。

它做的事只有一件、而且講得清楚：把一份 Lua 位元組碼的**結構**讀出來 —— 辨到的方言、檔頭宣告的
整數／字長、原型體的指令數／常數數／上值數／子原型數，以及上游自己給的判定 —— 寫成一份 JSON。
**它不去虛擬化、不把任何東西反編譯成原始碼、也不執行輸入**，所以它永遠不參與交付的排名，
使用者要它得用 `--order luad_inspect,...` 自己點名（理由就在這一段）。

為什麼值得進樹：實測同一支 1,602,043 B 的 5.1 位元組碼，四台讀者合計 181 秒
（scratch/p687_wait_profile.log），這一只要 0.46 秒就講得出「這是 lua5.1、原型體幾條指令、
常數幾個、上游判成 valid-for-parser」。結構這一格是這棵樹之前沒有任何一台工具交過的。

不交檔的兩種情形（都留非零結束碼，不寫半份檔案）：
  * luad 自己說認不出這份檔案（不是已知方言的檔頭）；
  * luad 交回的不是它可以解析的 JSON。

用法：python tools/luad_inspect.py <輸入檔案> <主管線替這一步保留的輸出檔路徑>
報告寫在同樣的位置、副檔名換成 .json。
"""
import json
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
LUAD = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luad" / "bin" / (
    "luad.exe" if sys.platform == "win32" else "luad")


def fail(msg: str) -> int:
    print(f"[luad_inspect] {msg}")
    return 1


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        return fail("用法：python tools/luad_inspect.py <輸入> <輸出>")
    src, out = pathlib.Path(argv[1]), pathlib.Path(argv[2])
    if not LUAD.is_file():
        return fail(f"這棵樹沒有 {LUAD.name}（它在 decompiler-tools/1-bytecode-decompilers/luad/bin/）")
    if not src.is_file():
        return fail(f"找不到輸入：{src.name}")

    try:
        p = subprocess.run([str(LUAD), "inspect", str(src), "-f", "json"],
                           capture_output=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as e:
        return fail(f"呼叫上游失敗：{e}")
    raw = (p.stdout or b"").decode("utf-8", "replace").strip()
    if p.returncode != 0 or not raw.startswith("{"):
        why = (p.stderr or p.stdout or b"").decode("utf-8", "replace").strip().splitlines()
        return fail(f"上游認不出這一份（結束碼 {p.returncode}）："
                    + (why[-1][:120] if why else "無訊息") + " -> 不交檔")
    try:
        data = json.loads(raw)
    except ValueError as e:
        return fail(f"上游交回的不是可解析的 JSON（{e}）-> 不交檔")

    d = data.get("data") or {}
    proto = d.get("main_proto") or {}

    def n(x):
        return len(x) if isinstance(x, list) else x

    report = {
        "tool": "luad inspect",
        "upstream_version": data.get("tool_version"),
        "input": {"bytes": src.stat().st_size, "sha256": (d.get("sha256") or "")},
        "dialect": d.get("dialect"),
        "layout": (d.get("interpretation") or {}).get("validated_layout"),
        "detection_evidence": (d.get("interpretation") or {}).get("detection_evidence"),
        "header": d.get("header"),
        "verdict": d.get("verdict"),
        "main_proto": {"instructions": n(proto.get("instructions")),
                       "constants": n(proto.get("constants")),
                       "upvalues": n(proto.get("upvalues")),
                       "protos": n(proto.get("protos")),
                       "maxstacksize": proto.get("maxstacksize"),
                       "numparams": proto.get("numparams"),
                       "is_vararg": proto.get("is_vararg")},
        "diagnostics": n(data.get("diagnostics")),
        "this file is a STRUCTURE report": "它不是反編譯出來的原始碼，也沒有執行輸入",
    }
    dest = out.with_suffix(".json")
    dest.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"       [luad] 結構判定 {report['verdict']}／方言 {report['dialect']}／"
          f"主原型 {report['main_proto']['instructions']} 條指令、"
          f"{report['main_proto']['constants']} 個常數、"
          f"{report['main_proto']['protos']} 個子原型（報表：{dest.name}，"
          f"{dest.stat().st_size:,} B；這一份只講結構，不交原始碼）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

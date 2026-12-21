# -*- coding: utf-8 -*-
r"""tools/cipher_family_probe.py — 靜態「解碼家族指紋」探針（p739 解碼表）。

動機（使用者 2026-12-21）：「多找一些解碼表，不然有些變種沒見過很難處理」。
混淆殼在解密常數時會留下**運算形狀**：用哪些位運算、位元組讀寫、buffer API、
常數形態。本工具把從真實語料量出來的形狀登記成一張**解碼家族表**，
讀入一個混淆檔就抽它自己的指紋、跟表比對，報告最像哪個家族、命中了哪些印記、
以及沒見過的印記有多少。這是派工前的「認殼」輔助，不是還原原始碼。

它證明什麼（範圍很窄，別擴大）：
  * 只統計文字裡**語言 Token 出現次數**（bit32.bxor / string.char / buffer.read 等），
    不執行輸入、不 loadstring、不上網、不改寫輸入檔。
  * 家族表是**從本樹真實語料量出來的經驗表**，不是萬用真理；命中只表示
    「指紋像這個家族」，不表示解碼一定成功，也不宣稱完整還原。
  * 遇到表裡沒有見過的印記組合時如實回 `unrecognized` + 未匹配印記清單，
    絕不在沒有證據時硬套一個家族名。

fail-closed：
  * 輸入不存在／不是 UTF-8 文字／報告路徑等於輸入／報告寫入失敗 → 非零結束、不交檔。
  * 指紋全是 0（普通明文）→ verdict=CLEAN_NO_CIPHER，不硬套家族。

用法：
  python tools/cipher_family_probe.py <輸入.lua> [--json <報告.json>] [--text]
  python tools/cipher_family_probe.py --self-test
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TOOL_VERSION = "1.0"

HONESTY = (
    "本工具只比對解密器留下的運算形狀（位運算/位元組/buffer 等 Token 出現次數），"
    "不執行輸入、不還原常數、不宣稱完整還原。家族表是從本樹真實語料量出的經驗表，"
    "命中只表示指紋像該家族；沒見過的組合如實回 unrecognized，不硬套家族名。"
)

# 印記 = 一組有界正則。全部只掃文字，不執行；每個 pattern 有上界避免 ReDoS。
MARKS: dict[str, str] = {
    "bxor": r"bit32\.bxor",
    "band": r"bit32\.band",
    "bnot": r"bit32\.bnot",
    "byte": r"string\.byte",
    "char": r"string\.char",
    "format_hex": r"string\.format\(\s*[\"']%0?2x",
    "buffer_read": r"buffer\.read[a-z0-9]*",
    "buffer_write": r"buffer\.write[a-z0-9]*",
    "base64": r"(?:base64|b64|afenC|deserialize)",
    "lz4": r"(?:lz4|decompress|inflate)",
    "hex_const": r"0[xX][0-9a-fA-F]{4,}",
    "mod256": r"%\s*256\b",
    "shl": r"bit32\.lshift",
    "shr": r"bit32\.rshift",
}

# 解碼家族表：每個家族一組「應該出現」與「不該出現」的印記，
# 以及從真實語料量得的判讀門檻。這是經驗表，不是證明。
FAMILIES: list[dict] = [
    {
        "name": "luraph_v15_buffer_vm",
        "present": ["bxor", "buffer_read", "band"],
        "absent": [],
        "evidence": "sample/5ae248d6527b5c01.lua (170,950 B): bxor×1 band×1 byte×1 char×1 buffer.read×8",
        "note": "v15 VM 用 buffer.read* 讀加密位元組、bit32.band/bxor 解碼；常數多為十進位。",
    },
    {
        "name": "moonveil_14x",
        "present": ["bxor", "char", "byte"],
        "absent": ["buffer_read"],
        "evidence": "MoonVeilDeobfuscator/samples/raw-3.txt (93,317 B): bxor×1 byte×1 char×2 buffer.read×0",
        "note": "MoonVeil 1.4.x 用 string.char/byte + bit32.bxor，不用 buffer API。",
    },
    {
        "name": "obscura_pool",
        "present": ["bxor", "base64", "byte"],
        "absent": ["buffer_read"],
        "evidence": "obscura_L3 (5,414 B): base64 字母表 + xor 掩碼，純 string 運算。",
        "note": "Obscura 把密文放 base64 字串池，解密器是純算術（p738 obscura_lift）。",
    },
    {
        "name": "ironbrew2_bytecode",
        "present": ["char", "byte", "hex_const"],
        "absent": ["buffer_read"],
        "evidence": "9eccab 與 ironbrew2 語料: 大量 0xNNNN 常數 + string.char/byte。",
        "note": "IronBrew2 系列用十六進位常數表 + 字串 byte/char 組合。",
    },
]


def fingerprint(text: str) -> dict[str, int]:
    """只統計文字 Token 出現次數；不執行輸入。"""
    out: dict[str, int] = {}
    for name, pat in MARKS.items():
        out[name] = len(re.findall(pat, text))
    return out


def scan(text: str) -> dict:
    """抽指紋、比對家族表，回 JSON-serializable 報告。"""
    fp = fingerprint(text)
    matches = []
    for fam in FAMILIES:
        present_ok = all(fp.get(m, 0) > 0 for m in fam["present"])
        absent_ok = all(fp.get(m, 0) == 0 for m in fam["absent"])
        if present_ok and absent_ok:
            hits = [m for m in fam["present"] if fp.get(m, 0) > 0]
            matches.append({
                "family": fam["name"],
                "matched_marks": hits,
                "evidence": fam["evidence"],
                "note": fam["note"],
            })

    # 出現過但不屬於任何命中家族的印記；以及表裡完全沒登記的印記（這裡為空，
    # 因為 MARKS 與 FAMILIES 同源）。「沒見過」= 有指紋但該印記不在任何家族的 present。
    used = {m for mt in matches for m in mt["matched_marks"]}
    seen_marks = {m for m, n in fp.items() if n > 0}
    unmatched = sorted(seen_marks - used)

    if matches:
        # 命中多個家族時如實全列，不擅自選一個；primary 取匹配印記最多的，
        # 並在 verdict 標記為 ambiguous。
        matches.sort(key=lambda m: len(m["matched_marks"]), reverse=True)
        verdict = "FAMILY_MATCH" if len(matches) == 1 else "AMBIGUOUS_FAMILY"
    elif seen_marks:
        verdict = "UNRECOGNIZED_CIPHER"
    else:
        verdict = "CLEAN_NO_CIPHER"

    return {
        "tool": "cipher_family_probe",
        "tool_version": TOOL_VERSION,
        "verdict": verdict,
        "primary_family": matches[0]["family"] if matches else None,
        "matches": matches,
        "fingerprint": fp,
        "unmatched_marks": unmatched,
        "honesty": HONESTY,
    }


def render_text(r: dict) -> str:
    lines = [f"[cipher_family_probe] {r['verdict']}"]
    if r["primary_family"]:
        lines.append(f"  最像家族: {r['primary_family']}")
    for m in r["matches"]:
        lines.append(f"  - {m['family']}: 命中 {', '.join(m['matched_marks'])}")
        lines.append(f"      證據: {m['evidence']}")
    if r["unmatched_marks"]:
        lines.append(f"  沒被任何家族收錄的印記: {', '.join(r['unmatched_marks'])}")
    lines.append(f"  ({r['honesty']})")
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "--self-test":
        return self_test()
    if len(argv) < 2:
        print("[cipher_family_probe] 用法：python tools/cipher_family_probe.py <輸入.lua> "
              "[--json <報告.json>] [--text]", file=sys.stderr)
        return 2
    src = Path(argv[1])
    if not src.is_file():
        print(f"[cipher_family_probe] 找不到輸入檔: {src}", file=sys.stderr)
        return 2
    try:
        text = src.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        print("[cipher_family_probe] 輸入不是 UTF-8 文字，不處理", file=sys.stderr)
        return 2

    report = scan(text)

    out_path = None
    if "--json" in argv:
        i = argv.index("--json")
        if i + 1 >= len(argv):
            print("[cipher_family_probe] --json 需要路徑", file=sys.stderr)
            return 2
        out_path = Path(argv[i + 1])
        if out_path.resolve() == src.resolve():
            print("[cipher_family_probe] 拒絕覆蓋輸入檔", file=sys.stderr)
            return 2
    if "--text" in argv or out_path is None:
        print(render_text(report))
    if out_path is not None:
        try:
            out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as e:
            print(f"[cipher_family_probe] 報告寫入失敗: {e}", file=sys.stderr)
            return 2
    return 0


def self_test() -> int:
    cases = [
        ("clean", "local x = 1\nprint(x)\n", "CLEAN_NO_CIPHER"),
        ("luraph-like", "local a=bit32.band(x,255) local b=bit32.bxor(a,k) "
                        "local c=buffer.readu8(buf,3)\n", "FAMILY_MATCH"),
        ("moonveil-like", "local s=string.char(string.byte(x,1)) "
                          "local y=bit32.bxor(s,k)\n", "FAMILY_MATCH"),
        ("unknown-cipher", "local z = bit32.lshift(x,0) % 256\n", "UNRECOGNIZED_CIPHER"),
    ]
    ok = 0
    for name, text, want in cases:
        r = scan(text)
        status = "ok" if r["verdict"] == want else "FAIL"
        if status == "ok":
            ok += 1
        print(f"  {status:4s} {name}: {r['verdict']} (want {want})")
    print(f"# {ok}/{len(cases)} passed")
    return 0 if ok == len(cases) else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

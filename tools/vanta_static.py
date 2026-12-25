#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""vanta_static.py — Vanta 載荷純靜態解碼器（clean-room 獨立實作，純標準函式庫）。

動機：把公開可見的 Vanta 靜態解碼「方法」吸收後自行重寫，不逐位元組複製任何
無授權原始碼；字母表與位元組配置屬於資料格式本身（非創意表達），必須逐字相符
才能解碼，其餘實作、命名、護欄、報告格式皆為本專案自撰。

管線（全程把輸入當位元組／文字資料讀，從不執行受保護腳本、不上網）：
  1. 抽出 [0x1]="..." 到 [0x18]="..." 共 24 段並依索引順序接合成編碼串；
  2. 自訂 85 字元字母表做 base85 解碼（每 5 字元 → 4 位元組，big-endian）；
  3. 讀 4 路規範 Huffman 串流（tags / literals / lengths / distances），
     每路含 output_count、256 個碼長、payload_size、MSB-first 位元流；
  4. LZ77 展開（tag 0 = 字面值，1..4 = 距離歷史，5 = 顯式 2 位元組距離；
     配對長度 = lengths[i] + 4）。

安全定位（fail-closed，與本專案三態紅線一致）：
  * 靜態、不執行輸入，但對還原出的位元組沒有等價性證明；輸出是「靜態載荷候選」
    而非「您的整個程式已完整回來」的宣告。交付一律封頂
    PARTIALLY_RESOLVED / unproven_lift，永不蓋 FULLY_RESOLVED，
    不碰 FULL/PARTIAL/UNRESOLVED 三態（只由 parser/equivcheck 決定）。
  * 不進任何自動棒次列、detect 留空、不在 --static-only，只能由使用者
    手動點名 `--order vanta_static,...` 或獨立呼叫本工具。
  * 所有尺寸／索引／碼長／反向參考都有上限與邊界_check，任一不成立即非零結束、
    不寫半份檔案、不改使用者的原件。

用法：python tools/vanta_static.py <輸入> <輸出>[.bin]
  * 輸入：含 24 段 [0xN]="..." 的 Vanta 殼文字檔；
  * 輸出：解碼出的原始位元組（寫二進位，不偽稱 Lua 原始碼）；
  * 另寫 <輸出>.vanta-report.json 記載封頂判詞與統計。
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

# 資料格式常數：85 字元字母表（格式本身，非自行可改的實作細節）。
VA85 = "4(o80RFLX9KdtZ>s^=z<e:yD$A1x&*O.-V3SJuWr)hbNc7p?E[]I!P6wGiQ@/vH}mj5C+q2kMUaYfnT{%glB#"
CHUNK_RE = re.compile(r'\[(0x[0-9a-fA-F]+)\]\s*=\s*"((?:[^"\\]|\\.)*)"')
EXPECTED_CHUNKS = 24
STREAM_COUNT = 4

# 有限的資源上限，避免惡意輸入造成過度配置或 LZ77 指數放大。
MAX_INPUT_BYTES = 8 * 1024 * 1024
MAX_DECODED_BYTES = 16 * 1024 * 1024
MAX_HUFFMAN_BITS = 64
MAX_MATCH_LENGTH = 4096


class VantaStaticError(ValueError):
    """任一格式／安全護欄不成立時拋出，由 main 轉成非零結束碼。"""


def assemble_chunks(text: str) -> str:
    """依 0x1..0x18 索引順序接合 24 段編碼串；索引重複或短缺即 fail-closed。"""
    parts: dict[int, str] = {}
    for key, value in CHUNK_RE.findall(text):
        idx = int(key, 16)
        if idx in parts:
            raise VantaStaticError(f"重複的段落索引: 0x{idx:x}")
        parts[idx] = value
    if sorted(parts) != list(range(1, EXPECTED_CHUNKS + 1)):
        raise VantaStaticError(
            f"預期 {EXPECTED_CHUNKS} 段連續索引 0x1..0x18，實得 {len(parts)} 段"
        )
    return "".join(parts[i] for i in range(1, EXPECTED_CHUNKS + 1))


def decode_va85(stream: str) -> bytes:
    """自訂 base85：5 字元一組，value = Σ char*85^(4-k)，big-endian 輸出 4 位元組。"""
    if len(stream) % 5:
        raise VantaStaticError("base85 編碼串長度不是 5 的倍數")
    idx = {ch: n for n, ch in enumerate(VA85)}
    if len(idx) != 85:
        raise VantaStaticError("字母表不是 85 個不重複字元")
    out = bytearray()
    for pos in range(0, len(stream), 5):
        value = 0
        for ch in stream[pos:pos + 5]:
            digit = idx.get(ch)
            if digit is None:
                raise VantaStaticError(f"base85 出現字母表外字元: {ch!r}")
            value = value * 85 + digit
        out += value.to_bytes(4, "big")
    return bytes(out)


def read_u32(data: bytes, off: int) -> int:
    if off < 0 or off + 4 > len(data):
        raise VantaStaticError(f"u32 讀取越界: off={off}")
    return int.from_bytes(data[off:off + 4], "little")


def build_canon_table(lengths: list[int]) -> dict[tuple[int, int], int]:
    """由 256 個碼長建規範 Huffman 對照表 (碼長, 碼值) → 符號。"""
    if len(lengths) != 256:
        raise VantaStaticError("碼長表不是 256 項")
    symbols = [s for s in range(256) if lengths[s] > 0]
    if not symbols:
        raise VantaStaticError("碼長表全為 0")
    symbols.sort(key=lambda s: (lengths[s], s))
    table: dict[tuple[int, int], int] = {}
    code = 0
    prev = 0
    for i, sym in enumerate(symbols):
        width = lengths[sym]
        if width > MAX_HUFFMAN_BITS:
            raise VantaStaticError(f"Huffman 碼長過大: {width}")
        if i:
            code = (code + 1) << (width - prev)
        table[(width, code)] = sym
        prev = width
    return table


def decode_huffman(data: bytes, off: int, count: int,
                   lengths: list[int], payload_size: int) -> list[int]:
    """MSB-first 逐位元讀碼，湊滿 count 個符號；越界或超流量即 fail-closed。"""
    if count < 0 or payload_size < 0:
        raise VantaStaticError("Huffman 參數為負")
    if off + payload_size > len(data):
        raise VantaStaticError("Huffman 載荷超出資料長度")
    if count == 0:
        return []
    table = build_canon_table(lengths)
    if count > MAX_DECODED_BYTES:
        raise VantaStaticError(f"Huffman 符號數超過上限: {count}")
    out: list[int] = []
    cur = 0
    width = 0
    bits = 0
    cursor = off
    end = off + payload_size
    while len(out) < count:
        if bits == 0:
            if cursor >= end:
                raise VantaStaticError("Huffman 位元流提前結束")
            byte = data[cursor]
            cursor += 1
            bits = 8
        bits -= 1
        cur = (cur << 1) | ((byte >> bits) & 1)
        width += 1
        if width > MAX_HUFFMAN_BITS:
            raise VantaStaticError("Huffman 位元對齊失敗（碼長超上限）")
        sym = table.get((width, cur))
        if sym is not None:
            out.append(sym)
            cur = 0
            width = 0
    return out


def decode_streams(data: bytes) -> list[list[int]]:
    """跳過前 4 位元組檔頭，依序解出 4 路串流。"""
    if len(data) < 4:
        raise VantaStaticError("解碼後的資料短於 4 位元組檔頭")
    cursor = 4
    streams: list[list[int]] = []
    for _ in range(STREAM_COUNT):
        count = read_u32(data, cursor)
        cursor += 4
        if cursor + 256 > len(data):
            raise VantaStaticError("碼長表超出資料長度")
        lengths = list(data[cursor:cursor + 256])
        cursor += 256
        payload_size = read_u32(data, cursor)
        cursor += 4
        streams.append(decode_huffman(data, cursor, count, lengths, payload_size))
        cursor += payload_size
    return streams


def lz77_inflate(streams: list[list[int]]) -> bytes:
    """以 tag 串流驅動字面值與反向參考展開，逐筆檢查邊界與輸出上限。"""
    if len(streams) != STREAM_COUNT:
        raise VantaStaticError("需要恰好 4 路串流")
    tags, literals, lengths, distances = streams
    out = bytearray()
    history = [0, 0, 0, 0]
    li = ldi = di = 0
    for tag in tags:
        if tag == 0:
            if li >= len(literals):
                raise VantaStaticError("字面值串流耗盡")
            out.append(literals[li])
            li += 1
            continue
        if ldi >= len(lengths):
            raise VantaStaticError("配對長度串流耗盡")
        match_len = lengths[ldi] + 4
        ldi += 1
        if match_len > MAX_MATCH_LENGTH:
            raise VantaStaticError(f"配對長度超過上限: {match_len}")
        if tag == 5:
            if di + 1 >= len(distances):
                raise VantaStaticError("顯式距離串流耗盡")
            distance = distances[di] * 0x100 + distances[di + 1]
            di += 2
            history = [distance, history[0], history[1], history[2]]
        elif 1 <= tag <= 4:
            distance = history[tag - 1]
            picked = history[tag - 1]
            history = [picked] + [history[i] for i in range(4) if i != tag - 1]
        else:
            raise VantaStaticError(f"未知 tag: {tag}")
        if distance <= 0 or distance > len(out):
            raise VantaStaticError(f"無效反向參考: distance={distance}")
        if len(out) + match_len > MAX_DECODED_BYTES:
            raise VantaStaticError("展開結果超過位元組上限")
        for _ in range(match_len):
            out.append(out[-distance])
    return bytes(out)


def decode(source: pathlib.Path) -> tuple[bytes, dict]:
    """讀入 Vanta 殼並回傳 (靜態載荷候選位元組, 統計報告)。"""
    raw = source.read_bytes()
    if not raw:
        raise VantaStaticError("輸入為空檔")
    if len(raw) > MAX_INPUT_BYTES:
        raise VantaStaticError(f"輸入超過 {MAX_INPUT_BYTES} B 上限")
    text = raw.decode("utf-8", errors="strict")
    encoded = assemble_chunks(text)
    blob = decode_va85(encoded)
    streams = decode_streams(blob)
    payload = lz77_inflate(streams)
    if not payload:
        raise VantaStaticError("解碼結果為空")
    report = {
        "status": "PARTIALLY_RESOLVED",
        "unproven_lift": True,
        "source": "vanta_static (clean-room 靜態載荷解碼)",
        "no_equivalence_proof": "只做靜態位元組與 Huffman/LZ77 解碼；沒有等價性證明，不是還原完成宣告。",
        "input_bytes": len(raw),
        "encoded_chars": len(encoded),
        "decoded_bytes": len(payload),
        "stream_lengths": [len(s) for s in streams],
    }
    return payload, report


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("[vanta_static] 用法: python tools/vanta_static.py <輸入> <輸出>", file=sys.stderr)
        return 1
    src = pathlib.Path(argv[1]).resolve()
    dst = pathlib.Path(argv[2]).resolve()
    if not src.is_file():
        print("[vanta_static] 輸入不存在", file=sys.stderr)
        return 1
    if src == dst:
        print("[vanta_static] 輸入與輸出同一路徑，拒絕覆寫", file=sys.stderr)
        return 1
    try:
        payload, report = decode(src)
    except (VantaStaticError, UnicodeDecodeError, OSError) as exc:
        print(f"[vanta_static] {exc}", file=sys.stderr)
        return 3
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(payload)
    rep = dst.with_name(dst.name + ".vanta-report.json")
    rep.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[vanta_static] {len(payload)} B 靜態載荷候選 -> {dst.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

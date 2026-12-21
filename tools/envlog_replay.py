# -*- coding: utf-8 -*-
r"""tools/envlog_replay.py — 離線 snapshot hook 事件驗證與重放測試台（p740）。

只讀 JSONL 事件，不 eval、不 require、不執行事件內容、不上網。
格式定義見 Documentation/envlog_snapshot_hook_spec.md。

用法：
  python tools/envlog_replay.py --self-test
  python tools/envlog_replay.py --validate <events.jsonl>
  python tools/envlog_replay.py --replay <events.jsonl> <輸出目錄>
  python tools/envlog_replay.py --redact <events.jsonl> <輸出.jsonl>
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

TOOL_VERSION = "1.0"
SCHEMA = "revelune.snapshot-hook/1"
KINDS = (
    "load", "loadstring", "string_decoded", "env_read", "env_write", "const_pool_read",
)
MAX_VALUE_BYTES = 4096
MAX_ORIGIN_FILE = 256

HONESTY = (
    "本工具只驗證與重放事件格式，不執行輸入、不還原混淆、不宣稱完整還原。"
    "信心分數若存在也只附註，判詞仍由 parser 與 equivcheck 決定。"
)


class FormatError(ValueError):
    """事件格式不合格；fail-closed，不交檔。"""


def _is_int(v: object) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _utf8_len(s: str) -> int:
    return len(s.encode("utf-8", errors="strict"))


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def make_header() -> dict:
    return {"schema": SCHEMA, "tool": "envlog_snapshot_hook",
            "generated_by": "offline-prototype"}


def make_event(seq: int, kind: str, file: str, line: int, column: int,
               value: str, *, redact: bool = False) -> dict:
    """造一個合成事件；超長 value 會截斷並記原長度，不會偷偷丟資料。"""
    if kind not in KINDS:
        raise FormatError(f"unknown kind: {kind!r}")
    raw_len = _utf8_len(value)
    truncated = raw_len > MAX_VALUE_BYTES
    if truncated:
        value = value.encode("utf-8")[:MAX_VALUE_BYTES].decode("utf-8", errors="ignore")
    if redact:
        value = "sha256:" + hashlib.sha256(value.encode("utf-8")).hexdigest()
    return {
        "seq": seq,
        "kind": kind,
        "origin": {"file": file, "line": line, "column": column},
        "value": value,
        "bytes": raw_len,
        "truncated": truncated,
    }


def render_events(events: list[dict]) -> str:
    """固定的 JSONL 位元組：標頭一列，事件各一列，欄位排序固定。"""
    rows = [make_header()] + list(events)
    return "\n".join(json.dumps(r, ensure_ascii=False, sort_keys=True,
                                separators=(",", ":")) for r in rows) + "\n"


def parse_header(line: str) -> dict:
    try:
        h = json.loads(line)
    except json.JSONDecodeError as e:
        raise FormatError(f"header is not JSON: {e}") from e
    if not isinstance(h, dict) or h.get("schema") != SCHEMA:
        raise FormatError(f"header schema must be {SCHEMA!r}")
    return h


def parse_event(line: str, expected_seq: int) -> dict:
    try:
        e = json.loads(line)
    except json.JSONDecodeError as exc:
        raise FormatError(f"event line is not JSON: {exc}") from exc
    if not isinstance(e, dict):
        raise FormatError("event must be an object")
    for key in ("seq", "kind", "origin", "value", "bytes"):
        if key not in e:
            raise FormatError(f"event missing field {key!r}")
    if not _is_int(e["seq"]) or e["seq"] != expected_seq:
        raise FormatError(f"seq must be {expected_seq}, got {e['seq']!r}")
    if e["kind"] not in KINDS:
        raise FormatError(f"unknown kind {e['kind']!r}")
    origin = e["origin"]
    if not isinstance(origin, dict):
        raise FormatError("origin must be an object")
    for key in ("file", "line", "column"):
        if key not in origin:
            raise FormatError(f"origin missing field {key!r}")
    if not isinstance(origin["file"], str) or not origin["file"]:
        raise FormatError("origin.file must be a non-empty string")
    if _utf8_len(origin["file"]) > MAX_ORIGIN_FILE:
        raise FormatError("origin.file too long")
    if not _is_int(origin["line"]) or origin["line"] < 1:
        raise FormatError("origin.line must be a positive integer")
    if not _is_int(origin["column"]) or origin["column"] < 1:
        raise FormatError("origin.column must be a positive integer")
    if not isinstance(e["value"], str):
        raise FormatError("value must be a string")
    if not _is_int(e["bytes"]) or e["bytes"] < 0:
        raise FormatError("bytes must be a non-negative integer")
    actual = _utf8_len(e["value"])
    if actual > MAX_VALUE_BYTES:
        if e.get("truncated") is not True:
            raise FormatError("oversized value must set truncated=true")
        if e["bytes"] < actual:
            raise FormatError("bytes must be at least the stored value length")
    if e.get("redacted") is True:
        # 雜湊比原值還長，bytes 必須保留原始長度，所以不做長度比較。
        pass
    elif e["bytes"] < actual:
        raise FormatError("bytes cannot be smaller than the stored value")
    return e


def validate(text: str) -> dict:
    """驗證事件流；任何不合格都丟 FormatError，不回部分結果。"""
    lines = text.splitlines()
    if not lines:
        raise FormatError("empty event log")
    parse_header(lines[0])
    events = []
    for i, line in enumerate(lines[1:], start=2):
        if not line.strip():
            raise FormatError(f"blank line at {i}")
        events.append(parse_event(line, i - 1))
    counts = {k: 0 for k in KINDS}
    for e in events:
        counts[e["kind"]] += 1
    return {
        "ok": True,
        "schema": SCHEMA,
        "tool_version": TOOL_VERSION,
        "events": len(events),
        "seq_range": [1, len(events)],
        "counts": counts,
        "origins": sorted({e["origin"]["file"] for e in events}),
        "truncated": sum(1 for e in events if e.get("truncated") is True),
        "sha256": sha256_text(text),
        "honesty": HONESTY,
    }


def redact(text: str) -> str:
    """把 value 換成雜湊，保留 seq／origin／bytes；散布事件檔用。"""
    report = validate(text)
    if not report["ok"]:
        raise FormatError("refusing to redact an invalid log")
    lines = [json.dumps(make_header(), ensure_ascii=False, sort_keys=True,
                        separators=(",", ":"))]
    for line in text.splitlines()[1:]:
        e = json.loads(line)
        e["value"] = "sha256:" + hashlib.sha256(e["value"].encode("utf-8")).hexdigest()
        e["truncated"] = False
        e["redacted"] = True
        lines.append(json.dumps(e, ensure_ascii=False, sort_keys=True,
                                separators=(",", ":")))
    return "\n".join(lines) + "\n"


def replay(text: str, out_dir: Path) -> dict:
    """把事件流轉成下游可直接吃的可追溯重放產物；不覆蓋既有目錄。"""
    report = validate(text)
    if out_dir.exists():
        raise FormatError(f"refusing to overwrite existing output: {out_dir}")
    out_dir.mkdir(parents=True)
    events = [json.loads(line) for line in text.splitlines()[1:]]
    canon = render_events(events)
    (out_dir / "events.canonical.jsonl").write_text(canon, encoding="utf-8", newline="\n")
    rows = []
    for e in events:
        o = e["origin"]
        preview = e["value"].replace("\n", "\\n").replace("\t", "\\t")
        if len(preview) > 80:
            preview = preview[:80] + "..."
        rows.append(f"{e['seq']}\t{e['kind']}\t{o['file']}:{o['line']}:{o['column']}\t{preview}")
    (out_dir / "replay.txt").write_text("\n".join(rows) + "\n", encoding="utf-8", newline="\n")
    manifest = dict(report)
    manifest["files"] = {
        name: sha256_text((out_dir / name).read_text(encoding="utf-8"))
        for name in ("events.canonical.jsonl", "replay.txt")
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8", newline="\n")
    return manifest


def _synthetic_log() -> str:
    """無害合成樣本：只有算術與 print，不是任何人的真實樣本。"""
    ev = [
        make_event(1, "load", "synthetic://case1", 1, 1, "return 1+1"),
        make_event(2, "string_decoded", "synthetic://case1", 2, 3, "print"),
        make_event(3, "env_write", "synthetic://case1", 3, 5, "x"),
        make_event(4, "const_pool_read", "synthetic://case1", 4, 7, "pool[3]"),
    ]
    return render_events(ev)


def self_test() -> int:
    cases = []
    try:
        r = validate(_synthetic_log())
        cases.append(("synthetic log validates", r["events"] == 4))
    except FormatError:
        cases.append(("synthetic log validates", False))
    for name, bad in (
        ("bad seq rejected", _synthetic_log().replace('"seq":2', '"seq":9')),
        ("unknown kind rejected", _synthetic_log().replace('"kind":"load"', '"kind":"exec"', 1)),
        ("blank line rejected", _synthetic_log().replace("\n", "\n\n", 1)),
    ):
        try:
            validate(bad)
            cases.append((name, False))
        except FormatError:
            cases.append((name, True))
    red = redact(_synthetic_log())
    cases.append(("redaction keeps structure", validate(red)["events"] == 4
                  and "sha256:" in red and "return 1+1" not in red))
    ok = 0
    for name, passed in cases:
        print(f"  {'ok' if passed else 'FAIL'}  {name}")
        ok += int(passed)
    print(f"# {ok}/{len(cases)} passed")
    return 0 if ok == len(cases) else 1


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "--self-test":
        return self_test()
    if len(argv) >= 3 and argv[1] == "--validate":
        src = Path(argv[2])
        if not src.is_file():
            print(json.dumps({"ok": False, "reason": "missing input"}, ensure_ascii=False))
            return 2
        try:
            report = validate(src.read_text(encoding="utf-8"))
        except (FormatError, UnicodeDecodeError) as e:
            print(json.dumps({"ok": False, "reason": str(e)}, ensure_ascii=False))
            return 2
        print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if len(argv) >= 4 and argv[1] == "--replay":
        src, out = Path(argv[2]), Path(argv[3])
        if not src.is_file():
            print(f"[envlog_replay] 找不到輸入檔: {src}", file=sys.stderr)
            return 2
        if out.resolve() == src.resolve():
            print("[envlog_replay] 拒絕覆蓋輸入檔", file=sys.stderr)
            return 2
        try:
            manifest = replay(src.read_text(encoding="utf-8"), out)
        except (FormatError, UnicodeDecodeError, OSError) as e:
            print(f"[envlog_replay] 失敗: {e}", file=sys.stderr)
            return 2
        print(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if len(argv) >= 4 and argv[1] == "--redact":
        src, out = Path(argv[2]), Path(argv[3])
        if not src.is_file():
            print(f"[envlog_replay] 找不到輸入檔: {src}", file=sys.stderr)
            return 2
        if out.resolve() == src.resolve():
            print("[envlog_replay] 拒絕覆蓋輸入檔", file=sys.stderr)
            return 2
        try:
            out.write_text(redact(src.read_text(encoding="utf-8")),
                           encoding="utf-8", newline="\n")
        except (FormatError, UnicodeDecodeError, OSError) as e:
            print(f"[envlog_replay] 失敗: {e}", file=sys.stderr)
            return 2
        print(f"[envlog_replay] redacted -> {out}")
        return 0
    print("[envlog_replay] 用法：python tools/envlog_replay.py --self-test | "
          "--validate <events.jsonl> | --replay <events.jsonl> <輸出目錄> | "
          "--redact <events.jsonl> <輸出.jsonl>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

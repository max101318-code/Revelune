#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune - Lua 智能自動化還原入口 (smart dispatcher).

用法:
  python auto-decompile.py <檔案> [--all] [--dry-run] [--list] [--out DIR]
      # 結果會複製到桌面兩份: <檔名>_反混淆.lua + <檔名>_原始混淆.lua (未改動的輸入)
  python auto-decompile.py <檔案> --no-original     # 桌面只放還原檔
  python auto-decompile.py <檔案> --no-desktop      # 只留 output/, 不複製到桌面
  python auto-decompile.py --provision [unluac ljd ...]   # 只抓工具
  python auto-decompile.py "https://.../script.lua"        # 貼連結: 先抓檔再還原
  python auto-decompile.py "https://github.com/O/R/tree/main/Scripts"
      # 倉庫/資料夾頁: 先向 GitHub 問清單, 再把裡面每個腳本逐檔抓下來依序還原
  python auto-decompile.py <資料夾>                          # 整個資料夾批次還原
  python auto-decompile.py --watch [DIR] [--interval 3] [--once]
      # 收件資料夾: 新檔寫完就自動還原, 原件搬到 DIR/processed/ 留底
  把檔案 (或整個資料夾) 拖放到 auto-decompile.bat 也可以, 不需要打指令.

流程:
  0. 輸入若是 http(s) 連結, 先當成一般客戶端能抓的直連下載到 input_downloads/;
     網站回傳網頁 (只給指定執行器載入、需要登入) 就明確回報為什麼被擋 (狀態碼、
     Content-Type、開頭字節、頁面類別), 請使用者改用另存下來的檔案。工具不會偽裝
     成執行器去繞過站方限制。
  1. 判斷檔案是 Lua / Luau / LuaJIT 位元組碼還是源碼, 以及是哪個混淆器 (含混合混淆).
  2. 只使用這台機器上真的存在的工具 (decompiler-tools/1-bytecode-decompilers,
     decompiler-tools/2-deobfuscators, 以及 --provision 抓來的
     decompiler-tools/_downloaded), 缺的自動跳過.
  3. 位元組碼先反編譯成源碼, 再把結果交給 Node 主管線 (auto_tool_launcher.js -> deobx.js)
     做去虛擬化與靜態還原. --all 時依序嘗試所有可用工具, 各自保留輸出檔.

需要的工具若本機沒有, 主管線會先印出清單, 再從該工具自己的官方來源抓到
decompiler-tools/_downloaded/ 並接進同一次還原; 抓失敗就跳過, 不影響主鏈.
不想上網抓取: --no-provision 或設定 DEOB_PROVISION=0.

還原成功的檔案除了留在 output/, 還會複製兩份到桌面: <原檔名>_反混淆.lua (還原結果)
與 <原檔名>_原始混淆.lua (逐位元組相同的輸入檔, 讓我們自己留底的那份混淆檔), 桌面已被
佔用時自動加 (2) (3).... 不要原始檔: --no-original. 完全不想碰到桌面: --no-desktop 或
DEOB_DESKTOP=0. 批次 (資料夾/倉庫/收件資料夾) 是逐檔交付, 所以每個腳本各有一對.
"""
from __future__ import annotations

import argparse
import atexit
import copy
import filecmp
import http.client
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
# read once: a test that points BASE at a copy still means the real core/, which is where
# the sandbox caps module lives
CORE_DIR = BASE / "core"


def bootstrap_local_runtimes() -> list[str]:
    """Find runtimes this machine already has, without touching the system PATH.

    p710 (2026-12-08) measured a real consequence of not doing this: the frozen
    IronBrew2 shell (14,742 B, md5 12211f08...) delivered a 454 B behaviour trace
    because `ironbrew2_run.py` could not find java, while the same shell with
    JAVA_EXE pointed at the already-downloaded portable JRE delivered 1,510 B of
    readable source. The JRE and the .NET runtime had been downloaded into the
    workspace on an earlier day, so nothing needed installing - only discovering.

    Paths come from the same deob_paths module every other tool uses, located by
    looking under the current user's Desktop/OneDrive workspace. Nothing here writes
    a machine-specific absolute path into the tree, changes the system PATH, or
    overrides a runtime the user already configured.
    """
    found: list[str] = []
    paths_file = os.environ.get("DEOB_PATHS_FILE", "")
    if not paths_file:
        roots = [Path.home() / "OneDrive" / "Desktop", Path.home() / "Desktop"]
        for root in roots:
            if not root.is_dir():
                continue
            matches = sorted(root.glob("*/workspace/deob_paths.py"))
            if matches:
                paths_file = str(matches[0])
                break
    scratch = None
    if paths_file and Path(paths_file).is_file():
        try:
            spec = importlib.util.spec_from_file_location("deob_paths_bootstrap", paths_file)
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                scratch = Path(mod.scratch())
        except Exception:
            scratch = None                     # discovery is an enhancement, never a gate
    if scratch is None or not scratch.is_dir():
        return found

    if shutil.which("java") is None and not os.environ.get("JAVA_EXE"):
        names = ("java.exe", "java") if os.name == "nt" else ("java",)
        for name in names:
            for exe in sorted((scratch / "_portable_java").glob("*/bin/" + name)):
                if exe.is_file():
                    # upstream IronBrew2 itself reads JAVA_EXE before falling back to `java`
                    os.environ["JAVA_EXE"] = str(exe)
                    found.append("JAVA_EXE=" + exe.name)
                    break
            if found:
                break

    dotnet_name = "dotnet.exe" if os.name == "nt" else "dotnet"
    dotnet_root = os.environ.get("DOTNET_ROOT", "")
    have_dotnet = shutil.which("dotnet") is not None
    if not have_dotnet and dotnet_root and (Path(dotnet_root) / dotnet_name).is_file():
        have_dotnet = True
    if not have_dotnet:
        root = scratch / "_portable_dotnet"
        if (root / dotnet_name).is_file():
            os.environ["DOTNET_ROOT"] = str(root)
            os.environ["PATH"] = str(root) + os.pathsep + os.environ.get("PATH", "")
            found.append("DOTNET_ROOT=" + dotnet_name)
    return found


LOCAL_RUNTIMES = bootstrap_local_runtimes()

# Every signature, magic byte, scan window and tool order the dispatcher believes is data
# in src/signatures.json, which src/detect.js and src/engines.js read too. The [分析] line
# and the 偵測: line used to carry their own copies of the same patterns and drifted, so
# one file could be "shell:xhider" to one layer and "unknown obfuscator" to the other for
# no reason but duplication. A table with a key missing - or with a key kept and its rules
# emptied - is a broken install, not permission to guess, so load_signatures below refuses
# both rather than quietly reporting every obfuscated file it is handed as unprotected.
SIGNATURES_PATH = BASE / "src" / "signatures.json"


def load_signatures(path: Path) -> dict:
    try:
        sig = json.loads(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise SystemExit(f"[X] 偵測規則檔讀不到: {e}")
    except ValueError as e:
        raise SystemExit(f"[X] 偵測規則檔 {path.name} 不是有效 JSON: {e}")
    need = ("magic", "scan", "signatures", "unknown_shell", "tool_order", "limits", "platform")
    missing = [k for k in need if k not in sig]
    if missing:
        raise SystemExit(f"[X] 偵測規則檔 {path.name} 缺少 {', '.join(missing)}，不敢猜")
    # `signatures: {}` keeps the key and loses every rule: the run then finds nothing in any
    # file, which is the same silence as a gutted table wearing a clean bill of health. An
    # empty `magic` or `scan` is the same class of half-edit one level down - those two are
    # read by key immediately below, so they used to arrive as a KeyError traceback instead
    # of a line that says which file to fix.
    emptied = [k for k in need if not sig[k]]
    if emptied:
        raise SystemExit(f"[X] 偵測規則檔 {path.name} 的 {', '.join(emptied)} 是空的，不敢猜")
    return sig


SIG = load_signatures(SIGNATURES_PATH)
SCAN = SIG["scan"]

# Lua 5.x and LuaJIT both open with an escape byte and a short tag. Luau has no magic
# string in front of its bytecode at all: the first byte IS the format version. Anchoring
# the rule on "<version>luau" therefore matched nothing that any compiler ever wrote, so a
# current .luac/.luauc was classified as source and the two Luau decompilers sat unused.
LUAU_V_MIN = int(SIG["magic"]["luau"]["version_byte_min"])
LUAU_V_MAX = int(SIG["magic"]["luau"]["version_byte_max"])
LUAU_V_TEXT_FREE = int(SIG["magic"]["luau"]["text_free_version_max"])
LUAU_V_RISKY = int(SIG["magic"]["luau"]["version_byte_risky_min"])
MAGIC = [(bytes.fromhex(SIG["magic"][k]), k) for k in ("lua_bytecode", "luajit_bytecode")]
LUAJIT_VERSIONS = set(SIG["magic"]["luajit_versions"])
# xLua opens with the source path it was compiled from ("?@<path>.lua") and a marker after
# it, so the prefix alone is not the whole rule: the marker has to sit inside the window.
# Same table row src/bytecode.js would read; the measurement is in magic.xlua_bytecode._why.
XLUA_PREFIX = bytes.fromhex(SIG["magic"]["xlua_bytecode"]["prefix_hex"])
XLUA_MARKER = bytes.fromhex(SIG["magic"]["xlua_bytecode"]["marker_hex"])
XLUA_WINDOW = int(SIG["magic"]["xlua_bytecode"]["marker_window"])


def is_luau_head(head: bytes) -> bool:
    """The bare-version-byte rule, read from the same table as src/bytecode.js.

    A first byte of 3..8 cannot be the opening character of a text file (tab, 0x09, is the
    lowest character a saved script can start with), so it is accepted alone. 9..16 can be
    tab/LF/VT/FF/CR/SO/SI/DLE, so those must also show a small non-zero byte in position 1:
    a chunk carries its proto count (v3) or its types-encoding version (v4+) there and both
    are always >= 1, while a UTF-16 file that opens with a whitespace character has 0x00."""
    if len(head) < 2:
        return False
    version = head[0]
    if not LUAU_V_MIN <= version <= LUAU_V_MAX:
        return False
    if version <= LUAU_V_TEXT_FREE:
        return True
    return 1 <= head[1] <= LUAU_V_TEXT_FREE


def luau_version(path: Path, at_least: int = 0) -> int:
    """The BCVersion of a Luau chunk that reaches `at_least`, else 0.

    The version is the whole question for what a decompiler may promise: v3-v9 is what the
    vendored lifter models, and v10+ parses but can lift to plausible-but-wrong text. See
    signatures.json -> magic.luau -> version_byte_risky_min and the measurement beside it."""
    try:
        with open(path, "rb") as f:
            head = f.read(2)
    except OSError:
        return 0
    return head[0] if is_luau_head(head) and head[0] >= at_least else 0


def risky_luau_lift(tool, handed: Path) -> tuple:
    """`(BCVersion, tag)` when this step would lift a v10+ Luau chunk into source, else `(0, "")`.

    A v10+ chunk is a different promise from a v3-v9 one. The vendored lifter models the Roblox
    opcode numbering and upstream says the two tables diverge from opcode 84, so the text it
    writes can read fine and still be wrong: measured 2026-10-18 on one source compiled twice by
    the official compiler, BCVersion 6 gave 585 characters with all six expected shapes present
    and BCVersion 14 gave 357 with both functions missing and their calls collapsed to `(...)`.
    Nobody can show such a lift is faithful, so its output file is carried as an unproven lift
    and the delivery caps at 部分還原. Requiring `produces == "source"` keeps this off the steps
    that only rewrite bytes and never claim to have read them.

    The tag is the ASCII `key-BC<version>`, not a sentence: the finding travels as
    DEOB_LIFT_UNPROVEN and `deob.js::liftedUnproven()` only accepts `^[A-Za-z0-9_.-]{1,32}$`
    because the value is echoed into the delivered header. Measured 2026-10-18 - a Chinese
    reason string here made the cap vanish silently and a v14 chunk shipped as 完全還原.
    """
    if getattr(tool, "produces", "") != "source":
        return 0, ""
    version = luau_version(handed, LUAU_V_RISKY)
    if not version:
        return 0, ""
    return version, f"{tool.key}-BC{version}"[:32]


# Each rule is either a *banner* (text the obfuscator writes about itself) or a *token*
# (a name or shape it injects into the generated code).
#   banner - only credible near the top of a file. A plain game script may mention
#            "prometheus" (the monitoring tool) or "ironbrew" (a Roblox item) anywhere in
#            200 KB, and a wide scan for the bare word called that a hit.
#   token  - can sit deep in a megabyte-long file, so it keeps the wide window.
# A rule may also be marked *weak*: it is a shape several protectors write, so it gets to
# name a file only when no other brand named itself. See signatures.json -> _weak_why.
SIGNATURES = [(name, [(r["re"], r["where"], bool(r.get("weak"))) for r in rules])
              for name, rules in SIG["signatures"].items()]


def detect_kind(path: Path) -> str:
    """The file's first bytes, which decide whether this is source or some flavour of
    bytecode.

    Only the head is read (a 100 MB script used to be read whole to look at 8 bytes), and a
    file that cannot be opened at all comes back as the kind "unreadable" instead of
    raising: an editor holding the file, an ACL that says no, or a share that dropped
    between Explorer and this run all reached this line as a PermissionError traceback in
    the window, with no Chinese explanation of what to do about it.
    """
    try:
        with open(path, "rb") as f:
            head = f.read(8)
            # "?@" can open no valid Lua source file; only then is the wider window read,
            # because the xLua marker sits after a source path of arbitrary length.
            xwin = f.read(XLUA_WINDOW - 8) if head.startswith(XLUA_PREFIX) else b""
    except OSError:
        return "unreadable"
    for magic, kind in MAGIC:
        if head.startswith(magic):
            if kind == "luajit_bytecode" and (len(head) < 4 or head[3] not in LUAJIT_VERSIONS):
                continue
            return kind
    if is_luau_head(head):
        return "luau_bytecode"
    if head.startswith(XLUA_PREFIX) and XLUA_MARKER in head + xwin:
        return "xlua_bytecode"
    return "lua_source"


# a shell we can name but have no engine for is still worth saying out loud: the banner
# a protector writes about itself is the only honest evidence of which one it was, and
# "not one we know" reads very differently from "nothing was detected" in the log.
# The phrasings are in the table because protectors word that line differently: created
# by / protected with / "Packer: X" all name themselves, and naming one is what lets the
# run say which engine is missing instead of saying "unknown".
UNKNOWN_SHELL_RES = [re.compile(p, re.I) for p in SIG["unknown_shell"]["banner"]]
GENERAL_TOKENS = [re.compile(p, re.I) for p in SIG["general_fallback"]["token_rules"]]
# the shapes of the report lines this project writes at the top of a restored file; see
# without_own_header()
OWN_HEADER_RES = [re.compile(p, re.I) for p in SIG["scan"].get("own_header_lines", [])]


def decode_bytes(data: bytes, errors: str = "ignore") -> str:
    """The one place that decides a file's byte order, so the signature scan, the 取證 line
    and the Node pipeline all read the same characters out of the same bytes. Notepad's
    "Unicode" saves are UTF-16: read as UTF-8, every letter arrives with a NUL beside it, and
    a perfectly readable script becomes noise for every rule and for the user alike. The mark
    at the front says which way round to read it, and it is dropped - a UTF-8 mark is a
    character here, not whitespace, so it would otherwise sit in front of the very banner the
    rules look for. A file that only starts with those two bytes keeps what it really has."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        try:
            data = data.decode("utf-16").encode("utf-8")
        except (UnicodeDecodeError, ValueError):
            pass
    text = data.decode("utf-8", errors=errors)
    return text[1:] if text[:1] == "\ufeff" else text


def _pipe_text(data: bytes | str | None) -> str:
    """A text view of a subprocess pipe for display or for matching our own ASCII status
    lines. Decoding here is allowed to lose bytes (a stray high byte in a tool's progress
    output is not a fact about the user's script), but nothing that gets delivered as the
    restored file goes through it - that path is write_bytes of the raw capture."""
    if data is None:
        return ""
    return data if isinstance(data, str) else data.decode("utf-8", errors="replace")


def read_head(path: Path) -> str | None:
    """One read, one window, shared by every text detector here: a megabyte script used to
    be decoded once per rule, and the two detectors that mattered were looking at
    differently-truncated copies of it."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    return decode_bytes(data)[:SCAN["token_bytes"]]


def read_header_lines(path: Path, limit: int) -> list[str]:
    """The status/reason reader: the file's own first `limit` characters, decoded exactly the
    way every detector decodes them (``decode_bytes`` handles a UTF-16 'Unicode' save and
    drops a UTF-8 BOM), then split on the line rule ``read_text`` used before (CRLF/CR/LF all
    end a line). ``read_head`` above already reads these bytes right, but ``restore_status``
    read them with ``Path.read_text(encoding='utf-8')`` - a BOM at byte 0 sits in front of
    ``-- Devirtualization`` so the ``^`` anchor matched nothing and the file that ``read_head``
    saw as fully resolved was read back as unrestored, queueing a second engine that had
    nothing to peel. Both halves of one dispatcher must agree on what the header it wrote
    says, so they now share the one byte-order decision point."""
    try:
        data = path.read_bytes()
    except OSError:
        return []
    text = decode_bytes(data)[:limit]
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def detect_obfuscators(path: Path) -> list[str]:
    head = read_head(path)
    if head is None:
        return []
    return detect_obfuscators_in(without_own_header(head))


def without_own_header(head: str) -> str:
    """Blank out the report lines *this project* writes at the top of a restored file.

    `-- engine: luaobfuscator_ferib`, `-- 混淆器: Luraph v15` and the assumed-outcome detail
    lines all name a tool, so re-scanning one of our own outputs saw that name and called
    it a leftover shell: a round trip that had in fact cleaned everything was graded
    PARTIAL, and a layered run could be sent around another peel for nothing. Only the
    contiguous comment block at the very top is considered (a blank or comment line keeps
    it open, the first line of real code closes it for good), and only the shapes listed in
    the table; a protector's own banner is not one of them, so a real `-- Protection: X`
    that survived a peel is still reported. Replaced by a blank line rather than deleted, so
    everything below the header keeps its place in the scanned window.
    """
    out, in_block = [], True
    for line in head.split("\n"):
        if in_block:
            s = line.strip()
            if s.startswith("--") and any(rx.match(s) for rx in OWN_HEADER_RES):
                out.append("")
                continue
            if s and not s.startswith("--"):
                in_block = False
        out.append(line)
    return "\n".join(out)


def detect_obfuscators_in(head: str) -> list[str]:
    banner = head[:SCAN["banner_bytes"]]
    # A brand that named itself (its own banner or its own generated shape) is reported
    # first; a weak row - an opening several protectors write - is still reported, but after
    # it, so the primary verdict and the engine order follow the better evidence. Both
    # names stay in the list: a file wrapped in two protectors still gets both engine chains.
    strong: list[str] = []
    weak: list[str] = []
    for name, rules in SIGNATURES:
        kinds = {is_weak for pat, win, is_weak in rules
                 if re.search(pat, banner if win == "banner" else head, re.I)}
        if not kinds:
            continue
        (weak if True in kinds and False not in kinds else strong).append(name)
    hits = strong + weak
    if not hits:
        for rx in UNKNOWN_SHELL_RES:
            m = rx.search(banner)
            if not m:
                continue
            slug = re.sub(r"[^a-z0-9_]+", "_", m.group(1).strip().lower()).strip("_")
            if len(slug) >= int(SIG["unknown_shell"].get("min_slug", 3)):
                hits = [f"shell:{slug}"]
                break
    if not hits and all(rx.search(head) for rx in GENERAL_TOKENS):
        hits.append("general")
    return hits


# `loadstring([[ ... ]])()` with any long-bracket level, including the trailing call
LUA_LOADSTRING_BLOCK_RE = re.compile(r"loadstring\s*\(\s*\[(=*)\[(.*?)\]\1\]\s*\)\s*(?:\(\))?",
                                     re.S)


def only_kept_prelude_left(path: Path) -> bool:
    """Is the signature evidence in this artifact only the Luraph macro prelude?

    A fully devirtualized Luraph file still carries
    `loadstring([[ function LPH_ENCSTR(s, ...) return s end; NONE, OPAL, ONYX = 0, 1, 2; ]])()` -
    the pipeline keeps it so the restored script runs, and `LPH_ENCSTR` is exactly what the
    luraph_v15 token rule looks for. Measured on the 2026-10-07 sample: the run lifted
    everything, this leftover then queued a second engine, that engine died on clean Lua, and
    the window closed with 「[總結] 1/2 成功」 over a file that had in fact come out whole.

    The test is the shape of the evidence, not a name: blank every loadstring long-bracket
    block and re-scan. If nothing matches any more, the only thing that read as a shell was
    that block. Callers must still require the artifact's own FULLY_RESOLVED header, so an
    external tool's output (which writes no such line) is never excused by this rule.
    """
    head = read_head(path)
    if head is None:
        return False
    scrubbed = LUA_LOADSTRING_BLOCK_RE.sub("", head)
    if scrubbed == head:
        return False
    return not detect_obfuscators_in(without_own_header(scrubbed))


def delivered_clean(path: Path) -> bool:
    """Is this artifact finished, on evidence rather than on hope?

    Two facts, both measurable: the report the producing step wrote at the top says
    FULLY_RESOLVED, and nothing in the file reads as a shell except the macro prelude that
    step kept on purpose. A step after this one has nothing left to peel, and running it anyway
    cost the user a failing engine and a 「[總結] 1/2 成功」 line over a file that was whole.
    """
    if restore_status(path) != "FULLY_RESOLVED":
        return False
    left = detect_obfuscators(path)
    return not left or only_kept_prelude_left(path)


UNSAFE_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
ASCII_WS_RE = re.compile(r"[\t\n\v\f\r ]+")


def visible(text: str) -> str:
    """One display rule for text this pipeline did not write: a protected script is a
    stranger's file, and the diagnostics that quote it (the 取證 line, the place the sandbox
    gave up) reach a real console. Printed raw, those bytes can clear the screen, retitle the
    window, or start a line that reads like one of ours - and a control byte in the report
    header is read back by restore_reason() later. ESC is spelled out because `\x1bLua` is the
    real 位元組碼 header and a dot hides the one fact the user has to paste back; the other C0
    controls, DEL and the C1 block become dots; a run of ASCII whitespace (a newline trying to
    open a second header line included) collapses to one space. src/i18n.js visible() is the
    same rule on the Node side and the classes are written out rather than using \\s / strip()
    defaults because Python's whitespace notion covers U+0085 and U+00A0 while JavaScript's
    does not; tests/hygiene.test.js compares the two language copies character by character."""
    flat = UNSAFE_RE.sub(".", (text or "").replace("\x1b", "<ESC>"))
    return ASCII_WS_RE.sub(" ", flat).strip(" \t\n\v\f\r")


SECRET_QUERY_RE = re.compile(r"key|token|secret|pass|pwd|auth|credential|session|sid|sig|bearer|cookie", re.I)
URL_MASK = "<已遮罩>"


def redact_url(url: str) -> str:
    """Strip credentials out of a link *before it is shown*, never before it is fetched.

    Protected-script links often carry the buyer's own key in the query string (the YLI/ZERO
    endpoint the user pastes is ?key=…), and the dispatcher prints the link it was handed -
    the [啟動] line, the blocked report, the repo listing. Redirecting that console into a log
    file writes the credential to disk: that is exactly how four run logs on 2026-10-10 ended
    up holding the user's key. Masking lives only on the print path, because a masked URL is a
    *different request* and would turn a working download into a silent 404 - download_url()
    and iri_to_url() still see the full string.

    What is covered: any query parameter whose name reads like a secret, and a
    scheme://user:password@ host part. What is not: a secret sitting in the path
    (/script/<id>/key/<k>), which no rule here can tell from an ordinary path segment - so a
    link like that still prints whole.
    """
    raw = (url or "").strip()
    try:
        p = urllib.parse.urlsplit(raw)
    except ValueError:
        return raw
    netloc = p.netloc
    if "@" in netloc:
        creds, _, host = netloc.rpartition("@")
        user, sep, password = creds.partition(":")
        netloc = user + sep + (URL_MASK if password else "") + "@" + host
    query = p.query
    if query:
        pairs = []
        for pair in query.split("&"):
            name, eq, value = pair.partition("=")
            pairs.append(name + eq + URL_MASK if eq and SECRET_QUERY_RE.search(name) else pair)
        query = "&".join(pairs)
    return urllib.parse.urlunsplit((p.scheme, netloc, p.path, query, p.fragment)) or raw


def file_evidence(path: Path, limit: int = 0) -> str:
    """What to show the user when nothing was recognised: the opening bytes of the file
    itself, on one line. A protector writes its own name there, so someone who gets
    未辨識 can paste these characters back and be given a rule for it, instead of being
    told a guessed name."""
    n = limit or int(SCAN.get("evidence_bytes", 240))
    try:
        blob = path.read_bytes()[:n]
    except OSError:
        return ""
    return visible(decode_bytes(blob, "replace"))


# Measured 2026-10-10 on the user's YLI/ZERO link: the browser-flavoured string this constant
# used to carry ("Mozilla/5.0 …") got HTTP 403 with body `-- access denied`, while a plain
# self-identifying agent got 200 and the whole script. GitHub raw answers 200 to both, so the
# only thing the disguise bought was a lockout. It stays honest and it stays a single fixed
# value: trying several identities until one passes is rotation, which this tool refuses.
USER_AGENT = "LuaRestore/1.5 (local script deobfuscation tool)"
MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
DOWNLOAD_EXT = (".lua", ".luau", ".luac", ".ljbc", ".txt")
# what a folder scan or a repo listing counts as a script
SCRIPT_EXT = (".lua", ".luau", ".luac", ".luauc", ".ljbc", ".bin", ".txt")
# a remote listing is tighter: .txt/.bin there is a README or a licence, not a script
REPO_SCRIPT_EXT = (".lua", ".luau", ".luac", ".luauc", ".ljbc")
# never walk into these: our own outputs, bundled tools' sources, VCS junk
SKIP_DIRS = {"output", "deob_output", "input_downloads", "_downloaded", "decompiler-tools",
             "node_modules", "__pycache__", ".git", ".svn", ".vscode"}
# Both caps live in src/signatures.json now. They exist to keep one drop from becoming a
# run nobody waits for, not to hide files: the code always prints how many it found and how
# to batch the rest whenever it trims. Raising one is an edit to that table, not to code.
MAX_BATCH = int(SIG["limits"]["max_batch"])
MAX_REPO_FILES = int(SIG["limits"]["max_repo_files"])

# every tool key the order table can name, so a typo in --order is refused up front
# instead of quietly disappearing from the plan
KNOWN_TOOL_KEYS = {k for group in (SIG["tool_order"]["by_kind"],
                                   SIG["tool_order"]["by_verdict"])
                   for seq in group.values() for k in seq}
KNOWN_TOOL_KEYS |= set(SIG["tool_order"]["default"]) | set(SIG["tool_order"]["after_bytecode"])

# the built-in Node pipeline is the only thing that executes the user's script (in the Luau
# VM under the tracer), so it is the only plan that needs the sandbox stated.
NODE_PIPELINE_KEYS = ("main_launcher", "main_deobx")

# The external engines that also run input-derived code, measured 2026-11-17 and 2026-11-29 while wiring
# --static-only (the public-release review asked for a mode that executes nothing):
#   prometheus    - pol.py evaluates input-derived expressions with Python eval() (lines 844,
#                   1169, 1432, 1492, 1507 of the vendored file); even with __builtins__ stripped
#                   that is in-process evaluation of a stranger's text, not a static read.
#   prometheus_v2 - src/deob/steps/DynamicTrace.lua loadstring()s the input and runs it under its
#                   own Lua-level env (lines 184-308), and ConstantArrayDecode.lua loadstring()s
#                   fragments of it; that runs on the bundled lua.exe, outside this program's
#                   Job Object and every guard here.
# The external engines below either evaluate input-derived text or launch an input-derived
# Luau program outside the Python Job Object. MoonVeil 1.4.5 is the third measured case:
# moonveil_lift.py invokes the bundled Luau runtime for trace verification / recovery even
# though this tree passes --no-verify; --no-verify disables the comparison, not the VM work.
# peel_lua (ForgeLLC/Peel-Lua, vendored 2026-11-29) is a fourth measured case: its own README
# says it runs the input inside a Lua WebAssembly worker, and the pass that unwraps loadstring
# needs that run. `--permission` and behaviour rollback stop side effects and bad passes, but
# neither turns it into a static reader, so even an explicit --order peel_lua is dropped here.
# luraph_v151 (vendored 2026-12-05) is the fifth: upstream's own README says it runs the
# protected script inside its offline Luau/Roblox sandbox in order to decrypt lazy VM
# constants. There is no static switch, so it is dropped under --static-only too; in normal
# mode it reaches v15.1 files by version via tool_order.by_verdict["luraph_v151"].
# They have no static switch, so --static-only drops them instead of claiming they are readers.
INPUT_EXECUTING_EXTERNAL_KEYS = frozenset({"prometheus", "prometheus_v2", "moonveil_deobf",
                                           "peel_lua", "luraph_v151", "luraph_v152",
                                           "multi_layered"})


def static_only_on(args) -> bool:
    """--static-only, or DEOB_STATIC_ONLY=1 (the public-release window sets the env half).

    --allow-execute is the explicit per-run consent that overrides the env half; the flag
    --static-only itself is the same consent in the other direction and is not overridden by
    anything, because a user who typed it on this very command line meant it.
    """
    if getattr(args, "static_only", False):
        return True
    if getattr(args, "allow_execute", False):
        return False
    return os.environ.get("DEOB_STATIC_ONLY") == "1"


def static_plan(chosen: list[Tool], args) -> list[Tool]:
    """The plan as --static-only reshapes it: nothing in this run may execute the input.

    The Node pipeline keeps its seat but is handed its own tested --static-only flag (a shallow
    copy, so the registered Tool's argv is never mutated for the next file); the three external
    engines that run input-derived code are dropped out loud, because a step that silently
    disappeared is the #143 failure this project keeps a console line for.
    """
    if not static_only_on(args):
        return chosen
    out, dropped = [], []
    for t in chosen:
        if t.key in INPUT_EXECUTING_EXTERNAL_KEYS:
            dropped.append(t.key)
            continue
        if t.key in NODE_PIPELINE_KEYS and "--static-only" not in t.argv:
            t = copy.copy(t)
            t.argv = t.argv + ["--static-only"]
        out.append(t)
    if dropped:
        print(f"[靜態] 這一次不執行任何輸入: {', '.join(dropped)} 不派工"
              "（prometheus 的 pol.py 用 eval 算輸入推導出的運算式; prometheus_v2 的 "
              "DynamicTrace.lua 會 loadstring 輸入本身; moonveil_deobf 會啟動 bundled Luau "
              "處理輸入; peel_lua 會在 Lua WASM 沙盒裡執行輸入; luraph_v151 與 luraph_v152 "
              "會在離線 Luau 沙盒裡執行輸入以解開 VM 常數; multi_layered 會在離線 Luau "
              "沙盒裡重放載入器以捕解密文字串——七者都沒有靜態開關）", flush=True)
    return out


def sandbox_caps(tools: list[str]) -> str:
    """What core/sandbox.py will actually cap the trace at, read from that module rather
    than restated here. The caps live in the child's environment (which this process
    forwards unchanged), so the numbers are the child's - but a limit nobody can see on the
    console is indistinguishable from no limit, hence the line."""
    if not any(k in NODE_PIPELINE_KEYS for k in tools):
        return ""
    spec = importlib.util.spec_from_file_location("deob_sandbox", CORE_DIR / "sandbox.py")
    if spec is None or spec.loader is None:
        return ""
    m = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(m)
        return m.limits_text().removeprefix("[sandbox] caps: ")
    except Exception as e:                      # a broken caps module must not cost the restore
        return f"沙盒上限讀取失敗: {e}"


_SANDBOX_MODULE = None


def capped_external_run(argv, **kwargs):
    """External tools and their descendants get the same kernel caps as traced input."""
    global _SANDBOX_MODULE
    if _SANDBOX_MODULE is None:
        spec = importlib.util.spec_from_file_location("deob_sandbox_run", CORE_DIR / "sandbox.py")
        if spec is None or spec.loader is None:
            raise RuntimeError("core/sandbox.py 無法載入")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _SANDBOX_MODULE = module
    return _SANDBOX_MODULE.run(argv, **kwargs)


def clean_input(text: str) -> str:
    """Explorer's "Copy as path" and a stray trailing space both survive a paste into a
    prompt, and a quoted path never exists as far as Path() is concerned."""
    t = (text or "").strip()
    while len(t) > 1 and t[0] == '"' and t[-1] == '"':
        t = t[1:-1].strip()
    return t


def is_url(text: str) -> bool:
    # `\S+` was not enough: a control byte is not a space, so a link pasted out of a chat
    # window with an ESC inside it counted as fetchable, went to urllib, and came back as an
    # http.client InvalidURL traceback. A CJK path segment still counts (those links are real).
    t = text.strip()
    return bool(re.match(r"^https?://\S+$", t, re.I)) and not re.search(r"[\x00-\x1f\x7f-\x9f]", t)


def filename_from_url(url: str) -> str:
    """A usable local name for a linked script, keeping the stem the user typed."""
    tail = urllib.parse.urlparse(url).path.rsplit("/", 1)[-1]
    name = urllib.parse.unquote(tail).strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)[:120]
    if not name or name == ".":
        name = "downloaded_script"
    if not name.lower().endswith(DOWNLOAD_EXT):
        name += ".lua"          # query-stripped paths often have no extension
    return name


def blocked_response(content_type: str, body: bytes) -> str:
    """Return '網頁' when these bytes are a site page rather than a script.

    The markup test is anchored at the first non-blank byte, and word matching is
    not used at all: a Lua file may contain '<html>' or 'Access denied' inside a
    string, but no Lua/Luau source or bytecode can *start* with markup, so this
    cannot refuse a real download.
    """
    if "html" in (content_type or "").lower():
        return "網頁"
    head = body.lstrip(b"\r\n\t \xef\xbb\xbf").decode("utf-8", "ignore")[:32].lower()
    if head.startswith(("<!doctype html", "<html", "<head", "<body", "<!--", "<?xml")):
        return "網頁"
    return ""


PAGE_HINTS = [
    ("驗證頁", [r"cloudflare", r"cf-browser-verification", r"just a moment", r"captcha",
               r"verify you are a human", r"enable javascript"]),
    ("封鎖頁", [r"access denied", r"forbidden", r"\b403\b", r"not allowed", r"unauthorized", r"\b401\b"]),
    ("登入頁", [r"log ?in", r"sign ?in", r"oauth", r"password", r"登入", r"登錄"]),
]


def classify_page(body: bytes) -> tuple[str, str]:
    """(kind, evidence) for an HTML response, so the user knows what to do next.

    Diagnosis only: nothing here changes the request we send, so a link the site
    refuses stays refused. Each label quotes the word it matched on.
    """
    text = body.decode("utf-8", "ignore")[:200_000].lower()
    for label, patterns in PAGE_HINTS:
        for pat in patterns:
            m = re.search(pat, text)
            if m:
                return label, m.group(0)
    return "一般網頁", ""


def head_snippet(body: bytes, limit: int = 120) -> str:
    """The first bytes as one printable line - the fastest way to spot a wrong URL."""
    flat = " ".join(body[:4096].decode("utf-8", "ignore").split())
    flat = "".join(c if 32 <= ord(c) < 127 or ord(c) > 0x2000 else "?" for c in flat)
    return flat[:limit] + ("..." if len(flat) > limit else "")


# the sentence the reports start this line with, so the advice block can tell a refusal
# answer apart from a page or a 404 without reading anything between the lines
REFUSAL_HEAD = "伺服器回的是它自己的拒絕句, 不是腳本"

# a refusal answer is short; past this we are reading a script and stay out of its way
REFUSAL_MAX_BYTES = 4096


def no_program_in(body: bytes) -> str:
    """The server's own sentence when these bytes hold no Lua program, else ''.

    A protected script's host can answer 200 with a one-line comment ('-- bad: 缺少设备标识')
    or 410/403 with a Lua error call ('error("[RJR] 下发链接已失效",0)'), and both parse as
    perfectly good Lua source: before this, the refusal was saved, run through the pipeline
    and delivered as a success whose header claimed it was the input script. Requiring every
    non-comment line to be that single call is what keeps a real script that merely contains
    an error("...") from being refused.
    """
    if not body or len(body) > REFUSAL_MAX_BYTES:
        return ""
    text = body.decode("utf-8", "ignore")
    statements = [line.strip() for line in text.splitlines()
                  if line.strip() and not line.strip().startswith("--")]
    if len(statements) > 1:
        return ""
    if statements and not re.fullmatch(
            r"""error\s*\(\s*(?:'[^']*'|"[^"]*")\s*(?:,\s*[-+]?\w+\s*)?\)""", statements[0]):
        return ""
    return " ".join(text.split())[:200]


def refusal_report(content_type: str, body: bytes, sentence: str) -> str:
    """Why a response that carries no program is not a script worth restoring."""
    return "\n".join([
        f"{REFUSAL_HEAD}: {sentence}",
        f"Content-Type: {content_type or '未標示'}",
        f"大小: {len(body):,} bytes",
        f"原文開頭: {head_snippet(body) or '(空)'}",
        "這一檔沒有任何程式在裡面（只有註解，或只有那一句 error 呼叫），"
        "所以沒有東西需要還原；存成 .lua 再拖進來，交出來的還是同一句話。"])



def diagnose(content_type: str, body: bytes) -> str:
    """A multi-line explanation of a non-script response, for the report box."""
    label, hint = classify_page(body)
    lines = [f"伺服器回傳的是網頁而不是腳本 (看內容像{label})"]
    if hint:
        lines.append(f"判斷線索: 內容裡出現 {hint}")
    lines.append(f"Content-Type: {content_type or '未標示'}")
    lines.append(f"大小: {len(body):,} bytes")
    lines.append(f"開頭: {head_snippet(body) or '(空)'}")
    return "\n".join(lines)


def download_failure(e: urllib.error.HTTPError) -> str:
    """Why an HTTP error is worth showing: code, reason, and what the body says."""
    body = b""
    try:
        # an HTTPError built without a body (or by hand in the tests) has no readable fp
        body = (e.read() or b"")[:8192]
    except (OSError, ValueError, AttributeError, TypeError):
        pass
    lines = [f"伺服器拒絕回應: HTTP {e.code} {e.reason}"]
    if body:
        refusal = no_program_in(body)
        if refusal:
            # a refusal sentence is not a web page, and calling it one would send the user
            # to the browser for a file the server has already said it will not send
            lines.append(f"{REFUSAL_HEAD}: {refusal}")
        else:
            label, hint = classify_page(body)
            lines.append(f"回應內容像{label}" + (f" (線索: {hint})" if hint else ""))
        lines.append(f"開頭: {head_snippet(body)}")
    if e.code in (403, 429) and b"rate limit" in body.lower():
        lines.append("這是 GitHub 未登入的每小時額度用完了(60 次), 不是這個倉庫擋你。"
                     "稍後再試, 或先把要還原的檔案放成資料夾用批次模式; "
                     "要拉大額度可以自己設 GITHUB_TOKEN 環境變數(只用在 api.github.com 的列表)。")
    return "\n".join(lines)


def _urlopen(request):
    return urllib.request.urlopen(request, timeout=30)


# RFC 3986 characters that may appear literally in a path or query; '%' is in the list so a
# link that is already percent-encoded is not encoded twice into %2520.
_URL_KEEP = "/%:@&=+$,;?*-_.!~'()"


def iri_to_url(url: str) -> str:
    """Turn a pasted link into bytes http.client can put on the wire.

    Chinese file names are normal in the links this user copies, and http.send() encodes the
    request line as latin-1: a raw 中文 path raised UnicodeEncodeError and the whole fetch
    came back as a codec complaint. Percent-encoding the path and query is what a browser
    does with the same link, and it leaves an ASCII link unchanged."""
    p = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit((p.scheme, p.netloc,
                                    urllib.parse.quote(p.path, safe=_URL_KEEP),
                                    urllib.parse.quote(p.query, safe=_URL_KEEP), p.fragment))


def download_url(url: str, folder: Path, opener=None) -> tuple[Path | None, str]:
    """Fetch a directly reachable link into folder and return (path, '').

    One plain GET with the honest USER_AGENT above and nothing else: we do not
    try an executor's identity, and we do not retry with a different one. A site
    that only serves approved executors gets a clear report back, so the caller
    can tell the user to save the file locally instead.
    """
    url = url.strip()
    # Building the Request is inside the try: urllib raises ValueError for a malformed URL,
    # and http.client raises its own InvalidURL (a plain Exception, not a ValueError) before
    # the socket is even opened - either one used to end the run with a traceback.
    try:
        request = urllib.request.Request(iri_to_url(url),
                                         headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        with (opener or _urlopen)(request) as response:
            data = response.read(MAX_DOWNLOAD_BYTES + 1)
            content_type = response.headers.get("Content-Type", "")
            final_url = response.geturl()
    except urllib.error.HTTPError as e:
        return None, download_failure(e)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError,
            http.client.HTTPException) as e:
        return None, f"連線失敗: {getattr(e, 'reason', e) or e}"
    if not data:
        return None, "下載到的內容是空的"
    if len(data) > MAX_DOWNLOAD_BYTES:
        return None, f"檔案超過 {MAX_DOWNLOAD_BYTES // (1024 * 1024)} MB 上限"
    why = blocked_response(content_type, data)
    if why:
        return None, diagnose(content_type, data)
    refusal = no_program_in(data)
    if refusal:
        return None, refusal_report(content_type, data, refusal)
    # the file is already in memory at this point; a folder that cannot hold it (a full
    # disk, a read-only share, a name Windows refuses) must still be a sentence, not a
    # traceback with the user's downloaded script lost
    try:
        folder.mkdir(parents=True, exist_ok=True)
        stem = Path(filename_from_url(final_url or url)).stem
        target, i = folder / f"{stem}.lua", 2
        while target.exists():
            target = folder / f"{stem} ({i}).lua"
            i += 1
        target.write_bytes(data)
    except OSError as e:
        return None, f"抓到了但存不下: {e.strerror or e}"
    return target, ""


def report_blocked(url: str, why: str) -> None:
    lines = (why or "").splitlines() or [""]
    shown = redact_url(url)
    print("=" * 62)
    print(f"[連結] {visible(shown)}")
    if shown != url.strip():
        print("[連結] （網址裡的憑證參數已遮罩；實際抓取用的連結完全沒有被改，")
        print("[連結]   要改連結請重新貼一次，不要在這一行複製。）")
    for i, line in enumerate(lines):
        print(f"[連結] {'抓不下來: ' if i == 0 else '        '}{line}")
    # Say which identity we sent: the user can then see this was a plain honest GET,
    # not a failed disguise, and a site owner can tell them exactly what it wants.
    print(f"[連結] 我們發出的身份 (User-Agent): {visible(USER_AGENT)}")
    if any(line.startswith(REFUSAL_HEAD) for line in lines):
        # the generic "save it from a browser" advice is the wrong next step here: the
        # browser gets the same sentence, so say where the line is instead of sending
        # the user around it
        print("[連結] 上面那行引用的是伺服器自己回的原文，我們沒有加註或推測。")
        print("[連結] 這代表這一刻這個連結不會交出腳本，能接的是：")
        print("[連結]   1) 在你的載入流程重新取一份載入代碼／連結，再貼進這裡;")
        print("[連結]   2) 若它要的是遊戲內環境綁定的身分參數 (hwid／job／place)，我們不會偽造，")
        print("[連結]      也不會冒用別人的授權身份 —— 停在這裡是刻意的;")
        print("[連結]   3) 你手上有已經存下來的混淆檔，直接拖檔案給工具，那條路不需要這個伺服器。")
    elif "404" in lines[0]:
        print("[連結] 404 是「那個位置沒有這個檔案」: 網址貼錯、分支改名或檔被移除，")
        print("[連結] 跟網站只讓執行器載入是兩回事。先確認路徑與分支，或改貼")
        print("[連結] github.com/擁有者/倉庫/tree/分支/資料夾，工具會列清單逐檔抓。")
    else:
        print("[連結] 這種連結是網站刻意只讓指定的執行器載入, 正常下載會被擋。")
        print("[連結] 工具不會偽裝成執行器去繞過保護, 請改用其中一種方式:")
        print("[連結]   1) 在瀏覽器開這個連結, 把檔另存成 .lua 再拖進工具;")
        print("[連結]   2) 在你的執行器裡 run 一次後匯出/存檔, 再拖進來;")
        print("[連結]   3) 換一個公開直連 (GitHub raw、CDN 上的 .lua、貼上去的 raw 檔);")
        print("[連結]   4) 整倉庫要抓就貼 GitHub 網頁連結 (含 /tree/分支/資料夾), 工具會列出裡面所有 .lua 逐檔抓。")
    print("=" * 62)


DESKTOP_SUFFIX = "_反混淆.lua"
ORIGINAL_SUFFIX = "_原始混淆.lua"


def desktop_dir(override: str | None = None) -> Path | None:
    """The Desktop the user actually sees (OneDrive redirection included)."""
    if override:
        folder = Path(override).expanduser().resolve()
        folder.mkdir(parents=True, exist_ok=True)
        return folder
    try:
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as h:
            raw, _ = winreg.QueryValueEx(h, "Desktop")
        folder = Path(os.path.expandvars(str(raw)))
        if folder.is_dir():
            return folder
    except (OSError, ImportError):
        pass
    folder = Path.home() / "Desktop"
    return folder if folder.is_dir() else None


def desktop_target(folder: Path, stem: str, suffix: str = DESKTOP_SUFFIX) -> Path:
    """<name>_反混淆.lua, never overwriting what is already on the Desktop."""
    target = folder / f"{stem}{suffix}"
    i = 2
    while target.exists():
        target = folder / f"{stem} ({i}){suffix}"
        i += 1
    return target


def desktop_pair(folder: Path, stem: str) -> tuple[Path, Path]:
    """The two Desktop names for one run: the lift and the untouched original.

    They share one "(2)" index so a repeat run cannot leave the pair numbered
    apart, which is how the user tells the two copies of the same script apart.
    """
    i = 1
    while True:
        tag = "" if i == 1 else f" ({i})"
        lifted = folder / f"{stem}{tag}{DESKTOP_SUFFIX}"
        original = folder / f"{stem}{tag}{ORIGINAL_SUFFIX}"
        if not lifted.exists() and not original.exists():
            return lifted, original
        i += 1


def prepare_out_dir(raw: str | Path) -> Path | None:
    """Create the folder this run promised under `--out`, or say in one line why it cannot.

    `--out` is the one path the user types by hand, and it went straight to `mkdir()`:
    pointing it at an existing file raised FileExistsError and a drive or share that is not
    there raised FileNotFoundError, both as a Python traceback. Returning None with the
    message already printed keeps a single file, a folder batch, the watch inbox and a
    downloaded link on the same wording.
    """
    path = Path(raw)
    try:
        path.mkdir(parents=True, exist_ok=True)
        return path
    except FileExistsError:
        print(f"[X] 輸出目錄不能用: {path} 已經是一個檔案, 不是資料夾")
    except OSError as e:
        print(f"[X] 輸出目錄不能用: {path} ({e.strerror or e})")
    print("    請給一個資料夾路徑, 例: --out output   (這一次沒有寫入任何檔案)")
    return None


def _norm(p: Path) -> str:
    """One spelling for one path: absolute, without `..`, in the case this system uses."""
    return os.path.normcase(os.path.abspath(str(p)))


def under(path: Path, folder: Path) -> bool:
    """Whether this file sits inside that folder.

    `--out` is whatever the user typed - a relative `output`, a path with `..` in it, a drive
    letter in the other case - while the files come from walking the dropped folder, so both
    sides are put through the same normalisation before they are compared. Normalising by hand
    keeps this a string test: the batch walk can pass thousands of paths through here and
    asking the filesystem about every one of them is what makes a network folder crawl.
    """
    try:
        return _norm(path).startswith(_norm(folder) + os.sep)
    except (OSError, ValueError):
        return False


def results_folder(out_dir: Path, root: Path) -> Path | None:
    """The folder this run writes into, but only when it sits inside the dropped folder.

    Files in there are results a previous run produced, and re-dropping the folder used to feed
    them back in as inputs. `--out` being the dropped folder itself or somewhere above it is the
    ordinary way to say "put the results next to my scripts", so there is nothing to exclude and
    this says so by returning None.
    """
    if not out_dir.is_dir() or not root.is_dir():
        return None
    return out_dir if under(out_dir, root) else None


def place_names(result: Path, src: Path | None) -> list[str]:
    """The names one tool's own result may take inside `--out`, most informative first.

    The built-in pipeline names its file after the input's stem, so `game.lua` and `game.txt` in
    one dropped folder both come out as `game.out.lua`, and the second landed as `game.out (2).lua`
    - right bytes, but nothing in that folder says which script any file is. Carrying the input's
    own extension is the spelling the Node side already uses for this same collision, and it is
    the only case where two inputs can share a name: two `x.lua` in different subfolders stay on
    the `(2)` path, because renaming those would say nothing a reader could use.
    """
    names = []
    if (src is not None and result.name.startswith(src.stem + ".")
            and src.suffix.lower() != result.suffix.lower()):
        names.append(src.name + result.name[len(src.stem):])
    names.append(result.name)
    names += [f"{result.stem} ({i}){result.suffix}" for i in range(2, 21)]
    return names


# The folders this run was told to deliver into and could not. A copy that fails must not cost the
# restore itself (the result still sits where the tool wrote it, and the `[OK]` line names that
# path), but it must not leave the closing `[輸出] <dir>` line standing as a promise either.
#
# Measured 2026-10-12 (scratch/p504_probe265_batchdenied.log, case H): `--out` a folder that exists
# and refuses new files - what 受控資料夾存取, a read-only share or a full disk look like; here an
# `icacls /deny *SID:(WD,AD)` whose stat / read / listdir still answer normally. `prepare_out_dir`
# cannot see it, because `mkdir(exist_ok=True)` on an existing folder succeeds, so the run went
# ahead, printed `[OK] <real path>`, silently kept every copy out of the promised folder, and still
# closed with `[總結] 1/1 成功` and `[輸出] <那個空資料夾>`. One notice per folder, because a 200-file
# batch that prints 200 identical lines teaches nothing.
out_refused: dict[Path, str] = {}


def note_out_refused(folder: Path, e: OSError, where: str = "") -> None:
    """Say once, in the run's own words, that this promised folder refused the write."""
    if folder in out_refused:
        return
    out_refused[folder] = e.strerror or type(e).__name__
    print(f"[!] 這個輸出目錄拒絕新增檔案: {folder}（{out_refused[folder]}）")
    print("       常見原因: 受控資料夾存取（Defender）、唯讀磁碟機或共用、磁碟已滿、這個資料夾不屬於你。")
    # `where` is not decoration: the last-resort copy runs when NO tool handed anything over, so
    # there are no `[OK]` lines above to point at and the default sentence would describe a result
    # this run never had.
    print("       " + (where or "還原本身沒有失敗: 上面每一行 [OK] 寫的就是結果實際所在的位置, 直接開那裡就有。"))


def place_in_output(result: Path, out_dir: Path, src: Path | None = None) -> Path:
    """Put a tool's own result inside the folder this run promised (`--out`).

    The built-in pipeline writes next to the file it was given (`<輸入檔旁>/deob_output/`),
    which is not where the `[輸出]` line points and not the `output/` folder the .bat opens
    after a run, so the winner used to be somewhere the user was never told about. Copying
    it is additive: the tool's own file is left exactly where it is, and nothing is moved or
    deleted. Two different results that share a name (a folder batch with `a\\x.lua` and
    `b\\x.lua`) get the "(2)" treatment instead of one overwriting the other.
    """
    try:
        if result.parent.resolve() == out_dir.resolve():
            return result
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in place_names(result, src):
            target = out_dir / name
            if target.is_file():
                if filecmp.cmp(target, result, shallow=False):
                    return target         # the same result is already sitting there
                continue
            if target.is_dir():
                # measured 2026-10-11: a folder on this name is a taken slot, not a free one.
                # `.is_file()` says no and the copy below then dies with IsADirectoryError, which
                # the `except OSError` turns into "leave it where the tool wrote it" - so one
                # folder anywhere in the chain silently kept the winner out of the folder the run
                # had just promised the user, instead of trying the next name.
                continue
            shutil.copyfile(result, target)
            return target
    except OSError as e:
        note_out_refused(out_dir, e)
        return result                 # a failed copy must not cost the restore itself
    return result                     # 20 names all taken: leave it where the tool wrote it


# One batch shares one `--out` folder, and two inputs can ask for the same result name:
# `game.lua` beside `game.txt` are two scripts, but both spell the plain-stem answer
# `game_<tool>.lua`, so the second input wrote over the first. The run still printed two
# `[OK]` lines and `[輸出] <folder>` for a folder that then held one file - and that file was
# the second input's bytes under a name the first input had been reported with.
claimed_out: dict[Path, Path] = {}


def _out_free(cand: Path, src: Path, key: str) -> bool:
    if claimed_out.get(cand) not in (None, src):
        return False                    # another input took this name earlier in the run
    if cand.is_dir():
        return False                    # measured 2026-10-11: a folder here is not a free slot
    # a name already on disk may be an earlier run's answer for a *different* file, and the
    # bare stem is the only spelling two inputs can share: `game_<tool>.lua` is reusable by
    # `game.lua`, never by `game.txt`. A name that carries this file's own extension can only
    # have come from this file, so re-dropping the same script still overwrites its own result
    # instead of piling up `(2)` copies.
    return not cand.exists() or cand.name != f"{src.stem}_{key}.lua" or src.suffix.lower() == ".lua"


def claim_out(out_dir: Path, src: Path, key: str) -> Path:
    """Where this input's result for `key` goes, without taking another input's file."""
    cand, i = out_dir / f"{src.stem}_{key}.lua", 0
    while not _out_free(cand, src, key):
        i += 1
        cand = out_dir / (f"{src.name}_{key}.lua" if i == 1 else f"{src.stem} ({i})_{key}.lua")
    claimed_out[cand] = src
    return cand


def original_in_out(out_dir: Path, src: Path) -> Path | None:
    """Make the user's own bytes available in the folder this run promised.

    A text file that nothing could lift still arrives with our header explaining it, but a
    file every tool refused (a truncated .luac, where each engine stopped at the same missing
    bytes) used to leave the folder empty *after* the run printed `[輸出] <dir>`: a drag-and-drop
    user got a wall of errors and no file at all. Copying the original is the one thing this
    can honestly do - bytecode cannot take a `-- ` comment header in front of it without
    becoming invalid bytecode, so the copy carries no claim, and its bytes are the input's.
    Reuses an existing identical file, so re-dropping the same script never grows ` (2)`
    copies of it. Returns None only when even this failed.
    """
    try:
        size = src.stat().st_size
        for p in sorted(out_dir.iterdir()):
            try:
                if p.is_file() and p.stat().st_size == size and filecmp.cmp(p, src, shallow=False):
                    return p
            except OSError:
                continue
        target, i = out_dir / src.name, 2
        while target.exists():
            target = out_dir / f"{src.stem} ({i}){src.suffix}"
            i += 1
        shutil.copyfile(src, target)
        return target
    except OSError as e:
        note_out_refused(out_dir, e,
                         f"這一次要放進這個目錄的是您的原檔, 沒有任何工具交出新結果; "
                         f"您的檔還在丟進來的地方: {src}")
        return None


def restore_status(path: Path) -> str:
    """The status token the Node pipeline wrote in the output header, or ''."""
    m = re.search(r"^-- Devirtualization status: (\w+)",
                  "\n".join(read_header_lines(path, 400)), re.M)
    return m.group(1) if m else ""


UNPROVEN_STATUS_RE = re.compile(r"^-- Devirtualization status: (\w+)([^\r\n]*)")
LIFT_SOURCE_RE = re.compile(r"^-- (?:lift source|提升來源):", re.I)
LIFT_KEY_RE = re.compile(r"^[A-Za-z0-9_.-]{1,32}$")


def cap_unproven_lift(path: Path, source: str, artifacts: dict,
                      origins: dict | None = None) -> bool:
    """Put the dispatcher's conservative cap on an external lift's own artifact.

    DEOB_LIFT_UNPROVEN only protects a later Node step. An external tool's raw output can be
    the last step, or outrank a later partial result while still claiming FULLY_RESOLVED.
    Cap it before scoring, without rewriting its program bytes or adding a second header.
    """
    if not source:
        return True
    try:
        data = path.read_bytes()
    except OSError as e:
        print(f"       [!] 無法讀取這一步的結果來加上安全狀態檔頭: {e} -> 這一步不交結果", flush=True)
        return False
    bom, encoding = b"", "utf-8"
    if data.startswith(b"\xff\xfe"):
        bom, encoding = b"\xff\xfe", "utf-16-le"
    elif data.startswith(b"\xfe\xff"):
        bom, encoding = b"\xfe\xff", "utf-16-be"
    elif data.startswith(b"\xef\xbb\xbf"):
        bom = b"\xef\xbb\xbf"
    try:
        text = data[len(bom):].decode(encoding, errors="surrogateescape")
    except UnicodeError:
        bom, encoding = b"", "utf-8"
        text = data.decode("utf-8", errors="surrogateescape")
    lines = text.splitlines(keepends=True)
    start = 1 if lines and lines[0].startswith("#!") else 0
    end, status_at, has_source = start, None, False
    while end < len(lines):
        line = lines[end].strip()
        if line and not line.startswith("--"):
            break
        status = UNPROVEN_STATUS_RE.match(lines[end].rstrip("\r\n"))
        if status and status_at is None:
            status_at = end
        if LIFT_SOURCE_RE.match(lines[end].rstrip("\r\n")) \
                and source.casefold() in lines[end].casefold():
            has_source = True
        end += 1
    state = UNPROVEN_STATUS_RE.match(lines[status_at].rstrip("\r\n")).group(1) \
        if status_at is not None else ""
    if state != "FULLY_RESOLVED" and has_source:
        return True
    shown = source if LIFT_KEY_RE.fullmatch(source) else "unnamed external lift"
    zh = status_at is None or "完全還原" in lines[status_at]
    note = (f"-- 提升來源: 外部靜態提升（{shown}）證明不了交回完整的程式；"
            "漏掉的語句不會由後續步驟補回，所以狀態封頂在「部分還原」。"
            if zh else
            f"-- lift source: external static lift ({shown}) cannot prove completeness; "
            'omitted statements cannot be recovered by later steps, so the status is capped '
            'at "partially resolved".')
    newline = "\r\n" if any(line.endswith("\r\n") for line in lines[start:end]) else "\n"
    if status_at is None:
        status_line = "-- Devirtualization status: PARTIALLY_RESOLVED (" \
            + ("部分還原" if zh else "partially resolved") + ")"
        prefix = [status_line + newline, note + newline]
        if end > start:
            # Own-report stripping must stop before the upstream engine's provenance.
            prefix.append("-- external lift report (upstream provenance follows):" + newline)
        lines[start:start] = prefix
    else:
        status_line = lines[status_at]
        if state == "FULLY_RESOLVED":
            lines[status_at] = status_line.replace("FULLY_RESOLVED", "PARTIALLY_RESOLVED", 1) \
                .replace("fully resolved", "partially resolved", 1) \
                .replace("完全還原", "部分還原", 1)
        if not has_source:
            if not lines[status_at].endswith(("\n", "\r")):
                lines[status_at] += newline
            lines.insert(status_at + 1, note + newline)
            if end > status_at + 1:
                lines.insert(status_at + 2,
                             "-- external lift report (upstream provenance follows):" + newline)
    try:
        updated = bom + ("".join(lines).encode(encoding, errors="surrogateescape"))
        path.write_bytes(updated)
    except OSError as e:
        print(f"       [!] 無法把安全狀態檔頭寫入 {path.name}: {e} -> 這一步不交結果", flush=True)
        return False
    twins = 0
    for other in list(artifacts.get("source", [])) + list((origins or {}).values()):
        if other == path:
            continue
        try:
            if other.read_bytes() == data:
                other.write_bytes(updated)
                twins += 1
        except OSError:
            pass
    print(f"       [!] 外部靜態提升（{shown}）證明不了完整，交付檔已加上來源說明；"
          "完全還原封頂在部分還原"
          + (f"（連同 {twins} 份相同副本）" if twins else ""), flush=True)
    return True


def hint_stamp(hint: Path | None):
    """What a tool's own output file looks like right now, as something comparable.

    `None` when there is no such file. Two equal stamps mean the file did not change, which for
    a mode="own" step means *this step never wrote it* - see the check in the dispatch loop."""
    if hint is None:
        return None
    try:
        st = hint.stat()
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size)


# `run`'s caller in the dispatch loop knows what the tool's own output file looked like before
# the step started; a caller that does not pass anything (a direct call from a test, or from the
# chain path) gets the old "exit code only" reading rather than a check against an unknown.
PRE_UNSET = object()


# "stopped in an endless loop (truncated)" and friends are the sandbox's own words for
# where the run gave up. A partial restore without that reads as "almost done" when it
# can mean "never got past the first screen", so it is shown wherever we report partial.
# "finished" is the opposite case - it is what the sandbox prints when the trace ran to
# the end - and src/status.js already refuses to treat it as a stop reason before writing
# the header, so an unrestored file used to pair 「執行停在: finished」 with a place the run
# never got stuck. Same filter here, or the two halves disagree about the same field.
RUN_STATUS_RE = re.compile(r"run status: (.+)")
NOT_A_STOP_REASON = {"finished"}


def why_stopped(text: str) -> str:
    m = RUN_STATUS_RE.search(text or "")
    # visible() again here, even though src/traceout.js scrubs the same field before it is
    # written into the header: this reads a file, and a header from an older build - or one
    # someone typed - is not evidence that the bytes are display-safe.
    reason = visible(m.group(1)) if m else ""
    return "" if reason in NOT_A_STOP_REASON else reason


def restore_reason(path: Path) -> str:
    """Where the sandbox run gave up, as the pipeline copied it into the header."""
    return why_stopped("\n".join(read_header_lines(path, 1200)))


TRACEBACK_HEAD = "Traceback (most recent call last)"
FRAME_RE = re.compile(r'^\s*File "(?P<file>[^"]+)", line (?P<line>\d+), in \S+', re.M)
# A Python traceback ends with the one line that says why: `lifter.LiftError: could not find
# the VM loader (…)`. Requiring a dotted identifier and one of the exception suffixes before
# the colon keeps a truncated traceback (whose last line is another `File "…"` frame, or a
# bare `raise SomeError('x')` source line) from being read as a reason. It is a search rather
# than an anchor because a tool's last line can start with a control byte it emitted - the
# display rule spells that out either way, and losing the reason would punish the user for it.
EXCEPTION_RE = re.compile(r"[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning|Iteration): \S")


def engine_failure_reason(text: str) -> str:
    """The usable line out of what a tool wrote to stderr before it exited non-zero.

    This used to print the first 200 characters of the whole capture with every newline
    collapsed, so a tool that died with a Python traceback was reported as the word
    `Traceback`, the frame that called `main()`, and a sentence cut mid-path - measured
    2026-10-11 on the vendored Ferib step: `…line 128, in <` over three quarters of the line,
    while the reason was sitting on the last line nobody read (`could not find the VM loader
    (not a LuaObfuscator VM script?)`). For a traceback that is now the exception plus where
    it was raised; anything else keeps the old head, because a tool that prints one plain
    error line already prints the right thing first.
    """
    raw = _pipe_text(text)
    if TRACEBACK_HEAD not in raw:
        return visible(raw.strip())[:200]
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    reason = lines[-1] if lines else ""
    if not EXCEPTION_RE.search(reason):
        return visible(raw.strip())[:200]
    frames = list(FRAME_RE.finditer(raw))
    if frames:
        f = frames[-1]
        reason += f"（在 {Path(f['file']).name}:{f['line']}）"
    return visible(reason)[:200]


OPMAP_DIR: Path | None = None


def run_store(out: Path) -> str:
    """A fresh opcode-shuffle evidence file for THIS step, in a per-run temp folder.

    luau-decompiler's `--opmap-cache` pools independent readings of the shuffled opcode table
    and decodes against the pooled majority. Measured 2026-11-07 over the 29 Luau chunks this
    tree can see (scratch/p691_luau_cli/per_file_pool_ab.json): with the flag and an empty store
    one chunk goes 16,734 B -> 30,422 B of decompiled source, the other 28 are byte-identical,
    none gets smaller, and the same store path used twice in a row returns the same bytes. The
    file is therefore created empty for every step - a run that reused another file's readings
    would make one delivery depend on which file happened to be processed first, and this tool's
    promise is that the same input gives the same output.
    """
    global OPMAP_DIR
    if OPMAP_DIR is None:
        OPMAP_DIR = Path(tempfile.mkdtemp(prefix="deob-opmap-"))
        atexit.register(shutil.rmtree, OPMAP_DIR, ignore_errors=True)
    p = OPMAP_DIR / f"{Path(out).stem}.opmap.json"
    try:
        p.unlink(missing_ok=True)
    except OSError:
        pass
    return str(p)


class Tool:

    """An external tool that is actually usable on this machine right now.

    argv may contain the placeholders {input}, {output} and {runstore}.
    mode:
      "file"   - the tool writes {output} itself
      "stdout" - the tool prints the restored source; we capture it into {output}
      "own"    - the tool manages its own output folder (the Node pipeline);
                 success is exit code 0 only
    needs / produces describe which artifact flows in and out, so a bytecode
    front end can hand its decompiled source to the Node pipeline instead of
    the raw bytes it could never read. "any" accepts whatever we have.
    writes_along_input marks the tools that never take an output path: they
    invent one from the file they were given, so they must not be handed a
    user's file (see tool_input_path).
    unproven_lift marks an external static lift that cannot show its own result is
    complete - it has no answer card for a file it just un-obfuscated, so a statement
    it dropped and a statement it restored look identical to it. The finding travels to
    the next step as DEOB_LIFT_UNPROVEN so that step cannot report 完全還原 over bytes
    it never produced (#285, measured 2026-10-13 on leakd_prom: rc=0, empty warning
    list, 5 of a hand-written program's 10 statements in the delivered 243 bytes).
    """

    def __init__(self, key, label, argv, cwd=None, mode="file",
                 needs="source", produces=None, timeout=600, partial_exit=None,
                 writes_along_input=False, unproven_lift=False, stdin_line=None):
        self.key = key
        self.label = label
        self.argv = list(argv)
        self.cwd = Path(cwd) if cwd else BASE
        self.mode = mode
        self.needs = needs
        self.produces = produces
        self.timeout = timeout
        # deob.js --strict exits non-zero when the lift is only partial; that run
        # still produced a usable file and must not be thrown away.
        self.partial_exit = partial_exit
        self.writes_along_input = writes_along_input
        self.unproven_lift = unproven_lift
        # Ironbrew's beta CLI ignores argv and reads one command line from the console
        # instead, so the {input}/{output} pair travels as stdin (see expand_stdin).
        self.stdin_line = stdin_line

    def expand(self, src: Path, out: Path) -> list[str]:
        # Every child runs in tool.cwd, not in ours, so a path the caller typed relatively
        # would be resolved against the *tool's* folder. Measured 2026-10-07 on the
        # vendored ironveil sample: `--out iv` reached index.js as 'iv\obf_ironveil.lua',
        # it opened that name under deobfuscator/, answered ENOENT and step 1 was lost even
        # though the engine restores the file byte for byte. abspath - not resolve(), which
        # would touch the filesystem and rewrite junctions like the OneDrive Desktop.
        src, out = os.path.abspath(src), os.path.abspath(out)
        return [a.replace("{input}", src).replace("{output}", out)
                .replace("{runstore}", run_store(out)) for a in self.argv]

    def expand_stdin(self, src: Path, out: Path) -> str | None:
        """The console line a stdin tool reads instead of argv, or None."""
        if not self.stdin_line:
            return None
        src, out = os.path.abspath(src), os.path.abspath(out)
        return (self.stdin_line.replace("{input}", src).replace("{output}", out)
                .replace("{runstore}", run_store(out)) + "\n")

    def output_hint(self, src: Path) -> Path | None:
        """Where a mode="own" tool leaves its result (it picks the path itself)."""
        if self.key in NODE_PIPELINE_KEYS:
            return src.parent / "deob_output" / f"{src.stem}.out.lua"
        if self.key == "prometheus":
            return src.parent / f"{src.stem}_deobf.lua"
        return None


def _first(*paths: Path) -> Path | None:
    return next((p for p in paths if p.is_file()), None)


# The compiled tools (unluau, Moonsec) are published per platform: a Windows build is
# `win-x64/<name>.exe`, a Linux build `linux-x64/<name>` with no suffix at all. The
# discovery used to hardcode the Windows spelling, so on the other systems the bundled
# tools were simply invisible and the run fell back to the interpreters without saying
# why. The spellings live in signatures.json, which the Node launcher reads too.
PLATFORM = SIG["platform"]
ALL_RIDS = tuple(sorted({r for v in PLATFORM["rids"].values() for r in v}))


def _system_key(system: str) -> str:
    return "win32" if system.startswith("win") else ("darwin" if system == "darwin" else "linux")


def platform_candidates(system: str | None = None) -> tuple[tuple[str, ...], str]:
    """(runtime-identifier folders to look in, executable suffix) for a system name."""
    key = _system_key(system or sys.platform)
    return tuple(PLATFORM["rids"][key]), PLATFORM["exe_suffix"][key]


SKIPPED_TOOLS: list[str] = []


def _built_for(p: Path, system: str) -> bool:
    """Which system a published filename belongs to: Windows needs the `.exe`, Linux and
    macOS publish the bare stem. Nothing else in the tree counts as runnable here."""
    return p.name.lower().endswith(".exe") == system.startswith("win")


def _runnable(p: Path, system: str, access=os.access) -> bool:
    """Can a found binary actually be exec'd here? (a foreign build, or a download that
    never got its exec bit, is reported instead of spawned into an OSError). `access` is
    a parameter because Windows has no exec bit to test, and this branch still has to be
    reachable from the suite."""
    if not _built_for(p, system):
        return False
    if _system_key(system) == "win32":
        return True
    if not access(str(p), os.X_OK):
        SKIPPED_TOOLS.append(f"[!] {p} 沒有可執行權限，chmod +x 它才會被使用")
        return False
    return True


def apphost_dirs(tool_key: str, base: Path | None = None) -> tuple[list[Path], str]:
    """Where a bundled compiled tool sits, read from the same table the launcher uses.
    Relative to `base` (this project by default) so a test can point it at a fixture tree."""
    spec = PLATFORM["apphosts"][tool_key]
    root = (base or BASE) / "decompiler-tools"
    # the table uses forward slashes because it is JSON read by three readers
    return [root.joinpath(*d.split("/")) for d in spec["dirs"]], spec["stem"]


def _app_host(dirs: list[Path], stem: str, system: str | None = None,
              access=os.access, which=shutil.which):
    """(command argv, binary path) for a published CLI on this platform, or None with
    the reason left in SKIPPED_TOOLS. A .NET build without an apphost for us still runs
    through `dotnet <name>.dll` when dotnet is installed."""
    rids, exe = platform_candidates(system)
    names = list(dict.fromkeys([stem + exe, stem, stem + ".exe"]))
    mark = len(SKIPPED_TOOLS)
    for d in dirs:
        for sub in [d / r for r in rids] + [d]:
            for name in names:
                p = sub / name
                if not p.is_file() or not _built_for(p, system or sys.platform):
                    continue
                if _runnable(p, system or sys.platform, access):
                    return [str(p)], p
            dll = sub / (stem + ".dll")
            if dll.is_file():
                dn = which("dotnet")
                if dn:
                    return [dn, str(dll)], dll
                SKIPPED_TOOLS.append(f"[!] {dll.name} 需要 dotnet 執行，本機沒有 dotnet -> 跳過 {stem}")
                return None
    # nothing runs here, but say what was on disk: a build for another system, or the
    # exec-bit case already noted, is the difference between "not bundled" and "bundled
    # and useless to you".
    foreign = [str(sub / n) for d in dirs
               for sub in [d / r for r in ALL_RIDS if r not in rids] + [d]
               for n in (stem + ".exe", stem) if (sub / n).is_file()]
    # the exec-bit note is the actionable one, so it wins over "there is only another
    # platform's build here" when both are true.
    if foreign and len(SKIPPED_TOOLS) == mark:
        SKIPPED_TOOLS.append(f"[!] {stem} 只找到其他平台的版本（此系統跑不了）: "
                             f"{', '.join(foreign[:2])}")
    return None


def provision(ids: list[str]) -> int:
    """Ask the Node launcher to fetch missing tools from their official sources."""
    node = shutil.which("node")
    launcher = BASE / "auto_tool_launcher.js"
    if not node or not launcher.is_file():
        print("[X] 需要 node 與 auto_tool_launcher.js 才能自動抓取工具")
        return 2
    print("[抓取] 交給主管線: node auto_tool_launcher.js --provision " + " ".join(ids))
    try:
        return subprocess.run([node, str(launcher), "--provision", *ids],
                              cwd=str(BASE), timeout=1800).returncode
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"[X] {e}")
        return 1


def report_skipped() -> None:
    """Say out loud which bundled binaries this machine could not use. A tool that is
    present but silently ignored looks, to the person watching the cmd window, exactly
    like a tool that was never bundled."""
    while SKIPPED_TOOLS:
        print(SKIPPED_TOOLS.pop(0))


def discover_tools() -> list[Tool]:
    tools: list[Tool] = []
    SKIPPED_TOOLS.clear()
    bc = BASE / "decompiler-tools" / "1-bytecode-decompilers"
    de = BASE / "decompiler-tools" / "2-deobfuscators"
    got = BASE / "decompiler-tools" / "_downloaded"   # written by --provision

    node = shutil.which("node")
    if node:
        launcher = _first(BASE / "auto_tool_launcher.js")
        if launcher:
            tools.append(Tool("main_launcher", "主管線 (自動啟用 bundled 工具 + Luraph 去虛擬化)",
                              [node, str(launcher), "{input}"], mode="own", timeout=3600,
                              partial_exit=3))
        elif (BASE / "deobx.js").is_file():
            tools.append(Tool("main_deobx", "主管線 (deobx.js)",
                              [node, str(BASE / "deobx.js"), "{input}"], mode="own", timeout=3600,
                              partial_exit=3))

    dirs, stem = apphost_dirs("unluau")
    host = _app_host(dirs, stem)
    if host:
        tools.append(Tool("unluau", "Unluau - Luau 位元組碼 -> 源碼",
                          [*host[0], "{input}", "-o", "{output}"],
                          needs="bytecode", produces="source"))

    py = shutil.which("python") or shutil.which("python3")
    fork = _first(de / "luraph-v14x-v15-deobfuscator" / "deobfuscate.py")
    if fork and py:
        root = de / "luraph-v14x-v15-deobfuscator"
        # Named for what this script is, not for the folder it came in. `deobfuscate.py` is the
        # LuaObfuscator.com (Ferib) VM deobfuscator that the luraph-v14x-v15-deobfuscator repo
        # ships beside its own Luraph front end (Deobfuscator/deobf/deob.py); it looks for that
        # product's loader and stops with `could not find the VM loader (not a LuaObfuscator VM
        # script?)` on anything else - measured 2026-10-11 on all 11 Luraph v15 files in sample/
        # and on the repo's own bundled Luraph v15 sample (SON.LUA, 0.29s). Under its old label,
        # "Luraph v14.x/v15 fork", it was the second step of every Luraph plan, so every Luraph
        # run ended in a Python traceback and a 1/2 成功 that only ever meant the first step.
        # That repo's real Luraph engine is deliberately not wired in its place either: it runs
        # the input in a real Luau VM outside our Job Object (the rule at the static engines
        # below) and it is the upstream this dispatcher's own main pipeline was ported from, so
        # as a second step it could only re-run the first one. A person who wants to compare
        # against it can still name it: `--engine luraph_v14x_fork` on the Node side, which its
        # own engines.json line and the exported LURAPH_FORK_DIR still resolve.
        tools.append(Tool("ferib_deobf", "LuaObfuscator.com (Ferib) VM 靜態還原器 (python；"
                          "luraph-v14x-v15-deobfuscator 倉的 deobfuscate.py，認 LuaObfuscator 的殼、"
                          "不認 Luraph)",
                          [py, str(root / "deobfuscate.py"), "{input}", "-o", "{output}"],
                          cwd=root, timeout=1800))

    # PSU Obfuscator 4.0.A is the one brand the routing table names whose engine is NOT in the
    # folder we ship. The upstream (memcpython/PSU-Deobfuscator) carries no licence anywhere -
    # checked 2026-10-11 across the whole repo, README and package.json included, which also
    # marks it `private` - so it is neither vendored into the delivered zip nor fetched by
    # --provision. It is looked up under external/ beside this script, the folder a user fills
    # in themselves after reading the instruction src/signatures.json -> tool_order.absent_notes
    # prints. luaparse is checked beside cli.js because `node src/cli.js` dies at import
    # without it: "folder present, never npm-installed" is the failure mode this one has, and
    # naming the missing half is the only way to tell it apart from "you never put it here".
    # --check --bytecode is the pair the upstream README documents for a pure-static run; the
    # bytecode it leaves is then read by unluac_rs, which the same table row sequences next.
    ext = Path(os.environ.get("DEOB_EXTERNAL") or str(BASE / "external"))
    psu = ext / "PSU-Deobfuscator"
    psu_cli = psu / "src" / "cli.js"
    if psu_cli.is_file() and node:
        if (psu / "node_modules" / "luaparse" / "package.json").is_file():
            tools.append(Tool("psu_deobf",
                              "PSU Obfuscator 4.0.A 靜態 devirt (使用者自己放在 external/ 的 "
                              "PSU-Deobfuscator; 位元組碼輸出, 再交給 unluac-rs 反編譯)",
                              [node, str(psu_cli), "{input}", "--check", "--bytecode", "{output}"],
                              cwd=psu, needs="source", produces="bytecode", timeout=300))
        else:
            SKIPPED_TOOLS.append("[!] psu_deobf 找到了 " + str(psu_cli) + "，但同一個資料夾裡沒有"
                                 "裝好的 luaparse（找不到 " +
                                 str(psu / "node_modules" / "luaparse") +
                                 "）。在 PSU-Deobfuscator 裡跑一次 npm install 就能用。")

    mdirs, mstem = apphost_dirs("moonsec")
    moon = _app_host(mdirs, mstem)
    if moon:
        cmd, where = moon
        tools.append(Tool("moonsec", "MoonSec V3 deobfuscator (位元組碼輸出, 接著反編譯)",
                          [*cmd, "-dev", "-i", "{input}", "-o", "{output}"],
                          cwd=where.parent, needs="any", produces="bytecode", timeout=300))

    prom = _first(de / "Prometheus-Deobfuscator" / "pol.py")
    if prom and py:
        root = de / "Prometheus-Deobfuscator"
        tools.append(Tool("prometheus", "Prometheus v1 deobfuscator (產生 *_deobf.lua)",
                          [py, str(root / "pol.py"), "{input}"], cwd=root, mode="own",
                          timeout=600, writes_along_input=True))

    # Prometheus *V2* is a different program from the v1 tool above, and v1 makes a mess of
    # its input (it re-emits the file with its own markers, which is what used to happen to
    # the artifacts this folder's own [11] menu produces). The V2 deobfuscator is Lua, so it
    # needs an interpreter - the one bundled beside the obfuscator, or a lua/luajit on PATH -
    # and its own cli.lua puts '../../Prometheus/src' (relative to src/deob/) on
    # package.path, so the obfuscator source has to sit inside that folder. Checked here for
    # the same reason the Node launcher checks it: without the library it fails every file.
    v2root = de / "Prometheus-DeobfuscatorV2"
    v2cli = _first(v2root / "src" / "deob" / "cli.lua")
    v2lib = _first(v2root / "Prometheus" / "src" / "prometheus" / "parser.lua")
    v2lua = _first(*(de.parent / "3-obfuscators" / "Prometheus" / "bin" / n for n in
                     ("lua.exe", "lua"))) or shutil.which("lua") or shutil.which("luajit")
    if v2cli and v2lib and v2lua:
        # 240 s, not the 900 s we started with: measured 2026-10-07, the same engine turns a
        # 22 KB real Prometheus file around in 1 second, while a 3 KB one it cannot resolve
        # just spins (memory past 2.9 GB) until it is cut. The cap only ever costs the spin
        # case time it was not finishing in anyway; a drag-and-drop user waits four minutes,
        # not fifteen, before the main pipeline runs.
        tools.append(Tool("prometheus_v2", "Prometheus V2 deobfuscator (lua, 上游說認得 Vmify/常數陣;"
                                          " 2026-10-06 實測: Medium 檔的輸出仍帶 Tamper 檢查)",
                          [str(v2lua), str(v2cli), "{input}", "--out", "{output}"],
                          cwd=v2root, timeout=240))
    elif v2cli:
        SKIPPED_TOOLS.append("[!] prometheus_v2 需要 " + str(v2root / "Prometheus") +
                             " 裡面的 Prometheus 原始碼"
                             + ("" if v2lib else " (目前沒有)")
                             + ("" if v2lua else ", 以及一個 lua 5.1 執行器"))

    # LeakD's Prometheus deobfuscator (prostone4, MIT) rebuilds the program statically: its own
    # Lua 5.1 lexer/parser plus a CFG lifter, and it evaluates the VM's own data inside its
    # *bundled* JS interpreter (src/interp/) rather than handing the file to a runtime here.
    # That is why it passes the line above: there is no child_process, no socket and no host
    # eval anywhere in the 64 vendored files, the interpreter's stdlib is inert (os.time is a
    # constant, io.write goes to a buffer, load/loadstring are not provided at all) and every
    # run is step-bounded by upstream itself. It is also the reason our entry point is
    # restore.js and not upstream's bin/pdeobf.js: upstream answers rc=0 after writing a
    # 1-byte file (measured 2026-10-13 on a Strong sample), and because each planned step
    # reads the file the previous step produced, an empty "success" would take the original
    # script away from prometheus_v2 and the main pipeline. restore.js only reports success
    # when upstream's own warning list is empty and the result re-parses with at least one
    # statement; otherwise it writes nothing and the later engines see the untouched input.
    # What those two gates cannot check is completeness: measured 2026-10-13, a hand-written
    # 10-statement program came out of a Medium artifact with an empty warning list and its own
    # statements=5, and nothing in the 64 vendored files can tell that loss from a full lift.
    # So the file is marked unproven_lift below, which caps the next step's verdict, and
    # restore.js writes its own report at the top of what it delivers.
    lpd = _first(de / "LeakDPrometheusDeobf" / "restore.js")
    if lpd and node:
        tools.append(Tool("leakd_prom",
                          "Prometheus 靜態去虛擬化 (LeakD; node, 零 npm 相依; 自帶 Lua 5.1 "
                          "解析器與 VM 提升器, 只在上游自己回報「無未解出區塊」時才交檔; "
                          "它證明不了交回的是全部, 所以拿到它檔案的那一步狀態封頂在部分還原; "
                          "2026-10-13 實測: Medium 檔 20,971 B 還原出 261 B 可讀原始碼"
                          "（交出的檔案另自帶 5 行提升自報）, "
                          "兩支 Strong 檔被這道閘門拒絕、原封不動交給後面的引擎)",
                          [node, str(lpd), "{input}", "{output}"],
                          cwd=lpd.parent, produces="source", timeout=300,
                          unproven_lift=True))
    elif lpd:
        SKIPPED_TOOLS.append("[!] leakd_prom 需要 node, 這台機器找不到")

    prom_fixed = _first(de / "Prometheus-Deobfuscator-Fixed" / "bin" / "pdeobf.js")
    if prom_fixed and node:
        tools.append(Tool("prometheus_fixed",
                          "Prometheus Fixed 靜態第二讀者 (prostone4, MIT commit dbcc0a2a; "
                          "自帶 Lua parser/interpreter/VM lifter; 2026-11-29 實測: 凍結的 "
                          "22,686 B level-3 殼交回 435 B 可讀原始碼; 不在預設棒次列, 要 "
                          "--order prometheus_fixed,main_launcher 自己點名; 不執行輸入、不上網; "
                          "沒有等價性證明器, 證明不了沒漏語句, 交出檔自報部分還原)",
                          [node, str(prom_fixed), "{input}", "-o", "{output}"],
                          cwd=prom_fixed.parent.parent, produces="source", timeout=120,
                          unproven_lift=True))
    elif prom_fixed:
        SKIPPED_TOOLS.append("[!] prometheus_fixed 需要 node, 這台機器找不到")

    # ---- the four static deobfuscators vendored under decompiler-tools/ ----------
    # None of them runs the input: HerculesDeobfuscator parses the payload and rebuilds
    # source from its own opcode table, the three Node tools likewise only read text. That
    # is why they may be pointed straight at a stranger's file, which the built-in Luau
    # trace is not.
    #
    # This is the line a new engine has to pass to join the list below. Goofyscator
    # (GoofyscatorDeobfuscator) does NOT: its src/runtime/probe.js hands the input to a
    # local `lua` through spawnSync and reads the VM back out of the run, which happens
    # outside this program's Job Object and outside every guard here. It is registered in
    # engines.json with "detect": [] so nothing but an explicit --engine goofy can start it.
    hcd = _first(de / "HerculesDeobfuscator" / "hercules" / "deobfhercules_fixed" / "deobfhercules.py")
    if hcd and py:
        # --timeout 0 would disable their watchdog; we leave their own 30 s per-file limit
        # armed and keep ours larger, because on Windows theirs is the only thing that can
        # stop a pathological regex from running forever.
        tools.append(Tool("hercules_deobf",
                          "Hercules 靜態 deobfuscator (python 純標準函式庫; 認得 VM 與 "
                          "BytecodeEncoder, 2026-10-06 實測: 本夾 maximum 檔還原出 78 條頂層指令)",
                          [py, str(hcd), "{input}", "{output}"],
                          cwd=hcd.parent, produces="source", timeout=120))

    # Luast is the same kind of engine: restore.py opens the file as text and writes text back,
    # it never runs the input. It is our adapter, not upstream's entry point - upstream's own
    # `deobfuscate` command prints "successfully written to <path>", exits 0 and writes nothing
    # (measured 2026-10-12 on commit 4a674d6c, twice, with -o and with its default folder), and
    # what it really implements is the analysis layer restore.py drives. The contract that keeps
    # it honest is exit 1 with NO output file when the input has no foldable pool read, so a
    # table that merely looks like a constant pool (our own deobx.js parses as a 2-slot one) is
    # refused instead of being handed back with our header on it. See SOURCE.txt for the rest.
    # One measured trap shaped the adapter: folding a read that the generator used as an
    # assignment target or as a call/index/method/field PREFIX produces text that does not
    # compile (`"WalkSpeed", 2, ... = ...`), so restore.py only replaces reads in value
    # position - 386 of the sample's 537 reads, not 491.
    lua_restored = _first(de / "LuastDeobfuscator" / "restore.py")
    if lua_restored and py:
        tools.append(Tool("luast",
                          "Luast 常數池就地還原 (python 純標準函式庫; 把被當成值使用的 pool[i] 讀取"
                          "換成它自己的字面值, 386/537 處; 前綴與開機置換語句不動, level 2/3 的"
                          "字串加密這版不解)",
                          [py, str(lua_restored), "{input}", "{output}"],
                          cwd=lua_restored.parent, produces="source", timeout=300))

    # MoonVeil is the brand this project could previously only *name* (#279): the detector's
    # rows exist, but no engine was ever wired, so every MoonVeil file fell straight through to
    # 主管線. This one devirtualizes the generator's v1.4.5 register VM (48 prototypes / 2,650
    # instruction slots on its own bundled sample, measured 2026-10-15 in 6.5 s, 49,246 B that
    # passes our luau-ast parse gate). Two things decide the shape of this registration line.
    # (1) Version honesty: `moonveil/cli.py` refuses anything whose banner is not 1.4.5 - fed a
    # real Luraph v15 file it exits 2 and writes no output file, so a wrong-brand input cannot
    # come back wearing this engine's name. MoonVeil 2.0.23 stays ungoverned by it.
    # (2) The lift is capped (#285/#288), because the engine's own proof is a trace comparison
    # it runs inside the official Luau CLI, and with the runtime bundled here that comparison
    # fails on the real sample at event 13 (original asks global `print`, recovered asks
    # `loadstring`) and the engine then refuses to write anything. We therefore pass
    # --no-verify and mark the row unproven_lift: what we can show is a parsed reconstruction,
    # not behavioural equivalence.
    # (3) Upstream writes no status line, so the row does not call its `python -m moonveil`
    # directly: it calls moonveil_lift.py, which is ours (standard library only) and puts the
    # `-- Devirtualization status:` header and the reason for the cap on top of the engine's
    # bytes. Its refusal contract is what lets 主管線 stay chained behind it: no file and a
    # non-zero code means the next step is handed the user's original, exactly as before.
    moonveil_main = _first(de / "MoonVeilDeobfuscator" / "moonveil" / "__main__.py")
    moonveil_lift = _first(de / "MoonVeilDeobfuscator" / "moonveil_lift.py")
    luau_runtime = _first(BASE / "bin" / ("luau" + platform_candidates()[1]))
    if moonveil_main and moonveil_lift and luau_runtime and py:
        tools.append(Tool("moonveil_deobf",
                          "MoonVeil v1.4.5 devirtualizer (python 純標準函式庫; 認得產生器的版本"
                          "橫幅, 把 register VM 提回 Luau 源碼, 2026-10-15 實測: 它隨附的 93,317 B "
                          "真樣本 15 秒交 49,246 B 並通過我們的解析閘門; 只吃 1.4.5, 2.0.23 它自己"
                          "拒絕、不交檔, 那一檔照舊交給主管線; 本機把它的行為追蹤驗證關掉"
                          "(--no-verify), 它證明不了交回的是全部, 所以交出的檔案自報部分還原, "
                          "後面的主管線只重排它、不再執行它)",
                          [py, str(moonveil_lift), "{input}", "{output}",
                           "--luau", str(luau_runtime), "--no-verify"],
                          cwd=moonveil_lift.parent, produces="source",
                          timeout=300, unproven_lift=True))

    # Axom (axom0022/moonveil-deobfuscator-byaxom, MIT, pinned 518e8546) is a bounded *static*
    # MoonVeil recovery tool for the whole v1.x / 2.x family, not only 1.4.5. Measured 2026-12-01
    # (p704): its bundled 117,525 B v1.2.2 sample comes back as 9,265 B of readable Lua that
    # passes bin/luau-ast.exe rc=0 - a sample the chain above could only name. It refuses the
    # harder v1.4.5 build (sample/raw-3.txt) and the 2.0.26 build cleanly (it detects the
    # version, finds no candidate that passes its readability gate, and writes no file). It
    # proves no equivalence, so it is capped and kept opt-in: `--order moonveil_axom`. Its
    # Python dependencies are vendored in _deps/ so nothing is installed at run time.
    axom_lift = _first(de / "AxomMoonveilDeobfuscator" / "axom_lift.py")
    axom_pkg = _first(de / "AxomMoonveilDeobfuscator" / "moonveil" / "__main__.py")
    if axom_lift and axom_pkg and py:
        tools.append(Tool("moonveil_axom",
                          "MoonVeil 全版本靜態還原器 Axom (python; 純靜態解析, 依產生器版本還原"
                          "v1.x/2.x; 2026-12-01 實測: 隨附 117,525 B v1.2.2 真樣本交 9,265 B 可讀"
                          "源碼並通過解析閘門; 對難建的 v1.4.5/2.0.26 樣本自拒不交檔; 它證明不了"
                          "交回的是全部, 所以交出的檔案自報部分還原; 依賴已 vendored 在 _deps/)",
                          [py, str(axom_lift), "{input}", "{output}"],
                          cwd=axom_lift.parent, produces="source",
                          timeout=900, unproven_lift=True))

    # Universal Lua Decompiler (ollieegg/luadecompiler, MIT, pinned 4be076ce), vendored
    # 2026-12-06. Measured in scratch/p708_universal_lua/: a 547 B 16-byte-rolling-XOR
    # obfuscated Lua source is lifted to a 3-line readable file whose decoded string is
    # byte-for-byte the original plaintext (the key table and decoder are removed), while
    # a plain file is refused by our wrapper (unchanged candidate -> rc=3). Its Path A is
    # pure-Python stdlib, offline, no execution of the input; its bytecode tiers call
    # bundled unluac binaries which we do not use here. It proves no equivalence on an
    # arbitrary file, so it is capped and opt-in: `--order universal_lua`.
    ul_lift = _first(BASE / "tools" / "universal_lua_lift.py")
    ul_cli = _first(de / "UniversalLuaDeobfuscator" / "decompile.py")
    if ul_lift and ul_cli and py:
        tools.append(Tool("universal_lua",
                          "通用 Lua 原始碼去混淆器 (python; MIT commit 4be076ce; 純標準函式庫, "
                          "靜態解 16-byte rolling XOR 字串表、string.char 級聯、_ENV 解析與 "
                          "unluac register 折疊, 不執行輸入、不上網; 2026-12-06 實測: 547 B "
                          "XOR 混淆原始碼解回原明文 3 行可讀檔; 證明不了交回的是全部, 所以 "
                          "自報部分還原; opt-in, 要 --order universal_lua)",
                          [py, str(ul_lift), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=180, unproven_lift=True))

    # obfio_deobf joined 2026-12-08 (p710): the obfuscator.io-debofuscator subpath of
    # memcpython/lua-deobfuscators (MIT, pinned e4432c20). It is the tree's first static
    # JavaScript deobfuscator for javascript-obfuscator / obfuscator.io output. Measured on
    # its bundled 68,590 B `samples/testing.js` it hands back 300+ B of readable JS with
    # the answer card's `return known text` and `Hello Bill` lines; a plain JS file is
    # refused (rc=3, no file). Its src/ has no eval, new Function, child_process or network
    # call, so it never executes the input. The wrapper's answer is not a proof that no
    # statement was dropped, so it is capped and opt-in: `--order obfio_deobf`.
    ob_cli = _first(de / "ObfioDeobfuscator" / "src" / "cli.js")
    ob_wrap = _first(BASE / "tools" / "obfio_lift.py")
    if ob_cli and ob_wrap and py and node:
        tools.append(Tool("obfio_deobf",
                          "obfuscator.io 靜態去混淆器 (memcpython/lua-deobfuscators, MIT, "
                          "commit e4432c20; Node.js 靜態解析/常數摺疊/字串陣列重組/Pro VM 還原, "
                          "上游原始碼沒有 eval、child_process 或網路呼叫, 不執行輸入、不上網; "
                          "2026-12-08 實測: 隨附 68,590 B 混淆 Sample 交回 300+ B 可讀 JS, "
                          "答案卡的 'return known text' 與 'Hello Bill' 都在; 證明不了交回的是"
                          "全部, 所以自報部分還原; opt-in, 要 --order obfio_deobf)",
                          [py, str(ob_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=300, unproven_lift=True))

    # yanto_v3 joined 2026-12-09 (p711): itscflat/yanto-v3-deobfuscator, GPL-3.0,
    # pinned 3b08a276. It is the tree's first static reader for the Yanto v3.0 Lua/Luau
    # protection suite. Measured on the frozen 22,686 B Prometheus dispatcher it emits
    # 43,111 B of reconstructed source with the runtime decoders honestly retained.
    # Upstream reports its own static simplification pass, but proves no equivalence,
    # so it stays capped at PARTIAL (`unproven_lift=True`). On 2026-12-10 (p712) it
    # was promoted to the first step of the prometheus verdict row: measured on the
    # frozen 22,686 B dispatcher, the default chain now carries 43,352 B of
    # structured text instead of the 2,016 B pass-through from leakd_prom alone.
    # The wrapper's named-opaque-dispatcher guard keeps plain files out.
    ya_cli = _first(de / "YantoV3Deobfuscator" / "dist" / "deobfuscator.py")
    ya_wrap = _first(BASE / "tools" / "yanto_lift.py")
    if ya_cli and ya_wrap and py:
        tools.append(Tool("yanto_v3",
                          "Yanto v3.0 靜態還原器 (itscflat/yanto-v3-deobfuscator, GPL-3.0, "
                          "commit 3b08a276; Python 純標準函式庫, 靜態重組 Prometheus/Yanto "
                          "分派器、常數池與字串解碼, 有界直譯只算資料解碼, 不執行輸入、不上網; "
                          "2026-12-09 實測: 凍結的 22,686 B 分派器殼交回 43,111 B 結構化"
                          "純文字(寄存器與 environment 查表仍在, Tamper 字串未解, 不是完全還原); "
                          "證明不了交回的是全部, 所以自報部分還原; Prometheus 品牌預設第一步"
                          "(也接受 --order yanto_v3 或 --all); 沒有等價性證明, 一律封頂部分還原)",
                          [py, str(ya_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=180, unproven_lift=True))

    # VoltFuscator (axom0022/voltfuscator-deobfuscator-byaxom, MIT, pinned b4ce9cac) is a
    # bounded *static* recovery tool for VoltFuscator v8 / v8.1 Lua/Luau output, a brand this
    # tree had no reader for. Measured 2026-12-04 (scratch/p706_voltfuscator_works.log):
    # its four small bundled samples recover byte-for-byte equal to upstream's outputs/
    # ground truth (314/380/251/374 B) with our status header, while the two large samples
    # and a plain Lua file are honestly refused (rc=2, no output). Pure Python stdlib,
    # no network, no execution of the input. It proves no equivalence, so it is capped and
    # kept opt-in: `--order voltfuscator`.
    vf_lift = _first(BASE / "tools" / "voltfuscator_lift.py")
    vf_engine = _first(de / "VoltFuscatorDeobfuscator" / "source" / "voltfuscatordeobfuscate.py")
    if vf_lift and vf_engine and py:
        tools.append(Tool("voltfuscator",
                          "VoltFuscator 靜態還原器 (python; MIT commit b4ce9cac; 純標準函式庫, "
                          "靜態解析 VoltFuscator v8/v8.1 的殼與字串池, 不執行輸入、不上網; "
                          "2026-12-04 實測: 隨附 4 支小樣本逐位元組等於上游 outputs/ 的答案, "
                          "兩支大樣本如實拒絕不交檔; 它證明不了交回的是全部, 所以交出的檔案"
                          "自報部分還原; opt-in, 要 --order voltfuscator)",
                          [py, str(vf_lift), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=600, unproven_lift=True))

    # Mainery-foxxie/bacon-deobfuscation release v1 (Apache-2.0), vendored 2026-12-14.
    # bgdeobf.exe file mode statically deobfuscates Bacon Guard / FORGE Luau scripts:
    # source audit confirms no network/exec in the CLI file path (fetch:: is bot-only), and
    # we never call --bot/--sandbox/--executor. The tools/bacon_deobf.py wrapper calls the
    # offline file mode and adds an honest PARTIALLY_RESOLVED header. On 2026-12-14 its output
    # on the vendored 178,551 B answer-card input was byte-for-byte equal (41,365 B, md5
    # 0e6bf625...) to the upstream expected source after stripping our header. One answer
    # card is not an equivalence proof, so the row is capped at PARTIAL like every unproven
    # lift. Opt-in only: it joins no tool_order row, runs only when named (--order bacon_deobf);
    # upstream fidelity is limited (README/verification report) and never claimed complete.
    bc_wrap = _first(BASE / "tools" / "bacon_deobf.py")
    bc_exe = _first(de / "BaconGuardDeobfuscator" / "bin" / "bgdeobf.exe")
    if bc_wrap and Path(bc_exe).is_file() and py and os.name == "nt":
        tools.append(Tool("bacon_deobf",
                          "Bacon Guard / FORGE 離線還原器 (Mainery-foxxie/bacon-deobfuscation, "
                          "Apache-2.0, release v1 預編譯 Windows x64, 已逐位元組 vendored 於 "
                          "2-deobfuscators/BaconGuardDeobfuscator/, asset sha256 24773a43… "
                          "與官方相符, 見該夾 SOURCE.txt; bgdeobf.exe 檔案模式靜態還原 "
                          "Bacon Guard / FORGE 保護, 原始碼稽核確認檔案路徑無網路／無執行輸入"
                          "(Discord --bot 與 --sandbox 永不呼叫); 外層 tools/bacon_deobf.py "
                          "加部分還原頭、拒空／同路徑／非 bacon 輸入. 2026-12-14 本樹實測: "
                          "隨附 178,551 B 答案卡輸入刨頭後 41,365 B 與上游期望原始碼逐位元組"
                          "相同(md5 0e6bf625…). 單一答案卡證明不了交回的是原來的整個程式, "
                          "交付封頂部分還原. 刻意不在任何棒次列裡, 要用 --order bacon_deobf,... 自己點名)",
                          [py, str(bc_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=600, unproven_lift=True))

    # Obscura 字串層靜態還原器（p738，我們自己寫的純標準函式庫工具）。Obscura 的
    # level 1/2/3 產物把明文放進 base64+xor 字串池，用一支自包含的純函式解密。
    # tools/obscura_lift.py 把那支函式**當資料重算**（不是 eval、不執行輸入），把
    # decode(pool[k],n,k) 呼叫替換回明文，加 PARTIALLY_RESOLVED/unproven_lift 檔頭。
    # 2026-12-21 凍結語料那支 5,414 B level-3 殼實測解出 15 個常數（sum=、fib10=、
    # idx=、unreachable、shadow、nil…），luau-ast 解析閘 rc=0。CFF、不透明謂詞、
    # 死碼與 VM 層都還在檔裡，prove 不了完整等價 -> 封頂 PARTIAL/unproven_lift。
    # 解密器認不出（例如 level 4/paranoid 的 register VM）就不交檔，不假裝還原。
    # 進 by_verdict.obscura 是因為這台有真實還原動作；訊號判據（signatures.obscura）
    # 完全沒動，檢測能力不變。
    ol_wrap = _first(BASE / "tools" / "obscura_lift.py")
    if ol_wrap and py:
        tools.append(Tool("obscura_lift",
                          "Obscura 字串池靜態還原器 (p738, 我們自己寫; 純標準函式庫, "
                          "把 base64+xor 解密函式當資料重算, 不執行輸入、不上網; "
                          "level 1/2/3 解出明文常數, 2026-12-21 凍結 5,414 B 樣本 15 個常數, "
                          "luau-ast 解析 rc=0; CFF/謂詞/VM 層未動, 證明不了完整等價, "
                          "交付封頂部分還原 PARTIAL/unproven_lift)",
                          [py, str(ol_wrap), "{input}", "{output}"],
                          cwd=BASE, needs="source", produces="source",
                          timeout=120, unproven_lift=True))

    # tonybolivar/luraph-deobfuscator-updated v0.2.0 (MIT, pinned 150772ed), vendored
    # 2026-12-15 under 2-deobfuscators/LuraphBufferDeobfuscator/ (SOURCE.txt written first).
    # It is the first static reader for the fingerprinted Luraph buffer-v1 VM (ASCII85/lzma
    # buffer, 8-byte XOR, ldexp doubles, register lift to Luau/Lua 5.1) and for one
    # WeAreDevs/Prometheus wrapper family. It never loads the input in a Lua runtime and
    # never contacts the webhook URLs its README mentions (those are what the analysed
    # malware does); the only subprocess is local `java -jar unluac.jar`. Its deps are
    # vendored in _deps so the archive needs no pip install. tools/luraph_buffer.py adds
    # an honest PARTIALLY_RESOLVED header. On 2026-12-15 its authored answer card (50 B
    # buffer-v1 payload `warn("hello oxygen")`) recovered the constant and produced
    # parse-gate-clean Luau source (scratch/p718_luraph_buffer_works.log). One authored
    # fixture is not an equivalence proof for arbitrary Luraph scripts (alpha, original
    # names/comments unavailable), so the row is capped at PARTIAL/unproven_lift.
    # Opt-in only: it joins no tool_order row, runs only when named (--order luraph_buffer).
    lb_wrap = _first(BASE / "tools" / "luraph_buffer.py")
    lb_pkg = de / "LuraphBufferDeobfuscator" / "_upstream" / "luraph_deobfuscator"
    if lb_wrap and (Path(lb_pkg) / "__init__.py").is_file() and py:
        tools.append(Tool("luraph_buffer",
                          "Luraph buffer-v1 / WeAreDevs 靜態還原器 (tonybolivar/"
                          "luraph-deobfuscator-updated v0.2.0, MIT commit 150772ed…, "
                          "已逐位元組 vendored 於 2-deobfuscators/LuraphBufferDeobfuscator/, "
                          "見該夾 SOURCE.txt; 本樹第一台讀 Luraph 指紋 buffer-v1 VM 的工具: "
                          "ASCII85/lzma buffer、8-byte XOR、ldexp double、暫存器提升回 Luau/"
                          "Lua 5.1; 也認一個 WeAreDevs/Prometheus wrapper 家族. 純靜態, "
                          "不在 Lua 執行環境跑使用者輸入、不上網(README 提到的 webhook 是它"
                          "分析的惡意程式做的), 唯一 subprocess 是本機 java -jar unluac.jar; "
                          "依賴已 vendored 在 _deps, 不需 pip. 外層 tools/luraph_buffer.py "
                          "加部分還原頭、拒空／同路徑／非 Luraph 輸入. 2026-12-15 本樹實測: "
                          "50 B 答案卡 payload 還原出常數 'hello oxygen' 並交出過解析閘門的 "
                          "Luau 原始碼(p718_luraph_buffer_works.log). alpha 版證明不了任意檔的"
                          "完整等價性、原名／註解不可得, 交付封頂部分還原. 刻意不在任何棒次列, "
                          "要 --order luraph_buffer,... 自己點名)",
                          [py, str(lb_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=600, unproven_lift=True))

    # goldzik1/luraph-deobfuscator v0.1.0 (MIT, commit 0aba9f72..., vendored 2026-12-23
    # under 2-deobfuscators/GoldzikLuraphDeobfuscator/, see SOURCE.txt). Partial evaluation
    # (first Futamura projection): lib/vm/bootstrap.js RUNS the protected script's bootstrap
    # inside its own isolated JavaScript mock host to obtain the decryption key, then evaluates
    # the interpreter loop per function. Because it executes the input (in a JS mock host,
    # outside this program's Job Object), it follows the goofy precedent: it joins NO tool_order
    # row, has no detect regex, is absent from --static-only, and can only be selected by an
    # explicit --order goldzik_luraph_deob,...; use it only on files you have the right to run.
    # The adapter tools/goldzik_luraph_deob.py never passes upstream --verify, caps PARTIAL /
    # unproven_lift, and refuses empty / same-path / non-Luraph inputs. 2026-12-23 measured:
    # upstream node test/run.js 46/46 files pass and an authored synthetic Luraph v15 fixture
    # (24,526 B) restores to complete readable Lua through luau-ast. No equivalence proof.
    gz_wrap = _first(BASE / "tools" / "goldzik_luraph_deob.py")
    gz_cli = de / "GoldzikLuraphDeobfuscator" / "deob.js"
    if gz_wrap and gz_cli.is_file() and py:
        tools.append(Tool("goldzik_luraph_deob",
                          "goldzik1/luraph-deobfuscator v0.1.0 (MIT commit 0aba9f72…, "
                          "已逐位元組 vendored 於 2-deobfuscators/GoldzikLuraphDeobfuscator/, "
                          "見該夾 SOURCE.txt; 偏求值 partial evaluation 去虛擬化 Luraph "
                          "v14.0–v15.2, 會在隔離 JS mock host 內執行輸入的啟動階段以取得"
                          "解密金鑰, 故比照 goofy: 不進任何棒次列、detect 留空、不在 "
                          "--static-only, 只能手動 --order goldzik_luraph_deob,... 點名, "
                          "請只用在自己有權執行的檔上; 外層 tools/goldzik_luraph_deob.py "
                          "永不帶 --verify、加部分還原頭、拒空／同路徑／非 Luraph 輸入. "
                          "2026-12-23 本樹實測: 上游 node test/run.js 46/46 檔通過, "
                          "自製合成 Luraph v15 夾具 24,526 B 還原出完整可讀 Lua 並過 "
                          "luau-ast 語法閘; 證明不了任意檔的完整還原, 無等價性證明, "
                          "交付封頂部分還原)",
                          [py, str(gz_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=600, unproven_lift=True))

    # Melodieshusband/IronBrew-Deobfuscator (Apache-2.0, commit b4e937ba...,
    # vendored 2026-12-24 under 2-deobfuscators/IronBrewStaticDeobfuscator/, see
    # SOURCE.txt). ironbrew2/ is a PURE STATIC deobfuscator for IronBrew 2 (base-36
    # LZW, XOR key + constant-tag parsing, bytecode deserialization, superoperator
    # splitting, Lua lifter): it never executes the protected script. However no
    # equivalence proof exists and our real-shell measurement still emits Lua 5.2
    # goto/label syntax with unresolved registers (r0/r2/r4...), failing the Lua 5.1
    # parse gate. So it joins NO tool_order row, has detect=[], is absent from
    # --static-only, and is selected only by explicit --order ironbrew_static_deob,...
    # The adapter tools/ironbrew_static_deob.py caps PARTIAL / unproven_lift and
    # refuses empty / same-path / nonexistent inputs. 2026-12-24 measured: freshly
    # generated IronBrew 2.7.0 shell (14,807 B) -> 466 B partial lift recovering
    # __index, setmetatable, tostring, print("sum=" ...). No equivalence proof.
    ibs_wrap = _first(BASE / "tools" / "ironbrew_static_deob.py")
    ibs_cli = de / "IronBrewStaticDeobfuscator" / "ironbrew2" / "deobfuscator.py"
    if ibs_wrap and ibs_cli.is_file() and py:
        tools.append(Tool("ironbrew_static_deob",
                          "Melodieshusband/IronBrew-Deobfuscator (Apache-2.0 commit b4e937ba…, "
                          "已逐位元組 vendored 於 2-deobfuscators/IronBrewStaticDeobfuscator/, "
                          "見該夾 SOURCE.txt; 純靜態 IronBrew 2 去虛擬化器, 不執行輸入, "
                          "故比照 opt-in: 不進任何棒次列、detect 留空、不在 --static-only, "
                          "只能手動 --order ironbrew_static_deob,... 點名; 外層 "
                          "tools/ironbrew_static_deob.py 加部分還原頭、拒空／同路徑／"
                          "不存在輸入. 2026-12-24 本樹實測: 現場生成 IronBrew 2.7.0 殼 "
                          "14,807 B 還原出 466 B 含 __index/setmetatable/print 的 "
                          "部分結果, 但仍帶 goto 標籤與未解析暫存器、過不了 Lua 5.1 "
                          "解析閘; 證明不了任意檔的完整還原, 無等價性證明, "
                          "交付封頂部分還原)",
                          [py, str(ibs_wrap), "{input}", "{output}"],
                          cwd=BASE, produces="source",
                          timeout=180, unproven_lift=True))


    # dondish/RustyLuaDec (MIT, pinned cf47558d) - a pure-Rust static parser for OFFICIAL
    # Lua 5.4 binary chunks, vendored 2026-12-15 under 1-bytecode-decompilers/RustyLuaDec/
    # (SOURCE.txt written first, upstream byte-for-byte). Lua 5.4 was a documented gap:
    # the tree's text readers target 5.1 / Luau. Upstream's own main.rs hard-codes one
    # bundled test chunk and only prints a header, so OUR Rust wrapper (wrapper/, upstream
    # untouched, release binary shipped in bin/) reads any input and emits a structural
    # report: header, recursive protos, constant pool and decoded u32 instruction stream.
    # tools/rusty_lua_dec_report.py checks the Lua 5.4 magic, rejects plain text and same
    # paths, redacts absolute source paths, and caps the verdict at PARTIAL/unproven_lift.
    # It reads statically (never executes input, never contacts the web). On 2026-12-15 a
    # real 398 B luac5.4 chunk yielded 2 protos / 30 instructions / 2 strings including
    # 'hello rusty 5.4' (scratch/p719_rusty_lua_dec_works.log); plain text was refused rc=3.
    # A structure listing is not executable source and reconstructs no statements, so it
    # is capped PARTIAL and opt-in only: it joins no tool_order row (--order rusty_lua_dec).
    rld_wrap = _first(BASE / "tools" / "rusty_lua_dec_report.py")
    rld_pkg = (BASE / "decompiler-tools" / "1-bytecode-decompilers" / "RustyLuaDec"
               / "_upstream" / "Cargo.toml")
    rld_exe = (BASE / "decompiler-tools" / "1-bytecode-decompilers" / "RustyLuaDec"
               / "bin" / ("rusty_lua_dec_cli.exe" if os.name == "nt" else "rusty_lua_dec_cli"))
    if rld_wrap and rld_pkg.is_file() and rld_exe.is_file() and py:
        tools.append(Tool("rusty_lua_dec",
                          "RustyLuaDec Lua 5.4 位元組碼結構讀者 (dondish/RustyLuaDec, "
                          "MIT commit cf47558d…, 逐位元組 vendored 於 "
                          "1-bytecode-decompilers/RustyLuaDec/, 見該夾 SOURCE.txt; "
                          "純靜態解析官方 Lua 5.4 位元組碼成檔頭＋遞迴 proto 樹: 常數池、"
                          "u32 指令流、上值、子原型、除錯資訊; 不執行輸入、不上網. 上游 "
                          "main.rs 只印內建答案卡檔頭, 我們自寫 Rust wrapper(上游零改動) "
                          "讀任意檔並瀉出結構報表, release 二進位隨包. 外層 "
                          "tools/rusty_lua_dec_report.py 檢查 magic、拒純文字／同路徑、"
                          "剝絕對路徑, 封頂部分還原. 2026-12-15 真 398 B luac5.4 檔交出 "
                          "2 protos/30 指令/2 字串(p719_rusty_lua_dec_works.log). "
                          "交出的是結構／反組譯報表不是可執行原始碼, 不重建語句, "
                          "證明不了任意 Lua 5.4 檔的完整等價性, 交付封頂部分還原. "
                          "刻意不在任何棒次列, 要 --order rusty_lua_dec,... 自己點名)",
                          [py, str(rld_wrap), "{input}", "{output}"],
                          cwd=BASE, needs="bytecode", produces="source",
                          timeout=600, unproven_lift=True))

    # NexusServices static VM deobfuscator (biggesttard/nexus-deobfuscator, MIT, pinned
    # f6729bfc), vendored 2026-12-16. A NEW brand absent from the tree before today:
    # the upstream `decompile` command is fully static (never executes the input, no
    # network; only its separate `verify` command uses lupa, which WE DO NOT CALL).
    # Three committed answer cards reproduce byte-for-byte (5146/5119/23689 B, all
    # rc=0, md5 equal to outputs/, scratch/p720 logs); plain text is refused rc=3.
    # tools/nexus_deobf.py checks the generator banner, rejects plain text / same
    # paths, redacts personal paths and caps the verdict at PARTIAL/unproven_lift.
    # Upstream is beta with no equivalence prover, so this is OPT-IN only: it joins
    # no default tool_order row (--order nexus_deobf).
    nx_wrap = _first(BASE / "tools" / "nexus_deobf.py")
    nx_pkg = (BASE / "decompiler-tools" / "2-deobfuscators" / "NexusDeobfuscator"
              / "_upstream" / "nexus_deobfuscator" / "cli.py")
    if nx_wrap and nx_pkg.is_file() and py:
        tools.append(Tool("nexus_deobf",
                          "NexusServices 靜態 VM 還原器 (biggesttard/nexus-deobfuscator, "
                          "MIT commit f6729bfc…, 逐位元組 vendored 於 "
                          "2-deobfuscators/NexusDeobfuscator/, 見該夾 SOURCE.txt; 認 "
                          "obfuscating.lol 產生器橫幅, 靜態解析 stack-VM 還原成結構化 "
                          "Lua/Luau, 不執行輸入、不上網(它的 verify 子命令用 lupa, 我們不呼叫). "
                          "外層 tools/nexus_deobf.py 查橫幅、拒純文字／同路徑、遮個人路徑, "
                          "封頂部分還原. 2026-12-16 三支上游真答案卡逐位元組相同、rc=0"
                          "(5146/5119/23689 B, p720 logs), 純文字 rc=3. "
                          "上游是 beta、證明不了任意檔的完整等價性, 交付封頂部分還原. "
                          "刻意不在任何棒次列, 要 --order nexus_deobf,... 自己點名)",
                          [py, str(nx_wrap), "{input}", "{output}"],
                          cwd=BASE, needs="source", produces="source",
                          timeout=600, unproven_lift=True))

    # LuaObfuscator static deobfuscator (biggesttard/luaobfuscator-deobfuscator, MIT, pinned
    # 201403aa), vendored 2026-12-17. A NEW author/repo and a distinct six-stage static engine
    # (detect -> CFF unflatten -> custom bytecode -> string table -> inline-VM lift -> recon)
    # for the luaobfuscator.com / lura.ph family, separate from the preexisting ferib_deobf.
    # Zero dependencies; the input is never executed and nothing touches the network. Its own
    # Chaotic-Evil answer card is reproduced byte-for-byte (192 B, md5 3d02f24a..., 29 upstream
    # tests pass, p721 logs), but there is no equivalence prover for arbitrary files.
    # tools/luaobf_deobf.py checks generator shape in the first 4096 bytes, rejects plain text /
    # same path / existing output / personal paths and caps the verdict at PARTIAL/unproven_lift.
    # Opt-in only: it joins no default tool_order row (--order luaobf_deobf).
    lob_wrap = _first(BASE / "tools" / "luaobf_deobf.py")
    # 註冊門檻要跟 wrapper 實際呼叫的入口一致：-m deobf 執行的是 __main__.py，
    # 只認 cli.py 會在「__main__.py 缺席」時註冊成功卻跑不動（三方互審抓出）。
    lob_pkg = (BASE / "decompiler-tools" / "2-deobfuscators" / "LuaObfuscatorDeobf"
               / "_upstream" / "deobf" / "__main__.py")
    if lob_wrap and lob_pkg.is_file() and py:
        tools.append(Tool("luaobf_deobf",
                          "LuaObfuscator 靜態還原器 (biggesttard/luaobfuscator-deobfuscator, "
                          "MIT commit 201403aa…, 逐位元組 vendored 於 "
                          "2-deobfuscators/LuaObfuscatorDeobf/, 見該夾 SOURCE.txt; 六階段靜態 "
                          "還原 lura.ph/luaobfuscator.com 的 Chaotic Good/Evil 與 Obfuscate v1, "
                          "零相依、不執行輸入、不上網. 外層 tools/luaobf_deobf.py 查產生器特徵、"
                          "拒純文字／同路徑／已存在輸出／個人路徑, 封頂部分還原. "
                          "2026-12-17 上游 Chaotic-Evil 答案卡逐位元組相同、rc=0"
                          "(192 B, md5 3d02f24a…, p721 logs), 較大樣本交 14,363 B, 上游 29 測試全過; "
                          "證明不了任意檔的完整等價性, 交付封頂部分還原. "
                          "刻意不在任何棒次列, 要 --order luaobf_deobf,... 自己點名)",
                          [py, str(lob_wrap), "{input}", "{output}"],
                          cwd=BASE, needs="source", produces="source",
                          timeout=300, unproven_lift=True))

    # Prometheus static deobfuscator (Raikou-glitch/luau-deobf, "unprom", MIT, pinned
    # 709c0cce), vendored 2026-12-18. A distinct pure-Python standard-library AST reader
    # for the Prometheus family: WrapInFunction / EncryptStrings / ConstantArray / Vmify
    # lift. Zero dependencies; the input is never executed and nothing touches the
    # network. Four committed answer cards reproduce byte-for-byte (123/25/96/97 B,
    # scratch/p723_unprom_cards.log), but on the frozen Prometheus corpus shell it
    # returns 30,968 B, LESS than the existing chain's 35,495 B delivery, so it is
    # OPT-IN only: it joins no default tool_order row (--order unprom_deobf).
    # tools/unprom_deobf.py checks generator shape in the first 4096 bytes, rejects
    # plain text / same path / existing output / personal paths and caps the verdict at
    # PARTIAL/unproven_lift; there is no equivalence prover for arbitrary files.
    up_wrap = _first(BASE / "tools" / "unprom_deobf.py")
    up_pkg = (BASE / "decompiler-tools" / "2-deobfuscators" / "PrometheusUnpromDeobf"
              / "_upstream" / "unprom" / "pipeline.py")
    up_entry = (BASE / "decompiler-tools" / "2-deobfuscators" / "PrometheusUnpromDeobf"
                / "_upstream" / "unprom.py")
    if up_wrap and up_pkg.is_file() and up_entry.is_file() and py:
        tools.append(Tool("unprom_deobf",
                          "Prometheus 靜態還原器 (Raikou-glitch/luau-deobf / unprom, "
                          "MIT commit 709c0cce…, 逐位元組 vendored 於 "
                          "2-deobfuscators/PrometheusUnpromDeobf/, 見該夾 SOURCE.txt; 純 Python "
                          "標準函式庫, AST 還原 WrapInFunction/EncryptStrings/ConstantArray/"
                          "Vmify, 不執行輸入、不上網. 外層 tools/unprom_deobf.py 查產生器特徵、"
                          "拒純文字／同路徑／已存在輸出／個人路徑, 封頂部分還原. "
                          "2026-12-18 上游 4 張答案卡逐位元組相同(123/25/96/97 B, "
                          "p723 logs), 但對凍結 Prometheus 殼只交 30,968 B < 既有鏈 35,495 B, "
                          "證明不了任意檔完整等價性, 交付封頂部分還原. "
                          "刻意不在任何棒次列, 要 --order unprom_deobf,... 自己點名)",
                          [py, str(up_wrap), "{input}", "{output}"],
                          cwd=BASE, needs="source", produces="source",
                          timeout=300, unproven_lift=True))

    # Luraph v15 / v15.1 reverse compiler (wawa2009/Luraph-v15.1-Deobfuscator, MIT, pinned
    # afb699d0), vendored 2026-12-05. Measured on the upstream answer cards in scratch/
    # p707_luraph_v151_works.log: three of five fixtures reproduce their committed source
    # byte-for-byte, and a fourth differs only by the upstream-documented PYTHONHASHSEED
    # candidate choice. It does NOT statically read a shell: upstream runs the input in its
    # own offline Luau/Roblox sandbox to decrypt lazy VM constants, so the row is input-executing
    # and dropped by --static-only/PUBLIC_MODE; in normal mode v15.1 files reach it by version
    # via tool_order.by_verdict["luraph_v151"] (no manual --order needed). Five ground
    # truth cards do not prove equivalence on an arbitrary file, so the wrapper caps status at
    # PARTIALLY_RESOLVED and the Tool is marked unproven_lift.
    lv_lift = _first(BASE / "tools" / "luraph_v151_lift.py")
    lv_cli = _first(de / "LuraphV151Deobfuscator" / "deob.js")
    if lv_lift and lv_cli and py and node:
        tools.append(Tool("luraph_v151",
                          "Luraph v15/v15.1 靜態之外的離線沙盒逆向器 (wawa2009, MIT commit "
                          "afb699d0; 在隨附 Luau 沙盒裡執行輸入以解開 VM 常數, 再把 VM 提升"
                          "回 Luau 原始碼; 2026-12-05 實測: 上游 5 組答案卡 3 組逐位元組"
                          "相同、1 組是上游宣告的候選選擇差異; 它會執行輸入, 所以 "
                          "--static-only/PUBLIC_MODE 下不選; v15.1 檔依版本自動路由到它"
                          "(tool_order.by_verdict.luraph_v151, 不必手動 --order); "
                          "證明不了任意檔的等價性, 交出檔自報部分還原)",
                          [py, str(lv_lift), "{input}", "{output}"],
                          cwd=lv_lift.parent, produces="source",
                          timeout=900, unproven_lift=True))

    # Luraph v15 / v15.1 / v15.2 reverse compiler (yooohubyooodev-serverscript/
    # Luraph-v15.2-Deobfuscator, MIT, pinned 194880ce), vendored 2026-12-11. Measured on a
    # real 646,487 B v15 shell in scratch/p713_v152_works.log and p713_shipped_*.log: the
    # engine lifts 519 functions with 0 unlifted blocks and delivers ~190 KB of readable
    # Luau. It shares a common ancestry with the wawa2009 reader but is a distinct repo
    # with a v15.2-aware VM map, so it is registered under its own key. It does NOT
    # statically read a shell: upstream runs the input in its offline Luau/Roblox sandbox,
    # so the row is input-executing, opt-in only (--order luraph_v152), and dropped by
    # --static-only/PUBLIC_MODE. No equivalence proof for an arbitrary file, so the
    # wrapper caps status at PARTIALLY_RESOLVED and the Tool is marked unproven_lift.
    lv2_lift = _first(BASE / "tools" / "luraph_v152_lift.py")
    lv2_cli = _first(de / "LuraphV152Deobfuscator" / "deob.js")
    if lv2_lift and lv2_cli and py and node:
        tools.append(Tool("luraph_v152",
                          "Luraph v15/v15.1/v15.2 靜態之外的離線沙盒逆向器 "
                          "(yooohubyooodev-serverscript, MIT commit 194880ce; 在隨附 Luau "
                          "沙盒裡執行輸入解開 VM 常數、捕捉 inner loadstring chunk, 再把 VM "
                          "提升回 Luau 原始碼; 2026-12-11 實測: 646,487 B 真 v15 殼提升 "
                          "519 函式/0 未提區塊, 交回 ~190 KB 可讀原始碼; 它會執行輸入, 所以"
                          "只在自己點名 --order luraph_v152 時跑, 不進任何預設棒次, 也不在 "
                          "--static-only/PUBLIC_MODE 下被選; 證明不了任意檔的等價性, "
                          "交出檔自報部分還原)",
                          [py, str(lv2_lift), "{input}", "{output}"],
                          cwd=lv2_lift.parent, produces="source",
                          timeout=900, unproven_lift=True))

    # MULTI-DEOBFUSCATOR `deob_live` layered-VM constant recovery (broskieking/
    # MULTI-DEOBFUSCATOR, MIT, pinned 9f9127f6), vendored 2026-12-12. Measured in
    # scratch/p714_multi_layered_works.log: on a 1,067 B hand-built layered-VM shell
    # (XOR-encrypted strings) the engine replays the loader in the tree's own offline
    # Luau, stops at game:GetService, and recovers 6 plaintext strings that existed
    # only as encrypted bytes. Its 35 upstream unittest tests pass offline. It wraps
    # local decryptor calls and EXECUTES the input in Luau, so the row is input-executing,
    # opt-in only (--order multi_layered), dropped by --static-only/PUBLIC_MODE, and
    # listed in INPUT_EXECUTING_EXTERNAL_KEYS. No equivalence proof, so unproven_lift
    # and the wrapper caps status at PARTIALLY_RESOLVED. The engine recovers constants,
    # not a full program, so it never enters a default route.
    ml_lift = _first(BASE / "tools" / "multi_layered_lift.py")
    ml_engine = _first(de / "MultiDeobfuscator" / "deob_live.py")
    if ml_lift and ml_engine and py:
        tools.append(Tool("multi_layered",
                          "分層 VM 常數還原器 (broskieking/MULTI-DEOBFUSCATOR, MIT commit "
                          "9f9127f6; 在離線 Luau 沙盒裡重放載入器、捕獲解密後的字串與常數池; "
                          "2026-12-12 實測: 1,067 B 分層 VM 殼還原 6 個加密字串、"
                          "35 個上游測試全過; 它會執行輸入, 所以只在自己點名 --order "
                          "multi_layered 時跑, 不進任何預設棒次, 也不在 --static-only/"
                          "PUBLIC_MODE 下被選; 只還原常數、不是完整程式, 證明不了等價性, "
                          "交出檔自報部分還原)",
                          [py, str(ml_lift), "{input}", "{output}"],
                          cwd=ml_lift.parent, produces="source",
                          timeout=300, unproven_lift=True))

    # UnPromised (hutaoshusband/UnPromised, MIT, commit 332b23be) is a pure-Lua 5.1 static
    # deobfuscator for the WeAreDevs / Prometheus family. It parses source into an AST and lifts
    # folds, constant arrays, control flow and VM bytecode without executing the input. Measured
    # 2026-11-28 (scratch/p695_probe, p695_unpromised_works.log): its bundled 128,725 B Prometheus
    # medium fixture comes back as 671 B of readable source, byte-identical with the host "beep"
    # disabled. It is deliberately opt-in (not in any by_verdict/by_kind route): its output on the
    # frozen Prometheus L3 sample is 615 B, smaller than the chain's 2,308 B, so putting it in a
    # default route would shrink what the user receives. Name it with --order unpromised,... to
    # get its own *_unpromised.lua beside the normal delivery. The wrapper refuses when the engine
    # leaves the input unchanged or exits non-zero, and marks the lift unproven (no equivalence
    # proof), so it cannot report 完全還原 over statements it never produced. Static + offline.
    unp_lift = _first(BASE / "tools" / "unpromised_lift.py")
    unp_cli = _first(de / "UnPromisedDeobfuscator" / "src" / "cli.lua")
    unp_lua = _first(*(de.parent / "3-obfuscators" / "Prometheus" / "bin" / n for n in
                       ("lua.exe", "lua"))) or shutil.which("lua") or shutil.which("lua5.1")
    if unp_lift and unp_cli and unp_lua and py:
        tools.append(Tool("unpromised",
                          "UnPromised 靜態 deobfuscator (pure Lua 5.1, MIT commit 332b23be; "
                          "對 WeAreDevs / Prometheus 的 Lua 5.1 / Luau 做 AST 折疊、常數陣列、"
                          "控制流與 VM 靜態提升; 2026-11-28 實測: 隨附 128,725 B medium 檔交回 "
                          "671 B 可讀源碼; 不在任何預設棒次列, 要 --order unpromised 自己點名; "
                          "不執行輸入、不上網; 靜態提升證明不了沒漏語句, 交出檔自報部分還原)",
                          [py, str(unp_lift), "{input}", "{output}"],
                          cwd=unp_lift.parent, produces="source",
                          timeout=300, unproven_lift=True))

    # Peel-Lua (ForgeLLC/Peel-Lua, MIT, pinned commit 5f1b6403e4b8e181f22a333608d6dd06d7aab6b1).
    # Unlike every other row here this engine REALLY RUNS the input, inside a Lua WebAssembly
    # sandbox started by `node --permission`; file writes, network, os.execute and io.popen are
    # blocked and every pass is rolled back when observable behaviour changes. That is why it is
    # opt-in and is absent from by_verdict/by_kind and from --static-only: it must never be
    # selected by a brand detection on a file the user only wanted statically inspected.
    # Measured 2026-11-29 (scratch/p700_peel_works.log): a 604 B decimal-escaped loadstring
    # two-layer shell comes back as 262 B of readable Lua with fib() intact, verified=true and
    # luau-ast rc=0; the frozen 22,686 B Prometheus L3 shell only loses its outer
    # return(function(...)) wrapper (22,294 B, still a shell), so that one is NOT counted as a
    # recovery. The wrapper refuses empty/identical/unparseable output and caps the status at
    # PARTIALLY_RESOLVED: upstream's `verified` is behaviour invariance, not completeness.
    peel_lift = _first(BASE / "tools" / "peel_lift.py")
    peel_cli = _first(de / "PeelLua" / "bin" / "peel-lua.js")
    if peel_lift and peel_cli and node and py:
        tools.append(Tool("peel_lua",
                          "Peel-Lua 沙盒分層還原器 (ForgeLLC, MIT commit 5f1b6403; "
                          "在 Lua WebAssembly 沙盒裡執行輸入、攔截 load/loadstring 各層，"
                          "檔案寫入/網路/os.execute/io.popen 全擋，每道 pass 都比對可觀察行為、"
                          "變了就回滾; 2026-11-29 實測: 604 B 十進位跳脫 loadstring 雙層殼"
                          "交回 262 B 可讀 Lua、fib 完整可見、verified=true、luau-ast rc=0; "
                          "它會執行輸入，所以只在自己點名 --order peel_lua 時跑，"
                          "不進任何預設棒次，也不在 --static-only/PUBLIC_MODE 下被選; "
                          "上游 verified 只證明行為不變，證明不了沒漏語句，交出檔自報部分還原)",
                          [py, str(peel_lift), "{input}", "{output}"],
                          cwd=peel_lift.parent, produces="source",
                          timeout=300, unproven_lift=True))

    # MoonVeil 2.0.26 is a *different* shell from the one above, and until today this tree had no
    # answer for it: measured 2026-10-31 on the vendored sample, moonveil_deobf's own engine
    # refuses it ("Lua parse failed"), luau-vmp-deobf has no 2.x profile, and 主管線 hands back the
    # shell. What this row can show is measured on that same file (three independent runs, scratch/
    # p685_wrap1/run.log): an 83,078 B input comes back as 58,924 B of source with 929 constants
    # decoded, 21 functions structured and 187 dispatch states accounted for, and the three runs
    # agree byte for byte with the file upstream committed as its own result - so the bytes are the
    # engine's, not a hand-written answer card slipped in beside it. Nothing of the input is
    # executed (upstream reports payload_executed=false; the lift is a bounded static AST
    # interpreter over luaparse).
    # Why the row is still unproven_lift: upstream names its own status `recovered_unverified` and
    # says so in two places - it has no equivalence prover (`--require-verified` never emits a file)
    # and it supports one analysed structural family, not every script wearing the 2.0.26 name. A
    # statement it dropped and a statement it restored look identical to it, which is exactly the
    # #285 shape, so the cap travels as DEOB_LIFT_UNPROVEN and the delivered file self-reports
    # 部分還原.
    # Refusal contract (tools/moonveil_profile.py, ours): anything other than
    # status=recovered_unverified with a real file - wrong brand, no Node.js for the bundled
    # parser, its own limits - exits non-zero and writes nothing, so the next step receives the
    # user's original. Measured on the 1.4.5 sample raw-3.txt: rc=2, no file, and the 1.4.5 route
    # below it still delivers the same 49,246 B lift as before this row existed.
    moonveil_profile = _first(BASE / "tools" / "moonveil_profile.py")
    moonveil_toolkit = _first(de / "MoonveilProfileToolkit" / "moonveil" / "__main__.py")
    if moonveil_profile and moonveil_toolkit and py:
        tools.append(Tool("moonveil_profile",
                          "MoonVeil 2.0.26 profile 靜態還原器 (python 外層 + 隨附 luaparse, 解析器跑在"
                          " PATH 上的 Node.js 18+; 2026-10-31 實測: 它隨附的 83,078 B 真殼 11.6-11.9 秒交回"
                          " 58,924 B 源碼, 929 個常數解出、21 個函式結構化、187 個分派狀態交代清楚,"
                          " 三次獨立執行逐位元組相同, 並通過我們的解析閘門; 只認它分析過的那一個結構"
                          "家族, 輸入大過它寫死的 2 MiB 上限 (2,097,152 B)、或 2.0.26 以外的檔,"
                          " 它自己回 unsupported、不交檔; 它沒有等價性證明器,"
                          " 所以證明不了交回的是全部, 拿到它檔案的那一步狀態封頂在部分還原;"
                          " 全程離線, 不執行輸入)",
                          [py, str(moonveil_profile), "{input}", "{output}"],
                          cwd=BASE, produces="source", timeout=600, unproven_lift=True))

    # luau-vmp-deobf has been on disk since 2026-10-15 but was never in the chain, so a Luraph
    # or MoonVeil file arrived and this analyser was never even asked (measured 2026-10-20: it is
    # in decompiler-tools/2-deobfuscators/, absent from --list, absent from every by_verdict row).
    # What it can actually show, run offline (only diagnose/luraph/inspect are called, none of
    # which upload anything):
    #   * sample/9eccab05cff67267.lua - the file our own devirt leaves at 24 captured / 18 lifted /
    #     6 never entered - it splits statically into the VM interpreter source (152,453 B) and the
    #     payload container (139,637 B), exit 0.
    #   * MoonVeil samples/raw-3.txt - it derives that file's own ISA from its interpreter instead
    #     of a built-in table: 4 dispatch loops, 176/256 slots, 31 distinct operations, the three
    #     per-sample keys. That is the number this project has been missing since #279 ("no fixed
    #     ISA, one sample").
    # What it cannot show, and why this row is not a deobfuscator: its own staged devirt fails on
    # the Luraph v15 dispatcher ("dispatcher loop was not found", 0 dispatch loops in inspect),
    # and on raw-3 it reads 1 prototype where our moonveil_deobf reads 48, with the string pool
    # still encrypted because 4 opcode roles (DECSTR/DECIMPORT/CALL/RETURN) stay unpinned. The
    # bundled profiles/moonveil-1.4.5.json cannot pin them either - measured: it disagrees with
    # auto-analysis on 172 of the 175 slots they both name, so using it would invent an ISA.
    # So the row reports the container's measured shape and nothing else: it appends Lua comments
    # to a byte-for-byte copy of the body (never at the head, because brand detection only reads
    # the first 4096 bytes) and refuses - no file, non-zero - when there is no shell to describe.
    luauvmp_pkg = de / "luau-vmp-deobf"
    luauvmp_analyse = _first(BASE / "tools" / "luauvmp_analyse.py")
    if (luauvmp_pkg / "luauvmp").is_dir() and luauvmp_analyse and py:
        tools.append(Tool("luauvmp_analyse",
                          "luau-vmp-deobf 靜態容器分析器 (python 純標準函式庫外層; 只回報殼的形狀: "
                          "Luraph 載體拆分、VM 分派迴圈與作業碼的逐樣本靜態推導; 它不去虛擬化、"
                          "不多還原任何語句, 拆不出載體時不交檔; 全程離線, 不上傳任何東西)",
                          [py, str(luauvmp_analyse), "{input}", "{output}"],
                          cwd=BASE, produces="source", timeout=600))

    # luau-protect is the same vendored repo's companion protector (`bin/luau-protect.exe`, upstream
    # crate `luau-compiler`), on disk since 2026-10-05 and never asked: measured 2026-10-21 before
    # this row existed, a 22,762 B build of ours was named by nothing in `src/signatures.json`, so
    # it routed to 主管線 and came back 660 B UNRESOLVED with the whole script still inside its VM.
    # Unlike the Luraph/MoonVeil shells, this one's scheme is fully documented by the vendored
    # source (obfuscate/constants.rs, emit/mod.rs, emit/runtime.rs, vm/opcodes.rs), so the adapter
    # below is written from that spec instead of from guesses, and it is checked against ground
    # truth: the seed a build was given is the seed it reports back (measured on three forced-seed
    # builds - 424242 / 99 / 5 all recovered exactly), and every string the source wrote reappears
    # in plaintext (`"MeiTuan Happy Dog"`, `"welcome to the arena"`, `"X-Secret-AB7C9D"`, `print`,
    # `Name` on the probe source).  --max (permuted opcodes + per-proto operand keys + lazy
    # per-string keys + obfuscated numbers + junk) reads 236 instructions across 4 protos with 20
    # distinct opcode names, and 11/16 constants printable - the other 5 are the junk decoys Phase
    # 4 injects, and this reports them as unreadable instead of quietly dropping them.
    # What it is NOT: it does not devirtualize. Nothing here rebuilds statements or control flow,
    # so the row carries no `unproven_lift` - there is no lift claim to cap.
    # Integrity, measured the same day: flip ONE escaped byte in a --max build and the recovered
    # opcode stream stops matching that build's own dispatch tree - 6/6 single-byte corruptions
    # exit non-zero and write no file (scratch/p681_lp/tamper_test.py), so a wrong seed can never
    # deliver a confidently wrong listing.
    luauprotect_unpack = _first(BASE / "tools" / "luauprotect_unpack.py")
    if (bc / "luau-decompiler").is_dir() and luauprotect_unpack and py:
        tools.append(Tool("luauprotect_unpack",
                          "luau-protect 靜態拆殼器 (python 純標準函式庫; 寫法來自隨附上游自己的四份"
                          "原始碼, 不是猜的: 從載體自帶的密文摺疊取回建置種子, 還原字串與數值常數明文、"
                          "這一包自己的作業碼編號表, 並逐節譯出指令清單; 它不去虛擬化、不重組語句, "
                          "交回的是原檔逐字保留加檔尾註解; 種子對不上時不交檔; 全程離線, 不上傳任何東西)",
                          [py, str(luauprotect_unpack), "{input}", "{output}"],
                          cwd=BASE, produces="source", timeout=600))

    # The three static Node deobfuscators below share one argv shape, but they do not share
    # the same thing to say about their result. `unproven_lift` is a per-engine claim, so the
    # flag is carried row by row here and each reason lives beside its own row.
    for key, folder, entry, label, unproven in (
        ("clyde", "ClydeDeobfuscator", "cli.js",
         "Clyde deobfuscator (node; 靜態符號執行, 上游說支援 Clyde V2-V6 的 stack/register VM)",
         False),
        ("ironveil", "IronveilDeobfuscatorV1", "deobfuscator/index.js",
         # Measured 2026-10-13 (scratch/p609_promotion_measure.log): over its own vendored
         # pair the lift is byte-identical to `Samples/deobfuscated.lua`, which is upstream's
         # answer card for that one file - and `ironveil -> main_launcher` still ended with a
         # delivered header saying FULLY_RESOLVED. The card cannot speak for a user's script,
         # and nothing in these 8 vendored files can tell a complete lift from a lossy one, so
         # the same cap leakd_prom carries applies here.
         "Ironveil v1 deobfuscator (node; base64+xorshift+LZW 全靜態, "
         "上游的 eval() 已經在 vendored 副本裡換成算術解析器; "
         "它只能對自己隨附的那支樣本證明結果, 證明不了交回的是全部, "
         "所以拿到它檔案的那一步狀態封頂在部分還原)",
         True),
        ("leakd_luaobf", "LeakDLuaObfuscatorDeobf", "index.js",
         "LeakD LuaObfuscator deobfuscator (node; Chaotic Good/Evil, 靜態還原 VM)",
         False),
    ):
        script = _first((de / folder).joinpath(*entry.split("/")))
        if not script:
            continue
        if not node:
            SKIPPED_TOOLS.append(f"[!] {key} 需要 node, 這台機器找不到")
            continue
        argv = [node, str(script), "{input}"]
        if key == "clyde":
            argv += ["-o", "{output}"]
        elif key == "leakd_luaobf":
            # without --out it writes reconstructed.lua inside its own tree, which would
            # grow a folder per run next to the vendored source.
            argv += ["--out", "{output}"]
        else:
            argv.append("{output}")
        tools.append(Tool(key, label, argv, cwd=script.parent,
                         produces="source", timeout=600, unproven_lift=unproven))

    # XHider passes the same test as the four above: it is one regex pass over the
    # [[XHD:...]] container plus a static handler table, no interpreter anywhere in the
    # program. What it adds is an exit-code contract - 0 means every handler was
    # classified, 3 means the file was written and some instructions stayed unknown.
    # Throwing that second one away is the bug partial_exit exists for (deob.js --strict),
    # and engines.json's "partialExit" now says the same thing on the Node side.
    xhdirs, xhstem = apphost_dirs("xhider")
    xhost = _app_host(xhdirs, xhstem)
    if xhost:
        xcmd, _where = xhost
        tools.append(Tool("xhider",
                          "XHider deobfuscator (.NET 8, 全靜態拆 [[XHD:...]] 容器與 handler 表; "
                          "結束碼 3 = 已輸出但部分指令未分類)",
                          [*xcmd, "{input}", "{output}"],
                          produces="source", partial_exit=3, timeout=300))

    # Native bytecode decompilers first: they need no Java, and unluac-rs reads the dumps
    # the Java unluac refuses. Ironbrew's Lua 5.1 output makes Java unluac abort at
    # 'Register r1 is out of range' while unluac-rs decompiles the same bytes to source.
    _sfx = platform_candidates()[1]
    # 77fuscator does not produce source: it rebuilds a *stock Lua 5.1 binary chunk* from
    # the VM's proto tree, so the tool_order sends its output straight to unluac_rs below.
    # --strings is on because it is the same bytecode either way and only rewrites the
    # decryption call sites, which is what makes the decompiled source readable.
    f77dirs, f77stem = apphost_dirs("fuscator77")
    f77 = _app_host(f77dirs, f77stem)
    if f77:
        cmd, _where = f77
        tools.append(Tool("fuscator77",
                          "77fuscator deobfuscator (.NET 8, 靜態; 產出標準 Lua 5.1 位元組碼, "
                          "再交給 unluac-rs 反編譯)",
                          [*cmd, "{input}", "-o", "{output}", "--strings"],
                          needs="source", produces="bytecode", timeout=300))
    # Ironbrew's own devirtualizer is the only static path in this tree that turns an
    # IronBrew:tm: shell back into a stock Lua 5.1 chunk; that chunk goes to unluac_rs below.
    # Two measured contracts (2026-10-19): the beta CLI ignores argv and reads one command line
    # from stdin, and it throws in Console.ReadKey() *after* writing the dump, so
    # exit 3762504530 with a non-empty file is its success case. On the 2.7.0 opcode shuffle it
    # aborts inside the devirtualizer and writes nothing at all.
    ibdirs, ibstem = apphost_dirs("ironbrew")
    ib = _app_host(ibdirs, ibstem)
    if ib:
        cmd, _where = ib
        tools.append(Tool("ironbrew",
                          "IronBrew 靜態去虛擬化 (隨附 .NET 8 build; 讀 stdin 一行命令, 交標準 "
                          "Lua 5.1 位元組碼, 再交給 unluac-rs 反編譯; 2026-10-19 實測: 上游隨附的 "
                          "4 支真 IronBrew 殼各交出一份位元組碼 (352/706/702/1250 位元組), "
                          "2.7.0 那一版它在寫檔之前就丟 ArgumentOutOfRangeException、不交檔; "
                          "它證明不了交回的位元組碼是原來的整個程式, 所以拿到它檔案的那一步"
                          "狀態封頂在部分還原)",
                          list(cmd), stdin_line="deobf -t ib2 -f {input} -o {output}",
                          needs="source", produces="bytecode",
                          partial_exit=3762504530, timeout=300, unproven_lift=True))

    # The second IronBrew2 engine in this tree (memcpython/lua-deobfuscators, MIT, same pinned
    # commit as Goofyscator/XHider; vendored 2026-11-17 with its build wiring documented in that
    # folder's SOURCE.txt). Why it earns the front seat on the ironbrew2 row and the one above
    # keeps the fallback: measured on the frozen daily-corpus IB2 shell (14,742 B, md5
    # 12211f0860e832094da8057542b66cf3) the .NET engine above aborts with
    # ArgumentOutOfRangeException BEFORE writing anything (the very 2.7.x-era shape that
    # README_ENGINES has carried as a limitation since 2026-10-19), while this one devirtualizes
    # 62 instructions statically, emits a 635 B standard `ESC LuaQ` chunk and reads it back with
    # its OWN bundled unluac.jar into 1,269 B of source - add/fib/table/setmetatable/print
    # statement for statement (scratch/p692_fetch/ + scratch/p692_ib2/). It is fully static: we
    # grepped the 19 vendored .cs files, the only process it spawns is `java -jar tools/unluac.jar`
    # on its own output. The adapter tools/ironbrew2_run.py runs it in a private temp dir so the
    # three sidecars never land in the user's folder, and it only claims success on a non-empty
    # `<stem>_deobfuscated.lua` - upstream rc is not trusted alone (the leakd_prom lesson).
    # Like every other static lift here it cannot show its answer is the WHOLE program, so the
    # step caps at partially restored (unproven_lift=True).
    ib2exe = _first(de / "IronBrew2Deobfuscator" / "bin" / "Release" / "net8.0"
                    / ("IronBrew2Deobfuscator.exe" if os.name == "nt" else "IronBrew2Deobfuscator"))
    ib2wrap = BASE / "tools" / "ironbrew2_run.py"
    if ib2exe and ib2wrap.is_file():
        tools.append(Tool("ironbrew2_deob",
                          "IronBrew2 靜態去虛擬化第二引擎 (memcpython, MIT, 隨附 .NET 8 build; "
                          "從殼文字提載荷、在檔內分派碼上分類作業碼、交標準 Lua 5.1 位元組碼"
                          "並用隨附 unluac.jar 就地反編譯回源碼; 全程離線、不執行輸入, 它_spawn "
                          "的只有本地 java 跑自己那份 unluac.jar; 讀不了的文件結束碼非零、不交檔"
                          "([FAIL] No IronBrew bytecode payload candidate was found.); "
                          "unluac 失敗時上游改交的 recovered source fallback（VM IR 轉儲，"
                          "檔頭自己寫著 prefer unluac）同樣一律拒收不交檔——2026-11-17 實測："
                          "不拒的話它會把既有 4,977 B 源碼交付換成 1,043 B 轉儲; 2026-11-17 "
                          "實測: 凍存語料那支 14,742 B 的 IronBrew2 level-3 殼 62 條指令整體提出、"
                          "交付 1,269 B 源碼, 同一支讓上一台在寫檔前就丟 ArgumentOutOfRangeException; "
                          "它證明不了交回的是原來的整個程式, 所以拿到它檔案的那一步狀態封頂在部分還原)",
                          [py, str(ib2wrap), "{input}", "{output}"],
                          needs="source", produces="source", timeout=360, unproven_lift=True))

    rs = _first(bc / "unluac-rs" / "bin" / ("unluac-cli" + _sfx))
    if rs:
        tools.append(Tool("unluac_rs", "unluac-rs (Rust native) - Lua/LuaJIT/Luau 位元組碼 -> 源碼",
                          [str(rs), "-i", "{input}", "-o", "{output}", "-n", "heuristic"],
                          needs="bytecode", produces="source", timeout=600))

    clua = _first(bc / "LuaDecompiler" / "bin" / ("cLuaDecompiler" + _sfx))
    if clua:
        # 300s was written when nothing had ever run at the same time as this step. Measured
        # 2026-11-04 (scratch/p688_load_steps.log): one file alone takes this step 70s, four
        # copies of the same chain take 256-258s, so the old cap left 1.16x headroom and a user
        # who opens a second folder loses the engine mid-step. Every other bytecode reader here
        # already carries 600, which is 2.3x over the loaded worst case.
        tools.append(Tool("clua_decompiler",
                          "cLuaDecompiler (FPC native) - Lua 5.1-5.5 位元組碼 -> 源碼",
                          [str(clua), "--dec", "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600))

    jar = _first(bc / "unluac" / "unluac.jar", got / "unluac" / "unluac.jar")
    if jar and shutil.which("java"):
        tools.append(Tool("unluac", "unluac (Java) - Lua 5.1-5.4 位元組碼 -> 源碼",
                          ["java", "-jar", str(jar), "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600))
    else:
        envjar = os.environ.get("UNLUAC_JAR")
        if envjar and Path(envjar).is_file() and shutil.which("java"):
            tools.append(Tool("unluac", "unluac (Java, $UNLUAC_JAR) - Lua 位元組碼 -> 源碼",
                              ["java", "-jar", envjar, "{input}"], mode="stdout",
                              needs="bytecode", produces="source", timeout=600))

    # xlua-decompiler (MIT, upstream GabHST/xlua-decompiler commit dde4a9a6, 出處與逐位元組
    # 宣告在 decompiler-tools/1-bytecode-decompilers/xlua-decompiler/SOURCE.txt) reads the one
    # framing this tree's readers all refuse: Tencent xLua hot-update bytecode ("?@<path>.lua"
    # + \x80\x80\x00, root proto starting at nupval+maxstacksize). Our stdlib outer layer
    # tools/xlua_decompile.py drives upstream convert() then the SAME bundled unluac v1.2.3.569
    # with upstream's own xlua_typemap.txt. Measured 2026-11-18 (scratch/p693_xlua_works.log):
    # 4/4 self-produced ground-truth chunks (local Lua 5.4.6 luac on known source, xLua framing
    # applied) come back behaviour-identical (lua5.4.exe stdout byte-equal); negative control
    # 4/4: raw xLua straight into unluac is refused rc=1. The ground truth is self-produced -
    # upstream ships no real xLua sample - so this proves the framing round trip, not coverage
    # of every real xLua variant. Upstream's README constant-swap table is inverted against
    # official lua-5.4.6 (lobject.h:323-324); its typemap is the standard mapping and the outer
    # layer swaps no tags (attempt1 log keeps the wrong-direction measurement). Static, offline,
    # never executes the input, so --static-only keeps it.
    xlua_wrap = _first(BASE / "tools" / "xlua_decompile.py")
    xlua_up = bc / "xlua-decompiler" / "xlua_decompiler" / "converter.py"
    xlua_jar = Path(os.environ.get("UNLUAC_JAR") or (got / "unluac" / "unluac.jar"))
    if xlua_wrap and xlua_up.is_file() and xlua_jar.is_file() and shutil.which("java") and py:
        tools.append(Tool("xlua_dec",
                          "xlua_dec (Tencent xLua 自訂框幀 -> 標準 Lua 5.4 -> 源碼; python 純標準函式庫外層 "
                          "+ 隨附上游 GabHST/xlua-decompiler MIT commit dde4a9a6 + 隨附 unluac v1.2.3.569 "
                          "--typemap; 2026-11-18 實測 4/4 自產真值框幀往返後 lua5.4.exe stdout 逐位元組相同, "
                          "負向對照 raw xLua 直餵 unluac 4/4 拒收; 真值自產, 證的是框幀往返不是真實變體覆蓋; "
                          "上游 README 常數交換方向與官方 lua-5.4.6 相反, 本外層不交換任何常數標籤; "
                          "不執行輸入、全程離線)",
                          [py, str(xlua_wrap), "{input}", "{output}"],
                          mode="file", needs="bytecode", produces="source", timeout=600))

    # jte/lua-decompiler (雙授權 MIT + Apache-2.0, 上游 commit feef0240, 出處與建置記錄在
    # decompiler-tools/1-bytecode-decompilers/jte_lua_decompiler/SOURCE.txt) is a third native
    # reader for stock Lua bytecode. Where its name goes was decided by measurement, not by the
    # upstream README: scratch/p686_jte_ab.log and scratch/p686_jte_ab2.log run every bytecode
    # engine this tree has against every bytecode file this tree can see, scratch/p686_lua54_ab.log
    # compares delivered behaviour against a card compiled by this tree's own Lua 5.4 compiler, and
    # scratch/p686_slot_pipe_ab.log runs the real chain with and without this engine in the row.
    # That last one is why it is NOT last: last means 主管線 re-flows its text, and on the vendored
    # defense_witches/game.lua that turned a 176,912 B / 8,453 line delivery into a 697 B / 26 line
    # behaviour trace (its machine-named locals read as an unknown obfuscator, the script was
    # executed, and execution stopped at the require list). It is therefore inserted where it can
    # only add a reading - after the strongest incumbent on the Lua row, ahead of ljd on the LuaJIT
    # row, which leaves every delivery byte for byte as it is today (re-measured after this edit).
    # It is also NOT on either Luau row: on the bundled v14 probe chunk it clears
    # bin/luau-ast.exe and still delivers a file that dies at line 9 with
    # `attempt to perform arithmetic (add) on nil` - readable but wrong, the exact class #285 exists
    # to cap. Scale is inside its timeout: 1,602,043 B of bytecode took 161.5 s
    # (scratch/p686_jte_scale.log).
    jte = _first(bc / "jte_lua_decompiler" / "bin" / ("jte-lua-decompiler" + _sfx))
    if jte:
        tools.append(Tool("jte_dec", "jte/lua-decompiler (Rust native) - Lua / LuaJIT 位元組碼 -> "
                                      "源碼; 2026-11-01 對這棵樹看得到的全部位元組碼逐支對打"
                                      "(scratch/p686_jte_ab.log 與 p686_jte_ab2.log), 49 支 Lua "
                                      "位元組碼裡它交得比所有既有引擎都多的有 3 支、較少的有 45 支"
                                      "(可讀總量 4,547,731 B 對 unluac-rs 的 5,545,864 B), 過解析閘門"
                                      " 47 支、那一輪最高的 unluac-rs 是 46 支; 兩份 log 的差在那支 "
                                      "1.6 MB 的檔——對打腳本第一版每支限 150 秒, 它一次準時交回、"
                                      "一次記成逾時, 當場重量實際需要 161.5 秒"
                                      "(scratch/p686_jte_scale.log), 派工給這一行的上限是 600 秒; "
                                      "棒次因此不排在最後——實測排在最後時主管線改讀它的文字, "
                                      "`defense_witches/game.lua` 的交付由 176,912 B 塌成 697 B 的"
                                      "行為追蹤(scratch/p686_slot_pipe_ab.log), 所以它插在 unluac-rs "
                                      "之後當追加讀者, 交付與今天逐位元組相同。它是本樹第 3 台能把"
                                      "自家 luac5.4 答案卡逐字跑出來的引擎(scratch/p686_lua54_ab.log); "
                                      "LuaJIT 那一列它放在 ljd 之前, 因為那一列的 unluac 對 LuaJIT 的 "
                                      "magic 直接拒絕(0/2, 本機 Java 1.8.0_451 在 PATH, 是它自己不認), "
                                      "排在中間就會取代 ljd。它「沒有」進 Luau 那兩列: 對自帶的 v14 "
                                      "探針 chunk 它過了解析閘門卻交出一份在第 9 行 'attempt to "
                                      "perform arithmetic (add) on nil' 的檔, 那是「看得懂卻是錯的」, "
                                      "不是沒測",
                          [str(jte), "{input}", "{output}", "--decompile"],
                          needs="bytecode", produces="source", timeout=600))

    # 2026-11-02 — the first reader in this tree that answers questions about STRUCTURE instead of
    # handing back text. Measured on the shipped tree (scratch/p687_luad_works.log): the largest
    # pure bytecode file here, JX3_BF_Quest_Data.lua at 1,602,043 B, is answered in 0.46 s with
    # "dialect lua5.1, main proto 586 instructions / 131 constants, verdict valid-for-parser",
    # while the four source readers spend 181 s on that same file (scratch/p687_wait_profile.log)
    # and not one of them says anything structural. A readable probe that is not a known chunk
    # makes upstream exit non-zero and write nothing, so it cannot invent a verdict.
    # It is deliberately NOT in any tool_order.by_kind row: it produces no source, so putting it
    # in a ranking row could only ever hand the user a worse file. It runs when named with
    # --order luad_inspect,... and its report lands next to the other per-step files.
    luad_wrap = _first(BASE / "tools" / "luad_inspect.py")
    luad_bin = _first(bc / "luad" / "bin" / ("luad.exe" if _sfx else "luad"))
    if luad_wrap and luad_bin and py:
        tools.append(Tool("luad_inspect",
                          "luad 結構檢視器 (python 純標準函式庫外層 + 隨附的 luad.exe 0.4.1; 讀 Lua "
                          "5.1-5.5 位元組碼的結構: 方言判定與其實證、檔頭宣告的整數／字長、主原型體的"
                          "指令數／常數數／上值數／子原型數, 以及上游自己給的判定; 交回的是一份 JSON "
                          "報表, 不是原始碼 —— 它不去虛擬化、不反編譯、不執行輸入, 所以它不在任何"
                          "棒次列裡, 要用 --order luad_inspect 自己點名; 上游認不出檔頭時非零結束、"
                          "不交檔; 全程離線, 不上傳任何東西)",
                          [py, str(luad_wrap), "{input}", "{output}"],
                          mode="own", needs="bytecode", produces=None, timeout=180))

    # opsleuth (MIT, upstream commit b37f39c0) repairs the one shape this tree's readers could
    # only fail on: Lua 5.1 bytecode whose opcode NUMBERS were renumbered. It is a repair, not a
    # reader - it emits stock bytecode for the readers already in the row - and it is deliberately
    # NOT routed, because measured 2026-11-04 the inferred table is only complete when the whole
    # project is folded into one solve (scratch/p688_opsleuth_works.log, scratch/p688_wrap2/):
    # 7 files -> 38/38 columns exact and 7/7 repaired files byte-identical to the originals, while
    # 1 file -> 27 columns (24 of them right) and 3,4,5,6 files -> 37 (36 right); only the whole
    # 7-file batch comes out 38/38 (scratch/p688_opsleuth_batch.log). A wrong table still
    # passes upstream's own verify and still decompiles into fluent source that is not the script,
    # which this project has always treated as worse than delivering nothing; the wrapper refuses
    # unless the table covers every opcode of the dialect, and LuaJIT 2.1 is refused outright
    # (62/85 columns, 5 mis-assigned, 1 of 7 files back to stock, verify still 7/7).
    ops_wrap = _first(BASE / "tools" / "opsleuth_repair.py")
    ops_up = (bc / "opsleuth" / "opsleuth" / "cli.py")
    if ops_wrap and ops_up.is_file() and py:
        tools.append(Tool("opsleuth",
                          "opsleuth 作業碼重新編號修復器 (python 純標準函式庫外層 + 隨附上游 "
                          "opsleuth 0.2.0; 把 Lua 5.1 位元組碼被洗掉重排的作業碼編號 statically "
                          "推回去, 改寫成標準表與標準檔頭, 交給同一次的讀者反編譯 —— 它自己不多"
                          "還原任何語句、不執行輸入、不上網。2026-11-04 實測: 上游隨附那 7 支同一張"
                          "表的專案整批一起解, 替換表 38/38 逐欄精確, 修好的 7 支與 stock 原件逐位元組"
                          "相同, unluac_rs 隨後交出的文字與「直接讀 stock」的基準 7/7 逐字相同; 同一批"
                          "檔逐縮小批次就推不齊 (1 支 27 欄、24 欄對; 3 到 6 支都 37 欄、36 欄對"
                          "; 見 scratch/p688_opsleuth_batch.log), 所以表推不齊時它不交檔並把這幾個數字講給使用者; LuaJIT 2.1 一律拒絕 "
                          "(實測 62/85 欄、5 欄接錯、7 支只有 1 支修回與 stock 相同, 而 verify 仍報 "
                          "7/7 通過)。它刻意不在任何棒次列裡 —— 錯的表會交出一份通順卻不是原腳本的文字; "
                          "要用得 --order opsleuth,unluac_rs 自己點名; 全程離線, 不上傳任何東西)",
                          [py, str(ops_wrap), "{input}", "{output}"],
                          mode="file", needs="bytecode", produces="bytecode", timeout=300))

    # Tovek's luau-lifter (MIT, upstream commit a7072017, built here 2026-11-05) is a fourth reader
    # for Luau bytecode and the only one in this tree whose own claim covers v4-v14. Measured on the
    # 29 chunks the daily index freezes, BOTH sides through this tree's own dispatcher and reading the
    # file the dispatcher announces (scratch/p689_tovek_ab2.log): naming it changes the delivery for
    # 0 of 29 - 0 larger, 0 smaller, 29 byte-identical, 38,652 B a side - because result_score() takes
    # the larger file and its answer is the shorter text. It emits text for 6 of the 29 (one v4, three
    # v6, two v12) and all 6 pass bin/luau-ast.exe; it refuses the other 23 with exit 1 and an empty
    # stdout (22 BCVersion 3, plus callheavy_v12_fboff). What it does have is the source's own local
    # names on the v12 fixture this tree can see: 144 B with `sum`, `i`, `n`, where the step that wins
    # that file (luadicrous, 1,248 B, md5 2b60d8de6dd2) renames them to v1/v2/v3 - naming it buys the side
    # file <name>_tovek_dec.lua, not a different desktop delivery. That is why it is not placed in a
    # ranking row: a position it cannot win would only add runtime.
    bundled_tk = _first(bc / "Tovek" / "bin" / ("luau-lifter" + _sfx))
    tk = os.environ.get("TOVEK_EXE") or (str(bundled_tk) if bundled_tk else "")
    if tk and Path(tk).is_file():
        tools.append(Tool("tovek_dec",
                          "Tovek luau-lifter V2.7 (Rust native; 讀 Luau 位元組碼的 v4、v6、v12 交回"
                          "源碼, 上游宣稱 v4-v14、本樹實測過的是這三支; 不執行輸入、不上網。2026-11-05 用同"
                          "一把尺對打本樹凍結的 29 支 chunk (scratch/p689_tovek_ab2.log, 兩側都讀派工自己宣告"
                          "的 *.out.lua): 它讀得到的每一份都過本樹自己"
                          "那道只解析、不執行的 Luau 閘門 (6/6); BCVersion 3 它直接拒絕、不交檔 (那 29 支裡 22 支"
                          "是 v3、另有一支 v12 的 callheavy_v12_fboff 也拒), 而點名它之後交付變多的 0 支、變少的 0 支、"
                          "逐字相同的 29 支 (兩側合計都是 38,652 B) —— 我們的排名選較大的那份, 它交的是較短"
                          "的文字, 所以它當不上交付。它有的是原名: 同一支 loop_v12 它交 144 B 且留著 sum、i、n "
                          "這些區域變數名字, 現行贏的那份交 1,248 B(luadicrous, md5 2b60d8de6dd2) 卻把名字改寫成 v1、v2、v3。它刻意"
                          "不在任何棒次列裡 —— 在這棵樹看得到的語料上它沒有交回更多文字; 點名它拿到的是每一步"
                          "自己的檔案 檔名_tovek_dec.lua (與交付同一資料夾、不是取代它), 要那份旁證請用 "
                          "--order tovek_dec,<原本那幾棒> 自己點名; 全程離線, 不上傳任何東西)",
                          [tk, "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600))

    # luaunveil_dec (MIT, upstream Luaunveil/luau-decompiler commit 45b85ad0, fetched 2026-11-17)
    # is the fifth static reader for Luau bytecode in this tree and the second one, after
    # tovek_dec, that keeps the source's own local variable names. Measured 2026-11-17 on the
    # 29 chunks the daily index freezes (scratch/p692_luaunveil/ab.json): 28 of 29 returned
    # source text totalling 29,170 B and all 28 pass bin/luau-ast.exe (the parse-only gate);
    # the refusal is callheavy_v12_fboff - "luau-decompiler: truncated input at byte 337",
    # exit 1, no file. Every one of its answers is smaller than the delivery the chain
    # already makes for that file (chain total 53,826 B), so naming it changes 0 deliveries -
    # which is why it joins no tool_order row (the tovek_dec rule: a seat it cannot win only
    # adds runtime). Upstream claims v3-v14; the highest version this tree can actually feed
    # it today is v12, and that claim is quoted, not measured.
    lv_tool = _first(bc / "LuaunveilDecompiler" / "decompiler.lua")
    lv_lua = _first(*(de.parent / "3-obfuscators" / "Prometheus" / "bin" / n for n in
                      ("lua.exe", "lua"))) or shutil.which("lua") or shutil.which("lua5.1")
    if lv_tool and lv_lua:
        tools.append(Tool("luaunveil_dec",
                          "Luaunveil Luau 靜態反編譯器 (MIT, 上游 Luaunveil/luau-decompiler 單檔 "
                          "Lua 5.1、零依賴; 需要一個 Lua 5.1 直譯器: 優先隨附的 "
                          "3-obfuscators/Prometheus/bin/lua.exe, 找不到才用 PATH 上的 lua。"
                          "上游宣稱讀 Luau 位元組碼 v3-v14 與 Roblox 作業碼洗牌 "
                          "(--opcodes auto|plain|roblox), 本樹沒有 v14 檔可餵、那一格照上游"
                          "原文引用、不背書; 它不執行輸入、不上網, 我們逐行掃過全部 17 支 .cs，查過它對主機的"
                          "存取只有自己那份輸出檔的 io/os.rename。2026-11-17 對本樹凍結的 "
                          "29 支 chunk 逐支實測 (scratch/p692_luaunveil/ab.json): 28 支交回源碼"
                          "共 29,170 B、28/28 過本樹只解析不執行的 Luau 閘門; 一支 "
                          "(callheavy_v12_fboff) 回 'truncated input at byte 337'、結束碼 1、"
                          "不交檔; 同一支連跑兩次逐位元組相同（實測一組：v12 那支連跑兩次，其餘 27 支未逐支兩跑）; 點名它交付 0 支會變 —— 它每一份"
                          "答案都比現行交付小 (現行合計 53,826 B), 所以刻意不在任何棒次列裡, "
                          "要用 --order luaunveil_dec,luau_dec,main_launcher 這樣自己點名，拿到的是每一步自己的檔案 檔名_luaunveil_dec.lua; 它和 tovek "
                          "一樣是本樹唯二保留原變數名的讀者 (v12 樣本 178 B 留著 sum、i、n, "
                          "現行贏家那份 1,248 B 把它們改名成 v1、v2、v3); 全程離線, "
                          "不上傳任何東西)",
                          [str(lv_lua), str(lv_tool), "{input}", "-o", "{output}"],
                          needs="bytecode", produces="source", timeout=600))

    # narsil_inspect (MIT, upstream windaswitness/narsil commit b41aa020, 2026-10-26) is the first
    # thing in this tree that answers a Luraph v15.1 build at all. Measured 2026-11-06 on the real
    # 312,087 B v15.1 sample this round vendored with it (scratch/p690_moondiety_run.log): our own
    # pipeline delivers 785 B, because the lifter says out loud "this build uses a VM layout the
    # lifter cannot read (no closure makers / dispatchers found; likely a method-based
    # state-machine VM)" and the sandbox stops at "aborted: endless loop in the script's own code".
    # The same file through the static inspector, in 0.5 s and without executing anything, isolates
    # the 212,365 B payload blob, lists all 16 string literals with their positions and counts
    # 61,867 tokens (that sample is luaguard-unpack's own, sha256 090b17c9b0803b07…
    # 1c0e4b1ef7fb2e02e1b3bb4f10b1ba05, and it does NOT ship in this tree - the number above is a
    # scratch measurement of a file the reader has to fetch from upstream to reproduce).
    # That is a literal inventory, NOT a lift: upstream's own status line - "Static literal
    # normalization only; this does not recover the original program" - is copied into the report
    # verbatim, so this step can never be read as restoration, and it is deliberately NOT in any
    # tool_order row: a ranking row compares source text, and putting an inventory there could only
    # ever hand the user a worse file. Name it with --order narsil_inspect,... ; with nothing to
    # normalise it exits non-zero and writes nothing (measured: a 21 B plaintext file -> 0 strings /
    # 0 blobs -> refused, pinned by tests/test_auto_decompile.py). `executed_input: false` is the
    # upstream manifest's own claim; ours is the canary in
    # t_the_literal_step_leaves_no_trace_of_having_executed_its_input.
    nar_wrap = _first(BASE / "tools" / "narsil_inspect.py")
    nar_pkg = _first(BASE / "decompiler-tools" / "2-deobfuscators" / "NarsilLuraphRecovery"
                     / "narsil" / "cli.py")
    if nar_wrap and nar_pkg and py:
        tools.append(Tool("narsil_inspect",
                          "NARSIL 字面值檢視器 (python 純標準函式庫外層 + 隨附上游 narsil 0.3.0; 把 Lua "
                          "源碼裡的字面值正規化、把藏在裡頭的超大二進位載荷抽成獨立檔案、逐條列出字串常數的"
                          "位置與詞元數; 交回的是一份 JSON 報表加一個檔案目錄, 不是反編譯出來的原始碼 —— "
                          "它不去虛擬化、不反編譯, 上游自己那行「只正規化字面值、沒有還原原始程式」逐字帶進"
                          "報表, 所以它不在任何棒次列裡, 要用 --order narsil_inspect 自己點名; "
                          "2026-11-06 由這一步自己實測（scratch/p690_narsil_wrap.log）: 樹內真樣本 "
                          "sample/5ae248d6527b5c01.lua (170,950 B, sha256 91c6950ae3f0220a...) 0.3 秒交 "
                          "63,262 詞元、29 個字串常數、一個 72,706 B 載荷 blob; sample/RideAPet.lua "
                          "(397,458 B, sha256 f9b43641f902afef...) 0.2 秒交 3,470 詞元、28 個字串常數、"
                          "兩個 blob 共 391,833 B; 另一支 312,087 B 的 v15.1 樣本（上游 luaguard-unpack "
                          "隨附、本樹不附, sha256 090b17c9b080...）主管線只交 785 B 行為追蹤、提升器自己報"
                          "「讀不了這個 VM 佈局」, 這一只要 0.3 秒抽出 212,365 B 載荷、16 個字串常數; "
                          "無可正規化之物時非零結束、不交檔; 不執行輸入這一事, 上游報表那欄是它自報, "
                          "我們自己的實證是 canary（跑完三個工作目錄都沒有留下檔案）; 全程離線, 不上傳任何東西)",
                          [py, str(nar_wrap), "{input}", "{output}"],
                          mode="own", needs="source", produces=None, timeout=360))

    bundled_dec = _first(bc / "luau-decompiler" / "bin" / ("luau-decompiler" + _sfx))
    dec = os.environ.get("LUAU_DEC_EXE") or (str(bundled_dec) if bundled_dec else "")
    if dec and Path(dec).is_file():
        tools.append(Tool("luau_dec", "luau-decompiler (Rust native, Luau 位元組碼 -> 源碼; "
                                      "只有檔頭是 Luau 時才會派它。2026-10-18 實測: 同一支源碼用官方 "
                                      "luau-compile 編成 BCVersion 3 和 6 時, 它解出 585 字元且兩次的輸出"
                                      "逐字相同; 同一支源碼編成 BCVersion 14(官方 0.743)時只解出 357 字元, "
                                      "add 與 fib 兩個函式整個不見、呼叫塌成 (...), 看得懂卻是錯的。"
                                      "上游 --help 自己寫 'Supports bytecode v3-9', 所以 BCVersion 10 以上"
                                      "的成果在上頭封頂成部分還原。2026-11-07 起這一步把它上游那格 "
                                      "--opmap-cache 接上了(同一支棒次表裡這台自己交出的作業碼洗牌證據, "
                                      "每一步從空檔開始、不沿用上一檔的證據): 對本樹看得到的 29 支 Luau "
                                      "chunk 逐支對打, 一支 12,314 B 的 v4 chunk 從 16,734 B 變成 30,422 B "
                                      "(它自己那行宣告從 '77 opcodes detected' 變成 '80 opcodes detected'), "
                                      "另外 28 支交回逐字相同的內容、沒有任何一支變少; 同一支連跑兩次結果"
                                      "逐位元組相同。實測數字在 scratch/p691_luau_cli/per_file_pool_ab.json)",
                          [dec, "{input}", "-o", "{output}", "--opmap-cache", "{runstore}"],
                          needs="bytecode", produces="source"))

        # zionqyl/luau-decompiler v0.4.0-rc.5, a second, independent Luau reader. This is a
        # prebuilt MIT Windows x64 release vendored byte-for-byte under
        # 1-bytecode-decompilers/zionqyl-luau-decompiler/ (no toolchain needed; sha256 of the
        # release zip is in that folder's SOURCE.txt). It reads Luau BC 3-14 and rebuilds
        # structured Luau, and on 2026-12-13 it beat luau_dec on the same tree samples:
        # m02_mirror_branch.luac (1,213 B, v6, 15 protos) -> 3,039 B and m04_mirror_flow.luac
        # (1,795 B, v6, 24 protos) -> 4,198 B, both complete=true/quality=structured and both
        # passing bin/luau-ast (rc=0). It is opt-in only: it joins no tool_order row and runs
        # only when named (--order zionqyl_luau_dec,...). Its "complete":true means it finished
        # decoding that program, NOT that the source is semantically equivalent to the original,
        # so a file it delivers is still capped at PARTIAL like every other unproven lift.
        zion = _first(bc / "zionqyl-luau-decompiler" / "bin" / ("luau-decompile" + _sfx))
        if zion and Path(zion).is_file():
            tools.append(Tool("zionqyl_luau_dec",
                              "zionqyl/luau-decompiler v0.4.0-rc.5 (MIT 預編譯 Windows x64 二進位, "
                              "已逐位元組 vendored 於 1-bytecode-decompilers/zionqyl-luau-decompiler/, "
                              "release zip sha256 41b45bbd…, 見該夾 SOURCE.txt; 純靜態 Luau 位元組碼 "
                              "BC 3-14 -> 結構化 Luau 源碼, 不執行輸入、不上網. 2026-12-13 本樹實測: "
                              "官方答案卡 verified.bc 163 B -> 234 B 與答案逐字相同; 真樣本 "
                              "m02_mirror_branch.luac 1,213 B -> 3,039 B、m04_mirror_flow.luac 1,795 B "
                              "-> 4,198 B, 皆 complete=true/quality=structured 且過 luau-ast 解析閘; "
                              "complete=true 只代表這支程式解完, 它證明不了交回的是原來的整個程式, "
                              "所以交付照樣封頂部分還原. "
                              "它刻意不在任何棒次列裡, 要用 --order zionqyl_luau_dec,... 自己點名)",
                              [str(zion), "decompile", "{input}", "-o", "{output}", "--force"],
                              needs="bytecode", produces="source", timeout=600,
                              unproven_lift=True))

        # SecondNewtonLaw/Fission v1.0.9-beta ("Fission.Batch"), a third independent Luau
        # bytecode reader. Prebuilt MIT Windows x64 release vendored byte-for-byte under
        # 1-bytecode-decompilers/FissionDecompiler/ (asset sha256 6af7b5c8... matches the
        # release digest; no toolchain needed). Unlike the zionqyl CLI it emits JSONL, so the
        # tools/fission_decompile.py wrapper extracts the `output` field into the destination
        # and adds an honest PARTIALLY_RESOLVED header. On 2026-12-13 it decompiled the BC-v14
        # answer card verified.bc to the same add(40)/value+2 body and passed bin/luau-ast.
        # It is opt-in only: it joins no tool_order row and runs only when named
        # (--order fission_dec,...). It reconstructs structured Luau but publishes no
        # equivalence proof, so a file it delivers is capped at PARTIAL like every unproven lift.
        fis_exe = _first(bc / "FissionDecompiler" / "bin" / ("fission-batch" + _sfx))
        fis_wrap = _first(BASE / "tools" / "fission_decompile.py")
        if fis_exe and Path(fis_exe).is_file() and fis_wrap and py:
            tools.append(Tool("fission_dec",
                              "SecondNewtonLaw/Fission v1.0.9-beta (MIT 預編譯 Windows x64 "
                              "二進位 Fission.Batch, 已逐位元組 vendored 於 "
                              "1-bytecode-decompilers/FissionDecompiler/, release asset sha256 "
                              "6af7b5c8… 與官方相符, 見該夾 SOURCE.txt; 純靜態 Luau 位元組碼 "
                              "BC 3-14 -> 結構化 Luau, 不執行輸入、不上網. 外層 "
                              "tools/fission_decompile.py 從它的 JSONL 取 output 並封頂"
                              "部分還原. 2026-12-13 本樹實測: 答案卡 verified.bc 163 B -> "
                              "863 B 含 add(40)/value+2 關鍵陳述與答案逐字相同(函式簽名帶它的推斷型別標註, "
                              "非逐字拷貝答案卡)、過 luau-ast 解析閘; "
                              "Fission 對任意檔證明不了交回的是原來的整個程式, 交付照樣封頂部分還原. "
                              "它刻意不在任何棒次列裡, 要用 --order fission_dec,... 自己點名)",
                              [py, str(fis_wrap), "{input}", "{output}"],
                              needs="bytecode", produces="source", timeout=600,
                              unproven_lift=True))

        # The same vendored MIT executable also has a `diagnose` subcommand this tree never
        # called: it answers, per chunk, which statements it can PROVE are wrong and which are
        # only suspicious. Our Luau gate has always been "does the text parse" (bin/luau-ast),
        # which cannot see the failure mode we measured twice (luau_dec at BCVersion 14 wrote
        # 357 B with two whole functions missing; the vendored v12 fixture lost two of three
        # prints). This is a findings report, not source, so - exactly like luad_inspect,
        # opsleuth, tovek_dec and narsil_inspect - it joins no tool_order row and only runs
        # when the user names it.
        tools.append(Tool("luau_diagnose",
                          "Luau 語意檢查器 (python 純標準函式庫外層 + 隨附上游 luau-decompiler.exe "
                          "0.2.0 的 diagnose 子命令; 對一支 Luau 位元組碼交回「可證明的缺陷」與"
                          "「可疑項」兩類判定, 上游自己寫著 Wrong 是可證明、Suspicious 不計入缺陷率; "
                          "交回的是一份 JSON 報表, 不是原始碼 —— 它不去虛擬化、不反編譯、不執行輸入, "
                          "所以它不在任何棒次列裡, 要用 --order luau_diagnose 自己點名; "
                          "2026-11-07 用這一層外層對本樹看得到的 29 支 chunk 逐支實測 3.6 秒 "
                          "(scratch/p691_luau_diagnose_works.log): 1 支被點名 1 條可證明缺陷 "
                          "(Unluau.Test/Binary/BinaryExpressionSimple.luau 的 branch_local_discarded)、"
                          "另外 28 支兩類計數都是 0; 但 0 有兩種, 所以每一支都再問一次上游的 info: "
                          "26 支它認這一版(那 0 才是「比過且乾淨」, 其中 25 支 verified_clean), "
                          "3 支 BCVersion 12 它自己寫著 diverge from upstream at opcode >= 84、"
                          "would emit plausible-but-wrong code, 這一層就把那一欄寫成 "
                          "verified_clean=false 並把那句拒絕逐字帶進報表, -console 那行也跟著講; "
                          "同一支連跑兩次報表逐位元組相同; "
                          "上游在「認不出這份檔案」時結束碼仍然是 0(實測餵一支 Luraph "
                          "源碼: 它印 Error: unsupported bytecode version 45 然後 rc=0), 所以這一步的"
                          "成敗看它交回的形狀, 讀不到計數句就由我們這一側非零結束、不交檔; "
                          "全程離線, 不上傳任何東西)",
                          [py, str(BASE / "tools" / "luau_diagnose.py"), "{input}", "{output}"],
                          mode="own", needs="bytecode", produces=None, timeout=360))

    # luadicrous (MIT, upstream commit 82bee8fd) is the second reader for Luau chunks. The
    # evidence for where it belongs in the plan is scratch/p682_luau_corpus_ab.log, measured
    # 2026-10-30 on all 29 chunks this tree can see: on BCVersion 3-9 the vendored lifter above
    # gives back more (23,557 B vs 19,604 B, and 2 vs 1 refusal) so nothing is moved there, while
    # on the v10+ side that lifter is known to write plausible-but-wrong text (its own --help
    # stops at v9). Two measured cases carry the change: the same source compiled by the bundled
    # official luau-compile into a v14 chunk lifted to 582 B that prints `sum=66 fib10=55 idx=10`,
    # character-for-character the output of the original source, where the lifter's 277 B answer
    # dies at line 13; and the vendored v12 fixture with feedback slots enabled, whose 3 print
    # statements collapse to one under the lifter and are all present here. It also refuses
    # outright (no file, exit non-zero) on the sibling fixture and on one v3 chunk, which is the
    # reason it is chained behind rather than replacing anything: a refusal hands the next step
    # the untouched bytes, exactly as before this tool existed.
    bundled_ldc = _first(bc / "luadicrous" / "bin" / ("luadicrous-rs" + _sfx))
    ldc = os.environ.get("LUADICROUS_EXE") or (str(bundled_ldc) if bundled_ldc else "")
    if ldc and Path(ldc).is_file():
        tools.append(Tool("luadicrous", "Luadicrous RS 0.1.0-alpha.1 (Rust native, Luau / Lua 5.1 "
                                        "位元組碼 -> 源碼; 上游自己寫著支持到 Luau v14, 是這棵樹裡第二台"
                                        "讀得動 v10+ 的引擎。2026-10-30 對 29 支 Luau chunk 逐支對打: "
                                        "v3-9 它交得比 luau_dec 少(23,557 B 對 19,604 B), 所以不排前面; "
                                        "v10+ 那一側 luau_dec 的解答被自己的 --help 封頂在 v9, 實測同一支"
                                        "源碼編成 v14 時它交 277 B 且執行時在第 13 行報錯, 這台交 582 B、"
                                        "用官方 luau 跑出與原來源碼逐字相同的 stdout。它也會直接拒絕"
                                        "(不交檔、非零結束), 所以排在 luau_dec 之後當第二讀者, 不取代。"
                                        "它的成果照樣走 v10+ 的「無法證明完整」封頂",
                          [ldc, "decompile", "{input}", "-o", "{output}"],
                          needs="bytecode", produces="source"))

    # luadejit (GPL-3.0, ModifAmorphic/luadejit commit 76eceae5) is a separate static
    # LuaJIT 2.x reader, not an LJD wrapper. Measured before wiring: 457 upstream tests,
    # 70/85 non-empty fixture outputs both exit 0 and match their source cards' stdout
    # (15 other cards and outputs both exit 1 with equal stdout, which is not success),
    # and 1/2 supported real chunks in this tree both exits 0 and behaviour-identical.
    # The other supported chunk exits 1 on both sides and is not counted as success. It refuses
    # seven larger real chunks explicitly, while LJD reads all nine, so this
    # stays opt-in and never enters a default ranking row. A successful static lift still
    # cannot prove completeness.
    ldj_rids, ldj_sfx = platform_candidates()
    ldj = _first(*(bc / "luadejit" / "bin" / rid / ("luadejit" + ldj_sfx)
                   for rid in ldj_rids))
    if ldj:
        tools.append(Tool("luadejit",
                          "luadejit (Rust native, GPL-3.0) - LuaJIT 2.x 位元組碼 -> 源碼; "
                          "純靜態、不執行輸入、不上網; 上游 457 測試通過; 85 支非空輸出中 "
                          "70 支與答案卡兩側都 exit 0 且 stdout 相同, 另 15 支兩側都 exit 1 不算成功; "
                          "本樹 9 支真 chunk 只解出 2 支、其中 1 支與答案卡兩側都 exit 0 且 stdout 相同, "
                          "另 7 支明確拒絕, 而 LJD 9/9 可讀, 所以只在 --order luadejit 點名時使用; "
                          "它證明不了交回的是整個程式, 狀態封頂部分還原",
                          [str(ldj), "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600, unproven_lift=True))

    # PythonLuaJITDecompiler (0o120/python-luajit-decompiler, MIT, commit dbbad388)
    # is a second, independent pure-Python static reader for LuaJIT 2.x bytecode.
    # Measured 2026-12-03 on the seven real opsleuth LuaJIT chunks in this tree:
    # 7/7 rc=0, all pass `luac -p` once the upstream UTF-8 BOM is stripped by our
    # wrapper, and two runs of one chunk are byte-identical. It writes slightly
    # less text than LJD on those seven (14,857 B vs 15,345 B), so it does not win
    # a default ranking row: it stays opt-in via --order pyluajit and is never in
    # tool_order.by_kind. It executes neither the input nor the network. Its own
    # --fail-on-unsupported-statements flag makes it refuse plausible-but-wrong
    # lifts, but there is no answer-card equivalence proof, so a delivered lift
    # is still marked unproven.
    py_tool = (bc / "PythonLuaJITDecompiler" / "luajit-decompiler.py")
    py_wrap = BASE / "src" / "pyluajit_cli.py"
    if py and py_tool.is_file() and py_wrap.is_file():
        tools.append(Tool("pyluajit",
                          "PythonLuaJITDecompiler (0o120, MIT commit dbbad388) - "
                          "LuaJIT 2.x bytecode -> source; 純 Python 零相依、靜態不執行輸入、不上網; "
                          "2026-12-03 實測本樹 7 支真 LuaJIT 檔 7/7 rc=0 且去 BOM 後全過 luac -p, "
                          "但文字比 LJD 少 (14,857 B 對 15,345 B), 所以不在任何預設棒次, "
                          "要 --order pyluajit 自己點名; 它證明不了交回的是整個程式, "
                          "交出檔自報部分還原",
                          [py, str(py_wrap), "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600,
                          unproven_lift=True))

    # LJD ships as a pure-python library, so src/ljd_cli.py is the stable CLI:
    # it runs the repo's own main.py when present, else imports the library.
    wrapper = BASE / "src" / "ljd_cli.py"
    ljd_root = next((p for p in (os.environ.get("LJD_DIR"), got / "ljd")
                     if p and (Path(p) / "ljd" / "tools.py").is_file()), None)
    if ljd_root and py and wrapper.is_file():
        tools.append(Tool("ljd", f"LJD - LuaJIT 位元組碼 -> 源碼 ({ljd_root})",
                          [py, str(wrapper), "{input}"], mode="stdout",
                          needs="bytecode", produces="source", timeout=600))
    return tools


def parse_order(text: str, known) -> list[str]:
    """--order / DEOB_ORDER: `a,b,c` (also accepts ; and 、, because a pasted Chinese list
    brings them). A key nothing knows is a typo, and the only way to notice one later is a
    tool silently missing from the plan; naming a tool this machine does not have is a
    different thing and stays legal - pick() says which ones it had to skip."""
    keys = [k for k in re.split(r"[,，;；、\s]+", (text or "").strip()) if k]
    if not keys:
        raise SystemExit("[X] --order 是空的：我要的是工具 key（用 --list 看本機有哪些）")
    dupes = [k for k in dict.fromkeys(keys) if keys.count(k) > 1]
    if dupes:
        raise SystemExit(f"[X] --order 重複了: {', '.join(dupes)}")
    unknown = [k for k in keys if k not in known]
    if unknown:
        raise SystemExit(f"[X] --order 裡沒有這些工具: {', '.join(unknown)}"
                         f"（認得的是: {', '.join(sorted(known))}）")
    return keys


def order_override(args, tools: list["Tool"]) -> list[str] | None:
    """One place decides which sequence the caller asked for, so pick() stays a pure
    function of (what is installed, what the detector said)."""
    text = (getattr(args, "order", None) or os.environ.get("DEOB_ORDER") or "").strip()
    if not text:
        return None
    return parse_order(text, KNOWN_TOOL_KEYS | {t.key for t in tools})


def plan_seq(kind: str, obfs: list[str], table: dict) -> list[str]:
    """The key sequence the routing table asks for this file, whether or not it is installed.

    This is the half of `pick()` that reads the table, lifted out so a caller can ask the
    other question too - what did the table name that this machine does not have? Keeping one
    builder means the two questions can never drift apart into two definitions of the plan.
    """
    seq: list[str] = list(table["by_kind"].get(kind, []))
    named = False
    for verdict in obfs:
        extra = table["by_verdict"].get(verdict)
        if extra:
            named = True
            seq += extra
    if not named:
        seq += table["default"]
    if kind != "lua_source":      # bytecode -> source -> static restore
        seq += table["after_bytecode"]
    return seq


def absent_readers(tools: list[Tool], kind: str, obfs: list[str]) -> list[str]:
    """Readers this file's own plan names, that never got registered on this machine.

    Why this exists (measured 2026-11-06, the defect p689 §7.1 handed over): `unluac` is only
    registered `if jar and shutil.which("java")`. On a machine without Java the whole engine
    disappears from `discover_tools()` and nothing downstream can tell an absent reader from a
    reader that found nothing - so the same 1,602,043 B bytecode file delivered 2,081,849 B on
    this box and 1,753,537 B without Java, and the smaller one carried the header line
    `Devirtualization status: FULLY_RESOLVED`. "Nothing left unresolved in the bytes I was
    handed" was never the same statement as "your whole program is here", and a reader that
    never started is the clearest case of that.

    `absent_engines()` above stays the human-facing half (it only reports keys the table has an
    instruction for); this one is the claim-facing half and deliberately has no note filter,
    because the cap must not depend on someone remembering to write prose for a new engine.

    The boundary, stated because it is easy to read this as "every missing engine is reported"
    (2026-11-06 三方審查 Q11): this only sees a key the plan actually named. An engine that
    exists upstream but appears in no row of `tool_order` (`luadec`, `de4lua`, the Luraph v11
    Java jar, `luraph_v14x_fork`) is invisible here - it is not missing from the plan, it was
    never in it. `--list` is where those live, and `README_ENGINES.md` names them as manual-only.
    """
    have = {t.key for t in tools}
    return [k for k in dict.fromkeys(plan_seq(kind, obfs, SIG["tool_order"])) if k not in have]


def absent_in_order(order: list[str], tools: list[Tool], kind: str,
                    obfs: list[str]) -> list[str]:
    """Names the user put into `--order` that this file's own table also asks for, and that this
    machine never registered.

    The intersection with `plan_seq` is the whole point (2026-11-06 三方審查第二輪 Q9): a key in
    no row of this file's table is a name the table never asked about - `pick()` prints it as
    跳過, and that is the end of it. Sending it across anyway would let a typo or a stranger's
    word become a sentence in the user's file header saying 「棒次表點名了它」, which the table
    did not. Only a reader the plan genuinely wants can cap the claim."""
    have = {t.key for t in tools}
    wanted = set(plan_seq(kind, obfs, SIG["tool_order"]))
    return [k for k in dict.fromkeys(order) if k and k in wanted and k not in have]


def pick(tools: list[Tool], kind: str, obfs: list[str],
         order: list[str] | None = None) -> list[Tool]:
    """Order the available tools for this file; hybrid obfuscation keeps several.

    The sequence is data (src/signatures.json -> tool_order), not control flow, so what
    gets tried first is readable and changeable in the same table as the signatures:
    by_kind goes first because bytecode has to become source before anything can read it,
    then the verdicts the detector actually named, in the order it named them, and the
    default only when none of the verdicts has an entry. `order` (from --order /
    DEOB_ORDER) replaces the whole thing when the caller knows better than the detector.
    """
    have = {t.key: t for t in tools}
    table = SIG["tool_order"]
    if order:
        missing = [k for k in order if k not in have]
        if missing:
            print(f"[順序] 點名的工具本機沒有，跳過: {', '.join(missing)}")
        return [have[k] for k in order if k in have]

    seq = plan_seq(kind, obfs, table)
    out, seen = [], set()
    for key in seq:
        t = have.get(key)
        if t is not None and key not in seen:
            seen.add(key)
            out.append(t)
    return out


def luau_plan(tools: list[Tool], kind: str, obfs: list[str],
              order: list[str] | None, luau_v: int) -> list[Tool]:
    """The plan for a Luau chunk, with the v10+ row of the same table applied.

    `pick()` is left with the four arguments it has always had (the test suite patches it in
    place with a fixed-arity lambda), and this wrapper is where the one fact `pick()` cannot
    see - the BCVersion of the chunk on disk - turns into a different row of
    signatures.json -> tool_order.by_kind: `luau_bytecode_risky` from
    magic.luau.version_byte_risky_min up, plain `luau_bytecode` below it.

    Why the row changes at all is measured, not preferred (2026-10-30, all 29 Luau chunks this
    tree can see, both engines called directly so the reflow step cannot be mistaken for the
    engine: scratch/p682_luau_corpus_ab.log). On v3-v9 the vendored lifter returns MORE readable
    text (23,557 B over 29 deliveries against Luadicrous' 19,604 B over 27), so that row gains
    nothing and is left exactly as it was - Luadicrous is not even a candidate there. From v10
    up the picture flips, and it is the side the dispatcher already refuses to credit: the
    lifter's own --help stops at v9, and on a v12 fixture with type feedback ON it returns 170 B
    whose whole program prints `done\t33\t66` where the same program compiled feedback-OFF prints
    six lines. Luadicrous reads both the v12 and a v14 chunk: the v14 probe comes back 582 B and,
    run by the bundled official luau, prints `sum=66 fib10=55 idx=10` - character for character
    what the original source prints.

    It goes LAST among the bytecode steps rather than first, because each later step is handed
    what the previous one produced: last means its text is the one re-flowed and delivered, and
    when it refuses outright (measured on the feedback-OFF sibling: no file at all) the file the
    previous step already returned is what stays in play, which is this builds behaviour from
    before the tool existed.
    """
    chosen = pick(tools, kind, obfs, order)
    if kind != "luau_bytecode" or luau_v < LUAU_V_RISKY or order:
        return chosen
    row = SIG["tool_order"]["by_kind"].get("luau_bytecode_risky", [])
    have = {t.key: t for t in tools}
    extra = [have[k] for k in row if k in have and k not in {t.key for t in chosen}]
    if not extra:
        return chosen
    # slot them in just before the first step that consumes source, so they stay inside the
    # bytecode-reading group instead of landing after 主管線 and being handed a text file.
    at = next((i for i, t in enumerate(chosen) if t.needs == "source"), len(chosen))
    return chosen[:at] + extra + chosen[at:]


def absent_engines(obfs: list[str], tools: list[Tool]) -> list[tuple[str, str]]:
    """Engine keys this file's own verdict calls for, this machine does not have, and the
    routing table carries an instruction for.

    Deliberately per-file and data-driven rather than a startup banner: a missing optional
    engine is only worth interrupting a run for on the run that needed it, and
    src/signatures.json -> tool_order decides both halves - which shell wants which engine,
    and what to tell the person whose machine does not have it. SKIPPED_TOOLS is the other
    half of this pair: it fires when something here is half-installed, this fires when the
    whole thing was never put down."""
    have = {t.key for t in tools}
    table = SIG["tool_order"]
    notes = table.get("absent_notes") or {}
    out, seen = [], set()
    for verdict in obfs:
        for key in table["by_verdict"].get(verdict, []):
            note = notes.get(key)
            if note and key not in have and key not in seen:
                seen.add(key)
                out.append((key, note))
    return out


MAX_LAYERS = 2       # extra passes one file may get when each pass uncovers another shell

# 等待時間這一軸有兩條線，兩條都是今天量出來的，而且分工不同：一條只講，一條才會少派一步。
#
# `READER_WARN_S` = 181 秒：本樹最大的純位元組碼 JX3_BF_Quest_Data.lua（1,602,043 B）在空載單跑
# 時四台讀者的合計（unluac-rs 16 + jte_dec 88 + clua 74 + unluac 3；牆鐘 185.5 秒，主管線自己的
# 判閘／排版／結構只佔 0.5 秒 — scratch/p687_wait_profile.log）。這條撤回昨天那句「+79 秒指向
# 我們對 1.87 MB 文字的後續處理」：各步合計就是牆鐘，jte 那一步佔牆鐘差的 94%。
#
# 硬性那一條必須比「空載的 1.5 倍」大得多，因為**併發**才是咬人的變因（scratch/p687_ceiling_load.log）：
# 同一支檔 2 台同時跑牆鐘 344.8 秒、4 台同時跑 761.2-762.7 秒，而 7 次「不砍」的跑全部交回同一份
# 2,081,849 B（md5 cf8d5faf4f5a）。今天早先那一版把 cut 設在 300 秒 = 181 × 1.5，機器一忙就砍掉
# 棒次最後的 `unluac`，而那正是這支檔的贏家 -> 交付掉到 clua 的 1,806,115 B（−275,734 B；三份
# 出貨層實證 p687_luad_{zip,installed,dev}.log 第 23 行都記著 `[上限] 出現=True`）。被砍的永遠是
# 「還沒跑的那一步」，所以餘裕要隨檔案大小給，不能按空載數字固定。
READER_WARN_S = 181             # 空載實測最壞值：超過就印 `[慢]`，但這一步照樣派工
READER_CEILING_BASE_S = 300     # 小檔的地板值（66 KB 的 game.lua 空載約 8 秒 -> 37 倍餘裕）
READER_CEILING_PER_KB_S = 1     # 每 KiB 一秒：4 台併發實測 0.49 秒/KiB，所以這是 2.05 倍餘裕
READER_CEILING_MAX_S = 1800     # 天花板：再慢就是失控，不是「機器忙」
READER_CEILING_ENV = "DEOB_READER_CEILING_S"
READER_WARN_ENV = "DEOB_READER_WARN_S"


def reader_warn() -> int:
    """超過它就讓控制台講一句 `[慢]`；不影響任何派工。"""
    raw = os.environ.get(READER_WARN_ENV, "").strip()
    if raw:
        try:
            return max(0, int(raw))
        except ValueError:
            print(f"[!] {READER_WARN_ENV}={raw!r} 不是數字，改用內建值 {READER_WARN_S} 秒")
    return READER_WARN_S


def reader_ceiling(size_bytes: int) -> int:
    """這一檔在位元組碼讀者群裡的硬性預算；超過就真的少派一步。

    地板值讓小檔不必等半小時，每 KiB 一秒讓大檔的餘裕跟著它的速度走，天花板守住「大不等於
    無上限」。`DEOB_READER_CEILING_S` 一旦設定就整個取代這條公式（拆衛用它把上限壓到 0，
    才能證明那一條有牙）。
    """
    raw = os.environ.get(READER_CEILING_ENV, "").strip()
    if raw:
        try:
            return max(0, int(raw))
        except ValueError:
            print(f"[!] {READER_CEILING_ENV}={raw!r} 不是數字，改用依大小推導的內建上限")
    kb = max(1, int(size_bytes)) // 1024
    return min(READER_CEILING_MAX_S,
               max(READER_CEILING_BASE_S, READER_CEILING_PER_KB_S * kb))

COMMENT_LINE_RE = re.compile(r"^\s*--")
# The two spellings of one claim, taken verbatim from src/i18n.js (`hdrNoDevirt`, zh at the
# 注意: line, en at the NOTE: line). tests/status.test.js and tests/deobx.test.js already treat
# this alternation as the stable contract for "no lifter ran here", so the ranking keys on the
# same words the rest of the project does - not on a byte count, and not on the separate
# `hdrTrace` notice, which means a devirtualization started and did not finish.
NO_LIFTER_RE = re.compile(r"never devirtualized|沒有經過去虛擬化")


def no_program_text(path: Path) -> bool:
    """Does this candidate contain not one statement, only comment lines?

    Measured 2026-10-18 on the frozen probe: a Prometheus file came out of the chain as 18
    lines, every one of them starting with the `-- PHASE_BOUNDARY:INIT ` marker the vendored
    pol.py prefixes to each line it re-emits, including our own report header - so the whole
    delivery was commented-out text, and it still scored well because nothing in it reads as
    a shell any more and the mangled header kept the word PARTIALLY_RESOLVED. A file like
    that is an artifact of one step's formatting, not a restored program, and it must never
    outrank a step that actually left runnable statements behind. Unknown or unreadable files
    answer False: this is a veto over a ranking, not a way to make a delivery disappear."""
    try:
        text = decode_bytes(path.read_bytes())
    except OSError:
        return False
    lines = [ln for ln in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
             if ln.strip()]
    return bool(lines) and all(COMMENT_LINE_RE.match(ln) for ln in lines)


def no_lifter_ran(path: Path) -> bool:
    """Did the pipeline itself say that *no decoding ever ran* on this file?

    `src/status.js` writes exactly one of two notices when it hands back a behaviour trace, and
    they are different claims: `hdrTrace` means a devirtualization started and did not finish,
    while `hdrNoDevirt` means no lifter ran on this file at all - the body is only the lines the
    VM happened to execute. The second one is not a restore, and it is usually far smaller than
    the script a bytecode engine decompiled one step earlier.

    Measured 2026-11-01 on the vendored `defense_witches/game.lua`: when the step before
    主管線 handed it a text whose local names tripped the `renamed_locals` feature, the pipeline
    ran the script, execution stopped at the `require` list, and the file it returned was 697 B /
    26 lines of trace - while the same run's earlier step had already delivered 176,912 B /
    8,453 lines of decompiled script. Nothing ranked one against the other, so the trace won
    (a header of its own beats an external tool's rank) and the restore disappeared. Unknown or
    unreadable files answer False: this is a veto over a ranking, not a way to hide a delivery."""
    try:
        text = decode_bytes(path.read_bytes())
    except OSError:
        return False
    head = "\n".join(text.replace("\r\n", "\n").split("\n")[:40])
    return bool(NO_LIFTER_RE.search(head))


def result_score(path: Path) -> tuple:
    """Rank two candidate outputs of the same file; the smaller tuple wins.

    What is counted is what can be checked: how many obfuscator signatures still
    survive in the result, then what our own pipeline said about its devirtualization
    (an external tool writes no such header, so it ranks between a partial lift and
    an unresolved one rather than being guessed at).

    The pipeline's own UNRESOLVED verdict is a veto in front of all of that, not one
    more term inside it. A trace file that never got past a compile error carries no
    program text at all, so it also carries no surviving signature, so counting
    signatures first ranked it *above* the external tool that had already restored the
    script - measured on the vendored 77fuscator sample, where the recovered source
    still holds the literal "77fuscator 0.6.1 EARLY BUILD" the script itself prints and
    therefore scores one leftover through no fault of the restore. The Desktop delivery
    step below already refuses to hand over an UNRESOLVED candidate; the ranking has to
    agree with it or the refusal turns "no file on the Desktop" into the outcome of a
    run that did produce a good one.

    The second veto is the same failure mode from the other side, and it is why the tuple is
    not just (UNRESOLVED, no_program_text, ...): a behaviour trace whose own header says no
    lifter ever ran on it still reads as "no leftovers, PARTIALLY_RESOLVED", so it outranked a
    bytecode engine's decompiled script more than 250x its size. See `no_lifter_ran` for the
    measured case (game.lua, 176,912 B against a 697 B trace, 2026-11-01)."""
    try:
        left = len(detect_obfuscators(path))
    except OSError:
        left = 0
    state = restore_status(path)
    rank = {"FULLY_RESOLVED": 0, "PARTIALLY_RESOLVED": 1, "TRACE_ONLY": 2, "UNRESOLVED": 3}.get(state, 2)
    return (1 if state == "UNRESOLVED" else 0,
            1 if no_lifter_ran(path) else 0,
            1 if no_program_text(path) else 0, left, rank)


def scaled_timeout(tool: Tool, src: Path) -> int:
    """deob.js gives every devirtualization round a budget that grows with the
    file size; a fixed outer bound would SIGTERM a run that is still making progress."""
    if not tool.key.startswith("main_"):
        return tool.timeout
    try:
        kb = max(1, round(src.stat().st_size / 1024))
    except OSError:
        return tool.timeout
    return min(7200, max(tool.timeout, kb * 6))


def _fmt_secs(s: float) -> str:
    s = int(round(s))
    return f"{s} 秒" if s < 120 else f"{s // 60} 分 {s % 60:02d} 秒"


def tool_input_path(tool: Tool, src: Path, out: Path) -> Path:
    """The path a tool may be handed, which for one class of tool is never the user's file.

    pol.py (Prometheus v1) takes no output argument: it writes `sys.argv[1].replace(".lua",
    "_deobf.lua")`. For a `.lua` input that lands next to it, but for anything else - a `.txt`
    picked up by a folder drop, which [1] accepts - the replacement matches nothing and the
    output path IS the input path, so that tool rewrites the user's own script in place. [1]
    never touches originals, so this kind of tool is given a copy inside the run's own output
    folder, always ending in `.lua`: the name it derives can only ever be a file we made.
    """
    return src if not tool.writes_along_input else out.parent / f"{src.stem}.{tool.key}.lua"


def run(tool: Tool, src: Path, out: Path, dry: bool,
        step: int = 0, total: int = 0, pre=PRE_UNSET, lifted_by: str = "",
        lift_unproven: str = "", engines_missing: str = "") -> bool:
    """Run one tool. `pre` is what the tool's own output file looked like before it started
    (from `hint_stamp`, `None` when there was no such file); the caller that knows passes it,
    because only then can a step that never wrote that file be told apart from one that did.

    `lifted_by` names the step that produced `src` when that is not the user's own file. It
    travels as DEOB_LIFTED_BY so the engine can put that fact in its header instead of
    claiming these bytes are the script the user dropped in; tools that don't read it ignore
    it, and the user's original never carries one.

    `lift_unproven` names the step whose lift of these bytes cannot be shown to be complete
    (Tool.unproven_lift, found the same way). It travels as DEOB_LIFT_UNPROVEN: a later engine
    that finds nothing left to strip must not turn "no shell survives" into "your whole program
    is here", because the statements an earlier static lift dropped never came back.

    `engines_missing` is the comma-separated list from `absent_readers()`: readers this file's
    own plan names that are not registered on this machine. It travels as DEOB_ENGINES_MISSING
    for the same reason - a step that finds no shell left cannot tell "the Java reader ran and
    gave back everything" from "there is no Java here, so that reader never started"."""
    given = tool_input_path(tool, src, out)
    argv = tool.expand(given, out)
    budget = scaled_timeout(tool, given)
    tag = f"[{step}/{total}] " if step and total else ""
    print(f"[執行] {tag}{tool.label}", flush=True)
    # flushed: the child of a live run shares this console and would otherwise
    # appear ahead of the line that says what is being run
    print(f"       $ {' '.join(argv)}", flush=True)
    if tool.stdin_line:
        print(f"       它不吃 argv，讀控制台這一行: "
              f"{(tool.expand_stdin(given, out) or '').strip()}", flush=True)
    if budget != tool.timeout:
        print(f"       檔案較大，單次執行上限提高到 {budget} 秒", flush=True)
    if dry:
        return False
    if given != src:
        try:
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, given)
        except OSError as e:
            # not a licence to fall back to the original: skip the step, run nothing on it
            print(f"       [!] 這一步需要一份複本才能執行（{e}），跳過；你的檔案沒有被動過")
            return False
    t0 = time.time()
    # a mode="own" tool writes its result to a file, so its stdout is pure progress
    # and the pipeline can run for minutes - buffering it would look like a hang.
    live = tool.mode == "own"
    beat = threading.Event()

    def heartbeat() -> None:
        while not beat.wait(45):
            print(f"       ... 仍在執行，已花 {_fmt_secs(time.time() - t0)}"
                  "（去虛擬化大檔會比較久，視窗沒新字不代表卡住）", flush=True)

    watcher = threading.Thread(target=heartbeat, daemon=True)
    watcher.start()
    try:
        # capture_output and an explicit stderr= are mutually exclusive to
        # subprocess.run, which raises ValueError before the child ever starts. A
        # live run wants its stdout on the console (progress) and only stderr
        # captured; a quiet run wants both pipes, which capture_output alone gives.
        streams = {"stderr": subprocess.PIPE} if live else {"capture_output": True}
        stdin_line = tool.expand_stdin(given, out)
        if stdin_line is not None:
            streams["input"] = stdin_line.encode("utf-8", "surrogateescape")
        env = {**os.environ, "DEOB_NOPAUSE": "1"}
        if lifted_by:
            env["DEOB_LIFTED_BY"] = lifted_by
        if lift_unproven:
            env["DEOB_LIFT_UNPROVEN"] = lift_unproven
        if engines_missing:
            env["DEOB_ENGINES_MISSING"] = engines_missing
        # A stdout tool's pipe IS the delivered file, so it is captured as raw bytes and
        # written back byte-for-byte. Reading it with text=True/encoding="utf-8"/
        # errors="replace" (what this did before) silently rewrites it twice over: every byte
        # that is not valid UTF-8 - and an obfuscated string constant full of raw 0x80-0xFF
        # bytes is routine - became U+FFFD, and the newline translation that text mode runs
        # both on read and on write turned the engine's own line endings into something else.
        # The capture still exits 0, so the delivered file is corrupt and every guard reads it
        # as a success. The console and status-line views decode these same bytes on purpose
        # (see _pipe_text), because a lossy read is fine for text we only show or pattern-match
        # against our own ASCII lines - it is only the file copy that has to be byte-exact.
        r = capped_external_run(argv, cwd=str(tool.cwd), timeout=budget, **streams, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"       [X] {e}", flush=True)
        return False
    except Exception as e:
        print(f"       [X] 受限執行環境無法啟動: {e} -> 這一步不執行", flush=True)
        return False
    finally:
        beat.set()
    print(f"       這一步花了 {_fmt_secs(time.time() - t0)}", flush=True)
    if tool.mode == "own":
        # A tool that manages its own output file can exit without writing it: the pipeline
        # names that file after the input's *stem*, so an earlier drop of a different script
        # (`y.lua` yesterday, `y.txt` today, same folder) sits at exactly the path this step's
        # hint points at. Taking it for this step's result is how the Desktop ends up holding
        # one script's source under another script's name, and an exit code 3 read against that
        # stale file would also announce 「部分還原」 for bytes this step never produced.
        own_hint = tool.output_hint(given)
        won = r.returncode == 0 or r.returncode == tool.partial_exit
        if won and pre is not PRE_UNSET and own_hint is not None \
                and hint_stamp(own_hint) == pre:
            print(f"       [!] 這一步（結束碼 {r.returncode}）沒有寫它自己宣告的那個輸出檔 "
                  f"{own_hint.name}："
                  + ("那一份在這一步開始之前就在這裡，內容是另一個檔案交出的"
                     if pre is not None else "那個位置上沒有任何檔案")
                  + " -> 這一步不交結果", flush=True)
            return False
    tail = _pipe_text(r.stdout).strip().splitlines()
    if tail and not live:
        # a tool's own stdout can be the user's script text coming back (a decompiler that
        # echoes, a Lua error quoting a line) - same console, same rule as every other quote
        print(f"       {visible(tail[-1][:160])}")
    if r.returncode != 0:
        if r.returncode == tool.partial_exit:
            why = why_stopped(_pipe_text(r.stderr))
            if tool.produces == "bytecode":
                # Ironbrew's beta CLI writes the dump and only then throws inside
                # Console.ReadKey(), so its exit code says nothing about the file. The file
                # itself is the only acceptable proof, and a run that never wrote one (the
                # 2.7.0 shuffle: ArgumentOutOfRangeException in the devirtualizer) must not
                # look like a result handed to the next stage.
                if not out.exists() or out.stat().st_size == 0:
                    print("       [X] 這一檔它的去虛擬化器沒有跑完，也沒有交出任何檔案"
                          + (f"（停在: {why}）" if why else "")
                          + " -> 這一步不交結果", flush=True)
                    return False
                print(f"       [~] 交出的是一份 Lua 位元組碼（{out.stat().st_size} 位元組）；"
                      "它寫完檔才在未捕捉例外上結束，所以這份要交給下一棒反編譯成源碼",
                      flush=True)
                return True
            # exit 3 means "the file we are handing over is not fully lifted", and that
            # covers a trace that lifted nothing at all. Only the output's own header says
            # which of the two happened, so quote it rather than always using the milder
            # word - the pipeline's summary was printing 「有檔案仍未還原」 two lines below a
            # 部分還原 claim (measured on a 0-byte input and a .txt).
            state = restore_status(tool.output_hint(given) or out)
            if state == "UNRESOLVED":
                if "--static-only" in tool.argv:
                    print("       [~] 主管線交出的檔案開頭寫著 UNRESOLVED: 這一檔並沒有被還原，"
                          "純靜態模式沒有執行輸入, 也沒有相符的解碼器, 已做可證明的靜態清理與格式化")
                else:
                    print("       [~] 主管線交出的檔案開頭寫著 UNRESOLVED: 這一檔並沒有被還原，"
                          "它只是沙盒跑到哪算哪的追蹤外殼")
            elif state == "TRACE_ONLY":
                print("       [~] 主管線交出的檔案開頭寫著 TRACE_ONLY: 這支檔案只是行為追蹤"
                      "（VM 實際做過的事）, 不是還原好的腳本")
            else:
                print("       [~] 主管線回報「部分還原」: 檔案有輸出，但去虛擬化沒全部跑完"
                      + (f"（執行停在: {why}）" if why else ""))
            return True
        # a tool's own stderr can be an error that quotes the user's script (a Lua compile
        # error repeats the offending line), which is this console's one remaining way to
        # receive a byte it should not act on
        print(f"       [!] exit={r.returncode} {engine_failure_reason(_pipe_text(r.stderr))}")
        return False
    if tool.mode == "own":
        return True
    if tool.mode == "stdout":
        if (r.stdout or b"").strip():
            # byte-for-byte: the engine's own line endings and every byte of a restored string
            # constant survive, which write_text(encoding=) could not promise for a script that
            # is not UTF-8 (measured in scratch/p187_stdout_utf8_probe.py).
            out.write_bytes(r.stdout)
            return True
        print("       [!] 沒有產生輸出")
        return False
    # Some decompilers exit 0 and leave an empty file behind when the input is not the
    # bytecode they understand (Unluau on a Lua 5.x .luac does exactly this). Counting
    # that as a result would let a 0-byte file win the comparison and be delivered.
    if out.exists() and out.stat().st_size == 0:
        print("       [!] 輸出檔是 0 位元組，視為沒有結果，不當成成功")
        return False
    return out.exists()


def collect_folder(folder: Path, skip: Path | None = None) -> tuple[list[Path], str]:
    """Every script under a dropped folder, with our own junk left out.

    Refuses the program folder itself (engines.json + auto-decompile.py is the
    marker), because that one is full of bundled tool sources and samples.

    `skip` is this run's own output folder when the user pointed `--out` inside the dropped
    folder: those files are results this tool wrote, so the next drop would feed them back
    in as inputs and the batch would grow by itself.
    """
    if (folder / "engines.json").is_file() and (folder / "auto-decompile.py").is_file():
        return [], "這是工具自己的安裝目錄, 裡面是範例與工具原始碼, 不是要還原的腳本"
    files, note, hidden = [], "", 0
    for p in sorted(folder.rglob("*"), key=lambda x: (len(x.parts), str(x).lower())):
        try:
            if not p.is_file():
                continue
        except OSError:
            continue
        if p.name.startswith(".") or p.suffix.lower() not in SCRIPT_EXT:
            continue
        rel = p.relative_to(folder)
        if any(part in SKIP_DIRS or part.startswith(".") for part in rel.parts[:-1]):
            continue
        if p.stem.endswith(("_反混淆", "_原始混淆")):      # our own Desktop output
            continue
        if skip is not None and under(p, skip):
            hidden += 1
            continue
        files.append(p)
    if hidden:
        note = (f"另有 {hidden} 個檔案已經略過: 它們就在這一輪的輸出目錄 {skip} 裡, "
                f"那是本工具寫出來的結果, 不是要還原的腳本")
    if len(files) > MAX_BATCH:
        cap = f"找到 {len(files)} 個, 一次最多處理 {MAX_BATCH} 個, 剩下的請分包再丟"
        note = f"{note}; {cap}" if note else cap
        files = files[:MAX_BATCH]
    return files, note


def is_our_output(path: Path) -> bool:
    return path.stem.endswith(("_反混淆", "_原始混淆"))


def script_candidate(path: Path) -> bool:
    try:
        if not path.is_file():
            return False
    except OSError:
        return False
    return (path.suffix.lower() in SCRIPT_EXT and not path.name.startswith(".")
            and not is_our_output(path))


def settle_ok(path: Path, pause: float = 0.5, sleeper=time.sleep) -> bool:
    """True when the file is non-empty and stopped growing, so we never read a
    download the browser is still writing."""
    try:
        first = path.stat().st_size
    except OSError:
        return False
    if first == 0:
        return False
    if pause:
        sleeper(pause)
    try:
        return path.stat().st_size == first
    except OSError:
        return False


def inbox_dir(override: str | None = None) -> Path:
    folder = Path(override).expanduser().resolve() if override else BASE / "inbox"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def watch_once(folder: Path, done: dict, pause: float = 0.5, seen: dict | None = None) -> list[Path]:
    """New (or re-saved with different content) settled files sitting in inbox."""
    ready = []
    for p in sorted(folder.glob("*")):
        if not script_candidate(p):
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        size = st.st_size
        if done.get(p) == size:
            continue
        if seen is not None and seen.get(p.name) == [size, int(st.st_mtime)]:
            continue        # --keep-inbox: this exact file already produced a restore
        if not settle_ok(p, pause):
            continue
        ready.append(p)
    return ready


LEDGER_NAME = ".deob-processed.json"


def ledger_path(folder: Path) -> Path:
    return folder / LEDGER_NAME


def ledger_load(folder: Path) -> dict:
    """Who this inbox already handled, so --keep-inbox can leave the original where it is
    without re-running it on every poll or after a restart. A torn or hand-edited ledger
    reads as empty, which costs a repeat run, never a lost file."""
    try:
        raw = json.loads(ledger_path(folder).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in raw.items() if isinstance(v, list)} if isinstance(raw, dict) else {}


def ledger_remember(folder: Path, seen: dict, path: Path) -> None:
    """Record [size, mtime] rather than a hash: the poll loop must not re-read a
    megabyte file every few seconds, and a re-save changes both numbers."""
    try:
        st = path.stat()
    except OSError:
        return
    seen[path.name] = [st.st_size, int(st.st_mtime)]
    try:
        ledger_path(folder).write_text(json.dumps(seen, ensure_ascii=False, indent=1),
                                       encoding="utf-8")
    except OSError as e:
        print(f"[收件] 記錄檔 {LEDGER_NAME} 寫入失敗: {e}; 重開這個資料夾可能再跑一次同一支檔")


def archive_used(path: Path, folder: Path) -> Path | None:
    """Move the inbox file into processed/ so one drop means one restore."""
    dest_dir = folder / "processed"
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest, i = dest_dir / path.name, 2
        while dest.exists():
            dest = dest_dir / f"{path.stem} ({i}){path.suffix}"
            i += 1
        shutil.move(str(path), str(dest))
        return dest
    except OSError as e:
        print(f"[排檔] 搬不動 {path.name}: {e}")
        return None


def github_repo_url(url: str) -> tuple[str, str, str, str] | None:
    """(owner, repo, ref, folder-prefix) for a repo root or /tree/ page, else None.

    Only those two are folder listings. A /blob/ page is one file and stays on the
    ordinary single-download path, so a pasted file link is never mistaken for a
    whole repository. Split on '/' instead of one big regex: GitHub names allow
    '-', '.' and unicode, and a lazy pattern silently cut them short.
    """
    m = re.match(r"https?://(?:www\.)?github\.com/(?P<path>.+)$", url.strip(), re.I)
    if not m:
        return None
    parts = [urllib.parse.unquote(p) for p in m.group("path").split("/") if p]
    if len(parts) < 2:
        return None
    owner, repo = parts[0], parts[1]
    if repo.lower().endswith(".git"):
        repo = repo[:-4]
    if not (re.fullmatch(r"[\w.-]+", owner) and re.fullmatch(r"[\w.-]+", repo)):
        return None
    if len(parts) == 2:
        return owner, repo, "", ""
    if parts[2] != "tree" or len(parts) < 4 or not re.fullmatch(r"[\w./-]+", parts[3]):
        return None
    if ".." in parts[3].split("/") or ".." in parts[4:]:
        return None          # keep the URLs we build inside the repo the user pasted
    return owner, repo, parts[3], "/".join(parts[4:])


def gh_json(url: str, opener=None) -> tuple[dict | None, str]:
    """GET a GitHub API document as an ordinary client; errors come back as text."""
    headers = {"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"}
    # an unauthenticated listing costs 60 requests an hour, which a big repository burns
    # through at once. The user's own token is the only honest way past that, and it is
    # optional: nothing here asks for a login, and no site's own gate is worked around.
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with (opener or _urlopen)(request) as response:
            return json.loads(response.read(MAX_DOWNLOAD_BYTES).decode("utf-8", "ignore")), ""
    except urllib.error.HTTPError as e:
        return None, download_failure(e)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        return None, f"連線失敗: {getattr(e, 'reason', e) or e}"


def list_repo_scripts(owner: str, repo: str, ref: str, prefix: str = "",
                      opener=None) -> tuple[list[str], str]:
    """Raw download URLs for the scripts inside a public repo folder.

    Only the *listing* uses api.github.com; every file is then fetched by the same
    plain GET download_url() uses, so a private repo simply shows its 404/403 here
    instead of being worked around.
    """
    if not ref:
        meta, why = gh_json(f"https://api.github.com/repos/{owner}/{repo}", opener)
        if meta is None:
            return [], why
        ref = meta.get("default_branch") or ""
    if not ref:
        return [], "找不到這個倉庫的分支"
    quoted_ref = "/".join(urllib.parse.quote(part) for part in ref.split("/"))
    tree, why = gh_json(
        f"https://api.github.com/repos/{owner}/{repo}/git/trees/{quoted_ref}?recursive=1",
        opener)
    if tree is None:
        return [], why
    note = "倉庫太大, GitHub 的清單被截斷, 只抓到前面一部分" if tree.get("truncated") else ""
    paths = []
    for entry in tree.get("tree", []):
        path = entry.get("path") or ""
        if entry.get("type") != "blob":
            continue
        parents = path.split("/")[:-1]
        if any(part in SKIP_DIRS or part.startswith(".") for part in parents):
            continue
        if not path.lower().endswith(REPO_SCRIPT_EXT) or is_our_output(Path(path)):
            continue
        if prefix and not path.lower().startswith((prefix + "/").lower()):
            continue
        paths.append(path)
    paths.sort(key=lambda p: p.lower())
    if len(paths) > MAX_REPO_FILES and not note:
        note = f"找到 {len(paths)} 個, 一次最多抓 {MAX_REPO_FILES} 個, 請改用資料夾連結分批"
    paths = paths[:MAX_REPO_FILES]
    return ([f"https://raw.githubusercontent.com/{owner}/{repo}/{quoted_ref}/"
             + "/".join(urllib.parse.quote(part) for part in p.split("/")) for p in paths], note)


def ensure_xlua_reader(kind: str, tools: list["Tool"]) -> None:
    """xlua_dec 靠 --provision 才有的 unluac.jar; 全新解壓樹的第一個 xLua 檔若不在這裡
    先抓, 就會在沒有讀者的情況下進鏈。provision.json 把 unluac 列為 auto:true, 所以這裡
    照 --provision 同一條路先抓再派工; 使用者說不上網（DEOB_PROVISION=0）就不抓。"""
    if kind != "xlua_bytecode" or any(t.key == "xlua_dec" for t in tools):
        return
    if os.environ.get("DEOB_PROVISION") == "0":
        return
    print("[抓取] xLua 框幀需要 unluac.jar（provision.json 的 auto:true 項目）, 先抓再派工")
    if provision(["unluac"]) == 0:
        tools[:] = discover_tools()


COV_STATUS_RE = re.compile(rb"^-- Devirtualization status: FULLY_RESOLVED[^\n]*", re.M)
# 「已經簽過覆蓋證據」的辨認只認檔頭前導註解塊裡完整形狀的那一行（片語＋計數）。
# 整檔substring比對會被內文常數騙過：一個引用到的字串常數裡恰好含有這句片語，
# 就能讓閘門跳過自己、把未經複驗的 FULLY 交出去（p693 三審 A2 的 MED2）。
COV_EVIDENCE_RE = re.compile(
    r"^-- (?:位元組碼指令流有引用、而且在本檔裡找得到的常數（字串／數字）|"
    r"bytecode constants the instruction stream references and this file contains "
    r"\(strings/numbers\)): \d+s/\d+n$")
COV_GATE_TIMEOUT_S = 120


def coverage_gate(best: Path, src: Path, kind: str, artifacts: dict,
                  origins: dict | None = None) -> None:
    """位元組碼輸入留下的每一份 FULLY 檔（不只贏家），交付前獨立複驗一次常數覆蓋
    （p693 三審 A 的 HIGH；A2 的 MED3 把範圍從贏家擴到全部 FULLY 候選）。

    deob.js 裡那同一個閘門（src/bcconsts.js）只在它自己讀到位元組碼時生效；派工鏈的
    位元組碼路線是外部讀者（unluac／unluac_rs／unluau／xlua_dec）先反編譯成文字，
    main_launcher 拿到的是源碼，內層閘門看不到參照位元組碼——2026-11-18 實測 xLua 鏈：
    檔頭簽「完全還原」而覆蓋證據一行都沒有。這裡對每一份 FULLY 檔補跑同一個檢查：
      pass    -> 保留 FULLY，檔頭補一行覆蓋證據
      fail    -> 改簽 PARTIALLY_RESOLVED，檔頭列出找不到的常數
      unknown -> 改簽 PARTIALLY_RESOLVED，照實說「無法驗證」（5.2–5.4／LuaJIT／v10+ 不在
                 建模範圍，或檢查器這一輪跑不起來）——未知不是通過。
    這是必要條件閘門，不是語意證明；只動檔頭，不動任何一行還原出來的程式。
    """
    if restore_status(best) != "FULLY_RESOLVED":
        return
    try:
        data = best.read_bytes()
    except OSError:
        return
    # 內層閘門已經簽過覆蓋證據的路線不重複簽（兩行證據讀起來像兩個不同的檢查）。
    # 只掃檔頭前導註解塊：遇到第一行不是註解的程式就停，內文常數裡的片語不算證據。
    for ln in read_header_lines(best, 400):
        if ln.startswith("--"):
            if COV_EVIDENCE_RE.match(ln):
                return
        elif ln.strip():
            break
    ref = src
    if kind == "xlua_bytecode":
        # xlua_dec 把改寫後的標準 5.4 位元組碼留在它輸出旁（<輸出>.ref.luac）；
        # 那才是這一步實際反編譯的參照，比帶框幀的原檔更接近可驗證的形狀。
        for a in artifacts["source"]:
            side = Path(str(a) + ".ref.luac")
            if side.is_file():
                ref = side
                break
    verdict = None
    node = shutil.which("node")
    if node:
        try:
            r = subprocess.run([node, str(BASE / "tools" / "cov_check.js"), str(ref), str(best)],
                               capture_output=True, timeout=COV_GATE_TIMEOUT_S)
            if r.returncode == 0:
                lines = r.stdout.decode("utf-8", errors="replace").strip().splitlines()
                if lines:
                    verdict = json.loads(lines[-1])
        except (OSError, subprocess.TimeoutExpired, ValueError):
            verdict = None
    m = COV_STATUS_RE.search(data)
    if m is None:
        return
    zh = "完全還原".encode("utf-8") in m.group(0)

    def stamp(new_bytes: bytes) -> int:
        # place_in_output 是複製不是搬移：贏家檔在輸出目錄裡可能有一個逐位元組相同的
        # 雙生副本（主管線自己那份 deob_output 輸出）。只改其中一份，另一份會留著舊的
        # FULLY 簽章——同一個交付資料夾裡兩種說法。凡是與改簽前逐位元組相同的副本一起改。
        best.write_bytes(new_bytes)
        n = 0
        candidates = list(artifacts["source"]) + list((origins or {}).values())
        for a in candidates:
            if a == best:
                continue
            try:
                if a.read_bytes() == data:
                    a.write_bytes(new_bytes)
                    n += 1
            except OSError:
                pass
        return n

    if isinstance(verdict, dict) and verdict.get("verdict") == "pass":
        cs, cn = verdict.get("checkedStrings", 0), verdict.get("checkedNumbers", 0)
        if zh:
            line = f"-- 位元組碼指令流有引用、而且在本檔裡找得到的常數（字串／數字）: {cs}s/{cn}n"
        else:
            line = ("-- bytecode constants the instruction stream references and this file "
                    f"contains (strings/numbers): {cs}s/{cn}n")
        new = data[:m.end()] + b"\n" + line.encode("utf-8") + data[m.end():]
        twins = stamp(new)
        print(f"[覆蓋閘門] 參照 {ref.name}: {cs} 字串／{cn} 數字全數在交付裡 -> 完全還原的簽章保留"
              + (f"（連同 {twins} 份逐位元組相同的副本）" if twins else ""), flush=True)
        return
    # fail 或 unknown：都把 FULLY 改簽成 PARTIAL，理由照實寫進檔頭。
    if isinstance(verdict, dict) and verdict.get("verdict") == "fail":
        ms = verdict.get("missingStrings", [])
        mn = verdict.get("missingNumbers", [])
        # 清單是截到 3 筆的顯示樣本；計數要用全量，不然丟了 100 個常數的交付
        # 會在檔頭寫成「3s/3n」，把缺口講小（p693 三審 A2 的 MED1）。
        nms = verdict.get("missingStringCount", len(ms))
        nmn = verdict.get("missingNumberCount", len(mn))
        if zh:
            why = ("-- 位元組碼指令流有引用、但本檔裡找不到的常數（字串／數字）——"
                   f"有陳述句被丟掉了，所以這不是完全還原: {nms}s/{nmn}n")
        else:
            why = ("-- bytecode constants the instruction stream references but this file does "
                   "NOT contain (strings/numbers) - statements were lost, so this is not a "
                   f"full restore: {nms}s/{nmn}n")
        extra = [why]
        # 找不到的常數是輸入檔裡的位元組：進檔頭前一律跳脫，不讓陌生文字變成可信的註解。
        for s in ms[:3]:
            extra.append("--   " + json.dumps(str(s), ensure_ascii=True)[1:-1][:80])
        for n in mn[:3]:
            extra.append(f"--   {n}")
        console = f"{nms} 字串／{nmn} 數字在交付裡找不到"
    elif isinstance(verdict, dict) and verdict.get("verdict") == "unknown":
        if zh:
            why = ("-- 注意: 常數覆蓋檢查無法驗證這支檔案（輸入的位元組碼格式不在建模範圍內，"
                   "或反編譯的是鏈中中繼檔、本輪已不留存）——未經證實的檔案不簽完全還原")
        else:
            why = ("-- NOTE: the constant-coverage check could not verify this file (input "
                   "bytecode format not modelled, or the decompiled bytecode was a chain "
                   "intermediate this run no longer holds) - an unverified file is not signed "
                   "fully restored")
        extra = [why]
        console = "參照格式不在建模範圍（Luau v3–v9／Lua 5.1 以外）, 覆蓋未知"
    else:
        if zh:
            why = ("-- 注意: 常數覆蓋檢查這一輪沒有跑成（node 或檢查器不可用）——"
                   "未經證實的檔案不簽完全還原")
        else:
            why = ("-- NOTE: the constant-coverage check did not run this time (node or the "
                   "checker unavailable) - an unverified file is not signed fully restored")
        extra = [why]
        console = "檢查器這一輪跑不起來, 覆蓋未知"
    status_line = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)" if zh
                   else "-- Devirtualization status: PARTIALLY_RESOLVED (partially resolved)")
    block = "\n".join([status_line] + extra).encode("utf-8")
    twins = stamp(data[:m.start()] + block + data[m.end():])
    print(f"[覆蓋閘門] 參照 {ref.name}: {console} -> 交付檔頭改簽部分還原（未知不是通過）"
          + (f"（連同 {twins} 份逐位元組相同的副本）" if twins else ""), flush=True)


def restore_one(src: Path, tools: list["Tool"], args) -> int:
    """The whole chain for one file: analyse, run the tools, deliver the pair."""
    kind = detect_kind(src)
    if kind == "unreadable":
        print(f"[X] 讀不到這一檔: {src}")
        print("    最常見的原因是檔案正被別的程式使用（編輯器還開著、防毒正在掃、或檔案放在")
        print("    別人的電腦上），也可能是這個帳號沒有讀取權限。關掉那個程式後再拖一次即可;")
        print("    這一次沒有讀到內容, 也沒有動到你的檔案。")
        return 1
    ensure_xlua_reader(kind, tools)
    out_dir = prepare_out_dir(args.out)
    if out_dir is None:
        return 2

    obfs = detect_obfuscators(src)
    print("=" * 62)
    print(f"[分析] 檔案     : {src.name}")
    v = luau_version(src) if kind == "luau_bytecode" else 0
    # naming the BCVersion on this line is what makes the plan below readable: a v12 chunk is
    # a different promise from a v6 one, and the user sees which of the two they handed over.
    print(f"[分析] 檔案類型 : {kind}"
          + (f" (BCVersion {v}"
             + (f"，上游聲明的支持範圍是 v3-9，這個版本解出來的文字會被當成「無法證明完整」"
                if v >= LUAU_V_RISKY else "，在隨附解譯器自己聲明支持的範圍內")
             + ")" if v else ""))
    print(f"[分析] 混淆器   : {', '.join(obfs) if obfs else '未辨識 -> 改用主管線靜態分析'}"
          + ("   [混合混淆]" if len(obfs) > 1 else ""))
    for key, note in absent_engines(obfs, tools):
        # The plan below will say what *did* run; without this line the only clue that a
        # matching engine exists at all is an absence nobody can read.
        print(f"[引擎] 這一檔的殼有對應引擎 {key}，但本機沒有它，所以這一步不會執行：")
        print(f"       {note}")
    if not obfs:
        # naming nothing is a fact about our rule table, not about the file. A protector
        # writes its own name in the first lines, so showing those characters is what turns
        # "未辨識" into a rule someone can add, instead of a guessed shell name in a log.
        print(f"[取證] 開頭     : {file_evidence(src)}")
        print("[取證] 這一檔沒命中任何簽名：把上面這行（或檔頭幾行原文）貼回來就能加一條規則；")
        print("       沒有證據的殼名我不會猜一個上去。")
    print(f"[分析] 本機工具 : {', '.join(t.key for t in tools) or '無'}")
    if static_only_on(args):
        print("[分析] 執行模型 : 靜態（這一次不執行任何輸入; 主管線走純靜態路徑, "
              "會 eval/loadstring 輸入的引擎不派工）")
    else:
        caps = sandbox_caps([t.key for t in tools])
        if caps:
            print(f"[分析] 腳本沙盒 : {caps}")

    chosen = static_plan(tools if args.all else luau_plan(tools, kind, obfs, args.order, v), args)
    # What the plan asked for and this machine never installed. `--all` runs every registered
    # tool, so nothing there is named-but-absent. `--order` is NOT exempt (2026-11-06 三方審查
    # Q9): an ordered list that names `unluac` on a machine without Java is the same silence as
    # the table naming it - `pick()` prints the skipped name, but a console line that scrolls
    # away is not what the user keeps. Yesterday's 1,753,537-byte delivery that said
    # FULLY_RESOLVED was measured with `--order`, and it still would today without this branch.
    if args.all:
        missing_readers = []
    elif args.order:
        missing_readers = absent_in_order(args.order, tools, kind, obfs)
    else:
        missing_readers = absent_readers(tools, kind, obfs)
    if missing_readers:
        print(f"[缺環境] 這一檔的棒次表點名、這台電腦卻沒有註冊: {', '.join(missing_readers)}"
              "（這一步沒有跑，就不是「跑過而沒找到」；交付的狀態因此不寫完全還原）", flush=True)
        # 兩件使用者真會做的事，逐條從本機查出來的，不是我猜的（2026-11-06 三方審查 C4／C5：
        # 「找不到執行環境」若不講清楚查的是什麼、下一步按哪裡，讀者只會以為工具壞了。選單編號對
        # START.bat 第 60-67 行核過：[2] 工具檢查、[8] 抓取缺少的執行環境、[1] 一鍵還原。）
        if not shutil.which("java"):
            print("       這一台查過了：PATH 裡找不到 java，需要 Java 的那幾台就是這樣缺席的"
                  "（jar 檔本身在不在，選單 [2] 工具檢查會講）", flush=True)
        print("       要補這一步：選單 [8] 抓缺少的執行環境（抓完別關那個視窗，它只在那個視窗生效），"
              "或用選單 [1] 在裝好的電腦上重跑；重跑請拖你原本那支混淆檔，不要拿這份交付去跑",
              flush=True)
    if not chosen:
        if static_only_on(args):
            print("[X] 靜態模式下這一檔沒有可派的步驟: 它的棒次只點名會執行輸入的引擎"
                  "（prometheus/prometheus_v2/moonveil_deobf）。原檔未動; 要允許執行請明確加 "
                  "--allow-execute；prometheus_fixed 等純靜態讀者仍可用。")
            return 3
        print("[X] 沒有可用工具. 先執行 `python auto-decompile.py --list` 檢查, 或 `--provision` 自動抓取.")
        return 3

    print(f"[計畫] 依序嘗試 : {' -> '.join(t.key for t in chosen)}"
          f"（共 {len(chosen)} 步）")
    print("=" * 62, flush=True)

    ok = 0
    # a step in the planned sequence whose input already came out whole is counted here
    # instead of being run and reported as a failure
    skipped = 0
    # steps this file did not get because the reading group already spent its ceiling
    capped = 0
    # steps that had nothing to read: the plan named an engine for an output kind that no
    # earlier step produced. It is neither 完全還原 nor a ceiling, so it gets its own count -
    # folding it into `skipped` would make 總結's sentence claim a pass-through that never happened
    noinput = 0
    # steps dispatched *after* the reading group passed the measured idle worst case: said out
    # loud, counted separately, and deliberately not taken off 總結's denominator - nothing was
    # skipped, so claiming a step disappeared here would be the same lie `[跳過]` nearly was
    slow = 0
    best: Path | None = None
    best_score = None
    # candidates the pipeline itself labelled "no lifter ever ran on this"; the ranking puts
    # them behind a decompiled script, and the notice at the end says so out loud when that
    # veto is what decided the delivery (measured 2026-11-01 on the vendored game.lua).
    trace_only: list[Path] = []
    artifacts = {"source": [src] if kind == "lua_source" else [],
                 "bytecode": [src] if kind != "lua_source" else []}
    # an outer shell is often all a tool removes: the file it writes still carries the
    # signature of the VM underneath, so re-detect the result and hand it to whatever
    # that new state calls for. Bounded by a per-tool queue and a layer cap, because a
    # tool that leaves the same signature twice in a row is not making progress.
    queued = {t.key for t in chosen}
    # which step handed over which file. The user's own path is deliberately absent: a later
    # step needs to be able to tell "this is the script you dropped in" from "an engine in
    # this same run rewrote it", because the file it writes carries that claim in its header.
    producer: dict[Path, str] = {}
    # 複製進輸出目錄的那一份，它的原件在哪：place_in_output 是複製不是搬移，覆蓋閘門
    # 改簽贏家檔時要連逐位元組相同的原件一起改，不然同一個資料夾裡兩種狀態說法。
    origins: dict[Path, Path] = {}
    # which artifacts came out of a lift whose completeness nobody can prove, and which step
    # that was. The finding follows the file rather than one step: an engine that receives such
    # a file and strips nothing has not put back the statements the lift dropped.
    unproven_lift: dict[Path, str] = {}
    layers = 0
    # seconds this one file has already spent inside the bytecode-reading group; the two lines
    # that read it (READER_WARN_S, reader_ceiling) are derived from today's measurements, see
    # the block above READER_WARN_S.
    reader_s = 0.0
    # 硬性預算跟著這檔的大小走，所以在派工前算一次就好（多層鏈上檔案會變大變小，預算不會）
    try:
        group_ceiling = reader_ceiling(src.stat().st_size)
    except OSError:
        group_ceiling = READER_CEILING_MAX_S
    warn_s = reader_warn()
    chosen = list(chosen)
    i = 0
    while i < len(chosen):
        t = chosen[i]
        i += 1
        pool = (artifacts["source"] + artifacts["bytecode"]) if t.needs == "any" else artifacts[t.needs]
        if not pool:
            noinput += 1
            print(f"[跳過] [{i}/{len(chosen)}] {t.key} 需要 {t.needs}，但前面沒有產生這種輸出 "
                  f"-> 這一步沒有東西可讀，不執行", flush=True)
            continue
        if pool[-1] != src and delivered_clean(pool[-1]):
            # the plan was made from the *original* file, so it can name an engine for a layer
            # an earlier step of this run already removed. `pool[-1] != src` keeps the first
            # step honest: a re-dropped file is judged by the tools, never excused here.
            skipped += 1
            # say which of the two facts made it clean - both are measured, neither is guessed
            left = detect_obfuscators(pool[-1])
            why = (f"檔裡唯一還讀起來像殼的, 只剩那一步故意保留下來的 Luraph 巨集前導"
                   if left else "檔裡已經沒有任何殼的特徵")
            print(f"[跳過] [{i}/{len(chosen)}] {t.key}: 上一步交出的 {pool[-1].name} 已宣告完全還原, "
                  f"{why} -> 這一步沒有東西可剝, 不執行", flush=True)
            continue
        if t.needs == "bytecode" and reader_s >= group_ceiling:
            # a separate counter on purpose: `[跳過]` above means "前面交出來的檔案已完全還原",
            # and mixing a time-out skip into that number would make 總結's sentence a lie.
            capped += 1
            print(f"[上限] [{i}/{len(chosen)}] {t.key}: 這一檔在位元組碼讀者群已花 "
                  f"{reader_s:.0f} 秒，超過 {group_ceiling} 秒上限 -> 這一步不派工，"
                  f"前面讀者交回的文字照舊交付。注意：被少派的可能是會贏的那一步，"
                  f"這一次的交付因此可能比機器空著時小；空著再跑一次，或設 "
                  f"{READER_CEILING_ENV} 提高上限", flush=True)
            continue
        if t.needs == "bytecode" and reader_s >= warn_s:
            # 這一格只負責讓「等太久」被看見：這一步照樣派工，所以不進任何分母。
            # 拆成兩條的理由在 READER_WARN_S 上面那段——今天吃虧的是「警告」沒有、而「砍」過度。
            slow += 1
            print(f"[慢] [{i}/{len(chosen)}] {t.key}: 讀者群已花 {reader_s:.0f} 秒，超過空載實測"
                  f"最壞值 {warn_s} 秒 -> 這一步照樣派工（只有 {group_ceiling} 秒那條才會"
                  f"少派一步）", flush=True)
        out = claim_out(out_dir, src, t.key)
        # The file this step is handed, remembered before anything is appended. `pool` is not a
        # copy of the artifact list but the live `artifacts[...]` itself, so a lookup of
        # `pool[-1]` made after a step succeeds reads the file that step just produced - which
        # is what silently killed an unproven-lift finding one step early (measured 2026-10-13
        # by the three-step guard: step 3 was told None about a lift step 2 had performed).
        handed = pool[-1]
        # A v10+ Luau chunk is a different promise from a v3-v9 one; see risky_luau_lift.
        # The file it hands on is carried as an unproven lift below, and the next step may
        # not turn "no shell survives" into "your whole program is here".
        handed_risky, risky_tag = risky_luau_lift(t, handed)
        if handed_risky:
            print(f"       [!] 這一步讀到的位元組碼是 BCVersion {handed_risky}（{LUAU_V_RISKY} 以上）："
                  f"解得出文字不等於解對，所以它的成果記成「無法證明完整」，交付檔不寫完全還原。",
                  flush=True)
        given = tool_input_path(t, handed, out)
        hint = t.output_hint(given) if t.mode == "own" else None
        was = hint_stamp(hint)
        step_t0 = time.perf_counter()
        ran_ok = run(t, handed, out, args.dry_run, step=i, total=len(chosen), pre=was,
                     lifted_by=producer.get(handed, ""),
                     lift_unproven=unproven_lift.get(handed, ""),
                     engines_missing=",".join(missing_readers))
        if t.needs == "bytecode" and not args.dry_run:
            reader_s += time.perf_counter() - step_t0
        if ran_ok:
            ok += 1
            if t.mode == "own":
                # run() already refused a step whose own output file was never written (an
                # earlier drop's sidecar, or nothing at all), so a step that reaches here has
                # either newly written that file or declared no position of its own.
                print(f"       [OK] {hint if hint and hint.is_file() else '(輸出位置由工具自訂)'}")
                got = hint if hint and hint.is_file() and t.produces != "bytecode" else None
                if got is not None:
                    # Rank the tool's own evidence before our cap adds a header: a raw external
                    # result belongs between partial and unresolved, not alongside a Node partial.
                    score = result_score(got)
                    placed = place_in_output(got, out_dir, given)
                    if placed != got:
                        print(f"       [輸出目錄] {placed}", flush=True)
                    artifacts["source"].append(placed)
                    if placed != got:
                        origins[placed] = got
                    producer[placed] = t.key
                    came_from = unproven_lift.get(handed, "") or risky_tag
                    if came_from or t.unproven_lift:
                        unproven_lift[placed] = came_from or t.key
                    if not cap_unproven_lift(placed, unproven_lift.get(placed, ""),
                                             artifacts, origins):
                        artifacts["source"].pop()
                        continue
                    got = placed
            else:
                print(f"       [OK] {out}")
                got = out if t.produces and t.produces != "bytecode" else None
                if t.produces:
                    if got is not None:
                        score = result_score(out)
                    artifacts[t.produces].append(out)
                    producer[out] = t.key
                    came_from = unproven_lift.get(handed, "") or risky_tag
                    if came_from or t.unproven_lift:
                        unproven_lift[out] = came_from or t.key
                    if t.produces == "source" and not cap_unproven_lift(
                            out, unproven_lift.get(out, ""), artifacts, origins):
                        artifacts[t.produces].pop()
                        continue
            if got is not None:
                if no_lifter_ran(got):
                    trace_only.append(got)
                if best_score is None or score < best_score:
                    best, best_score = got, score
                if not args.dry_run and layers < MAX_LAYERS:
                    left = detect_obfuscators(got)
                    # args.order, when set, is the caller outranking the detector: the
                    # cascade then adds nothing the pinned sequence did not name.
                    # luau_plan, not pick: a cascaded layer is a different chunk on disk, and
                    # the row its own BCVersion selects must be the row applied to it.
                    ck = detect_kind(got)
                    extra = [x for x in static_plan(
                                 luau_plan(tools, ck, left, args.order,
                                           luau_version(got) if ck == "luau_bytecode" else 0), args)
                             if x.key not in queued] if left else []
                    # The second chunk on disk has its own row, and that row can name a reader
                    # this machine never registered even when the first file's row was complete
                    # (2026-11-06 三方審查 Q10). The cap travels with the fact, not with the first
                    # guess: whatever this new plan asks for and cannot get joins the same list, so
                    # every step after it - and the header it writes - says 「部分還原」.
                    if extra:
                        newly = [k for k in absent_readers(tools, ck, left)
                                 if k not in missing_readers]
                        if newly:
                            missing_readers += newly
                            print(f"[缺環境] 剝開後那一份的棒次表又點名了: {', '.join(newly)}"
                                  "（同樣沒有跑過；往後每一步的狀態都帶著這一件）", flush=True)
                    if extra and delivered_clean(got):
                        # two independent facts, and the layer is dropped only with both: the
                        # engine that wrote this file says nothing is left, and blanking the
                        # loadstring prelude it kept leaves no signature evidence at all. Said
                        # only when this really cancels an engine - the planned step that the
                        # loop below skips has its own [跳過] line, and two notices for one
                        # decision read like two different problems.
                        print(f"       [多層] 殘留的 {', '.join(left)} 只出現在這一步保留下來的 "
                              f"Luraph 巨集前導（是函式定義, 不是另一層殼）, 而這一步已宣告完全還原"
                              f" -> 不再派下一層", flush=True)
                        extra = []
                    if extra:
                        layers += 1
                        queued.update(x.key for x in extra)
                        chosen.extend(extra)
                        print(f"[多層] {got.name} 仍帶有 {', '.join(left)} -> 再接 "
                              f"{' -> '.join(x.key for x in extra)}", flush=True)
        elif args.dry_run and t.produces:
            artifacts[t.produces].append(out)
    if not args.dry_run and kind != "lua_source":
        # 位元組碼路線的 FULLY 簽章要在交付前通過獨立覆蓋複驗（見 coverage_gate）；
        # 不只贏家：同一個輸出資料夾裡其他 FULLY 候選也是使用者讀得到的宣稱，
        # 每一份都要複驗（p693 三審 A2 的 MED3）。源碼輸入的覆蓋證據由 deob.js
        # 內層閘門自己簽，這裡不重複。
        for a in list(artifacts["source"]):
            coverage_gate(a, src, kind, artifacts, origins)
    print("=" * 62)
    # 「N/M 成功」講的是這一步有沒有跑完，不是「你的程式完整回來了」。拖放的使用者把這兩件事讀成
    # 同一件（本輪三審的普通使用者第 6 條：`[總結] 2/2 成功` 之下檔頭寫著「部分還原」）。所以這一行
    # 自己把交付的檔頭說法附在句尾；完全還原時不加任何字，舊的那一行逐字不變。
    head_state = "" if args.dry_run or best is None else restore_status(best)
    head_word = {"PARTIALLY_RESOLVED": "部分還原",
                 "TRACE_ONLY": "僅行為追蹤（不是還原結果）",
                 "UNRESOLVED": ("未還原（純靜態清理, 沒有執行輸入）" if static_only_on(args)
                                else "未還原（那是追蹤外殼，不是還原結果）")}.get(head_state, "")
    print(f"[總結] {ok}/{len(chosen) - skipped - capped - noinput} 成功"
          + (f"（另有 {skipped} 步不必執行: 前面交出來的檔案已完全還原）" if skipped else "")
          + (f"（另有 {capped} 步沒派工: 這一檔在位元組碼讀者群已達到時間上限）" if capped else "")
          + (f"（另有 {noinput} 步沒有東西可讀: 前面沒產生它那一路要的輸出）" if noinput else "")
          + (f"（其中 {slow} 步派工時讀者群已超過空載實測最壞值 {READER_WARN_S} 秒: "
             f"這只講出來，一步都沒有少派）" if slow else "")
          + (f"；交付那份的檔頭自己寫著：{head_word}" if head_word else "")
          + ("  (dry-run, 未執行)" if args.dry_run else ""))
    if not args.dry_run:
        print(f"[輸出] {out_dir}")
        if out_dir in out_refused:
            # the one line a drag-and-drop user acts on is this one - they open that folder. It has
            # to say so when the folder took nothing this run, instead of leaving 「1/1 成功」 and an
            # empty folder to be reconciled by hand.
            print(f"       但這個目錄這一次拒絕新增檔案（{out_refused[out_dir]}）: 上面各步的結果都留在它們自己的位置, "
                  f"這裡沒有這一次的東西")
        if best is not None and trace_only and best not in trace_only:
            # without this line a user cannot tell the two cases apart: the folder holds a file
            # with no header of ours on it, while the console two lines up still shows 主管線 as a
            # step that "succeeded". Say which step's text won, and that the trace lost.
            print(f"       [!] 主管線這一次交回的只是行為追蹤（它自己寫著沒有任何解碼流程在這檔上跑過）, "
                  f"排名因此把它排在前面那一步之後 -> 交付的是 "
                  f"{producer.get(best, '前面那一步')} 交出的文字（{best.name}）, 不是那份追蹤。",
                  flush=True)
        if best is not None and no_program_text(best):
            # the ranking already puts this candidate behind anything with statements in it, so
            # reaching here means nothing in this run left a line of code - say so, because a file
            # that opens with `-- Devirtualization status:` reads like a restored script. This
            # notice sits below the delivery-refusal line rather than right under `[輸出]`: that
            # second line is a contract proven by the #267 test, not something to re-flow.
            print("       [!] 交出的這一份每一行都是註解, 一行程式語句都沒有（某一步把整份檔用 `-- ` "
                  "開頭重寫了）。沒有任何候選留下可跑的碼時它才會被選中, 所以請把它當成取證, "
                  "不是還原好的腳本。", flush=True)
        if best is None:
            kept = original_in_out(out_dir, src)
            if kept is None:
                print("[交付] 連原檔都放不進這個輸出目錄, 原因見上面的 [!]／[X] 說明")
            elif kept == src:
                print(f"[交付] 沒有工具能還原這一檔; 原檔（未改動）就在這個資料夾裡: {kept.name}")
            else:
                print(f"[交付] 沒有工具能還原這一檔, 已把原檔放進輸出目錄: {kept}")
            if kept is not None:
                print("       這份副本與你丟進來的檔案完全相同（一個位元組都沒有改；位元組碼加說明文字就會壞掉）;")
                print("       每一步失敗的原因在上面各步的 [!] 行。")
        if best is not None and (getattr(args, "desktop", False)
                                 or (not args.no_desktop
                                     and os.environ.get("DEOB_DESKTOP") != "0")):
            folder = desktop_dir(args.desktop_dir)
            if folder is None:
                print("[桌面] 找不到桌面資料夾, 結果只在 output/")
            else:
                state = restore_status(best)
                if state == "UNRESOLVED":
                    print(f"[桌面] 這份結果的開頭寫著 UNRESOLVED（沒有東西被還原）, 刻意不放到桌面; "
                          f"檔案就在 {best}")
                else:
                    if args.no_original:
                        target, original = desktop_target(folder, src.stem), None
                    else:
                        target, original = desktop_pair(folder, src.stem)
                    try:
                        shutil.copyfile(best, target)
                        note = ""
                        if state.startswith("PARTIALLY"):
                            why = restore_reason(best)
                            note = (f"  (部分還原: 執行停在「{why}」, 開頭有說明)" if why
                                    else "  (部分還原, 開頭有說明)")
                        elif state == "TRACE_ONLY":
                            note = "  (僅行為追蹤: VM 做過的事, 不是還原好的腳本, 開頭有說明)"
                        print(f"[桌面] {target}{note}")
                        if original is not None:
                            shutil.copyfile(src, original)
                            print(f"[桌面] {original}  (原始混淆檔, 未改動)")
                    except OSError as e:
                        print(f"[桌面] 複製失敗: {e}; 結果仍在 {best}")
    return 0 if (ok or args.dry_run) else 1


def run_folder(folder: Path, tools: list["Tool"], args) -> int:
    """Drag one folder, get one Desktop pair per script inside it."""
    skip = results_folder(Path(args.out).expanduser(), folder) if args.out else None
    files, note = collect_folder(folder, skip)
    print("=" * 62)
    print(f"[批次] 資料夾   : {folder}")
    print(f"[批次] 可還原檔 : {len(files)} 個")
    if note:
        print(f"[批次] [!] {note}")
    print("=" * 62)
    if not files:
        print(f"[X] 這個資料夾裡沒有腳本檔 ({' / '.join(SCRIPT_EXT)})")
        return 2
    failed: list[str] = []
    for i, path in enumerate(files, 1):
        print(f"\n[批次] ({i}/{len(files)}) {path.relative_to(folder)}")
        rc = restore_one(path, tools, args)
        if rc == 3:
            return 3
        if rc:
            failed.append(path.name)
    print("\n" + "=" * 62)
    print(f"[批次] 完成 {len(files) - len(failed)}/{len(files)} 個"
          + (f"; 失敗: {', '.join(failed[:8])}{' ...' if len(failed) > 8 else ''}" if failed else ""))
    return 0 if not failed else 1


def run_repo(info: tuple[str, str, str, str], tools: list["Tool"], args) -> int:
    """List a public repo folder through the GitHub API, then plain-download each file."""
    owner, repo, ref, prefix = info
    print("=" * 62)
    print(f"[倉庫] {owner}/{repo}" + (f" @ {ref}" if ref else "") + (f" / {prefix}" if prefix else ""))
    print("=" * 62)
    urls, note = list_repo_scripts(owner, repo, ref, prefix)
    if not urls:
        report_blocked(f"https://github.com/{owner}/{repo}"
                       + (f"/tree/{ref}" if ref else "") + (f"/{prefix}" if prefix else ""),
                       note or "這個位置裡沒有 .lua 腳本, 或倉庫抓不到清單")
        return 2
    print(f"[倉庫] 清單裡有 {len(urls)} 個腳本檔, 逐檔用一般下載抓:")
    if note:
        print(f"[倉庫] [!] {note}")
    dest_folder = BASE / "input_downloads" / f"{owner}-{repo}"
    files, first_why = [], ""
    for url in urls:
        dest, why = download_url(url, dest_folder)
        if dest is None:
            short = (why or "").splitlines()[0] if why else "抓不到"
            print(f"  [!] {url.rsplit('/', 1)[-1]}: {short}")
            first_why = first_why or why
            continue
        print(f"  [OK] {dest.name}  <- {url.split('githubusercontent.com/', 1)[-1]}")
        files.append(dest)
    if not files:
        report_blocked(urls[0], first_why or "全部檔案都抓不到")
        return 2
    failed: list[str] = []
    for i, path in enumerate(files, 1):
        print(f"\n[倉庫] ({i}/{len(files)}) {path.name}")
        rc = restore_one(path, tools, args)
        if rc == 3:
            return 3
        if rc:
            failed.append(path.name)
    print("\n" + "=" * 62)
    print(f"[倉庫] 抓到 {len(files)}/{len(urls)} 個, 還原完成 {len(files) - len(failed)} 個")
    return 0 if not failed else 1


def stage_copy(path: Path, work: Path) -> Path:
    """Restore from a copy, so each tool's own scratch output lands in one clearly
    named folder instead of growing next to the files the user is dropping in."""
    try:
        work.mkdir(parents=True, exist_ok=True)
        dest = work / path.name
        shutil.copyfile(path, dest)
        return dest
    except OSError as e:
        print(f"[收件] 無法複製到工作資料夾: {e}; 直接原地還原")
        return path


def run_watch(args, tools: list["Tool"]) -> int:
    """Sit on an inbox folder and restore each file as soon as it stops growing."""
    folder = inbox_dir(args.watch)
    interval = max(1.0, float(args.interval))
    # An --out that IS the inbox would have every result land back in the folder being watched,
    # which the next poll reads as a fresh script: the queue never empties and the same file is
    # restored over and over. Nothing else about this run is wrong, so say which knob to move.
    out_here = Path(args.out).expanduser() if args.out else None
    if out_here is not None and out_here.is_dir() \
            and _norm(out_here) == _norm(folder):
        print(f"[X] 輸出目錄不能就是收件資料夾本身: {folder}")
        print("    還原好的檔案會落回同一個資料夾, 下一輪又把它們當成新的腳本, 這個隊列永遠排不完。")
        print("    請把 --out 設在收件夾外面, 例: --out output   (這一次沒有處理任何檔案)")
        return 2
    # moving the drop into processed/ is what stops a re-run, but it is still the user's
    # file being relocated; --keep-inbox leaves it exactly where it was and remembers the
    # pair of numbers that identify it instead.
    keep = bool(args.keep_inbox) or os.environ.get("DEOB_WATCH_MOVE") == "0"
    seen = ledger_load(folder) if keep else None
    print("=" * 62)
    print(f"[收件] 監控資料夾: {folder}")
    print("[收件] 把腳本丟進這個資料夾就好: 檔寫完後自動還原, 桌面照樣出現")
    print("[收件] <檔名>_反混淆.lua 與 <檔名>_原始混淆.lua 兩份,")
    print("[收件] " + ("原件留在原位（--keep-inbox）: 跑過的記在 " + LEDGER_NAME + "，重開也不重跑。"
                        if keep else "處理過的原件搬到 processed\\ 留底, 不會重複跑。"))
    print("[收件] 各工具的 intermediary 輸出集中在 _working\\, 隨時可以整個刪除。")
    print("[收件] " + ("--once: 掃一次就結束。" if args.once else "Ctrl+C 停止。"))
    print("=" * 62)
    done: dict[Path, int] = {}
    handled, failed = 0, []
    while True:
        for path in watch_once(folder, done, 0.0 if args.once else min(1.0, interval), seen):
            handled += 1
            print(f"\n[收件] ({handled}) {path.name}")
            try:
                done[path] = path.stat().st_size
            except OSError:
                done[path] = -1
            rc = restore_one(stage_copy(path, folder / "_working"), tools, args)
            if rc == 3:
                return 3
            if rc:
                failed.append(path.name)
            if keep:
                ledger_remember(folder, seen, path)
            else:
                moved = archive_used(path, folder)
                if moved is not None:
                    print(f"[收件] 原件搬到 {moved}")
        if args.once:
            break
        time.sleep(interval)
    print("\n" + "=" * 62)
    print(f"[收件] 本次處理 {handled} 個"
          + (f"; 失敗: {', '.join(failed)}" if failed else ""))
    return 0 if not failed else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="Revelune (Lua 智能自動化還原)")
    ap.add_argument("input", nargs="?", help="要還原的檔案、資料夾, 或 http(s):// 連結 (含 GitHub 倉庫/資料夾網頁連結)")
    ap.add_argument("--all", action="store_true", help="嘗試所有本機可用的工具")
    ap.add_argument("--dry-run", action="store_true", help="只顯示計畫, 不執行")
    ap.add_argument("--list", action="store_true", help="列出本機可用工具")
    ap.add_argument("--provision", nargs="*", metavar="ID", default=None,
                    help="從工具官方來源抓取缺少的工具 (不給 ID = 抓所有 auto 項目), 抓完立刻重新探索")
    ap.add_argument("--no-provision", action="store_true",
                    help="這一次不自動抓取任何外部工具 (等同 DEOB_PROVISION=0)")
    ap.add_argument("--out", default=str(BASE / "output"), help="輸出目錄 (預設 output/)")
    ap.add_argument("--order", default=None, metavar="KEY[,KEY...]",
                    help="自己指定工具順序 (覆寫 src/signatures.json 的 tool_order 與 DEOB_ORDER); "
                         "用 --list 看可用的 key")
    ap.add_argument("--no-desktop", action="store_true",
                    help="不要把結果複製到桌面 (預設會複製 <檔名>_反混淆.lua 與 <檔名>_原始混淆.lua 兩份; 也可設 DEOB_DESKTOP=0)")
    ap.add_argument("--desktop", action="store_true",
                    help="這一次一定要複製到桌面 (覆寫 DEOB_DESKTOP=0; 公開發行模式預設不碰桌面, "
                         "這是它的明確同意開關; 與 --no-desktop 同時給會被拒絕)")
    ap.add_argument("--static-only", action="store_true",
                    help="這一次不執行任何輸入: 主管線改走它自己的純靜態路徑 (deob.js --static-only), "
                         "prometheus/prometheus_v2/moonveil_deobf 不派工 (它們會 eval/loadstring "
                         "輸入或啟動 Luau 處理輸入); prometheus_fixed 等純靜態讀者仍可用; "
                         "也可設 DEOB_STATIC_ONLY=1 讓整個視窗預設靜態")
    ap.add_argument("--allow-execute", action="store_true",
                    help="明確同意這一次允許執行輸入 (沙盒追蹤), 覆寫 DEOB_STATIC_ONLY=1; "
                         "不覆寫 --static-only 本身")
    ap.add_argument("--no-original", action="store_true",
                    help="桌面只放還原檔, 不再複製一份未改動的原始混淆檔")
    ap.add_argument("--desktop-dir", default=None,
                    help="自訂「桌面」位置, 主要給測試或隨身碟用")
    ap.add_argument("--keep-inbox", action="store_true",
                    help="搭配 --watch: 原件留在原位不搬到 processed\\，改用 "
                         f"{LEDGER_NAME} 記錄去重 (等同 DEOB_WATCH_MOVE=0)")
    ap.add_argument("--watch", nargs="?", const=str(BASE / "inbox"), default=None, metavar="DIR",
                    help="監控收件資料夾 (不給 DIR 就用 inbox\\): 新檔寫完就自動還原, 原件搬到 processed\\ "
                         "(加 --keep-inbox 就不搬)")
    ap.add_argument("--once", action="store_true",
                    help="搭配 --watch: 只掃一次就結束 (給排程或測試用)")
    ap.add_argument("--interval", type=float, default=3.0,
                    help="搭配 --watch: 幾秒掃一次收件資料夾 (預設 3)")
    args = ap.parse_args()
    if args.desktop and args.no_desktop:
        print("[X] --desktop 與 --no-desktop 同時給: 一個說一定要、一個說一定不要, 這一步不猜。")
        return 2
    if os.environ.get("DEOB_PUBLIC_MODE") == "1":
        # The public-release window (PUBLIC_MODE.bat) flips the three defaults the privacy
        # review named: execute nothing, touch no Desktop, fetch nothing. Each has an explicit
        # per-run opt-in, and this banner is the first-run notice that says so - a drag-and-drop
        # tool must not stop on an interactive question, so the consent is a flag, not a prompt.
        print("[公開發行模式] 預設已翻轉: 不執行任何輸入（靜態）、不複製到桌面、不自動下載工具。")
        print("  明確同意才開: --allow-execute（允許沙盒執行）、--desktop（這一次複製到桌面）、"
              "--provision（這一次抓取缺的工具）。")
    if args.allow_execute and os.environ.get("DEOB_STATIC_ONLY") == "1" and not args.static_only:
        print("[靜態] DEOB_STATIC_ONLY=1 被 --allow-execute 明確覆寫: 這一次允許執行輸入（沙盒追蹤）。")
        # 同意要一路傳到子程序：deob.js 自己也讀 DEOB_STATIC_ONLY（直接呼叫時的防線），
        # 只改派工器的判斷而不改環境，主管線的子程序仍會走靜態路徑——p692h 實測：
        # PUBLIC_MODE.bat + --allow-execute 的探針沒有執行，見證字串不出現。
        # 這裡把「這個程序與其所有子程序」的環境一次改對；--static-only 旗標仍在時
        # 不進這個分支，旗標的優先序不變。
        os.environ["DEOB_STATIC_ONLY"] = "0"
    if args.input:
        args.input = clean_input(args.input)
    if args.watch:
        args.watch = clean_input(args.watch)

    if args.input and args.watch is None:
        name = Path(args.input).name if not is_url(args.input) else args.input
        # this line quotes what the user typed, so it follows the same display rule as the
        # evidence lines: a pasted link can carry an ESC, and a Windows name cannot, but an
        # argument can. Printing it raw lets that byte retitle the window mid-run. It is also
        # where a pasted ?key= used to reach the console whole, so the link goes through
        # redact_url() first - display only, the fetch below still gets args.input.
        print(f"[啟動] {visible(redact_url(name))} ...", flush=True)

    if args.no_provision:
        os.environ["DEOB_PROVISION"] = "0"

    tools = discover_tools()
    # resolved against what this machine actually has, so a typo in --order stops here
    # instead of becoming a tool that quietly never ran
    args.order = order_override(args, tools)

    if args.provision is not None:
        rc = provision(args.provision)
        if rc != 0:
            print(f"[!] 抓取步驟回報 exit={rc}; 已可用的工具仍會照常使用")
        tools = discover_tools()
        print(f"[探索] 目前可用工具: {', '.join(t.key for t in tools) or '無'}")
    report_skipped()

    if args.list or (not args.input and args.watch is None):
        print("本機可用工具:")
        for t in tools:
            print(f"  [OK] {t.key:<14} {t.label}")
        if not tools:
            print("  (無)")
            print("  提示: python auto-decompile.py --provision 可以自動抓取缺少的工具")
        # engines this folder deliberately does not carry: --provision will never fetch them
        # and they are not in the zip, so `--list` is the one place their name is useful
        # before a person drops a file that needs one. Same table the per-file [引擎] line
        # reads, so the two can only disagree because the tool appeared or disappeared.
        have = {t.key for t in tools}
        notes = SIG["tool_order"].get("absent_notes") or {}
        if notes:
            print("\n需要自己放的引擎 (不在壓縮檔裡，也不會自動抓取):")
            for key, note in notes.items():
                if key in have:
                    print(f"  [OK] {key:<14} 本機已就位")
                else:
                    print(f"  [缺] {key:<14} {note}")
        if not args.input:
            print("\n用法: python auto-decompile.py <檔案|資料夾|https://連結> [--all] [--dry-run] [--list] [--no-provision] [--no-desktop] [--no-original]")
            print("     靜態模式（不執行任何輸入）: --static-only 或 DEOB_STATIC_ONLY=1; 明確同意執行: --allow-execute")
            print("     公開發行模式（預設靜態/不碰桌面/不下載）: PUBLIC_MODE.bat; 桌面同意開關: --desktop")
            print("     python auto-decompile.py --watch [資料夾] [--interval 秒] [--once] [--keep-inbox]   收件資料夾自動排檔")
            print("     直接把檔案或資料夾拖放到 auto-decompile.bat; 連結與倉庫請用 START 選單的 [7]")
            print("     工具順序自訂: --order ljd,unluac,main_launcher (或設 DEOB_ORDER); 表裡預設值在 src/signatures.json")
        return 0

    # check the promised output folder once, before any tool is started: a mistyped --out
    # should cost a second, not a whole run that then has nowhere to put its result
    if prepare_out_dir(args.out) is None:
        return 2

    if args.watch is not None:
        return run_watch(args, tools)

    # a scheme we do not fetch used to be treated as a file name, and Windows ate the
    # colons on the way: pasting file:///C:/Windows/win.ini answered 「檔案不存在:
    # C:Windows\win.ini」, a path that is neither what the user typed nor anything they
    # could act on. Say which protocol this is and what to type instead.
    if not is_url(args.input):
        m = re.match(r"^([A-Za-z][A-Za-z0-9+.\-]{1,}):(//)?", args.input.strip())
        if m:
            scheme = m.group(1).lower()
            if scheme in ("http", "https"):
                # the protocol is the one thing this user got right, so the line below would
                # blame them for it; what actually failed is the shape of the link. is_url()
                # needs one unbroken token, so a dragged/word-wrapped link with a space, or a
                # typo'd `http::`, lands here instead of the fetch path.
                print(f"[X] 這是一個 {scheme} 連結, 但它的形狀不完整, 工具抓不起來")
                print(f"    收到的內容: {visible(args.input.strip())[:160]}")
                print("    最常見的原因是連結裡有空白（複製時斷行、或檔名本身有空白）,")
                print("    或是打成了 http::／https:: 這種多一個冒號的樣子。")
                print("    請貼一條連續、中間沒有空格的直連, 空格改成 %20, 例:")
                print("    https://raw.githubusercontent.com/擁有者/倉庫/分支/檔名.lua")
                print("    檔案在自己電腦上: 直接把檔案拖進這個視窗即可, 不必貼連結")
                return 2
            print(f"[X] 這個輸入的協定是 {scheme}:, 工具只抓 http:// 與 https:// 的直連")
            if scheme == "file":
                print("    自己電腦上的檔案: 直接把檔案拖進這個視窗, 或放進 inbox\\ 再用 --watch")
            else:
                print("    請改用 http(s) 直連、GitHub 網頁連結 (含 /tree/分支/資料夾), 或直接拖檔案")
            return 2

    if is_url(args.input):
        repo = github_repo_url(args.input)
        if repo is not None:
            return run_repo(repo, tools, args)
        dest, why = download_url(args.input, BASE / "input_downloads")
        if dest is None:
            report_blocked(args.input.strip(), why)
            return 2
        print(f"[連結] 已下載 {dest.stat().st_size:,} bytes -> {dest}")
        return restore_one(dest, tools, args)

    src = Path(args.input).expanduser().resolve()
    if src.is_dir():
        return run_folder(src, tools, args)
    if not src.is_file():
        # a path that does not exist is still a string the user typed, and resolve() keeps
        # control bytes a real Windows file name could never hold
        print(f"[X] 檔案不存在: {visible(str(src))}")
        return 2
    return restore_one(src, tools, args)


if __name__ == "__main__":
    sys.exit(main())

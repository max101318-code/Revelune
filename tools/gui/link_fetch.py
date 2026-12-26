# -*- coding: utf-8 -*-
"""乾淨開源連結抓取（純標準庫，只做公開純文字 GET，不繞過任何防護頁）。

保留原設計的介面約定，方便既有工作流程接續：
  - 12 位碼：首位選語言 1=繁中 2=簡中 3=英文 4=日文，其他字元預設繁中；
    後 11 位隨機，且每次生成的碼都與輸出資料夾既有檔名不同。
  - LOADING 前綴／裸網域／完整網址都接受，正規化成 http(s) URL。
  - 輸出到 exe（或本檔）旁邊的「連結抓取LUA資料夾」/<12位碼>.LUA。

拿掉（不進開源包，避免交付規避他人技術保護措施的工具）：
  - 任何防護頁／驗證頁的偵測與規避流程。
  - 六層重試繞過（偽造瀏覽器標頭、Referer 欺騙、冒充瀏覽器導覽、
    借外部工具帶 cookie、切換 http/https 協定）。
只做一般公開 GET：固定且誠實的 User-Agent、gzip/deflate 解壓、大小上限；
遇到 4xx／5xx、防護頁或非純文字內容如實回報失敗，不重試、不繞過。
"""
from __future__ import annotations

import gzip
import hashlib
import os
import re
import secrets
import string
import sys
import urllib.error
import urllib.parse
import urllib.request
import zlib

OUT_DIR_NAME = "連結抓取LUA資料夾"
LANGS = {"1": "zh-Hant", "2": "zh-Hans", "3": "en", "4": "ja"}
LANG_TO_FIRST = {"zh-Hant": "1", "zh-Hans": "2", "en": "3", "ja": "4"}
CODE_ALPHABET = string.ascii_lowercase + string.digits
BAD_CODE_CHARS = set('\\/:*?"<>|')
MAX_BYTES = 20 * 1024 * 1024
TIMEOUT = 25
UA = "ReveluneLinkFetch/1.0 (+public plain-text GET)"

URL_RE = re.compile(r"https?://[^\s\"'<>\)\]\}]+", re.I)
# 使用者常把連結夾在中文句子裡（「連結：https://…，請抓」）：遇到全形標點／中日韓字元就切斷，
# 免得整段中文被當成網址的一部分送出去。
_URL_STOP_RE = re.compile(r"[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]")
_TAIL_PUNCT = ".,;:!?'\""
DOMAIN_RE = re.compile(
    r"^(?:[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?::\d+)?(?:[/?#].*)?$")
HOSTPORT_RE = re.compile(r"^[A-Za-z0-9.\-]+:\d+(?:[/?#].*)?$")


def _cut_tail(u: str) -> str:
    """切掉網址尾端夾帶的中文／全形標點與句末標點。"""
    u = _URL_STOP_RE.split(u or "", 1)[0]
    return u.rstrip(_TAIL_PUNCT)


def base_dir() -> str:
    """exe（或本檔）所在目錄；輸出資料夾就放這裡。"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


def out_dir() -> str:
    d = os.path.join(base_dir(), OUT_DIR_NAME)
    os.makedirs(d, exist_ok=True)
    return d


def parse_code(code_raw) -> dict | None:
    """驗證 12 位碼；回傳 {'code', 'lang'} 或 None。"""
    code = (code_raw or "").strip()
    if len(code) != 12:
        return None
    for ch in code:
        if ch in BAD_CODE_CHARS or ch.isspace() or ord(ch) < 32:
            return None
    return {"code": code, "lang": LANGS.get(code[0], "zh-Hant")}


def make_code(lang: str = "zh-Hant") -> str:
    """產生 12 位不重複碼：首位依語言，後 11 位隨機，避開輸出資料夾既有檔名。"""
    d = out_dir()
    existing = set(os.listdir(d))
    first = LANG_TO_FIRST.get(lang, "1")
    for _ in range(200):
        code = first + "".join(secrets.choice(CODE_ALPHABET) for _ in range(11))
        if (code + ".LUA") not in existing and (code + ".lua") not in existing:
            return code
    raise RuntimeError("could not generate a unique 12-character code")


def normalize_url(raw):
    """把 LOADING 前綴／裸網域／完整網址正規化成 http(s) URL；無效回 None。"""
    s = (raw or "").strip()
    if not s:
        return None
    m = URL_RE.search(s)
    if m:
        u = _cut_tail(m.group(0))
    else:
        m2 = re.match(r"^\s*loading[\s:=\-]*", s, re.I)
        rest = s[m2.end():].strip() if m2 else s
        if not rest or rest.startswith("."):
            return None
        u = _cut_tail(rest)
        if not u:
            return None
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.\-]*://", u):
        if re.match(
            r"^(?:localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]|$)",
            u, re.I,
        ):
            u = "http://" + u
        elif DOMAIN_RE.match(u) or HOSTPORT_RE.match(u):
            u = "https://" + u
        else:
            return None
    try:
        p = urllib.parse.urlparse(u)
    except Exception:
        return None
    if p.scheme not in ("http", "https") or not p.netloc:
        return None
    return u


def _decode_body(data: bytes, encoding: str) -> bytes:
    enc = (encoding or "").lower()
    if "gzip" in enc:
        try:
            return gzip.decompress(data)
        except Exception:
            pass
    if "deflate" in enc:
        try:
            return zlib.decompress(data)
        except Exception:
            try:
                return zlib.decompress(data, -zlib.MAX_WBITS)
            except Exception:
                pass
    return data


def fetch_public(url: str) -> dict:
    """單次公開 GET：固定誠實的 UA，不偽裝、不帶 cookie、不換協定重試。

    回傳 {'ok', 'status', 'data', 'content_type', 'final_url', 'error', 'error_code'}。
    超過 MAX_BYTES（原始位元組或解壓後）一律如實回報 too_large，不截斷、不存半份壞檔。
    """
    req = urllib.request.Request(
        url, headers={"User-Agent": UA, "Accept-Encoding": "gzip, deflate"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            status = getattr(r, "status", 200)
            ctype = r.headers.get("Content-Type", "") or ""
            enc = r.headers.get("Content-Encoding", "") or ""
            final = r.geturl()
            raw = r.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            return {"ok": False, "status": status, "data": b"", "content_type": ctype,
                    "final_url": final, "error_code": "too_large",
                    "error": "body larger than %d bytes" % MAX_BYTES}
        data = _decode_body(raw, enc)
        if len(data) > MAX_BYTES:
            return {"ok": False, "status": status, "data": b"", "content_type": ctype,
                    "final_url": final, "error_code": "too_large",
                    "error": "decoded body larger than %d bytes" % MAX_BYTES}
        return {
            "ok": True, "status": status, "data": data, "content_type": ctype,
            "final_url": final, "error": "", "error_code": "",
        }
    except urllib.error.HTTPError as e:
        return {"ok": False, "status": e.code, "data": b"", "content_type": "",
                "final_url": url, "error_code": "http",
                "error": "HTTP %s %s" % (e.code, e.reason)}
    except Exception as e:
        return {"ok": False, "status": 0, "data": b"", "content_type": "",
                "final_url": url, "error_code": "network",
                "error": "%s: %s" % (type(e).__name__, e)}


def looks_like_plain_text(data: bytes) -> bool:
    """只要判定抓回的是不是純文字（非二進位、非 HTML 防護／驗證頁）。

    這裡不做任何繞過，單純拒絕把防護頁或二進位當成 Lua 存檔。
    UTF-8 BOM 先剝掉再判，免得 BOM + HTML 的頁面混過純文字檢查。
    """
    if data.startswith(b"\xef\xbb\xbf"):
        data = data[3:]
    if not data or b"\x00" in data[:4000]:
        return False
    head = data[:4000].decode("utf-8", "replace").lstrip().lower()
    for lead in ("<!doctype html", "<html", "<head", "<body", "<!--", "<script"):
        if head.startswith(lead):
            return False
    try:
        data.decode("utf-8")
        return True
    except Exception:
        return False


def grab(raw_input, code: str) -> dict:
    """主流程：正規化 → 單次公開 GET → 純文字檢查 → 存成 <12位碼>.LUA。"""
    pc = parse_code(code)
    if pc is None:
        return {"ok": False, "error_code": "bad_code", "detail": ""}
    url = normalize_url(raw_input)
    if url is None:
        return {"ok": False, "error_code": "bad_url", "detail": raw_input or ""}
    r = fetch_public(url)
    if not r["ok"]:
        ec = r.get("error_code") or ("http" if r["status"] else "network")
        return {"ok": False, "error_code": ec, "status": r["status"],
                "detail": r["error"], "url": url}
    data = r["data"]
    if not looks_like_plain_text(data):
        return {"ok": False, "error_code": "blocked", "status": r["status"],
                "detail": r["content_type"], "url": url}
    fname = pc["code"] + ".LUA"
    path = os.path.join(out_dir(), fname)
    with open(path, "wb") as f:
        f.write(data)
    return {
        "ok": True, "error_code": "", "code": pc["code"], "saved_name": fname,
        "path": path, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        "status": r["status"], "content_type": r["content_type"],
        "final_url": r["final_url"], "lang": pc["lang"], "url": url,
    }

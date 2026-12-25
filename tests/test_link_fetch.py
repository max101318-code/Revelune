#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""乾淨開源連結抓取測試（tools/gui/link_fetch.py）。

只測純標準庫邏輯與 127.0.0.1 臨時伺服器，不連外網、不執行抓回的內容、
不碰 FULL/PARTIAL/UNRESOLVED 三態。另驗證模組確實拿掉所有防護頁繞過手法。
"""
from __future__ import annotations

import hashlib
import http.server
import os
import sys
import tempfile
import threading
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GUI = ROOT / "tools" / "gui"
sys.path.insert(0, str(GUI))
import link_fetch as lf  # noqa: E402


def _local_server(body: bytes, content_type: str = "text/plain; charset=utf-8", status: int = 200):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, "http://127.0.0.1:%d/a.lua" % srv.server_address[1]


def t_no_bypass_machinery_in_source():
    src = (GUI / "link_fetch.py").read_text(encoding="utf-8")
    for forbidden in ("CHALLENGE_MARKERS", "is_challenge", "fetch_with_bypass",
                      "Sec-Fetch", "cf-chl", "scheme-swap", "cookiejar",
                      "curl_fetch", "UA_EDGE", "UA_FIREFOX"):
        assert forbidden.lower() not in src.lower(), forbidden


def t_parse_code():
    assert lf.parse_code("1abc2345defg") == {"code": "1abc2345defg", "lang": "zh-Hant"}
    assert lf.parse_code("2abc2345defg")["lang"] == "zh-Hans"
    assert lf.parse_code("3abc2345defg")["lang"] == "en"
    assert lf.parse_code("4abc2345defg")["lang"] == "ja"
    assert lf.parse_code("9abc2345defg")["lang"] == "zh-Hant"
    assert lf.parse_code("short") is None
    assert lf.parse_code("1abc/345defg") is None
    assert lf.parse_code("1abc 345defg") is None


def t_normalize_url():
    cases = [
        ("https://example.com/a.lua", "https://example.com/a.lua"),
        ("http://example.com/a.lua", "http://example.com/a.lua"),
        ("LOADINGhttps://example.com/a.lua", "https://example.com/a.lua"),
        ("LOADING: example.com/a.lua", "https://example.com/a.lua"),
        ("LOADING https://example.com/a.lua", "https://example.com/a.lua"),
        ("example.com/a.lua", "https://example.com/a.lua"),
        ("127.0.0.1:8080/x.lua", "http://127.0.0.1:8080/x.lua"),
    ]
    for raw, want in cases:
        assert lf.normalize_url(raw) == want, (raw, lf.normalize_url(raw), want)
    assert lf.normalize_url("") is None
    assert lf.normalize_url("not a url") is None


def t_make_code_first_lang_and_unique():
    with tempfile.TemporaryDirectory() as tmp:
        orig = lf.out_dir
        lf.out_dir = lambda: tmp
        try:
            codes = [lf.make_code(lang) for lang in ("zh-Hant", "zh-Hans", "en", "ja")]
            assert [c[0] for c in codes] == ["1", "2", "3", "4"]
            for c in codes:
                assert len(c) == 12 and c[1:].isalnum()
            # 既有檔名會被避開
            (Path(tmp) / (codes[0] + ".LUA")).write_bytes(b"x")
            again = lf.make_code("zh-Hant")
            assert again != codes[0] and again[0] == "1"
            seen = set()
            for _ in range(30):
                c = lf.make_code("en")
                assert c not in seen and c[0] == "3" and len(c) == 12
                seen.add(c)
        finally:
            lf.out_dir = orig


def t_looks_like_plain_text():
    assert lf.looks_like_plain_text(b"local x = 1\nreturn x\n")
    assert not lf.looks_like_plain_text(b"")
    assert not lf.looks_like_plain_text(b"\x00\x01\x02binary")
    assert not lf.looks_like_plain_text(b"<!DOCTYPE html><html>Just a moment...</html>")
    assert not lf.looks_like_plain_text(b"<html><body>challenge</body></html>")


def t_grab_success_and_failure():
    payload = b'local s = "hello"\nreturn s\n'
    srv, url = _local_server(payload)
    with tempfile.TemporaryDirectory() as tmp:
        orig = lf.out_dir
        lf.out_dir = lambda: tmp
        try:
            r = lf.grab(url, "1abc2345defg")
            assert r["ok"], r
            assert r["saved_name"] == "1abc2345defg.LUA"
            assert r["size"] == len(payload)
            assert r["sha256"] == hashlib.sha256(payload).hexdigest()
            assert Path(r["path"]).read_bytes() == payload
            assert r["lang"] == "zh-Hant"

            # LOADING 前綴也接受，產生新碼
            r2 = lf.grab("LOADING " + url, "3abc2345defg")
            assert r2["ok"] and r2["lang"] == "en"
            assert r2["saved_name"] != r["saved_name"]

            assert lf.grab(url, "short")["error_code"] == "bad_code"
            assert lf.grab("not a url", "1abc2345defg")["error_code"] == "bad_url"
        finally:
            lf.out_dir = orig
            srv.shutdown()
            srv.server_close()

    # 防護頁／HTML 回傳如實判失敗，不存檔
    srv2, url2 = _local_server(b"<!DOCTYPE html><html>Just a moment...</html>", "text/html")
    with tempfile.TemporaryDirectory() as tmp:
        orig = lf.out_dir
        lf.out_dir = lambda: tmp
        try:
            r = lf.grab(url2, "1abc2345defg")
            assert not r["ok"] and r["error_code"] == "blocked", r
            assert os.listdir(tmp) == []
        finally:
            lf.out_dir = orig
            srv2.shutdown()
            srv2.server_close()

    # HTTP 404 如實回報
    srv3, url3 = _local_server(b"nope", status=404)
    with tempfile.TemporaryDirectory() as tmp:
        orig = lf.out_dir
        lf.out_dir = lambda: tmp
        try:
            r = lf.grab(url3, "1abc2345defg")
            assert not r["ok"] and r["error_code"] == "http" and r["status"] == 404, r
        finally:
            lf.out_dir = orig
            srv3.shutdown()
            srv3.server_close()


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    for fn in tests:
        try:
            fn()
            print(f"  ok {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"# {len(tests) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

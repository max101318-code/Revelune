#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GUI 四語介面測試（預設英文＋繁中／簡中／日文切換）。

只讀 assets/gui_i18n.json 與 tools/gui/revelune_gui.py 的純字串注入，
不啟動 pywebview、不開視窗、不執行 Lua、不碰 FULL/PARTIAL/UNRESOLVED 三態。
本檔自身亦遵守繁體書寫（簡中斷言用 \\u 轉義，不留簡體字形在原始碼）。
"""
from __future__ import annotations

import json
import re
import sys
import traceback
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GUI_SRC = ROOT / "tools" / "gui" / "revelune_gui.py"
I18N_PATH = ROOT / "assets" / "gui_i18n.json"
# tools/gui/ 是產品化外殼，不進桌面 zip（見 build_zip.py 的 excluded）；
# 因此包內只驗證語言包本身，GUI 注入與 tr() 測試僅在開發源有 revelune_gui.py 時跑。
HAS_GUI = GUI_SRC.is_file()

if HAS_GUI:
    sys.path.insert(0, str(ROOT / "tools" / "gui"))
    # webview 只在 GUI 真正啟動時需要；注入與翻譯邏輯是純字串，stub 掉即可單測。
    if "webview" not in sys.modules:
        stub = types.ModuleType("webview")
        stub.create_window = lambda *a, **kw: None
        stub.start = lambda *a, **kw: None
        sys.modules["webview"] = stub
    import revelune_gui as g  # noqa: E402


def _i18n():
    if HAS_GUI:
        return g.load_i18n()
    return json.loads(I18N_PATH.read_text(encoding="utf-8"))


class Skip(Exception):
    pass


def _require_gui():
    if not HAS_GUI:
        raise Skip("tools/gui/ not shipped in zip; GUI shell tests only run in dev source")


def _placeholders(s: str) -> list[str]:
    return sorted(set(re.findall(r"\{([a-z_]+)\}", s)))


def t_i18n_schema_and_default():
    d = _i18n()
    assert d["schema"] == "revelune.gui-i18n/1"
    assert d["default"] == "en"
    assert set(d["locales"]) == {"en", "zh-Hant", "zh-Hans", "ja"}


def t_lang_names_complete():
    d = _i18n()
    assert set(d["lang_names"]) == set(d["locales"])
    for code, name in d["lang_names"].items():
        assert isinstance(name, str) and name.strip(), code


def t_all_locales_same_key_set():
    locs = _i18n()["locales"]
    base = set(locs["en"])
    assert len(base) >= 50
    for code, table in locs.items():
        assert set(table) == base, (code, sorted(base ^ set(table)))


def t_placeholders_consistent():
    locs = _i18n()["locales"]
    for key in locs["en"]:
        want = _placeholders(locs["en"][key])
        for code, table in locs.items():
            assert _placeholders(table[key]) == want, (key, code)


def t_no_empty_translations():
    for code, table in _i18n()["locales"].items():
        for key, val in table.items():
            assert isinstance(val, str) and val.strip(), (code, key)


def t_tr_localizes_and_formats():
    _require_gui()
    d = _i18n()
    assert g.tr(d, "btn_run", "en") == "Restore"
    assert g.tr(d, "btn_run", "zh-Hant") != g.tr(d, "btn_run", "zh-Hans")
    assert g.tr(d, "btn_run", "ja") != g.tr(d, "btn_run", "en")
    assert g.tr(d, "status_pending", "en", n=3) == "3 file(s) queued"
    assert "3" in g.tr(d, "status_pending", "ja", n=3)


def t_tr_falls_back_to_english():
    _require_gui()
    d = _i18n()
    assert g.tr(d, "btn_run", "xx-YY") == "Restore"
    assert g.tr(d, "no_such_key", "en") == "no_such_key"


def t_default_language_is_english():
    _require_gui()
    assert g.DEFAULT_LANG == "en"
    assert g.APP_TITLE.startswith("Revelune")
    assert "Deobfuscator" in g.APP_TITLE
    assert g.build_html().count('<html lang="en">') == 1


def t_build_html_injects_all_locales():
    _require_gui()
    d = _i18n()
    h = g.build_html(d)
    assert 'const DEFAULT_LANG = "en"' in h
    assert "__I18N_JSON__" not in h
    assert "__LANG_NAMES_JSON__" not in h
    assert "__DEFAULT_LANG__" not in h
    assert "English" in h
    # 四個語言顯示名都從 JSON 注入，不在 .py 裡寫簡體／日文字形
    for name in d["lang_names"].values():
        assert name in h


def t_html_data_i18n_keys_all_resolve():
    _require_gui()
    h = g.build_html()
    keys = re.findall(r'data-i18n(?:-html)?="([^"]+)"', h)
    assert len(keys) >= 12
    for code, table in _i18n()["locales"].items():
        for key in keys:
            assert key in table, (code, key)


def t_html_has_language_selector_and_apply_lang():
    _require_gui()
    h = g.build_html()
    assert 'id="lang"' in h
    assert "function applyLang" in h
    assert "localStorage.setItem('revelune_lang'" in h
    assert "document.documentElement.lang = curLang" in h


def t_api_accepts_lang_and_localizes():
    _require_gui()
    api = g.Api()
    assert api.audit([], "en")["log"] == "No files selected"
    assert api.audit([], "ja")["log"] == "\u30d5\u30a1\u30a4\u30eb\u304c\u9078\u629e\u3055\u308c\u3066\u3044\u307e\u305b\u3093"
    assert api.restore([], None, "en")["log"] == "No files selected"


def t_no_three_state_verdicts_in_i18n():
    text = json.dumps(_i18n(), ensure_ascii=False)
    assert "FULLY_RESOLVED" in text  # 如實轉述檔頭標記，非改判詞
    assert "PARTIALLY_RESOLVED" in text
    assert "unproven_lift" in text
    # 字典不產生判定，只翻譯介面文字
    assert "CONSERVED" not in text
    assert "UNPROVEN" not in text


def t_html_has_url_fetch_checkbox_and_input():
    _require_gui()
    h = g.build_html()
    assert 'id="urlMode"' in h
    assert 'id="urlBox"' in h
    assert 'data-i18n-ph="url_ph"' in h
    assert "status.pending_fetch" in h  # 黃字「抓取連結中請稍後」
    assert "function syncUrlMode" in h
    assert "fetch_and_restore" in h


def t_fetch_and_restore_localizes_and_rejects_empty():
    _require_gui()
    api = g.Api()
    assert api.fetch_and_restore("", None, "en")["log"] == "Paste a link first"
    assert api.fetch_and_restore("", None, "ja")["log"] == "\u5148\u306b\u30ea\u30f3\u30af\u3092\u8cbc\u308a\u4ed8\u3051\u3066\u304f\u3060\u3055\u3044"
    assert api.fetch_and_restore("", None, "en")["stage"] == "fetch"


def t_i18n_file_under_assets_exempt_from_hygiene():
    p = ROOT / "assets" / "gui_i18n.json"
    assert p.is_file()
    assert json.loads(p.read_text(encoding="utf-8")) == _i18n()
    # assets/ 是 hygiene 簡繁守衛的 SKIP_DIR，故簡中／日文文案不會trigger繁體掃描
    hy = ROOT / "tests" / "hygiene.test.js"
    if hy.is_file():
        assert "'assets'" in hy.read_text(encoding="utf-8")


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    failed = []
    skipped = 0
    for fn in tests:
        try:
            fn()
            print(f"  ok {fn.__name__}")
        except Skip:
            skipped += 1
            print(f"  skip {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"# {len(tests) - len(failed) - skipped} passed, {len(failed)} failed, {skipped} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune 圖形介面（真正的桌面視窗，不是 cmd）。

一個 PyInstaller onefile GUI 殼：pywebview + WebView2 渲染 HTML 介面，
後端呼叫隨程式封裝的 node.exe + Revelune 執行核心（deob.js）。

設計原則（與專案鐵律一致）：
  - 唯讀輸入：不修改使用者的原始檔。
  - 誠實標記：狀態與 unproven_lift 由 deob.js 的檔頭決定，GUI 只如實轉述。
  - 靜態優先：預設用 --static-only，不執行使用者的腳本；進階模式需明確勾選。
  - 不碰既有流程：本檔與 build_exe.py 全新的 tools/gui/ 目錄，START.bat /
    PUBLIC_MODE.bat / engines.json / decompiler-tools 完全沒動。

 PyInstaller 打包：見同目錄 build_exe.py。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import traceback
import zipfile
from pathlib import Path

# 乾淨開源連結抓取（純標準庫、只做公開純文字 GET，不繞過防護頁）；
# 與本檔同目錄，PyInstaller 打包時由 build_exe.py 一併複製進 staging。
try:
    import link_fetch as lf
except ImportError:
    lf = None

try:
    import webview
except ImportError:
    sys.stderr.write("需要先安裝 pywebview：python -m pip install pywebview pythonnet\n")
    raise

APP_VERSION = "v1.1"
APP_TITLE = f"Revelune {APP_VERSION} — Local Deobfuscator"
DEFAULT_PORT = 0  # 讓 pywebview 自己選 port

# 介面四語（預設英文）：en / zh-Hant / zh-Hans / ja。
# 所有 CJK 文案放在 assets/gui_i18n.json（hygiene 簡繁守衛豁免 assets/），
# 本檔只保留 ASCII 鍵名與繁體註解，不在 .py 裡寫簡體或日文字形。
I18N_SCHEMA = "revelune.gui-i18n/1"
DEFAULT_LANG = "en"
I18N_LANGS = ("en", "zh-Hant", "zh-Hans", "ja")
I18N_FILE = "assets/gui_i18n.json"


def _i18n_candidates() -> list[Path]:
    """可能存放語言包的路徑，按優先順序：內嵌核心 → 就地解壓樹 → 開發源。"""
    here = (Path(sys.executable).resolve().parent if getattr(sys, "frozen", False)
            else Path(__file__).resolve().parent)
    out: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        out.append(Path(meipass) / "revelune_core" / I18N_FILE)
    for base in (here, here.parent, Path(__file__).resolve().parent.parent.parent):
        out.append(base / I18N_FILE)
    return out


def load_i18n() -> dict:
    """載入四語字典；找不到時如實回空表（前端 fall back 到英文字面），不崩潰。"""
    for p in _i18n_candidates():
        if p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                if data.get("schema") == I18N_SCHEMA and isinstance(data.get("locales"), dict):
                    return data
            except Exception:
                traceback.print_exc()
    return {"schema": I18N_SCHEMA, "default": DEFAULT_LANG,
            "lang_names": {}, "locales": {}}


def tr(i18n: dict, key: str, lang: str = DEFAULT_LANG, **kw) -> str:
    """後端訊息本地化；缺鍵時回英文字面再回鍵名，不靜默吞掉。"""
    locs = i18n.get("locales", {})
    table = locs.get(lang) or locs.get(i18n.get("default", DEFAULT_LANG)) or {}
    text = table.get(key) or locs.get(DEFAULT_LANG, {}).get(key) or key
    try:
        return text.format(**kw)
    except Exception:
        return text


def runtime_root() -> Path:
    """執行核心根目錄：優先完整包（解壓樹），退回內嵌精簡核心。

    - 完整包：桌面 zip 解壓到 LOCALAPPDATA 的快取，含 301MB decompiler-tools。
    - 內嵌核心：打包模式 sys._MEIPASS/revelune_core/；開發模式 <repo>/。
    """
    full = find_full_core()
    if full:
        return full
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        p = Path(meipass) / "revelune_core"
        if (p / "deob.js").exists():
            return p
        # onefile 也可以選擇解到使用者目錄（見 build_exe.py 的 --user-dir 策略）
        env = os.environ.get("REVELUNE_RUNTIME")
        if env and (Path(env) / "deob.js").exists():
            return Path(env)
    return Path(__file__).resolve().parent.parent.parent


def find_node() -> Path | None:
    """找 node.exe：exe 內嵌的優先（完整包本身不帶 node），其次系統 PATH。"""
    meipass = getattr(sys, "_MEIPASS", None)
    roots = []
    if meipass:
        roots.append(Path(meipass) / "revelune_core")
    roots.append(runtime_root())
    for root in roots:
        for cand in (root / "node.exe", root / "bin" / "node.exe"):
            if cand.exists():
                return cand
    env = os.environ.get("REVELUNE_NODE")
    if env and Path(env).exists():
        return Path(env)
    from shutil import which

    w = which("node")
    return Path(w) if w else None


def _shell_desktop() -> Path:
    """使用者真正看到的桌面（OneDrive 重定向也可能是它）。"""
    if os.name == "nt":
        try:
            import ctypes
            import ctypes.wintypes as wt

            buf = ctypes.create_unicode_buffer(wt.MAX_PATH)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, buf) == 0:
                p = Path(buf.value)
                if p.is_dir():
                    return p
        except Exception:
            pass
    return Path(os.environ.get("USERPROFILE", str(Path.home()))) / "Desktop"


def _cache_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("USERPROFILE") or str(Path.home())
    return Path(base) / "ReveluneGUI" / "core_cache"


_FULL_CORE_CACHE: dict = {"path": None, "checked": False}


def _find_full_core_uncached() -> Path | None:
    """實際找完整包（含 301MB decompiler-tools 引擎）。

    優先順序：
      1. 已解壓的快取（依桌面 zip 的 md5 命名，更新包自動換目錄）
      2. 桌面 Revelune-*.zip -> 解壓到快取（只做一次，之後直接複用）
    找不到 zip 時回 None，上層退回內嵌精簡核心。
    """
    # 0. 就地核心：exe 隨壓縮包交付。使用者解壓後直接雙擊 exe，exe 與完整核心
    #    同在一個資料夾（或它的上一層）；這時不需要桌面 zip、也不需要解壓快取。
    #    查找自身所在目錄與上一層，認 deob.js + decompiler-tools 為完整核心。
    here = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    for base in (here, here.parent):
        for cand in (base, base / "Deobfuscator-Luraph-V15-master"):
            if (cand / "deob.js").is_file() and (cand / "decompiler-tools").is_dir():
                return cand
    try:
        zips = sorted(_shell_desktop().glob("Revelune-*.zip"))
    except Exception:
        zips = []
    if not zips:
        return None
    # 取最新修改的那包（正常桌面只會有一份）
    zip_path = max(zips, key=lambda p: p.stat().st_mtime)
    try:
        h = hashlib.md5()
        with open(zip_path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                h.update(chunk)
        tag = h.hexdigest()[:10]
    except Exception:
        tag = "unknown"
    cache = _cache_dir() / f"core_{tag}"
    tree = cache / "Deobfuscator-Luraph-V15-master"
    if (tree / "deob.js").is_file() and (tree / "decompiler-tools").is_dir():
        return tree  # 已解壓過，直接複用
    try:
        cache.mkdir(parents=True, exist_ok=True)
        marker = cache / ".extracting"
        # 避免兩個視窗同時解壓同一包
        if marker.exists():
            return None
        marker.write_text(zip_path.name, encoding="utf-8")
        try:
            with zipfile.ZipFile(zip_path) as zf:
                zf.extractall(cache)
        finally:
            marker.unlink(missing_ok=True)
        if (tree / "deob.js").is_file():
            return tree
    except Exception:
        traceback.print_exc()
    return None


def find_full_core() -> Path | None:
    """找完整包，結果在行程內快取（避免重複算 zip md5）。"""
    if not _FULL_CORE_CACHE["checked"]:
        _FULL_CORE_CACHE["checked"] = True
        _FULL_CORE_CACHE["path"] = _find_full_core_uncached()
    return _FULL_CORE_CACHE["path"]


def find_python() -> Path | None:
    """找 Python：打包模式優先用內嵌的可攜 Python（revelune_core/python/）。"""
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        for cand in (Path(meipass) / "revelune_core" / "python" / "python.exe",
                     Path(meipass) / "revelune_core" / "python.exe"):
            if cand.exists():
                return cand
    # 開發模式：scratch/_py_dl/py312/python.exe
    env = os.environ.get("REVELUNE_PYTHON")
    if env and Path(env).exists():
        return Path(env)
    from shutil import which

    for name in ("python", "py", "python3"):
        w = which(name)
        if w:
            return Path(w)
    return None


def detect_full_available() -> bool:
    """輕量檢測：就地核心、桌面完整包 zip、或已有解壓快取。不觸發解壓（供啟動時快速顯示）。"""
    here = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    for base in (here, here.parent):
        for cand in (base, base / "Deobfuscator-Luraph-V15-master"):
            if (cand / "deob.js").is_file() and (cand / "decompiler-tools").is_dir():
                return True
    try:
        if any(_shell_desktop().glob("Revelune-*.zip")):
            return True
    except Exception:
        pass
    base = _cache_dir()
    try:
        if base.is_dir():
            for d in base.glob("core_*"):
                if (d / "Deobfuscator-Luraph-V15-master" / "deob.js").is_file():
                    return True
    except Exception:
        pass
    return False


def engine_info() -> dict:
    """回報目前引擎狀態給前端顯示（不觸發解壓，啟動快）。"""
    py = find_python()
    return {
        "has_full": detect_full_available(),
        "has_python": bool(py),
        "python": str(py) if py else "",
    }


HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Revelune __APP_VERSION__</title>
<style>
  :root {
    --bg: #0f1117; --panel: #171a23; --panel2: #1e2230; --line: #2a3040;
    --fg: #e6e9f0; --muted: #98a2b8; --accent: #7c8cff; --accent2: #55d6a8;
    --warn: #ffb454; --err: #ff6b7a; --shadow: 0 8px 30px rgba(0,0,0,.35);
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg);
    font-family: "Segoe UI", "Microsoft JhengHei", system-ui, sans-serif; font-size: 14px; }
  header { padding: 18px 22px 14px; border-bottom: 1px solid var(--line);
    display: flex; align-items: center; gap: 12px; }
  .logo { width: 30px; height: 30px; border-radius: 8px;
    background: linear-gradient(135deg, var(--accent), var(--accent2)); }
  header h1 { font-size: 18px; margin: 0; font-weight: 650; letter-spacing: .3px; }
  header .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
  header .spacer { margin-left: auto; }
  select#lang { font: inherit; font-size: 12px; padding: 6px 10px; border-radius: 8px;
    background: var(--panel2); color: var(--fg); border: 1px solid var(--line); cursor: pointer; }
  select#lang:hover { border-color: var(--accent); }
  main { padding: 20px 22px 26px; max-width: 900px; }
  .card { background: var(--panel); border: 1px solid var(--line);
    border-radius: 12px; padding: 18px; box-shadow: var(--shadow); margin-bottom: 16px; }
  .drop { border: 2px dashed var(--line); border-radius: 10px; padding: 30px 20px;
    text-align: center; color: var(--muted); cursor: pointer; transition: .15s; }
  .drop:hover, .drop.over { border-color: var(--accent); color: var(--fg); background: var(--panel2); }
  .drop b { color: var(--accent); }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 14px; }
  button { font: inherit; border: 0; border-radius: 8px; padding: 10px 18px; cursor: pointer;
    background: var(--panel2); color: var(--fg); border: 1px solid var(--line); transition: .15s; }
  button:hover { border-color: var(--accent); }
  button.primary { background: linear-gradient(135deg, var(--accent), #6a7bff); color: #fff;
    border-color: transparent; font-weight: 600; }
  button.primary:disabled { opacity: .45; cursor: not-allowed; }
  label.chk { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); cursor: pointer; }
  .file { margin-top: 12px; padding: 10px 14px; background: var(--panel2); border-radius: 8px;
    display: none; word-break: break-all; }
  .file.show { display: block; }
  .file .name { color: var(--accent2); }
  .file .meta { color: var(--muted); font-size: 12px; margin-top: 4px; }
  .status { font-size: 13px; color: var(--muted); margin-left: auto; }
  .status.run { color: var(--warn); }
  .status.pending_fetch { color: #ffd54a; font-weight: 600; }
  .status.ok { color: var(--accent2); }
  .status.err { color: var(--err); }
  input.urlbox { width: 100%; padding: 10px 14px; border-radius: 8px; font: inherit;
    background: var(--panel2); color: var(--fg); border: 1px solid var(--line);
    display: none; margin-bottom: 12px; }
  input.urlbox.show { display: block; }
  input.urlbox:focus { outline: none; border-color: var(--accent); }
  pre { margin: 0; background: #0b0d13; border: 1px solid var(--line); border-radius: 8px;
    padding: 14px; height: 300px; overflow: auto; white-space: pre-wrap; word-break: break-word;
    font-family: Consolas, "Courier New", monospace; font-size: 12.5px; line-height: 1.55; color: #cfd6e6; }
  .hint { color: var(--muted); font-size: 12px; margin-top: 10px; line-height: 1.6; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px;
    background: var(--panel2); border: 1px solid var(--line); color: var(--muted); margin-left: 6px; }
  code { color: var(--accent); }
</style>
</head>
<body>
<header>
  <div class="logo"></div>
  <div>
    <h1>Revelune <span class="tag" id="version">__APP_VERSION__</span> <span class="tag" id="engine" data-i18n="engine_loading">Engine: starting…</span></h1>
    <div class="sub" data-i18n="subtitle"></div>
  </div>
  <div class="spacer"></div>
  <select id="lang" title="Language" aria-label="Language"></select>
</header>
<main>
  <div class="card">
    <input type="text" class="urlbox" id="urlBox" autocomplete="off" spellcheck="false"
           data-i18n-ph="url_ph" placeholder="">
    <div class="drop" id="drop">
      <span data-i18n-html="drop_main"></span><br>
      <span style="font-size:12px" data-i18n="drop_sub"></span>
    </div>
    <input type="file" id="picker" multiple accept=".lua,.luau,.txt" style="display:none">
    <div class="file" id="fileBox">
      <div class="name" id="fileName"></div>
      <div class="meta" id="fileMeta"></div>
    </div>
    <div class="row">
      <button class="primary" id="run" disabled data-i18n="btn_run"></button>
      <button id="audit" disabled data-i18n="btn_audit"></button>
      <label class="chk"><input type="checkbox" id="static" checked> <span data-i18n="chk_static"></span></label>
      <label class="chk"><input type="checkbox" id="detect"> <span data-i18n="chk_detect"></span></label>
      <label class="chk"><input type="checkbox" id="urlMode"> <span data-i18n="chk_url"></span></label>
      <span class="status" id="status" data-i18n="status_wait"></span>
    </div>
    <div class="hint" style="margin-top:8px" data-i18n-html="audit_hint"></div>
    <div class="hint" id="deepHint" style="display:none" data-i18n-html="deep_hint"></div>
    <div class="hint" id="urlHint" style="display:none" data-i18n-html="url_hint"></div>
  </div>

  <div class="card">
    <div class="row" style="margin-top:0">
      <strong data-i18n="log_title"></strong>
      <button id="clear" style="margin-left:auto" data-i18n="btn_clear"></button>
    </div>
    <pre id="log"></pre>
    <div class="hint" data-i18n-html="output_hint"></div>
  </div>
</main>
<script>
  const I18N = __I18N_JSON__;
  const LANG_NAMES = __LANG_NAMES_JSON__;
  const DEFAULT_LANG = "__DEFAULT_LANG__";
  const $ = id => document.getElementById(id);
  const drop = $('drop'), picker = $('picker'), run = $('run'), audit = $('audit'),
        status = $('status'), log = $('log'), fileBox = $('fileBox'), langSel = $('lang'),
        urlBox = $('urlBox'), urlMode = $('urlMode'), urlHint = $('urlHint');
  let paths = [];
  let curLang = DEFAULT_LANG;
  let statusState = { key: 'status_wait', cls: '', args: {} };
  let lastEngine = null;
  let logHasOutput = false;

  function t(key, args) {
    const table = I18N[curLang] || {};
    const fallback = I18N[DEFAULT_LANG] || {};
    let s = table[key] || fallback[key] || key;
    if (args) for (const k of Object.keys(args)) s = s.split('{' + k + '}').join(String(args[k]));
    return s;
  }
  function setStatus(key, cls, args) {
    statusState = { key: key, cls: cls || '', args: args || {} };
    status.textContent = t(key, statusState.args);
    status.className = 'status ' + statusState.cls;
  }
  function appendLog(text) {
    log.textContent += (log.textContent.endsWith('\n') ? '' : '\n') + text;
    log.scrollTop = log.scrollHeight;
    logHasOutput = true;
  }
  function showFiles(list) {
    if (urlMode && urlMode.checked) return;
    paths = list.filter(p => /\.(lua|luau|txt)$/i.test(p));
    if (!paths.length) { setStatus('status_no_files', 'err'); return; }
    fileBox.classList.add('show');
    $('fileName').textContent = paths.length === 1 ? paths[0] : t('status_multi_files', { n: paths.length });
    $('fileMeta').textContent = paths.length === 1 ? t('status_one_file') : paths.slice(0,3).join('\n');
    run.disabled = false;
    audit.disabled = false;
    setStatus('status_pending', '', { n: paths.length });
  }
  // 供 Python 端呼叫：WebView2 的 File.path 是空的，真實路徑由 pywebview 的
  // DOM drop/change 事件（event.dataTransfer.files[].pywebviewFullPath）注入。
  window.acceptFiles = function(list) { showFiles(list); };
  drop.addEventListener('click', () => picker.click());
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  // drop 與 picker 的 change 都由 Python 的 pywebview.dom 處理器接管（見 setup_dom），
  // 因此在這裡只做視覺回饋，不再自己讀 f.path。
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); });
  $('clear').addEventListener('click', () => { log.textContent = ''; logHasOutput = false; });
  $('static').addEventListener('change', () => {
    $('deepHint').style.display = $('static').checked ? 'none' : 'block';
  });
  function syncUrlMode() {
    const on = urlMode.checked;
    urlBox.classList.toggle('show', on);
    drop.style.display = on ? 'none' : '';
    urlHint.style.display = on ? 'block' : 'none';
    if (on) {
      fileBox.classList.remove('show');
      audit.disabled = true;
      setStatus(urlBox.value.trim() ? 'status_pending' : 'status_wait', '', { n: 0 });
      run.disabled = !urlBox.value.trim();
      urlBox.focus();
    } else {
      run.disabled = !paths.length;
      audit.disabled = !paths.length;
      setStatus(paths.length ? 'status_pending' : 'status_wait', '', { n: paths.length });
    }
  }
  urlMode.addEventListener('change', syncUrlMode);
  urlBox.addEventListener('input', () => {
    if (urlMode.checked) run.disabled = !urlBox.value.trim();
  });
  urlBox.addEventListener('keydown', e => {
    if (e.key === 'Enter' && urlMode.checked && !run.disabled) run.click();
  });

  function showEngine(info) {
    lastEngine = info;
    const el = $('engine');
    if (info.has_full) {
      el.textContent = info.has_python ? t('engine_full_plus_py') : t('engine_full_no_py');
      el.style.color = info.has_python ? 'var(--accent2)' : 'var(--warn)';
    } else {
      el.textContent = t('engine_embedded');
      el.style.color = 'var(--warn)';
    }
  }

  function applyLang(lang) {
    curLang = I18N[lang] ? lang : DEFAULT_LANG;
    document.documentElement.lang = curLang;
    try { localStorage.setItem('revelune_lang', curLang); } catch (e) {}
    langSel.value = curLang;
    document.querySelectorAll('[data-i18n]').forEach(el => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-html]').forEach(el => {
      el.innerHTML = t(el.getAttribute('data-i18n-html'));
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
      el.placeholder = t(el.getAttribute('data-i18n-ph'));
    });
    // 動態狀態一併重譯（不覆蓋已累積的日誌內容）
    setStatus(statusState.key, statusState.cls, statusState.args);
    if (paths.length) {
      $('fileName').textContent = paths.length === 1 ? paths[0] : t('status_multi_files', { n: paths.length });
      $('fileMeta').textContent = paths.length === 1 ? t('status_one_file') : paths.slice(0,3).join('\n');
    }
    if (lastEngine) showEngine(lastEngine);
    if (!logHasOutput) log.textContent = t('log_ready');
  }
  for (const code of Object.keys(LANG_NAMES)) {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = LANG_NAMES[code];
    langSel.appendChild(opt);
  }
  langSel.addEventListener('change', () => applyLang(langSel.value));
  let savedLang = DEFAULT_LANG;
  try { savedLang = localStorage.getItem('revelune_lang') || DEFAULT_LANG; } catch (e) {}
  log.textContent = t('log_ready');

  run.addEventListener('click', async () => {
    run.disabled = true;
    const opts = {
      staticOnly: $('static').checked,
      detect: $('detect').checked,
      allowExecute: !$('static').checked && !$('detect').checked,
    };
    if (urlMode.checked) {
      setStatus('status_fetching', 'pending_fetch');
      try {
        const res = await window.pywebview.api.fetch_and_restore(urlBox.value.trim(), opts, curLang);
        if (res.log) appendLog(res.log);
        if (res.ok) { setStatus('status_done', 'ok'); }
        else if (res.stage === 'fetch') { setStatus('status_fetch_failed', 'err'); }
        else { setStatus('status_failed', 'err'); }
      } catch (e) {
        appendLog(t('log_gui_error', { e: e }));
        setStatus('status_fetch_failed', 'err');
      }
      run.disabled = !urlBox.value.trim();
      return;
    }
    setStatus('status_processing', 'run');
    try {
      const res = await window.pywebview.api.restore(paths, opts, curLang);
      if (res.log) appendLog(res.log);
      if (res.ok) { setStatus('status_done', 'ok'); }
      else { setStatus('status_failed', 'err'); }
    } catch (e) {
      appendLog(t('log_gui_error', { e: e }));
      setStatus('status_error', 'err');
    }
    run.disabled = false;
  });

  audit.addEventListener('click', async () => {
    audit.disabled = true;
    setStatus('status_auditing', 'run');
    try {
      const res = await window.pywebview.api.audit(paths, curLang);
      if (res.log) appendLog(res.log);
      if (res.ok) { setStatus('status_audit_done', 'ok'); }
      else { setStatus('status_audit_failed', 'err'); }
    } catch (e) {
      appendLog(t('log_audit_error', { e: e }));
      setStatus('status_error', 'err');
    }
    audit.disabled = false;
  });

  window.addEventListener('pywebviewready', async () => {
    applyLang(savedLang);
    setStatus('status_ready');
    appendLog(t('log_ready_version', { version: '__APP_VERSION__' }));
    try {
      const info = await window.pywebview.api.engine_info();
      showEngine(info);
      if (!info.has_full) {
        appendLog(t('log_no_full'));
      } else if (!info.has_python) {
        appendLog(t('log_no_py'));
      }
    } catch (e) { appendLog(t('log_engine_error', { e: e })); }
  });
</script>
</body>
</html>
"""


class Api:
    """暴露給 JavaScript 的後端。所有方法都在 WebView 執行緒之外安全執行。"""

    def __init__(self):
        self._busy = False
        self.i18n = load_i18n()

    def _t(self, key: str, lang: str | None, **kw) -> str:
        return tr(self.i18n, key, lang or DEFAULT_LANG, **kw)

    def engine_info(self) -> dict:
        return engine_info()

    def prepare_engine(self) -> dict:
        """首次啟動時解壓完整包（較慢，放背景執行緒呼叫）；完成後回報狀態。"""
        return engine_info()

    def audit(self, paths, lang=None) -> dict:
        """安全體檢：對每個選取的檔呼叫 tools/lua_threat_audit.py（純靜態，不執行輸入）。

        報告落在原檔旁的 <name>_體檢.json；原始檔保持不變。工具找不到時如實回報，
        不假裝完成。用可攜 Python（若可用），否則用系統 python。
        """
        if not paths:
            return {"ok": False, "log": self._t("err_no_selection", lang)}
        root = runtime_root()
        tool = root / "tools" / "lua_threat_audit.py"
        if not tool.exists():
            return {"ok": False, "log": self._t("err_no_audit_tool", lang, tool=tool)}
        py = find_python()
        if not py:
            py = Path(sys.executable)
        logs: list[str] = []
        all_ok = True
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        for p in paths:
            src = Path(p)
            report = src.with_name(src.stem + "_體檢.json")
            cmd = [str(py), str(tool), str(src), "--json", str(report)]
            logs.append("\n$ " + " ".join(cmd))
            try:
                r = subprocess.run(cmd, cwd=str(root), env=env, capture_output=True,
                                   text=True, encoding="utf-8", errors="replace", timeout=300)
                out = (r.stdout or "") + (r.stderr or "")
                logs.append(out.strip() or self._t("log_no_output", lang))
                if r.returncode != 0:
                    all_ok = False
                    logs.append(self._t("err_exit_code", lang, code=r.returncode))
                elif report.exists():
                    try:
                        data = json.loads(report.read_text(encoding="utf-8"))
                        c = data.get("counts", {})
                        logs.append(self._t("audit_verdict", lang,
                                            verdict=data.get("verdict"),
                                            network=c.get("network", 0),
                                            backdoor=c.get("backdoor", 0),
                                            critical=c.get("critical", 0),
                                            report=report.name))
                    except Exception:
                        pass
            except Exception as e:
                all_ok = False
                logs.append(self._t("err_exception", lang, e=repr(e)))
        return {"ok": all_ok, "log": "\n".join(logs)}

    def restore(self, paths, options=None, lang=None) -> dict:
        options = options or {}
        if self._busy:
            return {"ok": False, "log": self._t("err_busy", lang)}
        if not paths:
            return {"ok": False, "log": self._t("err_no_selection", lang)}
        self._busy = True
        try:
            return self._restore_impl(paths, options, lang)
        except Exception:
            return {"ok": False, "log": self._t("err_crash", lang,
                                                trace=traceback.format_exc())}
        finally:
            self._busy = False

    def fetch_and_restore(self, raw, options=None, lang=None) -> dict:
        """乾淨連結抓取 → 存成「連結抓取LUA資料夾/<12位碼>.LUA」→ 交給既有反混流程。

        只抓公開純文字 http/https 連結（不繞過防護頁／付費牆／授權保護）。
        12 位碼首位依目前介面語言選 1/2/3/4，後 11 位隨機且每次不重複。
        抓取失敗時回 {'ok': False, 'stage': 'fetch', ...}，前端顯示「抓取失敗」並可重點。
        """
        options = options or {}
        if self._busy:
            return {"ok": False, "log": self._t("err_busy", lang)}
        if lf is None:
            return {"ok": False, "stage": "fetch",
                    "log": self._t("err_fetch_no_module", lang)}
        text = (raw or "").strip()
        if not text:
            return {"ok": False, "stage": "fetch",
                    "log": self._t("err_fetch_empty", lang)}
        self._busy = True
        try:
            code = lf.make_code(lang or DEFAULT_LANG)
            g = lf.grab(text, code)
            if not g["ok"]:
                return {"ok": False, "stage": "fetch", "error_code": g.get("error_code", ""),
                        "log": self._t("err_fetch_failed", lang,
                                       reason=g.get("error_code", ""),
                                       detail=g.get("detail", ""),
                                       status=g.get("status", 0))}
            summary = self._t("log_fetched", lang,
                              name=g["saved_name"], size=g["size"],
                              path=g["path"], code_first=g["code"][0])
            res = self._restore_impl([g["path"]], options, lang)
            return {"ok": res["ok"], "stage": "restore",
                    "log": summary + "\n" + res["log"]}
        except Exception:
            return {"ok": False, "stage": "fetch",
                    "log": self._t("err_crash", lang, trace=traceback.format_exc())}
        finally:
            self._busy = False

    def _restore_impl(self, paths, options, lang=None) -> dict:
        node = find_node()
        root = runtime_root()
        deob = root / "deob.js"
        if not node or not node.exists():
            return {"ok": False, "log": self._t("err_no_node", lang,
                                                root=root, node=node)}
        if not deob.exists():
            return {"ok": False, "log": self._t("err_no_deob", lang, root=root)}

        full = find_full_core()
        engine = (self._t("backend_engine_full", lang) if full
                  else self._t("backend_engine_embedded", lang))
        py = find_python()
        logs = [self._t("backend_core", lang, root=root),
                f"{self._t('backend_node', lang, node=node)}",
                self._t("backend_python", lang, py=py or self._t("backend_py_missing", lang))]
        logs.insert(1, f"Engine: {engine}")
        all_ok = True
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["DEOB_DESKTOP"] = "0"  # GUI 不額外複製到桌面，結果留在原檔旁
        if py:
            env["PYTHON_BIN"] = str(py)  # devirt.js 據此找 python 跑反虛擬化核心
        # 深度還原才做行為追蹤；靜態模式（預設）不執行使用者腳本
        if options.get("allowExecute"):
            env["DEOB_STATIC_ONLY"] = "0"
        else:
            env["DEOB_STATIC_ONLY"] = "1"

        for p in paths:
            cmd = [str(node), str(deob), p]
            if options.get("detect"):
                cmd.append("--detect")
            else:
                # 結果落在原檔旁的 <name>_反混淆.lua，原始檔保持不變。
                src = Path(p)
                out = src.with_name(src.stem + "_反混淆" + (src.suffix or ".lua"))
                cmd += ["-o", str(out)]
            if options.get("staticOnly", True):
                cmd.append("--static-only")
            else:
                # 深度還原：明確同意執行（覆蓋 DEOB_STATIC_ONLY=1）
                cmd.append("--allow-execute")
            logs.append("\n$ " + " ".join(cmd))
            try:
                r = subprocess.run(
                    cmd, cwd=str(root), env=env, capture_output=True,
                    text=True, encoding="utf-8", errors="replace", timeout=1800,
                )
                out = (r.stdout or "") + (r.stderr or "")
                logs.append(out.strip() or self._t("log_no_output", lang))
                if r.returncode not in (0,):
                    all_ok = False
                    logs.append(self._t("err_exit_code", lang, code=r.returncode))
            except subprocess.TimeoutExpired:
                all_ok = False
                logs.append(self._t("err_timeout", lang))
            except Exception as e:
                all_ok = False
                logs.append(self._t("err_exception", lang, e=repr(e)))
        return {"ok": all_ok, "log": "\n".join(logs)}


def _files_from_event(event) -> list[str]:
    """從 pywebview 的 DOM 事件取出真實本機路徑。

    WebView2 的 `File.path` 是空字串（瀏覽器安全策略），只有 pywebview 攔截
    drop/change 事件後注入的 `pywebviewFullPath` 才是可用路徑。
    """
    out = []
    try:
        data = event.get("dataTransfer") or {}
        files = data.get("files") or []
    except Exception:
        files = []
    for f in files:
        if not isinstance(f, dict):
            continue
        p = f.get("pywebviewFullPath") or f.get("path") or ""
        if p:
            out.append(p)
    return out


def _push_files(window, paths: list[str]):
    """把真實路徑送回前端的 showFiles()。"""
    if not paths:
        window.evaluate_js("window.pywebview && window.acceptFiles && window.acceptFiles([]);")
        return
    window.evaluate_js(
        "window.acceptFiles && window.acceptFiles(%s);" % json.dumps(paths, ensure_ascii=False)
    )


def setup_dom():
    """視窗就緒後註冊拖放與檔案選擇的 DOM 事件處理器。

    webview.start(func=...) 的 func 是無參呼叫，視窗要從 webview.windows 取。
    """
    try:
        from webview.dom import DOMEventHandler

        window = webview.windows[0]

        def on_drop(event):
            _push_files(window, _files_from_event(event))

        def on_change(event):
            _push_files(window, _files_from_event(event))

        drop_el = window.dom.get_element("#drop")
        if drop_el:
            drop_el.on("drop", DOMEventHandler(on_drop, prevent_default=True))
        picker = window.dom.get_element("#picker")
        if picker:
            picker.on("change", DOMEventHandler(on_change, prevent_default=False))
    except Exception:
        # DOM 橋接失敗不應讓整個 GUI 崩潰；檔案選擇仍可透過 JS 的 f.path 備援。
        traceback.print_exc()


def build_html(i18n: dict | None = None) -> str:
    """把版本與四語字典注入 HTML 範本（純字串替換，不執行任何程式）。"""
    i18n = i18n if i18n is not None else load_i18n()
    locales = i18n.get("locales", {})
    lang_names = i18n.get("lang_names", {})
    default_lang = i18n.get("default", DEFAULT_LANG)
    if default_lang not in locales:
        default_lang = DEFAULT_LANG
    # 轉義 "</" 避免字典裡的 HTML 標籤意外閉合 <script>；JSON 解析後還原成原字串。
    def _js(obj) -> str:
        return json.dumps(obj, ensure_ascii=False).replace("</", "<\\/")

    return (HTML
            .replace("__APP_VERSION__", APP_VERSION)
            .replace("__I18N_JSON__", _js(locales))
            .replace("__LANG_NAMES_JSON__", _js(lang_names))
            .replace("__DEFAULT_LANG__", default_lang))


def main():
    api = Api()
    html = build_html(api.i18n)
    webview.create_window(APP_TITLE, html=html, js_api=api, width=940, height=720,
                          min_size=(700, 500), background_color="#0f1117")
    webview.start(gui="edgechromium", private_mode=False, func=setup_dom)


if __name__ == "__main__":
    main()

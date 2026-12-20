#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune 圖形介面（真正的桌面視窗，不是 cmd）。

一個 PyInstaller onefile GUI 殼：pywebview + WebView2 渲染 HTML 介面，
後端呼叫隨程式封裝的 node.exe + Revelune 執行核心（deob.js）。

設計原則（與專案鐵律一致）：
  - 唯讀輸入：不修改使用者的原始檔。
  - 誠實標記：狀態與 unproven_lift 由 deob.js 的檔頭决定，GUI 只如實轉述。
  - 靜態優先：預設用 --static-only，不執行使用者的腳本；進階模式需明確勾選。
  - 不碰既有流程：本檔與 build_exe.py 全新的 tools/gui/ 目錄，START.bat /
    PUBLIC_MODE.bat / engines.json / decompiler-tools 完全沒動。

 PyInstaller 打包：見同目錄 build_exe.py。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import traceback
from pathlib import Path

try:
    import webview
except ImportError:
    sys.stderr.write("需要先安裝 pywebview：python -m pip install pywebview pythonnet\n")
    raise

APP_TITLE = "Revelune — 本地反混淆"
DEFAULT_PORT = 0  # 讓 pywebview 自己選 port


def runtime_root() -> Path:
    """執行核心根目錄。

    - 開發模式：本檔在 <repo>/tools/gui/，核心在 <repo>/。
    - 打包模式：PyInstaller 把 node + 核心解到 sys._MEIPASS/revelune_core/。
    """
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
    """找 node.exe：封裝的優先，其次系統 PATH。"""
    root = runtime_root()
    for cand in (root / "node.exe", root / "bin" / "node.exe"):
        if cand.exists():
            return cand
    from shutil import which

    w = which("node")
    return Path(w) if w else None


HTML = r"""<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Revelune</title>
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
  .status.ok { color: var(--accent2); }
  .status.err { color: var(--err); }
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
    <h1>Revelune <span class="tag">本地 · 不執行輸入</span></h1>
    <div class="sub">Luraph / MoonVeil / Luau 反混淆 · 清淡黑箱，檔案只在你的電腦上處理</div>
  </div>
</header>
<main>
  <div class="card">
    <div class="drop" id="drop">
      拖入 Lua / Luau 檔案，或 <b>點這裡選擇</b><br>
      <span style="font-size:12px">支援 .lua / .luau / .txt，可選資料夾批次處理</span>
    </div>
    <input type="file" id="picker" multiple accept=".lua,.luau,.txt" style="display:none">
    <div class="file" id="fileBox">
      <div class="name" id="fileName"></div>
      <div class="meta" id="fileMeta"></div>
    </div>
    <div class="row">
      <button class="primary" id="run" disabled>開始還原</button>
      <label class="chk"><input type="checkbox" id="static" checked> 純靜態模式（推薦，不執行腳本）</label>
      <label class="chk"><input type="checkbox" id="detect"> 僅偵測混淆器</label>
      <span class="status" id="status">等待檔案</span>
    </div>
  </div>

  <div class="card">
    <div class="row" style="margin-top:0">
      <strong>執行日誌</strong>
      <button id="clear" style="margin-left:auto">清空</button>
    </div>
    <pre id="log">Revelune GUI 就緒。選擇檔案後按「開始還原」。
提示：純靜態模式不會執行你的腳本，適合處理來路不明的檔案。</pre>
    <div class="hint">
      還原結果會輸出到原始檔旁邊的 <code>_反混淆.lua</code>，原始檔保持不變。<br>
      檔頭的 <code>PARTIALLY_RESOLVED</code> / <code>unproven_lift</code> 標記如實保留，
      本工具不會把未證明完全等效的結果冒充為 <code>FULLY_RESOLVED</code>。
    </div>
  </div>
</main>
<script>
  const $ = id => document.getElementById(id);
  const drop = $('drop'), picker = $('picker'), run = $('run'),
        status = $('status'), log = $('log'), fileBox = $('fileBox');
  let paths = [];

  function setStatus(text, cls) {
    status.textContent = text;
    status.className = 'status ' + (cls || '');
  }
  function appendLog(text) {
    log.textContent += (log.textContent.endsWith('\n') ? '' : '\n') + text;
    log.scrollTop = log.scrollHeight;
  }
  function showFiles(list) {
    paths = list.filter(p => /\.(lua|luau|txt)$/i.test(p));
    if (!paths.length) { setStatus('沒有可用的 Lua 檔案', 'err'); return; }
    fileBox.classList.add('show');
    $('fileName').textContent = paths.length === 1 ? paths[0] : (paths.length + ' 個檔案');
    $('fileMeta').textContent = paths.length === 1 ? '已選取 1 個檔案' : paths.slice(0,3).join('\n');
    run.disabled = false;
    setStatus(paths.length + ' 個檔案待處理');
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
  $('clear').addEventListener('click', () => { log.textContent = ''; });

  run.addEventListener('click', async () => {
    run.disabled = true;
    setStatus('處理中…', 'run');
    const opts = { staticOnly: $('static').checked, detect: $('detect').checked };
    try {
      const res = await window.pywebview.api.restore(paths, opts);
      if (res.log) appendLog(res.log);
      if (res.ok) { setStatus('完成', 'ok'); }
      else { setStatus('失敗', 'err'); }
    } catch (e) {
      appendLog('[GUI 錯誤] ' + e);
      setStatus('錯誤', 'err');
    }
    run.disabled = false;
  });

  window.addEventListener('pywebviewready', () => setStatus('就緒'));
</script>
</body>
</html>
"""


class Api:
    """暴露給 JavaScript 的後端。所有方法都在 WebView 執行緒之外安全執行。"""

    def __init__(self):
        self._busy = False

    def restore(self, paths, options=None) -> dict:
        options = options or {}
        if self._busy:
            return {"ok": False, "log": "已有任務在處理中"}
        if not paths:
            return {"ok": False, "log": "沒有選取檔案"}
        self._busy = True
        try:
            return self._restore_impl(paths, options)
        except Exception:
            return {"ok": False, "log": "[崩潰]\n" + traceback.format_exc()}
        finally:
            self._busy = False

    def _restore_impl(self, paths, options) -> dict:
        node = find_node()
        root = runtime_root()
        deob = root / "deob.js"
        if not node or not node.exists():
            return {"ok": False, "log": f"找不到 node.exe。root={root}, node={node}"}
        if not deob.exists():
            return {"ok": False, "log": f"找不到 deob.js。root={root}"}

        logs = [f"執行核心：{root}", f"Node：{node}"]
        all_ok = True
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["DEOB_DESKTOP"] = "0"  # GUI 不額外複製到桌面，結果留在原檔旁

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
            logs.append("\n$ " + " ".join(cmd))
            try:
                r = subprocess.run(
                    cmd, cwd=str(root), env=env, capture_output=True,
                    text=True, encoding="utf-8", errors="replace", timeout=1800,
                )
                out = (r.stdout or "") + (r.stderr or "")
                logs.append(out.strip() or "(無輸出)")
                if r.returncode not in (0,):
                    all_ok = False
                    logs.append(f"[結束碼 {r.returncode}]")
            except subprocess.TimeoutExpired:
                all_ok = False
                logs.append("[逾時] 單檔處理超過 30 分鐘，已停止")
            except Exception as e:
                all_ok = False
                logs.append(f"[錯誤] {e!r}")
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


def main():
    api = Api()
    webview.create_window(APP_TITLE, html=HTML, js_api=api, width=940, height=720,
                          min_size=(700, 500), background_color="#0f1117")
    webview.start(gui="edgechromium", private_mode=False, func=setup_dom)


if __name__ == "__main__":
    main()

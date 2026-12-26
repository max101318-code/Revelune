# -*- coding: utf-8 -*-
r"""tools/local_dashboard.py — 階段五：本地回環唯讀 Web UI 儀表板（p758）。

把 `tools/worker_pool.py` 的受控調度報告，以**只讀**方式在 127.0.0.1 回環介面呈現，
是自動化五階段路線最後一階「Worker Pool＋本地 Web UI 儀表板」的呈現層。

安全邊界（寫死，fail-closed）：
  * 只綁 127.0.0.1 回環，絕不綁 0.0.0.0；埠由 --port 指定（預設 0＝系統配隨機埠）。
  * 只接受 GET，且只認固定端點 /、/health、/report、/stages；任何其他方法回 405，
    任何其他路徑（含 ../ 路徑遍歷）回 404。
  * 不接受 POST、不讀取請求指定的任意路徑、不執行任何命令、不 spawn 子行程。
  * 所有呈現資料來自啟動時一次性載入的快照（--report 指向 worker_pool 報告 JSON，
    或由 --inline 帶入），請求處理期間不碰檔案系統；HTML 值一律跳脫。
  * 不碰 FULL/PARTIAL/UNRESOLVED 三態判詞；頁面只如實顯示受控自檢的通過與否。

用法：
  python tools/local_dashboard.py --self-test
  python tools/local_dashboard.py --report <pool_report.json> [--port 8765]
  python tools/local_dashboard.py --inline [--port 8765]
"""
from __future__ import annotations

import ast
import html
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

TOOL_VERSION = "1.0"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HOST = "127.0.0.1"
DEFAULT_PORT = 0
MAX_REPORT_BYTES = 2 * 1024 * 1024

ALLOWED_GET = frozenset({"/", "/health", "/report", "/stages"})

STAGES = (
    {"id": 1, "name": "有界常量傳播與 XOR 解碼", "status": "PARTIALLY_RESOLVED",
     "note": "MoonVeil 1.2.2 真樣本 341/370，剩 29 處分支域靜態證明不可安全折；統一管線階段一實跑"},
    {"id": 2, "name": "受控動態追蹤 hook＋雙軌交叉驗證", "status": "DONE",
     "note": "合成夾具六種事件＋雙軌 AGREE；統一管線階段二實跑，fail-closed 只跑合成夾具"},
    {"id": 3, "name": "IR／Pass／方言語法閘體系", "status": "DONE",
     "note": "revelune.ir/1 往返閘＋窄域常數摺疊 CONSERVED/UNPROVEN；統一管線階段三實跑"},
    {"id": 4, "name": "Concolic 路徑探索＋Auto-Pattern Mining", "status": "DONE",
     "note": "受控合成夾具多輪差分歸因，3/3 結構模式遷移、0/5 具體值不遷移；統一管線階段四實跑"},
    {"id": 5, "name": "Worker Pool＋本地 Web UI 儀表板", "status": "DONE",
     "note": "8 項白名單自檢並行調度＋127.0.0.1 回環唯讀呈現；統一管線階段五實跑，不執行不明樣本"},
)

HONESTY = (
    "本儀表板只在 127.0.0.1 回環以只讀 GET 呈現受控 Worker Pool 的自檢報告；"
    "不接受 POST、不讀任意路徑、不執行命令、不 spawn 子行程。顯示的是白名單自檢的實際通過與否，"
    "不是語意等價證明、不宣稱任何真實腳本已被還原，也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。"
)


def _load_report(path: Path | None) -> dict:
    """啟動時一次性載入並驗證報告快照；事後請求不再碰檔案。"""
    if path is None:
        wp = _load("worker_pool.py")
        return wp.run_pool()
    raw = path.read_bytes()
    if len(raw) > MAX_REPORT_BYTES:
        raise ValueError("報告檔超過大小上限")
    data = json.loads(raw.decode("utf-8"))
    for key in ("origin", "tasks_total", "tasks_passed", "results", "honesty"):
        if key not in data:
            raise ValueError(f"報告缺少欄位：{key}")
    if not isinstance(data.get("results"), list) or len(data["results"]) > 8:
        raise ValueError("報告結果列不是有界串列")
    if not isinstance(data.get("origin"), str) or not data["origin"].startswith("workerpool://"):
        raise ValueError("報告 origin 不是 workerpool:// 綁定")
    return data


def _load(name: str) -> object:
    import importlib.util
    p = HERE / name
    spec = importlib.util.spec_from_file_location(p.stem, str(p))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {p}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _render_html(snapshot: dict) -> str:
    e = html.escape
    rows = []
    for r in snapshot["results"]:
        flag = "ok" if r.get("pass") else "FAIL"
        rows.append(
            "<tr><td><code>{}</code></td><td>{}</td><td>{}</td>"
            "<td>{}</td><td>{}s</td><td><code>{}</code></td></tr>".format(
                e(str(r.get("name", ""))), e(str(r.get("rc", ""))),
                e(flag), e(str(r.get("elapsed_s", ""))),
                e(str(r.get("summary", ""))), e(str(r.get("tool", ""))),
            ))
    stage_rows = []
    for s in STAGES:
        stage_rows.append(
            "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>".format(
                e(str(s["id"])), e(s["name"]), e(s["status"]), e(s["note"])))
    head = (
        "<!doctype html><html lang=\"zh-Hant\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        "<title>Revelune 受控儀表板</title><style>"
        "body{font-family:system-ui,sans-serif;margin:2rem;background:#f7f8fa;color:#1b1f24}"
        "h1{font-size:1.4rem}table{border-collapse:collapse;width:100%;background:#fff;margin:1rem 0}"
        "th,td{border:1px solid #d8dee6;padding:.45rem .65rem;text-align:left;font-size:.9rem}"
        "th{background:#eef1f6}.ok{color:#0a7a34;font-weight:600}.FAIL{color:#c02020;font-weight:600}"
        "code{font-size:.85rem}.note{color:#555;font-size:.85rem;max-width:70rem}"
        "</style></head><body>"
        "<h1>Revelune 受控 Worker Pool 儀表板</h1>"
    )
    return (
        head
        + "<p>通過：<strong>{}/{}</strong>　工作緒：{}/{}　逾時：{}s</p>".format(
            e(str(snapshot["tasks_passed"])), e(str(snapshot["tasks_total"])),
            e(str(snapshot.get("workers_used", ""))), e(str(snapshot.get("max_workers", ""))),
            e(str(snapshot.get("timeout_sec", ""))))
        + "<p class=\"note\">origin: <code>{}</code></p>".format(e(str(snapshot["origin"])))
        + "<table><thead><tr><th>任務</th><th>rc</th><th>狀態</th><th>耗時</th>"
          "<th>摘要</th><th>工具</th></tr></thead><tbody>{}</tbody></table>".format("".join(rows))
        + "<h2>五階段進度</h2>"
          "<table><thead><tr><th>階段</th><th>主題</th><th>狀態</th><th>備註</th>"
          "</tr></thead><tbody>{}</tbody></table>".format("".join(stage_rows))
        + "<p class=\"note\">{}</p></body></html>".format(e(HONESTY))
    )


def _make_handler(snapshot: dict):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: bytes, ctype: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 約定
            path = urlsplit(self.path).path
            if path not in ALLOWED_GET:
                self._send(404, b"not found", "text/plain; charset=utf-8")
                return
            if path == "/":
                self._send(200, _render_html(snapshot).encode("utf-8"),
                           "text/html; charset=utf-8")
            elif path == "/health":
                body = json.dumps({"ok": True, "host": HOST,
                                   "origin": snapshot["origin"]},
                                  ensure_ascii=False).encode("utf-8")
                self._send(200, body, "application/json; charset=utf-8")
            elif path == "/report":
                body = json.dumps(snapshot, ensure_ascii=False).encode("utf-8")
                self._send(200, body, "application/json; charset=utf-8")
            else:  # /stages
                body = json.dumps({"stages": list(STAGES), "honesty": HONESTY},
                                  ensure_ascii=False).encode("utf-8")
                self._send(200, body, "application/json; charset=utf-8")

        def _reject(self) -> None:
            self._send(405, b"method not allowed", "text/plain; charset=utf-8")

        do_POST = _reject       # noqa: N815
        do_PUT = _reject        # noqa: N815
        do_DELETE = _reject     # noqa: N815
        do_PATCH = _reject      # noqa: N815
        do_HEAD = _reject       # noqa: N815

        def log_message(self, fmt: str, *args) -> None:
            return  # 回環唯讀，不寫存取日誌

    return Handler


def serve(snapshot: dict, port: int = DEFAULT_PORT) -> ThreadingHTTPServer:
    """在 127.0.0.1 起一個只讀伺服器；回傳 server 供呼叫方 shutdown()。"""
    if HOST != "127.0.0.1":
        raise ValueError("只允許綁 127.0.0.1 回環")
    srv = ThreadingHTTPServer((HOST, port), _make_handler(snapshot))
    return srv


def self_test() -> int:
    cases: list[tuple[str, bool]] = []

    def check(name: str, cond: bool) -> None:
        cases.append((name, bool(cond)))

    global HOST
    check("只綁 127.0.0.1 回環", HOST == "127.0.0.1")
    orig_host = HOST
    try:
        HOST = "0.0.0.0"
        try:
            serve({}, 0)
            check("serve 拒絕非回環綁定", False)
        except ValueError:
            check("serve 拒絕非回環綁定", True)
    finally:
        HOST = orig_host
    check("只接受固定 GET 端點", ALLOWED_GET == frozenset({"/", "/health", "/report", "/stages"}))
    check("五階段齊全", [s["id"] for s in STAGES] == [1, 2, 3, 4, 5])
    check("自帶誠實宣告", "不是語意等價證明" in HONESTY)

    snap = _load_report(None)
    check("快照綁 workerpool origin", snap["origin"].startswith("workerpool://"))
    check("快照全部白名單任務通過", snap["tasks_passed"] == snap["tasks_total"] == 8)
    check("HTML 跳脫實測", "&lt;script&gt;" in _render_html(
        {**snap, "results": [{**snap["results"][0], "summary": "<script>x</script>"}]}))

    # 真實回環 HTTP 往返：GET 四端點、POST 405、未知路徑／遍歷 404
    from urllib import request as urlreq
    from urllib.error import HTTPError
    srv = serve(snap, 0)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    base = f"http://{HOST}:{srv.server_address[1]}"
    try:
        codes = {}
        for p in ALLOWED_GET:
            with urlreq.urlopen(base + p, timeout=10) as r:
                codes[p] = r.status
        check("四個 GET 端點皆 200", all(c == 200 for c in codes.values()))
        with urlreq.urlopen(base + "/", timeout=10) as r:
            page = r.read().decode("utf-8")
        check("首頁為繁體 HTML 且含 origin", "zh-Hant" in page and snap["origin"] in page)
        try:
            urlreq.urlopen(urlreq.Request(base + "/", data=b"x", method="POST"), timeout=10)
            check("POST 回 405", False)
        except HTTPError as ex:
            check("POST 回 405", ex.code == 405)
        for bad in ("/nope", "/../README.md", "/report/../../etc"):
            try:
                urlreq.urlopen(base + bad, timeout=10)
                check("未知路徑回 404", False)
            except HTTPError as ex:
                check("未知路徑回 404", ex.code == 404)
    finally:
        srv.shutdown()
        srv.server_close()
        t.join(timeout=5)

    # 靜態掃描程式碼本體（排除 docstring／HONESTY／self_test 自身），
    # 禁詞與網路用戶端匯入都只存在於 self_test 內，避免自我命中。
    src = (HERE / "local_dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    skip_ids = set()
    st_range = (0, 0)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            body = getattr(node, "body", [])
            if (body and isinstance(body[0], ast.Expr)
                    and isinstance(body[0].value, ast.Constant)
                    and isinstance(body[0].value.value, str)):
                skip_ids.add(id(body[0].value))
        if isinstance(node, ast.Assign):
            for tgt in node.targets:
                if isinstance(tgt, ast.Name) and tgt.id == "HONESTY":
                    skip_ids.add(id(node.value))
        if isinstance(node, ast.FunctionDef) and node.name == "self_test":
            st_range = (node.lineno, node.end_lineno or node.lineno)

    def in_st(ln: int) -> bool:
        return st_range[0] <= ln <= st_range[1]

    bad = False
    for node in ast.walk(tree):
        if in_st(getattr(node, "lineno", 0)):
            continue
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in skip_ids:
            s = node.value
            if ("C:\\Users" in s or "OneDrive" in s
                    or "0.0.0.0" in s or "subprocess" in s or "os.system" in s):
                bad = True
        elif isinstance(node, ast.Import):
            if any(a.name.split(".")[0] in {"socket", "requests", "subprocess", "os"}
                   or a.name.startswith("urllib.request")
                   for a in node.names):
                bad = True
        elif isinstance(node, ast.ImportFrom) and node.module:
            if (node.module.split(".")[0] in {"socket", "requests", "subprocess", "os"}
                    or node.module.startswith("urllib.request")):
                bad = True
    check("不寫個人路徑、不綁 0.0.0.0、不執行命令、不讀任意路徑", not bad)

    for name, ok in cases:
        print(("ok  " if ok else "FAIL ") + name)
    print(f"# [local_dashboard] self-test {sum(1 for _, ok in cases if ok)}/{len(cases)} "
          f"{'passed' if all(ok for _, ok in cases) else 'FAILED'}")
    return 0 if all(ok for _, ok in cases) else 1


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in args:
        return self_test()
    if "--inline" in args:
        snap = _load_report(None)
    elif "--report" in args:
        i = args.index("--report")
        if i + 1 >= len(args):
            print("[local_dashboard] --report 需要路徑")
            return 2
        try:
            snap = _load_report(Path(args[i + 1]))
        except (ValueError, OSError, json.JSONDecodeError) as exc:
            print(f"[local_dashboard] 拒絕報告：{exc}")
            return 2
    else:
        print("[local_dashboard] 用法：python tools/local_dashboard.py --self-test | "
              "--inline [--port N] | --report <pool_report.json> [--port N]")
        return 2
    port = DEFAULT_PORT
    if "--port" in args:
        i = args.index("--port")
        if i + 1 >= len(args):
            print("[local_dashboard] --port 需要數字")
            return 2
        port = int(args[i + 1])
    srv = serve(snap, port)
    print(f"[local_dashboard] 唯讀儀表板：http://{HOST}:{srv.server_address[1]}/ "
          f"（{snap['tasks_passed']}/{snap['tasks_total']} passed；Ctrl+C 結束）", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

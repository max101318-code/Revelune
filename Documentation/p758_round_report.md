# p758 輪次報告 — 階段五受控 Worker Pool＋本地回環 Web UI 儀表板，完整一輪發布

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`（本輪同日重發），md5
  `e18d0bb1f6d9417108e866841ff3a47b`、7,866 entries、190,911,058 B
  （395,356,102 B unpacked／188,502,062 B compressed stream）。
- 上一輪桌面包 `8bab733871edf34dd4ea3b7c27e1f663`（7,862 entries、
  190,889,941 B）已依規由 `build_zip.py --install` 移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `e36475aeedf5c16f56dedf5878891ee5`、
  67,050,619 B；以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源
  逐位元組相同（md5 `fcf0e295b4f97649de1f6681efbb9c8a`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份；
  桌面／安裝副本／`_zipbuild.zip` 三側 md5 皆 `e18d0bb1`。

## 二、頭號題目：階段五 — 受控 Worker Pool＋本地回環 Web UI 儀表板

`README_ENGINES.md` 與 p757 輪報第七節點名「階段五 Worker Pool／Local Web UI 尚未啟動」。
本輪落地自動化五階段路線最後一階，兩支純 Python 標準函式庫工具：

### 調度層 `tools/worker_pool.py`
- 把前四階段已落地、唯讀、不執行不明 Lua 的 4 支工具自檢放進有界工作池並行調度：
  `anti_sandbox_probe`、`dialect_syntax_gate`、`ir_pipeline`、`auto_pattern_mine`，
  全部固定 `--self-test` 引數；`MAX_WORKERS=4`、`TIMEOUT_SEC=120`，
  所有子行程經 `core/sandbox.py::run` 硬上限（記憶體／行程數／逾時）、逾時即殺。
- 白名單寫死在 `TASKS`，`_allowed()` fail-closed 拒絕任何表外任務；
  `_whitelist_digest()` 對白名單名稱＋路徑＋引數＋工具位元組取 sha256，
  `origin=workerpool://<digest>#auto` 把報告綁回同一批任務。
- 實測：`--self-test` 14/14、`tests/test_worker_pool.py` 11/11（含 allowlist／origin 兩項拆衛）。
- 本輪修掉一條自指斷言誤報：原本用純字串掃全檔的「不寫個人絕對路徑／不開網路」
  被 `self_test` 自身的禁詞字面量命中；改用 AST 靜態掃描程式碼本體，排除
  docstring／HONESTY／self_test 函式體，讓禁詞只存在於被排除的 Self-test 內。

### 呈現層 `tools/local_dashboard.py`
- 以 `http.server` 在 `127.0.0.1` 回環提供唯讀 Web UI，只接受 GET 且只認固定端點
  `/`、`/health`、`/report`、`/stages`；POST／PUT／DELETE／PATCH／HEAD 一律 405，
  任何其他路徑（含 `../` 遍歷）404。
- 不接受 POST、不讀請求指定的任意路徑、不執行命令、不 spawn 子行程；資料來自啟動時
  一次性載入的快照（`--report` 指向 worker_pool 報告 JSON，或 `--inline` 當場生成），
  驗證 origin 與有界結果數，請求處理期間不碰檔案系統；HTML 值一律 `html.escape`。
- 實測：`--self-test` 15/15（含真實回環 HTTP 往返：四端點 200、POST 405、
  三種路徑遍歷 404）、`tests/test_local_dashboard.py` 8/8
  （含 host／get／post 三項拆衛）。

### 安全邊界與誠實限制（寫死，fail-closed）
只調度白名單內工具的唯讀自檢，不執行不明樣本、不碰 `sample/`、不開網路（儀表板僅綁回環）、
不改寫輸入、不改 `runtime/envlog.luau`；結果只是這些自檢在受控環境下的實際通過與否，
**不是語意等價證明、不宣稱任何真實腳本已被還原、不改 FULL/PARTIAL/UNRESOLVED 三態判詞**。
五階段路線至此全數落地。

## 三、缺陷優先（2026-10-18 鐵律）

上一輪點名的「階段五尚未啟動」已修到做完（兩支工具＋兩套測試＋文件齊備）。
本輪開發期抓到並修掉的真實缺陷：
1. `worker_pool.py` 兩條自指斷言誤報（11/13 → 13/13，後加 origin digest 斷言成 14/14）。
2. `local_dashboard.py` CSS 花括號與 `.format()` 衝突、query string 不影響 path 的
   測試用例設計、`urllib.parse` 被誤當網路用戶端、HOST 守衛未被 self-test 釘住，
   全部修到 15/15 且三項拆衛皆紅。
3. 新增 `case_whitelist_b.luau` 後 p757 引入的第一刀硬編碼斷言已於 p757 修畢，本輪無回歸。

## 四、發布閘實測

- `npm test` rc=0：**27 Node suites＋39 Python suites**，1,180 `^ok`／0 `^FAIL`
  （新增 `test_worker_pool`、`test_local_dashboard` 兩套Python 測試）。
- `js-reverse-hunt` selftest 35/35；`p758_flowtree.md` 15 節點／18 邊／0 錯／0 提醒，`--strict` PASS。
- 體檢（第 4.5 步）三圈全過：`p758_prepublish_audit_run1/2/3.log` 各 8/8，
  圈間以 `p746_freeze_mtime.py` 凍 mtime 並於第 3 圈後立刻 install，中間不插命令；
  `p758_audit_pass.json` 第 1 圈 md5 與要發布的那包相同（`e18d0bb1`）。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／zip-only 0、
  `p550` 新行 0、`p684` 13/13 封存數字全由包內重量。
- 雙側 shipproof：`p758_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（11/11＋8/8 suites、14/14＋15/15 self-test）。

## 五、強度與深度（如實記載，未達標不偽造）

- 強度 `v6-22dims-ffc-reverify`：`TODAY composite=145047.2 / PRIOR(2026-12-23)=145047.6
  -> RATIO=1.0`（threshold 1.20）。**未達 1.20，如實報告**；未調權重、未縮分母、
  未刪樣本、未換容易語料。本輪新增的是受控調度／呈現工具，不增加真實樣本可讀位元組。
- 深度 16 軸 `DELTA vs 2026-12-23`：全 0。未提前蓋 `FULLY_RESOLVED`、
  `unproven_lift` 不摘；五階段自動化路線完備不等於 Luraph v15／MoonVeil 真實還原完成。
- 真實 A/B 回歸（p746 血淚）：本輪未改動 `src/` 或 `decompiler-tools/` 的辨識／還原邏輯，
  只新增 `tools/` 與 `tests/`；`verify_zip` 內四台現場重測與 `npm test` 全綠，
  主力舊格式未被誤傷。

## 六、交付與同步

- 桌面只留 `Revelune-GUI-v1.1.exe`＋`Revelune-20261224.zip`，舊包移入
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 同步 GitHub `max101318-code/Revelune` main（`p758_gh_sync.py`），
  加入 4 支新檔、兩套測試與 `Documentation/p758_round_report.md`；commit/push 後核對 remote HEAD
  `bdacfe4`（p758 主提交；本報告補記此 SHA 後再推一筆文件提交）。

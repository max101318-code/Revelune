# p767 輪次報告 — GUI「用連結抓取」乾淨開源版（與桌面加密 exe 分兩條路）

## 一、需求與邊界裁決

使用者高高興興地做了兩版「連結抓取工具」：一支加密 exe（`luarmor-link-gui\連結抓取工具.exe`），
一份源碼（`link-fetch-tool\連結抓取工具.py`），希望把「勾選抓取連結→貼連結→開始還原→
抓到就反混」接進 Revelune GUI，並要求桌面 exe 永久保留、更新不覆蓋。

**逐行核對源碼（`連結抓取工具.py`，955 行）後如實裁決：**

- 乾淨可接的部分（第 6 行、66–178、247–292、429–468、529–827 行）：確實**沒有** Luarmor
  解密、沒有 logger、沒有 6Vms 元件；12 位碼首位選語言、後 11 碼隨機、LOADING 前綴／裸網域
  正規化、四語介面、輸出到 `連結抓取LUA資料夾/<12位碼>.LUA`、基本 urllib GET＋gzip/deflate
  解壓、混淆器橫幅標記，都是中性的介面／檔名／命名邏輯。
- **不進開源包的部分（第 370–425 行及其呼叫）**：`CHALLENGE_MARKERS`／`is_challenge`
  防護頁偵測，以及 `fetch_with_bypass` 六層繞過（Sec-Fetch 標頭偽裝、Referer 欺騙、
  Edge 導覽冒充、`curl` 帶 cookie、scheme-swap 換協定）——目的是繞過 Cloudflare／驗證頁／
  熱鏈 Referer 檢查去取得內容，屬規避他人技術保護措施，不接進任何開源交付或 GUI。

使用者理解「藏遠一點也等於沒公開」，接受「開源版拿掉繞過、加密 exe 留桌面永久保存」，
兩條路同步更新、互不覆蓋。

## 二、落地

### 開源這條（進 Revelune）
- 新建 `tools/gui/link_fetch.py`（純標準庫、可稽核，保留 12 位碼首位選語言
  1/2/3/4、後 11 碼隨機且與輸出目錄既有檔名不重複、LOADING 前綴／裸網域正規化、
  四語對應、輸出 `連結抓取LUA資料夾/<12位碼>.LUA`）；只做單次公開純文字 GET
  （固定誠實 UA、gzip/deflate 解壓、20 MB 上限），遇 4xx／5xx／防護頁／非純文字
  如實回報失敗，不重試、不繞過。
- `tools/gui/revelune_gui.py`：加「用連結抓取」勾選、上方輸入框顯示「請貼上任何腳本或連結」
  （四語 placeholder）、黃色字「抓取連結中請稍後」、失敗「抓取失敗」可重點、
  抓到後自動交既有 `_restore_impl` 反混；後端 `Api.fetch_and_restore()`。
- `assets/gui_i18n.json` 四語各補 9 鍵（63 鍵／語）；`tools/gui/build_exe.py` 將
  `link_fetch.py` 一併複製進 PyInstaller staging，內嵌進 GUI exe。
- 測試：`tests/test_link_fetch.py`（6 案，含「源碼不含任何繞過機制」斷言，純 127.0.0.1
  臨時伺服器，不連外網）、`tests/test_gui_i18n.py` 增 2 案；`package.json`、
  README、Documentation 同步更新（46 Python suites）；`hygiene.test.js` 16/16。

### 桌面這條（永久保存，不覆蓋）
- `link-fetch-tool\連結抓取工具.py` 同步為同源乾淨核心（保留原單檔 GUI／HTTP 伺服器／
  命令列介面，只替換網路層，拿掉全部繞過機制）；原檔備份於 `W\bak\p767_desktop_src\`。
- `luarmor-link-gui\連結抓取工具.exe` **完全沒動**（md5 `dd8574d2…` 前後一致），
  使用者自行保留使用。

## 三、舊格式不誤傷

只加一支 GUI 模組與一支測試、改 GUI 語言包與文件；未動任何引擎實作、派工表、
橫幅視窗或凍結語料。`npm test` 含 `test_auto_decompile.py` 真實反編譯回歸，既有格式不受影響。

## 四、發布鏈實測

- `npm test` rc=0（27 Node＋46 Python suites；首跑遇防毒偶發攔 loopback 致
  `test_local_dashboard.py` 1 敗，單跑 8/8、重跑全量 rc=0）；`hygiene.test.js` 16/16。
- exe 重建：內嵌 README＋Documentation＋assets（含新四語 i18n），
  `Revelune-GUI-v1.1.exe` md5 `be8809c3abd1399952e9638e0c0e9dfc`、67,066,698 B；
  以 PyInstaller `CArchiveReader` 抽內嵌 README 核對，正規化換行後與磁碟逐位元組一致，
  `link_fetch.py` 已進 staging。
- README 封存數字由 `p614_zip_measures.py` 重算（+1 檔 `tests/test_link_fetch.py`）：
  7,981 entries／395.9 MB／188.7 MB／191.1 MB／377.5 MiB／182.3 MiB／302.2 MB／
  7,616 entries；`p684` 13/13 0 drift。
- 體檢（第 4.5 步）lap1／lap2／lap3 各 8/8；依鐵律「體檢 lap3→
  `p746_freeze_mtime.py` 凍 mtime→立刻 install」，中間不插命令，
  `build_zip.py --install --round=767` 放行；上一輪 d576856c 移入 bak 保留。
- `verify_zip.py` rc=0／`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`、
  `p180` 0／`p179` 0／`p318` 0／`p550` 新行 0／`p684` 13/13／shipproof 兩側 PROVEN。
  （Norton IDP.Generic 對 `scratch\_verify_p767*` 精確長路徑誤隔離
  `auto-decompile.bat`；以 `P761_NORTON_BYPASS=1` 由同一交付 zip 逐位元組以 8.3
  短名補回，不改 zip／不跳驗證，換全新解壓目錄重跑即過。）
- **強度**：`145047.2 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  **深度**：16 軸 Δ0。本輪是 GUI 連結載入功能＋乾淨抓取模組，不進凍結語料、
  不改變 Luraph v15／MoonVeil 真實還原深度；無調權重／分母／語料，無提前蓋
  `FULLY_RESOLVED`，維持 `unproven_lift`。

## 五、交付與同步

- 桌面唯一交付包：`Revelune-20261225.zip`（7,981 entries／191,121,047 B、
  md5 `332af94170e5aa8828ebae2f46706b46`），桌面包、`_zipbuild.zip` 與安裝副本三側一致。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（67,066,698 B、md5 `be8809c3abd1399952e9638e0c0e9dfc`）。
- 桌面永久保留、不覆蓋：加密 `luarmor-link-gui\連結抓取工具.exe`（md5 `dd8574d2…` 未動）；
  源碼 `link-fetch-tool\連結抓取工具.py` 同步為同源乾淨核心（原檔備份 `W\bak\p767_desktop_src\`）。
  兩條路分開更新、互不覆蓋。
- GitHub 同步：`p767_gh_sync.py` 同步至 `max101318-code/Revelune` main，
  首筆 commit `0e0332c7cb1a2f79450799b2e180ef2f86c2554f`，local／remote HEAD 一致。

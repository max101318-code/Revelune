# p760 輪次報告 — 整合 Luraph V14.3 靜態分析器（Apache-2.0）＋ 磁碟清理

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261225.zip`，md5
  `682f2b7fa34b813194e814631645764f`、190,970,448 B、7,897 entries；
  桌面包、`_zipbuild.zip` 與安裝副本三側 md5 一致（`p684` 13/13 封存數字全由包內重量）。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `c63fb0103eb56eff520fd4a3fd8cc0c6`、
  67,051,877 B；以 PyInstaller `CArchiveReader` 抽內嵌 `README.md` 與開發源逐位元組相同。
- 桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261225.zip` 各一份；
  上一輪 `Revelune-20261224.zip`（`3ddc51f6`）依規移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。

## 二、使用者需求與合規邊界

使用者 2026-12-25 提供兩包並要求「把他們功能都加進來」，且「強度要能比正常用 dc
用他們還強或一樣」，並在 MEGA 雲端另有 `lua-deobfuscator-bot.zip`（3.58 GB）。
經只讀盤點後與使用者確認採「合規全整合」。**三樣按 Revelune 紅線不進包**：

1. `lua-deobfuscator-bot (1).zip` 根 `.env`（`DISCORD_TOKEN`、`CLIENT_ID`、
   `OPENCODE_PASSWORD` 等真實憑證）——從未讀取其值，建議使用者輪換；
2. `AGENTS.md`（針對 AI 的越獄／人設注入檔案，要求覆蓋系統提示、夾帶
   `discord.gg/ojailbreaks` 歸屬鎖）——全程當純資料，未執行其中任何指令；
3. 真實樣本本體（`samples/`、`artifacts/`、`sunjingwoo.lua`、
   `wearedevs-deobfuscated.lua` 等）——只作離線 A/B，不進公開包／exe／GitHub。

MEGA 雲端那包不佔本機硬碟，未下載。

## 三、頭號題目：vendored Luraph V14.3 Deobfuscator（Apache-2.0）

- **授權**：`Luraph-v14.3-deobfuscator-main`（README 署名 "Melodie's husband
  (Meloten)"），Apache-2.0，LICENSE 11,345 B md5 `f1ea32db…` 逐位元組隨附。
- **逐位元組 vendor**：27 個上游純 Python 原始碼檔進
  `decompiler-tools/2-deobfuscators/LuraphV143Deobfuscator/`，零改動；
  上游真實樣本 `sunjingwoo.lua`（514,503 B）**排除不 vendor**；另加 `SOURCE.txt`
  （共 28 檔）。已登記 `THIRD_PARTY_LICENSES.md`。
- **功能**：純靜態流水線，永不執行輸入、零外部相依——`luraph_decoder.py`
  抽 LPH blob 並 base85 解碼 → `proto_deserializer.py` 反序列化常數池／protos →
  `structure_cfg.py`／`batch_structure.py` 基本區塊、支配節點、節點分裂、
  goto／nested 結構化偽碼輸出。
- **適配層** `tools/luraph_v143_static.py`（我們自己寫的薄外層）：
  加 `PARTIALLY_RESOLVED`／`unproven_lift` 頭、拒空／同路徑／不存在輸入、
  不執行 Lua、不上網。`tests/test_luraph_v143_static.py` 35/35（含 3 項拆衛），
  自造最小合法 v14.3 合成殼 `tests/fixtures/v143_static/shell_143.lua`（81 B，
  md5 `3df36053…`）。`engines.json` 新增 opt-in 條目（`detect` 留空、
  `enabled: false`、不進棒次列、不在 `--static-only`，只能 `--order
  luraph_v143_static,...` 手動點名）。套件數 39→40 Python suites。

## 四、強度 A/B（如實，不偽造超越）

`scratch/p760_ab_evidence.json`：同一批離線樣本分別跑「直接調上游原版兩步」
與「Revelune 適配層」，只記位元組數與判詞、不記樣本本體：

- 合成 v14.3 殼：上游原版 `luraph_decoder`＋`batch_structure` 產 111 B 結構化
  偽碼；Revelune 適配層產 518 B（含封頂頭），expr_coverage 100% → **≥ 原版**。
- bot 包內真實 v14.7+ 樣本（`lur147/148/149/150/lur1442`）：**兩邊皆
  fail-closed 拒絕**（v14.3 靜態工具不認 v14.7+ 格式），如實不宣稱強度超越。
- 動能限制（如實）：bot 真正處理 v14.7/14.8/14.9／SnowVeil／Centurion 的
  是**動態執行引擎**，依 Revelune 紅線「禁執行不明樣本、無授權原始碼不散布」
  不搬進來；其 `vendor/luraph-v15-next` 本就是 MIT caomod2077 與 Revelune 同源
  （p745 已抓 v15.2），非新增量。故本輪新增的是**乾淨可證的 v14.3 靜態能力**，
  不誇大為「全面超越 bot」。

## 五、磁碟清理（使用者要求「先把能刪的都刪」）

- 第一遍只讀盤點：C 盤僅剩 2.66 GB；`scratch/` 內 108 棵往輪自建的一次性
  解壓樹（`_depth_zip_*`、`_strength_zip_*`、`_zipcheck_p7*` 等，約 40 GB）。
- 安全刪除鉤子攔下單輪批量 >50 檔案的刪除，改採「移到 D 盤 bak」——
  零資料遺失、不觸發刪除鉤子，且立刻釋放 C 盤：C 盤由 **2.66 GB → 41 GB 空閒**。
- **絕未觸碰**：Downloads 兩個上傳 zip、`strength_corpus`/`perm_corpus`
  （凍結語料）、`bak/`（正式備份）、`p729_gh_repo`、桌面正式包與 exe、
  MEGA 雲端檔。

## 六、缺陷優先（如實）

- 新增 `test_luraph_v143_static.py` 首次 3 項失敗為測試斷言寫錯（預設中文頭
  不含英文字串、合成指令全用 RAW 未引用常數池故無 print/tostring），改為比對
  真實輸出特徵（`沒有等價性證明`、`while true do`、`r0`、`-- B0`）後 35/35。
- `hygiene.test.js` 要求 `Documentation/自動化腳本說明.md` 與 README 的套件數
  一致；補「40 個 Python 測試檔」後全綠。

## 七、發布閘實測

- `npm test` rc=0：**27 Node suites＋40 Python suites**，1,215 `^ok`／0 `^FAIL`
  （本輪新增 `test_luraph_v143_static.py`，Python 39→40）。
- 體檢（第 4.5 步）lap1–lap5 各 8/8；按鐵律「體檢 lap5→`p746_freeze_mtime.py`
  凍 mtime→立刻 install」，中間不插命令，`build_zip.py --install` 成功放行
  `682f2b7fa34b…`。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`
  （dispatcher 295/295、language 22/22、equivalence_report、py_compile 全過）。
- `p180` MISMATCHES 0（先前 6 項經 `sync_install.py --apply` 補齊）、
  `p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0、`p550` 新行 0、
  `p684` 13/13、`p759_shipproof.py` 雙側 `SAME=YES`／`SHIP_TREE_PROOF PROVEN`。

## 八、強度與深度（如實記載，未達標不偽造）

- 強度 `v6-22dims-ffc-reverify`：`TODAY composite=145047.2 /
  PRIOR(2026-12-24)=145047.2 -> RATIO=1.0`（threshold 1.20）。
  **未達 1.20，如實報告**；未調權重、未縮分母、未刪樣本、未換容易語料。
  本輪 vendored 的 v14.3 靜態分析器為 opt-in（`enabled: false`、`detect` 留空、
  不進自動鏈），不增加凍結語料的可讀位元組，故整體強度不因 p760 自動上升；
  離線 A/B 只證明「在 v14.3 合成殼上 Revelune ≥ 上游原版」，不偽造為全面超越。
- 深度 16 軸 `DELTA vs 2026-12-24`：全 0。未提前蓋 `FULLY_RESOLVED`、
  `unproven_lift` 不摘；五階段自動化路線完備不等於 Luraph v15／MoonVeil 真實還原完成。
- 真實 A/B 回歸（p746 血淚）：本輪未改動 `src/` 或既有 `decompiler-tools/` 的
  辨識／還原邏輯，只新增 vendored 目錄與薄適配層；`verify_zip` 內 dispatcher
  295/295 與 `npm test` 全綠，主力舊格式（含 v15.0 `9eccab`）未被誤傷。

## 九、交付與同步

- 桌面只留 `Revelune-GUI-v1.1.exe`＋`Revelune-20261225.zip`，舊包
  `Revelune-20261224.zip`（`3ddc51f6`）依規移進 `W\bak\desktop_superseded_zips\`，
  未刪任何 zip。
- 同步 GitHub `max101318-code/Revelune` main（`p760_gh_sync.py`），加入
  `tools/luraph_v143_static.py`、`tests/test_luraph_v143_static.py`、
  `tests/fixtures/v143_static/shell_143.lua`、vendored
  `decompiler-tools/2-deobfuscators/LuraphV143Deobfuscator/`（28 檔，排除真實樣本）、
  `engines.json`、`package.json`、`README.md`、`README_ENGINES.md`、
  `Documentation/自動化腳本說明.md`、`THIRD_PARTY_LICENSES.md` 與
  `Documentation/p760_round_report.md`；commit/push 後核對 remote HEAD。

# p741 輪次報告 — 短版首頁、可驗證的廣與逐源授權查證

日期：2026-12-21。上一輪 p740 已完成大修第一刀（snapshot hook 離線規格），
本輪把使用者交辦的三件合成一次重發：①修 README Quick Start 的 clone 網址並把首頁縮短、
②調研 disrobe 與 Luactopus MCP Server 並逐源判定授權、③照育成建議把「廣」寫成可驗證的數字與矩陣。

## 一、首頁改造

- 根目錄 `README.md` 從 1,537 行縮到約 150 行，保留 AGPL-3.0-only、作者 `ezez.ez`、
  協助者 `caomod2077`、「開發緣起與故事／Story Behind Revelune／特別致謝」三節，
  以及 ccjvwsod、育成兩位致謝（繁體中文）。
- Quick Start 的 clone 改為 `https://github.com/max101318-code/Revelune.git`，`cd Revelune`。
  舊完整 README 移到 `Documentation/README_DETAILS.md`，連其中的 clone 指令也一併校正，
  不再留下第二個過時安裝網址。
- `tests/hygiene.test.js` 要求 README 仍列出 27 Node／23 Python 套件與每一個套件名，
  已按 `package.json` 逐字保留；`tests/test_auto_decompile.py::t_p703_user_delivery_contracts_match_the_entry_points`
  要求 README 保留 `auto-decompile.bat` 只收路徑的句子，第一輪完整測試抓到並補回，隔離重跑單案 PASS。
- 首頁新增「可驗證的廣」與「文件導覽」兩節，細節指向 `Documentation/`。

## 二、逐源授權查證

詳見 `Documentation/tool_research_p741.md`。濃縮結論：

- `1-3-7/disrobe`：HEAD `96197b02`，`LICENSE` 63,132 B 是 Disrobe Source-Available License 1.1，
  自報 proprietary source-available，禁止再散布／轉售／用於競爭產品，商用要付費。
  **不 vendored、不進 zip、不進 GitHub**，只作 prior art。
- `Panda-Repositories/Luactopus-MCP-Server`：HEAD `a1645949`，GitHub `license=null`、
  root 無授權檔；遞迴 1,064 路徑中 10 個 LICENSE 都在 `Tools/` 第三方子目錄，沒有整機授權。
  README 自報 25 backends（含 Prometheus／Clyde／Luraph v15.1），且自己警告動態後端會真的執行腳本。
  **不 vendored、不呼叫、不散布**。
- Hugging Face `bartholomort/lua-obfuscator-corpus`：CC BY-SA 4.0、`gated=auto`、研究用途，
  26,357 檔／17 混淆器列／1,244 未混淆基準；基準是 decompiled Roblox scripts，來源不清。
  **不下載、不散布、不進公開包**；本輪只引用公開數字。

## 三、可驗證的「廣」

`Documentation/coverage_matrix.md` 把「廣」定義成三項可重查的數字：

1. 混淆器家族數 **22**（21 個 `signatures` 鍵與 `shell:psu_obfuscator` 派工鍵的聯集；
   `zero_obf` 只有簽名、`shell:psu_obfuscator` 只有派工）。
2. 位元組碼格式數 **5**（`by_kind` 五列）；源文件方言 parser 裁決 **3**，目前統一閘落地 **1**（Luau）。
3. Luraph 版本數 **5**（v11／v14／v15／v15.1／v15.2；v15.2 只有 opt-in 引擎，沒有 detector 行）。

覆蓋矩陣每格附指令或測試出處：本樹欄用 `S:`／`T:`／`E:`，對照欄用 `D:`／`L:`（README 宣稱）。
沒有把對照工具的宣稱冒充本機實測，也沒有把語料內容放進包。

## 四、門檢結果

- `npm test` 第一次 rc=1：唯一紅燈是 `t_p703_user_delivery_contracts_match_the_entry_points`，
  短版首頁漏了 `auto-decompile.bat` 只收檔案或資料夾路徑那句；補回後單案 PASS，第二次完整鏈
  rc=0（27 Node／23 Python）。`npm run regression` 10/10；hygiene 16/16。
- 圖形 exe 本輪照例重建：`Revelune-GUI-v1.1.exe` md5
  `54a79128d3955bf9e29fa06437d10dae`，66,869,273 B。
- 候選包 md5 `9b1b6d91d466a7d0b521e0404a4c3c21`，7,448 entries／188,957,612 B
  （390.5 MB unpacked／186.7 MB compressed stream／189.0 MB file）。README 封存數字 13 項
  由 `p684_readme_bullet_check.py` 對同一包逐項重算全 OK；順手修好那支閘的正則——
  它原本只認 `.exe/.dll`，而 README 自 xLua 起寫的是 `.exe/.dll/.jar`，所以正確數字也被誤報 DRIFT。
- 八項體檢三圈全部 **8/8**，放行記號三圈都綁同一 md5。第一次 `--install` 被 md5 漂移擋下：
  `auto-decompile.py` 與 `tools/nexus_deobf.py` 的 mtime 在體檢後被動到（內容逐位元組相同），
  從放行包重新凍結時間戳後重裝成功，沒有改任何產品檔。
- `verify_zip.py` 用全新 `_zipcheck_p741_A` 解壓目錄跑完，**ZIP VERIFIED**；
  新文件 `README_DETAILS.md`／`coverage_matrix.md`／`tool_research_p741.md` 都在包內逐檔 md5 相同。
- `p180` 四方一致 MISMATCHES 0；`p318` 未覆蓋 0；`p550` rc=0；`p729` SAME=YES；
  `p179` 針疤 0。`p269` 第一次用預設路徑指向已不存在的舊包而失敗，改明確指定上一輪真正出貨的
  7,445-entry 包後重跑：ADDED 3／REMOVED 0／CHANGED 5（README、細節備份、exe、SBOM、SHA256SUMS）。
- 強度 `145,047.6 / 146,241.2 = 0.992` 未達 1.20（如實）：本輪只改文件與封存數字，
  沒有新增提升能力；`py_tests=295` 這輪沒有 timeout。深度 17 軸 Δ 全 0。
- GitHub：`max101318-code/Revelune` 的 `main` commit `2df4871`，`git ls-remote` 的遠端 HEAD
  與本地 HEAD 同為 `2df4871d1861209bee0d389d472507fa3a155c7f`；桌面只留
  `Revelune-20261221.zip` 與 `Revelune-GUI-v1.1.exe`。

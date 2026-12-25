# p762 輪次報告 — 全量榨乾兩包：v14 複核 + bot 包授權同源增量收編 + Centurion 模仿重寫

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261225.zip`（本輪重建後更新 md5／entries／位元組，見第八節），
  桌面包、`_zipbuild.zip` 與安裝副本三側一致，`p684` 封存數字全由包內重量。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（本輪重建後更新 md5／位元組），內嵌
  README.md＋Documentation 與開發源逐位元組相同。
- 桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261225.zip` 各一份；
  上一輪 zip 依規移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。

## 二、使用者需求（本輪重點）

使用者要求：「現在要有一個重點，我們要把那幾包全部榨乾，榨到不能榨，那些有授權的
然後同源的也收，只要不是全部一樣，因為家族一樣不一定代表全部一樣，有些能力沒有，
阿沒授權就模仿到極限，一次最多兩包，先剛剛那包和 v14」。

本輪依「一次最多兩包」處理 **bot 包（`lua-deobfuscator-bot (1).zip`）** 與
**v14 包（`Luraph V14.3 Deobfuscator.zip`）**，全程只讀盤點、不執行不明樣本、
不複製無授權原始碼、不搬動態執行引擎、不碰 `.env` 憑證／`AGENTS.md` 注入／真實樣本。

## 三、全量逐檔盤點（`p762_inventory.py`／`p762_mit_diff.py`）

### 3.1 v14 包：已 100% 榨乾，無增量

`Luraph V14.3 Deobfuscator.zip` 28 檔 vs 已 vendored
`decompiler-tools/2-deobfuscators/LuraphV143Deobfuscator/` 28 檔：
**27 檔 md5 逐位元組一致**，唯一差異為上游真實混淆樣本 `sunjingwoo.lua`
（依紅線故意不 vendored，p760 已如實留痕）；同名但 md5 不同者 0 檔。
結論：v14 包已榨到不能榨，本輪不重複收編。

### 3.2 bot 包：56112 檔，逐層盤點

- 根層含 `.env` 真實憑證、`AGENTS.md` 越獄／人設注入、`samples/`（126）、
  `artifacts/`（47,833）、`logs/`（1,564）、`node_modules/`（3,205）等，
  全依紅線不進包、不讀值、不執行。
- `vendor/` 12 子目錄，僅 2 個有 MIT LICENSE（`luraph-v15-next` 99 檔、
  `luraph-v15-1-original` 53 檔，皆 `Copyright (c) 2026 caomod2077`），
  其餘 10 個無整體授權。
- `tools/` 242 個非 `.pyc` 腳本，含大量純靜態能力可 clean-room 模仿。

### 3.3 「同源但不完全一樣」實證（MIT 增量）

`luraph-v15-next`（60 有效檔，排除 `__pycache__`／`golden`／`bin`）vs Revelune
既有 `LuraphV152Deobfuscator`（54 有效檔）：md5 集合交集僅 13、
逐 basename 完全一致 13、同名不同 31、**Revelune 無此檔 16**。
其中 6 個純 Python 標準函式庫零相依靜態能力檔為真實增量：
`core/binary_strings.py`、`core/dispatch.py`、`core/capture_roots.py`、
`core/process_limits.py`、`core/lift_quality.py`，以及 `TECHNICAL.md`／`MERGE_NOTES.md`。

`luraph-v15-1-original` vs `LuraphV151Deobfuscator`：30 完全一致、15 同名不同、
僅 3 檔 Revelune 無（`UPSTREAM_IMPORT.json`、`test/run.js`、`src/unwrap.js`），
增量有限，本輪不重複收編既有同源主體。

## 四、落地一：合規收編 MIT 授權同源增量

- 新目錄 `decompiler-tools/2-deobfuscators/LuraphV15NextStatic/`：逐位元組收編
  上述 6 檔＋`LICENSE`（MIT，1,067 B，md5 `4233f940f0218855e2c37b0b4127595c`）
  ＋`MERGE_NOTES.md`＋自撰 `SOURCE.txt`，共 9 檔、0 改動上游檔。
- **排除紅線**：`golden/*.lua` 真實樣本、`bin/*.exe`、
  `runtime/host_bridge.hpp`、`runtime/lua_closure_hooks.inc`、`patch_lua_hooks.py`
  （native tracing／host 執行引擎）、`__pycache__/*.pyc`，一概不 vendored。
- 新適配層 `tools/luraph_v15_next_static.py`（純標準函式庫、零執行輸入、我們自撰）：
  驅動 `binary_strings.unpack_values` 對字面值 `string.unpack` 做有界解碼，
  並以 `dispatch.plan` 做靜態特化可行性探測（不重寫、不執行 handler）。
  封頂 `PARTIALLY_RESOLVED`／`unproven_lift`，fail-closed（空／同路徑／不存在／超限／非字面值）。
- `tests/test_luraph_v15_next_static.py` 8/8（含拆衛：拿掉 vendored `MAX_DATA`
  檢查後超限輸入被接受，反證護欄非死代碼）。

## 五、落地二：無授權能力 clean-room 模仿到極限

- 選材：`centurion_static.py`（Centurion 家族靜態盤點＋可讀清單，純位元組／token
  處理、不執行、Revelune 零覆盖的新家族）。吸收方法思路（SHA-256 去重、版本橫幅、
  詞法 marker 統計、長字串縮短清单），**實作／命名／自撰詞法器／護欄／報告格式全自撰**，
  不複製無授權原始碼、不引入 bot 包 `vendor/luraph-multi` 詞法器、不搬動態執行引擎。
- 新工具 `tools/centurion_static_inventory.py`（純標準函式庫、零執行輸入）：
  支援 `.lua`／目錄／`.zip`，zip 路徑越界與大小上限 fail-closed、先收集校驗再一次
  寫齊（不留半份檔）；輸出 `manifest.json`＋`listings/`（非可執行原始碼）。
- `tests/test_centurion_static_inventory.py` 5/5（含拆衛：拿掉 zip 路徑越界檢查後
  `../` member 被接受，反證護欄非死代碼）；自造合成夾具 3 檔
  `tests/fixtures/centurion_static/`（含 1 份重複以測去重）。

## 六、真實 A/B 與舊格式不誤傷（`p762_ab_evidence.json`）

- **Centurion 盤點 A/B**：同一合成夾具分別跑「bot 原版 `centurion_static.py`」
  與「Revelune clean-room 版」，兩邊 rc=0，檔案數／去重數／版本分布／marker 命中
  **語義完全一致**（`semantic_match: true`）；唯一表示差異為 bot 原版詞法器把包圍
  引號計入最長字串長度（202 vs 200），如實記錄、不影響盤點語義。Revelune 多出
  zip 路徑越界防護與封頂報告。
- **舊格式不誤傷**：兩支新工具皆 opt-in（`enabled: false`、`detect` 留空、不進任何
  棒次列、不在 `--static-only`，只能 `--order` 手動點名），不改既有引擎／派工／
  `signatures.json`／凍結語料，全量 `npm test` 含 `test_auto_decompile.py` 真實
  反編譯回歸驗證既有格式不受影響。

## 七、授權與引擎登記

- `THIRD_PARTY_LICENSES.md` 追加 p762 兩段（MIT 增量逐位元組＋Centurion clean-room 聲明）。
- `engines.json` 新增 `luraph_v15_next_static`、`centurion_static_inventory` 兩支 opt-in
  引擎（41→43，保 CRLF）。
- `package.json` 套件清單 41→43 Python suites。

## 八、發布鏈實測（待填入最終數字）

（npm test、體檢三圈 8/8、verify_zip、p180／p179／p318／p550／p684、shipproof、
強度／深度、三側 md5、GitHub commit 完成後如實填入。）

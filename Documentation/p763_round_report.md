# p763 輪次報告 — 榨乾 v15-1-original 的 3 個 MIT 增量檔 + clean-room loadstring dump 靜態解包

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261225.zip`（本輪重建後更新 md5／entries／位元組，見第八節），
  桌面包、`_zipbuild.zip` 與安裝副本三側一致，`p684` 封存數字全由包內重量。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（本輪重建後更新 md5／位元組），內嵌
  README.md＋Documentation 與開發源逐位元組相同。
- 桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261225.zip` 各一份；
  上一輪 zip 依規移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。

## 二、使用者需求（本輪重點）

使用者要求：「好順便把 `@image#1` 也榨了，一起榨吧，對了，luraph-multi／luraph-archive
等無授權家族的 clean-room 模仿，或 luraph-v15-1-original 的 3 個增量檔怎來的」。

- 截圖核實：檔名 `lua-deobfuscator-bot.zip`，本機 Downloads／桌面／文件／D 盤淺層
  搜尋僅找到 `lua-deobfuscator-bot (1).zip`（3,846,300,448 B，md5
  `8062a4261d0bb8475e35b44f97861580`，內部根 `lua-deobfuscator-bot/`，即 p761／p762
  已全量盤點的包），無不帶 `(1)` 的同名檔；按同一包推進，若另有新包需提供路徑。
- 來源說明：
  * `luraph-multi`（112 檔）／`luraph-archive`（102 檔）是 bot 包 `vendor/` 12 子目錄中
    的兩個無 LICENSE 子目錄，可作 clean-room 模仿題材。
  * `luraph-v15-1-original` 的 3 個增量檔由 `p762_mit_diff.py` 對 MIT 組件與 Revelune
    既有 `LuraphV151Deobfuscator` 逐檔 md5 比對得出，精確為 `UPSTREAM_IMPORT.json`、
    `test/run.js`、`src/unwrap.js`（Revelune 無此三檔）。
- 本輪依「一次最多兩包、同源增量也收、無授權模仿到極限」原則，收編這 3 個 MIT 增量檔，
  並以其中 `src/unwrap.js`（loadstring-logger dump 靜態解包）為題 clean-room 獨立重寫；
  全程只讀盤點、不執行不明樣本、不複製無授權原始碼、不搬動態執行引擎、不碰
  `.env` 憑證／`AGENTS.md` 注入／真實樣本。

## 三、落地一：合規收編 3 個 MIT 同源增量檔

新目錄 `decompiler-tools/2-deobfuscators/LuraphV151OriginalStatic/`（5 檔，逐位元組）：
- `LICENSE`（1,067 B，md5 `4233f940f0218855e2c37b0b4127595c`，MIT，Copyright (c) 2026 caomod2077）
- `UPSTREAM_IMPORT.json`（5,214 B，md5 `a6ccce4212d2`）
- `src/unwrap.js`（5,547 B，md5 `73dc59a39a1c`）
- `test/run.js`（1,212 B，md5 `dd8dfe77176c`）
- 自撰 `SOURCE.txt`：記上游 archive SHA-256
  `1727d3b2f72e3c6a2952ecda1171c0e7da6741f2f16b39aa1a5b2f17eb4b3fb2`、
  授權、排除清單（golden、bin exe、runtime、pyc、無授權檔）。
- **排除紅線**：只收 Revelune 無此檔的 3 個增量＋LICENSE＋SOURCE，不重複收編既有
  同源主體，不 vendored 真實樣本／執行檔／native hook。

## 四、落地二：無授權能力 clean-room 模仿到極限

- 選材：`src/unwrap.js` 的 loadstring-logger dump 靜態解包方法——識別
  `loadstring(<字面量>)` 呼叫，按 Lua 詞法解碼引號／長括號字面量，篩選
  `return setmetatable({` 開頭的 VM chunk，要求 VM chunk 總長度 ≥ 源文件 50%，取最大者。
  吸收方法思路，**實作／命名／詞法解碼器／護欄／報告格式全自撰**，不逐位元組複製
  無授權原始碼、不搬動態執行引擎。
- 新工具 `tools/loadstring_dump_unwrap.py`（純標準函式庫、零執行輸入）：
  * `decode_lua_quoted()` 自撰 Lua 轉義解碼（`\n \t \r \a \b \f \v \\ \" \' \xHH \z \u{...} \ddd`）；
  * `read_lua_literal()` 處理引號與 `[[...]]`／`[=[...]=]` 長括號字面量；
  * `unwrap_dump()` 50% 比值guard、`MAX_INPUT`/`MAX_DECODED`/`MAX_CALLS` 大小上限，
    全部 fail-closed，封頂 `PARTIALLY_RESOLVED`／`unproven_lift`；
  * CLI 空檔／同路徑／不存在／超限／非 dump 一律 fail-closed，不寫半份檔。
- `tests/test_loadstring_dump_unwrap.py` 6/6（含 50% 比值 guard 拆衛：拿掉檢查後
  小 `loadstring` 呼叫被誤替換，反證護欄非死代碼；CLI fail-closed 全覆蓋）；
  自造合成夾具 2 檔 `tests/fixtures/loadstring_dump_unwrap/`（`case_quoted.lua` 738 B、
  `case_long.lua` 690 B，生成端 `W\p763_emit_fixture.py` 與解碼端互相獨立）。

## 五、真實 A/B 與舊格式不誤傷（`p763_ab_evidence.json`）

- **A/B**：兩個合成夾具分別跑 vendored MIT 原版 `src/unwrap.js`（用固定 node
  `p700_node25/node-v25.9.0-win-x64/node.exe`）與 Revelune clean-room 版，
  **解碼位元組完全一致**（657 B，md5 `72cc8abcdc42d571f30a0bb2d4ef0b63`，
  `byte_identical: true`）。Revelune 多出大小上限與 fail-closed 封頂報告。
- **舊格式不誤傷**：`tools/loadstring_dump_unwrap.py` 為 opt-in（`enabled: false`、
  `detect` 留空、不進任何棒次列、不在 `--static-only`，只能
  `--order loadstring_dump_unwrap,...` 手動點名），不改既有引擎／派工／
  `signatures.json`／凍結語料，全量 `npm test` 含 `test_auto_decompile.py` 真實
  反編譯回歸驗證既有格式不受影響。

## 六、授權與引擎登記

- `THIRD_PARTY_LICENSES.md` 追加 p763 MIT 增量＋clean-room 聲明段。
- `engines.json` 新增 `loadstring_dump_unwrap` opt-in 引擎（43→44，保 CRLF）。
- `package.json` 套件清單 43→44 Python suites；`README.md` 與
  `Documentation/自動化腳本說明.md` 同步 44。

## 七、發布鏈實測

- `npm test` rc=0（27 Node＋44 Python suites；含 `test_auto_decompile.py` 真實反編譯回歸，
  主力舊格式未誤傷）。
- 體檢（第 4.5 步）lap1／lap2／lap3 **各 8/8**，三圈 md5 均為
  `531244d88f320f2a9b79d7846b936ddd`；依鐵律「體檢 lap3→
  `p746_freeze_mtime.py` 凍 mtime→立刻 install」，中間不插命令，
  `build_zip.py --install --round=763` 成功放行。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`language.test.js` 22/22、
  `RELEASE_ZIP_AUDIT PASS`。
- `p180` MISMATCHES 0（install 後補跑 `sync_install.py --apply` 對齊
  README.md／SBOM.json／SHA256SUMS.txt）、`p179` 0、`p318` 0、`p550` 新行 0
  （13 行皆既有白名單）、`p684` 13/13、`p763_shipproof.py` 兩側 `PROVEN`
  （6/6 套件與兩夾具解碼輸出 md5 在安裝副本與 zip 解壓樹逐位元組一致）。
- 內嵌 README 核對：PyInstaller `CArchiveReader` 抽 `revelune_core\README.md`
  md5 `2f78075f42495c78bd7c6ac50c63703e`，與開發源逐位元組相同。
- **強度**：`145047.1 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  **深度**：16 軸 Δ0。原因一如前幾輪：新工具 opt-in、不進自動鏈，
  凍結強度語料（8 檔自製殼＋2 支隨附真樣本）不含此類 dump 家族，且本輪只收
  靜態解包，未提升 Luraph v15／MoonVeil 真實還原深度。無調權重、縮分母、刪樣本或降權；
  無靜態等效證明的提升維持 `PARTIALLY_RESOLVED`／`unproven_lift`，未提前蓋 `FULLY_RESOLVED`。

## 八、交付與同步

- 桌面唯一交付包：`Revelune-20261225.zip`，md5
  `531244d88f320f2a9b79d7846b936ddd`、191,036,265 B、7,926 entries，
  桌面包、`_zipbuild.zip` 與安裝副本三側一致。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5
  `0acf9b22db0bcf5bf07da1614c2fb309`、67,055,496 B。
- 上一輪 zip（`4f1ed035`，7,917 entries）依規移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- GitHub 同步：`p763_gh_sync.py` 同步 804 檔到 `max101318-code/Revelune`
  main，commit `8044257edf6fcfaea8084b06f8c2ae2560a97d2c` push 後核對
  local／remote HEAD 一致。

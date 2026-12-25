# p764 輪次報告 — 榨乾 luraph-multi／luraph-archive 無授權家族：v14.7/8/9 家族探測 clean-room 模仿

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

p763 已解釋來源並榨乾 3 個 MIT 增量檔＋`loadstring_dump_unwrap`；本輪接續
**luraph-multi／luraph-archive 兩個無授權家族的 clean-room 模仿**，全程只讀盤點、
不 vendored 無授權原始碼、不逐位元組複製、不搬動態執行引擎、不碰 `.env` 憑證／
`AGENTS.md` 注入／真實樣本。

## 三、全量逐檔盤點（`p764_inventory.py`／`p764_core_diff.py`）

- `luraph-multi`：112 檔、61 `.py`、5,508,333 B、無 LICENSE；能力分布
  cfg/structure 37、decompile/lift 38、constant/unpack 28、native/exec 28、
  vmmap/opcode 21、codegen/pretty 18、signature/detect 16。
- `luraph-archive`：102 檔、26 `.py`、16,833,096 B、無 LICENSE；能力高度重合。
- 逐檔 md5 比對 Revelune 現有 `core/`、`tools/`、`decompiler-tools/` 同名檔：
  * `luraph-multi` 61 碼檔：**33 逐位元組一致**、27 同名不同（多為 v14.7/8/9 版本變體）、
    **僅 1 檔 Revelune 無此 basename**：`obfuscators/luraph_v14_shared/version.py`。
  * `luraph-archive` 36 碼檔：19 一致、17 同名不同、0 僅此檔。
- **關鍵結論**：Revelune 既有 `core/structure.py`（含 `rpo`／`dominators`／`dominates`）
  與 `core/variables.py` 等已覆蓋兩家族的 CFG／支配點主體，故不重複模仿；
  真正的**純靜態能力增量**是 `luraph-multi` 的 v14.7／14.8／14.9 三版本家族判定
  （橫幅版本比對＋無橫幅 VM 形狀啟發式），而 Revelune 生產 detect 只有 v15／v14 粗粒度。

## 四、落地：clean-room 獨立重寫 Luraph v14 家族探測器

- 吸收方法思路：橫幅版本→14.7／14.8／14.9 發行家族比對（精確 1.0、同 14.x
  0.15、其它 0.0）＋無橫幅 VM 形狀啟發式（`return({`＋bit32 偏向 14.7；
  `local init = (function(...`＋`return({` 偏向 14.8／14.9）。
- **實作／正規式／命名／護欄／報告格式全自撰**，`tools/luraph_v14_family_probe.py`
  （純標準函式庫、零執行輸入）：
  * 橫幅掃描視窗共讀 `src/signatures.json` 的 `node_pipeline.luraph_header_window`（2048），
    遵守單一來源鐵律，不回到字面 500；
  * 14.8／14.9 無橫幅形狀相同、不可靜態區分時**如實並列**（`tied_families`），
    `family` 留 None，不武斷選一族；
  * `MAX_INPUT` 大小上限、空檔／同路徑／不存在 fail-closed，封頂
    `PARTIALLY_RESOLVED`／`unproven_lift`。
- `tests/test_luraph_v14_family_probe.py` 6/6（含拆衛：把視窗改回字面 500，
  落在 500..2048 的橫幅被漏掉，反證單一來源護欄非死代碼；CLI fail-closed 全覆蓋）。

## 五、真實 A/B 與舊格式不誤傷（`p764_ab_evidence.json`）

- **A/B**：從 bot 包只讀抽取 `version.py`＋三版本 `__init__.py` 的 `detect()`，
  在 8 個合成夾具（橫幅 14.7/14.8/14.9/14.3/15.0、無橫幅 object table／init
  wrapper、普通腳本）上對照 Revelune clean-room 版，**家族置信度 8/8 逐值一致**
  （`all_match: true`）；只讀對照、不落地無授權原始碼、不進包。
- **舊格式不誤傷**：新工具 opt-in（`enabled: false`、`detect` 留空、不進任何棒次列、
  不在 `--static-only`，只能 `--order luraph_v14_family_probe,...` 手動點名），
  不改既有引擎／派工／`signatures.json`（唯讀共讀視窗）／凍結語料，全量
  `npm test` 含 `test_auto_decompile.py` 真實反編譯回歸驗證既有格式不受影響。

## 六、授權與引擎登記

- `THIRD_PARTY_LICENSES.md` 追加 p764 無授權 clean-room 模仿聲明段（不 vendored）。
- `engines.json` 新增 `luraph_v14_family_probe` opt-in 引擎（44→45，保 CRLF）。
- `package.json`／`README.md`／`Documentation/自動化腳本說明.md` 45 Python suites。

## 七、發布鏈實測

- `npm test` rc=0（27 Node＋45 Python suites；含 `test_auto_decompile.py` 真實反編譯回歸，
  主力舊格式未誤傷）。
- 體檢（第 4.5 步）lap1／lap2／lap3 **各 8/8**，三圈 md5 均為
  `fecad1e3775e7d33fc298878468a1c80`；依鐵律「體檢 lap3→
  `p746_freeze_mtime.py` 凍 mtime→立刻 install」，中間不插命令，
  `build_zip.py --install --round=764` 成功放行。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`、
  `language.test.js` 22/22（首跑子行程輸出偶發非 UTF-8 位元組致解碼例外，
  換全新解壓目錄重跑即 rc=0，如實留痕）。
- `p180` MISMATCHES 0（install 後補跑 `sync_install.py --apply` 對齊）、
  `p179` 0、`p318` 0、`p550` 新行 0（13 行皆既有白名單）、`p684` 13/13、
  `p764_shipproof.py` 兩側 `PROVEN`（6/6 套件與三合成輸入輸出在安裝副本與
  zip 解壓樹逐位元組一致）。
- 內嵌 README 核對：PyInstaller `CArchiveReader` 抽 `revelune_core\README.md`
  md5 `5656c20f308325fbab242d7a29332810`，與開發源逐位元組相同。
- **強度**：`145047.1 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  **深度**：16 軸 Δ0。原因一如前幾輪：新工具 opt-in、不進自動鏈，
  凍結強度語料不含此類家族判定，且本輪只收靜態家族啟發式，未提升
  Luraph v15／MoonVeil 真實還原深度。無調權重、縮分母、刪樣本或降權；
  無靜態等效證明的提升維持 `PARTIALLY_RESOLVED`／`unproven_lift`，
  未提前蓋 `FULLY_RESOLVED`。

## 八、交付與同步

- 桌面唯一交付包：`Revelune-20261225.zip`，md5
  `fecad1e3775e7d33fc298878468a1c80`、191,042,322 B、7,928 entries，
  桌面包、`_zipbuild.zip` 與安裝副本三側一致。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5
  `f5e61604428fe8cf4b48750c88e1075c`、67,055,086 B。
- 上一輪 zip（`531244d8`，7,926 entries）依規移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- GitHub 同步：`p764_gh_sync.py` 同步 807 檔到 `max101318-code/Revelune`
  main，commit `d5e7445edae6f1efc53dc8785b27cb6381f4ec8f` push 後核對
  local／remote HEAD 一致。

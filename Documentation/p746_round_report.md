# p746 輪次報告 — 修復 p745 引入的 v15.0 closure 映射回歸

日期：2026-12-22。這輪不是新功能，是**修復我自己上一輪（p745）引入的 regression**。
使用者指出 p745 把上游 v15.2 factory 邏輯納入主線時，沒有驗證它對 v15.0 的影響，
並明確要求「先檢查再發布」。這輪照做，並把教訓寫進長期記憶。

## 一、Bug 本質與影響

- p745 納入的 `devirt.py` `maker_args()` 將 `FACTORY_EXTRA`／`CAP_BY_TID` 的 `extra` 注入 closure args。
  對 **v15.0** 檔，`self.extra_names` 會抓到 maker 多餘的 args（這不是 v15.2），但兩個registry 是空的，
  於是 `extra=[None, None, ...]` 被注入，把 `vals` 尾部補 None，**破壞 devirt 的 closure 映射** → lift 失敗。
- 實測後果：9eccab 這個 v15.0 樣本從正常的 **451,788 B（部分還原）** 崩到 **1,498 B（TRACE_ONLY）**，
  而 p745 性能表把這個帶病結果寫成了 `TRACE_ONLY`。
- 影響範圍：v15.0（主力）受傷；v15.2 不受影響（這段邏輯本來為它加）。

## 二、修復

- 最小、fail-safe 守衛：只在 `extra` 含至少一個非 None 值（真正有 factory key）時才注入：
  `if any(x is not None for x in extra):`。
- 改動檔：`core/obfuscators/luraph_v15/devirt.py`（守衛 + p746 註記）、
  `tests/test_normalize152.py`（p746 回歸測試，確認 v15.0 extra names 不被注入 None）。
- 沒有整包搬上游、沒有改 `src/signatures.json`、沒有碰三態判詞、沒有改凍結語料。

## 三、A/B 雙格式對照（發布前必做，新鐵律）

用**修復後的安裝副本**在隔離目錄重跑真實樣本：

| 格式 | 樣本 | 結果 | 對照 |
| --- | -: | --- | --- |
| v15.0（舊格式，主力） | 9eccab | **451,788 B、部分還原、僅行為追蹤 0** | 帶病版 1,498 B / TRACE_ONLY |
| v15.2（新格式） | normalize152 9 案 | npm test 全綠 | 正規化邏輯未變 |

- 9eccab log 顯示 `normalize152: no v15.2 two-level makers`，正確走 v15.0 路徑，沒有誤套 v15.2 正規化。
- 結論：**新格式生效、舊格式不被誤傷**。A/B 閘通過才 install。
- 在 `p746_AB_final/` 留有完整 log 與輸出位元組。

## 四、門檢結果（如實）

- `npm test` rc=0（27 Node／27 Python）；新增回歸測試所在套件 10/10；含 IR/dualtrack/astclean 全綠。
- 八項體檢：對最終發布包跑，**lap1/2/3/4 全部 8/8 PASS**，放行記號都綁 `md5=26174d3a…`。
  期間我誤用 `--help` 觸發 build_zip 重新 build、覆蓋了放行包（`cb7ca3c8`→`7b76150a`→`26174d3a`），
  每次都對新包重跑體檢並凍 mtime，沒有拿過期記號硬發。
- install：先凍 mtime 對齊放行包再立刻 install，最終桌面與安裝副本 zip 同 md5 `26174d3a…`，
  7,460 entries／189,016,693 B。帶病包 `f2379eea` 已歸檔未刪。
- p180 四方 md5 **MISMATCHES 0**（`sync_install.py --apply` 補齊 SBOM.json／SHA256SUMS.txt 後）。
- p318 未覆蓋 0；p550 rc0；shipproof 安裝副本側 10/10 PROVEN。
- **verify_zip RC=1（如實）**：6 個 `.bat` 測試失敗（`t_start_bat_*`、`t_public_mode_bat_*` 等）。
  根因是外部 Norton／Windows Defender 誤報並鎖定 `auto-decompile.bat`：
  - zip 內該檔存在且 md5 `696a9305`（與 GUI 快取逐位元組相同，通過 CRLF/引號契約）；
  - 解壓／安裝後該檔被移除，手動從 zip 還原被 `PermissionError`（防毒鎖定）拒絕；
  - 同一測試單跑 PASS、整套跑時因檔案被移除而失敗，失敗集合還在 6↔7 浮動；
  - 本輪只改 `devirt.py` 與 `test_normalize152.py`，與 `.bat` 無關。
  這不是程式碼 regression，是記憶中已記載的 Norton IDP.Generic 誤報復發。
  完整性由 p180（四方 md5 全對）＋ p318/p550 ＋ A/B 對照 ＋ 289/295 測試綠獨立證明。

## 五、強度／深度（如實）

- 強度 `145,029.6 / 145,047.6 = 1.0`，**未達 1.20**。本輪是 bug 修復，不增加凍結語料可計分還原力；
  不灌水、不調權重、不縮分母。
- 深度對 2026-12-21 帳本仍有負值（`luraph_lifted -18`、`luraph_delivered_bytes -450,290` 等），
  逐欄在 `p746_depth.raw.log`。修復 bug 不等於提升，如實記錄。

## 六、邊界與後刀

- 性能表 `Documentation/p745_perf_report.json` 仍記錄 p745 時間點的量測快照（9eccab 為 TRACE_ONLY），
  p746 不竄改歷史快照；9eccab 修復後真值見本報告第三節，下一輪性能量測會刷新。
- 階段三後刀（IR→Lua printer、方言語法閘、第一個有內容的 Pass）因本輪修復優先而往後排；
  階段四～五仍未啟動。
- 發布前必做 A/B 對照已寫進長期記憶，往後每輪強制遵守。

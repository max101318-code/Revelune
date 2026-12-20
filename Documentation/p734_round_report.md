# p734 輪次報告（2026-12-20）

> 本輪主題：把 `zip-inventory.md` 的只讀盤點方法補進發布流程。
> 最終桌面包 `Revelune-20261220.zip` md5 `ce048c552f1ad58d0abbc1d17e9a6690`，187,938,819 B，7,339 entries。
> 授權：AGPL-3.0-only；作者 ezez.ez（Discord：`ezez.ez`），協助者 caomod2077。
>
> 補充（同日微調）：使用者其後更正作者歸屬。此微調只改署名文字，依使用者指示**不重跑整輪、
> 不重打桌面包**；桌面 zip 仍是 `ce048c55` 那一包，GitHub 原始碼已改成正確署名。
> 圖形 exe 在微調前已重建為 `4ffb152bcd5d1dae29846d52871e04a0`（66,844,097 B），
> 放在桌面；包內那支仍是上一包。這是刻意保留的現況，不是新的發布。

## 1. 從 `zip-inventory.md` 拿走什麼、不拿什麼

那份盤點對一個 2,234 份 Luraph 樣本的壓縮包做了「讀中央目錄、不解壓、不執行、不校驗 CRC」的統計。
真正能補強我們發布鏈的是**方法**，不是把語料搬進交付物：

- 拿走：條目總數／擴充分佈／體積／單檔最大值／路徑深度／加密旗標等中央目錄事實，
  並把它們從「報表數字」升級成「可攔截的閘門」。
- 不拿：2,234 份混淆樣本、2236 行完整清單與任何上游 `.lua`。該文件自己寫明
  「公開可得不等於有再散布授權」「只作內部測試語料，不進發布包」，所以本輪一個樣本都沒放進 zip。
- 順手記下但未改產品：該盤點指出 v15.x 有 230 份、首行橫幅不在第一行的有 136 份、
  v15.2 有 10 個 unlifted。這些是後續五階段升級的語料線索，本輪不碰 lift 路徑、不虛報深度。

## 2. 新工具：`tools/release_zip_audit.py`

純標準函式庫、**只讀 `ZipFile.infolist()`** 的發布包稽核器；不呼叫 `read()`、
不 `extractall()`、不 `testzip()`，因此不會執行或解開任何成員。測試用 monkeypatch
把 `read`／`extractall` 換成會拋錯的函式，證明工具真的只待在中央目錄。

硬閘項目：

- 單一根目錄 `Deobfuscator-Luraph-V15-master/`、無目錄條目、無加密條目、無重複名稱；
- 無絕對路徑、磁碟機前綴、反斜線或 `..` 跳脫；
- 無 `_zipcheck`／`__pycache__`／`obj`／`_build`／`_downloaded` 等暫存殘值；
- 無包中包、無外部語料痕跡（根層 `v14.x`／`v15.x` 資料夾、`more_sources/`、
  `broskie_` 前綴、`.lua.lua`、`MANIFEST.csv`、`luraph_2234_samples.zip`）；
- 總未壓縮 800 MB、單檔 100 MB、20,000 條目上限；
- 入口／清冊／新工具與測試／`Revelune-GUI-v*.exe` 必須都在包裡。

`tests/test_release_zip_audit.py` 25 案全綠，逐項把上述紅線打紅；另有一條負控制確認
自家 `sample/v14/v14.7/output/...` 不會被誤判成外部語料。`npm test` 的 Python 套件
14 → 15，README 與 `Documentation/自動化腳本說明.md` 同步。

## 3. 接進發布鏈的三個位置

- `build_zip.py`：SBOM 驗證後、覆蓋桌面之前直接跑；壞包在寫出前就停。
- `prepublish_audit.py`：第 4 項新增 `[4c]`，與既有 `[4b]` 的「每位元組都在清單裡」分開；
  體檢 log 會印出 `RELEASE_ZIP_AUDIT PASS` 與 11 個 checks。
- `verify_zip.py`：CHECK 與 PY_SUITES 都收錄新工具與測試；解包後再用**包裡那一份**稽核器
  回頭盤點同一包，證明工具與清冊真的出貨了。

## 4. 圖形 exe

照長期限義務跑 `p733_auto_exe.py`：重建 `Revelune-GUI-v1.1.exe` → bundle 進交付樹根 →
由 `make_sbom.py` 收錄後隨 zip 出貨。最終 exe md5 `3efb7b2cdda2cf1108c72d7a859aa8b9`，
66,843,979 B（AGPL 版把 `LICENSE`／`NOTICE` 也帶進內嵌核心，所以比前一版大）。
exe 源碼不進 GitHub（每次由 `build_exe.py` 從源重建）。

## 5. 授權：AGPL v3 與作者標示

依使用者要求，本專案由 MIT 改採 **GNU AGPL v3（SPDX：`AGPL-3.0-only`）**：
`LICENSE` 換成 GNU 官方全文（逐字未改），只在前面加專案版權與聯絡說明；
新增 `NOTICE` 明確要求「重散布、修改或透過網路提供本專案時，保留作者標示
`ezez.ez（Discord: ezez.ez）` 與授權原文，並依 AGPL v3 提供原始碼」。
使用者其後更正：`caomod2077` 是協助者，不是作者；已立即把 `LICENSE`／`NOTICE`／
README／`THIRD_PARTY_LICENSES.md`／`package.json` 的作者欄全數改為 `ezez.ez`，
並在 `caomod2077` 旁標明「協助者」。第三方 upstream 出處與 git clone 網址中的
`caomod2077` 是 facts，不是作者標示，刻意不改。
README 徽章、License 段、特別致謝，`THIRD_PARTY_LICENSES.md` 開頭，以及
`package.json` 的 `license` 欄都同步。選 AGPL 的理由照使用者的話寫進
`NOTICE` 與 README：反對把別人的努力藏在服務後面的黑箱機器人。

**第三方工具不被重新授權**：`decompiler-tools/` 內含 MIT／Apache／GPL／AGPL 及
「查無授權」的項目，各自保留原授權；`THIRD_PARTY_LICENSES.md` 已寫明本專案改採
AGPL v3 不等於自動改變那些工具的條款。README 的「開發緣起與故事／Story Behind
Revelune／特別致謝」三節完整保留，`ccjvwsod` 與 `育成` 未改名或刪除。

## 6. 門檻（全部通過）

- `npm test` rc=0：992 ok / 51 PASS / 0 not ok / 0 FAIL（40 套：26 Node + 15 Python）。
- `npm run regression` 10/10 PASS；luau-ast 解析閘門隨回歸 10 檔全過。
- 八項發布前體檢：lap1 / lap2 / lap3 / lap4 / lap5 皆 **8/8 通過**；
  放行記號第 5 圈綁最終包 md5 `ce048c552f1a`。
- `verify_zip.py` rc=0 `ZIP VERIFIED`。第一次撞到已知 `astclean.test.js` CPU budget
  抖動（`actual undefined expected 'budget'`），隔離重跑 136/136 全綠，再用全新解壓目錄
  `_zipcheck_p734_final3` 整圈重跑通過；AGPL 最終包再用 `_zipcheck_p734_final4`
  全新解壓通過；未把抖動當成產品缺陷放行。
- p180 MISMATCHES 0；p179 TOTAL 0；p318 hole 0；p550 rc=0（OURS 20 個既存字形，
  全在引文／正負對照夾具）；p614 八項數字與 README 一致（7,339 / 387.2 MB /
  185.7 MB / 187.9 MB）；p269 ADDED 1（`NOTICE`）／REMOVED 0／CHANGED 7
  （`LICENSE`／README／exe／SBOM／SHA256SUMS／THIRD_PARTY_LICENSES／package.json，
  相對前一個同日包）；雙側 shipproof `SAME=YES`。
- mtime 漂移：體檢後用 `p734_freeze_mtime_d.py` 把樹凍到放行包，再立即 install；
  桌面包與放行包 md5 逐位元相同。
- README 封存數字兩次修正：先從 p733 的 `7,336 / 185.6 MB` 改到 `7,338 / 185.7 MB`，
  AGPL 加 `NOTICE`／`LICENSE` 後再改到 `7,339 / 387.2 MB`；每次都整圈重發，
  沒有讓過期數字進交付物。

## 7. 強度與深度（如實）

- 強度：`146,241.2 / 146,239.8 = 1.0`，門檻 1.20 **未達**。
  本輪做的是發布鏈硬化、授權變更與只讀盤點工具，沒有動凍結語料、沒有調權重、
  沒有縮分母、沒有換語料；合成分數主要由凍結語料決定，因此如實報 1.0。
  帳本尾筆的 `zip_md5` 為 `ce048c552f1a`，與最終桌面包一致。
- 深度：17 軸 **Δ0**（`p734_depth_agpl.log` 的 `DELTA vs 2026-12-19` 全 0）。
  本輪沒有碰 Luraph／MoonVeil lift 路徑，`unproven_lift` 與
  `PARTIALLY_RESOLVED` 如實保留，沒有蓋 `FULLY_RESOLVED`。
  深度帳本尾筆同樣綁 `ce048c552f1a`。

## 8. 桌面與 GitHub

- 最終桌面包安裝到 OneDrive 重定向桌面與安裝副本；`sync_install --apply` 後 p180 0。
- 被取代的兩個同日包只移入 `bak/desktop_superseded_zips/`，未刪除任何 zip。
- GitHub `max101318-code/Revelune` main 推送完成：commit `67fe075`
  （`8250543..67fe075`），遠端 HEAD 複核一致。
  長期義務遵守：每次發布同步 GitHub ✓；README 故事與致謝未動 ✓；每次自動更新 exe ✓。
  AGPL v3 與作者／Discord 標示已進 `LICENSE`／`NOTICE`／README／package.json，
  第三方工具原授權不被覆蓋。

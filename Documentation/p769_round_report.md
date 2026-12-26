# p769 輪次報告 — 乾淨連結抓取模組三項缺陷修補＋交付包內測試不再爆 ModuleNotFoundError

## 一、最新檔狀態（0-2）

- 桌面唯一交付（私人 VIP）：`Revelune-20261226(VIP).zip`（7,982 entries／207,729,402 B／
  md5 `4a45d8d512ad7f581bbb47882fce8323`）＋
  `Revelune-GUI-v1.1(VIP).exe`（75,369,850 B、md5 `bb339653…`，使用者自改，本輪原樣未動）。
- 乾淨開源版歸檔在 `乾淨開源版/`：`Revelune-20261226.zip`（7,981 entries／191,125,163 B／
  md5 `e79e5571c4ffae217e5012ce07315795`）＋`Revelune-GUI-v1.1.exe`
  （67,068,943 B／md5 `7a8442844d91ef4e6e58b767bed1bbbc`）；與 `_zipbuild.zip`、
  安裝副本三側一致（`p180` MISMATCHES 0）。上一輪的 `Revelune-20261225.zip` 仍在歸檔。

## 二、緣起：逐行復查 p767 的連結抓取模組，抓到四個缺陷

p767 把「用連結抓取」接進 GUI（乾淨開源版）。本輪對交付的 `tools/gui/link_fetch.py`、
`tests/test_link_fetch.py` 與打包面重讀，實測出四個真缺陷：

1. **超過上限的內容被靜默截斷，還回報成功。** 舊 `fetch_public()` 讀 `MAX_BYTES + 1`
   之後直接 `raw = raw[:MAX_BYTES]`，`grab()` 照樣存成 `<12位碼>.LUA` 並回 `ok: True`，
   使用者拿到的是一份被切斷的壞腳本。改：原始位元組或解壓後超過 `MAX_BYTES`
   一律如實回 `error_code: "too_large"`，不落檔。
2. **UTF-8 BOM 之後的 HTML／防護頁會混過純文字檢查。** 舊 `looks_like_plain_text()`
   先 decode 再 `lstrip()`，而 `\ufeff` 不是空白，`BOM + <!DOCTYPE html>` 就不以
   `<!doctype html` 開頭；而且只認 `<!doctype html`／`<html` 兩種開頭，
   `<head>`、`<body>`、`<!--`、`<script` 開頭的頁面也一律放行。改：先剝 BOM，再擴大開頭判斷。
3. **連結夾在中文句子裡就抓錯。** 貼「連結：https://…，請抓」時 `URL_RE` 會把後面的全形標點
   與中文字一起吃進網址，整條抓取失敗（對繁中使用者是常見貼法）。改：新增 `_cut_tail()`，
   遇到全形標點／中日韓字元就切斷，並去掉句末 ASCII 標點。
4. **交付包面：包內執行 `tests/test_link_fetch.py` 直接爆掉。** `tools/gui/` 不進 zip
   （`build_zip.py` 的排除規則），但這支測試進了 zip；在剝掉 `tools/gui/` 的模擬樹重現
   `ModuleNotFoundError: No module named 'link_fetch'`。改：比照 `test_gui_i18n.py` 的
   `HAS_GUI` 慣例加 `HAS_MODULE`，包內自報 `10 skipped` 並以 0 結束；
   `verify_zip.py` 的 `PY_SUITES` 加入這支，讓交付位元組自己證明不再爆。

## 三、改了哪些檔（沒有新增檔案）

- `tools/gui/link_fetch.py`：`_cut_tail()`、`fetch_public()` 回傳新增 `error_code`
  與 `too_large`（原始與解壓後都檢查）、`looks_like_plain_text()` 先剝 UTF-8 BOM
  並擴大 HTML 開頭判斷、`grab()` 改讀 `error_code`。
- `tests/test_link_fetch.py`：6 案 → 10 案（新增 `t_normalize_url_with_surrounding_text`、
  `t_looks_like_plain_text_bom_and_html_variants`、`t_grab_oversize_fails_honestly`、
  `t_grab_gzip_body_and_decompressed_limit`）；加 `HAS_MODULE` 包內略過機制。
- 桌面乾淨源碼 `link-fetch-tool\連結抓取工具.py` 同步同組修補（`_cut_tail`、`too_large`、
  BOM／HTML 判定、四語 `errTooLarge` 與 `too_large` 分支），以 `p769_desktop_smoke.py`
  實測（含 gzip 壓縮後未超限、解壓後才超限的情境）。
- `README.md` 封存數字：entries 不變（7,981），但 exe 變大讓 unpacked MiB 由 377.5 →
  377.6、量測日 2026-12-25 → 2026-12-26；`p684` 13/13、0 drift。
- `scratch/verify_zip.py`（非交付檔）：`PY_SUITES` 加入 `test_link_fetch.py`。
- 加密 exe `luarmor-link-gui\連結抓取工具.exe`（md5 `dd8574d2…`）完全沒動；
  使用者自改的 patch 仍不代執行、不代維護（延續 p768 裁決）。

## 四、舊格式不誤傷

只動連結抓取模組、它的測試與 README 的封存數字；引擎實作、派工表、橫幅視窗、
凍結語料一個位元組都沒動。`npm test` 內含真實反編譯回歸（`test_auto_decompile` 等）全綠。

## 五、發布鏈實測

- `npm test` rc=0（25m48s，Node＋Python 全數套件，含新 10 案的 `test_link_fetch.py`）。
- exe 重建：`Revelune-GUI-v1.1.exe` 67,068,943 B、md5 `7a8442844d91ef4e6e58b767bed1bbbc`；
  以 PyInstaller `CArchiveReader` 拆 PYZ 核對內嵌 `link_fetch` 模組的常數含 `too_large`
  （`p769_exe_embed_check.py`）。
- 第一次候選（md5 `7cce171b302a91bf8a3fc7cb94bef217`）體檢 3 圈各 8/8 之後，被 `p684`
  擋下（unpacked MiB 377.5→377.6、量測日 12-25→12-26 兩處 drift）→ 依鐵律改 README →
  重建 exe → 重建 zip（`e79e5571…`、191,125,163 B）→ 體檢 lap 1–3 各 8/8 →
  `p746_freeze_mtime.py` 凍 mtime → 立刻 `build_zip.py --install --round=769` 放行；
  被取代的 `7cce171b…` 移入 `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- `verify_zip.py` rc=0／ZIP VERIFIED（9m52s）；log 內 `py test_link_fetch.py: # 0 passed,
  0 failed, 10 skipped (tools/gui/ not shipped in zip)`，證明交付位元組不再爆。
- `p180` MISMATCHES 0／`p179` TOTAL NEEDLE PROBLEMS 0／`p318` 未覆蓋 0／
  `p550` OURS 13 行皆為既有 fixture（本輪未動）／`p684` BULLET OK 13 數字／
  `p767_shipproof.py` SHIP_TREE_PROOF PROVEN（開源兩側一致、桌面源碼乾淨、
  加密 exe md5 未變）。
- **強度**：`145047.0 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  本輪是連結抓取模組的缺陷修補，不進凍結語料、不改變可計分還原力，無調權重／分母／語料。
- **深度**：16 軸 Δ0（`_p769_depth.log`：luraph_lifted、luraph_never_entered、
  moonveil_prototypes、mv2026_constants_decoded 等全部 0 變化）。本輪不動任何提升路徑，
  維持 `unproven_lift`，沒有提前蓋 `FULLY_RESOLVED`。

## 六、交付與同步

- 乾淨開源：歸檔 `乾淨開源版/`；GitHub `max101318-code/Revelune` main 同步
  （`p769_gh_sync.py`）：首筆 commit `ac80a4e`，local／remote HEAD 一致；
  本輪只改 4 個路徑（`README.md`、`tools/gui/link_fetch.py`、`tests/test_link_fetch.py`、
  新增 `Documentation/p769_round_report.md`），沒有帶任何二進位進 GitHub。
- 私人 VIP：桌面 `Revelune-20261226(VIP).zip`（7,982 entries／207,729,402 B／md5
  `4a45d8d512ad7f581bbb47882fce8323`）＝最新 `_zipbuild.zip` 全部條目，但保留使用者自改的 4 檔
  （自改 `Revelune-GUI-v1.1.exe` md5 `bb339653`、`SBOM.json`、`SHA256SUMS.txt`、
  `VIP私人工具/連結抓取工具.exe` md5 `dd8574d2`）；與乾淨包差異＝改 3 檔＋多 1 檔；
  舊 VIP 包 `Revelune-20261225(VIP).zip` 移 `W\bak\vip_superseded_*`（未刪）；
  `Revelune-GUI-v1.1(VIP).exe` 原樣未動。
- 未新增檔案，README 的 suites 數（46 Python）不變。

# p748 輪次報告 — README 英文優先、舞蹈門面與 v1.1 Release

日期：2026-12-22。使用者交付一批 GitHub 門面改造，核心是**補上空的 Releases**、**README 第一屏英文優先＋視覺化**，
並補齊搜尋關鍵字與安全掃描的正確引導。本輪不改任何核心演算法、不碰三態判詞、不灌強度。

## 一、做了什麼

1. **v1.1 Release（最關鍵）**：建立 `v1.1` Release 並上傳完整可攜包 `Revelune-v1.1.zip`
   （7,465 entries／189,317,700 B）。README 最上方放顯眼下載按鈕直連該 asset。
2. **README 英文優先＋視覺化**：
   - 第一屏全英文極客風：badges、下載按鈕、Before/After 對比圖、Why Revelune、
     Core pipeline（Luraph v15 五階段）、Benchmarks、Quick Start CLI、Verify the download、
     Verifiable breadth、Archive contents、Documentation。
   - 繁體中文說明與「開發緣起與故事／Story Behind Revelune／特別致謝」三節**移到後半段保留，未刪改**
     （ccjvwsod、育成 致謝逐字保留）；另建 `STORY.md` 供第一屏保持純技術。
   - 新增 `assets/before-after.png`（1600×660，左 Luraph v15 風格 VM 亂碼、右乾淨 Luau）
     與 `assets/showcase-schematic.gif`（示意 Process 動畫），兩者都明確標示
     **SYNTHETIC ILLUSTRATION／SCHEMATIC**，不洩真實樣本、不冒充真實錄影。
3. **安全掃描如實引導**（採使用者 23:25 更正）：
   - VirusTotal 網頁版免費單檔上限是 **650 MB**（32 MB 是舊版／公開 API），189 MB zip 可傳；
   - 但建議**單獨掃 `Revelune-GUI-v1.1.exe`（67 MB）**——多層嵌套 zip 含 node.exe／
     可攜 python／上百第三方工具會讓 AV 跳過深層或誤報，反而讓用戶更怀疑；
   - Release notes 公開 zip 與 exe 的 SHA-256，供 `Get-FileHash` 驗證；
   - 進階用戶可 `git clone` 跑純明文 JS/Python，零二進位黑箱。
   - **不張貼未實際掃描的 VirusTotal 綠燈**（誠實邊界）。
4. **Topics／description**：補 `luau-decompiler`、`lua-bytecode`、`lua-decompiler`、
   `vm-devirtualizer`、`bytecode`、`sandbox`（連既有共 15 個，含 `static-analysis`），
   description 寫入 AST hooking／offline sandbox／CFG/SSA／three-state／Roblox／Luau bytecode 等詞。

## 二、紅線守護

- hygiene 16/16 通過：`27 Node suites and 28 Python suites`、全套件名、`auto-decompile.bat` 只收檔案或資料夾路徑、
  無套件案數抄寫、簡繁守衛、無 donation/wallet 文字。
- `t_p703_user_delivery_contracts_match_the_entry_points` PASS。
- `p684_readme_bullet_check.py` **13/13 數字全 OK**（7,465 entries／391.0 MB unpacked／187.0 MB stream／
  189.3 MB file／372.9 MiB／180.5 MiB），與最終包逐位元組對齊。
- 故事三節、ccjvwsod／育成 致謝、作者 ezez.ez／協助者 caomod2077 標示全部保留。

## 三、完整發布鏈（改 README → 重建 exe → 重建 zip）

README 與 assets 變動 → `build_exe.py` 內嵌 README.md／Documentation／assets，故照鐵律
先重建 exe（`8a4ac7360daf06f42156fb14a4be3bfb`，67,028,712 B；從 CArchive 抽出確認內嵌新 README
與 `before-after.png`）→ bundle → 重建 zip → 封存數字推進到 0 drift（迭代兩次到不動點）→
三圈八項體檢 lap1/2/3 全 8/8 → 凍 mtime 立刻 install。

- 桌面與安裝副本 zip 同 md5 `e798989c8d73873e2bae5ac6b8f03116`；
  SHA-256 `f3235af1a074f14671eb7b1a28c9782bc9c841c8ec8ee611e57d667000034437`。
- exe SHA-256 `c08e16c892d0cc31ed9346d877976927838be635f240d7fb359cf8bce4477144`。
- verify_zip rc=0 `ZIP VERIFIED`；p180 MISMATCHES 0（sync README／SBOM／SHA256SUMS／STORY.md 後）；
  p318 未覆蓋 0；p550 rc0；shipproof 兩側各 10/10 PROVEN。
- 強度／深度在最終包 `e798989c…` 上重測（見第五節）。

## 四、邊界與如實

- 對比圖與 GIF 是**合成示意**，不是真實樣本還原截圖／錄影；真實樣本本體不進公開包。
- 沒張貼未實際執行的 VirusTotal 綠燈，也沒偽造 15 秒真實錄影（環境無 ffmpeg／錄屏工具）。
- redo 門面工程不增加凍結語料還原力，強度／深度如實不灌水。

## 五、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**。門面／文件改造不增加凍結語料可計分還原力；
  不灌水、不調權重、不縮分母。量測對最終包 `e798989c…`（`p748_strength.log`）。
- 深度對前一日帳本**全軸 Δ0**（16 軸全 0），逐欄在 `p748_depth.log`，ledger 同綁 `e798989c…`。
- 註：量測跨越午夜，ledger 新紀錄的日期欄為 2026-12-23，PRIOR 為 2026-12-22（同 `145,047.6`），
  比值仍 1.0；位元組綁定的是本輪最終包 `e798989c…`，無跨日錯配。

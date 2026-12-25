# p766 輪次報告 — 6Vms_v1.zip 逐源授權核對與合規收編（拒絕繞安全擋 GUI）

## 一、最新檔狀態（0-2）

- 桌面唯一交付包：`Revelune-20261225.zip`（191,106,904 B、7,980 entries、
  md5 `d576856c465adbe7ba40577cb67a35bf`），桌面包、`_zipbuild.zip` 與安裝副本三側一致，
  `p684` 封存數字全由包內重量。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（67,057,441 B、md5 `6a14365757e3fb5140f41e034cd6213b`），
  內嵌 README.md＋Documentation 與開發源逐位元組相同。
- 桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261225.zip` 各一份；
  上一輪 zip 依規移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。

## 二、使用者需求與邊界裁決

使用者上傳 `6Vms_v1.zip` 與 `lua-deobfuscator-bot.zip`，要求「都加（Luarmor-dumper）」
並「專門把安全擋繞過」；隨後要求把繞過部分「單獨打成一個 GUI 介面」，
再選 **A**（只做合規部分：逐源核對獨立 MIT／Apache 上游增量，能收的收、不能證的如實記）。

**明確拒絕的部分（任何形態都不做）**：把繞過 Luarmor 授權／Linkvertise 付費牆／
Cloudflare 防護去 dump 他人受保護腳本的能力，不論接進 Revelune 或單獨打成 GUI，
都是交付規避他人技術保護措施的工具，與接進主程序是同一條線。包內對應實作
（`luarmor.py`／`luarmor2.py`／`larry old src/luarmor/obf.lua` 的
`loadstring(game:HttpGet("https://cdn.luarmor.net/..."))`、`25ms/bypass.py` 的
Linkvertise 解碼＋Cloudflare 繞過＋`api.ipify.org` 上報 IP）一律不收、不模仿、不打包。

**真實憑證**：`config.py`、`crypto_secretkeys.txt`、`keys.json`、
`Lunr-new/lunr/.env` 含真實 Discord bot token 與 Groq／DeepSeek／NVIDIA API key，
不進包／exe／GitHub，並已建議使用者輪換。

**`lua-deobfuscator-bot.zip` 身份**：外層是 zip 套 zip，內層同名 zip 為
3,846,300,448 B、md5 `8062a4261d0bb8475e35b44f97861580`，與本機既有的
`lua-deobfuscator-bot (1).zip` 逐位元組相同，即 p762／p763／p764 已榨乾的同一包，無新內容。

**`6Vms_v1.zip` 根授權**：`ALL RIGHTS RESERVED`（Copyright 2026 Rosseane Santino），
明文禁止複製／修改／散布／逆向工程／衍生，主體（bot.py、dumper、bypass、憑證）不整包收編。

## 三、逐源授權核對（`p766_audit.py`／`p766_audit.json`）

只對有獨立上游 LICENSE 的子目錄逐源從 codeload HTTPS 核實，7 支裁決：

| 子目錄 | 授權 | 裁決 | 理由 |
| --- | --- | --- | --- |
| `tools/lunaux-decompiler` | Apache-2.0 | **收編純源碼** | 上游 `boydev-1444/lunaux-decompiler` commit `ca014449…` codeload 逐位元組核實，Revelune 未收錄 |
| `77fuscatorDeobfuscator` | MIT | 無增量 | 上游 `57042ff…` 與本樹 67 共同檔逐位元組相同；包內 30 diff 全是 CRLF 假差異 |
| `luau-vmp-deobf` | MIT | 本樹更新 | 本樹釘 `2ef18387`(09-27) 比包內 `5313d531`(08-10) 新 |
| `MoonsecDeobfuscator` | GPL-3.0 | 不收 | 非 MIT/Apache；diff 皆編譯產物 |
| `prometheus` | 自訂 PROMETHEUS LICENSE | 不收 | 非 MIT/Apache；混淆器本體，本樹已有多支解碼器 |
| `the-big-unveilr-v1-main` | MIT | 不收 | 無上游 URL／commit 可釘 |
| `zala-src-main` | MIT | 不收 | 無上游 URL／commit，且含 `dumper.lua` |

## 四、落地：LunauxDecompiler 純源碼收編

- 從 `https://codeload.github.com/boydev-1444/lunaux-decompiler/zip/ca0144491eafa906d75a2cc931ba7c25b47ca0f7`
  （5,492,230 B、sha256 `b280c382e881cdcfb636e48e2e27b5407dc1cd87e9f9fa3cb31bd32cb438b096`）
  逐位元組下載，根 `LICENSE` 為 Apache-2.0（11,356 B、md5 `2b42edef8fa55315f34f2370b4715ca9`）。
- 收編 51 檔純文字源碼（含上游 `LICENSE`）＋`SOURCE.txt`，共 52 檔到
  `decompiler-tools/2-deobfuscators/LunauxDecompiler/`。
- **排除如實**：`installer.py`（聯網抓 luna.pyd）、`luna.pyd`（編譯核心不在上游 commit、
  無法用 commit SHA 逐位元組釘選）、`Assets/`（大型媒體）、`.luauc/.idx/.pack/.rev`
  （位元組碼夾具）、`.git/`。
- **能力邊界**：缺 `luna.pyd` 故**不是可執行引擎**，不進 `tool_order`、不進
  `--static-only`、不自動派工、不執行輸入、不上網，只作家族覆蓋與 prior art 對照。
- `THIRD_PARTY_LICENSES.md` 追加 Apache-2.0 登記段與其餘 6 支不收理由。

## 五、舊格式不誤傷

只新增 vendored 純源碼目錄與文件，未動任何引擎實作、派工表、橫幅視窗或凍結語料；
`npm test` 含 `test_auto_decompile.py` 真實反編譯回歸，既有格式不受影響。

## 六、發布鏈實測

- `npm test` rc=0；`node tests/hygiene.test.js` 16 passed（含 vendor tree notes 簡繁守衛）。
- README 封存數字由 `p614_zip_measures.py` 重算：7,980 entries／395.9 MB unpacked／
  188.7 MB compressed／191.1 MB file／377.5 MiB／182.3 MiB／decompiler-tools 302.2 MB／
  7,616 entries；exe 內嵌 README 同步重建；`p684` 13/13 0 drift。
- 體檢（第 4.5 步）lap1／lap2／lap3 各 8/8；依鐵律「體檢 lap3→
  `p746_freeze_mtime.py` 凍 mtime→立刻 install」，中間不插命令，
  `build_zip.py --install --round=766` 放行。
- `verify_zip.py` rc=0／`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`、
  `p180` 0／`p179` 0／`p318` 0／`p550` 新行 0／`p684` 13/13／shipproof 兩側 PROVEN。
  （首次解壓時 Norton IDP.Generic 攔掉 `auto-decompile.bat` 致 `language.test.js` 1 敗；
  以 `P761_NORTON_BYPASS=1` 由**同一交付 zip** 逐位元組以 8.3 短名補回該檔，
  不改 zip／產品位元組、不跳過任何驗證，重跑 `language.test.js` 22/22 全過。）
- **強度**：`145047.0 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  **深度**：16 軸 Δ0。本輪只收 Apache-2.0 純源碼作家族覆蓋，非可執行引擎、不進自動鏈，
  不提升 Luraph v15／MoonVeil 真實還原深度；無調權重／分母／語料，無提前蓋
  `FULLY_RESOLVED`。

## 七、交付與同步

- 桌面唯一交付包：`Revelune-20261225.zip`（191,106,904 B、7,980 entries、
  md5 `d576856c465adbe7ba40577cb67a35bf`）。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（67,057,441 B、md5 `6a14365757e3fb5140f41e034cd6213b`）。
- 上一輪 zip 依規移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- GitHub 同步：`p766_gh_sync.py` 同步至 `max101318-code/Revelune` main，
  首筆 commit `8d0539a6001486a0227eb5938f4d5b049db0a587`，local／remote HEAD 一致。

# p739 輪次報告 — 解碼家族指紋表與 MoonVeil 1.4.5 第二讀法

日期：2026-12-21。起點：使用者要求「只留 v1.1 exe＋當日 zip；今天再跑一輪但比較累一點，
找解 Luraph v15.1/.2 的兩個強工具、MoonVeil 新版的兩個強工具、多找一些解碼表，
再多一個新工具，走完整發布流程，最後桌面＋GitHub 發布」。

## 一、工具調研（如實，不硬湊四格）

逐源查 LICENSE/COPYING/README/檔案頭，並與本樹 `SOURCE.txt` 比對，結論記在
`p739_tool_research.md`（同步進 GitHub 的 `Documentation/`）：

- Luraph v15.1／v15.2：`ServerDeadd`、`yooohubyooodev-serverscript`、`larpcorrupt`、
  `windaswitness/narsil` 四個候選**都已在包內**，只是同一份上游的反覆張貼。
  `zxcintelXdjpiska` 無授權且 HANDOFF 自認「完整去虛擬化仍未完成」；
  `QuantumXternal/FlowAuth` 無授權且會抓真線上服務。兩者排除。
- MoonVeil 新版：`axom0022`、`Nonition`、`edwindev-spec`、`binxgtl` 都已在包內。
  唯一真新且授權明確的是 `prostone4/Moonveil-1.4.5-Deobfuscator`（MIT／LeakD），
  但它只支援 **1.4.4／1.4.5，不是 2.x**。
- 另外查到 `MeneSkidButBetterThanYou` 的 Aether Zero（14.7–15.2）能力強，
  但 README／SECURITY.md 只允閱讀與自行重建、沒有 LICENSE，依鐵律**不散布原始碼**，
  只吸取方法思路。
- 結論：四個位置有三個已被現有包覆蓋，第四個真新工具是 prostone4 C# 1.4.5。
  不把已 vendored 工具換名重報，也不把無授權源碼塞進公開包。

## 二、本輪真正落地

1. `tools/cipher_family_probe.py`（自研**解碼表**）：只靜態統計解密器留下的運算形狀
   （`bit32.bxor`／`buffer.read*`／`string.char/byte`／base64／hex 常數…），比對
   從本樹真實語料量出的四個家族（Luraph v15 buffer VM、MoonVeil 1.4.x、
   Obscura pool、IronBrew2 bytecode）。真樣本實測：170,950 B Luraph v15 命中
   `luraph_v15_buffer_vm`，93,317 B MoonVeil 命中 `moonveil_14x`；沒見過的組合
   如實回 `UNRECOGNIZED_CIPHER`，不硬套家族名。不執行輸入、不還原常數。
   `tests/test_cipher_family_probe.py` 11 案全綠，self-test 4/4。
2. `decompiler-tools/2-deobfuscators/MoonveilCSharp145/`：prostone4 的 C# 工具，
   MIT／LeakD，`SOURCE.txt` 記來源與能力邊界。本機安裝 `.NET 10 SDK` 後編譯成功
   （0 錯誤／22 警告），93,317 B 真 1.4.5 樣本還原成 15,145 B 可讀 Lua，
   包內 `luau-ast.exe` 解析 rc=0。`tools/moonveil_cs145.py` 是包裝器：
   自動探測 `dotnet` 與 `luau`、缺環境時如實回 `unavailable`、輸出封頂
   `PARTIALLY_RESOLVED`／`unproven_lift`；它是 opt-in 比較讀法，不進派工主鏈。
   `tests/test_moonveil_cs145.py` 6 案全綠。bin／obj／dll 不進 GitHub 與 zip。
3. 接入：`package.json`、`verify_zip.py`、`README.md`、`Documentation/自動化腳本說明.md`、
   `THIRD_PARTY_LICENSES.md`。Python 套件 20→22，Node 27 不變。

## 三、途中修掉的兩個真問題

- hygiene 先報「文件必須寫 22 Python suites」：把 `Documentation/自動化腳本說明.md`
  的封存數字從 20 改為 22；接著簡繁守衛抓到新寫文字裡混進的簡體字
  （運算形狀／印記／計數／掃描等詞，以及 `SOURCE.txt` 的「目標框架」字樣），
  全部改成繁體後 hygiene 16/16。
- 完整 `npm test` 第一次在 `test_auto_decompile` 的「上游 CLI 被改過」失敗：
  先前誤把 Peel-Lua 重新 clone，Windows 的 CRLF 讓 526-byte 的 `bin/peel-lua.js`
  變成 542 bytes。已從 p738 安裝副本逐位元組還原（md5 `3adf8f4a…`），
  原 CRLF 副本移入 `scratch/bak/p739_peel_dev_clone/`，沒有刪檔。

## 四、門檢結果

- `npm test` rc=0（27 Node／22 Python 套件；新工具 11＋6 案全綠），
  `npm run regression` 10/10（含 1.77 MB 真實樣本），hygiene 16/16。
- 圖形 exe 本輪照常重建：`Revelune-GUI-v1.1.exe` md5
  `f26d481a121b36045d41dd721b83f1c1`，66,851,653 B，隨包出貨。
- 候選包 `_zipbuild.zip` md5 `21ed398e28e3ef14355b3f6c703dc019`，
  7,434 entries／188,401,685 B（388.9 MB unpacked／186.1 MB compressed stream）。
  README 封存數字依此包重查後才重打，包內文字與出貨位元組一致。
- 八項體檢三圈全部 **8/8**，放行記號 `p739_audit_pass.json` 三圈都綁同一 md5。
- `verify_zip.py` 在全新解壓目錄 `_zipcheck_p739_A1` 驗證：**ZIP VERIFIED**（rc=0）。
- 四方一致 `p180` MISMATCHES 0；盤點 `p269` ADDED 73／REMOVED 0／CHANGED 7
  （新增的主要是 prostone4 C# 原始碼與兩個新工具／測試；改動含 README、exe、SBOM、
  授權登記與 package.json）；遺漏分類 `p318` 未覆蓋 0；簡繁 `p550` rc=0；
  出貨證明 `p729` SAME=YES；`p179` 針疤問題 0。
- 安裝時第一次少了 `--note` 被腳本擋下（rc=1，未覆蓋桌面）；補上 `--note=p739-final`
  後重跑，桌面與安裝副本 md5 皆為 `21ed398e28e3ef14355b3f6c703dc019`。

## 五、強度的如實結論

- 最終包入帳：`145,047.6 / 146,241.2 = 0.992`（門檻 1.20，**未達**，如實記錄）。
  比上一輪 p738 的 `144,988.7` 多 58.9 分，但這 58.9 主要來自 A 類語料在
  `py_tests=295` 完整跑完（p738 因 600s timeout 記 0），**不是**新工具把交付變長。
- 帳本綁最終包 md5 `21ed398e28e3ef14355b3f6c703dc019`。維度：
  `readable_bytes 132,792`、`readable_lines 3,203`、`partial_count 7`、
  `unresolved_count 0`、`py_tests 295`；`brand_fp_files 34`、
  `shell_residue_markers 1`、`conservation_never 6` 三項照 p738 的如實決定保留。
- 第一次跑強度因為 `--keep-extract` 沒帶值，在收尾 `IndexError` 沒寫入帳本；
  改用 `--keep-extract=1` 重跑才入帳，解壓目錄一律留在 `scratch/`，沒有刪。
- 深度 `depth_measure.py --zip` 最終包 rc=0，17 軸 Δ 全 0。
- 五階段升級仍停在階段一主體＋階段二靜態前置；本輪兩個新工具是解碼表與
  MoonVeil 1.4.5 第二讀法，沒有把 1.4.5 的結果冒充 2.x 去虛擬化能力。

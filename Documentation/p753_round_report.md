# p753 輪次報告 — 新增偏求值去虛擬化器 goldzik_luraph_deob（opt-in，合成夾具全鏈實證）

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261223.zip`，md5 `e02ef67c5c8be00af37f2c44941bc539`、
  7,831 entries、190,794,031 B（395,034,620 B unpacked／188,394,007 B compressed stream）。
- 上一輪桌面包 `42e929049016df476540008508d53a7e`（7,484 entries、189,370,503 B）已依規.move
  移進 `W\bak\desktop_superseded_zips\Revelune-20261223-7484entries-p753_goldzik_luraph_pe_vendored.zip`，
  未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `da3e1bccf4262f3e93b0e0c3df3b4967`、67,042,180 B；
  以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源逐位元組相同（md5 `fe61fa823295ce3220789c8302ff4f7f`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261223.zip` 各一份。

## 二、頭號題目：把一支專案裡原本沒有、且真正能 work 的 Luraph 去虛擬化器落地

上一輪 p752 已把 `shortcut.test.js`／`make-shortcut.ps1 -Refresh` 浮動失敗修到乾淨，
沒有遺留點名缺陷。本輪依第 1 步窮盡順序，從公開來源選中
`goldzik1/luraph-deobfuscator` v0.1.0：

- **授權與釘選**：MIT（Copyright (c) 2026 goldzik1），HEAD commit
  `0aba9f728d4f8022806da78bbf2fd5378b7d5880`（2026-12-23T12:34:31Z），
  僅從 `codeload.github.com` HTTPS 下載 zip（1,367,919 B，sha256
  `6ae93fe573fa4294f270d7afa382e26f74493cd103d5fa2dad9c330d5c7f4944`）。
  344 個 regular files、3,775,229 B 逐位元組 vendored 於
  `decompiler-tools/2-deobfuscators/GoldzikLuraphDeobfuscator/`（344/344 md5 相符，
  `p753_vendor_verify.log`），MIT LICENSE 1,065 B（md5 `8441e941969f67ef2953c40059325bd7`）
  逐位元組保留，`SOURCE.txt` 記出處／commit／sha256／「上游零改動」宣告，並登錄進
  `THIRD_PARTY_LICENSES.md`。零第三方執行期依賴（純 JavaScript，Node.js >= 20）。
- **方法與安全定位**：偏求值（partial evaluation，第一 Futamura 投影）去虛擬化
  Luraph v14.0–v15.2。因為 `lib/vm/bootstrap.js` 會在它自己實作的隔離 JavaScript
  mock host 內**執行**受保護腳本的啟動階段以取得解密金鑰，故比照 `goofy` 先例：
  不進 `auto-decompile.py` 自動工具清單、`detect` 留空、不進任何 `tool_order` 棒次列、
  不在 `--static-only`，只能手動 `--order goldzik_luraph_deob,...` 點名，且只用在自己
  有權執行的檔案上。`engines.json` 第 38 條 `enabled: false`／`detect: []`；
  `auto-decompile.py::discover_tools()` 標 `unproven_lift=True`。
- **本樹 work gate（只用合成夾具，不碰真實／不明樣本）**：
  - 上游 `node test/run.js` 46/46 測試檔通過（`p753_upstream_test.log`）。
  - 以 `test/vmgen` 現場生成的合成 Luraph v15 夾具（24,526 B，帶
    `REVELUNE-SYNTHETIC-DEOBF-FIXTURE` 標記）走 `deob.js` CLI 還原出完整可讀 Lua
    （`add`／`fib`／表／迴圈／`setmetatable`／字串常數，過 `luau-ast` 語法閘）。
  - 外層 `tools/goldzik_luraph_deob.py` 永不帶上游 `--verify`、加 `PARTIALLY_RESOLVED`
    頭、以 latin1 原樣保留位元組、拒空／同路徑／非 Luraph 輸入；實測正例 484 B 主體
    （含頭 740 B），四項 fail-closed 負例全數不交檔。
  - 新增 `tests/test_goldzik_luraph_deob.py` 22/22 通過，並接進 `package.json` 的
    `npm test` 鏈；README 與 `Documentation/自動化腳本說明.md` 套件數 32→33 同步更新。

## 三、三方互審與流程樹（第 4.4 步）

- `js-reverse-hunt` selftest 35/35 通過。
- `scan_patterns.cjs --min=med` 掃適配層命中 6 筆（`==`／`!=` 在 Python 的正常比較，
  皆為 JS 規則套在 Python 上的誤報）、掃上游 `deob.js` 命中 1 筆 `.then()` 鏈
  （該處有雙參數錯誤處理，非缺陷）；命中只作切入順序不作判決。
- 流程樹 `p753_flowtree.md` 16 節點／21 邊／0 錯 0 提醒（`flow_tree.cjs --strict`）。
- 拆衛審計 `p753_neuter_audit.py`：逐條拿掉「同路徑拒寫」「不帶 `--verify`」「部分還原頭」
  三道防護，對應測試各轉紅（21 passed／1 failed），還原後 22/22 綠且原檔 md5
  `98c67b9e9f9905181e2cf606640aa02f` 逐位元組相同，3/3 GUARDS PROVEN。

## 四、完整閘門證據

- `npm test` rc=0（1,125 `^ok`／0 `^not ok`，27 Node＋33 Python suites，`p753_npmtest.log`）。
  期間修好兩處「新增套件／工具要進精確清單」的既有閘門：`tests/hygiene.test.js`
  要求的 `package.json` 與雙文件套件數、`tests/test_auto_decompile.py` 的
  `unproven_lift` 手動清單（新增工具是刻意決策，不是意外）。
- 體檢（第 4.5 步）三圈全過：`p753_prepublish_audit_run1/2/3.log` 各 8/8，圈間以
  `p746_freeze_mtime.py` 凍 mtime；`p753_audit_pass.json` 第 3 圈 md5
  `e02ef67c5c8b` 與發布位元組相同。
- `p684_readme_bullet_check.py` 對最終包 13/13 數字全由同包重量出來、0 drift
  （一次收斂）；`p614_zip_measures.py` 覆核一致。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`shortcut.test.js: 11 tests passed`、
  `RELEASE_ZIP_AUDIT PASS`（`p753_verify2.log`）。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／zip-only 0
  （local 10,176／zip 7,831）、`p550` rc0 OURS 20 glyphs／4 files／13 行、新行 0、
  `p614_report_zh.py` 對本輪所有新增／修改文件 0 hit。
- 雙側 shipproof：`p730_shipproof.py`（zero_vm_extract）與 `p753_shipproof.py`
  （goldzik_luraph_deob 合成夾具）在安裝副本與 zip 解壓樹皆 `SAME=YES`／`PROVEN`。

## 五、今日強度倍率（第 0.5 步，如實）

**今日強度 = 145,047.8／昨日 = 145,047.6 → 倍率 1.0（門檻 1.20）→ 未達標**
（`p753_strength.log`）。

- 本輪新增工具是 opt-in、不進凍結 10 列語料路由，故 `readable_bytes` 仍為 132,792 B，
  複合值僅因 Python 套件數 +1 微升 0.2。要達 1.20 仍須在凍結語料上實質多解約
  26,558 B 可讀輸出，卡點依舊是 ZERO v2.21／IronBrew2 的 VM 指令集提升（p724/p726）。
- 依連續未達標義務，本輪「自己動手改」的是把一台真正能去虛擬化 Luraph v14–v15.2
  的偏求值引擎落地、跑到能用並留下改前／改後合成夾具證據；未調權重、未縮分母、
  未動凍結 `strength_corpus`、未換容易檔、未提前蓋 `FULLY_RESOLVED`。

## 六、今日深度推進（第 5 步補充 G，如實）

- `p753_depth.log`／`depth_ledger.json`：16 項 totals 計數全 Δ0，
  `luraph_lifted 867`、`luraph_never_entered 6`、`luraph_delivered_bytes 804136`、
  `moonveil_delivered_bytes 37275`、`mv2026_delivered_bytes 49532`。
- 誠實：本輪新工具刻意 opt-in、未在真實 Luraph 樣本上執行（避免在上游 mock host 內跑
  不明輸入），上游公開對打（`9eccab05` 10,770 行／25 gaps／242 s → 2,759 行／3 gaps／9.8 s）
  僅作 prior art 引用，不作本樹交付主張；`unproven_lift` 標記與 `PARTIALLY_RESOLVED`
  封頂原樣保留，不蓋 `FULLY_RESOLVED`。

## 七、邊界與如實（誠實負面／已知限制）

- 本工具會在隔離 JS mock host 內執行輸入，不是純靜態還原器；只可手動點名，
  只用在自己有權執行的檔案上，適配層永不帶 `--verify`。
- `luau_lifted_bytes` 只量交付檔大小不數可讀內容的已知量測缺陷維持原樣，不放寬也不調權重。
- ZERO v2.21 的 92-opcode VM 解釋器本體（`33,777 B`，md5 `23f3957a…`）已可靜態抽出，
  逐 opcode 翻譯成控制流仍是獨立且更大的工程，本輪未動；凍結 ZERO 殼的
  `folded`／`vmInlined`／`junkRemoved` 仍為 0。

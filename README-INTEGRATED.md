# Revelune - Deobfuscator-Luraph v15/v14 合併進階版 (Merged)

這份是 **一份合併後的完整版**：把「OneClick-Auto」（附上已驗證好的外部工具、
會自己判斷要呼叫哪一個）與「Main」（智能分派腳本 + 中文文件）合在一起，
核心還原鏈路則是目前最新的一版（含混合混淆 cascade 與實戰回歸）。

## 我該用哪個入口？

| 入口 | 什麼時候用 | 需要做什麼 |
|---|---|---|
| `START.bat` | 想要選單 | 雙擊選 1 到 11（11 是混淆那側），或直接把檔案拖上去（= 選 1） |
| `auto-decompile.bat` | 最推薦：檔案種類未知 | 把檔案（或整個資料夾）拖上去 |
| `one_click_luraph.bat` | 已知是 Luraph v14/v15 | 把檔案拖上去，一條路走到底 |
| `luraph_deob.bat` | 只跑主管線，不要額外分派 | 把檔案拖上去 |
| `python auto-decompile.py <檔>` | 習慣指令列 | 見下方參數 |
| `./auto-decompile.sh <檔\|資料夾\|連結>` | Linux／macOS（`.bat` 在這裡跑不起來） | 同一份 `auto-decompile.py`、同一套 exit code（0/1/2/3） |
| `python auto-obfuscate.py <檔案或資料夾>` | 想要**反過來**：把腳本交給混淆器（選單 `[11]`） | 先跑 `--list` 看八組引擎與每級「本資料夾實測能還原到哪裡」（2026-10-06 實測：Prometheus 1、2 級 FULL，3、4 級 PARTIAL；IronBrew2 `PARTIAL 以上（看樣本）`，含中文的樣本會被 `同價` 直接拒交。2026-10-07 第五台 ZERO 離線版 v2.21，2026-10-09 第六台 Obscura：四級全 PARTIAL，本資料夾沒有剝得動這一殼的引擎，交回的是原檔＋UNRESOLVED 檔頭。**2026-10-16 第七台 Clyde**（MIT，上游是 TypeScript，隨附本機編好的 `dist/`；四級對應上游自己的開關，`--vm --max` 不列，因為它那支 145,818 bytes 的產物在隨附的 luau 下跑不起來）：四級 `[實測]` 都拿到 FULL，3 級 stack VM 六支拆動 6/6、4 級 register VM 31 支拆動 29/31。**第八台 LuaXen** 也已隨附；每級現況以 `--list` 的實測表為準。**同一天補了一道評定**：交付檔自己開頭的 `-- Devirtualization status:` 寫著 PARTIALLY_RESOLVED／UNRESOLVED 時不再報 FULL——Hercules 1、2 級、LUA-Obfuscator 四級與 ZERO 1 級因此從 FULL 改成 PARTIAL（`[同價]` 的 stdout 照舊逐字相同，改的是判詞讀了什麼，不是產物變了）；原檔唯讀，產物必過「解析＋stdout 逐字相同」兩道閘門，第三道是立刻回頭解一次，而**我們自己寫在還原檔開頭的報告行不會被當成殘留殼名** |

全部入口都不需要設定環境變數，也不需要先裝外部工具。

## 自動判斷的流程（`auto-decompile.py`）

1. **看 magic bytes** 判斷檔案類型：`\x1bLua`（Lua 位元組碼）、`\x1bLJ`（LuaJIT）、Luau 位元組碼（Luau 位元組碼**沒有 magic 字串**：第一個位元組就是 BCVersion。判定規則住在 `src/signatures.json` 的 `magic.luau`（Python 與 Node 兩邊都讀同一份）：首個位元組 3～8 直接算數——Lua 源碼不可能以低於 tab（\x09）的位元組開頭；9～16 還要求第二個位元組落在 1～8，因為位元組碼那裡是 proto 數（v3）或型別編碼版本（v4 以上），兩者都 ≥ 1，而「以空白字元開頭的 UTF-16 源碼」那裡剛好是 \x00）、其餘視為源碼。
2. **看簽名**判斷混淆器：Luraph v15/v14/v11、IronBrew2、MoonSec、Prometheus、
   LuaObfuscator(Ferib)、Zero_Obf；一個檔案中命中多個就標記為 **[混合混淆]**，
   會依序帶上多個工具。偵測不到時不會失敗，改用主管線的靜態分析。
3. **只使用這台機器上真的存在的工具**（`--list` 可以看到清單）：缺的工具直接跳過，
   不會報錯也不會假裝成功。
4. **缺的工具會自己抓**：跑之前先印清單，從該工具的官方來源下載到
   `decompiler-tools/_downloaded/`，抓完立刻綁進同一次還原；抓不到就跳過，主鏈照跑。
   不想抓：`--no-provision` 或 `DEOB_PROVISION=0`。
5. 位元組碼先由對應的反編譯器轉成源碼，再交給 **Node 主管線**（`auto_tool_launcher.js`
   → `deobx.js` → `deob.js` → Python devirt + astclean）做去虛擬化與靜態還原。
6. **結果放兩處**：`output/` 留一份工具各自的輸出，成功的檔案另外複製**兩份**到桌面：
   `<原檔名>_反混淆.lua`（還原結果，輸出前做過純空白重排）與
   `<原檔名>_原始混淆.lua`（放進來的混淆檔本身，逐位元組相同、沒動過），同名不覆蓋、
   兩份一起加 `(2)`。只要還原檔：`--no-original`；不要桌面複製品：`--no-desktop` 或
   `DEOB_DESKTOP=0`；想換位置：`--desktop-dir <資料夾>`。
7. **連結也能當輸入**：`python auto-decompile.py "https://.../x.lua"`（或 `START.bat`
   選單 `[7]`）先用一般 HTTP 客戶端抓到 `input_downloads/` 再走同一條鏈；網站若只讓
   指定執行器載入，會明確回報抓不下來並請你另存檔，**不會**偽裝成執行器繞過保護。

```bash
python auto-decompile.py script.lua            # 判斷 + 只跑最合適的工具
python auto-decompile.py script.lua --all      # 本機所有可用工具依序試跑
python auto-decompile.py script.lua --dry-run  # 只顯示計畫，不執行
python auto-decompile.py --list                # 列出本機可用工具
python auto-decompile.py --provision           # 只把缺的工具抓下來
python auto-decompile.py --provision ljd       # 只抓指定那一項
python auto-decompile.py a.lua b.lua --out out # 輸出目錄（預設 output/）
python auto-decompile.py script.lua --no-desktop   # 只留 output/，不複製到桌面
python auto-decompile.py script.lua --no-original  # 桌面只放還原檔，不留原始混淆檔
python auto-decompile.py "https://raw.../x.lua"    # 貼連結：先抓檔再還原
python auto-decompile.py script.lua --order ljd,unluac  # 自己決定工具順序（也收 DEOB_ORDER）
python auto-decompile.py --watch inbox --keep-inbox     # 收件模式但不搬原件（記在 .deob-processed.json）
DEOB_SANDBOX_MEM_MB=2048 python auto-decompile.py big.lua  # 改被追蹤子行程的記憶體上限（會印出目前上限）
```

## 外部工具在哪裡、怎麼自己啟用

`decompiler-tools/` 就是附帶好的工具庫（皆為原始上游授權，只供本地還原使用）：

```
decompiler-tools/
├── 1-bytecode-decompilers/   LuaDecompiler, LuaXen, luadec, luau-decompiler,
│                             luac-parser-rs, unluac, unluac-rs, unluau
└── 2-deobfuscators/          De4Lua, IronbrewDeobfuscator, Luraph-v11-Deobfuscator,
                              LuaPro, MoonsecDeobfuscator, Prometheus v1/v2,
                              luau-vmp-deobf, luraph-v14x-v15-deobfuscator
```

`luac-parser-rs`（Rust 解析函式庫，沒有 CLI）和 `LuaPro`（排版器，要有 lua／luajit）
是這一輪才進來的兩個，**都不是反編譯器**；各目錄裡的 `BUNDLED_NOTE.md` 寫清楚能做什麼、
不能做什麼。`IronbrewDeobfuscator/bin/Release/net8.0/` 也已附好（精簡過的 dotnet build）。

`auto_tool_launcher.js` 每次執行時會掃描這個資料夾，把**真的有跑起來的東西**寫進
`%%TEMP%%` 的暫時 engines 檔（**絕不動到 `engines.json` 本檔**），透過
`DEOB_ENGINES` 交給主管線：

| 引擎 | 自己啟用的條件 |
|---|---|
| Luraph v14.x/v15 fork | 有 Python 3 + `2-deobfuscators/luraph-v14x-v15-deobfuscator/deobfuscate.py` |
| LuaObfuscator / Ferib | 同上 |
| Prometheus v1 | 有 Python 3 + `2-deobfuscators/Prometheus-Deobfuscator/pol.py` |
| Prometheus v2 | 系統有 `lua` 或 `luajit` |
| Unluau（Luau 位元組碼） | 有 `1-bytecode-decompilers/unluau/win-x64/Unluau.CLI.exe` |
| MoonSec V3 | 有 `2-deobfuscators/MoonsecDeobfuscator/bin/Release/net9.0/MoonsecDeobfuscator.exe` |
| Ironbrew2 | 有 `2-deobfuscators/IronbrewDeobfuscator/bin/Release/net8.0/`（已附）+ 系統有 `dotnet`。它不吃 argv，引擎表用 `"stdin"` 餵那一行命令；它寫完檔才卡在 `Console.ReadKey()`，所以另外宣告 `"outputBeforeCrash": true` |
| LuaPro（僅排版） | 系統有 `lua` 或 `luajit` 才啟用；隨附的 `bin/luau.exe` 跑不了它，沒有直譯器時 `--tools` 會照實寫出原因 |
| unluac（Lua 位元組碼） | 有 jar（bundled、`_downloaded/` 或 `$UNLUAC_JAR`）+ 系統有 `java` |
| LJD（LuaJIT 位元組碼） | 有 `decompiler-tools/_downloaded/ljd/`（或 `$LJD_DIR`）+ Python 3，透過 `src/ljd_cli.py` 當命令列 |
| luau-decompiler / cLuaDecompiler | 需要你自己建置或指定環境變數（見 `README_ENGINES.md`） |

## 缺工具時的自動抓取（provision）

`provision.json` 是可自己看的清單，`src/provision.js` 是實作。目前的四項：

| id | 來源 | 落點 | 自動？ |
|---|---|---|---|
| `unluac` | SourceForge 官方專案檔 | `decompiler-tools/_downloaded/unluac/unluac.jar` | 是（需要 Java） |
| `ljd` | `AzurLaneTools/ljd` repo zip | `decompiler-tools/_downloaded/ljd/` | 是（需要 Python 3） |
| `prometheus-deps` | bundled Prometheus 的 `requirements.txt` | 本機 Python 環境 | 否，要點名（會動到你的 Python） |
| `de4lua-deps` | `npm install` | `2-deobfuscators/De4Lua/node_modules` | 否，要點名（會動到 Node 套件） |

只有「往 `_downloaded/` 放一個檔案」這種會自動做；會改變電腦環境的 pip／npm 一定要明確
`--provision <id>`。

安全界線：只抓官方來源、一律 https、只寫進 `_downloaded/`（bundled 工具夾絕不覆寫）、
`engines.json` 本檔不動、抓下來驗證簽名與大小、不合格就丟棄並跳過、已有就不重抓。
`--tools` 與 `--preflight` 完全聯網-free，不會抓東西。

想先確認環境：

```bash
node auto_tool_launcher.js --tools      # 每個工具 READY / MISSING / will fetch
node auto_tool_launcher.js --preflight  # Node / Python / bundled Luau / engines 檢查
```

## 主管線本身的能力（與兩份舊版相同，但為最新版）

- Luraph v15 / v14 Luau 去虛擬化（Python core，stdlib only）。
- **Luau / Lua 位元組碼前端**：magic bytes 自動路由到 unluac / Unluau / luau-decompiler /
  cLuaDecompiler / LJD。
- **混合混淆 cascade**：一份檔案裡外層一個混淆器、內層另一個時，會自動把上一層輸出
  再接給下一個引擎（最多 3 輪，不會重複跑同一個）。
- **靜態 AST 還原**（`src/astclean.js`）：常量折疊（Lua 語意）、布林化簡、死代碼移除，
  並保護字串/註解與 prefixexp（`(2):f()` 這類括號不會被折掉）；`nil` 的比較、
  短路與死分支都能處理。
- **常數陣還原（Prometheus `ConstantArray` 那一型）**：`local K={字串/數字...}` 加上它的
  `K[1]` 直讀，或一層取值器 `local g=function(i) return K[i+3298] end`（Prometheus 的位移
  寫法），會把讀取換成值本身並刪掉陣列與取值器。只有在「這個名字除了 `K[...]` 讀取之外
  沒有任何別的用法」時才折：出現 `K[1]=v`、`K[1],K[2]=a,b`、`local C=K`、裸用 `K`、`#K`、
  迴圈變數當索引、取值器寫在陣列上面、小數/重複索引都拒絕。因此 **Prometheus 預設
  `Rotate=true`（以及有設 `Encoding`）會在載入時重排陣列，靜態這層不會碰**，那種檔要由
  執行期追蹤引擎 `prometheus_v2` 還原。折出來的文字一定先過得了解析：實測 `luac -p`（5.1
  與 5.4）都拒絕 `"a":len()`、`"a".x`、`"a"(1)`、`7{1}`、`nil{1}`，`7..x` 會誤切詞，所以這些
  讀取保持原樣；`[1]` 與 `["1"]` 在 Lua 是兩個不同的鍵，不會互相覆寫。
- **實戰回歸**：`npm run regression` 會把 `sample/output/` 的真實還原檔跑過 astclean，
  並用 `bin/luau-ast.exe` 驗證還原前後都能解析。

## 測試

```bash
npm test          # 26 個測試檔（18 Node + 8 Python）：JS + Python 全鏈（含 provision 離線測試）
npm run regression # astclean 實戰回歸 + luau-ast 解析驗證
```

## 注意事項

- 輸出一律在 `output/`（拖放完成後會自動開資料夾）。
- 第三方工具都是上游各自授權；這份合併版只做本地還原，不改上游原始碼。
- 原本桌面上的 `Deobfuscator-Luraph-V15-OneClick-Auto-20261003` 與
  `Deobfuscator-Luraph-Main` 雨個資料夾完全沒被修改，這一夾是獨立的新版本。

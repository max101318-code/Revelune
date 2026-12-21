# p740 輪次報告 — 大修第一刀：snapshot hook 離線規格與事件重放

日期：2026-12-21。起點：使用者給了一張完整設計表，要把現行「特徵＋派工」流程
升級成「IR → Pass 管線 → 等價驗證 → 信心化交付」的編譯器級架構。
依五階段鐵律，本輪只做**第一個可驗證子任務**，不一次改完整條心臟。

## 一、先盤點，不重報現有能力

對照設計表逐格核對開發樹：GUI／CLI／批次／watch 入口、detect.js＋by_verdict、
regression＋凍結語料、luau-ast 解析閘、equivcheck token 比對、三態檔頭都已存在。
真正缺的是：全域 hash 快取、雙軌交叉驗證、SSA IR、六個 Pass、CFG 結構化、
語意命名、printer 來源映射、差分模糊等價、信心欄位、六種交付附件、橫切存證／追溯／回放、
開源社群層。詳細差距表已在使用者對話中列出，這裡不重複。

## 二、三項裁決（照使用者定義）

1. **語法閘**：以目標方言決定主解析器——Luau 用 `luau-ast`，純 Lua 5.1 用
   `luac -p`，LuaJIT 用 `luajit -bl`；只有主解析器失敗才判紅，其他解析器不同意
   只記警告並寫進狀態欄位。`luaparse` 只做 JS 端快速預檢，不當最終判決。
   方言來源是 `detect.js` 的判詞，printer 另記實際輸出方言；兩者不一致標紅並警告。
2. **動態追蹤**：選「先設計＋離線原型」。沙盒加固（禁 os/io/debug、限 CPU／記憶體、
   獨立子進程、逾時即殺）未驗證前不跑真樣本。離線原型只定介面：snapshot hook
   記 `load`／`loadstring` 參數、`string.char` 解出字串、環境表讀寫、常量池存取；
   每筆事件帶邏輯序號與來源位置；用無害合成樣本或預錄事件做重放測試台。
3. **信心分數**：只附註，不改 `FULL`／`PARTIAL`／`UNRESOLVED`。判詞只由主解析器
   與 `equivcheck` 決定；分數附來源（雙軌一致比例、未解析區段數、警告數），
   低分只加警告與熱圖標記。日後若要「低分降級」用設定開關，預設關閉。

## 三、本輪落地

- `Documentation/envlog_snapshot_hook_spec.md`：版本號 `revelune.snapshot-hook/1`、
  六種事件、欄位規則、來源位置、截斷／遮蔽、下游契約與本輪不做的事。
- `tools/envlog_replay.py`：純標準函式庫，只讀 JSONL，不 `eval`、不執行事件內容。
  三條路徑：`--validate` 驗證、`--redact` 遮蔽、`--replay` 產出
  `events.canonical.jsonl`／`replay.txt`／`manifest.json`。格式錯誤一律非零結束。
- `tests/test_envlog_replay.py`：13 案，含 seq 連續、六種 kind、缺欄位、超長值、
  遮蔽、不覆蓋、不執行副作用與 CLI 三路徑。
- 接入：`package.json`（Python 套件 22→23）、`verify_zip.py`、
  `README.md`、`Documentation/自動化腳本說明.md`。
- **沒有改** `runtime/envlog.luau`、`engines.json`、`src/signatures.json`、
  凍結語料與任何既有判詞規則。

## 四、門檢結果

- `npm test` rc=0（27 Node／23 Python 套件）。第一次完整鏈在 `shortcut.test.js`
  的 PowerShell refresh 案例抖動，隔離重跑 10/10 後又卡在殘留的 `test_auto_decompile`
  子行程；清掉孤兒行程後隔離跑 295 passed，第三次完整鏈 rc=0（12 分 19 秒）。
- `npm run regression` 10/10；hygiene 16/16。
- 圖形 exe 本輪重建：`Revelune-GUI-v1.1.exe` md5
  `9cd21a92dc996e836855d5443f2ab2d6`，66,855,902 B。
- 候選包 md5 `09244f3f3a897e373763253097b0f59b`，7,445 entries／188,929,822 B
  （390.5 MB unpacked／186.6 MB compressed stream）。README 封存數字已按此包重查。
- 八項體檢三圈全部 **8/8**，放行記號三圈都綁同一 md5。
- `verify_zip.py`：第一次 `_zipcheck_p740_A1` 卡在包內 `test_auto_decompile`
  的子行程（30 分鐘無新輸出），清掉孤兒行程後換 `_zipcheck_p740_A2` 重跑，
  **ZIP VERIFIED**（rc=0，13 分 17 秒）。沒有改任何產品檔。
- 四方一致 `p180` MISMATCHES 0；`p179` 針疤 0；`p318` 未覆蓋 0；
  `p550` rc=0；出貨證明 `p729` SAME=YES；`p269` ADDED 11／REMOVED 0／CHANGED 6。
- 強度 `144,988.7 / 146,241.2 = 0.991` 未達 1.20（如實，比 p739 的 145,047.6 少 58.9）。
  差額來自 `py_tests=0`：強度尺在包內全新解壓副本只給 `test_auto_decompile` 600 秒，
  本輪又 timeout；同一套在開發樹隔離跑是 295 passed（`p740_tad.log`）。沒有改尺。
  帳本綁最終包 md5 `09244f3f3a897e373763253097b0f59b`；深度 17 軸 Δ 全 0。

## 五、下一刀（已排程，不在本輪）

使用者 2026-12-21 另交辦三件，合併為 p741 一次重發：
1. 修 README Quick Start 的 clone 網址（目前指到 `caomod2077/Deobfuscator-Luraph-V15`，
   不是 Revelune），並把開源首頁改短版、細節移到 `docs/`。
2. 調研 disrobe 與 Luactopus MCP Server；逐源查授權，無授權不散布源碼。
3. 照育成建議把「廣」寫成可驗證：定義三項數字、做覆蓋矩陣（每格附指令或測試出處）、
   查 Hugging Face Lua Obfuscator Corpus 授權後再量偵測與還原分布；
   真實樣本本體維持不進公開發布包。

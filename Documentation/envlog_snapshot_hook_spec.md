# envlog snapshot hook 規格（離線設計，p740）

本文件只訂介面，**不修改 `runtime/envlog.luau`，也不執行任何不明樣本**。
目的：讓未來的動態追蹤、雙軌交叉驗證與「可追溯還原」共用同一份事件格式，
日後接真沙盒時不必重做下游。

## 適用範圍

- 本輪只做離線原型：格式定義、驗證器、重放測試台、合成樣本。
- 動態追蹤的實際執行（禁 `os`／`io`／`debug`、CPU／記憶體上限、獨立子進程、
  逾時即殺）尚未驗證，授權範圍僅到「設計＋離線原型」。
- 真實樣本本體不得進公開發布包；測試只用自己的無害合成樣本或預錄事件。

## 事件格式

檔案是 JSON Lines：第一行是版本標頭，之後每行一個事件。

```json
{"schema":"revelune.snapshot-hook/1","tool":"envlog_snapshot_hook","generated_by":"offline-prototype"}
{"seq":1,"kind":"loadstring","origin":{"file":"synthetic://case1","line":3,"column":11},"value":"return 1+1","bytes":10}
{"seq":2,"kind":"string_decoded","origin":{"file":"synthetic://case1","line":7,"column":5},"value":"print","bytes":5}
```

共同欄位：

| 欄位 | 型別 | 規則 |
|---|---|---|
| `schema` | string | 固定 `revelune.snapshot-hook/1`；只出現在第一行標頭 |
| `seq` | integer | 從 1 開始、嚴格遞增、不可跳號；邏輯時間序號，不用牆鐘時間 |
| `kind` | string | 只能是下表的六種 |
| `origin` | object | `file`／`line`／`column` 必填；`line`／`column` 為正整數 |
| `value` | string | 解出的字串或呼叫參數；超長要截斷並記載原長度 |
| `bytes` | integer | 截斷前的原始位元組數，非負整數 |

六種事件：

| `kind` | 記錄什麼 | 下游用途 |
|---|---|---|
| `load` | `load`／`loadstring` 的參數與來源 | 還原被延遲執行的程式碼 |
| `loadstring` | 同上，但由明確的 `loadstring` 呼叫觸發 | 與 `load` 分開，方便交叉驗證比對 |
| `string_decoded` | `string.char`／位元組還原出的字串 | 字串池解碼的動態證據 |
| `env_read` | 環境表讀取（名稱與來源） | 認出沙盒探測與 API 用法 |
| `env_write` | 環境表寫入（名稱與來源） | 追狀態機與天天變動的全域別名 |
| `const_pool_read` | 常量池索引讀取 | 把每行結果對應回 bytecode 槽位 |

## 來源位置與可追溯性

`origin.file` 用穩定識別字，不能用個人絕對路徑。合成樣本用
`synthetic://<案例名稱>`；未來真沙盒用 `harness://<輸入hash>#<檔名>`。
`line`／`column` 是事件在**被觀測腳本**中的位置，不是 envlog 自己的行號。

「可追溯還原」要求每一行輸出都能指回事件：`seq` 就是那條連結。
重放測試台會輸出 `replay.txt`，每行開頭帶 `seq`，讓下游直接對應。

## 安全與失敗行為

- 驗證器只讀文字，不 `eval`、不 `require`、不執行事件內容。
- 未知 `kind`、缺欄位、`seq` 不連續、欄位型別不對、payload 超上限 → 非零結束，不交檔。
- `value` 超過上限（預設 4,096 bytes）時要截斷，`bytes` 保留原長度，並加 `truncated: true`。
- 需要散布事件檔時用 `--redact`：把 `value` 換成 `sha256:<雜湊>`，加 `redacted: true`，保留 `bytes` 與 `origin`；驗證器對已遮蔽事件不做長度比較。
- 事件檔不得內嵌真實樣本本體；合成樣本也要走同一套紅線。

## 下游契約

1. 雙軌交叉驗證：靜態引擎結果與本事件流比對，一致才標高信心，不一致標紅但不改判詞。
   第一個實作見 `tools/dualtrack_crosscheck.py` 與 `Documentation/stage2_dualtrack_design.md`（p742）。
2. 可追溯還原：每行輸出附 `seq`；`manifest.json` 記事件數與各 `kind` 計數。
3. 信心分數：只附註，來源包含雙軌一致比例、未解析區段數、警告數；
   `FULL`／`PARTIAL`／`UNRESOLVED` 仍只由 parser 與 `equivcheck` 決定。

## 本輪不做（p740 原始邊界，p749 更新如下）

- p740 這一刀不改 `runtime/envlog.luau`，不插入真 hook，只釘事件格式。
- 不執行未知樣本、不開網路、不上傳任何事件。
- 不建 IR／SSA、不做 Pass 管線、不改判定規則。

## p749 補記：受控動態追蹤 hook 已落地（仍不碰生產 runtime）

- 生產 `runtime/envlog.luau` **仍未改**，也未插入真 hook；禁執行不明樣本的底線不變。
- 另增受控合成 hook shim `runtime/envlog_trace_hook.luau`＋驅動 `tools/envlog_trace_hook.py`
  ＋`tests/test_envlog_trace_hook.py`＋兩份無害合成夾具
  `tests/fixtures/synthetic_trace/case1.luau`／`case2_budget.luau`。
- 只接受 `synthetic_trace/` 內且首行帶 `-- REVELUNE-SYNTHETIC-TRACE-FIXTURE` 標記的夾具，
  經 `core/sandbox.py`（`spawn`）硬上限在 `bin/luau.exe` 執行，印出 `\0SNAP` 幀，
  轉成做本規格定義的 `revelune.snapshot-hook/1` 事件流，綁 `harness://<sha256>#<name>`，
  交 `envlog_replay.py` 驗證／重放與 `dualtrack_crosscheck.py` 交叉比對。
- 事件只是信心附註，不改 `FULL`／`PARTIAL`／`UNRESOLVED` 三態；自測 19 案、單測 16 案全綠。

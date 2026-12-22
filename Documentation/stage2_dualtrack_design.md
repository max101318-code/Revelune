# 階段二下一刀：雙軌交叉驗證橋接設計（p742）

## 一、盤點（先盤點，不改產品）

| 既有能力 | 檔案 | 它能做什麼 | 缺口 |
| --- | --- | --- | --- |
| 靜態 VM 結構映射交叉驗證 | `tools/vm_profile_crosscheck.py` | 用 SHA-256、selector 推導、常數 offset 三道檢查證明分析報告與原始檔自洽；從不執行 Lua | 只比「報告 vs 原始檔」，不知道執行期解出了哪些字串 |
| 離線 snapshot hook 事件驗證／重放 | `tools/envlog_replay.py` | 驗證 `revelune.snapshot-hook/1`、遮蔽、重放為可追溯檔案 | 只比「事件格式」，不知道事件是否對應同一份輸入或同一個常數池 |
| 事件規格 | `Documentation/envlog_snapshot_hook_spec.md` | 定義六種事件、seq、origin 與下游契約 | 下游契約第 1 條（雙軌比對）還沒有實作 |

兩條軌各自可驗證，但中間沒有人把它們綁在一起；這是本刀唯一要補的事。

## 二、裁決

1. **只做橋接，不做執行**。不改 `runtime/envlog.luau`，不插入真 hook，不跑任何不明樣本。
   輸入是「靜態交叉驗證報告 + 分析目錄的 `constants.json` + 已存在的事件流」。
2. **輸入綁定靠 hash，不靠檔名**。事件 `origin.file` 必須是
   `harness://<input_sha256>#<name>`，且 hash 要等於靜態報告的 `source.sha256`。
   合成測試也照這個規則造，不開 `synthetic://` 後門。
3. **只比字面量，不推語意**。動態 `string_decoded`／`const_pool_read` 的 value
   要能在靜態常數池的 `literal` 裡找到；找不到就記警告或 `DISAGREE`，不猜測新解碼層。
4. **遮蔽事件誠實停住**。`redacted:true` 的 value 是摘要，不能比對字面量，判 `INCONCLUSIVE`。
5. **判定不碰三態**。輸出只有 `AGREE`／`DISAGREE`／`INCONCLUSIVE`，
   只寫進 `confidence_note`；`FULL`／`PARTIAL`／`UNRESOLVED` 仍只由 parser 與 `equivcheck` 決定。

## 三、落地

- `tools/dualtrack_crosscheck.py`：純函式 `check()` + CLI（`--analysis`、`--json`、`--text`、`--self-test`）。
  四道檢查依序是：靜態軌被它自己的閘接受、事件格式有效、兩軌 hash 綁定、常數池字面量吻合。
  任一格失敗就 fail-closed，不寫半份報告；拒絕覆蓋輸入檔。
- `tests/test_dualtrack_crosscheck.py`：10 案，含自洽、靜態 REJECT、hash 綁錯、
  非 harness origin、seq 不連續、遮蔽、沒有動態證據、字面量不吻合、三態不變、CLI 拒覆寫。
- 事件格式與安全規則沿用 p740 的規格，不在本刀另立一套。

## 四、邊界

- 這不是語意等價證明；`AGREE` 只表示兩軌在常數池層面自洽。
- 沒有動態事件、事件已遮蔽、或靜態報告本身未被接受時，一律不升格為 `AGREE`。
- 本刀不建 IR、不做 Pass 管線、不改任何既有判詞規則，也不把真實樣本放進包。

## 五、下一刀（p743 已完成）

原本的下一刀是：把橋接器接到可重複的基準語料流程，用合成／預錄事件產生兩軌輸入，
量出一致比例與未解析區段數，做為日後信心附註的來源；沙盒加固未完成前仍不執行真樣本。

該刀已由 `tools/dualtrack_benchmark.py`＋`tests/test_dualtrack_benchmark.py` 落地（p743）：

- manifest 每案是 `synthetic`（既有夾具合成兩軌）或 `prerecorded`（已錄好的
  靜態報告／事件流／常數池只當位元組讀回，不重演 Lua）。
- 逐案跑 `check()`，聚合 `agreement_ratio`／`conclusive_ratio`／`unresolved_segments`
  與案例指紋；`--builtin` 提供內建八案給 CI 每日重跑。
- 自測 13 案、單測 11 案全綠。量的是橋接器在合成／預錄資料上的自洽比例，
  不是語意等價證明也不是真樣本還原率；判定只進信心附註，不改三態。

**階段二至此補完**：靜態前置（p737）＋離線 snapshot hook（p740）＋雙軌橋接（p742）
＋可重複基準流程（p743）四刀都在。

## 六、p749 補記：受控動態追蹤 hook 落地

使用者指示下一步先回頭補動態追蹤這一支，已完成但守住原邊界：

- **生產 `runtime/envlog.luau` 仍未改**，禁執行不明樣本的底線不變。
- 另增 `runtime/envlog_trace_hook.luau` shim＋`tools/envlog_trace_hook.py` 驅動，
  只對 `tests/fixtures/synthetic_trace/` 帶 `-- REVELUNE-SYNTHETIC-TRACE-FIXTURE`
  標記的無害合成夾具跑，經 `core/sandbox.py` 硬上限在 `bin/luau.exe` 執行，
  真正發出 `revelune.snapshot-hook/1` 事件流，把本設計第 2 條的
  `harness://<input_sha256>#<name>` 輸入綁定與第 3／4／5 條的雙軌交叉驗證接成一條可跑鏈。
- 事件只進信心附註，`AGREE`／`DISAGREE`／`INCONCLUSIVE` 與三態判詞都不改；
  自測 19 案、單測 16 案全綠。

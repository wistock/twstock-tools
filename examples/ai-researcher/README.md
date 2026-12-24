# AI 盤後研究員

給會寫程式、已經在跑自動化的人。每晚自動做四件事：

1. 用 `run_strategies` 篩出「同時命中多個量化策略」的個股，取前 N 檔；
2. 每檔再查健檢、籌碼、獲利成長的數字，整理成一份**事實清單**（每筆都有數值、單位、資料日期、出處工具）；
3. 請 AI 只根據事實清單寫**三行理由**，並寫出**「哪個數字變了，這些理由就不成立」**；
4. **程式逐字核對 AI 的輸出**，沒過就重寫一次，還是沒過就不送；通過的推到你的手機（Telegram、Discord、Slack）。

重點不是讓 AI 去「分析」股票，而是讓它只做整理，而且每一個數字都查得到出處。AI 寫的任何數字只要不在事實清單裡，這一檔就不會被送出去。

## 先看成品

下面是示範資料（股號、名稱是假的，數字取自實際回傳的格式）：

```
盤後研究員｜資料日期 2026-12-16
3 個策略中至少命中 2 個的個股共 6 檔（命中至少 1 個的有 50 檔），依命中數列出前 2 檔。
母體提醒：這些策略的資料只提供前幾名，排在後面的股票算不到命中：…——命中數可能偏少

1. DEMO01 示範甲（示範類股）命中 2/3
① 主力單日買超 413 張，最近 5 筆合計 13,355 張，資金持續流入（F8、F9）
② 5 日籌碼集中度 22.42%，健檢籌碼面 8 分（滿分 10）（F10、F3）
③ 2026Q3 單季 EPS 1.57 元、年增 28.69%，但月營收年增率降到 8.81%（F15、F16、F13）
失效條件：F8 主力買賣超（單日）低於 0張時，上面的理由就不成立（目前 413張，2026-12-17）。AI 的說明：主力單日買賣超轉為賣超，資金流入的說法就不成立
數字依據：
F3 健檢籌碼面分數 8分（滿分 10）（2026-12-16，stock_health）
F8 主力買賣超（單日） 413張（2026-12-17，stock_angle）
F9 主力買賣超（最近 5 筆合計） 13,355張（2026-12-17，stock_angle，程式計算）
…

2. DEMO02 示範乙（示範金融）命中 2/3
（AI 輸出未通過檢查，已嘗試 2 次，這檔不附理由；被擋下的內容不會送出）
查到的事實：
F1 命中策略數 2個（共 3 個策略）（2026-12-16，run_strategies）
…
缺資料：毛利率

資料來源：Wistock。理由由 AI（gpt-6-luna）只根據上列數字整理，程式已核對引用與數字。這是資料整理，不是投資建議。
```

幾個值得注意的地方：

- 每一行理由後面的 `（F8、F9）` 是它引用的事實編號，下面「數字依據」列出這些事實的數值、資料日期和出處工具。**不同事實的資料日期可能不一樣**（這裡選股是 12-16、主力買賣超已經到 12-17、營收是 11 月），訊息會照實列出，AI 也被要求不得寫成同一天。
- 失效條件的數字是程式用結構化欄位（哪個事實、高於或低於、門檻）組出來的，不是 AI 的文字；而且程式會確認「現在還沒越過門檻」。
- 第 2 檔 AI 兩次輸出都沒通過檢查，所以只列查到的事實；被擋下的內容不會出現在訊息裡（原因寫在標準錯誤與 `out/` 的稽核檔）。
- `缺資料：毛利率`：金融股沒有這個數列，程式照實寫缺，不補、不猜。

## 程式怎麼確保 AI 不編數字

AI 輸出一律是 JSON，程式（`checker.py`）核對以下全部條件，**只要一條不成立就視為沒通過**：

| 檢查 | 擋掉什麼 |
|---|---|
| 剛好 3 行理由，每行至少引用 1 個存在的事實編號 | 引用不存在的編號、沒有出處的句子 |
| 每行理由裡的每個數字，都要在**該行引用的事實**裡找得到 | 編造的數字、拿 A 事實的數字配 B 事實的說法 |
| 有單位的數字（%、張、元、倍、分）單位也要對；有正負號就要同號 | 把 `22.42%` 寫成 `22.42 張`、把 `+413` 寫成 `-413` |
| 容許格式差異：四捨五入（`22.4%`）、千分位、`1.3 萬張`、日期短寫（`12/16`） | （這些不擋，免得誤殺） |
| 失效條件指向存在的事實、方向是高於或低於、門檻是數字，而且**目前還沒越過門檻** | 一開始就已經成立的失效條件 |
| 不出現「建議、推薦、目標價、停損…」這類字眼 | 買賣建議 |
| 驗證不過：把問題告訴 AI **重寫一次**；還是不過就標「AI 輸出未通過檢查」，只列事實 | 把沒過檢查的內容送出去 |

**程式不驗證的是語意**：數字都對、但句子把方向講反（例如把賣超說成買超），檢查不出來。所以每行理由都附引用的事實編號，數字依據就在下面，讀的時候對一下。

AI 沒有任何工具、不能上網，它看得到的只有事實清單。事實不足（例如佐證資料都查不到，只剩命中數）時，程式根本不呼叫 AI。

## 開始

需要 Python 3.10 以上，以及已開通 MCP 的 Wistock 帳號（[免費開通](https://www.wistock.ai/mcp/?src=dev)，再送 30 天進階版）。登入與選股分頁抓取分別重用 [`../python-automation`](../python-automation/README.md) 和 [`../signal-backtest`](../signal-backtest/README.md)，所以三個資料夾要放在一起（直接 clone 整個 repo 就是）。

```bash
python -m venv .venv && . .venv/bin/activate     # Windows：.venv\Scripts\activate
pip install -r requirements.txt
python ../python-automation/wistock_client.py login        # 只有第一次要開瀏覽器
python researcher.py --dry-run --no-llm                    # 不用 AI、不推送：先看事實清單長怎樣
```

沒有任何 API key 也能跑到這裡。要讓 AI 寫理由、推到手機，複製 `.env.example` 成 `.env`，填 AI 與推送管道（下面兩節），然後：

```bash
python researcher.py --dry-run     # 用 AI 寫理由，印到畫面（還沒推送）
python researcher.py               # 推送到有設定的管道
```

資料約晚上 10:30 更新完，所以要等 22:30 以後跑才有當天的資料。**有開 AI 時整個流程要幾分鐘**（每檔一次呼叫，推理型模型會想比較久）；單次呼叫最久等 3 分鐘。

## 設定 AI（OpenAI 相容的 Chat Completions）

程式用 `httpx` 直接送 `POST {LLM_BASE_URL}/chat/completions`，不裝任何 AI 公司的 SDK。三個設定放環境變數或 `.env`：`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。

| 服務 | `LLM_BASE_URL` | `LLM_MODEL`（範例） | 備註 |
|---|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `gpt-6-luna`（小型）、`gpt-6.3-astra`（旗艦） | |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/` | `gemini-4-hydrogen` | 用 [Google AI Studio](https://aistudio.google.com) 的 API key；走的是 Gemini 的 OpenAI 相容端點 |
| Anthropic Claude | `https://api.anthropic.com/v1/` | `claude-haiku-5-5`（小型）、`claude-sonnet-5-5`（中型） | Claude Console 的 API key。這是 Anthropic 的 OpenAI 相容層，官方說明它主要用來測試與比較，長期使用建議改用原生 API；這個範例不送它會拒絕的欄位，所以能用 |
| 本機 Ollama | `http://localhost:11434/v1` | 你 `ollama pull` 的模型名 | `LLM_API_KEY` 可以不填；只有 `localhost`／`127.0.0.1` 可以用 `http://` |

模型名稱會一直更新，上表只是寫這個範例時查到的名字，**請以各家官方的模型清單為準**（[OpenAI](https://developers.openai.com/api/docs/models)、[Gemini](https://aistudio.google.com/docs/openai)、[Claude](https://platform.claude.com/docs/en/models/overview)、[Ollama](https://docs.ollama.com/api/openai-compatibility)）。也可以接任何自架的 OpenAI 相容閘道（例如 LiteLLM）。

為了讓各家都能用，程式**刻意不送** `temperature`、`max_tokens`、`response_format`（新模型對這幾個欄位的規定不一樣，有的會直接回 400）；輸出格式靠提示詞要求、靠程式驗收。HTTP 401／403／404 這類「重試也沒用」的錯誤會立刻停下，不會送出任何東西。

## 設定推送管道

填哪個就推哪個，可以同時填。同一個資料日期對每個管道只送一次。

| 管道 | 環境變數 | 取得方式 |
|---|---|---|
| Telegram | `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` | 在 Telegram 找 `@BotFather` 傳 `/newbot` 取得 token；對你的 bot 傳一句話，再開 `https://api.telegram.org/bot<你的token>/getUpdates`，找 `chat` 裡的 `id`（群組是負數）。Bot 不能主動傳訊息給沒跟它說過話的人 |
| Discord 或 Slack（webhook） | `WEBHOOK_URL` | Discord：頻道設定 → 整合 → Webhook。Slack：建立 Incoming Webhook。程式依網址判斷格式（Discord 送 `content`、Slack 送 `text`，其他服務兩個欄位都送） |

訊息超過管道的長度上限（Telegram 4000 字、Discord 1900 字、Slack 3500 字）會自動切段，每段開頭標 `(1/3)`。

**LINE：這個範例沒有做。** LINE Notify 已經停止服務，不能用了。替代做法是 LINE 官方帳號的 Messaging API push（`POST https://api.line.me/v2/bot/message/push`，帶 Channel access token 與收訊者的 userId）。沒做進範例是因為：要先建立官方帳號與 Messaging API channel、取得每個收訊者的 userId，而且免費方案每月有訊息則數上限，每晚推多段容易爆掉；這些設定因人而異，放進範例只會讓上手變難。想用的話，在 `push.py` 的 `_request()` 加一種管道、`settings.channels_from_env()` 讀 token 與 userId 即可，其餘（切段、去重、不洩漏金鑰）都會跟著套用。

## 排程

資料約 22:30 更新完，排在交易日 **23:00**：

```cron
0 23 * * 1-5  cd /你的路徑/ai-researcher && .venv/bin/python researcher.py >> run.log 2>&1
```

Windows 用工作排程器，或一行指令建立：

```bat
schtasks /Create /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 23:00 /TN "AI 盤後研究員" /TR "C:\你的路徑\ai-researcher\.venv\Scripts\python.exe C:\你的路徑\ai-researcher\researcher.py"
```

主機要是台北時區；不是的話請自行換算。金鑰放同資料夾的 `.env`（已設定的環境變數優先於 `.env`），排程不用另外帶環境變數。

**重跑不會重複推送**：每個管道、每個資料日期只送一次（記在 `researcher.db`）。資料日期沒更新（還沒到 22:30、或當天沒開盤）就會說「資料日期仍是 …，已經推送過了」並以 0 結束。要重送加 `--force`。某個管道推送失敗不會被記成「已送」，下次重跑只補送失敗的那個。

## 命令列與結束代碼

| 參數 | 說明 |
|---|---|
| `--dry-run` | 印到畫面，不推送、不記錄（可以重複跑） |
| `--no-llm` | 不呼叫 AI，只輸出事實清單版；不需要 `LLM_*` |
| `--force` | 這個資料日期推過了也重送 |
| `--config` / `--env-file` / `--db` | 指定設定檔、`.env`、記錄推送的資料庫 |

結束代碼：`0` 正常（包含「資料日期沒變、已推過」，以及「某檔 AI 輸出沒通過檢查」——這已經寫在訊息裡）、`1` 查詢、AI 或推送失敗（原因印在標準錯誤）、`2` 設定有問題、`3` 要重新登入。

幾種失敗的處理：

- 每一檔的佐證資料都查不到，或每一檔呼叫 AI 都失敗：**不推送**、不記錄，以 `1` 結束（通常是金鑰或服務問題，推一則滿是失敗的訊息只是雜訊）。
- 只有部分檔查不到佐證：照常推送，那幾檔寫「缺資料」，並以 `1` 結束，讓排程看得到。
- 沒有任何個股達標：預設仍會推一則「今天沒有個股…」，這樣「沒收到訊息」就代表程式壞了。不想收可以設 `notify_when_empty: false`。

## 設定

不放設定檔就用內建預設：籌碼／券商類三策略（`MajorBrkTopNContBuy` 主力連續買超、`HighWinBrokerNetBuyRank` 高勝率券商買超排名、`TopProfitBrokerNetBuyRank` 獲利最佳券商買超排名），至少命中 2 個，只看個股，取前 5 檔。要改就複製範例：

```bash
cp config.example.json config.json     # 自動讀取同資料夾的 config.json；也可以 --config 指定
```

| 欄位 | 說明 |
|---|---|
| `strategies` | 策略的 `trick_key`，至少 2 個。完整清單：`python ../python-automation/wistock_client.py call list_strategies` |
| `min_hits` | 至少命中幾個才算（1 到策略數） |
| `global_filters` | 跨策略的硬條件。預設 `[{"欄位": "市值", "op": "gt", "值": 0}]`＝只留個股（ETF 沒有市值）。欄位名稱用 `get_global_columns` 查；要連 ETF 一起看改成 `null` |
| `top_n` | 取前幾檔（1 到 10），依命中數由高到低；同命中數時照伺服器回傳的順序 |
| `notify_when_empty` | 沒有個股達標時是否仍推一則 |
| `db`、`out` | 記錄推送的 SQLite 檔、輸出資料夾；相對路徑以設定檔所在資料夾為準 |

金鑰**不要**放 `config.json`：

| 環境變數（或 `.env`） | 說明 |
|---|---|
| `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` | AI（見上）。`--no-llm` 不需要 |
| `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` | Telegram，兩個要一起設 |
| `WEBHOOK_URL` | Discord／Slack 相容的 webhook（只接受 `https://`） |

`.env` 與 `config.json` 都在 `.gitignore` 裡；`.env` 等同你的金鑰，不要傳給別人。程式的錯誤訊息不會印出金鑰或 webhook 網址。

## 輸出檔

每次執行（包含 `--dry-run`）都會在 `out/` 留兩個檔，方便事後稽核：

- `out/<資料日期>.md`：送出的那份訊息（沒切段前的完整版）
- `out/<資料日期>.json`：每檔的完整事實清單、AI 的結構化輸出、檢查結果與被擋下的原因

## 限制與免責

- **AI 寫的理由只是整理數字，不是投資建議。** 程式只能保證數字有出處、格式對得上，不能保證句子的判斷正確，也不能保證這些訊號有用。想知道這個策略交集歷史上到底有沒有用，用 [`../signal-backtest`](../signal-backtest/README.md) 先累積資料、算報酬。
- 選股交集受伺服器的限制影響：部分策略只提供前 20 名，排在後面的股票算不到命中，所以交集可能偏少，訊息裡會附「母體提醒」。
- 籌碼只有近 8 個交易日；大戶持股是週更；月營收是上個月的；EPS 是上一季的。事實清單會帶各自的日期，但它們本來就不是同一天。
- 「最近 5 筆合計」「大戶持股較上一期變化」是程式用原始數字算的，清單裡標「程式計算」，AI 不得自己做加減。
- 每晚會多送約 3N＋1 次查詢給 Wistock（N 為 `top_n`），一檔一檔依序送，沒有併發。
- 資料限個人使用，不得轉售、整批下載或公開散布；推到群組或頻道前請確認內容不會變成對外散布的資料。
- 這是範例，不是正式產品，內容也不是投資建議。

## 測試

```bash
python -m unittest -v test_researcher     # 不連網路、不推送
```

測試資料在 `fixtures/evidence.json`，是依 Wistock 回傳結構合成的假資料（選股清單與 6 檔虛構個股 `SYN001`～`SYN006` 的健檢、籌碼、獲利成長，數值都不是真的）。AI 與推送都用假的 http 物件，並驗證呼叫次數與送出的內容；另外用本機的小伺服器測一次真正的 httpx 連線（沒有安裝 httpx 時只跳過這一組）。涵蓋：正常、空交集、AI 回非 JSON、AI 編造事實清單外的數字（被擋）、重試後成功、重試仍失敗、長訊息切段、重跑不重送、設定錯誤、推送失敗後只補送失敗的管道。

## 檔案

| 檔案 | 用途 |
|---|---|
| `researcher.py` | 主程式：流程、命令列、結束代碼 |
| `evidence.py` | 把工具回傳整理成事實清單（缺的記為缺、不補） |
| `checker.py` | AI 輸出的驗收 |
| `llm.py` | 提示詞、呼叫 Chat Completions、驗證不過就重試 |
| `render.py` | 排成訊息、依長度切段 |
| `push.py` | Telegram／webhook 推送與「推過了沒」的紀錄 |
| `settings.py`、`transport.py`、`sources.py` | 設定與 `.env`、HTTP 薄層、重用其他範例的零件 |
| `fixtures/` | 測試用的合成資料，結構與 MCP 回傳一致 |

# 策略訊號回測器

給原本自己爬證交所、或付費接資料 API 的開發者。每天晚上把 Wistock 的策略選股名單收進你自己的 SQLite，累積幾週之後，算出「訊號出現後第 1／5／10／20 個交易日」的報酬，跟 0050 同期比較，輸出 `signals.csv`（餵給你自己的回測系統）和一頁 `report.html`（內嵌 SVG，不用外部套件）。

![示範報告（假資料）](docs/report-demo.png)

## 先看成品（不用登入）

```bash
python backtest.py --demo        # 用內建的假資料，輸出 out/demo/report.html 與 signals.csv
```

報告最上面會標「示範資料」。股號是 `DEMO01` 這種假代號，訊號是隨機挑的，所以報酬看起來像雜訊，這是刻意的。

## 一定要先知道：名單只有當天，要每天累積

| 想要的資料 | 實際能拿到 |
|---|---|
| 策略選股名單（`run_strategies`） | **只有最新一個交易日**，不能查過去哪一天的名單。今天不收，就永遠少一天。 |
| 個股日 K（`stock_price_history`） | 最多近 122 個交易日；帶 `date` 查更早的日期回空的 |
| 主力買賣超、籌碼集中度（`stock_angle`） | 只有近 8 個交易日 |
| 券商買超前 10 名（`stock_table`） | 只有當天 |
| 更新時間 | 每個交易日約 22:30 更新完 |

所以：

- **第一天只會有 1 天的訊號，報酬要等之後幾天才算得出來。** 第 1 日報酬隔天就有，第 20 日報酬要等 20 個交易日。沒到期的訊號在報告裡標「尚未到期」，不會算進平均。
- 回測至少每 100 個交易日跑一次（價格一次最多拿 122 個交易日；每晚排程順手跑就不會漏）。
- 報告上方會寫「樣本太少」直到已到期的訊號有 30 筆以上；就算有 30 筆，同一天、同一檔連續幾天出現的訊號也彼此不獨立，別當成獨立樣本。
- 部分策略只給前 20 名，排在後面的股票算不到命中，交集會偏少。回傳的 `母體說明` 會原文存進資料庫，也會放在報告上方（黃色框）。
- 回傳只說「命中幾個策略」（例如 `2/3`），沒有說是哪幾個，所以 `strategies_json` 存的是當天查詢用的策略清單。
- 名單包含 ETF（債券 ETF 也在）。要排掉可以在 CSV 用代號開頭 `00` 過濾，見下方 pandas 範例。

## 開始

需要 Python 3.10 以上，以及已開通 MCP 的 Wistock 帳號（[免費開通](https://www.wistock.ai/mcp/?src=dev)，再送 30 天進階版）。登入與授權換新直接重用 [`../python-automation/wistock_client.py`](../python-automation/README.md)，不會再複製一份。

```bash
python -m venv .venv && . .venv/bin/activate     # Windows：.venv\Scripts\activate
pip install -r requirements.txt
python ../python-automation/wistock_client.py login    # 只有第一次要開瀏覽器
python collect.py                                       # 收今天的名單（要在資料更新完之後，約 22:30 以後）
python backtest.py                                      # 補抓價格、算報酬、輸出到 out/
```

第一天跑完會看到：

```
收錄 2026-12-16：28 檔達到「命中 ≥ 2」（命中至少 1 個的有 148 檔，查詢 3 個策略）；累積 1 天
```

`backtest.py` 還沒有已到期的訊號時，報告會是一堆「尚未到期」，這是正常的。想知道累積到哪裡，隨時可以看：

```bash
python backtest.py --status      # 不連線、不產生報告；加 --demo 可以先看假資料的樣子
```

```
示範資料（假資料）
已收 63 個交易日（2026-09-08 至 2026-12-07）
中間漏收 2 天：09/24、10/27（名單過了就查不到，補不回來）
持有  1 日：已到期 281／288 筆
持有  5 日：已到期 264／288 筆
持有 10 日：已到期 235／288 筆
持有 20 日：已到期 190／288 筆
```

報告最上面的「累積進度」是同一份資訊。漏收的日子補不回來，但至少你會知道少了哪幾天。

## 排程

資料約 22:30 更新完，請排在交易日 **23:00** 收錄，接著跑回測：

```cron
0 23 * * 1-5  cd /你的路徑/signal-backtest && { .venv/bin/python collect.py; .venv/bin/python backtest.py; } >> run.log 2>&1
```

收錄失敗時仍會跑回測，這樣報告的「累積進度」才看得出漏了哪一天。Windows 用「工作排程器」依序執行 `.venv\Scripts\python.exe collect.py` 與 `backtest.py`。主機要是台北時區；不是的話請自行換算。

結束代碼：`0` 正常（包含「資料日期沒變，還沒有新資料」，不會重複寫入）、`1` 查詢失敗或內容不能用（原因印在標準錯誤）、`2` 設定檔有問題、`3` 要重新登入。收盤價個別查不到時，名單仍會存起來（過了就查不到），但程式以 `1` 結束提醒你，回測時會再補價格。

## 設定

不放設定檔就用內建預設：三個籌碼／券商類策略（`MajorBrkTopNContBuy` 主力連續買超、`HighWinBrokerNetBuyRank` 高勝率券商買超排名、`TopProfitBrokerNetBuyRank` 獲利最佳券商買超排名），至少命中 2 個，只看個股（排除 ETF）。要改就複製範例：

```bash
cp config.example.json config.json
python collect.py --config config.json
```

| 欄位 | 說明 |
|---|---|
| `strategies` | 策略的 `trick_key`，至少 2 個。完整清單：`python ../python-automation/wistock_client.py call list_strategies` |
| `min_hits` | 至少命中幾個才算訊號（1 到策略數） |
| `global_filters` | 跨策略的硬條件。預設 `[{"欄位": "市值", "op": "gt", "值": 0}]`＝只留個股（ETF 沒有市值；籌碼類策略常把債券 ETF 列進來，混著算會把報酬拉偏）。要加條件就寫進同一個陣列，例如再加 `{"欄位": "市場別", "op": "eq", "值": "上市"}`；要連 ETF 一起看就改成 `null`。欄位名稱用 `get_global_columns` 查 |
| `db` | SQLite 檔案，相對路徑以設定檔所在資料夾為準 |
| `benchmark` | 基準，預設 0050 |

**換策略組合或門檻之後，舊的訊號不會重算**（當天名單過了就查不到）；每一天用的策略都存在 `runs` 表裡，想分開看就用不同的 `db` 檔。

## 輸出

`out/signals.csv`（UTF-8，Excel 直接開得了）：每一列一個訊號。

| 欄位 | 說明 |
|---|---|
| `day`、`code`、`name`、`hits` | 訊號日、股號、股名、命中策略數 |
| `entry_close` | 訊號當天收盤，當進場價 |
| `ret_1d`、`ret_5d`、`ret_10d`、`ret_20d` | 之後第 N 個交易日收盤相對進場價的報酬（%）；**空白＝尚未到期或缺價格** |
| `bench_ret_*` | 同一段期間 0050 的報酬（%） |

這份 CSV 可以直接餵給 backtrader、vectorbt 或你自己的回測系統：每一列就是「哪天、哪一檔出現訊號」，進出場規則你自己定。

```python
import pandas as pd

df = pd.read_csv("out/signals.csv", encoding="utf-8-sig", dtype={"code": str}, parse_dates=["day"])
df = df[~df["code"].str.startswith("00")]          # 排除 ETF
done = df.dropna(subset=["ret_5d"])                # 只看已到期的
print(len(done), done["ret_5d"].mean(), (done["ret_5d"] - done["bench_ret_5d"]).mean())

# 轉成「日期 × 股號」的進場訊號表，可以對齊你自己的收盤價表再丟進回測套件
entries = df.pivot_table(index="day", columns="code", values="hits", aggfunc="max").notna()
```

`out/report.html`：單一檔案，雙擊就能開。內容有資料期間與累積天數、母體不完整說明、累積進度（漏收日與各持有天數到期筆數）、各持有天數的平均報酬（對照 0050）與勝率長條圖、每日命中檔數折線、最近 30 筆訊號。

## 報酬怎麼算（以及它的限制）

- 報酬 = 第 N 個交易日收盤 ÷ 進場價 − 1。交易日用 0050 的交易日曆數；該檔那天停牌就沿用前一個收盤；價格抓不到那天就標「缺價格」，不會用舊價格頂替。
- **進場價是訊號當天收盤，但資料要到晚上才出來，實際最快隔天才買得到**，所以數字偏樂觀。沒有扣手續費與證交稅，沒有還原除息。
- 平均是每筆訊號等權重；勝率是報酬大於 0 的比例；「贏過 0050」是報酬大於同期 0050 的比例。
- 這是資料整理，不是投資建議，過去的表現不代表未來。

## 測試

```bash
python -m unittest -v test_backtest      # 不連網路；測試資料在 fixtures/，是依 Wistock 回傳結構合成的假資料
```

沒裝 mcp 套件時，只跳過連線那一組。

## 檔案

| 檔案 | 用途 |
|---|---|
| `collect.py` | 每晚收錄：抓完所有分頁、以資料日期為鍵存進 SQLite、同日不重複 |
| `backtest.py` | 補價格、算報酬、輸出 CSV 與 HTML；`--demo` 用假資料 |
| `store.py` | 日期驗證、設定檔、資料表、連線（重用 python-automation 的登入） |
| `report.py` | 產生 `report.html` |
| `demo_data.py` | `--demo` 用的假資料 |
| `fixtures/` | 測試用的合成資料，結構與 MCP 回傳一致（策略清單、分頁選股名單、含「母體不完整」的名單、日 K）。股號是 `SYN001`／`SYNE01` 這類虛構代號，價格是隨機漫步；只有基準代號沿用預設的 `0050`，價格同樣是假的，不是真實股價或選股結果 |

## 使用限制

- 資料限個人使用，不得轉售、整批下載或公開散布。請只查你需要的股票，並一檔一檔查（程式本來就是這樣做）。
- 盤後資料，沒有盤中即時報價。
- 這是範例，不是正式產品，內容也不是投資建議。

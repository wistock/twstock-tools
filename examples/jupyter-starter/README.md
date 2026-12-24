# Jupyter 筆記本範本：Wistock MCP 資料一行變 pandas DataFrame

給原本自己爬證交所、或付費接資料 API 的 Python 開發者。登入一次，MCP 的資料一行就變成 pandas DataFrame，接著用你熟的工具分析。附一本 5 段分析的筆記本（日 K 與均線、多檔毛利率、三大法人、全市場排名、多策略交集選股），每段都是「說明 → 程式 → 圖」。

![日 K、均線與成交量](docs/kline.png)

## 三步開始

需要 Python 3.10 以上，以及已開通 MCP 的 Wistock 帳號（[免費開通](https://www.wistock.ai/mcp/?src=dev)，再送 30 天進階版）。登入與授權換新直接重用 [`../python-automation/wistock_client.py`](../python-automation/README.md)，不會再複製一份。

```bash
pip install -r requirements.txt                          # 建議先 python -m venv .venv 並啟用（Windows：.venv\Scripts\activate）
python ../python-automation/wistock_client.py login      # 只有第一次要開瀏覽器登入並同意
jupyter lab                                              # 在這個資料夾執行；打開 starter.ipynb，從上到下按 Shift+Enter
```

筆記本第一格會檢查連線：

- **還沒登入**：訊息會告訴你執行上面第二行，登完回來重跑那一格。
- **帳號還沒開通 MCP，或級別不含這項功能**：訊息裡有[免費開通](https://www.wistock.ai/mcp/?src=dev)的連結（再送 30 天進階版，每個帳號一次）；有其他問題，請洽 [Wistock 官方 LINE `@wistock`](https://line.me/R/ti/p/%40wistock)。
- 成功會印出「已連線…；最新資料日期 …」。

## 一定要先知道：資料的限制

| 想要的資料 | 實際能拿到 |
|---|---|
| 個股日 K（`price`） | 最多近 122 個交易日；更早的查不到 |
| 籌碼數列（`chart` 的三大法人、主力、散戶…） | 只有近 8 個交易日 |
| 券商買賣超分點（`broker_table`） | 只有最新一個交易日的前幾名 |
| 策略選股名單（`strategies`、`strategy`） | **只有最新一個交易日**，不能查過去哪一天的名單；要回測得自己每天存（見 [`../signal-backtest`](../signal-backtest/README.md)）。有些策略資料只提供前 20 檔，排在後面的股票算不到命中，交集會偏少 |
| 全市場排名（`rank`） | 最新一個交易日 |
| 財報／季度比率 | 近幾季（預設 8 季） |
| 更新時間 | 每個交易日約 22:30 更新完；盤後資料，**沒有盤中即時報價** |

兩個你會在圖上看到的現象，不是程式壞了：

- **不同資料的「資料日期」可能差一天**：例如法人比重到 12-16、主力買賣超已經有 12-17。圖底標的是這張圖用到的所有日期；單檔的圖，總標題都有股名與股號（沒有中文字型時只有股號），不會只挑新的那個。
- **季資料沒有「資料日期」**：`compare_charts` 回傳的是季別，所以圖底標「最新一期：2026Q3」。

## 筆記本裡的 5 個分析

| 段落 | 做什麼 | 用到的函式 |
|---|---|---|
| 1. 日 K 加均線與成交量 | 近 90 個交易日的 K 棒（紅漲綠跌）、5／20／60 日均線、成交量 | `price` |
| 2. 多檔近 8 季毛利率與營益率 | 最多 4 檔同一張圖比較，並列出最新一季的三率 | `compare_charts` |
| 3. 三大法人與主力近期買賣超 | 外資／投信／自營商（避險）每日買賣超占成交量比重、主力買賣超、券商買超賣超前 5 名 | `chart`、`broker_table` |
| 4. 全市場排名 | 成交量前 20 名，以及這 20 檔分布在哪些類股；另一格示範換欄位、換市場 | `rank` |
| 5. 多策略交集選股，再接健檢與價格 | 3 個策略命中至少 2 個的個股（今天沒有就放寬到 1 個），取第一檔畫近 122 日收盤價與健檢三面向分數 | `strategies`、`price`、`health` |

![三率比較](docs/margins.png)
![三大法人與主力](docs/chips.png)
![全市場排名](docs/rank.png)

你跑出來的圖是執行當天的真實資料（圖底有標日期），每天打開都會不一樣；這份 README 裡的四張圖則是用虛構資料畫的（`python make_docs.py`）。圖是 matplotlib 畫的，不需要額外的繪圖套件。

## 在程式裡用

```python
import wistock_df as wd

# Jupyter（支援 top-level await）
df = await wd.price("2330")

# 一般 .py 腳本：同樣的函式，不用 await
df = wd.sync.price("2330")
ratios = wd.sync.compare_charts(["2330", "2454"], "Profit")
hits = wd.sync.strategies(["MajorBrkTopNContBuy", "PriceNewRecord"], min_hits=2)
```

- Notebook 每個函式各自連線一次（約 1.5 秒），不用管連線。腳本要連續查很多次，可以包一層 `async with wd.session():` 共用同一條連線。
- 在 Jupyter 裡用 `wd.sync` 會告訴你「請改用 await」，不會卡住。
- **一檔一檔查**，不要用迴圈整批下載全市場（見最後的使用限制）。

所有回傳都是一般的 pandas 表：`df.to_csv()`、`df.to_parquet()`，或餵給 vectorbt、backtrader、scikit-learn。

## DataFrame 欄位

固定欄位用英文；策略自己的額外欄位（`strategy()`）維持中文原名，因為每個策略不同。日期是 `datetime64`，數字是 `float`，缺值是 `NaN`；帶單位的字串（`202461.0張`、`-10.0%`、`1.13億`）會拆成數字，單位放在 `df.attrs["unit"]`。

每個 DataFrame 都有 `df.attrs["source"]`（`"Wistock"`）與 `df.attrs["data_date"]`（資料日期；季資料沒有時是 `None`，改看 `df.attrs["last_period"]`），畫圖時標在圖上。

| 函式 | 欄位 | 說明 |
|---|---|---|
| `lookup(stock)` | （一個 dict）`code, name` | 股號與股名，例如 `{"code": "2330", "name": "台積電"}`。價格、籌碼的表不帶股名，畫單檔圖要在標題標是哪一檔時用 |
| `price(stock, recent=122)` | `date, ref_price, open, high, low, close, change, change_pct, volume` | 日 K，由舊到新。`volume` 單位是張；`change_pct` 是 % |
| `financials(stock, statement="income", recent=8)` | `stock, date, period, item, value` | 財報長表（`income` 損益／`balance` 資產負債／`cashflow` 現金流量）。`date` 是該季最後一天，`period` 是 `2026Q3`；金額單位億元，每股盈餘是元。ETF 沒有財報，回空表 |
| `chart(stock, option)` | `stock, date, period, item, unit, value` | 一張線圖的數列，長表。`option` 例如 `Profit`（毛利率等）、`ExternalRatio`（三大法人）、`MajorNetBuy`（主力）、`RationNetTrade`（散戶）、`Revenue`（月營收年增與月增）；完整清單見 `stock_chart` 工具說明。`period` 是原始標籤（`2026Q3`、`2026-12-08`、`2026年11月`），`date` 是該期最後一天 |
| `compare_charts(stocks, option="Profit")` | 同 `chart` | 多檔疊同一個指標，`stock` 是股名；一次最多 4 檔，超過自動分批；`df.attrs["compared"]` 是實際比較的股名 |
| `broker_table(stock, side="buy")` | `side, broker_id, broker, lots, avg_price, amount_mn` | 券商買超（`buy`）或賣超（`sell`）前幾名，只有最新一天。`lots` 單位張、賣超也是正數（方向看 `side`）；`amount_mn` 單位百萬元 |
| `rank(column, order="desc", top=20, market=None)` | `rank, code, name, industry, value` | 全市場依某一欄排名。`column`：市值、收盤價、漲跌、漲跌幅、成交量、成交金額、當沖比率、外資、投信、自營商、自營商避險買賣超、籌碼集中度；`market` 可填 `上市`、`上櫃`；`top` 最多 200，超過 20 自動翻頁。`attrs`：`unit`、`total`（排得進來的總檔數） |
| `strategies(trick_keys, min_hits=None, global_filters=None)` | `code, name, industry, hits, total` | 多策略命中數；只回 `hits >= min_hits` 的個股（`min_hits` 等於策略數就是交集）。`attrs`：`matched`、`candidates`、`note`（母體說明，有就要跟結果一起講）、`incomplete`（只取得前幾名的策略） |
| `strategy(trick_key, top=20, filters=None, global_filters=None, sort_by=None)` | `code, name, industry` ＋該策略自己的欄位 | 單一策略的符合清單；`attrs`：`matched`、`units` |
| `health(stock)` | `facet, score, max_score, strength` | 健檢三面向分數；`attrs`：`total_score`、`total_max`、`verdict`（總評）、`data_date`（健檢日期，可能比價格早一天） |
| `check()` | （一行文字） | 連線檢查，見上面〈三步開始〉 |

股票參數可以給股號（`"2330"`）或股名（`"台積電"`）。策略代號（`trick_key`）用 `python ../python-automation/wistock_client.py call list_strategies` 查。三大法人那一組：`外成比`、`投成比`、`自成比(避險)` 是外資、投信、自營商（避險）當日買賣超占成交量的比重（%），由 Wistock 算好，正數是買超、負數是賣超；分母是 Wistock 的口徑，和你自己拿當日成交量去除會略有差異。

### 錯誤怎麼分

| 例外 | 意思 | 怎麼辦 |
|---|---|---|
| `LoginRequired`（`wd.LoginRequired`） | 還沒登入或登入失效 | 執行 `python ../python-automation/wistock_client.py login` |
| `wd.NeedAccess` | 帳號沒開通 MCP，或級別不含這項功能 | 訊息裡有免費開通連結 |
| `wd.WistockDataError` | 回傳的內容不能用：查無此股、缺欄位、日期或數字格式壞掉、`compare_charts` 少比了幾檔、分頁途中資料剛好更新 | 訊息會寫是哪個工具、哪個欄位；伺服器的說明（例如「查無歷史股價」）會附在後面 |
| `ValueError` | 你傳的參數不合法（空的股名、`top=0`…） | 在送出前就擋下，沒有送出任何查詢 |

只有「查得到、但那個條件下本來就沒有資料」才會回空表：ETF 沒有財報、今天沒有股票同時命中你的交集。這時表的欄位與型別都在，`df.empty` 是 `True`。

## 中文字型

圖上的中文需要電腦裝有中文字型。`chart_style.setup()` 會依序找：Microsoft JhengHei（Windows 內建）、PingFang TC／Heiti TC（macOS 內建）、Noto Sans CJK TC、文泉驛等，找到就用，並印出「圖表字型：…」。

**找不到時不會變成一排方框**：圖上的文字改成英文，股名改標股號，並印出一行提示。要顯示中文：

- Linux：`sudo apt install fonts-noto-cjk`，然後重新啟動 Jupyter 的 kernel（選單 Kernel → Restart）。
- 已經裝了但沒被找到：指定字型名稱，`chart_style.setup("你的字型名稱")`，或先設環境變數 `WISTOCK_FONT`。你指定的字型找不到時會直接報錯，不會悄悄換成別的。
- 查這台電腦有哪些常見中文字型：`chart_style.installed_cjk()`。
- 如果 matplotlib 剛裝好字型卻還是找不到，刪掉它的字型快取（`python -c "import matplotlib; print(matplotlib.get_cachedir())"` 印出的資料夾裡的 `fontlist-*.json`）再重開。

## 把它改成你的

- 換股票：改每段最上面的 `STOCK`、`STOCKS`、`KEYS`。
- 換指標：`chart()` 的 `option` 換成別的圖表代號。
- 自己的指標：`price()` 回來就是一般表，`df.set_index("date")` 後用 pandas／TA-Lib／vectorbt 都行。
- 提交筆記本前清掉輸出（輸出裡有當天的資料數值，不該進版控；測試也會擋）：

```bash
jupyter nbconvert --clear-output --inplace starter.ipynb
```

## 測試

```bash
python -m unittest -v test_wistock_df test_chart_style test_notebook     # 不連網路
```

測試資料在 `fixtures/`，是依 Wistock 回傳結構合成的假資料（股號是 `SYN001` 這類虛構代號，股名、券商與數值都不是真的）；測的內容包含正常、空資料、欄位缺失與格式錯誤要丟例外、日期與數字轉換、分頁與分批。`test_notebook` 檢查 `starter.ipynb` 沒有輸出與執行紀錄、程式語法正確、用到的函式都存在、每張圖都標資料來源。需要 pandas；沒裝 matplotlib 時，只跳過畫圖那一組。

## 檔案

| 檔案 | 用途 |
|---|---|
| `starter.ipynb` | 筆記本：連線檢查加 5 段分析（放進版控時不含輸出） |
| `wistock_df.py` | MCP 回傳轉 DataFrame：非同步函式加 `wd.sync` 同步版；解析函式不連網路、可單獨測 |
| `chart_style.py` | 中文字型選擇、找不到時改英文、圖底標資料來源與日期 |
| `requirements.txt` | 使用：mcp、pandas、matplotlib、jupyterlab（`requirements-test.txt` 只含跑測試要的兩個） |
| `fixtures/` | 測試用的合成資料，結構與 MCP 回傳一致 |
| `docs/` | README 的圖（虛構資料） |
| `make_docs.py` | 用虛構資料重畫 `docs/` 的圖 |

## 使用限制

- 資料限個人使用，不得轉售、整批下載或公開散布。請只查你需要的股票，並一檔一檔查。
- README 裡的圖用虛構資料畫成，只用來示範圖的樣子。
- 盤後資料，沒有盤中即時報價。
- 這是範例，不是正式產品，內容也不是投資建議。

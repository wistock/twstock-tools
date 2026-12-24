# 用 Python 排程呼叫 Wistock MCP

給原本就用 API 抓台股資料、自己跑程式或排程的人。不需要 AI，也不需要爬蟲：登入一次，之後每天自動查、自動比對，有變化才通知你。

| 檔案 | 用途 |
|---|---|
| `wistock_client.py` | 登入、自動換新授權、呼叫任何一個工具 |
| `daily_chip_alert.py` | 範例：查自選股的主力買賣超與籌碼集中度，達到條件就提醒，並產生圖表與 CSV |

## 開始

需要 Python 3.10 以上，以及已開通 MCP 的 Wistock 帳號（[免費開通](https://www.wistock.ai/mcp/?src=dev)，再送 30 天進階版）。

```bash
python -m venv .venv && . .venv/bin/activate     # Windows：.venv\Scripts\activate
pip install -r requirements.txt
python wistock_client.py login                   # 只有第一次要開瀏覽器
python daily_chip_alert.py                       # 查自選股；也可以接代號：2330 2454
```

輸出長這樣，圖表在 `reports/<資料日期>.html`：

```
籌碼警報　資料日期 2026-12-16
聯發科（2454）：主力連 4 日賣超
資料來源：Wistock（不是投資建議）
```

## 排程

資料約晚上 10:30 更新完，請排在交易日 **23:00**。

```cron
0 23 * * 1-5  cd /你的路徑/python-automation && .venv/bin/python daily_chip_alert.py >> run.log 2>&1
```

Windows 用「工作排程器」執行 `.venv\Scripts\python.exe daily_chip_alert.py`。主機要是台北時區；不是的話請自行換算。

結束代碼：`0` 正常（包含還沒有新資料）、`1` 有股票查詢失敗、`2` 沒有股票可查、`3` 要重新登入。

## 通知

設定 `NOTIFY_CMD`，程式會把文字摘要從標準輸入交給它：

```bash
NOTIFY_CMD="curl -s --data-binary @- https://ntfy.sh/你自己的頻道" python daily_chip_alert.py
```

## 改成你自己的

```bash
python wistock_client.py tools                                       # 有哪些工具
python wistock_client.py call stock_snapshot '{"stock": "2330"}'   # 先看真實回傳再寫程式
```

```python
from wistock_client import call, connect

async with connect() as client:
    data = await call(client, "stock_angle", {"stock": "2330", "facet": "估值"})
```

沒有瀏覽器的主機：在自己電腦登入後，把 `~/.wistock-python/oauth-chat.wistock.ai.json` 複製過去（權限 600）。同一份授權不要同時放在兩台機器上用，換新之後另一台會失效。

## 使用限制

- 資料限個人使用，不得轉售、整批下載或公開散布。請只查你需要的股票，並一檔一檔查。
- 盤後資料，沒有盤中即時報價。
- 這是範例，不是正式產品，內容也不是投資建議。

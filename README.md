# 台股小工具：Wistock MCP 應用範例

**用一句中文問台股，拿到帶日期的真實盤後數據、圖表和自動化程式。**
券商分點、大戶持股、本益比河流、月營收年增、量化選股，這些資料散在好幾個網站；[Wistock MCP](https://chat.wistock.ai/mcp) 每天整理好，你的 AI 或你的程式接上一個網址就能用。這個 repo 是一組**開源範例**，看完之後，做出你自己的。

![台股晴雨表示範：自選股健檢、籌碼、估值與選股（虛構資料）](apps/market-barometer/demo/demo.gif)

| 我想要… | 從這裡開始 | 要登入嗎 |
|---|---|---|
| **先看成品** | [25 秒示範影片（有配樂）](apps/market-barometer/demo/demo.mp4)，或在自己電腦跑一份假資料報告：<br>`git clone https://github.com/wistock/twstock-tools`<br>`cd twstock-tools/examples/signal-backtest`<br>`python3 backtest.py --demo`（Windows 打 `python`） | 不用 |
| **在 Claude 裡直接問** | 照〈[裝進 Claude](#裝進-claude不用下載程式)〉。Claude Code 一行：<br>`/plugin install tw-stock-charts --marketplace wistock/twstock-tools` | 要，免費 |
| **寫自己的程式** | [Python 排程](examples/python-automation/README.md)、[Jupyter 筆記本](examples/jupyter-starter/README.md)、[訊號回測](examples/signal-backtest/README.md)、[AI 盤後研究員](examples/ai-researcher/README.md) | 要，免費 |
| **開一個儀表板** | [台股晴雨表](#直接用)：自選股健檢、籌碼、估值、選股 | 要，免費 |

> **[免費開通，再送 30 天進階版](https://chat.wistock.ai/invite/mcp?code=WMCP-DEV&utm_source=github&utm_medium=developer&utm_campaign=mcp-invite-2701)**｜[圖文教學](https://www.wistock.ai/mcp/?src=dev)
> 用 Wistock 帳號登入、看完條款勾選就開通，不用綁卡；每個帳號可體驗一次，名額有限。

示範影片與圖片裡的股票和數值都是虛構的。覺得有用可以按 Star 收藏，之後有新範例比較好找；想要什麼範例或想投稿，看 [CONTRIBUTING.md](CONTRIBUTING.md)。

**最近更新**

- 訊號回測器加上「累積進度」：收了幾天、漏了哪幾天、第一筆報酬還要等多久（`python3 backtest.py --status`）
- 新範例：[MCP 連線健檢](examples/connection-check/README.md)，一個指令找出連不上的原因

> ⚠ **這是範例，不是正式產品。使用前請先看〈[免責聲明](DISCLAIMER.md)〉，下載或使用即表示同意。**
> - 本專案是 Wistock MCP 的**開源應用範例**，公開給大家參考、使用與修改；**不是 Wistock 推出的正式產品，Wistock 不對它背書，也不負使用上的任何責任。**
> - 畫面上的分數、燈號、選股與 AI 解說都是程式自動產生的示範，**不構成投資建議**。
> - 範例中串接的證交所等其他公開資料，也只是參考寫法；要不要用、要不要換成其他資料來源，請自行評估風險並遵守各來源的使用條款。

## Wistock MCP 有什麼資料

| 想知道 | 工具 | 拿到什麼 |
|---|---|---|
| 這檔體質好不好 | `stock_health` | 健檢總分，基本面／技術面／籌碼面逐項符不符合，加上總評 |
| 某一面怎麼看 | `stock_angle` | 選一個面向（籌碼、獲利成長、技術、估值、體質），回傳重點、依據的數字（帶日期）與整組圖表資料 |
| 誰在買、誰在賣 | `stock_angle`（籌碼）、`stock_table` | 大戶與散戶持股變化、三大法人、**券商分點買賣超、隔日沖** |
| 貴不貴 | `stock_angle`（估值） | 本益比河流：現價落在這檔自己歷史區間的哪一段 |
| 業績有沒有在成長 | `stock_angle`（獲利成長）、`stock_financials` | 月營收與年增率、EPS、財報三表 |
| 幫我選股 | `list_strategies`、`run_strategy`、`run_strategies` | **現成的量化選股策略**（籌碼、財報、價量、估值），可加條件、可取多策略交集 |
| 同業比一比 | `compare_charts` | 最多 4 檔把同一個指標疊在一起看，例如毛利率與營益率、營收、EPS、籌碼集中度 |
| 全市場排名 | `rank_stocks` | 依任一欄排序，例如成交量、漲幅、外資買超 |
| 族群與 ETF | `industry_info`、`etf_list`、`etf_profile` | 類股、產業、概念股的成分與強弱；ETF 介紹、配息與技術讀數 |
| 走勢與價格 | `stock_kline`、`stock_chart`、`stock_price_history`、`stock_snapshot` | K 線加技術指標、單一指標線圖、歷史日 K、當日數字 |
| 我的自選股 | `list_watchlist`、`add_to_watchlist`、`remove_from_watchlist` | 和 Wistock 網站同一份，讀寫同步 |

- **AI 直接會用**：每支工具的說明都是寫給 AI 看的，包括什麼時候用、參數怎麼填、不要跟哪一支搞混。接上之後，用中文問就會自己挑工具。
- **一次登入**：標準 OAuth，用你自己的 Wistock 帳號授權，不必申請金鑰。
- **使用權限**：依 Wistock 會員級別開放；工具清單與內容以實際連線看到的為準。還沒開通的帳號，可以先[免費開通](https://chat.wistock.ai/invite/mcp?code=WMCP-DEV&utm_source=github&utm_medium=developer&utm_campaign=mcp-invite-2701)（免費使用、不用綁卡，再送 30 天進階版，每個帳號一次）；有其他問題，請洽 [Wistock 官方 LINE `@wistock`](https://line.me/R/ti/p/%40wistock)。
- **資料時間**：盤後資料，每天收盤後更新；**不含盤中即時報價**。

## 四種用法，挑一種開始

1. **最快：在你自己的 AI 裡用**。Claude 使用者直接裝下方〈裝進 Claude〉的外掛「台股圖表分析」；其他支援遠端 MCP 的 AI 工具（ChatGPT 開發者模式、Cursor…）加入 `https://chat.wistock.ai/mcp`，登入後直接問：「幫我健檢台積電」「最近外資在買哪個類股」「找出籌碼集中又被低估的股票」。
2. **寫程式：用共用元件 `@stocktools/kit`**。登入、呼叫工具、權限引導都寫好了，`npm run new-app -- my-tool` 一行就有一個能登入、能查健檢的最小網頁，見下方〈做一個新工具〉。
3. **排程自動跑：用 Python**。原本就在接 API 抓資料的人，看 [`examples/python-automation`](examples/python-automation/README.md)：登入一次，之後每天自動查、有變化才通知，不需要 AI。要驗證選股策略有沒有用，看 [`examples/signal-backtest`](examples/signal-backtest/README.md)：每晚把當天的策略名單存進 SQLite，累積後算出訊號之後 1／5／10／20 日的報酬並對照 0050，輸出 CSV 與報告。想要每晚自動篩出多策略交集、讓 AI 只根據查到的數字寫三行理由並推到手機，看 [`examples/ai-researcher`](examples/ai-researcher/README.md)：理由裡的每個數字都由程式核對出處，AI 編造的就不送。習慣用 Jupyter 與 pandas 分析的人，看 [`examples/jupyter-starter`](examples/jupyter-starter/README.md)：登入一次，MCP 的資料一行變成 DataFrame，附 5 段分析筆記本（日 K 均線、多檔毛利率、三大法人、全市場排名、多策略交集選股）。
4. **先看成品：跑台股晴雨表**。照下方〈直接用〉三步裝好，打開就是你自選股的每日健檢、籌碼、估值、選股儀表板。

**第一次接，或不確定哪裡壞掉？** 先跑 [`examples/connection-check`](examples/connection-check/README.md)：一個指令逐項檢查連線、登入與權限，產出一頁可以貼給別人看的診斷報告（不含授權資料與自選股名單）。

## 裝進 Claude（不用下載程式）

本 repo 也是一個 Claude 外掛市集。裝「**台股圖表分析**」（`tw-stock-charts`）會一次得到 Wistock MCP 連線和 9 個出圖技能，之後我們更新，你的 Claude 也會跟著更新。

**Claude 網頁版／桌面版**

1. 打開 Claude 的**外掛程式（Plugins）**頁：網頁版直接開 <https://claude.ai/customize/plugins>；桌面版看左邊選單的 **Plugins**，沒有的話選 **Customize** 再選 **Plugins**。按 **新增（Add）** → **新增市集（Add marketplace）**，輸入 `wistock/twstock-tools`，選「使用」後按 **同步**。
2. 點「台股圖表分析」→ **新增**，再按 `wistock` 那一列的 **連接**。跳出「新增自訂連接器」設定視窗時不用改，往下捲按 **新增**；接著登入 Wistock；第一次使用會先出現加送的 30 天進階版（到期自動回到免費版，不會扣款），看完條款勾選、按「開始 30 天免費體驗」，再按「同意並連線」。
3. 開新對話說「幫我做台積電 2330 的個股戰情卡」。第一次會問能不能使用 Wistock 的工具，按 **一律允許**。
4. 打開這個市集的 **Sync automatically**，以後有新版會自動同步。

Claude 免費版也能用：就算已經手動加過其他自訂連接器，仍可透過外掛安裝。但外掛裡的 Wistock 連線本身就是自訂連接器，免費版裝好後就不能再手動新增其他自訂連接器，要加其他 MCP 也只能透過外掛。免費版用量有限，連續做幾張大圖後可能要等幾小時。

**Claude Code**

```
/plugin install tw-stock-charts --marketplace wistock/twstock-tools
```

（舊版 Claude Code 用兩行：`/plugin marketplace add wistock/twstock-tools`，再 `/plugin install tw-stock-charts@twstock-tools`。）
裝完執行 `/mcp` 選 `wistock` 登入。要自動更新：`/plugin` → **Marketplaces** → `twstock-tools` → 開啟 auto-update；沒開的話用 `/plugin marketplace update twstock-tools` 手動更新。

**只想要連線、不要技能**：改裝 `wistock-mcp`，裡面只有 Wistock MCP 的雲端連線，其他都不加。已經裝「台股圖表分析」的人不用再裝，那個外掛已包含同一個連線。

```
/plugin install wistock-mcp --marketplace wistock/twstock-tools
```

已經用「連接器」手動加過 `https://chat.wistock.ai/mcp` 的人，裝外掛前先移除舊的，避免同一組工具出現兩份。

| 技能 | 直接這樣說 |
|---|---|
| 個股戰情卡 `stock-card` | 「幫我做 2330 的戰情卡」 |
| 同業比較 `peer-compare` | 「比較台積電、聯發科、聯電近 8 季三率」 |
| 籌碼偵探 `chip-detective` | 「台積電最近主力在買還是賣？」 |
| AI 智慧選股 `daily-picks` | 「幫我整理下一個交易日值得觀察的股票」 |
| 策略選股 `strategy-screen` | 「找 EPS 連續成長又有投信連買的股票，畫成泡泡圖」 |
| 族群輪動 `sector-heatmap` | 「半導體、金融、航運最近誰最強？」 |
| 自選股體檢 `watchlist-checkup` | 「幫我看自選股今天怎樣」 |
| ETF 比較 `etf-compare` | 「高股息 ETF 怎麼挑？」 |
| 魔鬼代言人 `devils-advocate` | 「我想買 2330，幫我找反對理由」 |

每張圖都標資料日期與「資料來源：Wistock」；圖表是資料呈現，不構成投資建議。圖表預設用 ECharts 畫；AI 的環境不能載入外部程式庫時（例如 Meta Muse），技能會改用內嵌 SVG 畫同樣的圖。另一個外掛 `market-barometer` 是給下方〈直接用〉的晴雨表搭配的，要先下載並啟動晴雨表。

## 直接用

### 1. 取得程式（二選一）

- **下載壓縮檔（建議）**：[**按這裡下載最新版 twstock-tools.zip**](https://github.com/wistock/twstock-tools/releases/latest/download/twstock-tools.zip)（也可到右側 **Releases** 找各版本），解壓縮到任一資料夾（路徑有中文也可以），進入 `twstock-tools/apps/market-barometer/`。
- **用 git**：`git clone https://github.com/wistock/twstock-tools`，再 `cd twstock-tools/apps/market-barometer`；之後要更新就在資料夾裡執行 `git pull`。

整個資料夾都要保留（`apps/` 會用到 `packages/` 裡的共用元件），不要只拿出 `apps/market-barometer`。

### 2. 安裝 Node.js 並啟動

需要 [Node.js](https://nodejs.org) 20.11 以上。**Windows 不用先裝**：雙擊 `start.bat` 時若還沒有 Node.js，會問你一次，按 Enter 同意就從 nodejs.org 下載官方 LTS 版、比對官方檢查碼後安裝（Windows 會跳出「是否允許變更」，按「是」）。macOS／Linux 請先自行安裝。然後雙擊（或執行）：

| 系統 | 檔案 |
|---|---|
| Windows | `apps/market-barometer/start.bat` |
| macOS | `apps/market-barometer/start.command` |
| Linux | `apps/market-barometer/start.sh` |

第一次會自動安裝（有 `package-lock.json` 時用 `npm ci`，裝的是發佈時測過的版本）並問你幾個問題，完成後開 <http://localhost:8787>。

其中「盤中即時報價（證交所）」**預設不開**：開啟後盤中會由你的電腦直接向證交所「基本市況報導」查詢大盤與自選股報價，僅供個人瀏覽、不得轉散布或商用；證交所[網站使用條款](https://www.twse.com.tw/zh/terms/use.html)對程式自動查詢有限制，開啟前請先閱讀。不開也能用盤後的選股健診室；之後想開可到設定頁 <http://localhost:8787/admin> 打勾。

### 3. 系統擋住不給開時

這些啟動檔沒有付費簽章，第一次開啟時作業系統可能會擋，確認是從本專案下載的再放行：

- **Windows（SmartScreen）**：出現「Windows 已保護您的電腦」時，按「**其他資訊**」→「**仍要執行**」。若解壓前就想避免：對下載的 zip 按右鍵 →「內容」→ 勾選「**解除封鎖**」→ 確定，再解壓縮。
- **macOS（Gatekeeper）**：出現「無法打開，因為它來自未識別的開發者」時，在 Finder 對 `start.command` **按右鍵（或 Control＋點按）→「打開」**，在跳出的視窗再按一次「打開」。macOS 15 以後若沒有「打開」可按：先雙擊一次讓它被擋，再到「系統設定」→「隱私權與安全性」，在下方找到 `start.command` 按「**仍要打開**」。若顯示「沒有執行權限」，在終端機執行 `chmod +x apps/market-barometer/start.command`。
- **Linux**：在終端機執行 `./apps/market-barometer/start.sh`（沒有執行權限時先 `chmod +x` 一次）。

## 範例清單

| 範例 | 位置 | 用到的 Wistock MCP 工具 | 說明 |
|---|---|---|---|
| 台股晴雨表 | [`apps/market-barometer`](apps/market-barometer/README.zh-TW.md) | `list_watchlist`、`stock_health`、`stock_angle`、`list_strategies`、`run_strategy` | 自選股健檢、籌碼、估值、營收、複合選股；另可選用證交所盤中報價做盤中戰情室 |
| MCP 連線健檢 | [`examples/connection-check`](examples/connection-check/README.md) | `list_watchlist`、`stock_snapshot`、`stock_health`、`list_strategies` | 只讀不寫，逐項回報成功、未登入、沒有權限、查不到資料、逾時或其他錯誤，附資料日期與下一步；輸出終端機表格與 Markdown 報告，另有 `--demo` 虛構資料示範 |
| Python 排程自動化 | [`examples/python-automation`](examples/python-automation/README.md) | `list_watchlist`、`stock_angle` | 每天查自選股的主力與籌碼集中度，達到條件才通知，附圖表與 CSV |
| Python 策略訊號回測器 | [`examples/signal-backtest`](examples/signal-backtest/README.md) | `run_strategies`、`stock_price_history` | 每晚收錄當天的策略選股名單（名單只有當天，要自己累積），算訊號後 1／5／10／20 日報酬並對照 0050，並標出漏收的日子與還沒到期的筆數；輸出 CSV 可接自己的回測系統，另有 `--demo` 假資料示範報告 |
| Python AI 盤後研究員 | [`examples/ai-researcher`](examples/ai-researcher/README.md) | `run_strategies`、`stock_health`、`stock_angle` | 每晚取多策略交集的前幾檔，查佐證數字整理成事實清單，請 AI（任何 OpenAI 相容服務或本機 Ollama）只根據清單寫三行理由與「哪個數字變了理由就不成立」；程式核對每個數字與引用，沒通過的不送；推送到 Telegram、Discord、Slack，附 `--no-llm`（不需要 AI key） |
| Jupyter 筆記本範本 | [`examples/jupyter-starter`](examples/jupyter-starter/README.md) | `stock_price_history`、`compare_charts`、`stock_chart`、`stock_table`、`rank_stocks`、`run_strategies`、`stock_health` | 資料轉 pandas DataFrame 的小模組（非同步加同步版），加一本 5 段分析的筆記本，圖標資料來源與日期；找不到中文字型時圖改英文 |
| 新工具範本 | [`templates/basic`](templates/basic) | `stock_health` | 能登入、能查個股健檢的最小網頁，複製一份就能改成你的工具 |

## 做一個新工具

```bash
npm run new-app -- my-tool
npm start -w my-tool
```

會得到一個能登入、能查個股健檢的最小網頁，改 `server.mjs` 的 routes 和 `index.html` 就是你的工具。

## 共用元件 `@stocktools/kit`

| 功能 | 用法 |
|---|---|
| 登入／登出（所有工具共用一次登入） | `login()`、`logout()`、`loggedIn()` |
| 連線、呼叫工具、自選股 | `connect()`、`call(mcp, 工具, 參數)`、`watchlist(mcp)`、`rows()`、`pool()` |
| 使用者自己的 AI | `loadLLM()`、`ask()`、`chat()`、`agent()`、`extractJson()` |
| 大盤狀況（可直接嵌進任何工具） | `createMarket()` 搭配 `web/market.js`、`web/market.css`；`enabled: () => false` 時完全不向證交所查詢（建議預設關閉、由使用者自己開啟） |
| 交易時段與休市日 | `tradingSession()`、`loadHolidays()` |
| 盤中報價與台北時間 | `quotes(代號)`、`taipeiNow()` |
| 本機網頁伺服器（手機金鑰、擋跨站、QR） | `createApp()`、`accessToken()`、`lanUrls()`、`qrSvg()` |
| 取得權限的引導、使用者換 logo | `ACCESS_GUIDE`、`saveLogo()`、`currentLogo()`、`resetLogo()` |
| 開機自動啟動、推播 | `autostart()`、`notify()` |
| 測試（假 Wistock，不需帳號） | `@stocktools/kit/testing` 的 `mockMcp()` |

兩件寫新工具時要知道的事：

- **使用權限**：帳號沒開通 MCP 或級別不夠時，`call()` 會拋出 `ToolError` 且 `e.needAccess` 為真。請顯示 `ACCESS_GUIDE`（取得權限的步驟與官方 LINE），不要只報錯、更不要當成空資料。
- **授權檔**：`~/.stocktools/oauth-<主機>.json`（例如 `oauth-chat.wistock.ai.json`；連不同站的授權分開存）。換新授權時有跨程式的鎖，所以多個工具可以同時開著。

## 開發

```bash
npm install
npm test -w @stocktools/kit
npm test -w market-barometer
npm run test:ui -w market-barometer   # 需先 npx playwright install chromium
```

## 授權、資料與免責

- **免責聲明**：見 [DISCLAIMER.md](DISCLAIMER.md)。下載、安裝或使用本專案，即表示同意。
- **程式**：MIT，以「現狀」提供，可自由使用、修改與再散布（請保留授權與免責聲明，且不得暗示修改版由 Wistock 推出或背書）。
- **資料**：不隨程式授權。Wistock MCP 的資料依你帳號的服務條款使用；證交所盤中報價是非官方公開介面，工具預設不查詢，由使用者看過說明後自己開啟。兩者都請視為**僅供個人使用，不得轉散布或商用**；要商用請先向資料提供者取得授權。

- **範例中的其他資料來源**（證交所盤中報價、證交所與櫃買中心 OpenAPI、GitHub API）只是參考寫法，與 Wistock 無關；請自行評估風險、遵守各來源條款，或換成你自己選的資料來源。

僅供學習參考，非投資建議。

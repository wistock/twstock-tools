# 台股小工具

免費開源、自己電腦上跑的台股小工具，加上一套共用元件，做新工具不必重寫登入與基礎建設。目前的資料來源是 [Wistock MCP](https://chat.wistock.ai/mcp) 與證交所盤中報價。

## 直接用

### 1. 取得程式（二選一）

- **下載壓縮檔（建議）**：到本專案 GitHub 頁面右側的 **Releases**，下載最新版的 `twstock-tools-v<版本>.zip`，解壓縮到任一資料夾（路徑有中文也可以）。
- **用 git**：`git clone <本專案的 GitHub 網址>`；之後要更新就在資料夾裡執行 `git pull`。

整個資料夾都要保留（`apps/` 會用到 `packages/` 裡的共用元件），不要只拿出 `apps/market-barometer`。

### 2. 安裝 Node.js 並啟動

裝好 [Node.js](https://nodejs.org) 20.11 以上，然後雙擊（或執行）：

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

| 範例 | 位置 | 說明 |
|---|---|---|
| 台股晴雨表 | [`apps/market-barometer`](apps/market-barometer/README.zh-TW.md) | 自選股健檢、籌碼、估值、營收、複合選股、盤中戰情室 |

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

## 授權與資料

- **程式**：MIT，免費自行使用。
- **資料**：不隨程式授權。Wistock MCP 的資料依你帳號的服務條款使用；證交所盤中報價是非官方公開介面，工具預設不查詢，由使用者看過說明後自己開啟。兩者都請視為**僅供個人使用，不得轉散布或商用**；要商用請先向資料提供者取得授權。

僅供學習參考，非投資建議。

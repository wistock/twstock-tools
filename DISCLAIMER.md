# 免責聲明

**下載、安裝、執行、修改或散布本專案的任何部分，即表示你已閱讀並同意本聲明。不同意請勿使用。**

## 1. 這是範例，不是正式產品

本專案（含台股晴雨表等所有工具、共用元件與範本）是示範「如何使用 Wistock MCP 資料源」的**開源範例程式**，公開給大家參考、使用與修改。

- 它**不是** Wistock 推出的正式產品或服務，Wistock 不對它背書，也不提供保證、維護或客服支援。
- 工具名稱、畫面與功能都只是示範寫法，可能隨時修改或停止更新。
- 程式依 [MIT 授權](LICENSE)以「現狀」提供，不附帶任何明示或默示的擔保。

## 2. 不構成投資建議

畫面上的分數、燈號、天氣比喻、選股結果、AI 解說等內容，都是程式依資料自動產生的示範，**不構成任何投資建議或買賣推薦**。程式與 AI 都可能出錯，請自行查證。投資有風險，一切決策與盈虧由你自行負責。

## 3. 使用風險由你自行承擔

在法律允許的最大範圍內，Wistock 與本專案貢獻者不對下列事項負責，包括因此造成的任何直接或間接損失：

- 本工具與其資料的正確性、完整性、即時性、可用性；
- 使用或無法使用本工具，例如程式錯誤、資料延遲或錯誤、電腦或帳號設定問題；
- 第三方服務（資料來源、AI 模型服務、作業系統排程等）的中斷、變更或收費；
- 你自行修改、部署、對外分享或再散布本工具後的任何結果。

## 4. 範例中接的其他公開資料來源

除了 Wistock MCP，範例程式也示範如何串接以下第三方公開資料：

| 資料 | 來源 | 預設 |
|---|---|---|
| 盤中即時報價（大盤、自選股、全市場掃描） | 臺灣證券交易所「基本市況報導」網站 | **關閉**，使用者看過說明後自行開啟 |
| 休市日行事曆 | 臺灣證券交易所 OpenAPI | 開啟（判斷交易日用） |
| 上市、上櫃公司產業別 | 臺灣證券交易所 OpenAPI、證券櫃檯買賣中心 OpenAPI | 開啟全市場掃描時才使用 |
| 新版本檢查 | GitHub API | 開啟（只查版本號） |

這些串接**只是參考寫法**。這些資料來源與 Wistock 無關，它們的使用條款、正確性、可用性與是否收費，都由各提供者決定，也可能隨時變更。是否使用、怎麼使用、要不要換成其他資料來源，**請你自行評估風險，並遵守各來源的使用條款**。例如證交所網站使用條款對以程式自動查詢網站資料設有限制，所以盤中即時報價預設關閉。

## 5. Wistock MCP 的資料

Wistock MCP 的資料透過**你自己的 Wistock 帳號**取得，依 Wistock 的服務條款與你的帳號方案使用；工具呼叫可能消耗你帳號的點數或額度。資料不隨本程式的 MIT 授權釋出，**僅供你個人使用，不得轉散布或商用**；要商用請先向資料提供者取得授權。

## 6. 修改與再散布

歡迎依 MIT 授權修改與再散布。再散布時請保留授權檔與本聲明，並清楚標示是你修改的版本；不得暗示該版本由 Wistock 推出或背書。

---

# Disclaimer (English)

**By downloading, installing, running, modifying or redistributing any part of this project, you agree to this disclaimer. If you do not agree, do not use it.**

1. **An example, not a product.** This project is an open-source **example** of how to use the Wistock MCP data source, shared for reference, use and modification. It is **not** an official Wistock product or service. Wistock does not endorse it and provides no warranty, maintenance or support. The code is provided "as is" under the [MIT License](LICENSE).
2. **Not investment advice.** Scores, signals, screener results and AI commentary are generated automatically for demonstration and may be wrong. All investment decisions and their outcomes are your own responsibility.
3. **Use at your own risk.** To the maximum extent permitted by law, Wistock and the contributors are not liable for the accuracy, completeness, timeliness or availability of this tool or its data, or for any direct or indirect loss arising from using it, being unable to use it, third-party service changes or outages, or your own modifications and redistribution.
4. **Other public data sources.** The examples also show how to call third-party public data (TWSE "Basic Market Information" realtime quotes — **off by default**, TWSE and TPEx OpenAPI, the GitHub API). These are reference code only. Those sources are unrelated to Wistock; their terms, accuracy and availability are set by their providers. Assess the risks yourself, follow each source's terms, and decide whether to use them or switch to other sources.
5. **Wistock MCP data** is accessed with **your own Wistock account** under Wistock's terms and your plan, and may consume your account's credits. It is not licensed under MIT: personal use only, no redistribution or commercial use without the provider's permission.
6. **Modifying and redistributing** is welcome under MIT. Keep the license and this disclaimer, mark your version as modified, and do not imply it is made or endorsed by Wistock.

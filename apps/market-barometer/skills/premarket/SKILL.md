---
name: premarket
description: 每日開盤前工作流。用 Wistock MCP 讀自選股、做健檢與策略選股，輸出 data/today.json 供儀表板顯示。
---
只使用 wistock MCP。步驟：
1. `list_watchlist` 取得自選股。
2. 每檔呼叫 `stock_health`，取籌碼/技術/基本分數(各 /10)。
3. 依分數估 opp(機會 0-100) 與 risk(風險 0-100)，並用 `run_strategy` 結果做選股專區，每檔列出命中的原因(why)。
   - 選股專區只用能取得完整名單的策略：回覆寫「資料只提供前 N 檔」的就換同類的另一個，不然名單會被截斷。
4. 寫入 `data/today.json`（格式同 data/today.sample.json）。每個 `ai` 欄位 ≤70 字、白話、不用術語。
5. 提醒：資料僅供參考，非投資建議。加/刪自選股前先跟使用者確認。

欄位說明（stocks）：chip/tech/fund 各 0-10；opp/risk 0-100；beta 對大盤敏感度；tug 大戶力量 0-100；val 估值 0(便宜)-100(貴)；rev 近6月營收年增%；trend 近12日收盤。picks 另有 tag(籌碼/財報/價量)、score(0-100)、why[]。

選填 stocks[].avgVol：近 5 日平均成交量(張)，盤中「量能進度」用來比較今天比平常熱或冷。

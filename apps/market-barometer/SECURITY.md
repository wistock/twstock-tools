# Security / 安全
- 本專案在你自己的電腦上執行；Wistock 授權憑證只存在 `~/.stocktools/`，AI 金鑰只存在 `data/config.json`（權限 600）。**請勿把這些檔案或手機連線金鑰（`data/.token`、含 `?k=` 的網址）公開。**
- 非本機連線一律需要金鑰；登入、AI 設定、重啟與關閉只能在本機操作（Docker 例外，需金鑰）。
- 發現漏洞請**不要**公開開 Issue，請用 GitHub 的 Private vulnerability reporting 回報。
- 本專案不是投資建議，也不保證資料正確。

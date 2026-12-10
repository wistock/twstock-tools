#!/usr/bin/env bash
# 雙擊或執行即可：自動安裝、第一次跑設定精靈、然後啟動（關閉：設定頁按「完全關閉」，或 Ctrl+C）
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "請先安裝 Node.js 20.11 以上：https://nodejs.org"; exit 1; }
# 有 package-lock.json 就照鎖定的版本裝（npm ci），確保跟發佈時測過的一樣
if [ ! -d ../../node_modules/@stocktools/kit ]; then
  if [ -f ../../package-lock.json ]; then (cd ../.. && npm ci --omit=dev --no-audit --no-fund)
  else (cd ../.. && npm install --omit=dev --no-audit --no-fund); fi || { echo "安裝失敗，請檢查網路後再試"; exit 1; }
fi
if [ ! -f data/config.json ]; then
  node setup.mjs
  # 設定精靈沒完成（例如不同意免責說明）就不啟動
  [ -f data/config.json ] || { echo "設定沒有完成，未啟動。要重新設定請再執行一次。"; exit 1; }
fi
export STOCKTOOLS_SUPERVISED=1
while true; do node server.mjs "$@"; [ $? -eq 42 ] || break; done

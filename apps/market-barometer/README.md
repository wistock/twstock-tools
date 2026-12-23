# 🌤 Market Barometer (台股晴雨表)

**English** ｜ [繁體中文](README.zh-TW.md) ｜ [Changelog](CHANGELOG.md) ｜ [Roadmap](ROADMAP.md)

> Your Taiwan-stock morning briefing — **self-hosted**, explained in plain language. A weather-style summary before the open, a live war-room after it, and a composite stock screener, all powered by the [Wistock MCP](https://chat.wistock.ai/mcp). **Bring your own LLM**: Ollama, LiteLLM, any OpenAI-compatible endpoint, or Claude.

![demo](demo/demo.gif)

🎬 [Watch the 25-second demo, with music](demo/demo.mp4) — a real screen recording of the dashboard running on **made-up demo data** (the stocks and numbers are fictional); the caption under each scene names the Wistock MCP tool behind that chart.

> ⚠ **An example, not a product.** Read the [disclaimer](../../DISCLAIMER.md) first — downloading or using this project means you agree to it. This is an open-source **example** of the Wistock MCP data source, shared for reference, use and modification. It is **not an official Wistock product**; Wistock does not endorse it and accepts no liability for its use. Nothing here is investment advice. The other public data sources it calls (e.g. TWSE realtime quotes) are reference code too — assess the risks, follow their terms, or swap in your own sources.

## The point: the data source
This app is an **example**, not a product pitch. The hard part of any Taiwan-stock tool is the data — broker-branch flows, big-holder vs. retail holdings, P/E bands, monthly revenue growth, ready-made quant screens. The [Wistock MCP](https://chat.wistock.ai/mcp) serves all of that, cleaned and scored daily, with tool descriptions written for AI agents. This dashboard only uses five of its tools:

| Tool | Used for |
|---|---|
| `list_watchlist` | your Wistock watchlist (same list as the website) |
| `stock_health` | health score + fundamentals / technicals / chips checklist → weather, star map, cards |
| `stock_angle` (`籌碼`, `估值`, `獲利成長`) | big-holder vs. retail chart, P/E river, revenue heatmap |
| `list_strategies` + `run_strategy` | the composite screener (many Wistock strategies, intersected, minus warning signals) |

The MCP has many more (rankings, industries, ETFs, broker branches, financial statements, K-lines…). See the [repo README](../../README.md) for the full list and three ways to start — including just adding `https://chat.wistock.ai/mcp` to your AI assistant.

## Why
Most dashboards throw numbers at you. This one **says where each number comes from and what it means**: every chart has a "how to read this" panel, a short AI/auto commentary, and its data source. Your watchlist, your OAuth login, your LLM — nothing leaves your machine except calls to Wistock and TWSE.

## Quick start (3 steps)
1. Install [Node.js](https://nodejs.org) **≥ 20.11** (on **Windows you can skip this**: if Node.js is missing, `start.bat` asks once and, on Enter, downloads the official LTS installer from nodejs.org, verifies its checksum and installs it)
2. Clone the whole repo and, in `apps/market-barometer/`, **double-click** `start.bat` (Windows) / `start.command` (macOS) / run `./start.sh` (Linux)
3. The setup wizard walks you through: **log in to Wistock** (your own OAuth) → **pick an AI** → **live quotes** (off by default, see below) → **phone access** (scan the QR code)

Then open `http://localhost:8787`. Settings live in the browser at `/admin` — no CLI needed. Docker (beta): `docker compose -f apps/market-barometer/docker-compose.yml up -d --build` (from the repo root). Ports are bound to `127.0.0.1` by default; to let phones on your LAN connect, change `"127.0.0.1:8787:8787"` to `"8787:8787"` in `docker-compose.yml` yourself (LAN access still needs the `?k=` key). Never expose it to the internet. Docker has no setup wizard, so live quotes stay **off** until you turn them on in `/admin` or set `STOCKTOOLS_LIVE_QUOTES=1` (and `STOCKTOOLS_FULL_MARKET=1` for the full-market scan) in the compose `environment`; these variables only apply while `data/config.json` has no such setting.

## Live quotes are off by default
The live war-room queries TWSE's public "basic market information" endpoint (`mis.twse.com.tw`) **directly from your computer**, for your personal viewing only — no redistribution or commercial use. TWSE's [website terms of use](https://www.twse.com.tw/zh/terms/use.html) restrict automated retrieval of site data, so read them before you turn it on. Until you do, the app sends **no requests to TWSE quotes** at all (market panel, watchlist quotes and live AI commentary are all paused), the dashboard opens on the after-close stock check-up room, and the war-room shows how to enable it. Turn it on in the setup wizard (step ③) or `/admin` → "盤中即時報價（證交所）" (takes effect immediately; only from the computer running the app). The full-market scan (~1,900 listed stocks, much heavier) is also off by default and needs live quotes on. Upgrading from an older version: live quotes start **off** even if you had used the full-market scan; your full-market choice is kept for when you turn live quotes on.

## What you get
| | |
|---|---|
| 🌤 **Pre-market briefing** | Weather hero driven by your watchlist health, countdown to the open, risk "universe" map, flip-able stock cards |
| ⚡ **Live war-room** | TWSE realtime quotes: index gauge, limit-up/down counts, race, price range, order-book pressure, volume pace — with a big on/off switch and a warning when the feed drops |
| 📊 **Charts that cite their data** | Big-holder vs. retail holdings, valuation "river" (P/E bands), monthly revenue with click-to-zoom line charts |
| 🔎 **Composite stock screener** | Combines many Wistock strategies (fundamentals, chips, price/volume, valuation), subtracts warning signals, and shows exactly *why* each stock was picked |
| 🖥 **Web admin** | Watchlist editor synced to your Wistock account, one-click data refresh, LLM settings, phone QR, restart / full shutdown, autostart on boot |
| 🔐 **Local-first** | OAuth tokens stay on your machine; LAN access needs a secret key; sensitive actions are localhost-only |

## How it works
```
Wistock MCP ──(your OAuth)──▶ server.mjs ──▶ data/today.json ──▶ dashboard
TWSE realtime ─────────────────────────────▶ live war-room
your LLM (optional) ───────────────────────▶ ≤70-character commentary
```

## Honest notes
- **Not investment advice.** Wistock data updates after the close; realtime quotes come from TWSE's unofficial public endpoint and may change.
- A **Wistock account** is required. If your account lacks MCP access, you can [start a free 30-day trial](https://chat.wistock.ai/invite/mcp?code=WMCP-DEV&utm_source=github&utm_medium=developer&utm_campaign=mcp-invite-2701) (once per account); for anything else, contact Wistock's official LINE account (`@wistock`).
- Verified with simulated services (`npm test`). **Real-world reports welcome** — especially Windows, macOS, Docker and autostart, which I could not test on real machines.
- Small local models may fail at tool calling; the dashboard itself builds data deterministically and only uses the LLM to write short commentary.

## Data
See the [disclaimer](../../DISCLAIMER.md). Code is MIT, provided as is. Data (Wistock MCP, TWSE realtime quotes) is for personal use only — no redistribution or commercial use without the provider's permission. You can replace the logo in `/admin`.

## Contributing & license
Recipes, chart ideas, bug reports and translations are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).

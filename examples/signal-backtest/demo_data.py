"""示範用的假資料：程式用固定種子產生，每次跑出來都一樣。全部是虛構的，不是真實股價或選股結果。

股號用 DEMO01 這種不會跟真的股票混淆的代號，基準也叫「示範基準」。訊號是隨機挑的，所以示範報告的報酬看起來會像雜訊，這是刻意的。
"""
import datetime
import json
import random

import store

START = datetime.date(2026, 9, 1)
TRADING_DAYS = 70
STOCKS = [(f"DEMO{i:02d}", name, industry) for i, (name, industry) in enumerate([
    ("示範甲", "半導體"), ("示範乙", "電腦及週邊設備"), ("示範丙", "金融保險"), ("示範丁", "航運"),
    ("示範戊", "通信網路"), ("示範己", "生技醫療"), ("示範庚", "電子零組件"), ("示範辛", "光電"),
    ("示範壬", "鋼鐵"), ("示範癸", "食品"), ("示範子", "塑膠"), ("示範丑", "汽車"),
    ("示範寅", "建材營造"), ("示範卯", "紡織纖維"), ("示範辰", "油電燃氣"), ("示範巳", "資訊服務"),
], start=1)]
DEMO_NOTE = "（示範）這些策略的資料只提供前幾名，排在後面的股票算不到命中：大戶持股變化（共 1312 檔，只取得前 20 檔）——命中數可能偏少"
MISSED = (17, 40)  # 刻意漏收兩天，示範報告怎麼標出缺漏
STRATEGIES = ["MajorBrkTopNContBuy", "HighWinBrokerNetBuyRank", "TopProfitBrokerNetBuyRank"]


def weekdays(start, n):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += datetime.timedelta(days=1)
    return out


def walk(rng, start_price, n, drift=0.0003, vol=0.015):
    prices, p = [], start_price
    for _ in range(n):
        p = max(1.0, p * (1 + rng.gauss(drift, vol)))
        prices.append(round(p, 2))
    return prices


def build():
    """回傳 (記憶體內的資料庫, 設定)。資料庫結構與真實流程完全相同，所以走的是同一套回測程式。"""
    rng = random.Random(20261216)
    cfg = {**store.DEFAULT_CONFIG, "benchmark": {"code": "BENCH", "name": "示範基準"}}
    conn = store.open_db(":memory:")
    days = weekdays(START, TRADING_DAYS)
    series = {"BENCH": walk(rng, 100, TRADING_DAYS, drift=0.0003, vol=0.008)}
    for code, _, _ in STOCKS:
        series[code] = walk(rng, rng.uniform(20, 300), TRADING_DAYS, drift=0.0005)
    with conn:
        for code, prices in series.items():
            store.upsert_prices(conn, code, [(d, p, p, 1000) for d, p in zip(days, prices)])
        strategies = json.dumps(STRATEGIES)
        for i, day in enumerate(days):
            if i < 5:
                continue  # 前幾天還沒開始收
            picks = rng.sample(STOCKS, rng.randint(2, 7))
            if i in MISSED:
                continue
            conn.execute("INSERT INTO runs VALUES (?,?,?,?,?,?,?)",
                         (day, f"{day}T23:00:00", strategies, 2, len(picks), len(picks) + rng.randint(10, 40),
                          DEMO_NOTE))
            for code, name, industry in picks:
                conn.execute("INSERT INTO signals VALUES (?,?,?,?,?,?,?,?,?)",
                             (day, code, name, industry, rng.choice([2, 2, 3]), 3, strategies, "", series[code][i]))
    return conn, cfg

"""python3 -m unittest：不連網路。測試資料在 fixtures/，是依 Wistock MCP 回傳的結構合成的假資料（股號 SYN／SYNE 開頭，價格是隨機漫步），不含真實的選股名單或股價。

沒裝 mcp 套件時，只跳過需要它的那一組。
"""
import asyncio
import copy
import csv
import importlib.util
import json
import re
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace

import backtest
import collect
import report
import store

FIX = Path(__file__).parent / "fixtures"
load = lambda name: json.loads((FIX / name).read_text(encoding="utf-8"))
run = asyncio.run


class FakeWistock:
    """假的 Wistock：依 fixtures 回答，並記下被呼叫的次數與參數。as_of 讓它假裝「現在」是某一天。"""

    def __init__(self, pages="run_strategies_pages.json", as_of=None):
        self.pages = {p["offset"]: p["response"] for p in load(pages)}
        self.prices = load("stock_price_history.json")
        self.as_of = as_of
        self.calls = []

    async def __call__(self, tool, args=None):
        args = args or {}
        self.calls.append((tool, args))
        if tool == "run_strategies":
            if len(args["trick_keys"]) < 2:
                return {"note": "run_strategies 需 ≥2 個有效策略；單一策略請用 run_strategy"}
            page = copy.deepcopy(self.pages.get(args.get("offset", 0), {**next(iter(self.pages.values())), "清單": []}))
            if self.as_of:
                page["資料日期"] = self.as_of
            return page
        if tool == "stock_price_history":
            if args["stock"] not in self.prices:
                raise RuntimeError(f"stock_price_history 失敗：找不到 {args['stock']}")
            data = copy.deepcopy(self.prices[args["stock"]])
            rows = [r for r in data["日K"] if not self.as_of or r["日期"] <= self.as_of][-args["recent"]:]
            return {"近N日": len(rows), "最新": rows[-1], "日K": rows}
        raise AssertionError(tool)

    def count(self, tool):
        return sum(1 for t, _ in self.calls if t == tool)


GF = [{"欄位": "市場別", "op": "eq", "值": "上市"}]


def cfg(**kw):
    return {**store.DEFAULT_CONFIG, "db": ":memory:", **kw}


OPEN = []


def memory_db():
    OPEN.append(store.open_db(":memory:"))
    return OPEN[-1]


def tearDownModule():
    for c in OPEN:
        c.close()


def tiny_db(prices, signals, bench="0050"):
    """prices: {代號: {日期: 收盤}}；signals: [(日, 代號, 進場價或 None)]。"""
    conn = memory_db()
    for code, rows in prices.items():
        store.upsert_prices(conn, code, [(d, c, c, 1) for d, c in rows.items()])
    for day, code, entry in signals:
        conn.execute("INSERT INTO signals VALUES (?,?,?,?,?,?,?,?,?)", (day, code, "名" + code, "", 2, 3, "[]", "", entry))
    return conn


DAYS = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]
BENCH = dict(zip(DAYS, [100, 101, 102, 103, 104, 105, 106, 110]))


class Fetching(unittest.TestCase):
    def test_pages_are_merged_and_stop_after_the_threshold(self):
        fake = FakeWistock()
        snap = run(collect.fetch_signals(fake, cfg()))
        self.assertEqual((snap["day"], len(snap["stocks"]), snap["candidates"]), ("2026-12-16", 28, 148))
        self.assertTrue(all(s["hits"] >= 2 and s["total"] == 3 for s in snap["stocks"]))
        self.assertEqual([a.get("offset") for _, a in fake.calls], [None, 20])  # 第 2 頁已經排到只命中 1 個的，不再往後抓
        by = {s["code"]: s for s in snap["stocks"]}
        self.assertEqual((by["SYN001"]["name"], by["SYN001"]["industry"]), ("合成股001", "通信網路"))
        self.assertEqual(by["SYNE01"]["industry"], "")  # ETF 沒有類股
        self.assertEqual(snap["note"], "")

    def test_request_carries_strategies_min_hits_and_filters_only_when_given(self):
        fake = FakeWistock()
        run(collect.fetch_signals(fake, cfg(global_filters=None)))
        _, args = fake.calls[0]
        self.assertEqual(args, {"trick_keys": store.DEFAULT_CONFIG["strategies"], "min_hits": 2})
        fake = FakeWistock()
        run(collect.fetch_signals(fake, cfg()))  # 預設帶「市值 > 0」只留個股
        self.assertEqual(fake.calls[0][1]["global_filters"], [{"欄位": "市值", "op": "gt", "值": 0}])
        fake = FakeWistock()
        run(collect.fetch_signals(fake, cfg(global_filters=GF)))
        self.assertEqual(fake.calls[0][1]["global_filters"], GF)

    def test_incomplete_universe_note_is_kept_verbatim(self):
        fake = FakeWistock("run_strategies_incomplete_pages.json")
        snap = run(collect.fetch_signals(fake, cfg()))
        original = fake.pages[0]["母體說明"]
        self.assertEqual((len(snap["stocks"]), snap["note"], fake.count("run_strategies")), (6, original, 1))
        self.assertIn("大戶持股變化（共 1312 檔，只取得前 20 檔）", snap["note"])

    def test_page_count_that_does_not_add_up_is_an_error_not_a_guess(self):
        fake = FakeWistock()
        fake.pages[0]["該門檻符合"] = 29
        fake.pages[20]["該門檻符合"] = 29
        with self.assertRaisesRegex(store.QueryError, "28 檔達標，但伺服器說有 29 檔"):
            run(collect.fetch_signals(fake, cfg()))

    def test_unusable_responses_fail_loudly(self):
        one = FakeWistock()
        with self.assertRaisesRegex(store.QueryError, "需 ≥2 個有效策略"):  # 單一策略：沒有資料日期
            run(collect.fetch_signals(one, cfg(strategies=["A"])))
        for page in ({"資料日期": "2026-13-45", "清單": []}, {"資料日期": "2026-12-16"},
                     {"資料日期": "2026-12-16", "清單": [{"股號": "../x", "命中策略數": "2/3"}]},
                     {"資料日期": "2026-12-16", "清單": [{"股號": "SYN001", "命中策略數": "4/3"}]},
                     {"資料日期": "2026-12-16", "清單": [{"股號": "SYN001", "命中策略數": "二/三"}]}, "壞掉", None):
            async def fake(tool, args, page=page):
                return page
            with self.assertRaises(store.QueryError, msg=page):
                run(collect.fetch_signals(fake, cfg()))

    def test_date_changing_between_pages_is_rejected(self):
        fake = FakeWistock()
        fake.pages[20]["資料日期"] = "2026-12-17"
        with self.assertRaisesRegex(store.QueryError, "分頁途中資料日期"):
            run(collect.fetch_signals(fake, cfg()))


class Collecting(unittest.TestCase):
    def setUp(self):
        self.conn = memory_db()

    def collect(self, fake=None, force=False):
        fake = fake or FakeWistock()
        return fake, run(collect.collect(fake, cfg(), self.conn, force))

    def count(self, table):
        return self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]

    def test_saves_signals_with_entry_close_from_price_history(self):
        fake, (status, msg, failed) = self.collect()
        self.assertEqual((status, self.count("signals"), self.count("runs")), ("saved", 28, 1))
        close = self.conn.execute("SELECT entry_close, industry, hits, total FROM signals WHERE code='SYN001'").fetchone()
        self.assertEqual(close, (175.45, "通信網路", 2, 3))
        self.assertIn("收錄 2026-12-16：28 檔", msg)
        self.assertEqual(self.conn.execute("SELECT day FROM prices WHERE code='SYN001'").fetchall(), [("2026-12-16",)])

    def test_stocks_without_prices_are_still_saved_and_reported(self):
        _, (_, _, failed) = self.collect()
        self.assertEqual(self.count("signals"), 28)  # 名單過了就查不到，所以先存起來
        self.assertEqual(len(failed), 28 - 6)
        self.assertTrue(any(f.startswith("SYNE01：") for f in failed))
        self.assertIsNone(self.conn.execute("SELECT entry_close FROM signals WHERE code='SYNE01'").fetchone()[0])

    def test_same_day_twice_does_not_duplicate_and_says_so(self):
        self.collect()
        fake, (status, msg, failed) = self.collect()
        self.assertEqual((status, failed, self.count("signals"), self.count("runs")), ("unchanged", [], 28, 1))
        self.assertIn("資料日期仍是 2026-12-16，還沒有新資料", msg)
        self.assertEqual((fake.count("run_strategies"), fake.count("stock_price_history")), (1, 0))

    def test_force_replaces_the_day_without_duplicates(self):
        self.collect()
        self.conn.execute("UPDATE signals SET name = '舊'")
        status, *_ = self.collect(force=True)[1]
        self.assertEqual((status, self.count("signals"), self.count("runs")), ("saved", 28, 1))
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM signals WHERE name = '舊'").fetchone()[0], 0)

    def test_new_day_adds_rows_and_older_day_is_refused(self):
        self.collect(FakeWistock(as_of="2026-12-15"))
        self.collect()
        self.assertEqual((self.count("runs"), self.count("signals")), (2, 56))
        with self.assertRaisesRegex(store.QueryError, "比已收錄的最新一天 2026-12-16 還舊"):
            self.collect(FakeWistock(as_of="2026-12-14"))
        self.assertEqual(self.count("runs"), 2)

    def test_failed_query_writes_nothing(self):
        fake = FakeWistock()
        fake.pages[20]["資料日期"] = "壞"
        with self.assertRaises(store.QueryError):
            self.collect(fake)
        self.assertEqual((self.count("runs"), self.count("signals")), (0, 0))

    def test_note_is_stored_per_day_and_per_signal(self):
        self.collect(FakeWistock("run_strategies_incomplete_pages.json"))
        self.assertIn("只取得前 20 檔", self.conn.execute("SELECT incomplete_note FROM runs").fetchone()[0])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM signals WHERE incomplete_note != ''").fetchone()[0], 6)

    def test_stale_last_bar_is_not_used_as_entry_close(self):
        fake = FakeWistock(as_of="2026-12-16")
        fake.prices["SYN001"]["日K"] = [r for r in fake.prices["SYN001"]["日K"] if r["日期"] < "2026-12-16"]  # 停牌：沒有當天
        self.collect(fake)
        self.assertIsNone(self.conn.execute("SELECT entry_close FROM signals WHERE code='SYN001'").fetchone()[0])


class Returns(unittest.TestCase):
    def test_returns_pending_and_benchmark(self):
        a = dict(zip(DAYS, [10, 11, 12, 11, 13, 12, 14, 15]))
        conn = tiny_db({"0050": BENCH, "AAAA": a}, [("2026-12-01", "AAAA", 10), ("2026-12-08", "AAAA", None)])
        res = backtest.compute(conn, "0050", (1, 5, 10))
        first, second = res["signals"]
        self.assertAlmostEqual(first["ret"][1], 10.0)
        self.assertAlmostEqual(first["bench"][1], 1.0)
        self.assertAlmostEqual(first["ret"][5], (12 / 10 - 1) * 100)  # 12-08 是第 5 個交易日
        self.assertAlmostEqual(first["bench"][5], 5.0)
        self.assertEqual((first["status"][10], first["ret"][10]), ("pending", None))
        # 進場價缺：改用 prices 表當天收盤（12-08 是 12）；之後只有 2 個交易日，所以 1 日算得出、5 日還沒到
        self.assertAlmostEqual(second["entry_close"], 12)
        self.assertAlmostEqual(second["ret"][1], (14 / 12 - 1) * 100)
        self.assertEqual(second["status"][5], "pending")

    def test_pending_is_not_averaged_and_counts_are_reported(self):
        a = dict(zip(DAYS, [10, 11, 12, 11, 13, 12, 14, 15]))
        conn = tiny_db({"0050": BENCH, "AAAA": a, "BBBB": {d: 10 for d in DAYS}},
                       [("2026-12-01", "AAAA", 10), ("2026-12-01", "BBBB", 10), ("2026-12-09", "AAAA", 14)])
        s = backtest.compute(conn, "0050", (1, 5))["summary"]
        self.assertEqual((s[1]["n"], s[1]["pending"]), (3, 0))
        self.assertAlmostEqual(s[1]["avg"], (10 + 0 + (15 / 14 - 1) * 100) / 3)
        self.assertEqual((s[5]["n"], s[5]["pending"]), (2, 1))  # 12-09 的第 5 個交易日還沒到，不進平均
        self.assertAlmostEqual(s[5]["avg"], ((12 / 10 - 1) * 100 + 0) / 2)
        self.assertAlmostEqual(s[5]["win"], 50)  # AAAA 賺、BBBB 平盤不算賺
        self.assertAlmostEqual(s[5]["bench_avg"], 5.0)
        self.assertAlmostEqual(s[5]["excess_avg"], ((20 - 5) + (0 - 5)) / 2)
        self.assertAlmostEqual(s[5]["beat"], 50)  # AAAA 贏過基準、BBBB 沒有

    def test_nothing_matured_gives_empty_averages_not_zero(self):
        conn = tiny_db({"0050": BENCH, "AAAA": {d: 10 for d in DAYS}}, [("2026-12-10", "AAAA", 10)])
        s = backtest.compute(conn, "0050", (1,))["summary"][1]
        self.assertEqual((s["n"], s["pending"], s["avg"], s["win"]), (0, 1, None, None))

    def test_missing_prices_are_flagged_and_not_replaced_by_old_ones(self):
        stale = dict(zip(DAYS[:3], [10, 11, 12]))  # 只抓到 12-03 為止
        conn = tiny_db({"0050": BENCH, "AAAA": stale}, [("2026-12-01", "AAAA", 10), ("2026-11-20", "AAAA", 10), ("2026-12-02", "NOPE", 10)])
        res = backtest.compute(conn, "0050", (1, 5))
        by = {(s["day"], s["code"]): s for s in res["signals"]}
        self.assertEqual(by["2026-12-01", "AAAA"]["status"], {1: "ok", 5: "nodata"})
        self.assertEqual(by["2026-11-20", "AAAA"]["status"], {1: "nodata", 5: "nodata"})  # 日曆之前
        self.assertEqual(by["2026-12-02", "NOPE"]["status"][1], "nodata")
        self.assertEqual(res["summary"][5]["nodata"], 3)

    def test_suspended_day_uses_previous_close_when_later_data_exists(self):
        a = {d: p for d, p in zip(DAYS, [10, 11, 12, 11, 13, 12, 14, 15]) if d != "2026-12-03"}
        conn = tiny_db({"0050": BENCH, "AAAA": a}, [("2026-12-02", "AAAA", 11)])
        self.assertAlmostEqual(backtest.compute(conn, "0050", (1,))["signals"][0]["ret"][1], 0.0)  # 12-03 停牌，沿用 11

    def test_no_benchmark_prices_is_an_error(self):
        with self.assertRaisesRegex(store.QueryError, "沒有基準 0050"):
            backtest.compute(tiny_db({}, [("2026-12-01", "AAAA", 10)]), "0050")

    def test_signal_newer_than_calendar_is_pending(self):
        conn = tiny_db({"0050": BENCH, "AAAA": {d: 10 for d in DAYS}}, [("2026-12-11", "AAAA", 10)])
        self.assertEqual(backtest.compute(conn, "0050", (1,))["signals"][0]["status"][1], "pending")

    def test_csv_columns_and_blank_cells(self):
        conn = tiny_db({"0050": BENCH, "AAAA": {d: 10 for d in DAYS}}, [("2026-12-09", "AAAA", 10)])
        with tempfile.TemporaryDirectory() as t:
            backtest.write_csv(Path(t) / "s.csv", backtest.compute(conn, "0050")["signals"])
            with open(Path(t) / "s.csv", encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
        self.assertEqual(list(rows[0])[:9], ["day", "code", "name", "hits", "entry_close", "ret_1d", "ret_5d", "ret_10d", "ret_20d"])
        self.assertEqual((rows[0]["ret_1d"], rows[0]["ret_5d"], rows[0]["bench_ret_1d"]), ("0.00", "", "3.77"))


class Progress(unittest.TestCase):
    """三檔基準日曆自己排，訊號與收錄日自己指定。"""
    CAL = [f"2026-12-{d:02d}" for d in (1, 2, 3, 4, 7, 8, 9)]

    def make(self, runs, signals):
        conn = store.open_db(":memory:")
        self.addCleanup(conn.close)
        store.upsert_prices(conn, "0050", [(d, 100, 100.0, 1) for d in self.CAL])
        store.upsert_prices(conn, "SYN001", [(d, 10, 10.0, 1) for d in self.CAL])
        for d in runs:
            conn.execute("INSERT INTO runs VALUES (?,?,?,?,?,?,?)", (d, d, '["a","b"]', 2, 1, 1, ""))
        for d in signals:
            conn.execute("INSERT INTO signals VALUES (?,?,?,?,?,?,?,?,?)", (d, "SYN001", "x", "", 2, 2, "[]", "", 10))
        return conn, backtest.progress(conn, backtest.compute(conn, "0050"), "0050")

    def test_missed_days_are_trading_days_between_first_and_last_run(self):
        _, p = self.make(["2026-12-02", "2026-12-04", "2026-12-09"], ["2026-12-02"])
        self.assertEqual((p["days"], p["missed"], p["behind"]), (3, ["2026-12-03", "2026-12-07", "2026-12-08"], []))  # 週末與第一次收錄之前不算

    def test_days_after_the_last_run_are_reported_separately(self):
        _, p = self.make(["2026-12-02", "2026-12-03", "2026-12-04"], ["2026-12-02"])
        self.assertEqual((p["missed"], p["behind"]), ([], ["2026-12-07", "2026-12-08", "2026-12-09"]))
        self.assertIn("請確認排程", backtest.status_text(p))

    def test_waiting_days_match_when_the_first_signal_matures(self):
        _, p = self.make(["2026-12-02"], ["2026-12-02"])          # 之後有 5 個交易日
        self.assertEqual([p["horizons"][h]["wait"] for h in (1, 5, 10, 20)], [0, 0, 5, 15])
        self.assertEqual([p["horizons"][h]["done"] for h in (1, 5, 10, 20)], [1, 1, 0, 0])
        self.assertIn("第一筆再等 5 個交易日", backtest.status_text(p))

    def test_first_day_and_no_signal_days_do_not_crash(self):
        _, p = self.make(["2026-12-09"], ["2026-12-09"])
        self.assertEqual([x["wait"] for x in p["horizons"].values()], [1, 5, 10, 20])
        _, p = self.make(["2026-12-09"], [])                       # 收了但沒有股票達到門檻
        self.assertIn("還沒有訊號", backtest.status_text(p))
        _, p = self.make([], [])
        self.assertEqual((backtest.status_text(p), report.progress_section(p)), ("還沒有收錄任何一天", ""))

    def test_old_benchmark_prices_do_not_claim_nothing_was_missed(self):
        conn, _ = self.make(["2026-12-01", "2026-12-02", "2026-12-09"], ["2026-12-01"])
        conn.execute("DELETE FROM prices WHERE day > '2026-12-02'")
        p = backtest.progress(conn, backtest.compute(conn, "0050"), "0050")
        self.assertEqual(p["stale"], "2026-12-02")
        self.assertIn("還看不出來", backtest.status_text(p))
        self.assertIn("還看不出來", report.progress_section(p))

    def test_long_silence_is_mentioned_but_a_weekend_is_not(self):
        _, p = self.make(["2026-12-04"], ["2026-12-04"])
        day = backtest.datetime.date
        self.assertNotIn("天前", backtest.status_text(p, day(2026, 12, 7)))
        self.assertIn("最後一次收錄是 10 天前", backtest.status_text(p, day(2026, 12, 14)))

    def test_status_works_when_no_stock_ever_matched(self):
        with tempfile.TemporaryDirectory() as t:
            db = Path(t) / "s.db"
            conn = store.open_db(db)
            err = StringIO()
            with redirect_stderr(err):
                self.assertEqual(backtest.main(["--status", "--db", str(db)]), 1)
            self.assertIn("還沒有收錄任何一天", err.getvalue())
            conn.execute("INSERT INTO runs VALUES ('2026-12-09','x','[]',2,0,0,'')")
            store.upsert_prices(conn, "0050", [("2026-12-09", 1, 1.0, 1)])
            conn.commit()
            conn.close()
            out = StringIO()
            with redirect_stdout(out):
                self.assertEqual(backtest.main(["--status", "--db", str(db)]), 0)
            self.assertIn("還沒有訊號", out.getvalue())

    def test_missing_prices_are_not_hidden_as_matured(self):
        conn, _ = self.make(["2026-12-02"], ["2026-12-02"])
        conn.execute("DELETE FROM prices WHERE code = 'SYN001'")
        p = backtest.progress(conn, backtest.compute(conn, "0050"), "0050")
        self.assertIn("已到期 0／1 筆，1 筆缺價格", backtest.status_text(p))

    def test_long_list_of_missed_days_is_shortened(self):
        text = report.day_list([f"2026-11-{d:02d}" for d in range(1, 11)])
        self.assertTrue(text.startswith("最近的是 11/05") and text.endswith("11/10"))

    def test_status_command_writes_nothing_and_works_before_prices(self):
        with tempfile.TemporaryDirectory() as t:
            db = Path(t) / "s.db"
            conn = store.open_db(db)
            conn.execute("INSERT INTO runs VALUES ('2026-12-09','x','[]',2,1,1,'')")
            conn.execute("INSERT INTO signals VALUES ('2026-12-09','SYN001','x','',2,2,'[]','',10)")
            conn.commit()
            conn.close()
            out = StringIO()
            with redirect_stdout(out):
                self.assertEqual(backtest.main(["--status", "--db", str(db), "--out", str(Path(t) / "o")]), 0)
            self.assertIn("已收 1 個交易日。還沒有基準", out.getvalue())
            self.assertFalse((Path(t) / "o").exists())

    def test_demo_shows_the_two_missed_days(self):
        out = StringIO()
        with redirect_stdout(out):
            self.assertEqual(backtest.main(["--demo", "--status"]), 0)
        self.assertIn("示範資料", out.getvalue())
        self.assertIn("中間漏收 2 天", out.getvalue())


class LoginRequired(RuntimeError):
    """名稱跟 wistock_client.LoginRequired 一樣；用來確認「要重新登入」不會被當成個別股票查詢失敗。"""


class LoginExpired(unittest.TestCase):
    async def expired(self, tool, args):
        raise LoginRequired("登入已失效")

    def test_login_error_propagates_instead_of_being_reported_per_stock(self):
        self.assertTrue(store.is_login_error(LoginRequired()))
        self.assertFalse(store.is_login_error(RuntimeError()))
        with self.assertRaises(LoginRequired):
            run(collect.fetch_entry_closes(self.expired, ["SYN001"], "2026-12-16"))
        conn = tiny_db({"0050": BENCH}, [("2026-12-01", "AAAA", 10)])
        with self.assertRaises(LoginRequired):
            run(backtest.refresh_prices(self.expired, conn, "0050"))


class Refreshing(unittest.TestCase):
    def test_benchmark_first_then_one_call_per_stock_with_gaps(self):
        days = [r["日期"] for r in load("stock_price_history.json")["0050"]["日K"]]
        conn = memory_db()
        run(collect.collect(FakeWistock(as_of=days[-10]), cfg(), conn))  # 十個交易日前的訊號：SYN001 當天以後的價格有缺
        fake = FakeWistock()
        failed = run(backtest.refresh_prices(fake, conn, "0050"))
        calls = [a["stock"] for t, a in fake.calls if t == "stock_price_history"]
        self.assertEqual(calls[0], "0050")
        self.assertEqual(len(calls), len(set(calls)))
        self.assertIn("SYN001", calls)
        self.assertEqual(len(failed), 22)  # fixtures 沒有的 22 檔：回報失敗，不是默默略過
        fake.calls.clear()
        run(backtest.refresh_prices(fake, conn, "0050"))
        self.assertNotIn("SYN001", [a["stock"] for _, a in fake.calls])  # 已經補齊的不重抓

    def test_signal_on_latest_day_needs_no_extra_download(self):
        conn = memory_db()
        run(collect.collect(FakeWistock(), cfg(), conn))
        fake = FakeWistock()
        run(backtest.refresh_prices(fake, conn, "0050"))
        self.assertNotIn("SYN001", [a["stock"] for _, a in fake.calls])

    def test_benchmark_failure_is_fatal(self):
        async def broken(tool, args):
            raise RuntimeError("stock_price_history 失敗：x")
        with self.assertRaises(RuntimeError):
            run(backtest.refresh_prices(broken, memory_db(), "0050"))


class EndToEnd(unittest.TestCase):
    """用真實結構的 fixtures，假裝連續好幾天收錄，再回測。"""

    def test_collect_several_days_then_backtest(self):
        days = [r["日期"] for r in load("stock_price_history.json")["0050"]["日K"]]
        picks = [days[-30], days[-28], days[-25], days[-3]]
        with tempfile.TemporaryDirectory() as t:
            conn = store.open_db(str(Path(t) / "s.db"))
            for d in picks:
                run(collect.collect(FakeWistock(as_of=d), cfg(), conn))
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 4)
            fake = FakeWistock()
            failed = run(backtest.refresh_prices(fake, conn, "0050"))
            result = backtest.compute(conn, "0050")
            meta = backtest.run_meta(conn, cfg(), result, failures=failed)
            html_path = backtest.write_outputs(Path(t) / "out", result, meta)
            by = {(s["day"], s["code"]): s for s in result["signals"]}
            # 獨立重算：SYN001 在第一天的訊號，第 5 個交易日報酬
            close = {r["日期"]: r["收"] for r in load("stock_price_history.json")["SYN001"]["日K"]}
            want = (close[days[-30 + 5]] / close[days[-30]] - 1) * 100
            self.assertAlmostEqual(by[days[-30], "SYN001"]["ret"][5], want)
            self.assertEqual(by[days[-3], "SYN001"]["status"][5], "pending")
            self.assertEqual(by[days[-30], "SYNE01"]["status"][1], "nodata")  # fixtures 裡沒有這檔的價格
            text = html_path.read_text(encoding="utf-8")
            for must in ("資料期間 " + picks[0] + " 至 " + picks[-1], "累積 4 個交易日", "不是投資建議", "<svg", "尚未到期", "缺價格"):
                self.assertIn(must, text)
            self.assertTrue((Path(t) / "out" / "signals.csv").exists())
            conn.close()


class Report(unittest.TestCase):
    def render(self, name="<script>alert(1)</script>", note="<img src=x onerror=alert(2)>"):
        conn = tiny_db({"0050": BENCH, "AAAA": {d: 10 + i for i, d in enumerate(DAYS)}}, [("2026-12-01", "AAAA", 10)])
        conn.execute("UPDATE signals SET name = ?, industry = ?", (name, name))
        conn.execute("INSERT INTO runs VALUES ('2026-12-01','x','[]',2,1,1,'')")
        result = backtest.compute(conn, "0050")
        meta = backtest.run_meta(conn, cfg(), result)
        meta.update(note=note, note_days=1, strategies=[name], bench={"code": "0050", "name": name}, failures=[f"{name}：x"])
        return report.render(result, meta)

    def test_every_string_is_escaped(self):
        text = self.render()
        self.assertNotIn("<script", text)
        self.assertNotIn("<img", text)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", text)
        self.assertIn("&lt;img src=x onerror=alert(2)&gt;", text)

    def test_header_has_period_days_note_and_disclaimer(self):
        text = self.render("正常", "只取得前 20 檔")
        for must in ("資料期間 2026-12-01 至 2026-12-01", "累積 1 個交易日", "母體不完整：</b>只取得前 20 檔", "不是投資建議", "樣本太少"):
            self.assertIn(must, text)
        self.assertNotIn("示範資料", text)

    def test_no_external_resources(self):
        text = self.render("正常", "")
        for bad in ("http://", "https://", "<script", "<link", "src="):
            self.assertNotIn(bad, text)

    def test_one_day_and_empty_summaries_render(self):
        conn = tiny_db({"0050": BENCH}, [("2026-12-10", "AAAA", 10)])
        result = backtest.compute(conn, "0050")
        text = report.render(result, backtest.run_meta(conn, cfg(), result))
        self.assertIn("尚未到期", text)
        self.assertIn("—", text)


class BadDates(unittest.TestCase):
    def test_is_day(self):
        for bad in ("../../x", "2026-13-01", "2026-02-30", "<b>", "", None, 20261216, "2026-12-16\n", "２０２６-12-16", "2026-1-6"):
            self.assertFalse(store.is_day(bad), bad)
        self.assertTrue(store.is_day("2026-12-16"))

    def test_history_rows_with_bad_dates_or_prices_are_dropped(self):
        rows = [{"日期": d, "收": c, "開": 1} for d, c in [("2026-12-01", 10), ("../x", 11), ("2026-12-03", 0),
                                                         ("2026-12-04", None), ("2026-12-05", True), ("2026-12-02", 12.5)]]
        self.assertEqual([r[0] for r in store.parse_history({"日K": rows})], ["2026-12-01", "2026-12-02"])
        with self.assertRaises(store.QueryError):
            store.parse_history({"日K": [{"日期": "壞", "收": 1}]})
        with self.assertRaises(store.QueryError):
            store.parse_history({"note": "查不到"})

    def test_bad_code_in_signal_list_is_rejected_before_writing(self):
        conn = memory_db()
        fake = FakeWistock()
        fake.pages[0]["清單"][0]["股號"] = "SYN001'; DROP TABLE signals;--"
        with self.assertRaises(store.QueryError):
            run(collect.collect(fake, cfg(), conn))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 0)


class SyntheticFixtures(unittest.TestCase):
    """fixtures 是公開的：不得放真實股號、股名或股價（MCP 原始資料不能整批公開）。"""

    def test_only_synthetic_codes_and_names(self):
        codes, names = set(), set()
        for name in ("run_strategies_pages.json", "run_strategies_incomplete_pages.json"):
            for page in load(name):
                for item in page["response"]["清單"]:
                    codes.add(item["股號"])
                    names.add(item["股名"])
        codes |= set(load("stock_price_history.json"))
        self.assertGreater(len(codes), 20)
        real = sorted(c for c in codes if c != "0050" and not re.fullmatch(r"SYNE?\d{2,3}", c))
        self.assertEqual(real, [])
        self.assertEqual(sorted(n for n in names if not n.startswith("合成")), [])


class Config(unittest.TestCase):
    def test_default_and_example_match_and_strategies_exist(self):
        example = store.load_config(Path(__file__).parent / "config.example.json")
        default = store.load_config(None)
        for k in ("strategies", "min_hits", "global_filters", "benchmark"):
            self.assertEqual(example[k], default[k], k)
        keys = {s["trick_key"] for s in load("list_strategies.json")["result"]}
        self.assertTrue(set(default["strategies"]) <= keys)
        self.assertGreaterEqual(len(default["strategies"]), 3)
        self.assertEqual(default["min_hits"], 2)
        self.assertEqual(default["global_filters"], [{"欄位": "市值", "op": "gt", "值": 0}])  # 預設只留個股

    def test_bad_config_is_rejected(self):
        bad = [{"strategies": ["OnlyOne"]}, {"strategies": ["A", "A"]}, {"strategies": ["A", "B"], "min_hits": 3},
               {"min_hits": 0}, {"min_hits": True}, {"benchmark": {"code": "../x", "name": "x"}}, {"global_filters": "x"}, {"global_filters": {"欄位": "市場別"}}, {"global_filters": [{"欄位": "市場別"}]},
               {"strategies": ["a b", "c"]}, [1, 2]]
        for case in bad:
            with tempfile.TemporaryDirectory() as t:
                p = Path(t) / "c.json"
                p.write_text(json.dumps(case), encoding="utf-8")
                with self.assertRaises(ValueError, msg=case):
                    store.load_config(p)
        with self.assertRaises(ValueError):
            store.load_config("/nonexistent/c.json")

    def test_db_path_is_relative_to_config_file(self):
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "c.json"
            p.write_text(json.dumps({"db": "x.db", "global_filters": GF}), encoding="utf-8")
            loaded = store.load_config(p)
            self.assertEqual((loaded["db"], loaded["global_filters"]), (str(Path(t) / "x.db"), GF))


class Cli(unittest.TestCase):
    def call(self, *argv):
        out, err = StringIO(), StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = backtest.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_demo_writes_labeled_report_and_csv_without_login(self):
        with tempfile.TemporaryDirectory() as t:
            code, out, _ = self.call("--demo", "--out", t)
            text = (Path(t) / "report.html").read_text(encoding="utf-8")
            with open(Path(t) / "signals.csv", encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
        self.assertEqual(code, 0)
        self.assertIn("假資料", out)
        self.assertEqual(text.count("示範資料"), 3)  # 標題、頁首警示、頁尾
        self.assertIn("<svg", text)
        self.assertGreater(len(rows), 100)
        self.assertTrue(all(r["code"].startswith("DEMO") for r in rows))
        self.assertTrue(any(r["ret_20d"] == "" for r in rows) and any(r["ret_20d"] != "" for r in rows))

    def test_demo_is_deterministic(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            self.call("--demo", "--out", a)
            self.call("--demo", "--out", b)
            self.assertEqual((Path(a) / "signals.csv").read_bytes(), (Path(b) / "signals.csv").read_bytes())

    def test_empty_database_says_to_collect_first(self):
        with tempfile.TemporaryDirectory() as t:
            code, _, err = self.call("--offline", "--db", str(Path(t) / "e.db"), "--out", t)
        self.assertEqual(code, 1)
        self.assertIn("請先跑 collect.py", err)

    def test_offline_without_benchmark_prices_fails_with_reason(self):
        with tempfile.TemporaryDirectory() as t:
            db = Path(t) / "e.db"
            conn = store.open_db(str(db))
            conn.execute("INSERT INTO signals VALUES ('2026-12-01','SYN001','合成股001','',2,3,'[]','',1)")
            conn.commit()
            conn.close()
            code, _, err = self.call("--offline", "--db", str(db), "--out", t)
        self.assertEqual(code, 1)
        self.assertIn("沒有基準 0050", err)

    def test_bad_config_exits_2(self):
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "c.json"
            p.write_text('{"min_hits": 9}', encoding="utf-8")
            code, _, err = self.call("--offline", "--config", str(p))
        self.assertEqual(code, 2)
        self.assertIn("設定有問題", err)

    def test_offline_report_from_collected_database(self):
        with tempfile.TemporaryDirectory() as t:
            db = str(Path(t) / "s.db")
            conn = store.open_db(db)
            run(collect.collect(FakeWistock(), cfg(), conn))
            store.upsert_prices(conn, "0050", store.parse_history(FakeWistock().prices["0050"]))
            conn.commit()
            conn.close()
            code, out, _ = self.call("--offline", "--db", db, "--out", t)
            self.assertEqual(code, 0, out)
            self.assertIn("28 筆訊號", out)
            self.assertIn("累積 1 個交易日", (Path(t) / "report.html").read_text(encoding="utf-8"))


@unittest.skipUnless(importlib.util.find_spec("mcp"), "沒有安裝 mcp")
class Client(unittest.TestCase):
    def test_open_client_reuses_python_automation_client(self):
        import sys

        class Client:
            async def call_tool(self, tool, args):
                self.seen = (tool, args)
                return SimpleNamespace(content=[], is_error=False, structured_content={"資料日期": "2026-12-16"})

        fake = Client()

        async def go():
            sys.path.insert(0, str(Path(__file__).parent.parent / "python-automation"))
            import contextlib

            import wistock_client

            @contextlib.asynccontextmanager
            async def connect():
                yield fake

            original, wistock_client.connect = wistock_client.connect, connect
            try:
                async with store.open_client() as call:
                    return await call("run_strategies", {"min_hits": 2})
            finally:
                wistock_client.connect = original
                sys.path.pop(0)

        self.assertEqual(run(go()), {"資料日期": "2026-12-16"})
        self.assertEqual(fake.seen, ("run_strategies", {"min_hits": 2}))


if __name__ == "__main__":
    unittest.main()

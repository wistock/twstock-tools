"""python3 -m unittest -v test_wistock_df：不連網路。fixtures/ 是依 Wistock MCP 回傳結構合成的假資料（股號、股名、數值都是虛構的）。

需要 pandas；沒裝時整組跳過（CI 一定要有，見 test/jupyter-starter.test.mjs）。
"""
import asyncio
import copy
import json
import math
import re
import unittest
from pathlib import Path
from types import SimpleNamespace

try:
    import pandas as pd
    import wistock_df as wd
except ModuleNotFoundError as e:  # 只有 pandas 沒裝才跳過；別的模組壞了要讓它紅
    if e.name != "pandas":
        raise
    pd = wd = None

FIX = Path(__file__).parent / "fixtures"
load = lambda name: json.loads((FIX / f"{name}.json").read_text(encoding="utf-8"))
run = asyncio.run


class FakeWistock:
    """假的 Wistock：依工具名回答（值可以是 fixture、或 function(args)），並記下每次呼叫的工具與參數。"""

    def __init__(self, **tools):
        self.tools, self.calls = tools, []

    async def __call__(self, tool, args=None):
        self.calls.append((tool, args or {}))
        answer = self.tools[tool]
        return answer(args or {}) if callable(answer) else copy.deepcopy(answer)

    def args(self, tool):
        return [a for t, a in self.calls if t == tool]


def using(fake, coro_fn):
    """在 fake 連線下跑一個 async 函式（wistock_df 的函式會用目前這條連線，不會去連網路）。"""
    async def go():
        wd._session.set(fake)
        return await coro_fn()
    return asyncio.run(go())


class SyntheticFixtures(unittest.TestCase):
    """fixtures 是公開的：不得放真實股號、股名、券商或數值（MCP 原始資料不能整批公開）。"""

    def test_only_synthetic_codes_and_names(self):
        codes, names = set(), set()

        def scan(x):
            if isinstance(x, list):
                for v in x:
                    scan(v)
            if not isinstance(x, dict):
                return
            for k, v in x.items():
                if k in ("股號", "代號", "券商代號"):
                    codes.add(v)
                elif k in ("股名", "名稱", "券商名稱"):
                    names.add(v)
                elif k == "已比較":
                    names.update(v)
                elif k == "項目" and "·" in v:
                    names.add(v.split("·")[0])
                elif k == "股票":   # 「合成股001（SYN001）」
                    name, _, code = v.rstrip("）").partition("（")
                    names.add(name)
                    codes.add(code)
                scan(v)

        for path in sorted(FIX.glob("*.json")):
            scan(json.loads(path.read_text(encoding="utf-8")))
        self.assertGreater(len(codes), 50)
        self.assertEqual(sorted(c for c in codes if not re.fullmatch(r"SYNE?\d{2,3}|SB\d{2}", c)), [])
        self.assertEqual(sorted(n for n in names if not n.startswith("合成")), [])


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class ConversionTests(unittest.TestCase):
    def test_numbers_with_units_and_missing_values(self):
        split = lambda v: wd._split_num("t", v, "f")
        self.assertEqual(split("202461.0張"), (202461.0, "張"))
        self.assertEqual(split("-10.0%"), (-10.0, "%"))
        self.assertEqual(split("1,590"), (1590.0, ""))
        self.assertEqual(split("1.13億"), (1.13, "億"))
        self.assertEqual(split(3), (3.0, ""))
        for empty in (None, "", "--", " - ", "N/A"):
            self.assertTrue(math.isnan(split(empty)[0]), empty)

    def test_unreadable_numbers_raise(self):
        for bad in ("abc", "12abc34", "1/3", True, [1], {"a": 1}, "2026-12-16"):
            with self.assertRaises(wd.WistockDataError, msg=repr(bad)):
                wd._split_num("t", bad, "f")

    def test_period_labels_become_period_end_dates(self):
        end = lambda label: wd._period_end("t", label).strftime("%Y-%m-%d")
        self.assertEqual(end("2026Q3"), "2026-09-30")
        self.assertEqual(end("2025Q4"), "2025-12-31")
        self.assertEqual(end("2026年02月"), "2026-02-28")
        self.assertEqual(end("2026-12-08"), "2026-12-08")
        for bad in ("2026Q5", "2026年13月", "2026/12/08", "12-08", "昨天", "2026-02-30", 20261208, None):
            with self.assertRaises(wd.WistockDataError, msg=repr(bad)):
                wd._period_end("t", bad)

    def test_argument_validation(self):
        for bad in ("", "a", None, 2330, "x" * 31, "台\n積電"):
            with self.assertRaises(ValueError, msg=repr(bad)):
                wd._check_stock(bad)
        self.assertEqual(wd._check_stock(" SYN001 "), "SYN001")
        for bad in (0, -1, True, 1.5, "3", 501):
            with self.assertRaises(ValueError, msg=repr(bad)):
                wd._check_int("recent", bad, 1, 500)
        for bad in ("", "1abc", "a b", "Profit;drop", None):
            with self.assertRaises(ValueError, msg=repr(bad)):
                wd._check_key("option", bad)


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class PriceTests(unittest.TestCase):
    def test_real_response_becomes_typed_frame(self):
        raw = load("stock_price_history")
        df = wd.parse_price(raw, "SYN001")
        self.assertEqual(list(df.columns), wd.PRICE_COLUMNS)
        self.assertEqual(len(df), 30)
        self.assertTrue(pd.api.types.is_datetime64_any_dtype(df["date"]))
        for col in wd.PRICE_COLUMNS[1:]:
            self.assertEqual(df[col].dtype, "float64", col)
        self.assertTrue(df["date"].is_monotonic_increasing)
        last, src = df.iloc[-1], raw["日K"][-1]
        self.assertEqual((last["close"], last["volume"], last["change_pct"]), (src["收"], src["量(張)"], src["漲跌幅(%)"]))
        self.assertEqual(df.attrs["data_date"], src["日期"])
        self.assertEqual((df.attrs["source"], df.attrs["stock"]), ("Wistock", "SYN001"))

    def test_rows_are_sorted_and_missing_values_are_nan(self):
        raw = load("stock_price_history")
        raw["日K"] = raw["日K"][:3][::-1]
        raw["日K"][0]["漲跌"] = None
        raw["日K"][1]["參考價"] = "--"
        df = wd.parse_price(raw)
        self.assertTrue(df["date"].is_monotonic_increasing)
        self.assertEqual(df["change"].isna().sum() + df["ref_price"].isna().sum(), 2)

    def test_numbers_may_arrive_as_text(self):
        raw = load("stock_price_history")
        raw["日K"] = [{**raw["日K"][0], "量(張)": "39,537", "收": "2,490.5"}]
        df = wd.parse_price(raw)
        self.assertEqual((df.iloc[0]["volume"], df.iloc[0]["close"]), (39537.0, 2490.5))

    def test_empty_list_gives_empty_typed_frame(self):
        df = wd.parse_price({"日K": []}, "SYN001")
        self.assertTrue(df.empty)
        self.assertEqual(list(df.columns), wd.PRICE_COLUMNS)
        self.assertTrue(pd.api.types.is_datetime64_any_dtype(df["date"]))

    def test_unusable_responses_raise(self):
        not_found = load("stock_price_history_not_found")
        with self.assertRaisesRegex(wd.WistockDataError, "查無歷史股價"):
            wd.parse_price(not_found)
        for bad in ("字串", [1, 2], None, {"日K": "不是清單"}):
            with self.assertRaises(wd.WistockDataError, msg=repr(bad)):
                wd.parse_price(bad)

        def broken(change):
            raw = load("stock_price_history")
            raw["日K"] = raw["日K"][:3]
            change(raw["日K"])
            return raw
        cases = {
            "缺收盤": lambda rows: rows[1].pop("收"),
            "缺日期": lambda rows: rows[1].pop("日期"),
            "日期格式": lambda rows: rows[1].update({"日期": "2026/12/17"}),
            "日期不存在": lambda rows: rows[1].update({"日期": "2026-02-30"}),
            "收盤不是數字": lambda rows: rows[1].update({"收": "很高"}),
            "不是物件": lambda rows: rows.__setitem__(1, "x"),
            "日期重複": lambda rows: rows[1].update({"日期": rows[0]["日期"]}),
        }
        for label, change in cases.items():
            with self.assertRaises(wd.WistockDataError, msg=label):
                wd.parse_price(broken(change))

    def test_price_calls_the_right_tool_and_validates_input(self):
        fake = FakeWistock(stock_price_history=load("stock_price_history"))
        df = using(fake, lambda: wd.price("SYN001", recent=30))
        self.assertEqual(fake.calls, [("stock_price_history", {"stock": "SYN001", "recent": 30})])
        self.assertEqual(len(df), 30)
        for bad in ({"stock": ""}, {"stock": "SYN001", "recent": 0}):
            with self.assertRaises(ValueError):
                using(fake, lambda: wd.price(**bad))
        self.assertEqual(len(fake.calls), 1)  # 輸入不合法時根本沒有送出去


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class SeriesTests(unittest.TestCase):
    def test_profit_chart(self):
        df = wd.parse_chart(load("stock_chart_profit"))
        self.assertEqual(list(df.columns), wd.SERIES_COLUMNS)
        self.assertEqual(set(df["item"]), {"毛利率", "營業利益率", "稅後純益率", "營業收入"})
        self.assertEqual(len(df), 32)
        self.assertEqual(set(df["stock"]), {"合成股001"})
        row = df[(df["item"] == "毛利率") & (df["period"] == "2026Q3")].iloc[0]
        self.assertEqual((row["value"], row["unit"], row["date"].strftime("%Y-%m-%d")), (34.56, "percent", "2026-09-30"))
        self.assertEqual(df.attrs["last_period"], "2026Q3")
        self.assertEqual(df.attrs["data_date"], "2026-12-16")
        self.assertTrue(df["date"].is_monotonic_increasing or df.groupby("item")["date"].apply(lambda s: s.is_monotonic_increasing).all())

    def test_daily_series_data_date_is_the_latest_day(self):
        raw = load("stock_chart_external_ratio")
        raw["資料日期"] = "2026-12-10"   # 伺服器的資料日期比數列裡最新一天舊（實際回傳也會發生），以較新的為準
        df = wd.parse_chart(raw)
        self.assertEqual(df.attrs["data_date"], "2026-12-16")
        self.assertEqual(set(df["item"]), {"外成比", "投成比", "自成比(避險)"})
        self.assertEqual(len(df), 24)

    def test_monthly_series(self):
        df = wd.parse_chart(load("stock_chart_revenue"))
        self.assertIn(pd.Timestamp("2026-11-30"), set(df["date"]))
        self.assertEqual(df.attrs["last_period"], "2026年11月")

    def test_chart_failures(self):
        with self.assertRaisesRegex(wd.WistockDataError, "查無 Profit 圖表資料"):
            wd.parse_chart(load("stock_chart_not_found"))
        raw = load("stock_chart_profit")
        raw["圖表數列"][0]["數列"]["第三季"] = 1.0
        with self.assertRaises(wd.WistockDataError):
            wd.parse_chart(raw)
        raw = load("stock_chart_profit")
        raw["圖表數列"][0]["數列"]["2026Q3"] = "很高"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_chart(raw)
        raw = load("stock_chart_profit")
        del raw["圖表數列"][1]["數列"]
        with self.assertRaises(wd.WistockDataError):
            wd.parse_chart(raw)

    def test_empty_series_list_is_an_empty_frame(self):
        df = wd.parse_chart({"股票": "合成股001（SYN001）", "資料日期": "2026-12-16", "圖表數列": []})
        self.assertTrue(df.empty)
        self.assertEqual(list(df.columns), wd.SERIES_COLUMNS)
        self.assertEqual(df.attrs["data_date"], "2026-12-16")

    def test_chart_call(self):
        fake = FakeWistock(stock_chart=load("stock_chart_profit"))
        df = using(fake, lambda: wd.chart("SYN001", "Profit"))
        self.assertEqual(fake.calls, [("stock_chart", {"stock": "SYN001", "chart_option": "Profit"})])
        self.assertFalse(df.empty)
        with self.assertRaises(ValueError):
            using(fake, lambda: wd.chart("SYN001", "Profit; DROP"))


def clone_compare(payload, names):
    """用 compare_charts 的 fixture 當樣板，造出指定股名的版本（測分批用；只換名字，結構照舊）。"""
    template = [s for s in payload["數列"] if s["項目"].startswith("合成股001·")]
    series = [{**s, "項目": s["項目"].replace("合成股001", name)} for name in names for s in template]
    return {**payload, "已比較": list(names), "數列": series}


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class CompareTests(unittest.TestCase):
    def test_real_response(self):
        df, compared = wd.parse_compare(load("compare_charts_profit"))
        self.assertEqual(compared, ["合成股001", "合成股002", "合成股003"])
        self.assertEqual(set(df["stock"]), set(compared))
        self.assertEqual(set(df["item"]), {"毛利率", "營業利益率", "稅後純益率", "營業收入"})
        self.assertEqual(len(df), 3 * 4 * 8)
        self.assertIsNone(df.attrs["data_date"])   # compare_charts 沒有資料日期，圖上改標最新一期
        self.assertEqual(df.attrs["last_period"], "2026Q3")

    def test_item_must_name_its_stock(self):
        raw = load("compare_charts_profit")
        raw["數列"][0]["項目"] = "毛利率"
        with self.assertRaisesRegex(wd.WistockDataError, "看不出是哪一檔"):
            wd.parse_compare(raw)

    def test_all_stocks_compared(self):
        fake = FakeWistock(compare_charts=load("compare_charts_profit"))
        df = using(fake, lambda: wd.compare_charts(["合成股001", "合成股002", "合成股003"]))
        self.assertEqual(df.attrs["compared"], ["合成股001", "合成股002", "合成股003"])
        self.assertEqual(fake.args("compare_charts"), [{"stocks": ["合成股001", "合成股002", "合成股003"], "chart_option": "Profit"}])

    def test_missing_stock_raises_instead_of_dropping_it(self):
        fake = FakeWistock(compare_charts=load("compare_charts_partial"))
        with self.assertRaisesRegex(wd.WistockDataError, "只比較到"):
            using(fake, lambda: wd.compare_charts(["SYN001", "9999999"]))

    def test_more_than_four_stocks_are_split_into_batches(self):
        base = load("compare_charts_profit")
        fake = FakeWistock(compare_charts=lambda args: clone_compare(base, args["stocks"]))
        stocks = ["甲公司", "乙公司", "丙公司", "丁公司", "戊公司", "己公司"]
        df = using(fake, lambda: wd.compare_charts(stocks + ["甲公司"]))   # 重複的只算一次
        self.assertEqual([len(a["stocks"]) for a in fake.args("compare_charts")], [4, 2])
        self.assertEqual(df.attrs["compared"], stocks)
        self.assertEqual(df["stock"].nunique(), 6)

    def test_server_refusal_raises(self):
        fake = FakeWistock(compare_charts=load("compare_charts_too_many"))
        with self.assertRaisesRegex(wd.WistockDataError, "最多 4 檔"):
            using(fake, lambda: wd.compare_charts(["SYN001"]))

    def test_bad_arguments(self):
        for bad in ("SYN001", [], None, [""]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                using(FakeWistock(), lambda: wd.compare_charts(bad))


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class FinancialsAndBrokerTests(unittest.TestCase):
    def test_income_statement_long_form(self):
        df = wd.parse_financials(load("stock_financials_income"))
        self.assertEqual(list(df.columns), wd.FINANCIAL_COLUMNS)
        self.assertEqual(df["item"].nunique(), 10)
        self.assertEqual(len(df), 80)
        row = df[(df["item"] == "營業毛利") & (df["period"] == "2026Q3")].iloc[0]
        self.assertEqual(row["value"], 299.19)
        eps = df[df["item"] == "每股盈餘(元)"]
        self.assertTrue(eps["date"].is_monotonic_increasing)
        self.assertEqual(df.attrs["data_date"], "2026-12-16")
        self.assertEqual(df.attrs["statement"], "綜合損益表")

    def test_etf_without_financials_is_an_empty_typed_frame(self):
        df = wd.parse_financials(load("stock_financials_etf_empty"))
        self.assertTrue(df.empty)
        self.assertEqual(list(df.columns), wd.FINANCIAL_COLUMNS)
        self.assertEqual(df["value"].dtype, "float64")

    def test_values_must_line_up_with_periods(self):
        raw = load("stock_financials_income")
        raw["主要科目"][0]["數值"] = raw["主要科目"][0]["數值"][:-1]
        with self.assertRaisesRegex(wd.WistockDataError, "對不上"):
            wd.parse_financials(raw)
        with self.assertRaises(wd.WistockDataError):
            wd.parse_financials({"股票": "x"})

    def test_financials_statement_is_validated(self):
        with self.assertRaises(ValueError):
            using(FakeWistock(), lambda: wd.financials("SYN001", "profit"))
        fake = FakeWistock(stock_financials=load("stock_financials_income"))
        using(fake, lambda: wd.financials("SYN001", "balance", recent=4))
        self.assertEqual(fake.calls[0][1], {"stock": "SYN001", "statement": "balance", "recent": 4})

    def test_broker_tables(self):
        buy = wd.parse_broker_table(load("stock_table_buy"), "buy")
        self.assertEqual(list(buy.columns), wd.BROKER_COLUMNS)
        self.assertEqual(buy.iloc[0].to_dict(), {"side": "buy", "broker_id": "SB01", "broker": "合成券商01", "lots": 860.0,
                                                 "avg_price": 146.68, "amount_mn": 126.14})
        self.assertEqual(buy.attrs["data_date"], "2026-12-17")
        sell = wd.parse_broker_table(load("stock_table_sell"), "sell")
        self.assertEqual(set(sell["side"]), {"sell"})
        self.assertEqual(sell.iloc[0]["lots"], 920.0)   # 賣超張數用正數表示，方向看 side

    def test_broker_table_failures(self):
        raw = load("stock_table_buy")
        del raw["近幾筆"][0]["買超張數"]
        with self.assertRaisesRegex(wd.WistockDataError, "買超張數"):
            wd.parse_broker_table(raw, "buy")
        with self.assertRaises(wd.WistockDataError):   # 拿賣超的表當買超解
            wd.parse_broker_table(load("stock_table_sell"), "buy")
        with self.assertRaises(ValueError):
            using(FakeWistock(), lambda: wd.broker_table("SYN001", "both"))

    def test_broker_call_picks_the_right_table(self):
        fake = FakeWistock(stock_table=load("stock_table_sell"))
        using(fake, lambda: wd.broker_table("SYN001", "sell"))
        self.assertEqual(fake.calls[0][1], {"stock": "SYN001", "option": "BrkSellNet"})


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class RankTests(unittest.TestCase):
    def test_volume_ranking(self):
        fake = FakeWistock(rank_stocks=load("rank_stocks_volume"))
        df = using(fake, lambda: wd.rank("成交量", top=20))
        self.assertEqual(list(df.columns), wd.RANK_COLUMNS)
        self.assertEqual(len(df), 20)
        self.assertEqual(df.iloc[0].to_dict(), {"rank": 1, "code": "SYN001", "name": "合成股001", "industry": "資訊服務", "value": 88000.0})
        self.assertEqual((df.attrs["unit"], df.attrs["data_date"], df.attrs["total"]), ("張", "2026-12-16", 1963))
        self.assertTrue(df["value"].is_monotonic_decreasing)

    def test_units_differ_per_column(self):
        pct = using(FakeWistock(rank_stocks=load("rank_stocks_change_pct_asc")), lambda: wd.rank("漲跌幅", "asc", 5))
        self.assertEqual((pct.attrs["unit"], pct.iloc[0]["value"]), ("%", -9.8))
        cap = using(FakeWistock(rank_stocks=load("rank_stocks_market_cap")), lambda: wd.rank("市值", top=3))
        self.assertEqual(cap.attrs["unit"], "億")

    def test_more_than_one_page_uses_offset(self):
        page = load("rank_stocks_volume")
        fake = FakeWistock(rank_stocks=page)
        df = using(fake, lambda: wd.rank("成交量", top=45, market="上櫃"))
        sent = fake.args("rank_stocks")
        self.assertEqual([(a["top"], a.get("offset")) for a in sent], [(20, None), (20, 20), (5, 40)])
        self.assertTrue(all(a["market_type"] == "上櫃" for a in sent))
        self.assertEqual(list(df["rank"]), list(range(1, 46)))   # 名次跨頁連續

    def test_stops_when_the_server_has_no_more(self):
        pages = [load("rank_stocks_volume"), {**load("rank_stocks_volume"), "清單": []}]
        fake = FakeWistock(rank_stocks=lambda args: pages.pop(0))
        df = using(fake, lambda: wd.rank("成交量", top=60))
        self.assertEqual(len(df), 20)

    def test_failures(self):
        raw = load("rank_stocks_volume")
        raw["清單"][3].pop("成交量")
        with self.assertRaisesRegex(wd.WistockDataError, "缺少「成交量」"):
            wd.parse_rank(raw, "成交量")
        raw = load("rank_stocks_volume")
        raw["清單"][0]["股號"] = "<script>"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_rank(raw, "成交量")
        raw = load("rank_stocks_volume")
        raw["清單"][0]["成交量"] = "202461.0元"
        with self.assertRaisesRegex(wd.WistockDataError, "不同單位"):
            wd.parse_rank(raw, "成交量")
        raw = load("rank_stocks_volume")
        raw["資料日期"] = "昨天"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_rank(raw, "成交量")
        for kwargs in ({"order": "up"}, {"market": "興櫃"}, {"top": 0}, {"top": 201}):
            with self.assertRaises(ValueError, msg=str(kwargs)):
                using(FakeWistock(), lambda: wd.rank("成交量", **kwargs))

    def test_date_change_between_pages_raises(self):
        a, b = load("rank_stocks_volume"), load("rank_stocks_volume")
        b["資料日期"] = "2026-12-17"
        answers = [a, b]
        fake = FakeWistock(rank_stocks=lambda args: answers.pop(0))
        with self.assertRaisesRegex(wd.WistockDataError, "資料日期從"):
            using(fake, lambda: wd.rank("成交量", top=40))


def strategy_pages():
    return {p["offset"]: p["response"] for p in load("run_strategies_pages")}


KEYS = ["MajorBrkTopNContBuy", "FIIITrustContBuy", "PriceNewRecord"]


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class StrategiesTests(unittest.TestCase):
    def test_intersection(self):
        fake = FakeWistock(run_strategies=load("run_strategies_intersection"))
        df = using(fake, lambda: wd.strategies(KEYS, min_hits=2, global_filters=[{"欄位": "市值", "op": "gt", "值": 0}]))
        self.assertEqual(list(df.columns), wd.STRATEGIES_COLUMNS)
        self.assertEqual(list(df["code"]), ["SYN001", "SYN002", "SYN003", "SYN004"])
        self.assertEqual(set(df["hits"]), {2})
        self.assertEqual((df.attrs["matched"], df.attrs["candidates"], df.attrs["data_date"]), (4, 54, "2026-12-16"))
        self.assertEqual(len(fake.calls), 1)   # 第一頁最後一筆已經低於門檻，不用再翻頁
        self.assertEqual(fake.calls[0][1]["min_hits"], 2)
        self.assertEqual(fake.calls[0][1]["global_filters"], [{"欄位": "市值", "op": "gt", "值": 0}])

    def test_paginates_through_all_candidates(self):
        pages = strategy_pages()
        fake = FakeWistock(run_strategies=lambda args: copy.deepcopy(pages[args.get("offset", 0)]))
        df = using(fake, lambda: wd.strategies(KEYS))
        self.assertEqual([a.get("offset") for a in fake.args("run_strategies")], [None, 20, 40])
        self.assertEqual((len(df), df["code"].is_unique), (54, True))
        self.assertEqual(df.attrs["min_hits"], 1)
        self.assertEqual(df["hits"].dtype, "int64")

    def test_zero_matches_is_an_empty_typed_frame(self):
        fake = FakeWistock(run_strategies=load("run_strategies_zero_match"))
        df = using(fake, lambda: wd.strategies(["PriceNewRecord", "RevYoYContGrow", "FIIITrustContBuy"], min_hits=2))
        self.assertTrue(df.empty)   # 伺服器這時會改列全部候選（命中 1 個），不能把它們當成交集
        self.assertEqual(list(df.columns), wd.STRATEGIES_COLUMNS)
        self.assertEqual(df["hits"].dtype, "int64")
        self.assertEqual((df.attrs["matched"], df.attrs["candidates"]), (0, 38))
        self.assertIn("只取得前 20 檔", df.attrs["note"])   # 母體說明要帶出來
        self.assertEqual(df.attrs["incomplete"], ["RevYoYContGrow"])

    def test_count_mismatch_with_server_raises(self):
        page = load("run_strategies_intersection")
        page["該門檻符合"] = 5
        with self.assertRaisesRegex(wd.WistockDataError, "伺服器說有 5 檔"):
            using(FakeWistock(run_strategies=page), lambda: wd.strategies(KEYS, min_hits=2))

    def test_page_failures(self):
        page = load("run_strategies_intersection")
        page["清單"][0]["命中策略數"] = "三個"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_strategies_page(page)
        page = load("run_strategies_intersection")
        page["清單"][0]["命中策略數"] = "4/3"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_strategies_page(page)
        with self.assertRaises(wd.WistockDataError):
            wd.parse_strategies_page({"note": "查無策略"})
        page = load("run_strategies_intersection")
        page["資料日期"] = "2026-13-01"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_strategies_page(page)

    def test_date_change_between_pages_raises(self):
        pages = strategy_pages()
        pages[20]["資料日期"] = "2026-12-17"
        fake = FakeWistock(run_strategies=lambda args: copy.deepcopy(pages[args.get("offset", 0)]))
        with self.assertRaisesRegex(wd.WistockDataError, "資料日期從"):
            using(fake, lambda: wd.strategies(KEYS))

    def test_argument_validation(self):
        for bad in ([], "MajorBrkTopNContBuy", None, ["bad key"]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                using(FakeWistock(), lambda: wd.strategies(bad))
        for bad in (0, 4, True):
            with self.assertRaises(ValueError, msg=repr(bad)):
                using(FakeWistock(), lambda: wd.strategies(KEYS, min_hits=bad))


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class StrategyTests(unittest.TestCase):
    def test_single_strategy_keeps_its_own_columns(self):
        fake = FakeWistock(run_strategy=load("run_strategy_page1"))
        df = using(fake, lambda: wd.strategy("SMABullAlign", top=20))
        self.assertEqual(list(df.columns), ["code", "name", "industry", "收盤價"])
        self.assertEqual(len(df), 20)
        self.assertEqual((df.iloc[0]["code"], df.iloc[0]["收盤價"]), ("SYN001", 10.25))
        self.assertEqual(df["收盤價"].dtype, "float64")
        self.assertEqual(df.attrs["units"], {"收盤價": "元"})
        self.assertEqual((df.attrs["matched"], df.attrs["data_date"]), (101, "2026-12-17"))

    def test_top_limits_rows(self):
        df = using(FakeWistock(run_strategy=load("run_strategy_page1")), lambda: wd.strategy("SMABullAlign", top=5))
        self.assertEqual(len(df), 5)

    def test_capped_strategies_stop_paging(self):
        page1, page2 = load("run_strategy_page1"), load("run_strategy_capped_page2")
        fake = FakeWistock(run_strategy=lambda args: page2 if args.get("offset") else page1)
        df = using(fake, lambda: wd.strategy("KeyRatesContGrow", top=60))
        self.assertEqual(len(df), 20)   # 符合 101 檔但資料只提供前 20 檔，翻到第二頁沒有表格就停
        self.assertEqual([a.get("offset") for a in fake.args("run_strategy")], [None, 20])

    def test_unknown_strategy_raises_with_server_note(self):
        with self.assertRaisesRegex(wd.WistockDataError, "查無策略 NoSuchKey"):
            using(FakeWistock(run_strategy=load("run_strategy_unknown")), lambda: wd.strategy("NoSuchKey"))

    def test_no_matches_is_an_empty_frame(self):
        page = {"策略": "SMABullAlign", "資料日期": "2026-12-17", "符合檔數": 0}
        df = using(FakeWistock(run_strategy=page), lambda: wd.strategy("SMABullAlign"))
        self.assertTrue(df.empty)
        self.assertEqual(df.attrs["matched"], 0)

    def test_text_columns_stay_text_and_bad_codes_raise(self):
        rows = [{"股號": "SYN001", "股名": "合成股001", "訊號": "多頭"}, {"股號": "SYN003", "股名": "合成股003", "訊號": "整理"}]
        df = wd.build_strategy_frame(rows, "2026-12-17", 2, "X")
        self.assertEqual(list(df["訊號"]), ["多頭", "整理"])
        page = load("run_strategy_page1")
        page["清單"][0]["股號"] = "../etc"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_strategy_page(page)


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class LookupTests(unittest.TestCase):
    def test_code_and_name(self):
        fake = FakeWistock(stock_snapshot=load("stock_snapshot"))
        self.assertEqual(using(fake, lambda: wd.lookup("合成股001")), {"code": "SYN001", "name": "合成股001"})
        self.assertEqual(fake.calls, [("stock_snapshot", {"stock": "合成股001"})])

    def test_unknown_stock_raises(self):
        with self.assertRaises(wd.WistockDataError):
            using(FakeWistock(stock_snapshot=load("stock_snapshot_not_found")), lambda: wd.lookup("不存在股票ZZZ"))
        raw = load("stock_snapshot")
        raw["個股"]["股號"] = "../x"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_lookup(raw)
        with self.assertRaises(ValueError):
            using(FakeWistock(), lambda: wd.lookup(""))


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class HealthTests(unittest.TestCase):
    def test_health_scores(self):
        df = wd.parse_health(load("stock_health"))
        self.assertEqual(list(df.columns), wd.HEALTH_COLUMNS)
        self.assertEqual(df.set_index("facet")["score"].to_dict(), {"籌碼面": 6, "技術面": 2, "基本面": 7})
        self.assertEqual(set(df["max_score"]), {10})
        self.assertEqual((df.attrs["total_score"], df.attrs["total_max"]), (15, 30))
        self.assertEqual((df.attrs["data_date"], df.attrs["stock"]), ("2026-12-16", "合成股001"))
        self.assertTrue(df.attrs["verdict"])

    def test_health_failures(self):
        raw = load("stock_health")
        raw["面向"][0]["分數"] = "很好"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_health(raw)
        raw = load("stock_health")
        raw["總分"] = "31/30"
        with self.assertRaises(wd.WistockDataError):
            wd.parse_health(raw)
        with self.assertRaises(wd.WistockDataError):
            wd.parse_health({"note": "查無此股"})


@unittest.skipIf(wd is None, "沒有安裝 pandas")
class ConnectionTests(unittest.TestCase):
    def client(self, *answers):
        """假的 wistock_client：依序給答案（例外就丟、其他就回傳）。"""
        class LoginRequired(RuntimeError):
            pass
        answers = list(answers)

        async def call(client, tool, args):
            a = answers.pop(0)
            if isinstance(a, Exception):
                raise a
            return a
        return SimpleNamespace(call=call, LoginRequired=LoginRequired), answers

    def test_access_errors_point_to_the_free_trial(self):
        for code, wording in (("mcp_not_enabled", "還沒有開通 MCP"), ("plan_required", "級別不含")):
            wc, _ = self.client(RuntimeError(f"stock_angle 失敗：{code}"))
            with self.assertRaises(wd.NeedAccess) as ctx:
                run(wd._guarded_call(wc, None, "stock_angle", {}))
            self.assertIn(wording, str(ctx.exception))
            self.assertIn(wd.TRIAL_URL, str(ctx.exception))
            self.assertIn("@wistock", str(ctx.exception))

    def test_login_required_is_not_swallowed(self):
        wc, _ = self.client()
        wc.call = None

        async def raising(client, tool, args):
            raise wc.LoginRequired("請先登入")
        wc.call = raising
        with self.assertRaises(wc.LoginRequired):
            run(wd._guarded_call(wc, None, "t", {}))

    def test_transient_error_is_retried_once(self):
        import unittest.mock as mock
        wc, answers = self.client(RuntimeError("run_strategy 失敗：資料來源暫時異常，請稍後再試"), {"ok": 1})
        with mock.patch.object(wd.asyncio, "sleep", new=mock.AsyncMock()):
            self.assertEqual(run(wd._guarded_call(wc, None, "run_strategy", {})), {"ok": 1})
        wc, answers = self.client(*[RuntimeError("資料來源暫時異常")] * 2)
        with mock.patch.object(wd.asyncio, "sleep", new=mock.AsyncMock()), self.assertRaisesRegex(RuntimeError, "暫時異常"):
            run(wd._guarded_call(wc, None, "run_strategy", {}))
        self.assertEqual(answers, [])   # 只重試一次

    def test_other_tool_errors_pass_through(self):
        wc, _ = self.client(RuntimeError("stock_chart 失敗：參數錯誤"))
        with self.assertRaisesRegex(RuntimeError, "參數錯誤"):
            run(wd._guarded_call(wc, None, "stock_chart", {}))

    def test_exception_groups_are_unwrapped(self):
        class Group(Exception):
            def __init__(self, *exceptions):
                self.exceptions = exceptions
        inner = wd.NeedAccess("x")
        self.assertIs(wd._unwrap(Group(Group(inner))), inner)
        two = Group(inner, ValueError())
        self.assertIs(wd._unwrap(two), two)

    def test_sync_wrapper(self):
        fake = FakeWistock(stock_price_history=load("stock_price_history"))
        token = wd._session.set(fake)
        try:
            df = wd.sync.price("SYN001")
            self.assertEqual(len(df), 30)

            async def inside_loop():
                return wd.sync.price("SYN001")
            with self.assertRaisesRegex(RuntimeError, "await wd.price"):
                run(inside_loop())
        finally:
            wd._session.reset(token)
        with self.assertRaises(AttributeError):
            wd.sync.not_a_function
        self.assertTrue(set(wd._ASYNC_API) <= set(dir(wd)))

    def test_every_public_function_is_documented_in_the_module_header(self):
        for name in wd._ASYNC_API:
            self.assertIn(name, wd.__doc__)
            self.assertTrue(getattr(wd, name).__doc__, name)


if __name__ == "__main__":
    unittest.main()

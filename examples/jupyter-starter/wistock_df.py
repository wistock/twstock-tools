"""把 Wistock MCP 的回傳變成 pandas DataFrame：登入一次，一行一張表。

    Jupyter（支援 top-level await）：
        import wistock_df as wd
        df = await wd.price("2330")

    一般 .py 腳本（同步版）：
        import wistock_df as wd
        df = wd.sync.price("2330")

函式一覽（欄位表在 README）：
    check()                              連線檢查；沒登入或沒權限時，錯誤訊息就是該怎麼做
    lookup(stock)                        股號與股名（圖標題用）
    price(stock, recent=122)             日 K
    financials(stock, statement, recent) 財報（損益／資產負債／現金流量）
    chart(stock, option)                 一張線圖的數列（獲利能力、法人買賣超、營收…）
    compare_charts(stocks, option)       多檔疊同一個指標（一次最多 4 檔，超過會自動分批）
    broker_table(stock, side)            券商買超／賣超分點（只有最新一天）
    rank(column, order, top, market)     全市場依某一欄排名
    strategies(trick_keys, min_hits)     多策略命中數（交集選股）
    strategy(trick_key, top)             單一策略的符合清單
    health(stock)                        個股健檢分數

共通約定：
- 日期是 datetime64，數字是 float，缺值是 NaN；「203,461張」「-10.0%」這種帶單位的字串會拆成數字，單位記在 df.attrs["unit"]。
- df.attrs["data_date"] 是資料日期（YYYY-MM-DD；季資料沒有這個欄位時是 None，改看 attrs["last_period"]），df.attrs["source"] 是 "Wistock"，畫圖時標在圖上。
- 回傳格式不符預期（缺欄位、日期或數字壞掉、查不到）一律丟 WistockDataError，不會悄悄回傳空表。
  只有「查得到、但那個條件下本來就沒有資料」才回空表（例如 ETF 沒有財報、今天沒有股票命中交集）。
- 沒登入丟 LoginRequired、沒權限丟 NeedAccess。

這個檔案本身不連網路；只有真的呼叫函式時才會載入 ../python-automation/wistock_client.py。
"""
import asyncio
import contextlib
import contextvars
import math
import re
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
SOURCE = "Wistock"
TRIAL_URL = "https://www.wistock.ai/mcp/?src=dev"
LOGIN_HINT = "python ../python-automation/wistock_client.py login"
MAX_COMPARE = 4      # 伺服器一張圖最多疊 4 檔
MAX_PAGES = 50       # 分頁上限，避免伺服器行為異常時無限迴圈
RANK_PAGE = 20       # rank_stocks 一次最多給 20 檔
ACCESS_CODES = re.compile(r"mcp_not_enabled|plan_required")


class WistockDataError(ValueError):
    """Wistock 回傳的內容不能用（缺欄位、格式壞掉、查不到）。"""


class NeedAccess(RuntimeError):
    """帳號沒開通 MCP，或級別不含這項功能。訊息裡有免費開通的連結。"""


def __getattr__(name):
    # LoginRequired 住在 wistock_client（那邊才有 mcp 套件）；要用 wd.LoginRequired 時才載入
    if name == "LoginRequired":
        return _load_client().LoginRequired
    raise AttributeError(name)


# ───────────────────────── 連線 ─────────────────────────

_session = contextvars.ContextVar("wistock_df_call", default=None)


def _load_client():
    sys.path.insert(0, str(HERE.parent / "python-automation"))
    try:
        import wistock_client
    finally:
        sys.path.pop(0)
    return wistock_client


def _unwrap(exc):
    """anyio 會把例外包進 ExceptionGroup；只有一個時拆開，讓呼叫端能直接 except 真正的錯誤。"""
    while getattr(exc, "exceptions", None) and len(exc.exceptions) == 1:
        exc = exc.exceptions[0]
    return exc


def _access_error(message):
    if "mcp_not_enabled" in message:
        what = "你的 Wistock 帳號還沒有開通 MCP"
    else:
        what = "你的帳號可以用 MCP，但目前的級別不含這項功能"
    return NeedAccess(f"{what}。可以先免費開通（再送 30 天進階版，每個帳號一次）：{TRIAL_URL}；已開通過或有問題，請洽官方 LINE @wistock。")


async def _guarded_call(wc, client, tool, args):
    for attempt in (1, 2):
        try:
            return await wc.call(client, tool, args)
        except wc.LoginRequired:
            raise
        except RuntimeError as e:
            text = str(e)
            if ACCESS_CODES.search(text):
                raise _access_error(text) from None
            if attempt == 1 and "暫時異常" in text:  # 資料來源偶爾瞬間異常，隔一下重試一次
                await asyncio.sleep(2)
                continue
            raise


@contextlib.asynccontextmanager
async def session():
    """連一次、連續查很多次（腳本用）。Notebook 每格各自連線也行（約 1.5 秒），不一定要用這個。"""
    existing = _session.get()
    if existing is not None:
        yield existing
        return
    wc = _load_client()
    try:
        async with wc.connect() as client:
            async def call(tool, args=None):
                return await _guarded_call(wc, client, tool, args or {})
            token = _session.set(call)
            try:
                yield call
            finally:
                _session.reset(token)
    except Exception as e:
        inner = _unwrap(e)
        if inner is e:
            raise
        raise inner from None


async def _call(tool, args):
    async with session() as call:
        return await call(tool, args)


# ───────────────────────── 驗證與轉換 ─────────────────────────

def _fail(tool, why, payload=None):
    note = payload.get("note") if isinstance(payload, dict) else None
    suffix = f"（伺服器說明：{note}）" if isinstance(note, str) and note else ""
    raise WistockDataError(f"{tool} 回傳格式不符：{why}{suffix}")


def _need_dict(tool, payload):
    if not isinstance(payload, dict):
        _fail(tool, f"預期是物件，收到 {type(payload).__name__}：{str(payload)[:80]}")
    return payload


def _need_list(tool, payload, key):
    value = payload.get(key)
    if not isinstance(value, list):
        _fail(tool, f"缺少「{key}」清單", payload)
    return value


def _day(tool, value, field="日期", payload=None):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value, re.ASCII):
        _fail(tool, f"{field}不是 YYYY-MM-DD：{value!r}", payload)
    try:
        return pd.Timestamp(value)
    except ValueError:
        _fail(tool, f"{field}不是真的日期：{value!r}", payload)


_NUM = re.compile(r"(-?\d+(?:\.\d+)?)\s*([^\d\s.,-]*)")


def _split_num(tool, value, field):
    """回傳 (float, 單位)。空值、"--" 是 NaN；其他看不懂的丟例外。"""
    if value is None or (isinstance(value, str) and value.strip() in ("", "--", "-", "N/A")):
        return math.nan, ""
    if isinstance(value, bool):
        _fail(tool, f"{field}不是數字：{value!r}")
    if isinstance(value, (int, float)):
        return float(value), ""
    if isinstance(value, str):
        m = _NUM.fullmatch(value.strip().replace(",", ""))
        if m:
            return float(m[1]), m[2]
    _fail(tool, f"{field}不是數字：{value!r}")


def _num(tool, value, field):
    return _split_num(tool, value, field)[0]


def _period_end(tool, label):
    """線圖數列的期別 → 該期的結束日。支援 2026Q3、2026-12-08、2026年04月。"""
    if not isinstance(label, str):
        _fail(tool, f"期別不是文字：{label!r}")
    if m := re.fullmatch(r"(\d{4})Q([1-4])", label):
        return pd.Timestamp(int(m[1]), int(m[2]) * 3, 1) + pd.offsets.MonthEnd(0)
    if m := re.fullmatch(r"(\d{4})年(\d{2})月", label):
        if not 1 <= int(m[2]) <= 12:
            _fail(tool, f"期別月份不對：{label!r}")
        return pd.Timestamp(int(m[1]), int(m[2]), 1) + pd.offsets.MonthEnd(0)
    return _day(tool, label, "期別")


def _check_stock(stock):
    if not isinstance(stock, str) or not 2 <= len(stock.strip()) <= 30 or not stock.isprintable():
        raise ValueError(f"stock 要給股名或股號（2～30 字）：{stock!r}")
    return stock.strip()


def _check_int(name, value, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f"{name} 要是 {low}～{high} 的整數：{value!r}")
    return value


def _check_key(name, value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,60}", value):
        raise ValueError(f"{name} 格式不對：{value!r}")
    return value


def _check_code(tool, value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9A-Za-z]{4,8}", value):
        _fail(tool, f"股號格式不對：{value!r}")
    return value


def _frame(columns, rows, dtypes=None, **attrs):
    df = pd.DataFrame(rows, columns=columns)
    if not rows and dtypes:  # 空表也要有正確的欄位型別，下游 groupby／畫圖才不會因為 object 欄位出錯
        df = df.astype(dtypes)
    df.attrs.update(source=SOURCE, **attrs)
    return df


def _stock_name(label):
    """「台積電（2330）」→ 台積電"""
    return re.sub(r"[（(]\w+[）)]\s*$", "", str(label)).strip()


# ───────────────────────── 解析（純函式，不連網路） ─────────────────────────

PRICE_COLUMNS = ["date", "ref_price", "open", "high", "low", "close", "change", "change_pct", "volume"]
_PRICE_FIELDS = {"date": "日期", "ref_price": "參考價", "open": "開", "high": "高", "low": "低", "close": "收",
                 "change": "漲跌", "change_pct": "漲跌幅(%)", "volume": "量(張)"}
_PRICE_REQUIRED = ("date", "open", "high", "low", "close", "volume")


def parse_price(payload, stock=""):
    tool = "stock_price_history"
    rows = []
    for i, item in enumerate(_need_list(tool, _need_dict(tool, payload), "日K")):
        if not isinstance(item, dict):
            _fail(tool, f"第 {i + 1} 筆日 K 不是物件")
        for key in _PRICE_REQUIRED:
            if _PRICE_FIELDS[key] not in item:
                _fail(tool, f"第 {i + 1} 筆日 K 缺少「{_PRICE_FIELDS[key]}」")
        row = {"date": _day(tool, item["日期"])}
        for key in PRICE_COLUMNS[1:]:
            row[key] = _num(tool, item.get(_PRICE_FIELDS[key]), _PRICE_FIELDS[key])
        rows.append(row)
    df = _frame(PRICE_COLUMNS, rows, {"date": "datetime64[ns]", **dict.fromkeys(PRICE_COLUMNS[1:], "float64")}, stock=stock)
    if df.empty:
        return df
    if df["date"].duplicated().any():
        _fail(tool, "日 K 有重複的日期")
    df = df.sort_values("date", ignore_index=True)
    df.attrs.update(source=SOURCE, stock=stock, data_date=df["date"].iloc[-1].strftime("%Y-%m-%d"))
    return df


SERIES_COLUMNS = ["stock", "date", "period", "item", "unit", "value"]


def _series_rows(tool, series, stock_of_item):
    rows = []
    for s in series:
        if not isinstance(s, dict) or not isinstance(s.get("項目"), str) or not isinstance(s.get("數列"), dict):
            _fail(tool, f"線圖數列格式不對：{str(s)[:100]}")
        stock, item = stock_of_item(s["項目"])
        unit = s.get("單位") if isinstance(s.get("單位"), str) else ""
        for period, value in s["數列"].items():
            rows.append({"stock": stock, "date": _period_end(tool, period), "period": period, "item": item,
                         "unit": unit, "value": _num(tool, value, f"{s['項目']} {period}")})
    return rows


def _optional_day(tool, payload, key="資料日期"):
    """資料日期有給就必須是真的日期；沒給回 None（compare_charts 沒有這個欄位）。"""
    return None if key not in payload else _day(tool, payload[key], key).strftime("%Y-%m-%d")


def _series_frame(rows, payload_day=None, **attrs):
    """data_date：伺服器回報的資料日期，或日線數列最新的一天（兩者取較新）；季線等沒有日期時是 None。
    last_period：數列裡最新一期的標籤（例如 2026Q3）。"""
    df = _frame(SERIES_COLUMNS, rows, {"date": "datetime64[ns]", "value": "float64"}, **attrs)
    if df.empty:
        df.attrs.update(data_date=payload_day, last_period=None)
        return df
    df = df.sort_values(["stock", "item", "date"], kind="stable", ignore_index=True)
    daily = df.loc[df["period"].str.fullmatch(r"\d{4}-\d{2}-\d{2}"), "date"]
    days = ([payload_day] if payload_day else []) + ([daily.max().strftime("%Y-%m-%d")] if len(daily) else [])
    last = df.loc[df["date"].idxmax(), "period"]
    df.attrs.update(source=SOURCE, data_date=max(days) if days else None, last_period=last, **attrs)
    return df


def parse_chart(payload):
    tool = "stock_chart"
    payload = _need_dict(tool, payload)
    stock = _stock_name(payload.get("股票", ""))
    rows = _series_rows(tool, _need_list(tool, payload, "圖表數列"), lambda item: (stock, item))
    return _series_frame(rows, _optional_day(tool, payload), stock=stock)


def parse_compare(payload):
    tool = "compare_charts"
    payload = _need_dict(tool, payload)

    def split(item):
        name, dot, metric = item.partition("·")
        if not dot or not name or not metric:
            _fail(tool, f"項目看不出是哪一檔：{item!r}")
        return name, metric

    rows = _series_rows(tool, _need_list(tool, payload, "數列"), split)
    compared = _need_list(tool, payload, "已比較")
    return _series_frame(rows), [str(x) for x in compared]


FINANCIAL_COLUMNS = ["stock", "date", "period", "item", "value"]


def parse_financials(payload):
    tool = "stock_financials"
    payload = _need_dict(tool, payload)
    stock = _stock_name(payload.get("股票", ""))
    periods = _need_list(tool, payload, "期別")
    accounts = _need_list(tool, payload, "主要科目")
    attrs = {"stock": stock, "statement": payload.get("報表", ""), "data_date": _optional_day(tool, payload), "last_period": None}
    if periods == ["沒有符合的資料"]:  # 例如 ETF 沒有財報：查得到，只是沒有資料
        return _frame(FINANCIAL_COLUMNS, [], {"date": "datetime64[ns]", "value": "float64"}, **attrs)
    rows = []
    for acc in accounts:
        values = acc.get("數值") if isinstance(acc, dict) else None
        if not isinstance(values, list) or not isinstance(acc.get("科目"), str) or len(values) != len(periods):
            _fail(tool, f"科目的數值筆數和期別對不上：{str(acc)[:100]}", payload)
        for period, value in zip(periods, values):
            rows.append({"stock": stock, "date": _period_end(tool, period), "period": period,
                         "item": acc["科目"], "value": _num(tool, value, f"{acc['科目']} {period}")})
    df = _frame(FINANCIAL_COLUMNS, rows, {"date": "datetime64[ns]", "value": "float64"}, **attrs)
    df = df.sort_values(["item", "date"], kind="stable", ignore_index=True)
    df.attrs.update(source=SOURCE, **{**attrs, "last_period": df.loc[df["date"].idxmax(), "period"]})
    return df


BROKER_COLUMNS = ["side", "broker_id", "broker", "lots", "avg_price", "amount_mn"]
_BROKER_FIELDS = {"buy": ("買超張數", "買進均價", "買超金額（百萬）"), "sell": ("賣超張數", "賣出均價", "賣超金額（百萬）")}
_BROKER_TABLE = {"buy": "BrkBuyNet", "sell": "BrkSellNet"}


def parse_broker_table(payload, side):
    tool = "stock_table"
    payload = _need_dict(tool, payload)
    lots_key, price_key, amount_key = _BROKER_FIELDS[side]
    rows = []
    for item in _need_list(tool, payload, "近幾筆"):
        if not isinstance(item, dict) or not isinstance(item.get("券商名稱"), str) or "券商代號" not in item:
            _fail(tool, f"券商資料格式不對：{str(item)[:100]}", payload)
        for key in (lots_key, price_key, amount_key):
            if key not in item:
                _fail(tool, f"券商資料缺少「{key}」：{str(item)[:100]}", payload)
        rows.append({"side": side, "broker_id": str(item["券商代號"]), "broker": item["券商名稱"],
                     "lots": _num(tool, item[lots_key], lots_key), "avg_price": _num(tool, item[price_key], price_key),
                     "amount_mn": _num(tool, item[amount_key], amount_key)})
    date = _day(tool, payload.get("資料日期"), "資料日期", payload).strftime("%Y-%m-%d")
    return _frame(BROKER_COLUMNS, rows, {"lots": "float64", "avg_price": "float64", "amount_mn": "float64"}, stock=_stock_name(payload.get("股票", "")), data_date=date)


RANK_COLUMNS = ["rank", "code", "name", "industry", "value"]


def parse_rank(payload, column, offset=0):
    tool = "rank_stocks"
    payload = _need_dict(tool, payload)
    day = _day(tool, payload.get("資料日期"), "資料日期", payload).strftime("%Y-%m-%d")
    rows, units = [], set()
    for i, item in enumerate(_need_list(tool, payload, "清單")):
        if not isinstance(item, dict) or column not in item:
            _fail(tool, f"清單裡缺少「{column}」：{str(item)[:100]}", payload)
        value, unit = _split_num(tool, item[column], column)
        units.add(unit)
        rows.append({"rank": offset + i + 1, "code": _check_code(tool, item.get("股號")), "name": str(item.get("股名") or ""),
                     "industry": str(item.get("類股") or ""), "value": value})
    if len(units) > 1:
        _fail(tool, f"同一欄出現不同單位：{sorted(units)}")
    total = re.search(r"共\s*(\d+)\s*檔", str(payload.get("已顯示", "")))
    return rows, day, (units.pop() if units else ""), int(total[1]) if total else None


STRATEGIES_COLUMNS = ["code", "name", "industry", "hits", "total"]


def _parse_hits(tool, text):
    m = re.fullmatch(r"(\d+)/(\d+)", text) if isinstance(text, str) else None
    if not m or int(m[1]) > int(m[2]):
        _fail(tool, f"命中策略數格式不對：{text!r}")
    return int(m[1]), int(m[2])


def parse_strategies_page(payload):
    tool = "run_strategies"
    payload = _need_dict(tool, payload)
    day = _day(tool, payload.get("資料日期"), "資料日期", payload).strftime("%Y-%m-%d")
    rows = []
    for item in _need_list(tool, payload, "清單"):
        if not isinstance(item, dict):
            _fail(tool, f"清單裡有看不懂的項目：{str(item)[:100]}")
        hits, total = _parse_hits(tool, item.get("命中策略數"))
        rows.append({"code": _check_code(tool, item.get("股號")), "name": str(item.get("股名") or ""),
                     "industry": str(item.get("類股") or ""), "hits": hits, "total": total})
    count = lambda k: payload[k] if isinstance(payload.get(k), int) and not isinstance(payload.get(k), bool) else None
    note = payload.get("母體說明") if isinstance(payload.get("母體說明"), str) else ""
    incomplete = [str(x) for x in payload.get("清單不完整的策略") or []]
    return {"day": day, "rows": rows, "matched": count("該門檻符合"), "candidates": count("候選總數(命中≥1)"),
            "note": note, "incomplete": incomplete}


_STRATEGY_BASE = {"股號": "code", "股名": "name", "類股": "industry"}


def parse_strategy_page(payload):
    """run_strategy 一頁：回傳 (資料日期, 符合檔數, 列清單)。每個策略的額外欄位不同，所以先留原樣。"""
    tool = "run_strategy"
    payload = _need_dict(tool, payload)
    day = _day(tool, payload.get("資料日期"), "資料日期", payload).strftime("%Y-%m-%d")
    matched = payload.get("符合檔數")
    if isinstance(matched, bool) or not isinstance(matched, int):
        _fail(tool, "缺少「符合檔數」", payload)
    listing = payload.get("清單")
    if listing is None and matched == 0:
        listing = []
    for item in _need_list(tool, {**payload, "清單": listing}, "清單"):
        if not isinstance(item, dict):
            _fail(tool, f"清單裡有看不懂的項目：{str(item)[:100]}")
        _check_code(tool, item.get("股號"))
    return day, matched, listing


def build_strategy_frame(rows, day, matched, trick_key):
    """把 run_strategy 的列轉成表：股號／股名／類股改英文欄名，其餘欄位保留中文原名，帶單位的字串轉成數字。"""
    tool = "run_strategy"
    extra = [k for r in rows for k in r if k not in _STRATEGY_BASE]
    extra = list(dict.fromkeys(extra))
    table = {"code": [r["股號"] for r in rows], "name": [str(r.get("股名") or "") for r in rows],
             "industry": [str(r.get("類股") or "") for r in rows]}
    units = {}
    for col in extra:
        cells = [r.get(col) for r in rows]
        try:
            parsed = [_split_num(tool, c, col) for c in cells]
        except WistockDataError:
            table[col] = cells  # 不是數字的欄位（例如文字說明）原樣保留
            continue
        table[col] = [p[0] for p in parsed]
        found = {p[1] for p in parsed if p[1]}
        if len(found) == 1:
            units[col] = found.pop()
    return pd.DataFrame(table).pipe(_with_attrs, trick_key=trick_key, data_date=day, matched=matched, units=units)


def _with_attrs(df, **attrs):
    df.attrs.update(source=SOURCE, **attrs)
    return df


def parse_lookup(payload):
    tool = "stock_snapshot"
    info = _need_dict(tool, payload).get("個股")
    if not isinstance(info, dict) or not isinstance(info.get("名稱"), str) or not info["名稱"].strip():
        _fail(tool, "查不到這檔股票（沒有「個股」名稱）", payload)
    return {"code": _check_code(tool, info.get("股號")), "name": info["名稱"].strip()}


HEALTH_COLUMNS = ["facet", "score", "max_score", "strength"]


def _score(tool, text, field):
    m = re.fullmatch(r"(\d+)/(\d+)", text) if isinstance(text, str) else None
    if not m or int(m[1]) > int(m[2]):
        _fail(tool, f"{field}不是「分數/滿分」：{text!r}")
    return int(m[1]), int(m[2])


def parse_health(payload):
    tool = "stock_health"
    payload = _need_dict(tool, payload)
    day = _day(tool, payload.get("健檢日期"), "健檢日期", payload).strftime("%Y-%m-%d")
    total, total_max = _score(tool, payload.get("總分"), "總分")
    rows = []
    for f in _need_list(tool, payload, "面向"):
        if not isinstance(f, dict) or not isinstance(f.get("面向"), str):
            _fail(tool, f"面向格式不對：{str(f)[:100]}", payload)
        score, top = _score(tool, f.get("分數"), f"{f['面向']}分數")
        rows.append({"facet": f["面向"], "score": score, "max_score": top, "strength": str(f.get("強弱") or "")})
    return _frame(HEALTH_COLUMNS, rows, stock=_stock_name(payload.get("股票", "")), data_date=day,
                  total_score=total, total_max=total_max, verdict=str(payload.get("總評") or ""))


# ───────────────────────── 對外函式（連線＋解析） ─────────────────────────

async def check():
    """連線檢查。成功回傳一行說明；沒登入、沒權限時丟例外，訊息就是下一步該做什麼。"""
    wc = _load_client()
    try:
        df = await price("2330", recent=1)
    except wc.LoginRequired:
        raise wc.LoginRequired(f"還沒登入，或登入已失效。請在終端機執行：{LOGIN_HINT}，登入後回來重新執行這一格。") from None
    return f"已連線 {wc.MCP_URL}；最新資料日期 {df.attrs['data_date']}"


async def lookup(stock):
    """股名或股號 → {"code": "2330", "name": "台積電"}。價格、籌碼的表本身不帶股名，畫圖要標是哪一檔時用。查不到丟 WistockDataError。"""
    return parse_lookup(await _call("stock_snapshot", {"stock": _check_stock(stock)}))


async def price(stock, recent=122):
    """日 K。欄位：date, ref_price, open, high, low, close, change, change_pct, volume（張）。最多近 122 個交易日。"""
    stock = _check_stock(stock)
    payload = await _call("stock_price_history", {"stock": stock, "recent": _check_int("recent", recent, 1, 500)})
    return parse_price(payload, stock)


async def financials(stock, statement="income", recent=8):
    """財報三表之一（income 損益／balance 資產負債／cashflow 現金流量）。長表：stock, date, period, item, value。"""
    if statement not in ("income", "balance", "cashflow"):
        raise ValueError(f"statement 要是 income／balance／cashflow：{statement!r}")
    payload = await _call("stock_financials", {"stock": _check_stock(stock), "statement": statement,
                                               "recent": _check_int("recent", recent, 1, 40)})
    return parse_financials(payload)


async def chart(stock, option):
    """stock_chart 的一張線圖數列，長表：stock, date, period, item, unit, value。option 例如 Profit、ExternalRatio、MajorNetBuy、Revenue。"""
    payload = await _call("stock_chart", {"stock": _check_stock(stock), "chart_option": _check_key("option", option)})
    return parse_chart(payload)


async def compare_charts(stocks, option="Profit"):
    """多檔同一個指標（預設 Profit＝毛利率／營益率／稅後純益率／營收）。欄位同 chart()。

    一次最多 4 檔，超過會自動分批；伺服器只比到其中幾檔時會丟例外（多半是股名或股號打錯），不會少算還假裝成功。
    df.attrs["compared"] 是伺服器實際比較的股名，順序同你給的清單（沒有中文字型時，可以用它對回股號當圖例）。
    """
    if isinstance(stocks, str) or not stocks:
        raise ValueError("stocks 要給一個清單，例如 ['2330', '2454']")
    names = list(dict.fromkeys(_check_stock(s) for s in stocks))
    frames, compared_names = [], []
    async with session() as call:
        for i in range(0, len(names), MAX_COMPARE):
            batch = names[i:i + MAX_COMPARE]
            payload = await call("compare_charts", {"stocks": batch, "chart_option": _check_key("option", option)})
            df, compared = parse_compare(payload)
            if len(compared) != len(batch):
                missing = len(batch) - len(compared)
                raise WistockDataError(f"compare_charts 只比較到 {compared}，{batch} 裡有 {missing} 檔查不到，請確認股名或股號")
            frames.append(df)
            compared_names += compared
    return _series_frame(pd.concat(frames, ignore_index=True).to_dict("records"), option=option, compared=compared_names)


async def broker_table(stock, side="buy"):
    """券商分點買超（buy）或賣超（sell）前幾名，只有最新一天。欄位：side, broker_id, broker, lots, avg_price, amount_mn（百萬元）。"""
    if side not in _BROKER_TABLE:
        raise ValueError(f"side 要是 buy 或 sell：{side!r}")
    payload = await _call("stock_table", {"stock": _check_stock(stock), "option": _BROKER_TABLE[side]})
    return parse_broker_table(payload, side)


async def rank(column, order="desc", top=20, market=None):
    """全市場依某一欄排名（成交量、漲跌幅、市值、收盤價、外資買賣超…）。欄位：rank, code, name, industry, value；單位在 attrs["unit"]。"""
    if order not in ("desc", "asc"):
        raise ValueError(f"order 要是 desc 或 asc：{order!r}")
    if market not in (None, "上市", "上櫃"):
        raise ValueError(f"market 要是 上市、上櫃或 None：{market!r}")
    top = _check_int("top", top, 1, 200)
    rows, day, unit, total = [], None, "", None
    async with session() as call:
        while len(rows) < top:
            args = {"column": column, "order": order, "top": min(RANK_PAGE, top - len(rows))}
            if market:
                args["market_type"] = market
            if rows:
                args["offset"] = len(rows)
            page_rows, page_day, unit, total = parse_rank(await call("rank_stocks", args), column, len(rows))
            if day not in (None, page_day):
                raise WistockDataError(f"rank_stocks 分頁途中資料日期從 {day} 變成 {page_day}（剛好在更新資料），請稍後重跑")
            day = page_day
            if not page_rows:
                break
            rows += page_rows
    rows = rows[:top]
    return _frame(RANK_COLUMNS, rows, {"rank": "int64", "value": "float64"}, column=column, order=order, unit=unit, data_date=day, total=total)


async def strategies(trick_keys, min_hits=None, global_filters=None):
    """多策略命中數。只回命中數 >= min_hits 的個股（省略＝只要命中 1 個）；min_hits＝策略數就是交集。

    欄位：code, name, industry, hits, total。attrs["note"] 是「部分策略只給前幾名」的母體說明，有就要跟著結果一起講。
    今天沒有任何股票達到門檻是正常結果，會回空表。
    """
    if not isinstance(trick_keys, (list, tuple)) or not trick_keys:
        raise ValueError("trick_keys 要給策略代號清單，例如 ['MajorBrkTopNContBuy', 'PriceNewRecord']（代號用 list_strategies 查）")
    keys = list(dict.fromkeys(_check_key("trick_keys", k) for k in trick_keys))
    threshold = 1 if min_hits is None else _check_int("min_hits", min_hits, 1, len(keys))
    args = {"trick_keys": keys, "min_hits": threshold}
    if global_filters:
        args["global_filters"] = global_filters
    picked, seen, offset, first = {}, 0, 0, None
    async with session() as call:
        for _ in range(MAX_PAGES):
            page = parse_strategies_page(await call("run_strategies", {**args, **({"offset": offset} if offset else {})}))
            first = first or page
            if page["day"] != first["day"]:
                raise WistockDataError(f"run_strategies 分頁途中資料日期從 {first['day']} 變成 {page['day']}，請稍後重跑")
            if not page["rows"]:
                break
            seen += len(page["rows"])
            picked.update({r["code"]: r for r in page["rows"] if r["hits"] >= threshold})
            done = page["rows"][-1]["hits"] < threshold or (first["candidates"] is not None and seen >= first["candidates"])
            if done:
                break
            offset = seen
        else:
            raise WistockDataError(f"run_strategies 分頁超過 {MAX_PAGES} 頁還沒結束")
    if first["matched"] is not None and len(picked) != first["matched"]:
        raise WistockDataError(f"run_strategies 分頁合併後有 {len(picked)} 檔達標，但伺服器說有 {first['matched']} 檔")
    return _frame(STRATEGIES_COLUMNS, list(picked.values()), {"hits": "int64", "total": "int64"}, trick_keys=keys, min_hits=threshold, data_date=first["day"],
                  matched=first["matched"], candidates=first["candidates"], note=first["note"], incomplete=first["incomplete"])


async def strategy(trick_key, top=20, filters=None, global_filters=None, sort_by=None):
    """單一策略的符合清單（前 top 檔）。欄位：code, name, industry，加上該策略自己的欄位（中文原名，帶單位的轉成數字）。

    有些策略資料只提供前 20 檔，所以拿到的可能比 attrs["matched"]（符合檔數）少。
    """
    args = {"trick_key": _check_key("trick_key", trick_key)}
    args.update({k: v for k, v in (("filters", filters), ("global_filters", global_filters), ("sort_by", sort_by)) if v})
    top = _check_int("top", top, 1, 200)
    rows, day, matched = [], None, None
    async with session() as call:
        for _ in range(MAX_PAGES):
            payload = await call("run_strategy", {**args, **({"offset": len(rows)} if rows else {})})
            if rows and isinstance(payload, dict) and "清單" not in payload:
                break  # 「資料只提供前 20 檔」：後面的頁沒有表格
            page_day, page_matched, listing = parse_strategy_page(payload)
            if day not in (None, page_day):
                raise WistockDataError(f"run_strategy 分頁途中資料日期從 {day} 變成 {page_day}，請稍後重跑")
            day, matched = page_day, page_matched
            if not listing:
                break
            rows += listing
            if len(rows) >= min(top, matched):
                break
        else:
            raise WistockDataError(f"run_strategy 分頁超過 {MAX_PAGES} 頁還沒結束")
    return build_strategy_frame(rows[:top], day, matched, args["trick_key"])


async def health(stock):
    """個股健檢三面向分數。欄位：facet, score, max_score, strength；總分、總評在 attrs（total_score, total_max, verdict）。"""
    return parse_health(await _call("stock_health", {"stock": _check_stock(stock)}))


# ───────────────────────── 同步版（給一般 .py） ─────────────────────────

_ASYNC_API = ("check", "lookup", "price", "financials", "chart", "compare_charts", "broker_table", "rank", "strategies", "strategy", "health")


class _Sync:
    """wd.sync.price("2330")：同樣的函式，不用 await。Jupyter 裡請直接 await，不要用這個。"""

    def __getattr__(self, name):
        if name not in _ASYNC_API:
            raise AttributeError(name)
        fn = globals()[name]

        def run(*args, **kwargs):
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return asyncio.run(fn(*args, **kwargs))
            raise RuntimeError(f"這裡已經有在跑的 event loop（例如 Jupyter）：請改用 await wd.{name}(...)")

        run.__doc__ = fn.__doc__
        return run


sync = _Sync()

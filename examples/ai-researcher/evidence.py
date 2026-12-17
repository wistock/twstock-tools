"""把 Wistock 的回傳整理成「事實清單」：每一筆都有數值、單位、資料日期、出處工具。

AI 只准看這份清單，所以這裡是整個範例的資料關口：
- 回傳不是這一檔股票、缺資料日期、格式不對 → 丟 QueryError，不猜、不補。
- 個別數列缺（例如銀行股沒有毛利率）→ 記在 missing，輸出時照實寫「缺資料」。
- 程式自己算出來的數字（加總、差）一定標 derived，AI 不准自己算。
不連網路。
"""
import math
from dataclasses import dataclass

import sources

QueryError = sources.QueryError
ASPECTS = ("籌碼面", "技術面", "基本面")


def fmt_number(v):
    text = f"{v:,.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


@dataclass(frozen=True)
class Fact:
    id: str
    label: str
    value: float
    unit: str
    date: str          # 資料日期或期別（2026-12-16、2026Q3、2026年11月）
    tool: str          # 出處工具
    derived: bool = False       # True＝程式用原始數字算出來的
    also: tuple = ()            # 單位裡出現的其他數字（滿分 30 的 30），文字裡寫到也算有出處

    @property
    def shown(self):
        """給人看的數值：千分位，最多 2 位小數。"""
        return fmt_number(self.value)


def _num(x):
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


def _score(text):
    """'12/30' → (12, 30)；格式不對回 None。"""
    head, sep, tail = str(text).strip().partition("/")
    if sep and head.isdigit() and tail.replace("項", "").strip().isdigit():
        a, b = int(head), int(tail.replace("項", "").strip())
        if 0 <= a <= b and b > 0:
            return a, b
    return None


def _series(data, chart, item):
    """圖表數列 → [(日期或期別, 數值)]，依時間排序，只留真的數字。"""
    for s in data.get("圖表數列") or []:
        if isinstance(s, dict) and s.get("圖表") == chart and s.get("項目") == item and isinstance(s.get("數列"), dict):
            return sorted((k, v) for k, x in s["數列"].items() if (v := _num(x)) is not None)
    return []


class _Builder:
    """依序加事實並編號 F1、F2…；缺的東西記進 missing。"""

    def __init__(self):
        self.facts, self.missing = [], []

    def add(self, label, value, unit, date, tool, derived=False, also=()):
        self.facts.append(Fact(f"F{len(self.facts) + 1}", label, float(value), unit, date, tool, derived, tuple(also)))

    def need(self, what):
        self.missing.append(what)


def _check_angle(code, data, tool="stock_angle"):
    if not isinstance(data, dict) or not isinstance(data.get("個股"), dict) or data["個股"].get("代號") != code:
        raise QueryError(f"{tool} 回傳的不是 {code}：{str(data)[:120]}")


def _add_health(b, code, data):
    if not isinstance(data, dict) or f"（{code}）" not in str(data.get("股票", "")):
        raise QueryError(f"stock_health 回傳的不是 {code}：{str(data)[:120]}")
    day = data.get("健檢日期")
    total = _score(data.get("總分"))
    if not sources.is_day(day) or not total:
        raise QueryError(f"stock_health 沒有正確的健檢日期或總分：{str(data)[:160]}")
    b.add("健檢總分", total[0], f"分（滿分 {total[1]}）", day, "stock_health", also=(total[1],))
    found = {a.get("面向"): _score(a.get("分數")) for a in data.get("面向") or [] if isinstance(a, dict)}
    for name in ASPECTS:
        if found.get(name):
            b.add(f"健檢{name}分數", found[name][0], f"分（滿分 {found[name][1]}）", day, "stock_health", also=(found[name][1],))
        else:
            b.need(f"健檢{name}分數")


def _add_price(b, data):
    px = data.get("當日價量")
    day = px.get("日期") if isinstance(px, dict) else None
    if not sources.is_day(day):
        b.need("收盤價與漲跌幅")
        return
    for label, key, unit in (("收盤價", "收", "元"), ("單日漲跌幅", "漲跌幅(%)", "%")):
        if (v := _num(px.get(key))) is not None:
            b.add(label, v, unit, day, "stock_angle")
        else:
            b.need(label)


def _add_chip(b, code, data):
    _check_angle(code, data)
    _add_price(b, data)
    flow = _series(data, "主力買賣超", "買賣超張數")
    if flow:
        b.add("主力買賣超（單日）", flow[-1][1], "張", flow[-1][0], "stock_angle")
    else:
        b.need("主力買賣超")
    if len(flow) >= 5:
        b.add("主力買賣超（最近 5 筆合計）", sum(v for _, v in flow[-5:]), "張", flow[-1][0], "stock_angle", derived=True)
    conc = _series(data, "籌碼集中度", "籌碼集中度")
    if conc:
        b.add("5 日籌碼集中度", conc[-1][1], "%", conc[-1][0], "stock_angle")
    else:
        b.need("籌碼集中度")
    big = _series(data, "大戶與羊群", "大戶持股")
    if big:
        b.add("大戶持股比例", big[-1][1], "%", big[-1][0], "stock_angle")
    else:
        b.need("大戶持股比例")
    if len(big) >= 2:
        b.add("大戶持股比例較上一期變化", round(big[-1][1] - big[-2][1], 4), "個百分點", big[-1][0], "stock_angle", derived=True)


def _add_growth(b, code, data):
    _check_angle(code, data)
    yoy = _series(data, "營收概況", "營收YOY")
    if yoy:
        b.add("月營收年增率", yoy[-1][1], "%", yoy[-1][0], "stock_angle")
    else:
        b.need("月營收年增率")
    if len(yoy) >= 2:
        b.add("上一期月營收年增率", yoy[-2][1], "%", yoy[-2][0], "stock_angle")
    for label, chart, item, unit in (("EPS（單季）", "每股盈餘概況", "EPS", "元"), ("EPS 年增率", "每股盈餘概況", "EPS(YOY)", "%"),
                                     ("毛利率", "獲利能力分析", "毛利率", "%")):
        s = _series(data, chart, item)
        if s:
            b.add(label, s[-1][1], unit, s[-1][0], "stock_angle")
        else:
            b.need(label)


def build_facts(stock, day, health=None, chip=None, growth=None):
    """一檔股票的事實清單。health／chip／growth 是三個工具的原始回傳（查失敗就給 None）。

    回傳 (facts, missing)。命中策略數永遠是第一筆；其他來源整個查不到時 missing 會寫明。
    """
    b = _Builder()
    b.add("命中策略數", stock["hits"], f"個（共 {stock['total']} 個策略）", day, "run_strategies", also=(stock["total"],))
    for name, data, add in (("stock_health", health, lambda d: _add_health(b, stock["code"], d)),
                            ("stock_angle 籌碼", chip, lambda d: _add_chip(b, stock["code"], d)),
                            ("stock_angle 獲利成長", growth, lambda d: _add_growth(b, stock["code"], d))):
        if data is None:
            b.need(f"{name}（查詢失敗）")
            continue
        try:
            add(data)
        except QueryError as e:
            b.need(f"{name}（{e}）")
    return b.facts, b.missing


async def gather(call, stock):
    """對一檔股票查三次（一次一個，不併發）。回傳 (health, chip, growth, 錯誤說明)；登入失效照樣往上丟。"""
    results, errors = [], []
    for tool, args in (("stock_health", {"stock": stock["code"]}), ("stock_angle", {"stock": stock["code"], "facet": "籌碼"}),
                       ("stock_angle", {"stock": stock["code"], "facet": "獲利成長"})):
        try:
            results.append(await call(tool, args))
        except RuntimeError as e:
            if sources.is_login_error(e):
                raise
            results.append(None)
            errors.append(f"{tool} {args.get('facet', '')}：{str(e)[:160]}".replace("  ", " "))
    return (*results, errors)

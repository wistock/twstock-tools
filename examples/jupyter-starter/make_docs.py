"""重畫 README 的四張圖（docs/*.png）。資料全部虛構，不連 Wistock、不需要帳號。

    python make_docs.py

做法：照 starter.ipynb 的程式原樣執行，只把資料來源換成這裡的假資料。公開的圖不得用真實行情或個股資料。
"""
import ast
import asyncio
import json
import sys
import types
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

import chart_style

HERE = Path(__file__).resolve().parent
SOURCE = "示範資料（虛構，非真實行情）"
# 筆記本裡依序呼叫 plt.show() 的圖；None 表示 README 沒用到
FIGURES = ("kline", "margins", "chips", None, "rank", None)

rng = np.random.default_rng(20)
DAYS = pd.bdate_range(end="2026-01-30", periods=122)
TODAY = DAYS[-1].strftime("%Y-%m-%d")
NAMES = {f"SYN{i:03d}": f"合成股{i:03d}" for i in range(1, 21)}


def frame(data, **attrs):
    df = pd.DataFrame(data)
    df.attrs.update({"source": "Wistock", **attrs})
    return df


def info(stock):
    code = stock if stock in NAMES else "SYN001"
    return {"code": code, "name": NAMES[code]}


async def check():
    return f"示範資料；最新資料日期 {TODAY}"


async def lookup(stock):
    return info(stock)


async def price(stock, recent=122):
    close = 100 * np.exp(np.cumsum(rng.normal(0, 0.018, len(DAYS))))
    opened = close * (1 + rng.normal(0, 0.008, len(DAYS)))
    return frame({"date": DAYS, "open": opened, "high": np.maximum(opened, close) * 1.008,
                  "low": np.minimum(opened, close) * 0.992, "close": close,
                  "volume": rng.integers(8000, 60000, len(DAYS))}, data_date=TODAY).tail(recent)


async def compare_charts(stocks, option="Profit"):
    periods = ["2023Q4", "2024Q1", "2024Q2", "2024Q3", "2024Q4", "2025Q1", "2025Q2", "2025Q3"]
    names = [f"合成股{i + 1:03d}" for i in range(len(stocks))]
    rows = []
    for i, name in enumerate(names):
        gross = 55 - i * 14
        for period in periods:
            gross += rng.normal(0.3, 1.2)
            for item, value in (("毛利率", gross), ("營業利益率", gross * 0.55), ("稅後純益率", gross * 0.45)):
                rows.append({"stock": name, "period": period, "item": item, "value": round(value, 2)})
    return frame(rows, compared=names, last_period=periods[-1])


async def chart(stock, option):
    days = [d.strftime("%Y-%m-%d") for d in DAYS[-8:]]
    if option == "MajorNetBuy":
        return frame({"period": days, "value": rng.integers(-5000, 5000, 8)}, data_date=TODAY)
    return frame([{"period": d, "item": item, "value": round(rng.normal(0, scale), 1)}
                  for d in days for item, scale in (("外成比", 15), ("投成比", 5), ("自成比(避險)", 4))], data_date=TODAY)


async def broker_table(stock, side="buy"):
    return frame({"broker_id": [f"SB{i:02d}" for i in range(1, 11)], "broker": [f"合成券商{i:02d}" for i in range(1, 11)],
                  "lots": sorted(rng.integers(100, 3000, 10), reverse=True), "side": [side] * 10}, data_date=TODAY)


async def rank(column, order="desc", top=20, market=None):
    codes = list(NAMES)[:top]
    industry = ["合成類股A"] * 7 + ["合成類股B"] * 5 + ["合成類股C"] * 4 + ["合成類股D"] * 2 + ["合成類股E"] * 2
    return frame({"rank": range(1, len(codes) + 1), "code": codes, "name": [NAMES[c] for c in codes],
                  "industry": industry[:len(codes)], "value": sorted(rng.integers(30000, 200000, len(codes)), reverse=True)},
                 unit="張", total=1000, data_date=TODAY)


async def strategies(trick_keys, min_hits=None, global_filters=None):
    return frame({"code": ["SYN001", "SYN002"], "name": ["合成股001", "合成股002"], "industry": ["合成類股A"] * 2,
                  "hits": [3, 2], "total": [3, 3]}, data_date=TODAY, candidates=12, note="")


async def health(stock):
    return frame({"facet": ["籌碼面", "技術面", "基本面"], "score": [7, 5, 8], "max_score": [10, 10, 10]},
                 total_score=20, total_max=30, data_date=TODAY, verdict="示範資料")


def run_notebook(out_dir):
    """執行筆記本的程式格，把 README 用到的圖存到 out_dir。回傳存了哪些檔。"""
    fake = types.ModuleType("wistock_df")
    for fn in (check, lookup, price, compare_charts, chart, broker_table, rank, strategies, health):
        setattr(fake, fn.__name__, fn)
    stubs = {"wistock_df": fake}
    saved, shown = [], iter(FIGURES)

    def show():
        name = next(shown)
        if name:
            path = Path(out_dir) / f"{name}.png"
            plt.gcf().savefig(path, dpi=100)
            saved.append(path)
        plt.close("all")

    cells = json.loads((HERE / "starter.ipynb").read_text(encoding="utf-8"))["cells"]
    old_modules = {name: sys.modules.get(name) for name in stubs}
    old_show, old_source = plt.show, chart_style.SOURCE
    sys.modules.update(stubs)
    plt.show, chart_style.SOURCE = show, SOURCE
    try:
        scope = {}
        for cell in cells:
            if cell["cell_type"] != "code":
                continue
            # 表格輸出用不到，換掉就不必安裝 IPython
            source = "".join(cell["source"]).replace("from IPython.display import display", "display = lambda *args: None")
            code = compile(source, "starter.ipynb", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
            result = eval(code, scope)  # 只執行本資料夾自己的筆記本；要支援格子裡的 await 只能用 eval
            if asyncio.iscoroutine(result):
                asyncio.run(result)
    finally:
        plt.show, chart_style.SOURCE = old_show, old_source
        for name, module in old_modules.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
    return saved


if __name__ == "__main__":
    for path in run_notebook(HERE / "docs"):
        print(f"已重畫 {path.relative_to(HERE)}")

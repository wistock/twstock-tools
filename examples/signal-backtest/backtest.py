"""回測：訊號日之後第 1／5／10／20 個交易日的報酬，跟 0050 同期比較。輸出 signals.csv 與 report.html。

    python backtest.py                 補抓價格、算報酬、輸出到 out/
    python backtest.py --offline       不連線，只用資料庫裡已有的價格
    python backtest.py --status        不連線，只印累積進度：收了幾天、漏了哪幾天、各持有天數還要等多久
    python backtest.py --demo          不登入，用內建假資料產生示範報告（out/demo/）

報酬 = 第 N 個交易日收盤 / 進場價 − 1；進場價是訊號當天的收盤。資料要到晚上才出來，實際最快隔天才買得到，
所以這份數字偏樂觀；也沒有扣手續費、證交稅，沒有還原除息。這是資料整理，不是投資建議。
結束代碼：0 正常、1 查詢失敗或沒有訊號可算、2 設定有問題、3 要重新登入。
"""
import argparse
import asyncio
import bisect
import csv
import datetime
import json
import sys
from pathlib import Path

import report
import store

HORIZONS = (1, 5, 10, 20)
HISTORY = 122  # stock_price_history 最多回這麼多個交易日


def calendar(conn, bench_code):
    """用基準（0050）的交易日當全市場的日曆。"""
    days = conn.execute("SELECT day, close FROM prices WHERE code = ? ORDER BY day", (bench_code,)).fetchall()
    if not days:
        raise store.QueryError(f"資料庫裡沒有基準 {bench_code} 的價格，無法算報酬（請先不加 --offline 跑一次）")
    return [d for d, _ in days], dict(days)


def series(conn, code):
    rows = conn.execute("SELECT day, close FROM prices WHERE code = ? ORDER BY day", (code,)).fetchall()
    return [d for d, _ in rows], dict(rows)


def one_return(entry_idx, entry_price, cal, bench, days, closes, h):
    """回傳 (狀態, 報酬%, 基準報酬%)。狀態：ok、pending（還沒到第 h 個交易日）、nodata（缺價格）。"""
    j = entry_idx + h
    if j >= len(cal):
        return "pending", None, None
    exit_day = cal[j]
    if not days or days[-1] < exit_day or entry_price is None:
        return "nodata", None, None  # 這檔的價格沒抓到那天（含）以後，不用舊價格頂替
    k = bisect.bisect_right(days, exit_day) - 1
    if k < 0:
        return "nodata", None, None
    ret = (closes[days[k]] / entry_price - 1) * 100  # 當天停牌就沿用前一個收盤
    return "ok", ret, (bench[exit_day] / bench[cal[entry_idx]] - 1) * 100


def compute(conn, bench_code, horizons=HORIZONS):
    cal, bench = calendar(conn, bench_code)
    index = {d: i for i, d in enumerate(cal)}
    cache, out = {}, []
    for day, code, name, industry, hits, total, entry in conn.execute(
            "SELECT day, code, name, industry, hits, total, entry_close FROM signals ORDER BY day, code"):
        days, closes = cache.setdefault(code, series(conn, code))
        entry = entry if entry is not None else closes.get(day)
        row = {"day": day, "code": code, "name": name, "industry": industry, "hits": hits, "total": total,
               "entry_close": entry, "ret": {}, "bench": {}, "status": {}}
        for h in horizons:
            if day in index:
                st, r, b = one_return(index[day], entry, cal, bench, days, closes, h)
            else:  # 訊號日比日曆最後一天還新＝還沒到期；比日曆最早一天還舊或不在日曆裡＝缺價格
                st, r, b = ("pending" if day > cal[-1] else "nodata"), None, None
            row["status"][h], row["ret"][h], row["bench"][h] = st, r, b
        out.append(row)
    return {"signals": out, "summary": summarize(out, horizons), "calendar_last": cal[-1],
            "calendar_gaps": sum(1 for a, b in zip(cal, cal[1:]) if (datetime.date.fromisoformat(b) - datetime.date.fromisoformat(a)).days > 12)}


def summarize(signals, horizons):
    """只用「已到期」的訊號算平均與勝率；尚未到期的另外數，不混進平均。"""
    out = {}
    for h in horizons:
        ok = [s for s in signals if s["status"][h] == "ok"]
        n = len(ok)
        mean = lambda xs: sum(xs) / len(xs) if xs else None
        out[h] = {
            "n": n, "pending": sum(1 for s in signals if s["status"][h] == "pending"),
            "nodata": sum(1 for s in signals if s["status"][h] == "nodata"),
            "avg": mean([s["ret"][h] for s in ok]), "bench_avg": mean([s["bench"][h] for s in ok]),
            "excess_avg": mean([s["ret"][h] - s["bench"][h] for s in ok]),
            "win": 100 * sum(1 for s in ok if s["ret"][h] > 0) / n if n else None,
            "beat": 100 * sum(1 for s in ok if s["ret"][h] > s["bench"][h]) / n if n else None,
        }
    return out


def progress(conn, result, bench_code):
    """累積進度：收了幾天、漏收哪幾天、各持有天數到期幾筆、第一筆還要等幾個交易日。

    漏收＝第一次與最後一次收錄之間，基準有交易、但沒有收錄的日子；名單過了就查不到，補不回來。
    日曆只涵蓋資料庫裡有的基準價格，更早的日子無從判斷，不猜。
    """
    cal = calendar(conn, bench_code)[0]
    days = [d for (d,) in conn.execute("SELECT day FROM runs ORDER BY day")]
    have = set(days)
    first_signal = min((s["day"] for s in result["signals"]), default=None)
    passed = sum(1 for d in cal if first_signal is not None and d > first_signal)
    return {
        "days": len(days), "first": days[0] if days else None, "last": days[-1] if days else None,
        "missed": [d for d in cal if days and days[0] < d < days[-1] and d not in have],
        "behind": [d for d in cal if days and d > days[-1]],
        "stale": cal[-1] if days and cal[-1] < days[-1] else None,  # 價格比收錄舊：之後的漏收還看不出來，不能說沒有漏
        "horizons": {h: {"done": s["n"], "total": s["n"] + s["pending"] + s["nodata"], "nodata": s["nodata"],
                         "wait": max(0, h - passed) if first_signal else None} for h, s in result["summary"].items()},
    }


QUIET_DAYS = 4  # 超過一個週末還沒有新的收錄就提醒


def status_text(p, today=None):
    if not p["days"]:
        return "還沒有收錄任何一天"
    lines = [f"已收 {p['days']} 個交易日（{p['first']} 至 {p['last']}）",
             f"中間漏收 {len(p['missed'])} 天" + (f"：{report.day_list(p['missed'])}（名單過了就查不到，補不回來）" if p["missed"] else "")]
    if p["behind"]:
        lines.append(f"最近 {len(p['behind'])} 個交易日還沒收：{report.day_list(p['behind'])}，請確認排程有在跑")
    if p["stale"]:
        lines.append(f"基準價格只到 {p['stale']}，之後有沒有漏收還看不出來，請先跑一次 python backtest.py")
    quiet = (today - datetime.date.fromisoformat(p["last"])).days if today else 0
    if quiet > QUIET_DAYS:
        lines.append(f"最後一次收錄是 {quiet} 天前。不是連假的話，請確認排程有在跑")
    lines += [f"持有 {h:>2} 日：{report.horizon_text(x)}" for h, x in p["horizons"].items()]
    return "\n".join(lines)


def write_csv(path, signals, horizons=HORIZONS):
    """signals.csv：一列一個訊號。報酬是百分比，空白＝尚未到期或缺價格。可直接餵給別的回測系統。"""
    fmt = lambda v: "" if v is None else f"{v:.2f}"
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["day", "code", "name", "hits", "entry_close", *(f"ret_{h}d" for h in horizons),
                    *(f"bench_ret_{h}d" for h in horizons)])
        for s in signals:
            w.writerow([s["day"], s["code"], s["name"], s["hits"], "" if s["entry_close"] is None else s["entry_close"],
                        *(fmt(s["ret"][h]) for h in horizons), *(fmt(s["bench"][h]) for h in horizons)])


def missing_days(conn, code, first_day, cal):
    have = {d for (d,) in conn.execute("SELECT day FROM prices WHERE code = ?", (code,))}
    return sum(1 for d in cal if d >= first_day and d not in have)


async def refresh_prices(call, conn, bench_code):
    """補抓價格：基準先抓；其他股票只抓「訊號日以後的交易日有缺」的，每檔一次。回傳失敗清單。"""
    rows = store.parse_history(await call("stock_price_history", {"stock": bench_code, "recent": HISTORY}))
    with conn:
        store.upsert_prices(conn, bench_code, rows)
    cal = calendar(conn, bench_code)[0]
    failed = []
    for code, first in conn.execute("SELECT code, MIN(day) FROM signals GROUP BY code ORDER BY code").fetchall():
        if missing_days(conn, code, first, cal) == 0:
            continue
        try:
            rows = store.parse_history(await call("stock_price_history", {"stock": code, "recent": HISTORY}))
        except (RuntimeError, store.QueryError) as e:
            if store.is_login_error(e):
                raise
            failed.append(f"{code}：{e}")
            continue
        with conn:
            store.upsert_prices(conn, code, rows)
    return failed


def write_outputs(out, result, meta):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    write_csv(out / "signals.csv", result["signals"])
    (out / "report.html").write_text(report.render(result, meta), encoding="utf-8")
    return out / "report.html"


def show_status(conn, cfg, today=None):
    code = cfg["benchmark"]["code"]
    if not conn.execute("SELECT 1 FROM prices WHERE code = ?", (code,)).fetchone():
        days = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
        print(f"已收 {days} 個交易日。還沒有基準 {code} 的價格，先跑一次 python backtest.py 才能算漏收與到期")
        return 0
    print(status_text(progress(conn, compute(conn, code), code), today))
    return 0


def run_meta(conn, cfg, result, demo=False, failures=()):
    runs = conn.execute("SELECT day, strategies_json, min_hits, matched, candidates, incomplete_note FROM runs ORDER BY day").fetchall()
    notes = [r[5] for r in runs if r[5]]
    return {"demo": demo, "bench": cfg["benchmark"], "days": [r[0] for r in runs],
            "per_day": [(r[0], r[3]) for r in runs], "strategies": json.loads(runs[-1][1]) if runs else cfg["strategies"],
            "min_hits": runs[-1][2] if runs else cfg["min_hits"], "note": notes[-1] if notes else "",
            "note_days": len(notes), "progress": progress(conn, result, cfg["benchmark"]["code"]), "failures": list(failures)}


async def amain(argv):
    ap = argparse.ArgumentParser(description="策略訊號回測器")
    ap.add_argument("--config")
    ap.add_argument("--db")
    ap.add_argument("--out", help="輸出資料夾（預設 out；--demo 時是 out/demo）")
    ap.add_argument("--offline", action="store_true", help="不連線，只用資料庫裡已有的價格")
    ap.add_argument("--demo", action="store_true", help="用內建假資料產生示範報告，不需要登入")
    ap.add_argument("--status", action="store_true", help="不連線，只印累積進度，不產生報告")
    args = ap.parse_args(argv)
    if args.demo:
        import demo_data
        conn, cfg = demo_data.build()
        try:
            if args.status:
                print("示範資料（假資料）")
                return show_status(conn, cfg)
            result = compute(conn, cfg["benchmark"]["code"])
            path = write_outputs(args.out or "out/demo", result, run_meta(conn, cfg, result, demo=True))
        finally:
            conn.close()
        print(f"示範報告（假資料）：{path}")
        return 0
    try:
        cfg = store.load_config(args.config)
    except ValueError as e:
        print(f"設定有問題：{e}", file=sys.stderr)
        return 2
    conn = store.open_db(args.db or cfg["db"])
    failed = []
    try:
        if args.status:
            if not conn.execute("SELECT 1 FROM runs").fetchone():
                print("還沒有收錄任何一天。請先跑 collect.py（每天一次，名單過了就查不到）", file=sys.stderr)
                return 1
            return show_status(conn, cfg, datetime.date.today())
        if not conn.execute("SELECT 1 FROM signals").fetchone():
            print("資料庫裡還沒有任何訊號。請先跑 collect.py（每天一次，名單過了就查不到）；想先看成品可加 --demo", file=sys.stderr)
            return 1
        if not args.offline:
            async with store.open_client() as call:
                failed = await refresh_prices(call, conn, cfg["benchmark"]["code"])
        result = compute(conn, cfg["benchmark"]["code"])
        path = write_outputs(args.out or "out", result, run_meta(conn, cfg, result, failures=failed))
    except (store.QueryError, RuntimeError) as e:
        if store.is_login_error(e):
            raise
        print(f"失敗：{e}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    n = len(result["signals"])
    print(f"完成：{n} 筆訊號，報告 {path}")
    if result["calendar_gaps"]:
        print(f"警告：基準日曆有 {result['calendar_gaps']} 段超過 12 天的缺口，交易日計數可能不準；請更常執行回測", file=sys.stderr)
    for f in failed:
        print(f"價格沒抓到：{f}", file=sys.stderr)
    return 1 if failed else 0


def main(argv):
    if {"--demo", "--offline", "--status"} & set(argv):
        return asyncio.run(amain(argv))  # 不連線，不需要安裝 mcp
    return store.run(amain(argv))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

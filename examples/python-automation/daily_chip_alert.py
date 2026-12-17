"""每日籌碼警報：逐檔查主力買賣超與籌碼集中度，有變化才提醒，並產生一頁圖表。

    python daily_chip_alert.py                 查 Wistock 自選股
    python daily_chip_alert.py 2330 2454       查指定股票
    python daily_chip_alert.py --force         今天跑過了也再跑一次

輸出到 reports/：<資料日期>.html（圖表）與 <資料日期>.csv（數字）。
要接通知，設定環境變數 NOTIFY_CMD，程式會把文字摘要從標準輸入交給它，例如：
    NOTIFY_CMD="curl -s --data-binary @- https://ntfy.sh/你自己的頻道"
資料約晚上 10:30 更新完，建議排在交易日 23:00。內容是資料整理，不是投資建議。
"""
import csv
import datetime
import html
import os
import re
import subprocess
import sys
from pathlib import Path

REPORTS = Path(os.environ.get("REPORT_DIR", Path(__file__).parent / "reports"))
STREAK_DAYS = 3        # 主力連續同方向幾天才提醒
CONCENTRATION_MOVE = 3  # 5 日集中度一天變動幾個百分點才提醒


def is_day(text):
    """只接受 2026-12-16 這種真的日期：日期會變成檔名與網頁內容，不能照單全收。"""
    if not isinstance(text, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text, re.ASCII):
        return False
    try:
        return bool(datetime.date.fromisoformat(text))
    except ValueError:
        return False


def series(data, name):
    """取出一條「日期 → 數字」。找不到就回空的，不拿別條代替。"""
    for s in data.get("圖表數列") or []:
        if s.get("圖表") == name and isinstance(s.get("數列"), dict):
            return {d: float(v) for d, v in sorted(s["數列"].items()) if v is not None and is_day(d)}
    return {}


def streak(values):
    """最後一天往回數，連續同方向幾天。買超為正、賣超為負、0 代表當天持平。"""
    n = 0
    for v in reversed(values):
        if v == 0 or (n and (v > 0) != (n > 0)):
            break
        n += 1 if v > 0 else -1
    return n


def analyze(data):
    stock = data.get("個股") or {}
    day = data.get("資料日期")
    force, conc = series(data, "主力買賣超"), series(data, "籌碼集中度")
    r = {"代號": stock.get("代號"), "名稱": stock.get("名稱"), "資料日期": day,
         "收盤": (data.get("當日價量") or {}).get("收"), "主力買賣超": force.get(day), "集中度": conc.get(day),
         "主力": force, "集中": conc, "提醒": [], "缺": []}
    if day not in force:
        r["缺"].append("主力買賣超")
    else:
        n = streak([v for d, v in force.items() if d <= day])
        if abs(n) >= STREAK_DAYS:
            r["提醒"].append(f"主力連 {abs(n)} 日{'買' if n > 0 else '賣'}超")
    days = [d for d in conc if d <= (day or "")]
    if day not in conc:
        r["缺"].append("籌碼集中度")
    elif len(days) >= 2:
        prev, cur = conc[days[-2]], conc[day]
        if prev <= 0 < cur:
            r["提醒"].append("集中度由負轉正")
        elif prev >= 0 > cur:
            r["提醒"].append("集中度由正轉負")
        if abs(cur - prev) >= CONCENTRATION_MOVE:
            r["提醒"].append(f"集中度一天變動 {cur - prev:+.2f} 個百分點")
    return r


def summary(rows, day):
    out = [f"籌碼警報　資料日期 {day}"]
    for r in rows:
        if r["提醒"]:
            out.append(f"{r['名稱']}（{r['代號']}）：{'、'.join(r['提醒'])}")
        if r["缺"]:
            out.append(f"{r['名稱']}（{r['代號']}）：查不到{'、'.join(r['缺'])}")
    if len(out) == 1:
        out.append("今天沒有達到提醒條件的股票")
    return "\n".join([*out, "資料來源：Wistock（不是投資建議）"])


def num(v, digits=0):
    return "查不到" if v is None else f"{v:,.{digits}f}"


def chart(r):
    """一檔一張圖：上格長條是主力買賣超，下格折線是 5 日集中度。座標算好直接寫進 SVG。"""
    days = sorted(set(r["主力"]) | set(r["集中"]))
    if not days:
        return "<p>查不到圖表資料</p>"
    w, left, step = 640, 12, (640 - 24) / len(days)
    top = max((abs(v) for v in r["主力"].values()), default=0) or 1
    peak = max((abs(v) for v in r["集中"].values()), default=0) or 1
    x = lambda i: left + step * (i + 0.5)
    bars, line = 85, 225  # 兩格各自的零軸
    out = [f'<svg viewBox="0 0 {w} 310" role="img" aria-label="{html.escape(str(r["名稱"]))} 主力買賣超與集中度">']
    out += [f'<line x1="{left}" x2="{w - left}" y1="{y}" y2="{y}" stroke="#bbb"/>' for y in (bars, line)]
    pts = []
    for i, d in enumerate(days):
        if (v := r["主力"].get(d)) is not None:
            size = abs(v) / top * 58
            out.append(f'<rect x="{x(i) - step * .3:.1f}" y="{bars - size if v > 0 else bars:.1f}" width="{step * .6:.1f}" height="{size:.1f}" fill="{"#d9706f" if v > 0 else "#5fa583"}"/>'
                       f'<text x="{x(i):.1f}" y="{bars - size - 5 if v > 0 else bars + size + 14:.1f}" text-anchor="middle" font-size="12" fill="#444">{v:+,.0f}</text>')
        if (c := r["集中"].get(d)) is not None:
            y = line - c / peak * 40
            pts.append((x(i), y))
            out.append(f'<text x="{x(i):.1f}" y="{y - 9 if c >= 0 else y + 18:.1f}" text-anchor="middle" font-size="12" fill="#1f3a5f">{c:+.1f}%</text>')
        out.append(f'<text x="{x(i):.1f}" y="304" text-anchor="middle" font-size="12" fill="#666">{d[5:].replace("-", "/")}</text>')
    if pts:
        out.append(f'<polyline points="{" ".join(f"{a:.1f},{b:.1f}" for a, b in pts)}" fill="none" stroke="#1f3a5f" stroke-width="2.5"/>')
        out += [f'<circle cx="{a:.1f}" cy="{b:.1f}" r="3.5" fill="#1f3a5f"/>' for a, b in pts]
    return "".join(out) + "</svg>"


def page(rows, day):
    e = lambda v: html.escape("查不到" if v is None else str(v))
    cards = "".join(
        f'<section><h2>{e(r["名稱"])} <small>{e(r["代號"])}</small></h2>'
        f'<p class="{"hit" if r["提醒"] else ""}">{e("、".join(r["提醒"]) or "沒有達到提醒條件")}</p>{chart(r)}'
        f'<p class="k">收盤 {num(r["收盤"], 2)}　主力 {num(r["主力買賣超"])} 張　5 日集中度 {num(r["集中度"], 2)}%</p></section>' for r in rows)
    return f"""<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>籌碼警報 {e(day)}</title><style>body{{font:16px/1.6 system-ui,"Noto Sans TC",sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#222;background:#fff}}
section{{border-top:2px solid #1f3a5f;padding:14px 0 20px}}h2{{margin:0}}small{{color:#777;font-weight:400}}p{{margin:4px 0}}.hit{{color:#b3261e;font-weight:700}}.k{{color:#555}}svg{{width:100%;height:auto}}</style>
<h1>籌碼警報</h1><p>資料日期 {e(day)}　<span style="color:#d9706f">■</span> 主力買超 <span style="color:#5fa583">■</span> 主力賣超（張）　<span style="color:#1f3a5f">●</span> 5 日籌碼集中度</p>{cards}
<footer class="k">資料來源：Wistock。這是資料整理，不是投資建議。</footer></html>"""


def save(rows, day, out=None):
    if not is_day(day):
        raise ValueError(f"資料日期格式不對：{day!r}")
    out = Path(out or REPORTS)
    out.mkdir(parents=True, exist_ok=True)
    with open(out / f"{day}.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["資料日期", "代號", "名稱", "收盤", "主力買賣超(張)", "5日集中度(%)", "提醒"])
        for r in rows:
            w.writerow([day, r["代號"], r["名稱"], r["收盤"], r["主力買賣超"], r["集中度"], "、".join(r["提醒"])])
    (out / f"{day}.html").write_text(page(rows, day), encoding="utf-8")
    return out / f"{day}.html"


async def main(argv):
    from wistock_client import call, connect

    stocks = [a for a in argv if not a.startswith("--")]
    force = "--force" in argv or bool(stocks)  # 自己指定股票時一定會查
    async with connect() as client:
        if not stocks:
            watch = await call(client, "list_watchlist")
            stocks = list(dict.fromkeys(s["股號"] for s in watch["自選股"]))
        if not stocks:
            print("自選股是空的。請先到 Wistock 加自選股，或在指令後面加股票代號。", file=sys.stderr)
            return 2
        rows, failed = [], []
        for s in stocks:  # 一檔一檔查，不要同時大量發送
            try:
                data = await call(client, "stock_angle", {"stock": s, "facet": "籌碼"})
                if not isinstance(data, dict) or not is_day(data.get("資料日期")):
                    raise RuntimeError("回傳內容沒有正確的資料日期")
                rows.append(analyze(data))
            except RuntimeError as e:
                failed.append(f"{s}：{e}")
            if len(rows) == 1 and not failed and not force and (REPORTS / f"{rows[0]['資料日期']}.html").exists():
                print(f"{rows[0]['資料日期']} 已經跑過，還沒有新資料。要重跑請加 --force")
                return 0
    for f in failed:
        print("查詢失敗", f, file=sys.stderr)
    if not rows:
        return 1
    day = max(r["資料日期"] for r in rows)
    for r in rows:
        if r["資料日期"] != day:  # 停牌或還沒更新：不要拿舊資料當今天的
            r["提醒"], r["缺"] = [], [f"當日資料（只到 {r['資料日期']}）"]
    text = summary(rows, day)
    path = save(rows, day)
    print(f"{text}\n圖表：{path}")
    if cmd := os.environ.get("NOTIFY_CMD"):
        subprocess.run(cmd, shell=True, input=text.encode(), check=True)
    return 1 if failed else 0


if __name__ == "__main__":
    from wistock_client import run

    sys.exit(run(main(sys.argv[1:])))

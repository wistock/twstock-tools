"""產生 report.html：單一檔案、圖表是內嵌 SVG，不載入任何外部資源。所有進到網頁的文字都先 html.escape。"""
import html
import math

STRATEGY, BENCH, GRID, TEXT = "#1f3a5f", "#9aa0a6", "#d8dbe0", "#444"
UP, DOWN = "#c0392b", "#2e7d5b"  # 台股慣例：紅漲綠跌
MIN_SAMPLE = 30
W, LEFT, RIGHT = 640, 56, 16

e = lambda v: html.escape("" if v is None else str(v))


def pct(v, digits=2, sign=True):
    return "—" if v is None else f"{v:+.{digits}f}%" if sign else f"{v:.{digits}f}%"


def nice(v):
    """往上取 1、2、5 × 10 的次方，當座標軸上限。"""
    if v <= 0:
        return 1
    p = 10 ** math.floor(math.log10(v))
    return next(m * p for m in (1, 2, 5, 10) if m * p >= v)


def scale(lo, hi, top, bottom):
    return lambda v: bottom - (v - lo) / (hi - lo) * (bottom - top)


def axis(y, lo, hi, ticks, fmt):
    out = []
    for t in ticks:
        out.append(f'<line x1="{LEFT}" x2="{W - RIGHT}" y1="{y(t):.1f}" y2="{y(t):.1f}" stroke="{GRID}"/>'
                   f'<text x="{LEFT - 6}" y="{y(t) + 4:.1f}" text-anchor="end" font-size="12" fill="{TEXT}">{e(fmt(t))}</text>')
    return "".join(out)


def svg(label, height, body):
    return f'<svg viewBox="0 0 {W} {height}" role="img" aria-label="{e(label)}">{body}</svg>'


def horizon_label(summary, hs):
    return [(h, f"持有 {h} 日", f"n={summary[h]['n']}") for h in hs]


def bar_chart(summary, series, label, unit_fmt, lo, hi, ticks, zero_line=None):
    """分組長條圖。series = [(顏色, 名稱, {h: 數值或 None})]；每個持有天數一組。"""
    hs = list(summary)
    top, bottom, height = 40, 230, 290
    y = scale(lo, hi, top, bottom)
    out = [axis(y, lo, hi, ticks, unit_fmt)]
    legend_x = LEFT
    for color, name, _ in series:
        out.append(f'<rect x="{legend_x}" y="12" width="12" height="12" fill="{color}"/>'
                   f'<text x="{legend_x + 17}" y="23" font-size="13" fill="{TEXT}">{e(name)}</text>')
        legend_x += 30 + 15 * len(name)
    if zero_line is not None:
        out.append(f'<line x1="{LEFT}" x2="{W - RIGHT}" y1="{y(zero_line):.1f}" y2="{y(zero_line):.1f}" stroke="#777" stroke-dasharray="5 4"/>')
    step = (W - LEFT - RIGHT) / len(hs)
    bw = min(40, step / (len(series) + 1))
    for i, (h, name, n) in enumerate(horizon_label(summary, hs)):
        cx = LEFT + step * (i + .5)
        for k, (color, sname, values) in enumerate(series):
            v = values[h]
            x = cx + (k - len(series) / 2) * (bw + 4) + 2
            if v is None:
                out.append(f'<text x="{x + bw / 2:.1f}" y="{y(0) - 6:.1f}" text-anchor="middle" font-size="12" fill="#888">—</text>')
                continue
            y0, y1 = sorted((y(0), y(v)))
            out.append(f'<rect x="{x:.1f}" y="{y0:.1f}" width="{bw:.1f}" height="{max(y1 - y0, 1):.1f}" fill="{color}">'
                       f'<title>{e(sname)} {e(name)}：{e(unit_fmt(v))}</title></rect>'
                       f'<text x="{x + bw / 2:.1f}" y="{(y0 - 5) if v >= 0 else (y1 + 15):.1f}" text-anchor="middle" font-size="12" fill="{TEXT}" stroke="#fff" stroke-width="3" paint-order="stroke">{e(unit_fmt(v))}</text>')
        out.append(f'<text x="{cx:.1f}" y="{bottom + 22}" text-anchor="middle" font-size="13" fill="{TEXT}">{e(name)}</text>'
                   f'<text x="{cx:.1f}" y="{bottom + 40}" text-anchor="middle" font-size="12" fill="#777">{e(n)}</text>')
    return svg(label, height, "".join(out))


def return_chart(summary, bench_name):
    vals = [v for h in summary for v in (summary[h]["avg"], summary[h]["bench_avg"]) if v is not None]
    hi = nice(max([v for v in vals if v > 0], default=0)) if any(v > 0 for v in vals) else 0
    lo = -nice(-min(vals)) if vals and min(vals) < 0 else 0
    if hi == lo:
        hi = 1
    ticks = sorted({lo, hi, 0, lo / 2, hi / 2})
    series = [(STRATEGY, "策略訊號", {h: summary[h]["avg"] for h in summary}),
              (BENCH, bench_name, {h: summary[h]["bench_avg"] for h in summary})]
    return bar_chart(summary, series, f"各持有天數的平均報酬，策略訊號與{bench_name}比較",
                     lambda v: f"{v:+.2f}%" if v else "0%", lo, hi, ticks)


def win_chart(summary):
    series = [(STRATEGY, "策略訊號勝率（報酬 > 0）", {h: summary[h]["win"] for h in summary})]
    return bar_chart(summary, series, "各持有天數的勝率", lambda v: f"{v:.0f}%", 0, 100, [0, 25, 50, 75, 100], zero_line=50)


def count_chart(per_day):
    """每日命中檔數折線。只有一天時畫一個點。"""
    if not per_day:
        return "<p>還沒有資料</p>"
    top, bottom, height = 20, 200, 250
    hi = nice(max(c for _, c in per_day))
    y = scale(0, hi, top, bottom)
    step = (W - LEFT - RIGHT) / max(len(per_day), 1)
    x = lambda i: LEFT + step * (i + .5)
    out = [axis(y, 0, hi, sorted({0, hi / 2, hi}), lambda t: f"{t:g}")]
    pts = " ".join(f"{x(i):.1f},{y(c):.1f}" for i, (_, c) in enumerate(per_day))
    if len(per_day) > 1:
        out.append(f'<polyline points="{pts}" fill="none" stroke="{STRATEGY}" stroke-width="2.5"/>')
    every = max(1, math.ceil(len(per_day) / 8))
    last = len(per_day) - 1
    labeled = lambda i: len(per_day) <= 12 or i == last or (i % every == 0 and last - i >= every)  # 最後一個標籤不要跟前一個擠在一起
    for i, (d, c) in enumerate(per_day):
        out.append(f'<circle cx="{x(i):.1f}" cy="{y(c):.1f}" r="3.5" fill="{STRATEGY}"><title>{e(d)}：{c} 檔</title></circle>')
        if labeled(i):
            out.append(f'<text x="{x(i):.1f}" y="{bottom + 20}" text-anchor="middle" font-size="12" fill="#666">{e(d[5:].replace("-", "/"))}</text>')
        if len(per_day) <= 12:
            out.append(f'<text x="{x(i):.1f}" y="{y(c) - 9:.1f}" text-anchor="middle" font-size="12" fill="{TEXT}">{c}</text>')
    return svg("每日命中檔數", height, "".join(out))


def summary_table(summary, bench_name):
    rows = "".join(
        f"<tr><th>{h} 日</th><td>{s['n']}</td><td>{s['pending']}</td><td>{s['nodata']}</td><td>{pct(s['avg'])}</td>"
        f"<td>{pct(s['bench_avg'])}</td><td>{pct(s['excess_avg'])}</td><td>{pct(s['win'], 0, False)}</td><td>{pct(s['beat'], 0, False)}</td></tr>"
        for h, s in summary.items())
    return (f"<div class=\"t\"><table><thead><tr><th>持有</th><th>已到期</th><th>尚未到期</th><th>缺價格</th><th>平均報酬</th><th>{e(bench_name)}同期</th>"
            f"<th>超額</th><th>勝率</th><th>贏過{e(bench_name)}</th></tr></thead><tbody>{rows}</tbody></table></div>")


def day_list(days, limit=6):
    """日期清單，太長只列最近幾天。"""
    shown = "、".join(d[5:].replace("-", "/") for d in days[-limit:])
    return shown if len(days) <= limit else f"最近的是 {shown}"


def horizon_text(x):
    if x["wait"] is None:
        return "還沒有訊號"
    if x["wait"]:
        return f"第一筆再等 {x['wait']} 個交易日"
    lacking = f"，{x['nodata']} 筆缺價格" if x["nodata"] else ""
    return f"已到期 {x['done']}／{x['total']} 筆{lacking}"


def progress_section(p):
    """累積進度：剛開始收的人先看這裡，才知道空白的圖是還沒到期，不是壞掉。"""
    if not p["days"]:
        return ""
    rows = "".join(
        f'<div class="pr"><span>持有 {h} 日</span><span class="bar"><i style="width:{100 * x["done"] / x["total"] if x["total"] else 0:.0f}%"></i></span>'
        f"<span>{e(horizon_text(x))}</span></div>" for h, x in p["horizons"].items())
    missed = (f'中間漏收 <b>{len(p["missed"])}</b> 天：{e(day_list(p["missed"]))}。名單過了就查不到，補不回來；這幾天的訊號不在下面的統計裡。'
              if p["missed"] else "中間沒有漏收。")
    behind = (f'<p class="box warn">最近 {len(p["behind"])} 個交易日還沒收：{e(day_list(p["behind"]))}。請確認排程有在跑。</p>' if p["behind"] else "")
    if p["stale"]:
        behind += f'<p class="box warn">基準價格只到 {e(p["stale"])}，之後有沒有漏收還看不出來。</p>'
    return f'<h2>累積進度</h2><p>已收 <b>{p["days"]}</b> 個交易日，{missed}</p>{behind}{rows}'


def ret_cell(sig, h):
    st = sig["status"][h]
    if st == "pending":
        return '<td class="mute">尚未到期</td>'
    if st == "nodata":
        return '<td class="mute">缺價格</td>'
    r = sig["ret"][h]
    return f'<td class="{"up" if r > 0 else "down" if r < 0 else ""}">{pct(r)}</td>'


def entry_text(v):
    return "—" if v is None else f"{v:g}"


def recent_table(signals, hs, limit=30):
    rows = "".join(
        f"<tr><td>{e(s['day'])}</td><td>{e(s['code'])}</td><td>{e(s['name'])}</td><td>{s['hits']}/{s['total']}</td>"
        f"<td>{entry_text(s['entry_close'])}</td>{''.join(ret_cell(s, h) for h in hs)}</tr>"
        for s in sorted(signals, key=lambda s: (s["day"], s["code"]), reverse=True)[:limit])
    head = "".join(f"<th>{h} 日</th>" for h in hs)
    return (f"<div class=\"t\"><table><thead><tr><th>訊號日</th><th>股號</th><th>名稱</th><th>命中</th><th>進場價</th>{head}</tr></thead>"
            f"<tbody>{rows}</tbody></table></div>")


STYLE = """body{font:16px/1.6 system-ui,"Noto Sans TC",sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#222;background:#fff}
h1{margin:0 0 4px}h2{margin:28px 0 6px;border-top:2px solid #1f3a5f;padding-top:12px}p{margin:6px 0}svg{width:100%;height:auto}
.t{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:4px 8px;border-bottom:1px solid #e3e5e8;text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left}thead th{background:#f3f5f8}.up{color:#c0392b}.down{color:#2e7d5b}.mute{color:#888}
.box{background:#f6f8fb;border-left:4px solid #1f3a5f;padding:8px 12px;margin:10px 0}.warn{background:#fff6e5;border-left-color:#d98e04}
.demo{background:#fdecea;border:2px solid #c0392b;color:#8a1c12;padding:8px 12px;font-weight:700;margin:10px 0}.k{color:#555;font-size:14px}
.pr{display:grid;grid-template-columns:76px 1fr 200px;gap:10px;align-items:center;font-size:14px;margin:6px 0}
.bar{height:12px;background:#e6e9ee;border-radius:6px;overflow:hidden}.bar i{display:block;height:100%;background:#1f3a5f}
@media(max-width:480px){.pr{grid-template-columns:76px 1fr}.pr span:last-child{grid-column:2}}"""


def render(result, meta):
    """meta 需要：demo、bench{code,name}、days、per_day、strategies、min_hits、note、note_days、progress、failures。"""
    bench_name = meta["bench"]["name"]
    summary, signals = result["summary"], result["signals"]
    hs = list(summary)
    days = meta["days"]
    period = f"{days[0]} 至 {days[-1]}" if days else "（沒有資料）"
    mature = max((s["n"] for s in summary.values()), default=0)
    parts = [f"<!doctype html><html lang=\"zh-Hant\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">"
             f"<title>{'【示範資料】' if meta['demo'] else ''}策略訊號回測報告</title><style>{STYLE}</style>"
             f"<h1>策略訊號回測報告</h1>"]
    if meta["demo"]:
        parts.append('<p class="demo">示範資料：這份報告用程式產生的假資料，不是真實的股價或選股結果，只用來展示成品長怎樣。</p>')
    parts.append(f"<p class=\"k\">資料期間 {e(period)}　累積 {len(days)} 個交易日、{len(signals)} 筆訊號　"
                 f"策略 {e('、'.join(meta['strategies']))}（命中 ≥ {meta['min_hits']} 個）　基準 {e(bench_name)}（{e(meta['bench']['code'])}）</p>")
    parts.append('<p class="box"><b>不是投資建議。</b>這是歷史資料整理，過去的表現不代表未來。進場價是訊號當天收盤'
                 '（資料盤後才出來，實際最快隔天才買得到），沒有扣手續費與證交稅、沒有還原除息，數字偏樂觀。</p>')
    if meta["note"]:
        more = f"（共 {meta['note_days']} 天有這類說明，這裡列最近一天的）" if meta["note_days"] > 1 else ""
        parts.append(f'<p class="box warn"><b>母體不完整：</b>{e(meta["note"])}{e(more)}</p>')
    if mature < MIN_SAMPLE:
        parts.append(f'<p class="box warn"><b>樣本太少：</b>目前最多只有 {mature} 筆已到期的訊號（少於 {MIN_SAMPLE} 筆），'
                     "平均與勝率幾乎沒有參考價值。名單只有當天可查，要每天累積；第一天只有 1 天訊號，報酬要過幾天才算得出來。</p>")
    if result["calendar_gaps"]:
        parts.append('<p class="box warn">基準的交易日有缺口（超過 12 天沒有資料），交易日計數可能不準。</p>')
    if meta["failures"]:
        parts.append(f'<p class="box warn">有 {len(meta["failures"])} 檔的價格沒抓到：{e("、".join(f.split("：")[0] for f in meta["failures"]))}</p>')
    parts += [progress_section(meta["progress"]), "<h2>各持有天數的平均報酬</h2>", return_chart(summary, bench_name),
              "<h2>勝率</h2><p class=\"k\">報酬大於 0 的比例；虛線是 50%。只計已到期的訊號。</p>", win_chart(summary),
              summary_table(summary, bench_name),
              "<p class=\"k\">平均是每筆訊號等權重；同一天的訊號、同一檔連續幾天的訊號彼此不獨立，不要當成獨立樣本看。"
              "「尚未到期」是還沒到第 N 個交易日，不算進平均。</p>",
              "<h2>每日命中檔數</h2>", count_chart(meta["per_day"]),
              f"<h2>最近的訊號</h2>", recent_table(signals, hs),
              f"<footer class=\"k\"><p>資料來源：Wistock。{'示範資料。' if meta['demo'] else ''}這是資料整理，不是投資建議。</p></footer></html>"]
    return "".join(parts)

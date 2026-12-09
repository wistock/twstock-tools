// 「自選股看盤」共用元件：每檔一張卡（價格、當日走勢圖、高低區間、五檔力道、量能）＋整體溫度＋白話解說。
// 資料由 kit 的 createWatch().fetch() 提供（補好價的 MIS 列＋每分鐘走勢）；文字一律 textContent（不插 HTML）。
// 超過 12 檔時由呼叫端把 layout 設成 'table'（簡表模式）；12 檔以內或使用者選「前 12 檔／精選 12 檔」時用卡片。
// 用法：載入 market.css、watch.css、watch.js 後 WatchPanel.mount(容器, {onToggle})，再 WatchPanel.update(狀態)。
(() => {
  const el = (tag, cls, text, child) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (child) e.append(child); return e; };
  const NS = "http://www.w3.org/2000/svg";
  const svg = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const num = (v) => { const n = parseFloat(v); return Number.isNaN(n) ? null : n; };
  const fmt = (v, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const int = (v) => Math.round(v).toLocaleString("en-US");
  const sgn = (v, d = 2) => (v > 0 ? "+" : "") + fmt(v, d);
  const dirOf = (v) => (Math.abs(v) < 1e-9 ? "" : v > 0 ? "up" : "down");
  const arrow = (d) => (d === "up" ? "▲ " : d === "down" ? "▼ " : "");
  const sumLv = (s) => String(s || "").split("_").filter(Boolean).reduce((a, b) => a + +b, 0);
  const hhmm = (m) => { const t = 540 + m; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
  const AI_LABEL = { gauge: "整體", race: "漲幅排名", pos: "今日區間", depth: "五檔力道", flow: "主動買賣", volume: "量能", ecg: "走勢" };
  let box = null, onToggle = null, uid = 0, sortBy = "list", cur = null, sig = "";
  // 簡表模式（自選股超過 12 檔且選「全部」）的畫面狀態：搜尋、排序、群組、顯示幾列、展開哪幾檔
  const ui = { q: "", k: "list", d: 1, group: "", limit: 30, open: {}, refocus: false };
  const PAGE_ROWS = 30;

  // 一檔股票的數字（價格、漲跌、區間、力道）；全部由程式算，沒有價格就回 null
  function figures(stock, q) {
    const z = q && num(q.z), y = q && num(q.y);
    if (z == null || y == null || !y) return null;
    const u = num(q.u), w = num(q.w), h = num(q.h), l = num(q.l), o = num(q.o), v = num(q.v) || 0;
    const buy = sumLv(q.g), sell = sumLv(q.f);
    return {
      z, y, chg: z - y, pct: (z - y) / y * 100, o, h, l, v, u, w,
      limit: u && Math.abs(z - u) < 0.005 ? "up" : w && Math.abs(z - w) < 0.005 ? "down" : "",
      rangePos: h > l ? (z - l) / (h - l) * 100 : null,
      buyShare: buy + sell ? buy / (buy + sell) * 100 : null,
      est: q.zs === "bid", carried: q.zs === "carry", t: q.t,
      ratio: stock.avgVol && v ? v / stock.avgVol : null,
    };
  }

  // ---- 當日走勢圖：昨收為基準線，上紅下綠，x 軸固定 09:00～13:30 ----
  const CW = 320, CH = 124, PL = 40, PR = 8, PT = 8, PB = 18, LAST = 270;
  function chart(stock, f, pts) {
    const s = svg("svg", { viewBox: `0 0 ${CW} ${CH}`, role: "img", "aria-label": `${stock.name} 當日走勢` });
    const x = (m) => PL + (CW - PL - PR) * Math.min(m, LAST) / LAST;
    const pcts = pts.map(([m, p]) => [m, (p - f.y) / f.y * 100]);
    const amax = Math.max(0.6, ...pcts.map(([, v]) => Math.abs(v)), Math.abs(f.pct)) * 1.2;
    const y = (v) => PT + (CH - PT - PB) * (amax - v) / (2 * amax);
    const step = amax > 6 ? 5 : amax > 3 ? 2 : amax > 1.5 ? 1 : 0.5;
    for (let v = step; v < amax; v += step) for (const k of [v, -v]) {
      s.append(svg("line", { x1: PL, x2: CW - PR, y1: y(k), y2: y(k), class: "gl" }), svg("text", { x: PL - 5, y: y(k) + 3.5, class: "ax", "text-anchor": "end" }, `${k > 0 ? "+" : ""}${k}%`));
    }
    s.append(svg("line", { x1: PL, x2: CW - PR, y1: y(0), y2: y(0), class: "zero" }), svg("text", { x: PL - 5, y: y(0) + 3.5, class: "ax", "text-anchor": "end" }, "昨收"));
    for (const m of [0, 120, 270]) s.append(svg("text", { x: x(m), y: CH - 3, class: "ax", "text-anchor": m === 0 ? "start" : m === 270 ? "end" : "middle" }, hhmm(m)));
    if (pcts.length < 2) {
      s.append(svg("text", { x: CW / 2, y: CH / 2, class: "ax", "text-anchor": "middle" }, "走勢累積中（每分鐘一點）"));
      return { node: s, x, y, pts: [] };
    }
    const id = "wt" + (++uid), z0 = (y(0) - PT) / (CH - PT - PB);
    const defs = svg("defs"), g = svg("linearGradient", { id: id + "l", gradientUnits: "userSpaceOnUse", x1: 0, y1: PT, x2: 0, y2: CH - PB });
    g.append(svg("stop", { offset: z0, "stop-color": "#ff6b7d" }), svg("stop", { offset: z0, "stop-color": "#3ddc84" }));
    const a = svg("linearGradient", { id: id + "a", gradientUnits: "userSpaceOnUse", x1: 0, y1: PT, x2: 0, y2: CH - PB });
    a.append(svg("stop", { offset: 0, "stop-color": "#ff6b7d", "stop-opacity": 0.38 }), svg("stop", { offset: z0, "stop-color": "#ff6b7d", "stop-opacity": 0 }),
      svg("stop", { offset: z0, "stop-color": "#3ddc84", "stop-opacity": 0 }), svg("stop", { offset: 1, "stop-color": "#3ddc84", "stop-opacity": 0.38 }));
    defs.append(g, a); s.append(defs);
    const xy = pcts.map(([m, v]) => `${x(m).toFixed(1)},${y(v).toFixed(1)}`);
    s.append(svg("polygon", { points: `${x(pcts[0][0]).toFixed(1)},${y(0).toFixed(1)} ${xy.join(" ")} ${x(pcts.at(-1)[0]).toFixed(1)},${y(0).toFixed(1)}`, fill: `url(#${id}a)` }),
      svg("polyline", { points: xy.join(" "), class: "ln", stroke: `url(#${id}l)` }));
    const hi = pcts.reduce((p, c) => (c[1] > p[1] ? c : p)), lo = pcts.reduce((p, c) => (c[1] < p[1] ? c : p));
    for (const [pt, up] of [[hi, true], [lo, false]]) {
      if (pt === pcts.at(-1) || (up && pt[1] <= 0) || (!up && pt[1] >= 0)) continue;
      s.append(svg("text", { x: x(pt[0]), y: y(pt[1]) + (up ? -5 : 11), class: "ax hl", "text-anchor": x(pt[0]) > CW - 60 ? "end" : "middle" }, sgn(pt[1]) + "%"));
    }
    const last = pcts.at(-1), col = last[1] >= 0 ? "#ff6b7d" : "#3ddc84";
    s.append(svg("circle", { cx: x(last[0]), cy: y(last[1]), r: 4, class: "pulse", stroke: col }), svg("circle", { cx: x(last[0]), cy: y(last[1]), r: 4, class: "dot", fill: col }));
    return { node: s, x, y, pts: pcts.map(([m], i) => ({ m, p: pts[i][1], v: pcts[i][1] })) };
  }

  function bar(label, pct, kind, valueText) {
    const row = el("div", "wt-row"), track = el("div", "wt-track");
    const fill = el("i", kind || "");
    fill.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + "%";
    track.append(fill);
    row.append(el("span", "wt-lb", label), track, el("span", "wt-val", valueText));
    return row;
  }

  function card(stock, q, series) {
    const f = figures(stock, q), c = el("article", "wt-card");
    const head = el("div", "wt-head");
    const nm = el("div", "wt-nm"); nm.append(el("b", null, stock.name), el("span", "mk-tag", stock.code));
    head.append(nm);
    if (!f) {
      c.append(head, el("div", "mk-err", q ? "還沒有成交價（可能還沒開盤，或今天沒有成交）" : "證交所沒有回這檔的報價（代號是否正確？）"));
      return c;
    }
    const d = dirOf(f.chg);
    if (f.limit) head.append(el("span", "mk-tag " + (f.limit === "up" ? "lim-up" : "lim-down"), f.limit === "up" ? "🔒 漲停" : "🔒 跌停"));
    if (f.est) head.append(el("span", "mk-tag warn", "成交價尚未取得，暫以最佳買價顯示"));
    const px = el("div", "wt-px " + d);
    px.append(el("b", null, fmt(f.z)), el("span", null, `${arrow(d)}${sgn(f.chg)}（${sgn(f.pct)}%）`));
    const ch = chart(stock, f, series || []);
    const wrap = el("div", "wt-chart"), read = el("div", "wt-read", `昨收 ${fmt(f.y)}　開 ${f.o == null ? "—" : fmt(f.o)}　高 ${f.h == null ? "—" : fmt(f.h)}　低 ${f.l == null ? "—" : fmt(f.l)}`);
    wrap.append(ch.node);
    if (ch.pts.length) {
      const cursor = svg("line", { x1: 0, x2: 0, y1: PT, y2: CH - PB, class: "cur", visibility: "hidden" });
      ch.node.append(cursor);
      const base = read.textContent;
      ch.node.addEventListener("pointermove", (e) => {
        const r = ch.node.getBoundingClientRect(), m = ((e.clientX - r.left) / r.width * CW - PL) / (CW - PL - PR) * LAST;
        const best = ch.pts.reduce((p, q2) => (Math.abs(q2.m - m) < Math.abs(p.m - m) ? q2 : p));
        cursor.setAttribute("x1", ch.x(best.m)); cursor.setAttribute("x2", ch.x(best.m)); cursor.setAttribute("visibility", "visible");
        read.textContent = `${hhmm(best.m)}　${fmt(best.p)}（${sgn(best.v)}%）`;
      });
      ch.node.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); read.textContent = base; });
    }
    c.append(head, px, wrap, read);
    if (f.rangePos != null) c.append(bar("今日區間", f.rangePos, "acc", `${Math.round(f.rangePos)}%（${f.rangePos >= 70 ? "近高點" : f.rangePos <= 30 ? "近低點" : "中段"}）`));
    if (f.buyShare != null) c.append(bar("五檔買盤", f.buyShare, f.buyShare >= 50 ? "up" : "down", `買 ${Math.round(f.buyShare)}%／賣 ${Math.round(100 - f.buyShare)}%`));
    c.append(bar("量能", f.ratio == null ? 0 : Math.min(100, f.ratio / 1.5 * 100), f.ratio >= 1.3 ? "up" : "acc",
      `${int(f.v)} 張${f.ratio ? `（平常量的 ${f.ratio.toFixed(1)} 倍）` : ""}`));
    return c;
  }


  // ---- 簡表模式：異常條＋熱力圖＋可排序表格（點一列才展開完整那張卡） ----
  const colorOf = (pct) => {
    const k = Math.min(1, Math.abs(pct) / 5), a = (0.18 + 0.72 * k).toFixed(2);
    return Math.abs(pct) < 1e-9 ? "rgba(154,163,199,.25)" : pct > 0 ? `rgba(255,107,125,${a})` : `rgba(61,220,132,${a})`;
  };
  const jump = (code) => {
    ui.open[code] = true; ui.q = ""; ui.group = ""; ui.limit = 1e9; sig = ""; paint();
    const row = box.querySelector(`[data-code="${code}"]`);
    if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  window.WatchPanelJump = jump;

  function chipRow(title, list, fn) {
    const r = el("div", "wt-mv"); r.append(el("b", null, title));
    if (!list.length) r.append(el("span", "mk-tiny", "沒有"));
    for (const i of list) {
      const b = el("button", "wt-chip " + dirOf(i.f.chg), fn(i)); b.type = "button";
      b.addEventListener("click", () => jump(i.stock.code)); r.append(b);
    }
    return r;
  }
  function movers(items) {
    const byPct = [...items].sort((a, b) => b.f.pct - a.f.pct);
    const p = el("section", "mk-p"); p.append(el("h3", "mk-h", "今天的異常", el("span", "sub", "點名字直接跳到那一檔")));
    const show = (i) => `${i.stock.name} ${sgn(i.f.pct)}%`;
    p.append(chipRow("▲ 漲幅前 5", byPct.filter((i) => i.f.pct > 0).slice(0, 5), show),
      chipRow("▼ 跌幅前 5", byPct.filter((i) => i.f.pct < 0).slice(-5).reverse(), show),
      chipRow("🔒 漲停／跌停", items.filter((i) => i.f.limit), (i) => `${i.stock.name} ${i.f.limit === "up" ? "漲停" : "跌停"}`),
      chipRow("🔥 爆量（≥ 平常 1.5 倍）", items.filter((i) => i.f.ratio >= 1.5).sort((a, b) => b.f.ratio - a.f.ratio).slice(0, 5), (i) => `${i.stock.name} ${i.f.ratio.toFixed(1)} 倍`));
    return p;
  }
  function heat(items) {
    const p = el("section", "mk-p"); p.append(el("h3", "mk-h", "熱力圖", el("span", "sub", "紅漲綠跌，顏色越深幅度越大（滿色＝±5%）")));
    const g = el("div", "wt-heat");
    for (const i of items) {
      const t = el("button", "wt-hm"); t.type = "button"; t.style.background = colorOf(i.f.pct);
      t.title = `${i.stock.name} ${i.stock.code}　${fmt(i.f.z)}　${sgn(i.f.pct)}%`;
      t.append(el("b", null, i.stock.name), el("span", null, `${sgn(i.f.pct)}%`));
      t.addEventListener("click", () => jump(i.stock.code)); g.append(t);
    }
    p.append(g);
    return p;
  }
  function spark(pts, y) {
    const s = svg("svg", { viewBox: "0 0 80 24", class: "wt-sp", "aria-hidden": "true" });
    if (!pts || pts.length < 2) { s.append(svg("line", { x1: 2, x2: 78, y1: 12, y2: 12, class: "z" })); return s; }
    const v = pts.map(([m, p]) => [m, (p - y) / y * 100]), amax = Math.max(0.5, ...v.map(([, q]) => Math.abs(q)));
    const X = (m) => 2 + 76 * Math.min(m, LAST) / LAST, Y = (q) => 12 - (q / amax) * 10;
    s.append(svg("line", { x1: 2, x2: 78, y1: 12, y2: 12, class: "z" }),
      svg("polyline", { points: v.map(([m, q]) => `${X(m).toFixed(1)},${Y(q).toFixed(1)}`).join(" "), class: "l " + (v.at(-1)[1] >= 0 ? "up" : "down") }));
    return s;
  }
  const COLS = [["list", "名稱"], ["z", "現價"], ["pct", "漲跌%"], [null, "走勢"], ["rangePos", "區間"], ["buyShare", "買盤"], ["ratio", "量比"]];
  function tableSection(s, items) {
    const p = el("section", "mk-p wt-tbl");
    p.append(el("h3", "mk-h", `自選股一覽（${items.length} 檔）`, el("span", "sub", "點欄位標題排序；點一列展開完整圖表")));
    const bar = el("div", "wt-tools"), q = el("input", "wt-q"); q.type = "search"; q.placeholder = "搜尋名稱或代號"; q.value = ui.q;
    q.addEventListener("input", () => { ui.q = q.value; ui.limit = PAGE_ROWS; ui.refocus = true; sig = ""; paint(); });
    bar.append(q);
    const groups = [...new Set(s.stocks.map((x) => x.group).filter(Boolean))];
    if (groups.length > 1) for (const g of ["", ...groups]) {
      const b = el("button", "wt-sort" + (ui.group === g ? " on" : ""), g || "全部群組"); b.type = "button";
      b.addEventListener("click", () => { ui.group = g; ui.limit = PAGE_ROWS; sig = ""; paint(); }); bar.append(b);
    }
    p.append(bar);
    let rows = items.filter((i) => (!ui.q || (i.stock.name + i.stock.code).toLowerCase().includes(ui.q.toLowerCase())) && (!ui.group || i.stock.group === ui.group));
    const idx = new Map(s.stocks.map((x, n) => [x.code, n]));
    const val = (i) => (ui.k === "list" ? idx.get(i.stock.code) : ui.k === "z" ? i.f.z : i.f[ui.k] ?? -1e9);
    rows = [...rows].sort((a, b) => (val(a) - val(b)) * ui.d);
    const t = el("table", "wt-t"), hr = el("tr"); hr.append(el("th", null, "★"));
    for (const [k, label] of COLS) {
      const th = el("th", k ? "sortable" : null, label + (k && ui.k === k ? (ui.d > 0 ? " ▲" : " ▼") : ""));
      if (k) { th.setAttribute("role", "button"); th.tabIndex = 0;
        const go = () => { ui.d = ui.k === k ? -ui.d : (k === "list" ? 1 : -1); ui.k = k; sig = ""; paint(); };
        th.addEventListener("click", go); th.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); }
      hr.append(th);
    }
    const head = el("thead"); head.append(hr); t.append(head);
    const body = el("tbody");
    for (const i of rows.slice(0, ui.limit)) {
      const code = i.stock.code, f = i.f, d = dirOf(f.chg), pinned = s.pins.includes(code);
      const tr = el("tr", "wt-r" + (ui.open[code] ? " open" : "")); tr.dataset.code = code;
      const star = el("td"), sb = el("button", "wt-star" + (pinned ? " on" : ""), pinned ? "★" : "☆"); sb.type = "button";
      sb.title = pinned ? "取消精選" : `加入「我的精選 ${s.maxPins} 檔」`;
      sb.addEventListener("click", (e) => { e.stopPropagation(); if (s.onPin) s.onPin(code); }); star.append(sb);
      const nm = el("td", "nm"); nm.append(el("b", null, i.stock.name), el("span", "mk-tiny", " " + code + (f.est ? "（暫估）" : "")));
      const sp = el("td"); sp.append(spark(s.series[code], f.y));
      const rp = el("td", null, f.rangePos == null ? "—" : `${Math.round(f.rangePos)}%`), bs = el("td", null, f.buyShare == null ? "—" : `${Math.round(f.buyShare)}%`);
      tr.append(star, nm, el("td", "num " + d, fmt(f.z)), el("td", "num " + d, `${f.limit ? "🔒" : ""}${sgn(f.pct)}%`), sp, rp, bs, el("td", null, f.ratio == null ? "—" : `${f.ratio.toFixed(1)}×`));
      tr.addEventListener("click", () => { ui.open[code] = !ui.open[code]; sig = ""; paint(); });
      body.append(tr);
      if (ui.open[code]) { const ex = el("tr", "wt-ex"), td = el("td"); td.colSpan = 8; td.append(card(i.stock, s.quotes[code], s.series[code])); ex.append(td); body.append(ex); }
    }
    t.append(body); p.append(el("div", "wt-scroll")); p.lastChild.append(t);
    if (!rows.length) p.append(el("p", "mk-tiny", "沒有符合的股票"));
    if (rows.length > ui.limit) {
      const more = el("button", "wt-sort on", `顯示更多（還有 ${rows.length - ui.limit} 檔）`); more.type = "button";
      more.addEventListener("click", () => { ui.limit += PAGE_ROWS; sig = ""; paint(); }); p.append(more);
    }
    return p;
  }

  function summary(items) {
    const up = items.filter((i) => i.f.chg > 0).length, down = items.filter((i) => i.f.chg < 0).length;
    const lu = items.filter((i) => i.f.limit === "up").length, ld = items.filter((i) => i.f.limit === "down").length;
    const avg = items.reduce((a, i) => a + i.f.pct, 0) / items.length;
    const p = el("section", "mk-p wt-sum"), tiles = el("div", "wt-tiles");
    for (const [cls, label, val] of [[dirOf(avg), "清單平均", `${sgn(avg)}%`], ["up", "上漲", up], ["down", "下跌", down], ["up", "🔒 漲停", lu], ["down", "🔒 跌停", ld]]) {
      const t = el("div", "wt-tile"); t.append(el("b", cls, String(val)), el("span", null, label)); tiles.append(t);
    }
    const tug = el("div", "mk-tug");
    const flat = items.length - up - down;
    for (const [c2, n] of [["u", up], ["f", flat], ["d", down]]) { const i = el("i", c2); i.style.width = (n / items.length * 100).toFixed(1) + "%"; tug.append(i); }
    const best = [...items].sort((a, b) => b.f.pct - a.f.pct);
    p.append(tiles, tug, el("p", "mk-note", `清單 ${items.length} 檔平均 ${sgn(avg)}%：${up} 檔上漲、${down} 檔下跌。領先 ${best[0].stock.name} ${sgn(best[0].f.pct)}%，落後 ${best.at(-1).stock.name} ${sgn(best.at(-1).f.pct)}%。（只統計你的自選股，不是大盤）`));
    return p;
  }

  function aiPanel(ai, at) {
    const p = el("section", "mk-p");
    p.append(el("h3", "mk-h", "白話解說"));
    const items = ai && ai.items && Object.entries(ai.items).filter(([k]) => AI_LABEL[k]);
    if (!items || !items.length) { p.append(el("p", "mk-tiny", "⚙ 目前沒有 AI 解說（需先在設定頁選擇 AI，或按上方「現在重新解說」）。上面的數字與圖表都是程式依證交所報價算的，不是 AI。")); return p; }
    const t = new Date(ai.at), mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    const ul = el("ul", "wt-ai");
    for (const [k, v] of items) { const li = el("li"); li.append(el("b", null, AI_LABEL[k] + "　"), document.createTextNode(String(v).slice(0, 70))); ul.append(li); }
    p.append(ul, el("p", "mk-tiny", `🤖 AI 解說時間 ${t.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}（${mins} 分鐘前）${mins >= 2 ? "｜⚠ 數字已更新，這段解說可能不是最新" : ""}`));
    return p;
  }

  // 連線狀態：用顏色＋文字講清楚「這是即時的、還是舊的」
  function statusOf(s) {
    if (!s.on) return ["off", "⚪ 即時報價已關閉：下面是關閉前最後一次的數字，不會更新"];
    if (s.error) return ["bad", "🔴 即時報價中斷：" + s.error + "（下面數字不是最新）"];
    if (s.session === "holiday") return ["off", "⚪ 今天休市：下面是最近一個交易日的最後數字"];
    if (s.session === "post") return ["off", "⚪ 已收盤：下面是今天的收盤數字"];
    if (s.session === "pre") return ["wait", "🟡 還沒開盤（09:00 開盤）：下面是昨天的收盤數字"];
    return s.traded ? ["live", "🟢 即時連線"] : ["wait", "🟡 連線正常，但還沒有成交"];
  }

  function render(s) {
    const [kind, text] = statusOf(s);
    box.dataset.status = kind;
    const nodes = [];
    const head = el("div", "mk-head"), title = el("span", "wt-title", "⚡ 我的自選股看盤");
    const sw = el("label", "wt-sw"), cb = el("input"); cb.type = "checkbox"; cb.checked = s.on;
    cb.addEventListener("change", () => onToggle && onToggle(cb.checked));
    sw.append(cb, el("i"), el("span", null, "即時報價 " + (s.on ? "開" : "關")));
    head.append(title, el("span", "wt-st " + kind, text));
    if (s.time) head.append(el("span", "mk-tag", `資料時間 ${s.time}`));
    head.append(sw);
    nodes.push(head);
    if (s.misWarning) nodes.push(el("div", "mk-alert bad", s.misWarning));
    const body = el("div", "mk-body");
    const items = s.stocks.map((stock) => ({ stock, f: figures(stock, s.quotes[stock.code]) })).filter((i) => i.f);
    if (items.length) body.append(summary(items));
    if (s.layout === "table") {
      if (items.length) body.append(movers(items), heat(items), tableSection(s, items));
      else body.append(el("div", "mk-err", "還沒有任何一檔的報價"));
      body.append(aiPanel(s.ai), el("div", "mk-foot", "資料：證交所基本市況報導（MIS）即時報價（非官方介面、僅供個人使用）。檔數多時更新間隔會拉長；走勢圖只記錄這個程式開著、而且有人在看的時段；說明文字由程式或你設定的 AI 產生，非投資建議。"));
      nodes.push(body);
      box.replaceChildren(...nodes);
      if (ui.refocus) { ui.refocus = false; const q = box.querySelector(".wt-q"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
      return;
    }
    if (!s.stocks.length) { body.append(el("div", "mk-err", "這個顯示方式下沒有股票：請先挑選精選股（上方「挑選精選股」）。")); nodes.push(body); box.replaceChildren(...nodes); return; }
    const bar2 = el("div", "wt-tools");
    for (const [k, label] of [["list", "自選股順序"], ["pct", "依漲幅"]]) {
      const b = el("button", "wt-sort" + (sortBy === k ? " on" : ""), label); b.type = "button";
      b.addEventListener("click", () => { sortBy = k; sig = ""; paint(); });
      bar2.append(b);
    }
    body.append(bar2);
    const ordered = [...s.stocks].sort((a, b) => {
      if (sortBy !== "pct") return 0;
      const fa = figures(a, s.quotes[a.code]), fb = figures(b, s.quotes[b.code]);
      return (fb ? fb.pct : -1e9) - (fa ? fa.pct : -1e9);
    });
    const grid = el("div", "wt-grid");
    for (const stock of ordered) grid.append(card(stock, s.quotes[stock.code], s.series[stock.code]));
    body.append(grid, aiPanel(s.ai), el("div", "mk-foot", "資料：證交所基本市況報導（MIS）即時報價（非官方介面、僅供個人使用，約 10 秒更新）。走勢圖只記錄這個程式開著、而且有人在看的時段；說明文字由程式或你設定的 AI 產生，非投資建議。"));
    nodes.push(body);
    box.replaceChildren(...nodes);
  }

  function paint() {
    if (!box || !cur) return;
    const key = JSON.stringify([cur, sortBy, ui]);
    if (key === sig) return;
    sig = key;
    render(cur);
  }

  window.WatchPanel = {
    // 容器：一個 section 元素；opts.onToggle(開關布林)
    mount(container, opts = {}) { box = container; onToggle = opts.onToggle; box.classList.add("mk", "wt"); },
    // s：{on, session, error, traded, time, stocks:[{code,name,avgVol}], quotes:{代號:MIS列}, series:{代號:[[分,價]]}, ai, misWarning}
    update(s) { cur = s; paint(); },
  };
})();

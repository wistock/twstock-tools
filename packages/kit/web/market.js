// 「大盤狀況」共用元件：畫 market.mjs 的 marketView() 資料（欄位集合由 test/market.test.mjs 對照）。
// 移植自盤中警示專案的大盤即時區。數字與白話說明由後端算好；文字一律 textContent（不插 HTML）。
// 用法：載入 market.css、market.js 後 MarketPanel.mount(區塊元素, 「顯示」按鈕, {onScope})，再 MarketPanel.update(資料)。
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const NS = "http://www.w3.org/2000/svg";
  const svg = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const later = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));  // 先畫初始狀態，下一幀再設目標值（觸發 CSS 轉場）
  const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const arrow = (dir) => (dir === "up" ? "▲ " : dir === "down" ? "▼ " : "");
  const num = (v) => Number(v).toLocaleString("en-US");
  const KEY_COLLAPSED = "stocktools.market.collapsed", KEY_HIDDEN = "stocktools.market.hidden";
  const pref = {
    get: (k) => { try { return localStorage.getItem(k) === "1"; } catch (_) { return false; } },
    set: (k, on) => { try { if (on) localStorage.setItem(k, "1"); else localStorage.removeItem(k); } catch (_) { /* 無痕模式存不了：只影響這次 */ } },
  };
  let onScope = null, onHidden = null, box = null, showBtn = null, cur = null, offline = "", prevSig = "", first = true, uid = 0;
  const needles = {};  // 各指數上一次的指針角度：重畫時從舊角度轉到新角度，不每 10 秒從 0 甩一次

  function panel(title, cls, sub) {
    const p = el("section", "mk-p " + (cls || "")), h = el("h3", "mk-h", title);
    if (sub) h.append(sub);
    p.append(h);
    return p;
  }
  const note = (text) => el("p", "mk-note", text);
  const err = (text) => el("div", "mk-err", "⚠ " + text);

  // ---- 速度計：±3% 刻度，紅漲綠跌 ----
  const BANDS = ["#1fae62", "#3ddc84", "#7fe3ad", "#b4ecd0", "#9aa3c7", "#9aa3c7", "#ffc2ca", "#ff9aa8", "#ff6b7d", "#ff3f5a"];
  const pt = (k, r) => { const a = Math.PI * (1 - k); return [100 + r * Math.cos(a), 100 - r * Math.sin(a)]; };
  function dial(ix) {
    const s = svg("svg", { viewBox: "0 0 200 116", role: "img",
      "aria-label": ix.error && ix.pct == null ? `${ix.name}：${ix.error}` : `${ix.name} ${ix.pct_display}（速度計刻度 ±3%）` });
    BANDS.forEach((c, i) => {
      const [x0, y0] = pt(i / BANDS.length + 0.006, 80), [x1, y1] = pt((i + 1) / BANDS.length - 0.006, 80);
      s.append(svg("path", { d: `M${x0.toFixed(1)},${y0.toFixed(1)} A80,80 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`, class: "trk", stroke: c,
                             opacity: ix.pct == null ? 0.25 : 1 }));
    });
    s.append(svg("line", { x1: 100, y1: 12, x2: 100, y2: 30, class: "mid" }));
    s.append(svg("text", { x: 14, y: 114, class: "tick", "text-anchor": "middle" }, "-3%"), svg("text", { x: 186, y: 114, class: "tick", "text-anchor": "middle" }, "+3%"));
    if (ix.pct == null) return s;
    const nd = svg("g", { class: "mk-needle" }), deg = (ix.needle * 90).toFixed(1), was = needles[ix.key];
    nd.append(svg("line", { x1: 100, y1: 100, x2: 100, y2: 32 }), svg("circle", { cx: 100, cy: 100, r: 7 }));
    nd.style.transform = `rotate(${was == null ? 0 : was}deg)`;
    needles[ix.key] = deg;
    s.append(nd);
    later(() => { nd.style.transform = `rotate(${deg}deg)`; });
    return s;
  }
  function gauge(ix) {
    const p = el("section", "mk-p mk-g");
    p.setAttribute("aria-label", ix.short + "速度計");
    p.append(el("div", "mk-gname", ix.name), dial(ix));
    if (ix.pct == null) { p.append(err(ix.error)); return p; }
    p.append(el("div", "mk-gpct " + ix.dir, arrow(ix.dir) + ix.pct_display));
    const v = el("div", "mk-gval"); v.append(el("b", null, ix.value_display), document.createTextNode(ix.change_display + " 點"));
    p.append(v);
    if (ix.range_display) p.append(el("div", "mk-tiny", "今日 " + ix.range_display));
    p.append(note(ix.note));
    if (ix.error) p.append(err(ix.error));  // 有數字但指數停住了：數字照列、原因大聲標出
    p.append(el("div", "mk-tiny", "指數時間 " + ix.at_display));
    return p;
  }

  // ---- 漲跌家數與多空拔河 ----
  function breadth(b) {
    const scope = el("span", "sub");
    scope.append(el("span", "mk-tag" + (b.scope === "all" ? "" : " warn"), b.scope_label));
    const p = panel("漲跌家數", "mk-br", scope);
    if (b.error) { p.append(err(b.error)); return p; }
    const moved = b.up + b.flat + b.down || 1, tug = el("div", "mk-tug"), parts = [["u", b.up], ["f", b.flat], ["d", b.down]].map(([c, n]) => [el("i", c), n]);
    tug.setAttribute("role", "img");
    tug.setAttribute("aria-label", `上漲 ${b.up} 檔、平盤 ${b.flat} 檔、下跌 ${b.down} 檔` + (b.up_share != null ? `，上漲占漲跌家數 ${Math.round(b.up_share * 100)}%` : ""));
    for (const [i] of parts) tug.append(i);
    const fill = () => { for (const [i, n] of parts) i.style.width = (n / moved * 100).toFixed(2) + "%"; };
    if (first && !still()) later(fill); else fill();
    const tl = el("div", "mk-tugl");
    tl.append(el("span", "up", `▲ 上漲 ${num(b.up)}` + (b.up_share != null ? `（${Math.round(b.up_share * 100)}%）` : "")),
      el("span", "down", `下跌 ${num(b.down)} ▼`));
    const cnt = el("div", "mk-cnt");
    for (const [tile, tone, n, label] of [["", "up", b.up, "上漲"], ["", "down", b.down, "下跌"], ["", "", b.flat, "平盤"],
                                          ["lu", "up", b.limit_up, "🔒 漲停"], ["ld", "down", b.limit_down, "🔒 跌停"]]) {
      const d = el("div", tile); d.append(el("b", tone, num(n)), el("span", null, label)); cnt.append(d);
    }
    p.append(tug, tl, cnt);
    if (b.coverage_note) p.append(el("div", "mk-tag warn", b.coverage_note));
    p.append(note(b.note), el("div", "mk-tiny", `統計 ${num(b.quoted)}／${num(b.total)} 檔有報價，其中 ${num(b.no_trade)} 檔今天還沒成交`));
    return p;
  }

  // ---- 當日走勢（心電圖）：加權實線（平盤上紅、下綠）、櫃買虛線，下方是每分鐘的「上漲－下跌家數」 ----
  // 畫布寬度跟著實際寬度（手機上不把 640 寬的圖縮成一半，字才不會小到看不見）；高度固定
  const TOP = 8, MAIN = 150, GAP = 14, BARS = 46, PL = 44, PR = 12, H = TOP + MAIN + GAP + BARS + 18, LAST = 270;
  let W = 640;
  const hhmm = (m) => { const t = 540 + m; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
  const sgn = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
  function segments(pts, key, x, y) {  // 中間斷超過 3 分鐘（掃描停過）就斷開，不畫一條假的直線
    const out = []; let cur = [], prev = null;
    for (const p of pts) {
      if (p[key] == null) { prev = null; continue; }
      if (prev != null && p.minute - prev > 3 && cur.length) { out.push(cur); cur = []; }
      cur.push(`${x(p.minute).toFixed(1)},${y(p[key]).toFixed(1)}`); prev = p.minute;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  function chart(tr, live) {
    const pts = tr.points, vals = pts.flatMap((p) => [p.tse, p.otc]).filter((v) => v != null);
    const amax = Math.max(0.5, ...vals.map(Math.abs)) * 1.15, step = [0.25, 0.5, 1, 2, 5].find((s) => amax / s <= 3) || 5;
    const x = (m) => PL + (W - PL - PR) * Math.min(m, LAST) / LAST, y = (v) => TOP + MAIN * (amax - v) / (2 * amax);
    W = Math.round(Math.max(300, Math.min(760, (box.clientWidth || 640) - 58)));
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "當日走勢：" + tr.note });
    const gid = "mkg" + (++uid), z = (y(0) - TOP) / MAIN;
    const g = svg("linearGradient", { id: gid, gradientUnits: "userSpaceOnUse", x1: 0, y1: TOP, x2: 0, y2: TOP + MAIN });
    g.append(svg("stop", { offset: z, "stop-color": "#ff6b7d" }), svg("stop", { offset: z, "stop-color": "#3ddc84" }));
    const defs = svg("defs"); defs.append(g); s.append(defs);
    for (let v = step; v < amax; v += step) for (const sv of [v, -v]) {
      s.append(svg("line", { x1: PL, x2: W - PR, y1: y(sv), y2: y(sv), class: "grid" }));
      s.append(svg("text", { x: PL - 6, y: y(sv) + 3.5, class: "ax", "text-anchor": "end" }, `${sv > 0 ? "+" : ""}${sv}%`));
    }
    s.append(svg("line", { x1: PL, x2: W - PR, y1: y(0), y2: y(0), class: "zero" }), svg("text", { x: PL - 6, y: y(0) + 3.5, class: "ax", "text-anchor": "end" }, "平盤"));
    for (const m of W < 420 ? [0, 90, 180, 270] : [0, 60, 120, 180, 240, 270]) s.append(svg("text", { x: x(m), y: H - 2, class: "ax", "text-anchor": m === 0 ? "start" : m === 270 ? "end" : "middle" }, hhmm(m)));
    // 上漲－下跌家數（每分鐘一根）
    const mid = TOP + MAIN + GAP + BARS / 2, dmax = Math.max(1, ...pts.map((p) => Math.abs(p.up - p.down))), bw = Math.max(1.2, (W - PL - PR) / LAST * 0.75);
    s.append(svg("text", { x: PL - 6, y: mid + 3.5, class: "ax", "text-anchor": "end" }, "家數"));
    for (const p of pts) {
      const d = p.up - p.down, h = Math.max(0.8, Math.abs(d) / dmax * (BARS / 2));
      s.append(svg("rect", { x: (x(p.minute) - bw / 2).toFixed(1), y: (d >= 0 ? mid - h : mid).toFixed(1), width: bw.toFixed(1), height: h.toFixed(1), class: d >= 0 ? "bu" : "bd" }));
    }
    for (const seg of segments(pts, "otc", x, y)) s.append(svg("polyline", { points: seg.join(" "), class: "otc" }));
    for (const seg of segments(pts, "tse", x, y)) {
      const ln = svg("polyline", { points: seg.join(" "), class: "tse", stroke: `url(#${gid})` });
      if (first && !still()) { ln.classList.add("mk-draw"); ln.style.setProperty("--len", String(Math.ceil(seg.length * 4 + 400))); }
      s.append(ln);
    }
    const lastT = [...pts].reverse().find((p) => p.tse != null);
    if (lastT) {
      const col = lastT.tse >= 0 ? "#ff6b7d" : "#3ddc84";
      if (live) s.append(svg("circle", { cx: x(lastT.minute), cy: y(lastT.tse), r: 4, class: "pulse", stroke: col }));
      s.append(svg("circle", { cx: x(lastT.minute), cy: y(lastT.tse), r: 4.5, class: "dot", fill: col }));
    }
    // 游標／手指移過去看那一分鐘的數字
    const cursor = svg("line", { x1: 0, x2: 0, y1: TOP, y2: TOP + MAIN + GAP + BARS, class: "cur", visibility: "hidden" });
    s.append(cursor);
    return { s, x, cursor };
  }
  function readText(p) { return `${hhmm(p.minute)}　加權 ${sgn(p.tse)}・櫃買 ${sgn(p.otc)}・上漲 ${num(p.up)}／下跌 ${num(p.down)} 檔`; }
  function trend(tr, live) {
    const p = panel("當日走勢", "wide", el("span", "sub", "每分鐘一點・09:00～13:30"));
    if (tr.error && tr.points.length < 2) { p.append(err(tr.error)); return p; }
    const wrap = el("div", "mk-chart"), { s, x, cursor } = chart(tr, live), read = el("div", "mk-read", readText(tr.points[tr.points.length - 1]));
    read.setAttribute("aria-live", "off");
    s.addEventListener("pointermove", (e) => {
      const r = s.getBoundingClientRect(), m = ((e.clientX - r.left) / r.width * W - PL) / (W - PL - PR) * LAST;
      let best = tr.points[0];
      for (const q of tr.points) if (Math.abs(q.minute - m) < Math.abs(best.minute - m)) best = q;
      cursor.setAttribute("x1", x(best.minute)); cursor.setAttribute("x2", x(best.minute)); cursor.setAttribute("visibility", "visible");
      read.textContent = readText(best);
    });
    s.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); read.textContent = readText(tr.points[tr.points.length - 1]); });
    wrap.append(s);
    const lg = el("div", "mk-legend");
    for (const [cls, t] of [["lt", "加權（平盤上紅、下綠）"], ["lo", "櫃買（虛線）"], ["lb", "上漲－下跌家數"]]) { const sp = el("span"); sp.append(el("i", cls), document.createTextNode(t)); lg.append(sp); }
    p.append(wrap, read, lg, note(tr.note));
    if (tr.error) p.append(err(tr.error));
    return p;
  }

  // ---- 量能環：環滿＝3 倍，刻度＝1 倍 ----
  function volume(vo) {
    const p = panel("量能（跟過去同一時間比）");
    if (vo.error || vo.ratio == null) {
      p.append(err(vo.error));
      if (vo.today_display) p.append(el("div", "mk-tiny", "今天到現在累積 " + vo.today_display));
      return p;
    }
    const row = el("div", "mk-vol"), ring = el("div", "mk-ring"), C = 2 * Math.PI * 40, gid = "mkv" + (++uid);
    const s = svg("svg", { viewBox: "0 0 96 96", role: "img", "aria-label": `成交量是過去 ${vo.days} 個交易日同一時間平均的 ${vo.ratio_display}` });
    const g = svg("linearGradient", { id: gid }); g.append(svg("stop", { offset: "0%", "stop-color": "#8ea6ff" }), svg("stop", { offset: "100%", "stop-color": "#ffc857" }));
    const defs = svg("defs"); defs.append(g);
    const target = (C * (1 - vo.fill)).toFixed(1);
    const fg = svg("circle", { cx: 48, cy: 48, r: 40, class: "fg", stroke: `url(#${gid})`, "stroke-dasharray": C.toFixed(1), "stroke-dashoffset": first && !still() ? C.toFixed(1) : target });
    const a = 2 * Math.PI / 3, one = svg("line", { x1: 48 + 34 * Math.cos(a), y1: 48 + 34 * Math.sin(a), x2: 48 + 46 * Math.cos(a), y2: 48 + 46 * Math.sin(a), class: "one" });
    s.append(defs, svg("circle", { cx: 48, cy: 48, r: 40, class: "bg" }), fg, one);
    ring.append(s, el("b", null, vo.ratio_display));
    if (first && !still()) later(() => fg.setAttribute("stroke-dashoffset", target));
    const side = el("div", "side");
    side.append(el("div", null, "今天到現在 " + vo.today_display), el("div", null, `近 ${vo.days} 日同時段平均 ` + vo.base_display), el("div", "mk-tiny", "環滿＝3 倍；白色刻度＝1 倍（跟平常一樣）"));
    row.append(ring, side);
    p.append(row, note(vo.note));
    return p;
  }

  // ---- 族群強弱 ----
  function sectors(sc) {
    const p = panel("族群強弱", "", el("span", "sub", "產業平均漲跌（等權重）"));
    if (sc.error) { p.append(err(sc.error)); return p; }
    const top = Math.max(0.01, ...sc.strong.concat(sc.weak).map((sr) => Math.abs(sr.pct))), wrap = el("div", "mk-sec");
    for (const [title, cls, list] of [["▲ 最強", "up", sc.strong], ["▼ 最弱", "down", sc.weak]]) {
      const col = el("div"), ol = el("ol");
      col.append(el("h4", cls, title));
      for (const sr of list) {
        const li = el("li"), bar = el("span", "bar"), fill = el("i", sr.dir || "flat");
        li.append(el("span", "nm", sr.name), el("span", "pc " + sr.dir, arrow(sr.dir) + sr.pct_display));
        bar.append(fill); li.append(bar, el("span", "n", `${sr.n} 檔中 ${sr.up} 檔上漲`));
        const w = (Math.abs(sr.pct) / top * 100).toFixed(1) + "%";
        if (first && !still()) later(() => { fill.style.width = w; }); else fill.style.width = w;
        ol.append(li);
      }
      col.append(ol); wrap.append(col);
    }
    p.append(wrap, note(sc.note));
    return p;
  }

  // ---- 外框：標題（點了收合）、狀態、隱藏 ----
  function head(m, collapsed) {
    const h = el("div", "mk-head"), t = el("button", "mk-title");
    t.type = "button"; t.setAttribute("aria-expanded", String(!collapsed)); t.setAttribute("aria-controls", "mkBody");
    t.title = collapsed ? "展開大盤狀況" : "收合大盤狀況";
    t.append(el("span", "chev", "▼"), document.createTextNode("📈 大盤狀況"));
    t.addEventListener("click", () => { pref.set(KEY_COLLAPSED, !collapsed); prevSig = ""; paint(); box.querySelector(".mk-title").focus(); });
    const when = el("span", "mk-when");
    const sess = el("span", "mk-sess" + (m.stale || offline ? " stale" : m.live ? " open" : ""), m.session_label);
    if (m.live && !offline) when.append(el("i", "mk-live"));
    when.append(sess);
    if (m.asof_display) {
      const at = el("span", "num", `${m.day_label} ${m.asof_display}${m.stale || offline ? " 的數字" : " 更新"}`);
      at.title = `資料日 ${m.day}，快照時間 ${new Date(m.asof * 1000).toLocaleString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" })}`;
      when.append(at);
    }
    if (m.demo) when.append(el("span", "mk-demo", "示範資料・虛構"));
    if (m.scope !== "all") when.append(el("span", "mk-tag warn", "未掃全市場"));
    const hide = el("button", "mk-hide", "隱藏本區（暫停查詢）"); hide.type = "button";
    hide.setAttribute("aria-label", "隱藏大盤狀況並暫停查詢（原位置會留一個按鈕可再打開）");
    hide.addEventListener("click", () => { pref.set(KEY_HIDDEN, true); prevSig = ""; paint(); showBtn.focus(); });
    h.append(t, when);
    if (collapsed && m.headline) h.append(el("span", "mk-hl", m.headline));
    h.append(hide);
    return h;
  }

  // 清楚告訴使用者這一區在做什麼、怎麼關
  function scopeBar(m) {
    const bar = el("div", "mk-scope" + (m.scope === "all" ? "" : " warn")), all = m.scope === "all";
    bar.append(el("span", null, all
      ? "ℹ 目前會向證交所查詢全市場約 1,900 檔報價（非官方介面、僅供個人使用，約 50 秒更新一輪）。「關閉全市場掃描」＝改成只查指數與自選股；「隱藏本區」＝暫停整區查詢（不改設定，再打開就接續，隱藏期間走勢圖會有空檔）。"
      : "⚠ 全市場掃描已關閉：下面的漲跌家數只統計你的自選股、量能比較與族群強弱不會顯示，不代表整個市場。要看全市場請按右邊開啟。"));
    const btn = el("button", "mk-hide", all ? "關閉全市場掃描" : "開啟全市場掃描");
    btn.type = "button";
    btn.addEventListener("click", () => { btn.disabled = true; if (onScope) onScope(!all); });
    bar.append(btn);
    return bar;
  }

  function render(m) {
    const collapsed = pref.get(KEY_COLLAPSED);
    box.dataset.collapsed = String(collapsed);
    box.dataset.session = m.session;  // pre／open／post／holiday（樣式與測試用）
    box.classList.toggle("stale", !!(m.stale || offline));
    const nodes = [head(m, collapsed), scopeBar(m)];
    if (m.warning) nodes.push(el("div", "mk-alert bad", m.warning));
    if (offline) nodes.push(el("div", "mk-alert", `⚠ ${offline}${m.asof_display ? `，以下是 ${m.asof_display} 的數字` : ""}`));
    if (m.error) nodes.push(el("div", "mk-alert", "⚠ " + m.error));
    if (m.stale) nodes.push(el("div", "mk-alert", "⚠ " + m.stale_reason));
    for (const x of m.problems) nodes.push(el("div", "mk-alert bad", "✗ " + x));
    const body = el("div", "mk-body"); body.id = "mkBody";
    if (!m.error && !collapsed) {
      const top = el("div", "mk-top");
      top.append(...m.indices.map(gauge), breadth(m.breadth));
      const grid = el("div", "mk-grid");
      grid.append(trend(m.trend, m.live && !offline), volume(m.volume), sectors(m.sectors));
      body.append(top, grid, el("div", "mk-foot",
        "資料：證交所基本市況報導（MIS）即時報價。" + (m.breadth.scope === "all" ? "" : "家數、量能只統計自選股；") +
        "說明文字由程式依數字產生，不是 AI；資訊整理用途，非投資建議。"));
      first = false;
    }
    nodes.push(body);
    box.replaceChildren(...nodes);
  }

  function paint() {
    if (!box) return;
    if (!cur) { box.hidden = true; showBtn.hidden = true; prevSig = ""; return; }  // 設定關閉：整區與入口都不顯示
    const hidden = pref.get(KEY_HIDDEN);
    box.hidden = hidden; showBtn.hidden = !hidden;
    if (onHidden) onHidden(hidden);
    if (hidden) { prevSig = ""; return; }
    const sig = JSON.stringify([cur, offline, pref.get(KEY_COLLAPSED)]);
    if (sig === prevSig) return;  // 沒變就不重畫（游標讀數、捲動位置不被打斷）
    prevSig = sig;
    render(cur);
  }

  window.MarketPanel = {
    get hidden() { return pref.get(KEY_HIDDEN); },
    // section：放這一區的元素；show：隱藏後頂端的「顯示大盤即時」按鈕
    mount(section, show, opts = {}) {
      box = section; showBtn = show; onScope = opts.onScope; onHidden = opts.onHidden;
      let lastW = window.innerWidth, timer = 0;  // 轉向／改視窗寬度：走勢圖照新寬度重畫
      window.addEventListener("resize", () => { clearTimeout(timer); timer = setTimeout(() => { if (Math.abs(window.innerWidth - lastW) > 40) { lastW = window.innerWidth; prevSig = ""; paint(); } }, 250); });
      show.addEventListener("click", () => { pref.set(KEY_HIDDEN, false); prevSig = ""; paint(); const t = box.querySelector(".mk-title"); if (t) t.focus(); });
    },
    // m＝marketView() 的結果
    // 分頁切回來時重畫：藏起來時量不到容器寬度，圖會用預設寬度
    repaint() { prevSig = ""; paint(); },
    update(m) { cur = m || null; offline = ""; paint(); },
    // 讀不到 /api/state：畫面上的數字不能再當即時（標明是幾點的數字）
    fail(message) { if (!cur) return; offline = "讀不到最新的大盤資料（" + message + "）"; paint(); },
  };
})();

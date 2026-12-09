// 大盤狀況：指數、漲跌家數、當日走勢、量能、族群強弱。移植自盤中警示專案（欄位相同，前端 web/market.js 直接吃）。
// 只在有人正在看（touch）時向證交所查詢；兩次請求至少隔 GAP_MS。
import fs from 'node:fs';
import path from 'node:path';
import { fetchChannels, taipeiNow } from './twse.mjs';
import { tradingSession } from './session.mjs';
import { buildView, snapshot } from './market-view.mjs';

const BATCH = 100; // 實測 200 檔會回空
const GAP_MS = 2500;
const IN_FLIGHT = 3; // MIS 回應慢時最多同時等三批；送出間隔不變，不會打得更兇
const ACTIVE_MS = 45_000;
const KEEP_DAYS = 6;
const INDEX_CHANNELS = ['tse_t00', 'otc_o00'];
const LISTS = [
  ['tse', 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L', '公司代號', '產業別'],
  ['otc', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', 'SecuritiesCompanyCode', 'SecuritiesIndustryCode'],
];

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/** 上市櫃普通股清單 {代號: {ex, ind}}，每天抓一次。任一邊抓不到就丟例外（少一邊的家數會是錯的）。 */
export async function loadStockList(file, today) {
  const cached = readJson(file, null);
  if (cached?.day === today) return cached.stocks;
  const stocks = {};
  for (const [ex, url, code, ind] of LISTS) {
    const r = await fetch(process.env.STOCK_LIST_URL ? `${process.env.STOCK_LIST_URL}/${ex}` : url, {
      headers: { 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`股票清單讀取失敗 HTTP ${r.status}`);
    for (const row of await r.json()) {
      const c = String(row[code] || '').trim();
      if (/^[1-9]\d{3}$/.test(c)) stocks[c] = { ex, ind: String(row[ind] || '').trim() };
    }
  }
  if (!Object.keys(stocks).length) throw new Error('股票清單是空的（來源格式可能改了）');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ day: today, stocks }));
  return stocks;
}

const num = (v) => (v === undefined || v === '-' || v === '' ? null : Number.isFinite(+v) ? +v : null);

/** MIS 一列 → 報價。這一刻沒成交（z='-'）時沿用上一次的價格，再沒有就用最佳買價。 */
export function parseQuote(row, previous) {
  const volume = num(row.v) || 0;
  const bid = num(String(row.b || '').split('_')[0]);
  const price = num(row.z) ?? (previous && previous.date === row.d ? previous.price : null) ?? (volume ? bid : null);
  return {
    code: row.c, date: row.d, ts: num(row.tlong), price, volume,
    yclose: num(row.y), high: num(row.h), low: num(row.l), limitUp: num(row.u), limitDown: num(row.w),
  };
}

/**
 * @param options {dir, watchlist: () => 股號[], fullMarket: () => boolean, holidays: () => 休市表,
 *   enabled: () => boolean（false＝完全不向證交所查詢，查詢中途改成 false 也會在下一輪停下；預設 true）,
 *   now: () => Date（判斷交易時段與資料時間用；測試可固定在某個台北時刻。查詢節奏的計時器仍用真實時間）}
 * @returns {view(), stop()}；view() 同時代表「有人在看」，會啟動或延續查詢
 */
export function createMarket({ dir = 'data', watchlist, fullMarket, holidays = () => ({}), enabled = () => true, gap = GAP_MS, now = () => new Date() }) {
  const file = path.join(dir, 'market.json');
  const saved = readJson(file, { snap: null, points: [], curves: {} });
  let stocks = {};
  let listing = null;
  let quotes = {};
  let index = {};
  let cursor = 0;
  let sent = 0;
  let until = 0;
  let timer = null;
  let problem = '';
  let day = '';
  let startedAt = 0;
  let closingDone = '';
  let inflight = 0;
  let pausedUntil = 0;
  let afterClose = 0;

  const reset = (today) => {
    day = today;
    quotes = {};
    index = {};
    cursor = 0;
    afterClose = 0;
    startedAt = now().getTime();
  };

  // 盤中持續查；收盤後只補抓一輪收盤數字
  const wanted = () => {
    if (!enabled()) return false;
    const at = now();
    const session = tradingSession(holidays(), at);
    return session === 'open' || (session === 'post' && closingDone !== `${taipeiNow(at).date}:${fullMarket()}`);
  };

  async function targets() {
    if (!fullMarket()) {
      return watchlist().filter((c) => /^\w{3,6}$/.test(c)).map((c) => ({ code: c, channels: [`tse_${c}`, `otc_${c}`] }));
    }
    listing ??= loadStockList(path.join(dir, 'stocks.json'), day).finally(() => (listing = null));
    stocks = await listing;
    return Object.entries(stocks).map(([code, s]) => ({ code, channels: [`${s.ex}_${code}`] }));
  }

  // 取下一批（取走就前進，下一批不必等這批回來）
  async function step() {
    const today = taipeiNow(now()).date;
    if (today !== day) reset(today);
    const all = await targets();
    // 指數佔掉批次裡兩個名額
    const size = fullMarket() ? BATCH - INDEX_CHANNELS.length : (BATCH - INDEX_CHANNELS.length) / 2;
    if (cursor >= all.length) cursor = 0;
    const batch = all.slice(cursor, cursor + size);
    cursor += batch.length;
    const channels = batch.flatMap((t) => t.channels);
    // 指數每 4 次帶一次；自選股模式批次小，每次都帶
    if (!fullMarket() || sent % 4 === 0) channels.unshift(...INDEX_CHANNELS);
    sent++;
    const post = tradingSession(holidays(), now()) === 'post';
    const rows = await fetchChannels(channels);
    for (const row of rows) {
      if (row.c === 't00' || row.c === 'o00') {
        index[row.c === 't00' ? 'tse_t00' : 'otc_o00'] = { ...parseQuote(row, null), seen: now().getTime() };
      } else quotes[row.c] = parseQuote(row, quotes[row.c]);
    }
    update(today, all.map((t) => t.code));
    problem = '';
    // 收盤後成功查滿一輪就停
    if (post && ++afterClose >= Math.ceil(all.length / size)) closingDone = `${today}:${fullMarket()}`;
  }

  function update(today, codes) {
    const at = now();
    const minute = taipeiNow(at).minutes - 540;
    const tradedToday = index.tse_t00?.date === today.replaceAll('-', '');
    // 開盤前或休市日 MIS 給的是舊資料：不蓋掉上一個交易日的快照
    if (minute < 0 || !tradedToday) return;
    const snap = snapshot({
      day: today, at: at.getTime(), startedAt, scope: fullMarket() ? 'all' : 'watchlist', codes, stocks, quotes, index,
      minute: Math.min(minute, 270), curves: saved.curves,
    });
    if (saved.snap?.day !== today) saved.points = [];
    saved.snap = snap;
    if (minute <= 270) {
      const point = { minute, tse: snap.pct.tse_t00, otc: snap.pct.otc_o00, up: snap.breadth.up, down: snap.breadth.down };
      saved.points = [...saved.points.filter((p) => p.minute !== minute), point];
      // 量能基準只收「全市場且幾乎掃完」的合計
      if (fullMarket() && snap.breadth.quoted >= snap.breadth.total * 0.95) {
        (saved.curves[today] ??= {})[minute] = snap.volumeToday;
        for (const old of Object.keys(saved.curves).sort().slice(0, -KEEP_DAYS)) delete saved.curves[old];
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved));
  }

  function loop() {
    timer = null;
    if (Date.now() > until || !wanted()) return;
    if (inflight < IN_FLIGHT && Date.now() >= pausedUntil) {
      inflight++;
      step()
        .catch((e) => {
          problem = `向證交所查詢失敗：${String(e.message).slice(0, 120)}（稍後再試）`;
          pausedUntil = Date.now() + 15_000;
        })
        .finally(() => inflight--);
    }
    timer = setTimeout(loop, gap);
  }

  return {
    view() {
      until = Date.now() + ACTIVE_MS;
      if (!timer && wanted()) timer = setTimeout(loop, 0);
      const scope = fullMarket() ? 'all' : 'watchlist';
      const snap = saved.snap?.scope === scope ? saved.snap : null;
      return { scope, ...buildView(snap, snap ? saved.points : [], { holidays: holidays(), problem, now: now() }) };
    },
    stop() {
      clearTimeout(timer);
      timer = null;
      until = 0;
    },
  };
}

// 大盤狀況的計算與白話說明（都由程式依數字產生，不是 AI）。
import { taipeiNow } from './twse.mjs';
import { tradingSession } from './session.mjs';

const INDICES = [['tse_t00', '加權指數', '加權'], ['otc_o00', '櫃買指數', '櫃買']];
const GAUGE = 3;
const STALE_MS = 90_000;
const SECTOR_MIN = 5;
const SECTOR_TOP = 3;
const EPS = 1e-6;
// 19 綜合、20 其他、91 存託憑證不是一個族群，不排名
const IND = {
  '01': '水泥', '02': '食品', '03': '塑膠', '04': '紡織纖維', '05': '電機機械', '06': '電器電纜', '08': '玻璃陶瓷',
  '09': '造紙', '10': '鋼鐵', '11': '橡膠', '12': '汽車', '14': '建材營造', '15': '航運', '16': '觀光餐旅',
  '17': '金融保險', '18': '貿易百貨', '21': '化學', '22': '生技醫療', '23': '油電燃氣', '24': '半導體',
  '25': '電腦週邊', '26': '光電', '27': '通信網路', '28': '電子零組件', '29': '電子通路', '30': '資訊服務',
  '31': '其他電子', '32': '文化創意', '33': '農業科技', '34': '電子商務', '35': '綠能環保', '36': '數位雲端',
  '37': '運動休閒', '38': '居家生活',
};

const pctOf = (v, base) => (v == null || !base ? null : Math.round(((v - base) / base) * 100_000) / 1000);
const fmt = (v, d = 2) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const int = (v) => Math.round(v).toLocaleString('en-US');
const signed = (v, suffix = '') => `${v > 0 ? '+' : ''}${fmt(v)}${suffix}`;
const dir = (v) => (v == null || Math.abs(v) < EPS ? '' : v > 0 ? 'up' : 'down');
const hms = (ms) => (ms ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }) : '');

function breadthOf(codes, quotes) {
  const b = { total: codes.length, quoted: 0, up: 0, down: 0, flat: 0, limit_up: 0, limit_down: 0, no_trade: 0 };
  for (const q of codes.map((c) => quotes[c]).filter(Boolean)) {
    b.quoted++;
    if (q.price == null) {
      b.no_trade++;
      continue;
    }
    b[q.price > q.yclose + EPS ? 'up' : q.price < q.yclose - EPS ? 'down' : 'flat']++;
    if (q.limitUp && q.price >= q.limitUp - EPS) b.limit_up++;
    if (q.limitDown && q.price <= q.limitDown + EPS) b.limit_down++;
  }
  return b;
}

function sectorsOf(codes, quotes, stocks) {
  const groups = {};
  for (const c of codes) {
    const q = quotes[c];
    const ind = stocks[c]?.ind;
    if (q?.price == null || !q.yclose || !IND[ind]) continue;
    (groups[ind] ??= []).push(((q.price - q.yclose) / q.yclose) * 100);
  }
  return Object.entries(groups)
    .filter(([, v]) => v.length >= SECTOR_MIN)
    .map(([ind, v]) => ({ ind, n: v.length, up: v.filter((x) => x > EPS).length, avg: v.reduce((a, x) => a + x, 0) / v.length }));
}

/** 跟過去幾天同一分鐘（±5 分）的累積量比 */
function volumeBase(curves, today, minute) {
  const values = Object.entries(curves)
    .filter(([day]) => day < today)
    .map(([, c]) => {
      const m = Object.keys(c).map(Number).filter((k) => Math.abs(k - minute) <= 5).sort((a, b) => Math.abs(a - minute) - Math.abs(b - minute))[0];
      return m === undefined ? null : c[m];
    })
    .filter(Boolean)
    .slice(-5);
  return values.length ? { base: values.reduce((a, b) => a + b, 0) / values.length, days: values.length } : { base: null, days: 0 };
}

export function snapshot({ day, at, startedAt, scope, codes, stocks, quotes, index, minute, curves }) {
  const breadth = breadthOf(codes, quotes);
  const volumeToday = codes.reduce((a, c) => a + (quotes[c]?.volume || 0), 0);
  return {
    day, at, startedAt, scope, breadth, volumeToday,
    index,
    pct: Object.fromEntries(INDICES.map(([k]) => [k, pctOf(index[k]?.price, index[k]?.yclose)])),
    sectors: scope === 'all' ? sectorsOf(codes, quotes, stocks) : null,
    volume: { today: volumeToday, complete: breadth.quoted >= breadth.total * 0.95, ...volumeBase(curves, day, minute) },
  };
}

function indexView([key, name, short], q) {
  const base = {
    key, name, short, value_display: '', change_display: '', pct: null, pct_display: '', dir: '', needle: 0,
    range_display: '', at_display: '', error: '', note: '',
  };
  if (q?.price == null || !q.yclose) return { ...base, error: `還沒有${name}的資料` };
  const change = q.price - q.yclose;
  const pct = pctOf(q.price, q.yclose);
  let note = Math.abs(change) < EPS ? `${name}與昨收持平` : `${name}${change > 0 ? '上漲' : '下跌'} ${fmt(Math.abs(change))} 點（${signed(pct, '%')}）`;
  let range = '';
  if (q.high > q.low) {
    range = `${fmt(q.low)}～${fmt(q.high)}`;
    const pos = (q.price - q.low) / (q.high - q.low);
    note += `，目前${pos >= 0.8 ? '接近今日高點' : pos <= 0.2 ? '接近今日低點' : '在今日區間中段'}`;
  }
  if (Math.abs(pct) > GAUGE) note += `（超過速度計刻度 ±${GAUGE}%）`;
  return {
    ...base, value_display: fmt(q.price), change_display: signed(change), pct, pct_display: signed(pct, '%'), dir: dir(change),
    needle: Math.max(-1, Math.min(1, pct / GAUGE)), range_display: range, at_display: hms(q.ts || q.seen), note: `${note}。`,
  };
}

function breadthView(b, scope, tse) {
  const label = scope === 'all' ? '全市場上市櫃普通股' : `你的自選股 ${b.total} 檔（不是全市場）`;
  const out = { scope, scope_label: label, ...b, up_share: null, coverage_note: '', note: '', error: '' };
  if (!b.quoted) return { ...out, error: '還沒有個股報價（剛開始查詢，第一輪約 50 秒）' };
  if (b.quoted < b.total) out.coverage_note = `已取得 ${int(b.quoted)}／${int(b.total)} 檔報價，第一輪還沒查完，家數會再變`;
  const moved = b.up + b.down;
  const who = scope === 'all' ? '全市場' : '自選股';
  if (!moved) return { ...out, note: `${who}目前沒有漲跌（都是平盤或還沒成交）。` };
  const share = b.up / moved;
  const mood = share >= 0.65 ? '多方明顯佔上風' : share >= 0.55 ? '多方略佔上風' : share > 0.45 ? '多空拉鋸' : share > 0.35 ? '空方略佔上風' : '空方明顯佔上風';
  let note = `${who}上漲 ${int(b.up)} 檔、下跌 ${int(b.down)} 檔，${mood}`;
  if (b.limit_up || b.limit_down) note += `；漲停 ${int(b.limit_up)} 檔、跌停 ${int(b.limit_down)} 檔`;
  if (scope === 'all' && tse.pct != null && b.quoted >= b.total * 0.95) {
    if (tse.pct >= 0.3 && share < 0.45) note += '。指數在漲、多數股票卻在跌：漲勢集中在少數大型權值股';
    else if (tse.pct <= -0.3 && share > 0.55) note += '。指數在跌、多數股票卻在漲：跌勢集中在少數大型權值股';
  }
  return { ...out, up_share: share, note: `${note}。` };
}

const hhmm = (minute) => `${String(Math.floor((540 + minute) / 60)).padStart(2, '0')}:${String((540 + minute) % 60).padStart(2, '0')}`;

function trendView(points) {
  const sorted = [...points].sort((a, b) => a.minute - b.minute);
  const tse = sorted.filter((p) => p.tse != null);
  const out = { points: sorted, note: '', error: '' };
  if (tse.length < 2) return { ...out, error: '走勢圖要累積兩分鐘以上才畫得出來（只在這一頁開著時記錄，每分鐘一點）' };
  const hi = tse.reduce((a, p) => (p.tse > a.tse ? p : a));
  const lo = tse.reduce((a, p) => (p.tse < a.tse ? p : a));
  let note = `加權指數目前 ${signed(tse.at(-1).tse)}%，記錄到最高 ${signed(hi.tse)}%（${hhmm(hi.minute)}）、最低 ${signed(lo.tse)}%（${hhmm(lo.minute)}）`;
  const last = sorted.at(-1);
  if (last.tse != null && last.otc != null) {
    const gap = last.otc - last.tse;
    note += gap >= 0.3 ? '；櫃買比加權強' : gap <= -0.3 ? '；櫃買比加權弱' : '；櫃買與加權同步';
  }
  return { ...out, note: `${note}。` };
}

function volumeView(v, scope) {
  const out = { ratio: null, ratio_display: '', fill: 0, today_display: `${int(v.today)} 張`, base_display: '', days: 0, note: '', error: '' };
  if (scope !== 'all') return { ...out, error: '量能比較要掃全市場才算得出來' };
  if (!v.complete) return { ...out, error: '全市場第一輪還沒查完，稍後再比' };
  if (!v.base) return { ...out, error: '還沒有過去幾天同一時間的成交量紀錄（盤中開著這一頁，隔天起就有得比）' };
  const r = v.today / v.base;
  const mood = r >= 1.8 ? '爆量（比平常熱絡很多）' : r >= 1.2 ? '量增（比平常熱絡）' : r > 0.8 ? '跟平常差不多' : '量縮（比平常清淡）';
  return {
    ...out, ratio: r, ratio_display: `${r.toFixed(2)} 倍`, fill: Math.min(r / 3, 1), base_display: `${int(v.base)} 張`, days: v.days,
    note: `全市場到現在成交 ${int(v.today)} 張，是過去 ${v.days} 個交易日同一時間平均的 ${r.toFixed(2)} 倍，${mood}。`,
  };
}

function sectorsView(rows, scope) {
  const out = { strong: [], weak: [], note: '', error: '' };
  if (scope !== 'all') return { ...out, error: '族群強弱要掃全市場才算得出來（目前只查自選股）' };
  if (!rows || rows.length < SECTOR_TOP * 2) return { ...out, error: `有成交的產業還不夠（每個產業至少 ${SECTOR_MIN} 檔有成交才排名）` };
  const one = (r) => ({ name: IND[r.ind], n: r.n, up: r.up, pct: r.avg, pct_display: signed(r.avg, '%'), dir: dir(r.avg) });
  const ranked = [...rows].sort((a, b) => b.avg - a.avg);
  const strong = ranked.slice(0, SECTOR_TOP).map(one);
  const weak = ranked.slice(-SECTOR_TOP).reverse().map(one);
  const [s, w] = [strong[0], weak[0]];
  return {
    ...out, strong, weak,
    note: `最強是${s.name}（平均 ${s.pct_display}，${s.n} 檔中 ${s.up} 檔上漲），最弱是${w.name}（平均 ${w.pct_display}，${w.n} 檔中 ${w.up} 檔上漲）。`,
  };
}

const SESSION_LABEL = { pre: '盤前（09:00 開盤）', open: '盤中', post: '收盤後', holiday: '休市' };

export function buildView(snap, points, { holidays = {}, problem = '', now = new Date() } = {}) {
  const session = tradingSession(holidays, now);
  const today = taipeiNow(now).date;
  let label = session === 'holiday' && holidays[today] ? `今日休市（${holidays[today]}）` : SESSION_LABEL[session];
  const problems = problem ? [problem] : [];
  if (!snap) {
    return {
      session, session_label: label, live: false, day: '', day_label: '', asof: null, asof_display: '', stale: false, stale_reason: '',
      error: session === 'open' ? '正在向證交所查詢大盤資料…' : '還沒有大盤資料：交易日 09:00 後開著這一頁就會開始記錄',
      problems, demo: false, headline: '', indices: [], breadth: null, trend: null, volume: null, sectors: null,
    };
  }
  const isToday = snap.day === today;
  const age = now.getTime() - snap.at;
  let reason = '';
  if (session === 'open') {
    if (!isToday) reason = '盤中但還沒有今天的大盤資料（若今天休市屬正常），以下是前一交易日的數字';
    else if (age > STALE_MS) reason = `大盤資料已 ${Math.floor(age / 60_000)} 分鐘沒有更新（最後 ${hms(snap.at)}），以下不是即時數字`;
  } else if (!isToday) label += '・以下是前一交易日';
  const indices = INDICES.map((i) => indexView(i, snap.index[i[0]]));
  const breadth = breadthView(snap.breadth, snap.scope, indices[0]);
  const d = new Date(`${snap.day}T00:00:00+08:00`);
  const headline = [
    indices.filter((i) => i.pct != null).map((i) => `${i.short} ${i.pct_display}`).join('、'),
    breadth.up_share == null ? '' : `上漲 ${int(breadth.up)}／下跌 ${int(breadth.down)} 檔`,
  ].filter(Boolean).join('，');
  return {
    session, session_label: label, live: session === 'open' && !reason, day: snap.day,
    day_label: isToday ? '今天' : d.toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' }),
    asof: snap.at / 1000, asof_display: hms(snap.at), stale: !!reason, stale_reason: reason, error: '', problems, demo: false,
    headline, indices, breadth, trend: trendView(points), volume: volumeView(snap.volume, snap.scope), sectors: sectorsView(snap.sectors, snap.scope),
  };
}

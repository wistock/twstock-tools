// 證交所盤中報價（非官方公開介面 mis.twse.com.tw）與台北時間。
import { misBeat } from './misbeacon.mjs';

const HEADERS = { 'user-agent': 'Mozilla/5.0', referer: 'https://mis.twse.com.tw/stock/fibest.jsp' };

/** 直接給 MIS 頻道（tse_2330、otc_o00），回傳 msgArray。 */
export async function fetchChannels(channels) {
  const r = await request(channels);
  const rows = (await r.json()).msgArray;
  if (!rows) throw new Error('MIS 回應缺 msgArray（可能被限流）');
  return rows;
}

function request(channels) {
  misBeat(channels.length);
  const base = process.env.TWSE_URL || 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
  const ex = channels.map((c) => `${c}.tw`).join('|');
  return fetch(`${base}?json=1&delay=0&ex_ch=${ex}`, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
}

/** 回傳原始 Response。codes 為股號或 t00（加權）／o00（櫃買）；上市上櫃兩個代號都查。 */
export function fetchQuotes(codes) {
  return request(codes.filter((c) => /^\w{3,6}$/.test(c)).flatMap((c) => [`tse_${c}`, `otc_${c}`]));
}

export async function quotes(codes) {
  return (await (await fetchQuotes(codes)).json()).msgArray || [];
}

/** 台北時間 {date:'YYYY-MM-DD', minutes: 當天第幾分鐘, weekend} */
export function taipeiNow(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: +p.hour * 60 + +p.minute,
    weekend: p.weekday === 'Sat' || p.weekday === 'Sun',
  };
}

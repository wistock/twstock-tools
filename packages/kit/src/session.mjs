// 台股交易時段與休市日（證交所公開資料）。
import fs from 'node:fs';
import path from 'node:path';
import { taipeiNow } from './twse.mjs';

const URL_HOLIDAYS = () => process.env.HOLIDAY_URL || 'https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule';

/** 民國年月日 1160101 → 2027-01-01 */
const isoFromRoc = (s) => `${+s.slice(0, -4) + 1911}-${s.slice(-4, -2)}-${s.slice(-2)}`;

/** 清單裡的「開始交易日／最後交易日」是交易日，不算休市 */
export const closedDays = (rows) =>
  Object.fromEntries(
    rows.filter((r) => !/開始交易|最後交易/.test(r.Name)).map((r) => [isoFromRoc(r.Date), r.Name.replace(/。$/, '')]),
  );

const readCache = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {}; // 第一次還沒有快取
  }
};

/** 向證交所抓休市表併進快取（年底會換成下一年度的表，舊日期要留著）。抓不到就丟錯，讓呼叫端決定何時重試。 */
export async function fetchHolidays(file = 'data/holidays.json') {
  const r = await fetch(URL_HOLIDAYS(), { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`休市表讀取失敗 HTTP ${r.status}`);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error('休市表格式不正確');
  const known = { ...readCache(file), ...closedDays(rows) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(known));
  return known;
}

/** 抓一次併進快取；抓不到就沿用快取（沒有休市表時只能以週末判斷）。 */
export async function loadHolidays(file = 'data/holidays.json') {
  try {
    return await fetchHolidays(file);
  } catch {
    return readCache(file);
  }
}

/** 'pre' 盤前、'open' 盤中（09:00–13:30）、'post' 收盤後、'holiday' 休市 */
export function tradingSession(holidays = {}, now = new Date()) {
  const t = taipeiNow(now);
  if (t.weekend || t.date in holidays) return 'holiday';
  return t.minutes < 540 ? 'pre' : t.minutes < 810 ? 'open' : 'post';
}

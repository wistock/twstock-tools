// 自選股看盤：補價（MIS 常在「這一刻沒成交」時回 z='-'）＋每分鐘走勢紀錄。
// 紀錄只在這個程式開著、而且有人在看時累積（證交所沒有提供當日歷史），重新整理或換裝置都還在。
import fs from 'node:fs';
import path from 'node:path';
import { fetchChannels, taipeiNow } from './twse.mjs';

export const WATCH_BATCH = 90;
const BATCH = WATCH_BATCH;
const num = (v) => (v === undefined || v === '-' || v === '' || v === null ? NaN : +v);
const bid0 = (row) => num(String(row.b || '').split('_')[0]);

/**
 * MIS 一列補上價格來源 zs：live＝這一刻有成交、carry＝沿用先前成交價、bid＝今天有成交量但還沒抓到成交價（用最佳買價代替）、none＝還沒有報價。
 * store 是 {代號: {d: 日期, z: 價}}，由呼叫端長期持有。z 補好後一律是字串，下游不必再判斷 '-'。
 */
export function carryQuotes(rows, store) {
  return rows.map((row) => {
    if (!Number.isNaN(num(row.z))) {
      store[row.c] = { d: row.d, z: row.z };
      return { ...row, zs: 'live' };
    }
    const old = store[row.c];
    if (old && old.d === row.d) return { ...row, z: old.z, zs: 'carry' };
    const b = bid0(row);
    if (+row.v > 0 && !Number.isNaN(b)) return { ...row, z: String(b), zs: 'bid' };
    return { ...row, zs: 'none' };
  });
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/**
 * @param options {dir, now, exchangeOf: (代號) => 'tse'|'otc'|null}（知道交易所就只查一個頻道，不知道才上市上櫃都查）
 * @returns {fetch(codes) → {rows, series, at}}
 *   rows：補價後的 MIS 列（含 t00、o00）；series：{代號: [[第幾分鐘(0=09:00), 價], ...]}
 */
export function createWatch({ dir = 'data', now = () => new Date(), exchangeOf = () => null } = {}) {
  const file = path.join(dir, 'watch.json');
  const saved = readJson(file, { day: '', series: {} });
  const store = {};
  let lastWrite = 0;

  function record(rows) {
    const t = taipeiNow(now());
    if (saved.day !== t.date) Object.assign(saved, { day: t.date, series: {} });
    const minute = t.minutes - 540;
    if (minute < 0 || minute > 271 || t.weekend) return;
    for (const r of rows) {
      const price = num(r.z);
      if (Number.isNaN(price) || r.zs === 'bid' || r.d !== t.date.replaceAll('-', '')) continue;
      const list = (saved.series[r.c] ??= []);
      if (list.length && list.at(-1)[0] === minute) list[list.length - 1] = [minute, price];
      else list.push([minute, price]);
    }
    if (Date.now() - lastWrite > 20_000) {
      lastWrite = Date.now();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(saved));
    }
  }

  return {
    async fetch(codes) {
      const clean = [...new Set(codes)].filter((c) => /^\w{3,6}$/.test(c));
      const channels = clean.flatMap((c) => {
        if (c === 't00') return ['tse_t00'];
        if (c === 'o00') return ['otc_o00'];
        const ex = exchangeOf(c);
        return ex ? [`${ex}_${c}`] : [`tse_${c}`, `otc_${c}`];
      });
      // 證交所一次吃不下太多頻道（實測 200 會回空），分批查再合併
      const parts = [];
      for (let i = 0; i < channels.length; i += BATCH) parts.push(channels.slice(i, i + BATCH));
      const rows = carryQuotes((await Promise.all(parts.map(fetchChannels))).flat(), store);
      record(rows);
      return { rows, series: Object.fromEntries(clean.map((c) => [c, saved.series[c] || []])), at: Date.now() };
    },
  };
}

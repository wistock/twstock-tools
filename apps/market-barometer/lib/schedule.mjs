// 盤中 AI 解說的排程與休市表更新。「現在時間」由外部注入，測試可以固定在任何一天任何時刻。
import { taipeiNow, tradingSession } from '@stocktools/kit';

const OPEN_FROM = 545; // 09:05（開盤 5 分鐘後）
const CLOSE_AT = 815; // 13:35（收盤後）
const CLOSE_UNTIL = 900; // 15:00 前補跑收盤後那一次

/**
 * 解說排程：只在交易日（排除週末與證交所休市日）執行。
 * 預設模式：開盤後與收盤後各一次；15／30 分鐘模式：只在 09:05–13:35 之間每隔 N 分鐘；manual 不自動。
 * @returns tick()：每分鐘呼叫一次，有執行回傳 true
 */
export function createExplainSchedule({ now = () => new Date(), holidays = () => ({}), mode = () => 'default', enabled = () => true, run }) {
  const ran = new Set();
  let lastRun = 0;
  return async function tick() {
    const at = now();
    const m = mode();
    if (m === 'manual' || !enabled()) return false;
    const session = tradingSession(holidays(), at);
    if (session === 'holiday' || session === 'pre') return false;
    const t = taipeiNow(at);
    if (m === 'default') {
      const slot = t.minutes >= OPEN_FROM && t.minutes < CLOSE_AT ? 'open' : t.minutes >= CLOSE_AT && t.minutes < CLOSE_UNTIL ? 'close' : null;
      if (!slot || ran.has(`${t.date}:${slot}`)) return false;
      ran.add(`${t.date}:${slot}`);
    } else if (t.minutes < OPEN_FROM || t.minutes > CLOSE_AT || at.getTime() - lastRun < +m * 60_000) {
      return false;
    }
    lastRun = at.getTime();
    await run();
    return true;
  };
}

/**
 * 休市表：每個台北日期成功抓到一次；失敗時每隔 retryMs（預設 1 小時）重試，不會每分鐘狂打。
 * @returns tick()：每分鐘呼叫一次；這次有成功更新回傳 true
 */
export function createHolidayRefresher({ load, onUpdate, now = () => new Date(), retryMs = 3_600_000, log = () => {} }) {
  let okDate = null;
  let failedAt = 0;
  let running = null;
  return function tick() {
    const at = now();
    const today = taipeiNow(at).date;
    if (running) return running;
    if (okDate === today) return Promise.resolve(false);
    if (failedAt && at.getTime() - failedAt < retryMs) return Promise.resolve(false);
    running = (async () => {
      try {
        onUpdate(await load());
        okDate = today;
        failedAt = 0;
        return true;
      } catch (e) {
        failedAt = at.getTime();
        log(`休市表更新失敗，${Math.round(retryMs / 60_000)} 分鐘後重試：${String(e.message || e).slice(0, 100)}`);
        return false;
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

const DATA_READY = '22:40'; // Wistock 收盤後分析約 22:30 更新完成，留 10 分鐘緩衝

/** 從 now 往回（dir=-1）或往後（dir=1）找第一個交易日的 22:40（台北）；找不到回傳 null */
function dataSlot(holidays, now, dir) {
  for (let i = 0; i < 20; i++) {
    const t = taipeiNow(new Date(now.getTime() + dir * i * 86_400_000));
    if (t.weekend || t.date in holidays) continue;
    const slot = new Date(`${t.date}T${DATA_READY}:00+08:00`);
    if (dir < 0 ? slot <= now : slot > now) return slot;
  }
  return null;
}
/** 最近一次「Wistock 應該已有新分析」的時間：最近一個交易日的 22:40 */
export const lastDataSlot = (holidays = {}, now = new Date()) => dataSlot(holidays, now, -1);
/** 下一次自動更新的時間：下一個交易日的 22:40 */
export const nextDataSlot = (holidays = {}, now = new Date()) => dataSlot(holidays, now, 1);

/**
 * Wistock 資料自動更新：已登入、沒有在更新中，且資料比最近一個交易日 22:40 還舊（或根本沒有自己的資料）就更新。
 * 開啟程式時、每天 22:40 後、電腦隔天早上開機時都會補上，不用使用者自己按。
 * 失敗後隔 retryMs 才再試（帳號沒權限時由呼叫端給較長的間隔），不會每分鐘狂打。
 * @returns tick()：每分鐘呼叫一次，這次有開始更新回傳 true（不等更新跑完）
 */
export function createDataRefresher({ now = () => new Date(), holidays = () => ({}), enabled, busy, generated, run, retryMs = () => 30 * 60_000 }) {
  let failedAt = 0;
  return function tick() {
    const at = now();
    if (!enabled() || busy()) return false;
    const g = Date.parse(generated() ?? '');
    const slot = lastDataSlot(holidays(), at);
    if (Number.isFinite(g) && (!slot || g >= slot.getTime())) return false;
    if (failedAt && at.getTime() - failedAt < retryMs()) return false;
    Promise.resolve(run()).then(
      (ok) => (failedAt = ok ? 0 : now().getTime()),
      () => (failedAt = now().getTime()),
    );
    return true;
  };
}

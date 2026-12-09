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

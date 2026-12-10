// 盤中 AI 解說排程與休市表更新：時間注入，固定在指定的台北時刻驗證。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDataRefresher, createExplainSchedule, createHolidayRefresher, lastDataSlot, nextDataSlot } from '../lib/schedule.mjs';

// 2026-12-09 是週三、2026-12-12 是週六
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+08:00`);

function clockAndRuns(opts = {}) {
  let now = at('2026-12-09', '08:00');
  let runs = 0;
  const tick = createExplainSchedule({ now: () => now, run: async () => runs++, ...opts });
  return { set: (d) => (now = d), tick, runs: () => runs };
}

test('預設模式：交易日開盤後與收盤後各一次，盤前與重複時段不跑', async () => {
  const c = clockAndRuns();
  for (const [hhmm, expected] of [['08:59', false], ['09:04', false], ['09:05', true], ['10:00', false], ['13:35', true], ['14:00', false], ['15:30', false]]) {
    c.set(at('2026-12-09', hhmm));
    assert.equal(await c.tick(), expected, hhmm);
  }
  assert.equal(c.runs(), 2);
});

test('國定假日與週末：一次都不叫 AI', async () => {
  const holidays = { '2026-12-10': '測試用休市日' };
  const c = clockAndRuns({ holidays: () => holidays });
  for (const day of ['2026-12-10', '2026-12-12', '2026-12-13']) {
    for (const hhmm of ['09:05', '10:00', '13:35']) {
      c.set(at(day, hhmm));
      assert.equal(await c.tick(), false, `${day} ${hhmm}`);
    }
  }
  assert.equal(c.runs(), 0);
  c.set(at('2026-12-11', '09:10'));
  assert.equal(await c.tick(), true, '休市日隔天照常');
});

test('15 分鐘模式：只在 09:05–13:35 之間，每 15 分鐘最多一次；manual 與沒設 AI 不跑', async () => {
  let mode = '15';
  let llm = true;
  const c = clockAndRuns({ mode: () => mode, enabled: () => llm });
  const ran = [];
  for (let m = 8 * 60 + 50; m <= 14 * 60; m += 5) {
    const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    c.set(at('2026-12-09', hhmm));
    if (await c.tick()) ran.push(hhmm);
  }
  assert.deepEqual(ran.slice(0, 3), ['09:05', '09:20', '09:35']);
  assert.equal(ran.at(-1), '13:35');
  mode = 'manual';
  c.set(at('2026-12-10', '10:00'));
  assert.equal(await c.tick(), false);
  mode = '15';
  llm = false;
  assert.equal(await c.tick(), false);
});

test('休市表：每天成功抓一次；失敗每小時重試，不會每分鐘打', async () => {
  let now = at('2026-12-09', '00:10');
  let calls = 0;
  let fail = false;
  let current = null;
  const logs = [];
  const tick = createHolidayRefresher({
    now: () => now,
    load: async () => {
      calls++;
      if (fail) throw new Error('連不上');
      return { day: now.toISOString() };
    },
    onUpdate: (h) => (current = h),
    log: (m) => logs.push(m),
  });
  assert.equal(await tick(), true);
  assert.equal(calls, 1);
  now = at('2026-12-09', '15:00');
  assert.equal(await tick(), false, '同一天不重抓');
  assert.equal(calls, 1);
  // 隔天：失敗後一小時內不重試，滿一小時再試，成功後當天不再抓
  fail = true;
  now = at('2026-12-10', '00:01');
  assert.equal(await tick(), false);
  assert.equal(calls, 2);
  assert.match(logs[0], /60 分鐘後重試：連不上/);
  now = at('2026-12-10', '00:30');
  await tick();
  assert.equal(calls, 2, '一小時內不重試');
  fail = false;
  now = at('2026-12-10', '01:02');
  assert.equal(await tick(), true);
  assert.equal(calls, 3);
  assert.equal(current.day, now.toISOString());
  now = at('2026-12-10', '05:00');
  await tick();
  assert.equal(calls, 3);
});

// ── Wistock 資料自動更新 ──
function refresher(opts = {}) {
  const st = { now: at('2026-12-10', '08:00'), generated: null, runs: 0, ok: true, logged: true, busy: false };
  const tick = createDataRefresher({
    now: () => st.now,
    enabled: () => st.logged,
    busy: () => st.busy,
    generated: () => st.generated,
    run: async () => { st.runs++; return st.ok; },
    ...opts,
  });
  return { st, tick };
}
const flush = () => new Promise((r) => setImmediate(r));

test('資料時間點：最近／下一個交易日 22:40，跳過週末與休市日', () => {
  assert.equal(lastDataSlot({}, at('2026-12-10', '08:00')).toISOString(), at('2026-12-09', '22:40').toISOString());
  assert.equal(lastDataSlot({}, at('2026-12-10', '22:40')).toISOString(), at('2026-12-10', '22:40').toISOString());
  assert.equal(lastDataSlot({}, at('2026-12-14', '08:00')).toISOString(), at('2026-12-11', '22:40').toISOString(), '週一早上看的是週五的資料');
  assert.equal(lastDataSlot({ '2026-12-11': '休' }, at('2026-12-14', '08:00')).toISOString(), at('2026-12-10', '22:40').toISOString());
  assert.equal(nextDataSlot({}, at('2026-12-11', '23:00')).toISOString(), at('2026-12-14', '22:40').toISOString());
  assert.equal(nextDataSlot({}, at('2026-12-10', '10:00')).toISOString(), at('2026-12-10', '22:40').toISOString());
});

test('自動更新：已登入但只有範例資料（第一次開）→ 立刻更新，不用使用者按', async () => {
  const { st, tick } = refresher();
  assert.equal(tick(), true);
  await flush();
  assert.equal(st.runs, 1);
});

test('自動更新：資料已是最新就不跑；過了交易日 22:40 才再跑一次', async () => {
  const { st, tick } = refresher();
  st.generated = at('2026-12-09', '22:45').toISOString();
  for (const hhmm of ['08:00', '13:30', '22:39']) { st.now = at('2026-12-10', hhmm); assert.equal(tick(), false, hhmm); }
  st.now = at('2026-12-10', '22:40');
  assert.equal(tick(), true);
  await flush();
  st.generated = at('2026-12-10', '22:41').toISOString();
  st.now = at('2026-12-10', '22:42');
  assert.equal(tick(), false, '更新完就不再跑');
  st.generated = at('2026-12-11', '22:45').toISOString();
  for (const day of ['2026-12-12', '2026-12-13']) { st.now = at(day, '23:00'); assert.equal(tick(), false, `${day} 週末沒有新資料`); }
  assert.equal(st.runs, 1);
});

test('自動更新：隔天早上才開電腦 → 補跑前一晚該有的更新', async () => {
  const { st, tick } = refresher();
  st.generated = at('2026-12-09', '18:00').toISOString();
  st.now = at('2026-12-10', '07:30');
  assert.equal(tick(), true);
});

test('自動更新：沒登入、更新中都不跑；失敗後隔一段時間才重試', async () => {
  const { st, tick } = refresher({ retryMs: () => 30 * 60_000 });
  st.logged = false;
  assert.equal(tick(), false, '沒登入');
  st.logged = true; st.busy = true;
  assert.equal(tick(), false, '已在更新中');
  st.busy = false; st.ok = false;
  assert.equal(tick(), true);
  await flush();
  st.now = at('2026-12-10', '08:29');
  assert.equal(tick(), false, '失敗後 30 分鐘內不重試');
  st.now = at('2026-12-10', '08:31');
  st.ok = true;
  assert.equal(tick(), true, '30 分鐘後重試');
  await flush();
  assert.equal(st.runs, 2);
});

test('自動更新：run 拋錯也算失敗，不會讓排程停掉', async () => {
  const { st, tick } = refresher({ run: async () => { st.runs++; throw new Error('x'); } });
  assert.equal(tick(), true);
  await flush();
  st.now = at('2026-12-10', '08:10');
  assert.equal(tick(), false);
});

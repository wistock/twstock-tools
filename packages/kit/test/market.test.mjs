import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { buildView, snapshot } from '../src/market-view.mjs';
import { createMarket, parseQuote } from '../src/market.mjs';
import { closedDays, tradingSession } from '../src/session.mjs';
import { listen } from '../src/testing.mjs';

const at = (hhmm) => new Date(`2026-12-09T${hhmm}:00+08:00`);

test('交易時段與休市日', () => {
  const holidays = closedDays([
    { Date: '1160101', Name: '中華民國開國紀念日' },
    { Date: '1160104', Name: '國曆新年開始交易日' },
    { Date: '1160202', Name: '市場無交易，僅辦理結算交割作業。' },
  ]);
  assert.deepEqual(Object.keys(holidays), ['2027-01-01', '2027-02-02']);
  assert.equal(tradingSession({}, at('08:59')), 'pre');
  assert.equal(tradingSession({}, at('09:00')), 'open');
  assert.equal(tradingSession({}, at('13:30')), 'post');
  assert.equal(tradingSession({ '2026-12-09': 'x' }, at('10:00')), 'holiday');
});

test('這一刻沒成交時沿用上一次價格', () => {
  const first = parseQuote({ c: '2330', d: '20261209', z: '100', v: '5', y: '99' });
  assert.equal(parseQuote({ c: '2330', d: '20261209', z: '-', v: '6', y: '99' }, first).price, 100);
  assert.equal(parseQuote({ c: '1', d: '20261209', z: '-', v: '0', y: '9', b: '9.5_' }).price, null);
  // 實盤有些列沒有日期欄
  assert.equal(parseQuote({ c: '1', z: '-', y: '9' }).price, null);
});

function sample() {
  const codes = [];
  const quotes = {};
  const stocks = {};
  for (let i = 0; i < 36; i++) {
    const code = String(1100 + i);
    codes.push(code);
    stocks[code] = { ind: String(21 + Math.floor(i / 6)) };
    quotes[code] = { price: 100 + (Math.floor(i / 6) - 2), yclose: 100, volume: 10, limitUp: 103, limitDown: 98 };
  }
  const index = { tse_t00: { price: 101, yclose: 100, high: 102, low: 99 }, otc_o00: { price: 99, yclose: 100 } };
  const curves = { '2026-12-08': { 60: 180 } };
  return snapshot({ day: '2026-12-09', at: at('10:00').getTime(), startedAt: 0, scope: 'all', codes, stocks, quotes, index, minute: 60, curves });
}

test('家數、漲跌停、族群、量能與白話說明', () => {
  const v = buildView(sample(), [{ minute: 59, tse: 0.5, otc: -1, up: 1, down: 1 }, { minute: 60, tse: 1, otc: -1, up: 18, down: 12 }], { now: at('10:00') });
  assert.equal(v.live, true);
  assert.deepEqual([v.breadth.up, v.breadth.flat, v.breadth.down, v.breadth.limit_up, v.breadth.limit_down], [18, 6, 12, 6, 6]);
  assert.equal(v.indices[0].pct_display, '+1.00%');
  assert.equal(v.volume.ratio, 2);
  assert.equal(v.sectors.strong.length, 3);
  assert.match(v.trend.note, /櫃買比加權弱/);
});

test('停止更新要大聲標示；畫面讀的欄位後端都有給', () => {
  const v = buildView(sample(), [], { now: at('10:10') });
  assert.equal(v.stale, true);
  const js = fs.readFileSync(path.join(import.meta.dirname, '../web/market.js'), 'utf8');
  for (const [prefix, obj] of [['m', v], ['b', v.breadth], ['vo', v.volume], ['sc', v.sectors], ['ix', v.indices[0]], ['tr', v.trend]]) {
    for (const [, field] of js.matchAll(new RegExp(`\\b${prefix}\\.([a-z_]+)`, 'g'))) {
      if (prefix === 'm' && (field === 'scope' || field === 'warning')) continue;
      assert.ok(field in obj, `${prefix}.${field}`);
    }
  }
});

// 時間固定在交易日（2026-12-09 週三）的盤中與收盤後，不再依賴「跑測試的當下剛好是台北盤中」
for (const [hhmm, session] of [['10:00', 'open'], ['14:00', 'post']]) {
  test(`只查自選股時（${hhmm} ${session}）：只打自選股與指數、不做族群；收盤後補一輪就停`, async () => {
    const asked = [];
    const twse = http.createServer((q, s) => {
      const channels = new URL(q.url, 'http://x').searchParams.get('ex_ch').split('|');
      asked.push(channels);
      s.end(JSON.stringify({ msgArray: [{ c: 't00', d: '20261209', z: '101', y: '100' }, { c: '2330', d: '20261209', z: '10', y: '9', v: '1' }] }));
    });
    process.env.TWSE_URL = `http://127.0.0.1:${await listen(twse)}/x`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-'));
    const market = createMarket({ dir, watchlist: () => ['2330'], fullMarket: () => false, gap: 20, now: () => at(hhmm) });
    const first = market.view();
    assert.equal(first.scope, 'watchlist');
    assert.equal(first.session, session);
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(asked.length >= 1, '應該有向證交所查詢');
    assert.deepEqual([...new Set(asked.flat())].sort(), ['otc_2330.tw', 'otc_o00.tw', 'tse_2330.tw', 'tse_t00.tw']);
    const v = market.view();
    assert.equal(v.indices[0].pct_display, '+1.00%', '查到的資料要進畫面');
    if (session === 'post') {
      const n = asked.length;
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(asked.length, n, '收盤後補完一輪就不再查');
    }
    market.stop();
    twse.close();
    delete process.env.TWSE_URL;
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('休市日：不向證交所查詢', async () => {
  let hits = 0;
  const twse = http.createServer((q, s) => (hits++, s.end('{"msgArray":[]}')));
  process.env.TWSE_URL = `http://127.0.0.1:${await listen(twse)}/x`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-'));
  const market = createMarket({ dir, watchlist: () => ['2330'], fullMarket: () => false, gap: 20, now: () => at('10:00'), holidays: () => ({ '2026-12-09': '測試休市' }) });
  assert.equal(market.view().session, 'holiday');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hits, 0);
  market.stop();
  twse.close();
  delete process.env.TWSE_URL;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enabled=false：盤中也完全不向證交所查詢；改成 true 才開始查、再改回 false 下一輪就停', async () => {
  let hits = 0;
  const twse = http.createServer((q, s) => (hits++, s.end('{"msgArray":[]}')));
  process.env.TWSE_URL = `http://127.0.0.1:${await listen(twse)}/x`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-'));
  let on = false;
  const market = createMarket({ dir, watchlist: () => ['2330'], fullMarket: () => false, enabled: () => on, gap: 20, now: () => at('10:00') });
  assert.equal(market.view().session, 'open');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hits, 0, '關閉時不得查詢');
  on = true;
  market.view();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(hits > 0, '開啟後要查詢');
  on = false;
  await new Promise((r) => setTimeout(r, 100));
  const n = hits;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hits, n, '關閉後不再查詢（不必等 stop()）');
  market.stop();
  twse.close();
  delete process.env.TWSE_URL;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('休市表：抓到就併進快取；抓不到 fetchHolidays 丟錯、loadHolidays 沿用快取', async () => {
  const { fetchHolidays, loadHolidays } = await import('../src/session.mjs');
  let status = 200;
  const twse = http.createServer((q, s) => {
    s.statusCode = status;
    s.end(status === 200 ? JSON.stringify([{ Date: '1160101', Name: '開國紀念日' }]) : 'oops');
  });
  process.env.HOLIDAY_URL = `http://127.0.0.1:${await listen(twse)}/h`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hol-'));
  const file = path.join(dir, 'holidays.json');
  fs.writeFileSync(file, JSON.stringify({ '2026-01-01': '舊的' }));
  assert.deepEqual(await fetchHolidays(file), { '2026-01-01': '舊的', '2027-01-01': '開國紀念日' });
  status = 500;
  await assert.rejects(fetchHolidays(file), /HTTP 500/);
  assert.deepEqual(await loadHolidays(file), { '2026-01-01': '舊的', '2027-01-01': '開國紀念日' });
  twse.close();
  delete process.env.HOLIDAY_URL;
  fs.rmSync(dir, { recursive: true, force: true });
});

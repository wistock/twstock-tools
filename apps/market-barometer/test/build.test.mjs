// 產生 today.json 的計分：缺健檢面向要明確失敗並警告，不能用 0 分或中性分冒充；驗證不能讓缺漏過關。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMcp } from '@stocktools/kit/testing';
import { connect } from '@stocktools/kit';
import { buildToday, facetScores, parse } from '../lib/build.mjs';
import { validate } from '../lib/validate.mjs';

const full = (stock) => ({
  股票: stock,
  健檢日期: '2026/12/4',
  總分: '17/30',
  面向: [{ 面向: '籌碼面', 分數: '6/10' }, { 面向: '技術面', 分數: '2/10' }, { 面向: '基本面', 分數: '9/10' }],
});
const without = (stock, facet) => ({ ...full(stock), 面向: full(stock).面向.filter((x) => x.面向 !== facet) });

test('facetScores：讀得到才回分數；缺面向、格式不對、超過 10 都丟錯（0 分是真的 0 分）', () => {
  assert.deepEqual(facetScores('台積電', full('台積電')), { chip: 6, tech: 2, fund: 9 });
  const zero = { 面向: [{ 面向: '籌碼面', 分數: '0/10' }, { 面向: '技術面', 分數: '0/10' }, { 面向: '基本面', 分數: '10/10' }] };
  assert.deepEqual(facetScores('x', zero), { chip: 0, tech: 0, fund: 10 });
  assert.throws(() => facetScores('台積電', without('台積電', '技術面')), /台積電 的健檢缺少「技術面」分數/);
  assert.throws(() => facetScores('x', { 面向: [...zero.面向.slice(0, 2), { 面向: '基本面', 分數: '—' }] }), /缺少「基本面」分數（收到 —）/);
  assert.throws(() => facetScores('x', { 面向: [...zero.面向.slice(0, 2), { 面向: '基本面', 分數: '12/10' }] }), /基本面/);
  assert.throws(() => parse('x', '1', {}, {}, {}, {}), /籌碼面/);
});

test('buildToday：缺面向的股票進失敗清單並警告，其他照常；不會有 0 分冒充', async () => {
  const mock = await mockMcp({
    list_watchlist: () => ({ 自選股: [{ 股號: '2330', 股名: '台積電' }, { 股號: '2454', 股名: '聯發科' }] }),
    stock_health: (a) => (a.stock === '聯發科' ? without(a.stock, '技術面') : full(a.stock)),
    stock_angle: () => ({}),
    list_strategies: () => ({ result: [] }),
    run_strategy: () => ({ 清單: [] }),
  });
  const c = await connect({ url: mock.url, appName: 'test' });
  const out = await buildToday(c);
  assert.deepEqual(out.stocks.map((s) => s.code), ['2330']);
  assert.ok(out.warnings.some((w) => /聯發科 沒有完整健檢資料，未列入（聯發科 的健檢缺少「技術面」分數/.test(w)), out.warnings.join('\n'));
  assert.deepEqual(validate(out), []);
  await c.close();
  mock.close();
});

test('buildToday：全部都缺面向就失敗，不產生假資料', async () => {
  const mock = await mockMcp({
    list_watchlist: () => ({ 自選股: [{ 股號: '2330', 股名: '台積電' }] }),
    stock_health: (a) => without(a.stock, '籌碼面'),
    stock_angle: () => ({}),
  });
  const c = await connect({ url: mock.url, appName: 'test' });
  await assert.rejects(buildToday(c), /取不到任何個股健檢資料：台積電 的健檢缺少「籌碼面」分數/);
  await c.close();
  mock.close();
});

test('智能選股：候選股讀不到完整健檢就不列入並警告，不用中性分混入', async () => {
  const strategies = [['RevYoYContGrow', '月營收高成長'], ['MajorHoldContBuy', '大戶連買股']];
  const mock = await mockMcp({
    list_watchlist: () => ({ 自選股: [{ 股號: '2330', 股名: '台積電' }] }),
    stock_health: (a) => (a.stock === '台光電' ? without(a.stock, '基本面') : full(a.stock)),
    stock_angle: () => ({}),
    list_strategies: () => ({ result: strategies.map(([k, n]) => ({ 策略: n, trick_key: k, 說明: n })) }),
    run_strategy: (a) => ({
      清單: strategies.some((x) => x[0] === a.trick_key) ? [{ 股號: '2383', 股名: '台光電', 收盤價: '1500元' }, { 股號: '3037', 股名: '欣興', 收盤價: '200元' }] : [],
    }),
  });
  const c = await connect({ url: mock.url, appName: 'test' });
  const out = await buildToday(c);
  assert.deepEqual(out.picks.map((p) => p.code), ['3037']);
  assert.equal(out.picks[0].health.fund, 9);
  assert.ok(out.warnings.some((w) => /1 檔候選股讀不到完整健檢，未列入（台光電：台光電 的健檢缺少「基本面」分數/.test(w)), out.warnings.join('\n'));
  assert.deepEqual(validate(out), []);
  await c.close();
  mock.close();
});

test('validate：分數缺漏、null、字串都不能當 0 通過', () => {
  const sample = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../data/today.sample.json'), 'utf8'));
  assert.deepEqual(validate(sample), []);
  const stock = { code: '1111', ai: 'x', chip: 5, tech: 5, fund: 5, opp: 50, risk: 50 };
  const base = { market: { ai: 'x' }, stocks: [stock] };
  assert.deepEqual(validate(base), []);
  for (const bad of [undefined, null, '', '5', Number.NaN, -1, 11]) {
    const errs = validate({ ...base, stocks: [{ ...stock, tech: bad }] });
    assert.ok(errs.some((e) => /1111\.tech/.test(e)), `tech=${String(bad)} 應該被擋`);
  }
  const pick = { code: '2383', ai: 'x', why: [{}], score: 70, health: { chip: 5, tech: null, fund: 5 } };
  assert.ok(validate({ ...base, picks: [pick] }).some((e) => /2383\.health\.tech/.test(e)));
  assert.ok(validate({ ...base, picks: [{ ...pick, health: null, score: null }] }).some((e) => /2383\.score/.test(e)));
});

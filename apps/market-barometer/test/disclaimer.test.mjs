// 免責說明：設定精靈第一步要使用者同意；沒有終端機時只顯示、視為同意（下載即同意）
import test from 'node:test';
import assert from 'node:assert/strict';
import { askDisclaimer, DISCLAIMER_LINES, DISCLAIMER_VERSION } from '../lib/disclaimer.mjs';

const run = async (answer, interactive = true) => {
  const out = [];
  const asked = [];
  const cfg = {};
  const ok = await askDisclaimer(cfg, {
    interactive,
    log: (s) => out.push(s),
    ask: async (q, d) => (asked.push(q), answer === '' ? d : answer),
    now: () => new Date('2026-12-10T00:00:00Z'),
  });
  return { ok, cfg, text: out.join('\n'), asked };
};

test('說明要講清楚：範例、非官方正式產品、不背書不負責、非投資建議、其他資料來源自行評估', async () => {
  const { text } = await run('y');
  for (const s of ['範例', '不是 Wistock 推出的正式產品', '不對它背書', '不負使用上的任何責任', '不構成投資建議', '自行評估風險', 'DISCLAIMER.md']) assert.ok(text.includes(s), s);
  assert.equal(DISCLAIMER_LINES.length, 4);
});

test('直接 Enter 或 y：同意並記下版本與時間', async () => {
  for (const a of ['', 'y', 'Y']) {
    const r = await run(a);
    assert.equal(r.ok, true, a);
    assert.deepEqual(r.cfg.disclaimer, { version: DISCLAIMER_VERSION, acceptedAt: '2026-12-10T00:00:00.000Z' });
  }
});

test('回答 n：不同意，不寫入同意紀錄', async () => {
  const r = await run('n');
  assert.equal(r.ok, false);
  assert.equal(r.cfg.disclaimer, undefined);
});

test('沒有終端機（Docker 等）：照樣顯示說明、不詢問、視為同意', async () => {
  const r = await run('n', false);
  assert.equal(r.ok, true);
  assert.equal(r.asked.length, 0);
  assert.ok(r.text.includes('不構成投資建議'));
});

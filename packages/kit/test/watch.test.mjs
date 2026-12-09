import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { carryQuotes, createWatch } from '../src/watch.mjs';
import { listen } from '../src/testing.mjs';

const row = (o) => ({ c: '2330', d: '20261209', y: '2130', v: '100', b: '2115_2110_', ...o });

test('這一刻沒成交（z=-）：沿用先前成交價；沒有先前價但有成交量就用最佳買價；都沒有就標 none', () => {
  const store = {};
  assert.equal(carryQuotes([row({ z: '2120' })], store)[0].zs, 'live');
  const carried = carryQuotes([row({ z: '-' })], store)[0];
  assert.deepEqual([carried.z, carried.zs], ['2120', 'carry']);
  const bid = carryQuotes([row({ c: '1101', z: '-' })], store)[0];
  assert.deepEqual([bid.z, bid.zs], ['2115', 'bid']);
  assert.equal(carryQuotes([row({ c: '9999', z: '-', v: '0' })], store)[0].zs, 'none');
});

test('跨日不沿用昨天的價格', () => {
  const store = { 2330: { d: '20261208', z: '2000' } };
  assert.equal(carryQuotes([row({ z: '-', v: '0' })], store)[0].zs, 'none');
});

test('走勢紀錄：同一分鐘只留最後一筆，不合法的代號被濾掉', async () => {
  const rows = [[{ c: '2330', d: '20261209', z: '2120', y: '2130', v: '5', t: '10:30:00' }], [{ c: '2330', d: '20261209', z: '2122', y: '2130', v: '6', t: '10:30:20' }]];
  let n = 0;
  const server = http.createServer((req, res) => res.end(JSON.stringify({ msgArray: rows[Math.min(n++, 1)] })));
  const port = await listen(server);
  process.env.TWSE_URL = `http://127.0.0.1:${port}/x`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  const now = () => new Date('2026-12-09T10:30:30+08:00');
  const w = createWatch({ dir, now });
  await w.fetch(['2330']);
  const r = await w.fetch(['2330', '不合法!']);
  assert.deepEqual(r.series['2330'], [[90, 2122]]);
  assert.equal(Object.keys(r.series).length, 1);
  server.close();
  delete process.env.TWSE_URL;
});

test('檔數很多：分批查（每批不超過上限），知道交易所就只查一個頻道', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    const ex = new URL(req.url, 'http://x').searchParams.get('ex_ch').split('|');
    seen.push(ex);
    res.end(JSON.stringify({ msgArray: ex.map((c) => ({ c: c.split('.')[0].split('_')[1], d: '20261209', z: '10', y: '9', v: '1' })) }));
  });
  const port = await listen(server);
  process.env.TWSE_URL = `http://127.0.0.1:${port}/x`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  const codes = Array.from({ length: 200 }, (_, i) => String(1000 + i));
  const w = createWatch({ dir, now: () => new Date('2026-12-09T10:30:30+08:00'), exchangeOf: (c) => (+c % 2 ? 'otc' : 'tse') });
  const r = await w.fetch(codes);
  assert.equal(r.rows.length, 200);
  assert.ok(seen.length >= 3 && seen.every((b) => b.length <= 90));
  assert.ok(seen.flat().every((c) => /^(tse|otc)_\d+\.tw$/.test(c)));
  assert.equal(seen.flat().length, 200);
  server.close();
  delete process.env.TWSE_URL;
});

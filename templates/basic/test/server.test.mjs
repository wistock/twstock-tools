import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mockMcp, freePort, approveLogin } from '@stocktools/kit/testing';
import { ACCESS_GUIDE } from '@stocktools/kit';

const procs = [];
async function start(env) {
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
  const server = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.mjs')], {
    env: { ...process.env, PORT: String(port), STOCKTOOLS_HOME: home, ...env },
    stdio: 'ignore',
  });
  procs.push({ server, home });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/status`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return base;
}

test('健檢 API 走得通；同時多個請求共用同一條連線', async () => {
  const mock = await mockMcp({ stock_health: (a) => ({ 股票: a.stock }) });
  const base = await start({ WISTOCK_MCP_URL: mock.url });
  const url = `${base}/api/health?stock=2330`;
  const many = await Promise.all(Array.from({ length: 5 }, () => fetch(url).then((r) => r.json())));
  for (const r of many) assert.deepEqual(r, { 股票: '2330' });
  assert.equal(mock.connects(), 1);
  mock.close();
});

test('沒權限分兩種：級別不足與完全沒開通，回不同的引導（含步驟與官方 LINE）', async () => {
  for (const [error, title] of [
    ['plan_required：此工具不在您目前的 MCP 級別內', /級別不含「個股健檢」/],
    ['mcp_not_enabled：需要取得額外權限才能使用', new RegExp(ACCESS_GUIDE.title)],
  ]) {
    const mock = await mockMcp({
      stock_health: () => {
        throw new Error(error);
      },
    });
    const base = await start({ WISTOCK_MCP_URL: mock.url });
    const r = await fetch(`${base}/api/health?stock=2330`);
    assert.equal(r.status, 403);
    const j = await r.json();
    assert.equal(j.needAccess, true);
    assert.match(j.guide.title, title);
    assert.equal(j.guide.steps.length, 3);
    assert.ok(j.guide.steps.every((x) => !x.includes('設定頁')), '範本沒有設定頁，引導不能叫使用者去設定頁');
    assert.equal(j.guide.url, ACCESS_GUIDE.url);
    mock.close();
  }
  const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /showGuide\(err\.guide\)/, '畫面要把引導顯示出來');
});

test('登入去重：授權進行中再按登入，回同一個授權網址、不重新註冊；授權完成後狀態變已登入', async () => {
  const mock = await mockMcp({ stock_health: (a) => ({ 股票: a.stock }) }, { oauth: true });
  const base = await start({ WISTOCK_MCP_URL: mock.url });
  const post = () => fetch(`${base}/api/login`, { method: 'POST' }).then((r) => r.json());
  const [a, b] = await Promise.all([post(), post()]);
  assert.match(a.url, /\/authorize\?/);
  assert.equal(b.url, a.url);
  assert.equal((await post()).url, a.url);
  assert.equal(mock.registrations.length, 1);
  assert.equal((await fetch(`${base}/api/status`).then((r) => r.json())).loginPending, true);
  await approveLogin(a.url);
  let s;
  for (let i = 0; i < 50 && !s?.login; i++) {
    s = await fetch(`${base}/api/status`).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(s.login, true);
  assert.deepEqual(await fetch(`${base}/api/health?stock=2330`).then((r) => r.json()), { 股票: '2330' });
  mock.close();
});

test.after(async () => {
  await Promise.all(procs.map(({ server }) => (server.exitCode !== null ? null : new Promise((r) => server.on('exit', r).kill()))));
  for (const { home } of procs) fs.rmSync(home, { recursive: true, force: true });
});

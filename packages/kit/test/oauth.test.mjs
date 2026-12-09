// OAuth 登入流程（需要登入的假 Wistock）：同一台電腦的不同工具共用授權，換工具登入不得清掉 token。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-oauth-'));
process.env.STOCKTOOLS_HOME = HOME;
const kit = await import('../src/index.mjs');
const { mockMcp, approveLogin } = await import('../src/testing.mjs');

const tools = { ping: () => 'pong' };
const oauthFile = () => path.join(HOME, `oauth-${new URL(kit.MCP_URL).hostname}.json`);
const saved = () => JSON.parse(fs.readFileSync(oauthFile(), 'utf8'));

test('換不同工具登入：只註冊一次、名稱固定，先前的 token 不被清掉', async () => {
  const wistock = await mockMcp(tools, { oauth: true });
  const opened = [];
  const open = (u) => (opened.push(u), approveLogin(u));
  await kit.login({ url: wistock.url, appName: '工具甲', log: () => {}, open });
  assert.equal(opened.length, 1, '第一次登入要開授權頁');
  assert.equal(wistock.registrations.length, 1);
  assert.equal(wistock.registrations[0].client_name, kit.CLIENT_NAME);
  assert.equal(saved().tokens.access_token, 'mock-access');

  await kit.login({ url: wistock.url, appName: '工具乙', log: () => {}, open });
  assert.equal(opened.length, 1, '已有授權時換工具登入不應再開授權頁');
  assert.equal(wistock.registrations.length, 1, '換工具不應重新註冊 client');
  assert.equal(saved().tokens.access_token, 'mock-access', 'token 不得被清掉');
  assert.equal(saved().client.client_id, 'mock-client-1');

  const c = await kit.connect({ url: wistock.url, appName: '工具丙' });
  assert.equal(await kit.call(c, 'ping'), 'pong');
  await c.close();
  wistock.close();
});

test('舊版用工具名稱註冊的 client：換工具登入同樣保留 token', async () => {
  const wistock = await mockMcp(tools, { oauth: true });
  kit.logout();
  // 先正常登入一次拿到 client 與回呼網址，再把名稱改成舊版格式
  await kit.login({ url: wistock.url, appName: '工具甲', log: () => {}, open: approveLogin });
  const s = saved();
  fs.writeFileSync(oauthFile(), JSON.stringify({ ...s, client: { ...s.client, client_name: 'Market Barometer (self-hosted)' } }));
  let reopened = 0;
  await kit.login({ url: wistock.url, appName: '另一個工具', log: () => {}, open: (u) => (reopened++, approveLogin(u)) });
  assert.equal(reopened, 0, '不應再開授權頁');
  assert.equal(saved().tokens.access_token, 'mock-access');
  wistock.close();
});

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

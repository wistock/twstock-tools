import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
process.env.STOCKTOOLS_HOME = HOME;
const kit = await import('../src/index.mjs');
const { mockMcp, listen } = await import('../src/testing.mjs');

test('呼叫工具：正常回傳、錯誤要拋例外、級別不足要認得出來', async () => {
  const m = await mockMcp({
    list_watchlist: () => ({ 自選股: [{ 股號: '2330', 股名: '台積電' }] }),
    stock_health: () => {
      throw new Error('plan_required：此工具不在您目前的 MCP 級別內');
    },
  });
  const c = await kit.connect({ url: m.url });
  assert.deepEqual(await kit.watchlist(c), [{ code: '2330', name: '台積電', group: '' }]);
  await assert.rejects(kit.call(c, 'stock_health', { stock: 'x' }), (e) => e.needAccess && e.tool === 'stock_health');
  await c.close();
  m.close();
});

test('LLM 工具迴圈不會把寫入類工具交給模型', async () => {
  const m = await mockMcp({ list_watchlist: () => '台積電', add_to_watchlist: () => 'x' });
  let offered = [];
  let step = 0;
  const llm = http.createServer((q, s) => {
    let b = '';
    q.on('data', (d) => (b += d));
    q.on('end', () => {
      const j = JSON.parse(b);
      offered = j.tools.map((t) => t.function.name);
      const toolCall = { id: '1', type: 'function', function: { name: 'list_watchlist', arguments: '{}' } };
      const message =
        step++ === 0
          ? { role: 'assistant', content: null, tool_calls: [toolCall] }
          : { role: 'assistant', content: `結果：${j.messages.at(-1).content}` };
      s.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  const port = await listen(llm);
  const c = await kit.connect({ url: m.url });
  const out = await kit.agent({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm' }, c, '測試');
  assert.match(out, /台積電/);
  assert.deepEqual(offered, ['list_watchlist']);
  await c.close();
  m.close();
  llm.close();
});

test('同時換新 token 只打一次 /token（refresh token 會輪替）', async () => {
  const old = { access_token: 'a1', refresh_token: 'r1', token_type: 'Bearer' };
  fs.writeFileSync(path.join(HOME, `oauth-${new URL(kit.MCP_URL).hostname}.json`), JSON.stringify({ tokens: old }));
  let hits = 0;
  const server = http.createServer((q, s) => {
    hits++;
    setTimeout(() => {
      s.setHeader('content-type', 'application/json');
      s.end(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', token_type: 'Bearer' }));
    }, 150);
  });
  const url = `http://127.0.0.1:${await listen(server)}/token`;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'r1' });
  const go = () => kit.guardedFetch(url, { method: 'POST', body }).then((r) => r.json());
  const results = await Promise.all([go(), go(), go()]);
  assert.equal(hits, 1);
  assert.ok(results.every((t) => t.refresh_token === 'r2'));
  server.close();
});

test('網頁伺服器：跨站 POST 被擋、陌生 Host 要金鑰、未列的檔案不給', async () => {
  const app = kit.createApp({ token: 'abc123', routes: { 'POST /api/x': () => ({ ok: true }) } });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  const post = (headers) => fetch(`${base}/api/x`, { method: 'POST', headers }).then((r) => r.status);
  assert.equal(await post({}), 200);
  assert.equal(await post({ origin: base }), 200);
  assert.equal(await post({ origin: 'https://evil.example' }), 403);
  assert.equal(await post({ origin: 'null' }), 403);
  assert.equal((await fetch(`${base}/data/config.json`)).status, 404);
  const status = await new Promise((r) =>
    http.get({ host: '127.0.0.1', port, path: '/', headers: { host: 'evil.example' } }, (res) => r(res.statusCode)),
  );
  assert.equal(status, 401);
  app.close();
});

test('沒設定 AI 就不會自己跑任何指令', async () => {
  assert.equal(kit.loadLLM(path.join(HOME, 'nope.json')), null);
  await assert.rejects(kit.ask(null, 'hi'), /尚未設定 AI/);
});

test('完全沒開通也認得出來；官方入口固定', () => {
  assert.ok(kit.needsAccess('Error executing tool x: mcp_not_enabled：需要取得額外權限'));
  assert.ok(!kit.needsAccess('daily_quota'));
  assert.match(kit.ACCESS_GUIDE.url, /line\.me.*wistock/);
  assert.match(kit.accessGuide({ code: 'plan_required', tool: 'list_watchlist' }).title, /可以用 MCP.*自選股/);
  assert.equal(kit.accessGuide({ code: 'mcp_not_enabled' }), kit.ACCESS_GUIDE);
  assert.equal(kit.accessGuide(null), null);
  // 級別不足的第二步：預設請使用者截圖（範本沒有設定頁），工具可換成自己的說法
  assert.equal(kit.accessGuide({ code: 'plan_required', tool: 'run_strategy' }).steps[1], kit.DEFAULT_CHECK_STEP);
  assert.doesNotMatch(kit.DEFAULT_CHECK_STEP, /設定頁/);
  assert.equal(kit.accessGuide({ code: 'plan_required', tool: 'run_strategy' }, { checkStep: '自訂' }).steps[1], '自訂');
});

test('換 logo：只收點陣圖、可還原', () => {
  const dir = fs.mkdtempSync(path.join(HOME, 'logo-'));
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');
  assert.throws(() => kit.saveLogo(Buffer.from('<svg onload=x>').toString('base64'), dir), /只接受/);
  kit.saveLogo(`data:image/png;base64,${png}`, dir);
  assert.equal(kit.currentLogo('d.svg', dir).type, 'image/png');
  kit.resetLogo(dir);
  assert.equal(kit.currentLogo('d.svg', dir).custom, false);
});

test('別的工具在查證交所才警示，自己的不算、停了就不算', () => {
  const dir = path.join(HOME, 'mis');
  kit.misBeat(100);
  assert.deepEqual(kit.misOthers(), []);
  const now = Date.now() / 1000;
  // 檔名的行程編號要是活著的行程（用測試自己的；Windows 沒有 1 號行程），id 不同所以仍算「別的工具」
  fs.writeFileSync(path.join(dir, `a-${process.pid}.json`), JSON.stringify({ id: '/x', tool: '盤中大漲大跌警示', at: now, heavy: true }));
  fs.writeFileSync(path.join(dir, `b-${process.pid}.json`), JSON.stringify({ id: '/y', tool: '停了', at: now - 200 }));
  assert.deepEqual(kit.misOthers(), [{ tool: '盤中大漲大跌警示', heavy: true }]);
  assert.match(kit.misWarning(kit.misOthers()), /盤中大漲大跌警示/);
});

test('查證交所的記號：行程已經結束就不算還在查（不用等 90 秒）', async () => {
  const { spawnSync } = await import('node:child_process');
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  const dir = path.join(HOME, 'mis');
  const now = Date.now() / 1000;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `c-${dead}.json`), JSON.stringify({ id: '/dead', tool: '剛關掉的工具', at: now, heavy: true }));
  fs.writeFileSync(path.join(dir, 'other-lang.json'), JSON.stringify({ id: '/py', tool: '沒有行程編號的檔名', at: now }));
  const tools = kit.misOthers().map((o) => o.tool);
  assert.ok(!tools.includes('剛關掉的工具'), '行程已結束的記號不該算');
  assert.ok(tools.includes('沒有行程編號的檔名'), '檔名沒有行程編號時仍照時間判斷');
  assert.ok(!fs.existsSync(path.join(dir, `c-${dead}.json`)), '已結束行程的記號要清掉');
});

test('台北時間', () => {
  assert.deepEqual(kit.taipeiNow(new Date('2026-12-05T16:05:00Z')), { date: '2026-12-06', minutes: 5, weekend: true });
});

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test('貼回授權網址：完整網址、單純 code 都認得；被拒或亂貼回 null', () => {
  const { extractAuthCode: x } = kit;
  assert.equal(x('http://127.0.0.1:8788/callback?code=abc123_DEF-456789xyz'), 'abc123_DEF-456789xyz');
  assert.equal(x('  http://127.0.0.1:8789/callback?code=abc123_DEF-456789xyz&state=s#h \n'), 'abc123_DEF-456789xyz');
  assert.equal(x('abc123_DEF-456789xyz'), 'abc123_DEF-456789xyz');
  assert.equal(x('http://127.0.0.1:8788/callback?error=access_denied&code=abc123_DEF-456789xyz'), null);
  assert.equal(x('http://127.0.0.1:8788/callback'), null);
  assert.equal(x('我貼錯了'), null);
  assert.equal(x(''), null);
  assert.equal(x(undefined), null);
});

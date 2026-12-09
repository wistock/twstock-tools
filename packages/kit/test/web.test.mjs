// createApp 的安全邊界：安全標頭、擋跨站、遠端要金鑰、本機專用路由、本文上限、出錯不重複回應。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, MAX_BODY_BYTES } from '../src/web.mjs';
import { listen } from '../src/testing.mjs';

const TOKEN = 'abc123def456';

/** 用原生 http 才能自訂 Host 與 Sec-Fetch-* 標頭（fetch 會改寫或禁止這些標頭） */
function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('逾時：伺服器沒有回應')));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function app(routes = {}, adminRoutes = []) {
  const server = createApp({
    token: TOKEN,
    routes: { 'GET /api/x': () => ({ ok: true }), 'POST /api/x': async ({ body }) => ({ got: await body() }), ...routes },
    adminRoutes,
    staticFile: (p) => (p === '/' ? new URL(import.meta.url).pathname : null),
  });
  const port = await listen(server);
  return { port, close: () => server.close() };
}

test('每種回應都帶防嵌入與 nosniff 標頭（200／302／401／403／404）', async () => {
  const a = await app();
  const cases = [
    { path: '/api/x' },
    { path: '/' },
    { path: '/nope' },
    { path: `/?k=${TOKEN}`, headers: { host: 'phone.lan' } },
    { path: '/api/x', headers: { host: 'phone.lan' } },
    { path: '/api/x', headers: { 'sec-fetch-site': 'cross-site' } },
  ];
  const seen = new Set();
  for (const c of cases) {
    const r = await request(a.port, c);
    seen.add(r.status);
    assert.equal(r.headers['x-frame-options'], 'DENY', `${c.path} ${r.status}`);
    assert.equal(r.headers['content-security-policy'], "frame-ancestors 'none'", `${c.path} ${r.status}`);
    assert.equal(r.headers['x-content-type-options'], 'nosniff', `${c.path} ${r.status}`);
  }
  assert.deepEqual([...seen].sort(), [200, 302, 401, 403, 404]);
  a.close();
});

test('Sec-Fetch-Site: cross-site 的 API 請求一律 403（GET、POST、連到 /api 的導覽）；從別站點連結打開頁面放行；同站與直接開啟照常', async () => {
  const a = await app();
  const cross = { 'sec-fetch-site': 'cross-site' };
  assert.equal((await request(a.port, { path: '/api/x', headers: cross })).status, 403);
  assert.equal((await request(a.port, { method: 'POST', path: '/api/x', headers: cross, body: '{}' })).status, 403);
  const navApi = await request(a.port, { path: '/api/x', headers: { ...cross, 'sec-fetch-mode': 'navigate' } });
  assert.equal(navApi.status, 403);
  assert.match(navApi.text, /拒絕從其他網站開啟/);
  const navPage = await request(a.port, { path: '/', headers: { ...cross, 'sec-fetch-mode': 'navigate' } });
  assert.notEqual(navPage.status, 403);
  assert.equal(navPage.headers['x-frame-options'], 'DENY');
  const postNav = await request(a.port, { method: 'POST', path: '/', headers: { ...cross, 'sec-fetch-mode': 'navigate' }, body: '{}' });
  assert.equal(postNav.status, 403);
  for (const site of ['same-origin', 'none']) {
    assert.equal((await request(a.port, { path: '/api/x', headers: { 'sec-fetch-site': site } })).status, 200, site);
  }
  a.close();
});

test('遠端（非本機 Host）：沒金鑰 401；?k= 換到 cookie 後可用；錯的或長度不同的金鑰不會讓伺服器出錯', async () => {
  const a = await app();
  const host = { host: '192.168.1.20:8787' };
  assert.equal((await request(a.port, { path: '/api/x', headers: host })).status, 401);
  for (const k of ['wrong', 'abc123def457', '']) {
    assert.equal((await request(a.port, { path: `/api/x?k=${k}`, headers: host })).status, 401, k);
  }
  const login = await request(a.port, { path: `/admin?k=${TOKEN}`, headers: host });
  assert.equal(login.status, 302);
  assert.equal(login.headers.location, '/admin');
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
  assert.equal((await request(a.port, { path: '/api/x', headers: { ...host, cookie } })).status, 200);
  assert.equal((await request(a.port, { path: '/api/x', headers: { ...host, cookie: cookie.replace(/.$/, '0') } })).status, 401);
  a.close();
});

test('本機專用路由：遠端帶了金鑰也不能用，本機可以', async () => {
  const a = await app({ 'POST /api/shutdown': () => ({ bye: true }) }, ['POST /api/shutdown']);
  const login = await request(a.port, { path: `/?k=${TOKEN}`, headers: { host: 'phone.lan' } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const remote = await request(a.port, { method: 'POST', path: '/api/shutdown', headers: { host: 'phone.lan', cookie }, body: '{}' });
  assert.equal(remote.status, 403);
  assert.match(JSON.parse(remote.text).error, /只能在執行本程式的電腦上/);
  assert.equal((await request(a.port, { method: 'POST', path: '/api/shutdown', body: '{}' })).status, 200);
  a.close();
});

test('本文超過上限：回 413 而不是永遠等下去；不是 JSON 物件回 400；伺服器之後照常', async () => {
  const a = await app();
  const big = await request(a.port, { method: 'POST', path: '/api/x', body: `{"a":"${'x'.repeat(MAX_BODY_BYTES + 10)}"}` });
  assert.equal(big.status, 413);
  for (const bad of ['{nope', '[1,2]', '"text"', 'null']) {
    assert.equal((await request(a.port, { method: 'POST', path: '/api/x', body: bad })).status, 400, bad);
  }
  const ok = await request(a.port, { method: 'POST', path: '/api/x', body: '{"a":1}' });
  assert.deepEqual(JSON.parse(ok.text), { got: { a: 1 } });
  a.close();
});

test('回應已開始送出後才出錯：不再寫第二份回應、伺服器不當掉', async () => {
  const errors = [];
  process.on('uncaughtException', (e) => errors.push(e));
  const a = await app({
    'GET /api/stream': ({ res }) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('partial');
      throw new Error('串流中途出錯');
    },
    'GET /api/manual': ({ res }) => {
      res.writeHead(200).end('manual');
      return { ignored: true };
    },
  });
  const s = await request(a.port, { path: '/api/stream' });
  assert.equal(s.status, 200);
  assert.equal(s.text, 'partial');
  const m = await request(a.port, { path: '/api/manual' });
  assert.equal(m.text, 'manual');
  assert.equal((await request(a.port, { path: '/api/x' })).status, 200);
  assert.deepEqual(errors, []);
  a.close();
});

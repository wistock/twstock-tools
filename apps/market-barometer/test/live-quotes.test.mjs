// 盤中即時報價（證交所）預設關閉：關著時整個程式不向證交所查詢報價；開關、環境變數預設、舊設定升級、設定精靈。
// 複製一份 app 到暫存資料夾跑（不會動到你的 data/）；假證交所、假股票清單、假 AI 都在本機，埠由系統分配。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { freePort, listen } from '@stocktools/kit/testing';
import { askLiveQuotes, fullMarketChoice, fullMarketOn, liveQuotesOn, LIVE_NOTICE, TERMS_URL } from '../lib/live-quotes.mjs';

const APP = path.join(import.meta.dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dirs = [];
const procs = [];
// 固定在交易日（2026-12-09 週三）盤中：不依賴「跑測試的當下剛好是台北盤中」
const OPEN_NOW = '2026-12-09T10:00:00+08:00';

// 假證交所：每個請求都記下來；問什麼代號就回那個代號的報價（解說、看盤都拿得到資料）
const mis = { hits: [] };
const misServer = http.createServer((q, s) => {
  mis.hits.push(q.url);
  const ch = new URL(q.url, 'http://x').searchParams.get('ex_ch') || '';
  const codes = [...new Set(ch.split('|').map((c) => c.replace(/^(tse|otc)_/, '').replace(/\.tw$/, '')).filter(Boolean))];
  s.setHeader('content-type', 'application/json');
  s.end(JSON.stringify({
    msgArray: codes.map((c) => ({ c, d: '20261209', z: '100', y: '99', h: '101', l: '98', u: '108', w: '90', v: '500', t: '10:00:00', b: '99.5_', g: '1_', f: '1_', tlong: String(Date.parse(OPEN_NOW)) })),
  }));
});
// 假上市櫃清單（全市場掃描才會用到）與假休市表
const list = { hits: 0 };
const listServer = http.createServer((q, s) => {
  s.setHeader('content-type', 'application/json');
  if (q.url.startsWith('/holidays')) return s.end('[]');
  list.hits++;
  s.end(JSON.stringify(q.url.endsWith('/tse') ? [{ 公司代號: '2330', 產業別: '24' }] : [{ SecuritiesCompanyCode: '6488', SecuritiesIndustryCode: '24' }]));
});
const llmServer = http.createServer((q, s) =>
  s.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ gauge: '測試解說' }) } }] })),
);
const misPort = await listen(misServer);
const listPort = await listen(listServer);
const llmPort = await listen(llmServer);
const ENV = {
  TWSE_URL: `http://127.0.0.1:${misPort}/mis`,
  STOCK_LIST_URL: `http://127.0.0.1:${listPort}/list`,
  HOLIDAY_URL: `http://127.0.0.1:${listPort}/holidays`,
  GH_API: 'http://127.0.0.1:1',
  LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
  EXPLAIN_CMD: '',
  WISTOCK_MCP_URL: '',
  STOCKTOOLS_DATA_DIR: '',
  STOCKTOOLS_REPO: '',
  STOCKTOOLS_LIVE_QUOTES: '',
  STOCKTOOLS_FULL_MARKET: '',
  STOCKTOOLS_DOCKER: '',
  STOCKTOOLS_NOW: OPEN_NOW,
};

async function sandbox() {
  const dir = fs.mkdtempSync(path.join(APP, '..', '.test-'));
  dirs.push(dir);
  for (const f of ['server.mjs', 'setup.mjs', 'package.json', 'lib', 'scripts', 'dashboard']) {
    await fs.promises.cp(path.join(APP, f), path.join(dir, f), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, 'data'));
  fs.copyFileSync(path.join(APP, 'data/today.sample.json'), path.join(dir, 'data/today.sample.json'));
  return dir;
}

// 原始 HTTP：可以自訂 Host（模擬手機從區網連進來）
function request(port, { method = 'GET', path: p, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function start(env = {}, { config } = {}) {
  const dir = await sandbox();
  if (config) fs.writeFileSync(path.join(dir, 'data/config.json'), JSON.stringify(config));
  const port = await freePort();
  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, PORT: String(port), STOCKTOOLS_HOME: path.join(dir, 'home'), ...ENV, ...env },
  });
  procs.push(proc);
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => {
    const r = await fetch(base + p);
    return { status: r.status, ...(await r.json()) };
  };
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', body: JSON.stringify(body || {}) });
    return { status: r.status, ...(await r.json()) };
  };
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/status`).then((r) => r.ok, () => false)) break;
    await wait(100);
  }
  const savedConfig = () => JSON.parse(fs.readFileSync(path.join(dir, 'data/config.json'), 'utf8'));
  return { dir, port, base, get, post, proc, savedConfig };
}

const misSince = (n) => mis.hits.length - n;

test('預設（沒有設定檔）：盤中也完全不向證交所查詢；各 API 回明確的「未開啟」', async () => {
  const before = mis.hits.length;
  const listBefore = list.hits;
  const app = await start();
  const st = await app.get('/api/status');
  assert.equal(st.session, 'open', '時鐘要撥到盤中，這個測試才有意義');
  assert.equal(st.liveQuotes, false);
  assert.equal(st.fullMarket, false);
  assert.equal(st.liveNotice.termsUrl, TERMS_URL);
  assert.deepEqual(st.liveNotice.lines, LIVE_NOTICE.lines, '網頁與終端機用同一份說明');
  for (const p of ['/api/market', '/api/watch?codes=2330,t00']) {
    const r = await app.get(p);
    assert.equal(r.status, 200, `${p} 不是錯誤`);
    assert.equal(r.liveQuotes, false, p);
    assert.equal(r.state, 'off', p);
    assert.match(r.message, /未開啟/, p);
    assert.ok(!('rows' in r) && !('indices' in r), `${p} 不是空資料`);
  }
  assert.match((await app.post('/api/explain')).error, /未開啟/, '手動解說也不查');
  const scope = await app.post('/api/market-scope', { all: true });
  assert.equal(scope.status, 409, '即時報價沒開，不能開全市場掃描');
  // 有設定 AI、又在盤中：原本開盤後的解說排程會在啟動時就跑一次
  await wait(2500);
  assert.equal(misSince(before), 0, '不得對證交所發出任何請求');
  assert.equal(list.hits, listBefore, '也不抓全市場股票清單');
  assert.ok(!fs.existsSync(path.join(app.dir, 'data/live-ai.json')), '解說排程不跑');
  assert.ok(!fs.existsSync(path.join(app.dir, 'data/config.json')), '沒有動作就不寫設定檔');
});

test('開啟後會查、關閉後停止查（不用重新啟動）；全市場掃描只有即時報價開著才有效', async () => {
  const app = await start();
  const on = await app.post('/api/config', { liveQuotes: true });
  assert.equal(on.status, 200);
  assert.equal(on.liveQuotes, true);
  assert.equal(app.savedConfig().liveQuotes, true);
  assert.equal((await app.get('/api/status')).liveQuotes, true);
  let n = mis.hits.length;
  const m = await app.get('/api/market');
  assert.equal(m.scope, 'watchlist', '全市場掃描預設關');
  await wait(800);
  assert.ok(misSince(n) > 0, '開啟後大盤要查證交所');
  const w = await app.get('/api/watch?codes=2330,t00');
  assert.ok(w.rows.some((r) => r.c === '2330'), '自選股看盤查得到價');
  assert.equal((await app.post('/api/explain')).ok, true, '手動解說可以跑');

  const listBefore = list.hits;
  assert.equal((await app.post('/api/market-scope', { all: true })).scope, 'all');
  assert.equal((await app.get('/api/status')).fullMarket, true);
  // 下一批要等查詢間隔（2.5 秒）
  for (let i = 0; i < 40 && list.hits === listBefore; i++) await wait(100);
  assert.ok(list.hits > listBefore, '全市場掃描會抓股票清單');

  const off = await app.post('/api/config', { liveQuotes: false });
  assert.equal(off.liveQuotes, false);
  assert.equal(off.fullMarket, false, '即時報價關了，全市場掃描跟著無效');
  const st = await app.get('/api/status');
  assert.equal(st.fullMarket, false);
  assert.equal(st.fullMarketChoice, true, '使用者的選擇保留，下次開即時報價時沿用');
  assert.deepEqual(app.savedConfig(), { liveQuotes: false, fullMarket: true });
  await wait(500); // 已送出的那一批讓它回來
  n = mis.hits.length;
  await wait(3500); // 超過查詢間隔（2.5 秒）
  assert.equal(misSince(n), 0, '關閉後不再查證交所');
  assert.equal((await app.get('/api/market')).state, 'off');
  assert.equal((await app.get('/api/watch?codes=2330')).state, 'off');
});

test('排程：盤中有設定 AI 時，只有開啟即時報價才會自動解說（才會查證交所）', async () => {
  const before = mis.hits.length;
  const app = await start({}, { config: { liveQuotes: true } });
  for (let i = 0; i < 50 && !fs.existsSync(path.join(app.dir, 'data/live-ai.json')); i++) await wait(100);
  assert.ok(fs.existsSync(path.join(app.dir, 'data/live-ai.json')), '開啟時，開盤後那一次解說會跑');
  assert.ok(misSince(before) > 0);
});

test('環境變數預設只在設定檔沒有該鍵時生效；設定檔明確 false 時環境變數不得蓋過', async () => {
  // 這幾個不設 AI：用真實時間，跑測試時若剛好在盤中也不會去解說（不干擾其他測試的計數）
  const env = { STOCKTOOLS_LIVE_QUOTES: '1', STOCKTOOLS_FULL_MARKET: '1', STOCKTOOLS_NOW: '', LLM_BASE_URL: '' };
  const a = await start(env);
  let st = await a.get('/api/status');
  assert.equal(st.liveQuotes, true);
  assert.equal(st.fullMarket, true);
  const b = await start(env, { config: { liveQuotes: false, fullMarket: false } });
  st = await b.get('/api/status');
  assert.equal(st.liveQuotes, false);
  assert.equal(st.fullMarket, false);
  assert.equal((await b.get('/api/market')).state, 'off');
  const c = await start(env, { config: { fullMarket: false } });
  st = await c.get('/api/status');
  assert.equal(st.liveQuotes, true, '沒有 liveQuotes 鍵 → 用環境變數');
  assert.equal(st.fullMarket, false, 'fullMarket 明確 false → 不被環境變數蓋過');
  // 純函式：各種組合
  assert.equal(liveQuotesOn({}, {}), false);
  assert.equal(liveQuotesOn({}, { STOCKTOOLS_LIVE_QUOTES: '0' }), false);
  assert.equal(liveQuotesOn({ liveQuotes: 'yes' }, {}), false, '只認 true');
  assert.equal(fullMarketOn({ fullMarket: true }, {}), false, '即時報價關著時全市場無效');
  assert.equal(fullMarketOn({ liveQuotes: true }, { STOCKTOOLS_FULL_MARKET: 'true' }), true);
  assert.equal(fullMarketChoice({ fullMarket: true }, {}), true);
});

test('舊設定升級（已有 fullMarket:true、沒有 liveQuotes）：即時報價視為關閉，開啟後沿用全市場的選擇', async () => {
  const before = mis.hits.length;
  const app = await start({}, { config: { fullMarket: true, lan: false } });
  let st = await app.get('/api/status');
  assert.equal(st.liveQuotes, false, '刻意的：升級後要使用者看過說明自己開');
  assert.equal(st.fullMarket, false);
  assert.equal(st.fullMarketChoice, true);
  assert.equal((await app.get('/api/market')).state, 'off');
  await wait(500);
  assert.equal(misSince(before), 0);
  await app.post('/api/config', { liveQuotes: true });
  st = await app.get('/api/status');
  assert.equal(st.fullMarket, true);
  assert.deepEqual(app.savedConfig(), { fullMarket: true, lan: false, liveQuotes: true });
});

test('即時報價開關只有本機能切換：遠端（有金鑰 cookie 但非本機）不行', async () => {
  const app = await start();
  const token = fs.readFileSync(path.join(app.dir, 'data/.token'), 'utf8').trim();
  const login = await request(app.port, { path: `/?k=${token}`, headers: { host: 'phone.lan' } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const remote = { host: 'phone.lan', cookie };
  const st = JSON.parse((await request(app.port, { path: '/api/status', headers: remote })).text);
  assert.equal(st.priv, false);
  assert.equal(st.liveQuotes, false);
  const denied = await request(app.port, { method: 'POST', path: '/api/config', headers: remote, body: '{"liveQuotes":true}' });
  assert.equal(denied.status, 403);
  assert.match(JSON.parse(denied.text).error, /只能在執行本程式的電腦上/);
  assert.ok(!fs.existsSync(path.join(app.dir, 'data/config.json')), '遠端被擋就不能寫入設定');
  assert.equal(JSON.parse((await request(app.port, { path: '/api/market', headers: remote })).text).state, 'off', '遠端仍看得到未開啟狀態');
  const local = await app.post('/api/config', { liveQuotes: true });
  assert.equal(local.status, 200);
  assert.equal((await app.get('/api/status')).priv, true);
  assert.equal(app.savedConfig().liveQuotes, true);
});

// ── 設定精靈 ──
const fakeAsk = (answers) => {
  const asked = [];
  return { asked, ask: async (q, d) => (asked.push([q, d]), answers.length ? answers.shift() || d : d) };
};

test('設定精靈：否／是→否／是→是 各寫出正確設定；直接 Enter 用預設（否）', async () => {
  const lines = [];
  const log = (m) => lines.push(m);
  let f = fakeAsk(['n']);
  assert.deepEqual(await askLiveQuotes({ lan: true }, { ask: f.ask, interactive: true, log, env: {} }), { lan: true, liveQuotes: false });
  assert.equal(f.asked.length, 1, '選否就不問全市場');
  assert.equal(f.asked[0][1], 'n', '預設是否');
  assert.ok(lines.some((l) => l.includes(TERMS_URL)), '說明附上使用條款網址');
  assert.ok(lines.some((l) => l.includes('不得轉散布或商用')));

  f = fakeAsk(['y', 'n']);
  assert.deepEqual(await askLiveQuotes({}, { ask: f.ask, interactive: true, log, env: {} }), { liveQuotes: true, fullMarket: false });
  assert.equal(f.asked[1][1], 'n', '全市場預設也是否');
  assert.ok(lines.some((l) => l.includes('1,900')), '全市場附上查詢量說明');

  f = fakeAsk(['是', 'y']);
  assert.deepEqual(await askLiveQuotes({}, { ask: f.ask, interactive: true, log, env: {} }), { liveQuotes: true, fullMarket: true });

  f = fakeAsk(['']);
  assert.deepEqual(await askLiveQuotes({}, { ask: f.ask, interactive: true, log, env: {} }), { liveQuotes: false });

  // 重跑精靈：預設值是目前的設定（已開的人按 Enter 不會被關掉）
  f = fakeAsk(['', '']);
  assert.deepEqual(await askLiveQuotes({ liveQuotes: true, fullMarket: true }, { ask: f.ask, interactive: true, log, env: {} }), { liveQuotes: true, fullMarket: true });
  assert.deepEqual(f.asked.map((x) => x[1]), ['y', 'y']);
});

test('設定精靈：沒有終端機時不問這一步、不改設定，印一行怎麼開', async () => {
  const lines = [];
  const f = fakeAsk([]);
  const cfg = { lan: true };
  assert.deepEqual(await askLiveQuotes(cfg, { ask: f.ask, interactive: false, log: (m) => lines.push(m), env: {} }), { lan: true });
  assert.equal(f.asked.length, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /未開啟.*npm run setup.*設定頁/);
});

test('設定精靈（整支執行、輸入是導向進來的）：照預設不開即時報價，其他步驟照常寫入', async () => {
  const dir = await sandbox();
  const dataDir = path.join(dir, 'data');
  const answers = ['n', '4', 'n', 'n']; // ①不登入 ②先跳過 AI ④不用手機 ⑤不開機啟動
  let out = '';
  let asked = 0;
  const child = spawn(process.execPath, ['setup.mjs'], {
    cwd: dir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...ENV, STOCKTOOLS_DATA_DIR: dataDir, STOCKTOOLS_HOME: path.join(dir, 'home') },
  });
  procs.push(child);
  // 看到一個提示（「…[預設]：」）才回答一個，不一次灌進去
  child.stdout.on('data', (d) => {
    out += d;
    const prompts = (out.match(/\[[^\]]*\]：/g) || []).length;
    while (asked < prompts && answers.length) {
      child.stdin.write(`${answers.shift()}\n`);
      asked++;
    }
  });
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 0, out);
  assert.match(out, /盤中即時報價（證交所）目前未開啟/);
  assert.match(out, /設定完成/);
  assert.match(out, /不是 Wistock 推出的正式產品/, '沒有終端機也要先顯示免責說明');
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  assert.equal(cfg.disclaimer?.version, 1, '沒有終端機時視為同意（下載即同意）並記下');
  delete cfg.disclaimer;
  assert.deepEqual(cfg, { lan: false });
});

test.after(async () => {
  misServer.close();
  listServer.close();
  llmServer.close();
  await Promise.all(
    procs.map((p) => (p.exitCode !== null || p.signalCode ? null : new Promise((r) => p.on('exit', r).kill()))),
  );
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
});

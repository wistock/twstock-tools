// 整合測試：複製一份 app 到暫存資料夾跑（不會動到你的 data/），假 Wistock、假證交所、假 AI；埠由系統分配。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { ACCESS_GUIDE } from '@stocktools/kit';
import { mockMcp, freePort, listen } from '@stocktools/kit/testing';
import { connect } from '@stocktools/kit';
import { smartPicks } from '../lib/build.mjs';

const APP = path.join(import.meta.dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dirs = [];
const procs = [];

// 放在 apps/ 底下才解析得到 @stocktools/kit
// 不用 fs.cpSync：Node 22 在 Windows 的中文路徑會直接當掉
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

// 本機假的證交所／櫃買／GitHub：測試預設一律指向這裡，絕不連到真的外部服務（個別測試可以再覆寫）。
const offline = { hits: [] };
const offlineServer = http.createServer((q, s) => {
  offline.hits.push(q.url);
  s.setHeader('content-type', 'application/json');
  if (q.url.startsWith('/holidays')) return s.end(JSON.stringify([{ Date: '1151225', Name: '測試用休市日' }]));
  if (q.url.startsWith('/mis')) return s.end('{"msgArray":[]}');
  if (q.url.startsWith('/list')) return s.end('[]');
  s.statusCode = 404;
  s.end('{}');
});
const offlinePort = await listen(offlineServer);
const OFFLINE_ENV = {
  HOLIDAY_URL: `http://127.0.0.1:${offlinePort}/holidays`,
  TWSE_URL: `http://127.0.0.1:${offlinePort}/mis`,
  STOCK_LIST_URL: `http://127.0.0.1:${offlinePort}/list`,
  GH_API: `http://127.0.0.1:${offlinePort}/gh`,
  WISTOCK_MCP_URL: '',
  STOCKTOOLS_DATA_DIR: '',
  STOCKTOOLS_REPO: '',
};

// config：啟動前先寫進 data/config.json（模擬使用者已經設定過）
async function start(env = {}, args = [], { config, before } = {}) {
  const dir = await sandbox();
  if (config) fs.writeFileSync(path.join(dir, 'data/config.json'), JSON.stringify(config));
  if (before) before(dir);
  const port = await freePort();
  const home = path.join(dir, 'home');
  const proc = spawn(process.execPath, ['server.mjs', ...args], {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, LLM_BASE_URL: '', EXPLAIN_CMD: '', PORT: String(port), STOCKTOOLS_HOME: home, ...OFFLINE_ENV, ...env },
  });
  procs.push(proc);
  const base = `http://127.0.0.1:${port}`;
  const get = (p) => fetch(base + p).then((r) => r.json());
  const post = (p, body, headers) =>
    fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body || {}) }).then(async (r) => ({
      status: r.status,
      ...(await r.json()),
    }));
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/status`).then((r) => r.ok, () => false)) break;
    await wait(100);
  }
  return { dir, port, base, get, post, proc };
}

async function build(app) {
  await app.post('/api/build');
  for (let i = 0; i < 100; i++) {
    const { job } = await app.get('/api/status');
    if (!job.running) return job;
    await wait(200);
  }
  throw new Error('更新逾時');
}

const health = (stock) => ({
  股票: stock,
  健檢日期: '2026/12/4',
  總分: '17/30',
  面向: [{ 面向: '籌碼面', 分數: '6/10' }, { 面向: '技術面', 分數: '2/10' }, { 面向: '基本面', 分數: '9/10' }],
  總評: '績優或有發動可能',
});
const levels = ['低估價', '偏低價', '觀察價', '合理價', '偏高價', '高估價'];
const angles = {
  籌碼: { 圖表數列: [{ 圖表: '大戶與羊群', 項目: '大戶持股', 數列: { '2026-11-27': 84.09, '2026-12-04': 84.17 } }] },
  估值: {
    圖表數列: [
      ...levels.map((n, i) => ({ 圖表: '本益比河流圖', 項目: n, 整段相同: { 值: [930, 1443, 1955, 2467, 2979, 3491][i] } })),
      { 圖表: '本益比河流圖', 項目: '收盤價', 數列: { '2026-12-03': 2315, '2026-12-04': 2260 } },
    ],
    '河流位階（程式依收盤與價位算好）': ['收盤 2,260 落在本益比河流「觀察到合理」區'],
  },
  獲利成長: {
    圖表數列: [
      { 圖表: '營收概況', 項目: '月營收', 數列: { '2026年09月': 5118.57, '2026年10月': 5868.9 } },
      { 圖表: '營收概況', 項目: '營收YOY', 數列: { '2026年10月': 59.7 } },
    ],
  },
};
const strategies = [['RevYoYContGrow', '月營收高成長'], ['MajorHoldContBuy', '大戶連買股'], ['BBandOverbought', '布林超買']];
const tools = {
  list_watchlist: () => ({ 自選股: [{ 股號: '2330', 股名: '台積電' }, { 股號: '2454', 股名: '聯發科' }] }),
  stock_health: (a) => health(a.stock),
  stock_angle: (a) => angles[a.facet],
  list_strategies: () => ({ result: strategies.map(([k, n]) => ({ 策略: n, trick_key: k, 說明: n })) }),
  run_strategy: (a) => ({
    清單: strategies.some((x) => x[0] === a.trick_key) ? [{ 股號: '2383', 股名: '台光電', 收盤價: '1500元' }] : [],
  }),
  add_to_watchlist: (a) => ({ 結果: `已加入 ${a.stock}` }),
  remove_from_watchlist: () => ({ 結果: '已移除' }),
};
const planRequired = () => {
  throw new Error('plan_required：此工具不在您目前的 MCP 級別內');
};

test('自選股增刪、更新資料、複合選股、歷史不重複', async () => {
  const mock = await mockMcp(tools);
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  assert.equal((await app.get('/api/watchlist')).items[0].name, '台積電');
  assert.equal((await app.post('/api/watchlist', { action: 'add', stock: '訊聯' })).message, '已加入 訊聯');
  assert.ok(mock.calls.some((c) => c.name === 'add_to_watchlist' && c.args.stock === '訊聯'));
  assert.equal((await build(app)).error, null);
  assert.equal((await build(app)).error, null);
  const t = await app.get('/data/today.json');
  assert.equal(t.stocks.length, 2);
  assert.equal(t.stocks[0].holders.major.pct, 84.17);
  assert.equal(t.stocks[0].river.levels.length, 6);
  assert.equal(t.picks[0].code, '2383');
  assert.equal(t.picks[0].warn.length, 1);
  assert.equal(t.date, '2026-12-04');
  const st = (await app.get('/api/status')).job;
  assert.ok(st.total > 0 && st.phase && st.startedAt > 0, '更新進度要有階段、總數、起始時間');
  assert.equal(t.stocks[0].group, '');
  assert.equal(fs.readFileSync(path.join(app.dir, 'data/history.jsonl'), 'utf8').trim().split('\n').length, 1);
  mock.close();
});

test('已登入時一打開就自動更新 Wistock 資料，不用按按鈕；更新完不重跑', async (ctx) => {
  const mock = await mockMcp(tools);
  ctx.after(() => mock.close());
  // 模擬使用者之前已登入過：憑證檔已存在、但 data/ 只有範例資料
  const app = await start({ WISTOCK_MCP_URL: mock.url }, [], {
    before: (d) => {
      const home = path.join(d, 'home');
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'oauth-127.0.0.1.json'), JSON.stringify({ tokens: { access_token: 'x', token_type: 'Bearer' } }));
    },
  });
  let t = null;
  for (let i = 0; i < 100 && !t; i++) {
    await wait(200);
    t = fs.existsSync(path.join(app.dir, 'data/today.json')) ? JSON.parse(fs.readFileSync(path.join(app.dir, 'data/today.json'), 'utf8')) : null;
  }
  assert.ok(t, '沒有按「更新資料」也要自動產生 today.json');
  assert.equal(t.stocks.length, 2);
  const s = await app.get('/api/status');
  assert.equal(s.dataGenerated, t.generated);
  assert.ok(Date.parse(s.nextAutoUpdate) > Date.now(), '狀態要附下次自動更新時間');
  const healthCalls = mock.calls.filter((c) => c.name === 'stock_health').length;
  await wait(1500);
  assert.equal(mock.calls.filter((c) => c.name === 'stock_health').length, healthCalls, '資料已是最新就不再重跑');
});

test('同時多個請求只開一條 Wistock 連線（不會多開關不掉的連線）', async () => {
  const mock = await mockMcp(tools);
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  const all = await Promise.all(Array.from({ length: 6 }, () => app.get('/api/watchlist')));
  assert.ok(all.every((r) => r.items?.length === 2));
  assert.equal(mock.connects(), 1);
  assert.equal((await app.get('/api/status')).connected, true);
  await app.post('/api/logout');
  assert.equal((await app.get('/api/status')).connected, false);
  mock.close();
});

test('帳號級別不含自選股：改用範例股並講清楚，不假裝是空清單', async () => {
  const mock = await mockMcp({
    ...tools,
    list_watchlist: planRequired,
    add_to_watchlist: planRequired,
    run_strategy: planRequired,
  });
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  const w = await fetch(`${app.base}/api/watchlist`);
  assert.equal(w.status, 403);
  const body = await w.json();
  assert.equal(body.needAccess, true);
  const { access } = await app.get('/api/status');
  assert.match(access.url, /line\.me/);
  assert.equal(access.steps.length, 3);
  assert.match(access.title, /可以用 MCP.*自選股/);
  const { results } = await app.post('/api/diagnose');
  assert.equal(results.find((r) => r.tool === 'list_watchlist').ok, false);
  assert.equal(results.find((r) => r.tool === 'stock_health').ok, true);
  assert.equal((await app.post('/api/watchlist', { action: 'add', stock: 'x' })).status, 403);
  const job = await build(app);
  assert.equal(job.error, null);
  assert.match(job.warnings.join(), /自選股目前無法讀取/);
  assert.match(job.warnings.join(), /查詢失敗/);
  assert.equal((await app.get('/data/today.json')).demo, true);
  assert.ok(!fs.existsSync(path.join(app.dir, 'data/history.jsonl')));
  mock.close();
});

test('金鑰檔不外流、跨站請求被擋、網頁不能塞任意指令、登出可用', async () => {
  const app = await start();
  await app.post('/api/config', { kind: 'cmd', cmd: 'touch pwned' });
  assert.equal((await app.get('/api/config')).cmd, 'claude -p');
  for (const p of ['/data/config.json', '/data/.token', '/server.mjs', '/dashboard/..%2fdata%2f.token', '/api/quotes?codes=2330']) {
    assert.equal((await fetch(app.base + p)).status, 404, p);
  }
  const evil = await app.post('/api/shutdown', {}, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal((await app.post('/api/logout')).status, 200);
  assert.equal((await fetch(app.base)).status, 200);
});

test('選股策略不在級別內：today.access 記下來、畫面 API 回引導，不會只變成少幾檔', async () => {
  const mock = await mockMcp({ ...tools, run_strategy: planRequired });
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  const job = await build(app);
  assert.equal(job.error, null);
  const t = await app.get('/data/today.json');
  assert.deepEqual(t.access, { code: 'plan_required', tool: 'run_strategy' });
  assert.equal(t.stocks.length, 2, '健檢照常');
  const { access } = await app.get('/api/status');
  assert.match(access.title, /級別不含「選股策略」/);
  assert.match(access.url, /line\.me/);
  // 自選股讀取成功不能把選股的引導一起清掉
  await app.get('/api/watchlist');
  assert.match((await app.get('/api/status')).access.title, /選股策略/);
  mock.close();
});

test('每日排程（daily）：權限不足時推播附上取得權限的步驟與官方 LINE', async () => {
  const mock = await mockMcp({ ...tools, run_strategy: planRequired });
  const got = [];
  const hook = http.createServer((q, s) => {
    let b = '';
    q.on('data', (d) => (b += d));
    q.on('end', () => (got.push(JSON.parse(b).text), s.end('{}')));
  });
  const hookPort = await listen(hook);
  const dir = await sandbox();
  const code = await new Promise((resolve) =>
    spawn(process.execPath, ['scripts/daily.mjs'], {
      cwd: dir,
      stdio: 'ignore',
      env: { ...process.env, LLM_BASE_URL: '', EXPLAIN_CMD: '', WISTOCK_MCP_URL: mock.url, STOCKTOOLS_HOME: path.join(dir, 'home'), WEBHOOK_URL: `http://127.0.0.1:${hookPort}/hook`, TELEGRAM_BOT_TOKEN: '' },
    }).on('exit', resolve),
  );
  assert.equal(code, 0);
  assert.equal(got.length, 1);
  assert.match(got[0], /盤前/);
  assert.match(got[0], /級別不含「選股策略」/);
  assert.match(got[0], /@wistock/);
  assert.match(got[0], /line\.me/);
  assert.match(got[0], /檢查我的權限/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'data/today.json'), 'utf8')).access, { code: 'plan_required', tool: 'run_strategy' });
  hook.close();
  mock.close();
});

test('完全沒開通：更新失敗時同樣引導取得權限', async () => {
  const blocked = () => {
    throw new Error('mcp_not_enabled：需要取得額外權限才能使用');
  };
  const mock = await mockMcp(Object.fromEntries(Object.keys(tools).map((k) => [k, blocked])));
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  assert.ok((await build(app)).error);
  assert.ok((await app.get('/api/status')).access);
  mock.close();
});

test('換 logo 後 /logo 與 manifest 跟著換，可還原', async () => {
  const app = await start();
  const type = async () => (await fetch(`${app.base}/logo`)).headers.get('content-type');
  assert.equal(await type(), 'image/svg+xml');
  assert.equal((await app.post('/api/logo', { data: Buffer.from('<svg/>').toString('base64') })).status, 400);
  const png = fs.readFileSync(path.join(APP, 'dashboard/icon-192.png')).toString('base64');
  assert.equal((await app.post('/api/logo', { data: png })).status, 200);
  assert.equal(await type(), 'image/png');
  assert.equal((await app.get('/manifest.json')).icons[0].src, 'logo');
  await app.post('/api/logo', { reset: true });
  assert.equal(await type(), 'image/svg+xml');
});

test('artifact 版的官方入口與共用元件一致', () => {
  const html = fs.readFileSync(path.join(APP, 'artifact/index.html'), 'utf8');
  for (const text of [ACCESS_GUIDE.url, ACCESS_GUIDE.title]) assert.ok(html.includes(text), text);
});

test('權限恢復後引導就消失；改手機連線會提示重新啟動', async () => {
  let allowed = false;
  const mock = await mockMcp({
    ...tools,
    list_watchlist: () => (allowed ? tools.list_watchlist() : planRequired()),
  });
  const app = await start({ WISTOCK_MCP_URL: mock.url });
  await build(app);
  assert.ok((await app.get('/api/status')).access);
  allowed = true;
  await app.get('/api/watchlist');
  assert.equal((await app.get('/api/status')).access, null);
  assert.equal((await app.get('/api/status')).restartNeeded, false);
  await app.post('/api/config', { lan: true });
  assert.equal((await app.get('/api/status')).restartNeeded, true);
  mock.close();
});

test('大盤元件檔案送得出來；即時報價開著時全市場掃描預設關、可以開關', async () => {
  const app = await start({ TWSE_URL: 'http://127.0.0.1:1/x', STOCK_LIST_URL: 'http://127.0.0.1:1', HOLIDAY_URL: 'http://127.0.0.1:1' }, [], { config: { liveQuotes: true } });
  for (const f of ['market.js', 'market.css']) assert.equal((await fetch(`${app.base}/${f}`)).status, 200, f);
  assert.equal((await app.get('/api/status')).fullMarket, false);
  assert.equal((await app.get('/api/market')).scope, 'watchlist');
  assert.equal((await app.post('/api/market-scope', { all: true })).scope, 'all');
  assert.equal((await app.get('/api/status')).fullMarket, true);
  assert.equal((await app.post('/api/market-scope', { all: false })).scope, 'watchlist');
  assert.equal((await app.get('/api/status')).fullMarket, false);
});

test('更新來源設成空字串：版本檢查明確回報 repo=false，不去連 GitHub', async () => {
  let hits = 0;
  const gh = http.createServer((q, s) => (hits++, s.end('{}')));
  const port = await listen(gh);
  const app = await start({ GH_API: `http://127.0.0.1:${port}` });
  const v = await app.get('/api/version');
  assert.equal(v.repo, false);
  assert.equal(v.latest, null);
  assert.equal(v.current, JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version);
  assert.equal(hits, 0);
  assert.match(fs.readFileSync(path.join(APP, 'dashboard/admin.html'), 'utf8'), /!v\.repo\?[^:]*未設定更新來源/);
  gh.close();
});

test('沒設定 AI：解說直接拒絕，不會偷跑 claude', async () => {
  const app = await start({}, [], { config: { liveQuotes: true } });
  assert.match((await app.post('/api/explain')).error, /尚未設定 AI/);
});

test('盤中解說：寫入 live-ai.json 且每段 ≤70 字', async () => {
  const quote = { c: '2330', z: '1000', y: '990', h: '1005', l: '990', u: '1089', w: '891', v: '5000', t: '09:06:00' };
  const twse = http.createServer((q, s) => s.end(JSON.stringify({ msgArray: [quote] })));
  const port = await listen(twse);
  const ai = JSON.stringify({ choices: [{ message: { content: JSON.stringify({ gauge: '長'.repeat(100), race: '短' }) } }] });
  const llm = http.createServer((q, s) => s.end(ai));
  const llmPort = await listen(llm);
  // 時間固定在週六：平日 09:05／13:35 後排程會自己先跑一次解說，手動那次就會撞到「解說進行中」
  const app = await start(
    { TWSE_URL: `http://127.0.0.1:${port}/x`, LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`, STOCKTOOLS_NOW: '2026-12-12T10:00:00+08:00' },
    [],
    { config: { liveQuotes: true } },
  );
  assert.deepEqual(await app.post('/api/explain'), { status: 200, ok: true });
  const live = await app.get('/data/live-ai.json');
  assert.equal([...live.items.gauge].length, 70);
  assert.equal(live.items.race, '短');
  twse.close();
  llm.close();
});

test('重新啟動（有監督＝42）與完全關閉', async () => {
  const app = await start({ STOCKTOOLS_SUPERVISED: '1' });
  const code = new Promise((r) => app.proc.on('exit', r));
  await app.post('/api/restart');
  assert.equal(await code, 42);
  const other = await start();
  const exit = new Promise((r) => other.proc.on('exit', r));
  await other.post('/api/shutdown');
  assert.equal(await exit, 0);
});

test('開機自動啟動（dry-run）', () => {
  const out = execFileSync(process.execPath, ['scripts/autostart.mjs', 'install', '--dry'], { cwd: APP }).toString();
  assert.match(out, /server\.mjs/);
  assert.match(out, /STOCKTOOLS_SUPERVISED/, '服務管理器啟動時要帶監督旗標，重新啟動（exit 42）才會被重開');
});

test('啟動時的休市表走本機假資料（不連真的證交所）；資料可放到 STOCKTOOLS_DATA_DIR 指定的資料夾', async () => {
  const before = offline.hits.filter((u) => u.startsWith('/holidays')).length;
  const dataDir = fs.mkdtempSync(path.join(APP, '..', '.test-data-'));
  dirs.push(dataDir);
  const app = await start({ STOCKTOOLS_DATA_DIR: dataDir });
  for (let i = 0; i < 30 && !fs.existsSync(path.join(dataDir, 'holidays.json')); i++) await wait(100);
  assert.ok(offline.hits.filter((u) => u.startsWith('/holidays')).length > before, '應該向本機假休市表查詢');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'holidays.json'), 'utf8')), { '2026-12-25': '測試用休市日' });
  assert.deepEqual((await app.post('/api/pins', { codes: ['2330'] })).codes, ['2330']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'pins.json'), 'utf8')), { codes: ['2330'] });
  assert.ok(!fs.existsSync(path.join(app.dir, 'data/pins.json')), 'app 自己的 data/ 不應被寫入');
  assert.ok(fs.existsSync(path.join(dataDir, '.token')), '手機金鑰也跟著資料夾走');
  // 範例資料仍從 app 的 data/ 讀
  assert.equal((await app.get('/data/today.sample.json')).stocks.length > 0, true);
  assert.equal((await app.get('/api/status')).data.sample, true);
});

test.after(async () => {
  offlineServer.close();
  // Windows 要等子行程真的結束，才刪得掉它的工作資料夾
  await Promise.all(
    procs.map((p) => p.exitCode !== null || p.signalCode ? null : new Promise((r) => p.on('exit', r).kill())),
  );
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // 保險：還在監聽的測試用伺服器與 TCP 連線一律關掉。Windows 上偶爾會留下來，測試全部通過卻一直不結束（CI 卡到逾時）。
  // 不動 stdout／stderr 這類管線，測試結果要靠它們回報；有清到東西就印出來，方便追查是誰沒關。
  const leaked = [];
  for (const h of process._getActiveHandles()) {
    if (h instanceof net.Server && h.listening) {
      leaked.push(`server :${h.address()?.port}`);
      h.closeAllConnections?.();
      h.close();
    } else if (h instanceof net.Socket && h.remotePort && !h.destroyed) {
      leaked.push(`socket -> :${h.remotePort}`);
      h.destroy();
    }
  }
  if (leaked.length) console.log(`# 收尾時關掉殘留的連線：${leaked.join(', ')}`);
});

test('選股策略符合很多檔：用 offset 往後翻到全部；超過上限就停下並警告', async () => {
  const total = { RevYoYContGrow: 45, MajorHoldContBuy: 200 };
  const page = (key, offset = 0) =>
    Array.from({ length: Math.min(20, total[key] - offset) }, (_, i) => ({ 股號: String(2000 + offset + i), 股名: `股${offset + i}`, 收盤價: '10元' }));
  const mock = await mockMcp({
    list_strategies: () => ({ result: Object.keys(total).map((k) => ({ 策略: k, trick_key: k, 說明: k })) }),
    run_strategy: (a) => (total[a.trick_key] ? { 符合檔數: total[a.trick_key], 清單: page(a.trick_key, a.offset || 0) } : { 符合檔數: 0, 清單: [] }),
    stock_health: (a) => health(a.stock),
  });
  const warnings = [];
  const client = await connect({ url: mock.url, appName: 'test' });
  const picks = await smartPicks(client, [], () => {}, warnings);
  const calls = (k) => mock.calls.filter((c) => c.name === 'run_strategy' && c.args.trick_key === k).map((c) => c.args.offset ?? 0);
  assert.deepEqual(calls('RevYoYContGrow'), [0, 20, 40]);
  assert.deepEqual(calls('MajorHoldContBuy'), [0, 20, 40]);
  assert.equal(warnings.filter((w) => /符合的股票很多，每個策略只取前 60 檔/.test(w)).length, 1);
  assert.ok(Array.isArray(picks));
  await client.close();
  mock.close();
});

test('資料來源只提供前 20 檔的策略：看到說明就不再翻頁，警示寫明是資料來源截斷、列出策略名與取得檔數', async () => {
  const total = { KeyRatesContGrow: 64, RoeGrow: 50, SMABullAlign: 45 };
  const name = { KeyRatesContGrow: '三率三升', RoeGrow: 'ROE成長', SMABullAlign: '多頭排列' };
  const row = (i) => ({ 股號: String(3000 + i), 股名: `股${i}`, 收盤價: '10元' });
  const mock = await mockMcp({
    list_strategies: () => ({ result: Object.keys(total).map((k) => ({ 策略: name[k], trick_key: k, 說明: k })) }),
    run_strategy: (a) => {
      const k = a.trick_key, off = a.offset || 0;
      if (!total[k]) return { 符合檔數: 0, 清單: [] };
      // 三率三升：第一頁就寫明只提供前 20 檔；ROE成長：沒寫，但往後翻是空的
      if (k === 'KeyRatesContGrow') return { 符合檔數: 64, 說明: '資料只提供前 20 檔（此策略共 64 檔符合）', 清單: off ? [] : Array.from({ length: 20 }, (_, i) => row(i)) };
      if (k === 'RoeGrow') return { 符合檔數: 50, 清單: off ? [] : Array.from({ length: 20 }, (_, i) => row(100 + i)) };
      return { 符合檔數: 45, 清單: Array.from({ length: Math.min(20, 45 - off) }, (_, i) => row(200 + off + i)) };
    },
    stock_health: (a) => ({ 股票: a.stock, 健檢日期: '2026/12/4', 總分: '17/30', 面向: [{ 面向: '籌碼面', 分數: '6/10' }, { 面向: '技術面', 分數: '2/10' }, { 面向: '基本面', 分數: '9/10' }], 總評: 'x' }),
  });
  const warnings = [];
  const client = await connect({ url: mock.url, appName: 'test' });
  await smartPicks(client, [], () => {}, warnings);
  const calls = (k) => mock.calls.filter((c) => c.name === 'run_strategy' && c.args.trick_key === k).map((c) => c.args.offset ?? 0);
  assert.deepEqual(calls('KeyRatesContGrow'), [0], '寫明只提供前 N 檔就不再花點數翻頁');
  assert.deepEqual(calls('RoeGrow'), [0, 20], '沒寫明時翻一次發現是空的就停');
  assert.deepEqual(calls('SMABullAlign'), [0, 20, 40], '一般策略照常翻完');
  const src = warnings.filter((w) => /資料來源只提供前面一部分/.test(w));
  assert.equal(src.length, 1, warnings.join('\n'));
  assert.match(src[0], /三率三升（20／64 檔）/);
  assert.match(src[0], /ROE成長（20／50 檔）/);
  assert.ok(!warnings.some((w) => /只取前 60 檔/.test(w)), '資料來源截斷不能誤報成我們自己只取前 60 檔');
  await client.close();
  mock.close();
});

test('自選股看盤：補價、走勢紀錄、前端檔案送得出來', async () => {
  const rows = [{ c: '2330', d: '20261209', z: '-', y: '2130', v: '14672', b: '2115_2110_', g: '1_1_', f: '1_1_', t: '12:56:30' }];
  const mis = http.createServer((req, res) => res.end(JSON.stringify({ msgArray: rows })));
  const port = await listen(mis);
  const app = await start({ TWSE_URL: `http://127.0.0.1:${port}/x` }, [], { config: { liveQuotes: true } });
  for (const f of ['watch.js', 'watch.css']) assert.equal((await fetch(`${app.base}/${f}`)).status, 200, f);
  const w = await app.get('/api/watch?codes=2330');
  assert.equal(w.rows[0].z, '2115');
  assert.equal(w.rows[0].zs, 'bid');
  assert.deepEqual(w.series['2330'], []);
  mis.close();
  const bad = await fetch(`${app.base}/api/watch?codes=2330`);
  assert.equal(bad.status, 502);
});

test('精選股：最多 12 檔、代號要合法、存了重開還在', async () => {
  const app = await start();
  assert.deepEqual((await app.get('/api/pins')).codes, []);
  assert.equal((await app.post('/api/pins', { codes: ['2330', '2454', '2330'] })).codes.length, 2);
  assert.equal((await app.post('/api/pins', { codes: Array.from({ length: 13 }, (_, i) => String(1000 + i)) })).status, 400);
  assert.equal((await app.post('/api/pins', { codes: ['2330; DROP'] })).status, 400);
  assert.deepEqual((await app.get('/api/pins')).codes, ['2330', '2454']);
});

test('貼回授權網址：沒有等待中的登入就明確拒絕，不會悄悄成功', async () => {
  const app = await start({ STOCKTOOLS_DOCKER: '1' });
  const r = await app.post('/api/login/paste', { text: 'http://127.0.0.1:8788/callback?code=abc123_DEF-456789xyz' });
  assert.ok(r.status >= 400, `應該被拒，實際 ${r.status}`);
  assert.match(r.error || r.message || '', /沒有等待授權/);
});

test('登入後自動更新的判斷：沒資料、超過 12 小時、壞日期要更新；剛更新過不重跑', async () => {
  const { needsFirstBuild } = await import('../lib/build.mjs');
  const now = Date.parse('2026-12-09T08:00:00Z');
  assert.equal(needsFirstBuild(null, now), true);
  assert.equal(needsFirstBuild({ generated: 'abc' }, now), true);
  assert.equal(needsFirstBuild({}, now), true);
  assert.equal(needsFirstBuild({ generated: '2026-12-08T19:00:00Z' }, now), true);
  assert.equal(needsFirstBuild({ generated: '2026-12-09T02:00:00Z' }, now), false);
});

test('有更新來源：向 GitHub 查最新 Release，比目前版本新就標示有新版', async () => {
  const seen = [];
  const gh = http.createServer((q, s) => (seen.push(q.url), s.end(JSON.stringify({ tag_name: 'v9.9.9', html_url: 'https://example.test/r' }))));
  const port = await listen(gh);
  const app = await start({ GH_API: `http://127.0.0.1:${port}`, STOCKTOOLS_REPO: 'wistock/twstock-tools' });
  const v = await app.get('/api/version');
  assert.deepEqual(seen, ['/repos/wistock/twstock-tools/releases/latest']);
  assert.equal(v.repo, true);
  assert.equal(v.latest, '9.9.9');
  assert.equal(v.newer, true);
  gh.close();
});

test('預設更新來源就是 package.json 的 repository（公開 repo）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
  assert.match(pkg.repository.url, /github\.com\/wistock\/twstock-tools\.git$/);
  assert.match(fs.readFileSync(path.join(APP, 'server.mjs'), 'utf8'), /STOCKTOOLS_REPO !== undefined/);
});

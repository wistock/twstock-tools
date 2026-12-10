#!/usr/bin/env node
// 台股晴雨表（Market Barometer）伺服器：盤中戰情室＋選股健診室。共通部分（登入、金鑰、報價、AI、開機啟動）在 @stocktools/kit。
process.chdir(import.meta.dirname);
if (process.argv[2] === 'setup' || process.argv[2] === 'login') {
  await import(process.argv[2] === 'setup' ? './setup.mjs' : './scripts/login.mjs');
  process.exit(0);
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import {
  ACCESS_GUIDE, MCP_URL, DEFAULT_MCP_URL, misOthers, misWarning, setMisTool, createMarket, fetchHolidays, tradingSession, accessCode, accessGuide, toolLabel, accessToken, ask, currentLogo, resetLogo, saveLogo, call, chat, connect, createApp, extractJson, lanUrls,
  loadLLM, loggedIn, login, logout, printQr, qrSvg, quotes, sendJson, watchlist, createWatch,
} from '@stocktools/kit';
import { CHECK_STEP } from './lib/access-step.mjs';
import { buildToday, needsFirstBuild } from './lib/build.mjs';
import { saveToday } from './lib/save.mjs';
import { createDataRefresher, createExplainSchedule, createHolidayRefresher, nextDataSlot } from './lib/schedule.mjs';
import { DATA_DIR, dataFile, sampleFile } from './lib/paths.mjs';
import { FULL_MARKET_NOTICE, LIVE_NOTICE, LIVE_PANES, OFF_MESSAGE, fullMarketChoice, fullMarketOn, liveQuotesOn } from './lib/live-quotes.mjs';

const llmConfig = () => loadLLM(dataFile('config.json'));
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const PKG = readJson('package.json', {});
const APP_NAME = 'Market Barometer'; // MCP 授權畫面、資料夾英文名、頁面標題「台股晴雨表」都是同一個工具
// 更新來源：預設取 package.json 的 repository；STOCKTOOLS_REPO 可改成別的 owner/repo，設成空字串＝不檢查新版
const REPO = process.env.STOCKTOOLS_REPO !== undefined
  ? process.env.STOCKTOOLS_REPO
  : String(PKG.repository?.url || '').match(/github\.com\/([^/]+\/[^/.]+?)(?:\.git)?$/)?.[1];
const DEFAULT_LOGO = 'dashboard/icon.svg';
const DEFAULT_CMD = 'claude -p';
const MODES = ['default', '15', '30', 'manual'];
const MAX_PINS = 12;

fs.mkdirSync(DATA_DIR, { recursive: true });
let config = readJson(dataFile('config.json'), {});
let settings = readJson(dataFile('settings.json'), { mode: 'default' });
const PORT = +process.env.PORT || config.port || 8787;
const OPEN = process.argv.includes('--lan') || !!config.lan || process.env.HOST === '0.0.0.0';
const TOKEN = accessToken(dataFile('.token'));
const FORCED_OPEN = process.argv.includes('--lan') || process.env.HOST === '0.0.0.0';
// 「現在時間」：STOCKTOOLS_NOW（ISO 時間）可把時鐘撥到指定時刻後照常走，給測試與示範用（例如固定在盤中）。
const NOW_OFFSET = process.env.STOCKTOOLS_NOW ? Date.parse(process.env.STOCKTOOLS_NOW) - Date.now() : 0;
if (Number.isNaN(NOW_OFFSET)) throw new Error(`STOCKTOOLS_NOW 不是有效的時間：${process.env.STOCKTOOLS_NOW}`);
const now = () => new Date(Date.now() + NOW_OFFSET);

// ── 盤中即時報價（證交所）：預設關閉，關閉時整個程式不向證交所查詢報價 ──
const liveQuotes = () => liveQuotesOn(config);
const fullMarket = () => fullMarketOn(config);
const liveOff = () => ({ liveQuotes: false, state: 'off', message: OFF_MESSAGE });

// ── 盤中 AI 解說 ──
const sumLevels = (x) => (x || '').split('_').filter(Boolean).reduce((a, b) => a + +b, 0);
const LIVE_KEYS = ['gauge', 'race', 'pos', 'depth', 'flow', 'volume', 'ecg'];
let explaining = false;

function liveRow(stock, q) {
  if (!q || Number.isNaN(+q.z)) return null;
  const z = +q.z;
  const y = +q.y;
  return {
    code: stock.code,
    name: stock.name,
    price: z,
    pct: +(((z - y) / y) * 100).toFixed(2),
    limit: Math.abs(z - +q.u) < 0.005 ? '漲停' : Math.abs(z - +q.w) < 0.005 ? '跌停' : '',
    rangePos: +q.h > +q.l ? Math.round(((z - +q.l) / (+q.h - +q.l)) * 100) : 50,
    buyDepthPct: Math.round((sumLevels(q.g) / (sumLevels(q.g) + sumLevels(q.f) || 1)) * 100),
    volume: +q.v,
    avgVol: stock.avgVol,
  };
}

async function explain() {
  if (explaining) return { ok: false, error: '解說進行中' };
  explaining = true;
  try {
    if (!liveQuotes()) return { ok: false, error: OFF_MESSAGE };
    const llm = llmConfig();
    if (!llm) return { ok: false, error: '尚未設定 AI：請到設定頁選擇' };
    const data = readJson(dataFile('today.json'), readJson(sampleFile('today.sample.json'), { stocks: [] }));
    const q = await quotes([...data.stocks.map((s) => s.code), 't00']);
    const rows = data.stocks.map((s) => liveRow(s, q.find((k) => k.c === s.code))).filter(Boolean);
    if (!rows.length) return { ok: false, error: '目前沒有成交資料（未開盤或連線失敗）' };
    const index = q.find((k) => k.c === 't00');
    const indexPct = index && !Number.isNaN(+index.z) ? +(((+index.z - +index.y) / +index.y) * 100).toFixed(2) : null;
    const out = await ask(llm, `你是給台股散戶看的白話解說員。根據下面「這一刻」的盤中數字，只輸出一個 JSON（不要 markdown、不要其他文字），鍵為 gauge（大盤與清單漲跌、漲停跌停家數）、race（漲幅排名）、pos（現價在今日高低區間位置）、depth（五檔買賣力道，buyDepthPct 越高買方越多）、flow（主動買賣，若無資料請說明樣本不足）、volume（量能，volume 對照 avgVol）、ecg（整體走勢）。每個值 70 字以內、白話、不用術語、不給買賣建議、只描述現況。\n加權指數漲跌%：${indexPct}\n${JSON.stringify(rows)}`);
    const j = extractJson(out);
    const items = {};
    for (const k of LIVE_KEYS) if (typeof j[k] === 'string' && j[k]) items[k] = [...j[k]].slice(0, 70).join('');
    if (!Object.keys(items).length) throw new Error('AI 回傳格式不正確');
    fs.writeFileSync(dataFile('live-ai.json'), JSON.stringify({ at: new Date().toISOString(), dataTime: index?.t, items }));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 100) };
  } finally {
    explaining = false;
  }
}

setMisTool('台股晴雨表');

// ── 休市表與解說排程 ──
// 休市表每天重抓（失敗每小時重試）；解說只在交易日執行（週末與國定假日都不叫 AI）。預設 09:05 與 13:35 各一次。
let holidays = readJson(dataFile('holidays.json'), {});
// 休市表是證交所公開的行事曆（openapi.twse.com.tw），不是盤中報價，不受即時報價開關影響。
const refreshHolidays = createHolidayRefresher({
  now,
  load: () => fetchHolidays(dataFile('holidays.json')),
  onUpdate: (h) => (holidays = h),
  log: (m) => console.log(`⚠ ${m}`),
});
const explainTick = createExplainSchedule({
  now,
  holidays: () => holidays,
  mode: () => settings.mode,
  enabled: () => liveQuotes() && !!llmConfig(),
  run: async () => {
    const r = await explain();
    console.log(r.ok ? 'AI 解說已更新' : `AI 解說失敗：${r.error}`);
  },
});
// Wistock 資料：開啟時、每個交易日 22:40 後、隔天開機時自動更新（不等使用者按「更新資料」）
const dataTick = createDataRefresher({
  now,
  holidays: () => holidays,
  enabled: loggedIn,
  busy: () => job.running,
  generated: () => readJson(dataFile('today.json'), null)?.generated,
  run: () => runBuild(),
  // 帳號沒開通或權限不足時，重試也不會成功，拉長到 6 小時
  retryMs: () => (accessIssue ? 6 * 3_600_000 : 30 * 60_000),
});
const scheduleTick = async () => {
  await refreshHolidays();
  dataTick();
  await explainTick();
};

// ── 大盤狀況（共用元件）──
const market = createMarket({
  dir: DATA_DIR,
  watchlist: () => readJson(dataFile('today.json'), readJson(sampleFile('today.sample.json'), { stocks: [] })).stocks.map((s) => s.code),
  fullMarket,
  enabled: liveQuotes,
  holidays: () => holidays,
  now,
});
// 知道上市／上櫃就只查一個頻道（大盤掃描每天抓一次的股票清單；沒有就兩邊都查）
let exMap = readJson(dataFile('stocks.json'), {}).stocks || {};
const watch = createWatch({
  dir: DATA_DIR,
  now,
  exchangeOf: (c) => {
    if (!exMap[c]) exMap = readJson(dataFile('stocks.json'), {}).stocks || exMap;
    return exMap[c]?.ex || null;
  },
});
const KIT_WEB = path.join(path.dirname(fileURLToPath(import.meta.resolve('@stocktools/kit'))), '..', 'web');

// ── Wistock ──
// 最近一次實際呼叫的權限結果 {code, tool}；成功一次就清掉，不沿用舊紀錄。
let accessIssue = readJson(dataFile('today.json'), {}).access || null;
// 某個工具呼叫成功：只清掉「同一個工具」的權限問題（完全沒開通的話，任何成功都代表已開通）。
// 選股策略沒權限時，讀自選股成功不能把選股的引導一起清掉。
const clearAccess = (tool) => {
  if (accessIssue && (accessIssue.code === 'mcp_not_enabled' || accessIssue.tool === tool)) accessIssue = null;
};
// 存「連線中的 promise」而不是連好的 client：同時進來的請求共用同一條連線，不會各開一條、多的關不掉。
let clientP = null;
let client = null; // 已連上的那一個（狀態頁顯示用）
// 更新資料進行中不能關掉連線（其他請求出錯、重複登入都會呼叫到這裡，曾讓 21 個選股策略全部 Connection closed）；
// 先記下來，更新結束再關。登出與更新自己失敗時才強制關。
let resetPending = false;
const resetClient = (force = false) => {
  if (job.running && !force) {
    resetPending = true;
    return;
  }
  const p = clientP;
  clientP = null;
  client = null;
  p?.then((c) => c.close()).catch(() => {});
};
async function mcp() {
  if (!clientP) {
    const p = connect({ appName: APP_NAME }).then(
      (c) => {
        if (clientP === p) client = c;
        return c;
      },
      (e) => {
        if (clientP === p) clientP = null;
        throw e;
      },
    );
    clientP = p;
  }
  return clientP;
}

const job = { running: false, step: '', error: null, done: null, warnings: [], phase: '', progress: 0, total: 0, startedAt: 0, phaseStartedAt: 0 };
async function runBuild() {
  Object.assign(job, { running: true, step: '連線 Wistock', error: null, warnings: [], phase: '連線', progress: 0, total: 0, startedAt: Date.now(), phaseStartedAt: Date.now() });
  try {
    const today = await buildToday(await mcp(), {
      llm: llmConfig(),
      log: (s) => (job.step = s),
      progress: ({ phase, done, total }) => {
        if (phase !== job.phase) job.phaseStartedAt = Date.now();
        Object.assign(job, { phase, progress: done, total });
      },
    });
    saveToday(today);
    accessIssue = today.access;
    Object.assign(job, { done: new Date().toISOString(), step: '完成', warnings: today.warnings });
    return true;
  } catch (e) {
    job.error = String(e.message || e).slice(0, 200);
    if (e.access) accessIssue = e.access;
    else if (accessCode(job.error)) accessIssue = { code: accessCode(job.error), tool: 'stock_health' };
    resetClient(true);
    return false;
  } finally {
    job.running = false;
    if (resetPending) {
      resetPending = false;
      resetClient(true);
    }
  }
}
// 排程在 job／runBuild 宣告之後才啟動
scheduleTick();
setInterval(scheduleTick, 60_000).unref();

let loginState = null;
let submitPaste = null;
async function startLogin() {
  if (!loginState || loginState.error || loginState.done) {
    const state = (loginState = { url: null, done: false, error: null });
    login({
      appName: APP_NAME,
      onPaste: (fn) => (submitPaste = fn),
      log: (m) => (state.url = String(m).match(/https?:\/\/\S+/)?.[0] ?? state.url),
    }).then(
      () => {
        state.done = true;
        accessIssue = null;
        resetClient();
        if (needsFirstBuild(readJson(dataFile('today.json'), null)) && !job.running) runBuild();
      },
      (e) => (state.error = String(e.message).slice(0, 150)),
    );
  }
  for (let i = 0; i < 40 && !loginState.url && !loginState.done && !loginState.error; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  return loginState;
}

// ── 權限檢查：逐一實際呼叫（唯讀），把伺服器原始回覆給使用者看 ──
const CHECKS = [
  ['list_watchlist', {}],
  ['stock_health', { stock: '台積電' }],
  ['stock_angle', { stock: '台積電', facet: '籌碼' }],
  ['list_strategies', {}],
  ['run_strategy', { trick_key: 'SMABullAlign' }],
];
async function diagnose() {
  const m = await mcp();
  const results = [];
  for (const [tool, args] of CHECKS) {
    try {
      await call(m, tool, args);
      results.push({ tool, label: toolLabel(tool), ok: true, message: '可以使用' });
      clearAccess(tool);
    } catch (e) {
      results.push({ tool, label: toolLabel(tool), ok: false, message: String(e.raw || e.message).slice(0, 200) });
      if (e.needAccess && tool === 'list_watchlist') accessIssue = { code: e.code, tool };
    }
  }
  return { at: new Date().toISOString(), results };
}

// ── 設定與版本 ──
const configView = () => ({
  kind: config.llm?.baseUrl ? 'url' : config.llm?.cmd ? 'cmd' : 'none',
  cmd: config.llm?.cmd || '',
  baseUrl: config.llm?.baseUrl || '',
  model: config.llm?.model || '',
  hasKey: !!config.llm?.apiKey,
  lan: !!config.lan,
  envLLM: !!process.env.LLM_BASE_URL,
});

// 網頁只能選「Claude Code」這一個固定指令；自訂指令請用環境變數 EXPLAIN_CMD（避免網頁變成任意指令入口）。
function nextConfig(b) {
  const next = { ...config };
  if (b.kind === 'none') delete next.llm;
  else if (b.kind === 'cmd') next.llm = { cmd: DEFAULT_CMD };
  else if (b.kind === 'url') {
    const sameUrl = String(b.baseUrl || '') === config.llm?.baseUrl;
    next.llm = {
      baseUrl: String(b.baseUrl || ''),
      model: String(b.model || ''),
      apiKey: b.apiKey || (sameUrl ? config.llm.apiKey : '') || '',
    };
  }
  if ('lan' in b) next.lan = !!b.lan;
  if ('liveQuotes' in b) next.liveQuotes = b.liveQuotes === true;
  return next;
}

const version = { checkedAt: 0, latest: null, url: null };
const compareVersion = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
async function checkVersion() {
  const enabled = !!REPO && !REPO.includes('YOUR_GITHUB_USER');
  if (enabled && Date.now() - version.checkedAt > 43_200_000) {
    version.checkedAt = Date.now();
    try {
      const r = await fetch(`${process.env.GH_API || 'https://api.github.com'}/repos/${REPO}/releases/latest`, {
        headers: { 'user-agent': 'market-barometer', accept: 'application/vnd.github+json' },
      });
      if (r.ok) {
        const j = await r.json();
        version.latest = String(j.tag_name || '').replace(/^v/, '');
        version.url = j.html_url;
      }
    } catch {
      // 查不到新版不影響使用
    }
  }
  return {
    current: PKG.version,
    latest: version.latest,
    url: version.url,
    repo: enabled,
    newer: !!version.latest && compareVersion(version.latest, PKG.version) > 0,
  };
}

function status() {
  // setup 精靈可能在執行中改了設定檔
  config = readJson(dataFile('config.json'), config);
  const today = readJson(dataFile('today.json'), null);
  const d = today || readJson(sampleFile('today.sample.json'), {});
  return {
    version: PKG.version,
    now: Date.now(),
    login: loggedIn(),
    connected: !!client,
    dataGenerated: today?.generated || null,
    nextAutoUpdate: nextDataSlot(holidays, now())?.toISOString() || null,
    llm: configView().kind,
    llmLabel: config.llm?.baseUrl ? `${config.llm.model || '網址型'}` : config.llm?.cmd ? 'Claude Code' : '',
    open: OPEN,
    access: accessGuide(accessIssue, { checkStep: CHECK_STEP }),
    restartNeeded: !FORCED_OPEN && !!config.lan !== OPEN,
    guide: ACCESS_GUIDE,
    customLogo: currentLogo(DEFAULT_LOGO, DATA_DIR).custom,
    supervised: !!process.env.STOCKTOOLS_SUPERVISED,
    port: PORT,
    session: tradingSession(holidays, now()),
    misWarning: misWarning(misOthers()),
    testSite: MCP_URL !== DEFAULT_MCP_URL,
    mcpHost: new URL(MCP_URL).hostname,
    liveQuotes: liveQuotes(),
    fullMarket: fullMarket(),
    fullMarketChoice: fullMarketChoice(config),
    liveNotice: { ...LIVE_NOTICE, panes: LIVE_PANES, fullMarket: FULL_MARKET_NOTICE },
    job,
    data: { date: d.date, generated: d.generated, sample: !today, aiBy: d.aiBy, warnings: d.warnings, count: d.stocks?.length || 0 },
  };
}

function writeConfig() {
  fs.writeFileSync(dataFile('config.json'), JSON.stringify(config, null, 1), { mode: 0o600 });
}

function restart() {
  setTimeout(() => {
    if (process.env.STOCKTOOLS_SUPERVISED) process.exit(42);
    spawn(process.execPath, process.argv.slice(1), {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, STOCKTOOLS_RESTART: '1' },
    }).unref();
    process.exit(0);
  }, 400);
}

const routes = {
  'GET /api/status': ({ priv }) => ({ ...status(), priv }),
  'GET /api/version': () => checkVersion(),
  'GET /api/watchlist': async () => {
    const items = await watchlist(await mcp());
    clearAccess('list_watchlist');
    return { items };
  },
  'POST /api/diagnose': () => diagnose(),
  // 精選股（人工挑的最多 12 檔）：存在本機，手機與電腦看到同一份
  'GET /api/pins': () => ({ codes: readJson(dataFile('pins.json'), { codes: [] }).codes || [], max: MAX_PINS }),
  'POST /api/pins': async ({ res, body }) => {
    const codes = [...new Set(((await body()).codes || []).map(String))];
    if (codes.length > MAX_PINS || codes.some((c) => !/^\w{3,6}$/.test(c))) return void res.writeHead(400).end('{"error":"bad request"}');
    fs.writeFileSync(dataFile('pins.json'), JSON.stringify({ codes }));
    return { codes, max: MAX_PINS };
  },
  // 即時報價關著：回明確的「未開啟」狀態，不呼叫 market.view()（那會啟動查詢）
  'GET /api/market': () => (liveQuotes() ? { ...market.view(), warning: misWarning(misOthers()) } : liveOff()),
  'POST /api/market-scope': async ({ res, body }) => {
    const all = (await body()).all === true;
    config = readJson(dataFile('config.json'), config);
    if (!liveQuotes()) return void sendJson(res, { ...liveOff(), error: OFF_MESSAGE }, 409);
    config = { ...config, fullMarket: all };
    writeConfig();
    return market.view();
  },
  'GET /logo': ({ res }) => {
    const logo = currentLogo(DEFAULT_LOGO, DATA_DIR);
    res.writeHead(200, { 'content-type': logo.type, 'cache-control': 'no-cache' });
    res.end(fs.readFileSync(logo.file));
  },
  'GET /manifest.json': () => {
    const manifest = readJson('dashboard/manifest.json', {});
    const logo = currentLogo(DEFAULT_LOGO, DATA_DIR);
    return logo.custom ? { ...manifest, icons: [{ src: 'logo', sizes: 'any', type: logo.type }] } : manifest;
  },
  'POST /api/logo': async ({ body }) => {
    const b = await body();
    if (b.reset) resetLogo(DATA_DIR);
    else saveLogo(b.data, DATA_DIR);
    return { ok: true };
  },
  'POST /api/watchlist': async ({ res, body }) => {
    const b = await body();
    const stock = String(b.stock || '').slice(0, 40);
    if (!stock || !['add', 'remove'].includes(b.action)) return void res.writeHead(400).end('{"error":"bad request"}');
    const tool = b.action === 'add' ? 'add_to_watchlist' : 'remove_from_watchlist';
    const r = await call(await mcp(), tool, { stock });
    clearAccess(tool);
    return { ok: true, message: r['結果'] || r.result || r._raw || '完成' };
  },
  'POST /api/build': () => {
    if (!job.running) runBuild();
    return job;
  },
  'GET /api/settings': () => settings,
  'POST /api/settings': async ({ body }) => {
    const { mode } = await body();
    if (MODES.includes(mode)) {
      settings = { mode };
      fs.writeFileSync(dataFile('settings.json'), JSON.stringify(settings));
    }
    return settings;
  },
  'POST /api/explain': () => explain(),
  // 自選股看盤：補好價的報價＋每分鐘走勢（證交所有時只回「這一刻沒成交」，補價邏輯在 kit 的 createWatch）
  'GET /api/watch': async ({ res, url }) => {
    if (!liveQuotes()) return liveOff();
    try {
      return await watch.fetch((url.searchParams.get('codes') || '').split(',').slice(0, 400));
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `連不上證交所報價：${String(e.message).slice(0, 80)}` }));
    }
  },
  'GET /api/connect': () => ({ open: OPEN, urls: OPEN ? lanUrls(PORT, TOKEN).map((u) => ({ url: u, svg: qrSvg(u) })) : [] }),
  'GET /api/config': () => configView(),
  // 即時報價開關也走這裡（本機才有權限），立即生效：關掉時大盤查詢在下一輪停下，自選股看盤與解說排程也不再查
  'POST /api/config': async ({ body }) => {
    const b = await body();
    config = nextConfig(b);
    writeConfig();
    if (!liveQuotes()) market.stop();
    return { ok: true, restart: 'lan' in b && !!b.lan !== OPEN, liveQuotes: liveQuotes(), fullMarket: fullMarket() };
  },
  'POST /api/llm-test': async ({ body }) => {
    const b = await body();
    if (b.kind !== 'url') return { ok: false, message: '只有網址型（Ollama／LiteLLM 等）可以測試連線' };
    const saved = String(b.baseUrl) === config.llm?.baseUrl ? config.llm.apiKey : undefined;
    try {
      const m = await chat({ baseUrl: String(b.baseUrl), model: b.model, apiKey: b.apiKey || saved }, [
        { role: 'user', content: '只回答 OK' },
      ]);
      return { ok: true, message: String(m.content).slice(0, 40) };
    } catch (e) {
      return { ok: false, message: String(e.message).slice(0, 150) };
    }
  },
  'POST /api/login': async () => {
    const { url, done, error } = await startLogin();
    return { url, done, error };
  },
  'POST /api/login/paste': async ({ body }) => {
    const { text } = await body();
    if (!loginState || loginState.done || loginState.error || !submitPaste) throw new Error('目前沒有等待授權的登入，請先按「登入」');
    if (!submitPaste(text)) throw new Error('看不出授權碼：請把瀏覽器網址列「整段」貼上（開頭是 http://127.0.0.1:8788/callback?code=…）');
    return { ok: true };
  },
  'POST /api/logout': () => {
    logout();
    accessIssue = null;
    resetClient(true);
    return { ok: true };
  },
  'POST /api/autostart': async ({ res, body }) => {
    const { action } = await body();
    if (!['install', 'remove'].includes(action)) return void res.writeHead(400).end('{"error":"bad request"}');
    return new Promise((resolve) =>
      execFile(process.execPath, ['scripts/autostart.mjs', action], { timeout: 30_000 }, (e, out, err) =>
        resolve({ ok: !e, output: String(out || err || e?.message || '').slice(-400) }),
      ),
    );
  },
  'POST /api/shutdown': () => {
    setTimeout(() => process.exit(0), 400);
    return { ok: true };
  },
  'POST /api/restart': () => {
    restart();
    return { ok: true, supervised: !!process.env.STOCKTOOLS_SUPERVISED };
  },
};

const adminRoutes = [
  'GET /api/connect', 'GET /api/config', 'POST /api/config', 'POST /api/llm-test', 'POST /api/login', 'POST /api/login/paste',
  'POST /api/logout', 'POST /api/diagnose', 'POST /api/logo', 'POST /api/autostart', 'POST /api/shutdown', 'POST /api/restart',
];

// 只開放明列的檔案：data/ 裡有 AI 金鑰（config.json）與手機金鑰（.token）。
const STATIC = new Map([
  ['/', 'dashboard/index.html'],
  ['/admin', 'dashboard/admin.html'],
  ...['roadmap.json', 'wow.css', 'wow.js', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png']
    .map((f) => [`/${f}`, `dashboard/${f}`]),
  ...['market.js', 'market.css', 'watch.js', 'watch.css'].map((f) => [`/${f}`, path.join(KIT_WEB, f)]),
  ...['today.json', 'live-ai.json', 'history.jsonl'].map((f) => [`/data/${f}`, dataFile(f)]),
  ...['today.sample.json', 'history.sample.jsonl'].map((f) => [`/data/${f}`, sampleFile(f)]),
]);

let seenRemote = false;
const server = createApp({
  token: TOKEN,
  routes,
  adminRoutes,
  staticFile: (p) => STATIC.get(p) || null,
  onRemote: () => (seenRemote = true),
  onError: (e) => {
    const m = String(e.message || e);
    if (/尚未登入/.test(m)) return [401, m];
    if (/只接受|請小於/.test(m)) return [400, m];
    if (e.needAccess) {
      accessIssue = { code: e.code, tool: e.tool };
      return [403, m, { needAccess: true }];
    }
    if (/fetch failed|ENOTFOUND|ECONN/.test(m)) return [502, '連不上 Wistock，請檢查網路後再試'];
    resetClient();
    return [500, m.slice(0, 200)];
  },
});

const HOST = OPEN ? '0.0.0.0' : process.env.HOST || '127.0.0.1';
let retries = 0;
const listen = () => server.listen(PORT, HOST);
server.on('listening', banner);
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  if (process.env.STOCKTOOLS_RESTART && ++retries < 20) return setTimeout(listen, 500);
  console.error(`✗ 埠 ${PORT} 已被占用：可能已經開著另一個儀表板（先到 http://localhost:${PORT}/admin 關閉，或改用其他埠：設定環境變數 PORT=8790）`);
  process.exit(1);
});
listen();

function firewallHint() {
  if (process.platform === 'win32')
    return `     以系統管理員開 PowerShell：netsh advfirewall firewall add rule name="market-barometer" dir=in action=allow protocol=TCP localport=${PORT}`;
  if (process.platform === 'darwin') return '     系統設定 → 網路 → 防火牆 → 選項 → 允許 node 連入';
  return `     sudo ufw allow ${PORT}/tcp`;
}

function tunnel() {
  const c = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${PORT}`]);
  c.on('error', () => console.log('⚠ 找不到 cloudflared，請先安裝：https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/'));
  let got = false;
  c.stderr.on('data', (d) => {
    const m = !got && String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (!m) return;
    got = true;
    const u = `${m[0]}/?k=${TOKEN}`;
    console.log(`\n🌐 外網網址（有金鑰保護，請勿公開分享）：${u}`);
    printQr(u);
  });
  process.on('exit', () => c.kill());
}

async function banner() {
  console.log(`\n✅ 儀表板：http://localhost:${PORT}　　設定／自選股：http://localhost:${PORT}/admin　　關閉：設定頁按「完全關閉」或按 Ctrl+C`);
  if (!llmConfig()) console.log('ℹ 尚未設定 AI：到設定頁選擇（沒設定也能看，只是沒有 AI 解說）');
  if (!liveQuotes()) console.log(`ℹ 盤中即時報價（證交所）未開啟：盤中戰情室不會查詢報價；要開啟請到設定頁 http://localhost:${PORT}/admin#live`);
  if (!OPEN) console.log('📱 想用手機看？到設定頁勾選「允許區網手機連線」後重新啟動');
  else {
    const urls = lanUrls(PORT, TOKEN);
    if (!urls.length) console.log('⚠ 找不到區網 IP，請確認已連上 Wi-Fi／網路');
    urls.slice(0, 3).forEach((u) => console.log(`📱 手機（需同一個 Wi-Fi）：${u}`));
    if (urls[0]) await printQr(urls[0]);
    setTimeout(() => {
      if (seenRemote) return;
      console.log(`\n🔧 45 秒內沒有手機連進來，常見原因：\n  1) 手機和電腦不在同一個 Wi-Fi（或手機開著 VPN／行動數據優先）\n  2) 路由器開了「AP 隔離」或用訪客網路 → 換主要 Wi-Fi\n  3) 電腦防火牆擋住 ${PORT}：\n${firewallHint()}\n  4) 不在家也想看：加上 --tunnel（需 cloudflared），或用 Tailscale 的 IP`);
    }, 45_000).unref();
  }
  if (process.argv.includes('--tunnel')) tunnel();
}

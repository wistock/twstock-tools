// 示範影片與範例資料一律用虛構資料產生：起一個假的 Wistock MCP＋假的證交所，讓晴雨表照常更新，再錄影。
// 不需要帳號、不連外，也不會讀到你的 data/ 與授權檔（資料夾全部換成暫存的）。
// 用法：npm run demo              重錄 demo/demo.mp4、demo/demo.gif（需 npx playwright install chromium 與 ffmpeg）
//       npm run demo -- --sample  只重產 data/today.sample.json 與 data/history.sample.jsonl
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mockMcp, freePort, listen } from '@stocktools/kit/testing';

const APP = path.join(import.meta.dirname, '..');

// 固定種子：每次產出同一份資料
let seed = 20;
const rand = (lo, hi) => {
  seed = (seed * 48271) % 2147483647;
  return lo + (seed / 2147483647) * (hi - lo);
};
const r2 = (n) => Math.round(n * 100) / 100;

const WATCH = [
  ['D101', '示範電子', [8, 6, 9]],
  ['D102', '示範航運', [7, 8, 7]],
  ['D103', '示範半導體', [5, 4, 8]],
  ['D104', '示範光電', [4, 5, 5]],
  ['D105', '示範機電', [3, 3, 6]],
  ['D106', '示範生技', [2, 3, 2]],
];
const CANDIDATES = [['D201', '示範材料'], ['D202', '示範網通'], ['D203', '示範綠能']];
// 日期跟著錄影當天走，畫面才不會跳「資料很久沒更新」；股票與數值仍是固定的虛構資料
const TODAY = new Date();
const DAYS = [];
for (let d = new Date(TODAY); DAYS.length < 8;) {
  d.setDate(d.getDate() - 1);
  if (d.getDay() % 6) DAYS.unshift(d.toISOString().slice(0, 10));
}
const month = (back) => new Date(TODAY.getFullYear(), TODAY.getMonth() - back, 1);
const MONTHS = [8, 7, 6, 5, 4, 3, 2, 1].map((n) => `${month(n).getFullYear()}年${String(month(n).getMonth() + 1).padStart(2, '0')}月`);
const QUARTERS = [18, 15, 12, 9, 6, 3].map((n) => `${month(n).getFullYear()}Q${Math.floor(month(n).getMonth() / 3) + 1}`);
const LEVELS = ['低估價', '偏低價', '觀察價', '合理價', '偏高價', '高估價'];

const series = (keys, start, step) => {
  let v = start;
  return Object.fromEntries(keys.map((k) => [k, (v = r2(v * (1 + rand(-step, step * 1.4))))]));
};

function stockData([code, name, [chip, tech, fund]]) {
  const base = Math.round(rand(40, 400));
  const closes = series(DAYS, base, 0.03);
  const close = closes[DAYS.at(-1)];
  const levels = [0.55, 0.72, 0.9, 1.08, 1.26, 1.45].map((m) => r2(base * m));
  const major = r2(rand(45, 75));
  const flock = r2(rand(10, 30));
  const chart = (圖表, 項目, 數列) => ({ 圖表, 項目, 數列 });
  return {
    health: {
      股票: name,
      健檢日期: DAYS.at(-1).replaceAll('-', '/'),
      總分: `${chip + tech + fund}/30`,
      面向: [{ 面向: '籌碼面', 分數: `${chip}/10` }, { 面向: '技術面', 分數: `${tech}/10` }, { 面向: '基本面', 分數: `${fund}/10` }],
      總評: '示範資料',
    },
    籌碼: {
      圖表數列: [
        chart('大戶與羊群', '大戶持股', { [DAYS[2]]: major, [DAYS.at(-1)]: r2(major + rand(-1, 1.5)) }),
        chart('大戶與羊群', '羊群持股', { [DAYS[2]]: flock, [DAYS.at(-1)]: r2(flock + rand(-1.5, 1)) }),
      ],
    },
    估值: {
      圖表數列: [
        ...LEVELS.map((n, i) => ({ 圖表: '本益比河流圖', 項目: n, 整段相同: { 值: levels[i] } })),
        chart('本益比河流圖', '收盤價', closes),
      ],
      '河流位階（程式依收盤與價位算好）': [`收盤 ${close} 落在本益比河流「${close < levels[2] ? '偏低到觀察' : '觀察到合理'}」區（示範）`],
    },
    獲利成長: {
      圖表數列: [
        chart('營收概況', '月營收', series(MONTHS, rand(300, 2000), 0.08)),
        chart('營收概況', '營收YOY', Object.fromEntries(MONTHS.map((m) => [m, r2(rand(-15, 70))]))),
        chart('營收概況', '營收MOM', Object.fromEntries(MONTHS.map((m) => [m, r2(rand(-8, 15))]))),
        chart('每股盈餘概況', 'EPS', series(QUARTERS, rand(1, 6), 0.12)),
        chart('每股盈餘概況', 'EPS(YOY)', Object.fromEntries(QUARTERS.map((q) => [q, r2(rand(-10, 50))]))),
      ],
    },
  };
}

const DATA = Object.fromEntries(
  [...WATCH, ...CANDIDATES.map(([c, n], i) => [c, n, [[8, 7, 8], [6, 8, 7], [7, 5, 6]][i]])].map((s) => [s[1], stockData(s)]),
);

// 策略名單：D2xx 同時出現在不同類別，智能選股才有結果
const PICKED = {
  RevYoYContGrow: [0, 1], KeyRatesContGrow: [0], RoeGrow: [1], MajorHoldContBuy: [0, 2], FIIITrustContBuy: [0, 1],
  SMABullAlign: [1, 2], PERUnderEst: [2], BBandOverbought: [1],
};
const STRATEGY_NAMES = {
  RevYoYContGrow: '月營收高成長', KeyRatesContGrow: '三率連續成長', RoeGrow: 'ROE成長', MajorHoldContBuy: '大戶連買股',
  FIIITrustContBuy: '外資投信連買', SMABullAlign: '多頭排列', PERUnderEst: '本益比低估', BBandOverbought: '布林超買',
};

const tools = {
  list_watchlist: () => ({ 自選股: WATCH.map(([股號, 股名]) => ({ 股號, 股名 })) }),
  stock_health: (a) => DATA[a.stock].health,
  stock_angle: (a) => DATA[a.stock][a.facet],
  list_strategies: () => ({ result: Object.entries(STRATEGY_NAMES).map(([k, n]) => ({ 策略: n, trick_key: k, 說明: `${n}（示範）` })) }),
  run_strategy: (a) => ({
    清單: (PICKED[a.trick_key] || []).map((i) => ({ 股號: CANDIDATES[i][0], 股名: CANDIDATES[i][1], 類股: '示範類股', 收盤價: `${100 + i * 40}元` })),
  }),
};

async function main() {
  const sampleOnly = process.argv.includes('--sample');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barometer-demo-'));
  const offline = http.createServer((q, s) => {
    s.setHeader('content-type', 'application/json');
    s.end(q.url.startsWith('/mis') ? '{"msgArray":[]}' : '[]');
  });
  const off = `http://127.0.0.1:${await listen(offline)}`;
  const mock = await mockMcp(tools);
  // 假授權：畫面顯示「已登入」。檔名依 MCP 主機名稱
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'oauth-127.0.0.1.json'), JSON.stringify({ tokens: { access_token: 'demo', token_type: 'Bearer' } })); // pragma: allowlist secret（假授權）
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: APP,
    stdio: 'ignore',
    env: {
      ...process.env, PORT: String(port), STOCKTOOLS_HOME: home, STOCKTOOLS_DATA_DIR: tmp, WISTOCK_MCP_URL: mock.url,
      LLM_BASE_URL: '', EXPLAIN_CMD: '', STOCKTOOLS_REPO: '', TWSE_URL: `${off}/mis`, STOCK_LIST_URL: `${off}/list`,
      HOLIDAY_URL: `${off}/holidays`, GH_API: `${off}/gh`,
    },
  });
  try {
    const status = () => fetch(`${base}/api/status`).then((r) => r.json());
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 100 && !(await status().catch(() => null)); i++) await wait(100);
    await fetch(`${base}/api/build`, { method: 'POST', body: '{}' });
    const today = path.join(tmp, 'today.json');
    for (let i = 0; i < 300 && ((await status()).job.running || !fs.existsSync(today)); i++) await wait(200);
    const built = JSON.parse(fs.readFileSync(today, 'utf8'));
    if (built.stocks.length !== WATCH.length || !built.picks.length || built.warnings.length) {
      throw new Error(`示範資料沒有完整建出來：${built.stocks.length} 檔、選股 ${built.picks.length} 檔、${built.warnings.join('；')}`);
    }
    if (sampleOnly) writeSample(built);
    else await run(process.execPath, ['scripts/record-demo.mjs', base]);
  } finally {
    server.kill();
    mock.close();
    offline.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function writeSample(built) {
  const sample = { sample: true, date: built.date, market: built.market, stocks: built.stocks, picks: built.picks };
  fs.writeFileSync(path.join(APP, 'data/today.sample.json'), `${JSON.stringify(sample, null, 1)}\n`);
  const history = DAYS.slice(-4).map((date, i) => JSON.stringify({
    date,
    market: built.market.score - 3 + i,
    stocks: built.stocks.slice(0, 3).map((s) => ({ code: s.code, v: ['可關注', '觀望', '小心'][s.opp - s.risk > 10 ? 0 : s.risk - s.opp > 10 ? 2 : 1], close: s.trend.at(i - 4) })),
  }));
  fs.writeFileSync(path.join(APP, 'data/history.sample.jsonl'), `${history.join('\n')}\n`);
  console.log('已重產 data/today.sample.json、data/history.sample.jsonl（虛構資料）');
}

const run = (cmd, args) => new Promise((resolve, reject) => {
  spawn(cmd, args, { cwd: APP, stdio: 'inherit' }).on('exit', (code) => (code ? reject(new Error(`錄影失敗（結束碼 ${code}）`)) : resolve()));
});

await main();

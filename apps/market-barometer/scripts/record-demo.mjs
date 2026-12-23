// 錄示範影片：對晴雨表做真實操作錄影，畫面上的股票與數值全部虛構。
// 不要直接跑這支——用 npm run demo（scripts/demo-synthetic.mjs 會起假資料源再呼叫它），公開的影片不得含真實行情或個股資料。
// 錄完會接著跑 encode-demo.mjs 產生 demo.mp4（有配樂）與 demo.gif
// 想拍到盤中戰情室要在交易時段（09:00～13:30）錄，並在設定頁開啟「盤中即時報價」。
// 每一幕下方的字幕標出這張圖用的是哪一支 Wistock MCP 工具。
import { chromium } from 'playwright';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const OUT = process.env.DEMO_OUT || 'demo';
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.webm')) fs.rmSync(`${OUT}/${f}`);

const W = 1200, H = 760;
const b = await chromium.launch();
const c = await b.newContext({ colorScheme: 'dark', viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
const p = await c.newPage();
const T0 = Date.now(), cues = []; // 轉場時間點（秒），給配樂對拍用
const cue = (kind) => cues.push({ t: (Date.now() - T0) / 1000, kind });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));

await p.addInitScript(() => {
  localStorage.seen = 1; // 不跳新手導覽
  addEventListener('DOMContentLoaded', () => {
    const tag = document.createElement('div');
    tag.textContent = '示範資料：股票與數值皆虛構';
    tag.style.cssText = 'position:fixed;right:10px;top:8px;z-index:10001;padding:4px 10px;border-radius:6px;background:#b91c1c;color:#fff;font:600 15px system-ui,"Noto Sans TC",sans-serif;pointer-events:none';
    document.body.append(tag);
    const st = document.createElement('style');
    // 錄影用：隱藏開發用的「資料來源站台」標籤；加上字幕條與片頭片尾卡
    st.textContent = `#testTag,#misWarn{display:none!important}
#demoCap{position:fixed;left:0;right:0;bottom:0;z-index:9999;padding:12px 18px 14px;background:linear-gradient(transparent,#000d 30%);color:#fff;font:600 19px/1.45 system-ui,"Noto Sans TC",sans-serif;text-align:center;transition:opacity .3s;pointer-events:none}
#demoCap small{display:block;font:500 14px/1.4 ui-monospace,Menlo,monospace;color:#ffd75e;margin-top:3px}
#demoCard{position:fixed;inset:0;z-index:10000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(circle at 50% 40%,#1b2a4a,#070b14 70%);color:#fff;font-family:system-ui,"Noto Sans TC",sans-serif;text-align:center;transition:opacity .5s}
#demoCard h1{font-size:46px;margin:0}#demoCard p{font-size:21px;margin:0;color:#c9d4ea;max-width:900px;line-height:1.6}#demoCard code{color:#ffd75e;font-size:22px}`;
    document.head.append(st);
  });
});

const wait = (ms) => p.waitForTimeout(ms);
async function cap(text, tool) {
  cue('cap');
  await p.evaluate(([t, s]) => {
    let d = document.getElementById('demoCap');
    if (!d) { d = document.createElement('div'); d.id = 'demoCap'; document.body.append(d); }
    d.innerHTML = '';
    d.append(t);
    if (s) { const m = document.createElement('small'); m.textContent = s; d.append(m); }
    d.style.opacity = 1;
  }, [text, tool || '']);
}
async function card(title, lines, ms) {
  cue('card');
  await p.evaluate(([t, ls]) => {
    const d = document.createElement('div'); d.id = 'demoCard';
    const h = document.createElement('h1'); h.textContent = t; d.append(h);
    for (const l of ls) { const e = document.createElement(l.startsWith('`') ? 'code' : 'p'); e.textContent = l.replace(/`/g, ''); d.append(e); }
    document.body.append(d);
  }, [title, lines]);
  await wait(ms);
  await p.evaluate(() => { const d = document.getElementById('demoCard'); d.style.opacity = 0; setTimeout(() => d.remove(), 500); });
  await wait(500);
}
const block = (t) => p.locator('.blk h2', { hasText: t }).first(); // 用圖的標題定位
// 把該區塊的頂端捲到分頁列下方（頁首的分頁列會固定在上方，約 110px）
async function show(t, dy = 0) {
  await block(t).evaluate((el, off) => {
    // 頁面是 body 在捲動（不是 window），直接算位置捲過去，不用平滑捲動
    const sc = [document.body, document.scrollingElement].find((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== 'visible') || document.scrollingElement;
    sc.scrollTo({ top: el.getBoundingClientRect().top + sc.scrollTop + off, behavior: 'instant' });
  }, -110 + dy);
  await wait(400);
}

const live = (await (await fetch(BASE + '/api/status')).json());
const session = live.session; // 'open' 盤中、其他為盤前盤後
await p.goto(BASE + '/#review');
await p.waitForSelector('.fc', { timeout: 30000 });
await wait(500);

await card('台股晴雨表', ['用 Wistock MCP 做出來的開源範例', '你的自選股 × Wistock 的健檢、籌碼、估值、選股資料', '`chat.wistock.ai/mcp`'], 1900);

await cap('每天開盤前 1 分鐘：讀你的 Wistock 自選股，逐檔健檢後給出「市場天氣」', 'list_watchlist → stock_health（總分＋基本面／技術面／籌碼面）');
await wait(1800);
await p.locator('#uv').scrollIntoViewIfNeeded(); await wait(300);
await cap('健檢三面向分數直接換算成「機會／風險」星圖', 'stock_health');
const box = await p.locator('#uv').boundingBox();
await p.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.45, { steps: 6 }); await wait(1300);

await show('羊群');
await cap('大戶 vs 散戶持股：誰在進、誰在出，一支工具整理好', 'stock_angle(facet="籌碼")');
await wait(2100);
await show('股價貴不貴');
await cap('本益比河流：現價落在自己歷史區間的哪一段', 'stock_angle(facet="估值")');
await wait(1900);
await show('業績熱力圖');
await cap('月營收年增熱力圖：哪幾檔業績正在加速', 'stock_angle(facet="獲利成長")');
await wait(1600);

await p.evaluate(() => { document.body.scrollTo({ top: 0, behavior: 'instant' }); scrollTo(0, 0); });
await p.locator('#sub-b-picks').click(); await wait(500);
await cap('智能選股：同時跑多支 Wistock 量化策略，取交集、扣掉警示，再逐檔健檢', 'list_strategies → run_strategy ×N → stock_health');
await wait(500); await show('智能複合選股'); await wait(1100);

await p.evaluate(() => { document.body.scrollTo({ top: 0, behavior: 'instant' }); scrollTo(0, 0); });
await p.locator('#tab-live').click(); await wait(500);
if (session === 'open') {
  await cap('盤中戰情室（選用）：你的電腦直接向證交所查即時報價，預設關閉、自己開啟', '證交所 基本市況報導（非 Wistock MCP）');
  await wait(1500); await p.mouse.wheel(0, 650); await wait(1600);
} else {
  await cap('盤中戰情室（選用）：開盤時段顯示證交所即時報價，預設關閉、自己開啟', '證交所 基本市況報導（非 Wistock MCP）');
  await wait(2200);
}

await card('拿這份範例，做你自己的台股工具', ['同一組 Wistock MCP 工具也能直接接 Claude、ChatGPT 或你自己的程式', '程式 MIT 開源；資料依你的 Wistock 帳號使用', '`github.com/wistock/twstock-tools`'], 2500);

await c.close(); await b.close();
const f = fs.readdirSync(OUT).find((x) => x.endsWith('.webm'));
fs.renameSync(`${OUT}/${f}`, `${OUT}/demo.webm`);
fs.writeFileSync(`${OUT}/cues.json`, JSON.stringify(cues));
console.log(`${OUT}/demo.webm`, '盤中：', session === 'open', '頁面錯誤：', errors.length ? errors : 0);
if (errors.length) { process.exitCode = 1; } else {
  execFileSync(process.execPath, [new URL('./encode-demo.mjs', import.meta.url).pathname], { stdio: 'inherit', env: { ...process.env, DEMO_OUT: OUT } });
}

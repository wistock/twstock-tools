// 用已授權的 Wistock MCP 產生 data/today.json（有設定「網址型」LLM 才會加 AI 解說）。
import path from 'node:path';
import { accessCode, accessGuide, connect, loadLLM, notify } from '@stocktools/kit';
import { buildToday } from '../lib/build.mjs';
import { CHECK_STEP } from '../lib/access-step.mjs';
import { saveToday } from '../lib/save.mjs';
import { dataFile } from '../lib/paths.mjs';

process.chdir(path.join(import.meta.dirname, '..'));

// 帳號權限不足時附上取得權限的步驟與官方 LINE，不能只說「失敗」或讓人以為資料是空的
const guideText = (access) => {
  const g = accessGuide(access, { checkStep: CHECK_STEP });
  return g ? `\n\n🔑 ${g.title}\n${g.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n官方 LINE ${g.lineId}：${g.url}` : '';
};

try {
  const mcp = await connect({ appName: 'Market Barometer' });
  const today = await buildToday(mcp, { llm: loadLLM(dataFile('config.json')), log: (s) => console.log('·', s) });
  await mcp.close();
  saveToday(today);
  const warnings = today.warnings.map((w) => `\n⚠ ${w}`).join('');
  await notify(`${today.date} 盤前：${today.market.ai}${warnings}${guideText(today.access)}`);
} catch (e) {
  console.error(`✗ ${e.message}`);
  const access = e.access || (accessCode(e.message) && { code: accessCode(e.message), tool: e.tool || 'stock_health' });
  await notify(`盤前資料更新失敗：${e.message}${guideText(access)}`).catch(() => {});
  process.exit(1);
}

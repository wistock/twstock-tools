// 盤中即時報價（證交所「基本市況報導」）：要不要查、全市場掃描要不要開，以及給使用者看的說明。
// 說明文字只寫在這裡：終端機設定精靈（setup.mjs）與網頁（經 /api/status 的 liveNotice）都用同一份。
// 預設一律關閉：使用者看過說明、自己決定開啟才會向證交所查詢。

export const TERMS_URL = 'https://www.twse.com.tw/zh/terms/use.html';

export const LIVE_NOTICE = {
  title: '盤中即時報價（證交所）',
  lines: [
    '開啟後，盤中會由你的電腦直接向證交所「基本市況報導」查詢大盤與自選股報價，資料僅供你個人瀏覽，不得轉散布或商用。',
    '證交所網站使用條款對以程式自動查詢網站資料有限制，開啟前請先閱讀使用條款。',
    '不開也能使用盤後的「選股健診室」。',
  ],
  termsUrl: TERMS_URL,
  termsLabel: '證交所網站使用條款',
};

export const FULL_MARKET_NOTICE = {
  title: '全市場掃描',
  lines: [
    '會查詢上市約 1,900 檔股票，查詢量比只查指數與自選股大很多。',
    '只建議需要「漲跌家數」與「全市場族群強弱、量能」的人開啟；不開時大盤區只統計指數與你的自選股。',
  ],
};

// 未開啟時，盤中戰情室各分頁引導卡的第一句（說明這裡會顯示什麼）
export const LIVE_PANES = {
  market: '這裡會顯示加權、櫃買指數、漲跌家數與當日走勢（盤中每幾秒更新）。',
  watch: '這裡會顯示你自選股的即時價格、漲跌、五檔力道與當日走勢，並可讓 AI 做盤中解說。',
};

export const OFF_MESSAGE = '盤中即時報價未開啟：到設定頁「盤中即時報價（證交所）」開啟後才會查詢';

const envOn = (env, name) => env[name] === '1' || env[name] === 'true';

/** 設定檔有 liveQuotes 就照設定檔；沒有這個鍵才看環境變數 STOCKTOOLS_LIVE_QUOTES（給 Docker 等沒有精靈的情境）。 */
export function liveQuotesOn(config = {}, env = process.env) {
  return Object.hasOwn(config, 'liveQuotes') ? config.liveQuotes === true : envOn(env, 'STOCKTOOLS_LIVE_QUOTES');
}

/** 使用者對「全市場掃描」的選擇（不論即時報價開了沒）。同上：設定檔優先，沒有才看 STOCKTOOLS_FULL_MARKET。 */
export function fullMarketChoice(config = {}, env = process.env) {
  return Object.hasOwn(config, 'fullMarket') ? config.fullMarket === true : envOn(env, 'STOCKTOOLS_FULL_MARKET');
}

/** 實際有沒有在掃全市場：即時報價關著時一律否。 */
export function fullMarketOn(config = {}, env = process.env) {
  return liveQuotesOn(config, env) && fullMarketChoice(config, env);
}

const yes = (s) => /^(y|yes|是|要|好)$/i.test(String(s).trim());

/**
 * 設定精靈的「盤中即時報價」這一步。回傳新的設定物件（不改傳入的 cfg）。
 * @param ask (問題, 預設值) => Promise<回答字串>
 * @param interactive false＝沒有終端機可以問（例如被其他程式呼叫）：不問、不改設定，只印一行怎麼開
 * @param log 印說明用
 */
export async function askLiveQuotes(cfg, { ask, interactive, log = console.log, env = process.env }) {
  const next = { ...cfg };
  const on = liveQuotesOn(cfg, env);
  if (!interactive) {
    log(`ℹ 盤中即時報價（證交所）目前${on ? '已開啟' : '未開啟'}；要變更請在終端機重跑 npm run setup，或到設定頁「盤中即時報價（證交所）」切換。`);
    return next;
  }
  log(`\n③ ${LIVE_NOTICE.title}`);
  for (const line of LIVE_NOTICE.lines) log(`  ${line}`);
  log(`  ${LIVE_NOTICE.termsLabel}：${LIVE_NOTICE.termsUrl}`);
  next.liveQuotes = yes(await ask('  要開啟嗎？(y/n)', on ? 'y' : 'n'));
  if (!next.liveQuotes) return next;
  log(`\n  ${FULL_MARKET_NOTICE.title}`);
  for (const line of FULL_MARKET_NOTICE.lines) log(`  ${line}`);
  next.fullMarket = yes(await ask('  要開啟全市場掃描嗎？(y/n)', fullMarketChoice(cfg, env) ? 'y' : 'n'));
  return next;
}

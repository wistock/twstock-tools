// 免責說明：設定精靈第一步顯示並請使用者同意；完整內容在專案根目錄的 DISCLAIMER.md。
export const DISCLAIMER_VERSION = 1;
export const DISCLAIMER_URL = 'https://github.com/wistock/twstock-tools/blob/main/DISCLAIMER.md';

export const DISCLAIMER_LINES = [
  '這是 Wistock MCP 的開源「應用範例」，給大家參考、使用與修改；不是 Wistock 推出的正式產品，Wistock 不對它背書，也不負使用上的任何責任。',
  '畫面上的分數、燈號、選股與 AI 解說，都是程式自動產生的示範，不構成投資建議；投資決策與盈虧由你自行負責。',
  '範例中串接的證交所等其他公開資料，只是參考寫法；要不要用、要不要換成其他資料來源，請自行評估風險並遵守各來源的使用條款。',
  '程式依 MIT 授權「現狀」提供，使用風險由你自行承擔。',
];

/**
 * 顯示免責說明並詢問是否同意。
 * - 有終端機：要回答 y 才繼續（直接 Enter 視為同意），回答 n 回傳 false。
 * - 沒有終端機（Docker、被其他程式呼叫）：只印出說明，視為同意（下載即同意），不卡住。
 * 同意時把版本與時間記進 cfg.disclaimer。
 * @returns {Promise<boolean>} 是否同意
 */
export async function askDisclaimer(cfg, { ask, interactive, log = console.log, now = () => new Date() }) {
  log('\n⚠ 使用前請先了解（完整內容：專案資料夾的 DISCLAIMER.md，或 ' + DISCLAIMER_URL + '）');
  for (const l of DISCLAIMER_LINES) log('  • ' + l);
  if (interactive && !/^\s*y/i.test(await ask('  同意以上說明並繼續嗎？(y/n)', 'y'))) return false;
  cfg.disclaimer = { version: DISCLAIMER_VERSION, acceptedAt: now().toISOString() };
  return true;
}

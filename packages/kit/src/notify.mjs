// 推播：環境變數 TELEGRAM_BOT_TOKEN＋TELEGRAM_CHAT_ID，或 WEBHOOK_URL（Discord/Slack…）。都沒設就印出來。
export async function notify(text) {
  const msg = String(text || '').slice(0, 3500);
  if (!msg) throw new Error('沒有內容');
  const { TELEGRAM_BOT_TOKEN: bot, TELEGRAM_CHAT_ID: chatId, WEBHOOK_URL: hook } = process.env;
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`推播失敗 HTTP ${r.status}`);
  };
  if (bot && chatId) await post(`https://api.telegram.org/bot${bot}/sendMessage`, { chat_id: chatId, text: msg });
  if (hook) await post(hook, { content: msg, text: msg });
  if (!(bot && chatId) && !hook) console.log(msg);
}

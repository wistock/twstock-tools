// 帳號沒有權限時，引導使用者去官方管道，而不是只丟錯誤。官方入口改了只改這裡。
// 兩種情況要分清楚：完全沒開通 MCP（mcp_not_enabled）；已開通但級別不含某個工具（plan_required）。
export const ACCESS_GUIDE = {
  title: '你的 Wistock 帳號還沒有開通 MCP',
  lineId: '@wistock',
  url: 'https://line.me/R/ti/p/%40wistock',
  steps: [
    '用 LINE 加入 Wistock 官方帳號 @wistock，向官方申請 MCP 使用權限',
    '收到邀請連結後打開它，登入同一個 Wistock 帳號並同意條款',
    '回到這個工具：約 1 分鐘後按「立即更新 Wistock 資料」；若先前授權沒有完成，請再按一次登入',
  ],
};

const LABELS = { watchlist: '自選股', strateg: '選股策略', stock_health: '個股健檢', stock_angle: '個股分析' };
export const toolLabel = (tool = '') => Object.entries(LABELS).find(([k]) => tool.includes(k))?.[1] || tool;

export const accessCode = (message) => String(message).match(/mcp_not_enabled|plan_required/)?.[0] || null;
export const needsAccess = (message) => !!accessCode(message);

// 級別不足時「怎麼確認」的那一步：預設請使用者截圖；有權限檢查功能的工具傳 checkStep 換成自己的說法。
export const DEFAULT_CHECK_STEP = '如果你的級別應該包含它：把這段訊息截圖傳給官方';

/**
 * @param issue {code, tool} 或 null
 * @param opts.checkStep 級別不足時第二步的文字（例如「在設定頁按『檢查我的權限』，把結果傳給官方」）
 * @returns 要顯示給使用者的引導
 */
export function accessGuide(issue, { checkStep = DEFAULT_CHECK_STEP } = {}) {
  if (!issue) return null;
  if (issue.code === 'mcp_not_enabled') return ACCESS_GUIDE;
  return {
    ...ACCESS_GUIDE,
    title: `你的帳號可以用 MCP，但目前的級別不含「${toolLabel(issue.tool)}」`,
    steps: [
      '想使用這項功能，請透過 Wistock 官方 LINE @wistock 詢問或升級級別',
      checkStep,
      '調整後約 1 分鐘，回到這個工具按「立即更新 Wistock 資料」',
    ],
  };
}

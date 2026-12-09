import { accessCode, needsAccess } from './access.mjs';

// 呼叫 Wistock 工具。工具回報錯誤時一律拋例外：把錯誤文字當資料用，畫面會變成「看起來正常的空清單」。

export class ToolError extends Error {
  constructor(tool, message, raw = message) {
    super(message);
    /** 伺服器原始回覆 */
    this.raw = raw;
    this.code = accessCode(message);
    this.name = 'ToolError';
    this.tool = tool;
    /** 帳號沒有權限（未開通或級別不含）：請顯示 ACCESS_GUIDE */
    this.needAccess = needsAccess(message);
  }
}

export async function call(mcp, tool, args = {}) {
  const res = await mcp.callTool({ name: tool, arguments: args });
  const text = (res?.content || []).map((x) => x.text || '').join('');
  if (res?.isError) {
    const message = needsAccess(text)
      ? `${accessCode(text)}：你的 Wistock 帳號沒有 ${tool} 的使用權限`
      : text.slice(0, 200) || `${tool} 執行失敗`;
    throw new ToolError(tool, message, text);
  }
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

/** 回傳值本身是陣列就用它，否則取第一個陣列欄位。 */
export const rows = (r) => (Array.isArray(r) ? r : Object.values(r || {}).find(Array.isArray) || []);

/**
 * 目前帳號的自選股 [{code,name,group}]。
 * 回應不是 JSON 或找不到清單欄位就丟錯：不能把看不懂的回覆當成「自選股是空的」。
 */
export async function watchlist(mcp) {
  const r = await call(mcp, 'list_watchlist');
  const hasList = Array.isArray(r) || (r && typeof r === 'object' && !('_raw' in r) && Object.values(r).some(Array.isArray));
  if (!hasList) {
    const raw = r && typeof r === 'object' && '_raw' in r ? r._raw : JSON.stringify(r);
    throw new ToolError('list_watchlist', `自選股的回應格式看不懂（${String(raw).slice(0, 80)}）`, raw);
  }
  return rows(r).map((x) => ({ code: x['股號'], name: x['股名'], group: x['群組'] || '' }));
}

/** 限制同時呼叫數量 */
export async function pool(list, size, worker) {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length) await worker(queue.shift());
    }),
  );
}

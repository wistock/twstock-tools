// 呼叫工具的結果判讀：看不懂的回應要丟錯，不能變成空清單。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { connect, watchlist, ToolError } from '../src/index.mjs';
import { mockMcp, listen } from '../src/testing.mjs';

/** 回傳任意文字（不經 JSON.stringify）的假 MCP：模擬伺服器回純文字 */
async function textMcp(text) {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const server = http.createServer(async (req, res) => {
    const mcp = new McpServer({ name: 'text', version: '1' });
    mcp.tool('list_watchlist', 'x', {}, async () => ({ content: [{ type: 'text', text }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); mcp.close(); });
    await mcp.connect(transport);
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => transport.handleRequest(req, res, body ? JSON.parse(body) : undefined));
  });
  return { url: `http://127.0.0.1:${await listen(server)}/mcp`, close: () => server.close() };
}

test('自選股：真的空清單回 []；純文字或沒有清單欄位就丟 ToolError', async () => {
  const empty = await mockMcp({ list_watchlist: () => ({ 自選股: [] }) });
  let c = await connect({ url: empty.url });
  assert.deepEqual(await watchlist(c), []);
  await c.close();
  empty.close();

  for (const text of ['伺服器忙碌中，請稍後再試', '"台積電"', '{"訊息":"ok"}']) {
    const m = await textMcp(text);
    c = await connect({ url: m.url });
    await assert.rejects(watchlist(c), (e) => e instanceof ToolError && e.tool === 'list_watchlist' && /格式看不懂/.test(e.message) && !e.needAccess, text);
    await c.close();
    m.close();
  }
});

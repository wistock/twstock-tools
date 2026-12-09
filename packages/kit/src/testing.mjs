// 測試替身：假 Wistock MCP（不需帳號、不連外）。埠一律由系統分配，不會撞到本機其他服務。
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

export async function freePort() {
  const s = http.createServer();
  const port = await listen(s);
  await new Promise((r) => s.close(r));
  return port;
}

const readBody = (req) =>
  new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => resolve(b));
  });

/**
 * @param tools {工具名: (args) => 物件}；丟出例外會變成 MCP 的 isError 回應（可模擬 plan_required）
 * @param options.oauth true＝像真的 Wistock 一樣要先登入：沒帶 Bearer 回 401，並提供 OAuth 探索、動態註冊、換 token 端點
 * @returns {url, calls, connects()：客戶端建立過幾條連線, registrations：動態註冊收到的 metadata, close}
 */
export async function mockMcp(tools, { oauth = false } = {}) {
  const calls = [];
  const registrations = [];
  let connects = 0; // 收到幾次 initialize（＝客戶端開了幾條連線）
  let base = '';
  const shape = { stock: z.string().optional(), facet: z.string().optional(), trick_key: z.string().optional(), offset: z.number().optional() };
  const json = (res, obj, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));

  async function handleOAuth(req, res, pathname) {
    if (pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(res, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (pathname === '/.well-known/oauth-authorization-server') {
      return json(res, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (pathname === '/register') {
      const meta = JSON.parse(await readBody(req));
      registrations.push(meta);
      return json(res, { ...meta, client_id: `mock-client-${registrations.length}` }, 201);
    }
    if (pathname === '/token') {
      await readBody(req);
      return json(res, { access_token: 'mock-access', refresh_token: 'mock-refresh', token_type: 'Bearer', expires_in: 3600 }); // pragma: allowlist secret（測試用假 token）
    }
    if (req.headers.authorization !== 'Bearer mock-access') {
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
      return res.end();
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (oauth && (await handleOAuth(req, res, pathname)) !== false) return;
    if (pathname !== '/mcp') return res.writeHead(404).end();
    const mcp = new McpServer({ name: 'mock-mcp', version: '1' });
    for (const [name, handler] of Object.entries(tools)) {
      mcp.tool(name, name, shape, async (args) => {
        calls.push({ name, args });
        return { content: [{ type: 'text', text: JSON.stringify(await handler(args)) }] };
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      mcp.close();
    });
    await mcp.connect(transport);
    const body = await readBody(req);
    const msg = body ? JSON.parse(body) : undefined;
    if ([msg].flat().some((m) => m?.method === 'initialize')) connects++;
    transport.handleRequest(req, res, msg);
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  return { url: `${base}/mcp`, calls, registrations, connects: () => connects, close: () => server.close() };
}

/** 模擬使用者在授權頁按「同意」：直接打 authUrl 裡的回呼網址（搭配 mockMcp(…, {oauth: true})）。 */
export function approveLogin(authUrl, code = 'mock-code') {
  const a = new URL(authUrl);
  const cb = new URL(a.searchParams.get('redirect_uri'));
  cb.searchParams.set('code', code);
  if (a.searchParams.get('state')) cb.searchParams.set('state', a.searchParams.get('state'));
  return fetch(cb).then((r) => r.text(), () => '');
}

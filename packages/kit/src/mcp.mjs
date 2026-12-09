// Wistock MCP 連線＋OAuth。每位使用者自己登入授權，憑證只存在自己電腦（~/.stocktools/oauth-<主機>.json，權限 600），
// 同一台電腦上的所有 Wistock 應用共用，登入一次即可。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';

// 預設接 Wistock 正式站；要接其他站（例如開發用的測試站）設環境變數 WISTOCK_MCP_URL。文件與設定檔由根目錄 test/mcp-url.test.mjs 強制一致。
export const DEFAULT_MCP_URL = 'https://chat.wistock.ai/mcp';
export const MCP_URL = process.env.WISTOCK_MCP_URL || DEFAULT_MCP_URL;
export const NOT_LOGGED_IN = '尚未登入 Wistock：請到設定頁登入，或執行 npm run login';
const BASE_CALLBACK_PORT = 8788;
// OAuth 動態註冊用的名稱：整個套件共用一個固定名稱。授權檔是同一台電腦所有工具共用的，
// 名稱若跟著各工具走，換一個工具登入就會被當成「不同 client」而把別的工具的授權清掉。
export const CLIENT_NAME = 'twstock-tools';

const home = () => process.env.STOCKTOOLS_HOME || path.join(os.homedir(), '.stocktools');
// 測試站與正式站的授權分開存
const file = () => path.join(home(), `oauth-${new URL(MCP_URL).hostname}.json`);
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return {};
  }
};
const write = (data) => {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file());
};

export const loggedIn = () => !!read().tokens;
export const logout = () => fs.rmSync(file(), { force: true });

// ── 換新 token 的互斥 ──
// Wistock 的 refresh token 每次換新都會輪替；兩個請求（或兩個程式）同時拿舊的去換，授權會整個失效。
// 做法：攔下 refresh 請求，拿跨行程的鎖；鎖內若別人已換過，直接回傳那一份，不再打 /token。
async function withLock(fn) {
  const lock = `${file()}.lock`;
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  for (let waited = 0; ; waited += 100) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 30_000) fs.rmSync(lock, { force: true });
      else if (waited > 40_000) throw new Error('等待 Wistock 授權換新逾時');
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

export async function guardedFetch(url, init) {
  const body = init?.body;
  if (!(body instanceof URLSearchParams) || body.get('grant_type') !== 'refresh_token') return fetch(url, init);
  return withLock(async () => {
    const stored = read();
    if (stored.tokens?.refresh_token && stored.tokens.refresh_token !== body.get('refresh_token')) {
      return Response.json(stored.tokens);
    }
    const res = await fetch(url, init);
    if (res.ok) write({ ...read(), tokens: { ...stored.tokens, ...(await res.clone().json()) } });
    return res;
  });
}

function provider(port, onRedirect) {
  const redirect = `http://127.0.0.1:${port}/callback`;
  const envClient = process.env.WISTOCK_CLIENT_ID && {
    client_id: process.env.WISTOCK_CLIENT_ID,
    ...(process.env.WISTOCK_CLIENT_SECRET && { client_secret: process.env.WISTOCK_CLIENT_SECRET }),
  };
  return {
    get redirectUrl() {
      return redirect;
    },
    get clientMetadata() {
      return {
        client_name: CLIENT_NAME,
        redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    clientInformation: () => envClient || read().client,
    saveClientInformation: (client) => write({ ...read(), client }),
    tokens: () => read().tokens,
    saveTokens: (tokens) => write({ ...read(), tokens }),
    saveCodeVerifier: (verifier) => write({ ...read(), verifier }),
    codeVerifier: () => read().verifier,
    redirectToAuthorization: (u) => onRedirect?.(u),
  };
}

function build(url, authProvider, appName) {
  const client = new Client({ name: appName, version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider, fetch: guardedFetch });
  return { client, transport };
}

/** 建立已授權的 MCP 連線。未登入時拋出 NOT_LOGGED_IN。 */
export async function connect({ url = MCP_URL, appName = 'stock-tool' } = {}) {
  // 沒登入就別連正式站：SDK 會先去註冊一個用不到的 client
  if (!loggedIn() && new URL(url).hostname.endsWith('wistock.ai')) throw new Error(NOT_LOGGED_IN);
  const { client, transport } = build(url, provider(BASE_CALLBACK_PORT), appName);
  try {
    await client.connect(transport);
  } catch (e) {
    if (e instanceof UnauthorizedError) throw new Error(NOT_LOGGED_IN);
    throw e;
  }
  return client;
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

async function listenFrom(server, port, bind) {
  for (let p = port; p < port + 10; p++) {
    const ok = await new Promise((resolve, reject) => {
      const onError = (e) => (e.code === 'EADDRINUSE' ? resolve(false) : reject(e));
      server.once('error', onError);
      server.listen(p, bind, () => {
        server.off('error', onError);
        resolve(true);
      });
    });
    if (ok) return p;
  }
  throw new Error(`授權回呼埠 ${port}～${port + 9} 都被占用`);
}

/**
 * 從使用者貼回的文字取出授權碼。接受完整的回呼網址（http://127.0.0.1:8788/callback?code=…）或單純的 code。
 * 授權被拒（網址帶 error）或看不出授權碼時回傳 null。
 */
export function extractAuthCode(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const q = t.match(/[?&]([^=&#\s]+)=/) ? t.slice(t.indexOf('?') + 1).split('#')[0] : '';
  if (q) {
    const params = new URLSearchParams(q);
    return params.get('error') ? null : params.get('code') || null;
  }
  return /^[\w.~-]{16,}$/.test(t) ? t : null;
}

/**
 * 開瀏覽器讓使用者授權，完成後 resolve。log 會收到含授權網址的提示文字。
 * onPaste(submit)：授權頁開在「另一台裝置」時，瀏覽器會跳去那台裝置自己的 127.0.0.1，
 * 這台收不到回呼；submit(貼回的網址或授權碼) 讓使用者手動交回，成功回傳 true。
 */
export async function login({ log = console.log, url = MCP_URL, appName = 'stock-tool', open = openBrowser, onPaste } = {}) {
  let authUrl = null;
  let finish;
  const callback = new Promise((resolve) => (finish = resolve));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/callback') return res.writeHead(404).end();
    const code = u.searchParams.get('code');
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', connection: 'close' });
    res.end(`<meta charset=utf-8><h2>${code ? '✅ 授權完成，可以關閉這個分頁了' : '⚠ 授權沒有完成'}</h2>`);
    finish(code);
  });
  onPaste?.((text) => {
    const code = extractAuthCode(text);
    if (!code) return false;
    finish(code);
    return true;
  });
  const port = await listenFrom(server, BASE_CALLBACK_PORT, process.env.STOCKTOOLS_DOCKER === '1' ? '0.0.0.0' : '127.0.0.1');
  const timer = setTimeout(() => finish(undefined), 300_000);
  try {
    // 先前註冊的 client 綁定舊的回呼埠；埠（redirect_uri）變了才重新註冊。換工具登入不重新註冊、不清授權。
    const saved = read();
    const uris = saved.client?.redirect_uris;
    if (uris && !uris.includes(`http://127.0.0.1:${port}/callback`)) write({ ...saved, client: undefined });
    const first = build(url, provider(port, (u) => (authUrl = String(u))), appName);
    try {
      await first.client.connect(first.transport);
      await first.client.close();
      return;
    } catch (e) {
      if (!(e instanceof UnauthorizedError)) throw new Error(`MCP 連線失敗：${e.message}`);
    }
    log(`請在瀏覽器登入並授權（若未自動開啟，請手動開啟此網址）：\n${authUrl}`);
    open(authUrl);
    const code = await callback;
    if (code === undefined) throw new Error('等待授權逾時（5 分鐘）');
    if (!code) throw new Error('授權被取消');
    await first.transport.finishAuth(code);
    await (await connect({ url, appName })).close();
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

// 本機優先的小型網頁伺服器：預設只有本機能用；手機（區網）需要金鑰；擋掉其他網站對本機發出的請求。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const TYPES = {
  '.html': 'text/html;charset=utf-8',
  '.json': 'application/json',
  '.jsonl': 'text/plain;charset=utf-8',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.css': 'text/css',
};

export function accessToken(file = 'data/.token') {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t) return t;
  } catch {
    // 第一次啟動才會走到這裡
  }
  const t = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}

const rank = (a) =>
  /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a) ? 0 : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) ? 1 : 2;

export const lanUrls = (port, token) =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)
    .sort((a, b) => rank(a) - rank(b))
    .map((a) => `http://${a}:${port}/?k=${token}`);

export function qrSvg(url) {
  try {
    const require = createRequire(import.meta.url);
    const QR = require('qrcode-terminal/vendor/QRCode');
    const level = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
    const q = new QR(-1, level.M);
    q.addData(url);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}"/></svg>`;
  } catch {
    return null;
  }
}

export async function printQr(url) {
  try {
    (await import('qrcode-terminal')).default.generate(url, { small: true });
  } catch {
    console.log('（想顯示 QR Code：npm i qrcode-terminal）');
  }
}

export function sendJson(res, body, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export const MAX_BODY_BYTES = 1_000_000;

const httpError = (status, message) => Object.assign(new Error(message), { statusCode: status });

/** 讀 JSON 本文。太大或不是 JSON 一律 reject（不會永遠 pending，也不會把壞資料當成空物件）。 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    const fail = (e) => {
      if (failed) return;
      failed = true;
      reject(e);
    };
    req.on('data', (d) => {
      if (failed) return;
      size += d.length;
      if (size > MAX_BODY_BYTES) {
        // 不再收資料，但讓剩下的流掉，回應才送得出去
        chunks.length = 0;
        return fail(httpError(413, `請求內容太大（請小於 ${MAX_BODY_BYTES / 1_000_000} MB）`));
      }
      chunks.push(d);
    });
    req.on('error', fail);
    req.on('aborted', () => fail(httpError(400, '請求中斷')));
    req.on('end', () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        const v = JSON.parse(text || '{}');
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
        resolve(v);
      } catch {
        fail(httpError(400, '請求格式不正確（需要 JSON 物件）'));
      }
    });
  });
}

// 固定長度比對，避免用回應時間猜出金鑰
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
};

// 瀏覽器跨站 POST 一定帶 Origin；與 Host 不同就是別的網站在借用使用者的瀏覽器。
function crossSite(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

/**
 * @param routes {'GET /api/x': ({req,res,url,body,priv}) => 回傳物件（自己寫回應就回傳 undefined）}
 * @param adminRoutes 只有在本機（或 Docker）才能用的 route key
 * @param staticFile (pathname) => 檔案路徑或 null；只回傳明列的檔案，不要把整個資料夾開出去
 * @param onError (error) => [status, message, 附加欄位]
 */
export function createApp({ token, routes, adminRoutes = [], staticFile = () => null, onError, onRemote }) {
  return http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    // 瀏覽器會標示請求來源；別的網站發起的請求（表單、圖片、fetch、連到 /api 的連結）一律不接，不論 GET 或 POST。
    // 例外：從別的網站點連結「打開頁面」（頂層、GET、非 /api）放行——頁面本身沒有副作用，且有防嵌入標頭。
    const navigate = req.headers['sec-fetch-mode'] === 'navigate';
    const pageOpen = navigate && req.method === 'GET' && !/^\/+api(\/|$)/.test(req.url || '');
    if (req.headers['sec-fetch-site'] === 'cross-site' && !pageOpen) {
      if (navigate) {
        res.writeHead(403, { 'content-type': TYPES['.html'] });
        return res.end('<meta charset=utf-8><h2>⛔ 拒絕從其他網站開啟</h2><p>請直接在瀏覽器網址列輸入，或掃終端機顯示的 QR Code。</p>');
      }
      return sendJson(res, { error: '拒絕跨站請求' }, 403);
    }
    const url = new URL(req.url, 'http://x');
    const localHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '');
    const loopback = /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');
    const cookieName = `wk${req.socket.localPort}`;
    const cookie = (req.headers.cookie || '').match(new RegExp(`${cookieName}=([a-f0-9]+)`))?.[1];

    if (sameSecret(url.searchParams.get('k'), token)) {
      res.writeHead(302, {
        location: url.pathname.replace(/^\/+/, '/'),
        'set-cookie': `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`,
      });
      return res.end();
    }
    if (!(sameSecret(cookie, token) || (loopback && localHost))) {
      res.writeHead(401, { 'content-type': TYPES['.html'] });
      return res.end(
        '<meta charset=utf-8><meta name=viewport content="width=device-width"><h2>🔒 需要授權</h2><p>請用電腦終端機顯示的 QR Code 或網址（含 ?k=…）開啟。</p>',
      );
    }
    if (!loopback) onRemote?.();
    if (req.method !== 'GET' && req.method !== 'HEAD' && crossSite(req)) {
      return sendJson(res, { error: '拒絕跨站請求' }, 403);
    }

    const priv = (loopback && localHost) || process.env.STOCKTOOLS_DOCKER === '1';
    const key = `${req.method} ${url.pathname}`;
    const route = routes[key];
    if (route) {
      try {
        if (adminRoutes.includes(key) && !priv) {
          return sendJson(res, { error: '這個操作只能在執行本程式的電腦上進行' }, 403);
        }
        const out = await route({ req, res, url, priv, body: () => readBody(req) });
        if (out !== undefined && !res.headersSent) sendJson(res, out);
      } catch (e) {
        // 已經開始送回應（例如串流中途出錯）：不能再寫第二份回應，只把連線收掉
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        const [status, message, extra] = e.statusCode
          ? [e.statusCode, e.message]
          : onError?.(e) || [500, String(e.message || e).slice(0, 200)];
        if (e.statusCode === 413) res.setHeader('connection', 'close');
        sendJson(res, { error: message, ...extra }, status);
      }
      return;
    }

    const file = req.method === 'GET' ? staticFile(url.pathname) : null;
    if (!file) return res.writeHead(404).end();
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'text/plain' });
      res.end(data);
    });
  });
}

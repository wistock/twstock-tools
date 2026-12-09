// __NAME__：最小可用的 Wistock 應用。改 routes 與 index.html 就是你的工具。
process.chdir(import.meta.dirname);
import { accessGuide, accessToken, call, connect, createApp, login, loggedIn } from '@stocktools/kit';

const PORT = +process.env.PORT || __PORT__;

// 存「連線中的 promise」：同時進來的請求共用同一條連線；失敗就清掉，下次重連。
let clientP = null;
const mcp = () => {
  if (!clientP) {
    const p = connect({ appName: '__NAME__' }).catch((e) => {
      if (clientP === p) clientP = null;
      throw e;
    });
    clientP = p;
  }
  return clientP;
};
const resetClient = () => {
  const p = clientP;
  clientP = null;
  p?.then((c) => c.close()).catch(() => {});
};

// 登入去重：授權進行中再按登入，回傳同一個授權網址，不重開回呼伺服器。
let loginState = null;
function startLogin() {
  if (loginState && !loginState.done && !loginState.error) return loginState.ready;
  const state = { url: null, done: false, error: null };
  state.ready = new Promise((ready) => {
    login({
      appName: '__NAME__',
      log: (m) => {
        state.url = String(m).match(/https?:\/\/\S+/)?.[0] ?? state.url;
        ready(state);
      },
    }).then(
      () => {
        state.done = true;
        resetClient();
        ready(state);
      },
      (e) => {
        state.error = String(e.message || e).slice(0, 150);
        ready(state);
      },
    );
  });
  loginState = state;
  return state.ready;
}

const server = createApp({
  token: accessToken(),
  routes: {
    'GET /api/status': () => ({ login: loggedIn(), loginPending: !!loginState && !loginState.done && !loginState.error }),
    'POST /api/login': async () => {
      const { url, done, error } = await startLogin();
      if (error) throw new Error(error);
      return { url, done };
    },
    'GET /api/health': async ({ url }) => call(await mcp(), 'stock_health', { stock: url.searchParams.get('stock') || '台積電' }),
  },
  adminRoutes: ['POST /api/login'],
  staticFile: (p) => (p === '/' ? 'index.html' : null),
  onError: (e) => {
    // 沒權限分兩種：完全沒開通（mcp_not_enabled）與級別不含這個工具（plan_required），引導內容不同
    if (e.needAccess) return [403, e.message, { needAccess: true, guide: accessGuide({ code: e.code, tool: e.tool }) }];
    resetClient();
    return [/尚未登入/.test(e.message) ? 401 : 500, e.message];
  },
});

server.listen(PORT, '127.0.0.1', () => console.log(`✅ http://localhost:${PORT}`));

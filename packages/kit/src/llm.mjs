// 與使用者自己的 LLM 溝通：OpenAI 相容 /chat/completions（Ollama、LiteLLM、LM Studio…）或命令列（claude -p）。
import fs from 'node:fs';
import { spawn } from 'node:child_process';

/** 回傳 {baseUrl,model,apiKey} 或 {cmd}；沒設定回傳 null（不得自行假設預設指令，那會偷花使用者額度）。 */
export function loadLLM(configFile = 'data/config.json') {
  const e = process.env;
  if (e.LLM_BASE_URL) return { baseUrl: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, model: e.LLM_MODEL };
  if (e.EXPLAIN_CMD) return { cmd: e.EXPLAIN_CMD };
  try {
    const c = JSON.parse(fs.readFileSync(configFile, 'utf8')).llm;
    return c?.baseUrl || c?.cmd ? c : null;
  } catch {
    return null;
  }
}

export async function chat(cfg, messages, tools) {
  const r = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(180_000),
    headers: { 'content-type': 'application/json', ...(cfg.apiKey && { authorization: `Bearer ${cfg.apiKey}` }) },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: 0.2,
      ...(tools?.length && { tools, tool_choice: 'auto' }),
    }),
  });
  if (!r.ok) throw new Error(`LLM 回應 ${r.status}：${(await r.text()).slice(0, 120)}`);
  return (await r.json()).choices[0].message;
}

export const COMMAND_TIMEOUT_MS = 180_000;
// 子行程已結束但孫行程還握著 stdout 時（Windows 的 cmd.exe 常見），最多再等這麼久就收尾
const DRAIN_MS = 2_000;

/** 殺掉整棵行程樹：Windows 只殺 cmd.exe 不夠，底下的 node／claude 會留著；其他平台殺整個行程群組。 */
function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    // 已經結束了
  }
}

/**
 * 用 shell 執行指令、從 stdin 餵入 input，回傳 stdout。保證一定會 resolve 或 reject：
 * 逾時殺整棵行程樹；子行程結束後即使孫行程還握著 stdout 也會收尾。
 */
export function runCommand(cmd, input, { timeout = COMMAND_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const child = spawn(cmd, { shell: true, windowsHide: true, detached: !win });
    let out = '';
    let err = '';
    let settled = false;
    let drain = null;
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drain);
      child.stdout.destroy();
      child.stderr.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const finish = (code) =>
      code === 0 ? settle(null, out) : settle(new Error(err.trim().slice(0, 80) || `AI 指令失敗（結束代碼 ${code}）`));
    const timer = setTimeout(() => {
      killTree(child);
      settle(new Error(`AI 指令超過 ${Math.round(timeout / 1000)} 秒沒有完成，已中止`));
    }, timeout);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => settle(new Error(`AI 指令無法執行：${e.message}`)));
    child.on('close', (code) => finish(code));
    child.on('exit', (code) => {
      drain = setTimeout(() => {
        killTree(child);
        finish(code);
      }, DRAIN_MS);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** 單次提問，回傳文字。 */
export async function ask(cfg, prompt) {
  if (!cfg) throw new Error('尚未設定 AI：請到設定頁選擇');
  if (!cfg.baseUrl) return runCommand(cfg.cmd, prompt);
  return (await chat(cfg, [{ role: 'user', content: prompt }])).content || '';
}

/** 從模型回覆裡取出 JSON 物件 */
export function extractJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 回傳格式不正確');
  return JSON.parse(m[0]);
}

/** 讓 LLM 用 MCP 工具完成任務；預設擋掉會改動帳號的工具。 */
export async function agent(cfg, mcp, prompt, { allow = (n) => !/add_to|remove_from/.test(n), maxSteps = 14 } = {}) {
  const tools = (await mcp.listTools()).tools
    .filter((t) => allow(t.name))
    .map((t) => ({
      type: 'function',
      function: { name: t.name, description: (t.description || '').slice(0, 400), parameters: t.inputSchema },
    }));
  const messages = [{ role: 'user', content: prompt }];
  for (let i = 0; i < maxSteps; i++) {
    const reply = await chat(cfg, messages, tools);
    messages.push(reply);
    if (!reply.tool_calls?.length) return reply.content || '';
    for (const c of reply.tool_calls) {
      let out;
      try {
        if (!allow(c.function.name)) throw new Error('此工具未被允許');
        const r = await mcp.callTool({ name: c.function.name, arguments: JSON.parse(c.function.arguments || '{}') });
        out = (r.content || []).map((x) => x.text || '').join('\n') || JSON.stringify(r);
      } catch (e) {
        out = `錯誤：${e.message}`;
      }
      messages.push({ role: 'tool', tool_call_id: c.id, content: out.slice(0, 12_000) });
    }
  }
  throw new Error('超過最大步驟，請換一個更會用工具的模型');
}

// 同一台電腦上「還有誰在查證交所 MIS」。自己的幾個工具各自查，加起來容易被限流。
// 跨語言約定（盤中警示的 Python 版讀寫同一個資料夾 ~/.stocktools/mis/）：一個行程一個檔
// {id, tool, at（epoch 秒）, heavy（一次查很多檔）}，超過 90 秒沒更新視為已停。寫不了只影響警示。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const FRESH_S = 90;
const EVERY_S = 10;
const HEAVY_CHANNELS = 50;
let tool = '台股小工具';
let lastBeat = 0;
let lastHeavy = 0;

const dir = () => path.join(process.env.STOCKTOOLS_HOME || path.join(os.homedir(), '.stocktools'), 'mis');
const ident = () => process.cwd();

export const setMisTool = (name) => (tool = name);

export function misBeat(channels) {
  // 測試指向假證交所時不留記號
  if (process.env.TWSE_URL && !process.env.STOCKTOOLS_HOME) return;
  const now = Date.now() / 1000;
  const newlyHeavy = channels > HEAVY_CHANNELS && now - lastHeavy >= FRESH_S;
  if (channels > HEAVY_CHANNELS) lastHeavy = now;
  if (now - lastBeat < EVERY_S && !newlyHeavy) return;
  lastBeat = now;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const name = `${crypto.createHash('sha1').update(ident()).digest('hex').slice(0, 12)}-${process.pid}.json`;
    const tmp = path.join(dir(), `${name}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ id: ident(), tool, at: now, heavy: now - lastHeavy < FRESH_S }));
    fs.renameSync(tmp, path.join(dir(), name));
  } catch {
    // 不影響查詢
  }
}

// 檔名結尾是行程編號（<雜湊>-<pid>.json）：行程已經不在就不算「還在查」，免得剛關掉的工具讓警示多掛 90 秒。
// 檔名不是這個格式（例如別的語言寫的）就照時間判斷。
function alive(file) {
  const pid = Number(file.match(/-(\d+)\.json$/)?.[1]);
  if (!pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** 同一台電腦上其他部署（資料夾不同）正在查的工具 [{tool, heavy}] */
export function misOthers() {
  const found = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  for (const f of names) {
    try {
      const e = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8'));
      const age = Date.now() / 1000 - e.at;
      if (age > 86_400) fs.rmSync(path.join(dir(), f), { force: true });
      else if (!alive(f)) fs.rmSync(path.join(dir(), f), { force: true });
      else if (age <= FRESH_S && e.id !== ident()) {
        found.set(e.id, { tool: String(e.tool).slice(0, 40), heavy: !!e.heavy || !!found.get(e.id)?.heavy });
      }
    } catch {
      continue;
    }
  }
  return [...found.values()];
}

export const misWarning = (others) =>
  others.length
    ? `⚠ 這台電腦上${[...new Set(others.map((o) => `「${o.tool}」`))].join('、')}也正在向證交所查詢，同時查可能被限流；建議只留一個查全市場。`
    : '';

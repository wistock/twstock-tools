// 先寫暫存檔、驗證格式，通過才覆蓋 today.json 並記一筆歷史（同一資料日只留最新一筆）。
import fs from 'node:fs';
import { validate } from './validate.mjs';
import { verdict } from './build.mjs';
import path from 'node:path';
import { DATA_DIR, dataFile } from './paths.mjs';

const LABEL = ['可關注', '觀望', '小心'];

export function appendHistory(d, file = dataFile('history.jsonl')) {
  const row = {
    date: d.date,
    market: d.market.score,
    stocks: d.stocks.map((s) => ({ code: s.code, v: LABEL[verdict(s)], close: s.trend?.at(-1) })),
  };
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const kept = old.filter((line) => JSON.parse(line).date !== d.date);
  fs.writeFileSync(file, `${[...kept, JSON.stringify(row)].join('\n')}\n`);
}

export function saveToday(today, dir = DATA_DIR) {
  const errors = validate(today);
  if (errors.length) throw new Error(`資料格式不正確：${errors.slice(0, 3).join('；')}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'today.new.json'), JSON.stringify(today));
  fs.renameSync(path.join(dir, 'today.new.json'), path.join(dir, 'today.json'));
  // 範例股不是使用者的清單，不記進判斷回顧
  if (!today.demo) appendHistory(today, path.join(dir, 'history.jsonl'));
}

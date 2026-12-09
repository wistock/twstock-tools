// 把目前的 data/today.json 記進 data/history.jsonl（給手動寫 today.json 的工作流用）
import fs from 'node:fs';
import { appendHistory } from '../lib/save.mjs';
import { dataFile } from '../lib/paths.mjs';
const d = JSON.parse(fs.readFileSync(dataFile('today.json'), 'utf8'));
appendHistory(d);
console.log(`✓ 已記錄 ${d.date}`);

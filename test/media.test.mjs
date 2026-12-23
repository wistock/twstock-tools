// 圖片與影片沒辦法用文字掃描檢查有沒有真實行情，所以每一個都要登記指紋與來源：
// 換圖、加圖時這裡會紅。先確認畫面上的股票與數值全部虛構（不得是真實行情或個股資料），再更新 media.json。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const MEDIA = /\.(png|jpe?g|gif|webp|bmp|mp4|webm|mov|pdf)$/i;

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');

test('版控裡的每個圖片與影片都登記過，內容沒有被換掉', () => {
  const listed = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'media.json'), 'utf8'));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => MEDIA.test(f) && !/^(internal|\.[^/]+)\//.test(f));
  assert.ok(tracked.length > 0, '沒有列到任何檔案，檢查本身壞了');
  const bad = tracked.filter((f) => listed[f]?.sha256 !== sha(f)).map((f) => `${f}（目前指紋 ${sha(f)}）`);
  assert.deepEqual(bad, [], '這些圖片或影片沒有登記或內容變了：確認只含虛構資料後更新 test/media.json');
  assert.deepEqual(Object.keys(listed).filter((f) => !tracked.includes(f)), [], 'media.json 裡有已經不存在的檔案');
});

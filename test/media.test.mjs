// 圖片與影片沒辦法用文字掃描檢查有沒有真實行情，所以每一個都要登記指紋與來源：
// 換圖、加圖時這裡會紅。清單在 scripts/media.json。先確認畫面上的股票與數值全部虛構（不得是真實行情或個股資料），再更新清單。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const MEDIA = /\.(png|jpe?g|gif|webp|bmp|mp4|webm|mov|pdf)$/i;

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');

test('版控裡的每個圖片與影片都登記過，內容沒有被換掉', (t) => {
  const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/media.json'), 'utf8'));
  const files = gitFiles(ROOT);
  if (!files) return t.skip(NO_GIT);
  const tracked = files.filter((f) => MEDIA.test(f) && !/^(internal|\.[^/]+)\//.test(f));
  assert.ok(tracked.length > 0, '沒有列到任何檔案，檢查本身壞了');
  const bad = tracked.filter((f) => listed[f]?.sha256 !== sha(f)).map((f) => `${f}（目前指紋 ${sha(f)}）`);
  assert.deepEqual(bad, [], '這些圖片或影片沒有登記或內容變了：確認只含虛構資料後更新 scripts/media.json');
  assert.deepEqual(Object.keys(listed).filter((f) => !tracked.includes(f)), [], 'scripts/media.json 裡有已經不存在的檔案');
});

test('中文檔名的圖也列得到（git 預設會把它加引號跳脫）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, '走勢圖.png'), 'x');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    assert.deepEqual(gitFiles(dir).filter((f) => MEDIA.test(f)), ['走勢圖.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

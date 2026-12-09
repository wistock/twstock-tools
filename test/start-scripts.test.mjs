// 一般使用者的入口：啟動腳本照 lockfile 安裝、在 Mac／Linux 可直接執行；README 講清楚怎麼取得與放行。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const APP = 'apps/market-barometer';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('三支啟動腳本：有 lockfile 用 npm ci --omit=dev，沒有才 npm install', () => {
  for (const f of ['start.sh', 'start.command', 'start.bat']) {
    const t = read(`${APP}/${f}`);
    assert.match(t, /package-lock\.json/, f);
    assert.match(t, /npm ci --omit=dev/, f);
    assert.match(t, /npm install --omit=dev/, f);
    assert.ok(t.indexOf('npm ci --omit=dev') < t.indexOf('npm install --omit=dev'), `${f}：應先判斷 lockfile 再退回 npm install`);
  }
});

test('start.sh／start.command 在版控裡有執行權限（壓縮檔解開後可以直接雙擊）', () => {
  const modes = execFileSync('git', ['ls-files', '-s', `${APP}/start.sh`, `${APP}/start.command`], { cwd: ROOT, encoding: 'utf8' })
    .trim()
    .split('\n');
  assert.equal(modes.length, 2);
  for (const line of modes) assert.match(line, /^100755 /, line);
});

test('README 有取得程式（Release／git clone）與 SmartScreen、Gatekeeper 放行步驟', () => {
  const t = read('README.md');
  for (const s of ['Releases', 'git clone', 'SmartScreen', '仍要執行', 'Gatekeeper', '右鍵', '仍要打開']) assert.ok(t.includes(s), s);
});

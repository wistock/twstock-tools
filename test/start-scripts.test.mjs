// 一般使用者的入口：啟動腳本照 lockfile 安裝、在 Mac／Linux 可直接執行；README 講清楚怎麼取得與放行。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const APP = 'apps/market-barometer';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('三支啟動腳本：有 lockfile 用 npm ci --omit=dev，沒有才 npm install', () => {
  for (const f of ['start.sh', 'start.command', 'scripts/start-windows.ps1']) {
    const t = read(`${APP}/${f}`);
    assert.match(t, /package-lock\.json/, f);
    assert.match(t, /npm ci --omit=dev/, f);
    assert.match(t, /npm install --omit=dev/, f);
    assert.ok(t.indexOf('npm ci --omit=dev') < t.indexOf('npm install --omit=dev'), `${f}：應先判斷 lockfile 再退回 npm install`);
  }
});

test('Windows：start.bat 只有 ASCII（cmd 讀 UTF-8 中文會切壞成指令而閃退），流程交給有 BOM 的 PowerShell 腳本', () => {
  const bat = fs.readFileSync(path.join(ROOT, APP, 'start.bat'));
  assert.ok(bat.every((b) => b < 0x80), 'start.bat 不得含非 ASCII 字元');
  assert.match(bat.toString(), /powershell .*-ExecutionPolicy Bypass -File "%~dp0scripts\\start-windows\.ps1" %\*/);
  const ps = fs.readFileSync(path.join(ROOT, APP, 'scripts/start-windows.ps1'));
  assert.deepEqual([...ps.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'Windows PowerShell 5.1 要有 BOM 才會用 UTF-8 讀中文');
  const t = ps.toString();
  for (const s of ['Install-NodeLts', 'SHASUMS256.txt', '-Verb RunAs', 'trap', 'while ($code -eq 42)']) assert.ok(t.includes(s), s);
});

test('start.sh／start.command 在版控裡有執行權限（壓縮檔解開後可以直接雙擊）', (t) => {
  const modes = gitFiles(ROOT, ['-s', `${APP}/start.sh`, `${APP}/start.command`]);
  if (!modes) return t.skip(NO_GIT);
  assert.equal(modes.length, 2);
  for (const line of modes) assert.match(line, /^100755 /, line);
});

test('README 有取得程式（Release／git clone）與 SmartScreen、Gatekeeper 放行步驟', () => {
  const t = read('README.md');
  for (const s of ['Releases', 'git clone', 'SmartScreen', '仍要執行', 'Gatekeeper', '右鍵', '仍要打開']) assert.ok(t.includes(s), s);
});

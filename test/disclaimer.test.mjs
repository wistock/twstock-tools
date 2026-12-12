// 免責聲明要出現在使用者會看到的每個入口：文件、設定精靈、啟動腳本、網頁頁尾
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const APP = 'apps/market-barometer';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('DISCLAIMER.md：範例非正式產品、不背書不負責、非投資建議、其他資料來源自行評估、下載即同意（中英）', () => {
  const t = read('DISCLAIMER.md');
  for (const s of ['即表示你已閱讀並同意', '不是** Wistock 推出的正式產品', '不構成任何投資建議', '請你自行評估風險', '基本市況報導', 'OpenAPI', 'not** an official Wistock product', 'Not investment advice']) assert.ok(t.includes(s), s);
});

test('README 都連到免責聲明，並在開頭講明是範例', () => {
  for (const [f, link] of [['README.md', 'DISCLAIMER.md'], [`${APP}/README.zh-TW.md`, '../../DISCLAIMER.md'], [`${APP}/README.md`, '../../DISCLAIMER.md']]) {
    const t = read(f);
    assert.ok(t.includes(`](${link})`), `${f} 要連到 ${link}`);
    const head = t.slice(0, 2500);
    assert.ok(/不是 Wistock 推出的正式產品|not an official Wistock product/.test(head), `${f} 開頭要講明不是官方正式產品`);
  }
});

test('設定精靈第一步就問免責說明；沒同意時三支啟動腳本都不啟動', () => {
  const setup = read(`${APP}/setup.mjs`);
  assert.ok(setup.indexOf('askDisclaimer(') < setup.indexOf('① 現在登入 Wistock'), '免責說明要在登入之前');
  for (const f of ['start.sh', 'start.command', 'scripts/start-windows.ps1']) {
    const t = read(`${APP}/${f}`);
    assert.ok(/設定沒有完成，未啟動/.test(t), `${f}：設定沒完成要停下`);
  }
});

test('儀表板與設定頁的頁尾都有免責說明', () => {
  for (const f of ['index.html', 'admin.html']) {
    const t = read(`${APP}/dashboard/${f}`);
    assert.ok(t.includes('id="disc"') && t.includes('開源應用範例') && t.includes('不構成投資建議') && t.includes('DISCLAIMER.md'), f);
  }
});

test('Release 壓縮檔附上 DISCLAIMER.md（README 開頭連到它，下載的人一定要拿得到）', () => {
  const lines = read(`${APP}/publish-workflows/release.yml`).split('\n');
  const i = lines.findIndex((l) => l.includes('git archive'));
  const archive = `${lines[i]} ${lines[i + 1]}`;
  assert.match(archive, /\bDISCLAIMER\.md\b/);
  assert.match(archive, /\bLICENSE\b/);
});

test('Release 同時附固定檔名 twstock-tools.zip（教學頁的下載鈕用 releases/latest/download/twstock-tools.zip）', () => {
  for (const f of ['.github/workflows/release.yml', `${APP}/publish-workflows/release.yml`]) {
    const t = read(f);
    assert.match(t, /cp "twstock-tools-\$\{GITHUB_REF_NAME\}\.zip" twstock-tools\.zip/, f);
    assert.match(t, /files: "twstock-tools\*\.zip"/, f);
  }
});

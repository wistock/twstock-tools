// 綠燈不能被掏空：每個套件的 test script 都讓 node --test 自己找測試檔，新增的測試檔不會被漏跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const PACKAGES = ['packages/kit', 'apps/market-barometer', 'templates/basic'];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('kit、app、範本的 test script 是 node --test（自動找 test/ 底下的測試，不逐一列檔）', () => {
  for (const dir of PACKAGES) assert.equal(JSON.parse(read(`${dir}/package.json`)).scripts.test, 'node --test', dir);
});

test('根目錄 npm test 先跑 repo 層級測試再跑所有 workspace', () => {
  const s = JSON.parse(read('package.json')).scripts;
  assert.equal(s['test:repo'], 'cd test && node --test');
  // 內部開發樹多跑 internal/ 的測試；公開版由 export-public 拿掉這一段
  assert.match(s.test, /^npm run test:repo && (npm run test:internal && )?npm test --workspaces/);
});

test('test/ 資料夾裡只放 *.test.mjs（其他檔案會被 node --test 當成測試執行，或該是測試卻沒被找到）', () => {
  const files = execFileSync('git', ['ls-files', 'test', ...PACKAGES.map((d) => `${d}/test`)], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(files.length >= 10, '應該有找到測試檔');
  assert.deepEqual(files.filter((f) => !f.endsWith('.test.mjs')), []);
});

test('CI 會跑到根目錄測試與畫面冒煙測試', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /npm run test:repo|run: npm test\s*$/m);
  assert.match(ci, /npm run test:ui -w market-barometer/);
  assert.equal(JSON.parse(read('apps/market-barometer/package.json')).scripts['test:ui'], 'node scripts/smoke.mjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'apps/market-barometer/scripts/smoke.mjs')));
});

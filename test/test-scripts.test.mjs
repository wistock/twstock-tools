// 綠燈不能被掏空：每個套件的 test script 都讓 node --test 自己找測試檔，新增的測試檔不會被漏跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';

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

test('test/ 資料夾裡只放 *.test.mjs（其他檔案會被 node --test 當成測試執行，或該是測試卻沒被找到）', (t) => {
  const files = gitFiles(ROOT, ['test', ...PACKAGES.map((d) => `${d}/test`)]);
  if (!files) return t.skip(NO_GIT);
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

test('版控檢查：不是 git 工作樹時略過（下載的壓縮檔也能 npm test）；CI 上拿不到就丟錯', async () => {
  const os = await import('node:os');
  const { gitFiles } = await import('../scripts/git-files.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-git-'));
  const saved = process.env.CI;
  try {
    delete process.env.CI;
    assert.equal(gitFiles(dir), null);
    process.env.CI = 'true';
    assert.throws(() => gitFiles(dir), /CI 上必須是 git 工作樹/);
  } finally {
    if (saved === undefined) delete process.env.CI;
    else process.env.CI = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const own = gitFiles(ROOT);
  if (own) assert.ok(own.length > 50, '本 repo 是 git 工作樹時要拿得到完整清單');
});

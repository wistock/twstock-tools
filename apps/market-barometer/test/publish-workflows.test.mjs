// workflow 的供應鏈與正確性守門：第三方 Action 必須釘 40 字元 commit SHA（含 .github/workflows）；
// release 的「推 image」與「發 release」不得共用同一個 job 的寫入權限；release.yml 引用的本地檔案都要存在。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '../../..');
const PUBLISH = 'apps/market-barometer/publish-workflows';
const ymls = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.yml')).map((f) => `${dir}/${f}`);
const files = [...ymls(PUBLISH), ...ymls('.github/workflows')];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('有 workflow 檔可檢查；只剩 monorepo 用得到的 release.yml', () => {
  assert.deepEqual(ymls(PUBLISH), [`${PUBLISH}/release.yml`]);
  assert.ok(files.includes('.github/workflows/ci.yml'));
});

for (const f of files) {
  test(`${f}：所有 uses 都釘 40 字元 SHA 並註明版本`, () => {
    const uses = read(f).split('\n').filter((l) => /^\s*-?\s*uses:/.test(l));
    assert.ok(uses.length > 0);
    for (const l of uses) {
      assert.match(l, /uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s*v\d/, `未釘 SHA：${l.trim()}`);
    }
  });
}

test('release.yml：頂層無權限、image 與 release 各只有一種寫入權限', () => {
  const t = read(`${PUBLISH}/release.yml`);
  assert.match(t, /^permissions:\s*\{\}\s*$/m, '頂層 permissions 必須是 {}');
  const writes = [...t.matchAll(/^\s{4}permissions:\s*\{([^}]*)\}/gm)].map((m) => m[1].match(/(\w+):\s*write/g) ?? []);
  assert.equal(writes.length, 2, '應有兩個 job 各自宣告 permissions');
  for (const w of writes) assert.equal(w.length, 1, `單一 job 不得同時有多種寫入權限：${w}`);
  assert.notDeepEqual(writes[0], writes[1]);
});

test('release.yml 引用的每個本地檔案都存在（以 repo 根目錄為準）', () => {
  const t = read(`${PUBLISH}/release.yml`).replace(/\$\{\{[^}]*\}\}/g, '').replace(/https?:\/\/\S+/g, '');
  const GENERATED = new Set(['notes.md']);
  const refs = new Set(
    [...t.matchAll(/(?<![\w/.-])((?:apps|packages|scripts|templates)(?:\/[\w.-]+)*|[\w-]+\.(?:json|md|mjs)|LICENSE)(?![\w/.-])/g)]
      .map((m) => m[1])
      .filter((r) => !GENERATED.has(r)),
  );
  for (const must of ['packages', 'apps/market-barometer', 'package.json', 'package-lock.json', 'LICENSE', 'README.md', 'apps/market-barometer/Dockerfile']) {
    assert.ok(refs.has(must), `release.yml 應引用 ${must}`);
  }
  for (const r of refs) assert.ok(fs.existsSync(path.join(ROOT, r)), `release.yml 引用的 ${r} 不存在`);
});

test('release.yml 在根目錄跑全部測試，不假設單一 app repo', () => {
  const t = read(`${PUBLISH}/release.yml`);
  assert.match(t, /run: npm ci && npm test$/m);
  assert.match(t, /file: apps\/market-barometer\/Dockerfile/);
  assert.doesNotMatch(t, /test-agent|test-build|test-explain/);
});

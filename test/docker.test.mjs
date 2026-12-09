// Docker 預設只綁本機：容器裡的設定頁有管理權限，不能預設開到區網或網際網路。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');

test('docker-compose 的每個對外埠都綁 127.0.0.1（8787、8788）', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'apps/market-barometer/docker-compose.yml'), 'utf8');
  const line = yml.split('\n').find((l) => /^\s*ports:/.test(l));
  assert.ok(line, '找不到 ports 設定');
  const ports = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ports.map((p) => p.split(':').at(-1)).sort(), ['8787', '8788']);
  for (const p of ports) assert.match(p, /^127\.0\.0\.1:\d+:\d+$/, p);
});

test('README 的 Docker 段說明要開區網得自行改', () => {
  const t = fs.readFileSync(path.join(ROOT, 'apps/market-barometer/README.zh-TW.md'), 'utf8');
  assert.match(t, /"127\.0\.0\.1:8787:8787"` 改成 `"8787:8787"`/);
});

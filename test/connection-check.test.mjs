// examples/connection-check 的 Python 測試也跟著 npm test 跑。測試不需要 mcp 套件，全部都會執行。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = path.join(import.meta.dirname, '..', 'examples/connection-check');
const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))']).status === 0);

test('MCP 連線健檢範例的測試', { skip: !python && !process.env.CI && '這台沒有 Python 3.10 以上' }, () => {
  assert.ok(python, 'CI 一定要有 Python 3.10 以上，不然這組測試等於沒跑');
  const r = spawnSync(python, ['-B', '-m', 'unittest', '-v', 'test_check'], { cwd, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /Ran 34 tests/);
  assert.doesNotMatch(r.stderr, /skipped/, r.stderr);
});

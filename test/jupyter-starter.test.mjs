// examples/jupyter-starter：筆記本沒有輸出（Node 端查一次，不依賴 Python），以及 Python 測試也跟著 npm test 跑。
// Python 測試要 pandas：這台沒有就跳過；CI 一定要有（CI 先建好含 pandas、matplotlib 的環境，用 TWSTOCK_PYTHON 指給這支測試），不然等於沒跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = path.join(import.meta.dirname, '..', 'examples/jupyter-starter');
const probe = 'import sys, pandas; sys.exit(sys.version_info < (3, 10))';
const python = [process.env.TWSTOCK_PYTHON, 'python3', 'python'].filter(Boolean).find((p) => spawnSync(p, ['-c', probe]).status === 0);

test('starter.ipynb 放進版控時沒有輸出、沒有執行紀錄', () => {
  const nb = JSON.parse(fs.readFileSync(path.join(cwd, 'starter.ipynb'), 'utf8'));
  const code = nb.cells.filter((c) => c.cell_type === 'code');
  assert.ok(code.length >= 6);
  for (const c of code) {
    assert.deepEqual(c.outputs, [], '有輸出：先 jupyter nbconvert --clear-output --inplace starter.ipynb');
    assert.equal(c.execution_count, null);
  }
});

test('Jupyter 起手式範例的測試', { skip: !python && !process.env.CI && '這台沒有 Python 3.10 以上加 pandas' }, () => {
  assert.ok(python, 'CI 一定要有 Python 3.10 以上與 pandas，不然這組測試等於沒跑');
  const r = spawnSync(python, ['-B', '-m', 'unittest', '-v', 'test_wistock_df', 'test_chart_style', 'test_notebook'], {
    cwd, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', MPLBACKEND: 'Agg' },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /Ran \d+ tests/);
  if (process.env.CI) assert.doesNotMatch(r.stderr, /skipped/, 'CI 不該有被跳過的測試（少裝了套件）：\n' + r.stderr);
});

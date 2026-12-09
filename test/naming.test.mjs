// 舊名稱前綴不得殘留：環境變數一律 STOCKTOOLS_*，瀏覽器儲存鍵一律 stocktools*。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const TEXT = /\.(mjs|js|json|html|md|yml|sh|bat|command|toml|css)$|Dockerfile$/;

test('版控內的文字檔沒有 WP_ 環境變數或 wpTheme 舊鍵名', (t) => {
  const tracked = gitFiles(ROOT);
  if (!tracked) return t.skip(NO_GIT);
  const files = tracked.filter((f) => TEXT.test(f) && f !== 'package-lock.json' && f !== 'test/naming.test.mjs');
  assert.ok(files.length > 50, '應該檢查到整個 repo 的檔案');
  const hits = files.flatMap((f) =>
    fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').flatMap((l, i) => (/\bWP_[A-Z]|wpTheme/.test(l) ? [`${f}:${i + 1}`] : [])),
  );
  assert.deepEqual(hits, []);
});

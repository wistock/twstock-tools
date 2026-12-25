// 版本號只能有一個：所有版本檔、package-lock 的 workspace 版本、CHANGELOG 都要對得上；發版腳本一次改全部。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';
import { VERSION_FILES, CHANGELOG, readVersions, release, nextVersion } from '../scripts/release.mjs';

const ROOT = path.join(import.meta.dirname, '..');

test('所有版本檔的版本號相等', () => {
  const versions = readVersions(ROOT);
  assert.equal(new Set(Object.values(versions)).size, 1, JSON.stringify(versions, null, 1));
});

test('版控裡每個帶 version 的設定檔都列在發版清單（範本與 lockfile 除外）', (t) => {
  const tracked = gitFiles(ROOT, ['*.json']);
  if (!tracked) return t.skip(NO_GIT);
  const withVersion = tracked.filter((f) => {
    // server.json 是官方 MCP 目錄的上架資料：version 是目錄條目的版本，改內容就要換號，不跟工具一起發版
    if (f === 'server.json') return false;
    if (f === 'package-lock.json' || f.startsWith('templates/') || f.includes('/data/') || f.endsWith('roadmap.json')) return false;
    return 'version' in JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  });
  assert.deepEqual(withVersion.sort(), [...VERSION_FILES].sort());
});

test('package-lock 的 workspace 版本與依賴寫法跟 package.json 一致、沒有殘留的已刪除 app', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const version = readVersions(ROOT)['package.json'];
  for (const k of ['', 'packages/kit', 'apps/market-barometer']) assert.equal(lock.packages[k].version, version, k || 'root');
  const apps = fs.readdirSync(path.join(ROOT, 'apps')).filter((d) => !d.startsWith('.'));
  for (const k of Object.keys(lock.packages).filter((k) => k.startsWith('apps/'))) {
    assert.ok(apps.includes(k.slice(5)), `lockfile 殘留 ${k}`);
  }
  for (const f of ['apps/market-barometer/package.json', 'templates/basic/package.json']) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')).dependencies['@stocktools/kit'], '*', f);
  }
});

test('CHANGELOG 有目前版本的段落', () => {
  const v = readVersions(ROOT)['package.json'];
  assert.match(fs.readFileSync(path.join(ROOT, CHANGELOG), 'utf8'), new RegExp(`^## \\[${v.replaceAll('.', '\\.')}\\]`, 'm'));
});

function copy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-'));
  for (const f of [...VERSION_FILES, CHANGELOG]) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  return dir;
}

test('發版腳本：不帶參數＝發目前版本，所有檔案一起改、待發段落標日期', () => {
  const dir = copy();
  const before = readVersions(dir)['package.json'];
  const v = release(dir, undefined, '2027-01-02');
  assert.equal(v, before);
  assert.ok(Object.values(readVersions(dir)).every((x) => x === v));
  const cl = fs.readFileSync(path.join(dir, CHANGELOG), 'utf8');
  assert.match(cl, new RegExp(`^## \\[Unreleased\\]\\n\\n## \\[${v.replaceAll('.', '\\.')}\\] - 2027-01-02$`, 'm'));
  assert.doesNotMatch(cl, /\] - Unreleased/);
  // 再發一個 minor：從新的 [Unreleased] 段落接下去，各檔排版不變
  const raw = fs.readFileSync(path.join(dir, 'apps/market-barometer/gemini-extension.json'), 'utf8');
  const next = release(dir, 'minor', '2027-02-03');
  assert.equal(next, nextVersion(v, 'minor'));
  assert.ok(Object.values(readVersions(dir)).every((x) => x === next));
  assert.equal(fs.readFileSync(path.join(dir, 'apps/market-barometer/gemini-extension.json'), 'utf8'), raw.replace(`"version":"${v}"`, `"version":"${next}"`));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('發版腳本：版本不一致或沒有待發段落就拒絕，不改任何檔', () => {
  const dir = copy();
  const pkg = path.join(dir, 'packages/kit/package.json');
  fs.writeFileSync(pkg, fs.readFileSync(pkg, 'utf8').replace(/"version": "[^"]*"/, '"version": "0.0.1"'));
  assert.throws(() => release(dir, 'patch', '2027-01-01'), /版本檔不一致/);
  fs.copyFileSync(path.join(ROOT, 'packages/kit/package.json'), pkg);
  const cl = path.join(dir, CHANGELOG);
  fs.writeFileSync(cl, fs.readFileSync(cl, 'utf8').replace(/^## \[[^\]]+\] - Unreleased$/m, '## [9.9.9] - 2020-01-01').replace(/^## \[Unreleased\]$/m, ''));
  const snapshot = readVersions(dir);
  assert.throws(() => release(dir, 'patch', '2027-01-01'), /沒有待發段落/);
  assert.deepEqual(readVersions(dir), snapshot);
  assert.throws(() => nextVersion('1.0.0', 'huge'), /看不懂/);
  fs.rmSync(dir, { recursive: true, force: true });
});

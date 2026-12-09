// 發版：npm run release -- [patch|minor|major|x.y.z]
// 不帶參數＝發佈目前版本。所有版本檔一次改成同一個版本，CHANGELOG 的待發段落標上今天日期。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** 版本號必須一致的檔案（相對 repo 根目錄）。新增 app 或 plugin 設定檔時加進來，測試會檢查。 */
export const VERSION_FILES = [
  'package.json',
  'packages/kit/package.json',
  'apps/market-barometer/package.json',
  'apps/market-barometer/.claude-plugin/plugin.json',
  'apps/market-barometer/gemini-extension.json',
];
export const CHANGELOG = 'apps/market-barometer/CHANGELOG.md';

// 待發段落：「## [Unreleased]」或「## [1.2.0] - Unreleased」
const PENDING = /^## \[(?:Unreleased|\d+\.\d+\.\d+)\](?: - Unreleased)?[ \t]*$/m;

export function readVersions(root) {
  return Object.fromEntries(VERSION_FILES.map((f) => [f, JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).version]));
}

export function nextVersion(current, target) {
  if (!target) return current;
  if (/^\d+\.\d+\.\d+$/.test(target)) return target;
  const [a, b, c] = current.split('.').map(Number);
  if (target === 'major') return `${a + 1}.0.0`;
  if (target === 'minor') return `${a}.${b + 1}.0`;
  if (target === 'patch') return `${a}.${b}.${c + 1}`;
  throw new Error(`看不懂的版本參數：${target}（用 patch｜minor｜major｜x.y.z）`);
}

/** 改寫所有版本檔與 CHANGELOG，回傳新版本。保留各檔原本的排版，只換 version 欄位。 */
export function release(root, target, today) {
  const versions = Object.values(readVersions(root));
  if (new Set(versions).size !== 1) throw new Error(`版本檔不一致：${versions.join('、')}，請先統一`);
  const version = nextVersion(versions[0], target);
  const changelogFile = path.join(root, CHANGELOG);
  const changelog = fs.readFileSync(changelogFile, 'utf8');
  if (!PENDING.test(changelog)) throw new Error('CHANGELOG 沒有待發段落（## [Unreleased] 或 ## [x.y.z] - Unreleased），請先寫好這版的內容');
  for (const f of VERSION_FILES) {
    const file = path.join(root, f);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`));
  }
  fs.writeFileSync(changelogFile, changelog.replace(PENDING, `## [Unreleased]\n\n## [${version}] - ${today}`));
  return version;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const root = path.join(import.meta.dirname, '..');
  try {
    const v = release(root, process.argv[2], new Date().toISOString().slice(0, 10));
    execFileSync('npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    console.log(`✓ 版本 ${v}（${VERSION_FILES.length} 個版本檔與 package-lock.json 已更新）\n確認 ${CHANGELOG} 的 [${v}] 內容後：\n  git commit -am "release v${v}" && git tag v${v} && git push --follow-tags\n（推上 tag 後，GitHub Actions 會測試並發佈 Release 壓縮檔與 Docker 映像）`);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
}

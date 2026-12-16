// Wistock MCP 網址只在 kit 的 DEFAULT_MCP_URL 定義一次：文件、plugin 設定、artifact 裡寫到的都必須等於它。
// 日後切正式站只改 packages/kit/src/mcp.mjs 一行，漏改哪份文件這裡就會紅。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitFiles, NO_GIT } from '../scripts/git-files.mjs';
import { DEFAULT_MCP_URL } from '../packages/kit/src/mcp.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const tracked = gitFiles(ROOT);
// CLAUDE.md 是內部開發規則（會寫到開發用的測試站），不進公開版，不在檢查範圍
const SCANNED = (tracked || []).filter((f) => f !== 'CLAUDE.md').filter(
  (f) => f.endsWith('.md') || path.basename(f) === '.mcp.json' || path.basename(f) === 'gemini-extension.json' || /(^|\/)artifact\/[^/]+\.html$/.test(f),
);
// 官網的圖文教學頁（給人看的網頁，不是 MCP 端點），網址只准這一種寫法
const GUIDE_URL = 'https://www.wistock.ai/mcp/?src=dev';
const URL_RE = /https?:\/\/[^\s"'`<>()\]]*wistock\.ai\/mcp[^\s"'`<>()\]]*/g;

test('有掃到該掃的檔案', (t) => {
  if (!tracked) return t.skip(NO_GIT);
  for (const f of ['README.md', 'apps/market-barometer/.mcp.json', 'apps/market-barometer/gemini-extension.json', 'apps/market-barometer/artifact/index.html']) {
    assert.ok(SCANNED.includes(f), f);
  }
});

test('文件、plugin 設定、artifact 裡的 Wistock MCP 網址都等於 DEFAULT_MCP_URL', (t) => {
  if (!tracked) return t.skip(NO_GIT);
  const wrong = SCANNED.flatMap((f) =>
    [...fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(URL_RE)].map((m) => m[0]).filter((u) => u !== DEFAULT_MCP_URL && u !== GUIDE_URL).map((u) => `${f}：${u}`),
  );
  assert.deepEqual(wrong, [], `應為 ${DEFAULT_MCP_URL}`);
});

test('plugin／extension 設定檔確實指向 DEFAULT_MCP_URL', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/market-barometer/.mcp.json'), 'utf8')).mcpServers.wistock.url, DEFAULT_MCP_URL);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/market-barometer/gemini-extension.json'), 'utf8')).mcpServers.wistock.httpUrl, DEFAULT_MCP_URL);
});

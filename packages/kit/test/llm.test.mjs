// 命令列型 AI（例如 claude -p）：一定要收尾。逾時殺整棵行程樹，不留下還在跑的子孫行程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from '../src/llm.mjs';

const NODE = JSON.stringify(process.execPath);
const node = (code) => `${NODE} -e ${JSON.stringify(code)}`;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('正常完成：stdin 進、stdout 出；非 0 結束帶 stderr 訊息', async () => {
  assert.equal(await runCommand(node('process.stdin.pipe(process.stdout)'), '你好'), '你好');
  await assert.rejects(runCommand(node('console.error("壞掉了");process.exit(3)'), ''), /壞掉了/);
  await assert.rejects(runCommand(node('process.exit(4)'), ''), /結束代碼 4/);
});

test('逾時：一定 reject，連孫行程（握著 stdout）一起殺掉，不殘留', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-'));
  const pidFile = path.join(dir, 'grandchild.pid');
  // 子行程再開一個睡很久、共用 stdout 的孫行程，自己也睡很久
  const script = `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'inherit'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},60000)`;
  const started = Date.now();
  await assert.rejects(runCommand(node(script), '', { timeout: 1500 }), /超過 2 秒沒有完成，已中止/);
  assert.ok(Date.now() - started < 10_000, '逾時後要很快收尾');
  const pid = +fs.readFileSync(pidFile, 'utf8');
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(pid), false, `孫行程 ${pid} 還活著`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('子行程已結束但孫行程還握著 stdout：仍會收尾（不會永遠等）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-'));
  const pidFile = path.join(dir, 'grandchild.pid');
  const script = `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'inherit',detached:false});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));c.unref();process.stdout.write('答案');process.exit(0)`;
  const started = Date.now();
  assert.equal(await runCommand(node(script), '', { timeout: 30_000 }), '答案');
  assert.ok(Date.now() - started < 10_000);
  const pid = +fs.readFileSync(pidFile, 'utf8');
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(pid), false, `孫行程 ${pid} 還活著`);
  fs.rmSync(dir, { recursive: true, force: true });
});

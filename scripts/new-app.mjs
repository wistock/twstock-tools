// npm run new-app -- my-tool  → apps/my-tool（從 templates/basic 複製並接上共用元件）
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.join(import.meta.dirname, '..');
const name = process.argv[2];
if (!/^[a-z][a-z0-9-]{1,40}$/.test(name || '')) {
  console.error('用法：npm run new-app -- <名稱>（小寫英文、數字、連字號）');
  process.exit(1);
}
const dir = path.join(root, 'apps', name);
if (fs.existsSync(dir)) {
  console.error(`✗ apps/${name} 已經存在`);
  process.exit(1);
}
const port = 8800 + fs.readdirSync(path.join(root, 'apps')).filter((f) => !f.startsWith('.')).length;
// 不用 fs.cpSync：Node 22 在 Windows 的中文路徑會直接當掉
await fs.promises.cp(path.join(root, 'templates/basic'), dir, { recursive: true });
for (const f of ['package.json', 'server.mjs', 'index.html']) {
  const file = path.join(dir, f);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('__NAME__', name).replaceAll('__PORT__', port));
}
execSync('npm install --no-audit --no-fund', { cwd: root, stdio: 'inherit' });
console.log(`\n✅ 建好了：apps/${name}\n   啟動：npm start -w ${name}　→ http://localhost:${port}`);

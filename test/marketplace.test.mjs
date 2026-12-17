// Claude plugin 市集（.claude-plugin/marketplace.json）：使用者用 `/plugin marketplace add wistock/twstock-tools`
// 或 claude.ai「Customize > Plugins > Add marketplace」加入。這裡擋住會讓安裝或自動更新壞掉的寫法。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const MCP_URL = 'https://chat.wistock.ai/mcp';
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const market = read('.claude-plugin/marketplace.json');

test('市集有名稱、擁有者、說明與至少一個 plugin', () => {
  assert.match(market.name, NAME);
  assert.ok(market.owner?.name, 'owner.name 必填');
  assert.ok(market.description, '沒有 description 會被警告');
  assert.ok(Array.isArray(market.plugins) && market.plugins.length > 0);
});

test('每個 plugin 的來源是 repo 內的相對路徑，且 plugin.json 名稱一致', () => {
  for (const p of market.plugins) {
    assert.match(p.name, NAME, p.name);
    assert.match(p.source, /^\.\/[^\\]+$/, `${p.name}：來源要以 ./ 開頭`);
    assert.ok(!p.source.includes('..'), `${p.name}：來源不能有 ..`);
    const manifest = read(path.join(p.source, '.claude-plugin/plugin.json'));
    assert.equal(manifest.name, p.name, `${p.name}：名稱不一致會讓安裝找不到 plugin`);
    assert.ok(p.description && manifest.description, `${p.name}：要有說明`);
  }
});

test('工具類 plugin 的名稱不掛資料提供者品牌；只有連線的那一個就是資料源本身，照實命名', () => {
  for (const p of market.plugins.filter((x) => x.name !== 'wistock-mcp')) assert.doesNotMatch(p.name + (read(path.join(p.source, '.claude-plugin/plugin.json')).displayName ?? ''), /wistock/i, p.name);
});

test('plugin 與市集都不寫 version：Claude 改用 git commit 判斷新版，開了自動更新的人每次發佈都會更新', () => {
  assert.equal(market.version, undefined);
  for (const p of market.plugins) {
    assert.equal(p.version, undefined, `${p.name}：市集項目不寫 version`);
    assert.equal(read(path.join(p.source, '.claude-plugin/plugin.json')).version, undefined, `${p.name}：plugin.json 寫了 version，沒升版號就收不到更新`);
  }
});

test('plugin 帶的 MCP 連線指向正式站', () => {
  for (const p of market.plugins) {
    const servers = read(path.join(p.source, '.mcp.json')).mcpServers;
    assert.deepEqual(servers, { wistock: { type: 'http', url: MCP_URL } }, p.name);
  }
});

test('每個 skill 的 frontmatter 名稱與資料夾一致、有說明，且不引用 plugin 以外的檔案', () => {
  let count = 0;
  for (const p of market.plugins) {
    const dir = path.join(ROOT, p.source, 'skills');
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
      const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
      assert.ok(fm, `${p.name}/${name}：缺 frontmatter`);
      assert.match(fm[1], new RegExp(`^name: ${name}$`, 'm'), `${p.name}/${name}：name 要等於資料夾名`);
      assert.match(fm[1], /^description: .{20,}$/m, `${p.name}/${name}：description 太短，Claude 不知道何時用`);
      assert.ok(!text.includes('../'), `${p.name}/${name}：安裝後只有 plugin 資料夾，不能引用外面的檔案`);
      count++;
    }
  }
  assert.ok(count >= 9, `應有至少 9 個 skill，實際 ${count}`);
});

test('圖表 skill 都要求標資料來源與日期、不給投資建議', () => {
  const dir = path.join(ROOT, 'plugins/tw-stock-charts/skills');
  for (const name of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
    for (const must of ['資料來源：Wistock', '資料日期', '不構成投資建議', '查不到']) assert.ok(text.includes(must), `${name} 缺「${must}」`);
  }
});

test('圖表 skill 在不能載入外部程式庫的環境（例如 Muse）要改用內嵌 SVG，版面不綁定單一圖表套件', () => {
  const dir = path.join(ROOT, 'plugins/tw-stock-charts/skills');
  const rules = new Set();
  for (const name of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
    const [body, common] = text.split('## 共同規則');
    for (const must of ['內嵌 SVG', '不載入任何外部程式', '不要用 AI 生圖功能']) assert.ok(common.includes(must), `${name} 缺「${must}」`);
    assert.doesNotMatch(body, /echarts/i, `${name}：版面指定 ECharts，會蓋掉 SVG 備援`);
    rules.add(common);
  }
  assert.equal(rules.size, 1, '每個 skill 的共同規則要逐字相同');
});

test('plugin.json 只用 Claude 認得的欄位（不認得的會在「管理市集」顯示警告）', () => {
  const KNOWN = new Set(['name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords',
    'commands', 'agents', 'skills', 'hooks', 'mcpServers', 'outputStyles', 'lspServers', 'userConfig', 'dependencies']);
  for (const p of market.plugins) {
    const keys = Object.keys(read(path.join(p.source, '.claude-plugin/plugin.json')));
    assert.deepEqual(keys.filter((k) => !KNOWN.has(k)), [], p.name);
  }
});

test('每個 plugin 在市集上顯示中文名稱（Claude 不支援依語系切換，只能給一個）', () => {
  for (const p of market.plugins) {
    const manifest = read(path.join(p.source, '.claude-plugin/plugin.json'));
    for (const dn of [p.displayName, manifest.displayName]) assert.match(dn ?? '', /\p{Script=Han}/u, `${p.name}：displayName 要是中文`);
    assert.equal(p.displayName, manifest.displayName, `${p.name}：市集與 plugin.json 的 displayName 要一致`);
  }
});

test('會跑選股策略的 skill 都要求避開只給前 N 檔的策略', () => {
  for (const p of market.plugins) {
    const dir = path.join(ROOT, p.source, 'skills');
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
      if (/run_strateg/.test(text)) assert.match(text, /資料只提供前 N 檔/, `${p.name}/${name}`);
    }
  }
});

test('wistock-mcp 只有連線：不含技能、指令或其他程式，並提醒不要和圖表外掛重複安裝', () => {
  const files = fs.readdirSync(path.join(ROOT, 'plugins/wistock-mcp'), { recursive: true }).map((f) => f.replaceAll('\\', '/')).sort();
  assert.deepEqual(files, ['.claude-plugin', '.claude-plugin/plugin.json', '.mcp.json']);
  assert.match(read('plugins/wistock-mcp/.claude-plugin/plugin.json').description, /台股圖表分析.*不用再裝/);
});

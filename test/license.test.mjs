// 授權檔必須是完整的標準 MIT 條文；各套件宣告同一種授權。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ').trim();

test('LICENSE 是完整的 MIT 條文（含免責全文），著作權人一致', () => {
  for (const f of ['LICENSE', 'apps/market-barometer/LICENSE']) {
    const t = flat(read(f));
    assert.match(t, /^MIT License Copyright \(c\) \d{4} twstock-tools contributors /, f);
    assert.ok(t.includes('WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,'), f);
    assert.ok(t.endsWith('OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.'), `${f} 結尾不完整`);
  }
});

test('根目錄、共用元件、app 的 package.json 都宣告 MIT', () => {
  for (const f of ['package.json', 'packages/kit/package.json', 'apps/market-barometer/package.json']) {
    assert.equal(JSON.parse(read(f)).license, 'MIT', f);
  }
});

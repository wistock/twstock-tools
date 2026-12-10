// 疊層順序：跳出視窗（新手導覽等共用的 .ov 遮罩）必須蓋過所有固定在頂端的元件（例如兩個分頁按鈕），否則按鈕會浮在視窗上面擋住內容
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const css = ['index.html', 'wow.css'].map((f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'dashboard', f), 'utf8')).join('\n');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));
const z = (body) => Number(/z-index:\s*(-?\d+)/.exec(body)?.[1] ?? NaN);

test('跳出視窗遮罩的 z-index 高於所有 sticky／fixed 元件', () => {
  const ov = rules.find((r) => r.sel === '.ov');
  assert.ok(ov, '找不到 .ov 規則');
  const top = rules.filter((r) => r.sel !== '.ov' && /position:\s*(sticky|fixed)/.test(r.body) && Number.isFinite(z(r.body)));
  assert.ok(top.some((r) => r.sel === '.tabs'), '應包含分頁按鈕 .tabs');
  for (const r of top) assert.ok(z(ov.body) > z(r.body), `${r.sel}（z-index ${z(r.body)}）會蓋住跳出視窗（.ov ${z(ov.body)}）`);
});

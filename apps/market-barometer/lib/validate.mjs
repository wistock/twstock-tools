// null、空字串、字串數字都不算：用 >= 比較時 null 會被當成 0 而通過
const inRange = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

/** 回傳錯誤訊息清單；空陣列＝格式正確 */
export function validate(d) {
  const errors = [];
  const ai = (label, s) => {
    if (typeof s !== 'string' || !s || [...s].length > 70) errors.push(`${label} 的 ai 必須存在且 ≤70 字`);
  };
  ai('market', d.market?.ai);
  for (const s of d.stocks || []) {
    ai(s.code, s.ai);
    for (const k of ['chip', 'tech', 'fund']) if (!inRange(s[k], 10)) errors.push(`${s.code}.${k} 需為 0-10 的數字（缺漏不能當 0）`);
    for (const k of ['opp', 'risk']) if (!inRange(s[k], 100)) errors.push(`${s.code}.${k} 需為 0-100 的數字`);
  }
  for (const p of d.picks || []) {
    ai(p.code, p.ai);
    if (!p.why?.length) errors.push(`${p.code} 缺少選股原因 why`);
    if (!inRange(p.score, 100)) errors.push(`${p.code}.score 需為 0-100 的數字`);
    if (p.health) for (const k of ['chip', 'tech', 'fund']) if (!inRange(p.health[k], 10)) errors.push(`${p.code}.health.${k} 需為 0-10 的數字`);
  }
  if (!d.stocks?.length) errors.push('stocks 不可為空');
  return errors;
}

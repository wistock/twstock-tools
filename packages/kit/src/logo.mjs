// 讓使用者換成自己的 logo。只收點陣圖：SVG 可以夾帶程式碼，不開放上傳。
import fs from 'node:fs';
import path from 'node:path';

const TYPES = [
  { ext: 'png', type: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  { ext: 'jpg', type: 'image/jpeg', test: (b) => b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  { ext: 'webp', type: 'image/webp', test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
];
export const MAX_LOGO_BYTES = 500 * 1024;

/** 使用者的 logo 在 data/logo.{png,jpg,webp}（也可以自己把檔案放進去）；沒有就用預設。 */
export function currentLogo(fallback, dir = 'data') {
  for (const t of TYPES) {
    const file = path.join(dir, `logo.${t.ext}`);
    if (fs.existsSync(file)) return { file, type: t.type, custom: true };
  }
  return { file: fallback, type: fallback.endsWith('.svg') ? 'image/svg+xml' : 'image/png', custom: false };
}

export function resetLogo(dir = 'data') {
  for (const t of TYPES) fs.rmSync(path.join(dir, `logo.${t.ext}`), { force: true });
}

export function saveLogo(base64, dir = 'data') {
  const bytes = Buffer.from(String(base64 || '').replace(/^data:[^,]*,/, ''), 'base64');
  const kind = TYPES.find((t) => t.test(bytes));
  if (!kind) throw new Error('只接受 PNG、JPG 或 WebP 圖片');
  if (bytes.length > MAX_LOGO_BYTES) throw new Error('圖片請小於 500 KB');
  resetLogo(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `logo.${kind.ext}`), bytes);
}

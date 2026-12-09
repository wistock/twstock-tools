// 把 demo/demo.webm 做成成品：剪掉開頭空白、配上合成配樂與轉場音效 → demo.mp4；無聲精簡版 → demo.gif
// 用法：由 record-demo.mjs 錄完後自動執行；也可單獨 node scripts/encode-demo.mjs 重新輸出（需 ffmpeg 與 demo.webm、cues.json）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const DIR = process.env.DEMO_OUT || 'demo';
const probe = (f) => +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString();
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
// 從片頭卡出現前一點開始（前面是頁面載入的空白）
const first = JSON.parse(fs.readFileSync(`${DIR}/cues.json`, 'utf8'))[0]?.t ?? 0.6;
const raw = probe(`${DIR}/demo.webm`), TRIM = Math.max(0, first - 0.05), SPEED = 1, // 原速：加速會讓操作看起來像快轉、字幕來不及讀，要變短就剪內容
  dur = (raw - TRIM) / SPEED;

ff('-i', `${DIR}/demo.webm`, '-vf', `trim=start=${TRIM},setpts=(PTS-STARTPTS)/${SPEED},fps=30`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', `${DIR}/video.mp4`);
const cues = JSON.parse(fs.readFileSync(`${DIR}/cues.json`, 'utf8')).map((c) => ({ ...c, t: (c.t - TRIM) / SPEED }));
fs.writeFileSync(`${DIR}/cues.out.json`, JSON.stringify(cues));
execFileSync(process.execPath, [new URL('./demo-audio.mjs', import.meta.url).pathname, String(dur), `${DIR}/cues.out.json`, `${DIR}/audio.wav`], { stdio: 'inherit' });
ff('-i', `${DIR}/video.mp4`, '-i', `${DIR}/audio.wav`, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', `${DIR}/demo.mp4`);
ff('-i', `${DIR}/video.mp4`, '-vf', 'fps=8,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', `${DIR}/demo.gif`);
for (const f of ['video.mp4', 'audio.wav', 'cues.out.json']) fs.rmSync(`${DIR}/${f}`);
// demo.webm 與 cues.json 是錄影原檔，不進版控（見 .gitignore）
const mb = (f) => (fs.statSync(`${DIR}/${f}`).size / 1e6).toFixed(1);
console.log(`原速 ${raw.toFixed(1)} 秒 → 成品 ${probe(`${DIR}/demo.mp4`).toFixed(1)} 秒；demo.mp4 ${mb('demo.mp4')} MB、demo.gif ${mb('demo.gif')} MB`);

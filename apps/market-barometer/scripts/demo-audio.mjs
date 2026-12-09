// 示範影片的配樂與轉場音效：全部由程式即時合成（沒有取樣、沒有外部音檔，所以沒有版權問題）。
// 用法：node scripts/demo-audio.mjs <秒數> <cues.json> <輸出.wav>
//   cues.json：[{t:秒, kind:'cap'|'card'}]，時間已換算成成品影片的時間軸。
import fs from 'node:fs';

const [, , durArg, cuesFile, out] = process.argv;
const DUR = Number(durArg);
if (!(DUR > 0) || !cuesFile || !out) throw new Error('用法：node scripts/demo-audio.mjs <秒數> <cues.json> <輸出.wav>');
const cues = JSON.parse(fs.readFileSync(cuesFile, 'utf8'));

const SR = 44100, N = Math.ceil(DUR * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;

function add(t0, len, fn, gl = 1, gr = 1) {
  const a = Math.max(0, Math.floor(t0 * SR)), b = Math.min(N, Math.floor((t0 + len) * SR));
  for (let i = a; i < b; i++) { const v = fn((i - a) / SR); L[i] += v * gl; R[i] += v * gr; }
}

// 和弦進行（每和弦 2 小節，100 BPM）：Fmaj7 → G6 → Em7 → Am7，明亮但不吵
const BEAT = 0.6, BAR = BEAT * 4;
const CHORDS = [[53, 57, 60, 64], [55, 59, 62, 64], [52, 55, 59, 62], [57, 60, 64, 67]];
for (let bar = 0; bar * BAR < DUR; bar++) {
  const ch = CHORDS[Math.floor(bar / 2) % CHORDS.length], t = bar * BAR;
  // 鋪底和弦：慢起音、輕微去諧
  for (const m of ch) add(t, BAR + 0.4, (x) => {
    const env = Math.min(1, x / 0.5) * Math.min(1, (BAR + 0.4 - x) / 0.6);
    return 0.035 * env * (Math.sin(2 * Math.PI * hz(m) * x) + 0.6 * Math.sin(2 * Math.PI * hz(m) * 1.003 * x));
  });
  // 低音：第 1、3 拍
  for (const k of [0, 2]) add(t + k * BEAT, BEAT * 1.8, (x) => 0.11 * Math.exp(-x * 2.2) * Math.sin(2 * Math.PI * hz(ch[0] - 12) * x));
  // 琶音：八分音符、左右輕微錯開
  for (let k = 0; k < 8; k++) {
    const m = ch[[0, 1, 2, 3, 2, 1, 2, 3][k]] + 12, pan = k % 2 ? 0.7 : 1;
    add(t + k * BEAT / 2, 0.5, (x) => 0.055 * Math.exp(-x * 7) * (Math.sin(2 * Math.PI * hz(m) * x) + 0.25 * Math.sin(4 * Math.PI * hz(m) * x)), pan, 1.7 - pan);
  }
  if (bar >= 1) {
    // 輕鼓：大鼓在 1、3 拍，高帽在反拍
    for (const k of [0, 2]) add(t + k * BEAT, 0.18, (x) => 0.22 * Math.exp(-x * 22) * Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-x * 30)) * x));
    for (let k = 0; k < 4; k++) { let prev = 0; add(t + k * BEAT + BEAT / 2, 0.05, (x) => { const n = rnd(), v = n - prev; prev = n; return 0.03 * Math.exp(-x * 80) * v; }); }
  }
}

// 轉場音效：字幕換段＝輕柔「咻」聲；片頭片尾卡＝鐘聲
for (const { t, kind } of cues) {
  if (t < 0 || t >= DUR) continue;
  if (kind === 'card') {
    for (const [m, d] of [[88, 0], [95, 0.09]]) add(t + d, 1.6, (x) => 0.09 * Math.exp(-x * 3) * (Math.sin(2 * Math.PI * hz(m) * x) + 0.3 * Math.sin(2 * Math.PI * hz(m) * 2.76 * x)));
  } else {
    let lp = 0;
    add(Math.max(0, t - 0.18), 0.4, (x) => {
      const env = Math.sin(Math.PI * Math.min(1, x / 0.4)) ** 2, k = 0.015 + 0.12 * (x / 0.4);
      lp += k * (rnd() - lp);
      return 0.22 * env * lp;
    });
  }
}

// 淡入淡出＋柔和限幅
for (let i = 0; i < N; i++) {
  const t = i / SR, g = Math.min(1, t / 0.6) * Math.min(1, (DUR - t) / 1.5);
  L[i] = Math.tanh(L[i] * 2.0 * g) * 0.8; R[i] = Math.tanh(R[i] * 2.0 * g) * 0.8;
}

const buf = Buffer.alloc(44 + N * 4);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) { buf.writeInt16LE(Math.round(L[i] * 32767), 44 + i * 4); buf.writeInt16LE(Math.round(R[i] * 32767), 46 + i * 4); }
fs.writeFileSync(out, buf);
console.log(out, `${DUR.toFixed(1)} 秒`, `${cues.length} 個轉場`);

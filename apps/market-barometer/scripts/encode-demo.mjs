// 把 demo/demo.webm 剪掉開頭空白，並等速加快成 ≤20 秒的 demo.mp4 與 demo.gif（速度自動計算，最低 1.15 倍）
import {execFileSync} from 'node:child_process';
const dur=+execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0','demo/demo.webm']).toString(),T0=0.8,speed=Math.max(1.15,(dur-T0)/19.4);
execFileSync('ffmpeg',['-loglevel','error','-y','-i','demo/demo.webm','-vf',`trim=start=${T0},setpts=(PTS-STARTPTS)/${speed.toFixed(3)},fps=25`,'-c:v','libx264','-pix_fmt','yuv420p','-crf','26','demo/demo.mp4']);
execFileSync('ffmpeg',['-loglevel','error','-y','-i','demo/demo.mp4','-vf','fps=7,scale=520:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=72[p];[b][p]paletteuse=dither=bayer:bayer_scale=4','demo/demo.gif']);
console.log(`原速 ${dur.toFixed(1)} 秒 → 加速 ${speed.toFixed(2)} 倍 →`,execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0','demo/demo.mp4']).toString().trim(),'秒');

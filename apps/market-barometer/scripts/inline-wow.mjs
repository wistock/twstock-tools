// 把 dashboard/wow.css 與 wow.js 內嵌進 artifact/index.html（artifact 必須是單一檔案）
import fs from 'node:fs';
let h=fs.readFileSync('artifact/index.html','utf8');const css=fs.readFileSync('dashboard/wow.css','utf8'),js=fs.readFileSync('dashboard/wow.js','utf8').replace(/<\/script/g,'<\\/script');
h=h.replace(/<style id="wowcss">[\s\S]*?<\/style>/,()=>`<style id="wowcss">${css}</style>`).replace(/<script id="wowjs">[\s\S]*?<\/script>/,()=>`<script id="wowjs">${js}</script>`);
fs.writeFileSync('artifact/index.html',h);console.log('✓ 已內嵌 wow.css / wow.js');

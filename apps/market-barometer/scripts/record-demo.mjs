// 錄製示範影片（約 25 秒原速，輸出時加速到 20 秒內）：node scripts/record-demo.mjs（需 npm i playwright）
// 使用範例資料；報價與 AI 解說皆為「模擬」，僅示範介面，非真實行情。
import {chromium} from 'playwright';import {spawn} from 'node:child_process';import fs from 'node:fs';import {createRequire} from 'node:module';import {freePort} from '@stocktools/kit/testing';import {buildView,snapshot} from '@stocktools/kit';
const PORT=await freePort(),BASE='http://127.0.0.1:'+PORT,srv=spawn(process.execPath,['server.mjs'],{stdio:'ignore',env:{...process.env,PORT:String(PORT)}});await new Promise(r=>setTimeout(r,1000));
fs.mkdirSync('demo',{recursive:true});
const b=await chromium.launch(),c=await b.newContext({colorScheme:'dark',viewport:{width:1100,height:760},recordVideo:{dir:'demo',size:{width:1100,height:760}}}),p=await c.newPage();
await p.addInitScript(()=>{localStorage.pi=1000;localStorage.seen=1;addEventListener('DOMContentLoaded',()=>{const d=document.createElement('div');d.textContent='🎬 示範影片：範例資料＋模擬報價＋示範用解說文字，非真實行情';d.style.cssText='position:fixed;bottom:0;left:0;right:0;background:#000c;color:#fff;text-align:center;padding:6px;z-index:99;font:14px sans-serif';document.body.append(d)})});
await p.clock.install({time:new Date('2026-12-07T00:59:57Z')});
const T0=Date.now();let n=0,fail=false,aiAt=null;const B=[['2330',1000,990],['2454',1285,1290],['4160',52.5,52]];
const IT={gauge:'示範：加權小漲，清單裡有 1 檔漲停、1 檔跌停，整體力道分歧。',race:'示範：漲停那檔領先，跌停那檔墊底，其餘小幅波動。',pos:'示範：多數股票在今日區間中段，漲停股貼在最右邊。',depth:'示範：買方排隊略多，但這只是掛單，隨時會變。',flow:'示範：主動買與主動賣差不多，方向還不明顯。',volume:'示範：成交量比平常熱，尤其是漲停的那一檔。',ecg:'示範：清單走勢分歧，強弱差距正在拉開。'};
// 大盤區用虛構資料（畫面會標「示範資料」）
const NOW=new Date('2026-12-07T10:00:00+08:00'),codes=[],stocks={},quotes={};for(let i=0;i<600;i++){const c=String(1100+i),g=i%12,ch=((i*37)%11)-5+(g-6)*.4;codes.push(c);stocks[c]={ind:String(21+g)};quotes[c]={price:+(100+ch*.6).toFixed(2),yclose:100,volume:50+i%90,limitUp:103,limitDown:97}}
const snap=snapshot({day:'2026-12-07',at:NOW.getTime(),startedAt:0,scope:'all',codes,stocks,quotes,index:{tse_t00:{price:22120,yclose:22000,high:22160,low:21940,ts:NOW.getTime()},otc_o00:{price:271.2,yclose:272,high:273,low:270,ts:NOW.getTime()}},minute:60,curves:{'2026-12-04':{60:50000}}});
const pts=Array.from({length:61},(_,i)=>({minute:i,tse:+(.55*i/60+.12*Math.sin(i/5)).toFixed(2),otc:+(-.3*i/60+.1*Math.cos(i/4)).toFixed(2),up:300+i,down:280-i}));
await p.route('**/api/market',r=>r.fulfill({json:{scope:'all',...buildView(snap,pts,{now:NOW}),demo:true}}));
// 自選股看盤走 /api/watch（已補好價的報價）；舊的 /api/quotes 轉送已移除
const watchJson=rows=>({json:{at:Date.now(),series:{},rows:rows.map(x=>({...x,zs:x.z==='-'?'none':'live'}))}});
await p.route('**/api/watch*',r=>{if(fail)return r.abort();if(Date.now()-T0<4300)return r.fulfill(watchJson(B.map(([c,z,y])=>({c,z:'-',y:String(y),t:'08:59:50'}))));n+=2;const s=n*10,t=`10:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
const mk=(c,z0,y,k)=>{const m=z0*(1+0.004*Math.sin(n/2+k)+0.0007*n*(k%2?-1:1)),tk=z0<100?.05:.5,a=+(m+tk).toFixed(2),bb=+(m-tk).toFixed(2),z=n%3==0?a:n%3==1?bb:+m.toFixed(2);let zz=z,hh=+(m*1.006).toFixed(2);if(k==2&&n>=6){zz=+(y*1.1).toFixed(2);hh=zz}if(k==1&&n>=12)zz=+(y*.9).toFixed(2);
return{c,z:String(zz),y:String(y),o:String(+(y*1.004).toFixed(2)),h:String(hh),l:String(k==1&&n>=12?zz:+(m*.994).toFixed(2)),u:String(+(y*1.1).toFixed(2)),w:String(+(y*.9).toFixed(2)),v:String(900*n*(k+1)),tv:String(10+(n*7*(k+1))%50),t,a:`${a}_${(a+tk).toFixed(2)}_`,b:`${bb}_${(bb-tk).toFixed(2)}_`,f:`${30+(n*13+k*20)%80}_40_`,g:`${40+(n*29+k*30)%90}_50_`}};
r.fulfill(watchJson([...B.map(([c,z,y],k)=>mk(c,z,y,k)),{c:'t00',z:String(+(22000*(1+.003*Math.sin(n/3)+.0004*n)).toFixed(2)),y:'22000',t},{c:'o00',z:'272.4',y:'270.1',t}]))});
await p.route('**/data/live-ai.json',r=>{if(n<4)return r.fulfill({status:404,body:''});aiAt??=Date.now()-4*60000;r.fulfill({json:{at:new Date(aiAt).toISOString(),items:IT}})});
await p.route('**/api/settings',r=>r.fulfill({json:{mode:r.request().method()=='POST'?JSON.parse(r.request().postData()||'{}').mode||'default':'default'}}));
await p.route('**/api/explain',async r=>{await new Promise(x=>setTimeout(x,900));aiAt=Date.now();r.fulfill({json:{ok:true}})});

const rq=createRequire(import.meta.url);function qr(u){const Q=rq('qrcode-terminal/vendor/QRCode'),L=rq('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel'),q=new Q(-1,L.M);q.addData(u);q.make();const n=q.getModuleCount();let d='';for(let r=0;r<n;r++)for(let c=0;c<n;c++)if(q.isDark(r,c))d+=`M${c} ${r}h1v1h-1z`;return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n+4} ${n+4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n+4}" height="${n+4}" fill="#fff"/><path d="${d}"/></svg>`}
const J=o=>r=>r.fulfill({json:o});
await p.route('**/api/status',J({session:'open',liveQuotes:true,fullMarket:true,guide:{url:'#'},access:null,llmLabel:'qwen2.5:14b',version:'1.0.0',login:true,connected:true,llm:'url',open:true,supervised:true,port:8787,priv:true,job:{running:false,step:'完成',error:null,done:new Date().toISOString()},data:{}}));
await p.route('**/api/watchlist',J({items:[{code:'2330',name:'台積電'},{code:'2454',name:'聯發科(範例)'},{code:'4160',name:'訊聯基因(範例)'}]}));
await p.route('**/api/config',J({kind:'url',cmd:'',baseUrl:'http://localhost:11434/v1',model:'qwen2.5:14b',hasKey:false,lan:true,envLLM:false}));
await p.route('**/api/connect',J({open:true,urls:[{url:'http://192.168.1.20:8787/?k=demo',svg:qr('http://192.168.1.20:8787/?k=demo')}]}));
await p.route('**/api/version',J({current:'1.0.0',latest:'1.0.0',url:'',repo:true,newer:false}));
const w=ms=>p.waitForTimeout(ms),sc=t=>p.locator('.blk',{hasText:t}).first().scrollIntoViewIfNeeded();
await p.goto(BASE+'/#live');await w(300);
await p.waitForSelector('#live .big',{state:'attached',timeout:25000});await w(1500);await w(1300);                       // 倒數 → 開盤 → 戰情室（含漲停／跌停）
await p.locator('#live .sw').click();await w(700);await p.locator('#live .sw').click();await w(900);   // 大開關：關 → 開
await p.mouse.wheel(0,600);await w(650);await p.mouse.wheel(0,600);await w(650);
await p.locator('#tab-review').click();await w(600);await p.locator('#uv').scrollIntoViewIfNeeded();for(const [x,y] of [[250,200],[480,150],[650,230]]){await p.mouse.move(x,y,{steps:10});await w(200)}
await p.locator('.fc').first().scrollIntoViewIfNeeded();await p.locator('.fc').first().click();await w(900);   // 星空雷達＋翻卡
await sc('大戶 vs 羊群');await w(1300);await sc('股價貴不貴');await w(1200);                                   // 有依據的圖
await sc('業績階梯');await p.locator('[onclick^="zoomRev"]').first().click();await w(1800);await p.keyboard.press('Escape');  // 放大折線圖
await sc('智能複合選股');await w(1700);                                                                      // 複合選股
await p.goto(BASE+'/admin');await w(3000);                                                  // 網頁設定頁
await c.close();await b.close();srv.kill();
const f=fs.readdirSync('demo').find(x=>x.endsWith('.webm')&&x!='demo.webm');fs.renameSync('demo/'+f,'demo/demo.webm');console.log('demo/demo.webm');

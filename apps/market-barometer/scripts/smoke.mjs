// 畫面冒煙測試（不是單元測試，不放 test/）：範例資料與「缺欄位的最小資料」都不能讓頁面出錯。npm run test:ui（需 playwright）
import {chromium} from 'playwright';import {spawn} from 'node:child_process';import path from 'node:path';import fs from 'node:fs';import os from 'node:os';import {freePort} from '@stocktools/kit/testing';
// 資料寫到暫存資料夾（STOCKTOOLS_DATA_DIR），不動到真的 data/（精選股、設定、金鑰）；外部服務一律指向連不上的本機位址
const APP=path.join(import.meta.dirname,'..'),PORT=await freePort(),TMP=fs.mkdtempSync(path.join(os.tmpdir(),'smoke-')),DEAD='http://127.0.0.1:1';
// 先模擬「從舊版升級」：設定檔已有 fullMarket:true、沒有 liveQuotes → 即時報價視為關閉，畫面要出引導卡；中段在設定頁開啟後再跑盤中相關項目
fs.mkdirSync(path.join(TMP,'data'),{recursive:true});fs.writeFileSync(path.join(TMP,'data/config.json'),JSON.stringify({fullMarket:true}));
const srv=spawn(process.execPath,['server.mjs'],{stdio:'ignore',cwd:APP,env:{...process.env,PORT:String(PORT),STOCKTOOLS_DATA_DIR:path.join(TMP,'data'),STOCKTOOLS_HOME:path.join(TMP,'home'),HOLIDAY_URL:DEAD,TWSE_URL:DEAD,STOCK_LIST_URL:DEAD,GH_API:DEAD,LLM_BASE_URL:'',EXPLAIN_CMD:'',STOCKTOOLS_LIVE_QUOTES:'',STOCKTOOLS_FULL_MARKET:'',STOCKTOOLS_DOCKER:''}});
process.on('exit',()=>{srv.kill();fs.rmSync(TMP,{recursive:true,force:true})});await new Promise(r=>setTimeout(r,1000));
const pinsBefore=fs.existsSync(path.join(APP,'data/pins.json'))?fs.readFileSync(path.join(APP,'data/pins.json'),'utf8'):null;
const b=await chromium.launch();let bad=0;
{// 即時報價未開啟：盤中時段也預設選股健診室；盤中戰情室兩個子分頁都是引導卡，不向後端要報價（console 錯誤只略過範例環境本來就沒有的檔案 404／未登入 401）
const p=await b.newPage(),errs=[],live=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>m.type()==='error'&&!/Failed to load resource: .* 40[14]/.test(m.text())&&errs.push(m.text()));p.on('request',r=>/\/api\/(market|watch)\b/.test(r.url())&&live.push(r.url()));await p.addInitScript(()=>{localStorage.seen=1});
await p.route('**/api/status',async r=>{const res=await r.fetch();r.fulfill({response:res,json:{...(await res.json()),session:'open'}})});
await p.goto('http://127.0.0.1:'+PORT);await p.waitForTimeout(1500);const c=async q=>p.locator(q).count();
const reviewFirst=await c('#pane-review:visible')===1&&await c('#pane-live:visible')===0;await p.click('#tab-live');await p.waitForTimeout(400);
const mkCard=await c('#lq-market:visible .lq-card')===1&&await c('#mk:visible')===0&&/加權/.test(await p.locator('#lq-market').textContent())&&/使用條款/.test(await p.locator('#lq-market').textContent())&&await c('#lq-market a.lq-go[href="admin#live"]')===1;
await p.click('#lsub-b-watch');await p.waitForTimeout(400);const wtCard=await c('#lq-watch:visible .lq-card')===1&&await c('#wt:visible')===0&&await c('#lvCtl:visible')===0&&/自選股/.test(await p.locator('#lq-watch').textContent());
const ok=!errs.length&&reviewFirst&&mkCard&&wtCard&&live.length===0;console.log(ok?'✓':'✗','即時報價未開啟：預設選股健診室、兩個子分頁都是引導卡、沒有要報價',`健診室優先 ${reviewFirst}｜大盤卡 ${mkCard}｜看盤卡 ${wtCard}｜報價請求 ${live.length}`,errs.join(';'));if(!ok)bad=1;await p.close()}
{// 從手機（沒有管理權限）看：按鈕改成「請在執行工具的電腦上開啟」
const p=await b.newPage(),errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
await p.route('**/api/status',async r=>{const res=await r.fetch();r.fulfill({response:res,json:{...(await res.json()),priv:false}})});
await p.goto('http://127.0.0.1:'+PORT+'/#market');await p.waitForTimeout(1500);const btn=p.locator('#lq-market:visible .lq-card button[disabled]');
const ok=!errs.length&&await btn.count()===1&&/請在執行工具的電腦上開啟/.test(await btn.textContent())&&await p.locator('#lq-market a.lq-go').count()===0;console.log(ok?'✓':'✗','手機看到的引導卡沒有設定頁按鈕',errs.join(';'));if(!ok)bad=1;await p.close()}
for(const [name,data] of [['範例資料',null],['最小資料',{date:'2026-01-01',market:{score:50,ai:'x'},stocks:[{code:'1111',name:'最小',chip:5,tech:5,fund:5,opp:50,risk:50,ai:'x'}]}]]){
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
 if(data)await p.route('**/data/today.json',r=>r.fulfill({json:data}));
 await p.route('**/api/watch*',r=>r.abort());await p.goto('http://127.0.0.1:'+PORT);await p.waitForTimeout(1500);
 const n=await p.locator('.blk').count(),kick=await p.locator('.kick').first().textContent();const pro=name==='範例資料'?await p.locator('.rg .pro').count():3,sub=name!=='範例資料'||(await p.locator('#sub-health:visible').count()===1&&await p.locator('#sub-picks:visible').count()===0&&await p.locator('#sub-health svg.cx').count()>=2&&await p.locator('#sub-health table.hm').count()>=1&&await p.locator('#sub-health .bar').count()===0&&(await p.click('#sub-b-picks'),await p.locator('#sub-picks:visible').count()===1&&await p.locator('#sub-health:visible').count()===0&&(await p.evaluate(()=>location.hash))==='#picks')),ok=!errs.length&&pro>=3&&sub&&n>=8&&/資料日|範例資料/.test(kick)&&!/^\d{4}-\d\d-\d\d · 盤前戰報$/.test(kick);console.log(ok?'✓':'✗',name,`區塊 ${n}｜${kick}`,errs.join(';'));if(!ok)bad=1;await p.close()}
{const p=await b.newPage(),errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
 const data={date:'2026-12-08',generated:new Date().toISOString(),market:{score:50,ai:'x'},stocks:[{code:'1111',name:'最小',chip:5,tech:5,fund:5,opp:50,risk:50,ai:'x'}],picks:[],warnings:['智能選股共查 21 個策略，其中 11 個符合的股票很多，每個策略只取前 60 檔','AI 解說失敗，顯示程式產生的文字']};
 await p.route('**/data/today.json',r=>r.fulfill({json:data}));await p.route('**/api/watch*',r=>r.abort());await p.goto('http://127.0.0.1:'+PORT+'/#review');await p.waitForTimeout(1500);
 const topWarn=await p.locator('body > .demo-banner:visible').filter({hasText:/智能選股共查|AI 解說失敗/}).count(),inHealth=await p.locator('#sub-health:visible .pw').filter({hasText:'AI 解說失敗'}).count();await p.click('#sub-b-picks');
 const inPicks=await p.locator('#sub-picks:visible .pw').filter({hasText:'智能選股共查'}).count(),noMix=await p.locator('#sub-picks .pw').filter({hasText:'AI 解說失敗'}).count();
 const ok=!errs.length&&topWarn===0&&inHealth===1&&inPicks===1&&noMix===0;console.log(ok?'✓':'✗','警示只在選股健診室內（不在全頁最上面）',`頂端 ${topWarn}｜健檢 ${inHealth}｜智能選股 ${inPicks}｜混入 ${noMix}`,errs.join(';'));if(!ok)bad=1;await p.close()}
{// 設定頁開啟即時報價（全市場掃描要等即時報價開了才能勾；舊設定的全市場選擇沿用）→ 盤中戰情室恢復大盤區
const p=await b.newPage(),errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('dialog',d=>d.accept());await p.addInitScript(()=>{localStorage.seen=1});
await p.goto('http://127.0.0.1:'+PORT+'/admin#live');await p.waitForTimeout(1000);const before=!(await p.isChecked('#lq'))&&await p.isDisabled('#fm')&&/使用條款/.test(await p.locator('#live').textContent());
await p.click('#lq');await p.waitForTimeout(800);const after=await p.isChecked('#lq')&&!(await p.isDisabled('#fm'))&&await p.isChecked('#fm');
const cfg=JSON.parse(fs.readFileSync(path.join(TMP,'data/config.json'),'utf8'));
await p.goto('http://127.0.0.1:'+PORT+'/#market');await p.waitForTimeout(2000);const back=await p.locator('#mk:visible').count()===1&&await p.locator('#lq-market:visible').count()===0;
const ok=!errs.length&&before&&after&&cfg.liveQuotes===true&&cfg.fullMarket===true&&back;console.log(ok?'✓':'✗','設定頁開啟即時報價後大盤區照常',`開啟前 ${before}｜開啟後 ${after}｜設定檔 ${JSON.stringify(cfg)}｜大盤區 ${back}`,errs.join(';'));if(!ok)bad=1;await p.close()}
{const p=await b.newPage(),errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
await p.route('**/api/watch*',r=>r.fulfill({json:{at:Date.now(),series:{2330:[[0,990],[1,995],[2,1000]]},rows:[{c:'2330',z:'1000',y:'990',h:'1002',l:'988',o:'991',u:'1089',w:'891',v:'1200',g:'10_20_',f:'30_40_',t:'10:30:00',zs:'live'},{c:'t00',z:'22100',y:'22000',t:'10:30:00',zs:'live'}]}}));
await p.goto('http://127.0.0.1:'+PORT+'/#watch');await p.waitForTimeout(2000);const n=await p.locator('#wt .wt-card').count(),m=await p.locator('#wt .wt-chart svg polyline').count(),tabsOk=await p.locator('#lsub-watch:visible').count()===1&&await p.locator('#lsub-market:visible').count()===0&&(await p.click('#lsub-b-market'),await p.waitForTimeout(300),await p.locator('#lsub-market:visible').count()===1&&await p.locator('#lsub-watch:visible').count()===0&&(await p.evaluate(()=>location.hash))==='#market'&&(await p.click('#lsub-b-watch'),await p.waitForTimeout(800),await p.locator('#wt .wt-card:visible').count()>=1)),ok=!errs.length&&n>=1&&m>=1&&tabsOk;console.log(ok?'✓':'✗','盤中戰情室（缺欄位報價）',`卡片 ${n} 走勢線 ${m}`,errs.join(';'));if(!ok)bad=1;await p.close()}
{// 自選股很多（40 檔）：超過 12 檔預設簡表模式；可切到前 12 檔、精選 12 檔
const N=40,stocks=Array.from({length:N},(_,i)=>({code:String(3000+i),name:'測試'+i,group:i%2?'甲':'乙',chip:i%10,tech:(i*3)%10,fund:(i*7)%10,opp:50+i,risk:50-i/2,ai:'x',trend:[1,2,3]}));
const rows=stocks.map((s,i)=>({c:s.code,z:String(100+i),y:'100',h:'110',l:'95',o:'100',u:'110',w:'90',v:'1000',g:'10_20_',f:'30_40_',t:'10:30:00',zs:'live'})).concat([{c:'t00',z:'22100',y:'22000',t:'10:30:00',zs:'live'}]);
const p=await b.newPage({viewport:{width:1100,height:900}}),errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
await p.route('**/data/today.json',r=>r.fulfill({json:{date:'2026-12-08',market:{score:50,ai:'x'},stocks,picks:[]}}));
await p.route('**/api/watch*',r=>r.fulfill({json:{at:Date.now(),series:{},rows}}));
await p.goto('http://127.0.0.1:'+PORT+'/#watch');await p.waitForTimeout(2500);
const c=async q=>p.locator(q).count();
let ok=!errs.length&&await c('#viewBar:not([hidden])')===1&&await c('#wt .wt-hm')===N&&await c('#wt .wt-t tbody tr.wt-r')===30&&await c('#wt .wt-card')===0;
await p.fill('#wt .wt-q','測試3');await p.waitForTimeout(300);const found=await c('#wt .wt-t tbody tr.wt-r');ok=ok&&found===11&&await p.inputValue('#wt .wt-q')==='測試3';
await p.click('#wt .wt-t tbody tr.wt-r');ok=ok&&await c('#wt .wt-ex .wt-card')===1;
await p.click('#viewBar input[value=first]');await p.waitForTimeout(800);ok=ok&&await c('#wt .wt-card')===12&&await c('#wt .wt-t')===0;
await p.click('#viewBar input[value=pins]');await p.waitForTimeout(800);ok=ok&&await c('#wt .mk-err')>=1;
await p.click('#viewBar button:has-text("挑選精選股")');await p.check('#pk input[value="3005"]');await p.waitForTimeout(500);await p.click('#pk button:has-text("完成")');await p.waitForTimeout(800);ok=ok&&await c('#wt .wt-card')===1;
await p.click('#viewBar input[value=all]');await p.goto('http://127.0.0.1:'+PORT+'/#review');await p.waitForTimeout(2000);ok=ok&&await c('#rtbl table.rt')===1&&await c('#rtbl tr.r')===30&&await c('#app .fgrid')===0&&/誰在買（籌碼面）/.test(await p.locator('#rtbl th').first().evaluate(e=>e.parentElement.textContent))&&/名詞對照：誰在買＝/.test(await p.locator('#rtbl').textContent());
console.log(ok?'✓':'✗','自選股 40 檔（簡表／前12／精選／健診室簡表）',`錯誤 ${errs.join(';')||'無'}`);if(!ok)bad=1;
await fetch('http://127.0.0.1:'+PORT+'/api/pins',{method:'POST',headers:{'content-type':'application/json'},body:'{"codes":[]}'});await p.close()}
{// 解說排程提示用台北時間：瀏覽器在別的時區（台北 10:00＝洛杉磯前一天 18:00）也要顯示「今天 13:35」
const ctx=await b.newContext({timezoneId:'America/Los_Angeles'}),p=await ctx.newPage(),errs=[];p.on('pageerror',e=>errs.push(e.message));await p.addInitScript(()=>{localStorage.seen=1});
await p.clock.install({time:new Date('2026-12-09T10:00:00+08:00')});
await p.route('**/api/status',async r=>{const res=await r.fetch();r.fulfill({response:res,json:{...(await res.json()),session:'open'}})});
await p.route('**/api/watch*',r=>r.abort());await p.goto('http://127.0.0.1:'+PORT+'/#live');await p.waitForTimeout(2000);
const txt=await p.locator('#lvCtl').textContent();const ok=!errs.length&&/下次自動解說：今天 13:35/.test(txt);console.log(ok?'✓':'✗','解說排程提示用台北時間（瀏覽器在其他時區）',txt.replace(/\s+/g,' ').slice(-40),errs.join(';'));if(!ok)bad=1;await ctx.close()}
{const now=fs.existsSync(path.join(APP,'data/pins.json'))?fs.readFileSync(path.join(APP,'data/pins.json'),'utf8'):null,tmpPins=fs.existsSync(path.join(TMP,'data/pins.json'));const ok=now===pinsBefore&&tmpPins;console.log(ok?'✓':'✗','冒煙測試只寫暫存資料夾（app 的 data/pins.json 沒被改）',`暫存寫入 ${tmpPins}`);if(!ok)bad=1}
await b.close();srv.kill();process.exit(bad);

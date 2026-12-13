// 用「已授權的 Wistock MCP」確定性地產生 data/today.json：資料與分數全來自 Wistock，LLM（選用）只負責寫 70 字內的白話解說。
import {call,rows as arr,pool,extractJson,watchlist,ask} from '@stocktools/kit';
const ser=o=>Object.entries(o||{}).map(([k,v])=>({k,v})),pick=(a,c,i)=>(a?.['圖表數列']||[]).find(x=>x['圖表']===c&&x['項目']===i);
const iso=s=>String(s||'').split(/[\/-]/).map((x,i)=>i?x.padStart(2,'0'):x).join('-'),lv=v=>v>=7?'強':v>=4?'中':'弱',LV=['低估價','偏低價','觀察價','合理價','偏高價','高估價'];
export const verdict=s=>s.opp-s.risk>10?0:s.risk-s.opp>10?2:1;
// 健檢面向分數（'6/10' → 6）。讀不到就丟錯：缺的面向不能當成 0 分或中性分混進總分。
export const FACETS=['籌碼面','技術面','基本面'];
export function facetScores(name,h){
 const out={};
 for(const n of FACETS){const raw=(h?.['面向']||[]).find(x=>x['面向']===n)?.['分數'],m=String(raw??'').match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*10\s*$/);
  if(!m||+m[1]>10)throw new Error(`${name} 的健檢缺少「${n}」分數${raw==null?'':`（收到 ${String(raw).slice(0,20)}）`}`);out[n]=+m[1]}
 return{chip:out['籌碼面'],tech:out['技術面'],fund:out['基本面']}}
export function parse(name,code,h,c,v,g){
 const{chip,tech,fund}=facetScores(name,h),w=chip*.3+tech*.2+fund*.5;
 const two=it=>{const s=ser(it?.['數列']);return s.length?{pct:s.at(-1).v,prev:s.length>1?s.at(-2).v:null,at:s.at(-1).k}:null};
 const major=two(pick(c,'大戶與羊群','大戶持股')),flock=two(pick(c,'大戶與羊群','羊群持股')),zs=v['河流位階（程式依收盤與價位算好）']||[];
 const lev=LV.map(n=>pick(v,'本益比河流圖',n)?.['整段相同']?.['值']),cl=ser(pick(v,'本益比河流圖','收盤價')?.['數列']),close=cl.at(-1)?.v;
 const river=lev.every(x=>typeof x==='number')&&close!=null?{levels:lev,close,zone:zs[0]||'',pbr:zs[1]||''}:null;
 const mp=(ch,it)=>Object.fromEntries(ser(pick(g,ch,it)?.['數列']).map(x=>[x.k,x.v])),yoy=mp('營收概況','營收YOY'),mom=mp('營收概況','營收MOM'),ey=mp('每股盈餘概況','EPS(YOY)');
 const rev=ser(pick(g,'營收概況','月營收')?.['數列']).map(x=>({m:x.k,amt:x.v,yoy:yoy[x.k]??null,mom:mom[x.k]??null})),eps=ser(pick(g,'每股盈餘概況','EPS')?.['數列']).map(x=>({q:x.k,eps:x.v,yoy:ey[x.k]??null})),note=h['總評']||'';
 return{code,name,date:iso(h['健檢日期']),total:h['總分']||'',chip,tech,fund,opp:Math.round(w*10),risk:Math.round((10-w)*10),price:close??null,trend:cl.map(x=>x.v),holders:major||flock?{major,flock}:null,river,rev,eps,note,sum:h['體質綜合判讀']||'',
 ai:`${name}：${note||'健檢完成'}，誰在買${lv(chip)}、走勢${lv(tech)}、體質${lv(fund)}。`.slice(0,70)}}
// ── 智能複合選股：4 類 Wistock 策略計分＋警示扣分＋個股健檢 ──
const TH={財報:[['KeyRatesContGrow',2],['RevYoYContGrow',2],['RoeGrow',1.5],['EPSQoQGrow',1.5],['GrossProfitGrow',1]],籌碼:[['MajorHoldContBuy',2],['FIIITrustContBuy',2],['InstBuyRetailSell',2],['MajorBuyLambSell',1.5],['MajorVsRetailContBuy',1.5]],價量:[['SMABullAlign',1],['PriceNewRecord',1],['BeatMktContinues',1]],估值:[['PERUnderEst',1.5],['PBRUnderEst',1]]},
WN=[['BBandOverbought','股價短線過熱（布林通道超買）',2],['FakeFII','疑似假外資買進',3],['PartyPledgeInc','內部人設質增加',1.5],['RetailCountSurge','散戶人數暴增',1.5],['DayTradeHighFreq','當沖比率偏高',1],['DaysTradeBrkBuy','隔日沖券商介入',1]];
// run_strategy 一次只回 20 檔（符合檔數另外標示）；用 offset 往後翻，最多翻 PAGE_CAP 頁（每頁都會扣點，不無限翻）。
// 有些策略是資料來源只提供前 N 檔（回覆會寫「資料只提供前 N 檔」，往後翻只會拿到空清單）：這種不再翻，標成 sourceCut。
const PAGE=20,PAGE_CAP=3,SOURCE_CUT=/資料只提供前\s*\d+\s*檔/;
async function runAll(m,key){const list=[];let matched=0,sourceCut=false;
 for(let i=0;i<PAGE_CAP;i++){const r=await call(m,'run_strategy',{trick_key:key,...(list.length?{offset:list.length}:{})}),got=arr(r['清單']);list.push(...got);matched=+r['符合檔數']||list.length;if(list.length>=matched)break;if(SOURCE_CUT.test(JSON.stringify(r))||!got.length){sourceCut=true;break}}
 return{list,matched,sourceCut}}
// 權限不足（未開通／級別不含）不能只變成「少幾檔」：收集起來讓畫面顯示取得權限的引導。
const noteAccess=(list,e)=>{if(e?.needAccess)list.push(e)};
export const accessOf=e=>e?{code:e.code,tool:e.tool}:null;
export async function smartPicks(m,wl,log=()=>{},warnings=[],progress=()=>{},accessErrors=[]){
 const failed=[];
 const meta=Object.fromEntries(arr(await call(m,'list_strategies')).map(x=>[x.trick_key,x])),jobs=[...Object.entries(TH).flatMap(([t,l])=>l.map(([k,w])=>({k,w,t}))),...WN.map(([k,n,w])=>({k,w:-w,t:'警示',n}))],C=new Map();let d=0;
 const cut=[],sourceCut=[];
 progress({phase:'選股策略',done:0,total:jobs.length});
 await pool(jobs,4,async j=>{log(`選股策略 ${d+1}/${jobs.length}`);let r;try{r=await runAll(m,j.k)}catch(e){failed.push(e);noteAccess(accessErrors,e);return}finally{progress({phase:'選股策略',done:++d,total:jobs.length})}
  if(r.sourceCut)sourceCut.push(`${meta[j.k]?.['策略']||j.k}（${r.list.length}／${r.matched} 檔）`);else if(r.matched>r.list.length)cut.push(j.k);
  for(const s of r.list){const c=C.get(s['股號'])||{code:s['股號'],name:s['股名'],sector:s['類股'],price:parseFloat(s['收盤價']),raw:0,themes:new Set(),why:[],warn:[]};c.raw+=j.w;
   if(j.t==='警示')c.warn.push(j.n);else{c.themes.add(j.t);c.why.push({theme:j.t,name:meta[j.k]?.['策略']||j.k,desc:meta[j.k]?.['說明']||''})}C.set(c.code,c)}});
 if(failed.length)warnings.push(`智能選股共查 ${jobs.length} 個策略，其中 ${failed.length} 個查詢失敗，入選名單可能不完整（原因：${failed[0].message.slice(0,60)}）`);
 if(sourceCut.length)warnings.push(`智能選股有 ${sourceCut.length} 個策略（${sourceCut.join('、')}）資料來源只提供前面一部分，後面的股票翻頁也拿不到，這些策略的命中數可能偏少`);
 if(cut.length)warnings.push(`智能選股共查 ${jobs.length} 個策略，其中 ${cut.length} 個符合的股票很多，每個策略只取前 ${PAGE_CAP*PAGE} 檔，排在後面的股票沒算到，入選名單與命中數可能偏少`);
 const inW=new Set(wl.map(x=>x.code)),cand=[...C.values()].filter(c=>c.themes.size>=2&&(c.themes.has('財報')||c.themes.has('籌碼'))&&c.raw>0).sort((a,b)=>b.raw-a.raw).slice(0,10);
 const noHealth=[];
 await pool(cand,3,async c=>{log(`檢查 ${c.name}`);try{const h=await call(m,'stock_health',{stock:c.name});c.health={...facetScores(c.name,h),total:h['總分']||'',note:h['總評']||''}}catch(e){noteAccess(accessErrors,e);noHealth.push({name:c.name,error:e})}});
 // 綜合分要用到健檢分數；讀不到完整健檢的候選股不列入，不拿中性分冒充
 if(noHealth.length)warnings.push(`智能選股有 ${noHealth.length} 檔候選股讀不到完整健檢，未列入（${noHealth.map(x=>x.name).join('、')}：${noHealth[0].error.message.slice(0,60)}）`);
 return cand.filter(c=>c.health).map(c=>{const t=c.health.chip+c.health.tech+c.health.fund,th=[...c.themes];return{code:c.code,name:c.name,sector:c.sector,price:c.price,score:Math.round(Math.min(60,c.raw/12*60)+t/30*40),themes:th,why:c.why,warn:c.warn,health:c.health,inWatch:inW.has(c.code),pool:C.size,
  ai:`${th.join('＋')}共 ${c.why.length} 項訊號，健檢 ${c.health.total||'—'}${c.warn.length?'；留意：'+c.warn[0]:''}。`.slice(0,70)}}).sort((a,b)=>b.score-a.score).slice(0,8)}
export async function buildToday(m,{llm,log=()=>{},progress=()=>{}}={}){
 const DEFAULT_STOCKS=[{code:'2330',name:'台積電'},{code:'2317',name:'鴻海'},{code:'2454',name:'聯發科'}],warnings=[];
 log('讀取自選股');let wl=[],demo=false,access=null,why='自選股是空的';const accessErrors=[];
 try{wl=(await watchlist(m)).filter(x=>x.name)}catch(e){if(!e.needAccess)throw e;access={code:e.code,tool:e.tool};why='自選股目前無法讀取'}
 if(!wl.length){demo=true;wl=DEFAULT_STOCKS;warnings.push(`${why}，改用預設範例股：${wl.map(s=>s.name).join('、')}`)}
 const S=[],failed=[];let i=0,fin=0;progress({phase:'個股健診',done:0,total:wl.length});await pool(wl,3,async s=>{log(`分析 ${s.name}（${++i}/${wl.length}）`);
  try{const h=await call(m,'stock_health',{stock:s.name});if(!h['面向'])throw new Error('沒有健檢資料');facetScores(s.name,h);
   const[c,v,g]=await Promise.all(['籌碼','估值','獲利成長'].map(f=>call(m,'stock_angle',{stock:s.name,facet:f}).catch(e=>{noteAccess(accessErrors,e);warnings.push(`${s.name} 缺少${f}資料（${e.message.slice(0,60)}）`);return{}})));
   S.push({...parse(s.name,s.code,h,c,v,g),group:s.group||''})}catch(e){noteAccess(accessErrors,e);failed.push({name:s.name,error:e})}finally{progress({phase:'個股健診',done:++fin,total:wl.length})}});
 if(!S.length)throw Object.assign(new Error(`取不到任何個股健檢資料${failed[0]?'：'+failed[0].error.message:''}`),{access:access||accessOf(accessErrors[0])});
 if(failed.length)warnings.push(`${failed.map(f=>f.name).join('、')} 沒有完整健檢資料，未列入（${failed[0].error.message.slice(0,60)}）`);
 S.sort((a,b)=>wl.findIndex(x=>x.code==a.code)-wl.findIndex(x=>x.code==b.code));
 const picks=await smartPicks(m,wl,log,warnings,progress,accessErrors).catch(e=>{noteAccess(accessErrors,e);warnings.push(`智能選股無法執行（${e.message.slice(0,80)}）`);return[]}),score=Math.round(S.reduce((a,s)=>a+s.chip+s.tech+s.fund,0)/S.length/30*100),n=[0,0,0];S.forEach(s=>n[verdict(s)]++);
 const out={date:S.map(s=>s.date).sort().at(-1),generated:new Date().toISOString(),demo,access:access||accessOf(accessErrors[0]),market:{score,ai:`清單健康度 ${score} 分：${n[0]} 檔可關注、${n[1]} 檔觀望、${n[2]} 檔小心。`},stocks:S,picks,warnings};
 if(llm){log('AI 撰寫解說');progress({phase:'AI 撰寫解說',done:0,total:1});try{await llmFill(llm,out)}catch(e){warnings.push(`AI 解說失敗，顯示程式產生的文字（${e.message.slice(0,80)}）`)}}return out}
async function llmFill(llm,o){
 const data={market:o.market.score,stocks:o.stocks.map(s=>({code:s.code,name:s.name,chip:s.chip,tech:s.tech,fund:s.fund,opp:s.opp,risk:s.risk,note:s.note,major:s.holders?.major&&{pct:s.holders.major.pct,prev:s.holders.major.prev},river:s.river?.zone,revYoy:s.rev?.at(-1)?.yoy})),picks:o.picks.map(p=>({code:p.code,name:p.name,themes:p.themes,warn:p.warn,health:p.health?.total}))};
 const r=await ask(llm,`你是給台股散戶看的白話解說員。只輸出一個 JSON（不要 markdown）：{"market":"","blocks":{"lights":"","map":"","tug":"","val":"","rev":""},"stocks":{"代號":""},"picks":{"代號":""}}。每個值 70 字以內、白話、不用術語、不給買賣建議、只描述資料。\n${JSON.stringify(data)}`);
 const j=extractJson(r),cut=x=>typeof x==='string'&&x?[...x].slice(0,70).join(''):null;
 if(cut(j.market))o.market.ai=cut(j.market);o.blockAi={};for(const k of ['lights','map','tug','val','rev'])if(cut(j.blocks?.[k]))o.blockAi[k]=cut(j.blocks[k]);
 for(const s of o.stocks)if(cut(j.stocks?.[s.code]))s.ai=cut(j.stocks[s.code]);for(const p of o.picks)if(cut(j.picks?.[p.code]))p.ai=cut(j.picks[p.code]);o.aiBy='llm'}

/**
 * 登入完成後要不要自動更新：還沒有自己的資料（只有範例），或上次更新已超過 12 小時（可能換了帳號或隔天）。
 * 12 小時內才剛更新過就不重跑，避免只是重新授權就又跑一輪。
 */
export function needsFirstBuild(today, now = Date.now()) {
  if (!today) return true;
  const t = Date.parse(today.generated);
  return !Number.isFinite(t) || now - t > 12 * 3600_000;
}

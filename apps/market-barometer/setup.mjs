#!/usr/bin/env node
// 設定精靈：登入 Wistock → 選 AI → 盤中即時報價（預設不開）→ 選要不要手機看。重跑即可修改。
import fs from 'node:fs';import path from 'node:path';import readline from 'node:readline/promises';import {askLiveQuotes} from './lib/live-quotes.mjs';import {askDisclaimer} from './lib/disclaimer.mjs';
process.chdir(import.meta.dirname);
const[maj,min]=process.versions.node.split('.').map(Number);if(maj<20||(maj==20&&min<11)){console.error('需要 Node.js 20.11 或更新版本：https://nodejs.org');process.exit(1)}
const rl=readline.createInterface({input:process.stdin,output:process.stdout}),ask=async(q,d='')=>((await rl.question(q+(d?` [${d}]`:'')+'：')).trim()||d),CF=path.join(process.env.STOCKTOOLS_DATA_DIR?path.resolve(process.env.STOCKTOOLS_DATA_DIR):'data','config.json');let cfg={};try{cfg=JSON.parse(fs.readFileSync(CF,'utf8'))}catch{}
console.log('\n🛠 台股晴雨表 設定精靈（約 2 分鐘，隨時可重跑）');
// 第一步先講清楚：這是範例、不是官方正式產品；不同意就不寫設定檔，啟動腳本看到沒有設定檔就會停下
if(!(await askDisclaimer(cfg,{ask,interactive:!!process.stdin.isTTY}))){console.log('\n未同意免責說明，設定精靈結束；不同意請勿使用本工具。');rl.close();process.exit(3)}
console.log('');
if((await ask('① 現在登入 Wistock 嗎？(y/n)','y')).toLowerCase()=='y'){try{await (await import('@stocktools/kit')).login({appName:'Market Barometer'});console.log('✅ 登入成功（憑證只存在你的電腦 ~/.stocktools/）')}catch(e){console.log('⚠ 登入失敗：'+e.message+'\n  稍後可執行 npm run login；若 Wistock 要你自行申請 client，請設定環境變數 WISTOCK_CLIENT_ID。')}}
console.log('\n② 用哪個 AI 產生解說？\n  1) Claude Code（已安裝 claude 指令）\n  2) 本機模型 Ollama\n  3) LiteLLM／其他 OpenAI 相容服務（LM Studio、vLLM、OpenAI…）\n  4) 先跳過');
const c=await ask('輸入數字','4');
if(c=='1')cfg.llm={cmd:'claude -p'};
if(c=='2')cfg.llm={baseUrl:'http://localhost:11434/v1',model:await ask('模型名稱（先用 ollama list 查）','qwen2.5:14b')};
if(c=='3')cfg.llm={baseUrl:await ask('API 網址','http://localhost:4000/v1'),apiKey:await ask('API Key（沒有直接 Enter）'),model:await ask('模型名稱','gpt-4o-mini')};
if(cfg.llm?.baseUrl){try{const m=await (await import('@stocktools/kit')).chat(cfg.llm,[{role:'user',content:'只回答 OK'}]);console.log('✅ AI 連線成功：'+String(m.content).slice(0,30))}catch(e){console.log('⚠ 連不上：'+e.message+'\n  請確認服務有在執行，之後可重跑 npm run setup')}}
// 沒有終端機（被其他程式呼叫、輸入是導向進來的）就不問這一步，維持原設定並提示怎麼開
cfg=await askLiveQuotes(cfg,{ask,interactive:!!process.stdin.isTTY});
cfg.lan=(await ask('\n④ 要用手機看嗎？(y/n)','y')).toLowerCase()=='y';
const au=(await ask('\n⑤ 要開機自動啟動、在背景一直運行嗎？(y/n)（隨時可在設定頁移除）','n')).toLowerCase()=='y';
fs.mkdirSync(path.dirname(CF),{recursive:true});fs.writeFileSync(CF,JSON.stringify(cfg,null,1),{mode:0o600});rl.close();
if(au){const {execFileSync}=await import('node:child_process');try{execFileSync(process.execPath,['scripts/autostart.mjs','install'],{stdio:'inherit'})}catch{console.log('⚠ 自動啟動設定失敗，可稍後在設定頁再試')}}
console.log('\n✅ 設定完成！（手機網址與 QR Code 會在啟動後顯示）');

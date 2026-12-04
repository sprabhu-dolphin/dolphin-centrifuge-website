// Versioned private cloud publication. Every upload batch is safe to replay.
//   node publish-knowledge.mjs            publish to Cloudflare D1 within the daily write share (resumes next UTC day)
//   node publish-knowledge.mjs --plan     count what a publish writes, on a throwaway local copy; Cloudflare untouched
//   node publish-knowledge.mjs --local D  publish into a local copy kept in folder D (for tests); Cloudflare untouched
// Daily write share (owner order 2026-12-04, after the 2026-12-03 outage): the account's free plan allows 100,000 D1
// rows written a day for everything. Before it writes anything the publisher publishes the release into a throwaway
// local D1 and counts every step's rows as D1 counts them. It then writes to Cloudflare step by step and stops before a
// step that would take its own total for the UTC day past 40,000 rows; the same command continues after 00:00 UTC
// (7 PM Eastern). Rows actually written come from D1's own per-query counts and are kept in write-ledger.json.
import {writeFile,readFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Knowledge} from './knowledge.mjs';
import {publishRelease,rowsOf,writeShare,StopForToday} from './publish-core.mjs';

export const DAILY_ROWS_WRITTEN=40000;
const account='b421c569a13f32171251c80aa3c491a0',database='fc438771-53ef-4ea6-b9d2-a1927fe9ba68';
const endpoint=`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`;
const args=process.argv.slice(2),localDir=args.includes('--local')?path.resolve(args[args.indexOf('--local')+1]):null,planOnly=args.includes('--plan');

async function cloudQuery(sql,params=[]){
 if(Array.isArray(sql))sql=sql.join(';');
 for(let attempt=0;attempt<4;attempt++){
  try{const r=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN,'content-type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(90000)});const j=await r.json();if(!r.ok||!j.success||j.result?.some(x=>x.success===false)){const error=new Error('Cloud query failed: HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));error.permanent=r.status<500&&r.status!==429;throw error;}return j.result;
  }catch(error){if(error.permanent||attempt===3)throw error;console.log('Retrying interrupted cloud batch');await new Promise(r=>setTimeout(r,2000*(attempt+1)));}
 }
}
// A local D1 (Miniflare, the engine wrangler uses for local D1), which reports rows read and written as D1 does.
async function localD1(dir){
 let entry;try{entry=createRequire(import.meta.url).resolve('miniflare');}catch{entry=path.join(process.env.APPDATA||'','npm','node_modules','wrangler','node_modules','miniflare','dist','src','index.js');}
 if(!existsSync(entry))throw new Error('Miniflare (installed with wrangler) is needed to count a publish locally');
 const {Miniflare}=await import(pathToFileURL(entry).href);
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null)}}',d1Databases:{KNOWLEDGE:'local-knowledge'},d1Persist:dir});
 const db=await mf.getD1Database('KNOWLEDGE');
 const query=async(sql,params=[])=>Array.isArray(sql)?db.batch(sql.map(s=>db.prepare(s))):[await db.prepare(sql).bind(...params).all()];
 return {query,dispose:()=>mf.dispose()};
}
// Publish into a throwaway local copy; rows written per step. The local engine counts as production D1 does: each index
// entry an insert adds counts (the 2026-12-04 index upload: 2,145 here and in Cloudflare's analytics), and FTS5 passage
// rows count once (2026-12-03: 21,782 rows written in Cloudflare for a 20,416-passage publish without an index).
async function measure(kb,release){
 const dir=await mkdtemp(path.join(os.tmpdir(),'dolphin-central-plan-'));const local=await localD1(dir);const plan=new Map();let step='schema';
 try{await publishRelease(async(sql,params)=>{const result=await local.query(sql,params);plan.set(step,(plan.get(step)||0)+rowsOf(result).written);return result;},{kb,release,before:async s=>{step=s;}});}
 finally{await local.dispose();await rm(dir,{recursive:true,force:true});}
 return plan;
}

const out=path.join(process.env.LOCALAPPDATA,'Dolphin','Central','cloud-publish');await mkdir(out,{recursive:true});
const kb=new Knowledge({captureSources:true});console.log('Reading private source snapshot');await kb.load();
const release=createHash('sha256').update(JSON.stringify(kb.info.sourceFiles)).digest('hex').slice(0,20);

if(localDir){
 await mkdir(localDir,{recursive:true});const local=await localD1(localDir);
 try{console.log(JSON.stringify(await publishRelease(local.query,{kb,release,log:x=>console.log(JSON.stringify(x))}),(k,v)=>k==='info'?undefined:v));}finally{await local.dispose();}
 process.exit(0);
}

const plan=await measure(kb,release),total=[...plan.values()].reduce((a,b)=>a+b,0);
console.log(JSON.stringify({release,plan:{rowsWritten:total,searchIndex:plan.get("index")||0,passages:kb.docs.length,days:Math.ceil(total/DAILY_ROWS_WRITTEN),steps:plan.size}}));
if(planOnly)process.exit(0);

const ledgerFile=path.join(out,'write-ledger.json');let ledger={};try{ledger=JSON.parse(await readFile(ledgerFile,'utf8'));}catch{}
const share=writeShare({plan,ledger,limit:DAILY_ROWS_WRITTEN}),before=async step=>share.before(step);
async function cloud(sql,params){const result=await cloudQuery(sql,params);share.record(rowsOf(result));await writeFile(ledgerFile,JSON.stringify(ledger,null,1));return result;}
try{
 const result=await publishRelease(cloud,{kb,release,before,log:x=>console.log(JSON.stringify(x))});
 if(!result.alreadyActive)await writeFile(path.join(out,'published-release.json'),JSON.stringify({release,info:result.info,publishedAt:new Date().toISOString()},null,2));
 console.log(JSON.stringify({release,alreadyActive:!!result.alreadyActive,searchIndex:result.searchIndex,writtenToday:share.day().written}));
}catch(error){if(!(error instanceof StopForToday))throw error;console.log(error.message);}

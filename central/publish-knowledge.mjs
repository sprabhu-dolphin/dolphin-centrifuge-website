// Versioned private cloud publication. Every upload batch is safe to replay.
//   node publish-knowledge.mjs            publish to Cloudflare D1 within the daily shares (resumes next UTC day)
//   node publish-knowledge.mjs --plan     count what a publish reads and writes, on a throwaway local copy; Cloudflare untouched
//   node publish-knowledge.mjs --local D  publish into a local copy kept in folder D (for tests); Cloudflare untouched
//   node publish-knowledge.mjs --move-active [--plan]  copy the active release from the shared full-text table into its own
//                                          plain table within the daily shares (resumes next UTC day), then switch to it
// Daily shares (owner orders 2026-12-04, after the 2026-12-03 outage): the account's free plan allows 5,000,000 D1 rows
// read and 100,000 rows written a day for everything. Before it writes anything the publisher publishes the release
// into a throwaway local D1 and counts every step's rows read and written as D1 counts them. It then writes to
// Cloudflare step by step and stops before a step that would take its own total for the UTC day past 30,000 rows
// written or 100,000 rows read; the same command continues after 00:00 UTC (7 PM Eastern). Rows actually read and
// written come from D1's own per-statement counts and are kept in write-ledger.json.
// Hard stop (owner order 2026-12-04, round 3): after every statement batch the run stops once its own rows today reach
// either share, so a share is passed by at most that one batch. Before every step it also reads the whole account's rows
// today from Cloudflare's analytics and stops when the account would pass 4,500,000 read or 90,000 written; if the
// analytics cannot be read it stops. A stopped or resumed run never switches the active release before its last step.
// Size ceiling (owner order 2026-12-04): Cloudflare's free plan stops a D1 database at 500 MB. The publisher reads the
// database's size from Cloudflare's database API (never a query inside it) and refuses to start a new release, or a
// move, that would take it past 400 MB by the size measured on the local copy. A run that resumes a release or a move
// already started is not checked again: its start was checked with the whole size, and what it wrote is in the size now.
import {writeFile,readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Knowledge} from './knowledge.mjs';
import {publishRelease,moveActiveToTable,rowsOf,dailyShare,accountGuard,StopForToday,releaseId,sameSources,noRoom} from './publish-core.mjs';
import {localD1,measurePublish,measureMove,planTotals} from './local-d1.mjs';

export const DAILY_ROWS_WRITTEN=30000,DAILY_ROWS_READ=100000,SIZE_CEILING_BYTES=400000000;
export const ACCOUNT_ROWS_READ=4500000,ACCOUNT_ROWS_WRITTEN=90000;
const account='b421c569a13f32171251c80aa3c491a0',database='fc438771-53ef-4ea6-b9d2-a1927fe9ba68';
const endpoint=`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`;
const args=process.argv.slice(2),localDir=args.includes('--local')?path.resolve(args[args.indexOf('--local')+1]):null,planOnly=args.includes('--plan'),moveActive=args.includes('--move-active');

async function cloudQuery(sql,params=[]){
 if(Array.isArray(sql))sql=sql.join(';');
 for(let attempt=0;attempt<4;attempt++){
  try{const r=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN,'content-type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(90000)});const j=await r.json();if(!r.ok||!j.success||j.result?.some(x=>x.success===false)){const error=new Error('Cloud query failed: HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));error.permanent=r.status<500&&r.status!==429;throw error;}return j.result;
  }catch(error){if(error.permanent||attempt===3)throw error;console.log('Retrying interrupted cloud batch');await new Promise(r=>setTimeout(r,2000*(attempt+1)));}
 }
}

// The database's size now, from Cloudflare's database API: no query runs inside the database.
async function databaseSize(){
 const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}`,{headers:{authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN},signal:AbortSignal.timeout(30000)});
 const j=await r.json().catch(()=>null),size=Number(j?.result?.file_size);
 if(!r.ok||!j?.success||!Number.isFinite(size))throw new Error('Cloudflare did not return the database size (HTTP '+r.status+')');
 return size;
}
// The whole account's D1 rows for the UTC day so far, from Cloudflare's analytics (every database, every caller).
async function accountRows(){
 const day=new Date().toISOString().slice(0,10);
 const query='query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:100,filter:{date:$d}){sum{rowsRead rowsWritten}}}}}';
 const r=await fetch('https://api.cloudflare.com/client/v4/graphql',{method:'POST',headers:{authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN,'content-type':'application/json'},body:JSON.stringify({query,variables:{a:account,d:day}}),signal:AbortSignal.timeout(30000)});
 const j=await r.json().catch(()=>null),groups=j?.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups;
 if(!r.ok||j?.errors?.length||!Array.isArray(groups))throw new Error('Cloudflare analytics did not answer (HTTP '+r.status+')');
 return groups.reduce((t,g)=>({read:t.read+(g.sum.rowsRead||0),written:t.written+(g.sum.rowsWritten||0)}),{read:0,written:0});
}
// A release or move already started under the current layout (its progress row exists); such a run is a resume.
const progressStarted=async(cloud,key)=>{const row=((await cloud('SELECT value FROM knowledge_meta WHERE key=?',[key]))[0].results||[])[0];if(!row)return false;if(key.startsWith('move:'))return true;try{return JSON.parse(row.value).storage==='table';}catch{return false;}};
// Stop before writing anything when the database would pass the ceiling.
async function refuseIfTooBig(bytes,what){
 let size=NaN;try{size=await databaseSize();}catch(error){console.log(error.message);}
 const reason=noRoom({size,bytes,ceiling:SIZE_CEILING_BYTES,what});if(reason){console.log(reason);process.exit(2);}
 console.log(JSON.stringify({databaseBytes:size,addsBytes:bytes,ceilingBytes:SIZE_CEILING_BYTES}));
}

const out=path.join(process.env.LOCALAPPDATA,'Dolphin','Central','cloud-publish');await mkdir(out,{recursive:true});
const kb=new Knowledge({captureSources:true});console.log('Reading private source snapshot');await kb.load();
const release=releaseId(kb.info.sourceFiles);

if(localDir){
 await mkdir(localDir,{recursive:true});const local=await localD1(localDir);
 try{console.log(JSON.stringify(await publishRelease(local.query,{kb,release,log:x=>console.log(JSON.stringify(x))}),(k,v)=>k==='info'?undefined:v));}finally{await local.dispose();}
 process.exit(0);
}

const ledgerFile=path.join(out,'write-ledger.json');let ledger={};try{ledger=JSON.parse(await readFile(ledgerFile,'utf8'));}catch{}

if(moveActive){
 // Counted on a local copy holding today's snapshot as an old-style release; the live copy reads the active release.
 const plan=await measureMove(kb,release),total=planTotals(plan);
 console.log(JSON.stringify({move:{rowsWritten:total.written,rowsRead:total.read,bytes:plan.bytes,steps:plan.size,shares:{written:DAILY_ROWS_WRITTEN,read:DAILY_ROWS_READ}}}));
 if(planOnly)process.exit(0);
 const share=dailyShare({plan,ledger,written:DAILY_ROWS_WRITTEN,read:DAILY_ROWS_READ});
 const accountCheck=accountGuard({readAccount:accountRows,ours:()=>share.day(),limits:{read:ACCOUNT_ROWS_READ,written:ACCOUNT_ROWS_WRITTEN}});
 const before=async step=>{const need=share.before(step);await accountCheck(need);};
 async function cloud(sql,params){const result=await cloudQuery(sql,params);share.record(rowsOf(result));await writeFile(ledgerFile,JSON.stringify(ledger,null,1));share.check();return result;}
 const start={...share.day()};
 try{
 await accountCheck();
 const current=JSON.parse((await cloud("SELECT value FROM knowledge_meta WHERE key='active'"))[0].results[0]?.value||'null');
 if(current?.info?.storage!=='table'&&!(current&&await progressStarted(cloud,'move:'+current.release)))await refuseIfTooBig(plan.bytes||NaN,'the move');
 const result=await moveActiveToTable(cloud,{before,log:x=>console.log(JSON.stringify(x))});const d=share.day();console.log(JSON.stringify({...result,thisRun:{rowsRead:d.read-start.read,rowsWritten:d.written-start.written},readToday:d.read,writtenToday:d.written}));}
 catch(error){if(!(error instanceof StopForToday))throw error;console.log(error.message);}
 process.exit(0);
}

const plan=await measurePublish(kb,release),total=planTotals(plan);
console.log(JSON.stringify({release,plan:{rowsWritten:total.written,rowsRead:total.read,searchIndex:plan.get('index')||{read:0,written:0},bytes:plan.bytes,passages:kb.docs.length,steps:plan.size,shares:{written:DAILY_ROWS_WRITTEN,read:DAILY_ROWS_READ}}}));
if(planOnly)process.exit(0);

const share=dailyShare({plan,ledger,written:DAILY_ROWS_WRITTEN,read:DAILY_ROWS_READ});
const accountCheck=accountGuard({readAccount:accountRows,ours:()=>share.day(),limits:{read:ACCOUNT_ROWS_READ,written:ACCOUNT_ROWS_WRITTEN}});
const before=async step=>{const need=share.before(step);await accountCheck(need);};
async function cloud(sql,params){const result=await cloudQuery(sql,params);share.record(rowsOf(result));await writeFile(ledgerFile,JSON.stringify(ledger,null,1));share.check();return result;}
try{
 await accountCheck();
 // A release with the active one's sources writes nothing, so it needs no room; a release already started was checked
 // when it started; anything else is checked first.
 const current=JSON.parse((await cloud("SELECT value FROM knowledge_meta WHERE key='active'"))[0].results[0]?.value||'null');
 if(!(current&&(current.release===release||sameSources(current.info?.sourceFiles,kb.info.sourceFiles)))&&!(await progressStarted(cloud,'publish:'+release)))await refuseIfTooBig(plan.bytes||NaN,'release '+release);
 const result=await publishRelease(cloud,{kb,release,before,log:x=>console.log(JSON.stringify(x))});
 if(!result.alreadyActive)await writeFile(path.join(out,'published-release.json'),JSON.stringify({release,info:result.info,publishedAt:new Date().toISOString()},null,2));
 console.log(JSON.stringify({release:result.release,alreadyActive:!!result.alreadyActive,searchIndex:result.searchIndex,writtenToday:share.day().written,readToday:share.day().read}));
}catch(error){if(!(error instanceof StopForToday))throw error;console.log(error.message);}

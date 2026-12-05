// Export the old shared full-text table knowledge_search (releases published before 2026-12-04) to files, read-only.
//   node export-knowledge-search.mjs --out <folder> [--step 500]
// Pages through the table by rowid (`step` rows a statement, bounds written inline as integers, as moveActiveToTable
// does) through the publisher's D1 HTTP route (d1-http.mjs), appending one JSON line per row to
// knowledge_search.ndjson. Progress is saved after every page in progress.json, so a stopped run resumes where it left
// off. Daily shares as the publisher: its own 100,000 rows read a UTC day (ledger export-ledger.json beside the
// publisher's, so the publisher's largest step does not apply to these small pages) and the whole account's 4,500,000
// read / 90,000 written from Cloudflare's analytics; on either it stops cleanly and says to run again after 00:00 UTC.
// When the last page is read it writes manifest.json: row count, per-release counts, file bytes and SHA-256.
// Writes nothing to the database. Restore: INSERT INTO knowledge_search (rowid,release,id,title,heading,text,url,kind,date)
// from each line (r is the rowid), after recreating the table with the CREATE in local-d1.mjs (seedLegacyRelease).
import {createReadStream} from 'node:fs';
import {readFile,writeFile,appendFile,mkdir,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {dailyShare,accountGuard,rowsOf,StopForToday} from './publish-core.mjs';

export const COLUMNS=['release','id','title','heading','text','url','kind','date'];
export const EXPORT_ROWS_READ=100000;
const sha256=file=>new Promise((resolve,reject)=>{const h=createHash('sha256');createReadStream(file).on('data',d=>h.update(d)).on('error',reject).on('end',()=>resolve(h.digest('hex')));});

// query: a D1 query function (cloud or local). before(): checked before every page (shares); may throw StopForToday.
export async function exportKnowledgeSearch(query,{out,step=500,before=async()=>{},log=()=>{}}){
 if(!Number.isSafeInteger(step)||step<1||step>5000)throw new Error('step must be 1..5000');
 await mkdir(out,{recursive:true});
 const data=path.join(out,'knowledge_search.ndjson'),progressFile=path.join(out,'progress.json');
 let progress;try{progress=JSON.parse(await readFile(progressFile,'utf8'));}catch{progress={after:-1,rows:0,perRelease:{},done:false};await writeFile(data,'');}
 if(progress.done)return {...JSON.parse(await readFile(path.join(out,'manifest.json'),'utf8')),alreadyDone:true};
 // A page appended before a crash but not yet recorded in progress.json: cut the file back to the recorded length.
 if(progress.bytes!=null&&(await stat(data)).size!==progress.bytes){const keep=(await readFile(data)).subarray(0,progress.bytes);await writeFile(data,keep);}
 while(true){
  await before('page');
  const result=await query(`SELECT rowid AS r,${COLUMNS.join(',')} FROM knowledge_search WHERE rowid>${Math.trunc(progress.after)} ORDER BY rowid LIMIT ${step}`);
  const rows=result[0].results||[];
  if(rows.length){
   await appendFile(data,rows.map(row=>JSON.stringify(row)+'\n').join(''));
   for(const row of rows)progress.perRelease[row.release]=(progress.perRelease[row.release]||0)+1;
   progress.rows+=rows.length;progress.after=rows[rows.length-1].r;
  }
  progress.bytes=(await stat(data)).size;
  if(rows.length<step)progress.done=true;
  const manifest=progress.done?{table:'knowledge_search',file:'knowledge_search.ndjson',columns:['r (rowid)',...COLUMNS],rows:progress.rows,perRelease:progress.perRelease,bytes:progress.bytes,sha256:await sha256(data),finishedAt:new Date().toISOString()}:null;
  if(manifest)await writeFile(path.join(out,'manifest.json'),JSON.stringify(manifest,null,1));
  await writeFile(progressFile,JSON.stringify(progress));
  log({rows:progress.rows,after:progress.after,read:rowsOf(result).read});
  if(manifest)return manifest;
 }
}

async function main(){
 const args=process.argv.slice(2),at=args.indexOf('--out');
 if(at<0||!args[at+1])throw new Error('Usage: node export-knowledge-search.mjs --out <folder> [--step 500]');
 const out=path.resolve(args[at+1]),step=args.includes('--step')?Number(args[args.indexOf('--step')+1]):500;
 const {d1Http,accountRows}=await import('./d1-http.mjs');
 const ledgerDir=path.join(process.env.LOCALAPPDATA,'Dolphin','Central','cloud-publish');await mkdir(ledgerDir,{recursive:true});
 const ledgerFile=path.join(ledgerDir,'export-ledger.json');let ledger={};try{ledger=JSON.parse(await readFile(ledgerFile,'utf8'));}catch{}
 const share=dailyShare({plan:new Map([['page',{read:step,written:0}]]),ledger,written:1000,read:EXPORT_ROWS_READ});
 const accountCheck=accountGuard({readAccount:()=>accountRows(),ours:()=>share.day(),limits:{read:4500000,written:90000}});
 const cloudQuery=d1Http();
 const query=async(sql,params)=>{const result=await cloudQuery(sql,params);share.record(rowsOf(result));await writeFile(ledgerFile,JSON.stringify(ledger,null,1));share.check();return result;};
 try{console.log(JSON.stringify(await exportKnowledgeSearch(query,{out,step,before:async s=>accountCheck(share.before(s)),log:x=>console.log(JSON.stringify(x))})));}
 catch(error){if(!(error instanceof StopForToday))throw error;console.log(error.message);}
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href)await main();

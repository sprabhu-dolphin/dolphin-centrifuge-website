// A local D1 (Miniflare, the engine wrangler uses for local D1), which reports rows read and written per statement as
// Cloudflare's D1 does, and the publisher's count of a release on a throwaway local copy.
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {publishRelease,moveActiveToTable,releaseRowBase,rowsOf} from './publish-core.mjs';
import {uploadSearchIndex} from './search-index.mjs';
import {compactInsertGroups} from './sql-batches.mjs';

export async function localD1(dir){
 let entry;try{entry=createRequire(import.meta.url).resolve('miniflare');}catch{entry=path.join(process.env.APPDATA||'','npm','node_modules','wrangler','node_modules','miniflare','dist','src','index.js');}
 if(!existsSync(entry))throw new Error('Miniflare (installed with wrangler) is needed to count a publish locally');
 const {Miniflare}=await import(pathToFileURL(entry).href);
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null)}}',d1Databases:{KNOWLEDGE:'local-knowledge'},d1Persist:dir});
 const db=await mf.getD1Database('KNOWLEDGE');
 const query=async(sql,params=[])=>Array.isArray(sql)?db.batch(sql.map(s=>db.prepare(s))):[await db.prepare(sql).bind(...params).all()];
 return {db,query,dispose:()=>mf.dispose()};
}

// Rows read and written per step of one publish. The local engine counts as production D1 does: each index entry an
// insert adds counts (the 2026-12-04 index upload: 2,145 here and in Cloudflare's analytics), and FTS5 passage rows
// count once (2026-12-03: 21,782 rows written in Cloudflare for a 20,416-passage publish without an index).
// query: a local D1 query function to count on (one that already holds earlier releases, for example); without it a
// throwaway empty copy is used and removed. plan.bytes: how much the database grew (D1's own meta.size_after).
export async function measurePublish(kb,release,{query}={}){
 let dir=null,local=null;
 if(!query){dir=await mkdtemp(path.join(os.tmpdir(),'dolphin-central-plan-'));local=await localD1(dir);query=local.query;}
 const plan=new Map(),size=sizeTracker();let step='schema';
 try{
  await publishRelease(async(sql,params)=>{const result=await query(sql,params),rows=rowsOf(result),p=plan.get(step)||{read:0,written:0};p.read+=rows.read;p.written+=rows.written;plan.set(step,p);size.see(result);return result;},{kb,release,before:async s=>{step=s;}});
  plan.bytes=size.grown();
 }finally{if(local)await local.dispose();if(dir)await rm(dir,{recursive:true,force:true});}
 return plan;
}
// Database size before and after, from each statement's meta.size_after.
function sizeTracker(){let first=null,last=null;return {see(result){for(const r of result){const n=Number(r?.meta?.size_after);if(Number.isFinite(n)){first??=n;last=n;}}},grown:()=>first==null?0:last-first};}
export const planTotals=plan=>[...plan.values()].reduce((t,p)=>({read:t.read+p.read,written:t.written+p.written}),{read:0,written:0});

// A release as it was published before 2026-12-04: passages in the shared full-text table knowledge_search, at the
// release's rowids, with its search index and active row. For counting the move to a plain table on a local copy.
export async function seedLegacyRelease(query,kb,release){
 const rowBase=releaseRowBase(release),quote=v=>"'"+String(v??'').replaceAll("'","''")+"'";
 await query(['CREATE TABLE IF NOT EXISTS knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',"CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_search USING fts5(release UNINDEXED,id UNINDEXED,title,heading,text,url UNINDEXED,kind UNINDEXED,date UNINDEXED,tokenize='porter unicode61')"]);
 const groups=compactInsertGroups(kb.docs.map((d,i)=>`INSERT INTO knowledge_search (rowid,release,id,title,heading,text,url,kind,date) VALUES (${rowBase+i},${[release,d.id,d.title,d.heading,d.text,d.url,d.kind,d.date].map(quote).join(',')})`));
 for(let at=0;at<groups.length;at+=8)await query(groups.slice(at,at+8));
 await uploadSearchIndex(query,{release,rowBase,docs:kb.docs});
 const info={hosting:'cloud',passages:kb.docs.length};
 await query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',['release:'+release,JSON.stringify({release,info,writing:{guide:'',examples:[]}})]);
 await query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',['active',JSON.stringify({release,info})]);
}
// Rows read and written per step of moving that release into its own plain table, on a throwaway local copy.
export async function measureMove(kb,release){
 const dir=await mkdtemp(path.join(os.tmpdir(),'dolphin-central-plan-')),local=await localD1(dir),plan=new Map();let step='setup';
 try{
  await seedLegacyRelease(local.query,kb,release);step='read';
  const size=sizeTracker();size.see(await local.query("SELECT value FROM knowledge_meta WHERE key='active'"));
  await moveActiveToTable(async(sql,params)=>{const result=await local.query(sql,params),rows=rowsOf(result),p=plan.get(step)||{read:0,written:0};p.read+=rows.read;p.written+=rows.written;plan.set(step,p);size.see(result);return result;},{before:async s=>{step=s;}});
  plan.bytes=size.grown();
 }finally{await local.dispose();await rm(dir,{recursive:true,force:true});}
 return plan;
}

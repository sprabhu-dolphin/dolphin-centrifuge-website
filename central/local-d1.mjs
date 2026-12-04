// A local D1 (Miniflare, the engine wrangler uses for local D1), which reports rows read and written per statement as
// Cloudflare's D1 does, and the publisher's count of a release on a throwaway local copy.
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {publishRelease,rowsOf} from './publish-core.mjs';

export async function localD1(dir){
 let entry;try{entry=createRequire(import.meta.url).resolve('miniflare');}catch{entry=path.join(process.env.APPDATA||'','npm','node_modules','wrangler','node_modules','miniflare','dist','src','index.js');}
 if(!existsSync(entry))throw new Error('Miniflare (installed with wrangler) is needed to count a publish locally');
 const {Miniflare}=await import(pathToFileURL(entry).href);
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null)}}',d1Databases:{KNOWLEDGE:'local-knowledge'},d1Persist:dir});
 const db=await mf.getD1Database('KNOWLEDGE');
 const query=async(sql,params=[])=>Array.isArray(sql)?db.batch(sql.map(s=>db.prepare(s))):[await db.prepare(sql).bind(...params).all()];
 return {query,dispose:()=>mf.dispose()};
}

// Rows read and written per step of one publish. The local engine counts as production D1 does: each index entry an
// insert adds counts (the 2026-12-04 index upload: 2,145 here and in Cloudflare's analytics), and FTS5 passage rows
// count once (2026-12-03: 21,782 rows written in Cloudflare for a 20,416-passage publish without an index).
// query: a local D1 query function to count on (one that already holds earlier releases, for example); without it a
// throwaway empty copy is used and removed.
export async function measurePublish(kb,release,{query}={}){
 let dir=null,local=null;
 if(!query){dir=await mkdtemp(path.join(os.tmpdir(),'dolphin-central-plan-'));local=await localD1(dir);query=local.query;}
 const plan=new Map();let step='schema';
 try{
  await publishRelease(async(sql,params)=>{const result=await query(sql,params),rows=rowsOf(result),p=plan.get(step)||{read:0,written:0};p.read+=rows.read;p.written+=rows.written;plan.set(step,p);return result;},{kb,release,before:async s=>{step=s;}});
 }finally{if(local)await local.dispose();if(dir)await rm(dir,{recursive:true,force:true});}
 return plan;
}
export const planTotals=plan=>[...plan.values()].reduce((t,p)=>({read:t.read+p.read,written:t.written+p.written}),{read:0,written:0});

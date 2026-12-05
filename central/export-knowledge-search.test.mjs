import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {exportKnowledgeSearch} from './export-knowledge-search.mjs';
import {d1Http} from './d1-http.mjs';
import {dailyShare,StopForToday,rowsOf} from './publish-core.mjs';
import {database} from './publish-test-helpers.mjs';

// Two old releases in the shared full-text table at their own rowid bases, as published before 2026-12-04.
function oldTable(){
 const d=database();
 d.db.exec("CREATE VIRTUAL TABLE knowledge_search USING fts5(release UNINDEXED,id UNINDEXED,title,heading,text,url UNINDEXED,kind UNINDEXED,date UNINDEXED,tokenize='porter unicode61')");
 const insert=d.db.prepare('INSERT INTO knowledge_search (rowid,release,id,title,heading,text,url,kind,date) VALUES (?,?,?,?,?,?,?,?,?)');
 for(let i=0;i<1203;i++)insert.run(0xb86df5*1000000+i,'b86df55b6776d8da67fa','d'+i,'Title '+i,'H',"text with 'quote' \n and line "+i,'manual:'+i,'manual','2026-12-01');
 for(let i=0;i<797;i++)insert.run(0x800762*1000000+i,'800762acd5d8d7818a0f','e'+i,'T','H','other '+i,'website:'+i,'website','2026-12-02');
 return d;
}
const withTemp=async run=>{const dir=await mkdtemp(path.join(os.tmpdir(),'central-export-test-'));try{await run(dir);}finally{await rm(dir,{recursive:true,force:true});}};

test('exports every knowledge_search row by rowid pages, writes nothing, and the manifest matches the file',async()=>withTemp(async out=>{
 const d=oldTable(),seen=[];
 const query=async(sql,params)=>{seen.push(sql);return d.query(sql,params);};
 const m=await exportKnowledgeSearch(query,{out,step:500});
 assert.equal(m.rows,2000);assert.deepEqual(m.perRelease,{'800762acd5d8d7818a0f':797,'b86df55b6776d8da67fa':1203});
 assert.equal(seen.length,5,'2,000 rows in four pages of 500 plus the empty last page');assert.equal(d.written(),0);
 assert.ok(seen.every(s=>/^SELECT rowid AS r,.* FROM knowledge_search WHERE rowid>-?\d+ ORDER BY rowid LIMIT 500$/.test(s)));
 const file=await readFile(path.join(out,'knowledge_search.ndjson'));
 assert.equal(m.sha256,createHash('sha256').update(file).digest('hex'));assert.equal(m.bytes,file.length);
 const lines=file.toString('utf8').trimEnd().split('\n').map(l=>JSON.parse(l));
 assert.equal(lines.length,2000);assert.equal(lines[0].r,0x800762*1000000);assert.equal(lines[1999].text,"text with 'quote' \n and line 1202");
 assert.deepEqual(JSON.parse(await readFile(path.join(out,'manifest.json'),'utf8')),m);
 assert.equal((await exportKnowledgeSearch(query,{out})).alreadyDone,true,'a finished export does not query again');assert.equal(seen.length,5);
}));
test('stops cleanly on the daily share and resumes the next day with the same file and hash',async()=>withTemp(async out=>{
 const d=oldTable();let day='2026-12-05';const ledger={};
 const share=dailyShare({plan:new Map([['page',{read:500,written:0}]]),ledger,written:1000,read:1200,today:()=>day});
 const query=async(sql,params)=>{const r=await d.query(sql,params);share.record(rowsOf(r));share.check();return r;};
 const run=()=>exportKnowledgeSearch(query,{out,step:500,before:async s=>share.before(s)});
 await assert.rejects(run(),StopForToday);
 const progress=JSON.parse(await readFile(path.join(out,'progress.json'),'utf8'));assert.equal(progress.rows,1000);assert.equal(progress.done,false);
 // Day two reads two more pages and stops before the empty last page; day three finishes.
 day='2026-12-06';await assert.rejects(run(),StopForToday);
 day='2026-12-07';const m=await run();
 assert.equal(m.rows,2000);
 const all=(await readFile(path.join(out,'knowledge_search.ndjson'),'utf8')).trimEnd().split('\n').map(l=>JSON.parse(l).r);
 assert.equal(new Set(all).size,2000,'no row twice after the resume');
}));
test('the shared D1 HTTP helper posts to the knowledge database query route and does not retry a refused call',async()=>{
 const calls=[];
 const ok=d1Http({token:()=>'t',fetch:async(url,init)=>{calls.push({url,init});return Response.json({success:true,result:[{results:[{x:1}],meta:{rows_read:1}}]});}});
 assert.deepEqual((await ok('SELECT 1'))[0].results,[{x:1}]);
 assert.match(calls[0].url,/\/accounts\/b421c569a13f32171251c80aa3c491a0\/d1\/database\/fc438771-53ef-4ea6-b9d2-a1927fe9ba68\/query$/);
 assert.equal(calls[0].init.headers.authorization,'Bearer t');assert.deepEqual(JSON.parse(calls[0].init.body),{sql:'SELECT 1',params:[]});
 let n=0;const refused=d1Http({token:()=>'t',log:()=>{},wait:async()=>{},fetch:async()=>{n++;return Response.json({success:false,errors:[{code:7500}]},{status:400});}});
 await assert.rejects(refused('SELECT 1'),/HTTP 400 codes 7500/);assert.equal(n,1);
 let m=0;const flaky=d1Http({token:()=>'t',log:()=>{},wait:async()=>{},fetch:async()=>{m++;return m<3?new Response('busy',{status:503}):Response.json({success:true,result:[]});}});
 assert.deepEqual(await flaky('SELECT 1'),[]);assert.equal(m,3);
});

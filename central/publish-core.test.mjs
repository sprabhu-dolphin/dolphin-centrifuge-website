import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {publishRelease,moveActiveToTable,releaseRowBase,dailyShare,StopForToday,rowsOf} from './publish-core.mjs';
import {buildSearchIndex,POSTINGS_TABLE} from './search-index.mjs';
import {CloudKnowledge} from '../workers/central/knowledge.mjs';

// A D1-shaped query over SQLite: one result per statement, rows written as the statement's changes (SQLite reports the
// previous statement's count after a CREATE, so a CREATE counts 0, as in D1). readsPerWrite stands for the full-text
// merges that make a write statement read rows too.
function database({readsPerWrite=0}={}){
 const db=new DatabaseSync(':memory:');let written=0,read=0;
 const one=(sql,params=[])=>{const st=db.prepare(sql);if(st.columns().length){const results=st.all(...params);read+=results.length;return {results,meta:{rows_read:results.length,rows_written:0}};}const r=st.run(...params),n=/^\s*CREATE/i.test(sql)?0:Number(r.changes);written+=n;read+=n*readsPerWrite;return {results:[],meta:{rows_read:n*readsPerWrite,rows_written:n}};};
 const query=async(sql,params=[])=>Array.isArray(sql)?sql.map(s=>one(s)):[one(sql,params)];
 return {db,query,written:()=>written,read:()=>read};
}
// Publish into a fresh copy, counting each step's rows read and written, as measurePublish does on Miniflare.
async function measure(kb,options){
 const local=database(options),plan=new Map();let step='schema';
 await publishRelease(async(sql,p)=>{const r=await local.query(sql,p),rows=rowsOf(r),v=plan.get(step)||{read:0,written:0};v.read+=rows.read;v.written+=rows.written;plan.set(step,v);return r;},{kb,release,before:async s=>{step=s;}});
 return plan;
}
const days=ledger=>Object.entries(ledger).filter(([k])=>!k.startsWith('_'));
// Run the publish one "day" at a time until it is active, as the same command run again after 00:00 UTC does.
async function publishOverDays(kb,plan,live,limits){
 const ledger={};let date=1,runs=0,done=null;
 while(!done&&runs<20){
  runs++;const share=dailyShare({plan,ledger,...limits,today:()=>'2026-12-'+String(date).padStart(2,'0')});
  try{done=await publishRelease(async(sql,p)=>{const r=await live.query(sql,p);share.record(rowsOf(r));return r;},{kb,release,before:async s=>share.before(s)});}
  catch(error){if(!(error instanceof StopForToday))throw error;assert.match(error.message,/Run the same command after 00:00 UTC/);date++;}
 }
 return {done,runs,ledger};
}
const words='bowl seal ring leak oil water outlet gravity disc bearing grinding noise vibration lock torque friction motor sludge discharge valve'.split(' ');
function knowledge(n,words_=30){
 const docs=Array.from({length:n},(_,i)=>({id:'d'+i,title:'Manual '+words[i%words.length],heading:words[(i*7)%words.length],text:Array.from({length:words_},(_,j)=>words[(i*j+3)%words.length]).join(' '),url:'manual:'+i,kind:i%3?'manual':'website',date:'2026-12-04'}));
 return {docs,info:{sourceFiles:[{name:'NOTES.json',sha256:'x'}]},sourceContents:['{"notes":"'+'x'.repeat(60000)+'"}'],writingGuide:'Write briefly.',wording:[]};
}
const release='abcdef0123456789abcd';

test('a publish counted on a local copy goes up within the daily write share over several days and then activates',async()=>{
 const kb=knowledge(4000);
 const plan=await measure(kb),total=[...plan.values()].reduce((a,v)=>a+v.written,0);assert.ok(total>4000,'plan counted '+total);
 const limit=Math.max(Math.ceil(total/2.5),Math.ceil(Math.max(...[...plan.values()].map(v=>v.written))*1.25*1.5)),live=database();
 const {done,runs,ledger}=await publishOverDays(kb,plan,live,{written:limit,read:1e9});
 assert.ok(done&&!done.alreadyActive,'published');assert.ok(runs>=2,'took '+runs+' days');
 for(const [day,d] of days(ledger))assert.ok(d.written<=limit,day+' wrote '+d.written+' of '+limit);
 assert.equal(days(ledger).reduce((a,[,d])=>a+d.written,0),live.written());
 assert.equal(live.db.prepare('SELECT count(*) AS n FROM knowledge_passages_'+release).get().n,4000);
 assert.equal(JSON.parse(live.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").get().value).release,release);
 assert.ok(live.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').get('search:'+release));
 // Run again: the release is active and indexed, so nothing more is written.
 const before=live.written();assert.ok((await publishRelease(live.query,{kb,release})).alreadyActive);assert.equal(live.written(),before);
});

test('reads have their own daily share: a live database that reads four times the local count still stays within it',async()=>{
 const kb=knowledge(3000,300);
 // The local copy is empty; the live one holds earlier releases, so each write also reads (full-text merges).
 const plan=await measure(kb,{readsPerWrite:1}),planned=[...plan.values()].reduce((a,v)=>a+v.read,0);
 const read=Math.ceil(planned*1.5),live=database({readsPerWrite:4});
 const {done,runs,ledger}=await publishOverDays(kb,plan,live,{written:1e9,read});
 assert.ok(done&&!done.alreadyActive,'published');assert.ok(runs>=3,'took '+runs+' days');
 // A share is passed by at most one step: the first step of a day is scaled by the default quarter only.
 const step=Math.max(...[...plan.values()].map(v=>v.read))*4;
 for(const [day,d] of days(ledger))assert.ok(d.read<=read+step,day+' read '+d.read+' of '+read);
 assert.equal(days(ledger).reduce((a,[,d])=>a+d.read,0),live.read());
 assert.equal(live.db.prepare('SELECT count(*) AS n FROM knowledge_passages_'+release).get().n,3000);
});

test('the share scales a step up when the live database uses more than the local count, for writes and for reads',()=>{
 const p=(written,read=0)=>({written,read});
 const ledger={},share=dailyShare({plan:new Map([['a',p(100)],['b',p(100)]]),ledger,written:400,read:1e9,today:()=>'d'});
 share.before('a');share.record({written:200,read:0});
 assert.throws(()=>share.before('b'),StopForToday,'200 written + 100 planned x 2.2 passes 400');
 const reads=dailyShare({plan:new Map([['a',p(0,1000)],['b',p(0,1000)]]),ledger:{},written:1e9,read:5000,today:()=>'d'});
 reads.before('a');reads.record({written:0,read:3000});
 assert.throws(()=>reads.before('b'),/rows read would pass the share of 5000/,'3000 read + 1000 planned x 3.3 passes 5000');
 dailyShare({plan:new Map([['a',p(100,100)]]),ledger:{},written:125,read:125,today:()=>'d'}).before('a');
 assert.throws(()=>dailyShare({plan:new Map([['a',p(101)]]),ledger:{},written:125,read:125,today:()=>'d'}).before('a'),/alone needs about 127 rows written/);
 assert.throws(()=>dailyShare({plan:new Map([['a',p(1,101)]]),ledger:{},written:125,read:125,today:()=>'d'}).before('a'),/alone needs about 127 rows read/);
});

test('a step is never planned below the largest step the live database has taken, also on the next day',()=>{
 const p=(written,read)=>({written,read}),plan=new Map([['a',p(10,1)],['b',p(10,1)],['c',p(10,1)]]),ledger={};
 let date='d1';const share=()=>dailyShare({plan,ledger,written:1e9,read:40000,today:()=>date});
 const one=share();one.before('a');one.record({written:10,read:20000});
 assert.throws(()=>one.before('b'),/about 25000 more rows read would pass the share of 40000 \(20000 read today/,'the local plan says 1 row; the live step read 20,000');
 date='d2';const two=share();two.before('b');two.record({written:10,read:20000});
 assert.throws(()=>two.before('c'),StopForToday,'the next day starts from the largest step too');
 assert.deepEqual(ledger._largestStep,{read:20000,written:10});
});

// A release as published before 2026-12-04: passages in the shared full-text table, with its index and active row, next
// to an older release's passages.
function legacyDatabase(kb,options){
 const live=database(options),{db}=live,rowBase=releaseRowBase(release);
 db.exec("CREATE TABLE knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE VIRTUAL TABLE knowledge_search USING fts5(release UNINDEXED,id UNINDEXED,title,heading,text,url UNINDEXED,kind UNINDEXED,date UNINDEXED,tokenize='porter unicode61');");
 const ins=db.prepare('INSERT INTO knowledge_search (rowid,release,id,title,heading,text,url,kind,date) VALUES (?,?,?,?,?,?,?,?,?)');
 kb.docs.forEach((d,i)=>ins.run(rowBase+i,release,d.id,d.title,d.heading,d.text,d.url,d.kind,d.date));
 kb.docs.slice(0,50).forEach((d,i)=>ins.run(1000+i,'0000000000000000beef',d.id,'OLD '+d.title,d.heading,d.text,d.url,d.kind,d.date));
 const built=buildSearchIndex(kb.docs,{rowBase});db.exec(POSTINGS_TABLE);const post=db.prepare('INSERT INTO knowledge_postings VALUES (?,?,?,?)');for(const r of built.rows)post.run(release,r.bucket,r.part,r.content);
 const meta=db.prepare('INSERT INTO knowledge_meta VALUES (?,?)'),info={hosting:'cloud',passages:kb.docs.length};
 meta.run('search:'+release,JSON.stringify(built.meta));meta.run('release:'+release,JSON.stringify({release,info,writing:{guide:'Write briefly.',examples:[]}}));meta.run('active',JSON.stringify({release,info}));
 return live;
}
// The Worker's D1 binding over the same SQLite, recording every query it prepares.
function workerDb(db,seen=[]){return {seen,prepare(sql){seen.push(sql);const st=db.prepare(sql);let args=[];return {bind(...a){args=a;return this;},async all(){return {results:st.all(...args)};},async first(){return st.get(...args)??null;}};}};}
const legacyRows=db=>db.prepare('SELECT rowid AS n,id,title,heading,text,url,kind,date FROM knowledge_search WHERE release=? ORDER BY rowid').all(release);

test('moving the active release copies it into its own table over several days within the read share, then the Worker reads only the new table',async()=>{
 const kb=knowledge(4000);
 // The count before the start, on a throwaway copy.
 const local=legacyDatabase(kb),plan=new Map();let step='read';
 await moveActiveToTable(async(sql,p)=>{const r=await local.query(sql,p),rows=rowsOf(r),v=plan.get(step)||{read:0,written:0};v.read+=rows.read;v.written+=rows.written;plan.set(step,v);return r;},{step:500,before:async s=>{step=s;}});
 const live=legacyDatabase(kb,{readsPerWrite:1}),before=legacyRows(live.db),questions=['bowl seal ring leak','grinding noise vibration'];
 const answersBefore=[];for(const q of questions)answersBefore.push((await new CloudKnowledge(workerDb(live.db)).search(q)).map(d=>d.id+'|'+d.title));
 const ledger={},read=1800;let date=1,runs=0,done=null;
 while(!done&&runs<20){
  runs++;const share=dailyShare({plan,ledger,written:1e9,read,today:()=>'2026-12-'+String(date).padStart(2,'0')});
  try{done=await moveActiveToTable(async(sql,p)=>{const r=await live.query(sql,p);share.record(rowsOf(r));return r;},{step:500,before:async s=>share.before(s)});}
  catch(error){if(!(error instanceof StopForToday))throw error;date++;}
 }
 assert.ok(done&&!done.alreadyMoved,'moved');assert.ok(runs>=2,'took '+runs+' days');
 for(const [day,d] of days(ledger))assert.ok(d.read<=read+500,day+' read '+d.read+' of '+read);
 // Every passage under its own rowid, column for column; the shared table and the older release are untouched.
 assert.deepEqual(live.db.prepare('SELECT n,id,title,heading,text,url,kind,date FROM knowledge_passages_'+release+' ORDER BY n').all(),before);
 assert.deepEqual(legacyRows(live.db),before);assert.equal(live.db.prepare("SELECT count(*) AS n FROM knowledge_search WHERE release='0000000000000000beef'").get().n,50);
 for(const key of ['active','release:'+release])assert.equal(JSON.parse(live.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').get(key).value).info.storage,'table');
 assert.equal(JSON.parse(live.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').get('release:'+release).value).writing.guide,'Write briefly.');
 // The Worker now finds the same passages, reading the new table and never the shared one.
 for(const [i,q] of questions.entries()){const db=workerDb(live.db),kb2=new CloudKnowledge(db);assert.deepEqual((await kb2.search(q)).map(d=>d.id+'|'+d.title),answersBefore[i]);assert.ok(db.seen.some(s=>s.includes('knowledge_passages_'+release)));assert.ok(!db.seen.some(s=>/knowledge_search/.test(s)),db.seen.join(' | '));}
 // Run again: already moved, nothing written.
 const written=live.written();assert.ok((await moveActiveToTable(live.query)).alreadyMoved);assert.equal(live.written(),written);
});

test('a move with passages missing from the old table stops before switching; a bad release id is refused before any passage query',async()=>{
 const kb=knowledge(300),live=legacyDatabase(kb);live.db.prepare('DELETE FROM knowledge_search WHERE rowid=?').run(releaseRowBase(release)+120);
 await assert.rejects(moveActiveToTable(live.query,{step:100}),/Copied 99 of 100 passages/);
 assert.equal(JSON.parse(live.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").get().value).info.storage,undefined,'not switched');
 for(const bad of ['current; DROP TABLE knowledge_meta','6F305AEDAA700967E8F4']){
  live.db.prepare("UPDATE knowledge_meta SET value=? WHERE key='active'").run(JSON.stringify({release:bad,info:{storage:'table',passages:300}}));
  const db=workerDb(live.db);await assert.rejects(new CloudKnowledge(db).search('bowl seal'),/KNOWLEDGE_RELEASE_INVALID/);assert.equal(db.seen.length,1,'only the active row was read');
  live.db.prepare("UPDATE knowledge_meta SET value=? WHERE key='active'").run(JSON.stringify({release:bad,info:{passages:300}}));
  const before=live.written();await assert.rejects(moveActiveToTable(live.query),/KNOWLEDGE_RELEASE_INVALID/);assert.equal(live.written(),before,'nothing written');
 }
 assert.ok(live.db.prepare("SELECT name FROM sqlite_master WHERE name='knowledge_meta'").get(),'knowledge_meta still there');
});

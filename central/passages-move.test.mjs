import test from 'node:test';
import assert from 'node:assert/strict';
import {moveActiveToTable,releaseRowBase,dailyShare,StopForToday,rowsOf} from './publish-core.mjs';
import {buildSearchIndex,POSTINGS_TABLE} from './search-index.mjs';
import {CloudKnowledge} from '../workers/central/knowledge.mjs';
import {database,days,knowledge,release} from './publish-test-helpers.mjs';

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

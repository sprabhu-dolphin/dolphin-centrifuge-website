import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {publishRelease,writeShare,StopForToday,rowsOf} from './publish-core.mjs';

// A D1-shaped query over SQLite: one result per statement, rows written as the statement's changes (SQLite reports the
// previous statement's count after a CREATE, so a CREATE counts 0, as in D1).
function database(){
 const db=new DatabaseSync(':memory:');let written=0;
 const one=(sql,params=[])=>{const st=db.prepare(sql);if(st.columns().length){const results=st.all(...params);return {results,meta:{rows_read:results.length,rows_written:0}};}const r=st.run(...params),n=/^s*CREATE/i.test(sql)?0:Number(r.changes);written+=n;return {results:[],meta:{rows_read:0,rows_written:n}};};
 const query=async(sql,params=[])=>Array.isArray(sql)?sql.map(s=>one(s)):[one(sql,params)];
 return {db,query,written:()=>written};
}
const words='bowl seal ring leak oil water outlet gravity disc bearing grinding noise vibration lock torque friction motor sludge discharge valve'.split(' ');
function knowledge(n){
 const docs=Array.from({length:n},(_,i)=>({id:'d'+i,title:'Manual '+words[i%words.length],heading:words[(i*7)%words.length],text:Array.from({length:30},(_,j)=>words[(i*j+3)%words.length]).join(' '),url:'manual:'+i,kind:i%3?'manual':'website',date:'2026-12-04'}));
 return {docs,info:{sourceFiles:[{name:'NOTES.json',sha256:'x'}]},sourceContents:['{"notes":"'+'x'.repeat(60000)+'"}'],writingGuide:'Write briefly.',wording:[]};
}
const release='abcdef0123456789abcd';

test('a publish counted on a local copy goes up within the daily share over several days and then activates',async()=>{
 const kb=knowledge(4000);
 // The count before the start: the same publish on a throwaway copy.
 const local=database(),plan=new Map();let step='schema';
 await publishRelease(async(sql,p)=>{const r=await local.query(sql,p);plan.set(step,(plan.get(step)||0)+rowsOf(r).written);return r;},{kb,release,before:async s=>{step=s;}});
 const total=[...plan.values()].reduce((a,b)=>a+b,0);assert.ok(total>4000,'plan counted '+total);
 const limit=Math.max(Math.ceil(total/2.5),Math.ceil(Math.max(...plan.values())*1.25*1.5)),live=database(),ledger={};let date=1,runs=0,done=null;
 while(!done&&runs<10){
  runs++;const share=writeShare({plan,ledger,limit,today:()=>'2026-12-0'+date});
  try{done=await publishRelease(async(sql,p)=>{const r=await live.query(sql,p);share.record(rowsOf(r));return r;},{kb,release,before:async s=>share.before(s)});}
  catch(error){if(!(error instanceof StopForToday))throw error;assert.match(error.message,/Run the same command after 00:00 UTC/);date++;}
 }
 assert.ok(done&&!done.alreadyActive,'published');assert.ok(runs>=2,'took '+runs+' days');
 for(const [day,d] of Object.entries(ledger))assert.ok(d.written<=limit,day+' wrote '+d.written+' of '+limit);
 assert.equal(Object.values(ledger).reduce((a,d)=>a+d.written,0),live.written());
 assert.equal(live.db.prepare('SELECT count(*) AS n FROM knowledge_search WHERE release=?').get(release).n,4000);
 assert.equal(JSON.parse(live.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").get().value).release,release);
 assert.ok(live.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').get('search:'+release));
 // Run again: the release is active and indexed, so nothing more is written.
 const before=live.written();assert.ok((await publishRelease(live.query,{kb,release})).alreadyActive);assert.equal(live.written(),before);
});

test('the share scales a step up when the live database writes more than the local count',()=>{
 const ledger={},share=writeShare({plan:new Map([['a',100],['b',100]]),ledger,limit:400,today:()=>'d'});
 share.before('a');share.record({written:200,read:0});
 assert.throws(()=>share.before('b'),StopForToday,'200 written + 100 planned x 2.2 passes 400');
 const roomy=writeShare({plan:new Map([['a',100]]),ledger:{},limit:125,today:()=>'d'});roomy.before('a');
 assert.throws(()=>writeShare({plan:new Map([['a',101]]),ledger:{},limit:125,today:()=>'d'}).before('a'),/alone needs/);
});

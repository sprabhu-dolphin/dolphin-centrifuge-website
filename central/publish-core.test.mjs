import test from 'node:test';
import assert from 'node:assert/strict';
import {publishRelease,dailyShare,accountGuard,StopForToday,rowsOf,releaseId,sameSources,noRoom} from './publish-core.mjs';
import {database,days,knowledge,release} from './publish-test-helpers.mjs';

// Publish into a fresh copy, counting each step's rows read and written, as measurePublish does on Miniflare.
async function measure(kb,options){
 const local=database(options),plan=new Map();let step='schema';
 await publishRelease(async(sql,p)=>{const r=await local.query(sql,p),rows=rowsOf(r),v=plan.get(step)||{read:0,written:0};v.read+=rows.read;v.written+=rows.written;plan.set(step,v);return r;},{kb,release,before:async s=>{step=s;}});
 return plan;
}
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


test('the release id is the sources\' content: a changed modified time alone is the same release, and publishing it writes nothing',async()=>{
 const files=[{name:'A.json',sha256:'aa',modifiedAt:'2026-12-01T00:00:00.000Z'},{name:'B.md',sha256:'bb',modifiedAt:'2026-12-02T00:00:00.000Z'}];
 const touched=files.map(f=>({...f,modifiedAt:'2026-12-04T12:00:00.000Z'}));
 assert.equal(releaseId(touched),releaseId(files));assert.match(releaseId(files),/^[0-9a-f]{20}$/);
 assert.notEqual(releaseId([files[0],{...files[1],sha256:'bc'}]),releaseId(files));assert.notEqual(releaseId([files[0],{...files[1],name:'C.md'}]),releaseId(files));
 assert.ok(sameSources(files,touched));assert.ok(!sameSources(files,[files[0]]));assert.ok(!sameSources(undefined,files));
 // The live release was published under the older id rule (modified times hashed in); the same sources publish nothing.
 const kb={...knowledge(50),info:{sourceFiles:touched}},live=database();
 live.db.exec('CREATE TABLE knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
 const old='0123456789abcdef0123';
 live.db.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('active',JSON.stringify({release:old,info:{sourceFiles:files,storage:'table'}}));
 live.db.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('search:'+old,'{}');
 const result=await publishRelease(live.query,{kb,release:releaseId(touched)});
 assert.deepEqual(result,{release:old,alreadyActive:true});assert.equal(live.written(),0);
});

test('the size ceiling: a publish that would take the database past 400 MB is refused with a plain reason',()=>{
 const ceiling=400000000;
 assert.equal(noRoom({size:199081984,bytes:58998784,ceiling,what:'release x'}),null,'today: 199.1 MB + 59.0 MB fits');
 assert.equal(noRoom({size:341001216,bytes:58998784,ceiling,what:'release x'}),null,'exactly 400 MB still fits');
 const refused=noRoom({size:350000000,bytes:58998784,ceiling,what:'release x'});
 assert.match(refused,/^Not starting release x: the knowledge database is 350\.0 MB and this adds about 59\.0 MB, which would pass the 400\.0 MB ceiling/);
 assert.match(refused,/Nothing was written\..*keep rule.*owner's yes/);
 for(const unknown of [{size:NaN,bytes:1},{size:1,bytes:NaN}])assert.match(noRoom({...unknown,ceiling,what:'the move'}),/^Not starting the move: the database size or the size of what it adds is unknown\. Nothing was written/);
});

// Round 3 (2026-12-04): the share is a hard stop, the whole account is checked, and no stop leaves a half release active.
test('hard stop: when the live database reads far more than planned, the run stops right after the batch that reaches the share',async()=>{
 const kb=knowledge(3000,300);
 const plan=await measure(kb),live=database({readsPerWrite:6}),ledger={};
 // A dry run on a copy that reads like the live one gives its total and its largest step; the share is a third of the total.
 const dry=await measure(kb,{readsPerWrite:6}),liveTotal=[...dry.values()].reduce((a,v)=>a+v.read,0),liveStep=Math.max(...[...dry.values()].map(v=>v.read));
 const share=Math.max(Math.ceil(liveTotal/3),liveStep*3);assert.ok(liveTotal>[...plan.values()].reduce((a,v)=>a+v.read,0)*3,'live reads far more than planned');
 let date=1,runs=0,done=null,largestQuery=0;
 const activeRelease=()=>JSON.parse(live.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").get()?.value||'null')?.release;
 while(!done&&runs<30){
  runs++;const s=dailyShare({plan,ledger,written:1e9,read:share,today:()=>'2026-12-'+String(date).padStart(2,'0')});
  try{done=await publishRelease(async(sql,p)=>{const r=await live.query(sql,p),rows=rowsOf(r);largestQuery=Math.max(largestQuery,rows.read);s.record(rows);s.check();return r;},{kb,release,before:async step=>{s.before(step);}});}
  catch(error){if(!(error instanceof StopForToday))throw error;assert.notEqual(activeRelease(),release,'stopped run left the new release active');date++;}
 }
 assert.ok(done&&!done.alreadyActive,'published after '+runs+' days');assert.ok(runs>=2,'took '+runs+' days');
 for(const [day,d] of days(ledger))assert.ok(d.read<share+largestQuery,day+' read '+d.read+', share '+share+' + one batch '+largestQuery);
 assert.equal(activeRelease(),release);
 assert.equal(live.db.prepare('SELECT count(*) AS n FROM knowledge_passages_'+release).get().n,3000);
});

test('a run stopped before any step never switches the active release, and the same command finishes it',async()=>{
 const kb=knowledge(1500),plan=await measure(kb);
 for(const stopAt of plan.keys()){
  if(stopAt==='schema')continue;
  const live=database();
  await live.query('CREATE TABLE IF NOT EXISTS knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  await live.query('INSERT INTO knowledge_meta VALUES (?,?)',['active',JSON.stringify({release:'00000000000000000000',info:{sourceFiles:[{name:'OLD.json',sha256:'y'}]}})]);
  const active=()=>JSON.parse(live.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").get().value).release;
  await assert.rejects(publishRelease(live.query,{kb,release,before:async step=>{if(step===stopAt)throw new StopForToday('stop');}}),StopForToday);
  assert.equal(active(),'00000000000000000000','stopped before '+stopAt);
  const done=await publishRelease(live.query,{kb,release});
  assert.equal(done.release,release);assert.equal(active(),release,'resumed after '+stopAt);
 }
});

test('the whole account: a step is refused when the account would pass its limit, and an unreadable account stops the run',async()=>{
 let total={read:4400000,written:1000},mine={read:0,written:0},clock=0,readings=0;
 const guard=accountGuard({readAccount:async()=>{readings++;return total;},ours:()=>mine,limits:{read:4500000,written:90000},refreshMs:300000,now:()=>clock,today:()=>'2026-12-04'});
 assert.deepEqual(await guard({read:50000,written:10}),{read:4400000,written:1000});
 await assert.rejects(guard({read:150000,written:0}),e=>e instanceof StopForToday&&/would pass 4500000/.test(e.message));
 // Between readings the publisher's own rows are added to the last reading.
 mine={read:90000,written:0};await assert.rejects(guard({read:20000}),StopForToday);assert.equal(readings,1);
 // After refreshMs the account is read again.
 clock=300001;total={read:100000,written:0};assert.deepEqual(await guard({read:20000}),{read:100000,written:0});assert.equal(readings,2);
 const broken=accountGuard({readAccount:async()=>{throw new Error('HTTP 500');},ours:()=>mine,limits:{read:4500000,written:90000}});
 await assert.rejects(broken(),e=>e instanceof StopForToday&&/cannot tell whether there is room/.test(e.message));
 const empty=accountGuard({readAccount:async()=>({read:NaN,written:0}),ours:()=>mine,limits:{read:4500000,written:90000}});
 await assert.rejects(empty(),StopForToday);
});

test('the share itself: once today\'s rows reach it, check() and the next step both stop',()=>{
 const ledger={},plan=new Map([['batch:0',{read:10,written:10}]]);
 const s=dailyShare({plan,ledger,written:1000,read:500,today:()=>'2026-12-04'});
 s.before('batch:0');s.record({read:499,written:5});assert.doesNotThrow(()=>s.check());
 s.record({read:1,written:0});assert.throws(()=>s.check(),e=>e instanceof StopForToday&&/read 500 rows today/.test(e.message));
 assert.throws(()=>s.before('batch:0'),StopForToday);
});

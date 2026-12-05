import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CloudKnowledge,queryTerms} from '../workers/central/knowledge.mjs';
import {CentralQueue} from '../workers/central/index.mjs';
import {cloudModel,validate} from '../workers/central/model.mjs';
import {meteredD1,storageMeter,usageKey,DAILY_ROWS_READ,DAILY_ROWS_WRITTEN,LIMIT_MESSAGE} from '../workers/central/meter.mjs';
import {buildSearchIndex,POSTINGS_TABLE} from './search-index.mjs';
function database(){
 const sql=new DatabaseSync(':memory:');sql.exec("CREATE TABLE knowledge_meta (key TEXT PRIMARY KEY,value TEXT); CREATE VIRTUAL TABLE knowledge_search USING fts5(release UNINDEXED,id UNINDEXED,title,heading,text,url UNINDEXED,kind UNINDEXED,date UNINDEXED,tokenize='porter unicode61');");
 sql.exec('CREATE TABLE central_feedback (id TEXT PRIMARY KEY,rating TEXT,note TEXT,question TEXT,answer TEXT,source_ids TEXT,created_at INTEGER)');
 const active={release:'current',info:{hosting:'cloud',websitePages:1,conversations:1}};
 sql.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('active',JSON.stringify(active));
 sql.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('release:current',JSON.stringify({...active,writing:{guide:'Write briefly.',examples:[]}}));
 const insert=sql.prepare('INSERT INTO knowledge_search VALUES (?,?,?,?,?,?,?,?)');
 insert.run('current','fact','Diesel purification','','A disc-stack centrifuge removes free water from diesel.','https://dolphincentrifuge.com/diesel/','website','');
 insert.run('old','retired','Diesel diesel diesel','','RETIRED unsupported claim','private-old','brain','');
 // The active release's search index, as publish-knowledge.mjs uploads it ('fact' is rowid 1).
 const built=buildSearchIndex([{id:'fact',title:'Diesel purification',heading:'',text:'A disc-stack centrifuge removes free water from diesel.',url:'https://dolphincentrifuge.com/diesel/',kind:'website',date:''}],{rowBase:1});
 sql.exec(POSTINGS_TABLE);const posting=sql.prepare('INSERT INTO knowledge_postings VALUES (?,?,?,?)');for(const r of built.rows)posting.run('current',r.bucket,r.part,r.content);
 sql.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('search:current',JSON.stringify(built.meta));
 return {sql,db:{prepare(query){const stmt=sql.prepare(query);let args=[];return {bind(...values){args=values;return this;},async all(){return {results:stmt.all(...args)};},async first(){return stmt.get(...args);},async run(){return stmt.run(...args);}};}}};
}
class Storage{
 constructor(){this.rows=new Map();this.nextAlarm=null;}
 async get(key){return structuredClone(this.rows.get(key));}
 async put(key,value){this.rows.set(key,structuredClone(value));}
 async list({prefix=''}={}){return new Map([...this.rows].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k,structuredClone(v)]));}
 async delete(keys){for(const k of Array.isArray(keys)?keys:[keys])this.rows.delete(k);}
 async transaction(fn){return fn(this);}
 async getAlarm(){return this.nextAlarm;}
 async setAlarm(value){this.nextAlarm=value;}
}
test('cloud retrieval selects the active private release and safely handles query syntax',async()=>{
 const {sql,db}=database();try{const kb=new CloudKnowledge(db);const rows=await kb.search('diesel "); DROP TABLE knowledge_meta; --');assert.deepEqual(rows.map(r=>r.id),['fact']);assert.equal(kb.info.hosting,'cloud');assert.deepEqual(queryTerms('" OR *'),[]);assert.equal((await kb.writingReference('diesel')).guide,'Write briefly.');}finally{sql.close();}
});
test('cloud alarm completes a session-owned question without a laptop heartbeat',async()=>{
 const {sql,db}=database(),storage=new Storage(),original=globalThis.fetch;let calls=0;
 const env={CLOUD_ENABLED:'true',KNOWLEDGE:db,ANTHROPIC_API_KEY:'synthetic-test-key',CENTRAL_MODEL:'synthetic'};
 const queue=new CentralQueue({storage},env),rpc=(route,data={})=>queue.fetch(new Request('https://internal/'+route,{method:'POST',body:JSON.stringify(data)}));
 globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.anthropic.com/v1/messages');const body=JSON.parse(options.body);assert.equal(body.tools,undefined);calls++;const schema=body.output_config.format.schema;let output;
  if(schema.properties.conversationStage)output={conversationStage:{asOfDate:'',latestCustomerDate:'',latestDolphinDate:'',latestCustomerRequestAlreadyAnswered:false,replyPurpose:'Answer new question',currentProjectFacts:[],unresolvedNextStep:'',missingStaffRecords:[]},needs:['free water'],selectedIds:['fact'],additionalSearches:[]};
  else if(schema.properties.needsCorrection)output={needsCorrection:false,issues:[]};
  else output={customerAnswer:'A disc-stack centrifuge removes free water from diesel.',followUpQuestions:[],staffNote:'',needsStaffFollowUp:false,sourceIds:['fact'],coverage:[]};
  return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(output)}]});
 };
 try{
  assert.equal((await (await rpc('health')).json()).hosting,'cloud');
  const ask=await rpc('ask',{sid:'hudson',question:'Can a centrifuge remove free water from diesel?',context:'',history:[]});assert.equal(ask.status,202);const {id}=await ask.json();assert.ok(storage.nextAlarm<Date.now()+2000);
  assert.equal((await (await rpc('agent/claim')).json()).job,null);
  await queue.alarm();const result=await (await rpc('result',{sid:'hudson',id})).json();assert.equal(result.status,'complete');assert.equal(result.result.knowledge.hosting,'cloud');assert.equal(calls,3);
  assert.equal((await rpc('result',{sid:'another-person',id})).status,404);const stored=await storage.get('job:'+id);assert.equal(stored.question,undefined);assert.equal(stored.context,undefined);
  assert.equal((await rpc('feedback',{sid:'another-person',id,rating:'useful',note:'',question:'diesel'})).status,404);
  assert.equal((await rpc('feedback',{sid:'hudson',id,rating:'useful',note:'Synthetic verification',question:'diesel'})).status,200);
  await queue.clean(Date.now()+31*60000);assert.equal(await storage.get('job:'+id),undefined);assert.equal((await (await rpc('agent/feedback')).json()).items.length,1);
 }finally{globalThis.fetch=original;sql.close();}
});
test('model adapter rejects truncation and invalid source IDs without exposing service errors',async()=>{
 const env={ANTHROPIC_API_KEY:'synthetic',CENTRAL_MODEL:'synthetic'};
 const schema={type:'object',properties:{sourceIds:{type:'array',items:{type:'string',enum:['valid']},maxItems:1}},required:['sourceIds'],additionalProperties:false};
 assert.throws(()=>validate({sourceIds:['untrusted']},schema),/INVALID_OUTPUT/);
 const model=cloudModel(env,async()=>Response.json({stop_reason:'max_tokens',content:[]}));await assert.rejects(model({prompt:'',input:{},schema}),/INCOMPLETE/);
 const failure=cloudModel(env,async()=>new Response('private provider details',{status:503}));await assert.rejects(failure({prompt:'',input:{},schema}),/^Error: MODEL_HTTP_503$/);
});

const rpcOf=queue=>(route,data={})=>queue.fetch(new Request('https://internal/'+route,{method:'POST',body:JSON.stringify(data)}));
test('the meter adds the row counts D1 reports and stops before the query that would pass the daily share',async()=>{
 const storage=new Storage(),meter=storageMeter(storage),R=DAILY_ROWS_READ*4/15;let calls=0;
 const fake={prepare:()=>({bind(){return this;},async all(){calls++;return {results:[{v:1}],meta:{rows_read:R,rows_written:2}};},async run(){calls++;return {meta:{rows_read:1,rows_written:3}};}})};
 const db=meteredD1(fake,meter);
 assert.deepEqual(await db.prepare('SELECT 1').bind(1).first(),{v:1});await db.prepare('SELECT 1').all();await db.prepare('INSERT').run();
 assert.deepEqual(await meter.today(),{read:2*R+1,written:7,queries:3,expiresAt:(await storage.get(usageKey())).expiresAt});
 await db.prepare('SELECT 1').all();await db.prepare('SELECT 1').all();assert.equal((await meter.today()).read,4*R+1);
 await assert.rejects(db.prepare('SELECT 1').all(),/CENTRAL_DAILY_LIMIT/);assert.equal(calls,5,'no D1 call once the share is used');
});
test('at the daily share Central refuses new questions and fails a queued one with one plain line, reading nothing',async()=>{
 const {sql,db}=database(),storage=new Storage();let reads=0;
 const counted={prepare:q=>{reads++;return db.prepare(q);}};
 const queue=new CentralQueue({storage},{CLOUD_ENABLED:'true',KNOWLEDGE:counted,ANTHROPIC_API_KEY:'synthetic-test-key',CENTRAL_MODEL:'synthetic'}),rpc=rpcOf(queue);
 try{
  const {id}=await (await rpc('ask',{sid:'s',question:'diesel water',context:'',history:[]})).json();
  await storage.put(usageKey(),{read:DAILY_ROWS_READ,written:0,queries:1,expiresAt:Date.now()+86400000});
  const refused=await rpc('ask',{sid:'t',question:'diesel water',context:'',history:[]});assert.equal(refused.status,429);assert.equal((await refused.json()).error,LIMIT_MESSAGE);
  await queue.alarm();const result=await (await rpc('result',{sid:'s',id})).json();assert.equal(result.status,'failed');assert.equal(result.error,LIMIT_MESSAGE);
  const health=await (await rpc('health')).json();assert.equal(health.d1Today.rowsReadLimit,DAILY_ROWS_READ);assert.equal(health.error,LIMIT_MESSAGE);
  assert.equal(reads,0);
 }finally{sql.close();}
});
test('a release without a search index: the answer says search is being prepared after reading two meta rows',async()=>{
 const {sql,db}=database(),storage=new Storage();const seen=[];sql.exec("DELETE FROM knowledge_meta WHERE key='search:current'");
 const counted={prepare:q=>{seen.push(q);assert.doesNotMatch(q,/MATCH/);return db.prepare(q);}};
 const queue=new CentralQueue({storage},{CLOUD_ENABLED:'true',KNOWLEDGE:counted,ANTHROPIC_API_KEY:'synthetic-test-key',CENTRAL_MODEL:'synthetic'}),rpc=rpcOf(queue);
 const original=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('no model call expected');};
 try{
  const {id}=await (await rpc('ask',{sid:'s',question:'Where do I ship a sample for testing?',context:'',history:[]})).json();
  await queue.alarm();const result=await (await rpc('result',{sid:'s',id})).json();
  assert.equal(result.status,'failed');assert.equal(result.error,"Central's search is being prepared. Please ask again later.");
  assert.equal(seen.length,2,seen.join(' | '));assert.equal((await storageMeter(storage).today()).queries,2);
 }finally{globalThis.fetch=original;sql.close();}
});

// Round 3 (2026-12-04): feedback is never lost; the health check reads the knowledge once per ten minutes.
test('feedback D1 refuses waits in the object and reaches D1 on a later alarm',async()=>{
 const {sql,db}=database(),storage=new Storage();let refuse=true;
 const flaky={prepare(q){const s=db.prepare(q);return {bind(...v){s.bind(...v);return this;},all:()=>s.all(),first:()=>s.first(),async run(){if(refuse&&/central_feedback/.test(q))throw new Error('D1_ERROR: database full');return s.run();}};}};
 const queue=new CentralQueue({storage},{CLOUD_ENABLED:'true',KNOWLEDGE:flaky}),rpc=(route,data={})=>queue.fetch(new Request('https://internal/'+route,{method:'POST',body:JSON.stringify(data)}));
 try{
  await storage.put('job:j1',{id:'j1',sid:'s',status:'complete',expiresAt:Date.now()+600000,result:{customerAnswer:'Answer',sourceIds:['fact']}});
  assert.equal((await rpc('feedback',{sid:'s',id:'j1',rating:'useful',note:'Kept',question:'diesel'})).status,200);
  assert.equal((await storage.get('feedback-pending:j1')).note,'Kept');assert.ok(storage.nextAlarm>Date.now()+3000000,'retry in about an hour');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM central_feedback').get().n,0);
  refuse=false;await queue.alarm();
  assert.equal(sql.prepare('SELECT note FROM central_feedback WHERE id=?').get('j1').note,'Kept');
  assert.equal(await storage.get('feedback-pending:j1'),undefined);
 }finally{sql.close();}
});
test('health keeps the knowledge summary for ten minutes, so repeated checks run no D1 query',async()=>{
 const {sql,db}=database(),storage=new Storage();
 const queue=new CentralQueue({storage},{CLOUD_ENABLED:'true',KNOWLEDGE:db,ANTHROPIC_API_KEY:'synthetic-test-key'}),rpc=route=>queue.fetch(new Request('https://internal/'+route,{method:'POST',body:'{}'}));
 try{
  const first=await (await rpc('health')).json();assert.equal(first.knowledge.hosting,'cloud');const queries=(await (await rpc('health')).json()).d1Today.queries;assert.ok(queries>0,'the first check read the knowledge');
  for(let i=0;i<5;i++)assert.equal((await (await rpc('health')).json()).d1Today.queries,queries);
  assert.equal(storage.nextAlarm,null,'health armed an alarm');
 }finally{sql.close();}
});
test('the meter also stops once Central has written its daily share of rows',async()=>{
 const storage=new Storage(),meter=storageMeter(storage);let calls=0;
 const fake={prepare:()=>({bind(){return this;},async all(){calls++;return {results:[],meta:{rows_read:1,rows_written:0}};},async run(){calls++;return {meta:{rows_read:0,rows_written:DAILY_ROWS_WRITTEN}};}})};
 const db=meteredD1(fake,meter);await db.prepare('INSERT').run();
 await assert.rejects(db.prepare('SELECT 1').all(),/CENTRAL_DAILY_LIMIT/);assert.equal(calls,1);
});
// Round 4 (C1): the daily question ceiling.
test('question N+1 of the UTC day is refused with one plain line and no model call; the next UTC day opens again',async()=>{
 const {DAILY_QUESTIONS,QUESTIONS_MESSAGE,questionsKey}=await import('../workers/central/meter.mjs');
 const {sql,db}=database(),storage=new Storage();let reads=0,calls=0;
 const counted={prepare:q=>{reads++;return db.prepare(q);}};
 const queue=new CentralQueue({storage},{CLOUD_ENABLED:'true',KNOWLEDGE:counted,ANTHROPIC_API_KEY:'synthetic-test-key',CENTRAL_MODEL:'synthetic'}),rpc=rpcOf(queue);
 const original=globalThis.fetch;globalThis.fetch=async()=>{calls++;throw new Error('no model call expected');};
 try{
  assert.equal(QUESTIONS_MESSAGE,`Central has answered its ${DAILY_QUESTIONS} questions for today. It opens again at 7 PM Eastern (midnight UTC).`);
  assert.equal((await rpc('ask',{sid:'s',question:'diesel water',context:'',history:[]})).status,202);
  assert.equal((await storage.get(questionsKey())).count,1,'an accepted question is counted');
  await storage.put(questionsKey(),{count:DAILY_QUESTIONS,expiresAt:Date.now()+86400000});
  const jobs=(await storage.list({prefix:'job:'})).size;
  const refused=await rpc('ask',{sid:'t',question:'diesel water',context:'',history:[]});
  assert.equal(refused.status,429);assert.deepEqual(await refused.json(),{error:QUESTIONS_MESSAGE,limit:true});
  assert.equal((await storage.list({prefix:'job:'})).size,jobs,'no job');assert.equal(reads,0,'no D1 query');assert.equal(calls,0,'no model call');
  // Library-mode questions count against the same ceiling.
  assert.equal((await rpc('ask',{sid:'u',question:'q',context:'',history:[],mode:'library'})).status,429);
  // The next UTC day starts a fresh key; the old day's record expires and does not keep the alarm running.
  const RealDate=Date,tomorrow=RealDate.now()+86400000;
  globalThis.Date=class extends RealDate{constructor(...a){super(...(a.length?a:[tomorrow]));}static now(){return tomorrow;}};
  try{assert.equal((await rpc('ask',{sid:'v',question:'diesel water',context:'',history:[]})).status,202);}finally{globalThis.Date=RealDate;}
  assert.ok((await storage.get(questionsKey(tomorrow))).count===1);
  for(const k of (await storage.list({prefix:'job:'})).keys())await storage.delete(k);
  assert.equal(await queue.clean(tomorrow+3*86400000),0,'question counters alone do not keep the alarm running');
  assert.equal((await storage.list({prefix:'questions:'})).size,0,'old days are pruned');
 }finally{globalThis.fetch=original;sql.close();}
});

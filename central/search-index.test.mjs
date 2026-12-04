import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {buildSearchIndex,uploadSearchIndex,POSTINGS_TABLE} from './search-index.mjs';
import {porterStem} from './stem.mjs';
import {CloudKnowledge,queryTerms} from '../workers/central/knowledge.mjs';

// The live table's own schema in SQLite, behind a minimal D1-shaped wrapper.
function d1(){
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE VIRTUAL TABLE knowledge_search USING fts5(release UNINDEXED,id UNINDEXED,title,heading,text,url UNINDEXED,kind UNINDEXED,date UNINDEXED,tokenize='porter unicode61');");
 const statement=(sql,args=[])=>({bind:(...a)=>statement(sql,a),all:async()=>({results:db.prepare(sql).all(...args)}),first:async()=>db.prepare(sql).get(...args)??null});
 return {db,prepare:sql=>statement(sql)};
}
const words='bowl seal ring leak leaking leaks oil water outlet gravity disc interface bearing bearings grinding noise vibration lock ring torque friction blocks oily worn motor current start run speed sludge discharge operating pressure solenoid valve strainer hood standstill brake'.split(' ');
function corpus(n=160){
 let seed=7;const rnd=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
 const kinds=['manual','manual','email','website','brain'];
 return Array.from({length:n},(_,i)=>{const pick=k=>Array.from({length:k},()=>words[Math.floor(rnd()*words.length)]).join(' ');
  return {id:'d'+i,title:(i%3?'Alfa Laval MOPX 207 manual: ':'WHPX 405 ')+pick(3),heading:i%4?pick(2):'',text:pick(20+Math.floor(rnd()*60))+(i%7?'':' Part numbers (internal only): seal ring 521681-04.'),url:i%5?'manual:'+i:'https://dolphincentrifuge.com/p'+(i%9),kind:kinds[i%kinds.length],date:'2026-12-03'};});
}
// The full-text query the Worker used before 2026-12-03, kept here only as the reference the index must match.
function ftsReference(store,release,q,{limit=12,kind}={}){
 const terms=queryTerms(q);if(!terms.length)return [];const top=Math.min(limit*3,60);
 const rows=store.db.prepare(`SELECT id,url FROM knowledge_search WHERE knowledge_search MATCH ? AND release=? ${kind?'AND kind=?':''} ORDER BY bm25(knowledge_search,0,0,3,2,1) LIMIT ?`).all(terms.map(t=>'"'+t+'"').join(' OR '),release,...(kind?[kind]:[]),top);
 const counts=new Map();return rows.filter(d=>{const c=counts.get(d.url)||0;counts.set(d.url,c+1);return c<3;}).slice(0,limit).map(d=>d.id);
}
async function publish(docs,release='abcdef0123456789abcd'){
 const store=d1(),rowBase=parseInt(release.slice(0,6),16)*1000000;
 const ins=store.db.prepare('INSERT INTO knowledge_search (rowid,release,id,title,heading,text,url,kind,date) VALUES (?,?,?,?,?,?,?,?,?)');
 docs.forEach((d,i)=>ins.run(rowBase+i,release,d.id,d.title,d.heading,d.text,d.url,d.kind,d.date));
 store.db.prepare('INSERT INTO knowledge_meta VALUES (?,?)').run('active',JSON.stringify({release,info:{passages:docs.length}}));
 // the publisher's own upload path, over a query function shaped like its D1 HTTP call
 const query=async(sql,params=[])=>{if(params.length)store.db.prepare(sql).run(...params);else for(const s of [].concat(sql))store.db.exec(s);return [{results:[]}];};
 const result=await uploadSearchIndex(query,{release,rowBase,docs});
 return {store,result};
}

test('the stemmer gives SQLite FTS5 porter terms',()=>{
 const db=new DatabaseSync(':memory:');db.exec("CREATE VIRTUAL TABLE s USING fts5(w,tokenize='porter unicode61'); CREATE VIRTUAL TABLE v USING fts5vocab(s,'instance');");
 const list='leaking leaks bearings does generalization relational conditional rational valency hesitancy digitizer conformabli radicalli differentli vileli analogousli vietnamization predication operator feudalism decisiveness hopefulness callousness formaliti sensitiviti sensibiliti triplicate formative formalize electriciti electrical hopeful goodness revival allowance inference airliner gyroscopic adjustable defensible irritant replacement adjustment dependent adoption homologou communism activate angulariti homologous effective bowdlerize probate rate cease controll roll agreed plastered bled motoring sing conflated troubled sized hopping tanned falling hissing fizzed failing filing happy sky abc123s 521681 mopx207 caresses ponies ties caress cats feed'.split(' ');
 const ins=db.prepare('INSERT INTO s(rowid,w) VALUES (?,?)');list.forEach((w,i)=>ins.run(i,w));
 for(const r of db.prepare('SELECT doc,term FROM v').all())assert.equal(porterStem(list[r.doc]),r.term,list[r.doc]);
});

test('indexed search returns the FTS5 query\'s passages in its order, reading the index instead',async()=>{
 const docs=corpus();const {store,result}=await publish(docs);
 assert.ok(result.rows>0);
 const queries=[['MOPX 207 leaking at the bowl seal ring',{limit:18,kind:'manual'}],['grinding noise and vibration at full speed',{limit:10,kind:'manual'}],['oil in the water outlet gravity disc',{limit:6}],['friction blocks worn oily motor current',{limit:12}],['521681 seal ring part number',{limit:4,kind:'manual'}],['sludge discharge operating water pressure solenoid strainer',{limit:5,kind:'website'}],['zebra unicorn',{limit:12}]];
 for(const [q,opt] of queries){
  const indexed=new CloudKnowledge(store);
  const a=ftsReference(store,'abcdef0123456789abcd',q,opt),b=(await indexed.search(q,opt)).map(d=>d.id);
  assert.ok(await indexed.index,'index in use');assert.deepEqual(b,a,q);
 }
});

test('the contact passage comes from the index; a release without an index reads two meta rows and stops',async()=>{
 const docs=corpus(40);docs[5]={...docs[5],kind:'website',url:'https://dolphincentrifuge.com/contact-for-alfa-laval-centrifuges/',heading:'Reach Us Directly'};
 const {store}=await publish(docs);
 const kb=new CloudKnowledge(store);assert.deepEqual((await kb.contactSources('What is your shipping address?')).map(d=>d.id),['d5']);
 store.db.exec("DELETE FROM knowledge_meta WHERE key LIKE 'search:%'");
 let queries=0;const counted={prepare:sql=>{queries++;assert.doesNotMatch(sql,/MATCH|knowledge_search/);return store.prepare(sql);}};
 const old=new CloudKnowledge(counted);await assert.rejects(old.search('bowl seal ring'),/KNOWLEDGE_INDEX_MISSING/);
 await assert.rejects(old.contactSources('What is your shipping address?'),/KNOWLEDGE_INDEX_MISSING/);assert.equal(queries,2,'active and search meta only');
 assert.match(POSTINGS_TABLE,/knowledge_postings/);
 const built=buildSearchIndex(docs,{rowBase:1000});assert.equal(built.meta.contact,5);assert.equal(built.meta.passages,40);
});

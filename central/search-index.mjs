// Central's ranked search index, built once at publish time (owner order 2026-12-03, after full-table FTS searches used
// up the account's free D1 read allowance). For every index term and passage kind it stores every passage holding the
// term with the term's BM25 contribution, computed exactly as knowledge_search's bm25(knowledge_search,0,0,3,2,1)
// does. A search sums those contributions, which is what bm25 does, so it ranks the same passages in the same order
// while reading one small row per query word instead of every passage that holds any of its words.
// Terms and counts come from SQLite's own FTS5 tokenizer ('porter unicode61') over the same columns, so they are the
// table's terms. BM25 statistics are the release's own (passages of older releases no longer weigh in).
import {DatabaseSync} from 'node:sqlite';
import {porterStem,bucketOf} from './stem.mjs';
import {compactInsertGroups} from './sql-batches.mjs';

export const SEARCH_INDEX_VERSION=1;
const K1=1.2,B=0.75,WEIGHTS={title:3,heading:2,text:1},SCALE=1e7;
const CONTACT_URL='https://dolphincentrifuge.com/contact-for-alfa-laval-centrifuges/';
// rowBase: the release's first knowledge_search rowid (publish-knowledge.mjs stores passage i at rowBase+i).

export function buildSearchIndex(docs,{rowBase,buckets=0,partBytes=60000}={}){
 if(!Number.isSafeInteger(rowBase))throw new Error('rowBase is required');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec("CREATE VIRTUAL TABLE t USING fts5(title,heading,text,tokenize='porter unicode61'); CREATE VIRTUAL TABLE v USING fts5vocab(t,'instance'); CREATE VIRTUAL TABLE w USING fts5(word,tokenize='unicode61'); CREATE VIRTUAL TABLE wv USING fts5vocab(w,'row'); CREATE VIRTUAL TABLE s USING fts5(word,tokenize='porter unicode61'); CREATE VIRTUAL TABLE sv USING fts5vocab(s,'instance');");
  const add=db.prepare('INSERT INTO t(rowid,title,heading,text) VALUES (?,?,?,?)'),addw=db.prepare('INSERT INTO w(word) VALUES (?)');
  db.exec('BEGIN');docs.forEach((d,i)=>{add.run(i,d.title||'',d.heading||'',d.text||'');addw.run([d.title,d.heading,d.text].join(' '));});db.exec('COMMIT');
  // Words SQLite stems differently from stem.mjs (expected: none) travel with the index as exceptions.
  const words=db.prepare('SELECT term FROM wv').all().map(r=>r.term).filter(t=>/^[a-z0-9]+$/.test(t)&&t.length<=64);
  const adds=db.prepare('INSERT INTO s(rowid,word) VALUES (?,?)');db.exec('BEGIN');words.forEach((word,i)=>adds.run(i,word));db.exec('COMMIT');
  const exceptions={};for(const r of db.prepare('SELECT doc,term FROM sv').iterate()){const word=words[r.doc];if(porterStem(word)!==r.term)exceptions[word]=r.term;}
  // Per passage: token count over all columns (FTS5 bm25's document length), and weighted term frequencies.
  const length=new Float64Array(docs.length),freq=new Map();let total=0;
  for(const r of db.prepare('SELECT term,doc,col,count(*) AS n FROM v GROUP BY term,doc,col').iterate()){
   length[r.doc]+=r.n;total+=r.n;let m=freq.get(r.term);if(!m)freq.set(r.term,m=new Map());m.set(r.doc,(m.get(r.doc)||0)+WEIGHTS[r.col]*r.n);
  }
  const rows=docs.length,avgdl=total/rows,lines=[];
  for(const [term,m] of freq){
   let idf=Math.log((0.5+rows-m.size)/(0.5+m.size));if(idf<=0)idf=1e-6;
   const byKind=new Map();
   // A passage's contribution is idf times its term-frequency part (between 0 and 2.2); the line holds the idf once.
   for(const [doc,f] of m){const score=(f*(K1+1))/(f+K1*(1-B+B*length[doc]/avgdl));const kind=docs[doc].kind;let list=byKind.get(kind);if(!list)byKind.set(kind,list=[]);list.push([doc,score]);}
   // Complete lists, passage order: "term<TAB>kind<TAB>idf<TAB>gap:part,...", gap from the previous passage number,
   // term-frequency part in 1e-7 units, both base 36. Same relative precision for rare words and for the 1e-6 idf floor.
   for(const [kind,list] of byKind){list.sort((a,b)=>a[0]-b[0]);let previous=0;lines.push({term,line:term+'\t'+kind+'\t'+idf+'\t'+list.map(([doc,score])=>{const gap=doc-previous;previous=doc;return gap.toString(36)+':'+Math.round(score*SCALE).toString(36);}).join(',')});}
  }
  const bytes=lines.reduce((n,l)=>n+l.line.length+1,0);
  // About 16 KB a bucket; a bucket holding a very common word is stored in parts of at most partBytes.
  const count=buckets||Math.max(64,2**Math.ceil(Math.log2(bytes/16000)));
  const content=Array.from({length:count},()=>[]);for(const l of lines)content[bucketOf(l.term,count)].push(l.line);
  const out=[];
  content.forEach((ls,bucket)=>{if(!ls.length)return;const text='\n'+ls.join('\n')+'\n';
   for(let at=0,part=0;at<text.length;part++){let end=Math.min(at+partBytes,text.length);while(Buffer.byteLength(text.slice(at,end))>partBytes)end-=Math.ceil((end-at)/20);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;out.push({bucket,part,content:text.slice(at,end)});at=end;}
  });
  return {meta:{version:SEARCH_INDEX_VERSION,rowBase,scale:SCALE,contact:docs.findIndex(d=>d.kind==='website'&&d.url===CONTACT_URL&&d.heading==='Reach Us Directly'),buckets:count,passages:rows,averageLength:avgdl,terms:freq.size,exceptions},rows:out,stats:{bytes,rows:out.length,largest:Math.max(...out.map(r=>r.content.length)),multipart:new Set(out.filter(r=>r.part).map(r=>r.bucket)).size,lines:lines.length}};
 }finally{db.close();}
}

export const POSTINGS_TABLE="CREATE TABLE IF NOT EXISTS knowledge_postings (release TEXT NOT NULL, bucket INTEGER NOT NULL, part INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(release,bucket,part))";
// Upload a release's index through the publisher's D1 query function, then record it; the Worker uses the index
// from the moment 'search:<release>' exists, and keeps the FTS5 path for a release without one.
export async function uploadSearchIndex(query,{release,rowBase,docs}){
 const index=buildSearchIndex(docs,{rowBase});
 await query(POSTINGS_TABLE);
 const quote=v=>"'"+String(v).replaceAll("'","''")+"'";
 const statements=index.rows.map(r=>`INSERT OR REPLACE INTO knowledge_postings (release,bucket,part,content) VALUES (${quote(release)},${r.bucket},${r.part},${quote(r.content)})`);
 for(let at=0;at<statements.length;){const batch=[];let size=0;while(at<statements.length&&(size+statements[at].length<700000||!batch.length)){batch.push(statements[at]);size+=statements[at].length;at++;}await query(compactInsertGroups(batch));}
 await query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',['search:'+release,JSON.stringify(index.meta)]);
 return {rows:index.rows.length,buckets:index.meta.buckets,terms:index.meta.terms,bytes:index.stats.bytes};
}

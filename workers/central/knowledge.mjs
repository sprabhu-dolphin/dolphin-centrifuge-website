// Private D1 retrieval. No NAS, local filesystem, public bucket or browser key.
// Searches read the release's ranked search index (central/search-index.mjs): one small knowledge_postings row per
// query word and one row per passage returned, instead of the FTS5 query below, which reads every passage holding any
// query word (32k to 51k rows a search, owner order 2026-12-03). A release published without an index keeps the FTS5 path.
import {porterStem,bucketOf} from '../../central/stem.mjs';
const stop=new Set('the a an and or of in for to from on with is are it this that we you our your can could would please about have has be as at by what how which do does will need want thank thanks regards hello hi information request question customer company name dolphin centrifuge centrifuges draft response helpful using supplied only most important'.split(' '));
export function queryTerms(text){return [...new Set((String(text).toLowerCase().replace(/\buco\b/g,'used cooking oil').replace(/\bfuel\b/g,'fuel diesel').match(/[a-z0-9]+/g)||[]).filter(t=>t.length>1&&!stop.has(t)))].slice(0,32);}
export class CloudKnowledge{
 constructor(db){this.db=db;this.release='';this.info=null;this.writing=null;this.index=undefined;this.postings=new Map();}
 async load(){if(this.release)return;const row=await this.db.prepare("SELECT value FROM knowledge_meta WHERE key='active'").first();if(!row)throw new Error('KNOWLEDGE_UNAVAILABLE');const data=JSON.parse(row.value);this.release=data.release;this.info=data.info;}
 async search(query,{limit=12,kind}={}){
  await this.load();const terms=queryTerms(query);if(!terms.length)return [];
  const index=await this.searchIndex(),top=Math.min(limit*3,60);
  const rows=index?await this.indexedSearch(index,terms,kind,top):await this.ftsSearch(terms,kind,top);
  const counts=new Map();return rows.filter(d=>{const count=counts.get(d.url)||0;counts.set(d.url,count+1);return count<3;}).slice(0,limit);
 }
 async searchIndex(){
  if(this.index===undefined){const row=await this.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').bind('search:'+this.release).first();const index=row?JSON.parse(row.value):null;this.index=index?.version===1?index:null;}
  return this.index;
 }
 // Same ranking as the FTS5 query: per query word, its BM25 contribution to each passage, summed; best first.
 async indexedSearch(index,terms,kind,top){
  const stems=terms.map(t=>index.exceptions[t]||porterStem(t));
  const need=[...new Set(stems.map(t=>bucketOf(t,index.buckets)))].filter(b=>!this.postings.has(b));
  if(need.length){
   const r=await this.db.prepare(`SELECT bucket,part,content FROM knowledge_postings WHERE release=? AND bucket IN (${need.map(()=>'?').join(',')}) ORDER BY bucket,part`).bind(this.release,...need).all();
   for(const b of need)this.postings.set(b,'');for(const row of r.results)this.postings.set(row.bucket,this.postings.get(row.bucket)+row.content);
  }
  // A line is "stem<TAB>kind<TAB>idf<TAB>gap:part,gap:part,..." (base 36; gap from the previous passage number; the
  // passage's term-frequency part in 1/scale). Its contribution, as in bm25(), is idf times that part.
  const scores=new Float64Array(index.passages),seen=new Uint8Array(index.passages),touched=[];
  for(const stem of stems){
   const content=this.postings.get(bucketOf(stem,index.buckets)),prefix='\n'+stem+'\t';
   for(let at=content.indexOf(prefix);at>=0;){
    const kindAt=at+prefix.length,idfAt=content.indexOf('\t',kindAt)+1,listAt=content.indexOf('\t',idfAt)+1,end=content.indexOf('\n',listAt);
    if(!kind||content.slice(kindAt,idfAt-1)===kind){
     const weight=Number(content.slice(idfAt,listAt-1))/index.scale;
     let doc=0,value=0,gap=0;
     for(let i=listAt;i<=end;i++){
      const c=content.charCodeAt(i);
      if(c===58){gap=value;value=0;}
      else if(c===44||c===10){doc+=gap;if(!seen[doc]){seen[doc]=1;touched.push(doc);}scores[doc]+=weight*value;value=0;}
      else value=value*36+(c<58?c-48:c-87);
     }
    }
    at=content.indexOf(prefix,end);
   }
  }
  // Best `top` passages by score, ties by passage order, without sorting every passage that matched.
  const best=[],better=(a,b)=>scores[a]>scores[b]||(scores[a]===scores[b]&&a<b);
  for(const doc of touched){
   if(best.length===top&&!better(doc,best[top-1]))continue;
   let i=best.length===top?top-1:best.length;while(i>0&&better(doc,best[i-1])){best[i]=best[i-1];i--;}best[i]=doc;
  }
  return this.passages(best.map(doc=>index.rowBase+doc));
 }
 async passages(rowids){
  if(!rowids.length)return [];
  const r=await this.db.prepare(`SELECT rowid AS r,id,title,heading,text,url,kind,date FROM knowledge_search WHERE rowid IN (${rowids.map(()=>'?').join(',')})`).bind(...rowids).all();
  const byRow=new Map(r.results.map(({r:row,...d})=>[row,d]));return rowids.map(row=>byRow.get(row)).filter(Boolean);
 }
 async ftsSearch(terms,kind,top){
  const match=terms.map(t=>'"'+t+'"').join(' OR ');
  const rows=await this.db.prepare(`SELECT id,title,heading,text,url,kind,date FROM knowledge_search WHERE knowledge_search MATCH ? AND release=? ${kind?'AND kind=?':''} ORDER BY bm25(knowledge_search,0,0,3,2,1) LIMIT ?`).bind(match,this.release,...(kind?[kind]:[]),top).all();
  return rows.results;
 }
 async contactSources(question){if(!/\baddress\b|\bphone\b|\bcontact details\b|\bwhere\b.*\b(?:ship|send|visit|locat)/i.test(question))return [];await this.load();
  const index=await this.searchIndex();if(index)return index.contact>=0?this.passages([index.rowBase+index.contact]):[];
  return (await this.db.prepare("SELECT id,title,heading,text,url,kind,date FROM knowledge_search WHERE release=? AND url=? AND heading='Reach Us Directly' LIMIT 1").bind(this.release,'https://dolphincentrifuge.com/contact-for-alfa-laval-centrifuges/').all()).results;}
 async candidates(question,context=''){
  const reads=[this.contactSources(question),this.search(question),this.search(question+' '+context.slice(-5000))];
  if(/remove|separat|clarif|purif|starch|sulfur|ppm/i.test(question+' '+context))reads.push(this.search('dissolved suspended free water sulfur starch sugar separation limitations',{limit:6}));
  if(/test|sample|ship/i.test(question))reads.push(this.search('sample testing lab scale disc centrifuge return shipping quotation',{limit:5,kind:'website'}));
  if(/screen/i.test(question))reads.push(this.search('solid bowl decanter no screen sedimentation',{limit:3,kind:'website'}));
  return [...new Map((await Promise.all(reads)).flat().map(d=>[d.id,d])).values()].slice(0,42);
 }
 async writingReference(query){await this.load();if(!this.writing){const row=await this.db.prepare('SELECT value FROM knowledge_meta WHERE key=?').bind('release:'+this.release).first();this.writing=JSON.parse(row.value).writing;}
  const terms=new Set(queryTerms(query));const examples=this.writing.examples.map(b=>({b,score:[...new Set(queryTerms(b.text))].filter(t=>terms.has(t)).length})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,4).map(({b})=>({id:b.id,text:b.text}));return {guide:this.writing.guide,examples};
 }
}

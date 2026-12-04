// One knowledge release's upload as named steps. Before each write step the caller's before(step) runs; it may stop
// the run (the daily shares in publish-knowledge.mjs), and a later run resumes at the publish:<release> progress row.
// The same function publishes into a throwaway local D1 first to count every step's rows, then into Cloudflare.
// Passages go into the release's own plain table (passages-table.mjs); releases published before 2026-12-04 live in the
// shared knowledge_search table, which this file no longer writes to, deletes from or drops.
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {compactInsertGroups} from './sql-batches.mjs';
import {uploadSearchIndex} from './search-index.mjs';
import {passagesTable,passagesTableSchema,PASSAGE_STORAGE} from './passages-table.mjs';

export const SCHEMA=[
 'CREATE TABLE IF NOT EXISTS knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
 'CREATE TABLE IF NOT EXISTS source_archive (release TEXT,name TEXT,part INTEGER,content TEXT,PRIMARY KEY(release,name,part))'
];
const quote=v=>"'"+String(v??'').replaceAll("'","''")+"'";
// A release is its source files' content: names and SHA-256 only. A file whose modified time alone changes is the same
// release (until 2026-12-04 the id also hashed each file's modified time, so a touched file forced a full new copy).
const contentOf=files=>(files||[]).map(({name,sha256})=>({name,sha256}));
export const releaseId=sourceFiles=>createHash('sha256').update(JSON.stringify(contentOf(sourceFiles))).digest('hex').slice(0,20);
export const sameSources=(a,b)=>!!a?.length&&JSON.stringify(contentOf(a))===JSON.stringify(contentOf(b));
export const releaseRowBase=release=>parseInt(release.slice(0,6),16)*1000000;
const BATCH_BYTES=750000;

export function releaseStatements(kb,release){
 const rowBase=releaseRowBase(release),table=passagesTable(release);
 const statements=kb.docs.map((d,i)=>`INSERT OR REPLACE INTO ${table} (n,id,title,heading,text,url,kind,date) VALUES (${rowBase+i},${[d.id,d.title,d.heading,d.text,d.url,d.kind,d.date].map(quote).join(',')})`);
 for(const [index,source] of kb.info.sourceFiles.entries()){
  const text=gzipSync(Buffer.from(kb.sourceContents[index],'utf8')).toString('base64');
  for(let at=0,part=0;at<text.length;part++){let end=Math.min(at+24000,text.length);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;statements.push(`INSERT OR REPLACE INTO source_archive VALUES (${quote(release)},${quote(source.name)},${part},${quote(text.slice(at,end))})`);at=end;}
 }
 return statements;
}
function batchEnd(statements,from){let size=0,next=from;while(next<statements.length&&(size+Buffer.byteLength(statements[next])<BATCH_BYTES||next===from)){size+=Buffer.byteLength(statements[next]);next++;}return next;}

export async function publishRelease(query,{kb,release,before=async()=>{},log=()=>{}}){
 const table=passagesTable(release),rowBase=releaseRowBase(release),rows=async(sql,params)=>(await query(sql,params))[0].results;
 const hasIndex=async()=>(await rows('SELECT key FROM knowledge_meta WHERE key=?',['search:'+release])).length>0;
 await query(SCHEMA);
 const active=await rows("SELECT value FROM knowledge_meta WHERE key='active'");
 const current=active.length?JSON.parse(active[0].value):null;
 // The active release already holds these sources (under its own id, which may come from the older id rule).
 if(current&&(current.release===release||sameSources(current.info?.sourceFiles,kb.info.sourceFiles))){
  const live=current.release,liveIndex=async()=>(await rows('SELECT key FROM knowledge_meta WHERE key=?',['search:'+live])).length>0;
  if(await liveIndex())return {release:live,alreadyActive:true};
  await before('index');return {release:live,alreadyActive:true,searchIndex:await uploadSearchIndex(query,{release:live,rowBase:releaseRowBase(live),docs:kb.docs})};
 }
 const progressKey='publish:'+release,saved=await rows('SELECT value FROM knowledge_meta WHERE key=?',[progressKey]);
 let progress=saved.length?JSON.parse(saved[0].value):null;
 const save=()=>query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',[progressKey,JSON.stringify(progress)]);
 if(!progress||progress.storage!==PASSAGE_STORAGE){
  // Nothing is deleted: every row is written with INSERT OR REPLACE under its fixed key, so a run interrupted earlier is
  // simply written over.
  await before('start');await query(passagesTableSchema(release));
  progress={offset:0,archiveEncoding:'gzip-base64',storage:PASSAGE_STORAGE};await save();
 }
 const statements=releaseStatements(kb,release);
 log({release,table,passages:kb.docs.length,records:statements.length,resumingAt:progress.offset});
 while(progress.offset<statements.length){
  const next=batchEnd(statements,progress.offset);
  await before('batch:'+progress.offset);
  await query(compactInsertGroups(statements.slice(progress.offset,next)));progress.offset=next;await save();
 }
 let searchIndex=null;
 if(!(await hasIndex())){await before('index');searchIndex=await uploadSearchIndex(query,{release,rowBase,docs:kb.docs});}
 await before('activate');
 const metadata={release,info:{...kb.info,hosting:'cloud',passages:kb.docs.length,sourceArchiveEncoding:'gzip-base64',storage:PASSAGE_STORAGE},writing:{guide:kb.writingGuide,examples:kb.wording}};
 await query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',['release:'+release,JSON.stringify(metadata)]);
 await query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',['active',JSON.stringify({release,info:metadata.info})]);
 return {release,passages:kb.docs.length,searchIndex,info:metadata.info};
}

// Copy the active release from the shared knowledge_search table into its own plain table, keeping every rowid so its
// search index stays valid, then mark it storage 'table' so the Worker reads the new table. Reads the old table by rowid
// range only (bounds inline, see the note above), writes nothing to it and deletes nothing anywhere. Each step copies
// `step` passages and is checked against the daily shares; a later run resumes at the move:<release> progress row.
export async function moveActiveToTable(query,{before=async()=>{},step=2000,log=()=>{}}={}){
 const rows=async(sql,params)=>(await query(sql,params))[0].results;
 const active=await rows("SELECT value FROM knowledge_meta WHERE key='active'");if(!active.length)throw new Error('No active release');
 const {release,info}=JSON.parse(active[0].value);
 if(info?.storage===PASSAGE_STORAGE)return {release,alreadyMoved:true};
 const table=passagesTable(release),rowBase=releaseRowBase(release),passages=info?.passages;
 if(!Number.isSafeInteger(passages)||passages<1)throw new Error('The active release does not record its passage count');
 const index=await rows('SELECT value FROM knowledge_meta WHERE key=?',['search:'+release]);
 if(!index.length||JSON.parse(index[0].value).rowBase!==rowBase)throw new Error('The active release has no search index at its rowids');
 const progressKey='move:'+release,saved=await rows('SELECT value FROM knowledge_meta WHERE key=?',[progressKey]);
 let progress=saved.length?JSON.parse(saved[0].value):{offset:0,copied:0};
 const save=()=>query('INSERT OR REPLACE INTO knowledge_meta VALUES (?,?)',[progressKey,JSON.stringify(progress)]);
 await query(passagesTableSchema(release));
 log({release,table,passages,resumingAt:progress.offset});
 while(progress.offset<passages){
  const end=Math.min(progress.offset+step,passages);
  await before('copy:'+progress.offset);
  const result=await query(`INSERT OR REPLACE INTO ${table} (n,id,title,heading,text,url,kind,date) SELECT rowid,id,title,heading,text,url,kind,date FROM knowledge_search WHERE rowid>=${rowBase+progress.offset} AND rowid<${rowBase+end}`);
  const copied=rowsOf(result).written;
  if(copied<end-progress.offset)throw new Error(`Copied ${copied} of ${end-progress.offset} passages from rowid ${rowBase+progress.offset}; the old table is missing passages`);
  progress={offset:end,copied:progress.copied+copied};await save();
 }
 await before('switch');
 const mark=key=>query(`UPDATE knowledge_meta SET value=json_set(value,'$.info.storage','${PASSAGE_STORAGE}') WHERE key=? AND json_extract(value,'$.release')=?`,[key,release]);
 await mark('release:'+release);
 const switched=rowsOf(await mark('active')).written;
 if(!switched)throw new Error('The active release changed during the move; nothing was switched');
 return {release,table,passages};
}


// D1 reports rows read and written per statement; a query's result holds one entry per statement.
export const rowsOf=results=>results.reduce((t,r)=>({read:t.read+(Number(r?.meta?.rows_read)||0),written:t.written+(Number(r?.meta?.rows_written)||0)}),{read:0,written:0});

// The publisher's daily shares of rows written and rows read. plan: {read,written} each step used on the local copy.
// ledger: {"YYYY-MM-DD":{written,read,counted,countedRead}} from D1's own per-statement counts. A step is allowed only
// if, for both reads and writes, today's rows plus the step's planned rows, scaled up by how much more the live database
// has used than planned so far today (never less than a quarter more), and never less than a quarter more than the
// largest step the live database has taken (kept in the ledger across days), stay within the share.
// Why the largest step: the local engine counts writes as Cloudflare does but not the full-text index's own reads while
// it inserts, which Cloudflare counts. On 2026-12-03 the two full publishes read 325,269 and 1,291,677 rows in
// Cloudflare; on a local copy holding the same releases, each insert step of the same publish counts 1 row read.
// Hard stop (owner order 2026-12-04, round 3): check() runs after every statement batch with D1's own counts and stops
// the run as soon as today's rows pass the share, so the share can be passed by at most the one batch that crossed it.
export class StopForToday extends Error{}
export function dailyShare({plan,ledger,written,read,today=()=>new Date().toISOString().slice(0,10)}){
 const ratio={written:1.25,read:1.25},counted={written:'counted',read:'countedRead'};
 const day=()=>{const d=ledger[today()]??={written:0,read:0,counted:0};d.countedRead??=0;return d;};
 const largest=ledger._largestStep??={read:0,written:0},limits={written,read};let current=null;
 const over=()=>{const d=day();return ['written','read'].find(kind=>d[kind]>=limits[kind]);};
 const stop=kind=>{const d=day();return new StopForToday(`Stopped for today: the publisher has ${kind} ${d[kind]} rows today (UTC), which reaches its share of ${limits[kind]}. Run the same command after 00:00 UTC to continue.`);};
 return {
  day,
  record(rows){const d=day();d.written+=rows.written;d.read+=rows.read;if(current){current.read+=rows.read;current.written+=rows.written;largest.read=Math.max(largest.read,current.read);largest.written=Math.max(largest.written,current.written);}},
  check(){const kind=over();if(kind)throw stop(kind);},
  before(step){
   const d=day(),planned=plan.get(step)||{read:0,written:0},need={};
   const kind=over();if(kind)throw stop(kind);
   for(const kind of ['written','read']){
    if(d[counted[kind]]>0)ratio[kind]=Math.max(ratio[kind],1.25,1.1*d[kind]/d[counted[kind]]);
    need[kind]=Math.max(Math.ceil((planned[kind]||0)*ratio[kind]),kind==='read'?Math.ceil(largest.read*1.25):0);
    if(need[kind]>limits[kind])throw new Error(`Step ${step} alone needs about ${need[kind]} rows ${kind}, more than the daily share of ${limits[kind]}`);
   }
   for(const kind of ['written','read'])if(d[kind]+need[kind]>limits[kind])throw new StopForToday(`Stopped for today before ${step}: about ${need[kind]} more rows ${kind} would pass the share of ${limits[kind]} (${d[kind]} ${kind} today, UTC). Run the same command after 00:00 UTC to continue.`);
   d.counted+=planned.written||0;d.countedRead+=planned.read||0;current={read:0,written:0};
   return need;
  }
 };
}

// The whole account's rows today (all databases, all callers), read from Cloudflare's analytics, not from the database.
// readAccount() gives {read,written} for the UTC day; ours() gives the publisher's own rows today from its ledger. The
// reading is refreshed every refreshMs (analytics lag a few minutes); in between, the publisher's own rows since the
// reading are added to it. A step is refused when the account would pass `limits`; an unreadable account stops the run.
export function accountGuard({readAccount,ours,limits,refreshMs=300000,now=Date.now,today=()=>new Date().toISOString().slice(0,10)}){
 let last=null;
 return async(need={read:0,written:0})=>{
  const mine=ours();
  if(!last||last.day!==today()||now()-last.at>refreshMs){
   let total=null;try{total=await readAccount();}catch{}
   if(!total||!Number.isFinite(total.read)||!Number.isFinite(total.written))throw new StopForToday("Stopped: Cloudflare did not return the account's database rows for today, so the publisher cannot tell whether there is room. Nothing more was written. Run the same command again later.");
   last={at:now(),day:today(),total,mine:{read:mine.read,written:mine.written}};
  }
  const estimate={read:last.total.read+Math.max(0,mine.read-last.mine.read),written:last.total.written+Math.max(0,mine.written-last.mine.written)};
  for(const kind of ['read','written'])if(estimate[kind]+(need[kind]||0)>limits[kind])throw new StopForToday(`Stopped before the next step: the whole account has ${kind} about ${estimate[kind]} database rows today (UTC) and the step needs about ${need[kind]||0} more, which would pass ${limits[kind]} for the account. Run the same command after 00:00 UTC to continue.`);
  return estimate;
 };
}

// The size ceiling: null when the database has room for `bytes` more under `ceiling`, otherwise the plain reason.
const mb=n=>(n/1e6).toFixed(1)+' MB';
export function noRoom({size,bytes,ceiling,what}){
 if(!Number.isFinite(size)||!Number.isFinite(bytes))return `Not starting ${what}: the database size or the size of what it adds is unknown. Nothing was written. Run the same command again later.`;
 if(size+bytes<=ceiling)return null;
 return `Not starting ${what}: the knowledge database is ${mb(size)} and this adds about ${mb(bytes)}, which would pass the ${mb(ceiling)} ceiling (Cloudflare stops the database at 500 MB). Nothing was written. To make room, an old release has to be removed under the keep rule (the active release and the one before it stay); that needs the owner's yes. Then run this command again.`;
}

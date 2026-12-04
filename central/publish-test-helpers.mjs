// Test helpers shared by publish-core.test.mjs and passages-move.test.mjs.
import {DatabaseSync} from 'node:sqlite';
// A D1-shaped query over SQLite: one result per statement, rows written as the statement's changes (SQLite reports the
// previous statement's count after a CREATE, so a CREATE counts 0, as in D1). readsPerWrite stands for the full-text
// merges that make a write statement read rows too.
export function database({readsPerWrite=0}={}){
 const db=new DatabaseSync(':memory:');let written=0,read=0;
 const one=(sql,params=[])=>{const st=db.prepare(sql);if(st.columns().length){const results=st.all(...params);read+=results.length;return {results,meta:{rows_read:results.length,rows_written:0}};}const r=st.run(...params),n=/^\s*CREATE/i.test(sql)?0:Number(r.changes);written+=n;read+=n*readsPerWrite;return {results:[],meta:{rows_read:n*readsPerWrite,rows_written:n}};};
 const query=async(sql,params=[])=>Array.isArray(sql)?sql.map(s=>one(s)):[one(sql,params)];
 return {db,query,written:()=>written,read:()=>read};
}
export const days=ledger=>Object.entries(ledger).filter(([k])=>!k.startsWith('_'));
const words='bowl seal ring leak oil water outlet gravity disc bearing grinding noise vibration lock torque friction motor sludge discharge valve'.split(' ');
export function knowledge(n,words_=30){
 const docs=Array.from({length:n},(_,i)=>({id:'d'+i,title:'Manual '+words[i%words.length],heading:words[(i*7)%words.length],text:Array.from({length:words_},(_,j)=>words[(i*j+3)%words.length]).join(' '),url:'manual:'+i,kind:i%3?'manual':'website',date:'2026-12-04'}));
 return {docs,info:{sourceFiles:[{name:'NOTES.json',sha256:'x'}]},sourceContents:['{"notes":"'+'x'.repeat(60000)+'"}'],writingGuide:'Write briefly.',wording:[]};
}
export const release='abcdef0123456789abcd';

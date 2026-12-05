import {readInquiries} from './inquiries.mjs';
import {CloudKnowledge} from './knowledge.mjs';
import {cloudModel} from './model.mjs';
import {answerQuestion} from '../../central/answer-core.mjs';
import {meteredD1,storageMeter,DAILY_ROWS_READ,DAILY_ROWS_WRITTEN,LIMIT_MESSAGE,DAILY_QUESTIONS,QUESTIONS_MESSAGE,questionsKey} from './meter.mjs';
const FAILURES={CENTRAL_DAILY_LIMIT:LIMIT_MESSAGE,KNOWLEDGE_INDEX_MISSING:"Central's search is being prepared. Please ask again later."};
const SESSION_SECONDS=12*60*60, JOB_MS=30*60*1000;
const encoder=new TextEncoder();
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'};
export const json=(value,status=200,extra={})=>new Response(JSON.stringify(value),{status,headers:{...headers,...extra}});
function equal(a,b){if(typeof a!=='string'||typeof b!=='string')return false;let diff=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)diff|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return diff===0;}
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const unb64=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
export const sha=async s=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(s)))].map(b=>b.toString(16).padStart(2,'0')).join('');
async function sign(value,key){const k=await crypto.subtle.importKey('raw',encoder.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);return b64(await crypto.subtle.sign('HMAC',k,encoder.encode(value)));}
export async function makeSession(secret,sid=crypto.randomUUID(),now=Date.now()){
 const text=b64(encoder.encode(JSON.stringify({sid,exp:Math.floor(now/1000)+SESSION_SECONDS})));return text+'.'+await sign(text,secret);
}
export async function readSession(token,secret,now=Date.now()){
 try{const [value,signature,...rest]=String(token||'').split('.');if(rest.length||!signature||!equal(signature,await sign(value,secret)))return null;const claims=JSON.parse(new TextDecoder().decode(unb64(value)));return typeof claims.sid==='string'&&claims.sid.length<80&&Number.isFinite(claims.exp)&&claims.exp>now/1000?claims:null;}catch{return null;}
}
const cookie=t=>`central_session=${t}; Path=/central; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
async function body(request,max=50000){const text=await request.text();if(text.length>max)throw new Error('The question or context is too long.');return JSON.parse(text||'{}');}
// The Drawing Catalog library pages (NAS web server and the Opener desk) ask Central from their own LAN origin with a
// bearer session from the same staff login; only the library's question routes are open to them.
export const LIBRARY_ORIGINS=['http://192.168.68.57:8457','http://127.0.0.1:4420','http://localhost:4420'];
const LIBRARY_OPS=new Set(['login','logout','session','health','ask','feedback']);
function libraryOrigin(request){const origin=request.headers.get('origin');return LIBRARY_ORIGINS.includes(origin)?origin:null;}
const corsHeaders=origin=>({'access-control-allow-origin':origin,'access-control-allow-headers':'content-type, authorization','access-control-allow-methods':'GET, POST','access-control-max-age':'600','vary':'origin'});
function allowedOrigin(request){const origin=request.headers.get('origin');return ['https://dolphincentrifuge.com','https://www.dolphincentrifuge.com'].includes(origin);}

export default {
 async fetch(request,env){
  // Only dolphin-site-helpers (real domain, host-checked there) sets this header; the old Pages Functions copy an allow-list
  // of caller headers and never send it, so a call passed on by an old deployment answers 404 before any password check.
  if(request.headers.get('x-dolphin-via')!=='site-helpers')return json({error:'Not found'},404);
  const library=libraryOrigin(request);
  if(!library)return handle(request,env,null);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:corsHeaders(library)});
  const response=await handle(request,env,library),result=new Response(response.body,response);
  for(const [k,v] of Object.entries(corsHeaders(library)))result.headers.set(k,v);
  return result;
 }
};

async function handle(request,env,library){
  try{
   const pathname=new URL(request.url).pathname;
   if(!env.AGENT_TOKEN||!env.SESSION_KEY||!env.STAFF_PASSWORD_HASH)return json({error:'Central is being configured.'},503);
   const queue=env.CENTRAL_QUEUE.get(env.CENTRAL_QUEUE.idFromName('central'));
   const rpc=async (route,data={})=>queue.fetch(new Request('https://internal/'+route,{method:'POST',body:JSON.stringify(data)}));
   if(pathname.startsWith('/agent/')){
    if(!equal(request.headers.get('authorization')||'','Bearer '+env.AGENT_TOKEN))return json({error:'Unauthorized'},401);
    if(request.method!=='POST')return json({error:'Method not allowed'},405);
    const data=await body(request,130000),op=pathname.slice(7);
    if(op==='owner-session')return json({token:await makeSession(env.SESSION_KEY)});
    if(!['claim','progress','complete','feedback'].includes(op))return json({error:'Not found'},404);
    return rpc('agent/'+op,data);
   }
   if(!pathname.startsWith('/central/api/'))return json({error:'Not found'},404);
   const op=pathname.slice('/central/api/'.length);
   if(library&&!LIBRARY_OPS.has(op)&&!op.startsWith('result/'))return json({error:'Not found'},404);
   if(request.method==='POST'&&!allowedOrigin(request)&&!library)return json({error:'Please use the Central page to make this request.'},403);
   if(op==='login'&&request.method==='POST'){
    const data=await body(request,1000);
    // Counted per caller: dolphin-site-helpers sets x-central-client from the caller's address. With no address at all the
    // key is one fixed shared value ('unknown'), never a fresh random one, so a missing key cannot dodge the lock.
    const ipHash=await sha(request.headers.get('x-central-client')||request.headers.get('cf-connecting-ip')||'unknown');
    // The password is checked before anything else; failures are counted in the queue object's memory, never stored.
    const ok=typeof data.password==='string'&&equal(await sha(data.password),env.STAFF_PASSWORD_HASH);
    const rate=await rpc('login-attempt',{key:ipHash,ok});if(rate.status!==200)return rate;
    if(!ok)return json({error:'That staff password was not recognized.'},401);
    if(library)return json({ok:true,token:await makeSession(env.SESSION_KEY)});
    return json({ok:true},200,{'set-cookie':cookie(await makeSession(env.SESSION_KEY))});
   }
   const bearer=/^Bearer ([A-Za-z0-9_.-]{20,400})$/.exec(request.headers.get('authorization')||'')?.[1];
   const token=bearer||(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('central_session='))?.slice(16);
   const session=await readSession(token,env.SESSION_KEY);
   if(!session)return json({error:'Sign in with the Dolphin staff password.',signIn:true},401);
   if(op==='logout'&&request.method==='POST')return json({ok:true},200,{'set-cookie':'central_session=; Path=/central; HttpOnly; Secure; SameSite=Strict; Max-Age=0'});
   if(op==='session'&&request.method==='GET')return json({signedIn:true,local:false});
   if(op==='inquiries'&&request.method==='GET'){
    // Read inside the Durable Object so the daily D1 share counts it.
    return rpc('inquiries',{url:request.url});
   }
   if(op==='health'&&request.method==='GET')return rpc('health');
   if(op==='ask'&&request.method==='POST'){
    const data=await body(request);
    if(typeof data.question!=='string'||!data.question.trim()||data.question.length>6000||typeof(data.context||'')!=='string'||(data.context||'').length>18000)return json({error:'Add a question and keep the context under 18,000 characters.'},400);
    const history=Array.isArray(data.history)?data.history.slice(-6).map(x=>({question:String(x.question||'').slice(0,3000),answer:String(x.answer||'').slice(0,5000)})):[];
    if(JSON.stringify(history).length>22000)return json({error:'Start a new question to shorten this conversation.'},400);
    return rpc('ask',{sid:session.sid,question:data.question.trim(),context:data.context||'',history,...(data.mode==='library'?{mode:'library'}:{})});
   }
   if(op.startsWith('result/')&&request.method==='GET')return rpc('result',{sid:session.sid,id:op.slice(7)});
   if(op==='feedback'&&request.method==='POST'){
    const data=await body(request,6000);if(!['useful','needs-correction'].includes(data.rating))return json({error:'Choose useful or needs correction.'},400);
    return rpc('feedback',{sid:session.sid,id:String(data.id||''),rating:data.rating,note:String(data.note||'').slice(0,2000),question:String(data.question||'').slice(0,1000)});
   }
   return json({error:'Not found'},404);
  }catch{return json({error:'Central could not complete that request. Please try again.'},500);}
}

export class CentralQueue{
 constructor(state,env){this.state=state;this.env=env;}
 async schedule(){const alarm=await this.state.storage.getAlarm();if(alarm===null)await this.state.storage.setAlarm(Date.now()+60000);}
 async clean(now=Date.now()){
  const rows=await this.state.storage.list();const expired=[];
  let live=0;for(const [key,value] of rows){if(value.expiresAt&&value.expiresAt<=now)expired.push(key);else if(!key.startsWith('d1-usage:')&&!key.startsWith('questions:'))live++;}
  if(expired.length)await this.state.storage.delete(expired);
  // The day's D1 usage and question count records alone do not keep the alarm running.
  return live;
 }
 // Every D1 query runs through the daily share (meter.mjs).
 d1(binding){return meteredD1(binding,storageMeter(this.state.storage));}
 // The alarm runs only while something is waiting: a queued question every second, live questions every minute, and
 // feedback that D1 refused (kept in the object's storage until D1 takes it) once an hour.
 async alarm(){
  if(this.env.CLOUD_ENABLED==='true')await this.answerNext();
  await this.flushFeedback();
  if(await this.clean()){
   const now=Date.now(),jobs=[...(await this.state.storage.list({prefix:'job:'})).values()].filter(j=>j.expiresAt>now);
   const queued=jobs.some(j=>j.status==='queued');
   await this.state.storage.setAlarm(now+(queued?1000:jobs.length?60000:3600000));
  }
 }
 // Feedback D1 refused (database full, daily share used): written to D1 when it takes it again, then removed here.
 async flushFeedback(){
  if(this.env.CLOUD_ENABLED!=='true')return;
  const waiting=await this.state.storage.list({prefix:'feedback-pending:'});
  for(const [key,item] of waiting){try{await this.saveFeedback(item);await this.state.storage.delete(key);}catch{return;}}
 }
 saveFeedback(item){return this.d1(this.env.KNOWLEDGE).prepare('INSERT OR REPLACE INTO central_feedback (id,rating,note,question,answer,source_ids,created_at) VALUES (?,?,?,?,?,?,?)').bind(item.id,item.rating,item.note,item.question,item.answer,JSON.stringify(item.sourceIds),item.createdAt).run();}
 async answerNext(){
  const storage=this.state.storage,now=Date.now();
  const job=await storage.transaction(async tx=>{
   const rows=await tx.list({prefix:'job:'});const next=[...rows.values()].filter(j=>j.expiresAt>now&&(j.status==='queued'||(j.status==='running'&&j.leaseUntil<now))).sort((a,b)=>a.createdAt-b.createdAt)[0];
   if(!next)return null;next.status='running';next.lease=crypto.randomUUID();next.leaseUntil=now+12*60000;next.stage='Finding Dolphin sources';await tx.put('job:'+next.id,next);return next;
  });
  if(!job)return;
  const update=async fields=>{const current=await storage.get('job:'+job.id);if(!current||current.lease!==job.lease||current.expiresAt<=Date.now())return;Object.assign(current,fields);if(fields.status){delete current.question;delete current.context;delete current.history;}await storage.put('job:'+job.id,current);};
  try{const result=await answerQuestion(job,{knowledge:new CloudKnowledge(this.d1(this.env.KNOWLEDGE)),modelCall:cloudModel(this.env),onProgress:stage=>update({stage})});await update({status:'complete',stage:'Answer ready',result});}
  catch(error){const code=/^(MODEL_|KNOWLEDGE_|CENTRAL_)[A-Z0-9_]+$/.test(error.message)?error.message:'ANSWER_FAILED';console.error('Central cloud answer failed: '+code);await update({status:'failed',stage:'Could not complete this answer',error:FAILURES[code]||'Central could not finish this answer. Please try again. Reference: '+code});}
 }
 async fetch(request){
  const route=new URL(request.url).pathname.slice(1),data=await request.json(),now=Date.now(),storage=this.state.storage;
  // Only routes that store expiring records need the cleaning alarm (round 3: a health check or a login writes nothing).
  // The day's question ceiling (round 4): refused before any job, D1 query or model call.
  if(route==='ask'&&((await storage.get(questionsKey(now)))?.count||0)>=DAILY_QUESTIONS)return json({error:QUESTIONS_MESSAGE,limit:true},429);
  if(this.env.CLOUD_ENABLED!=='true'&&['ask','agent/claim','feedback'].includes(route))await this.schedule();
  if(route==='login-attempt'){
   // Wrong passwords are counted in this object's memory only (owner order 2026-12-04, round 3): a failed login writes
   // nothing, so wrong logins cannot use up the day's storage writes. 20 failures from one address lock it for ten
   // minutes, the right password included; the count is lost if the object restarts, which only resets the wait.
   const failures=this.failures??=new Map();for(const [k,v] of failures)if(v.until<=now)failures.delete(k);
   const record=failures.get(data.key);
   if(record&&record.count>=20)return json({error:'Too many sign-in attempts. Please wait ten minutes.'},429);
   // At most 5,000 addresses are remembered; when full, the oldest is dropped (round 4), so the Map cannot grow without end.
   if(!data.ok){const r=record||{count:0,until:now+10*60000};r.count++;failures.delete(data.key);if(failures.size>=5000)failures.delete(failures.keys().next().value);failures.set(data.key,r);}
   return json({ok:true});
  }
  if(route==='health'){
   // The knowledge summary is kept in memory for ten minutes, so an open console's health check costs no D1 query.
   if(this.env.CLOUD_ENABLED==='true'){const today=await storageMeter(storage).today(),d1Today={rowsRead:today.read,rowsWritten:today.written,queries:today.queries,rowsReadLimit:DAILY_ROWS_READ,rowsWrittenLimit:DAILY_ROWS_WRITTEN};try{if(!this.knowledgeInfo||now-this.knowledgeInfo.at>600000){const kb=new CloudKnowledge(this.d1(this.env.KNOWLEDGE));await kb.load();this.knowledgeInfo={at:now,info:kb.info};}return json({connected:!!this.env.ANTHROPIC_API_KEY,hosting:'cloud',knowledge:this.knowledgeInfo.info,d1Today});}catch(error){return json({connected:false,hosting:'cloud',knowledge:null,d1Today,...(error.message==='CENTRAL_DAILY_LIMIT'?{error:LIMIT_MESSAGE}:{})});}}
   const meta=await storage.get('agent');return json({connected:!!meta&&now-meta.lastSeen<90000,lastSeen:meta?.lastSeen||null,knowledge:meta?.knowledge||null});
  }
  if(route==='ask'&&this.env.CLOUD_ENABLED==='true'&&(await storageMeter(storage).today()).read>=DAILY_ROWS_READ)return json({error:LIMIT_MESSAGE},429);
  if(route==='inquiries'){try{const result=await readInquiries(new URL(data.url),this.d1(this.env.SUBMISSIONS));return json(result.data,result.status||200);}catch(error){if(error.message==='CENTRAL_DAILY_LIMIT')return json({error:LIMIT_MESSAGE},429);throw error;}}
  if(route==='ask')return storage.transaction(async tx=>{
   const jobs=await tx.list({prefix:'job:'});
   if([...jobs.values()].filter(j=>j.sid===data.sid&&j.expiresAt>now&&['queued','running'].includes(j.status)).length>=2)return json({error:'Please let your current answer finish first.'},429);
   if([...jobs.values()].filter(j=>j.expiresAt>now&&['queued','running'].includes(j.status)).length>=12)return json({error:'Central has several questions waiting. Please try again shortly.'},429);
   if(this.env.CLOUD_ENABLED!=='true'){const meta=await tx.get('agent');if(!meta||now-meta.lastSeen>90000)return json({error:'The Dolphin knowledge computer is offline. Please try again when it is connected.'},503);}
   else if(!this.env.KNOWLEDGE||!this.env.ANTHROPIC_API_KEY)return json({error:'Central is temporarily unavailable.'},503);
   const day=questionsKey(now),count=await tx.get(day);await tx.put(day,{count:(count?.count||0)+1,expiresAt:Date.parse(day.slice(10))+2*86400000});
   const id=crypto.randomUUID();await tx.put('job:'+id,{id,...data,status:'queued',stage:'Waiting for the answer engine',createdAt:now,expiresAt:now+JOB_MS});if(this.env.CLOUD_ENABLED==='true')await tx.setAlarm(now+1000);return json({id},202);
  });
  if(route==='result'){
   const job=await storage.get('job:'+data.id);if(!job||job.sid!==data.sid||job.expiresAt<=now)return json({error:'This question has expired. Please ask it again.'},404);
   return json({id:job.id,status:job.status,stage:job.stage,result:job.result||null,error:job.error||null});
  }
  if(route==='agent/claim')return storage.transaction(async tx=>{
   if(this.env.CLOUD_ENABLED==='true')return json({job:null,hosting:'cloud'});
   await tx.put('agent',{lastSeen:now,knowledge:data.knowledge||null,expiresAt:now+24*3600000});
   if(data.busy)return json({job:null});
   const rows=await tx.list({prefix:'job:'});
   const job=[...rows.values()].filter(j=>j.expiresAt>now&&(j.status==='queued'||(j.status==='running'&&j.leaseUntil<now))).sort((a,b)=>a.createdAt-b.createdAt)[0];
   if(!job)return json({job:null});job.status='running';job.lease=crypto.randomUUID();job.leaseUntil=now+12*60000;job.stage='Finding Dolphin sources';await tx.put('job:'+job.id,job);
   return json({job:{id:job.id,lease:job.lease,question:job.question,context:job.context,history:job.history}});
  });
  if(route==='agent/progress'||route==='agent/complete'){
   const job=await storage.get('job:'+data.id);if(!job||job.lease!==data.lease||job.expiresAt<=now)return json({error:'Question expired or reassigned.'},409);
   if(route==='agent/progress'){job.stage=String(data.stage||'Working on your answer').slice(0,80);job.leaseUntil=now+12*60000;}
   else{job.status=data.error?'failed':'complete';job.error=data.error?String(data.error).slice(0,300):null;job.result=data.error?null:data.result;job.stage=data.error?'Could not complete this answer':'Answer ready';delete job.question;delete job.context;delete job.history;}
   await storage.put('job:'+job.id,job);return json({ok:true});
  }
  if(route==='feedback'){
   const job=await storage.get('job:'+data.id);if(!job||job.sid!==data.sid||job.status!=='complete'||job.expiresAt<=now)return json({error:'This answer has expired.'},404);
   if(this.env.CLOUD_ENABLED==='true'){
    // Feedback is never lost (R2-A F8): if D1 refuses it, it waits in this object's storage and the alarm retries hourly.
    const item={id:data.id,rating:data.rating,note:data.note,question:data.question,answer:String(job.result?.customerAnswer||'').slice(0,4000),sourceIds:job.result?.sourceIds||[],createdAt:now};
    try{await this.saveFeedback(item);}catch{await storage.put('feedback-pending:'+data.id,{...item,expiresAt:now+30*86400000});const alarm=await storage.getAlarm();if(alarm===null)await storage.setAlarm(now+3600000);}
    return json({ok:true});
   }
   await storage.put('feedback:'+data.id,{id:data.id,rating:data.rating,note:data.note,question:data.question,answer:String(job.result?.customerAnswer||'').slice(0,4000),sourceIds:job.result?.sourceIds||[],createdAt:now,expiresAt:now+24*3600000});return json({ok:true});
  }
  if(route==='agent/feedback'){
   if(this.env.CLOUD_ENABLED==='true'){const rows=await this.d1(this.env.KNOWLEDGE).prepare('SELECT id,rating,note,question,answer,source_ids,created_at FROM central_feedback ORDER BY created_at DESC LIMIT 200').all();return json({items:rows.results.map(r=>({id:r.id,rating:r.rating,note:r.note,question:r.question,answer:r.answer,sourceIds:JSON.parse(r.source_ids),createdAt:r.created_at}))});}
   const rows=await storage.list({prefix:'feedback:'});return json({items:[...rows.values()].filter(f=>f.expiresAt>now)});
  }
  return json({error:'Not found'},404);
 }
}

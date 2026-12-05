import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{LIBRARY_ORIGINS} from '../workers/central/index.mjs';
import {answerQuestion} from './answer-core.mjs';
import {unsupportedNumbers,machineTerms} from './library-answer.mjs';

const notes=[
 {id:'n1',title:'Alfa Laval MOPX 207 manual: troubleshooting - Water in the oil outlet',heading:'',text:'Leakage at the bowl: check the bowl seal ring 521681-04 and the operating water pressure.\nPart numbers (internal only): seal ring 521681-04.',url:'manual:n1',kind:'manual',date:'2026-12-03'},
 {id:'n2',title:'Alfa Laval WHPX 405 manual: maintenance - Lock ring',heading:'',text:'WHPX lock ring torque procedure.',url:'manual:n2',kind:'manual',date:'2026-12-03'},
];
const knowledge={info:{hosting:'test'},async load(){},async search(q,{kind}={}){return notes.filter(n=>!kind||n.kind===kind);}};

function modelWith(answers){const seen=[];return {seen,call:async({schema,prompt})=>{seen.push(prompt.slice(0,40));
 if(schema.properties.symptom)return {machine:'MOPX 207',symptom:'leaking',selectedIds:['n1','n2'],additionalSearches:[]};
 if(schema.properties.needsCorrection)return {needsCorrection:false,issues:[]};
 return answers.shift();}};}

test('library mode answers from manual notes, keeps only part numbers its source holds and flags invented ones',async()=>{
 const first={answer:'Check the bowl seal ring 521681-04 and also seal 999999-01.',coverage:'covered',modelNote:'',safety:['Stop the bowl fully first.'],partNumbers:[{part:'seal ring',number:'521681-04',sourceId:'n1'},{part:'made up',number:'999999-01',sourceId:'n1'}],followUpQuestions:[],sourceIds:['n1']};
 const fixed={...first,answer:'Check the bowl seal ring 521681-04. Also 888888 is a guess.'};
 const m=modelWith([first,fixed]);
 const r=await answerQuestion({question:'MOPX207 is leaking at the bowl',mode:'library'},{knowledge,modelCall:m.call});
 assert.equal(r.mode,'library');assert.equal(r.customerAnswer,r.answer);assert.equal(r.corrected,true);
 assert.deepEqual(r.partNumbers.map(p=>p.number),['521681-04']);
 assert.equal(r.warnings.length,1);assert.match(r.warnings[0],/888888/);
 assert.deepEqual(r.sources.map(s=>s.id),['n1']);assert.equal(r.sources[0].url,null);
});

test('library helpers: model spelling and number guard',()=>{
 assert.equal(machineTerms('MOPX207 and WHPX-405'),'MOPX 207 and WHPX 405');
 assert.deepEqual(unsupportedNumbers('use 521681-04 or 12345',notes),['12345']);
});

test('library origin: CORS preflight, bearer login, only question routes',async()=>{
 const origin=LIBRARY_ORIGINS[0];const rows=new Map();
 const env={AGENT_TOKEN:'a'.repeat(32),SESSION_KEY:'k'.repeat(32),STAFF_PASSWORD_HASH:'5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8',
  CENTRAL_QUEUE:{idFromName:()=>'id',get:()=>({fetch:async req=>{const route=new URL(req.url).pathname.slice(1);rows.set(route,await req.json());return Response.json(route==='ask'?{id:'job1'}:{ok:true},{status:route==='ask'?202:200});}})}};
 const call=(path,init={})=>worker.fetch(new Request('https://w.example'+path,{...init,headers:{'x-dolphin-via':'site-helpers',origin,...(init.headers||{})}}),env);
 const pre=await call('/central/api/ask',{method:'OPTIONS'});assert.equal(pre.status,204);assert.equal(pre.headers.get('access-control-allow-origin'),origin);
 const login=await call('/central/api/login',{method:'POST',body:JSON.stringify({password:'password'})});assert.equal(login.status,200);assert.equal(login.headers.get('set-cookie'),null);
 const {token}=await login.json();assert.ok(token);assert.equal(login.headers.get('access-control-allow-origin'),origin);
 assert.equal((await call('/central/api/session')).status,401);
 const auth={authorization:'Bearer '+token};
 assert.equal((await call('/central/api/session',{headers:auth})).status,200);
 assert.equal((await call('/central/api/inquiries',{headers:auth})).status,404);
 const ask=await call('/central/api/ask',{method:'POST',headers:auth,body:JSON.stringify({question:'MOPX noise',mode:'library'})});assert.equal(ask.status,202);assert.equal(rows.get('ask').mode,'library');
 const other=await worker.fetch(new Request('https://w.example/central/api/login',{method:'POST',headers:{'x-dolphin-via':'site-helpers',origin:'http://evil.example'},body:'{}'}),env);assert.equal(other.status,403);assert.equal(other.headers.get('access-control-allow-origin'),null);
});

test('library mode repairs an odd model answer instead of failing it (missing field, extra key, unknown coverage)',async()=>{
 const odd={answer:'Do not open the hood until the bowl has stopped.',coverage:'definitely',safety:['a','b','c','d','e','f','g'],partNumbers:[],followUpQuestions:[],sourceIds:['n1','not-a-source'],extra:'x'};
 const m=modelWith([odd]);
 const r=await answerQuestion({question:'MOPX 207 open hood while coasting?',mode:'library'},{knowledge,modelCall:m.call});
 assert.equal(r.coverage,'partly');assert.equal(r.modelNote,'');assert.equal(r.safety.length,6);assert.deepEqual(r.sourceIds,['n1']);assert.equal(r.extra,undefined);
});

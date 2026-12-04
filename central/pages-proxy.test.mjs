import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest as api} from '../functions/central/api/[[path]].js';
import {onRequest as agent} from '../functions/central/agent/[[path]].js';

const binding=seen=>({fetch:async request=>{seen.push(request);return new Response('{"ok":true}',{status:200});}});
async function noPublicFetch(run){
 const original=globalThis.fetch,seen=[];
 globalThis.fetch=async request=>{seen.push(request);return new Response('{}',{status:200});};
 try{await run();}finally{globalThis.fetch=original;}
 assert.equal(seen.length,0,'a proxy called a public address');
}
const site=(path,init={})=>new Request('https://dolphincentrifuge.com'+path,init);

test('staff API goes only through the CENTRAL binding and forwards the session cookie and the library bearer token',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  const r=await api({request:site('/central/api/health?x=1',{headers:{cookie:'theme=x; central_session=abc'}}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');
  assert.equal(new URL(seen[0].url).pathname+new URL(seen[0].url).search,'/central/api/health?x=1');
  assert.equal(seen[0].headers.get('cookie'),'theme=x; central_session=abc');
  const library=await api({request:site('/central/api/ask',{method:'POST',headers:{authorization:'Bearer library-session',origin:'http://192.168.68.57:8457','content-type':'application/json'},body:'{"question":"q"}'}),env:{CENTRAL:binding(seen)}});
  assert.equal(library.status,200);assert.equal(seen[1].headers.get('authorization'),'Bearer library-session');assert.equal(seen[1].headers.get('origin'),'http://192.168.68.57:8457');assert.equal(await seen[1].text(),'{"question":"q"}');
 });
});
test('a caller with no session is answered by the Function itself: the Worker is not called',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  for(const [path,init] of [['/central/api/health',{}],['/central/api/result/x',{}],['/central/api/ask',{method:'POST',body:'{}'}],['/central/api/inquiries',{headers:{cookie:'other=1'}}]]){
   const r=await api({request:site(path,init),env:{CENTRAL:binding(seen)}});
   assert.equal(r.status,401,path);assert.equal((await r.json()).signIn,true);assert.equal(r.headers.get('cache-control'),'no-store');
  }
  assert.equal(seen.length,0);
  // The login itself and the library's CORS preflight still reach the Worker.
  assert.equal((await api({request:site('/central/api/login',{method:'POST',body:'{"password":"x"}'}),env:{CENTRAL:binding(seen)}})).status,200);
  assert.equal((await api({request:site('/central/api/ask',{method:'OPTIONS',headers:{origin:'http://192.168.68.57:8457','access-control-request-method':'POST'}}),env:{CENTRAL:binding(seen)}})).status,200);
  assert.equal(seen.length,2);assert.equal(seen[1].method,'OPTIONS');assert.equal(seen[1].headers.get('access-control-request-method'),'POST');
 });
});
test('without the binding both addresses answer 503 and never call the public address',async()=>{
 await noPublicFetch(async()=>{
  const a=await api({request:site('/central/api/health',{headers:{cookie:'central_session=abc'}}),env:{}});
  const b=await agent({request:site('/central/agent/claim',{method:'POST',headers:{authorization:'Bearer t'}}),env:{}});
  for(const r of [a,b]){assert.equal(r.status,503);assert.equal(r.headers.get('x-central-route'),'none');}
 });
});
test('the agent address maps to the Worker agent route and forwards only its token and type',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  const r=await agent({request:site('/central/agent/claim',{method:'POST',headers:{authorization:'Bearer agent-token','content-type':'application/json',cookie:'dropped=1'},body:'{"busy":false}'}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal(new URL(seen[0].url).pathname,'/agent/claim');assert.equal(seen[0].method,'POST');
  assert.equal(seen[0].headers.get('authorization'),'Bearer agent-token');assert.equal(seen[0].headers.get('cookie'),null);
  assert.equal(await seen[0].text(),'{"busy":false}');
 });
});
test('the agent address refuses a call without a bearer token, or with anything but a plain operation name, without calling the Worker',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  assert.equal((await agent({request:site('/central/agent/claim',{method:'POST'}),env:{CENTRAL:binding(seen)}})).status,401);
  for(const path of ['/central/agent/','/central/agent/../central/api/health','/central/agent/claim/extra','/central/agent/CLAIM']){
   const r=await agent({request:site(path,{method:'POST',headers:{authorization:'Bearer t'}}),env:{CENTRAL:binding(seen)}});
   assert.equal(r.status,404,path);
  }
  assert.equal(seen.length,0);
 });
});
test('an unreachable Central answers 503 with noindex and no-store on both addresses',async()=>{
 const down={fetch:async()=>{throw new Error('offline');}};
 for(const [run,path,headers] of [[api,'/central/api/health',{cookie:'central_session=a'}],[agent,'/central/agent/claim',{authorization:'Bearer t'}]]){
  const r=await run({request:site(path,{method:'POST',headers}),env:{CENTRAL:down}});
  assert.equal(r.status,503);assert.equal(r.headers.get('x-robots-tag'),'noindex, nofollow');assert.equal(r.headers.get('cache-control'),'no-store');
 }
});
test('the Function\'s own 401 carries the library CORS headers for the catalog origins only, matching the Worker list',async()=>{
 const {LIBRARY_ORIGINS}=await import('../workers/central/index.mjs');
 for(const origin of LIBRARY_ORIGINS){
  const r=await api({request:site('/central/api/session',{headers:{origin}}),env:{}});
  assert.equal(r.status,401);assert.equal(r.headers.get('access-control-allow-origin'),origin);assert.match(r.headers.get('access-control-allow-headers'),/authorization/);
 }
 const other=await api({request:site('/central/api/session',{headers:{origin:'https://unrelated.example'}}),env:{}});
 assert.equal(other.status,401);assert.equal(other.headers.get('access-control-allow-origin'),null);
});

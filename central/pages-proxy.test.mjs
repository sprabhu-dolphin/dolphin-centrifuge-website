import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest as api} from '../functions/central/api/[[path]].js';
import {onRequest as agent} from '../functions/central/agent/[[path]].js';

const binding=seen=>({fetch:async request=>{seen.push(request);return new Response('{"ok":true}',{status:200});}});
async function withPublicFetch(run){
 const original=globalThis.fetch,seen=[];
 globalThis.fetch=async request=>{seen.push(request);return new Response('{}',{status:200});};
 try{await run(seen);}finally{globalThis.fetch=original;}
}

test('staff API goes through the CENTRAL binding when it is set, never the public address',async()=>{
 await withPublicFetch(async publicSeen=>{
  const seen=[];
  const r=await api({request:new Request('https://dolphincentrifuge.com/central/api/health?x=1',{headers:{cookie:'central_session=abc',authorization:'Bearer dropped'}}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');assert.equal(publicSeen.length,0);
  assert.equal(new URL(seen[0].url).pathname+new URL(seen[0].url).search,'/central/api/health?x=1');
  assert.equal(seen[0].headers.get('cookie'),'central_session=abc');assert.equal(seen[0].headers.get('authorization'),null);
 });
});
test('staff API falls back to the public address while the binding is not set',async()=>{
 await withPublicFetch(async seen=>{
  const r=await api({request:new Request('https://dolphincentrifuge.com/central/api/health'),env:{}});
  assert.equal(r.headers.get('x-central-route'),'public');assert.equal(seen.length,1);
 });
});
test('the agent address under our own domain maps to the Worker agent route and forwards only its token and type',async()=>{
 await withPublicFetch(async publicSeen=>{
  const seen=[];
  const r=await agent({request:new Request('https://dolphincentrifuge.com/central/agent/claim',{method:'POST',headers:{authorization:'Bearer agent-token','content-type':'application/json',cookie:'dropped=1'},body:'{"busy":false}'}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(publicSeen.length,0);
  assert.equal(new URL(seen[0].url).pathname,'/agent/claim');assert.equal(seen[0].method,'POST');
  assert.equal(seen[0].headers.get('authorization'),'Bearer agent-token');assert.equal(seen[0].headers.get('cookie'),null);
  assert.equal(await seen[0].text(),'{"busy":false}');
 });
});
test('the agent address refuses anything that is not a plain operation name',async()=>{
 await withPublicFetch(async publicSeen=>{
  const seen=[];
  for(const path of ['/central/agent/','/central/agent/../central/api/health','/central/agent/claim/extra','/central/agent/CLAIM']){
   const r=await agent({request:new Request('https://dolphincentrifuge.com'+path,{method:'POST'}),env:{CENTRAL:binding(seen)}});
   assert.equal(r.status,404,path);
  }
  assert.equal(seen.length+publicSeen.length,0);
 });
});
test('an unreachable Central answers 503 with noindex and no-store on both addresses',async()=>{
 const down={fetch:async()=>{throw new Error('offline');}};
 for(const [run,path] of [[api,'/central/api/health'],[agent,'/central/agent/claim']]){
  const r=await run({request:new Request('https://dolphincentrifuge.com'+path,{method:'POST'}),env:{CENTRAL:down}});
  assert.equal(r.status,503);assert.equal(r.headers.get('x-robots-tag'),'noindex, nofollow');assert.equal(r.headers.get('cache-control'),'no-store');
 }
});

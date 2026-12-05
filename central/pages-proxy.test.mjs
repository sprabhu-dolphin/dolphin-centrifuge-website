import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest as api} from '../workers/site-helpers/handlers/central/api/[[path]].js';
import {onRequest as agent} from '../workers/site-helpers/handlers/central/agent/[[path]].js';

const binding=seen=>({fetch:async request=>{seen.push(request);return new Response('{"ok":true}',{status:200});}});
async function noPublicFetch(run){
 const original=globalThis.fetch,seen=[];
 globalThis.fetch=async request=>{seen.push(request);return new Response('{}',{status:200});};
 try{await run();}finally{globalThis.fetch=original;}
 assert.equal(seen.length,0,'a proxy called a public address');
}
const site=(path,init={})=>new Request('https://dolphincentrifuge.com'+path,init);
// A value in the Worker's session shape (makeSession: base64url claims, a dot, a 43-character HMAC).
const TOKEN='eyJzaWQiOiJ0ZXN0IiwiZXhwIjoxfQ.'+'a'.repeat(43);

test('staff API goes only through the CENTRAL binding and forwards the session cookie and the library bearer token',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  const r=await api({request:site('/central/api/health?x=1',{headers:{cookie:'theme=x; central_session='+TOKEN}}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');
  assert.equal(new URL(seen[0].url).pathname+new URL(seen[0].url).search,'/central/api/health?x=1');
  assert.equal(seen[0].headers.get('cookie'),'theme=x; central_session='+TOKEN);
  const library=await api({request:site('/central/api/ask',{method:'POST',headers:{authorization:'Bearer '+TOKEN,origin:'http://192.168.68.57:8457','content-type':'application/json'},body:'{"question":"q"}'}),env:{CENTRAL:binding(seen)}});
  assert.equal(library.status,200);assert.equal(seen[1].headers.get('authorization'),'Bearer '+TOKEN);assert.equal(seen[1].headers.get('origin'),'http://192.168.68.57:8457');assert.equal(await seen[1].text(),'{"question":"q"}');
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
  const a=await api({request:site('/central/api/health',{headers:{cookie:'central_session='+TOKEN}}),env:{}});
  const b=await agent({request:site('/central/agent/claim',{method:'POST',headers:{authorization:'Bearer agent-token-0123456789'}}),env:{}});
  for(const r of [a,b]){assert.equal(r.status,503);assert.equal(r.headers.get('x-central-route'),'none');}
 });
});
test('the agent address maps to the Worker agent route and forwards only its token and type',async()=>{
 await noPublicFetch(async()=>{
  const seen=[];
  const r=await agent({request:site('/central/agent/claim',{method:'POST',headers:{authorization:'Bearer agent-token-0123456789','content-type':'application/json',cookie:'dropped=1'},body:'{"busy":false}'}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,200);assert.equal(r.headers.get('x-central-route'),'binding');assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal(new URL(seen[0].url).pathname,'/agent/claim');assert.equal(seen[0].method,'POST');
  assert.equal(seen[0].headers.get('authorization'),'Bearer agent-token-0123456789');assert.equal(seen[0].headers.get('cookie'),null);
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
 for(const [run,path,headers] of [[api,'/central/api/health',{cookie:'central_session='+TOKEN}],[agent,'/central/agent/claim',{authorization:'Bearer agent-token-0123456789'}]]){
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
// Round 4 (C2, C5, C6).
test('the Function always sets x-central-client from the caller address, overwriting what the caller sent',async()=>{
 const seen=[];
 await api({request:site('/central/api/login',{method:'POST',headers:{'cf-connecting-ip':'203.0.113.9','x-central-client':'forged'},body:'{}'}),env:{CENTRAL:binding(seen)}});
 await api({request:site('/central/api/login',{method:'POST',headers:{'x-central-client':'forged'},body:'{}'}),env:{CENTRAL:binding(seen)}});
 assert.equal(seen[0].headers.get('x-central-client'),'203.0.113.9');assert.notEqual(seen[1].headers.get('x-central-client'),'forged');
});
// Round 4 follow-up (2026-12-05): an IPv6 caller is counted by its /64, IPv4 and IPv4-mapped addresses by the IPv4.
test('clientKey: IPv6 reduced to its /64, IPv4 and ::ffff:a.b.c.d as the IPv4, anything else empty',async()=>{
 const {clientKey}=await import('../workers/site-helpers/handlers/central/api/[[path]].js');
 for(const ip of ['2001:db8:1:2::1','2001:0DB8:0001:0002:ffff:ffff:ffff:ffff','2001:db8:1:2:a:b:c:d','2001:DB8:1:2::','2001:db8:1:2:0:0:1.2.3.4','2001:db8:1:2::%eth0',' 2001:db8:1:2::abcd '])assert.equal(clientKey(ip),'2001:db8:1:2::/64',ip);
 assert.notEqual(clientKey('2001:db8:1:3::1'),clientKey('2001:db8:1:2::1'));
 assert.equal(clientKey('2001:db8::1'),'2001:db8:0:0::/64');assert.equal(clientKey('::1'),'0:0:0:0::/64');assert.equal(clientKey('fe80::1'),'fe80:0:0:0::/64');
 assert.equal(clientKey('203.0.113.9'),'203.0.113.9');assert.equal(clientKey('::ffff:1.2.3.4'),'1.2.3.4');assert.equal(clientKey('::FFFF:1.2.3.4'),'1.2.3.4');assert.equal(clientKey('0:0:0:0:0:ffff:102:304'),'1.2.3.4');
 for(const bad of ['',null,undefined,'x','1.2.3','256.1.1.1','2001:db8::1::2','1:2:3:4:5:6:7:8:9','1:2:3','12345::1','2001:db8:g::1','::ffff:999.1.1.1'])assert.equal(clientKey(bad),'',String(bad));
});
test('20 wrong passwords spread across one /64 lock that /64; another /64 and the IPv4 still sign in',async()=>{
 const {default:worker,CentralQueue,sha}=await import('../workers/central/index.mjs');
 const store=new Map(),storage={get:async k=>store.get(k),put:async(k,v)=>{store.set(k,v);},delete:async k=>{store.delete(k);},list:async()=>new Map(),transaction:async fn=>fn(storage),getAlarm:async()=>null,setAlarm:async()=>{}};
 const env={AGENT_TOKEN:'a',SESSION_KEY:'b',STAFF_PASSWORD_HASH:await sha('right')},queue=new CentralQueue({storage},env);env.CENTRAL_QUEUE={idFromName:()=>'',get:()=>queue};
 const login=(password,ip)=>api({request:site('/central/api/login',{method:'POST',headers:{origin:'https://dolphincentrifuge.com','content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify({password})}),env:{CENTRAL:{fetch:request=>worker.fetch(request,env)}}});
 for(let i=0;i<20;i++)assert.equal((await login('wrong','2001:db8:1:2::'+(i+1).toString(16))).status,401);
 assert.equal((await login('right','2001:db8:1:2:ffff::9')).status,429,'another address in the same /64 is refused');
 assert.equal((await login('right','2001:db8:1:3::1')).status,200,'a different /64 signs in');
 assert.equal((await login('right','203.0.113.9')).status,200,'an IPv4 caller signs in');
});
test('invented session cookies and bearer values are answered by the Function; a real-shaped token is forwarded',async()=>{
 const seen=[];
 for(const headers of [{cookie:'central_session=x'},{authorization:'Bearer x'},{authorization:'Bearer '+'a'.repeat(60)},{cookie:'central_session='+TOKEN+'!'}]){
  const r=await api({request:site('/central/api/health',{headers}),env:{CENTRAL:binding(seen)}});
  assert.equal(r.status,401,JSON.stringify(headers));assert.equal(r.headers.get('x-central-route'),'function');
 }
 const lib=await api({request:site('/central/api/session',{headers:{authorization:'Bearer x',origin:'http://192.168.68.57:8457'}}),env:{CENTRAL:binding(seen)}});
 assert.equal(lib.status,401);assert.equal(lib.headers.get('access-control-allow-origin'),'http://192.168.68.57:8457');
 const a=await agent({request:site('/central/agent/claim',{method:'POST',headers:{authorization:'Bearer x'}}),env:{CENTRAL:binding(seen)}});
 assert.equal(a.status,401);assert.equal(a.headers.get('x-central-route'),'function');
 assert.equal(seen.length,0);
 // A token made by the Worker itself has the shape the Function accepts.
 const {makeSession}=await import('../workers/central/index.mjs');const real=await makeSession('fixture-key');
 for(const headers of [{cookie:'central_session='+real},{authorization:'Bearer '+real}])assert.equal((await api({request:site('/central/api/health',{headers}),env:{CENTRAL:binding(seen)}})).headers.get('x-central-route'),'binding');
 assert.equal(seen.length,2);
});
test('only dolphincentrifuge.com and www reach the Worker; other hosts get 404 from the Function',async()=>{
 const seen=[];
 for(const host of ['https://dolphin-centrifuge-website.pages.dev','https://abc.dolphin-centrifuge-website.pages.dev','http://localhost:8788']){
  const a=await api({request:new Request(host+'/central/api/health',{headers:{cookie:'central_session='+TOKEN}}),env:{CENTRAL:binding(seen)}});
  const b=await agent({request:new Request(host+'/central/agent/claim',{method:'POST',headers:{authorization:'Bearer agent-token-0123456789'}}),env:{CENTRAL:binding(seen)}});
  for(const r of [a,b]){assert.equal(r.status,404,host);assert.equal(r.headers.get('x-central-route'),'function');assert.equal(r.headers.get('cache-control'),'no-store');}
 }
 assert.equal(seen.length,0);
 assert.equal((await api({request:new Request('https://www.dolphincentrifuge.com/central/api/health',{headers:{cookie:'central_session='+TOKEN}}),env:{CENTRAL:binding(seen)}})).status,200);
});
test('the Worker no longer accepts the old pages.dev origins',async()=>{
 const {default:worker,sha}=await import('../workers/central/index.mjs');
 const env={AGENT_TOKEN:'a',SESSION_KEY:'b',STAFF_PASSWORD_HASH:await sha('p'),CENTRAL_QUEUE:{idFromName:()=>'',get:()=>({fetch:async()=>Response.json({ok:true})})}};
 for(const origin of ['https://dolphin-centrifuge-website.pages.dev','https://codex-central-staff.dolphin-centrifuge-website.pages.dev'])assert.equal((await worker.fetch(new Request('https://x/central/api/login',{method:'POST',headers:{'x-dolphin-via':'site-helpers',origin},body:'{"password":"p"}'}),env)).status,403,origin);
 assert.equal((await worker.fetch(new Request('https://x/central/api/login',{method:'POST',headers:{'x-dolphin-via':'site-helpers',origin:'https://dolphincentrifuge.com'},body:'{"password":"p"}'}),env)).status,200);
});

// Round 5 follow-up (2026-12-05): the Worker answers only calls that dolphin-site-helpers sent.
test('the handlers set x-dolphin-via themselves; a caller cannot send it',async()=>{
 const seen=[];
 await api({request:site('/central/api/health',{headers:{cookie:'central_session='+TOKEN,'x-dolphin-via':'site-helpers'}}),env:{CENTRAL:binding(seen)}});
 await agent({request:site('/central/agent/ping',{headers:{authorization:'Bearer '+'a'.repeat(24)}}),env:{CENTRAL:binding(seen)}});
 assert.equal(seen.length,2);for(const r of seen)assert.equal(r.headers.get('x-dolphin-via'),'site-helpers');
});
test('the Central Worker answers 404 to any call without x-dolphin-via (what an old pages.dev deployment sends), before any password check',async()=>{
 const {default:worker,sha}=await import('../workers/central/index.mjs');
 let touched=0;
 const env={AGENT_TOKEN:'a'.repeat(24),SESSION_KEY:'b',STAFF_PASSWORD_HASH:await sha('p'),CENTRAL_QUEUE:{idFromName:()=>'',get:()=>({fetch:async()=>{touched++;return Response.json({ok:true});}})}};
 const calls=[['/central/api/login','POST','{"password":"p"}'],['/central/api/session','GET'],['/central/api/ask','POST','{}'],['/agent/claim','POST','{}']];
 for(const [path,method,body] of calls){
  const r=await worker.fetch(new Request('https://dolphin-central.internal'+path,{method,headers:{origin:'https://dolphincentrifuge.com',authorization:'Bearer '+'a'.repeat(24),'x-central-client':'192.0.2.9'},body}),env);
  assert.equal(r.status,404,path);
 }
 assert.equal(touched,0,'the queue was never reached');
 const ok=await worker.fetch(new Request('https://dolphin-central.internal/central/api/login',{method:'POST',headers:{'x-dolphin-via':'site-helpers',origin:'https://dolphincentrifuge.com'},body:'{"password":"p"}'}),env);
 assert.equal(ok.status,200);
});

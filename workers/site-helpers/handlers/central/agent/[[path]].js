// The laptop agent's address under our own domain: /central/agent/<op> goes to the Central Worker's /agent/<op> through
// the Pages service binding CENTRAL. The Worker checks the agent's bearer token; a call without one is answered here,
// without calling the Worker (round 3, 2026-12-04).
const PRIVATE={'cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
// Round 4: only our own domain reaches the Worker, and the bearer must look like a token (16 to 400 token characters).
const HOSTS=['dolphincentrifuge.com','www.dolphincentrifuge.com'];
export async function onRequest(context){
 const url=new URL(context.request.url),op=url.pathname.replace(/^\/central\/agent\/?/,'');
 if(!HOSTS.includes(url.hostname)||!/^[a-z-]{1,40}$/.test(op))return Response.json({error:'Not found'},{status:404,headers:{...PRIVATE,'x-central-route':'function'}});
 if(!/^Bearer [A-Za-z0-9_.~+\/=-]{16,400}$/.test(context.request.headers.get('authorization')||''))return Response.json({error:'Unauthorized'},{status:401,headers:{...PRIVATE,'x-central-route':'function'}});
 const central=context.env&&context.env.CENTRAL&&typeof context.env.CENTRAL.fetch==='function'?context.env.CENTRAL:null;
 if(!central)return Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503,headers:{...PRIVATE,'x-central-route':'none'}});
 const headers=new Headers();headers.set('x-dolphin-via','site-helpers');
 for(const name of ['content-type','authorization']){const v=context.request.headers.get(name);if(v)headers.set(name,v);}
 const request=new Request('https://dolphin-central.internal/agent/'+op+url.search,{method:context.request.method,headers,body:['GET','HEAD'].includes(context.request.method)?undefined:await context.request.arrayBuffer(),redirect:'manual'});
 let response;
 try{response=await central.fetch(request);}catch{response=Response.json({error:'Central is temporarily unavailable. Please try again.'},{status:503});}
 const result=new Response(response.body,response);
 for(const [k,v] of Object.entries(PRIVATE))result.headers.set(k,v);
 result.headers.set('x-central-route','binding');
 return result;
}
